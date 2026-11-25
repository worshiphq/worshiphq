//! Importing songs from other software, reading song files, and opening Windows sound settings.

use rusqlite::{Connection, OpenFlags};
use serde::Serialize;
use std::path::{Path, PathBuf};

#[derive(Debug, Serialize)]
pub struct ImportedSong {
    pub title: String,
    pub author: String,
    pub copyright: String,
    /// The words as EasyWorship stored them (RTF). The app turns this into plain text.
    pub words: String,
}

#[derive(Debug, Serialize)]
pub struct TextFile {
    pub name: String,
    pub text: String,
}

fn easyworship_root() -> PathBuf {
    let public = std::env::var("PUBLIC").unwrap_or_else(|_| "C:\\Users\\Public".into());
    PathBuf::from(public).join("Documents\\Softouch\\EasyWorship")
}

fn has_songs(dir: &Path) -> bool {
    // Windows sees Songs.db and Songs.DB as one name: SongWords.db is only there in EasyWorship 6/7.
    dir.join("Songs.db").exists() && (dir.join("SongWords.db").exists() || dir.join("Songs.MB").exists())
}

/// EasyWorship keeps its songs here (6/7 first, then 2009).
pub fn find_easyworship() -> Option<String> {
    let root = easyworship_root().join("Default");
    [root.join("v6.1\\Databases\\Data"), root.join("Databases\\Data")]
        .into_iter()
        .find(|p| has_songs(p))
        .map(|p| p.to_string_lossy().to_string())
}

#[derive(Debug, Serialize)]
pub struct ImportSource {
    /// "easyworship" | "openlp" | "files"
    pub kind: String,
    pub name: String,
    pub path: String,
    /// Pictures, videos and sound that belong to it.
    pub media: Vec<String>,
    /// Song files ("files" only).
    pub files: Vec<String>,
    /// PowerPoint and PDF files.
    pub decks: Vec<String>,
    /// Pictures kept inside EasyWorship 2009's own database (its backgrounds), by name.
    pub backgrounds: Vec<String>,
    /// Files EasyWorship has that are there but in a type WorshipHQ Live can't play yet (WMV, AVI, MPG…).
    pub unplayable: Vec<String>,
    /// Files EasyWorship lists that are no longer where it says (moved, deleted, on a drive that isn't plugged in).
    pub gone: Vec<String>,
    /// The EasyWorship profile it came from (a .ewp file).
    pub profile: Option<String>,
    /// A profile whose folder isn't on this computer: where it should be.
    pub missing: Option<String>,
}

fn source(kind: &str, name: String, path: &Path) -> ImportSource {
    ImportSource { kind: kind.into(), name, path: path.to_string_lossy().into(), media: vec![], files: vec![], decks: vec![], backgrounds: vec![], unplayable: vec![], gone: vec![], profile: None, missing: None }
}

const DECK_FILES: &[&str] = &["ppt", "pptx", "pps", "ppsx", "pdf"];

/// What is in one EasyWorship data folder (the one with Databases, Resources and v6.1 in it).
pub fn easyworship_folder(p: &Path, label: &str) -> Vec<ImportSource> {
    // What was added in EasyWorship: files in its own folders, shortcuts to files kept elsewhere, and (6/7) its list of
    // them. (SharedMedia is EasyWorship's own built-in backgrounds, not yours.)
    let mut found: Vec<PathBuf> = Vec::new();
    let mut links: Vec<PathBuf> = Vec::new();
    let every: Vec<&str> = MEDIA_FILES.iter().chain(OTHER_MEDIA.iter()).copied().collect();
    for f in ["Images", "Videos", "Audio"] {
        let dir = p.join("Resources").join(f);
        walk(&dir, 3, &mut found, &every);
        walk(&dir, 3, &mut links, &["lnk"]);
    }
    found.extend(linked_media(p, &links));
    let mut seen = std::collections::HashSet::new();
    found.retain(|f| seen.insert(f.to_string_lossy().to_lowercase()));
    // Sorted: what can be brought over, what can't be played yet, and what isn't there any more.
    let mut playable: Vec<PathBuf> = Vec::new();
    let (mut unplayable, mut gone): (Vec<PathBuf>, Vec<PathBuf>) = (Vec::new(), Vec::new());
    for f in found {
        let x = f.extension().and_then(|x| x.to_str()).unwrap_or("").to_lowercase();
        let ok = MEDIA_FILES.contains(&x.as_str());
        if !ok && !OTHER_MEDIA.contains(&x.as_str()) { continue; }
        if !f.is_file() { gone.push(f); } else if ok { playable.push(f); } else { unplayable.push(f); }
    }
    let found = playable;
    let mut decks = Vec::new();
    walk(&p.join("Resources").join("Presentations"), 3, &mut decks, DECK_FILES);
    let (mut media, mut decks) = (strings(found), strings(decks));
    let (mut unplayable, mut gone) = (strings(unplayable), strings(gone));
    let mut out = Vec::new();
    for (data, version) in [(p.join("v6.1\\Databases\\Data"), "6/7"), (p.join("Databases\\Data"), "2009")] {
        if !has_songs(&data) {
            continue;
        }
        let mut s = source("easyworship", format!("EasyWorship {version}{label}"), &data);
        s.media = std::mem::take(&mut media);
        s.decks = std::mem::take(&mut decks);
        s.unplayable = std::mem::take(&mut unplayable);
        s.gone = std::mem::take(&mut gone);
        if version == "2009" {
            s.backgrounds = background_names(&data);
        }
        out.push(s);
    }
    // Media without songs.
    if !media.is_empty() || !decks.is_empty() || !unplayable.is_empty() || !gone.is_empty() {
        let mut s = source("easyworship", format!("EasyWorship{label}"), p);
        s.media = media;
        s.decks = decks;
        s.unplayable = unplayable;
        s.gone = gone;
        out.push(s);
    }
    out
}

