/**
 * Saved embeds — the "save to embed later" bookmark store behind the composer's embed picker.
 *
 * A user saves a post/comment from the ⋯ menu; later, the composer's embed button lists the saved
 * references and tapping one inserts a `nostr:nevent…` link into the draft, which renders as a
 * REFERENCED card (via NostrLinkPreview) in the published message.
 *
 * Stored locally (AsyncStorage) — these bookmarks are private to the device and never published, in
 * keeping with Stiq's metadata-minimal posture (distinct from the public NIP-51 kind-10003 list).
 * Mirrored in memory after first load so the picker can read synchronously while rendering.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as nip19 from 'nostr-tools/nip19';
import {referencedLabel} from './components/primitives/format';

const KEY = 'stiq.savedEmbeds';
const MAX = 50; // newest-first cap so the picker stays small

export interface SavedEmbed {
  /** Referenced event id. */
  id: string;
  /** Referenced author's hex pubkey (for the nevent author hint + display). */
  pubkey: string;
  /** Referenced event kind, when known (drives the REFERENCED POST/QUESTION/COMMENT label). */
  kind?: number;
  /** Unix-seconds the user saved it (newest first in the picker). */
  savedAt: number;
}

let _loaded = false;
let _list: SavedEmbed[] = [];

async function persist(): Promise<void> {
  await AsyncStorage.setItem(KEY, JSON.stringify(_list));
}

/** Load saved embeds into memory once. Safe to await repeatedly. */
export async function ensureSavedEmbedsLoaded(): Promise<void> {
  if (_loaded) return;
  _loaded = true;
  try {
    const raw = await AsyncStorage.getItem(KEY);
    if (raw) _list = (JSON.parse(raw) as SavedEmbed[]).filter(e => e && e.id);
  } catch { /* fresh state is fine */ }
}

/** Current saved embeds, newest first. Synchronous — call after load. */
export function listSavedEmbeds(): SavedEmbed[] {
  return _list;
}

export function isEmbedSaved(id: string): boolean {
  return _list.some(e => e.id === id);
}

/**
 * Guarantee the `nostr:` scheme prefix on an already bech32-encoded identifier (nevent/naddr/note/
 * npub/…). Idempotent — a caller that already prefixed it (e.g. a feed item's pre-computed
 * identifier) gets the same string back, so this is safe to apply defensively at every call site.
 */
export function withNostrScheme(identifier: string): string {
  return identifier.startsWith('nostr:') ? identifier : `nostr:${identifier}`;
}

/**
 * The canonical `nostr:nevent…` link for an event (id + author hint) — the ONE formatting path
 * every "copy link"/"embed" action routes through, so a shared post reads identically regardless of
 * which card, bubble, or menu produced it. Falls back to a bare `nostr:<id>` if nevent encoding
 * throws (a valid event id practically never does).
 */
export function nostrLinkForEvent(item: {id: string; author: string}): string {
  try { return withNostrScheme(nip19.neventEncode({id: item.id, author: item.author})); }
  catch { return withNostrScheme(item.id); }
}

/**
 * The canonical `nostr:note…` link for a bare event reference (no author hint available) — used
 * where only an id is known (e.g. a comment's copy-link).
 */
export function nostrLinkForNote(id: string): string {
  try { return withNostrScheme(nip19.noteEncode(id)); }
  catch { return withNostrScheme(id); }
}

/**
 * The `nostr:nevent…` URI for a saved reference — appended to a draft, it renders as a REFERENCED
 * card (via NostrLinkPreview). Falls back to a bare `nostr:<id>` if nevent encoding throws. Shared by
 * every composer surface so "embed a post" behaves identically in channels, groups, DMs, and comments.
 */
export function savedEmbedUri(item: Pick<SavedEmbed, 'id' | 'pubkey'>): string {
  return nostrLinkForEvent({id: item.id, author: item.pubkey});
}

/** Uppercase row label for a saved reference (REFERENCED COMMENT for kind-1111, else REFERENCED POST). */
export function savedEmbedLabel(item: Pick<SavedEmbed, 'kind'>): string {
  return referencedLabel(item.kind);
}

/** Save a reference (no-op if already saved). Returns true if it was newly added. */
export async function saveEmbed(item: Omit<SavedEmbed, 'savedAt'>, savedAt: number): Promise<boolean> {
  await ensureSavedEmbedsLoaded();
  if (_list.some(e => e.id === item.id)) return false;
  const prev = _list;
  _list = [{...item, savedAt}, ...prev].slice(0, MAX);
  try {
    await persist();
  } catch (err) {
    // Revert so the caller's in-memory view (and any re-read of listSavedEmbeds()) matches what's
    // actually on disk, then rethrow so a failed write isn't silently treated as "saved".
    _list = prev;
    throw err;
  }
  return true;
}

/** Remove a saved reference by id. */
export async function removeEmbed(id: string): Promise<void> {
  await ensureSavedEmbedsLoaded();
  const prev = _list;
  const next = prev.filter(e => e.id !== id);
  if (next.length === prev.length) return;
  _list = next;
  try {
    await persist();
  } catch (err) {
    _list = prev;
    throw err;
  }
}
