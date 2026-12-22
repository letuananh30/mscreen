//! `mscreen://` serves images to the webviews: frozen frames for the overlay, library files and thumbnails.
//! On Windows the pages reach it as http://mscreen.localhost/<route>.

use std::collections::HashMap;
use std::fs;
use std::path::Path;

use tauri::http::{header, Request, Response, StatusCode};
use tauri::{AppHandle, Manager, UriSchemeContext, UriSchemeResponder, Wry};

use crate::{convert, library};
use crate::state::{lock, AppState};

type Reply = Result<Response<Vec<u8>>, (StatusCode, String)>;

pub fn handle(ctx: UriSchemeContext<'_, Wry>, request: Request<Vec<u8>>, responder: UriSchemeResponder) {
    let app = ctx.app_handle().clone();
    std::thread::spawn(move || {
        let response = route(&app, &request).unwrap_or_else(|(status, message)| text(status, message));
        responder.respond(response);
    });
}

fn route(app: &AppHandle, request: &Request<Vec<u8>>) -> Reply {
    let query: HashMap<String, String> = url::form_urlencoded::parse(request.uri().query().unwrap_or_default().as_bytes())
        .into_owned()
        .collect();
    let state = app.state::<AppState>();
    match request.uri().path() {
        "/frame" => {
            let monitor: usize = query.get("m").and_then(|v| v.parse().ok()).ok_or(bad_request("missing m"))?;
            let session = lock(&state.session).clone().ok_or((StatusCode::GONE, "No capture in progress".into()))?;
            let bytes = session.frame_bmp(monitor).map_err(|e| (StatusCode::NOT_FOUND, e))?;
            Ok(image(&bytes, "image/bmp", "no-store"))
        }
        "/file" => {
            let path = library_path(&state, &query)?;
            let bytes = fs::read(path).map_err(|e| (StatusCode::NOT_FOUND, e.to_string()))?;
            Ok(image(&bytes, "image/png", "max-age=31536000, immutable"))
        }
        "/media" => {
            let path = library_path(&state, &query)?;
            media(Path::new(path), request.headers().get(header::RANGE).and_then(|v| v.to_str().ok()))
        }
        "/thumb" => {
            let path = library_path(&state, &query)?;
            let thumb = library::thumbnail_with(&state.thumbs_dir, Path::new(path), |p| {
                if library::is_video(p) {
                    // Recordings: a representative frame, not the first one, which can be black.
                    let ffmpeg = convert::locate_ffmpeg()?;
                    return convert::video_thumbnail(&ffmpeg, p);
                }
                image::open(p).or_else(|e| {
                    // WebP, AVIF and TIFF exports: the image crate here only reads PNG, JPEG and BMP.
                    let ffmpeg = convert::locate_ffmpeg().map_err(|_| format!("Unreadable image: {e}"))?;
                    convert::decode_with_ffmpeg(&ffmpeg, p)
                })
            })
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;
            let bytes = fs::read(thumb).map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
            Ok(image(&bytes, "image/jpeg", "max-age=31536000, immutable"))
        }
        // Voice-overs and music for the player, named by id: only files registered in `soundtrack` are served.
        "/voice" | "/music" => {
            let id: u64 = query.get("id").and_then(|v| v.parse().ok()).ok_or(bad_request("missing id"))?;
            let sounds = lock(&state.sounds);
            let file = if request.uri().path() == "/voice" { sounds.voice(id) } else { sounds.music(id) };
            let file = file.ok_or((StatusCode::NOT_FOUND, "No such sound".into()))?.to_path_buf();
            drop(sounds);
            media(&file, request.headers().get(header::RANGE).and_then(|v| v.to_str().ok()))
        }
        "/filmstrip" => {
            let path = library_path(&state, &query)?;
            let count: u32 = query.get("n").and_then(|v| v.parse().ok()).ok_or(bad_request("missing n"))?;
            let strip = library::filmstrip_with(&state.thumbs_dir, Path::new(path), count, |out| {
                convert::video_filmstrip(&convert::locate_ffmpeg()?, Path::new(path), count, out)
            })
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;
            let bytes = fs::read(strip).map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
            Ok(image(&bytes, "image/jpeg", "no-cache"))
        }
        other => Err((StatusCode::NOT_FOUND, format!("Unknown route {other}"))),
    }
}

const MEDIA_CHUNK: u64 = 4 * 1024 * 1024;

