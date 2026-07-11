/**
 * Native bundle-store binding (NEWSSTAND_ARCHITECTURE.md §3, §4).
 *
 * Resolves the Kotlin `StiqNewsstandBundle` module and wraps it as a `BundleStore`. Absent (tests /
 * a build without the native module), callers fall back to `MemoryBundleStore`.
 */
import {NativeModules} from 'react-native';
import {NativeBundleStore, type BundleStore, type StiqNewsstandBundleNative} from './bundleStore';

export function getNativeBundleModule(): StiqNewsstandBundleNative | undefined {
  return (NativeModules as {StiqNewsstandBundle?: StiqNewsstandBundleNative}).StiqNewsstandBundle;
}

/** The production bundle store, or undefined when the native module isn't linked. */
export function createNativeBundleStore(): BundleStore | undefined {
  const native = getNativeBundleModule();
  return native ? new NativeBundleStore(native) : undefined;
}