/// Looks for files by name in a folder (and the folders in it): for files EasyWorship lists that are no longer where it
/// says. Returns the full path of the first match of each name.
pub fn find_files(folder: &str, names: &[String]) -> Vec<String> {
    let want: std::collections::HashSet<String> = names.iter().map(|n| n.to_lowercase()).collect();
    let mut found: std::collections::HashMap<String, String> = std::collections::HashMap::new();
    let mut seen = 0usize;
    let mut stack = vec![(PathBuf::from(folder), 0usize)];
    while let Some((dir, depth)) = stack.pop() {
        let Ok(list) = std::fs::read_dir(&dir) else { continue };
        for entry in list.flatten() {
            seen += 1;
            if seen > 400_000 || found.len() == want.len() {
                return found.into_values().collect();
            }
            let path = entry.path();
            if path.is_dir() {
                if depth < 12 {
                    stack.push((path, depth + 1));
                }
            } else if let Some(name) = path.file_name().and_then(|n| n.to_str()).map(|n| n.to_lowercase()) {
                if want.contains(&name) && !found.contains_key(&name) {
                    found.insert(name, path.to_string_lossy().to_string());
                }
            }
        }
    }
    found.into_values().collect()
}

/// Shortcuts (.lnk) → the files they point to, all at once.
fn resolve_links(links: &[PathBuf]) -> Vec<PathBuf> {
    if links.is_empty() {
        return vec![];
    }
    let list = std::env::temp_dir().join("worshiphq-links.txt");
    let text = links.iter().map(|p| p.to_string_lossy().to_string()).collect::<Vec<_>>().join("\n");
    if std::fs::write(&list, text).is_err() {
        return vec![];
    }
    let script = format!(
        "[Console]::OutputEncoding=[Text.Encoding]::UTF8; $s=New-Object -ComObject WScript.Shell; Get-Content -LiteralPath '{}' -Encoding UTF8 | ForEach-Object {{ try {{ $s.CreateShortcut($_).TargetPath }} catch {{}} }}",
        list.to_string_lossy().replace('\'', "''")
    );
    let mut cmd = std::process::Command::new("powershell.exe");
    cmd.args(["-NoProfile", "-NonInteractive", "-Command", &script]);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let out = cmd.output().ok();
    let _ = std::fs::remove_file(&list);
    out.map(|o| String::from_utf8_lossy(&o.stdout).lines().map(|l| l.trim()).filter(|l| !l.is_empty()).map(PathBuf::from).collect()).unwrap_or_default()
}

