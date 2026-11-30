"use client";

import { createContext, useContext } from "react";
import { usePathname } from "next/navigation";
import { nav } from "@/config/nav";

type Labels = { nav: Record<string, string>; away: string | null };
const LabelsContext = createContext<Labels>({ nav: {}, away: null });

/** The church's own names for menu items and for "away", given by the app layout (Max). */
export function ChurchLabelsProvider({ value, children }: { value: Labels | null; children: React.ReactNode }) {
  return <LabelsContext.Provider value={value ?? { nav: {}, away: null }}>{children}</LabelsContext.Provider>;
}

export function useChurchLabels() {
  const l = useContext(LabelsContext);
  const away = l.away?.trim() || null;
  return {
    /** A menu item's name: the church's own, or the standard one. */
    navLabel: (href: string, fallback: string) => l.nav[href] ?? fallback,
    /** The word for members who have stopped coming, e.g. "Away", "Absent", "Missing". */
    away: away ?? "Away",
    awayLower: (away ?? "away").toLowerCase(),
  };
}

const DEFAULTS = new Map(nav.flatMap((s) => s.items.map((i) => [i.href, i.label] as const)));

/** A page title that follows the church's own name for the menu item the page belongs to. */
export function ChurchTitle({ title }: { title: string }) {
  const pathname = usePathname();
  const { navLabel } = useChurchLabels();
  const standard = DEFAULTS.get(pathname);
  return <>{standard && standard.toLowerCase() === title.toLowerCase() ? navLabel(pathname, title) : title}</>;
}
