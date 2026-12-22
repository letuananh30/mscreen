//! Exporting captures and recordings to other formats, shrinking screenshots losslessly and trimming
//! videos, through the bundled FFmpeg.

use std::fs::{self, File};
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;

use serde::Serialize;

use crate::library::{files_for, is_video, write_atomic, Result};
use crate::soundtrack::VoicePiece;

const FFMPEG_EXE: &str = "ffmpeg.exe";
const MAX_WORKERS: usize = 4;

/// The error a job stopped by [`cancel`] reports; the UI tells it apart from a real failure.
pub const CANCELLED: &str = "Cancelled";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExportFormat {
    Png,
    Jpeg,
    Webp,
    WebpLossless,
    Avif,
    Bmp,
    Tiff,
    Mp4,
    Webm,
    Mkv,
    Mov,
    Gif,
}

/// H.264 through Windows' Media Foundation encoder: hardware when the GPU has one, and present on every
/// Windows 10/11 install, unlike x264, which the LGPL FFmpeg build leaves out.
/// Quality 95 lands within 1 dB PSNR of what 4:2:0 colour allows at all for screen text (quality 70 was
/// 3 dB below). High profile (100), and BT.709 tags so players do not guess the colours.
pub const H264: &[&str] = &[
    "-c:v", "h264_mf", "-pix_fmt", "nv12", "-rate_control", "quality", "-quality", "95", "-scenario",
    "display_remoting", "-profile:v", "100", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc",
    "bt709", "-color_range", "tv",
];

/// [`H264`] at another quality (1-100), for exports that trade quality for a smaller file.
pub fn h264_at(quality: u8) -> Vec<String> {
    let mut args: Vec<String> = H264.iter().map(|s| s.to_string()).collect();
    if let Some(i) = args.iter().position(|a| a == "-quality") {
        args[i + 1] = quality.clamp(1, 100).to_string();
    }
    args
}

/// Screen pixels (RGB) to the BT.709 4:2:0 the encoder takes, with accurate rounding and chroma.
pub const SCREEN_TO_BT709: &str =
    "scale=out_color_matrix=bt709:out_range=tv:flags=bicubic+accurate_rnd+full_chroma_int,format=nv12";

impl ExportFormat {
    pub fn parse(id: &str) -> Result<Self> {
        Ok(match id {
            "png" => Self::Png,
            "jpeg" => Self::Jpeg,
            "webp" => Self::Webp,
            "webp-lossless" => Self::WebpLossless,
            "avif" => Self::Avif,
            "bmp" => Self::Bmp,
            "tiff" => Self::Tiff,
            "mp4" => Self::Mp4,
            "webm" => Self::Webm,
            "mkv" => Self::Mkv,
            "mov" => Self::Mov,
            "gif" => Self::Gif,
            other => return Err(format!("Unknown export format “{other}”")),
        })
    }

    fn extension(self) -> &'static str {
        match self {
            Self::Png => "png",
            Self::Jpeg => "jpg",
            Self::Webp | Self::WebpLossless => "webp",
            Self::Avif => "avif",
            Self::Bmp => "bmp",
            Self::Tiff => "tiff",
            Self::Mp4 => "mp4",
            Self::Webm => "webm",
            Self::Mkv => "mkv",
            Self::Mov => "mov",
            Self::Gif => "gif",
        }
    }

    pub fn is_video(self) -> bool {
        matches!(self, Self::Mp4 | Self::Webm | Self::Mkv | Self::Mov | Self::Gif)
    }

    /// Encoder settings at `quality` percent (only lossy formats use it). Tuned for screenshots:
    /// full-resolution colour keeps small text sharp.
    fn ffmpeg_args(self, quality: u8) -> Vec<String> {
        let q = quality.clamp(1, 100);
        let lossy: Option<Vec<String>> = match self {
            Self::Jpeg => Some(
                ["-update", "1", "-c:v", "mjpeg", "-pix_fmt", "yuvj444p", "-q:v"]
                    .map(String::from)
                    .into_iter()
                    .chain([jpeg_qscale(q).to_string()])
                    .collect(),
            ),
            Self::Webp => Some(
                ["-c:v", "libwebp", "-compression_level", "6", "-quality"]
                    .map(String::from)
                    .into_iter()
                    .chain([q.to_string()])
                    .collect(),
            ),
            Self::Avif => Some(
                ["-c:v", "libaom-av1", "-still-picture", "1", "-cpu-used", "6", "-pix_fmt", "yuv444p", "-f", "avif", "-crf"]
                    .map(String::from)
                    .into_iter()
                    .chain([avif_crf(q).to_string()])
                    .collect(),
            ),
            Self::Webm => Some(
                [
                    "-map", "0:v", "-map", "0:a?", "-c:v", "libvpx-vp9", "-deadline", "good", "-cpu-used", "4", "-row-mt",
                    "1", "-b:v", "0", "-c:a", "libopus", "-b:a", "128k", "-crf",
                ]
                .map(String::from)
                .into_iter()
                .chain([vp9_crf(q).to_string()])
                .collect(),
            ),
            // Below 100 % the picture is re-encoded at that quality; the sound is already compact AAC.
            Self::Mp4 | Self::Mkv | Self::Mov if self.reencodes_at(q) => Some(
                ["-map", "0:v", "-map", "0:a?"]
                    .map(String::from)
                    .into_iter()
                    .chain(h264_at(q))
                    .chain(["-c:a", "copy"].map(String::from))
                    .chain(if self == Self::Mkv { vec![] } else { vec!["-movflags".into(), "+faststart".into()] })
                    .collect(),
            ),
            _ => None,
        };
        lossy.unwrap_or_else(|| self.fixed_args().iter().map(|s| s.to_string()).collect())
    }

    /// Recordings are H.264 already: at 100 % MP4, MKV and MOV keep that stream, below it they re-encode.
    fn reencodes_at(self, quality: u8) -> bool {
        matches!(self, Self::Mp4 | Self::Mkv | Self::Mov) && quality < 100
    }

    /// Lossless formats and container changes (MP4, MKV and MOV at 100 %): quality does not apply.
    fn fixed_args(self) -> &'static [&'static str] {
        match self {
            Self::Png => &["-update", "1", "-c:v", "png", "-pred", "mixed", "-compression_level", "9"],
            Self::Jpeg | Self::Webp | Self::Avif | Self::Webm => &[],
            Self::WebpLossless => &["-c:v", "libwebp", "-lossless", "1", "-quality", "100", "-compression_level", "6"],
            Self::Bmp => &["-update", "1", "-c:v", "bmp"],
            Self::Tiff => &["-update", "1", "-c:v", "tiff", "-compression_algo", "deflate"],
            // Recordings are MP4 (H.264 + AAC) already: MKV and MOV only change the container.
            Self::Mp4 => &["-map", "0", "-c", "copy", "-movflags", "+faststart"],
            Self::Mkv => &["-map", "0", "-c", "copy"],
            Self::Mov => &["-map", "0", "-c", "copy", "-movflags", "+faststart"],
            // One pass: the palette is built from the whole clip, then applied.
            Self::Gif => &[
                "-vf",
                "fps=12,scale='min(960,iw)':-2:flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4",
                "-loop", "0",
            ],
        }
    }
}

