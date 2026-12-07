import type { ImpItem, ImpSchedule } from "./schedule-import";
import { songsFromFile } from "./song-formats";

/**
 * A ProPresenter 6 playlist: a .pro6pl XML listing documents in order, with the .pro6 documents
 * themselves (from a .pro6plx bundle, or sitting beside the playlist). Each .pro6 is read the same
 * way as a ProPresenter song file (RVSlideGrouping → RVDisplaySlide → RTFData).
 */

const baseName = (p: string) => p.split(/[\\/]/).pop() ?? p;
const docTitle = (fp: string, display?: string | null) => (display?.trim() || baseName(fp).replace(/\.pro6$/i, "") || "Song");

export function proPresenterPlaylist(name: string, playlist: string, docs: { name: string; text: string }[]): ImpSchedule {
  const byName = new Map(docs.map((d) => [baseName(d.name).toLowerCase(), d.text]));
  const items: ImpItem[] = [];
  const add = (title: string, text?: string) => {
    const song = text ? songsFromFile(title, "pro6", text)[0] : undefined;
    items.push({ title, kind: "song", songName: title, song });
  };

  let doc: Document | null = null;
  try { doc = new DOMParser().parseFromString(playlist, "text/xml"); } catch { doc = null; }
  const cues = doc && !doc.querySelector("parsererror") ? [...doc.getElementsByTagName("RVDocumentCue")] : [];
  if (cues.length) {
    for (const cue of cues) {
      const fp = cue.getAttribute("filePath") ?? cue.getAttribute("displayName") ?? "";
      add(docTitle(fp, cue.getAttribute("displayName")), byName.get(baseName(fp).toLowerCase()));
    }
  } else {
    // No readable playlist order: fall back to the documents in the bundle, as they come.
    for (const d of docs) add(docTitle(d.name), d.text);
  }
  return { from: "ProPresenter", name, items };
}
