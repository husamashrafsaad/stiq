/**
 * Cadence / pace frequency ordering (NEWSSTAND_ARCHITECTURE.md §6, BACKEND.md §3–4).
 *
 * Publishing cadence, coarsest-last: weekly < monthly < seasonal < irregular (weekly is the most
 * frequent). A reader's `pace` is a receiving CAP; the stand-selection fallback fires when a
 * publication's declared cadence is "no more frequent than" the reader's pace — i.e. the issuer
 * publishes rarely enough that pace-capping would only starve the reader, so deliver newest-unread.
 */
import type {Cadence, Pace} from './types';

/** Lower = more frequent. Used only for the "no more frequent than" comparison. */
const CADENCE_RANK: Record<Cadence, number> = {
  weekly: 0,
  monthly: 1,
  seasonal: 2,
  irregular: 3,
};

/** Pace as a frequency rank aligned to CADENCE_RANK. 'latest' has no cap (handled separately). */
const PACE_RANK: Record<Exclude<Pace, 'latest'>, number> = {
  weekly: 0,
  monthly: 1,
};

/**
 * True when `cadence` is no more frequent than `pace` — i.e. the issuer publishes at pace's rate or
 * slower, so the pace cap is moot and the reader should receive newest-unread (anti-starvation
 * fallback #1). Never called for pace === 'latest' (that path is uncapped upstream).
 */
export function cadenceNoMoreFrequentThanPace(cadence: Cadence, pace: Exclude<Pace, 'latest'>): boolean {
  return CADENCE_RANK[cadence] >= PACE_RANK[pace];
}

/** The prominence period a given pace looks for. */
export function pacePeriod(pace: 'weekly' | 'monthly'): 'week' | 'month' {
  return pace === 'weekly' ? 'week' : 'month';
}

/** One pace period in SECONDS (device clock is unix-seconds), for the time-fallback (§6). */
export function pacePeriodSeconds(pace: 'weekly' | 'monthly'): number {
  return pace === 'weekly' ? 7 * 86400 : 30 * 86400;
}