/// Bitrate of a video's picture in kbit/s, from FFmpeg's summary of the input.
pub fn probe_video_kbps(ffmpeg: &Path, input: &Path) -> Result<u64> {
    let out = command(ffmpeg)
        .args(["-nostdin", "-i"])
        .arg(input)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .output()
        .map_err(|e| format!("Could not start FFmpeg: {e}"))?;
    parse_video_kbps(&String::from_utf8_lossy(&out.stderr))
        .ok_or_else(|| format!("Could not read the bitrate of {}", input.display()))
}

/// The "N kb/s" of the first video stream, or else the whole file's bitrate.
fn parse_video_kbps(text: &str) -> Option<u64> {
    let kbps = |part: &str| part.trim().strip_suffix(" kb/s").and_then(|n| n.trim().parse::<u64>().ok());
    let stream = text.lines().find(|l| l.contains(" Video: ")).and_then(|l| l.split(", ").find_map(kbps));
    stream.or_else(|| text.split("bitrate: ").nth(1)?.lines().next().and_then(kbps)).filter(|k| *k > 0)
}

/// H.264 at `quality` percent of the recording's own bitrate, so 85 % gives a file about 85 % the
/// size, at the same size and frame rate. The encoder's VBR mode tracks the target closely at these
/// rates (measured on screen recordings: 80 % gave 72 %, 50 % gave 49 %).
pub fn h264_share(source_kbps: u64, quality: u8) -> Vec<String> {
    let kbps = (source_kbps * u64::from(quality.clamp(1, 100)) / 100).max(100);
    let mut args: Vec<String> = H264.iter().map(|s| s.to_string()).collect();
    if let Some(i) = args.iter().position(|a| a == "-quality") {
        args.drain(i..i + 2);
    }
    if let Some(i) = args.iter().position(|a| a == "-rate_control") {
        args[i + 1] = "u_vbr".into();
    }
    args.extend(["-b:v".into(), format!("{kbps}k"), "-maxrate".into(), format!("{kbps}k")]);
    args.extend(["-bufsize".into(), format!("{}k", kbps * 2)]);
    args
}

/// MJPEG's -q:v runs from 2 (best) to 31.
pub fn jpeg_qscale(quality: u8) -> u8 {
    (31.0 - quality.clamp(1, 100) as f64 * 0.29).round().clamp(2.0, 31.0) as u8
}

/// AV1 CRF: lower is better; 100 % → 10, 80 % → 20, 10 % → 55.
pub fn avif_crf(quality: u8) -> u8 {
    (10.0 + (100 - quality.clamp(1, 100)) as f64 * 0.5).round() as u8
}

