//! Reading service/schedule files from other church software that are archives (zip) or reference
//! packed files: OpenLP (.osz/.oszl) and ProPresenter 6 playlist bundles (.pro6plx / .pro6pl).
//!
//! The heavy lifting the browser can't do (unzip, pull files out onto disk) happens here; the words
//! and ordering are parsed on the TypeScript side. Read only: the file is never changed.

use serde::Serialize;
use std::io::Read;
use std::path::{Path, PathBuf};

/// A file taken out of an archive onto disk, so the app can copy or play it.
#[derive(Serialize)]
pub struct PackedFile {
    /// The file's name inside the archive (just the last part, e.g. "abc123.jpg").
    pub name: String,
    /// Where it was written on this computer.
    pub path: String,
}

/// A text file read out of an archive (a playlist or a presentation document).
#[derive(Serialize)]
pub struct NamedText {
    pub name: String,
    pub text: String,
}

#[derive(Serialize)]
pub struct OpenLpService {
    /// The service JSON (service_data.osj) as text.
    pub osj: String,
    /// Pictures, videos, sounds and presentations packed inside the .osz.
    pub files: Vec<PackedFile>,
}

#[derive(Serialize)]
pub struct ProBundle {
    /// The playlist XML (.pro6pl) as text.
    pub playlist: String,
    /// Each ProPresenter document (.pro6) in the bundle, by name.
    pub docs: Vec<NamedText>,
    /// Pictures, videos and sounds packed alongside the documents.
    pub media: Vec<PackedFile>,
}

fn base(name: &str) -> String {
    name.rsplit(['\\', '/']).next().unwrap_or(name).to_string()
}

fn is_zip(file: &Path) -> bool {
    std::fs::File::open(file)
        .and_then(|mut f| {
            let mut buf = [0u8; 2];
            f.read_exact(&mut buf).map(|_| buf)
        })
        .map(|b| &b == b"PK")
        .unwrap_or(false)
}

/// Read a zip entry's bytes as text (UTF-8, or UTF-16 with a BOM — some tools write XML that way).
fn as_text(bytes: &[u8]) -> String {
    if bytes.starts_with(&[0xFF, 0xFE]) {
        let u: Vec<u16> = bytes[2..].chunks(2).map(|c| u16::from_le_bytes([c[0], *c.get(1).unwrap_or(&0)])).collect();
        String::from_utf16_lossy(&u)
    } else if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        String::from_utf8_lossy(&bytes[3..]).to_string()
    } else {
        String::from_utf8_lossy(bytes).to_string()
    }
}

