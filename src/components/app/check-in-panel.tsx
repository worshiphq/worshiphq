"use client";

import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { Search, UserPlus, X, Check, ScanLine, Loader2, Fingerprint, Printer, Lock, CloudOff } from "lucide-react";
import { MemberAvatar } from "@/components/ui/member-avatar";
import { QrCode } from "@/components/ui/qr-code";
import { PosterMaker, PosterUpgrade, type PosterBrand } from "@/components/app/poster-maker";
import { QrScanner } from "@/components/app/qr-scanner";
import { BiometricCheckInSession } from "@/components/app/biometric-checkin-session";
import { Button } from "@/components/ui/button";
import { useFeedback } from "@/components/ui/feedback";
import { checkInMember, checkInByMemberId, undoCheckIn } from "@/app/actions/attendance";
import { queueCheckIn, pendingCheckIns, removeCheckIn } from "@/lib/offline/idb";
import { useOnline } from "@/hooks/use-online";
import { cn } from "@/lib/utils";

import { matchesPerson } from "@/lib/search";
import { LOCKED_BADGE, LOCKED_DOOR } from "@/lib/member-lock-core";
interface Candidate {
  id: string;
  name: string;
  gender: string | null;
  photoUrl?: string | null;
  status: string;
  phone?: string | null;
  memberId?: string | null;
  checkedIn?: boolean;
  /** Over the plan's member limit: shown, but cannot be checked in. */
  locked?: boolean;
  groups?: Record<string, string[]>;
}
interface Attendee {
  id: string;
  name: string;
  gender: string | null;
  photoUrl?: string | null;
  category: string;
  method: string;
  time?: string; // ISO - when they checked in
  groups?: Record<string, string[]>; // "departments" / category id -> names
}

// Present list is split into these groups, in this order.
const CATEGORY_SECTIONS: { key: string; label: string }[] = [
  { key: "adult", label: "Adults" },
  { key: "teen", label: "Teens" },
  { key: "child", label: "Children" },
  { key: "visitor", label: "Visitors" },
];

const METHOD_NOTE: Record<string, string> = {
  self: "self check-in",
  qr: "QR",
  biometric: "fingerprint",
  scanner: "fingerprint",
};

function checkInTime(iso?: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "";
  return d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
}

