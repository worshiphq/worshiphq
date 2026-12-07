mod bible;
mod licensing;
mod stamp;
mod ewb;
mod ews_schedule;
mod ews2009;
mod schedule_archive;
mod overlay;
mod extras;
mod media;
mod paradox;
mod phone;
mod recorder;
mod voice;
mod whisper;
mod stock;

use serde::Serialize;
use std::sync::Mutex;
use tauri::{Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder};

/// What the projector is showing, so a projector window that opens late can catch up.
#[derive(Default)]
struct OutputState {
    slide: Mutex<Option<String>>,
    black: Mutex<bool>,
    stage: Mutex<Option<String>>,
    alert: Mutex<Option<String>>,
    /// Ticker, props and screen tuning: kind → JSON (sent to the projector and remembered for when it reopens).
    extras: Mutex<std::collections::HashMap<String, String>>,
}

#[derive(Serialize)]
struct OutputSnapshot {
    slide: Option<String>,
    black: bool,
}

#[derive(Debug, Serialize)]
pub struct DisplayInfo {
    pub id: u32,
    pub name: String,
    pub width: u32,
    pub height: u32,
    pub is_primary: bool,
}

/// Lists the screens plugged into this computer, so the app can tell whether a projector is connected.
#[tauri::command]
fn list_displays(app: tauri::AppHandle) -> Vec<DisplayInfo> {
    let primary_pos = app
        .primary_monitor()
        .ok()
        .flatten()
        .map(|m| (m.position().x, m.position().y));
    let monitors = app.available_monitors().unwrap_or_default();
    if monitors.is_empty() {
        return vec![DisplayInfo {
            id: 0,
            name: "Main screen".to_string(),
            width: 1920,
            height: 1080,
            is_primary: true,
        }];
    }
    monitors
        .iter()
        .enumerate()
        .map(|(i, m)| DisplayInfo {
            id: i as u32,
            name: m.name().cloned().unwrap_or_else(|| format!("Screen {}", i + 1)),
            width: m.size().width,
            height: m.size().height,
            is_primary: primary_pos
                .map(|p| p == (m.position().x, m.position().y))
                .unwrap_or(i == 0),
        })
        .collect()
}

#[tauri::command]
fn go_live(app: tauri::AppHandle, output: State<OutputState>, slide_json: String) -> Result<(), String> {
    *output.slide.lock().unwrap() = Some(slide_json.clone());
    *output.black.lock().unwrap() = false;
    overlay::push_slide(&slide_json);
    if let Some(projection) = app.get_webview_window("projection") {
        projection
            .emit("slide-update", &slide_json)
            .map_err(|e| e.to_string())?;
    }
    if let Some(obs) = app.get_webview_window("obs") {
        let _ = obs.emit("slide-update", &slide_json);
    }
    Ok(())
}

#[tauri::command]
fn go_black(app: tauri::AppHandle, output: State<OutputState>) -> Result<(), String> {
    *output.black.lock().unwrap() = true;
    overlay::hide();
    if let Some(projection) = app.get_webview_window("projection") {
        projection
            .emit("go-black", ())
            .map_err(|e| e.to_string())?;
    }
    if let Some(obs) = app.get_webview_window("obs") {
        let _ = obs.emit("go-black", ());
    }
    Ok(())
}

#[tauri::command]
fn go_clear(app: tauri::AppHandle, output: State<OutputState>) -> Result<(), String> {
    *output.slide.lock().unwrap() = None;
    *output.black.lock().unwrap() = false;
    overlay::clear();
    if let Some(projection) = app.get_webview_window("projection") {
        projection
            .emit("go-clear", ())
            .map_err(|e| e.to_string())?;
    }
    if let Some(obs) = app.get_webview_window("obs") {
        let _ = obs.emit("go-clear", ());
    }
    Ok(())
}

/// Tauri's default WebView2 switches, plus letting videos and music play with sound without a click
/// (the projector window is never clicked).
/// The app asks for the microphone, MIDI controllers and the like, on its own pages only. Windows' browser engine would
/// show a pop-up headed "tauri.localhost" for each. They are answered yes here, for our own pages and nothing else.
#[cfg(windows)]
fn allow_own_permissions(window: &tauri::WebviewWindow) {
    let _ = window.with_webview(|webview| unsafe {
        use webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_PERMISSION_STATE_ALLOW;
        let Ok(core) = webview.controller().CoreWebView2() else { return };
        let handler = webview2_com::PermissionRequestedEventHandler::create(Box::new(|_, args| {
            if let Some(args) = args {
                let mut uri = Default::default();
                args.Uri(&mut uri)?;
                let uri = webview2_com::take_pwstr(uri);
                if uri.starts_with("http://tauri.localhost") || uri.starts_with("https://tauri.localhost") || uri.starts_with("http://localhost:1420") {
                    args.SetState(COREWEBVIEW2_PERMISSION_STATE_ALLOW)?;
                }
            }
            Ok(())
        }));
        let mut token = 0i64;
        let _ = core.add_PermissionRequested(&handler, &mut token);
    });
}