/// The pictures, videos and sounds EasyWorship was given, wherever they are (only those still there).
fn linked_media(p: &Path, links: &[PathBuf]) -> Vec<PathBuf> {
    let mut out = resolve_links(links);
    let db = p.join("v6.1\\Databases\\Data\\Media.db");
    if db.exists() {
        if let Ok(c) = Connection::open_with_flags(&db, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX) {
            if let Ok(mut st) = c.prepare("SELECT COALESCE(path,''), COALESCE(filename,'') FROM media") {
                let rows: Vec<(String, String)> = match st.query_map([], |r| Ok((r.get(0)?, r.get(1)?))) { Ok(it) => it.flatten().collect(), Err(_) => vec![] };
                for (dir, name) in rows {
                    if name.is_empty() {
                        continue;
                    }
                    let base = match dir.to_lowercase().as_str() {
                        "<images>" => p.join("Resources\\Images"),
                        "<videos>" => p.join("Resources\\Videos"),
                        "<audio>" => p.join("Resources\\Audio"),
                        _ => PathBuf::from(&dir),
                    };
                    out.push(base.join(name));
                }
            }
        }
    }
    // EasyWorship 2009 keeps the full path of every video it has used.
    let videos = p.join("Databases\\Data\\VideoThumbnails.DB");
    if videos.exists() {
        if let Ok(rows) = crate::paradox::read_table(&videos) {
            out.extend(rows.iter().filter_map(|r| r.get("FileName")).filter(|n| !n.trim().is_empty()).map(PathBuf::from));
        }
    }
    out
}

fn stem(name: &str) -> String {
    let file = name.rsplit(['\\', '/']).next().unwrap_or(name);
    file.rsplit_once('.').map(|(a, _)| a).unwrap_or(file).to_string()
}

/// The names of the pictures inside EasyWorship 2009's own database (its backgrounds).
fn background_names(data: &Path) -> Vec<String> {
    let mut names: Vec<String> = crate::paradox::read_pictures(&data.join("BackGrounds.DB"), "BK Bitmap", "BK Bitmap Name")
        .map(|v| v.into_iter().map(|(n, _)| stem(&n)).filter(|n| !n.is_empty()).collect())
        .unwrap_or_default();
    names.sort_by_key(|n| n.to_lowercase());
    names.dedup();
    names
}

/// Saves the chosen EasyWorship 2009 backgrounds as pictures in the media folder.
pub fn save_backgrounds(data: &str, names: &[String], dest: &Path) -> Result<Vec<crate::media::MediaFile>, String> {
    std::fs::create_dir_all(dest).map_err(|e| format!("Couldn't create the media folder: {e}"))?;
    let mut out = Vec::new();
    let mut done = std::collections::HashSet::new();
    for (name, bytes) in crate::paradox::read_pictures(&Path::new(data).join("BackGrounds.DB"), "BK Bitmap", "BK Bitmap Name")? {
        let s = stem(&name);
        if !names.contains(&s) || !done.insert(s.to_lowercase()) {
            continue;
        }
        let ext = if bytes.starts_with(&[0xFF, 0xD8]) { "jpg" } else if bytes.starts_with(b"GIF8") { "gif" } else if bytes.starts_with(b"BM") { "bmp" } else { "png" };
        let file = dest.join(format!("{}.{}", uuid::Uuid::new_v4(), ext));
        std::fs::write(&file, &bytes).map_err(|e| format!("Couldn't save {s}: {e}"))?;
        out.push(crate::media::MediaFile { path: file.to_string_lossy().to_string(), name: s, kind: "image".into(), size: bytes.len() as u64 });
    }
    Ok(out)
}

/// A folder the user chose: an EasyWorship data folder, or one just above or inside it.
pub fn easyworship_in(folder: &str, label: &str) -> Vec<ImportSource> {
    let p = PathBuf::from(folder);
    let mut tries = vec![p.clone(), p.join("Default")];
    let mut up = p.as_path();
    for _ in 0..3 {
        match up.parent() {
            Some(x) if x.parent().is_some() => { tries.push(x.to_path_buf()); up = x; }
            _ => break,
        }
    }
    tries.iter().map(|t| easyworship_folder(t, label)).find(|s| !s.is_empty()).unwrap_or_default()
}

