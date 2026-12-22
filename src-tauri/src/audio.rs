//! Records the microphone or what the computer plays (WASAPI loopback) to raw 32-bit float PCM,
//! timed against the system clock so it can be lined up with the screen video afterwards.

use std::fs::File;
use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime};

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{FromSample, SampleFormat, SizedSample};

use crate::library::Result;

/// Loopback delivers nothing while the computer is silent; gaps longer than this are filled with silence.
const GAP_FILL: Duration = Duration::from_millis(80);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Source {
    Microphone,
    /// What the default output device plays.
    System,
}

/// A finished recording: raw interleaved f32 little-endian samples.
#[derive(Debug, Clone, PartialEq)]
pub struct Track {
    pub path: PathBuf,
    pub sample_rate: u32,
    pub channels: u16,
    /// Wall-clock time of the first sample in the file.
    pub started: SystemTime,
}

/// Writes samples and keeps the file's length in step with the clock, padding gaps with silence.
pub struct PcmWriter<W: Write> {
    out: W,
    sample_rate: u32,
    channels: u16,
    frames_written: u64,
    started: Instant,
    fill_gaps: bool,
}

impl<W: Write> PcmWriter<W> {
    /// `fill_gaps` is for loopback, which goes quiet with the computer; a microphone streams without pause,
    /// and padding it would turn tiny clock drift into audible dropouts.
    pub fn new(out: W, sample_rate: u32, channels: u16, started: Instant, fill_gaps: bool) -> Self {
        Self { out, sample_rate, channels, frames_written: 0, started, fill_gaps }
    }

    fn expected_frames(&self, at: Instant) -> u64 {
        (at.saturating_duration_since(self.started).as_secs_f64() * self.sample_rate as f64) as u64
    }

    fn silence(&mut self, frames: u64) -> std::io::Result<()> {
        let zero = 0f32.to_le_bytes();
        for _ in 0..frames * self.channels as u64 {
            self.out.write_all(&zero)?;
        }
        self.frames_written += frames;
        Ok(())
    }

    /// `samples` arrived at `now` (interleaved); anything missing before them becomes silence.
    pub fn write(&mut self, samples: &[f32], now: Instant) -> std::io::Result<()> {
        let incoming = (samples.len() / self.channels as usize) as u64;
        let behind = self.expected_frames(now).saturating_sub(self.frames_written + incoming);
        if self.fill_gaps && behind > (GAP_FILL.as_secs_f64() * self.sample_rate as f64) as u64 {
            self.silence(behind)?;
        }
        for s in samples {
            self.out.write_all(&s.to_le_bytes())?;
        }
        self.frames_written += incoming;
        Ok(())
    }

    /// Silence up to `now`: what a source turned off, or turned on late, did not hear.
    pub fn catch_up(&mut self, now: Instant) -> std::io::Result<()> {
        let behind = self.expected_frames(now).saturating_sub(self.frames_written);
        self.silence(behind)
    }

    /// Pads to `end` so a silent tail is not lost, then flushes.
    pub fn finish(mut self, end: Instant) -> std::io::Result<W> {
        let behind = self.expected_frames(end).saturating_sub(self.frames_written);
        self.silence(behind)?;
        self.out.flush()?;
        Ok(self.out)
    }
}

/// A device's name as Windows shows it (its friendly name), which Settings stores for the microphone.
fn device_name(device: &cpal::Device) -> Option<String> {
    device.description().ok().map(|d| d.name().to_string())
}

/// Input devices (microphones), by name.
pub fn microphones() -> Vec<String> {
    let host = cpal::default_host();
    host.input_devices().map(|ds| ds.filter_map(|d| device_name(&d)).collect()).unwrap_or_default()
}

fn device_for(source: Source, mic_name: Option<&str>) -> Result<(cpal::Device, cpal::SupportedStreamConfig)> {
    let host = cpal::default_host();
    match source {
        Source::Microphone => {
            let named = mic_name.and_then(|n| host.input_devices().ok()?.find(|d| device_name(d).as_deref() == Some(n)));
            let device = named.or_else(|| host.default_input_device()).ok_or("No microphone found")?;
            let config = device.default_input_config().map_err(|e| format!("The microphone cannot record: {e}"))?;
            Ok((device, config))
        }
        Source::System => {
            let device = host.default_output_device().ok_or("No speakers or headphones found to record from")?;
            let config =
                device.default_output_config().map_err(|e| format!("Computer sound cannot be recorded: {e}"))?;
            Ok((device, config))
        }
    }
}

