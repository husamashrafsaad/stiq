import {nip19} from 'nostr-tools';

/**
 * Encode a hex pubkey as an `npub…`, falling back to the raw input when the hex is
 * malformed. Shared by the feed/channels/log views (previously copy-pasted as
 * `npubFor`/`safeNpub` in five places).
 */
export function safeNpubEncode(pubkey: string): string {
  try {
    return nip19.npubEncode(pubkey);
  } catch {
    return pubkey;
  }
}
