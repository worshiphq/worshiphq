//! EasyWorship 6/7 schedules (.ewsx): a zip with a SQLite database (main.db) and the pictures, videos and
//! PowerPoints the schedule uses. Each schedule item is a "presentation" with its slides; each slide has elements
//! whose words (RTF) or files are "resources". Read only: the file is not changed.

use rusqlite::{types::Value, Connection};
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::io::Read;
use std::path::{Path, PathBuf};

#[derive(Serialize, Clone)]
pub struct EwsFile {
    /// "image" | "video" | "audio" | "powerpoint"
    pub kind: String,
    pub name: String,
    /// Where it is now (taken out of the schedule, or still where EasyWorship had it). None = not found.
    pub path: Option<String>,
}

#[derive(Serialize)]
pub struct EwsSlide {
    pub title: String,
    /// The words of each text box, as EasyWorship stored them (RTF).
    pub texts: Vec<String>,
    pub media: Vec<EwsFile>,
    pub background: Option<EwsFile>,
}

#[derive(Serialize)]
pub struct EwsItem {
    pub title: String,
    /// EasyWorship's own kind number (song, scripture, media, presentation…).
    pub kind: i64,
    pub author: String,
    pub copyright: String,
    pub slides: Vec<EwsSlide>,
    pub powerpoint: Option<EwsFile>,
}

#[derive(Serialize)]
pub struct EwsSchedule {
    pub name: String,
    pub items: Vec<EwsItem>,
}

type Row = HashMap<String, Value>;

fn query(db: &Connection, sql: &str, arg: Option<i64>) -> Vec<Row> {
    let Ok(mut st) = db.prepare(sql) else { return vec![] };
    let names: Vec<String> = st.column_names().iter().map(|s| s.to_ascii_lowercase()).collect();
    let map = |r: &rusqlite::Row| -> rusqlite::Result<Row> {
        let mut m = HashMap::new();
        for (i, n) in names.iter().enumerate() {
            m.insert(n.clone(), r.get::<_, Value>(i).unwrap_or(Value::Null));
        }
        Ok(m)
    };
    let res = match arg {
        Some(a) => st.query_map([a], map).map(|it| it.filter_map(Result::ok).collect()),
        None => st.query_map([], map).map(|it| it.filter_map(Result::ok).collect()),
    };
    res.unwrap_or_default()
}

fn int(r: &Row, k: &str) -> Option<i64> {
    match r.get(k)? {
        Value::Integer(i) => Some(*i),
        Value::Real(f) => Some(*f as i64),
        Value::Text(t) => t.trim().parse().ok(),
        _ => None,
    }
}

fn text(r: &Row, k: &str) -> String {
    match r.get(k) {
        Some(Value::Text(t)) => t.clone(),
        Some(Value::Blob(b)) => String::from_utf8_lossy(b).to_string(),
        Some(Value::Integer(i)) => i.to_string(),
        _ => String::new(),
    }
}

fn base(name: &str) -> String {
    name.rsplit(['\\', '/']).next().unwrap_or(name).to_ascii_lowercase()
}

struct Reader {
    db: Connection,
    tables: HashSet<String>,
    /// Files taken out of the zip, by lower-case file name (and by full name inside the zip).
    unpacked: HashMap<String, PathBuf>,
}

impl Reader {
    fn has(&self, t: &str) -> bool {
        self.tables.contains(t)
    }

    fn one(&self, table: &str, resource: i64) -> Option<Row> {
        if !self.has(table) {
            return None;
        }
        query(&self.db, &format!("select * from {table} where resource_id = ?1 limit 1"), Some(resource)).into_iter().next()
    }

    /// Where a file the schedule uses is: inside the schedule, or still where it was on the computer it came from.
    fn locate(&self, row: &Row) -> (String, Option<String>) {
        let original = text(row, "original_filename");
        let mut tries: Vec<String> = vec![];
        if let Some(id) = int(row, "file_id") {
            if self.has("file") {
                if let Some(f) = query(&self.db, "select * from file where rowid = ?1", Some(id)).into_iter().next() {
                    for k in ["filename", "shared_filename", "file_hash"] {
                        let v = text(&f, k);
                        if !v.is_empty() {
                            tries.push(v);
                        }
                    }
                }
            }
        }
        if !original.is_empty() {
            tries.push(original.clone());
        }
        let name = if !original.is_empty() { original.clone() } else { tries.first().cloned().unwrap_or_default() };
        let shown = name.rsplit(['\\', '/']).next().unwrap_or(&name).to_string();
        for t in &tries {
            if let Some(p) = self.unpacked.get(&t.replace('\\', "/").to_ascii_lowercase()).or_else(|| self.unpacked.get(&base(t))) {
                return (shown, Some(p.to_string_lossy().to_string()));
            }
        }
        for t in &tries {
            let p = Path::new(t);
            if p.is_absolute() && p.is_file() {
                return (shown, Some(t.clone()));
            }
        }
        (shown, None)
    }

    /// A resource: its words (RTF) or its file.
    fn resource(&self, id: i64) -> (Option<String>, Option<EwsFile>) {
        if let Some(r) = self.one("resource_text", id) {
            let rtf = text(&r, "rtf");
            return (Some(rtf), None);
        }
        for (table, kind) in [("resource_image", "image"), ("resource_video", "video"), ("resource_audio", "audio"), ("resource_powerpoint", "powerpoint")] {
            if let Some(r) = self.one(table, id) {
                let (name, path) = self.locate(&r);
                return (None, Some(EwsFile { kind: kind.into(), name, path }));
            }
        }
        (None, None)
    }
}