/// Make a unique temp folder for this archive's unpacked files.
fn temp_dir(temp: &Path, tag: &str) -> Result<PathBuf, String> {
    let dest = temp.join(format!("whq-{tag}-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dest).map_err(|e| e.to_string())?;
    Ok(dest)
}

/// Reads an OpenLP service file (.osz or .oszl). The .osj service JSON is returned as text, and any
/// packed media is written to a temp folder so the app can copy it in.
pub fn read_openlp_service(file: &str, temp: &Path) -> Result<OpenLpService, String> {
    let path = Path::new(file);
    if !is_zip(path) {
        // A bare .osj (already unzipped) is valid too — a "lite" service with no media.
        let bytes = std::fs::read(path).map_err(|e| format!("Couldn't open the service: {e}"))?;
        let osj = as_text(&bytes);
        if osj.trim_start().starts_with('[') {
            return Ok(OpenLpService { osj, files: vec![] });
        }
        return Err("That file isn't an OpenLP service (.osz).".into());
    }
    let f = std::fs::File::open(path).map_err(|e| format!("Couldn't open the service: {e}"))?;
    let mut zip = zip::ZipArchive::new(f).map_err(|_| "That file isn't an OpenLP service (.osz).".to_string())?;
    let dest = temp_dir(temp, "osz")?;
    let mut osj: Option<String> = None;
    let mut files = Vec::new();
    for i in 0..zip.len() {
        let Ok(mut entry) = zip.by_index(i) else { continue };
        if entry.is_dir() {
            continue;
        }
        let Some(rel) = entry.enclosed_name() else { continue };
        let name = base(&rel.to_string_lossy());
        let mut bytes = Vec::new();
        if entry.read_to_end(&mut bytes).is_err() {
            continue;
        }
        if name.to_ascii_lowercase().ends_with(".osj") {
            osj = Some(as_text(&bytes));
            continue;
        }
        // Thumbnails live in a "thumbnails" folder; skip them, keep the real media at the root.
        if rel.components().any(|c| c.as_os_str().to_ascii_lowercase() == *"thumbnails") {
            continue;
        }
        let target = dest.join(&name);
        if std::fs::write(&target, &bytes).is_ok() {
            files.push(PackedFile { name, path: target.to_string_lossy().into_owned() });
        }
    }
    let osj = osj.ok_or_else(|| "That OpenLP service has no service data (no .osj inside).".to_string())?;
    Ok(OpenLpService { osj, files })
}

const PRO_MEDIA: &[&str] = &[
    "jpg", "jpeg", "png", "bmp", "gif", "webp", "mp4", "m4v", "mov", "webm", "ogv", "mp3", "wav", "m4a", "aac", "ogg", "oga", "flac", "wma",
];

fn ext_of(name: &str) -> String {
    name.rsplit('.').next().filter(|e| *e != name).unwrap_or("").to_ascii_lowercase()
}

/// Reads a ProPresenter 6 playlist: a bundle (.pro6plx, a zip of a .pro6pl playlist and its .pro6
/// documents), or a bare .pro6pl whose .pro6 documents sit next to it in the same folder.
pub fn read_propresenter_bundle(file: &str, temp: &Path) -> Result<ProBundle, String> {
    let path = Path::new(file);
    if is_zip(path) {
        let f = std::fs::File::open(path).map_err(|e| format!("Couldn't open the playlist: {e}"))?;
        let mut zip = zip::ZipArchive::new(f).map_err(|_| "That file isn't a ProPresenter 6 playlist bundle (.pro6plx).".to_string())?;
        let dest = temp_dir(temp, "pro6")?;
        let mut playlist: Option<String> = None;
        let mut docs = Vec::new();
        let mut media = Vec::new();
        for i in 0..zip.len() {
            let Ok(mut entry) = zip.by_index(i) else { continue };
            if entry.is_dir() {
                continue;
            }
            let Some(rel) = entry.enclosed_name() else { continue };
            let name = base(&rel.to_string_lossy());
            let ext = ext_of(&name);
            let mut bytes = Vec::new();
            if entry.read_to_end(&mut bytes).is_err() {
                continue;
            }
            if ext == "pro6pl" {
                playlist = Some(as_text(&bytes));
            } else if ext == "pro6" {
                docs.push(NamedText { name, text: as_text(&bytes) });
            } else if PRO_MEDIA.contains(&ext.as_str()) {
                let target = dest.join(&name);
                if std::fs::write(&target, &bytes).is_ok() {
                    media.push(PackedFile { name, path: target.to_string_lossy().into_owned() });
                }
            }
        }
        let playlist = playlist.ok_or_else(|| "That bundle has no playlist in it (no .pro6pl inside).".to_string())?;
        return Ok(ProBundle { playlist, docs, media });
    }
    // A bare .pro6pl: read it, and read the .pro6 documents sitting beside it.
    let bytes = std::fs::read(path).map_err(|e| format!("Couldn't open the playlist: {e}"))?;
    let playlist = as_text(&bytes);
    if !playlist.contains("RVPlaylistDocument") {
        return Err("That file isn't a ProPresenter 6 playlist (.pro6pl).".into());
    }
    let mut docs = Vec::new();
    if let Some(dir) = path.parent() {
        if let Ok(list) = std::fs::read_dir(dir) {
            for e in list.flatten() {
                let p = e.path();
                if ext_of(&p.to_string_lossy()) == "pro6" {
                    if let Ok(b) = std::fs::read(&p) {
                        let name = base(&p.to_string_lossy());
                        docs.push(NamedText { name, text: as_text(&b) });
                    }
                }
            }
        }
    }
    Ok(ProBundle { playlist, docs, media: vec![] })
}

#[cfg(test)]
mod tests {
    /// OSZ_TEST=path\to\service.osz PRO_TEST=path\to\playlist.pro6plx cargo test sched_archive -- --nocapture
    #[test]
    fn sched_archive() {
        let t = std::env::temp_dir();
        if let Ok(f) = std::env::var("OSZ_TEST") {
            let s = super::read_openlp_service(&f, &t).unwrap();
            println!("OSZ: osj starts {:?}", &s.osj[..s.osj.len().min(60)]);
            println!("OSZ files: {:?}", s.files.iter().map(|x| &x.name).collect::<Vec<_>>());
        }
        if let Ok(f) = std::env::var("PRO_TEST") {
            let b = super::read_propresenter_bundle(&f, &t).unwrap();
            println!("PRO: playlist starts {:?}", &b.playlist[..b.playlist.len().min(50)]);
            println!("PRO docs: {:?}", b.docs.iter().map(|x| &x.name).collect::<Vec<_>>());
            println!("PRO media: {:?}", b.media.iter().map(|x| &x.name).collect::<Vec<_>>());
        }
    }
}