/// An EasyWorship profile (.ewp): a small file that says which folder its songs and media are in. If the folder has
/// moved (another drive letter, or copied next to the profile) it is looked for there too.
pub fn easyworship_profile(file: &Path) -> Result<Vec<ImportSource>, String> {
    let name = file.file_stem().and_then(|s| s.to_str()).unwrap_or("EasyWorship").to_string();
    let text = read_text_files(vec![file.to_string_lossy().into()])?.remove(0).text;
    let dir = text
        .lines()
        .find_map(|l| l.split_once('=').filter(|(k, _)| k.trim().eq_ignore_ascii_case("AppInstDataDir")).map(|(_, v)| v.trim().trim_matches('"').to_string()))
        .filter(|d| !d.is_empty())
        .ok_or_else(|| format!("{name} isn't an EasyWorship profile."))?;
    let label = format!(" · {name}");
    let said = PathBuf::from(&dir);
    let parts: Vec<String> = said.components().filter_map(|c| match c { std::path::Component::Normal(x) => Some(x.to_string_lossy().to_string()), _ => None }).collect();
    let tail = |from: usize| parts[from..].iter().collect::<PathBuf>();
    let mut tries = vec![said.clone()];
    if let Some(near) = file.parent() {
        for i in 0..parts.len() { tries.push(near.join(tail(i))); }
        tries.push(near.to_path_buf());
    }
    for letter in b'C'..=b'Z' {
        let root = PathBuf::from(format!("{}:\\", letter as char));
        for i in 0..parts.len().saturating_sub(1) { tries.push(root.join(tail(i))); }
    }
    for t in tries {
        let mut found = easyworship_folder(&t, &label);
        if !found.is_empty() {
            for s in &mut found { s.profile = Some(name.clone()); }
            return Ok(found);
        }
    }
    let mut s = source("easyworship", format!("EasyWorship profile “{name}”"), file);
    s.profile = Some(name);
    s.missing = Some(dir);
    Ok(vec![s])
}

/// Profiles saved in the usual places: Desktop, Documents, Downloads, and the top of each drive.
fn find_profiles() -> Vec<PathBuf> {
    let mut out = Vec::new();
    for var in ["USERPROFILE", "PUBLIC"] {
        if let Ok(home) = std::env::var(var) {
            for f in ["Desktop", "Documents", "Downloads", "OneDrive\\Desktop", "OneDrive\\Documents"] {
                walk(&PathBuf::from(&home).join(f), 3, &mut out, &["ewp"]);
            }
        }
    }
    for letter in b'C'..=b'Z' {
        walk(&PathBuf::from(format!("{}:\\", letter as char)), 1, &mut out, &["ewp"]);
    }
    out
}

fn walk(dir: &Path, depth: usize, out: &mut Vec<PathBuf>, ext: &[&str]) {
    if depth == 0 || out.len() >= 5000 {
        return;
    }
    let Ok(list) = std::fs::read_dir(dir) else { return };
    for e in list.flatten() {
        let p = e.path();
        if p.is_dir() {
            walk(&p, depth - 1, out, ext);
        } else {
            let x = p.extension().and_then(|x| x.to_str()).unwrap_or("").to_lowercase();
            if ext.contains(&x.as_str()) {
                out.push(p);
            }
        }
    }
}
const SONG_FILES: &[&str] = &["show", "pro", "pro6", "pro5", "xml", "cho", "crd", "chopro", "chordpro", "sng", "usr", "txt", "vpagd", "json"];
/// Video and sound types the browser engine inside the app can't play.
const OTHER_MEDIA: &[&str] = &["wmv", "avi", "mpg", "mpeg", "mkv", "flv", "3gp", "mts", "m2ts", "ts", "vob", "asf", "divx", "mod", "wma", "aiff", "aif", "mid", "midi"];
const MEDIA_FILES: &[&str] = &["jpg", "jpeg", "png", "bmp", "gif", "webp", "mp4", "m4v", "mov", "webm", "mp3", "wav", "m4a"];
fn strings(v: Vec<PathBuf>) -> Vec<String> {
    v.into_iter().map(|p| p.to_string_lossy().to_string()).collect()
}

/// Song files in a folder the user chose (and the folders in it).
pub fn song_files_in(folder: &str) -> Vec<String> {
    let mut out = Vec::new();
    walk(Path::new(folder), 5, &mut out, SONG_FILES);
    // OpenSong songs have no extension.
    if out.is_empty() {
        walk(Path::new(folder), 3, &mut out, &[""]);
    }
    strings(out)
}