fn unpack(file: &Path, dest: &Path) -> Result<HashMap<String, PathBuf>, String> {
    let f = std::fs::File::open(file).map_err(|e| format!("Couldn't open the schedule: {e}"))?;
    let mut zip = zip::ZipArchive::new(f).map_err(|_| "That file isn't an EasyWorship 6 or 7 schedule (.ewsx).".to_string())?;
    let mut out = HashMap::new();
    for i in 0..zip.len() {
        let Ok(mut entry) = zip.by_index(i) else { continue };
        if entry.is_dir() {
            continue;
        }
        let Some(rel) = entry.enclosed_name() else { continue };
        let target = dest.join(&rel);
        if let Some(parent) = target.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let mut bytes = Vec::new();
        if entry.read_to_end(&mut bytes).is_err() {
            continue;
        }
        if std::fs::write(&target, &bytes).is_err() {
            continue;
        }
        let full = rel.to_string_lossy().replace('\\', "/").to_ascii_lowercase();
        out.insert(base(&full), target.clone());
        out.insert(full, target);
    }
    Ok(out)
}

/// Reads an EasyWorship schedule: 6/7 (.ewsx, a zip) or 2009 (.ews, a flat file). Decided by what's in the file,
/// not the name, so a renamed file still works.
pub fn read_schedule(file: &str, temp: &Path) -> Result<EwsSchedule, String> {
    let head = std::fs::File::open(file)
        .and_then(|mut f| {
            let mut buf = [0u8; 4];
            use std::io::Read as _;
            f.read_exact(&mut buf).map(|_| buf)
        })
        .map_err(|e| format!("Couldn't open the schedule: {e}"))?;
    // EasyWorship 2009 files start with "Easy"; .ewsx zips start with "PK".
    if &head[..2] != b"PK" {
        return crate::ews2009::read(file, temp);
    }
    read_ewsx(file, temp)
}

fn read_ewsx(file: &str, temp: &Path) -> Result<EwsSchedule, String> {
    let path = Path::new(file);
    let dest = temp.join(format!("whq-ews-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dest).map_err(|e| e.to_string())?;
    let unpacked = unpack(path, &dest)?;
    let db_path = unpacked.get("main.db").cloned().ok_or_else(|| "That file has no schedule in it (main.db is missing).".to_string())?;
    let db = Connection::open_with_flags(&db_path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(|e| format!("Couldn't read the schedule: {e}"))?;
    let tables = query(&db, "select name from sqlite_master where type = 'table'", None)
        .iter()
        .map(|r| text(r, "name").to_ascii_lowercase())
        .collect();
    let rd = Reader { db, tables, unpacked };
    if !rd.has("presentation") || !rd.has("slide") {
        return Err("That file isn't an EasyWorship schedule.".into());
    }

    let mut items = vec![];
    // `select *` does not include the implicit rowid column, but presentation/slide rows are
    // referenced by rowid (slide.presentation_id → presentation.rowid), so select it explicitly.
    for p in query(&rd.db, "select rowid, * from presentation order by order_index, rowid", None) {
        let Some(pid) = int(&p, "rowid") else { continue };
        let mut item = EwsItem {
            title: text(&p, "title").trim().to_string(),
            kind: int(&p, "presentation_type").unwrap_or(0),
            author: text(&p, "author").trim().to_string(),
            copyright: text(&p, "copyright").trim().to_string(),
            slides: vec![],
            powerpoint: None,
        };
        for s in query(&rd.db, "select rowid, * from slide where presentation_id = ?1 order by order_index, rowid", Some(pid)) {
            let Some(sid) = int(&s, "rowid") else { continue };
            let mut slide = EwsSlide { title: text(&s, "title").trim().to_string(), texts: vec![], media: vec![], background: None };
            if rd.has("element") {
                for e in query(&rd.db, "select * from element where slide_id = ?1 order by order_index, rowid", Some(sid)) {
                    if let Some(bg) = int(&e, "background_resource_id") {
                        if let (_, Some(f)) = rd.resource(bg) {
                            if slide.background.is_none() && (f.kind == "image" || f.kind == "video") {
                                slide.background = Some(f);
                            }
                        }
                    }
                    if let Some(fg) = int(&e, "foreground_resource_id") {
                        match rd.resource(fg) {
                            (Some(rtf), _) if !rtf.trim().is_empty() => slide.texts.push(rtf),
                            (_, Some(f)) if f.kind == "powerpoint" => {
                                if item.powerpoint.is_none() {
                                    item.powerpoint = Some(f);
                                }
                            }
                            (_, Some(f)) => slide.media.push(f),
                            _ => {}
                        }
                    }
                }
            }
            if !slide.texts.is_empty() || !slide.media.is_empty() || slide.background.is_some() {
                item.slides.push(slide);
            }
        }
        if !item.slides.is_empty() || item.powerpoint.is_some() {
            items.push(item);
        }
    }
    let name = path.file_stem().and_then(|s| s.to_str()).unwrap_or("EasyWorship schedule").to_string();
    Ok(EwsSchedule { name, items })
}

#[cfg(test)]
mod tests {
    /// EWS_TEST=path\to\schedule.ewsx cargo test ews -- --nocapture
    #[test]
    fn ews() {
        let Ok(f) = std::env::var("EWS_TEST") else { return };
        let s = super::read_schedule(&f, &std::env::temp_dir()).unwrap();
        println!("{}", serde_json::to_string_pretty(&s).unwrap());
    }
}
