import type { ImpItem, ImpSchedule } from "./schedule-import";
import { songsFromFile } from "./song-formats";

/** A FreeShow project export (.project): JSON with the project's shows in order, and the shows themselves. */

const baseName = (p: string) => p.split(/[\\/]/).pop() ?? p;

export function freeShowProject(name: string, text: string): ImpSchedule {
  let j: any;
  try { j = JSON.parse(text.replace(/^﻿/, "")); } catch { return { from: "FreeShow", name, items: [] }; }
  const project = j?.project ?? j ?? {};
  const shows = j?.shows ?? {};
  const refs: any[] = Array.isArray(project?.shows) ? project.shows : [];
  const items: ImpItem[] = [];
  for (const ref of refs) {
    const type = String(ref?.type ?? "show");
    const refName = String(ref?.name ?? "");
    if (type === "show" || type === "show_placeholder") {
      const show = shows[ref?.id];
      const title = String(show?.name ?? refName ?? "Song");
      // Reuse the single-show reader (slides → items → lines → text → value).
      const song = show ? songsFromFile(title, "show", JSON.stringify(show))[0] : undefined;
      items.push({ title, kind: "song", songName: title, song });
    } else if (type === "image" || type === "video") {
      const path = String(ref?.id ?? "");
      items.push({ title: refName || baseName(path), kind: "media", media: [{ kind: type, name: baseName(path) || refName, path: path || null }] });
    } else if (type === "pdf" || type === "ppt") {
      const path = String(ref?.id ?? "");
      items.push({ title: refName || baseName(path), kind: "media", powerpoint: { kind: "powerpoint", name: baseName(path) || refName, path: path || null } });
    }
    // audio, section, overlay, player, camera, etc. aren't shown as schedule items.
  }
  return { from: "FreeShow", name, items };
}
