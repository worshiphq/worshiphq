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
      { name: "Schedules (WorshipHQ or EasyWorship)", extensions: ["whqs", "whqschedule", "ewsx", "ews", "json"] },
      { name: "WorshipHQ schedule", extensions: ["whqs", "whqschedule"] },
      { name: "EasyWorship schedule", extensions: ["ewsx", "ews"] },
    ],
  });
  if (!picked) return;
  await openScheduleFile(String(picked), false);
}

/**
 * Opens a schedule file: a WorshipHQ schedule, or an EasyWorship 6/7 one (turned into a WorshipHQ schedule).
 * Also used when a schedule is double-clicked in Windows.
 */
export async function openScheduleFile(path: string, askFirst = true): Promise<void> {
  if (!isDesktop()) return;
  if (askFirst && !(await keepOrSave("opening another"))) return;
  if (/\.ewsx?$/i.test(path)) { await openEasyWorship(path); return; }
  const picked = path;
  const { invoke } = await import("@tauri-apps/api/core");
  try {
    const [f] = await invoke<{ name: string; text: string }[]>("read_text_files", { paths: [String(picked)] });
    const data = JSON.parse(f.text) as ScheduleFile;
    if (!Array.isArray(data.items)) throw new Error("That file isn't a WorshipHQ schedule.");
    const p = useProjectionStore.getState();
    p.newService();
    for (const it of data.items) p.addToService(it);
    p.setServiceDetails({ serviceName: data.name || p.serviceName, serviceDate: data.date || p.serviceDate, startTime: data.startTime || p.startTime });
    useProjectionStore.getState().markScheduleSaved(String(picked));
  } catch (e) {
    tell(`Couldn't open that schedule: ${e instanceof Error ? e.message : e}`);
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
