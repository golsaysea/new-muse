// Build 4.0 AC-PRF-08 — which snapshots are kept. Pure.

export const SNAPSHOT_KEEP_NEWEST = 30;
export const SNAPSHOT_KEEP_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface SnapshotMeta {
  id: string;
  createdAt: number;
  /** Belongs to a change of account (its source or the destination's backup): never pruned. */
  pinned: boolean;
}

const pad = (n: number) => String(n).padStart(2, "0");
/** The calendar day a snapshot was taken on, in the machine's time zone. */
export function localDay(t: number): string {
  const d = new Date(t);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * The snapshots to delete: everything except the 30 newest, the newest of each day in the last 30 days, and the ones
 * a change of account points at. `dayOf` is injectable so the rule can be tested in any time zone.
 */
export function snapshotsToPrune(snaps: readonly SnapshotMeta[], now: number, dayOf: (t: number) => string = localDay): string[] {
  const sorted = [...snaps].sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : -1));
  const keep = new Set<string>();
  sorted.slice(0, SNAPSHOT_KEEP_NEWEST).forEach((s) => keep.add(s.id));
  const days = new Set<string>();
  const from = now - SNAPSHOT_KEEP_DAYS * DAY_MS;
  for (const s of sorted) {
    if (s.pinned) keep.add(s.id);
    if (s.createdAt < from || s.createdAt > now) continue;
    const day = dayOf(s.createdAt);
    if (days.has(day)) continue;
    days.add(day); // sorted newest first: the first one seen is the day's newest
    keep.add(s.id);
  }
  return sorted.filter((s) => !keep.has(s.id)).map((s) => s.id);
}

/** Stored blobs no remaining file list points at (the current copy and every kept snapshot count). */
export function unreferencedBlobs(stored: Iterable<string>, referenced: Iterable<string>): string[] {
  const ref = new Set(referenced);
  const out: string[] = [];
  for (const h of stored) if (!ref.has(h)) out.push(h);
  return out.sort();
}
