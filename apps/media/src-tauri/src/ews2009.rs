//! EasyWorship 2009 schedules (.ews): one flat binary file (no zip, no SQLite). A fixed header, then fixed-length
//! entries, then the content each entry points to (song/scripture words are deflate-compressed RTF; pictures,
//! videos and audio are stored raw). Read only. Format reverse-engineered by the lithium-ews project.

use crate::ews_schedule::{EwsFile, EwsItem, EwsSchedule, EwsSlide};
use std::io::Read;
use std::path::{Path, PathBuf};

fn u16le(b: &[u8], o: usize) -> Option<usize> {
    Some(u16::from_le_bytes([*b.get(o)?, *b.get(o + 1)?]) as usize)
}
fn i32le(b: &[u8], o: usize) -> Option<i64> {
    Some(i32::from_le_bytes([*b.get(o)?, *b.get(o + 1)?, *b.get(o + 2)?, *b.get(o + 3)?]) as i64)
}

/// A fixed-width Windows-1252 string, up to the first NUL.
fn cstr(b: &[u8], o: usize, len: usize) -> String {
    const HIGH: &str = "€\u{81}‚ƒ„…†‡ˆ‰Š‹Œ\u{8d}Ž\u{8f}\u{90}‘’“”•–—˜™š›œ\u{9d}žŸ";
    b.get(o..o + len)
        .unwrap_or(&[])
        .iter()
        .take_while(|&&c| c != 0)
        .map(|&c| if (0x80..0xa0).contains(&c) { HIGH.chars().nth(c as usize - 0x80).unwrap_or(' ') } else { c as char })
        .collect::<String>()
        .trim()
        .to_string()
}

/// The schedule's content type numbers.
const SONG: i64 = 1;
const SCRIPTURE: i64 = 2;
const PRESENTATION: i64 = 3;
const VIDEO: i64 = 4;
const IMAGE: i64 = 7;
const AUDIO: i64 = 8;

fn is_type(t: i64) -> bool {
    matches!(t, 1..=5 | 7..=9)
}

/// Reads the deflate-compressed RTF a song or scripture entry points to.
fn text_content(b: &[u8], ptr: usize) -> Option<String> {
    let total = i32le(b, ptr)? as usize;
    if total < 14 {
        return None;
    }
    // After the 4-byte length: the deflate stream, then a 4-byte checksum and trailers (14 bytes of framing in all).
    let comp = b.get(ptr + 4..ptr + total.min(b.len().saturating_sub(ptr)))?;
    let take = comp.len().saturating_sub(10); // drop checksum + trailer if present
    let mut dec = flate2::read::DeflateDecoder::new(&comp[..take.max(0).min(comp.len())]);
    let mut out = Vec::new();
    if dec.read_to_end(&mut out).is_err() && out.is_empty() {
        // Some writers leave no trailer: try the whole slice.
        let mut d2 = flate2::read::DeflateDecoder::new(comp);
        let _ = d2.read_to_end(&mut out);
    }
    if out.is_empty() {
        return None;
    }
    Some(String::from_utf8_lossy(&out).to_string())
}

/// Reads a raw (uncompressed) media blob an image/video/audio entry points to.
fn binary_content(b: &[u8], ptr: usize, has_pad: bool) -> Option<Vec<u8>> {
    let len = i32le(b, ptr)? as usize;
    let start = ptr + 4 + if has_pad { 4 } else { 0 };
    b.get(start..start + len.min(b.len().saturating_sub(start))).map(|x| x.to_vec())
}

fn ext_for(kind: &str, name: &str) -> String {
    let lower = name.to_ascii_lowercase();
    let known = ["mp4", "m4v", "webm", "mov", "avi", "wmv", "mpg", "mpeg", "jpeg", "jpg", "png", "gif", "bmp", "mp3", "wav", "m4a", "aac", "ogg", "wma"];
    for e in known {
        if lower.ends_with(&format!(".{e}")) {
            return if e == "jpeg" { "jpg".into() } else { e.to_string() };
        }
    }
    match kind {
        "video" => "mp4".into(),
        "audio" => "mp3".into(),
        _ => "jpg".into(),
    }
}

fn save_blob(bytes: &[u8], kind: &str, name: &str, dest: &Path) -> Option<String> {
    if bytes.len() < 16 {
        return None;
    }
    let ext = ext_for(kind, name);
    let file = dest.join(format!("{}.{}", uuid::Uuid::new_v4(), ext));
    std::fs::write(&file, bytes).ok()?;
    Some(file.to_string_lossy().to_string())
}

/// Where a media entry's file is: still on this computer (its saved path), or taken out of the schedule.
fn media_file(b: &[u8], entry: usize, kind: &str, resource: &str, ptr: usize, dest: &Path) -> EwsFile {
    let name = resource.rsplit(['\\', '/']).next().unwrap_or(resource).to_string();
    // Still where EasyWorship had it?
    if !resource.is_empty() {
        let p = Path::new(resource);
        if p.is_absolute() && p.is_file() {
            return EwsFile { kind: kind.into(), name, path: Some(resource.to_string()) };
        }
    }
    // Taken out of the schedule (embedded)?
    let has_pad = kind == "video";
    if ptr > 0 && ptr < b.len() {
        if let Some(bytes) = binary_content(b, ptr, has_pad) {
            if let Some(path) = save_blob(&bytes, kind, &name, dest) {
                let _ = entry;
                return EwsFile { kind: kind.into(), name, path: Some(path) };
            }
        }
    }
    EwsFile { kind: kind.into(), name: if name.is_empty() { "Media".into() } else { name }, path: None }
}