export function CheckInPanel({
  sessionId,
  candidates,
  attendees,
  checkInUrl,
  canWrite,
  groupings = [{ key: "departments", label: "Department" }],
  brand,
  standingCode = false,
}: {
  sessionId: string;
  candidates: Candidate[];
  attendees: Attendee[];
  checkInUrl: string;
  canWrite: boolean;
  /** Ways the present list can be grouped besides age group: departments plus any member categories. */
  groupings?: { key: string; label: string }[];
  /** For the poster maker: the church name, logo and colour. */
  brand?: PosterBrand;
  /** True when this code follows the service times, so a printed copy keeps working every week. */
  standingCode?: boolean;
}) {
  const [posterOpen, setPosterOpen] = useState(false);
  const [q, setQ] = useState("");
  const [scanOpen, setScanOpen] = useState(false);
  const [bioOpen, setBioOpen] = useState(false);
  const [groupBy, setGroupBy] = useState<string>("category");
  const [scanning, start] = useTransition();
  const { toast } = useFeedback();

  // Per-row state so one check-in never freezes the rest of the queue.
  const [busyIds, setBusyIds] = useState<Set<string>>(new Set());     // request in flight
  const [justDone, setJustDone] = useState<Set<string>>(new Set());   // plays the pop once
  const [optimisticIn, setOptimisticIn] = useState<Set<string>>(new Set());
  const [extraAttendees, setExtraAttendees] = useState<Attendee[]>([]);
  const [removedIds, setRemovedIds] = useState<Set<string>>(new Set());
  const searchRef = useRef<HTMLInputElement>(null);

  // Offline check-in: personId -> its outbox id, for check-ins held on this device until the connection returns.
  const [pending, setPending] = useState<Map<string, number>>(new Map());
  const online = useOnline();
  const flushing = useRef(false);

  const addTo = (set: React.Dispatch<React.SetStateAction<Set<string>>>, id: string) =>
    set((prev) => new Set(prev).add(id));
  const removeFrom = (set: React.Dispatch<React.SetStateAction<Set<string>>>, id: string) =>
    set((prev) => { const n = new Set(prev); n.delete(id); return n; });

  function handleScan(value: string) {
    start(async () => {
      const res = await checkInByMemberId(sessionId, value);
      toast(res.name ? `${res.name} · ${res.message}` : res.message, res.ok ? "success" : "error");
    });
  }

  const isIn = (c: Candidate) => Boolean(c.checkedIn) || optimisticIn.has(c.id);

  const filtered = q
    ? candidates.filter((c) => matchesPerson(q, c)).slice(0, 8)
    : [];

  /**
   * Optimistic check-in: the row turns green instantly and only that row
   * spins. The operator can keep typing the next name straight away - the
   * server call finishes in the background.
   */
  async function check(c: Candidate) {
    if (isIn(c) || busyIds.has(c.id)) return;
    if (c.locked) {
      toast(`${c.name}: ${LOCKED_DOOR}`, "error");
      return;
    }

    addTo(setOptimisticIn, c.id);
    addTo(setBusyIds, c.id);
    addTo(setJustDone, c.id);
    setTimeout(() => removeFrom(setJustDone, c.id), 600);

    // Show them in Present immediately.
    const tempId = `optimistic-${c.id}`;
    setExtraAttendees((prev) => [
      { id: tempId, name: c.name, gender: c.gender, photoUrl: c.photoUrl, category: c.status === "visitor" ? "visitor" : "adult", method: "manual", time: new Date().toISOString(), groups: c.groups ?? {} },
      ...prev,
    ]);

    let res: Awaited<ReturnType<typeof checkInMember>> | null = null;
    let threw = false;
    try {
      res = await checkInMember(sessionId, c.id);
    } catch {
      threw = true;
    }

    if (res && res.ok) {
      const rid = res.recordId;
      const cat = res.category;
      setExtraAttendees((prev) => prev.map((a) => (a.id === tempId ? { ...a, id: rid, category: cat ?? a.category } : a)));
    } else if (res && res.reason === "already") {
      setExtraAttendees((prev) => prev.filter((a) => a.id !== tempId));
    } else if (res && res.reason === "locked") {
      removeFrom(setOptimisticIn, c.id);
      setExtraAttendees((prev) => prev.filter((a) => a.id !== tempId));
      toast(`${c.name}: ${res.message}`, "error");
    } else if (threw || (typeof navigator !== "undefined" && !navigator.onLine)) {
      // Offline, or the network dropped mid-request: hold the check-in on the device and sync it on reconnect.
      const outId = await queueCheckIn({ sessionId, personId: c.id, name: c.name, gender: c.gender, photoUrl: c.photoUrl ?? null, status: c.status });
      if (outId != null) {
        setPending((m) => new Map(m).set(c.id, outId)); // keep the optimistic row; it now shows as "saved offline"
      } else {
        removeFrom(setOptimisticIn, c.id);
        setExtraAttendees((prev) => prev.filter((a) => a.id !== tempId));
        toast(`Couldn't save ${c.name} - please try again`, "error");
      }
    } else {
      // A real rejection from the server while online (e.g. the person no longer exists).
      removeFrom(setOptimisticIn, c.id);
      setExtraAttendees((prev) => prev.filter((a) => a.id !== tempId));
      toast(`Couldn't check in ${c.name} - please try again`, "error");
    }
    removeFrom(setBusyIds, c.id);

    // Clear the box and refocus so the next name can be typed immediately.
    setQ("");
    searchRef.current?.focus();
  }

  // Replay queued check-ins when the connection returns. Safe to call any time: the server dedupes on
  // (sessionId, personId), so a check-in that already landed just comes back as "already".
  const flush = useCallback(async () => {
    if (typeof navigator !== "undefined" && !navigator.onLine) return;
    if (flushing.current) return;
    flushing.current = true;
    try {
      const items = await pendingCheckIns(sessionId);
      for (const it of items) {
        const tempId = `optimistic-${it.personId}`;
        let r: Awaited<ReturnType<typeof checkInMember>> | null = null;
        let failed = false;
        try {
          r = await checkInMember(sessionId, it.personId);
        } catch {
          failed = true;
        }
        if (failed) break; // still offline - stop and keep the rest for next time
        await removeCheckIn(it.id);
        setPending((m) => { const n = new Map(m); n.delete(it.personId); return n; });
        if (r && r.ok) {
          const rid = r.recordId;
          const cat = r.category;
          setExtraAttendees((prev) => prev.map((a) => (a.id === tempId ? { ...a, id: rid, category: cat ?? a.category } : a)));
        } else if (r && r.reason === "already") {
          // Already on the server (e.g. synced from another device): drop our placeholder, the server list has it.
          setExtraAttendees((prev) => prev.filter((a) => a.id !== tempId));
        } else {
          // locked / not-found: it can never land - drop it and tell the operator.
          removeFrom(setOptimisticIn, it.personId);
          setExtraAttendees((prev) => prev.filter((a) => a.id !== tempId));
          toast(`${it.name}: ${(r && "message" in r && r.message) || "could not be checked in"}`, "error");
        }
      }
    } finally {
      flushing.current = false;
    }
  }, [sessionId, toast]);

  // On mount, restore any check-ins this device queued earlier (e.g. the tab was reloaded), then try to sync.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const items = await pendingCheckIns(sessionId);
      if (!cancelled && items.length) {
        setPending((m) => { const n = new Map(m); for (const it of items) n.set(it.personId, it.id); return n; });
        setOptimisticIn((prev) => { const n = new Set(prev); for (const it of items) n.add(it.personId); return n; });
        setExtraAttendees((prev) => {
          const have = new Set(prev.map((a) => a.id));
          const restored: Attendee[] = items
            .filter((it) => !have.has(`optimistic-${it.personId}`))
            .map((it) => ({ id: `optimistic-${it.personId}`, name: it.name, gender: it.gender, photoUrl: it.photoUrl ?? null, category: it.status === "visitor" ? "visitor" : "adult", method: "manual", time: new Date(it.queuedAt).toISOString(), groups: {} }));
          return [...restored, ...prev];
        });
      }
      if (!cancelled) flush();
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);

  // Sync as soon as the connection comes back.
  useEffect(() => {
    if (online) flush();
  }, [online, flush]);

  async function undo(a: Attendee) {
    if (busyIds.has(a.id)) return;
    const pid = a.id.startsWith("optimistic-") ? a.id.slice("optimistic-".length) : null;
    if (pid && pending.has(pid)) {
      // Not synced yet - forget it, on the device and in the outbox. No server call (there's no record yet).
      await removeCheckIn(pending.get(pid)!);
      setPending((m) => { const n = new Map(m); n.delete(pid); return n; });
      removeFrom(setOptimisticIn, pid);
      setExtraAttendees((prev) => prev.filter((x) => x.id !== a.id));
      toast(`${a.name} removed`, "info");
      return;
    }
    addTo(setBusyIds, a.id);
    addTo(setRemovedIds, a.id);
    try {
      const res = await undoCheckIn(a.id);
      if (res && res.ok && res.personId) removeFrom(setOptimisticIn, res.personId);
      setExtraAttendees((prev) => prev.filter((x) => x.id !== a.id));
      toast(`${a.name} removed`, "info");
    } catch {
      removeFrom(setRemovedIds, a.id);
      toast(`Couldn't remove ${a.name}`, "error");
    } finally {
      removeFrom(setBusyIds, a.id);
    }
  }

  const visibleAttendees = [...extraAttendees, ...attendees].filter((a) => !removedIds.has(a.id));

  // Present list sections: by age group (fixed order) or by a grouping such as
  // department, zone or fellowship (A to Z, "Not in a ..." last). Someone in two
  // groups shows under both.
  const activeGrouping = groupings.find((g) => g.key === groupBy);
  const noneLabel = `Not in a ${(activeGrouping?.label ?? "group").toLowerCase()}`;
  const sections: { key: string; label: string; people: Attendee[] }[] =
    !activeGrouping
      ? CATEGORY_SECTIONS.map(({ key, label }) => ({ key, label, people: visibleAttendees.filter((a) => (a.category || "adult") === key) }))
      : (() => {
          const map = new Map<string, Attendee[]>();
          for (const a of visibleAttendees) {
            const names = a.groups?.[activeGrouping.key]?.length ? a.groups[activeGrouping.key] : [noneLabel];
            for (const n of names) map.set(n, [...(map.get(n) ?? []), a]);
          }
          return [...map.entries()]
            .sort(([x], [y]) => (x === noneLabel ? 1 : y === noneLabel ? -1 : x.localeCompare(y)))
            .map(([name, people]) => ({ key: name, label: name, people }));
        })();

  return (
    <div className="grid gap-4 lg:grid-cols-3">
      {/* Check-in by name */}
      <div className="rounded-2xl border border-line bg-surface p-5 lg:col-span-2">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="font-display text-lg font-semibold">Check in members</h3>
            <p className="text-sm text-ink-muted">Check in by name, QR code, or fingerprint scan.</p>
          </div>
          {canWrite && (
            <div className="flex gap-2">
              <Button size="sm" onClick={() => setBioOpen(true)}>
                <Fingerprint className="size-4" /> Fingerprint
              </Button>
              <Button variant="secondary" size="sm" onClick={() => setScanOpen(true)} disabled={scanning}>
                {scanning ? <Loader2 className="size-4 animate-spin" /> : <ScanLine className="size-4" />}
                {scanning ? "Checking in…" : "Scan QR"}
              </Button>
            </div>
          )}
        </div>

        {canWrite ? (
          <div className="relative mt-4">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-ink-faint" />
            <input
              ref={searchRef}
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Type a name, phone number or member ID…"
              className="h-11 w-full rounded-xl border border-line bg-base pl-10 pr-3 text-sm focus-visible:border-primary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
            />
            {filtered.length > 0 && (
              <div className="absolute z-10 mt-1.5 w-full overflow-hidden rounded-xl border border-line bg-surface shadow-lg">
                {filtered.map((c) => {
                  const already = isIn(c);
                  const busy = busyIds.has(c.id);
                  const popping = justDone.has(c.id);
                  return (
                    <button
                      key={c.id}
                      onClick={() => check(c)}
                      disabled={already}
                      className={cn(
                        "flex w-full items-center gap-3 px-3.5 py-2.5 text-left text-sm",
                        already
                          ? "cursor-default bg-success/5"
                          : "transition-colors hover:bg-surface-2",
                        popping && "whq-checkin-pop",
                      )}
                    >
                      <MemberAvatar name={c.name} photoUrl={c.photoUrl} gender={c.gender} size="sm" />
                      <span className={cn("flex-1 font-medium", already && "text-ink-muted")}>{c.name}</span>
                      {c.status === "visitor" && !already && <span className="text-xs text-gold">visitor</span>}
                      {c.locked && !already && (
                        <span className="flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-xs font-semibold text-amber-700 dark:text-amber-300" title={LOCKED_DOOR}>
                          <Lock className="size-3" /> {LOCKED_BADGE}
                        </span>
                      )}
                      {busy ? (
                        <Loader2 className="size-4 shrink-0 animate-spin text-success" />
                      ) : already ? (
                        <span className={cn("flex items-center gap-1 text-xs font-semibold text-success", popping && "whq-checkin-tick")}>
                          <Check className="size-3.5" /> Checked in
                        </span>
                      ) : (
                        <UserPlus className="size-4 text-primary-bright" />
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        ) : (
          <p className="mt-4 rounded-xl border border-dashed border-line p-4 text-sm text-ink-faint">Read-only demo - check-in disabled.</p>
        )}

        {/* Present list */}
        <div className="mt-5">
          {pending.size > 0 && (
            <div className="mb-3 flex items-center gap-2 rounded-xl border border-warning/30 bg-warning/10 px-3 py-2 text-xs font-medium text-warning">
              <CloudOff className="size-4 shrink-0" />
              <span>
                {pending.size} check-in{pending.size === 1 ? "" : "s"} saved on this device
                {online ? " · syncing now…" : " · they'll sync automatically when you're back online"}
              </span>
            </div>
          )}
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-sm font-semibold text-ink">Present <span className="text-ink-faint">({visibleAttendees.length})</span></h4>
            {visibleAttendees.length > 0 && (
              <div className="flex items-center gap-1 text-xs" role="group" aria-label="Group present list">
                <span className="mr-1 text-ink-faint">Group by</span>
                {[{ key: "category", label: "Age group" }, ...groupings].map(({ key, label }) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setGroupBy(key)}
                    className={cn(
                      "h-7 rounded-lg border px-2.5 font-medium transition-colors",
                      groupBy === key ? "border-primary/40 bg-primary/10 text-primary" : "border-line text-ink-muted hover:bg-surface-2",
                    )}
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}
          </div>
          {visibleAttendees.length === 0 ? (
            <p className="rounded-xl border border-dashed border-line p-6 text-center text-sm text-ink-faint">
              No-one checked in by name yet. Use the search above or the QR code.
            </p>
          ) : (
            <div className="space-y-4">
              {sections.map(({ key, label, people: group }) => {
                if (group.length === 0) return null;
                return (
                  <div key={key}>
                    <div className="mb-1.5 flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-ink-faint">
                      {label}
                      <span className="rounded-full bg-surface-2 px-1.5 py-0.5 text-[10px] font-bold text-ink-muted">{group.length}</span>
                    </div>
                    <ul className="grid gap-2 sm:grid-cols-2">
                      {group.map((a) => {
                        const note = METHOD_NOTE[a.method];
                        const time = checkInTime(a.time);
                        const pendingRow = a.id.startsWith("optimistic-") && pending.has(a.id.slice("optimistic-".length));
                        return (
                          <li key={a.id} className="flex items-center gap-3 rounded-xl border border-line bg-base px-3 py-2">
                            <MemberAvatar name={a.name} photoUrl={a.photoUrl} gender={a.gender} size="sm" />
                            <div className="min-w-0 flex-1">
                              <div className="truncate text-sm font-medium">{a.name}</div>
                              <div className="text-[11px] text-ink-faint">
                                {pendingRow ? (
                                  <span className="inline-flex items-center gap-1 font-medium text-warning"><CloudOff className="size-3" /> saved offline</span>
                                ) : (
                                  <>
                                    {time && <span className="font-medium text-ink-muted">{time}</span>}
                                    {time && note ? " · " : ""}{note ?? ""}
                                  </>
                                )}
                              </div>
                            </div>
                            {canWrite && (
                              <button onClick={() => undo(a)} disabled={busyIds.has(a.id)} className="grid size-7 place-items-center rounded-lg text-ink-faint hover:bg-danger/10 hover:text-danger disabled:pointer-events-none">
                                {busyIds.has(a.id) ? <Loader2 className="size-4 animate-spin" /> : <X className="size-4" />}
                              </button>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* QR self check-in */}
      <div className="rounded-2xl border border-line bg-surface p-5 text-center">
        <h3 className="font-display text-lg font-semibold">Self check-in</h3>
        <p className="mt-1 text-sm text-ink-muted">Members scan to check themselves in.</p>
        <div className="mt-4 flex justify-center">
          <QrCode value={checkInUrl} size={170} />
        </div>
        <div className="mt-4 flex items-center gap-2">
          <input readOnly value={checkInUrl} className="min-w-0 flex-1 rounded-lg border border-line bg-base px-2.5 py-2 font-mono text-[11px] text-ink-muted" />
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={() => {
              navigator.clipboard.writeText(checkInUrl);
              toast("Link copied", "success");
            }}
          >
            <Check className="size-4" /> Copy
          </Button>
        </div>
        {brand && (
          <Button type="button" variant="secondary" size="sm" className="mt-3 w-full" onClick={() => setPosterOpen(true)}>
            {brand.canMake ? <Printer className="size-4" /> : <Lock className="size-4" />} Make a printable poster
          </Button>
        )}
      </div>
      {posterOpen && brand && !brand.canMake && <PosterUpgrade onClose={() => setPosterOpen(false)} />}
      {posterOpen && brand && brand.canMake && (
        <PosterMaker
          url={checkInUrl}
          kind="checkin"
          brand={brand}
          note={standingCode
            ? "This code follows your service times, so one printed poster works every week."
            : "This code belongs to this one service. For a poster you can print once and use every week, turn on service times in Settings and start check-in from there."}
          onClose={() => setPosterOpen(false)}
        />
      )}

      {scanOpen && <QrScanner onScan={handleScan} onClose={() => setScanOpen(false)} />}
      {bioOpen && <BiometricCheckInSession sessionId={sessionId} onClose={() => setBioOpen(false)} />}
    </div>
  );
}
