//! Captures on disk. The folder tree is the source of truth:
//! `<root>/<ticket>/<stem>.png` is the annotated image and `<root>/<ticket>/.mscreen/<stem>.json` holds
//! the annotations and metadata. The untouched original, which still shows what a redaction hides, is
//! kept outside every ticket folder, in `<root>/.mscreen/originals/<ticket>/<stem>.orig.png`, so
//! zipping or sharing a ticket folder never hands it out.
//! New captures are named `<ticket>_<date>_<time>` so the name still says which ticket they belong to
//! once they are attached somewhere else.

use std::collections::hash_map::DefaultHasher;
use std::collections::HashMap;
use std::fs;
use std::hash::{Hash, Hasher};
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use crate::clock::{self, Moment};
use image::codecs::png::{CompressionType, FilterType, PngEncoder};
use image::{ExtendedColorType, ImageEncoder, RgbaImage};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

pub const INBOX_DIR: &str = "_inbox";
pub const META_DIR: &str = ".mscreen";
/// Exported copies, one sub-folder per ticket. Ticket names never start with "_", so it cannot clash.
pub const EXPORTS_DIR: &str = "_exports";
/// Where whiteboards were kept before boards were removed. Still reserved and skipped, so a folder left
/// there is never listed as a ticket and moves with the library.
pub const BOARDS_DIR: &str = "_boards";
/// Screen recordings live next to screenshots; they share the `.mscreen/<stem>.json` sidecar naming.
pub const VIDEO_EXT: &str = "mp4";
/// Under `<root>/.mscreen`: the originals of screenshots, one sub-folder per ticket folder.
pub const ORIGINALS_DIR: &str = "originals";
/// Under `<root>/.mscreen`: recordings in progress, so one cut short by a crash can be recovered.
pub const RECORDINGS_DIR: &str = "recordings";
const PNG_SIGNATURE: &[u8] = b"\x89PNG\r\n\x1a\n";
const MAX_TICKET_LEN: usize = 80;
const RENAME_ATTEMPTS: u64 = 8;

pub type Result<T> = std::result::Result<T, String>;

