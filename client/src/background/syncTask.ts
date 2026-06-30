/**
 * Headless background-sync task (PLAN.md Obj. 4).
 *
 * Registered as `StiqBackgroundSync` in index.js. React Native runs this in a JS context
 * with no UI when the WorkManager periodic alarm fires. It:
 *   1. Loads the encrypted SQLite cache (falling back to RAM if the native module is absent).
 *   2. Tries the cached-bridge warm path, falls back to the cold cascade if needed.
 *   3. Opens the relay WebSocket and subscribes with the incremental since + hybrid DM plan.
 *   4. Waits for EOSE (all subscriptions drained) then closes and disconnects.
 *   5. Enforces a hard 85-second wall — slightly under the 90-second HeadlessJsTaskConfig
 *      timeout so we clean up before the OS kills the task.
 *
 * Security invariants preserved:
 *   - Tor-only: relay socket is only opened through the SOCKS proxy.
 *   - No FCM/push: this task is triggered locally by WorkManager, never by a push notification.
 *   - Duress: encrypted cache key is still in Keystore; a wipe between schedule and fire means
 *     createEncryptedEventStore returns null and we fall back to a no-op RAM store.
 */
import {NativeModules} from 'react-native';
import {createTorManager} from '../tor';
import {InMemoryEventStore} from '../nostr/store';
import {createEncryptedEventStore} from '../nostr/sqliteFactory';
import {
  loadCachedBridges,
  saveCachedBridges,
  clearCachedBridges,
} from '../tor/bridgeCache';
import {fetchFreshBridges} from '../tor/bridgeFetch';
import {createTorRelaySocket} from '../nostr/torSocket';
import {RelayClient} from '../nostr/RelayClient';
import {createFeedAndDmPlan} from '../nostr/subscriptionPlan';
import {createSecureStorage} from '../keys';
import {CommunityStore} from '../communities/communityStore';
import {RELAY_ONION_WS} from '../config';
import {foregroundOwnsTorNow} from '../tor/foregroundLock';

const HARD_TIMEOUT_MS = 85_000;
const WARM_TIMEOUT_MS = 45_000;

function trySecureStorage() {
  try {
    return createSecureStorage();
  } catch {
    return null;
  }
}

export async function runBackgroundSync(): Promise<void> {
  // The foreground app owns the single in-process Tor daemon: if it's alive, do NOT touch Tor — a
  // stop/start here races the foreground connection on the one native TorService and crashes tor's
  // in-process re-init. The foreground's live loop is already syncing, so there's nothing to do.
  if (foregroundOwnsTorNow()) {
    return;
  }
  const deadline = Date.now() + HARD_TIMEOUT_MS;
  const remaining = () => Math.max(0, deadline - Date.now());

  const secureStorage = trySecureStorage();

  const store =
    (secureStorage && (await createEncryptedEventStore(secureStorage))) ??
    new InMemoryEventStore();

  // Talk to the active community's relay (set at enrollment). Nothing community-specific is baked
  // in, so an un-enrolled device has no relay — bail rather than bring Tor up for nothing.
  const relayUrl = secureStorage
    ? await new CommunityStore(secureStorage).activeRelayUrl(RELAY_ONION_WS)
    : RELAY_ONION_WS;
  if (!relayUrl) {
    return;
  }

  const manager = createTorManager({transport: 'webtunnel', bootstrapTimeoutMs: 5 * 60_000});

  // Boxed so the finally block can close the relay even though it's assigned inside a closure.
  const relayRef: {current: RelayClient | null} = {current: null};

  // Whether THIS task actually brought Tor up. The finally must only stop a daemon this task
  // started — never a daemon the foreground (or anything else) owns — or it would tear down a live
  // connection and crash tor's in-process restart. (Belt-and-suspenders with the foregroundOwnsTor
  // guard above.)
  let connected = false;

  try {
    // ── Connect Tor ───────────────────────────────────────────────────────────────
    const cached = secureStorage ? await loadCachedBridges(secureStorage) : null;

    if (cached && remaining() > WARM_TIMEOUT_MS) {
      const state = await manager.connect({
        transport: cached.transport,
        bridgeLines: cached.bridgeLines,
        bootstrapTimeoutMs: Math.min(WARM_TIMEOUT_MS, remaining()),
      });
      if (state === 'connected') {
        connected = true;
      } else {
        if (secureStorage) { await clearCachedBridges(secureStorage); }
        await manager.disconnect();
      }
    }

    if (!connected && remaining() > 10_000) {
      // Cold cascade (abbreviated — skip GitHub fallback to stay under the wall)
      const webtunnel = await fetchFreshBridges('webtunnel');
      if (webtunnel.length > 0) {
        const state = await manager.connect({
          transport: 'webtunnel',
          bridgeLines: webtunnel,
          bootstrapTimeoutMs: remaining() - 5_000,
        });
        if (state === 'connected') {
          connected = true;
          if (secureStorage) { await saveCachedBridges(secureStorage, 'webtunnel', webtunnel); }
        } else {
          await manager.disconnect();
        }
      }
    }

    if (!connected || remaining() < 5_000) {
      return;
    }

    // ── Open relay and drain to EOSE ──────────────────────────────────────────────
    await new Promise<void>(resolve => {
      const t = setTimeout(resolve, remaining() - 2_000);

      try {
        const socket = createTorRelaySocket(manager, relayUrl);
        relayRef.current = new RelayClient(socket, store, {
          plan: createFeedAndDmPlan({store, getMyPubkey: () => undefined}),
        });
        relayRef.current.onSynced(() => {
          clearTimeout(t);
          resolve();
        });
        socket.onClose(() => {
          clearTimeout(t);
          resolve();
        });
      } catch {
        clearTimeout(t);
        resolve();
      }
    });
  } finally {
    relayRef.current?.close();
    // Only stop Tor if this task started it — otherwise we'd stopTor() on a daemon owned elsewhere.
    if (connected) {
      await manager.disconnect();
    }
  }
}

// Native WorkManager module — only present on Android device builds.
const {StiqWorkManager} = NativeModules as {
  StiqWorkManager?: {
    scheduleSync(intervalMinutes: number, flexMinutes: number): void;
    cancelSync(): void;
  };
};

export const workManager = StiqWorkManager ?? {
  scheduleSync: (_i: number, _f: number) => undefined,
  cancelSync: () => undefined,
};
