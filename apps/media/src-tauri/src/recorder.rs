//! Crash-safe sound recording.
//!
//! Audio is streamed to a .wav file on disk *as it is recorded*, a second or two at a time, so a
//! recording is never held whole in memory and can never be lost if the app or computer stops
//! unexpectedly. The file starts as `.part-<timestamp>.wav` (an unfinished marker); on a clean stop
//! its header is finalised and it is renamed. On the next launch any leftover `.part-*.wav` from a
//! crash is finalised from its size and recovered.

use std::fs::{self, File, OpenOptions};
use std::io::{Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// The recording currently being written to disk (None when idle).
pub struct Session {
    file: File,
    path: PathBuf,
    rate: u32,
    data_bytes: u64,
}

#[derive(Default)]
pub struct RecorderState {
    pub session: Mutex<Option<Session>>,
}

/// A finished recording on disk, handed back to the app.
#[derive(serde::Serialize)]
pub struct Recording {
    pub path: String,
    pub seconds: f64,
    pub bytes: u64,
    pub recovered: bool,
}

/// Recordings live under the media folder so the asset protocol (scope `$APPDATA/media/**`) can play them.
fn rec_dir(app_data: &Path) -> PathBuf {
    app_data.join("media").join("recordings")
}

/// A 44-byte mono 16-bit PCM WAV header for the given sample rate and data length.
fn write_header(file: &mut File, rate: u32, data_len: u32) -> std::io::Result<()> {
    let mut h = [0u8; 44];
    h[0..4].copy_from_slice(b"RIFF");
    h[4..8].copy_from_slice(&(36u32.wrapping_add(data_len)).to_le_bytes());
    h[8..12].copy_from_slice(b"WAVE");
    h[12..16].copy_from_slice(b"fmt ");
    h[16..20].copy_from_slice(&16u32.to_le_bytes()); // fmt chunk size
    h[20..22].copy_from_slice(&1u16.to_le_bytes()); // PCM
    h[22..24].copy_from_slice(&1u16.to_le_bytes()); // mono
    h[24..28].copy_from_slice(&rate.to_le_bytes());
    h[28..32].copy_from_slice(&rate.wrapping_mul(2).to_le_bytes()); // byte rate (mono, 16-bit)
    h[32..34].copy_from_slice(&2u16.to_le_bytes()); // block align
    h[34..36].copy_from_slice(&16u16.to_le_bytes()); // bits per sample
    h[36..40].copy_from_slice(b"data");
    h[40..44].copy_from_slice(&data_len.to_le_bytes());
    file.seek(SeekFrom::Start(0))?;
    file.write_all(&h)?;
    Ok(())
}

/// Read the sample rate out of an existing WAV header (bytes 24..28), for recovery.
fn read_rate(path: &Path) -> Option<u32> {
    let bytes = fs::read(path).ok()?;
    if bytes.len() < 28 {
        return None;
    }
    Some(u32::from_le_bytes([bytes[24], bytes[25], bytes[26], bytes[27]]))
}

/// A free "<base> <date>.wav" path in the recordings folder (adds a counter if one already exists).
fn friendly_path(dir: &Path, base: &str) -> PathBuf {
    let now = chrono_like_stamp();
    let mut candidate = dir.join(format!("{} {}.wav", base, now));
    let mut n = 2;
    while candidate.exists() {
        candidate = dir.join(format!("{} {} ({}).wav", base, now, n));
        n += 1;
    }
    candidate
}

/// A simple local date-time stamp like "2026-12-07 14.05.32" without pulling in a date crate.
fn chrono_like_stamp() -> String {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    // Days since epoch -> civil date (Howard Hinnant's algorithm).
    let days = (secs / 86_400) as i64;
    let rem = secs % 86_400;
    let (h, mi, s) = (rem / 3600, (rem % 3600) / 60, rem % 60);
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    format!("{:04}-{:02}-{:02} {:02}.{:02}.{:02}", y, m, d, h, mi, s)
}

/// Begin a recording: create the part file and write a placeholder header.
pub fn start(app_data: &Path, rate: u32) -> Result<Session, String> {
    let dir = rec_dir(app_data);
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let path = dir.join(format!(".part-{}.wav", ts));
    let mut file = OpenOptions::new()
        .create(true)
        .write(true)
        .read(true)
        .truncate(true)
        .open(&path)
        .map_err(|e| e.to_string())?;
    let safe_rate = if rate == 0 { 48_000 } else { rate };
    write_header(&mut file, safe_rate, 0).map_err(|e| e.to_string())?;
    file.seek(SeekFrom::End(0)).map_err(|e| e.to_string())?;
    Ok(Session { file, path, rate: safe_rate, data_bytes: 0 })
}

/// Append raw 16-bit little-endian PCM to the recording.
pub fn write(session: &mut Session, bytes: &[u8]) -> Result<(), String> {
    session.file.write_all(bytes).map_err(|e| e.to_string())?;
    session.data_bytes += bytes.len() as u64;
    Ok(())
}

/// Finalise the header and rename the part file into its finished name.
pub fn finish(app: &tauri::AppHandle, mut session: Session) -> Result<Recording, String> {
    use tauri::Manager;
    let data_len = session.data_bytes.min(u32::MAX as u64) as u32;
    write_header(&mut session.file, session.rate, data_len).map_err(|e| e.to_string())?;
    session.file.flush().map_err(|e| e.to_string())?;
    drop(session.file);
    let dir = session.path.parent().map(|p| p.to_path_buf()).unwrap_or_else(|| PathBuf::from("."));
    let final_path = friendly_path(&dir, "Recording");
    fs::rename(&session.path, &final_path).map_err(|e| e.to_string())?;
    let _ = app.asset_protocol_scope().allow_file(&final_path);
    let seconds = (session.data_bytes as f64) / 2.0 / (session.rate.max(1) as f64);
    Ok(Recording {
        path: final_path.to_string_lossy().into_owned(),
        seconds,
        bytes: 44 + session.data_bytes,
        recovered: false,
    })
}

/// Throw away the recording in progress.
pub fn cancel(session: Session) {
    let path = session.path.clone();
    drop(session.file);
    let _ = fs::remove_file(path);
}

/// Finalise and recover any leftover `.part-*.wav` files from a previous crash.
pub fn recover(app: &tauri::AppHandle, app_data: &Path) -> Vec<Recording> {
    use tauri::Manager;
    let dir = rec_dir(app_data);
    let mut out = Vec::new();
    let entries = match fs::read_dir(&dir) {
        Ok(e) => e,
        Err(_) => return out,
    };
    for entry in entries.flatten() {
        let p = entry.path();
        let name = p.file_name().and_then(|n| n.to_str()).unwrap_or("").to_string();
        if !name.starts_with(".part-") || !name.ends_with(".wav") {
            continue;
        }
        let total = match fs::metadata(&p) {
            Ok(m) => m.len(),
            Err(_) => continue,
        };
        if total <= 44 {
            let _ = fs::remove_file(&p);
            continue;
        }
        let rate = read_rate(&p).filter(|r| *r > 0).unwrap_or(48_000);
        let data_len = (total - 44).min(u32::MAX as u64) as u32;
        if let Ok(mut f) = OpenOptions::new().write(true).read(true).open(&p) {
            let _ = write_header(&mut f, rate, data_len);
            let _ = f.flush();
        }
        let final_path = friendly_path(&dir, "Recovered recording");
        if fs::rename(&p, &final_path).is_ok() {
            let _ = app.asset_protocol_scope().allow_file(&final_path);
            let seconds = (data_len as f64) / 2.0 / (rate as f64);
            out.push(Recording {
                path: final_path.to_string_lossy().into_owned(),
                seconds,
                bytes: total,
                recovered: true,
            });
        }
    }
    out
}

/// Remove a recording file (only ever our own recordings paths are passed here).
pub fn delete(path: &str) -> Result<(), String> {
    fs::remove_file(path).map_err(|e| e.to_string())
}

/// Copy a finished recording to a destination the operator chose (for large WAV exports).
pub fn copy(from: &str, to: &str) -> Result<(), String> {
    fs::copy(from, to).map(|_| ()).map_err(|e| e.to_string())
}

/// Save an already-built WAV (its bytes) as a brand-new recording in the recordings folder, and
/// allow the asset protocol to play it. Used when the editor splits one recording into two.
pub fn save_wav(app: &tauri::AppHandle, app_data: &Path, bytes: &[u8]) -> Result<String, String> {
    use tauri::Manager;
    let dir = rec_dir(app_data);
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = friendly_path(&dir, "Recording");
    fs::write(&path, bytes).map_err(|e| e.to_string())?;
    let _ = app.asset_protocol_scope().allow_file(&path);
    Ok(path.to_string_lossy().into_owned())
}
