/**
 * unlockState — module-global mirror of AppRuntime's per-epoch AUTO-unlock outcome, for synchronous
 * render reads (the same pattern contentKey uses for the in-memory epoch keys: the runtime writes,
 * the hot render path reads without awaiting anything).
 *
 * The members-only feature is deliberately INVISIBLE to a member in good standing: a sealed item
 * triggers a background read-token unlock and re-renders decrypted when the key lands. While that
 * is under way (or backing off a transient Tor failure) the item renders a NEUTRAL loading
 * treatment — nothing that says "locked", because the member is not meant to notice the meter at
 * all. Only when the organizer REFUSES an unlock (a read-revoked member) does an epoch flip to
 * "unavailable", and only then does the quiet members-only card appear. That refusal state is what
 * this module carries to the render layer.
 */
const _unavailable = new Set<number>();

/** Runtime → render: mark whether `epoch`'s unlock was refused by the organizer. */
export function setEpochUnlockUnavailable(epoch: number, unavailable: boolean): void {
  if (unavailable) _unavailable.add(epoch);
  else _unavailable.delete(epoch);
}

/** Render-path read: true when the organizer refused to unlock `epoch` for this member. */
export function isEpochUnlockUnavailable(epoch: number): boolean {
  return _unavailable.has(epoch);
}

/** Clear on community/account switch (a refusal there says nothing about the next community). */
export function clearEpochUnlockDisplay(): void {
  _unavailable.clear();
}

// ── Render → runtime unlock requests ─────────────────────────────────────────────────────────────
// Any surface that meets a sealed body (comment thread, embed card, pinned note, moderation
// snippet…) can request its epoch's background unlock without plumbing a prop chain down to it —
// the runtime registers the single requester (which owns dedup/backoff), latest registration wins.

let _requester: ((epoch: number) => void) | null = null;

/** Runtime wiring: register the auto-unlock entry point (AppRuntime.noteLockedEpochs). */
export function registerEpochUnlockRequester(fn: ((epoch: number) => void) | null): void {
  _requester = fn;
}

/** Ask the runtime to (eventually, deduped) unlock `epoch` in the background. Safe pre-wiring. */
export function requestEpochUnlock(epoch: number): void {
  _requester?.(epoch);
}
