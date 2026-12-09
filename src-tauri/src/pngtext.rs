//! Text fields inside a PNG (iTXt chunks, UTF-8), so where a capture came from travels with the file
//! itself, also after it leaves the library: ticket, time, window, app and caption.

const SIGNATURE: &[u8] = b"\x89PNG\r\n\x1a\n";
const ITXT: &[u8; 4] = b"iTXt";

struct Chunk<'a> {
    kind: [u8; 4],
    data: &'a [u8],
    /// The whole chunk: length, type, data and CRC.
    raw: &'a [u8],
}

fn chunks(png: &[u8]) -> Option<Vec<Chunk<'_>>> {
    if !png.starts_with(SIGNATURE) {
        return None;
    }
    let mut out = Vec::new();
    let mut at = SIGNATURE.len();
    while at + 12 <= png.len() {
        let len = u32::from_be_bytes(png[at..at + 4].try_into().ok()?) as usize;
        let end = at.checked_add(12 + len)?;
        if end > png.len() {
            return None;
        }
        out.push(Chunk { kind: png[at + 4..at + 8].try_into().ok()?, data: &png[at + 8..at + 8 + len], raw: &png[at..end] });
        at = end;
    }
    Some(out)
}

fn itxt(keyword: &str, text: &str) -> Vec<u8> {
    // Keyword, NUL, no compression (flag and method), empty language tag and translated keyword.
    let mut data = Vec::with_capacity(keyword.len() + text.len() + 5);
    data.extend_from_slice(keyword.as_bytes());
    data.extend_from_slice(&[0, 0, 0, 0, 0]);
    data.extend_from_slice(text.as_bytes());
    let mut chunk = Vec::with_capacity(data.len() + 12);
    chunk.extend_from_slice(&(data.len() as u32).to_be_bytes());
    chunk.extend_from_slice(ITXT);
    chunk.extend_from_slice(&data);
    let mut crc = crc32fast::Hasher::new();
    crc.update(ITXT);
    crc.update(&data);
    chunk.extend_from_slice(&crc.finalize().to_be_bytes());
    chunk
}

fn keyword_of(data: &[u8]) -> &[u8] {
    data.split(|b| *b == 0).next().unwrap_or_default()
}

/// The UTF-8 text fields of a PNG, in file order.
pub fn read(png: &[u8]) -> Vec<(String, String)> {
    let Some(chunks) = chunks(png) else { return Vec::new() };
    chunks
        .iter()
        .filter(|c| &c.kind == ITXT)
        .filter_map(|c| {
            let keyword = keyword_of(c.data);
            let rest = &c.data[keyword.len() + 1..];
            // Compressed fields are not ours; skip them.
            if rest.first() != Some(&0) {
                return None;
            }
            let rest = &rest[2..];
            let mut parts = rest.splitn(3, |b| *b == 0);
            let (_lang, _translated, text) = (parts.next()?, parts.next()?, parts.next()?);
            Some((String::from_utf8_lossy(keyword).into(), String::from_utf8_lossy(text).into()))
        })
        .collect()
}

/// The PNG with these fields set: earlier fields with the same keywords are dropped, empty values only
/// remove. Returns the bytes unchanged when they are not a readable PNG.
pub fn write(png: &[u8], fields: &[(&str, &str)]) -> Vec<u8> {
    let Some(chunks) = chunks(png) else { return png.to_vec() };
    let ours = |data: &[u8]| fields.iter().any(|(k, _)| k.as_bytes() == keyword_of(data));
    let mut out = Vec::with_capacity(png.len() + 512);
    out.extend_from_slice(SIGNATURE);
    for chunk in &chunks {
        if &chunk.kind == ITXT && ours(chunk.data) {
            continue;
        }
        out.extend_from_slice(chunk.raw);
        if &chunk.kind == b"IHDR" {
            for (k, v) in fields.iter().filter(|(_, v)| !v.is_empty()) {
                out.extend_from_slice(&itxt(k, v));
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{Rgba, RgbaImage};

    fn png() -> Vec<u8> {
        crate::library::encode_png(&RgbaImage::from_pixel(3, 2, Rgba([1, 2, 3, 255]))).unwrap()
    }

    #[test]
    fn fields_round_trip_and_keep_the_pixels() {
        let tagged = write(&png(), &[("Title", "AX-1"), ("Description", "Nút Lưu bị mờ"), ("Comment", "")]);
        assert_eq!(read(&tagged), [("Title".to_string(), "AX-1".to_string()), ("Description".into(), "Nút Lưu bị mờ".into())]);
        let a = image::load_from_memory(&png()).unwrap().to_rgba8();
        let b = image::load_from_memory(&tagged).unwrap().to_rgba8();
        assert_eq!(a, b);
    }

    #[test]
    fn writing_again_replaces_instead_of_duplicating() {
        let once = write(&png(), &[("Title", "AX-1")]);
        let twice = write(&once, &[("Title", "AX-2")]);
        assert_eq!(read(&twice), [("Title".to_string(), "AX-2".to_string())]);
        assert_eq!(write(b"not a png", &[("Title", "x")]), b"not a png");
    }
}
