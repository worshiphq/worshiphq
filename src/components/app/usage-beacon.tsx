"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { usageFeatureFromPath } from "@/lib/usage-features";

/**
 * Tells WorshipHQ which part of the app this person used today, for SuperAdmin › Usage.
 * Once per person, per part, per day: the browser remembers what it already sent, so moving around the app costs nothing.
 */
export function UsageBeacon({ userId }: { userId: string }) {
  const path = usePathname();
  useEffect(() => {
    const feature = usageFeatureFromPath(path ?? "");
    if (!feature) return;
    const day = new Date().toISOString().slice(0, 10);
    const key = `whq-usage:${userId}:${day}:${feature}`;
    try {
      if (localStorage.getItem(key)) return;
      localStorage.setItem(key, "1");
      // Tidy up older days so storage does not grow.
      for (let i = localStorage.length - 1; i >= 0; i--) {
        const k = localStorage.key(i);
        if (k?.startsWith("whq-usage:") && !k.includes(`:${day}:`)) localStorage.removeItem(k);
      }
    } catch { /* storage blocked: send anyway */ }
    const device = window.matchMedia?.("(max-width: 767px), (pointer: coarse)").matches ? "phone" : "computer";
    fetch("/api/usage", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ feature, device }), keepalive: true }).catch(() => {});
  }, [path, userId]);
  return null;
}
