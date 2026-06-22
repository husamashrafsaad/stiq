/**
 * Post drafts — autosave / resume / delete (Phase 2).
 *
 * Drafts are stored as JSON in SecureStorage under a single key. This keeps
 * them encrypted at rest without requiring the SQLite native driver in tests.
 * The DraftStore is intentionally kept simple: at most a few dozen drafts.
 */
import type {SecureStorage} from '../keys/keystore';

export interface Draft {
  id: string;
  title: string;
  content: string;
  tags: string[];
  savedAt: number;
}

const STORAGE_KEY = 'stiq:drafts';

/** Structural draft API so callers (and the lazy App.tsx wrapper) don't depend on the class. */
export interface DraftStoreApi {
  all(): Promise<Draft[]>;
  save(draft: Draft): Promise<void>;
  delete(id: string): Promise<void>;
}

export class DraftStore implements DraftStoreApi {
  constructor(private readonly storage: SecureStorage | null) {}

  async all(): Promise<Draft[]> {
    if (!this.storage) return [];
    try {
      const raw = await this.storage.getItem(STORAGE_KEY);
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
    await this.storage.setItem(STORAGE_KEY, JSON.stringify(drafts));
  }

  async delete(id: string): Promise<void> {
    if (!this.storage) return;
    const drafts = await this.all();
    const filtered = drafts.filter(d => d.id !== id);
    await this.storage.setItem(STORAGE_KEY, JSON.stringify(filtered));
  }
}

/** Generate a short unique draft id (timestamp + 4 random chars). */
export function newDraftId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}
