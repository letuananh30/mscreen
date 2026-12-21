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

/// One stretch of recording between a start or a resume and a pause or the stop: FFmpeg writing its own
/// video file, and the audio its own sound files.
pub struct Segment {
    child: Child,
    stdin: Option<ChildStdin>,
    video: PathBuf,
    /// Wall-clock time (seconds since 1970) of the segment's first video frame.
    video_start: f64,
    log: Arc<Mutex<Vec<String>>>,
    microphone: Option<audio::Recorder>,
    system: Option<audio::Recorder>,
    /// Where the segment's sound files start: a source turned on later is lined up from here.
    origin: (Instant, SystemTime),
    work: PathBuf,
    index: usize,
}

/// A segment once FFmpeg and the audio have finished it.
pub struct SegmentDone {
    pub video: PathBuf,
    pub video_start: f64,
    pub tracks: Vec<Track>,
}

/// A screen recording, made of one segment per stretch between pauses. While paused, nothing is
/// grabbed at all: no process reads the screen or the devices until the recording resumes.
pub struct Recording {
    pub work: PathBuf,
    ffmpeg: PathBuf,
    options: Options,
    /// The grabber that worked for the first segment; the next ones use it too.
    grabber: Grabber,
    current: Option<Segment>,
    done: Vec<SegmentDone>,
    next_index: usize,
    paused_since: Option<SystemTime>,
    /// How long each pause so far lasted, in milliseconds, in order.
    pub pauses_ms: Vec<u64>,
    /// Audio sources that could not be opened; the recording goes on without them.
    pub warnings: Vec<String>,
}

/// What `stop` leaves behind for `assemble`.
pub struct Finished {
    pub work: PathBuf,
    /// In recording order; one per stretch between pauses.
    pub segments: Vec<SegmentDone>,
    /// How long each pause between two segments lasted, in milliseconds.
    pub pauses_ms: Vec<u64>,
    /// Audio that could not be finished; the video is still good.
    pub warnings: Vec<String>,
}

/// Where segment `index` writes its video. The first is plain "video.mkv", as before there were pauses.
pub fn segment_video(work: &Path, index: usize) -> PathBuf {
    if index == 0 { work.join("video.mkv") } else { work.join(format!("video-{index}.mkv")) }
}

/// The segment videos in `work`, in recording order: what a recording cut short by a crash left.
pub fn segment_videos(work: &Path) -> Vec<PathBuf> {
    (0..).map(|i| segment_video(work, i)).take_while(|p| p.is_file()).collect()
}

fn audio_file(work: &Path, name: &str, index: usize) -> PathBuf {
    if index == 0 { work.join(format!("{name}.f32")) } else { work.join(format!("{name}-{index}.f32")) }
}

fn epoch_secs(t: SystemTime) -> f64 {
    t.duration_since(UNIX_EPOCH).map(|d| d.as_secs_f64()).unwrap_or(0.0)
}

fn epoch_ms(t: SystemTime) -> u64 {
    t.duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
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

fn source_name(source: audio::Source) -> &'static str {
    match source {
        audio::Source::Microphone => "The microphone",
        audio::Source::System => "Computer sound",
    }
}

fn audio_name(source: audio::Source) -> &'static str {
    match source {
        audio::Source::Microphone => "microphone",
        audio::Source::System => "system",
    }
}

