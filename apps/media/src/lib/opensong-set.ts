import type { ImpItem, ImpSchedule } from "./schedule-import";
import { songsFromFile } from "./song-formats";

/**
 * An OpenSong set file (XML, usually no extension). It lists slide groups in order; a "song" group
 * only names a song file (in the Songs folder next to Sets), so those files are found and parsed.
 * "custom" and "scripture" groups carry their words inside the set itself.
 */

/** Where the Songs folder is, worked out from the set file's path (Sets and Songs sit side by side). */
export function openSongSongsDir(setPath: string): string {
  const p = setPath.replace(/\\/g, "/");
  const i = p.toLowerCase().lastIndexOf("/sets/");
  if (i >= 0) return `${p.slice(0, i)}/Songs`;
  // No "Sets" in the path: assume the folder above the set file holds a Songs folder.
  return `${p.replace(/\/[^/]*$/, "").replace(/\/[^/]*$/, "")}/Songs`;
}

/** The file names a song group might be saved under (OpenSong songs often have no .xml extension). */
const songFileNames = (groupName: string): string[] => {
  const n = (groupName.split(/[\\/]/).pop() ?? groupName).trim();
  if (!n) return [];
  return [...new Set([n, n.replace(/\.xml$/i, ""), /\.xml$/i.test(n) ? n : `${n}.xml`])];
};

const bodies = (group: Element): string[] =>
  [...group.getElementsByTagName("slide")].map((s) => (s.getElementsByTagName("body")[0]?.textContent ?? "").trim()).filter(Boolean);

/**
 * `loadSongs(dir, names)` finds those song files under `dir` and returns their text keyed by
 * lower-case file name (both "Title" and "Title.xml" keys point at the same text when found).
 */
export async function openSongSet(
  name: string,
  setXml: string,
  setPath: string,
  loadSongs: (dir: string, names: string[]) => Promise<Map<string, string>>,
): Promise<ImpSchedule> {
  let doc: Document | null = null;
  try { doc = new DOMParser().parseFromString(setXml.replace(/^﻿/, ""), "text/xml"); } catch { doc = null; }
  if (!doc || doc.querySelector("parsererror") || !doc.getElementsByTagName("slide_group").length) {
    return { from: "OpenSong", name, items: [] };
  }
  const groups = [...doc.getElementsByTagName("slide_group")];
  const dir = openSongSongsDir(setPath);

  const groupNames = groups.map((g) => (g.getAttribute("type") ?? "song").toLowerCase() === "song" ? (g.getAttribute("name") ?? g.textContent ?? "").trim() : "");
  const allNames = [...new Set(groupNames.flatMap(songFileNames))];
  const found = allNames.length ? await loadSongs(dir, allNames).catch(() => new Map<string, string>()) : new Map<string, string>();

  const items: ImpItem[] = [];
  groups.forEach((g, gi) => {
    const type = (g.getAttribute("type") ?? "song").toLowerCase();
    const gName = (g.getAttribute("name") ?? "").trim();
    try {
      if (type === "song") {
        const text = songFileNames(groupNames[gi]).map((n) => found.get(n.toLowerCase())).find(Boolean);
        const title = (gName.split(/[\\/]/).pop() ?? gName).replace(/\.xml$/i, "") || "Song";
        const song = text ? songsFromFile(title, "", text)[0] : undefined;
        items.push({ title, kind: "song", songName: title, song });
      } else if (type === "scripture") {
        const text = bodies(g).join("\n\n");
        items.push({ title: gName || "Scripture", kind: "scripture", words: text || undefined });
      } else {
        const slides = bodies(g).map((text) => ({ text }));
        if (slides.length) items.push({ title: gName || "Slide", kind: "custom", textSlides: slides });
        else if (gName) items.push({ title: gName, kind: "custom", textSlides: [{ text: gName }] });
      }
    } catch { /* skip a group we can't read */ }
  });
  return { from: "OpenSong", name, items };
}
