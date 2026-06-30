/** Shared identity/text formatting for the channel message primitives. */
import {nip19} from 'nostr-tools';

/** A user's npub (gradient seed) from their hex pubkey; falls back to the hex on failure. */
export function npubFor(pubkey: string): string {
  try {
    return nip19.npubEncode(pubkey);
  } catch {
    return pubkey;
  }
}

/** Compact "npub1abc…xyz" (mockup form: npub1 + 3 + … + 3) for inline display beside a name. */
export function shortNpub(npub: string, lead = 8, tail = 3): string {
  return `${npub.slice(0, lead)}…${npub.slice(-tail)}`;
}

/** Relative time, long form ("just now" / "5m ago" / "3h ago" / "2d ago"). */
export function relativeTime(ts: number): string {
  const diff = Math.floor(Date.now() / 1000) - ts;
  if (diff < 60) return 'just now';
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}

/** Relative time, short form ("now" / "5m" / "3h" / "2d") used in dense comment headers. */
export function relTimeShort(ts: number): string {
  const diff = Math.floor(Date.now() / 1000) - ts;
  if (diff < 60) return 'now';
  if (diff < 3600) return `${Math.floor(diff / 60)}m`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h`;
  return `${Math.floor(diff / 86400)}d`;
}