fn start_audio(source: audio::Source, name: Option<String>, path: PathBuf, warnings: &mut Vec<String>) -> Option<audio::Recorder> {
    audio::Recorder::start(source, name, &path, None)
        .map_err(|e| warnings.push(format!("{} is not being recorded: {e}", source_name(source))))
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

impl Segment {
    /// Starts the audio first, so it surely covers the first video frame, then FFmpeg with `grabber`;
    /// returns once the first frame has been grabbed, or with FFmpeg's reason for failing.
    fn start(ffmpeg: &Path, options: &Options, grabber: Grabber, work: &Path, index: usize, warnings: &mut Vec<String>) -> Result<Self> {
        let origin = (Instant::now(), SystemTime::now());
        let system = options
            .system_audio
            .then(|| start_audio(audio::Source::System, None, audio_file(work, "system", index), warnings))
            .flatten();
        let microphone = options
            .microphone
            .then(|| {
                let name = options.microphone_name.clone();
                start_audio(audio::Source::Microphone, name, audio_file(work, "microphone", index), warnings)
            })
            .flatten();
        let r = options.region.even();
        let fps = options.fps.clamp(1, 60);
        let video = segment_video(work, index);
        match spawn_grabber(ffmpeg, &grab_args(grabber, r, fps), fps, &video) {
            Ok((child, stdin, log, video_start)) => Ok(Self {
                child,
                stdin,
                video,
                video_start,
                log,
                microphone,
                system,
                origin,
                work: work.to_path_buf(),
                index,
            }),
            Err(e) => {
                for recorder in [system, microphone].into_iter().flatten() {
                    let _ = recorder.stop();
                }
                Err(e)
            }
        }
    }

    fn video_bytes(&self) -> u64 {
        fs::metadata(&self.video).map_or(0, |m| m.len())
    }

    /// Turns a sound source on or off in this segment. Off closes the device and the file goes on silent;
    /// a source first turned on now gets a file of its own that starts with silence, so it lines up.
    fn set_source(&mut self, source: audio::Source, on: bool, mic_name: Option<String>) -> Result<()> {
        let slot = match source {
            audio::Source::Microphone => &mut self.microphone,
            audio::Source::System => &mut self.system,
        };
        match slot {
            Some(recorder) => recorder.listen(on),
            None if on => {
                let path = audio_file(&self.work, audio_name(source), self.index);
                let name = if source == audio::Source::Microphone { mic_name } else { None };
                *slot = Some(audio::Recorder::start(source, name, &path, Some(self.origin))?);
                Ok(())
            }
            None => Ok(()),
        }
        .map_err(|e| format!("{} could not be turned {}: {e}", source_name(source), if on { "on" } else { "off" }))
    }

    /// Asks FFmpeg to finish the file (like pressing q), then stops the audio. Takes up to a second or so:
    /// call it without holding a lock the UI waits on.
    pub fn finish(mut self) -> (Result<SegmentDone>, Vec<String>) {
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
            return (Err(tail(&self.log)), warnings);
        }
        (Ok(SegmentDone { video: self.video, video_start: self.video_start, tracks }), warnings)
    }
}

/// What it takes to start the next segment, away from the lock that holds the recording.
pub struct NextSegment {
    ffmpeg: PathBuf,
    options: Options,
    grabber: Grabber,
    work: PathBuf,
    index: usize,
}

impl NextSegment {
    /// Starts the segment: the slow part of a resume.
    pub fn start(self) -> (Result<Segment>, Vec<String>) {
        let mut warnings = Vec::new();
        let segment = Segment::start(&self.ffmpeg, &self.options, self.grabber, &self.work, self.index, &mut warnings);
        (segment.map_err(|e| format!("The recording could not resume: {e}")), warnings)
    }
}

impl Recording {
    /// Size of the video written so far; the saved file adds the sound on top at stop.
    pub fn video_bytes(&self) -> u64 {
        let done: u64 = self.done.iter().map(|d| fs::metadata(&d.video).map_or(0, |m| m.len())).sum();
        done + self.current.as_ref().map_or(0, Segment::video_bytes)
    }

    /// Desktop Duplication first: it reads frames from the GPU and draws the pointer into them, so the real
    /// pointer does not flicker as it does under GDI capture. GDI is the fallback (e.g. Remote Desktop).
    pub fn start(ffmpeg: &Path, options: &Options, work: PathBuf) -> Result<Self> {
        fs::create_dir_all(&work).map_err(|e| format!("Could not create {}: {e}", work.display()))?;
        let r = options.region.even();
        let mut grabbers = Vec::new();
        if let Some((index, x, y)) = locate_on_output(&dxgi_outputs(), r) {
            grabbers.push(Grabber::Duplication { output: index, x, y });
        }
        grabbers.push(Grabber::Gdi);
        let mut reasons = Vec::new();
        for grabber in grabbers {
            let mut warnings = Vec::new();
            match Segment::start(ffmpeg, options, grabber, &work, 0, &mut warnings) {
                Ok(segment) => {
                    return Ok(Self {
                        work,
                        ffmpeg: ffmpeg.to_path_buf(),
                        options: options.clone(),
                        grabber,
                        current: Some(segment),
                        done: Vec::new(),
                        next_index: 1,
                        paused_since: None,
                        pauses_ms: Vec::new(),
                        warnings,
                    });
                }
                Err(e) => reasons.push(e),
            }
        }
        let _ = fs::remove_dir_all(&work);
        Err(format!("Screen recording could not start: {}", reasons.join("; ")))
    }

