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
    path = await save({ title: "Save the schedule", defaultPath: `${safe}.whqschedule`, filters: [{ name: "WorshipHQ schedule", extensions: ["whqschedule"] }] });
    if (!path) return false;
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
  const picked = await open({ title: "Open a schedule", multiple: false, filters: [{ name: "WorshipHQ schedule", extensions: ["whqschedule", "json"] }] });
  if (!picked) return;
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
