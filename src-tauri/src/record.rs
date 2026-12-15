//! Screen recording. FFmpeg grabs the screen (gdigrab, H.264) while `audio::Recorder` captures the
//! microphone and the computer's sound; every source is stamped with the wall clock, so `mux` can line
//! the tracks up afterwards.

use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Stdio};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use crate::audio::{self, Track};
use crate::convert::{self, H264};
use crate::library::Result;

const START_TIMEOUT: Duration = Duration::from_secs(10);
const STOP_TIMEOUT: Duration = Duration::from_secs(20);
const LOG_LINES: usize = 40;

/// An area of the virtual desktop, in physical pixels (the second monitor may sit at negative coordinates).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Region {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

impl Region {
    /// H.264 with 4:2:0 colour needs even sizes.
    pub fn even(self) -> Self {
        Self { width: (self.width & !1).max(2), height: (self.height & !1).max(2), ..self }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Options {
    pub region: Region,
    pub fps: u32,
    pub microphone: bool,
    pub microphone_name: Option<String>,
    pub system_audio: bool,
}

pub struct Recording {
    child: Child,
    stdin: Option<ChildStdin>,
    pub work: PathBuf,
    video: PathBuf,
    /// Wall-clock time (seconds since 1970) of the first video frame.
    video_start: f64,
    log: Arc<Mutex<Vec<String>>>,
    microphone: Option<audio::Recorder>,
    system: Option<audio::Recorder>,
    /// Audio sources that could not be opened; the recording goes on without them.
    pub warnings: Vec<String>,
}

/// What `stop` leaves behind for `mux`.
pub struct Finished {
    pub work: PathBuf,
    pub video: PathBuf,
    pub video_start: f64,
    pub tracks: Vec<Track>,
    /// Audio that could not be finished; the video is still good.
    pub warnings: Vec<String>,
}

fn epoch_secs(t: SystemTime) -> f64 {
    t.duration_since(UNIX_EPOCH).map(|d| d.as_secs_f64()).unwrap_or(0.0)
}

/// FFmpeg's input summary, e.g. "  Duration: N/A, start: 1796736972.172850, bitrate: …".
/// With -use_wallclock_as_timestamps the start is the wall-clock time of the first frame.
pub fn parse_start(line: &str) -> Option<f64> {
    if !line.contains("Duration:") {
        return None;
    }
    line.split("start: ").nth(1)?.split(',').next()?.trim().parse().ok()
}

fn tail(log: &Arc<Mutex<Vec<String>>>) -> String {
    let lines = log.lock().unwrap_or_else(|e| e.into_inner());
    lines.iter().rev().find(|l| !l.trim().is_empty()).cloned().unwrap_or_default()
}

fn start_audio(source: audio::Source, name: Option<String>, path: PathBuf, warnings: &mut Vec<String>) -> Option<audio::Recorder> {
    let what = match source {
        audio::Source::Microphone => "The microphone",
        audio::Source::System => "Computer sound",
    };
    audio::Recorder::start(source, name, &path)
        .map_err(|e| warnings.push(format!("{what} is not being recorded: {e}")))
        .ok()
}

/// How FFmpeg reads the screen.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Grabber {
    /// ddagrab on output `output` of the first graphics adapter, the area at (`x`, `y`) on that output.
    Duplication { output: usize, x: i32, y: i32 },
    /// gdigrab, in virtual-desktop coordinates.
    Gdi,
}

/// Desktop rectangles (physical pixels) of the outputs ddagrab can open, by index: those of the first
/// graphics adapter, which is the one its Direct3D device is created on.
pub fn dxgi_outputs() -> Vec<Region> {
    #[cfg(windows)]
    {
        use windows::Win32::Graphics::Dxgi::{CreateDXGIFactory1, IDXGIFactory1};
        let mut outputs = Vec::new();
        // SAFETY: plain DXGI enumeration; every interface is released when dropped.
        unsafe {
            let Ok(factory) = CreateDXGIFactory1::<IDXGIFactory1>() else { return outputs };
            let Ok(adapter) = factory.EnumAdapters1(0) else { return outputs };
            let mut i = 0;
            while let Ok(output) = adapter.EnumOutputs(i) {
                let r = output.GetDesc().map(|d| d.DesktopCoordinates).unwrap_or_default();
                outputs.push(Region {
                    x: r.left,
                    y: r.top,
                    width: (r.right - r.left).max(0) as u32,
                    height: (r.bottom - r.top).max(0) as u32,
                });
                i += 1;
            }
        }
        outputs
    }
    #[cfg(not(windows))]
    Vec::new()
}

/// The output that holds the whole area, with the area's position on it.
pub fn locate_on_output(outputs: &[Region], r: Region) -> Option<(usize, i32, i32)> {
    outputs.iter().enumerate().find_map(|(i, o)| {
        let inside = r.x >= o.x
            && r.y >= o.y
            && r.x + r.width as i32 <= o.x + o.width as i32
            && r.y + r.height as i32 <= o.y + o.height as i32;
        inside.then(|| (i, r.x - o.x, r.y - o.y))
    })
}

/// FFmpeg input arguments for the grabber, stamped with the wall clock.
pub fn grab_args(grabber: Grabber, r: Region, fps: u32) -> Vec<String> {
    let size = format!("{}x{}", r.width, r.height);
    let args: Vec<String> = match grabber {
        Grabber::Duplication { output, x, y } => vec![
            "-use_wallclock_as_timestamps".into(),
            "1".into(),
            "-f".into(),
            "lavfi".into(),
            "-i".into(),
            format!(
                "ddagrab=output_idx={output}:framerate={fps}:draw_mouse=1:offset_x={x}:offset_y={y}:video_size={size},hwdownload,format=bgra"
            ),
        ],
        Grabber::Gdi => [
            "-f", "gdigrab", "-framerate", &fps.to_string(), "-use_wallclock_as_timestamps", "1", "-draw_mouse", "1",
            "-offset_x", &r.x.to_string(), "-offset_y", &r.y.to_string(), "-video_size", &size, "-i", "desktop",
        ]
        .map(String::from)
        .to_vec(),
    };
    args
}

/// Starts FFmpeg with `input` and waits for the first frame. Returns the process, its stdin (for "q"),
/// its log and the wall-clock time of the first frame; or FFmpeg's reason for failing.
#[allow(clippy::type_complexity)]
fn spawn_grabber(
    ffmpeg: &Path,
    input: &[String],
    fps: u32,
    video: &Path,
) -> Result<(Child, Option<ChildStdin>, Arc<Mutex<Vec<String>>>, f64)> {
    let mut cmd = convert::command(ffmpeg);
    cmd.args(["-loglevel", "info", "-nostats", "-y"])
        .args(input)
        .args(["-vf", convert::SCREEN_TO_BT709])
        .args(H264)
        .args(["-g", &(fps * 2).to_string()])
        .arg(video)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    let mut child = cmd.spawn().map_err(|e| format!("Could not start FFmpeg: {e}"))?;
    crate::jobs::tie_to_app(&child);
    let stdin = child.stdin.take();

    let log = Arc::new(Mutex::new(Vec::new()));
    let start = Arc::new(Mutex::new(None::<f64>));
    if let Some(stderr) = child.stderr.take() {
        let (log, start) = (log.clone(), start.clone());
        thread::spawn(move || {
            for line in BufReader::new(stderr).lines().map_while(std::io::Result::ok) {
                if let Some(t) = parse_start(&line) {
                    start.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert(t);
                }
                let mut lines = log.lock().unwrap_or_else(|e| e.into_inner());
                lines.push(line);
                if lines.len() > LOG_LINES {
                    lines.remove(0);
                }
            }
        });
    }

    let begun = Instant::now();
    loop {
        if let Some(t) = *start.lock().unwrap_or_else(|e| e.into_inner()) {
            return Ok((child, stdin, log, t));
        }
        if let Ok(Some(_)) = child.try_wait() {
            thread::sleep(Duration::from_millis(100)); // let the reader catch the last lines
            return Err(tail(&log));
        }
        if begun.elapsed() > START_TIMEOUT {
            let _ = child.kill();
            let _ = child.wait();
            return Err("it did not start within 10 seconds".into());
        }
        thread::sleep(Duration::from_millis(20));
    }
}

impl Recording {
    /// Size of the video written so far; the saved file adds the sound on top at stop.
    pub fn video_bytes(&self) -> u64 {
        fs::metadata(&self.video).map_or(0, |m| m.len())
    }

