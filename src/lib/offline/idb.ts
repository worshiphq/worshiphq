/**
 * Tiny dependency-free IndexedDB wrapper for offline caching of recent records.
 *
 * The dashboard caches recently-viewed records here so the app loads instantly
 * and stays usable when the connection drops (common in Ghana). Writes made
 * while offline are queued in the "outbox" store and flushed on reconnect.
 */

const DB_NAME = "worshiphq";
const DB_VERSION = 1;

export type StoreName = "records" | "outbox";

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") return reject(new Error("IndexedDB unavailable"));
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("records")) db.createObjectStore("records");
      if (!db.objectStoreNames.contains("outbox"))
        db.createObjectStore("outbox", { keyPath: "id", autoIncrement: true });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx<T>(store: StoreName, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  const db = await openDB();
  return new Promise<T>((resolve, reject) => {
    const t = db.transaction(store, mode);
    const req = fn(t.objectStore(store));
    req.onsuccess = () => resolve(req.result as T);
    req.onerror = () => reject(req.error);
    t.oncomplete = () => db.close();
  });
}

/** Cache a record (e.g. `people:list`) for offline/instant reads. */
export async function cacheSet<T>(key: string, value: T): Promise<void> {
  try {
    await tx("records", "readwrite", (s) => s.put({ value, cachedAt: Date.now() }, key));
  } catch {
    /* offline cache is best-effort */
  }
}

export async function cacheGet<T>(key: string): Promise<{ value: T; cachedAt: number } | null> {
  try {
    return (await tx("records", "readonly", (s) => s.get(key))) ?? null;
  } catch {
    return null;
  }
}

/**
 * Offline check-in outbox: when a service check-in can't reach the server (hall wifi drops mid-service),
 * it is held here on the device and replayed when the connection comes back. Replay is safe because the
 * server dedupes on (sessionId, personId): a check-in that already landed just comes back as "already".
 */
export interface PendingCheckIn {
  id: number;
  sessionId: string;
  personId: string;
  name: string;
  gender: string | null;
  photoUrl?: string | null;
  status: string;
  queuedAt: number;
}

/** Hold a check-in on the device. Returns its outbox id, or null if storage is unavailable. */
export async function queueCheckIn(item: Omit<PendingCheckIn, "id" | "queuedAt">): Promise<number | null> {
  try {
    return await tx<number>("outbox", "readwrite", (s) => s.add({ ...item, kind: "checkin", queuedAt: Date.now() }));
  } catch {
    return null;
  }
}

/** Check-ins still waiting to sync for one service, oldest first. */
export async function pendingCheckIns(sessionId: string): Promise<PendingCheckIn[]> {
  try {
    const all = (await tx<Array<PendingCheckIn & { kind?: string }>>("outbox", "readonly", (s) => s.getAll())) ?? [];
    return all.filter((x) => x.kind === "checkin" && x.sessionId === sessionId).sort((a, b) => a.queuedAt - b.queuedAt);
  } catch {
    return [];
  }
}

export async function removeCheckIn(id: number): Promise<void> {
  try {
    await tx("outbox", "readwrite", (s) => s.delete(id));
  } catch {
    /* best-effort */
  }
}
