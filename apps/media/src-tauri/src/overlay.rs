//! A tiny local web server that serves a transparent "lower third" page for livestreaming.
//!
//! The streamer adds one Browser Source in OBS (or a Web Browser input in vMix) pointing at
//! `http://localhost:<port>/`. The page has a see-through background and shows whatever words are
//! live on the projector right now, updating the instant the operator changes a slide. Because a
//! Browser Source composites with real transparency, the words sit straight over the camera with no
//! green-screen / chroma key needed.
//!
//! The page long-polls `/state`; `go_live` / `go_black` / `go_clear` update the shared state and
//! wake every waiting client. The style (position, size, colour…) is set from the app's Settings.

use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::thread;
use std::time::Duration;
use tiny_http::{Header, Response, Server};

#[derive(Clone, Default, serde::Serialize)]
struct OverlayState {
    v: u64,
    visible: bool,
    text: String,
    reference: String,
    second: String,
    /// Free-form style object set by the app's Settings (position, size, colour, toggles…).
    style: serde_json::Value,
}

pub struct Overlay {
    inner: Mutex<OverlayState>,
    cond: Condvar,
}

static OVERLAY: OnceLock<Arc<Overlay>> = OnceLock::new();
static PORT: OnceLock<u16> = OnceLock::new();

fn overlay() -> Arc<Overlay> {
    OVERLAY
        .get_or_init(|| Arc::new(Overlay { inner: Mutex::new(OverlayState::default()), cond: Condvar::new() }))
        .clone()
}

impl Overlay {
    fn set_words(&self, visible: bool, text: String, reference: String, second: String) {
        let mut s = self.inner.lock().unwrap();
        if s.visible == visible && s.text == text && s.reference == reference && s.second == second {
            return;
        }
        s.visible = visible;
        s.text = text;
        s.reference = reference;
        s.second = second;
        s.v += 1;
        self.cond.notify_all();
    }

    fn set_style(&self, style: serde_json::Value) {
        let mut s = self.inner.lock().unwrap();
        s.style = style;
        s.v += 1;
        self.cond.notify_all();
    }

    fn snapshot(&self) -> OverlayState {
        self.inner.lock().unwrap().clone()
    }

    fn wait_since(&self, since: u64, timeout: Duration) -> OverlayState {
        let s = self.inner.lock().unwrap();
        if s.v > since {
            return s.clone();
        }
        let (g, _) = self.cond.wait_timeout_while(s, timeout, |st| st.v <= since).unwrap();
        g.clone()
    }
}

/// The words live on the projector right now (parsed from a Slide's JSON). Empty / hidden / media-only = nothing shown.
pub fn push_slide(slide_json: &str) {
    let v: serde_json::Value = serde_json::from_str(slide_json).unwrap_or(serde_json::Value::Null);
    let hide = v.get("hideText").and_then(|x| x.as_bool()).unwrap_or(false);
    let has_media = v.get("media").map(|m| !m.is_null()).unwrap_or(false);
    let content = v.get("content");
    let text = content.and_then(|c| c.get("primaryText")).and_then(|x| x.as_str()).unwrap_or("").to_string();
    let reference = content.and_then(|c| c.get("secondaryText")).and_then(|x| x.as_str()).unwrap_or("").to_string();
    let second = v.get("second").and_then(|s| s.get("text")).and_then(|x| x.as_str()).unwrap_or("").to_string();
    let visible = !hide && !has_media && !text.trim().is_empty();
    overlay().set_words(visible, text, reference, second);
}

pub fn hide() {
    let o = overlay();
    let s = o.snapshot();
    o.set_words(false, s.text, s.reference, s.second);
}

pub fn clear() {
    overlay().set_words(false, String::new(), String::new(), String::new());
}

pub fn set_style(style: serde_json::Value) {
    overlay().set_style(style);
}

/// Starts the server (once) and returns the port it is on.
pub fn ensure_started() -> Result<u16, String> {
    if let Some(p) = PORT.get() {
        return Ok(*p);
    }
    // A small range of fixed ports, so the URL stays the same between runs (OBS saves the source).
    let mut bound = None;
    for port in 7117u16..=7137 {
        if let Ok(server) = Server::http(("0.0.0.0", port)) {
            bound = Some((server, port));
            break;
        }
    }
    let (server, port) = bound.ok_or("Couldn't open a port for the livestream overlay.")?;
    let _ = PORT.set(port);
    thread::spawn(move || {
        for req in server.incoming_requests() {
            // Each request on its own thread: /state long-polls (blocks) until the words change.
            thread::spawn(move || serve(req));
        }
    });
    Ok(port)
}

fn header(name: &str, value: &str) -> Header {
    Header::from_bytes(name.as_bytes(), value.as_bytes()).unwrap()
}

fn serve(req: tiny_http::Request) {
    let url = req.url().to_string();
    let path = url.split('?').next().unwrap_or("/");
    let query = url.split_once('?').map(|(_, q)| q).unwrap_or("");

    if path == "/" || path == "/overlay" || path == "/index.html" {
        let resp = Response::from_string(PAGE)
            .with_header(header("Content-Type", "text/html; charset=utf-8"))
            .with_header(header("Cache-Control", "no-store"));
        let _ = req.respond(resp);
        return;
    }
    if path == "/state" {
        let since = query.split('&').find_map(|kv| kv.strip_prefix("since="));
        // No `since` (the page's first load) → answer now. With `since=N` → long-poll until the words change.
        let st = match since.and_then(|v| v.parse::<u64>().ok()) {
            Some(n) => overlay().wait_since(n, Duration::from_secs(25)),
            None => overlay().snapshot(),
        };
        let body = serde_json::to_string(&st).unwrap_or_else(|_| "{}".into());
        let resp = Response::from_string(body)
            .with_header(header("Content-Type", "application/json; charset=utf-8"))
            .with_header(header("Access-Control-Allow-Origin", "*"))
            .with_header(header("Cache-Control", "no-store"));
        let _ = req.respond(resp);
        return;
    }
    let _ = req.respond(Response::from_string("Not found").with_status_code(404));
}

