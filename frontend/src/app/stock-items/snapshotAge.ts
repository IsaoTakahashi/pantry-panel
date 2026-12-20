export const STALE_THRESHOLD_MS = 10_000;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

// A renderedAt in the future (device clock behind the server) is never stale.
export function isSnapshotStale(renderedAt: number, now: number): boolean {
  return now - renderedAt >= STALE_THRESHOLD_MS;
}

export function formatSnapshotAge(elapsedMs: number): string {
  if (elapsedMs < MINUTE) return "たった今";
  if (elapsedMs < HOUR) return `${Math.floor(elapsedMs / MINUTE)}分前`;
  if (elapsedMs < DAY) return `${Math.floor(elapsedMs / HOUR)}時間前`;
  return `${Math.floor(elapsedMs / DAY)}日前`;
}
