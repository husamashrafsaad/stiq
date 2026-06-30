/**
 * Channel / group invite links (PLAN.md Phase 4 + #8 E2E key delivery).
 *
 * Generates a deep-link URL that recipients can tap to open the space in the app. The host app
 * handles `stiq://channel/<id>` on startup.
 *
 * For a PRIVATE space, the shared E2E key travels in the URL FRAGMENT (`#k=…&e=…`). A fragment is
 * NEVER sent to a server by any conformant HTTP client, so the key (the membership credential)
 * stays client-side: the relay/onion never sees it. The joiner parses the fragment and stores the
 * key in their keystore so they can immediately decrypt the space's messages.
 */
import {encodeKeyFragment, parseKeyFragment, type SpaceKey} from './groupCrypto';

export interface ParsedInvite {
  /** The space id (NIP-29 group id or NIP-53 channel coordinate). */
  spaceId: string;
  /** The shared E2E key, present only for a private space whose invite carried a key fragment. */
  key?: Uint8Array;
  /** The key's epoch (only meaningful when `key` is present). */
  epoch?: number;
}

/**
 * Build a shareable invite link for a space. When `enc` is supplied (a private space), the key +
 * epoch are appended as a URL fragment so the recipient can decrypt — the fragment never reaches
 * a server. Public spaces produce the original `stiq://channel/<id>` link unchanged.
 */
export function buildInviteLink(spaceId: string, enc?: SpaceKey): string {
  const base = `stiq://channel/${encodeURIComponent(spaceId)}`;
  return enc ? `${base}#${encodeKeyFragment(enc.key, enc.epoch)}` : base;
}

/**
 * Parse an invite link into its space id and (if a private-space fragment is present) the E2E key
 * + epoch. Robust to malformed input: a missing/garbled fragment simply yields no key (the link
 * still opens the space, just without decryption material). Returns null only when there is no
 * recognisable space id at all.
 */
export function parseInviteLink(url: string): ParsedInvite | null {
  if (typeof url !== 'string') return null;
  // Split off the fragment ourselves: RN's URL doesn't always expose `.hash`, and we must not let
  // a server ever receive it. Everything after the FIRST '#' is the fragment.
  const hashIdx = url.indexOf('#');
  const beforeHash = hashIdx >= 0 ? url.slice(0, hashIdx) : url;
  const fragment = hashIdx >= 0 ? url.slice(hashIdx + 1) : '';

  // Expect `stiq://channel/<encoded-id>` (optionally with a trailing slash/query we ignore).
  const m = /^stiq:\/\/channel\/([^/?#]+)/i.exec(beforeHash.trim());
  if (!m || !m[1]) return null;
  let spaceId: string;
  try {
    spaceId = decodeURIComponent(m[1]);
  } catch {
    spaceId = m[1];
  }
  if (!spaceId) return null;

  const parsedKey = fragment ? parseKeyFragment(fragment) : null;
  return parsedKey ? {spaceId, key: parsedKey.key, epoch: parsedKey.epoch} : {spaceId};
}