    /// Starts the audio first, so it surely covers the first video frame, then FFmpeg; returns once the
    /// first frame has been grabbed, or with FFmpeg's reason for failing.
    pub fn start(ffmpeg: &Path, options: &Options, work: PathBuf) -> Result<Self> {
        fs::create_dir_all(&work).map_err(|e| format!("Could not create {}: {e}", work.display()))?;
        let mut warnings = Vec::new();
        let system = options
            .system_audio
            .then(|| start_audio(audio::Source::System, None, work.join("system.f32"), &mut warnings))
            .flatten();
        let microphone = options
            .microphone
            .then(|| {
                let name = options.microphone_name.clone();
                start_audio(audio::Source::Microphone, name, work.join("microphone.f32"), &mut warnings)
            })
            .flatten();

        let r = options.region.even();
        let video = work.join("video.mkv");
        let fps = options.fps.clamp(1, 60);
        // Desktop Duplication first: it reads frames from the GPU and draws the pointer into them, so the
        // real pointer does not flicker as it does under GDI capture. GDI is the fallback (e.g. Remote Desktop).
        let mut grabbers = Vec::new();
        if let Some((index, x, y)) = locate_on_output(&dxgi_outputs(), r) {
            grabbers.push(Grabber::Duplication { output: index, x, y });
        }
        grabbers.push(Grabber::Gdi);
        let mut reasons = Vec::new();
        for grabber in grabbers {
            match spawn_grabber(ffmpeg, &grab_args(grabber, r, fps), fps, &video) {
                Ok((child, stdin, log, video_start)) => {
                    return Ok(Self { child, stdin, work, video, video_start, log, microphone, system, warnings });
                }
                Err(e) => reasons.push(e),
            }
        }
        for recorder in [system, microphone].into_iter().flatten() {
            let _ = recorder.stop();
        }
        let _ = fs::remove_dir_all(&work);
        Err(format!("Screen recording could not start: {}", reasons.join("; ")))
    }