fn io_err(context: impl std::fmt::Display) -> impl FnOnce(std::io::Error) -> String {
    move |e| format!("{context}: {e}")
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureSource {
    pub kind: String,
    #[serde(default)]
    pub window_title: Option<String>,
    /// The program that owned the window, e.g. "chrome.exe".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub app_name: Option<String>,
}

/// Annotation shapes are owned by the UI; Rust stores them as opaque JSON and keeps unknown fields.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureDoc {
    pub version: u32,
    pub captured_at: String,
    pub source: CaptureSource,
    #[serde(default)]
    pub crop: Option<Value>,
    #[serde(default)]
    pub shapes: Vec<Value>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

impl CaptureDoc {
    pub fn new(source: CaptureSource, captured_at: Moment) -> Self {
        Self {
            version: 1,
            captured_at: clock::rfc3339(captured_at),
            source,
            crop: None,
            shapes: Vec::new(),
            extra: Map::new(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryItem {
    pub path: String,
    pub name: String,
    /// "image" or "video".
    pub kind: &'static str,
    /// Length of a video, from its sidecar.
    pub duration_ms: Option<u64>,
    pub ticket: Option<String>,
    pub modified_ms: u64,
    /// Bytes of the image or video, for the library's details view.
    pub size: u64,
    pub captured_at: Option<String>,
    pub window_title: Option<String>,
    /// What the capture shows, in the user's words.
    pub caption: Option<String>,
}

/// A file in the exports folder: a copy in another format, not a capture (no original, no annotations).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportItem {
    pub path: String,
    pub name: String,
    pub ticket: Option<String>,
    /// The sub-folder of the exports folder it sits in, as named on disk (`_inbox` or a ticket);
    /// `None` for a file directly in the exports folder.
    pub folder: Option<String>,
    /// Upper-case extension, e.g. "JPG".
    pub format: String,
    pub size: u64,
    pub modified_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TicketInfo {
    pub name: String,
    pub count: usize,
    pub modified_ms: u64,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct Listing {
    pub tickets: Vec<TicketInfo>,
    pub items: Vec<LibraryItem>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct CaptureFiles {
    pub image: PathBuf,
    pub original: PathBuf,
    pub doc: PathBuf,
}

pub struct LoadedCapture {
    pub files: CaptureFiles,
    pub doc: CaptureDoc,
    pub width: u32,
    pub height: u32,
    pub modified_ms: u64,
}

fn is_reserved_name(base: &str) -> bool {
    let upper = base.to_ascii_uppercase();
    matches!(upper.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || ((upper.starts_with("COM") || upper.starts_with("LPT"))
            && upper.len() == 4
            && upper.as_bytes()[3].is_ascii_digit()
            && upper.as_bytes()[3] != b'0')
}

/// Turns user input into a safe folder name. Mirrors `sanitizeTicket` in src/lib/ticket.ts.
pub fn sanitize_ticket(raw: &str) -> String {
    let replaced: String = raw
        .trim()
        .chars()
        .map(|c| if c.is_control() || "<>:\"/\\|?*".contains(c) { '-' } else { c })
        .take(MAX_TICKET_LEN)
        .collect();
    let name = replaced
        .trim_end_matches(['.', ' '])
        .trim_start_matches(['.', '_', ' '])
        .to_string();
    let base = name.split('.').next().unwrap_or_default();
    if is_reserved_name(base) { format!("T-{name}") } else { name }
}

pub fn ticket_dir(root: &Path, ticket: Option<&str>) -> PathBuf {
    match ticket {
        Some(t) if !t.is_empty() => root.join(t),
        _ => root.join(INBOX_DIR),
    }
}

pub fn ticket_of(image: &Path) -> Option<String> {
    let dir = image.parent()?.file_name()?.to_string_lossy().to_string();
    (dir != INBOX_DIR).then_some(dir)
}

/// `<root>/.mscreen/originals/<ticket folder>` for a ticket folder `<root>/<ticket folder>`.
fn originals_dir(ticket_dir: &Path) -> PathBuf {
    let root = ticket_dir.parent().unwrap_or_else(|| Path::new("."));
    root.join(META_DIR).join(ORIGINALS_DIR).join(ticket_dir.file_name().unwrap_or_default())
}

pub fn files_for(image: &Path) -> CaptureFiles {
    let dir = image.parent().unwrap_or_else(|| Path::new("."));
    let stem = image.file_stem().unwrap_or_default().to_string_lossy();
    CaptureFiles {
        image: image.to_path_buf(),
        original: originals_dir(dir).join(format!("{stem}.orig.png")),
        doc: dir.join(META_DIR).join(format!("{stem}.json")),
    }
}

/// Where earlier versions kept the original: inside the ticket folder, next to the sidecar.
fn legacy_original(image: &Path) -> PathBuf {
    let dir = image.parent().unwrap_or_else(|| Path::new("."));
    let stem = image.file_stem().unwrap_or_default().to_string_lossy();
    dir.join(META_DIR).join(format!("{stem}.orig.png"))
}

/// Moves this capture's original out of its ticket folder if an earlier version left it there.
fn adopt_legacy_original(image: &Path) {
    let (legacy, current) = (legacy_original(image), files_for(image).original);
    if legacy.exists() && !current.exists() {
        if let Some(dir) = current.parent() {
            let _ = fs::create_dir_all(dir);
        }
        let _ = move_file(&legacy, &current);
    }
}

/// Moves originals still kept inside ticket folders to the originals folder. Returns how many moved.
pub fn migrate_originals(root: &Path) -> usize {
    let Ok(entries) = fs::read_dir(root) else { return 0 };
    let mut moved = 0;
    for dir in entries.flatten().map(|e| e.path()).filter(|p| p.is_dir()) {
        let Ok(files) = fs::read_dir(dir.join(META_DIR)) else { continue };
        for file in files.flatten().map(|f| f.path()) {
            let name = file.file_name().unwrap_or_default().to_string_lossy().to_string();
            let Some(stem) = name.strip_suffix(".orig.png") else { continue };
            let target = originals_dir(&dir).join(&name);
            if target.exists() || fs::create_dir_all(originals_dir(&dir)).is_err() {
                continue;
            }
            if move_file(&file, &target).is_ok() {
                moved += 1;
            } else {
                eprintln!("mscreen: could not move the original of {stem} out of {}", dir.display());
            }
        }
    }
    moved
}

/// `<ticket>_<date>_<time>`, or just the date and time in the Inbox.
fn capture_stem(ticket: Option<&str>, now: Moment) -> String {
    let time = clock::file_stamp(now);
    match ticket.filter(|t| !t.is_empty()) {
        Some(t) => format!("{t}_{time}"),
        None => time,
    }
}

/// The name a capture takes when it moves from one ticket to another: the old ticket prefix goes,
/// the new one is put in front. Other names (typed by the user) get the new prefix too.
fn retag_stem(stem: &str, from: Option<&str>, to: Option<&str>) -> String {
    let bare = from.and_then(|t| stem.strip_prefix(&format!("{t}_"))).unwrap_or(stem);
    match to {
        Some(t) if !bare.starts_with(&format!("{t}_")) => format!("{t}_{bare}"),
        _ => bare.to_string(),
    }
}

/// Writes the capture's ticket, time and caption into its PNG. The source window and app stay in the
/// sidecar only: window titles name documents and mail subjects, and the PNG is what leaves the
/// machine. The empty values scrub the fields that older versions wrote.
fn tag_png(image: &Path, png: &[u8], doc: &CaptureDoc) -> Vec<u8> {
    let ticket = ticket_of(image).unwrap_or_default();
    let caption = doc.extra.get("caption").and_then(Value::as_str).unwrap_or_default();
    crate::pngtext::write(
        png,
        &[
            ("Title", &ticket),
            ("Creation Time", &doc.captured_at),
            ("Description", caption),
            ("Software", "mscreen"),
            ("mscreen:window", ""),
            ("mscreen:app", ""),
        ],
    )
}

/// PNG text keys older versions wrote; no longer written, and scrubbed from existing files once.
const WINDOW_TAG_KEYS: [&str; 2] = ["mscreen:window", "mscreen:app"];

/// Removes the source-window fields from every PNG under `root` (captures, originals and exports):
/// they named window titles invisibly in files that get attached to tickets. Returns how many
/// files were rewritten.
pub fn strip_window_tags(root: &Path) -> usize {
    fn walk(dir: &Path, hits: &mut usize) {
        let Ok(entries) = fs::read_dir(dir) else { return };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                walk(&path, hits);
            } else if path.extension().is_some_and(|e| e.eq_ignore_ascii_case("png")) {
                let Ok(png) = fs::read(&path) else { continue };
                if crate::pngtext::read(&png).iter().any(|(k, _)| WINDOW_TAG_KEYS.contains(&k.as_str())) {
                    let scrub: Vec<(&str, &str)> = WINDOW_TAG_KEYS.iter().map(|k| (*k, "")).collect();
                    if write_atomic(&path, &crate::pngtext::write(&png, &scrub)).is_ok() {
                        *hits += 1;
                    }
                }
            }
        }
    }
    let mut hits = 0;
    walk(root, &mut hits);
    hits
}

/// Rewrites the text fields of a capture's PNG from its sidecar, after a move or a rename.
fn retag_png(image: &Path) {
    if is_video(image) {
        return;
    }
    let (Ok(png), Some(doc)) = (fs::read(image), read_doc(&files_for(image).doc)) else { return };
    let _ = write_atomic(image, &tag_png(image, &png, &doc));
}

/// `base`, or `base-2`, `base-3`… so a new capture never overwrites an existing one.
/// Unique across screenshots and videos alike, since both use `<stem>.json` for their sidecar.
fn unique_stem(dir: &Path, base: &str) -> String {
    if !stem_taken(dir, base) {
        return base.to_string();
    }
    (2..).map(|n| format!("{base}-{n}")).find(|s| !stem_taken(dir, s)).expect("unbounded range")
}

/// Whether a screenshot, a video or a sidecar in `dir` already uses `stem`.
fn stem_taken(dir: &Path, stem: &str) -> bool {
    let f = files_for(&dir.join(format!("{stem}.png")));
    f.image.exists() || f.original.exists() || f.doc.exists() || dir.join(format!("{stem}.{VIDEO_EXT}")).exists()
}

/// The name the user typed, made safe for a file name with the same rules as a ticket folder.
pub(crate) fn new_stem(raw: &str) -> Result<String> {
    let stem = sanitize_ticket(raw);
    if stem.is_empty() { Err("The name is empty".into()) } else { Ok(stem) }
}

/// Renames a screenshot or video in its folder, with its original and JSON. Returns the new path.
/// A change of letter case alone is allowed, though Windows sees it as the same name.
pub fn rename_capture(image: &Path, raw: &str) -> Result<PathBuf> {
    if !is_capture_file(image) {
        return Err(format!("{} is not a capture", image.display()));
    }
    let stem = new_stem(raw)?;
    adopt_legacy_original(image);
    let old = image.file_stem().unwrap_or_default().to_string_lossy().to_string();
    if stem == old {
        return Ok(image.to_path_buf());
    }
    let dir = image.parent().ok_or("The capture has no folder")?;
    if stem.to_lowercase() != old.to_lowercase() && stem_taken(dir, &stem) {
        return Err(format!("“{stem}” is already used in this folder"));
    }
    let ext = image.extension().map(|e| e.to_string_lossy().to_string()).unwrap_or_else(|| "png".into());
    let (src, dst) = (files_for(image), files_for(&dir.join(format!("{stem}.{ext}"))));
    move_file(&src.image, &dst.image)?;
    for (from, to) in [(&src.original, &dst.original), (&src.doc, &dst.doc)] {
        if from.exists() {
            move_file(from, to)?;
        }
    }
    Ok(dst.image)
}

/// Renames a file of the exports folder in place, keeping its extension. Returns the new path.
pub fn rename_export(file: &Path, raw: &str) -> Result<PathBuf> {
    if !file.is_file() {
        return Err(format!("{} does not exist", file.display()));
    }
    let stem = new_stem(raw)?;
    let ext = file.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
    let target = file.with_file_name(format!("{stem}{ext}"));
    if target == file {
        return Ok(target);
    }
    let case_only = target.to_string_lossy().to_lowercase() == file.to_string_lossy().to_lowercase();
    if !case_only && target.exists() {
        return Err(format!("“{stem}{ext}” is already used in this folder"));
    }
    move_file(file, &target)?;
    Ok(target)
}

pub(crate) fn to_ms(t: SystemTime) -> u64 {
    t.duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

pub(crate) fn modified_ms(path: &Path) -> u64 {
    fs::metadata(path).and_then(|m| m.modified()).map(to_ms).unwrap_or(0)
}

/// Writes through a temporary file so a crash never leaves a half-written image or JSON behind.
/// The final rename is retried for a moment: antivirus scanners, Explorer previews and uploads
/// briefly lock files on Windows.
pub(crate) fn write_atomic(path: &Path, bytes: &[u8]) -> Result<()> {
    let mut tmp = path.as_os_str().to_owned();
    tmp.push(".tmp");
    let tmp = PathBuf::from(tmp);
    fs::write(&tmp, bytes).map_err(io_err(format!("Could not write {}", tmp.display())))?;
    let mut last_error = None;
    for attempt in 1..=RENAME_ATTEMPTS {
        match fs::rename(&tmp, path) {
            Ok(()) => return Ok(()),
            Err(e) => {
                last_error = Some(e);
                thread::sleep(Duration::from_millis(50 * attempt));
            }
        }
    }
    let _ = fs::remove_file(&tmp);
    Err(format!(
        "Could not save {}; it may be open in another program ({})",
        path.display(),
        last_error.map(|e| e.to_string()).unwrap_or_default()
    ))
}

/// Rename, or copy then delete when the destination is on another drive.
pub(crate) fn move_file(from: &Path, to: &Path) -> Result<()> {
    if fs::rename(from, to).is_ok() {
        return Ok(());
    }
    fs::copy(from, to).map_err(io_err(format!("Could not move {}", from.display())))?;
    fs::remove_file(from).map_err(io_err(format!("Copied, but could not remove {}", from.display())))
}

pub fn encode_png(img: &RgbaImage) -> Result<Vec<u8>> {
    let mut buf = Vec::new();
    PngEncoder::new_with_quality(Cursor::new(&mut buf), CompressionType::Fast, FilterType::Adaptive)
        .write_image(img.as_raw(), img.width(), img.height(), ExtendedColorType::Rgba8)
        .map_err(|e| format!("PNG encoding failed: {e}"))?;
    Ok(buf)
}

fn write_doc(path: &Path, doc: &CaptureDoc) -> Result<()> {
    let json = serde_json::to_vec_pretty(doc).map_err(|e| e.to_string())?;
    write_atomic(path, &json)
}

fn read_doc(path: &Path) -> Option<CaptureDoc> {
    serde_json::from_slice(&fs::read(path).ok()?).ok()
}

pub fn create_capture(
    root: &Path,
    ticket: Option<&str>,
    img: &RgbaImage,
    source: CaptureSource,
    now: Moment,
) -> Result<PathBuf> {
    write_new_capture(root, ticket, img, CaptureDoc::new(source, now), now)
}

/// A screenshot made by combining others (see combine.rs). It is a capture like any other, and its sidecar
/// names the screenshots it came from, which are left as they were.
pub fn create_combined(
    root: &Path,
    ticket: Option<&str>,
    img: &RgbaImage,
    title: Option<String>,
    sources: &[String],
    now: Moment,
) -> Result<PathBuf> {
    let mut doc = CaptureDoc::new(CaptureSource { kind: "combined".into(), window_title: title, app_name: None }, now);
    doc.extra.insert("combinedFrom".into(), Value::from(sources.to_vec()));
    write_new_capture(root, ticket, img, doc, now)
}

fn write_new_capture(root: &Path, ticket: Option<&str>, img: &RgbaImage, doc: CaptureDoc, now: Moment) -> Result<PathBuf> {
    let dir = ticket_dir(root, ticket);
    fs::create_dir_all(dir.join(META_DIR)).map_err(io_err(format!("Could not create {}", dir.display())))?;
    fs::create_dir_all(originals_dir(&dir)).map_err(io_err("Could not create the originals folder"))?;
    let stem = unique_stem(&dir, &capture_stem(ticket, now));
    let files = files_for(&dir.join(format!("{stem}.png")));
    let png = encode_png(img)?;
    write_atomic(&files.original, &png)?;
    write_atomic(&files.image, &tag_png(&files.image, &png, &doc))?;
    write_doc(&files.doc, &doc)?;
    Ok(files.image)
}

/// Loads a capture. A PNG dropped into the library by hand gets its original and JSON created here.
pub fn load(image: &Path) -> Result<LoadedCapture> {
    if !image.is_file() {
        return Err(format!("{} does not exist", image.display()));
    }
    let files = files_for(image);
    if let Some(meta) = files.doc.parent() {
        fs::create_dir_all(meta).map_err(io_err("Could not create the metadata folder"))?;
    }
    if !files.original.exists() {
        if let Some(meta) = files.original.parent() {
            fs::create_dir_all(meta).map_err(io_err("Could not create the originals folder"))?;
        }
        let legacy = legacy_original(image);
        if legacy.exists() {
            move_file(&legacy, &files.original)?;
        } else {
            fs::copy(image, &files.original).map_err(io_err("Could not keep a copy of the original"))?;
        }
    }
    let doc = match read_doc(&files.doc) {
        Some(doc) => doc,
        None => {
            let when = fs::metadata(image)
                .and_then(|m| m.modified())
                .map(clock::local)
                .unwrap_or_else(|_| clock::now());
            let doc = CaptureDoc::new(CaptureSource { kind: "import".into(), window_title: None, app_name: None }, when);
            write_doc(&files.doc, &doc)?;
            doc
        }
    };
    let (width, height) = image::image_dimensions(&files.original).map_err(|e| format!("Unreadable image: {e}"))?;
    Ok(LoadedCapture { modified_ms: modified_ms(image), files, doc, width, height })
}

pub fn save_doc(image: &Path, doc: &CaptureDoc) -> Result<()> {
    write_doc(&files_for(image).doc, doc)
}

pub fn save_png(image: &Path, bytes: &[u8]) -> Result<()> {
    if !bytes.starts_with(PNG_SIGNATURE) {
        return Err("The editor sent data that is not a PNG image".into());
    }
    match read_doc(&files_for(image).doc) {
        Some(doc) => write_atomic(image, &tag_png(image, bytes, &doc)),
        None => write_atomic(image, bytes),
    }
}

pub fn is_video(path: &Path) -> bool {
    path.extension().is_some_and(|e| e.eq_ignore_ascii_case(VIDEO_EXT))
}

fn is_capture_file(path: &Path) -> bool {
    path.is_file() && (path.extension().is_some_and(|e| e.eq_ignore_ascii_case("png")) || is_video(path))
}

/// Saves a finished screen recording into the ticket folder, with a sidecar holding its length.
pub fn create_video(
    root: &Path,
    ticket: Option<&str>,
    video: &Path,
    source: CaptureSource,
    now: Moment,
    duration_ms: u64,
) -> Result<PathBuf> {
    let dir = ticket_dir(root, ticket);
    fs::create_dir_all(dir.join(META_DIR)).map_err(io_err(format!("Could not create {}", dir.display())))?;
    let stem = unique_stem(&dir, &capture_stem(ticket, now));
    let target = dir.join(format!("{stem}.{VIDEO_EXT}"));
    move_file(video, &target)?;
    let mut doc = CaptureDoc::new(source, now);
    doc.extra.insert("durationMs".into(), Value::from(duration_ms));
    write_doc(&files_for(&target).doc, &doc)?;
    Ok(target)
}

/// A trimmed copy of a video next to it: `<stem>-<suffix>.mp4`, with a sidecar copied from the source.
pub fn add_video_variant(source_video: &Path, new_video: &Path, suffix: &str, duration_ms: u64) -> Result<PathBuf> {
    let dir = source_video.parent().ok_or("The video has no folder")?;
    let stem = source_video.file_stem().unwrap_or_default().to_string_lossy();
    let target = dir.join(format!("{}.{VIDEO_EXT}", unique_stem(dir, &format!("{stem}-{suffix}"))));
    move_file(new_video, &target)?;
    let mut doc = read_doc(&files_for(source_video).doc)
        .unwrap_or_else(|| CaptureDoc::new(CaptureSource { kind: "video".into(), window_title: None, app_name: None }, clock::now()));
    doc.extra.insert("durationMs".into(), Value::from(duration_ms));
    write_doc(&files_for(&target).doc, &doc)?;
    Ok(target)
}

pub fn list(root: &Path) -> Result<Listing> {
    let mut listing = Listing::default();
    let Ok(entries) = fs::read_dir(root) else {
        return Ok(listing);
    };
    let mut tickets: HashMap<String, TicketInfo> = HashMap::new();
    for entry in entries.flatten() {
        let dir = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        if !dir.is_dir() || name.starts_with('.') || name == EXPORTS_DIR || name == BOARDS_DIR {
            continue;
        }
        let ticket = (name != INBOX_DIR).then(|| name.clone());
        if let Some(t) = &ticket {
            tickets.insert(t.clone(), TicketInfo { name: t.clone(), count: 0, modified_ms: modified_ms(&dir) });
        }
        let Ok(files) = fs::read_dir(&dir) else { continue };
        for file in files.flatten() {
            let path = file.path();
            if !is_capture_file(&path) {
                continue;
            }
            let meta = file.metadata().ok();
            let modified = meta.as_ref().and_then(|m| m.modified().ok()).map(to_ms).unwrap_or(0);
            let doc = read_doc(&files_for(&path).doc);
            if let Some(info) = ticket.as_ref().and_then(|t| tickets.get_mut(t)) {
                info.count += 1;
                info.modified_ms = info.modified_ms.max(modified);
            }
            let video = is_video(&path);
            listing.items.push(LibraryItem {
                path: path.to_string_lossy().to_string(),
                name: path.file_stem().unwrap_or_default().to_string_lossy().to_string(),
                kind: if video { "video" } else { "image" },
                duration_ms: doc.as_ref().and_then(|d| d.extra.get("durationMs")).and_then(Value::as_u64),
                ticket: ticket.clone(),
                modified_ms: modified,
                size: meta.map(|m| m.len()).unwrap_or(0),
                captured_at: doc.as_ref().map(|d| d.captured_at.clone()),
                caption: doc
                    .as_ref()
                    .and_then(|d| d.extra.get("caption"))
                    .and_then(Value::as_str)
                    .filter(|c| !c.trim().is_empty())
                    .map(String::from),
                window_title: doc.and_then(|d| d.source.window_title),
            });
        }
    }
    listing.items.sort_by(|a, b| b.modified_ms.cmp(&a.modified_ms).then_with(|| b.name.cmp(&a.name)));
    listing.tickets = tickets.into_values().collect();
    listing.tickets.sort_by(|a, b| b.modified_ms.cmp(&a.modified_ms).then_with(|| a.name.cmp(&b.name)));
    Ok(listing)
}

/// Where the exports of a capture go: the exports folder named after the capture's ticket folder.
pub fn export_dir_for(root: &Path, image: &Path) -> PathBuf {
    let folder = image.parent().and_then(|d| d.file_name()).map(|n| n.to_os_string());
    root.join(EXPORTS_DIR).join(folder.unwrap_or_else(|| INBOX_DIR.into()))
}

fn export_item(path: &Path, folder: Option<&str>) -> Option<ExportItem> {
    let name = path.file_name()?.to_string_lossy().to_string();
    if name.starts_with('.') || name.ends_with(".tmp") {
        return None;
    }
    let meta = fs::metadata(path).ok().filter(|m| m.is_file())?;
    Some(ExportItem {
        path: path.to_string_lossy().to_string(),
        format: path.extension().map(|e| e.to_string_lossy().to_uppercase()).unwrap_or_default(),
        name,
        ticket: folder.filter(|f| *f != INBOX_DIR).map(String::from),
        folder: folder.map(String::from),
        size: meta.len(),
        modified_ms: meta.modified().map(to_ms).unwrap_or(0),
    })
}

/// Everything in the exports folder, newest first.
pub fn list_exports(root: &Path) -> Vec<ExportItem> {
    let mut items = Vec::new();
    let Ok(entries) = fs::read_dir(root.join(EXPORTS_DIR)) else {
        return items;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        if path.is_dir() {
            if name.starts_with('.') {
                continue;
            }
            let Ok(files) = fs::read_dir(&path) else { continue };
            items.extend(files.flatten().filter_map(|f| export_item(&f.path(), Some(&name))));
        } else if let Some(item) = export_item(&path, None) {
            items.push(item);
        }
    }
    items.sort_by(|a, b| b.modified_ms.cmp(&a.modified_ms).then_with(|| b.name.cmp(&a.name)));
    items
}

/// `dir/name`, or `dir/stem-2.ext`… whichever does not exist yet.
fn free_name(dir: &Path, name: &str) -> PathBuf {
    let first = dir.join(name);
    if !first.exists() {
        return first;
    }
    let p = Path::new(name);
    let stem = p.file_stem().unwrap_or_default().to_string_lossy();
    let ext = p.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
    (2..).map(|n| dir.join(format!("{stem}-{n}{ext}"))).find(|c| !c.exists()).expect("unbounded range")
}

/// Moves the exports folder along with the library, keeping its ticket sub-folders.
fn move_exports(old: &Path, new: &Path) -> Result<()> {
    let (from, to) = (old.join(EXPORTS_DIR), new.join(EXPORTS_DIR));
    for item in list_exports(old) {
        let src = PathBuf::from(&item.path);
        let rel_dir = src.parent().and_then(|d| d.strip_prefix(&from).ok()).unwrap_or(Path::new(""));
        let dest_dir = to.join(rel_dir);
        fs::create_dir_all(&dest_dir).map_err(io_err("Could not create the exports folder"))?;
        move_file(&src, &free_name(&dest_dir, &item.name))?;
    }
    if let Ok(entries) = fs::read_dir(&from) {
        for dir in entries.flatten().map(|e| e.path()).filter(|p| p.is_dir()) {
            let _ = fs::remove_dir(dir);
        }
    }
    let _ = fs::remove_dir(&from);
    Ok(())
}

pub fn create_ticket(root: &Path, raw: &str) -> Result<String> {
    let name = sanitize_ticket(raw);
    if name.is_empty() {
        return Err("The ticket name is empty".into());
    }
    if name.eq_ignore_ascii_case(INBOX_DIR) {
        return Err(format!("“{name}” is reserved"));
    }
    fs::create_dir_all(root.join(&name)).map_err(io_err("Could not create the ticket folder"))?;
    Ok(name)
}

/// Moves a capture with its original and JSON. Returns the new image path.
pub fn move_item(root: &Path, image: &Path, ticket: Option<&str>) -> Result<PathBuf> {
    move_capture_to(image, &ticket_dir(root, ticket))
}

fn move_capture_to(image: &Path, dest_dir: &Path) -> Result<PathBuf> {
    if image.parent() == Some(dest_dir) {
        return Ok(image.to_path_buf());
    }
    fs::create_dir_all(dest_dir.join(META_DIR)).map_err(io_err("Could not create the ticket folder"))?;
    fs::create_dir_all(originals_dir(dest_dir)).map_err(io_err("Could not create the originals folder"))?;
    adopt_legacy_original(image);
    let src = files_for(image);
    let from_ticket = ticket_of(image);
    let to_ticket = dest_dir.file_name().map(|n| n.to_string_lossy().to_string()).filter(|n| n != INBOX_DIR);
    let stem = image.file_stem().unwrap_or_default().to_string_lossy().to_string();
    let stem = retag_stem(&stem, from_ticket.as_deref(), to_ticket.as_deref());
    let ext = image.extension().map(|e| e.to_string_lossy().to_string()).unwrap_or_else(|| "png".into());
    let dst = files_for(&dest_dir.join(format!("{}.{ext}", unique_stem(dest_dir, &stem))));
    move_file(&src.image, &dst.image)?;
    for (from, to) in [(&src.original, &dst.original), (&src.doc, &dst.doc)] {
        if from.exists() {
            move_file(from, to)?;
        }
    }
    if from_ticket != to_ticket {
        retag_png(&dst.image);
    }
    Ok(dst.image)
}

fn same_dir(a: &Path, b: &Path) -> bool {
    match (a.canonicalize(), b.canonicalize()) {
        (Ok(x), Ok(y)) => x == y,
        _ => a == b,
    }
}

/// Moves every capture and ticket folder from `old` to `new`, merging into what `new` already holds.
/// Emptied ticket folders are removed; the old root folder itself is left in place.
pub fn move_library(old: &Path, new: &Path) -> Result<usize> {
    if !old.is_dir() || same_dir(old, new) {
        return Ok(0);
    }
    fs::create_dir_all(new).map_err(io_err(format!("Could not create {}", new.display())))?;
    let (old_c, new_c) = (
        old.canonicalize().map_err(io_err("The old library folder is missing"))?,
        new.canonicalize().map_err(io_err("The new library folder is missing"))?,
    );
    if new_c.starts_with(&old_c) || old_c.starts_with(&new_c) {
        return Err("The new library folder cannot be inside the old one, or the other way round".into());
    }
    migrate_originals(old);
    let listing = list(old)?;
    for t in &listing.tickets {
        fs::create_dir_all(new.join(&t.name)).map_err(io_err("Could not create the ticket folder"))?;
    }
    let total = listing.items.len();
    for (done, item) in listing.items.iter().enumerate() {
        move_capture_to(Path::new(&item.path), &ticket_dir(new, item.ticket.as_deref())).map_err(|e| {
            format!("Moved {done} of {total} captures, then stopped: {e}. The rest are still in {}", old.display())
        })?;
    }
    move_exports(old, new).map_err(|e| format!("Moved all captures, but not every export: {e}"))?;
    // Whiteboards left from the removed boards feature: the folder moves as it is, when nothing is in its way.
    let (boards_from, boards_to) = (old.join(BOARDS_DIR), new.join(BOARDS_DIR));
    if boards_from.is_dir() && !boards_to.exists() {
        let _ = fs::rename(&boards_from, &boards_to);
    }
    if let Ok(entries) = fs::read_dir(old) {
        for dir in entries.flatten().map(|e| e.path()).filter(|p| p.is_dir()) {
            let _ = fs::remove_dir(dir.join(META_DIR));
            let _ = fs::remove_dir(originals_dir(&dir));
            let _ = fs::remove_dir(&dir);
        }
    }
    let _ = fs::remove_dir(old.join(META_DIR).join(ORIGINALS_DIR));
    let _ = fs::remove_dir(old.join(META_DIR));
    Ok(total)
}

/// Sends the image and its sidecar files to the Recycle Bin.
pub fn delete_item(image: &Path) -> Result<()> {
    adopt_legacy_original(image);
    let f = files_for(image);
    let existing: Vec<PathBuf> = [f.image, f.original, f.doc].into_iter().filter(|p| p.exists()).collect();
    trash::delete_all(&existing).map_err(|e| format!("Could not move to the Recycle Bin: {e}"))
}

/// The folder of an existing ticket. Refuses the Inbox, the exports folder and anything outside the library.
fn ticket_folder(root: &Path, raw: &str) -> Result<PathBuf> {
    let name = sanitize_ticket(raw);
    if name.is_empty() || name != raw {
        return Err(format!("“{raw}” is not a ticket"));
    }
    if [INBOX_DIR, EXPORTS_DIR, BOARDS_DIR].iter().any(|d| name.eq_ignore_ascii_case(d)) {
        return Err(format!("“{name}” is reserved"));
    }
    let dir = root.join(&name);
    if !dir.is_dir() {
        return Err(format!("The ticket “{name}” does not exist"));
    }
    ensure_within(root, &dir)?;
    Ok(dir)
}

/// Sends a ticket folder, with its captures and their sidecars, to the Recycle Bin. Its exports stay.
pub fn delete_ticket(root: &Path, name: &str) -> Result<()> {
    let dir = ticket_folder(root, name)?;
    let originals = originals_dir(&dir);
    let mut targets = vec![dir];
    if originals.is_dir() {
        targets.push(originals);
    }
    trash::delete_all(&targets).map_err(|e| format!("Could not move the ticket to the Recycle Bin: {e}"))
}

/// Rejects paths outside the library, so the UI can only touch files it listed.
pub fn ensure_within(root: &Path, path: &Path) -> Result<()> {
    let root = root.canonicalize().map_err(io_err("The library folder is missing"))?;
    let target = path.canonicalize().map_err(io_err(format!("{} does not exist", path.display())))?;
    if target.starts_with(&root) {
        Ok(())
    } else {
        Err(format!("{} is outside the library", path.display()))
    }
}

/// `thumbnail_with` using the image crate alone.
#[cfg(test)]
pub fn thumbnail(cache_dir: &Path, image: &Path) -> Result<PathBuf> {
    thumbnail_with(cache_dir, image, |p| image::open(p).map_err(|e| format!("Unreadable image: {e}")))
}

/// Returns a cached JPEG thumbnail, creating it when the image changed since the last one.
/// The decoder is supplied: exports can be WebP, AVIF or TIFF, which need FFmpeg.
pub fn thumbnail_with(
    cache_dir: &Path,
    image: &Path,
    decode: impl FnOnce(&Path) -> Result<image::DynamicImage>,
) -> Result<PathBuf> {
    let meta = fs::metadata(image).map_err(io_err(format!("{} does not exist", image.display())))?;
    let mut h = DefaultHasher::new();
    image.hash(&mut h);
    meta.len().hash(&mut h);
    meta.modified().map(to_ms).unwrap_or(0).hash(&mut h);
    let out = cache_dir.join(format!("{:016x}.jpg", h.finish()));
    if out.exists() {
        // The modified time doubles as "last used", so pruning keeps thumbnails that are still shown.
        if let Ok(f) = fs::File::options().write(true).open(&out) {
            let _ = f.set_modified(SystemTime::now());
        }
        return Ok(out);
    }
    fs::create_dir_all(cache_dir).map_err(io_err("Could not create the thumbnail cache"))?;
    let img = decode(image)?;
    let thumb = img.thumbnail(480, 300).to_rgb8();
    let mut buf = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut buf, 82)
        .encode_image(&thumb)
        .map_err(|e| format!("Thumbnail encoding failed: {e}"))?;
    write_atomic(&out, &buf)?;
    Ok(out)
}

/// A video's filmstrip of `count` frames (`convert::video_filmstrip`), cached beside the thumbnails and
/// made again when the video changes. `make` writes it to the path it is given.
pub fn filmstrip_with(
    cache_dir: &Path,
    video: &Path,
    count: u32,
    make: impl FnOnce(&Path) -> Result<()>,
) -> Result<PathBuf> {
    let meta = fs::metadata(video).map_err(io_err(format!("{} does not exist", video.display())))?;
    let mut h = DefaultHasher::new();
    video.hash(&mut h);
    meta.len().hash(&mut h);
    meta.modified().map(to_ms).unwrap_or(0).hash(&mut h);
    count.hash(&mut h);
    let out = cache_dir.join(format!("strip-{:016x}.jpg", h.finish()));
    if out.exists() {
        if let Ok(f) = fs::File::options().write(true).open(&out) {
            let _ = f.set_modified(SystemTime::now());
        }
        return Ok(out);
    }
    fs::create_dir_all(cache_dir).map_err(io_err("Could not create the thumbnail cache"))?;
    // Written aside and moved in, so a strip cut short is never served as a whole one.
    let part = cache_dir.join(format!("strip-{:016x}.part.jpg", h.finish()));
    make(&part)?;
    fs::rename(&part, &out).map_err(io_err("Could not keep the filmstrip"))?;
    Ok(out)
}

/// Deletes thumbnails not shown for `max_age`; old versions of edited images end up here too.
pub fn prune_thumbnails(cache_dir: &Path, max_age: Duration, now: SystemTime) -> usize {
    let Ok(entries) = fs::read_dir(cache_dir) else {
        return 0;
    };
    entries
        .flatten()
        .filter(|e| e.path().extension().is_some_and(|x| x == "jpg"))
        .filter(|e| {
            let used = e.metadata().and_then(|m| m.modified()).unwrap_or(now);
            now.duration_since(used).unwrap_or_default() > max_age
        })
        .filter(|e| fs::remove_file(e.path()).is_ok())
        .count()
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::Rgba;

    fn when(sec: u8) -> Moment {
        time::Date::from_calendar_date(2026, time::Month::December, 8)
            .unwrap()
            .with_hms(14, 30, sec)
            .unwrap()
            .assume_offset(time::UtcOffset::from_hms(7, 0, 0).unwrap())
    }

    fn img(w: u32, h: u32) -> RgbaImage {
        RgbaImage::from_pixel(w, h, Rgba([10, 20, 30, 255]))
    }

    fn src(title: &str) -> CaptureSource {
        CaptureSource { kind: "region".into(), window_title: Some(title.into()), app_name: None }
    }

    #[test]
    fn strip_window_tags_scrubs_older_pngs_once() {
        let tmp = tempfile::tempdir().unwrap();
        let path = create_capture(tmp.path(), Some("AX-1"), &img(8, 8), src("Chrome"), when(9)).unwrap();
        // An older version's file: the window fields written back in.
        let old = crate::pngtext::write(
            &fs::read(&path).unwrap(),
            &[("mscreen:window", "Salary review - Outlook"), ("mscreen:app", "Outlook")],
        );
        fs::write(&path, old).unwrap();
        assert_eq!(strip_window_tags(tmp.path()), 1);
        assert_eq!(strip_window_tags(tmp.path()), 0, "a clean library is left alone");
        let fields = crate::pngtext::read(&fs::read(&path).unwrap());
        assert!(fields.iter().all(|(k, _)| k != "mscreen:window" && k != "mscreen:app"));
        assert!(fields.contains(&("Title".into(), "AX-1".into())), "the ticket stays");
    }

    #[test]
    fn sanitize_ticket_makes_safe_folder_names() {
        assert_eq!(sanitize_ticket("  AX-1234 "), "AX-1234");
        assert_eq!(sanitize_ticket("a/b:c*d"), "a-b-c-d");
        assert_eq!(sanitize_ticket("..hidden"), "hidden");
        assert_eq!(sanitize_ticket("_inbox"), "inbox");
        assert_eq!(sanitize_ticket("name. . "), "name");
        assert_eq!(sanitize_ticket("con"), "T-con");
        assert_eq!(sanitize_ticket("COM3.log"), "T-COM3.log");
        assert_eq!(sanitize_ticket("COM0"), "COM0");
        assert_eq!(sanitize_ticket("Lỗi đăng nhập"), "Lỗi đăng nhập");
        assert_eq!(sanitize_ticket("   "), "");
        assert_eq!(sanitize_ticket(&"x".repeat(200)).chars().count(), MAX_TICKET_LEN);
    }

    #[test]
    fn create_capture_writes_image_original_and_doc() {
        let tmp = tempfile::tempdir().unwrap();
        let path = create_capture(tmp.path(), Some("AX-1"), &img(40, 30), src("Chrome"), when(5)).unwrap();
        assert_eq!(path, tmp.path().join("AX-1").join("AX-1_2026-12-08_143005.png"));
        let f = files_for(&path);
        assert!(f.image.exists() && f.original.exists() && f.doc.exists());
        assert!(!f.original.starts_with(tmp.path().join("AX-1")), "the original stays out of the ticket folder");
        let fields = crate::pngtext::read(&fs::read(&path).unwrap());
        assert!(fields.contains(&("Title".into(), "AX-1".into())));
        assert!(fields.iter().all(|(k, _)| k != "mscreen:window" && k != "mscreen:app"), "window stays out of the PNG");
        let loaded = load(&path).unwrap();
        assert_eq!((loaded.width, loaded.height), (40, 30));
        assert_eq!(loaded.doc.source.window_title.as_deref(), Some("Chrome"));
        assert_eq!(ticket_of(&path).as_deref(), Some("AX-1"));
    }

    #[test]
    fn a_combined_screenshot_is_a_capture_that_names_its_sources() {
        let tmp = tempfile::tempdir().unwrap();
        let sources = vec!["AX-1_2026-12-08_143001".to_string(), "AX-1_2026-12-08_143002".to_string()];
        let path = create_combined(tmp.path(), Some("AX-1"), &img(20, 10), Some("Chrome + 1 more".into()), &sources, when(9))
            .unwrap();
        assert_eq!(path, tmp.path().join("AX-1").join("AX-1_2026-12-08_143009.png"));
        let loaded = load(&path).unwrap();
        assert_eq!((loaded.width, loaded.height), (20, 10));
        assert_eq!(loaded.doc.source.kind, "combined");
        assert_eq!(loaded.doc.source.window_title.as_deref(), Some("Chrome + 1 more"));
        assert_eq!(loaded.doc.extra.get("combinedFrom"), Some(&Value::from(sources)));
        let listed = list(tmp.path()).unwrap();
        assert_eq!(listed.items.len(), 1);
        assert_eq!(listed.items[0].kind, "image");
    }

    #[test]
    fn captures_in_the_same_second_get_distinct_names() {
        let tmp = tempfile::tempdir().unwrap();
        let a = create_capture(tmp.path(), None, &img(4, 4), src("a"), when(1)).unwrap();
        let b = create_capture(tmp.path(), None, &img(4, 4), src("b"), when(1)).unwrap();
        assert_eq!(a.file_name().unwrap(), "2026-12-08_143001.png");
        assert_eq!(b.file_name().unwrap(), "2026-12-08_143001-2.png");
        assert_eq!(ticket_of(&a), None);
    }

    #[test]
    fn doc_round_trip_keeps_shapes_and_unknown_fields() {
        let tmp = tempfile::tempdir().unwrap();
        let path = create_capture(tmp.path(), None, &img(4, 4), src("x"), when(2)).unwrap();
        let json = serde_json::json!({
            "version": 1,
            "capturedAt": "2026-12-08T14:30:02+07:00",
            "source": { "kind": "window", "windowTitle": "Slack" },
            "crop": { "x": 1, "y": 2, "width": 3, "height": 4 },
            "shapes": [{ "id": "a", "type": "arrow", "points": [0, 0, 5, 5] }],
            "futureField": { "keep": true }
        });
        let doc: CaptureDoc = serde_json::from_value(json.clone()).unwrap();
        save_doc(&path, &doc).unwrap();
        let back = serde_json::to_value(load(&path).unwrap().doc).unwrap();
        assert_eq!(back, json);
    }

    #[test]
    fn list_groups_by_ticket_and_skips_metadata() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        create_capture(root, Some("AX-1"), &img(4, 4), src("one"), when(1)).unwrap();
        create_capture(root, Some("AX-1"), &img(4, 4), src("two"), when(2)).unwrap();
        create_capture(root, None, &img(4, 4), src("inbox"), when(3)).unwrap();
        create_ticket(root, "AX-2").unwrap();
        fs::write(root.join("AX-1").join("half.png.tmp"), b"x").unwrap();
        fs::create_dir_all(root.join(".cache")).unwrap();

        let l = list(root).unwrap();
        assert_eq!(l.items.len(), 3);
        assert!(l.items.iter().all(|i| !i.path.contains(META_DIR)));
        let ax1 = l.tickets.iter().find(|t| t.name == "AX-1").unwrap();
        assert_eq!(ax1.count, 2);
        let ax2 = l.tickets.iter().find(|t| t.name == "AX-2").unwrap();
        assert_eq!(ax2.count, 0);
        assert_eq!(l.tickets.len(), 2, "inbox and dot-folders are not tickets");
        let inbox = l.items.iter().find(|i| i.ticket.is_none()).unwrap();
        assert_eq!(inbox.window_title.as_deref(), Some("inbox"));
        assert_eq!(inbox.size, fs::metadata(&inbox.path).unwrap().len());
        assert!(inbox.size > 0);
    }

    #[test]
    fn videos_are_listed_with_their_length_and_never_share_a_sidecar_with_a_screenshot() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let shot = create_capture(root, Some("AX-1"), &img(4, 4), src("shot"), when(7)).unwrap();
        let rec = tmp.path().join("rec.mp4");
        fs::write(&rec, b"mp4").unwrap();
        let video = create_video(root, Some("AX-1"), &rec, src("video"), when(7), 4200).unwrap();
        assert_eq!(video.file_name().unwrap(), "AX-1_2026-12-08_143007-2.mp4", "same second as the screenshot");
        assert!(!rec.exists());

        let l = list(root).unwrap();
        let v = l.items.iter().find(|i| i.kind == "video").unwrap();
        assert_eq!((v.duration_ms, v.window_title.as_deref()), (Some(4200), Some("video")));
        assert_eq!(l.items.iter().find(|i| i.kind == "image").unwrap().path, shot.to_string_lossy());

        let moved = move_item(root, &video, None).unwrap();
        assert_eq!(moved.extension().unwrap(), "mp4");
        assert!(files_for(&moved).doc.exists());

        let cut = tmp.path().join("cut.mp4");
        fs::write(&cut, b"cut").unwrap();
        let variant = add_video_variant(&moved, &cut, "trim", 1000).unwrap();
        assert_eq!(variant.file_name().unwrap(), "2026-12-08_143007-2-trim.mp4");
        let l = list(root).unwrap();
        let t = l.items.iter().find(|i| i.path == variant.to_string_lossy()).unwrap();
        assert_eq!((t.duration_ms, t.window_title.as_deref()), (Some(1000), Some("video")));
    }

    #[test]
    fn move_item_carries_sidecars_and_avoids_collisions() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let a = create_capture(root, None, &img(4, 4), src("a"), when(9)).unwrap();
        let existing = create_capture(root, Some("AX-9"), &img(4, 4), src("b"), when(9)).unwrap();

        let moved = move_item(root, &a, Some("AX-9")).unwrap();
        assert_eq!(moved.file_name().unwrap(), "AX-9_2026-12-08_143009-2.png");
        let fields = crate::pngtext::read(&fs::read(&moved).unwrap());
        assert!(fields.contains(&("Title".into(), "AX-9".into())), "the PNG names its new ticket");
        let f = files_for(&moved);
        assert!(f.image.exists() && f.original.exists() && f.doc.exists());
        assert!(!files_for(&a).doc.exists());
        assert!(existing.exists());
        assert_eq!(load(&moved).unwrap().doc.source.window_title.as_deref(), Some("a"));

        let back = move_item(root, &moved, None).unwrap();
        assert_eq!(ticket_of(&back), None);
    }

    #[test]
    fn originals_left_in_ticket_folders_move_out() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let shot = create_capture(root, Some("AX-3"), &img(4, 4), src("a"), when(4)).unwrap();
        let f = files_for(&shot);
        let legacy = legacy_original(&shot);
        move_file(&f.original, &legacy).unwrap();
        assert_eq!(migrate_originals(root), 1);
        assert!(f.original.exists() && !legacy.exists());

        // One missed by the migration is adopted when the capture is opened.
        move_file(&f.original, &legacy).unwrap();
        load(&shot).unwrap();
        assert!(f.original.exists() && !legacy.exists());
    }

    #[test]
    fn retag_stem_swaps_the_ticket_prefix() {
        assert_eq!(retag_stem("AX-1_2026-12-08_143001", Some("AX-1"), Some("AX-2")), "AX-2_2026-12-08_143001");
        assert_eq!(retag_stem("AX-1_2026-12-08_143001", Some("AX-1"), None), "2026-12-08_143001");
        assert_eq!(retag_stem("2026-12-08_143001", None, Some("AX-2")), "AX-2_2026-12-08_143001");
        assert_eq!(retag_stem("login bug", Some("AX-1"), Some("AX-2")), "AX-2_login bug");
        assert_eq!(retag_stem("AX-2_x", Some("AX-1"), Some("AX-2")), "AX-2_x");
    }

    #[test]
    fn loading_a_hand_copied_png_creates_its_sidecars() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("AX-7");
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("pasted.png");
        fs::write(&path, encode_png(&img(12, 8)).unwrap()).unwrap();

        let loaded = load(&path).unwrap();
        assert_eq!(loaded.doc.source.kind, "import");
        assert_eq!((loaded.width, loaded.height), (12, 8));
        assert!(files_for(&path).original.exists());
    }

    #[test]
    fn save_png_rejects_non_png_bytes() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("x.png");
        assert!(save_png(&path, b"not a png").is_err());
        assert!(!path.exists());
        save_png(&path, &encode_png(&img(2, 2)).unwrap()).unwrap();
        assert!(path.exists());
    }

    #[test]
    fn ensure_within_rejects_paths_outside_the_library() {
        let lib = tempfile::tempdir().unwrap();
        let other = tempfile::tempdir().unwrap();
        let inside = create_capture(lib.path(), None, &img(2, 2), src("a"), when(0)).unwrap();
        let outside = other.path().join("secret.png");
        fs::write(&outside, b"x").unwrap();
        assert!(ensure_within(lib.path(), &inside).is_ok());
        assert!(ensure_within(lib.path(), &outside).is_err());
        assert!(ensure_within(lib.path(), &lib.path().join("..").join(other.path().file_name().unwrap()).join("secret.png")).is_err());
    }

    #[test]
    fn thumbnail_is_cached_until_the_image_changes() {
        let lib = tempfile::tempdir().unwrap();
        let cache = tempfile::tempdir().unwrap();
        let path = create_capture(lib.path(), None, &img(1600, 1000), src("a"), when(0)).unwrap();
        let t1 = thumbnail(cache.path(), &path).unwrap();
        assert_eq!(image::image_dimensions(&t1).unwrap(), (480, 300));
        assert_eq!(thumbnail(cache.path(), &path).unwrap(), t1);
        save_png(&path, &encode_png(&img(800, 100)).unwrap()).unwrap();
        let t2 = thumbnail(cache.path(), &path).unwrap();
        assert_ne!(t1, t2);
    }

    #[test]
    fn move_library_merges_into_the_new_root_and_cleans_up() {
        let old = tempfile::tempdir().unwrap();
        let new = tempfile::tempdir().unwrap();
        create_capture(old.path(), Some("AX-1"), &img(4, 4), src("a"), when(1)).unwrap();
        create_capture(old.path(), None, &img(4, 4), src("b"), when(2)).unwrap();
        create_ticket(old.path(), "AX-empty").unwrap();
        let clash = create_capture(new.path(), Some("AX-1"), &img(4, 4), src("already there"), when(1)).unwrap();

        assert_eq!(move_library(old.path(), new.path()).unwrap(), 2);

        let l = list(new.path()).unwrap();
        assert_eq!(l.items.len(), 3);
        assert!(l.tickets.iter().any(|t| t.name == "AX-empty"), "empty tickets come along");
        assert!(clash.exists(), "an existing capture with the same name is kept");
        assert!(new.path().join("AX-1").join("AX-1_2026-12-08_143001-2.png").exists());
        assert!(!old.path().join(META_DIR).exists(), "the old originals folder is cleaned up");
        assert!(list(old.path()).unwrap().items.is_empty());
        assert!(!old.path().join("AX-1").exists(), "emptied ticket folders are removed");
        assert!(old.path().exists(), "the old root itself stays");
    }

    #[test]
    fn exports_are_listed_apart_from_captures_and_move_with_the_library() {
        let old = tempfile::tempdir().unwrap();
        let new = tempfile::tempdir().unwrap();
        let shot = create_capture(old.path(), Some("AX-1"), &img(8, 8), src("Chrome"), when(1)).unwrap();
        let dir = export_dir_for(old.path(), &shot);
        assert_eq!(dir, old.path().join(EXPORTS_DIR).join("AX-1"));
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("shot.jpg"), b"jpg").unwrap();
        fs::create_dir_all(old.path().join(EXPORTS_DIR).join(INBOX_DIR)).unwrap();
        fs::write(old.path().join(EXPORTS_DIR).join(INBOX_DIR).join("other.webp"), b"webp").unwrap();
        // A file already at the destination is kept; the moved one gets a new name.
        fs::create_dir_all(new.path().join(EXPORTS_DIR).join("AX-1")).unwrap();
        fs::write(new.path().join(EXPORTS_DIR).join("AX-1").join("shot.jpg"), b"keep").unwrap();

        let listing = list(old.path()).unwrap();
        assert_eq!(listing.tickets.iter().map(|t| t.name.as_str()).collect::<Vec<_>>(), ["AX-1"]);
        let exports = list_exports(old.path());
        assert_eq!(exports.len(), 2);
        let jpg = exports.iter().find(|e| e.name == "shot.jpg").unwrap();
        assert_eq!((jpg.ticket.as_deref(), jpg.format.as_str(), jpg.size), (Some("AX-1"), "JPG", 3));
        assert_eq!(jpg.folder.as_deref(), Some("AX-1"));
        let other = exports.iter().find(|e| e.name == "other.webp").unwrap();
        assert_eq!((other.ticket.as_deref(), other.folder.as_deref()), (None, Some(INBOX_DIR)));

        move_library(old.path(), new.path()).unwrap();
        assert!(!old.path().join(EXPORTS_DIR).exists());
        let ax = new.path().join(EXPORTS_DIR).join("AX-1");
        assert_eq!(fs::read(ax.join("shot.jpg")).unwrap(), b"keep");
        assert_eq!(fs::read(ax.join("shot-2.jpg")).unwrap(), b"jpg");
        assert_eq!(list_exports(new.path()).len(), 3);
    }

    #[test]
    fn rename_capture_takes_its_sidecars_and_refuses_used_names() {
        let root = tempfile::tempdir().unwrap();
        let shot = create_capture(root.path(), Some("AX-1"), &img(4, 4), src("Chrome"), when(1)).unwrap();
        let other = create_capture(root.path(), Some("AX-1"), &img(4, 4), src("Chrome"), when(2)).unwrap();

        // Unsafe characters are replaced, as in ticket names.
        let renamed = rename_capture(&shot, "  login: bug?  ").unwrap();
        assert_eq!(renamed, root.path().join("AX-1").join("login- bug-.png"));
        let f = files_for(&renamed);
        assert!(f.image.is_file() && f.original.is_file() && f.doc.is_file());
        let old = files_for(&shot);
        assert!(!old.image.exists() && !old.original.exists() && !old.doc.exists());

        let taken = other.file_stem().unwrap().to_string_lossy().to_string();
        assert!(rename_capture(&renamed, &taken).is_err());
        assert!(rename_capture(&renamed, "  ").is_err());
        // Same name: nothing to do. Another case of the same name: allowed.
        assert_eq!(rename_capture(&renamed, "login- bug-").unwrap(), renamed);
        let upper = rename_capture(&renamed, "LOGIN- BUG-").unwrap();
        assert_eq!(upper.file_name().unwrap(), "LOGIN- BUG-.png");
        assert!(files_for(&upper).doc.is_file());
        assert_eq!(list(root.path()).unwrap().items.len(), 2);

        // A video keeps its extension.
        let video_src = root.path().join("rec.mp4");
        fs::write(&video_src, b"mp4").unwrap();
        let source = CaptureSource { kind: "video".into(), window_title: None, app_name: None };
        let video = create_video(root.path(), None, &video_src, source, when(3), 1000).unwrap();
        let named = rename_capture(&video, "demo").unwrap();
        assert_eq!(named, root.path().join(INBOX_DIR).join("demo.mp4"));
        assert!(files_for(&named).doc.is_file());
    }

    #[test]
    fn rename_export_keeps_the_extension_and_refuses_used_names() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("shot.jpg");
        fs::write(&file, b"jpg").unwrap();
        fs::write(dir.path().join("taken.jpg"), b"x").unwrap();
        let renamed = rename_export(&file, "for ticket").unwrap();
        assert_eq!(renamed, dir.path().join("for ticket.jpg"));
        assert_eq!(fs::read(&renamed).unwrap(), b"jpg");
        assert!(rename_export(&renamed, "taken").is_err());
        assert_eq!(rename_export(&renamed, "FOR TICKET").unwrap(), dir.path().join("FOR TICKET.jpg"));
    }

    #[test]
    fn move_library_rejects_nested_folders_and_ignores_same_folder() {
        let old = tempfile::tempdir().unwrap();
        create_capture(old.path(), None, &img(4, 4), src("a"), when(1)).unwrap();
        assert!(move_library(old.path(), &old.path().join("inner")).is_err());
        assert_eq!(move_library(old.path(), old.path()).unwrap(), 0);
        assert_eq!(list(old.path()).unwrap().items.len(), 1);
    }

    #[test]
    fn ticket_folder_accepts_only_existing_tickets() {
        let tmp = tempfile::tempdir().unwrap();
        create_capture(tmp.path(), Some("AX-1"), &img(4, 4), src("a"), when(1)).unwrap();
        create_capture(tmp.path(), None, &img(4, 4), src("a"), when(2)).unwrap();
        fs::create_dir_all(tmp.path().join(EXPORTS_DIR)).unwrap();
        assert_eq!(ticket_folder(tmp.path(), "AX-1").unwrap(), tmp.path().join("AX-1"));
        for bad in ["", "AX-2", "_inbox", "_exports", "..", "../AX-1", "AX-1/.mscreen"] {
            assert!(ticket_folder(tmp.path(), bad).is_err(), "{bad} should be refused");
        }
    }

    #[test]
    fn prune_thumbnails_removes_only_unused_ones() {
        let cache = tempfile::tempdir().unwrap();
        let now = SystemTime::now();
        let old = cache.path().join("old.jpg");
        let fresh = cache.path().join("fresh.jpg");
        let other = cache.path().join("notes.txt");
        for p in [&old, &fresh, &other] {
            fs::write(p, b"x").unwrap();
        }
        let long_ago = now - Duration::from_secs(40 * 86_400);
        fs::File::options().write(true).open(&old).unwrap().set_modified(long_ago).unwrap();
        fs::File::options().write(true).open(&other).unwrap().set_modified(long_ago).unwrap();

        assert_eq!(prune_thumbnails(cache.path(), Duration::from_secs(30 * 86_400), now), 1);
        assert!(!old.exists() && fresh.exists() && other.exists());
    }

    /// Every file and folder under `dir` with its bytes (None for folders), to compare before and after.
    fn snapshot(dir: &Path) -> Vec<(PathBuf, Option<Vec<u8>>)> {
        fn walk(base: &Path, dir: &Path, out: &mut Vec<(PathBuf, Option<Vec<u8>>)>) {
            for entry in fs::read_dir(dir).unwrap().flatten() {
                let path = entry.path();
                let rel = path.strip_prefix(base).unwrap().to_path_buf();
                if path.is_dir() {
                    out.push((rel, None));
                    walk(base, &path, out);
                } else {
                    out.push((rel, Some(fs::read(&path).unwrap())));
                }
            }
        }
        let mut out = Vec::new();
        walk(dir, dir, &mut out);
        out.sort();
        out
    }

    #[test]
    fn lb_1_windows_device_names_are_reserved_in_any_letter_case() {
        let mut names: Vec<String> = ["CON", "PRN", "AUX", "NUL", "con", "Prn", "aUx", "nUl"].map(String::from).to_vec();
        for n in 1..=9 {
            names.push(format!("COM{n}"));
            names.push(format!("LPT{n}"));
            names.push(format!("com{n}"));
            names.push(format!("Lpt{n}"));
        }
        for name in names {
            assert!(is_reserved_name(&name), "{name} is a device name");
        }
    }

    #[test]
    fn lb_1_com0_lpt0_and_longer_or_shorter_lookalikes_are_not_reserved() {
        for name in ["COM0", "LPT0", "COM10", "LPT10", "COM", "LPT", "CO", "PR", "AU", "NU", "COM1A"] {
            assert!(!is_reserved_name(name), "{name} is not a device name");
        }
    }

    #[test]
    fn lb_2_ordinary_names_that_merely_contain_a_reserved_word_are_not_reserved() {
        for name in ["CONSOLE", "AUXILIARY", "COMX", "NULL", "PRINTER", "MYCON", "XNUL", "LPTX", "Lỗi đăng nhập"] {
            assert!(!is_reserved_name(name), "{name} is an ordinary name");
        }
    }

    #[test]
    fn lb_3_deleting_a_name_that_is_not_already_clean_is_refused_and_touches_nothing() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("lib");
        create_capture(&root, Some("AX-1"), &img(4, 4), src("a"), when(1)).unwrap();
        fs::create_dir_all(tmp.path().join("AX-1")).unwrap(); // a folder outside the library, reached by "../AX-1"
        let long = "x".repeat(MAX_TICKET_LEN + 20);
        fs::create_dir_all(root.join(&long)).unwrap();
        let before = snapshot(tmp.path());
        for bad in ["../AX-1", "AX-1/.mscreen", "AX-1/", "AX-1 ", "AX-1.", "a:b", "a?b", "con", long.as_str()] {
            assert!(delete_ticket(&root, bad).is_err(), "{bad:?} should be refused");
        }
        assert_eq!(snapshot(tmp.path()), before);
    }

    #[test]
    fn lb_4_the_inbox_exports_and_whiteboards_folders_cannot_be_deleted_even_when_they_exist() {
        let tmp = tempfile::tempdir().unwrap();
        create_capture(tmp.path(), None, &img(4, 4), src("a"), when(1)).unwrap();
        for dir in [EXPORTS_DIR, BOARDS_DIR] {
            fs::create_dir_all(tmp.path().join(dir)).unwrap();
            fs::write(tmp.path().join(dir).join("keep.txt"), b"keep").unwrap();
        }
        let before = snapshot(tmp.path());
        for name in [INBOX_DIR, EXPORTS_DIR, BOARDS_DIR] {
            assert!(tmp.path().join(name).is_dir(), "{name} exists");
            assert!(delete_ticket(tmp.path(), name).is_err(), "{name} should be refused");
            assert!(tmp.path().join(name).is_dir(), "{name} is still there");
        }
        assert_eq!(snapshot(tmp.path()), before);
    }

    #[test]
    fn lb_5_a_ticket_that_does_not_exist_is_refused_by_name_and_nothing_is_created() {
        let tmp = tempfile::tempdir().unwrap();
        create_capture(tmp.path(), Some("AX-1"), &img(4, 4), src("a"), when(1)).unwrap();
        let before = snapshot(tmp.path());
        let err = delete_ticket(tmp.path(), "AX-9").unwrap_err();
        assert!(err.contains("AX-9"), "the message names the ticket: {err}");
        assert!(!tmp.path().join("AX-9").exists());
        assert_eq!(snapshot(tmp.path()), before);
    }

    #[test]
    fn lb_6_a_refused_deletion_leaves_folders_captures_sidecars_and_exports_in_place() {
        let tmp = tempfile::tempdir().unwrap();
        let shot = create_capture(tmp.path(), Some("AX-1"), &img(4, 4), src("a"), when(1)).unwrap();
        create_capture(tmp.path(), None, &img(4, 4), src("b"), when(2)).unwrap();
        let exports = tmp.path().join(EXPORTS_DIR).join("AX-1");
        fs::create_dir_all(&exports).unwrap();
        fs::write(exports.join("shot.jpg"), b"export").unwrap();
        let before = snapshot(tmp.path());
        assert!(before.iter().any(|(p, _)| p.ends_with("shot.jpg")), "the export is part of the snapshot");
        for refused in ["AX-2", "", "..", "_inbox", "_exports", "AX-1/.mscreen", "../x", "AX-1 "] {
            assert!(delete_ticket(tmp.path(), refused).is_err(), "{refused:?} should be refused");
        }
        assert_eq!(snapshot(tmp.path()), before);
        assert!(shot.exists() && files_for(&shot).doc.exists() && exports.join("shot.jpg").exists());
    }

    #[test]
    fn lb_7_exports_of_a_ticket_capture_go_under_the_ticket_name() {
        let root = Path::new("D:/lib");
        assert_eq!(export_dir_for(root, &root.join("AX-1").join("a.png")), root.join("_exports").join("AX-1"));
    }

    #[test]
    fn lb_7_exports_of_an_inbox_capture_go_under_the_inbox_name() {
        let root = Path::new("D:/lib");
        assert_eq!(export_dir_for(root, &root.join("_inbox").join("a.png")), root.join("_exports").join("_inbox"));
    }

    #[test]
    fn lb_7_a_path_without_a_parent_folder_name_lands_under_the_inbox_name() {
        let root = Path::new("D:/lib");
        assert_eq!(export_dir_for(root, Path::new("a.png")), root.join("_exports").join("_inbox"));
    }

    #[test]
    fn lb_8_the_export_location_depends_only_on_the_capture_folder() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let shot = create_capture(root, Some("AX-1"), &img(4, 4), src("a"), when(1)).unwrap();
        let expected = root.join("_exports").join("AX-1");
        assert_eq!(export_dir_for(root, &shot), expected, "an existing capture");
        assert_eq!(export_dir_for(root, &root.join("AX-1").join("missing.png")), expected, "a file that does not exist");
        assert_eq!(export_dir_for(root, &root.join("AX-1").join("other name.mp4")), expected, "another name and type");
        assert!(!expected.exists(), "nothing is created");
    }

    #[test]
    fn lb_9_a_video_is_recognised_by_the_mp4_extension_in_any_letter_case() {
        for name in ["clip.mp4", "CLIP.MP4", "Clip.Mp4", "AX-1/rec 1.mp4", "a.b.mp4"] {
            assert!(is_video(Path::new(name)), "{name} is a video");
        }
    }

    #[test]
    fn lb_9_other_extensions_no_extension_and_a_trailing_dot_are_not_videos() {
        for name in ["clip.png", "clip.mkv", "clip", "clip.", "clip.mp4x", "mp4", "clip.mp4.png", ""] {
            assert!(!is_video(Path::new(name)), "{name:?} is not a video");
        }
    }

    #[test]
    fn lb_10_an_existing_png_or_mp4_in_any_letter_case_is_a_capture() {
        let tmp = tempfile::tempdir().unwrap();
        for name in ["a.png", "B.PNG", "c.mp4", "D.MP4", "e.Png"] {
            let path = tmp.path().join(name);
            fs::write(&path, b"x").unwrap();
            assert!(is_capture_file(&path), "{name} is a capture");
        }
    }

    #[test]
    fn lb_10_directories_missing_files_and_other_types_are_not_captures() {
        let tmp = tempfile::tempdir().unwrap();
        fs::create_dir(tmp.path().join("x.png")).unwrap();
        fs::create_dir(tmp.path().join("y.mp4")).unwrap();
        for name in ["j.jpg", "t.txt", "s.json", "noext"] {
            fs::write(tmp.path().join(name), b"x").unwrap();
        }
        for name in ["x.png", "y.mp4", "missing.png", "missing.mp4", "j.jpg", "t.txt", "s.json", "noext"] {
            assert!(!is_capture_file(&tmp.path().join(name)), "{name} is not a capture");
        }
    }

    #[test]
    fn lb_11_a_free_name_is_used_as_is() {
        let tmp = tempfile::tempdir().unwrap();
        assert_eq!(free_name(tmp.path(), "shot.jpg"), tmp.path().join("shot.jpg"));
        assert_eq!(free_name(tmp.path(), "notes"), tmp.path().join("notes"));
    }

    #[test]
    fn lb_11_a_taken_name_gets_the_first_free_number_and_keeps_the_extension() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        fs::write(dir.join("shot.jpg"), b"x").unwrap();
        assert_eq!(free_name(dir, "shot.jpg"), dir.join("shot-2.jpg"));
        fs::write(dir.join("shot-2.jpg"), b"x").unwrap();
        assert_eq!(free_name(dir, "shot.jpg"), dir.join("shot-3.jpg"));
        fs::remove_file(dir.join("shot-2.jpg")).unwrap();
        fs::write(dir.join("shot-3.jpg"), b"x").unwrap();
        assert_eq!(free_name(dir, "shot.jpg"), dir.join("shot-2.jpg"), "the first one that is free");
    }

    #[test]
    fn lb_11_names_without_an_extension_are_numbered_too_and_nothing_is_overwritten() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        fs::write(dir.join("notes"), b"x").unwrap();
        assert_eq!(free_name(dir, "notes"), dir.join("notes-2"));
        for name in ["notes", "shot.jpg"] {
            fs::write(dir.join(name), b"x").unwrap();
            assert!(!free_name(dir, name).exists(), "{name}: the chosen name is free");
        }
    }
}
