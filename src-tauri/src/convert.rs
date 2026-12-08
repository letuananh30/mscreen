//! Exporting captures to other image formats and shrinking them losslessly, through the bundled FFmpeg.

use std::fs::{self, File};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;
use std::thread;

use serde::Serialize;

use crate::library::{files_for, write_atomic, Result};

const FFMPEG_EXE: &str = "ffmpeg.exe";
const MAX_WORKERS: usize = 4;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExportFormat {
    Png,
    Jpeg,
    Webp,
    WebpLossless,
    Avif,
    Bmp,
    Tiff,
}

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
        }
    }

    /// Encoder settings. Lossy ones are tuned for screenshots: full-resolution colour keeps small text sharp.
    fn ffmpeg_args(self) -> &'static [&'static str] {
        match self {
            Self::Png => &["-update", "1", "-c:v", "png", "-pred", "mixed", "-compression_level", "9"],
            Self::Jpeg => &["-update", "1", "-c:v", "mjpeg", "-q:v", "2", "-pix_fmt", "yuvj444p"],
            Self::Webp => &["-c:v", "libwebp", "-quality", "90", "-compression_level", "6"],
            Self::WebpLossless => &["-c:v", "libwebp", "-lossless", "1", "-quality", "100", "-compression_level", "6"],
            Self::Avif => &[
                "-c:v", "libaom-av1", "-still-picture", "1", "-crf", "18", "-cpu-used", "6", "-pix_fmt", "yuv444p", "-f",
                "avif",
            ],
            Self::Bmp => &["-update", "1", "-c:v", "bmp"],
            Self::Tiff => &["-update", "1", "-c:v", "tiff", "-compression_algo", "deflate"],
        }
    }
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

