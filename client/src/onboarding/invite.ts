/**
 * Invite payload — the contents of the onboarding QR (PLAN.md §3.3, Step 6).
 *
 * Wire format (single QR-friendly line, no base64 so it stays cross-platform):
 *   stiq:invite:1;<nsec>;<relay-onion-ws-url>
 *
 * `;` is a safe delimiter: a bech32 nsec and a ws onion URL never contain it.
 */
export const INVITE_PREFIX = 'stiq:invite:';
export const INVITE_VERSION = '1';

export interface Invite {
  version: typeof INVITE_VERSION;
  /** bech32 private key, e.g. nsec1… */
  nsec: string;
  /** ws://<onion> relay URL */
  relay: string;
}

export type ParseResult =
  | {ok: true; invite: Invite}
  | {ok: false; error: string};

export function encodeInvite(invite: {nsec: string; relay: string}): string {
  return `${INVITE_PREFIX}${INVITE_VERSION};${invite.nsec};${invite.relay}`;
}

/**
 * Parse the QR text into an invite. Structural validation only (prefix, version, presence
 * of fields). Cryptographic + onion validation happens in session.importInvite so the
 * errors there can be specific.
 */
export function parseInvite(text: string): ParseResult {
  const trimmed = text.trim();
  if (!trimmed.startsWith(INVITE_PREFIX)) {
    return {ok: false, error: 'not a stiq invite'};
  }
  const body = trimmed.slice(INVITE_PREFIX.length);
  const sep = body.indexOf(';');
  if (sep === -1) {
    return {ok: false, error: 'malformed invite'};
  }
  const version = body.slice(0, sep);
  if (version !== INVITE_VERSION) {
    return {ok: false, error: `unsupported invite version: ${version}`};
  }
  const rest = body.slice(sep + 1);
  const nextSep = rest.indexOf(';');
  if (nextSep === -1) {
    return {ok: false, error: 'malformed invite: missing relay'};
  }
  const nsec = rest.slice(0, nextSep);
  const relay = rest.slice(nextSep + 1);
  if (!nsec || !relay) {
    return {ok: false, error: 'malformed invite: empty field'};
  }
  return {ok: true, invite: {version: INVITE_VERSION, nsec, relay}};
}