/// A PowerPoint stored inside the schedule ($ezwppstream$): each slide as a JPEG, saved as pictures.
fn presentation_slides(b: &[u8], ptr: usize, dest: &Path) -> Vec<EwsFile> {
    let mut out = vec![];
    let Some(header_len) = i32le(b, ptr).map(|x| x as usize) else { return out };
    let id = b.get(ptr + 4..ptr + 17).unwrap_or(&[]);
    if !id.starts_with(b"$ezwppstream$") {
        return out;
    }
    let count = i32le(b, ptr + 44).unwrap_or(0).clamp(0, 500) as usize;
    let list = ptr + 52;
    for i in 0..count {
        let Some(slide_ptr) = i32le(b, list + i * 20).map(|x| x as usize) else { continue };
        let abs = ptr + slide_ptr;
        // 1 byte flag, then i32 length, then the JPEG.
        let Some(len) = i32le(b, abs + 1).map(|x| x as usize) else { continue };
        let start = abs + 5;
        let Some(bytes) = b.get(start..start + len.min(b.len().saturating_sub(start))) else { continue };
        if let Some(path) = save_blob(bytes, "image", "slide.jpg", dest) {
            out.push(EwsFile { kind: "image".into(), name: format!("Slide {}", i + 1), path: Some(path) });
        }
    }
    let _ = header_len;
    out
}

pub fn read(file: &str, temp: &Path) -> Result<EwsSchedule, String> {
    let b = std::fs::read(file).map_err(|e| format!("Couldn't open the schedule: {e}"))?;
    let head = cstr(&b, 0, 38);
    if !head.contains("EasyWorship Schedule File") {
        return Err("That file isn't an EasyWorship 2009 schedule (.ews).".into());
    }
    let entry_len = if head.contains("1.6") {
        848
    } else if head.ends_with('3') {
        1528
    } else {
        1816
    };

    // The entries start just after the header; its exact length varies, so find it by the first entry's type field.
    let mut start = 0usize;
    for cand in 40..=80 {
        if cand + entry_len > b.len() {
            break;
        }
        let t = i32le(&b, cand + 820).unwrap_or(-1);
        let ptr = i32le(&b, cand + 800).unwrap_or(0) as usize;
        if is_type(t) && ptr < b.len() && !cstr(&b, cand, 50).is_empty() {
            start = cand;
            break;
        }
    }
    if start == 0 {
        return Err("That EasyWorship schedule couldn't be read.".into());
    }
    let count = i32le(&b, start - 6).unwrap_or(0).clamp(0, 5000) as usize;

    let dest = temp.join(format!("whq-ews-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dest).map_err(|e| e.to_string())?;

    let mut items = vec![];
    for i in 0..count {
        let e = start + i * entry_len;
        if e + 821 > b.len() {
            break;
        }
        let kind = i32le(&b, e + 820).unwrap_or(0);
        if !is_type(kind) {
            continue;
        }
        let title = cstr(&b, e, 50);
        let resource = cstr(&b, e + 51, 255);
        let author = cstr(&b, e + 307, 50);
        let copyright = cstr(&b, e + 358, 100);
        let ptr = i32le(&b, e + 800).unwrap_or(0) as usize;

        let mut item = EwsItem { title: title.clone(), kind, author: author.clone(), copyright: copyright.clone(), slides: vec![], powerpoint: None };

        match kind {
            SONG => {
                if let Some(rtf) = text_content(&b, ptr) {
                    item.slides.push(EwsSlide { title: String::new(), texts: vec![rtf], media: vec![], background: None });
                }
            }
            SCRIPTURE => {
                // The reference ("John 3:16 (KJV)") is in the author field; the words are in the content.
                if !author.is_empty() {
                    item.title = author.clone();
                }
                let rtf = text_content(&b, ptr).unwrap_or_default();
                item.slides.push(EwsSlide { title: String::new(), texts: vec![rtf], media: vec![], background: None });
            }
            IMAGE | VIDEO | AUDIO => {
                let k = if kind == VIDEO { "video" } else if kind == AUDIO { "audio" } else { "image" };
                let f = media_file(&b, e, k, &resource, ptr, &dest);
                item.slides.push(EwsSlide { title: String::new(), texts: vec![], media: vec![f], background: None });
            }
            PRESENTATION => {
                let slides = presentation_slides(&b, ptr, &dest);
                for f in slides {
                    item.slides.push(EwsSlide { title: String::new(), texts: vec![], media: vec![f], background: None });
                }
            }
            _ => continue, // live video, web: nothing to show
        }

        if !item.slides.is_empty() {
            items.push(item);
        }
    }

    let name = Path::new(file).file_stem().and_then(|s| s.to_str()).unwrap_or("EasyWorship schedule").to_string();
    Ok(EwsSchedule { name, items })
}

#[allow(dead_code)]
fn _unused(_: PathBuf) {}