/// FFmpeg reading one image, without a console window flashing up.
fn ffmpeg_command(ffmpeg: &Path, input: &Path) -> Command {
    let mut cmd = Command::new(ffmpeg);
    cmd.args(["-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-i"])
        .arg(input)
        .args(["-frames:v", "1"])
        .stdin(Stdio::null())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

fn last_line(stderr: &[u8]) -> String {
    String::from_utf8_lossy(stderr).trim().lines().last().unwrap_or("").to_string()
}

/// Decodes any image FFmpeg understands (WebP, AVIF, TIFF…) for formats the image crate lacks.
pub fn decode_with_ffmpeg(ffmpeg: &Path, input: &Path) -> Result<image::DynamicImage> {
    let out = ffmpeg_command(ffmpeg, input)
        .args(["-f", "image2pipe", "-c:v", "png", "-"])
        .stdout(Stdio::piped())
        .output()
        .map_err(|e| format!("Could not start FFmpeg: {e}"))?;
    if !out.status.success() {
        return Err(format!("FFmpeg could not read {}: {}", input.display(), last_line(&out.stderr)));
    }
    image::load_from_memory(&out.stdout).map_err(|e| format!("Unreadable image: {e}"))
}

fn run_ffmpeg(ffmpeg: &Path, input: &Path, output: &Path, args: &[&str]) -> Result<()> {
    let out = ffmpeg_command(ffmpeg, input)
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
pub fn export(
    ffmpeg: &Path,
    images: &[PathBuf],
    format: ExportFormat,
    dest_for: impl Fn(&Path) -> PathBuf + Sync,
) -> ExportReport {
    let reserved = Mutex::new(Vec::new());
    let results = for_each_parallel(images, |image| {
        let stem = image.file_stem().unwrap_or_default().to_string_lossy().to_string();
        let dest = dest_for(image);
        if let Err(e) = fs::create_dir_all(&dest) {
            return Err(Failure { path: image.to_string_lossy().to_string(), error: format!("Could not create {}: {e}", dest.display()) });
        }
        let target = unique_target(&dest, &stem, format.extension(), &reserved);
        let done = match format {
            // Already a PNG: copy it byte for byte rather than re-encoding.
            ExportFormat::Png => fs::copy(image, &target).map(|_| ()).map_err(|e| format!("Could not copy: {e}")),
            _ => run_ffmpeg(ffmpeg, image, &target, format.ffmpeg_args()),
        };
        done.map(|()| target.to_string_lossy().to_string())
            .map_err(|error| Failure { path: image.to_string_lossy().to_string(), error })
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

fn decode_rgba(bytes: &[u8]) -> Result<image::RgbaImage> {
    image::load_from_memory(bytes).map(|i| i.to_rgba8()).map_err(|e| format!("Could not decode the image: {e}"))
}

/// Re-encodes one PNG at maximum compression. It is replaced only if every pixel decodes identically
/// and the file got smaller; its modified time is kept so the library order does not change.
/// Returns (size before, size after).
fn compress_png(ffmpeg: &Path, file: &Path, scratch: &Path) -> Result<(u64, u64)> {
    let before = fs::read(file).map_err(|e| format!("Could not read {}: {e}", file.display()))?;
    let modified = fs::metadata(file).and_then(|m| m.modified()).ok();
    run_ffmpeg(ffmpeg, file, scratch, ExportFormat::Png.ffmpeg_args())?;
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
    write_atomic(file, &after)?;
    if let Some(t) = modified {
        let _ = File::options().write(true).open(file).and_then(|f| f.set_modified(t));
    }
    Ok((size(&before), size(&after)))
}

/// Losslessly shrinks each capture's image and its untouched original.
pub fn compress(ffmpeg: &Path, images: &[PathBuf]) -> CompressReport {
    let scratch_dir = std::env::temp_dir();
    let counter = AtomicUsize::new(0);
    let results = for_each_parallel(images, |image| {
        let f = files_for(image);
        let mut sizes = (0u64, 0u64);
        for file in [f.image, f.original].iter().filter(|p| p.is_file()) {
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::encode_png;
    use image::{Rgba, RgbaImage};

    /// The binary fetched by scripts/fetch-ffmpeg.ps1; tests that need it are skipped when it is absent.
    fn test_ffmpeg() -> Option<PathBuf> {
        let p = Path::new(env!("CARGO_MANIFEST_DIR")).join("binaries/ffmpeg-x86_64-pc-windows-msvc.exe");
        p.is_file().then_some(p)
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
    fn formats_parse_and_unknown_ones_are_rejected() {
        assert_eq!(ExportFormat::parse("webp-lossless").unwrap(), ExportFormat::WebpLossless);
        assert_eq!(ExportFormat::parse("jpeg").unwrap().extension(), "jpg");
        assert!(ExportFormat::parse("gif").is_err());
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

        let report = compress(&ffmpeg, std::slice::from_ref(&image));
        assert!(report.failed.is_empty(), "{:?}", report.failed);
        assert_eq!(report.compressed, 1);
        assert!(report.bytes_after < report.bytes_before);
        assert_eq!(decode_rgba(&fs::read(&image).unwrap()).unwrap(), original_pixels);
        assert_eq!(fs::metadata(&image).unwrap().modified().unwrap(), modified);

        // A second pass finds nothing more to gain and leaves the file alone.
        let again = compress(&ffmpeg, std::slice::from_ref(&image));
        assert_eq!((again.compressed, again.unchanged), (0, 1));
    }

    #[test]
    fn export_writes_every_format_and_lossless_webp_keeps_pixels() {
        let Some(ffmpeg) = test_ffmpeg() else { return };
        let tmp = tempfile::tempdir().unwrap();
        let image = sample_png(tmp.path(), "shot.png");
        let out = tmp.path().join("out").join("AX-1");
        for id in ["png", "jpeg", "webp", "webp-lossless", "avif", "bmp", "tiff"] {
            let report = export(&ffmpeg, std::slice::from_ref(&image), ExportFormat::parse(id).unwrap(), |_| out.clone());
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
