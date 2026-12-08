"use client";

import { CloudOff, Wifi } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useOnline } from "@/hooks/use-online";

/**
 * Topbar pill shown when the connection drops. It states the fact - you are offline - and does NOT
 * promise that edits will sync, because most of the app needs a live connection to save. The one screen
 * that captures offline (service check-in) shows its own banner saying check-ins are held on the device.
 */
export function OfflineIndicator() {
  const online = useOnline();
  return (
    <AnimatePresence>
      {!online && (
        <motion.div
          initial={{ opacity: 0, scale: 0.9 }}
          animate={{ opacity: 1, scale: 1 }}
          exit={{ opacity: 0, scale: 0.9 }}
          className="flex items-center gap-1.5 rounded-full border border-warning/30 bg-warning/10 px-3 py-1.5 text-xs font-medium text-warning"
          title="You're offline. You can keep viewing what's loaded, but saving needs a connection."
        >
          <CloudOff className="size-3.5" />
          <span className="hidden sm:inline">Offline</span>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/** Small connection status used on the dashboard: online or offline, stated plainly. */
export function SyncStatus() {
  const online = useOnline();
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-ink-faint">
      {online ? (
        <>
          <Wifi className="size-3.5 text-success" /> Online
        </>
      ) : (
        <>
          <CloudOff className="size-3.5 text-warning" /> Offline
        </>
      )}
    </span>
  );
}
