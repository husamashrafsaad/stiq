/**
 * Post drafts — autosave / resume / delete (Phase 2).
 *
 * Drafts are stored as JSON in SecureStorage under a single key. This keeps
 * them encrypted at rest without requiring the SQLite native driver in tests.
 * The DraftStore is intentionally kept simple: at most a few dozen drafts.
 */
import type {SecureStorage} from '../keys/keystore';
import {LEGACY_DRAFTS, draftsKey} from '../app/workspaceKeys';

/**
 * Where a draft belongs (No.7). A draft is either for the main feed, or for composing into a
 * specific channel/group/broadcast/DM. Old drafts (saved before this field existed) have no
 * `location` and are treated as feed drafts.
 */
export type DraftLocation =
  | {kind: 'feed'}
  | {
      kind: 'channel';
      /** The channel/group/peer id the draft composes into. */
      channelId: string;
      channelType: 'public' | 'private' | 'broadcast' | 'dm';
      /** Display name for the drafts list (e.g. "#general", a group title, or a peer handle). */
      channelName: string;
    };

export interface Draft {
  id: string;
  title: string;
  content: string;
  tags: string[];
  savedAt: number;
  /** Where this draft belongs. Absent ⇒ feed (back-compat). */
  location?: DraftLocation;
  /**
   * Post-type label (NIP-32 id) chosen in the editor, if any. Articles need one to publish, so the
   * Drafts status chip reads it to show "Add a label to publish". Absent on older drafts / notes.
   */
  label?: string | null;
  /** Content-warning reason, when the author enabled CW. Absent ⇒ no content warning. */
  contentWarning?: string;
}

/** A short, human label for a draft's location, shown in the unified drafts list. */
export function draftLocationLabel(location?: DraftLocation): string {
  if (!location || location.kind === 'feed') return 'Feed';
  const kindLabel =
    location.channelType === 'public'
      ? 'public channel'
      : location.channelType === 'private'
        ? 'private group'
        : location.channelType === 'broadcast'
          ? 'broadcast'
          : 'DM';
  return `${location.channelName} · ${kindLabel}`;
}

/** Build the stable, per-location draft id used for the in-progress autosave slot (No.7). */
export function inProgressDraftId(location?: DraftLocation): string {
  if (!location || location.kind === 'feed') return 'inprogress:feed';
  return `inprogress:${location.channelType}:${location.channelId}`;
}

/** Structural draft API so callers (and the lazy App.tsx wrapper) don't depend on the class. */
export interface DraftStoreApi {
  all(): Promise<Draft[]>;
  save(draft: Draft): Promise<void>;
  delete(id: string): Promise<void>;
}

export class DraftStore implements DraftStoreApi {
  /** Storage key — per identity slot (an unsent draft belongs to the identity that wrote it). */
  private key: string;

  constructor(private readonly storage: SecureStorage | null, slotId?: string) {
    this.key = slotId ? draftsKey(slotId) : LEGACY_DRAFTS;
  }

  /** Re-point at a different identity slot (community switch). Drafts are read on demand, so this
   *  only swaps the key — no in-memory state to clear. */
  reload(slotId?: string): void {
    this.key = slotId ? draftsKey(slotId) : LEGACY_DRAFTS;
  }

  async all(): Promise<Draft[]> {
    if (!this.storage) return [];
    try {
      const raw = await this.storage.getItem(this.key);
      if (!raw) return [];
      return JSON.parse(raw) as Draft[];
    } catch {
      return [];
    }
  }

  async save(draft: Draft): Promise<void> {
    if (!this.storage) return;
    const drafts = await this.all();
    const idx = drafts.findIndex(d => d.id === draft.id);
    if (idx >= 0) {
      drafts[idx] = draft;
    } else {
      drafts.push(draft);
    }
    await this.storage.setItem(this.key, JSON.stringify(drafts));
  }

  async delete(id: string): Promise<void> {
    if (!this.storage) return;
    const drafts = await this.all();
    const filtered = drafts.filter(d => d.id !== id);
    await this.storage.setItem(this.key, JSON.stringify(filtered));
  }
}

/** Generate a short unique draft id (timestamp + 4 random chars). */
export function newDraftId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}
