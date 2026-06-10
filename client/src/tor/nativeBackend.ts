/**
 * NativeTorBackend bridges the TS manager to the native Tor daemon.
 *
 * The native module (iOS: Tor.framework; Android: tor-android) must:
 *   - expose async `startTor(config)` / `stopTor()`
 *   - emit `StiqTorStatus` events shaped like TorBackendEvent as Tor bootstraps
 *   - own the `ClientTransportPlugin` torrc line for the bundled obfs4/snowflake binary
 * See client/native/ for the scaffolding the platform teams complete.
 */
import {NativeEventEmitter, NativeModules, type NativeModule} from 'react-native';
import type {TorBackend} from './backend';
import type {TorBackendEvent, TorStartConfig} from './types';

interface StiqTorNativeModule {
  startTor(config: TorStartConfig): Promise<void>;
  stopTor(): Promise<void>;
}

const STATUS_EVENT = 'StiqTorStatus';

/** The native module, or undefined when it has not been built into this binary. */
export function getNativeTorModule(): StiqTorNativeModule | undefined {
  return (NativeModules as {StiqTor?: StiqTorNativeModule}).StiqTor;
}

export class NativeTorBackend implements TorBackend {
  private readonly emitter: NativeEventEmitter;

  constructor(private readonly native: StiqTorNativeModule) {
    this.emitter = new NativeEventEmitter(native as unknown as NativeModule);
  }

  start(config: TorStartConfig): Promise<void> {
    return this.native.startTor(config);
  }

  stop(): Promise<void> {
    return this.native.stopTor();
  }

  subscribe(listener: (event: TorBackendEvent) => void): () => void {
    const sub = this.emitter.addListener(STATUS_EVENT, (event: TorBackendEvent) =>
      listener(event),
    );
    return () => sub.remove();
  }
}