/// Other church software on this computer, with what can be brought over.
pub fn find_import_sources() -> Vec<ImportSource> {
    let mut out: Vec<ImportSource> = Vec::new();
    // Every EasyWorship profile ("Default" and any others).
    if let Ok(profiles) = std::fs::read_dir(easyworship_root()) {
        for p in profiles.flatten().map(|e| e.path()).filter(|p| p.is_dir()) {
            let profile = p.file_name().and_then(|n| n.to_str()).unwrap_or("").to_string();
            let label = if profile == "Default" { String::new() } else { format!(" ({profile})") };
            out.extend(easyworship_folder(&p, &label));
        }
    }
    // Saved profiles (.ewp) whose folder isn't listed yet.
    let mut missing = std::collections::HashSet::new();
    for f in find_profiles() {
        for s in easyworship_profile(&f).unwrap_or_default() {
            let key = s.missing.clone().map(|m| format!("{}|{m}", s.name).to_lowercase());
            if match key { Some(k) => missing.insert(k), None => !out.iter().any(|o| o.path.eq_ignore_ascii_case(&s.path)) } {
                out.push(s);
            }
        }
    }
    if let Ok(app) = std::env::var("APPDATA") {
        let db = PathBuf::from(app).join("openlp\\data\\songs\\songs.sqlite");
        if db.exists() {
            out.push(source("openlp", "OpenLP".into(), &db));
        }
    }
    if let Ok(home) = std::env::var("USERPROFILE") {
        for (name, dir) in [("FreeShow", "FreeShow\\Shows"), ("ProPresenter 7", "ProPresenter\\Libraries"), ("ProPresenter 6", "ProPresenter6"), ("OpenSong", "OpenSong\\Songs"), ("VideoPsalm", "VideoPsalm")] {
            let p = PathBuf::from(&home).join("Documents").join(dir);
            if !p.is_dir() {
                continue;
            }
            let files = song_files_in(&p.to_string_lossy());
            if !files.is_empty() {
                let mut s = source("files", name.into(), &p);
                s.files = files;
                out.push(s);
            }
        }
    }
    out
}

/// OpenLP's songs (its words are XML, which the app reads).
pub fn import_openlp(path: &str) -> Result<Vec<ImportedSong>, String> {
    let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX).map_err(|e| format!("Couldn't open OpenLP's songs: {e}"))?;
    let mut stmt = db
        .prepare("SELECT s.title, COALESCE((SELECT group_concat(a.display_name, ', ') FROM authors_songs x JOIN authors a ON a.id = x.author_id WHERE x.song_id = s.id), ''), COALESCE(s.copyright,''), COALESCE(s.lyrics,'') FROM songs s")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| Ok(ImportedSong { title: r.get(0)?, author: r.get(1)?, copyright: r.get(2)?, words: r.get(3)? }))
        .map_err(|e| e.to_string())?;
    Ok(rows.filter_map(Result::ok).collect())
}

/// Reads songs from an EasyWorship database folder, 2009 or 6/7 (read-only; EasyWorship is not changed).
pub fn import_easyworship(folder: &str) -> Result<Vec<ImportedSong>, String> {
    let dir = Path::new(folder);
    if !dir.join("SongWords.db").exists() {
        let field = |r: &std::collections::HashMap<String, String>, n: &str| r.get(n).cloned().unwrap_or_default();
        return Ok(crate::paradox::read_table(&dir.join("Songs.DB"))?
            .iter()
            .map(|r| ImportedSong { title: field(r, "Title"), author: field(r, "Author"), copyright: field(r, "Copyright"), words: field(r, "Words") })
            .filter(|s| !s.title.trim().is_empty() || !s.words.is_empty())
            .collect());
    }
    let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let songs = Connection::open_with_flags(dir.join("Songs.db"), flags)
        .map_err(|e| format!("Couldn't open EasyWorship's Songs.db: {e}"))?;
    let words = Connection::open_with_flags(dir.join("SongWords.db"), flags)
        .map_err(|e| format!("Couldn't open EasyWorship's SongWords.db: {e}"))?;

    let mut stmt = songs
        .prepare("SELECT rowid, COALESCE(title,''), COALESCE(author,''), COALESCE(copyright,'') FROM song")
        .map_err(|e| e.to_string())?;
    let rows: Vec<(i64, String, String, String)> = stmt
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
        .map_err(|e| e.to_string())?
        .filter_map(Result::ok)
        .collect();

    let mut wstmt = words
        .prepare("SELECT words FROM word WHERE song_id = ?1")
        .map_err(|e| e.to_string())?;
    let mut out = Vec::with_capacity(rows.len());
    for (id, title, author, copyright) in rows {
        let w: String = wstmt.query_row([id], |r| r.get(0)).unwrap_or_default();
        if title.trim().is_empty() && w.is_empty() {
            continue;
        }
        out.push(ImportedSong { title, author, copyright, words: w });
    }
    Ok(out)
}

