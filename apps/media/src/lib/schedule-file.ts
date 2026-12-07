import { ask, pickOne, tell } from "../components/Dialogs";
import { scheduleUnsaved, useProjectionStore } from "../stores/projection-store";
import type { ServiceItem } from "../types";

/** Schedules can be saved to a file and opened again (or on another computer), like EasyWorship schedules. */
interface ScheduleFile {
  app: "WorshipHQ Live" | "WorshipHQ Media";
  version: 1;
  name: string;
  date: string;
  startTime: string;
  items: ServiceItem[];
}

const isDesktop = () => !!(window as any).__TAURI_INTERNALS__;

/**
 * Save the schedule. Saves over the file it came from; "Save as" (or a schedule never saved) asks where.
 * Returns true when it was saved.
 */
export async function saveSchedule(asNew = false): Promise<boolean> {
  if (!isDesktop()) return false;
  const p = useProjectionStore.getState();
  let path = asNew ? null : p.scheduleFile;
  if (!path) {
    const { save } = await import("@tauri-apps/plugin-dialog");
    const safe = `${p.serviceName} ${p.serviceDate}`.replace(/[\\/:*?"<>|]+/g, " ").trim() || "Schedule";
    path = await save({ title: "Save the schedule", defaultPath: `${safe}.whqs`, filters: [{ name: "WorshipHQ schedule", extensions: ["whqs"] }] });
    if (!path) return false;
    if (!/\.whqs$/i.test(path)) path = `${path}.whqs`;
  }
  const file: ScheduleFile = { app: "WorshipHQ Live", version: 1, name: p.serviceName, date: p.serviceDate, startTime: p.startTime, items: p.serviceItems };
  const { invoke } = await import("@tauri-apps/api/core");
  try {
    await invoke("write_text_file", { path, text: JSON.stringify(file, null, 1) });
  } catch (e) {
    await tell(`Couldn't save the schedule: ${e}`);
    return false;
  }
  useProjectionStore.getState().markScheduleSaved(path);
  return true;
}

/**
 * The schedule has changes that aren't saved: ask, like EasyWorship does.
 * Returns false when the person pressed Cancel (stay where you are).
 */
export async function keepOrSave(doing: string): Promise<boolean> {
  const p = useProjectionStore.getState();
  if (!scheduleUnsaved(p)) return true;
  const answer = await pickOne(
    `Save the changes to “${p.serviceName}” before ${doing}?`,
    [
      { id: "save", label: "Save the schedule", detail: p.scheduleFile ? "Saves over the file it came from." : "Choose where to keep it." },
      { id: "drop", label: "Don't save", detail: doing === "closing" ? "It will still be here next time you open WorshipHQ Live (Continue)." : "You can still bring it back with “Reopen last schedule”." },
    ],
    "Unsaved schedule",
  );
  if (answer === "save") return saveSchedule();
  return answer === "drop";
}

/** Start a new, empty schedule (asks to save the old one first). */
export async function newSchedule(): Promise<void> {
  const p = useProjectionStore.getState();
  if (!p.serviceItems.length) { p.newService(); return; }
  if (scheduleUnsaved(p)) { if (!(await keepOrSave("starting a new one"))) return; }
  else if (!(await ask("Start a new, empty schedule? What is on the screen stays.", "Start new"))) return;
  useProjectionStore.getState().newService();
}

export async function openSchedule(): Promise<void> {
  if (!isDesktop()) return;
  if (!(await keepOrSave("opening another"))) return;
  const { open } = await import("@tauri-apps/plugin-dialog");
  const picked = await open({
    title: "Open a schedule", multiple: false,
    filters: [
      { name: "All services", extensions: ["whqs", "whqschedule", "ewsx", "ews", "osz", "oszl", "project", "pro6plx", "pro6pl", "json", "xml"] },
      { name: "WorshipHQ schedule", extensions: ["whqs", "whqschedule"] },
      { name: "EasyWorship", extensions: ["ewsx", "ews"] },
      { name: "OpenLP", extensions: ["osz", "oszl"] },
      { name: "FreeShow", extensions: ["project", "json"] },
      { name: "ProPresenter 6", extensions: ["pro6plx", "pro6pl"] },
      { name: "OpenSong set / all files", extensions: ["*"] },
    ],
  });
  if (!picked) return;
  await openScheduleFile(String(picked), false);
}

const fileBase = (path: string) => (path.split(/[\\/]/).pop() ?? path).replace(/\.[^.]+$/, "");
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * Opens a service file from any supported software and turns it into a WorshipHQ schedule:
 * WorshipHQ (.whqs), EasyWorship (.ewsx/.ews), OpenLP (.osz/.oszl), FreeShow (.project),
 * ProPresenter 6 (.pro6plx/.pro6pl) and OpenSong sets (XML, usually no extension).
 * Also used when a schedule is double-clicked in Windows.
 */
export async function openScheduleFile(path: string, askFirst = true): Promise<void> {
  if (!isDesktop()) return;
  if (askFirst && !(await keepOrSave("opening another"))) return;
  const ext = (/\.([a-z0-9]+)$/i.exec(path)?.[1] ?? "").toLowerCase();
  if (ext === "ewsx" || ext === "ews") return openEasyWorship(path);
  if (ext === "osz" || ext === "oszl") return openOpenLp(path);
  if (ext === "pro6plx" || ext === "pro6pl") return openProPresenter(path);
  if (ext === "project") return openFreeShow(path);
  if (ext === "whqs" || ext === "whqschedule") return openWorshipHq(path);
  // Unknown or ambiguous (.json, .xml, or no extension): decide from what's inside.
  return openBySniff(path);
}

/** A WorshipHQ schedule (.whqs): our own JSON. */
async function openWorshipHq(path: string): Promise<void> {
  const { invoke } = await import("@tauri-apps/api/core");
  try {
    const [f] = await invoke<{ name: string; text: string }[]>("read_text_files", { paths: [path] });
    const data = JSON.parse(f.text) as ScheduleFile;
    if (!Array.isArray(data.items)) throw new Error("That file isn't a WorshipHQ schedule.");
    const p = useProjectionStore.getState();
    p.newService();
    for (const it of data.items) p.addToService(it);
    p.setServiceDetails({ serviceName: data.name || p.serviceName, serviceDate: data.date || p.serviceDate, startTime: data.startTime || p.startTime });
    useProjectionStore.getState().markScheduleSaved(path);
  } catch (e) {
    tell(`Couldn't open that schedule: ${errText(e)}`);
  }
}

/** Looks at the start of a file and opens it as whatever software it came from. */
async function openBySniff(path: string): Promise<void> {
  const { invoke } = await import("@tauri-apps/api/core");
  let text = "";
  try { text = (await invoke<{ name: string; text: string }[]>("read_text_files", { paths: [path] }))[0]?.text ?? ""; }
  catch (e) { tell(`Couldn't open that file: ${errText(e)}`); return; }
  const head = text.slice(0, 4000);
  if (/^\s*\[/.test(head) && /"openlp_core"/.test(head)) return openOpenLp(path);
  if (/<\s*RVPlaylistDocument/i.test(head)) return openProPresenter(path);
  if (/<\s*set\b/i.test(head) || /<\s*slide_groups\b/i.test(head)) return openOpenSong(path, text);
  if (/^\s*\{/.test(head) && /"project"/.test(head) && /"shows"/.test(head)) return openFreeShow(path, text);
  if (/^\s*\{/.test(head) && /"app"\s*:\s*"WorshipHQ/.test(head)) return openWorshipHq(path);
  // Last try: our own JSON.
  return openWorshipHq(path);
}

/** Shared finish for an imported service: build the schedule, ask before new media, show a summary. */
async function bringImported(imp: import("./schedule-import").ImpSchedule): Promise<void> {
  const { convertSchedule } = await import("./schedule-import");
  const askImport = (n: number) => ask(
    `This service uses ${n} picture${n === 1 ? "" : "s"} or video${n === 1 ? "" : "s"} that aren't in your Media yet. Bring them in too?`,
    "Bring them in",
    { title: "Pictures & videos", no: "Leave them out" },
  );
  const { items, missing, mediaReused, mediaImported, mediaSkipped } = await convertSchedule(imp, askImport);
  if (!items.length) { tell(`That ${imp.from} service is empty, or has nothing WorshipHQ Live can show.`); return; }
  const p = useProjectionStore.getState();
  p.newService();
  for (const it of items) p.addToService(it);
  p.setServiceDetails({ serviceName: imp.name || p.serviceName });
  useProjectionStore.setState({ scheduleFile: null });
  const media = [
    mediaImported ? `${mediaImported} brought in` : "",
    mediaReused ? `${mediaReused} already in your Media` : "",
    mediaSkipped ? `${mediaSkipped} left out` : "",
  ].filter(Boolean).join(", ");
  tell(
    `“${imp.name}” is in your schedule: ${items.length} item${items.length === 1 ? "" : "s"} from ${imp.from}.`
    + (media ? ` Pictures & videos: ${media}.` : "")
    + (missing.length ? ` Not found in the service or on this computer: ${missing.slice(0, 6).join(", ")}${missing.length > 6 ? "…" : ""}.` : "")
    + " Press Save to keep it as a WorshipHQ schedule.",
  );
}

/** OpenLP service (.osz/.oszl): Rust unpacks it; the words and order are read here. */
async function openOpenLp(path: string): Promise<void> {
  const { invoke } = await import("@tauri-apps/api/core");
  try {
    const svc = await invoke<{ osj: string; files: { name: string; path: string }[] }>("read_openlp_service", { path });
    const { openLpSchedule } = await import("./openlp-schedule");
    await bringImported(openLpSchedule(fileBase(path), svc.osj, svc.files));
  } catch (e) {
    tell(`Couldn't open that OpenLP service: ${errText(e)}`);
  }
}

/** ProPresenter 6 playlist (.pro6plx bundle, or a .pro6pl with its documents beside it). */
async function openProPresenter(path: string): Promise<void> {
  const { invoke } = await import("@tauri-apps/api/core");
  try {
    const b = await invoke<{ playlist: string; docs: { name: string; text: string }[]; media: { name: string; path: string }[] }>("read_propresenter_bundle", { path });
    const { proPresenterPlaylist } = await import("./propresenter-playlist");
    await bringImported(proPresenterPlaylist(fileBase(path), b.playlist, b.docs));
  } catch (e) {
    tell(`Couldn't open that ProPresenter playlist: ${errText(e)}`);
  }
}

/** FreeShow project (.project): plain JSON. A bundled (zipped) export is asked to be re-exported unbundled. */
async function openFreeShow(path: string, known?: string): Promise<void> {
  const { invoke } = await import("@tauri-apps/api/core");
  try {
    const text = known ?? (await invoke<{ name: string; text: string }[]>("read_text_files", { paths: [path] }))[0]?.text ?? "";
    if (text.startsWith("PK")) {
      tell("This FreeShow project has its media bundled in. In FreeShow, export the project again with “Include media” turned off, then open that file here.");
      return;
    }
    const { freeShowProject } = await import("./freeshow-project");
    await bringImported(freeShowProject(fileBase(path), text));
  } catch (e) {
    tell(`Couldn't open that FreeShow project: ${errText(e)}`);
  }
}

/** OpenSong set: XML that names song files in the Songs folder (found and read here). */
async function openOpenSong(path: string, known?: string): Promise<void> {
  const { invoke } = await import("@tauri-apps/api/core");
  try {
    const text = known ?? (await invoke<{ name: string; text: string }[]>("read_text_files", { paths: [path] }))[0]?.text ?? "";
    const { openSongSet } = await import("./opensong-set");
    const base = (p: string) => (p.split(/[\\/]/).pop() ?? p).toLowerCase();
    const loadSongs = async (dir: string, names: string[]): Promise<Map<string, string>> => {
      const found = await invoke<string[]>("find_files", { folder: dir, names }).catch(() => [] as string[]);
      if (!found.length) return new Map();
      const texts = await invoke<{ name: string; text: string }[]>("read_text_files", { paths: found }).catch(() => [] as { name: string; text: string }[]);
      const map = new Map<string, string>();
      texts.forEach((t, i) => {
        const b = base(found[i]);
        map.set(b, t.text);
        map.set(b.replace(/\.[^.]+$/, ""), t.text);
      });
      return map;
    };
    const imp = await openSongSet(fileBase(path), text, path, loadSongs);
    await bringImported(imp);
  } catch (e) {
    tell(`Couldn't open that OpenSong set: ${errText(e)}`);
  }
}

/** An EasyWorship schedule becomes a new, unsaved WorshipHQ schedule (the EasyWorship file is never changed). */
async function openEasyWorship(path: string): Promise<void> {
  const { invoke } = await import("@tauri-apps/api/core");
  const { convertEasyWorshipSchedule } = await import("./easyworship-schedule");
  try {
    const ews = await invoke<import("./easyworship-schedule").EwsSchedule>("read_easyworship_schedule", { path });
    // Pictures and videos already in Media are reused; the person is asked before any new ones are copied in.
    const askImport = (n: number) => ask(
      `This schedule uses ${n} picture${n === 1 ? "" : "s"} or video${n === 1 ? "" : "s"} that aren't in your Media yet. Bring them in too?`,
      "Bring them in",
      { title: "Pictures & videos", no: "Leave them out" },
    );
    const { items, missing, mediaReused, mediaImported, mediaSkipped } = await convertEasyWorshipSchedule(ews, askImport);
    if (!items.length) { tell("That EasyWorship schedule is empty, or has nothing WorshipHQ Live can show."); return; }
    const p = useProjectionStore.getState();
    p.newService();
    for (const it of items) p.addToService(it);
    p.setServiceDetails({ serviceName: ews.name || p.serviceName });
    useProjectionStore.setState({ scheduleFile: null });
    const left = ews.items.length - items.length;
    const media = [
      mediaImported ? `${mediaImported} brought in` : "",
      mediaReused ? `${mediaReused} already in your Media` : "",
      mediaSkipped ? `${mediaSkipped} left out` : "",
    ].filter(Boolean).join(", ");
    tell(
      `“${ews.name}” is in your schedule: ${items.length} item${items.length === 1 ? "" : "s"} from EasyWorship.`
      + (left > 0 ? ` ${left} item${left === 1 ? " was" : "s were"} left out (nothing WorshipHQ Live can show).` : "")
      + (media ? ` Pictures & videos: ${media}.` : "")
      + (missing.length ? ` Not found in the schedule or on this computer: ${missing.slice(0, 6).join(", ")}${missing.length > 6 ? "…" : ""}.` : "")
      + " Press Save to keep it as a WorshipHQ schedule.",
    );
  } catch (e) {
    tell(`Couldn't open that EasyWorship schedule: ${e instanceof Error ? e.message : e}`);
  }
}

/**
 * Closing the app (the X, File › Exit, Alt+F4 or the taskbar): offer to save the schedule first.
 * Returns a function that stops watching.
 */
export function guardCloseForSchedule(): () => void {
  if (!isDesktop()) return () => {};
  let off: (() => void) | undefined;
  let stopped = false;
  (async () => {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    const win = getCurrentWindow();
    if (win.label !== "main") return;
    const un = await win.onCloseRequested(async (e) => {
      if (!scheduleUnsaved(useProjectionStore.getState())) return;
      await win.unminimize().catch(() => {});
      await win.setFocus().catch(() => {});
      if (!(await keepOrSave("closing"))) e.preventDefault();
    });
    if (stopped) un(); else off = un;
  })();
  return () => { stopped = true; off?.(); };
}