const BROWSER_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,CalculateNativeWinOcclusion --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows --autoplay-policy=no-user-gesture-required --use-fake-ui-for-media-stream";

/// Opens (or moves) one of the output windows: the projector, or the stage display for the preacher and band.
async fn open_output_window(
    app: tauri::AppHandle,
    label: &str,
    route: &str,
    title: &str,
    monitor_index: Option<usize>,
) -> Result<(), String> {
    let monitors = app.available_monitors().map_err(|e| e.to_string())?;
    let primary_pos = app
        .primary_monitor()
        .ok()
        .flatten()
        .map(|m| (m.position().x, m.position().y));
    // The stage display should not land on the projector's screen when another one is free.
    let projector_pos = if label == "stage" {
        app.get_webview_window("projection")
            .and_then(|w| w.current_monitor().ok().flatten())
            .map(|m| (m.position().x, m.position().y))
    } else {
        None
    };
    // Use the chosen screen, otherwise the first screen that is not the main one (nor the projector's).
    let target = monitor_index
        .and_then(|i| monitors.get(i))
        .or_else(|| {
            monitors.iter().find(|m| {
                let p = Some((m.position().x, m.position().y));
                p != primary_pos && p != projector_pos
            })
        })
        .or_else(|| {
            monitors
                .iter()
                .find(|m| Some((m.position().x, m.position().y)) != primary_pos)
        })
        .or(monitors.first());
    let same_as_main = target
        .map(|m| Some((m.position().x, m.position().y)) == primary_pos)
        .unwrap_or(true);

    // Already open: just move it to the chosen screen.
    if let Some(win) = app.get_webview_window(label) {
        if let Some(mon) = target {
            let _ = win.set_fullscreen(false);
            let _ = win.set_position(tauri::PhysicalPosition::new(mon.position().x, mon.position().y));
            if !same_as_main {
                let _ = win.set_fullscreen(true);
            }
        }
        return Ok(());
    }

    let (x, y, w, h) = if let Some(mon) = target {
        let pos = mon.position();
        let size = mon.size();
        (pos.x, pos.y, size.width, size.height)
    } else {
        (0, 0, 1920, 1080)
    };

    let url = if cfg!(debug_assertions) {
        WebviewUrl::External(format!("http://localhost:1420/#{route}").parse().unwrap())
    } else {
        WebviewUrl::App(format!("index.html#{route}").into())
    };

    let scale = target.map(|m| m.scale_factor()).unwrap_or(1.0);
    // Same browser settings as the main window (Tauri's defaults + videos/music may start with sound by themselves).
    let builder = WebviewWindowBuilder::new(&app, label, url)
        .title(title)
        .additional_browser_args(BROWSER_ARGS);
    let builder = if same_as_main {
        // Only one screen (e.g. testing on a laptop): a normal window you can move, resize and close.
        builder
            .inner_size(960.0, 540.0)
            .center()
            .decorations(true)
            .resizable(true)
    } else {
        builder
            .position(x as f64 / scale, y as f64 / scale)
            .inner_size(w as f64 / scale, h as f64 / scale)
            .decorations(false)
            .always_on_top(true)
            .fullscreen(true)
            .focused(false)
    };
    builder.build().map_err(|e| e.to_string())?;
    keep_operator_reachable(&app);
    Ok(())
}

/// The projector and stage windows stay on top of their own screen, except while the operator's window is on that
/// screen too: then the operator's window must be reachable (clicking the projector still brings it forward).
fn keep_operator_reachable(app: &tauri::AppHandle) {
    static COVERED: std::sync::Mutex<[Option<bool>; 2]> = std::sync::Mutex::new([None, None]);
    let Some(main) = app.get_webview_window("main") else { return };
    let (Ok(pos), Ok(size)) = (main.outer_position(), main.outer_size()) else { return };
    let minimised = main.is_minimized().unwrap_or(false);
    for (i, label) in ["projection", "stage"].iter().enumerate() {
        let Some(win) = app.get_webview_window(label) else {
            if let Ok(mut c) = COVERED.lock() { c[i] = None; }
            continue;
        };
        if win.is_decorated().unwrap_or(true) {
            continue; // an ordinary window (one screen only)
        }
        let Ok(Some(mon)) = win.current_monitor() else { continue };
        let (mp, ms) = (mon.position(), mon.size());
        // How much of the operator's window is on the projector's screen?
        let w = (pos.x + size.width as i32).min(mp.x + ms.width as i32) - pos.x.max(mp.x);
        let h = (pos.y + size.height as i32).min(mp.y + ms.height as i32) - pos.y.max(mp.y);
        // A maximised window reaches about 8 px over the edge of its own screen: that isn't "on" the other one.
        let covered = !minimised && w > 60 && h > 30;
        let changed = COVERED.lock().map(|mut c| { let ch = c[i] != Some(covered); c[i] = Some(covered); ch }).unwrap_or(false);
        if changed {
            let _ = win.set_always_on_top(!covered);
            if covered {
                let _ = main.set_focus();
            }
        }
    }
}

