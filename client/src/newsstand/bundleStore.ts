/**
 * Bundle byte storage (NEWSSTAND_ARCHITECTURE.md §3, §4, §5).
 *
 * Stores each issue's verified bundle zip, encrypted at rest, and exposes it to the native hermetic
 * viewer WITHOUT crossing the RN↔WebView bridge (which silently truncates large base64 — see
 * mediaRefs.ts). Design of the storage↔viewer boundary:
 *
 *   • Bytes cross the RN↔native-MODULE bridge ONCE, at download time (`put`), as base64 — the same
 *     path the app already uses for multi-hundred-KB images (StiqImage). They are encrypted and
 *     written to app-private storage by the native module.
 *   • At OPEN time nothing crosses the bridge: `StiqIssueView` is handed only the `issueId`; the
 *     native view reads + decrypts its own file and serves entries via shouldInterceptRequest.
 *
 * So the plaintext zip never lives in a bridgeable JS string at open, and never as a plaintext file
 * at rest — satisfying pillar 2 (local render), §3 (encrypted at rest), and the bridge constraint.
 *
 * `BundleStore` is the seam. `NativeBundleStore` is production; `MemoryBundleStore` backs tests and
 * the FixtureIssueSource (pure JS, no native), verifying sha256 on `put` exactly like production.
 */
import {bytesToBase64} from '../util/base64';
import {verifyBundleBytes} from './verify';

export interface BundleStore {
  /** True when a verified bundle for this issue is present and ready to view. */
  has(issueId: string): Promise<boolean>;
  /**
   * Store bundle bytes for an issue AFTER verifying they match `expectedSha256`. Returns false
   * (and stores nothing) on a hash mismatch — integrity comes from the sha256, so a poisoned or
   * truncated download is dropped here. Idempotent.
   */
  put(issueId: string, bytes: Uint8Array, expectedSha256: string): Promise<boolean>;
  /** Delete an issue's bundle (retention sweep / filing). */
  delete(issueId: string): Promise<void>;
  /** Wipe every bundle — duress / sign-out. */
  clear(): Promise<void>;
}

/** In-memory bundle store for tests and the pure-JS fixture path. Never used on device. */
export class MemoryBundleStore implements BundleStore {
  private readonly map = new Map<string, Uint8Array>();

  async has(issueId: string): Promise<boolean> {
    return this.map.has(issueId);
  }

  async put(issueId: string, bytes: Uint8Array, expectedSha256: string): Promise<boolean> {
    if (!verifyBundleBytes(bytes, expectedSha256)) {
      return false;
    }
    this.map.set(issueId, bytes);
    return true;
  }

  async delete(issueId: string): Promise<void> {
    this.map.delete(issueId);
  }

  async clear(): Promise<void> {
    this.map.clear();
  }

  /** Test-only: read back stored bytes. */
  get(issueId: string): Uint8Array | undefined {
    return this.map.get(issueId);
  }
}

/** Native module contract — implemented in Kotlin (StiqNewsstandBundle). Encrypts + persists. */
export interface StiqNewsstandBundleNative {
  store(issueId: string, base64Zip: string): Promise<boolean>;
  has(issueId: string): Promise<boolean>;
  remove(issueId: string): Promise<void>;
  clearAll(): Promise<void>;
}

/**
 * Production bundle store backed by the native module. `put` verifies sha256 in JS (defence in
 * depth) then hands base64 to native, which encrypts with a Keystore-wrapped key and writes to
 * app-private storage. Nothing crosses the bridge at open time.
 */
export class NativeBundleStore implements BundleStore {
  constructor(private readonly native: StiqNewsstandBundleNative) {}

  async has(issueId: string): Promise<boolean> {
    return this.native.has(issueId);
  }

  async put(issueId: string, bytes: Uint8Array, expectedSha256: string): Promise<boolean> {
    if (!verifyBundleBytes(bytes, expectedSha256)) {
      return false;
    }
    return this.native.store(issueId, bytesToBase64(bytes));
  }

  async delete(issueId: string): Promise<void> {
    await this.native.remove(issueId);
  }

  async clear(): Promise<void> {
    await this.native.clearAll();
  }
}