    /// Asks FFmpeg to finish the file (like pressing q), then stops the audio.
    pub fn stop(mut self) -> Result<Finished> {
        if let Some(mut stdin) = self.stdin.take() {
            let _ = stdin.write_all(b"q");
        }
        let asked = Instant::now();
        let status = loop {
            match self.child.try_wait() {
                Ok(Some(status)) => break Some(status),
                Ok(None) if asked.elapsed() < STOP_TIMEOUT => thread::sleep(Duration::from_millis(50)),
                _ => {
                    let _ = self.child.kill();
                    break None;
                }
            }
        };
        let mut warnings = Vec::new();
        let mut tracks = Vec::new();
        for recorder in [self.system.take(), self.microphone.take()].into_iter().flatten() {
            match recorder.stop() {
                Ok(t) => tracks.push(t),
                Err(e) => warnings.push(e),
            }
        }
        let has_video = fs::metadata(&self.video).is_ok_and(|m| m.len() > 0);
        if !has_video || status.is_none() {
            let reason = tail(&self.log);
            let _ = fs::remove_dir_all(&self.work);
            return Err(format!("The recording could not be saved: {reason}"));
        }
        Ok(Finished { work: self.work.clone(), video: self.video.clone(), video_start: self.video_start, tracks, warnings })
    }
}

/// Builds the FFmpeg arguments that put the video and the audio tracks into one MP4, each track shifted
/// by how far its first sample is from the first video frame.
pub fn mux_args(video: &Path, video_start: f64, tracks: &[Track], metadata: &[(&str, String)], output: &Path) -> Vec<String> {
    let mut args: Vec<String> = ["-loglevel", "error", "-nostdin", "-y", "-i"].map(String::from).to_vec();
    args.push(video.to_string_lossy().to_string());
    for t in tracks {
        // Audio usually starts first (it is opened before FFmpeg): skip its head; otherwise delay it.
        let lead = video_start - epoch_secs(t.started);
        if lead >= 0.0 {
            args.extend(["-ss".into(), format!("{lead:.3}")]);
        } else {
            args.extend(["-itsoffset".into(), format!("{:.3}", -lead)]);
        }
        args.extend(["-f", "f32le", "-ar"].map(String::from));
        args.push(t.sample_rate.to_string());
        args.push("-ac".into());
        args.push(t.channels.to_string());
        args.push("-i".into());
        args.push(t.path.to_string_lossy().to_string());
    }
    if tracks.is_empty() {
        args.extend(["-map", "0:v", "-c:v", "copy"].map(String::from));
    } else {
        let mut graph = String::new();
        for i in 1..=tracks.len() {
            graph.push_str(&format!("[{i}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo[a{i}];"));
        }
        if tracks.len() == 1 {
            graph.push_str("[a1]anull[aout]");
        } else {
            let inputs: String = (1..=tracks.len()).map(|i| format!("[a{i}]")).collect();
            graph.push_str(&format!("{inputs}amix=inputs={}:duration=longest:normalize=0[aout]", tracks.len()));
        }
        args.extend(["-filter_complex".into(), graph]);
        args.extend(["-map", "0:v", "-map", "[aout]", "-c:v", "copy", "-c:a", "aac", "-b:a", "160k", "-shortest"].map(String::from));
    }
    for (key, value) in metadata.iter().filter(|(_, v)| !v.is_empty()) {
        args.push("-metadata".into());
        args.push(format!("{key}={value}"));
    }
    args.extend(["-movflags", "+faststart"].map(String::from));
    args.push(output.to_string_lossy().to_string());
    args
}

/// `metadata` goes into the MP4 (title, comment, date…), so the file still says where it came from.
pub fn mux(ffmpeg: &Path, finished: &Finished, metadata: &[(&str, String)], output: &Path) -> Result<()> {
    let out = convert::command(ffmpeg)
        .args(mux_args(&finished.video, finished.video_start, &finished.tracks, metadata, output))
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .output()
        .map_err(|e| format!("Could not start FFmpeg: {e}"))?;
    if out.status.success() && output.is_file() {
        return Ok(());
    }
    let _ = fs::remove_file(output);
    Err(format!("Could not put the video and sound together: {}", convert::last_line(&out.stderr)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    /// The binary fetched by scripts/fetch-ffmpeg.ps1 (named for the MSVC or the GNU target); tests that
    /// need it say so on stderr when it is absent.
    fn test_ffmpeg() -> Option<PathBuf> {
        let found = ["x86_64-pc-windows-msvc", "x86_64-pc-windows-gnu"]
            .map(|triple| Path::new(env!("CARGO_MANIFEST_DIR")).join(format!("binaries/ffmpeg-{triple}.exe")))
            .into_iter()
            .find(|p| p.is_file());
        if found.is_none() {
            eprintln!("skipped: FFmpeg binary not found in src-tauri/binaries (run scripts/fetch-ffmpeg.ps1); this test checked nothing");
        }
        found
    }

    fn value_after<'a>(args: &'a [String], flag: &str) -> &'a str {
        let i = args.iter().position(|a| a == flag).unwrap_or_else(|| panic!("{flag} missing in {args:?}"));
        &args[i + 1]
    }

    /// The `key=value` options of the ddagrab filter in a grabber's input arguments.
    fn ddagrab_options(args: &[String]) -> std::collections::HashMap<&str, &str> {
        let filter = value_after(args, "-i").strip_prefix("ddagrab=").expect("a ddagrab input");
        filter.split(',').next().unwrap().split(':').filter_map(|kv| kv.split_once('=')).collect()
    }

    fn describe(ffmpeg: &Path, file: &Path) -> String {
        let out = Command::new(ffmpeg).args(["-hide_banner", "-i"]).arg(file).output().unwrap();
        String::from_utf8_lossy(&out.stderr).to_string()
    }

    #[test]
    fn reads_the_first_frame_time_from_the_input_summary() {
        let line = "  Duration: N/A, start: 1796736972.172850, bitrate: 884748 kb/s";
        assert_eq!(parse_start(line), Some(1796736972.17285));
        assert_eq!(parse_start("  Stream #0:0: Video: bmp, bgra, start 1.0"), None);
    }

    #[test]
    fn areas_are_placed_on_the_output_that_holds_them() {
        // The primary monitor at the origin, a second one above it.
        let outputs = [Region { x: 0, y: 0, width: 1920, height: 1200 }, Region { x: 0, y: -1080, width: 1920, height: 1080 }];
        let on = |x, y, w, h| locate_on_output(&outputs, Region { x, y, width: w, height: h });
        assert_eq!(on(100, 50, 640, 480), Some((0, 100, 50)));
        assert_eq!(on(10, -1000, 800, 600), Some((1, 10, 80)));
        assert_eq!(on(0, -1080, 1920, 1080), Some((1, 0, 0)));
        assert_eq!(on(10, -100, 300, 300), None, "spans both monitors");
        let dda = grab_args(Grabber::Duplication { output: 1, x: 10, y: 80 }, Region { x: 10, y: -1000, width: 800, height: 600 }, 30);
        let options = ddagrab_options(&dda);
        assert_eq!(
            (options["output_idx"], options["offset_x"], options["offset_y"], options["video_size"]),
            ("1", "10", "80", "800x600"),
            "{dda:?}"
        );
        let gdi = grab_args(Grabber::Gdi, Region { x: 10, y: -1000, width: 800, height: 600 }, 30);
        assert_eq!((value_after(&gdi, "-offset_x"), value_after(&gdi, "-offset_y"), value_after(&gdi, "-video_size")), ("10", "-1000", "800x600"));
    }

    #[test]
    fn regions_are_made_even_for_h264() {
        let r = Region { x: -3, y: -1080, width: 801, height: 601 }.even();
        assert_eq!((r.x, r.y, r.width, r.height), (-3, -1080, 800, 600));
    }

    #[test]
    fn audio_is_shifted_by_its_distance_from_the_first_frame() {
        let t = |started_secs: f64| Track {
            path: PathBuf::from("a.f32"),
            sample_rate: 48000,
            channels: 2,
            started: UNIX_EPOCH + Duration::from_secs_f64(started_secs),
        };
        let meta = [("title", "AX-1".to_string()), ("comment", String::new())];
        let args = mux_args(Path::new("v.mkv"), 100.25, &[t(100.0), t(100.5)], &meta, Path::new("o.mp4"));
        let joined = args.join(" ");
        assert_eq!(value_after(&args, "-ss"), "0.250", "audio that started first loses its head: {joined}");
        assert_eq!(value_after(&args, "-itsoffset"), "0.250", "audio that started later is delayed: {joined}");
        assert!(joined.contains("amix=inputs=2"), "{joined}");
        assert!(joined.contains("-metadata title=AX-1") && !joined.contains("comment="), "{joined}");
        let silent = mux_args(Path::new("v.mkv"), 1.0, &[], &[], Path::new("o.mp4")).join(" ");
        assert!(silent.contains("-map 0:v -c:v copy") && !silent.contains("aac"), "{silent}");
    }

    #[test]
    fn mux_puts_video_and_sound_in_one_mp4() {
        let Some(ffmpeg) = test_ffmpeg() else { return };
        let tmp = tempfile::tempdir().unwrap();
        let video = tmp.path().join("video.mkv");
        let ok = Command::new(&ffmpeg)
            .args(["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=size=320x240:rate=30:duration=2"])
            .args(H264)
            .arg(&video)
            .status()
            .unwrap();
        assert!(ok.success());
        // 3 s of a 440 Hz tone that started 0.5 s before the first frame.
        let tone: Vec<u8> = (0..48000 * 3)
            .flat_map(|i| {
                let s = (i as f32 * 440.0 * std::f32::consts::TAU / 48000.0).sin() * 0.3;
                [s, s]
            })
            .flat_map(f32::to_le_bytes)
            .collect();
        let pcm = tmp.path().join("system.f32");
        fs::write(&pcm, tone).unwrap();
        let track = Track { path: pcm, sample_rate: 48000, channels: 2, started: UNIX_EPOCH + Duration::from_secs(1000) };
        let finished = Finished { work: tmp.path().into(), video, video_start: 1000.5, tracks: vec![track], warnings: vec![] };
        let out = tmp.path().join("out.mp4");
        mux(&ffmpeg, &finished, &[], &out).unwrap();

        let info = describe(&ffmpeg, &out);
        assert!(info.contains("Video: h264") && info.contains("Audio: aac"), "{info}");
        let ms = convert::probe_duration_ms(&ffmpeg, &out).unwrap();
        assert!((1900..2200).contains(&ms), "{ms} ms");
    }

    /// Grabs the real screen and devices: `cargo test record -- --ignored`.
    #[test]
    #[ignore]
    fn records_a_region_of_the_real_screen() {
        let ffmpeg = test_ffmpeg().expect("FFmpeg sidecar");
        let tmp = tempfile::tempdir().unwrap();
        let options = Options {
            region: Region { x: 0, y: 0, width: 641, height: 481 },
            fps: 30,
            microphone: true,
            microphone_name: None,
            system_audio: true,
        };
        let rec = Recording::start(&ffmpeg, &options, tmp.path().join("work")).unwrap();
        eprintln!("warnings: {:?}", rec.warnings);
        thread::sleep(Duration::from_millis(2000));
        let finished = rec.stop().unwrap();
        let out = tmp.path().join("rec.mp4");
        mux(&ffmpeg, &finished, &[], &out).unwrap();
        let info = describe(&ffmpeg, &out);
        eprintln!("{}", info.lines().filter(|l| l.contains("Stream") || l.contains("Duration")).collect::<Vec<_>>().join("\n"));
        assert!(info.contains("640x480"));
        let ms = convert::probe_duration_ms(&ffmpeg, &out).unwrap();
        assert!((1500..2600).contains(&ms), "{ms} ms");
    }
}