/// Esc on the projector: bring the operator's window to the front.
#[tauri::command]
async fn leave_projector(app: tauri::AppHandle) {
    if let Some(p) = app.get_webview_window("projection") {
        // One screen: back to an ordinary window.
        if p.is_decorated().unwrap_or(false) && p.is_fullscreen().unwrap_or(false) {
            let _ = p.set_fullscreen(false);
        }
    }
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.unminimize();
        let _ = main.set_focus();
    }
}

/// Double-click on the projector when there is only one screen: fill the screen (Esc comes back).
#[tauri::command]
async fn projector_full(app: tauri::AppHandle) {
    if let Some(p) = app.get_webview_window("projection") {
        if p.is_decorated().unwrap_or(false) {
            let full = p.is_fullscreen().unwrap_or(false);
            let _ = p.set_fullscreen(!full);
        }
    }
}

#[tauri::command]
async fn open_projection_window(app: tauri::AppHandle, monitor_index: Option<usize>) -> Result<(), String> {
    open_output_window(app, "projection", "projection", "WorshipHQ — Projector", monitor_index).await
}

/// A window for livestreaming: the words only, as a lower third on green (OBS: Window Capture + Color Key).
#[tauri::command]
async fn open_obs_window(app: tauri::AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("obs") {
        let _ = win.unminimize();
        let _ = win.set_focus();
        return Ok(());
    }
    let url = if cfg!(debug_assertions) {
        WebviewUrl::External("http://localhost:1420/#obs".parse().unwrap())
    } else {
        WebviewUrl::App("index.html#obs".into())
    };
    WebviewWindowBuilder::new(&app, "obs", url)
        .title("WorshipHQ — Livestream words (OBS)")
        .additional_browser_args(BROWSER_ARGS)
        .inner_size(1280.0, 720.0)
        .resizable(true)
        .decorations(true)
        .build()
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
async fn open_stage_window(app: tauri::AppHandle, monitor_index: Option<usize>) -> Result<(), String> {
    open_output_window(app, "stage", "stage", "WorshipHQ — Stage display", monitor_index).await
}

#[tauri::command]
async fn close_stage_window(app: tauri::AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("stage") {
        win.close().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn stage_is_open(app: tauri::AppHandle) -> bool {
    app.get_webview_window("stage").is_some()
}

/// Current slide, next slide, clock/timer and a message for the stage display.
#[tauri::command]
fn stage_update(app: tauri::AppHandle, output: State<OutputState>, state_json: String) -> Result<(), String> {
    *output.stage.lock().unwrap() = Some(state_json.clone());
    if let Some(win) = app.get_webview_window("stage") {
        win.emit("stage-update", &state_json).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn get_stage_state(output: State<OutputState>) -> Option<String> {
    output.stage.lock().unwrap().clone()
}

/// A message across the bottom of the projector (e.g. a nursery call). Empty text removes it.
#[tauri::command]
fn send_alert(app: tauri::AppHandle, output: State<OutputState>, alert_json: String) -> Result<(), String> {
    *output.alert.lock().unwrap() = Some(alert_json.clone());
    if let Some(win) = app.get_webview_window("projection") {
        win.emit("alert-update", &alert_json).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// A video on the projector that should lead on to the next slide has finished.
#[tauri::command]
fn video_ended(app: tauri::AppHandle) {
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.emit("video-ended", ());
    }
}

/// The projector reports where its video has got to, so the operator's controls can follow it.
#[tauri::command]
fn media_status(app: tauri::AppHandle, json: String) {
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.emit("media-status", json);
    }
}

// ── Sound recorder (streams to disk so a recording can never be lost) ──

#[tauri::command]
fn recorder_start(app: tauri::AppHandle, state: State<recorder::RecorderState>, sample_rate: u32) -> Result<(), String> {
    let session = recorder::start(&bible_dir(&app), sample_rate)?;
    *state.session.lock().unwrap() = Some(session);
    Ok(())
}

#[tauri::command]
async fn recorder_write(state: State<'_, recorder::RecorderState>, request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("Expected audio bytes".into());
    };
    let mut guard = state.session.lock().unwrap();
    let session = guard.as_mut().ok_or("No recording in progress")?;
    recorder::write(session, bytes)
}

#[tauri::command]
fn recorder_finish(app: tauri::AppHandle, state: State<recorder::RecorderState>) -> Result<recorder::Recording, String> {
    let session = state.session.lock().unwrap().take().ok_or("No recording in progress")?;
    recorder::finish(&app, session)
}

#[tauri::command]
fn recorder_cancel(state: State<recorder::RecorderState>) {
    if let Some(session) = state.session.lock().unwrap().take() {
        recorder::cancel(session);
    }
}

#[tauri::command]
fn recorder_recover(app: tauri::AppHandle) -> Vec<recorder::Recording> {
    recorder::recover(&app, &bible_dir(&app))
}

#[tauri::command]
fn recorder_read(path: String) -> Result<Vec<u8>, String> {
    std::fs::read(&path).map_err(|e| e.to_string())
}

#[tauri::command]
fn recorder_delete(path: String) -> Result<(), String> {
    recorder::delete(&path)
}

#[tauri::command]
fn recorder_copy(from: String, to: String) -> Result<(), String> {
    recorder::copy(&from, &to)
}

/// Save a complete WAV (sent as raw bytes) as a new recording in the recordings folder; returns its path.
#[tauri::command]
async fn recorder_save(app: tauri::AppHandle, request: tauri::ipc::Request<'_>) -> Result<String, String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("Expected audio bytes".into());
    };
    recorder::save_wav(&app, &bible_dir(&app), bytes)
}

/// Ticker, props or screen tuning for the projector (one channel for all the extra layers).
#[tauri::command]
fn send_extra(app: tauri::AppHandle, output: State<OutputState>, kind: String, json: String) -> Result<(), String> {
    output.extras.lock().unwrap().insert(kind.clone(), json.clone());
    let payload = serde_json::json!({ "kind": kind, "json": json }).to_string();
    if let Some(win) = app.get_webview_window("projection") {
        win.emit("extra-update", &payload).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn get_extras(output: State<OutputState>) -> std::collections::HashMap<String, String> {
    output.extras.lock().unwrap().clone()
}

#[tauri::command]
fn get_alert_state(output: State<OutputState>) -> Option<String> {
    output.alert.lock().unwrap().clone()
}

#[tauri::command]
fn find_easyworship() -> Option<String> {
    extras::find_easyworship()
}

#[tauri::command]
async fn import_easyworship(folder: String) -> Result<Vec<extras::ImportedSong>, String> {
    extras::import_easyworship(&folder)
}

/// Reads an EasyWorship 6/7 schedule (.ewsx): its items in order, their words, and the files it uses.
#[tauri::command]
async fn read_easyworship_schedule(path: String) -> Result<ews_schedule::EwsSchedule, String> {
    ews_schedule::read_schedule(&path, &std::env::temp_dir())
}

/// Reads an OpenLP service file (.osz / .oszl): its service JSON and any pictures, videos and
/// presentations packed inside, so the app can bring them in.
#[tauri::command]
async fn read_openlp_service(path: String) -> Result<schedule_archive::OpenLpService, String> {
    schedule_archive::read_openlp_service(&path, &std::env::temp_dir())
}

/// Reads a ProPresenter 6 playlist (.pro6plx bundle, or a bare .pro6pl with its documents beside it).
#[tauri::command]
async fn read_propresenter_bundle(path: String) -> Result<schedule_archive::ProBundle, String> {
    schedule_archive::read_propresenter_bundle(&path, &std::env::temp_dir())
}

#[tauri::command]
async fn phone_start(app: tauri::AppHandle, pin: String) -> Result<String, String> {
    phone::start(pin, move |action| {
        if let Some(main) = app.get_webview_window("main") {
            let _ = main.emit("remote-action", action);
        }
    })
}

#[tauri::command]
async fn phone_stop() {
    phone::stop();
}

#[tauri::command]
async fn phone_state(json: String) {
    phone::set_state(json);
}

#[tauri::command]
async fn find_import_sources() -> Vec<extras::ImportSource> {
    extras::find_import_sources()
}

#[tauri::command]
async fn easyworship_profile(path: String) -> Result<Vec<extras::ImportSource>, String> {
    extras::easyworship_profile(std::path::Path::new(&path))
}

#[tauri::command]
async fn easyworship_in(folder: String, label: String) -> Vec<extras::ImportSource> {
    extras::easyworship_in(&folder, &label)
}

#[tauri::command]
async fn import_openlp(path: String) -> Result<Vec<extras::ImportedSong>, String> {
    extras::import_openlp(&path)
}

#[tauri::command]
async fn song_files_in(folder: String) -> Vec<String> {
    extras::song_files_in(&folder)
}

#[tauri::command]
async fn easyworship_backgrounds(app: tauri::AppHandle, folder: String, names: Vec<String>) -> Result<Vec<media::MediaFile>, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    extras::save_backgrounds(&folder, &names, &media::media_dir(&dir))
}

#[tauri::command]
async fn find_files(folder: String, names: Vec<String>) -> Vec<String> {
    extras::find_files(&folder, &names)
}

#[tauri::command]
async fn read_text_files(paths: Vec<String>) -> Result<Vec<extras::TextFile>, String> {
    extras::read_text_files(paths)
}

#[tauri::command]
fn write_text_file(path: String, text: String) -> Result<(), String> {
    extras::write_text_file(&path, &text)
}

#[tauri::command]
async fn list_fonts() -> Vec<String> {
    extras::list_fonts()
}

#[tauri::command]
fn open_sound_settings() {
    extras::open_sound_settings();
}

#[tauri::command]
fn get_output_state(output: State<OutputState>) -> OutputSnapshot {
    OutputSnapshot {
        slide: output.slide.lock().unwrap().clone(),
        black: *output.black.lock().unwrap(),
    }
}

/// Play / pause / restart a video that is on the projector.
#[tauri::command]
fn media_control(app: tauri::AppHandle, action: String) -> Result<(), String> {
    if let Some(projection) = app.get_webview_window("projection") {
        projection.emit("media-control", action).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn projection_is_open(app: tauri::AppHandle) -> bool {
    app.get_webview_window("projection").is_some()
}

#[tauri::command]
async fn media_import(app: tauri::AppHandle, paths: Vec<String>) -> Result<Vec<media::MediaFile>, String> {
    let files = media::import(&bible_dir(&app), paths)?;
    // Files added while the app is running must be allowed one by one, or the windows can't load them.
    for f in &files {
        let _ = app.asset_protocol_scope().allow_file(&f.path);
    }
    Ok(files)
}

#[tauri::command]
fn whisper_status(app: tauri::AppHandle) -> whisper::WhisperStatus {
    whisper::status(&bible_dir(&app))
}

#[tauri::command]
fn stock_bundled(app: tauri::AppHandle) -> Vec<stock::BundledStock> {
    let dir = app.path().resource_dir().unwrap_or_else(|_| std::path::PathBuf::from("."));
    let list = stock::bundled(&dir);
    for b in &list {
        let _ = app.asset_protocol_scope().allow_file(&b.path);
        let _ = app.asset_protocol_scope().allow_file(&b.thumb);
    }
    list
}

fn data_dir(app: &tauri::AppHandle) -> std::path::PathBuf {
    app.path().app_data_dir().unwrap_or_else(|_| std::path::PathBuf::from("."))
}

/// Is this computer licensed (a genuine WorshipHQ-signed licence for this computer, not expired)?
#[tauri::command]
fn licence_status(app: tauri::AppHandle) -> Result<stamp::StampStatus, String> {
    let hwid = licensing::get_hardware_id()?;
    Ok(stamp::status(&data_dir(&app), &hwid))
}

/// Keep the licence WorshipHQ sent after signing in or checking in.
#[tauri::command]
fn licence_save(app: tauri::AppHandle, licence: String) -> Result<stamp::StampStatus, String> {
    let hwid = licensing::get_hardware_id()?;
    stamp::save(&data_dir(&app), &hwid, &licence)
}

#[tauri::command]
fn licence_clear(app: tauri::AppHandle) -> Result<(), String> {
    stamp::clear(&data_dir(&app))
}

#[tauri::command]
async fn stock_download(app: tauri::AppHandle, url: String, ext: String, token: String, title: String, kind: String) -> Result<media::MediaFile, String> {
    let f = stock::download(&bible_dir(&app), &url, &ext, &token, &title, &kind)?;
    let _ = app.asset_protocol_scope().allow_file(&f.path);
    Ok(f)
}

#[tauri::command]
fn stock_progress(app: tauri::AppHandle, token: String, ext: String) -> u64 {
    stock::progress(&bible_dir(&app), &token, &ext)
}

#[tauri::command]
fn whisper_progress(app: tauri::AppHandle, model: Option<String>) -> whisper::WhisperProgress {
    whisper::progress(&bible_dir(&app), model.as_deref().unwrap_or("base"))
}

/// Loads the speech model and keeps it in memory while listening.
#[tauri::command]
async fn whisper_start(app: tauri::AppHandle, model: String, live: Option<bool>) -> Result<(), String> {
    whisper::start_server(&bible_dir(&app), &model, live.unwrap_or(false))
}

#[tauri::command]
fn whisper_stop() {
    whisper::stop_server();
}

#[tauri::command]
async fn whisper_install(app: tauri::AppHandle, model: Option<String>) -> Result<(), String> {
    whisper::install(&bible_dir(&app), model.as_deref().unwrap_or("base"))
}

/// One spoken sentence as a WAV file (sent as raw bytes) → text.
#[tauri::command]
async fn whisper_transcribe(app: tauri::AppHandle, request: tauri::ipc::Request<'_>) -> Result<String, String> {
    let tauri::ipc::InvokeBody::Raw(wav) = request.body() else {
        return Err("Expected audio".into());
    };
    let model = request.headers().get("x-model").and_then(|v| v.to_str().ok()).unwrap_or("base").to_string();
    let live = request.headers().contains_key("x-live");
    whisper::transcribe(&bible_dir(&app), &model, wav, live)
}

/// Saves raw bytes (sent as the request body) to a file. The destination path is base64url in the
/// `x-path` header, so Windows paths with spaces or non-ASCII church names survive the header.
#[tauri::command]
async fn save_bytes_file(request: tauri::ipc::Request<'_>) -> Result<(), String> {
    use base64::Engine;
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("Expected file bytes".into());
    };
    let enc = request.headers().get("x-path").and_then(|v| v.to_str().ok()).ok_or("No path given")?;
    let path = base64::engine::general_purpose::URL_SAFE.decode(enc).map_err(|e| e.to_string())?;
    let path = String::from_utf8(path).map_err(|e| e.to_string())?;
    std::fs::write(&path, bytes).map_err(|e| e.to_string())
}

/// Turns on the livestream overlay server (once) and returns its port. Pushes whatever is live now
/// so a freshly opened Browser Source catches up at once.
#[tauri::command]
fn overlay_url(output: State<OutputState>) -> Result<u16, String> {
    let port = overlay::ensure_started()?;
    if *output.black.lock().unwrap() {
        overlay::hide();
    } else if let Some(slide) = output.slide.lock().unwrap().clone() {
        overlay::push_slide(&slide);
    } else {
        overlay::clear();
    }
    Ok(port)
}

/// The overlay's look (position, size, colour, toggles…), as a JSON object from the app's Settings.
#[tauri::command]
fn set_overlay_style(style: String) {
    let v = serde_json::from_str(&style).unwrap_or(serde_json::Value::Null);
    overlay::set_style(v);
}

#[tauri::command]
fn list_easyworship_bibles() -> Vec<String> {
    ewb::list_easyworship_bibles()
}

#[tauri::command]
async fn import_easyworship_bible(app: tauri::AppHandle, path: String) -> Result<bible::BiblePack, String> {
    ewb::import_ewb(&bible_dir(&app), &path)
}

#[tauri::command]
async fn import_presentation(app: tauri::AppHandle, path: String) -> Result<Vec<String>, String> {
    let slides = media::import_presentation(&bible_dir(&app), &path)?;
    // Let the app windows load the new slide pictures.
    for slide in &slides {
        let _ = app.asset_protocol_scope().allow_file(slide);
    }
    Ok(slides)
}

/// Saves a small thumbnail (a JPEG, as base64) in the media folder, and says where it is.
#[tauri::command]
fn media_save_thumb(app: tauri::AppHandle, key: String, data: String) -> Result<String, String> {
    use base64::Engine;
    if key.is_empty() || key.len() > 64 || !key.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return Err("Bad thumbnail name.".into());
    }
    let bytes = base64::engine::general_purpose::STANDARD.decode(data.trim()).map_err(|e| e.to_string())?;
    if bytes.len() > 2_000_000 || !bytes.starts_with(&[0xFF, 0xD8]) {
        return Err("That isn't a thumbnail.".into());
    }
    let dir = media::media_dir(&bible_dir(&app)).join("thumbs");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let file = dir.join(format!("{key}.jpg"));
    std::fs::write(&file, bytes).map_err(|e| e.to_string())?;
    Ok(file.to_string_lossy().to_string())
}

#[tauri::command]
fn media_delete(app: tauri::AppHandle, path: String) -> Result<(), String> {
    media::delete(&bible_dir(&app), &path)
}

#[tauri::command]
fn voice_start(app: tauri::AppHandle, state: State<voice::VoiceState>) -> Result<(), String> {
    voice::start(&app, &state)
}

#[tauri::command]
fn voice_stop(state: State<voice::VoiceState>) {
    voice::stop(&state);
}

#[tauri::command]
async fn close_projection_window(app: tauri::AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("projection") {
        win.close().map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// The Windows computer name, so the church can tell its computers apart when signing in.
#[tauri::command]
fn computer_name() -> String {
    std::env::var("COMPUTERNAME").unwrap_or_else(|_| "This computer".into())
}

#[tauri::command]
fn get_hwid() -> Result<String, String> {
    licensing::get_hardware_id()
}

#[tauri::command]
fn license_info(app: tauri::AppHandle) -> Result<licensing::LicenseInfo, String> {
    let data_dir = app.path().app_data_dir().unwrap_or_else(|_| std::path::PathBuf::from("."));
    let hwid = licensing::get_hardware_id()?;
    licensing::license_info(&hwid, &data_dir)
}

#[tauri::command]
fn set_registered_to(app: tauri::AppHandle, name: String) -> Result<(), String> {
    let data_dir = app.path().app_data_dir().unwrap_or_else(|_| std::path::PathBuf::from("."));
    licensing::set_registered_to(&data_dir, &name)
}

#[tauri::command]
fn open_data_folder(app: tauri::AppHandle) -> Result<(), String> {
    let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    std::process::Command::new("explorer.exe").arg(&data_dir).spawn().map_err(|e| e.to_string())?;
    Ok(())
}

// ── Bible commands ──────────────────────────────────────────────

fn bible_dir(app: &tauri::AppHandle) -> std::path::PathBuf {
    app.path()
        .app_data_dir()
        .unwrap_or_else(|_| std::path::PathBuf::from("."))
}

#[tauri::command]
fn bible_list_packs(app: tauri::AppHandle) -> Result<Vec<bible::BiblePack>, String> {
    bible::list_packs(&bible_dir(&app))
}

#[tauri::command]
fn bible_get_chapter(
    app: tauri::AppHandle,
    pack_id: String,
    book: u32,
    chapter: u32,
) -> Result<Vec<bible::Verse>, String> {
    let db = bible_dir(&app).join("bibles").join(format!("{}.db", pack_id));
    bible::get_chapter_verses(&db.to_string_lossy(), book, chapter)
}

#[tauri::command]
fn bible_get_verses(
    app: tauri::AppHandle,
    pack_id: String,
    book: u32,
    chapter: u32,
    verse_start: u32,
    verse_end: u32,
) -> Result<Vec<bible::Verse>, String> {
    let db = bible_dir(&app).join("bibles").join(format!("{}.db", pack_id));
    bible::get_verses(&db.to_string_lossy(), book, chapter, verse_start, verse_end)
}

#[tauri::command]
fn bible_search(
    app: tauri::AppHandle,
    pack_id: String,
    query: String,
) -> Result<Vec<bible::Verse>, String> {
    let db = bible_dir(&app).join("bibles").join(format!("{}.db", pack_id));
    bible::search_text(&db.to_string_lossy(), &query)
}

#[tauri::command]
fn bible_chapter_count(
    app: tauri::AppHandle,
    pack_id: String,
    book: u32,
) -> Result<u32, String> {
    let db = bible_dir(&app).join("bibles").join(format!("{}.db", pack_id));
    bible::get_chapter_count(&db.to_string_lossy(), book)
}

#[tauri::command]
fn bible_verse_count(
    app: tauri::AppHandle,
    pack_id: String,
    book: u32,
    chapter: u32,
) -> Result<u32, String> {
    let db = bible_dir(&app).join("bibles").join(format!("{}.db", pack_id));
    bible::get_verse_count_for_chapter(&db.to_string_lossy(), book, chapter)
}

#[tauri::command]
fn bible_import_pack(
    app: tauri::AppHandle,
    source_path: String,
    pack_id: String,
) -> Result<bible::BiblePack, String> {
    bible::import_pack(&bible_dir(&app), &source_path, &pack_id)
}

#[tauri::command]
fn bible_delete_pack(app: tauri::AppHandle, pack_id: String) -> Result<(), String> {
    bible::delete_pack(&bible_dir(&app), &pack_id)
}

/// Installs a Bible downloaded from WorshipHQ. The file bytes are the request body; the pack id is in
/// the `x-pack-id` header and the format (e.g. `db-gz`) in `x-format`.
#[tauri::command]
async fn bible_install_download(app: tauri::AppHandle, request: tauri::ipc::Request<'_>) -> Result<bible::BiblePack, String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("Expected file bytes".into());
    };
    let pack_id = request.headers().get("x-pack-id").and_then(|v| v.to_str().ok()).ok_or("No Bible id given")?.to_string();
    let format = request.headers().get("x-format").and_then(|v| v.to_str().ok()).unwrap_or("db");
    bible::install_download(&bible_dir(&app), &pack_id, format, bytes)
}

// Legacy commands kept for backward compat
/// Searches the given Bibles (or every Bible on this computer) for verses close to the words, several at once.
/// Best matches first, one row per verse (the version that matched best).
#[tauri::command]
async fn bible_search_all(app: tauri::AppHandle, query: String, packs: Option<Vec<String>>) -> Result<Vec<bible::Found>, String> {
    let dir = bible_dir(&app).join("bibles");
    let mut list = bible::list_packs(&bible_dir(&app)).unwrap_or_default();
    if let Some(only) = packs {
        list.retain(|p| only.contains(&p.id));
    }
    let handles: Vec<_> = list
        .into_iter()
        .map(|p| {
            let db = dir.join(format!("{}.db", p.id));
            let q = query.clone();
            std::thread::spawn(move || {
                bible::search_similar(&db.to_string_lossy(), &q, 25)
                    .unwrap_or_default()
                    .into_iter()
                    .map(|(v, score)| bible::Found { pack: p.id.clone(), abbreviation: p.abbreviation.clone(), book: v.book, chapter: v.chapter, verse: v.verse, text: v.text, score })
                    .collect::<Vec<_>>()
            })
        })
        .collect();
    let mut all: Vec<bible::Found> = handles.into_iter().filter_map(|h| h.join().ok()).flatten().collect();
    all.sort_by(|a, b| b.score.partial_cmp(&a.score).unwrap_or(std::cmp::Ordering::Equal));
    let mut seen = std::collections::HashSet::new();
    all.retain(|f| seen.insert((f.book, f.chapter, f.verse)));
    all.truncate(40);
    Ok(all)
}

#[tauri::command]
fn search_bible(
    db_path: String,
    book: u32,
    chapter: u32,
    verse_start: u32,
    verse_end: u32,
) -> Result<Vec<bible::Verse>, String> {
    bible::get_verses(&db_path, book, chapter, verse_start, verse_end)
}

#[tauri::command]
fn search_bible_text(db_path: String, query: String) -> Result<Vec<bible::Verse>, String> {
    bible::search_text(&db_path, &query)
}

/// A schedule file Windows asked us to open (double-clicked .whqs, or "Open with" on an .ewsx).
fn schedule_in_args(args: &[String]) -> Option<String> {
    args.iter().skip(1).find(|a| {
        let l = a.to_ascii_lowercase();
        (l.ends_with(".whqs") || l.ends_with(".whqschedule") || l.ends_with(".ewsx")) && std::path::Path::new(a).is_file()
    }).cloned()
}

/// The schedule the app was started with, handed over once when the window is ready.
static OPENED_FILE: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);

#[tauri::command]
fn take_opened_file() -> Option<String> {
    OPENED_FILE.lock().unwrap().take()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    *OPENED_FILE.lock().unwrap() = schedule_in_args(&std::env::args().collect::<Vec<_>>());
    tauri::Builder::default()
        // Only one copy of the app: opening it again brings the open window forward (two copies would fight over the projector).
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.show();
                let _ = w.set_focus();
                // A schedule was double-clicked while the app was open: open it here.
                if let Some(file) = schedule_in_args(&args) {
                    let _ = w.emit("open-schedule-file", file);
                }
            }
        }))
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .manage(OutputState::default())
        .manage(voice::VoiceState::default())
        .manage(recorder::RecorderState::default())
        .on_window_event(|window, event| {
            if window.label() == "main" {
                if let tauri::WindowEvent::Moved(_) | tauri::WindowEvent::Resized(_) | tauri::WindowEvent::Focused(true) = event {
                    keep_operator_reachable(window.app_handle());
                }
            }
            if let tauri::WindowEvent::Destroyed = event {
                let app = window.app_handle();
                if window.label() == "main" {
                    // Closing the main window closes everything, including the projector and the listener.
                    voice::stop(&app.state::<voice::VoiceState>());
                    whisper::stop_server();
                    if let Some(p) = app.get_webview_window("projection") {
                        let _ = p.destroy();
                    }
                    if let Some(p) = app.get_webview_window("stage") {
                        let _ = p.destroy();
                    }
                    if let Some(p) = app.get_webview_window("obs") {
                        let _ = p.destroy();
                    }
                } else if window.label() == "projection" {
                    // Let the operator screen know the projector window was closed by hand.
                    let _ = app.emit("projection-closed", ());
                } else if window.label() == "stage" {
                    let _ = app.emit("stage-closed", ());
                }
            }
        })
        .setup(|app| {
            #[cfg(windows)]
            if let Some(main) = app.get_webview_window("main") {
                allow_own_permissions(&main);
            }
            let data_dir = app
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| std::path::PathBuf::from("."));
            let resource_dir = app
                .path()
                .resource_dir()
                .unwrap_or_else(|_| std::path::PathBuf::from("."));
            // Pictures and videos live in our own media folder; let the app windows load them from there.
            let media_dir = media::media_dir(&data_dir);
            let _ = std::fs::create_dir_all(&media_dir);
            if let Err(e) = app.asset_protocol_scope().allow_directory(&media_dir, true) {
                eprintln!("[media] could not allow the media folder: {}", e);
            }
            if let Ok(entries) = std::fs::read_dir(media_dir.join("presentations")) {
                for e in entries.flatten() {
                    let _ = app.asset_protocol_scope().allow_directory(e.path(), true);
                }
            }
            // Stream Deck / Companion buttons: http://127.0.0.1:18300/action/<name>
            let handle = app.handle().clone();
            extras::start_remote_server(move |action| {
                if let Some(main) = handle.get_webview_window("main") {
                    let _ = main.emit("remote-action", action);
                }
            });
            if let Err(e) = bible::install_bundled_packs(&data_dir, &resource_dir) {
                eprintln!("[bible] failed to install bundled packs: {}", e);
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            computer_name,
            licence_status,
            licence_save,
            licence_clear,
            list_displays,
            go_live,
            go_black,
            go_clear,
            open_projection_window,
            leave_projector,
            projector_full,
            close_projection_window,
            get_hwid,
            license_info,
            set_registered_to,
            open_data_folder,
            search_bible,
            search_bible_text,
            bible_list_packs,
            bible_get_chapter,
            bible_get_verses,
            bible_search,
            bible_chapter_count,
            bible_verse_count,
            bible_import_pack,
            bible_install_download,
            bible_delete_pack,
            get_output_state,
            media_control,
            projection_is_open,
            media_import,
            media_delete,
            media_save_thumb,
            import_presentation,
            list_easyworship_bibles,
            whisper_status,
            whisper_install,
            whisper_progress,
            send_extra,
            video_ended,
            media_status,
            recorder_start,
            recorder_write,
            recorder_finish,
            recorder_cancel,
            recorder_recover,
            recorder_read,
            recorder_delete,
            recorder_copy,
            recorder_save,
            get_extras,
            bible_search_all,
            open_obs_window,
            list_fonts,
            write_text_file,
            whisper_start,
            whisper_stop,
            stock_bundled,
            stock_download,
            stock_progress,
            whisper_transcribe,
            save_bytes_file,
            overlay_url,
            set_overlay_style,
            import_easyworship_bible,
            voice_start,
            voice_stop,
            open_stage_window,
            close_stage_window,
            stage_is_open,
            stage_update,
            get_stage_state,
            send_alert,
            get_alert_state,
            find_easyworship,
            import_easyworship,
            read_easyworship_schedule,
            read_openlp_service,
            read_propresenter_bundle,
            take_opened_file,
            find_import_sources,
            import_openlp,
            easyworship_profile,
            easyworship_in,
            easyworship_backgrounds,
            find_files,
            phone_start,
            phone_stop,
            phone_state,
            song_files_in,
            read_text_files,
            open_sound_settings,
        ])
        .run(tauri::generate_context!())
        .expect("error while running WorshipHQ Live");
}
