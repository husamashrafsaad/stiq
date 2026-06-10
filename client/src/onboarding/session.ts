/**
 * Session — the in-memory identity created by accepting an invite (PLAN.md Step 6).
 *
 * SECURITY: at this stage the secret key lives in memory only. Step 7 moves it into the
 * hardware-backed keystore (Android Keystore / iOS Secure Enclave) and the session keeps
 * only a handle. The duress flow (Step 11) clears it.
 */
import {getPublicKey} from 'nostr-tools/pure';
import {nip19} from 'nostr-tools';
import {isOnionWsUrl} from '../util/onion';
import {parseInvite} from './invite';

export interface Session {
  /** 32-byte secret key (in memory only until Step 7). */
  secretKey: Uint8Array;
  /** hex public key */
  pubkey: string;
  /** bech32 public key, npub1… */
  npub: string;
  /** ws://<onion> relay this identity is bound to */
  relayUrl: string;
}

export type ImportResult =
  | {ok: true; session: Session}
  | {ok: false; error: string};

/** Validate an invite end-to-end and build a session. Never throws. */
export function importInvite(text: string): ImportResult {
  const parsed = parseInvite(text);
  if (!parsed.ok) {
    return {ok: false, error: parsed.error};
  }
  const {nsec, relay} = parsed.invite;

  // The relay MUST be an onion address — never accept a clearnet relay (PLAN.md §3.2).
  if (!isOnionWsUrl(relay)) {
    return {ok: false, error: 'invite relay is not an onion address'};
  }

  let secretKey: Uint8Array;
  try {
    const decoded = nip19.decode(nsec);
    if (decoded.type !== 'nsec') {
      return {ok: false, error: 'invite key is not an nsec'};
    }
    secretKey = decoded.data;
  } catch {
    return {ok: false, error: 'invalid nsec'};
  }

  const pubkey = getPublicKey(secretKey);
  return {
    ok: true,
    session: {
      secretKey,
      pubkey,
      npub: nip19.npubEncode(pubkey),
      relayUrl: relay,
    },
  };
}

/**
 * Holds the active session in memory. The "Scan Invite" flow calls acceptInvite; the rest
 * of the app reads current(). clear() is the hook the duress wipe (Step 11) uses.
 */
export class SessionManager {
  private session: Session | null = null;

  current(): Session | null {
    return this.session;
  }

  isOnboarded(): boolean {
    return this.session !== null;
  }

  acceptInvite(text: string): ImportResult {
    const result = importInvite(text);
    if (result.ok) {
      this.session = result.session;
    }
    return result;
  }

  clear(): void {
    if (this.session) {
      // Best-effort scrub of the in-memory key material.
      this.session.secretKey.fill(0);
    }
    this.session = null;
  }
}
