/**
 * Stand selection — the pure, unit-tested core (NEWSSTAND_ARCHITECTURE.md §6, BACKEND.md §4).
 *
 * The stand shows ONE slot per subscribed publication, max 5, newest-first. For each subscribed
 * issuer the slot candidate is the newest UNFILED issue that satisfies the reader's pace, with
 * anti-starvation fallbacks so a reader can never starve because an issuer forgot to mark a pick.
 *
 * Deliberately a pure function over plain data (no store, no clock of its own — `now` is passed in)
 * so every branch is deterministic and testable.
 */
import type {Issue, Pace, Prominence, Publication, Subscription} from './types';
import {cadenceNoMoreFrequentThanPace, pacePeriod, pacePeriodSeconds} from './cadence';

/** The stand shows at most this many slots; the rest queue in arrival order (BACKEND.md §4). */
export const MAX_STAND = 5;

export interface StandSlot {
  publication: Publication;
  issue: Issue;
}

export interface StandInput {
  /** All publications under consideration (only subscribed ones get a slot). */
  publications: Publication[];
  /** Per-publication subscription/pace, keyed by issuer pubkey. */
  subscriptions: Record<string, Subscription | undefined>;
  /** All known issues (any issuer). */
  issues: Issue[];
  /** Filed (read) issue ids — excluded from candidacy. */
  read: Iterable<string>;
  /** Device clock, unix seconds — passed in for determinism (§9 time-aware, no ambient Date). */
  now: number;
  /**
   * Verified prominence amendments overriding an issue's inline marker, keyed by issue id. Callers
   * MUST verify signatures before honoring (BACKEND.md §7.4); this function trusts what it's given.
   */
  amendments?: Record<string, Prominence | undefined>;
  /**
   * Optional predicate: only issues for which this returns true are candidates. Used to keep the
   * stand consistent with what can actually be prepared — e.g. under "fetch over onion only" a
   * clearnet issue is not selectable, so it never holds a slot it can never fill (audit S1).
   */
  selectable?: (issue: Issue) => boolean;
}

/**
 * Newest issue by a TOTAL order: highest `publishedAt`, ties broken by lowest `id` (lexicographic).
 * The tie-break makes selection deterministic when two issues share a timestamp (closes the
 * equal-`created_at` ambiguity — §6). Returns null for an empty list.
 */
export function newestIssue(list: Issue[]): Issue | null {
  let best: Issue | null = null;
  for (const c of list) {
    if (
      best === null ||
      c.publishedAt > best.publishedAt ||
      (c.publishedAt === best.publishedAt && c.id < best.id)
    ) {
      best = c;
    }
  }
  return best;
}

/** Effective prominence: a verified amendment wins over the issue's inline marker. */
function effectiveProminence(issue: Issue, amendments?: Record<string, Prominence | undefined>): Prominence | undefined {
  return amendments?.[issue.id] ?? issue.prominence;
}

/**
 * Pick the single stand candidate for one publication from its unfiled issues, per the reader's
 * pace, with the two anti-starvation fallbacks. Returns null when the publication has no slot.
 */
export function pickSlot(
  publication: Publication,
  candidates: Issue[],
  pace: Pace,
  now: number,
  amendments?: Record<string, Prominence | undefined>,
): Issue | null {
  if (candidates.length === 0) {
    return null;
  }
  if (pace === 'latest') {
    return newestIssue(candidates);
  }

  // Paced (weekly | monthly): prefer the newest candidate the issuer marked for this period.
  const period = pacePeriod(pace);
  const qualifying = candidates.filter(c => effectiveProminence(c, amendments)?.period === period);
  if (qualifying.length > 0) {
    return newestIssue(qualifying);
  }

  // Fallback 1 — cadence: the issuer publishes no more frequently than the reader's pace, so the
  // cap is moot; deliver newest-unread (weekly-pace covers weekly/monthly/seasonal/irregular;
  // monthly-pace covers monthly/seasonal/irregular).
  if (cadenceNoMoreFrequentThanPace(publication.cadence, pace)) {
    return newestIssue(candidates);
  }

  // Fallback 2 — time: at least one unread candidate has aged past a full pace period with no marker;
  // deliver newest rather than let the reader starve on a forgetful issuer (BACKEND.md §4 note).
  // Keyed off the OLDEST unread candidate, NOT the newest: this branch is only reachable for a
  // publisher MORE frequent than the pace (monthly pace + weekly cadence), whose newest issue is
  // always fresh — so a newest-based test could never fire and the reader would starve (audit S2).
  // Trades exact once-per-period cap adherence for the never-starve guarantee; a precise cap would
  // need a persisted last-delivery timestamp threaded through StandInput.
  let oldest = candidates[0]!;
  for (const c of candidates) {
    if (c.publishedAt < oldest.publishedAt || (c.publishedAt === oldest.publishedAt && c.id < oldest.id)) {
      oldest = c;
    }
  }
  if (now - oldest.publishedAt >= pacePeriodSeconds(pace)) {
    return newestIssue(candidates);
  }

  return null;
}

/**
 * Select the stand: one slot per subscribed publication, sorted newest-first (publishedAt desc,
 * id asc), capped at MAX_STAND. Publications beyond the cap "queue" — they are simply not returned;
 * `selectStandFull` exposes the full ordered set if a caller needs the overflow.
 */
export function selectStandFull(input: StandInput): StandSlot[] {
  const read = new Set(input.read);
  const slots: StandSlot[] = [];

  for (const publication of input.publications) {
    const sub = input.subscriptions[publication.pubkey];
    if (!sub?.subscribed) {
      continue;
    }
    const candidates = input.issues.filter(
      i => i.issuer === publication.pubkey && !read.has(i.id) && (input.selectable?.(i) ?? true),
    );
    const issue = pickSlot(publication, candidates, sub.pace ?? 'latest', input.now, input.amendments);
    if (issue) {
      slots.push({publication, issue});
    }
  }

  slots.sort((a, b) =>
    b.issue.publishedAt - a.issue.publishedAt || (a.issue.id < b.issue.id ? -1 : a.issue.id > b.issue.id ? 1 : 0),
  );
  return slots;
}

/** The stand as shown: the newest MAX_STAND slots. */
export function selectStand(input: StandInput): StandSlot[] {
  return selectStandFull(input).slice(0, MAX_STAND);
}