pub fn read_text_files(paths: Vec<String>) -> Result<Vec<TextFile>, String> {
    let mut out = Vec::new();
    for p in paths {
        let path = PathBuf::from(&p);
        let bytes = std::fs::read(&path).map_err(|e| format!("Couldn't read {p}: {e}"))?;
        // Song files are usually UTF-8, sometimes UTF-16 (Windows) or Windows-1252.
        let text = if bytes.starts_with(&[0xFF, 0xFE]) {
            let u: Vec<u16> = bytes[2..].chunks(2).map(|c| u16::from_le_bytes([c[0], *c.get(1).unwrap_or(&0)])).collect();
            String::from_utf16_lossy(&u)
        } else {
            match String::from_utf8(bytes.clone()) {
                Ok(s) => s.trim_start_matches('\u{feff}').to_string(),
                Err(_) => bytes.iter().map(|&b| b as char).collect(),
            }
        };
        let name = path.file_stem().and_then(|s| s.to_str()).unwrap_or("Song").to_string();
        out.push(TextFile { name, text });
    }
    Ok(out)
}

pub fn open_sound_settings() {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let _ = std::process::Command::new("cmd")
            .args(["/C", "start", "", "ms-settings:sound"])
            .creation_flags(0x0800_0000)
            .spawn();
    }
}

/// The names of all fonts installed on this computer (for the font pickers).
pub fn list_fonts() -> Vec<String> {
    let mut cmd = std::process::Command::new("powershell.exe");
    cmd.args([
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "[Console]::OutputEncoding=[Text.Encoding]::UTF8; Add-Type -AssemblyName System.Drawing; (New-Object System.Drawing.Text.InstalledFontCollection).Families | ForEach-Object { $_.Name }",
    ]);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let Ok(out) = cmd.output() else { return vec![] };
    let mut names: Vec<String> = String::from_utf8_lossy(&out.stdout).lines().map(|l| l.trim().to_string()).filter(|l| !l.is_empty()).collect();
    names.sort_by_key(|n| n.to_lowercase());
    names.dedup();
    names
}

/// Saves text to a file the user chose (e.g. a schedule).
pub fn write_text_file(path: &str, text: &str) -> Result<(), String> {
    std::fs::write(path, text).map_err(|e| format!("Couldn't save the file: {e}"))
}

/// Remote control for Stream Deck (Bitfocus Companion "HTTP request"), Elgato's own website buttons, AutoHotkey…
/// Only this computer can reach it (127.0.0.1). GET http://127.0.0.1:18300/action/next → the app does "next".
pub fn start_remote_server<F: Fn(String) + Send + 'static>(on_action: F) {
    std::thread::spawn(move || {
        let Ok(listener) = std::net::TcpListener::bind(("127.0.0.1", 18300)) else { return };
        for stream in listener.incoming().flatten() {
            use std::io::{Read, Write};
            let mut stream = stream;
            let _ = stream.set_read_timeout(Some(std::time::Duration::from_millis(800)));
            let mut buf = [0u8; 2048];
            let n = stream.read(&mut buf).unwrap_or(0);
            let req = String::from_utf8_lossy(&buf[..n]);
            let path = req.split_whitespace().nth(1).unwrap_or("/");
            let action: String = path
                .trim_start_matches('/')
                .trim_start_matches("action/")
                .chars()
                .take_while(|c| c.is_ascii_alphanumeric() || *c == '-')
                .take(40)
                .collect();
            let (status, body) = if action.is_empty() {
                ("200 OK", "WorshipHQ Live remote. Try /action/next, /action/previous, /action/send, /action/black, /action/clear, /action/logo".to_string())
            } else {
                on_action(action.clone());
                ("200 OK", format!("{{\"ok\":true,\"action\":\"{action}\"}}"))
            };
            let _ = write!(stream, "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nAccess-Control-Allow-Origin: *\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
        }
    });
}

#[cfg(test)]
mod tests {
    #[test]
    fn profile() {
        for f in std::env::var("EWP").unwrap_or_default().split(';').filter(|f| !f.is_empty()) {
            for s in super::easyworship_profile(std::path::Path::new(f)).unwrap() {
                println!("{} | {} | media {} {:?} decks {} backgrounds {} unplayable {} gone {:?} | missing {:?} | songs {:?}", s.name, s.path, s.media.len(), s.media.iter().take(8).collect::<Vec<_>>(), s.decks.len(), s.backgrounds.len(), s.unplayable.len(), s.gone, s.missing, super::import_easyworship(&s.path).map(|x| x.len()).ok());
            }
        }
        for s in super::find_import_sources() { println!("FOUND {} | {} | missing {:?}", s.name, s.path, s.missing); }
    }
}