    pub fn paused(&self) -> bool {
        self.paused_since.is_some()
    }

    /// When the current pause began, in milliseconds since 1970.
    pub fn paused_since_ms(&self) -> Option<u64> {
        self.paused_since.map(epoch_ms)
    }

    /// The pauses that have ended, together, in milliseconds.
    pub fn paused_total_ms(&self) -> u64 {
        self.pauses_ms.iter().sum()
    }

    /// Pauses at once: the running segment is handed back to be finished away from the lock.
    /// None when already paused.
    pub fn pause(&mut self) -> Option<Segment> {
        let segment = self.current.take()?;
        self.paused_since = Some(SystemTime::now());
        Some(segment)
    }

    /// Takes in a segment finished by `Segment::finish` after `pause`.
    pub fn add_done(&mut self, (done, warnings): (Result<SegmentDone>, Vec<String>)) {
        self.warnings.extend(warnings);
        match done {
            Ok(d) => self.done.push(d),
            Err(e) => self.warnings.push(format!("A part of the recording was lost: {e}")),
        }
    }

    /// Turns a sound source on or off from now on, and for the segments after a pause. While paused only
    /// the choice is kept: the device opens when the recording resumes. Opening a device takes a moment.
    pub fn set_source(&mut self, source: audio::Source, on: bool) -> Result<()> {
        if let Some(segment) = self.current.as_mut() {
            segment.set_source(source, on, self.options.microphone_name.clone())?;
        }
        match source {
            audio::Source::Microphone => self.options.microphone = on,
            audio::Source::System => self.options.system_audio = on,
        }
        Ok(())
    }

    /// What `resume` needs; None when not paused.
    pub fn next_segment(&self) -> Option<NextSegment> {
        self.paused().then(|| NextSegment {
            ffmpeg: self.ffmpeg.clone(),
            options: self.options.clone(),
            grabber: self.grabber,
            work: self.work.clone(),
            index: self.next_index,
        })
    }

    /// Goes on recording into `segment`, started from `next_segment`; the pause ends now.
    pub fn resume(&mut self, (segment, warnings): (Result<Segment>, Vec<String>)) -> Result<()> {
        self.warnings.extend(warnings);
        let segment = segment?;
        if let Some(since) = self.paused_since.take() {
            self.pauses_ms.push(SystemTime::now().duration_since(since).map_or(0, |d| d.as_millis() as u64));
        }
        self.next_index += 1;
        self.current = Some(segment);
        Ok(())
    }

    /// Finishes the running segment, if any, and hands every segment over to `assemble`.
    pub fn stop(mut self) -> Result<Finished> {
        if let Some(segment) = self.current.take() {
            let finished = segment.finish();
            self.add_done(finished);
        }
        if self.done.is_empty() {
            let reason = self.warnings.last().cloned().unwrap_or_default();
            let _ = fs::remove_dir_all(&self.work);
            return Err(format!("The recording could not be saved: {reason}"));
        }
        // A pause still open at Stop is not between two segments: it is not a pause in the video.
        let between = self.done.len() - 1;
        self.pauses_ms.truncate(between);
        Ok(Finished { work: self.work, segments: self.done, pauses_ms: self.pauses_ms, warnings: self.warnings })
    }
}

