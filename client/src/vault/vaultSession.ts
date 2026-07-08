/**
 * VaultSession — the time-boxed unlock gate in front of the [[credentialVault]].
 *
 * Unlock is biometric-first with a PIN fallback (the user's choice). Once unlocked, the decrypted
 * entries are cached in memory for a fixed window (default 3h) so autofill doesn't re-prompt on
 * every page; when the window expires the cache is cleared, the session re-locks, and `onLock`
 * fires (the WebView layer wipes its cookies so the next session starts fresh).
 *
 * DURESS CONTRACT (security finding #51): a duress PIN entered HERE opens a decoy only — the session
 * reports unlocked but the cache is empty, so the real logins never surface. It does NOT run the
 * app-wide `performDuressWipe`; only the app-lock LockScreen → LockController path wipes. This decoy-
 * only behaviour is intentional (a Passwords-screen PIN entry must not silently destroy the device),
 * but it diverges from the app-lock semantics, so any user-facing copy claiming the vault "is wiped
 * by the duress PIN" (PasswordsScreen / SafeWebView, out of this module) must be aligned to say the
 * duress PIN shows an empty decoy here.
 *
 * Pure/injectable: the clock, biometric prompt and PIN verifier are all passed in, so the whole
 * state machine is unit-testable without native modules or wall-clock time.
 */
import {hostMatches, normalizeHost} from './credentialVault';
import type {CredentialVault, VaultEntry, VaultMeta} from './credentialVault';

/** 3 hours — the default session cap the user picked. */
export const DEFAULT_SESSION_MS = 3 * 60 * 60 * 1000;

export type BiometricResult = 'ok' | 'failed' | 'unavailable';
export type PinResult = 'standard' | 'duress' | 'invalid';

/** Outcome of an unlock attempt. `unlocked-empty` is the duress decoy. */
export type UnlockResult = 'unlocked' | 'unlocked-empty' | 'rejected' | 'unavailable';

export interface VaultSessionDeps {
  vault: Pick<CredentialVault, 'entries' | 'match'>;
  /** App PIN verifier (lock/pin.ts PinVault.verify). */
  pins: {verify(pin: string): Promise<PinResult>};
  /** Native biometric prompt (BIOMETRIC_STRONG | DEVICE_CREDENTIAL). Optional → PIN-only. */
  biometric?: (reason: string) => Promise<BiometricResult>;
  /** Injected clock (epoch ms). */
  now: () => number;
  /** Session window length; defaults to 3h. */
  ttlMs?: number;
  /** Fired whenever the session locks (expiry, manual, or app lock) — clears WebView cookies. */
  onLock?: () => void;
  /** Schedule the auto-lock side-effect; defaults to setTimeout. Injected for tests. */
  schedule?: (fn: () => void, ms: number) => {cancel: () => void};
}

function defaultSchedule(fn: () => void, ms: number): {cancel: () => void} {
  const t = setTimeout(fn, ms);
  return {cancel: () => clearTimeout(t)};
}


export class VaultSession {
  private cache: VaultEntry[] | null = null;
  private duress = false;
  private expiresAt = 0;
  private timer: {cancel: () => void} | null = null;
  private readonly ttl: number;

  constructor(private readonly deps: VaultSessionDeps) {
    this.ttl = deps.ttlMs ?? DEFAULT_SESSION_MS;
  }

  /** True while the window is open (and not yet past expiry per the injected clock). */
  isUnlocked(): boolean {
    if (this.cache === null && !this.duress) return false;
    if (this.deps.now() >= this.expiresAt) {
      this.lock();
      return false;
    }
    return true;
  }

  /** Ms left in the window (0 when locked/expired). */
  remainingMs(): number {
    if (!this.isUnlocked()) return 0;
    return Math.max(0, this.expiresAt - this.deps.now());
  }

  /** Try biometric (incl. OS device-credential fallback). On success, opens the real session. */
  async unlockWithBiometric(reason = 'Unlock your saved logins'): Promise<UnlockResult> {
    if (!this.deps.biometric) return 'unavailable';
    const r = await this.deps.biometric(reason);
    if (r === 'unavailable') return 'unavailable';
    if (r !== 'ok') return 'rejected';
    await this.openReal();
    return 'unlocked';
  }

  /**
   * PIN fallback. `standard` opens the real session; `duress` opens the empty DECOY only — see the
   * duress contract in the module docstring: this surface never triggers the app-wide wipe.
   */
  async unlockWithPin(pin: string): Promise<UnlockResult> {
    const r = await this.deps.pins.verify(pin);
    if (r === 'standard') {
      await this.openReal();
      return 'unlocked';
    }
    if (r === 'duress') {
      this.openDecoy();
      return 'unlocked-empty';
    }
    return 'rejected';
  }

  private async openReal(): Promise<void> {
    this.cache = await this.deps.vault.entries();
    this.duress = false;
    this.arm();
  }

  private openDecoy(): void {
    this.cache = [];
    this.duress = true;
    this.arm();
  }

  private arm(): void {
    this.expiresAt = this.deps.now() + this.ttl;
    this.timer?.cancel();
    const schedule = this.deps.schedule ?? defaultSchedule;
    this.timer = schedule(() => this.lock(), this.ttl);
  }

  /**
   * The credential to offer on a page host, from the in-memory cache (null under duress). Uses the
   * shared {@link hostMatches}, which rejects bare-TLD/public-suffix saved hosts so one entry can't
   * autofill across an entire TLD (security finding #56).
   */
  match(pageHost: string): VaultEntry | null {
    if (!this.isUnlocked() || this.duress || !this.cache) return null;
    const p = normalizeHost(pageHost);
    if (!p) return null;
    const candidates = this.cache.filter(e => hostMatches(pageHost, e.host));
    if (candidates.length === 0) return null;
    const exact = candidates.find(e => normalizeHost(e.host) === p);
    return exact ?? candidates.sort((a, b) => b.savedAt - a.savedAt)[0]!;
  }

  /** Saved-login metadata from the in-memory cache (empty when locked OR under duress). */
  list(): VaultMeta[] {
    if (!this.isUnlocked() || !this.cache) return [];
    return this.cache
      .map(({host, username, savedAt}) => ({host, username, savedAt}))
      .sort((a, b) => b.savedAt - a.savedAt);
  }

  /** Reload the in-memory cache after the vault is edited (no-op when locked or under duress). */
  async refresh(): Promise<void> {
    if (this.cache !== null && !this.duress) {
      this.cache = await this.deps.vault.entries();
    }
  }

  /** Lock now: drop the in-memory cache and notify (cookie wipe). Idempotent. */
  lock(): void {
    const wasOpen = this.cache !== null || this.duress;
    this.cache = null;
    this.duress = false;
    this.expiresAt = 0;
    this.timer?.cancel();
    this.timer = null;
    if (wasOpen) this.deps.onLock?.();
  }
}