fn media_type(path: &Path) -> &'static str {
    match path.extension().map(|e| e.to_string_lossy().to_ascii_lowercase()).as_deref() {
        Some("mp4") => "video/mp4",
        Some("webm") => "video/webm",
        Some("mov") => "video/quicktime",
        Some("mkv") => "video/x-matroska",
        Some("gif") => "image/gif",
        Some("wav") => "audio/wav",
        Some("mp3") => "audio/mpeg",
        Some("m4a") | Some("aac") => "audio/mp4",
        Some("ogg") | Some("opus") => "audio/ogg",
        Some("flac") => "audio/flac",
        _ => "application/octet-stream",
    }
}

/// "bytes=START-[END]" → (start, end inclusive), clamped to the file.
fn parse_range(range: &str, len: u64) -> Option<(u64, u64)> {
    let spec = range.strip_prefix("bytes=")?.split(',').next()?.trim();
    let (a, b) = spec.split_once('-')?;
    let (start, end) = match (a.trim(), b.trim()) {
        ("", suffix) => {
            let n: u64 = suffix.parse().ok()?;
            (len.saturating_sub(n), len.checked_sub(1)?)
        }
        (s, "") => (s.parse().ok()?, len.checked_sub(1)?),
        (s, e) => (s.parse().ok()?, e.parse::<u64>().ok()?.min(len.checked_sub(1)?)),
    };
    (start <= end && start < len).then_some((start, end))
}

/// Serves a video in pieces: the <video> element needs byte ranges to seek.
fn media(path: &Path, range: Option<&str>) -> Reply {
    use std::io::{Read, Seek, SeekFrom};
    let mut file = fs::File::open(path).map_err(|e| (StatusCode::NOT_FOUND, e.to_string()))?;
    let len = file.metadata().map_err(|e| (StatusCode::NOT_FOUND, e.to_string()))?.len();
    let (start, end, partial) = match range.map(|r| parse_range(r, len)) {
        Some(Some((s, e))) => (s, e.min(s + MEDIA_CHUNK - 1), true),
        Some(None) => {
            return Ok(Response::builder()
                .status(StatusCode::RANGE_NOT_SATISFIABLE)
                .header(header::CONTENT_RANGE, format!("bytes */{len}"))
                .body(Vec::new())
                .expect("static headers are valid"));
        }
        None => (0, len.saturating_sub(1), false),
    };
    let mut body = vec![0; if len == 0 { 0 } else { (end - start + 1) as usize }];
    file.seek(SeekFrom::Start(start)).and_then(|_| file.read_exact(&mut body)).map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let mut builder = Response::builder()
        .status(if partial { StatusCode::PARTIAL_CONTENT } else { StatusCode::OK })
        .header(header::CONTENT_TYPE, media_type(path))
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CACHE_CONTROL, "no-store")
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*");
    if partial {
        builder = builder.header(header::CONTENT_RANGE, format!("bytes {start}-{end}/{len}"));
    }
    Ok(builder.body(body).expect("static headers are valid"))
}

fn library_path<'q>(state: &AppState, query: &'q HashMap<String, String>) -> Result<&'q str, (StatusCode, String)> {
    let path = query.get("path").ok_or(bad_request("missing path"))?;
    library::ensure_within(&state.root(), Path::new(path)).map_err(|e| (StatusCode::FORBIDDEN, e))?;
    Ok(path)
}

fn bad_request(message: &str) -> (StatusCode, String) {
    (StatusCode::BAD_REQUEST, message.to_string())
}

/// Pages load these images with crossOrigin="anonymous" so the editor canvas can export them.
fn image(bytes: &[u8], content_type: &str, cache: &str) -> Response<Vec<u8>> {
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, content_type)
        .header(header::CACHE_CONTROL, cache)
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .body(bytes.to_vec())
        .expect("static headers are valid")
}

fn text(status: StatusCode, message: String) -> Response<Vec<u8>> {
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .body(message.into_bytes())
        .expect("static headers are valid")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn byte_ranges_are_parsed_and_clamped() {
        assert_eq!(parse_range("bytes=0-", 1000), Some((0, 999)));
        assert_eq!(parse_range("bytes=100-199", 1000), Some((100, 199)));
        assert_eq!(parse_range("bytes=900-5000", 1000), Some((900, 999)));
        assert_eq!(parse_range("bytes=-100", 1000), Some((900, 999)));
        assert_eq!(parse_range("bytes=1000-", 1000), None);
        assert_eq!(parse_range("items=0-1", 1000), None);
    }
}
