/**
 * Display names — relay-blind, locally-rendered nicknames.
 *
 * A display name is NEVER published to the relay (no kind-0 metadata). Instead:
 *  - your own chosen name lives in encrypted secure storage on your device;
 *  - it rides along *inside* the encrypted NIP-17 DMs you send (the relay only ever sees an
 *    opaque gift wrap), as a control header on the rumor text;
 *  - recipients strip that header, learn `npub → name`, and render it locally for your posts
 *    and messages. Until learned, others just see your npub.
 *
 * This keeps the name invisible to the relay/organizer while still letting people you talk to
 * see what you call yourself.
 */
import type {SecureStorage} from '../keys/keystore';

const MY_NAME_KEY = 'stiq.displayName.self';
const BOOK_KEY = 'stiq.displayName.book';

/** Max name length, to keep the DM header small and avoid abuse. */
export const MAX_DISPLAY_NAME = 40;

// A DM rumor may begin with a control-delimited header: SOH 'n' <name> SOH. The U+0001 (SOH)
// control char never appears in normal typed text, so this won't collide with real messages.
const SOH = String.fromCharCode(1);
const HEADER_RE = new RegExp(`^${SOH}n([^${SOH}\\n]{0,${MAX_DISPLAY_NAME}})${SOH}`);

/** Strip control characters and clamp length so a name can't break the header framing. */
export function sanitizeName(name: string): string {
  let out = '';
  for (const ch of name) {
    if (ch.charCodeAt(0) >= 32) out += ch;
  }
  return out.trim().slice(0, MAX_DISPLAY_NAME);
}

/** Prefix an outgoing DM body with the sender's display-name header (no-op if name is empty). */
export function encodeNameHeader(text: string, myName: string): string {
  const clean = sanitizeName(myName);
  return clean ? `${SOH}n${clean}${SOH}${text}` : text;
}

/** Split a received DM body into the sender's claimed name (if any) and the visible text. */
export function decodeNameHeader(body: string): {name?: string; text: string} {
  const m = HEADER_RE.exec(body);
  if (!m) return {text: body};
  return {name: sanitizeName(m[1] ?? ''), text: body.slice(m[0].length)};
}

/** Persistent display-name store: your own name + a learned npub→name book. */
export class DisplayNameStore {
  private book = new Map<string, string>();
  private myName = '';

  constructor(private readonly storage: SecureStorage | null) {}

  async load(): Promise<void> {
    if (!this.storage) return;
    try {
      this.myName = (await this.storage.getItem(MY_NAME_KEY)) ?? '';
      const raw = await this.storage.getItem(BOOK_KEY);
      if (raw) {
        const obj = JSON.parse(raw) as Record<string, string>;
        this.book = new Map(Object.entries(obj));
      }
    } catch {
      // start empty on corrupt/absent storage
    }
  }

  getMyName(): string {
    return this.myName;
  }

  async setMyName(name: string): Promise<void> {
    this.myName = sanitizeName(name);
    await this.storage?.setItem(MY_NAME_KEY, this.myName);
  }

  /** Name learned for a peer (hex pubkey), or undefined. */
  nameFor(pubkey: string): string | undefined {
    return this.book.get(pubkey) || undefined;
  }

  /** Record a peer's claimed display name (from a decrypted DM). */
  async learn(pubkey: string, name: string): Promise<void> {
    const clean = sanitizeName(name);
    if (!clean) return;
    if (this.book.get(pubkey) === clean) return;
    this.book.set(pubkey, clean);
    await this.persistBook();
  }

  private async persistBook(): Promise<void> {
    await this.storage?.setItem(BOOK_KEY, JSON.stringify(Object.fromEntries(this.book)));
  }
}
