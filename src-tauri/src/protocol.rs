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
        "/thumb" => {
            let path = library_path(&state, &query)?;
            let thumb = library::thumbnail_with(&state.thumbs_dir, Path::new(path), |p| {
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
        other => Err((StatusCode::NOT_FOUND, format!("Unknown route {other}"))),
    }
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
