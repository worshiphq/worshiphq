/** Whether videos shown on the screen repeat unless told otherwise (Settings › Look & fonts). Pictures never repeat. */
const KEY = "whq-video-loop";
export function videoLoopDefault(): boolean {
  try { return localStorage.getItem(KEY) === "1"; } catch { return false; }
}
export function setVideoLoopDefault(on: boolean) {
  try { localStorage.setItem(KEY, on ? "1" : "0"); } catch { /* ignore */ }
}
