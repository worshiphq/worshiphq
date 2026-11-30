"use client";

import { useSyncExternalStore } from "react";
import { PanelLeftClose, PanelLeftOpen } from "lucide-react";

const KEY = "whq-admin-sidebar";
const listeners = new Set<() => void>();

function read(): boolean {
  try {
    return localStorage.getItem(KEY) === "collapsed";
  } catch {
    return false;
  }
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function setCollapsed(v: boolean) {
  try {
    localStorage.setItem(KEY, v ? "collapsed" : "open");
  } catch { /* private window: the choice just isn't remembered */ }
  listeners.forEach((l) => l());
}

/**
 * The SuperAdmin sidebar on large screens. It can shrink to icons only (labels show as tooltips), and remembers the
 * choice on this computer. Children style themselves with `group-data-[collapsed=true]/side:` variants.
 */
export function AdminSidebarFrame({ children }: { children: React.ReactNode }) {
  const collapsed = useSyncExternalStore(subscribe, read, () => false);
  return (
    <aside
      data-collapsed={collapsed}
      className={`group/side sticky top-0 hidden h-screen shrink-0 flex-col gap-6 overflow-y-auto overflow-x-hidden border-r border-white/10 bg-[#0a0e13] p-4 transition-[width] duration-200 lg:flex ${collapsed ? "w-[4.5rem] px-2.5" : "w-60"}`}
    >
      <button
        type="button"
        onClick={() => setCollapsed(!collapsed)}
        aria-label={collapsed ? "Show the menu labels" : "Shrink the menu to icons"}
        title={collapsed ? "Expand menu" : "Collapse menu"}
        className={`flex h-9 items-center gap-2 rounded-lg px-3 text-sm text-slate-400 transition-colors hover:bg-white/5 hover:text-white ${collapsed ? "justify-center px-0" : "-mb-3 self-end"}`}
      >
        {collapsed ? <PanelLeftOpen className="size-4" /> : <><PanelLeftClose className="size-4" /> <span className="text-xs">Collapse</span></>}
      </button>
      {children}
    </aside>
  );
}
