/**
 * When the order book read behind each account's cached list began. A pending
 * cancel from a cancel-all settles only on a read that began after the send, so
 * a read already in flight at the send cannot clear it by landing later.
 */

const startedByScope = new Map<string, number>();

export function noteOrderReadLanded(scopeKey: string, startedAt: number): void {
  startedByScope.set(scopeKey, startedAt);
}

/** The start of the read that produced the cached list, or `fallback` when none is recorded. */
export function orderReadStartedAt(scopeKey: string, fallback: number): number {
  return startedByScope.get(scopeKey) ?? fallback;
}
