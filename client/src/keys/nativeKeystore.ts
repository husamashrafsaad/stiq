/**
 * Native hardware-backed secure storage (PLAN.md §3.3 / Step 7).
 *
 * The `StiqKeystore` native module stores values encrypted by a non-exportable, hardware-bound key:
 *   iOS:     Keychain generic-password item, protected at rest by the Secure-Enclave-backed class
 *            key, kSecAttrAccessibleWhenUnlockedThisDeviceOnly (device-only, no iCloud sync, readable
 *            only while the device is unlocked). See ios/stiq/StiqKeystore.swift.
 *   Android: value encrypted with an Android Keystore AES-256-GCM key, StrongBox-backed (dedicated
 *            secure element) when available, falling back to the TEE otherwise. See
 *            android/.../StiqKeystoreModule.kt.
 *
 * SCOPE OF PROTECTION (audit #7 follow-up): the key is bound to the HARDWARE, NOT to user
 * authentication — there is no biometric/user-auth gate on this key. Android deliberately omits
 * setUserAuthenticationRequired/setUnlockedDeviceRequired and iOS omits a biometry access-control
 * ACL, so the headless background-sync task (src/background/syncTask.ts) can decrypt the cache and
 * identity secrets while the screen is locked. The user-facing gate is therefore the app-level
 * PIN/biometric lock + duress wipe (src/lock, src/vault), not a prompt bound to this key. Splitting
 * out an auth-bound signing key is tracked as a follow-up in the native modules' own docstrings.
 *
 * Because secp256k1 schnorr is not a hardware primitive, the signing key is stored hardware-WRAPPED
 * at rest and decrypted into memory only to sign (KeyStore.sign scrubs it afterwards). The module
 * exposes no export path.
 */
import {NativeModules} from 'react-native';
import type {SecureStorage} from './keystore';

interface StiqKeystoreNative {
  setItem(key: string, value: string): Promise<void>;
  getItem(key: string): Promise<string | null>;
  removeItem(key: string): Promise<void>;
}

export function getNativeKeystore(): StiqKeystoreNative | undefined {
  return (NativeModules as {StiqKeystore?: StiqKeystoreNative}).StiqKeystore;
}

/**
 * Returns the hardware-backed secure storage, or throws. Fail closed: never silently fall
 * back to insecure storage for the private key.
 */
export function createSecureStorage(): SecureStorage {
  const native = getNativeKeystore();
  if (!native) {
    throw new Error('hardware-backed secure storage unavailable (StiqKeystore not installed)');
  }
  return native;
}