fn build<T>(
    device: &cpal::Device,
    config: cpal::StreamConfig,
    writer: Arc<Mutex<Option<PcmWriter<BufWriter<File>>>>>,
) -> std::result::Result<cpal::Stream, cpal::Error>
where
    T: SizedSample + Send + 'static,
    f32: FromSample<T>,
{
    let mut buf = Vec::new();
    device.build_input_stream(
        config,
        move |data: &[T], _| {
            buf.clear();
            buf.extend(data.iter().map(|&s| f32::from_sample_(s)));
            if let Some(w) = writer.lock().unwrap_or_else(|e| e.into_inner()).as_mut() {
                let _ = w.write(&buf, Instant::now());
            }
        },
        |e| eprintln!("mscreen: audio stream error: {e}"),
        None,
    )
}

/// What the recording thread is asked to do.
enum Command {
    /// Open the device (true) or close it (false); the file goes on, silent while closed.
    Listen(bool, mpsc::Sender<Result<()>>),
    Stop,
}

/// A recording running on its own thread (cpal streams must stay on the thread that made them).
pub struct Recorder {
    commands: mpsc::Sender<Command>,
    done: thread::JoinHandle<Result<Track>>,
}

impl Recorder {
    /// Starts recording into `path`; returns once the device is capturing, or with the reason it cannot.
    /// `origin` is where the file's time starts, when that is before now (a source turned on during a
    /// recording): the file opens with silence up to now, so it lines up like one started at `origin`.
    pub fn start(source: Source, mic_name: Option<String>, path: &Path, origin: Option<(Instant, SystemTime)>) -> Result<Self> {
        let path = path.to_path_buf();
        let (ready_tx, ready_rx) = mpsc::channel::<Result<()>>();
        let (commands_tx, commands) = mpsc::channel::<Command>();
        let done = thread::spawn(move || -> Result<Track> {
            let fail = |e: String| {
                let _ = ready_tx.send(Err(e.clone()));
                e
            };
            let (device, supported) = device_for(source, mic_name.as_deref()).map_err(fail)?;
            let config: cpal::StreamConfig = supported.clone().into();
            let file = File::create(&path).map_err(|e| fail(format!("Could not create {}: {e}", path.display())))?;
            let writer = Arc::new(Mutex::new(None));
            let open = || -> Result<cpal::Stream> {
                let stream = match supported.sample_format() {
                    SampleFormat::F32 => build::<f32>(&device, config.clone(), writer.clone()),
                    SampleFormat::I16 => build::<i16>(&device, config.clone(), writer.clone()),
                    SampleFormat::I24 => build::<cpal::I24>(&device, config.clone(), writer.clone()),
                    SampleFormat::I32 => build::<i32>(&device, config.clone(), writer.clone()),
                    SampleFormat::U16 => build::<u16>(&device, config.clone(), writer.clone()),
                    other => return Err(format!("Unsupported audio format {other}")),
                }
                .map_err(|e| format!("Could not open the audio device: {e}"))?;
                // Whatever was not heard since the file's start, or since the device was closed, is silence.
                if let Some(w) = writer.lock().unwrap_or_else(|e| e.into_inner()).as_mut() {
                    w.catch_up(Instant::now()).map_err(|e| format!("Could not write the audio file: {e}"))?;
                }
                stream.play().map_err(|e| format!("Could not start recording audio: {e}"))?;
                Ok(stream)
            };
            let (started_at, started) = origin.unwrap_or_else(|| (Instant::now(), SystemTime::now()));
            *writer.lock().unwrap_or_else(|e| e.into_inner()) = Some(PcmWriter::new(
                BufWriter::new(file),
                config.sample_rate,
                config.channels,
                started_at,
                source == Source::System,
            ));
            let mut stream = Some(open().map_err(fail)?);
            let _ = ready_tx.send(Ok(()));

            // Stop, or the recording gone without saying so: either way the file is finished.
            while let Ok(Command::Listen(on, reply)) = commands.recv() {
                let result = match (on, stream.is_some()) {
                    (true, false) => open().map(|s| stream = Some(s)),
                    // Closing the device, not muting it: Windows no longer shows it in use.
                    (false, true) => {
                        stream = None;
                        Ok(())
                    }
                    _ => Ok(()),
                };
                let _ = reply.send(result);
            }
            let end = Instant::now();
            drop(stream);
            let w = writer.lock().unwrap_or_else(|e| e.into_inner()).take();
            if let Some(w) = w {
                w.finish(end).map_err(|e| format!("Could not finish the audio file: {e}"))?;
            }
            Ok(Track { path, sample_rate: config.sample_rate, channels: config.channels, started })
        });
        match ready_rx.recv() {
            Ok(Ok(())) => Ok(Self { commands: commands_tx, done }),
            Ok(Err(e)) => Err(e),
            Err(_) => Err(done.join().map_or_else(|_| "The audio thread crashed".into(), |r| r.err().unwrap_or_default())),
        }
    }

