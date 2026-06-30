/**
 * Biometric unlock bridge (native `StiqBiometric`, Android androidx.biometric BiometricPrompt with
 * BIOMETRIC_STRONG | DEVICE_CREDENTIAL — so the OS PIN/pattern/password is the built-in fallback).
 *
 * When the native module is absent (tests, or a build that hasn't shipped it yet) this reports
 * `unavailable`, and callers fall back to the app PIN ([[vaultSession]].unlockWithPin).
 */
import {NativeModules} from 'react-native';

interface StiqBiometricNative {
  isAvailable(): Promise<boolean>;
  authenticate(reason: string): Promise<boolean>;
}

function native(): StiqBiometricNative | undefined {
  return (NativeModules as {StiqBiometric?: StiqBiometricNative}).StiqBiometric;
}

export type BiometricOutcome = 'ok' | 'failed' | 'unavailable';

/** Prompt for biometric (or device-credential) auth. Never throws. */
export async function biometricAuth(reason: string): Promise<BiometricOutcome> {
  const n = native();
  if (!n) return 'unavailable';
  try {
    if (!(await n.isAvailable())) return 'unavailable';
    return (await n.authenticate(reason)) ? 'ok' : 'failed';
  } catch {
    return 'failed';
  }
}
