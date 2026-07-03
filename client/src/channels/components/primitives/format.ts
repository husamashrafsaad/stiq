/** Shared identity/text formatting for the channel message primitives. */
import {relTime} from '../../../ui/relTime';
import {safeNpubEncode, shortenNpub} from '../../../util/npub';

/** A user's npub (gradient seed) from their hex pubkey; falls back to the hex on failure. */
export function npubFor(pubkey: string): string {
  return safeNpubEncode(pubkey);
}

/** Compact "npub1abc…xyz" (mockup form: npub1 + 3 + … + 3) for inline display beside a name. */
export function shortNpub(npub: string, lead = 8, tail = 3): string {
  return shortenNpub(npub, {lead, tail});
}

/** Relative time, long form ("just now" / "5m ago" / "3h ago" / "2d ago"). */
export function relativeTime(ts: number): string {
  return relTime(ts, 'ago');
}

/** Relative time, short form ("now" / "5m" / "3h" / "2d") used in dense comment headers. */
export function relTimeShort(ts: number): string {
  return relTime(ts, 'short-days');
}