/// Builds the FFmpeg arguments that put a segment's video and audio tracks into one MP4, each track shifted
/// by how far its first sample is from the first video frame. `silence` gives a segment with no tracks a
/// silent one, so it joins segments that have sound.
pub fn mux_args(
    video: &Path,
    video_start: f64,
    tracks: &[Track],
    silence: bool,
    metadata: &[(&str, String)],
    output: &Path,
) -> Vec<String> {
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
    if tracks.is_empty() && silence {
        args.extend(["-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo"].map(String::from));
        args.extend(["-map", "0:v", "-map", "1:a", "-c:v", "copy", "-c:a", "aac", "-b:a", "160k", "-shortest"].map(String::from));
    } else if tracks.is_empty() {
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
    push_metadata(&mut args, metadata);
    args.extend(["-movflags", "+faststart"].map(String::from));
    args.push(output.to_string_lossy().to_string());
    args
}

fn push_metadata(args: &mut Vec<String>, metadata: &[(&str, String)]) {
    for (key, value) in metadata.iter().filter(|(_, v)| !v.is_empty()) {
        args.push("-metadata".into());
        args.push(format!("{key}={value}"));
    }
}

fn run(ffmpeg: &Path, args: &[String], output: &Path, what: &str) -> Result<()> {
    let out = convert::command(ffmpeg)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .output()
        .map_err(|e| format!("Could not start FFmpeg: {e}"))?;
    if out.status.success() && output.is_file() {
        return Ok(());
    }
    let _ = fs::remove_file(output);
    Err(format!("{what}: {}", convert::last_line(&out.stderr)))
}

/// One segment into an MP4. `metadata` goes into it (title, comment, date…), so the file still says where it came from.
pub fn mux(
    ffmpeg: &Path,
    segment: &SegmentDone,
    tracks: &[Track],
    silence: bool,
    metadata: &[(&str, String)],
    output: &Path,
) -> Result<()> {
    let args = mux_args(&segment.video, segment.video_start, tracks, silence, metadata, output);
    run(ffmpeg, &args, output, "Could not put the video and sound together")
}

/// The MP4 "description" a paused recording carries: where each pause joins the video and how long it
/// lasted, in words a person can read in any player's file properties, e.g.
/// "Paused at 12.340 s for 32.1 s; at 45.000 s for 10.0 s".
pub fn pause_note(pauses: &[(u64, u64)]) -> String {
    let parts: Vec<String> =
        pauses.iter().map(|(at, paused)| format!("at {:.3} s for {:.1} s", *at as f64 / 1000.0, *paused as f64 / 1000.0)).collect();
    if parts.is_empty() { String::new() } else { format!("Paused {}", parts.join("; ")) }
}

/// Reads `pause_note` back: (where in the video, how long), both in milliseconds. Anything else is no pauses.
pub fn parse_pause_note(text: &str) -> Vec<(u64, u64)> {
    let Some(rest) = text.trim().strip_prefix("Paused ") else { return Vec::new() };
    let secs = |s: &str| s.trim().parse::<f64>().ok().filter(|v| v.is_finite() && *v >= 0.0).map(|v| (v * 1000.0).round() as u64);
    rest.split("; ")
        .filter_map(|part| {
            let (at, paused) = part.strip_prefix("at ")?.strip_suffix(" s")?.split_once(" s for ")?;
            Some((secs(at)?, secs(paused)?))
        })
        .collect()
}

/// Where the pauses land once only `keep` ([start, end) in ms, sorted, not touching) is kept. A pause in a
/// part that is cut goes with it: the cut is a join of its own.
pub fn remap_pauses(pauses: &[(u64, u64)], keep: &[(u64, u64)]) -> Vec<(u64, u64)> {
    let mut out = Vec::new();
    for &(at, paused) in pauses {
        let mut before = 0;
        for &(a, b) in keep {
            // A pause on the start of a kept part joins it to what came before: at its very start is no join.
            if at > a && at <= b {
                out.push((before + at - a, paused));
                break;
            }
            before += b - a;
        }
    }
    out
}

/// Puts the segments into one MP4: each muxed with its sound, then joined without re-encoding. The joins
/// are written into the file's description (`pause_note`). `with_sound` false leaves every track out.
pub fn assemble(ffmpeg: &Path, finished: &Finished, metadata: &[(&str, String)], output: &Path, with_sound: bool) -> Result<()> {
    let tracks_of = |s: &SegmentDone| if with_sound { s.tracks.clone() } else { Vec::new() };
    if let [only] = finished.segments.as_slice() {
        return mux(ffmpeg, only, &tracks_of(only), false, metadata, output);
    }
    // Every part needs the same streams to be joined: a part whose sound failed gets silence.
    let sound = with_sound && finished.segments.iter().any(|s| !s.tracks.is_empty());
    let mut list = String::new();
    let mut joins = Vec::new();
    let mut length = 0;
    for (i, segment) in finished.segments.iter().enumerate() {
        let part = finished.work.join(format!("part-{i}.mp4"));
        mux(ffmpeg, segment, &tracks_of(segment), sound, &[], &part)?;
        if i > 0 {
            joins.push(length);
        }
        length += convert::probe_duration_ms(ffmpeg, &part)?;
        // The concat list quotes each path; a quote inside one is written as '\''.
        list.push_str(&format!("file '{}'\n", part.to_string_lossy().replace('\'', "'\\''")));
    }
    let list_path = finished.work.join("parts.txt");
    fs::write(&list_path, list).map_err(|e| format!("Could not write {}: {e}", list_path.display()))?;
    let pauses: Vec<(u64, u64)> = joins.into_iter().zip(finished.pauses_ms.iter().copied()).collect();
    let mut metadata = metadata.to_vec();
    metadata.push(("description", pause_note(&pauses)));
    let mut args: Vec<String> = ["-loglevel", "error", "-nostdin", "-y", "-f", "concat", "-safe", "0", "-i"].map(String::from).to_vec();
    args.push(list_path.to_string_lossy().to_string());
    args.extend(["-map", "0", "-c", "copy"].map(String::from));
    push_metadata(&mut args, &metadata);
    args.extend(["-movflags", "+faststart"].map(String::from));
    args.push(output.to_string_lossy().to_string());
    run(ffmpeg, &args, output, "Could not join the parts of the recording")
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
        let args = mux_args(Path::new("v.mkv"), 100.25, &[t(100.0), t(100.5)], false, &meta, Path::new("o.mp4"));
        let joined = args.join(" ");
        assert_eq!(value_after(&args, "-ss"), "0.250", "audio that started first loses its head: {joined}");
        assert_eq!(value_after(&args, "-itsoffset"), "0.250", "audio that started later is delayed: {joined}");
        assert!(joined.contains("amix=inputs=2"), "{joined}");
        assert!(joined.contains("-metadata title=AX-1") && !joined.contains("comment="), "{joined}");
        let silent = mux_args(Path::new("v.mkv"), 1.0, &[], false, &[], Path::new("o.mp4")).join(" ");
        assert!(silent.contains("-map 0:v -c:v copy") && !silent.contains("aac"), "{silent}");
        let filled = mux_args(Path::new("v.mkv"), 1.0, &[], true, &[], Path::new("o.mp4")).join(" ");
        assert!(filled.contains("anullsrc") && filled.contains("-map 1:a") && filled.contains("aac"), "{filled}");
    }

    #[test]
    fn pause_notes_read_back_and_follow_cuts() {
        let pauses = [(12_340, 32_100), (45_000, 10_000)];
        let note = pause_note(&pauses);
        assert_eq!(note, "Paused at 12.340 s for 32.1 s; at 45.000 s for 10.0 s");
        assert_eq!(parse_pause_note(&note), pauses);
        assert_eq!(pause_note(&[]), "");
        assert!(parse_pause_note("Window: Chrome").is_empty());
        assert!(parse_pause_note("Paused at x s for 2 s").is_empty());
        // Keep 0-20 s and 40-60 s: the first pause moves nowhere, the second follows the cut.
        assert_eq!(remap_pauses(&pauses, &[(0, 20_000), (40_000, 60_000)]), [(12_340, 32_100), (25_000, 10_000)]);
        // A pause inside the part cut away goes with it.
        assert_eq!(remap_pauses(&pauses, &[(0, 10_000), (40_000, 60_000)]), [(15_000, 10_000)]);
        // At the very start of what is kept, nothing comes before it to join.
        assert_eq!(remap_pauses(&[(5_000, 1_000)], &[(5_000, 9_000)]), []);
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
        let segment = SegmentDone { video, video_start: 1000.5, tracks: vec![track] };
        let out = tmp.path().join("out.mp4");
        mux(&ffmpeg, &segment, &segment.tracks, false, &[], &out).unwrap();

        let info = describe(&ffmpeg, &out);
        assert!(info.contains("Video: h264") && info.contains("Audio: aac"), "{info}");
        let ms = convert::probe_duration_ms(&ffmpeg, &out).unwrap();
        assert!((1900..2200).contains(&ms), "{ms} ms");
    }

    #[test]
    fn assemble_joins_paused_segments_and_marks_the_join() {
        let Some(ffmpeg) = test_ffmpeg() else { return };
        let tmp = tempfile::tempdir().unwrap();
        let clip = |name: &str| {
            let video = tmp.path().join(name);
            let ok = Command::new(&ffmpeg)
                .args(["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=size=320x240:rate=30:duration=2"])
                .args(H264)
                .arg(&video)
                .status()
                .unwrap();
            assert!(ok.success());
            video
        };
        let pcm = tmp.path().join("system.f32");
        let tone: Vec<u8> = (0..48000 * 2).flat_map(|_| [0.1f32, 0.1]).flat_map(f32::to_le_bytes).collect();
        fs::write(&pcm, tone).unwrap();
        let track = Track { path: pcm, sample_rate: 48000, channels: 2, started: UNIX_EPOCH + Duration::from_secs(1000) };
        // The second segment lost its sound: it is joined with silence.
        let finished = Finished {
            work: tmp.path().into(),
            segments: vec![
                SegmentDone { video: clip("video.mkv"), video_start: 1000.0, tracks: vec![track] },
                SegmentDone { video: clip("video-1.mkv"), video_start: 2000.0, tracks: vec![] },
            ],
            pauses_ms: vec![32_000],
            warnings: vec![],
        };
        let out = tmp.path().join("out.mp4");
        assemble(&ffmpeg, &finished, &[("title", "AX-1".to_string())], &out, true).unwrap();
        let info = describe(&ffmpeg, &out);
        assert!(info.contains("Video: h264") && info.contains("Audio: aac"), "{info}");
        let ms = convert::probe_duration_ms(&ffmpeg, &out).unwrap();
        assert!((3800..4300).contains(&ms), "{ms} ms");
        let note = convert::probe_tag(&ffmpeg, &out, "description").unwrap_or_default();
        let pauses = parse_pause_note(&note);
        assert_eq!(pauses.len(), 1, "{note}");
        assert!((1900..2200).contains(&pauses[0].0) && pauses[0].1 == 32_000, "{note}");
        assert_eq!(convert::probe_tag(&ffmpeg, &out, "title").as_deref(), Some("AX-1"));
    }

    /// Grabs the real screen, paused once, without sound: `cargo test paused_recording -- --ignored`.
    #[test]
    #[ignore]
    fn a_paused_recording_skips_the_pause() {
        let ffmpeg = test_ffmpeg().expect("FFmpeg sidecar");
        let tmp = tempfile::tempdir().unwrap();
        let options = Options {
            region: Region { x: 0, y: 0, width: 320, height: 240 },
            fps: 30,
            microphone: false,
            microphone_name: None,
            system_audio: false,
        };
        let mut rec = Recording::start(&ffmpeg, &options, tmp.path().join("work")).unwrap();
        thread::sleep(Duration::from_millis(1500));
        let segment = rec.pause().expect("was recording");
        assert!(rec.pause().is_none(), "already paused");
        rec.add_done(segment.finish());
        thread::sleep(Duration::from_millis(2000));
        let next = rec.next_segment().expect("paused");
        rec.resume(next.start()).unwrap();
        assert!(!rec.paused() && rec.pauses_ms[0] >= 1900, "{:?}", rec.pauses_ms);
        thread::sleep(Duration::from_millis(1500));
        let finished = rec.stop().unwrap();
        assert_eq!(finished.segments.len(), 2);
        let out = tmp.path().join("rec.mp4");
        assemble(&ffmpeg, &finished, &[], &out, true).unwrap();
        let ms = convert::probe_duration_ms(&ffmpeg, &out).unwrap();
        assert!((2500..3600).contains(&ms), "the 2 s pause is not in the video: {ms} ms");
        let pauses = parse_pause_note(&convert::probe_tag(&ffmpeg, &out, "description").unwrap_or_default());
        assert_eq!(pauses.len(), 1);
        assert!((1000..2200).contains(&pauses[0].0) && pauses[0].1 >= 1900, "{pauses:?}");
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
        assemble(&ffmpeg, &finished, &[], &out, true).unwrap();
        let info = describe(&ffmpeg, &out);
        eprintln!("{}", info.lines().filter(|l| l.contains("Stream") || l.contains("Duration")).collect::<Vec<_>>().join("\n"));
        assert!(info.contains("640x480"));
        let ms = convert::probe_duration_ms(&ffmpeg, &out).unwrap();
        assert!((1500..2600).contains(&ms), "{ms} ms");
    }
}
