/**
 * CredentialVault — an in-app password manager for third-party site logins (PLAN.md §3.2,
 * link-handling). Entries are stored as a single JSON blob in the hardware-backed SecureStorage
 * (`StiqKeystore`: Android Keystore AES-256-GCM, StrongBox-backed when available; iOS Keychain +
 * Secure Enclave), so they are encrypted at rest with a non-exportable hardware key. NOTE: the
 * master key is bound to the hardware but NOT to per-operation user-authentication (see
 * StiqKeystoreModule / finding #7) — the read gate is the app-level [[vaultSession]] biometric/PIN
 * window, not the keystore key itself.
 *
 * The vault holds users' *other* passwords, so it raises the stakes of device compromise — which is
 * why a [[vaultSession]] gates access behind biometric/PIN and a time-boxed window, and why the
 * duress wipe clears it ([[stiq-safe-links-architecture]]). This module is just the storage; the
 * session decides *when* it may be read.
 */
import type {SecureStorage} from '../keys/keystore';

const VAULT_KEY = 'stiq.secrets.vault';

/** A saved login. Passwords live only inside the encrypted blob, never in metadata. */
export interface VaultEntry {
  /** Registrable-ish host the login belongs to (lower-cased, no leading `www.`). */
  host: string;
  username: string;
  password: string;
  /** Epoch ms the entry was created/updated. Passed in (no Date.now in pure modules/tests). */
  savedAt: number;
}

/** Listing metadata — everything except the secret. */
export type VaultMeta = Omit<VaultEntry, 'password'>;

/** Normalize a host for storage/matching: lower-case, strip a leading `www.`. */
export function normalizeHost(host: string): string {
  return host.trim().toLowerCase().replace(/^www\./, '');
}

/**
 * Whether a saved entry should autofill on the page host. Conservative: the page must BE the saved
 * host or a sub-domain of it (`instagram.com` fills on `www.`/`m.instagram.com`, never on
 * `evil-instagram.com`, and a sub-domain entry never leaks up to the apex).
 *
 * A saved bare TLD / single label (e.g. `com`) is rejected for sub-domain matching (security finding
 * #56) so one entry can't autofill across every `*.com` site. This is a PSL-free heuristic — a saved
 * multi-label public suffix (`co.uk`) is still treated as registrable; the complete fix needs a
 * public-suffix list and deriving the save host from the RN-verified navHost (SafeWebView).
 */
export function hostMatches(pageHost: string, savedHost: string): boolean {
  const p = normalizeHost(pageHost);
  const s = normalizeHost(savedHost);
  if (!p || !s) return false;
  if (p === s) return true;
  return s.includes('.') && p.endsWith(`.${s}`);
}

export class CredentialVault {
  constructor(private readonly storage: SecureStorage) {}

  private async readAll(): Promise<VaultEntry[]> {
    const json = await this.storage.getItem(VAULT_KEY);
    if (!json) return [];
    try {
      const parsed = JSON.parse(json) as unknown;
      if (!Array.isArray(parsed)) return [];
      return parsed.filter(
        (e): e is VaultEntry =>
          !!e &&
          typeof (e as VaultEntry).host === 'string' &&
          typeof (e as VaultEntry).username === 'string' &&
          typeof (e as VaultEntry).password === 'string',
      );
    } catch {
      return [];
    }
  }

  private async writeAll(entries: VaultEntry[]): Promise<void> {
    await this.storage.setItem(VAULT_KEY, JSON.stringify(entries));
  }

  /** All saved logins, without passwords, newest first. Triggers a gated secure-store read. */
  async list(): Promise<VaultMeta[]> {
    const all = await this.readAll();
    return all
      .map(({host, username, savedAt}) => ({host, username, savedAt}))
      .sort((a, b) => b.savedAt - a.savedAt);
  }

  /** Read the decrypted entries (for the session's in-memory cache). */
  async entries(): Promise<VaultEntry[]> {
    return this.readAll();
  }

  /** The best credential to offer on a page host, or null. Prefers an exact host match. */
  async match(pageHost: string): Promise<VaultEntry | null> {
    const all = await this.readAll();
    const candidates = all.filter(e => hostMatches(pageHost, e.host));
    if (candidates.length === 0) return null;
    const exact = candidates.find(e => normalizeHost(e.host) === normalizeHost(pageHost));
    return exact ?? candidates.sort((a, b) => b.savedAt - a.savedAt)[0]!;
  }

  /** Add or update a login (keyed by host + username). */
  async upsert(entry: VaultEntry): Promise<void> {
    const host = normalizeHost(entry.host);
    const all = await this.readAll();
    const next = all.filter(e => !(normalizeHost(e.host) === host && e.username === entry.username));
    next.push({...entry, host});
    await this.writeAll(next);
  }

  /** Remove a specific login. */
  async remove(host: string, username: string): Promise<void> {
    const h = normalizeHost(host);
    const all = await this.readAll();
    await this.writeAll(all.filter(e => !(normalizeHost(e.host) === h && e.username === username)));
  }

  /** Wipe the entire vault (used by the duress wipe). */
  async clear(): Promise<void> {
    await this.storage.removeItem(VAULT_KEY);
  }
}