    /// Opens or closes the device; returns once it is done, or with the reason it could not open.
    pub fn listen(&self, on: bool) -> Result<()> {
        let (reply, answer) = mpsc::channel();
        self.commands.send(Command::Listen(on, reply)).map_err(|_| "The audio thread has stopped".to_string())?;
        answer.recv().map_err(|_| "The audio thread has stopped".to_string())?
    }

    pub fn stop(self) -> Result<Track> {
        let _ = self.commands.send(Command::Stop);
        self.done.join().map_err(|_| "The audio thread crashed".to_string())?
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn frames(bytes: &[u8], channels: u16) -> usize {
        bytes.len() / 4 / channels as usize
    }

    #[test]
    fn steady_input_is_written_as_is() {
        let t0 = Instant::now();
        let mut w = PcmWriter::new(Vec::new(), 1000, 2, t0, true);
        // 10 ms of stereo arriving every 10 ms, slightly late: no silence is inserted.
        for i in 1..=10u64 {
            w.write(&[0.5; 20], t0 + Duration::from_millis(i * 10 + 5)).unwrap();
        }
        let out = w.finish(t0 + Duration::from_millis(100)).unwrap();
        assert_eq!(frames(&out, 2), 100);
        assert!(out.chunks(4).all(|b| f32::from_le_bytes(b.try_into().unwrap()) == 0.5));
    }

    #[test]
    fn silent_stretches_and_the_tail_are_filled_with_silence() {
        let t0 = Instant::now();
        let mut w = PcmWriter::new(Vec::new(), 1000, 1, t0, true);
        // Nothing for 500 ms (the computer was quiet), then 100 ms of sound.
        w.write(&[1.0; 100], t0 + Duration::from_millis(600)).unwrap();
        let out = w.finish(t0 + Duration::from_millis(1000)).unwrap();
        assert_eq!(frames(&out, 1), 1000);
        let sample = |i: usize| f32::from_le_bytes(out[i * 4..i * 4 + 4].try_into().unwrap());
        assert_eq!((sample(0), sample(499), sample(500), sample(599), sample(600)), (0.0, 0.0, 1.0, 1.0, 0.0));
    }

    /// Uses the real devices: `cargo test audio -- --ignored`.
    #[test]
    #[ignore]
    fn records_from_the_real_devices() {
        let tmp = tempfile::tempdir().unwrap();
        for (source, name) in [(Source::System, "system.f32"), (Source::Microphone, "mic.f32")] {
            let rec = match Recorder::start(source, None, &tmp.path().join(name), None) {
                Ok(r) => r,
                Err(e) => {
                    eprintln!("{source:?}: {e}");
                    continue;
                }
            };
            thread::sleep(Duration::from_millis(1500));
            let track = rec.stop().unwrap();
            let bytes = std::fs::metadata(&track.path).unwrap().len();
            let secs = bytes as f64 / 4.0 / track.channels as f64 / track.sample_rate as f64;
            eprintln!("{source:?}: {} Hz x{} -> {secs:.2}s", track.sample_rate, track.channels);
            assert!((1.3..1.8).contains(&secs), "{source:?} recorded {secs:.2}s");
        }
    }

    #[test]
    fn microphone_gaps_are_not_padded_but_the_tail_is() {
        let t0 = Instant::now();
        let mut w = PcmWriter::new(Vec::new(), 1000, 1, t0, false);
        w.write(&[1.0; 100], t0 + Duration::from_millis(600)).unwrap();
        let out = w.finish(t0 + Duration::from_millis(1000)).unwrap();
        assert_eq!(frames(&out, 1), 1000);
        assert_eq!(f32::from_le_bytes(out[0..4].try_into().unwrap()), 1.0);
    }
}
