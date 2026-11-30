import { ask } from "../components/Dialogs";
import { useProjectionStore } from "../stores/projection-store";

const isDesktop = () => !!(window as any).__TAURI_INTERNALS__;

/** Pick the church logo (a picture, or a short video) straight from this computer. Returns true when one was chosen. */
export async function chooseLogo(): Promise<boolean> {
  if (!isDesktop()) return false;
  const { open } = await import("@tauri-apps/plugin-dialog");
  const picked = await open({
    title: "Choose your church logo",
    multiple: false,
    filters: [{ name: "Picture or video", extensions: ["png", "jpg", "jpeg", "webp", "gif", "bmp", "mp4", "mov", "webm"] }],
  });
  if (!picked) return false;
  // Copied into WorshipHQ's media folder (the screens can only show files kept there); it also appears in Media.
  const { useMediaStore } = await import("../stores/media-store");
  const [item] = await useMediaStore.getState().importPaths([String(picked)]);
  if (!item || item.kind === "audio") return false;
  useProjectionStore.getState().setLogo({ src: item.path, kind: item.kind });
  return true;
}

/** The Logo button was pressed before a logo was chosen: offer to choose it now, then show it. */
export async function askForLogo(): Promise<void> {
  if (!(await ask("You haven't chosen your church logo yet. Choose the picture now? (You can change it later in Settings › Screens.)", "Choose picture", { title: "Church logo" }))) return;
  if (await chooseLogo()) useProjectionStore.getState().toggleLogo();
}
