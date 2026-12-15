// What a phone or computer alert can be about, and who hears it. PURE (used by the sender, the settings screen and tests).

import { granted } from "@/lib/permissions";
import type { ResolvedAccess } from "@/lib/access-resolve";

export type PushKind = "registrations" | "visitors" | "giving" | "care" | "bookings" | "followups" | "requests" | "reports" | "account";

interface KindDef {
  key: PushKind; label: string; hint: string;
  /** Any of these sections. Empty: sent to named people only (a follow-up given to you), so everyone can receive it. */
  sections: string[];
  /** Built-in roles that hear it. A custom role hears it when the section is ticked for it. */
  roles: string[];
}

const LEAD = ["Owner", "Admin", "Pastor"];
export const PUSH_KINDS: KindDef[] = [
  { key: "registrations", label: "New registrations", hint: "A member, teen or child fills in your registration form", sections: ["people"], roles: [...LEAD, "Leader"] },
  { key: "visitors", label: "New visitors", hint: "A first timer fills in the visitor form or checks in", sections: ["visitors"], roles: [...LEAD, "Leader"] },
  { key: "giving", label: "Online giving", hint: "Someone gives through your giving page", sections: ["giving"], roles: [...LEAD, "Finance"] },
  { key: "care", label: "Prayer, testimonies and counselling", hint: "Someone sends in a request. The details stay inside WorshipHQ", sections: ["prayer-requests", "testimonies", "counseling"], roles: LEAD },
  { key: "bookings", label: "Facility bookings", hint: "Someone asks to book a room or hall", sections: ["bookings"], roles: LEAD },
  { key: "followups", label: "Follow-ups given to you", hint: "Someone asks you to follow up on a person", sections: [], roles: [] },
  { key: "requests", label: "Money and leave requests", hint: "A request needs your answer, or yours was answered", sections: [], roles: [] },
  { key: "reports", label: "Birthdays, absence and attendance", hint: "Today's birthdays, members not seen lately, and the count when a service ends", sections: ["people"], roles: LEAD },
  { key: "account", label: "SMS credits and renewal", hint: "Credits running low, or your plan is about to end", sections: ["settings"], roles: ["Owner", "Admin"] },
];

export const isPushKind = (v: unknown): v is PushKind => PUSH_KINDS.some((k) => k.key === v);

type Access = Pick<ResolvedAccess, "sections" | "exactSections">;

/** Can this person receive this kind? `section` narrows it (a counselling alert needs Counselling, not just Prayer). */
export function hears(kind: PushKind, who: { role: string; custom: boolean; access: Access }, section?: string): boolean {
  const def = PUSH_KINDS.find((k) => k.key === kind)!;
  if (!def.sections.length) return true;
  if (!who.custom && !def.roles.includes(who.role)) return false;
  return (section ? [section] : def.sections).some((s) => granted(who.access.sections, s, who.access.exactSections));
}

/** Only the browsers' own push services: an address from the page is fetched by our server, so nothing else is allowed. */
const HOSTS = [/^fcm\.googleapis\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)notify\.windows\.com$/, /(^|\.)push\.apple\.com$/];
export function validEndpoint(v: unknown): v is string {
  if (typeof v !== "string" || v.length > 1000) return false;
  try {
    const u = new URL(v);
    return u.protocol === "https:" && !u.port && !u.username && !u.password && HOSTS.some((h) => h.test(u.hostname));
  } catch { return false; }
}

/** "iPhone", "Android phone (Chrome)", "Windows computer (Edge)": how a device is listed in My account. */
export function deviceName(ua: string): string {
  const browser = /Edg\//.test(ua) ? "Edge" : /OPR\//.test(ua) ? "Opera" : /SamsungBrowser/.test(ua) ? "Samsung Internet" : /Firefox\/|FxiOS/.test(ua) ? "Firefox" : /Chrome\/|CriOS/.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "";
  const kind = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? (/Mobile/.test(ua) ? "Android phone" : "Android tablet") : /Windows/.test(ua) ? "Windows computer" : /Macintosh/.test(ua) ? "Mac" : /CrOS/.test(ua) ? "Chromebook" : /Linux/.test(ua) ? "Linux computer" : "Device";
  return browser ? `${kind} (${browser})` : kind;
}