/// The transparent overlay page. Self-contained: long-polls /state and renders the live words.
const PAGE: &str = r###"<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>WorshipHQ — Livestream overlay</title>
<style>
  html, body { margin: 0; height: 100%; background: transparent; overflow: hidden;
    font-family: 'Segoe UI', system-ui, Arial, sans-serif; }
  #wrap { position: fixed; inset: 0; display: flex; }
  #wrap.top { align-items: flex-start; }
  #wrap.middle { align-items: center; }
  #wrap.bottom { align-items: flex-end; }
  #box { width: 100%; box-sizing: border-box; padding: 0 5vw 6vh; text-align: center;
    opacity: 0; transition: opacity .35s ease; }
  #wrap.top #box { padding: 6vh 5vw 0; }
  #wrap.middle #box { padding: 0 5vw; }
  #box.show { opacity: 1; }
  .inner { display: inline-block; max-width: 92%; }
  #main { font-weight: 800; line-height: 1.28; white-space: pre-wrap; color: #fff;
    text-shadow: 0 2px 10px rgba(0,0,0,.85), 0 0 2px rgba(0,0,0,.9); }
  #second { margin-top: .5em; font-weight: 700; color: #e7eefc; white-space: pre-wrap;
    text-shadow: 0 2px 10px rgba(0,0,0,.85); }
  #ref { margin-top: .5em; font-weight: 700; color: #ffd76a;
    text-shadow: 0 2px 8px rgba(0,0,0,.85); }
  .bar .inner { background: rgba(8,16,30,.72); padding: .7em 1.1em; border-radius: .35em; }
  .uppercase #main, .uppercase #second { text-transform: uppercase; }
</style>
</head>
<body>
<div id="wrap" class="bottom"><div id="box"><div class="inner">
  <div id="main"></div>
  <div id="second"></div>
  <div id="ref"></div>
</div></div></div>
<script>
// Colour / font / bold runs, e.g. {#e11d48}Jesus{/}  {|Font}word{/}  {~bi150}word{/}
var RUN = /\{(?:#([0-9a-fA-F]{6}))?(?:\|([^{}|~\n]+))?(?:~([biu]{0,3}\d{0,3}))?\}([\s\S]*?)\{\/\}/g;
function esc(s){ return s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }
function render(text){
  if(!text) return '';
  var out='', last=0, m;
  RUN.lastIndex=0;
  while((m=RUN.exec(text))){
    if(!m[1]&&!m[2]&&!m[3]) continue;
    if(m.index>last) out+=esc(text.slice(last,m.index));
    var o=m[3]||'', size=parseInt((o.match(/\d+/)||[0])[0],10);
    var css='';
    if(m[1]) css+='color:#'+m[1]+';';
    if(m[2]) css+='font-family:'+m[2].trim().replace(/[^\w \-]/g,'')+';';
    if(o.indexOf('b')>=0) css+='font-weight:900;';
    if(o.indexOf('i')>=0) css+='font-style:italic;';
    if(o.indexOf('u')>=0) css+='text-decoration:underline;';
    if(size) css+='font-size:'+(size/100)+'em;';
    out+='<span style="'+css+'">'+esc(m[4])+'</span>';
    last=m.index+m[0].length;
  }
  if(last<text.length) out+=esc(text.slice(last));
  return out;
}

var SIZES = { s:3.4, m:4.4, l:5.6, xl:7 };
var wrap=document.getElementById('wrap'), box=document.getElementById('box');
var elMain=document.getElementById('main'), elSecond=document.getElementById('second'), elRef=document.getElementById('ref');

function applyStyle(st){
  st = st || {};
  var pos = st.position || 'bottom';
  wrap.className = pos + (st.bar ? ' bar' : '') + (st.uppercase ? ' uppercase' : '');
  var size = SIZES[st.size] || SIZES.m;
  elMain.style.fontSize = size + 'vh';
  elSecond.style.fontSize = (size * 0.82) + 'vh';
  elRef.style.fontSize = (size * 0.52) + 'vh';
  if(st.color) elMain.style.color = st.color;
  if(st.font){ elMain.style.fontFamily = st.font; elSecond.style.fontFamily = st.font; }
  elSecond.style.display = st.showSecond === false ? 'none' : '';
  elRef.style.display = st.showRef === false ? 'none' : '';
  box.style.maxWidth = '100%';
  document.querySelector('.inner').style.maxWidth = (st.width || 92) + '%';
}

function show(s){
  applyStyle(s.style);
  var words = s.visible ? (s.text||'') : '';
  if(words){
    elMain.innerHTML = render(words);
    elSecond.innerHTML = s.second ? render(s.second) : '';
    elRef.textContent = s.reference || '';
    box.classList.add('show');
  } else {
    box.classList.remove('show');
  }
}

var v = null;
function poll(){
  var url = v === null ? '/state' : '/state?since=' + v;
  fetch(url, { cache:'no-store' })
    .then(function(r){ return r.json(); })
    .then(function(s){ v = s.v; show(s); setTimeout(poll, 50); })
    .catch(function(){ setTimeout(poll, 1500); });
}
poll();
</script>
</body>
</html>"###;