/// VP9 CRF: 100 % → 15, 80 % → 24, 10 % → 56.
pub fn vp9_crf(quality: u8) -> u8 {
    (15.0 + (100 - quality.clamp(1, 100)) as f64 * 0.45).round().min(63.0) as u8
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Failure {
    pub path: String,
    pub error: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct ExportReport {
    pub written: Vec<String>,
    pub failed: Vec<Failure>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompressReport {
    /// Captures whose image or original got smaller.
    pub compressed: usize,
    /// Captures that were already as small as this method gets them.
    pub unchanged: usize,
    pub bytes_before: u64,
    pub bytes_after: u64,
    pub failed: Vec<Failure>,
}

/// The sidecar sits next to mscreen.exe, both in `tauri dev` and in the installed app.
pub fn locate_ffmpeg() -> Result<PathBuf> {
    let exe = std::env::current_exe().map_err(|e| format!("Could not locate mscreen.exe: {e}"))?;
    let path = exe.with_file_name(FFMPEG_EXE);
    if path.is_file() {
        Ok(path)
    } else {
        Err(format!("FFmpeg is missing ({} not found). Run scripts/fetch-ffmpeg.ps1, then rebuild.", path.display()))
    }
}

/// FFmpeg without a console window flashing up.
pub fn command(ffmpeg: &Path) -> Command {
    let mut cmd = Command::new(ffmpeg);
    cmd.arg("-hide_banner");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

/// FFmpeg reading `input`, reporting errors only. Image work adds `-frames:v 1` itself.
fn ffmpeg_command(ffmpeg: &Path, input: &Path) -> Command {
    let mut cmd = command(ffmpeg);
    cmd.args(["-loglevel", "error", "-nostdin", "-y", "-i"]).arg(input).stdin(Stdio::null()).stderr(Stdio::piped());
    cmd
}

pub fn last_line(stderr: &[u8]) -> String {
    String::from_utf8_lossy(stderr).trim().lines().last().unwrap_or("").to_string()
}

/// Decodes any image FFmpeg understands (WebP, AVIF, TIFF…) for formats the image crate lacks.
pub fn decode_with_ffmpeg(ffmpeg: &Path, input: &Path) -> Result<image::DynamicImage> {
    let out = ffmpeg_command(ffmpeg, input)
        .args(["-frames:v", "1", "-f", "image2pipe", "-c:v", "png", "-"])
        .stdout(Stdio::piped())
        .output()
        .map_err(|e| format!("Could not start FFmpeg: {e}"))?;
    if !out.status.success() {
        return Err(format!("FFmpeg could not read {}: {}", input.display(), last_line(&out.stderr)));
    }
    image::load_from_memory(&out.stdout).map_err(|e| format!("Unreadable image: {e}"))
}

/// Frames the thumbnail filter weighs against each other: about two seconds of a screen recording.
const THUMBNAIL_FRAMES: u32 = 60;

/// A still for a video's thumbnail: the frame most like the others among its first ones, so a black or
/// half-drawn first frame is passed over. A video shorter than that still gives its best frame.
pub fn video_thumbnail(ffmpeg: &Path, input: &Path) -> Result<image::DynamicImage> {
    let filter = format!("thumbnail=n={THUMBNAIL_FRAMES}");
    let out = ffmpeg_command(ffmpeg, input)
        .args(["-an", "-vf", &filter, "-frames:v", "1", "-f", "image2pipe", "-c:v", "png", "-"])
        .stdout(Stdio::piped())
        .output()
        .map_err(|e| format!("Could not start FFmpeg: {e}"))?;
    if !out.status.success() || out.stdout.is_empty() {
        return Err(format!("FFmpeg could not read {}: {}", input.display(), last_line(&out.stderr)));
    }
    image::load_from_memory(&out.stdout).map_err(|e| format!("Unreadable video frame: {e}"))
}

/// Height of one frame of a filmstrip, in pixels: twice the player's 40 px track, sharp on a HiDPI screen.
pub const FILMSTRIP_HEIGHT: u32 = 80;
/// Past this length a filmstrip is read from the keyframes only: decoding every frame of a long
/// recording would keep the track bare for a long while.
const FILMSTRIP_KEYFRAMES_FROM_MS: u64 = 120_000;

/// `count` frames of a video, evenly spaced over it, side by side in one JPEG: frame `k` shows the time
/// around `k / count` of the length. The player's timeline shows each one under the part it stands for.
pub fn video_filmstrip(ffmpeg: &Path, input: &Path, count: u32, output: &Path) -> Result<()> {
    let count = count.clamp(1, 200);
    let length = probe_duration_ms(ffmpeg, input)?.max(1) as f64 / 1000.0;
    let filter = format!("fps={:.6},scale=-2:{FILMSTRIP_HEIGHT},tile={count}x1", count as f64 / length);
    let mut cmd = command(ffmpeg);
    cmd.args(["-loglevel", "error", "-nostdin", "-y"]);
    if length * 1000.0 > FILMSTRIP_KEYFRAMES_FROM_MS as f64 {
        cmd.args(["-skip_frame", "nokey"]);
    }
    let out = cmd
        .arg("-i")
        .arg(input)
        .args(["-an", "-vf", &filter, "-frames:v", "1", "-q:v", "5"])
        .arg(output)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .output()
        .map_err(|e| format!("Could not start FFmpeg: {e}"))?;
    if out.status.success() && output.is_file() {
        return Ok(());
    }
    let _ = fs::remove_file(output);
    Err(format!("FFmpeg could not read {}: {}", input.display(), last_line(&out.stderr)))
}

fn run_ffmpeg(ffmpeg: &Path, input: &Path, output: &Path, args: &[&str]) -> Result<()> {
    let still = if is_video(input) { &[][..] } else { &["-frames:v", "1"][..] };
    let out = ffmpeg_command(ffmpeg, input)
        .args(still)
        .args(args)
        .arg(output)
        .stdout(Stdio::null())
        .output()
        .map_err(|e| format!("Could not start FFmpeg: {e}"))?;
    if out.status.success() && output.is_file() {
        return Ok(());
    }
    let _ = fs::remove_file(output);
    Err(format!("FFmpeg could not convert {}: {}", input.display(), last_line(&out.stderr)))
}

/// `run_ffmpeg`, telling `on_share` how far into a video FFmpeg is (0.0-1.0). Images, and videos whose
/// length cannot be read, run without reports. `cancel` kills FFmpeg mid-encode and cleans up.
fn run_ffmpeg_reporting(
    ffmpeg: &Path,
    input: &Path,
    output: &Path,
    args: &[&str],
    on_share: &dyn Fn(f64),
    cancel: &AtomicBool,
) -> Result<()> {
    let total_ms = if is_video(input) { probe_duration_ms(ffmpeg, input).ok().filter(|ms| *ms > 0) } else { None };
    let Some(total_ms) = total_ms else {
        return run_ffmpeg(ffmpeg, input, output, args);
    };
    let mut child = ffmpeg_command(ffmpeg, input)
        .args(args)
        .args(["-progress", "pipe:1", "-nostats"])
        .arg(output)
        .stdout(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Could not start FFmpeg: {e}"))?;
    crate::jobs::tie_to_app(&child);
    // Drained on its own thread so a full stderr pipe can never stall FFmpeg while stdout is read.
    let mut stderr_pipe = child.stderr.take();
    let stderr = thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(pipe) = stderr_pipe.as_mut() {
            let _ = pipe.read_to_end(&mut buf);
        }
        buf
    });
    if let Some(stdout) = child.stdout.take() {
        for line in BufReader::new(stdout).lines().map_while(std::io::Result::ok) {
            // FFmpeg writes progress every few hundred milliseconds, so this also polls the flag.
            if cancel.load(Ordering::SeqCst) {
                let _ = child.kill();
                break;
            }
            // "out_time_us=12345678"; FFmpeg's "out_time_ms" is in microseconds too.
            let us = line.strip_prefix("out_time_us=").or_else(|| line.strip_prefix("out_time_ms="));
            if let Some(us) = us.and_then(|v| v.trim().parse::<u64>().ok()) {
                on_share((us as f64 / 1000.0 / total_ms as f64).clamp(0.0, 1.0));
            }
        }
    }
    let status = child.wait().map_err(|e| format!("FFmpeg did not finish: {e}"))?;
    let stderr = stderr.join().unwrap_or_default();
    if cancel.load(Ordering::SeqCst) {
        let _ = fs::remove_file(output);
        return Err(CANCELLED.into());
    }
    if status.success() && output.is_file() {
        return Ok(());
    }
    let _ = fs::remove_file(output);
    Err(format!("FFmpeg could not convert {}: {}", input.display(), last_line(&stderr)))
}

/// Runs `job` over `items` on a few threads; FFmpeg's still-image encoders mostly use one core each.
fn for_each_parallel<T: Sync, R: Send>(items: &[T], job: impl Fn(&T) -> R + Sync) -> Vec<R> {
    let next = AtomicUsize::new(0);
    let results: Mutex<Vec<Option<R>>> = Mutex::new((0..items.len()).map(|_| None).collect());
    let workers = thread::available_parallelism().map_or(2, |n| n.get()).clamp(1, MAX_WORKERS).min(items.len().max(1));
    thread::scope(|s| {
        for _ in 0..workers {
            s.spawn(|| loop {
                let i = next.fetch_add(1, Ordering::SeqCst);
                let Some(item) = items.get(i) else { break };
                let r = job(item);
                results.lock().unwrap_or_else(|e| e.into_inner())[i] = Some(r);
            });
        }
    });
    results.into_inner().unwrap_or_else(|e| e.into_inner()).into_iter().flatten().collect()
}

/// `name.ext`, or `name-2.ext`… so an export never overwrites a file already in the folder.
fn unique_target(dir: &Path, stem: &str, ext: &str, reserved: &Mutex<Vec<PathBuf>>) -> PathBuf {
    let mut taken = reserved.lock().unwrap_or_else(|e| e.into_inner());
    let candidate = |n: u32| dir.join(if n == 1 { format!("{stem}.{ext}") } else { format!("{stem}-{n}.{ext}") });
    let path = (1..).map(candidate).find(|p| !p.exists() && !taken.contains(p)).expect("unbounded range");
    taken.push(path.clone());
    path
}

/// Writes each capture (as it looks with its annotations) in the chosen format, into the folder
/// `dest_for` names for it.
#[cfg(test)]
pub fn export(
    ffmpeg: &Path,
    images: &[PathBuf],
    format: ExportFormat,
    quality: u8,
    dest_for: impl Fn(&Path) -> PathBuf + Sync,
) -> ExportReport {
    export_with_progress(ffmpeg, images, format, quality, dest_for, |_| {}, &AtomicBool::new(false))
}

/// `export`, telling `progress` the share of the work done so far (0.0-1.0): every file counts the
/// same, and a video being encoded counts for as far as FFmpeg has got into it.
pub fn export_with_progress(
    ffmpeg: &Path,
    images: &[PathBuf],
    format: ExportFormat,
    quality: u8,
    dest_for: impl Fn(&Path) -> PathBuf + Sync,
    progress: impl Fn(f64) + Sync,
    cancel: &AtomicBool,
) -> ExportReport {
    let args = format.ffmpeg_args(quality);
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    let reserved = Mutex::new(Vec::new());
    let shares = Mutex::new(vec![0.0f64; images.len()]);
    let report_share = |i: usize, share: f64| {
        let done: f64 = {
            let mut s = shares.lock().unwrap_or_else(|e| e.into_inner());
            s[i] = share;
            s.iter().sum()
        };
        progress(done / images.len().max(1) as f64);
    };
    let indexed: Vec<(usize, &PathBuf)> = images.iter().enumerate().collect();
    let results = for_each_parallel(&indexed, |&(i, image)| {
        if cancel.load(Ordering::SeqCst) {
            return Err(Failure { path: image.to_string_lossy().to_string(), error: CANCELLED.into() });
        }
        let result =
            export_one(ffmpeg, image, format, quality, &args, &dest_for, &reserved, &|share| report_share(i, share), cancel);
        report_share(i, 1.0);
        result
    });
    let mut report = ExportReport::default();
    for r in results {
        match r {
            Ok(p) => report.written.push(p),
            Err(f) => report.failed.push(f),
        }
    }
    report
}

#[allow(clippy::too_many_arguments)]
fn export_one(
    ffmpeg: &Path,
    image: &Path,
    format: ExportFormat,
    quality: u8,
    args: &[&str],
    dest_for: &(impl Fn(&Path) -> PathBuf + Sync),
    reserved: &Mutex<Vec<PathBuf>>,
    on_share: &dyn Fn(f64),
    cancel: &AtomicBool,
) -> std::result::Result<String, Failure> {
    let fail = |error: String| Failure { path: image.to_string_lossy().to_string(), error };
    let stem = image.file_stem().unwrap_or_default().to_string_lossy().to_string();
    let dest = dest_for(image);
    if let Err(e) = fs::create_dir_all(&dest) {
        return Err(fail(format!("Could not create {}: {e}", dest.display())));
    }
    match (format.is_video(), is_video(image)) {
        (true, false) => return Err(fail("Video formats are for recordings, not screenshots".into())),
        (false, true) => return Err(fail("Image formats are for screenshots, not recordings".into())),
        _ => {}
    }
    let target = unique_target(&dest, &stem, format.extension(), reserved);
    let copy = || fs::copy(image, &target).map(|_| ()).map_err(|e| format!("Could not copy: {e}"));
    let reencode = format.reencodes_at(quality);
    // Below 100 % a recording keeps that share of its own bitrate; quality mode is the fallback when
    // FFmpeg cannot tell the bitrate.
    let share: Option<Vec<String>> = reencode.then(|| probe_video_kbps(ffmpeg, image).ok()).flatten().map(|kbps| {
        let mut a: Vec<String> = ["-map", "0:v", "-map", "0:a?"].map(String::from).to_vec();
        a.extend(h264_share(kbps, quality));
        a.extend(["-c:a", "copy"].map(String::from));
        if format != ExportFormat::Mkv {
            a.extend(["-movflags", "+faststart"].map(String::from));
        }
        a
    });
    let share_refs: Vec<&str>;
    let args = match &share {
        Some(v) => {
            share_refs = v.iter().map(String::as_str).collect();
            &share_refs[..]
        }
        None => args,
    };
    let done = match format {
        // Already in that format: copy it byte for byte rather than re-encoding.
        ExportFormat::Png => copy(),
        ExportFormat::Mp4 if !reencode => copy(),
        _ => run_ffmpeg_reporting(ffmpeg, image, &target, args, on_share, cancel).and_then(|()| {
            // A recording that is already compact can come out bigger: keep its own stream then.
            let len = |p: &Path| fs::metadata(p).map_or(0, |m| m.len());
            match format {
                _ if !reencode || len(&target) < len(image) => Ok(()),
                ExportFormat::Mp4 => copy(),
                _ => run_ffmpeg(ffmpeg, image, &target, format.fixed_args()),
            }
        }),
    };
    done.map(|()| target.to_string_lossy().to_string()).map_err(fail)
}

fn decode_rgba(bytes: &[u8]) -> Result<image::RgbaImage> {
    image::load_from_memory(bytes).map(|i| i.to_rgba8()).map_err(|e| format!("Could not decode the image: {e}"))
}

/// Re-encodes one PNG at maximum compression. It is replaced only if every pixel decodes identically
/// and the file got smaller; its modified time is kept so the library order does not change.
/// Returns (size before, size after).
fn compress_png(ffmpeg: &Path, file: &Path, scratch: &Path) -> Result<(u64, u64)> {
    let before = fs::read(file).map_err(|e| format!("Could not read {}: {e}", file.display()))?;
    let modified = fs::metadata(file).and_then(|m| m.modified()).ok();
    run_ffmpeg(ffmpeg, file, scratch, ExportFormat::Png.fixed_args())?;
    let after = fs::read(scratch).map_err(|e| format!("Could not read FFmpeg's output: {e}"));
    let _ = fs::remove_file(scratch);
    let after = after?;
    let size = |b: &[u8]| b.len() as u64;
    if after.len() >= before.len() {
        return Ok((size(&before), size(&before)));
    }
    if decode_rgba(&before)? != decode_rgba(&after)? {
        return Err(format!("FFmpeg changed the pixels of {}; left it untouched", file.display()));
    }
    // FFmpeg drops the text fields (ticket, time, caption): put them back. The window fields older
    // versions wrote stay dropped.
    let fields = crate::pngtext::read(&before);
    let fields: Vec<(&str, &str)> = fields
        .iter()
        .map(|(k, v)| (k.as_str(), v.as_str()))
        .filter(|(k, _)| *k != "mscreen:window" && *k != "mscreen:app")
        .collect();
    let after = if fields.is_empty() { after } else { crate::pngtext::write(&after, &fields) };
    if after.len() >= before.len() {
        return Ok((size(&before), size(&before)));
    }
    write_atomic(file, &after)?;
    if let Some(t) = modified {
        let _ = File::options().write(true).open(file).and_then(|f| f.set_modified(t));
    }
    Ok((size(&before), size(&after)))
}

/// Losslessly shrinks each capture's image and its untouched original.
pub fn compress(ffmpeg: &Path, images: &[PathBuf], cancel: &AtomicBool) -> CompressReport {
    let scratch_dir = std::env::temp_dir();
    let counter = AtomicUsize::new(0);
    let results = for_each_parallel(images, |image| {
        if cancel.load(Ordering::SeqCst) {
            return Err(Failure { path: image.to_string_lossy().to_string(), error: CANCELLED.into() });
        }
        let f = files_for(image);
        let mut sizes = (0u64, 0u64);
        // Lossless PNG optimisation only: a recording is already compressed video.
        let is_png = |p: &&PathBuf| p.is_file() && p.extension().is_some_and(|e| e.eq_ignore_ascii_case("png"));
        for file in [f.image, f.original].iter().filter(is_png) {
            let n = counter.fetch_add(1, Ordering::SeqCst);
            let scratch = scratch_dir.join(format!("mscreen-compress-{}-{n}.png", std::process::id()));
            let (b, a) = compress_png(ffmpeg, file, &scratch)
                .map_err(|error| Failure { path: image.to_string_lossy().to_string(), error })?;
            sizes = (sizes.0 + b, sizes.1 + a);
        }
        Ok::<_, Failure>(sizes)
    });
    let mut report = CompressReport::default();
    for r in results {
        match r {
            Ok((b, a)) => {
                report.bytes_before += b;
                report.bytes_after += a;
                if a < b {
                    report.compressed += 1;
                } else {
                    report.unchanged += 1;
                }
            }
            Err(f) => report.failed.push(f),
        }
    }
    report
}

/// Reads "Duration: HH:MM:SS.cc" from FFmpeg's description of the file.
pub fn probe_duration_ms(ffmpeg: &Path, input: &Path) -> Result<u64> {
    let out = command(ffmpeg)
        .args(["-nostdin", "-i"])
        .arg(input)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .output()
        .map_err(|e| format!("Could not start FFmpeg: {e}"))?;
    let text = String::from_utf8_lossy(&out.stderr);
    let stamp = text
        .split("Duration: ")
        .nth(1)
        .and_then(|rest| rest.split(',').next())
        .ok_or_else(|| format!("Could not read the length of {}", input.display()))?;
    parse_clock(stamp.trim()).ok_or_else(|| format!("Unexpected duration “{stamp}”"))
}

/// A tag of the file as a whole (title, description…), from FFmpeg's description of it.
pub fn probe_tag(ffmpeg: &Path, input: &Path, key: &str) -> Option<String> {
    let out = command(ffmpeg)
        .args(["-nostdin", "-i"])
        .arg(input)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .output()
        .ok()?;
    read_tag(&String::from_utf8_lossy(&out.stderr), key)
}

/// "    title           : AX-1" in the file's own Metadata block, before its first stream.
fn read_tag(description: &str, key: &str) -> Option<String> {
    let file = description.split("Stream #").next()?;
    file.lines().find_map(|line| {
        let (name, value) = line.split_once(':')?;
        (name.trim() == key).then(|| value.trim().to_string())
    })
}

/// "01:02:03.45" → milliseconds.
fn parse_clock(s: &str) -> Option<u64> {
    let mut parts = s.split(':');
    let (h, m, sec) = (parts.next()?.parse::<u64>().ok()?, parts.next()?.parse::<u64>().ok()?, parts.next()?);
    let sec: f64 = sec.parse().ok()?;
    Some((h * 3600 + m * 60) * 1000 + (sec * 1000.0).round() as u64)
}

/// Whether FFmpeg sees a sound track in the file.
pub fn has_audio(ffmpeg: &Path, input: &Path) -> bool {
    command(ffmpeg)
        .args(["-nostdin", "-i"])
        .arg(input)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .output()
        .is_ok_and(|o| String::from_utf8_lossy(&o.stderr).contains("Audio:"))
}

/// Sorts the parts to keep, merges the ones that touch or overlap and drops slivers shorter than a frame.
pub fn normalize_segments(segments: &[(u64, u64)]) -> Vec<(u64, u64)> {
    const MIN_MS: u64 = 20;
    let mut s: Vec<_> = segments.iter().copied().filter(|(a, b)| b > a).collect();
    s.sort();
    let mut out: Vec<(u64, u64)> = Vec::new();
    for (a, b) in s {
        match out.last_mut() {
            Some(last) if a <= last.1 => last.1 = last.1.max(b),
            _ => out.push((a, b)),
        }
    }
    out.retain(|(a, b)| b - a >= MIN_MS);
    out
}

/// `trim`/`atrim` each part to keep, then `concat` them: one stream out, cut on exact frames.
#[cfg(test)]
pub fn segments_graph(segments: &[(u64, u64)], audio: bool) -> String {
    edit_graph(segments, audio, &[], None).0
}

/// Sound added to an edited copy (see `soundtrack`): voice-over pieces with their WAV files, and the
/// music file with its volume.
#[derive(Debug, Default)]
pub struct AddedSound {
    pub voices: Vec<(PathBuf, VoicePiece)>,
    pub music: Option<(PathBuf, f32)>,
}

/// Every sound the same way before it is mixed: amix and concat need them alike.
const SOUND_FORMAT: &str = "aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo";
/// The music fades out over the last this many milliseconds of the copy.
const MUSIC_FADE_MS: u64 = 2000;

/// The filter graph of an edited copy, and whether it has sound. Inputs: 0 the video, then one per voice
/// piece, then the music (looped). The voice pieces are laid on the recording's own timeline, `adelay`ed
/// to their place and mixed with its sound (`original`), before the cuts: they stay with the picture they
/// were spoken to. The music is laid over the result from its start and fades out at its end.
pub fn edit_graph(segments: &[(u64, u64)], original: bool, voices: &[VoicePiece], music: Option<f32>) -> (String, bool) {
    let secs = |ms: u64| format!("{:.3}", ms as f64 / 1000.0);
    let n = segments.len();
    let mut graph = String::new();
    // Where each part's sound comes from: the recording's own track, or the mix split once per part.
    let bed: Option<Box<dyn Fn(usize) -> String>> = if voices.is_empty() {
        original.then(|| Box::new(|_| "[0:a]".to_string()) as Box<dyn Fn(usize) -> String>)
    } else {
        let mut sources = String::new();
        if original {
            graph.push_str(&format!("[0:a]{SOUND_FORMAT}[orig];"));
            sources.push_str("[orig]");
        }
        for (k, p) in voices.iter().enumerate() {
            graph.push_str(&format!(
                "[{}:a]atrim=start={}:end={},asetpts=PTS-STARTPTS,{SOUND_FORMAT},adelay={}:all=1[voice{k}];",
                k + 1,
                secs(p.from_ms),
                secs(p.from_ms + p.len_ms),
                p.at_ms
            ));
            sources.push_str(&format!("[voice{k}]"));
        }
        let count = voices.len() + usize::from(original);
        let mix = if count > 1 { format!("amix=inputs={count}:duration=longest:normalize=0,") } else { String::new() };
        // Padded with silence, so a part after the last sound still has its full length of it.
        let outs: String = (0..n).map(|i| format!("[bed{i}]")).collect();
        graph.push_str(&format!("{sources}{mix}apad,asplit={n}{outs};"));
        Some(Box::new(|i| format!("[bed{i}]")))
    };
    let mut inputs = String::new();
    for (i, (a, b)) in segments.iter().enumerate() {
        graph.push_str(&format!("[0:v]trim=start={}:end={},setpts=PTS-STARTPTS[v{i}];", secs(*a), secs(*b)));
        inputs.push_str(&format!("[v{i}]"));
        if let Some(bed) = &bed {
            graph.push_str(&format!("{}atrim=start={}:end={},asetpts=PTS-STARTPTS[a{i}];", bed(i), secs(*a), secs(*b)));
            inputs.push_str(&format!("[a{i}]"));
        }
    }
    let joined = bed.is_some();
    let sound_out = match (joined, music.is_some()) {
        (false, _) => "",
        (true, false) => "[a]",
        (true, true) => "[joined]",
    };
    graph.push_str(&format!("{inputs}concat=n={n}:v=1:a={}[v]{sound_out}", u8::from(joined)));
    if let Some(volume) = music {
        let total: u64 = segments.iter().map(|(a, b)| b - a).sum();
        let fade = total.min(MUSIC_FADE_MS);
        graph.push_str(&format!(
            ";[{}:a]{SOUND_FORMAT},volume={volume:.2},atrim=end={},afade=t=out:st={}:d={},asetpts=PTS-STARTPTS[music];",
            voices.len() + 1,
            secs(total),
            secs(total - fade),
            secs(fade)
        ));
        graph.push_str(if joined { "[joined][music]amix=inputs=2:duration=first:normalize=0[a]" } else { "[music]anull[a]" });
    }
    (graph, joined || music.is_some())
}

/// Keeps the given parts of a video, in order, and drops the rest. Re-encoded, so every cut lands on
/// the exact frame rather than the nearest keyframe. `sound` false leaves the sound out. `on_share` hears
/// how much of the new video is written (0.0-1.0).
pub fn keep_segments(
    ffmpeg: &Path,
    input: &Path,
    segments: &[(u64, u64)],
    sound: bool,
    added: &AddedSound,
    output: &Path,
    on_share: &dyn Fn(f64),
    cancel: &AtomicBool,
) -> Result<()> {
    let segments = normalize_segments(segments);
    if segments.is_empty() {
        return Err("Nothing would be left of the video".into());
    }
    let total_ms: u64 = segments.iter().map(|(a, b)| b - a).sum();
    let original = sound && has_audio(ffmpeg, input);
    let pieces: Vec<VoicePiece> = added.voices.iter().map(|(_, p)| *p).collect();
    let (graph, audio) = edit_graph(&segments, original, &pieces, added.music.as_ref().map(|(_, v)| *v));
    let mut cmd = command(ffmpeg);
    cmd.args(["-loglevel", "error", "-nostdin", "-y", "-i"]).arg(input);
    for (wav, _) in &added.voices {
        cmd.arg("-i").arg(wav);
    }
    if let Some((music, _)) = &added.music {
        cmd.args(["-stream_loop", "-1", "-i"]).arg(music);
    }
    cmd.args(["-filter_complex", &graph, "-map", "[v]"])
        .args(if audio { &["-map", "[a]"][..] } else { &[][..] });
    // The pauses of a recording move with the cuts; the tags are copied from the input as they are.
    let pauses = probe_tag(ffmpeg, input, "description").map(|d| crate::record::parse_pause_note(&d)).unwrap_or_default();
    if !pauses.is_empty() {
        let kept = crate::record::remap_pauses(&pauses, &segments);
        cmd.arg("-metadata").arg(format!("description={}", crate::record::pause_note(&kept)));
    }
    cmd.args(H264)
        .args(["-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart"])
        .args(["-progress", "pipe:1", "-nostats"])
        .arg(output)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = cmd.spawn().map_err(|e| format!("Could not start FFmpeg: {e}"))?;
    crate::jobs::tie_to_app(&child);
    // Drained on its own thread so a full stderr pipe can never stall FFmpeg.
    let mut stderr_pipe = child.stderr.take();
    let stderr = thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(pipe) = stderr_pipe.as_mut() {
            let _ = pipe.read_to_end(&mut buf);
        }
        buf
    });
    // Read on its own thread too, so the loop below keeps polling the cancel flag between reports.
    let written_us = Arc::new(AtomicU64::new(0));
    let stdout_pipe = child.stdout.take();
    let reader = Arc::clone(&written_us);
    thread::spawn(move || {
        let Some(pipe) = stdout_pipe else { return };
        for line in BufReader::new(pipe).lines().map_while(std::io::Result::ok) {
            let us = line.strip_prefix("out_time_us=").or_else(|| line.strip_prefix("out_time_ms="));
            if let Some(us) = us.and_then(|v| v.trim().parse::<u64>().ok()) {
                reader.store(us, Ordering::SeqCst);
            }
        }
    });
    let report = || on_share((written_us.load(Ordering::SeqCst) as f64 / 1000.0 / total_ms as f64).clamp(0.0, 1.0));
    let bail = |mut child: std::process::Child, error: String| {
        let _ = child.kill();
        let _ = child.wait();
        let _ = fs::remove_file(output);
        Err(error)
    };
    let status = loop {
        if cancel.load(Ordering::SeqCst) {
            return bail(child, CANCELLED.into());
        }
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => {
                report();
                thread::sleep(std::time::Duration::from_millis(150));
            }
            Err(e) => return bail(child, format!("FFmpeg did not finish: {e}")),
        }
    };
    let stderr = stderr.join().unwrap_or_default();
    if status.success() && output.is_file() {
        on_share(1.0);
        return Ok(());
    }
    let _ = fs::remove_file(output);
    Err(format!("FFmpeg could not cut {}: {}", input.display(), last_line(&stderr)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tags_are_read_from_the_file_not_its_streams() {
        let text = "Input #0, mov,mp4, from 'a.mp4':\n  Metadata:\n    title           : AX-1\n    description     : Paused at 1.000 s for 2.0 s\n  Duration: 00:00:04.00, start: 0.000000\n  Stream #0:0: Video: h264\n    Metadata:\n      handler_name    : VideoHandler\n      title           : stream\n";
        assert_eq!(read_tag(text, "title").as_deref(), Some("AX-1"));
        assert_eq!(read_tag(text, "description").as_deref(), Some("Paused at 1.000 s for 2.0 s"));
        assert_eq!(read_tag(text, "handler_name"), None);
        assert_eq!(read_tag(text, "comment"), None);
    }
    use crate::library::encode_png;
    use image::{Rgba, RgbaImage};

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

    /// Mean channel value, 0 (black) to 255 (white).
    fn brightness(img: &image::DynamicImage) -> u64 {
        let rgb = img.to_rgb8();
        rgb.pixels().map(|p| p.0.iter().map(|&c| c as u64).sum::<u64>()).sum::<u64>() / (rgb.pixels().len() as u64 * 3)
    }

    #[test]
    fn video_thumbnails_pass_over_a_black_start() {
        let Some(ffmpeg) = test_ffmpeg() else { return };
        let dir = tempfile::tempdir().unwrap();
        let make = |name: &str, black: &str, screen: &str| {
            let video = dir.path().join(name);
            let ok = Command::new(&ffmpeg)
                .args(["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i"])
                .arg(format!("color=black:size=160x120:rate=30:duration={black}"))
                .args(["-f", "lavfi", "-i"])
                .arg(format!("testsrc=size=160x120:rate=30:duration={screen}"))
                .args(["-filter_complex", "[0:v][1:v]concat=n=2:v=1:a=0", "-pix_fmt", "yuv420p"])
                .arg(&video)
                .status()
                .unwrap()
                .success();
            assert!(ok, "could not make the sample video");
            video
        };
        // Half a second of black, as a recording can start, then the screen.
        let video = make("rec.mp4", "0.5", "1.5");
        assert!(brightness(&decode_with_ffmpeg(&ffmpeg, &video).unwrap()) < 10, "the sample starts black");
        assert!(brightness(&video_thumbnail(&ffmpeg, &video).unwrap()) > 60, "the thumbnail shows the screen");
        // Shorter than the batch the filter weighs: it still gives a frame.
        let short = make("short.mp4", "0.1", "0.4");
        assert!(video_thumbnail(&ffmpeg, &short).is_ok());
    }

    fn sample_png(dir: &Path, name: &str) -> PathBuf {
        let img = RgbaImage::from_fn(320, 200, |x, y| {
            if (x / 16 + y / 16) % 2 == 0 { Rgba([30, 60, 200, 255]) } else { Rgba([240, 240, 240, 255]) }
        });
        let path = dir.join(name);
        fs::write(&path, encode_png(&img).unwrap()).unwrap();
        path
    }

    #[test]
    fn a_lower_percent_keeps_that_share_of_the_recording_bitrate() {
        let summary = "  Duration: 00:02:36.37, start: 0.000000, bitrate: 4009 kb/s
  Stream #0:0[0x1](und): Video: h264 (High) (avc1 / 0x31637661), yuv420p(tv, bt709/bt709/iec61966-2-1, progressive), 1918x1078, 3837 kb/s, SAR 1:1 DAR 137:77, 58.97 fps, 60 tbr, 16k tbn (default)";
        assert_eq!(parse_video_kbps(summary), Some(3837));
        assert_eq!(parse_video_kbps("  Duration: 00:00:03.00, start: 0.000000, bitrate: 512 kb/s"), Some(512));
        let args = h264_share(3837, 85).join(" ");
        assert!(args.contains("-rate_control u_vbr") && args.contains("-b:v 3261k") && !args.contains("-quality"), "{args}");
        assert!(!args.contains("scale") && !args.contains("fps="), "same size and frame rate: {args}");
    }

    #[test]
    fn formats_parse_and_unknown_ones_are_rejected() {
        assert_eq!(ExportFormat::parse("webp-lossless").unwrap(), ExportFormat::WebpLossless);
        assert_eq!(ExportFormat::parse("jpeg").unwrap().extension(), "jpg");
        assert!(ExportFormat::parse("heic").is_err());
        assert!(ExportFormat::parse("gif").unwrap().is_video() && !ExportFormat::parse("png").unwrap().is_video());
        assert_eq!(parse_clock("01:02:03.45"), Some(3_723_450));
    }

    #[test]
    fn videos_export_to_every_video_format_and_trim_to_the_frame() {
        let Some(ffmpeg) = test_ffmpeg() else { return };
        let tmp = tempfile::tempdir().unwrap();
        let video = tmp.path().join("rec.mp4");
        let ok = Command::new(&ffmpeg)
            .args(["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=size=320x240:rate=30:duration=3"])
            .args(["-f", "lavfi", "-i", "sine=frequency=440:duration=3"])
            .args(H264)
            .args(["-c:a", "aac", "-shortest"])
            .arg(&video)
            .status()
            .unwrap();
        assert!(ok.success());
        assert_eq!(probe_duration_ms(&ffmpeg, &video).unwrap() / 100, 30);

        let out = tmp.path().join("out");
        for id in ["mp4", "webm", "mkv", "mov", "gif"] {
            let report = export(&ffmpeg, std::slice::from_ref(&video), ExportFormat::parse(id).unwrap(), 80, |_| out.clone());
            assert!(report.failed.is_empty(), "{id}: {:?}", report.failed);
            let ms = probe_duration_ms(&ffmpeg, Path::new(&report.written[0])).unwrap();
            assert!((2800..3300).contains(&ms), "{id}: {ms} ms");
        }
        // Image formats refuse recordings, and the other way round.
        let wrong = export(&ffmpeg, std::slice::from_ref(&video), ExportFormat::Png, 80, |_| out.clone());
        assert_eq!(wrong.failed.len(), 1);

        // Keep 0-0.5 s and 1.5-3 s: the middle second is cut out.
        let cut = tmp.path().join("cut.mp4");
        let shares = Mutex::new(Vec::new());
        let on_share = |s: f64| shares.lock().unwrap().push(s);
        keep_segments(&ffmpeg, &video, &[(1500, 3000), (0, 500)], true, &AddedSound::default(), &cut, &on_share, &AtomicBool::new(false)).unwrap();
        let ms = probe_duration_ms(&ffmpeg, &cut).unwrap();
        assert!((1900..2150).contains(&ms), "cut to {ms} ms");
        assert!(has_audio(&ffmpeg, &cut));
        let shares = shares.into_inner().unwrap();
        assert!(shares.windows(2).all(|w| w[0] <= w[1]) && shares.last() == Some(&1.0), "{shares:?}");
        assert!(keep_segments(&ffmpeg, &video, &[(2000, 1000)], true, &AddedSound::default(), &cut, &|_| {}, &AtomicBool::new(false)).is_err());

        // A silent video is cut without an audio branch in the graph.
        let silent = tmp.path().join("silent.mp4");
        let ok = Command::new(&ffmpeg)
            .args(["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=size=160x120:rate=30:duration=2"])
            .args(H264)
            .arg(&silent)
            .status()
            .unwrap();
        assert!(ok.success() && !has_audio(&ffmpeg, &silent));
        keep_segments(&ffmpeg, &silent, &[(0, 400), (1200, 2000)], true, &AddedSound::default(), &cut, &|_| {}, &AtomicBool::new(false)).unwrap();
        let ms = probe_duration_ms(&ffmpeg, &cut).unwrap();
        assert!((1100..1300).contains(&ms), "silent cut to {ms} ms");
    }

    #[test]
    fn quality_maps_onto_each_encoder_scale() {
        // Each encoder's valid range, and whether a lower number means a better picture (all three do).
        let scales: [(&str, fn(u8) -> u8, std::ops::RangeInclusive<u8>); 3] = [
            ("jpeg q:v", jpeg_qscale, 2..=31),
            ("av1 crf", avif_crf, 0..=63),
            ("vp9 crf", vp9_crf, 0..=63),
        ];
        for (name, scale, valid) in scales {
            for q in 0..=u8::MAX {
                assert!(valid.contains(&scale(q)), "{name} at {q}% = {} is outside {valid:?}", scale(q));
            }
            for q in 10..100 {
                assert!(scale(q + 1) <= scale(q), "{name}: {}% ({}) is worse than {q}% ({})", q + 1, scale(q + 1), scale(q));
            }
            assert!(scale(100) < scale(10), "{name}: quality has an effect");
        }
        let webp = ExportFormat::Webp.ffmpeg_args(80).join(" ");
        assert!(webp.ends_with("-quality 80"), "{webp}");
        for lossless in [ExportFormat::Png, ExportFormat::WebpLossless, ExportFormat::Bmp, ExportFormat::Tiff] {
            assert_eq!(lossless.ffmpeg_args(10), lossless.ffmpeg_args(100), "{lossless:?}: lossless ignores quality");
        }
        let mp4 = ExportFormat::Mp4.ffmpeg_args(55).join(" ");
        assert!(mp4.contains("-c:v h264_mf") && mp4.contains("-quality 55 ") && mp4.contains("-c:a copy"), "{mp4}");
        assert!(mp4.ends_with("-movflags +faststart"), "{mp4}");
        assert!(!ExportFormat::Mkv.ffmpeg_args(55).join(" ").contains("faststart"));
        for container in [ExportFormat::Mp4, ExportFormat::Mkv, ExportFormat::Mov] {
            let copy = container.ffmpeg_args(100).join(" ");
            assert!(copy.contains("-c copy") && !copy.contains("h264_mf"), "{container:?} at 100 % keeps the stream: {copy}");
            let again = container.ffmpeg_args(99).join(" ");
            assert!(again.contains("h264_mf") && !again.contains("-c copy"), "{container:?} below 100 % re-encodes: {again}");
        }
        assert_eq!(h264_at(95), H264, "the recorder's own quality");
    }

    #[test]
    fn lower_quality_gives_smaller_videos_and_never_bigger_ones() {
        let Some(ffmpeg) = test_ffmpeg() else { return };
        let tmp = tempfile::tempdir().unwrap();
        let record = |name: &str, quality: u8| {
            let path = tmp.path().join(name);
            let ok = Command::new(&ffmpeg)
                .args(["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=30:duration=3"])
                .args(["-f", "lavfi", "-i", "sine=frequency=440:duration=3"])
                .args(h264_at(quality))
                .args(["-c:a", "aac", "-shortest"])
                .arg(&path)
                .status()
                .unwrap();
            assert!(ok.success());
            path
        };
        let export_one = |video: &Path, format: ExportFormat, q: u8| {
            let dir = tmp.path().join(format!("{format:?}-{q}"));
            let r = export(&ffmpeg, &[video.to_path_buf()], format, q, |_| dir.clone());
            assert!(r.failed.is_empty(), "{format:?} {q}: {:?}", r.failed);
            PathBuf::from(&r.written[0])
        };
        let size = |p: &Path| fs::metadata(p).unwrap().len();

        let rec = record("rec.mp4", 95);
        // 100 % keeps the recording byte for byte; lower re-encodes the picture smaller and keeps the sound.
        assert_eq!(fs::read(export_one(&rec, ExportFormat::Mp4, 100)).unwrap(), fs::read(&rec).unwrap());
        for format in [ExportFormat::Mp4, ExportFormat::Mkv, ExportFormat::Mov] {
            let out = export_one(&rec, format, 40);
            assert!(size(&out) < size(&rec), "{format:?}: 40% = {} B, recording = {} B", size(&out), size(&rec));
            assert!(has_audio(&ffmpeg, &out), "{format:?}");
        }
        // A recording already smaller than the re-encode is exported as it is, never bigger.
        let tiny = record("tiny.mp4", 10);
        let out = export_one(&tiny, ExportFormat::Mp4, 90);
        assert!(size(&out) <= size(&tiny), "{} B from a {} B recording", size(&out), size(&tiny));
    }

    #[test]
    fn lower_quality_gives_smaller_lossy_files() {
        let Some(ffmpeg) = test_ffmpeg() else { return };
        let tmp = tempfile::tempdir().unwrap();
        let image = sample_png(tmp.path(), "shot.png");
        // A photo-like picture, so the encoders have detail to throw away.
        let noisy = image::RgbaImage::from_fn(320, 200, |x, y| {
            let v = ((x * 7919 + y * 104729) % 251) as u8;
            image::Rgba([v, v.wrapping_mul(3), v.wrapping_mul(7), 255])
        });
        fs::write(&image, crate::library::encode_png(&noisy).unwrap()).unwrap();
        for format in [ExportFormat::Jpeg, ExportFormat::Webp, ExportFormat::Avif] {
            let size = |q: u8| {
                let dir = tmp.path().join(format!("{format:?}-{q}"));
                let r = export(&ffmpeg, std::slice::from_ref(&image), format, q, |_| dir.clone());
                assert!(r.failed.is_empty(), "{format:?} {q}: {:?}", r.failed);
                fs::metadata(&r.written[0]).unwrap().len()
            };
            let (high, low) = (size(95), size(40));
            assert!(low < high, "{format:?}: 40% = {low} B, 95% = {high} B");
        }
    }

    #[test]
    fn export_reports_progress_through_each_video() {
        let Some(ffmpeg) = test_ffmpeg() else { return };
        let tmp = tempfile::tempdir().unwrap();
        let video = tmp.path().join("rec.mp4");
        let ok = Command::new(&ffmpeg)
            .args(["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=30:duration=4"])
            .args(H264)
            .arg(&video)
            .status()
            .unwrap();
        assert!(ok.success());
        let seen = Mutex::new(Vec::new());
        let out = tmp.path().join("out");
        let report = export_with_progress(
            &ffmpeg,
            &[video.clone(), video.clone()],
            ExportFormat::Mp4,
            40,
            |_| out.clone(),
            |s| seen.lock().unwrap().push(s),
            &AtomicBool::new(false),
        );
        assert!(report.failed.is_empty() && report.written.len() == 2, "{report:?}");
        let seen = seen.into_inner().unwrap();
        assert!(seen.iter().any(|s| *s > 0.0 && *s < 1.0), "no report from inside a video: {seen:?}");
        assert!(seen.iter().all(|s| (0.0..=1.0).contains(s)));
        assert_eq!(seen.iter().cloned().fold(0.0, f64::max), 1.0);
    }

    #[test]
    fn segments_are_sorted_merged_and_joined() {
        assert_eq!(normalize_segments(&[(3000, 4000), (0, 1000), (900, 1500), (5000, 5010), (7000, 6000)]), vec![(0, 1500), (3000, 4000)]);
        let g = segments_graph(&[(0, 1500), (3000, 4000)], true);
        assert!(g.contains("[0:v]trim=start=0.000:end=1.500,setpts=PTS-STARTPTS[v0];"), "{g}");
        assert!(g.ends_with("[v0][a0][v1][a1]concat=n=2:v=1:a=1[v][a]"), "{g}");
        assert!(segments_graph(&[(0, 1000)], false).ends_with("[v0]concat=n=1:v=1:a=0[v]"));
    }

    #[test]
    fn export_targets_never_overwrite() {
        let tmp = tempfile::tempdir().unwrap();
        fs::write(tmp.path().join("shot.jpg"), b"x").unwrap();
        let reserved = Mutex::new(Vec::new());
        assert_eq!(unique_target(tmp.path(), "shot", "jpg", &reserved), tmp.path().join("shot-2.jpg"));
        assert_eq!(unique_target(tmp.path(), "shot", "jpg", &reserved), tmp.path().join("shot-3.jpg"));
    }

    #[test]
    fn compress_shrinks_without_changing_pixels_or_modified_time() {
        let Some(ffmpeg) = test_ffmpeg() else { return };
        let tmp = tempfile::tempdir().unwrap();
        let image = sample_png(tmp.path(), "a.png");
        let original_pixels = decode_rgba(&fs::read(&image).unwrap()).unwrap();
        let modified = fs::metadata(&image).unwrap().modified().unwrap();

        let report = compress(&ffmpeg, std::slice::from_ref(&image), &AtomicBool::new(false));
        assert!(report.failed.is_empty(), "{:?}", report.failed);
        assert_eq!(report.compressed, 1);
        assert!(report.bytes_after < report.bytes_before);
        assert_eq!(decode_rgba(&fs::read(&image).unwrap()).unwrap(), original_pixels);
        assert_eq!(fs::metadata(&image).unwrap().modified().unwrap(), modified);

        // A second pass finds nothing more to gain and leaves the file alone.
        let again = compress(&ffmpeg, std::slice::from_ref(&image), &AtomicBool::new(false));
        assert_eq!((again.compressed, again.unchanged), (0, 1));
    }

    #[test]
    fn export_writes_every_format_and_lossless_webp_keeps_pixels() {
        let Some(ffmpeg) = test_ffmpeg() else { return };
        let tmp = tempfile::tempdir().unwrap();
        let image = sample_png(tmp.path(), "shot.png");
        let out = tmp.path().join("out").join("AX-1");
        for id in ["png", "jpeg", "webp", "webp-lossless", "avif", "bmp", "tiff"] {
            let report = export(&ffmpeg, std::slice::from_ref(&image), ExportFormat::parse(id).unwrap(), 80, |_| out.clone());
            assert!(report.failed.is_empty(), "{id}: {:?}", report.failed);
            assert!(fs::metadata(&report.written[0]).unwrap().len() > 0, "{id}");
        }
        let webp = fs::read(out.join("shot-2.webp")).unwrap();
        let png = fs::read(&image).unwrap();
        // The image crate here only decodes PNG/JPEG/BMP, so compare through FFmpeg's raw RGBA output.
        let raw = |p: &Path| {
            Command::new(&ffmpeg)
                .args(["-hide_banner", "-loglevel", "error", "-i"])
                .arg(p)
                .args(["-f", "rawvideo", "-pix_fmt", "rgba", "-"])
                .output()
                .unwrap()
                .stdout
        };
        assert!(!webp.is_empty() && !png.is_empty());
        assert_eq!(raw(&out.join("shot-2.webp")), raw(&image));
        // Thumbnails of formats the image crate cannot read come through FFmpeg.
        for name in ["shot.webp", "shot.avif", "shot.tiff"] {
            let decoded = decode_with_ffmpeg(&ffmpeg, &out.join(name)).unwrap();
            assert_eq!((decoded.width(), decoded.height()), (320, 200), "{name}");
        }
    }
}
