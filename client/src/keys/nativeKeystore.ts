/**
 * Native hardware-backed secure storage (PLAN.md §3.3 / Step 7).
 *
 * The `StiqKeystore` native module stores values encrypted by a non-exportable key:
 *   iOS:     Keychain item, Secure-Enclave-protected access control, biometric gate,
 *            kSecAttrAccessibleWhenUnlockedThisDeviceOnly (no iCloud sync, device-only).
 *   Android: value encrypted with an Android Keystore key (StrongBox when available),
 *            setUserAuthenticationRequired(true) for the biometric gate.
 *
 * Because secp256k1 schnorr is not a hardware primitive, the key is hardware-WRAPPED at
 * rest and decrypted into memory only to sign (KeyStore.sign scrubs it afterwards). The
 * module exposes no export path. Complete it during the native build (see client/native/).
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
