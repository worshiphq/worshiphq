import { buildSongSlides } from "./song-slides";
import { useSongStore } from "../stores/song-store";
import type { Slide } from "../types";

/**
 * The newest version of a song's slides. What is in Preview, Live and the schedule is a copy made when the song was
 * put there, so it doesn't know about changes made since (words, order, font, background). Showing it again should.
 * Anything that isn't a song from the library is returned as it is.
 */
export function latestSlides(slides: Slide[], songId?: string): Slide[] {
  if (!songId) return slides;
  const song = useSongStore.getState().songs.find((s) => s.id === songId);
  if (!song) return slides;
  const fresh = buildSongSlides(song);
  return fresh.length ? fresh : slides;
}

/** Whether two sets of slides say the same thing. */
export const sameSlides = (a: Slide[], b: Slide[]) =>
  a.length === b.length && a.every((s, i) => s.content.primaryText === b[i].content.primaryText && s.content.secondaryText === b[i].content.secondaryText && s.label === b[i].label
    && JSON.stringify(s.background ?? null) === JSON.stringify(b[i].background ?? null) && s.font === b[i].font && JSON.stringify(s.second ?? null) === JSON.stringify(b[i].second ?? null));
