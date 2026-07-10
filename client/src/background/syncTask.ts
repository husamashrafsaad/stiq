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
import type {SqliteEventStore} from '../nostr/sqliteStore';
import {createEncryptedEventStore} from '../nostr/sqliteFactory';
import {
  loadCachedBridges,
  saveCachedBridges,
  clearCachedBridges,
} from '../tor/bridgeCache';
import {fetchFreshBridges} from '../tor/bridgeFetch';
import {TorSettingsStore, getTorConnectionPrefs, inferCustomTransport} from '../tor/torSettings';
import {createTorRelaySocket} from '../nostr/torSocket';
import {RelayClient} from '../nostr/RelayClient';
import {createFeedAndDmPlan} from '../nostr/subscriptionPlan';
import {createSecureStorage} from '../keys';
import {KeyRing} from '../keys/keyRing';
import {Identity} from '../keys/identity';
import {CommunityStore} from '../communities/communityStore';
import {RELAY_ONION_WS} from '../config';
import {
  foregroundOwnsTorNow,
  setBackgroundSyncOwnsTor,
  clearBackgroundSyncAbort,
  shouldBackgroundSyncAbort,
} from '../tor/foregroundLock';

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
  // Guard against racing the foreground driver on the single in-process Tor daemon (see
  // foregroundLock.ts for the full contract): this is true only while the app is genuinely
  // foregrounded and active — never merely "process still alive but backgrounded", which is
  // exactly when this task is meant to run. Delivery here is best-effort regardless: Android's
  // Doze/App-Standby/WorkManager throttling can delay or skip this task outright, guard or not.
  if (foregroundOwnsTorNow()) {
    return;
  }
  // A request left over from a PRIOR run this task aborted for (the app resumed mid-sync last
  // time) must not block this fresh run.
  clearBackgroundSyncAbort();
  // Mark that we're now driving Tor, so App.tsx's foreground-resume handler can see it and wait
  // for us to release instead of racing a second concurrent startTor(). Cleared in the finally
  // below no matter how this task exits.
  setBackgroundSyncOwnsTor(true);
  // Re-checked immediately before every native Tor start below (the entry check above is sampled
  // only once, but the app can resume — or ask us to abort — at any point during this task's many
  // awaits).
  const ownershipOk = (): boolean => !foregroundOwnsTorNow() && !shouldBackgroundSyncAbort();

  const deadline = Date.now() + HARD_TIMEOUT_MS;
  const remaining = () => Math.max(0, deadline - Date.now());

  const secureStorage = trySecureStorage();

  // Resolve the active community + relay (set at enrollment). Nothing community-specific is baked
  // in, so an un-enrolled device has no relay — bail rather than bring Tor up for nothing.
  const communities = secureStorage ? new CommunityStore(secureStorage) : null;
  const activeCid = (await communities?.activeId()) ?? undefined;
  const relayUrl = communities
    ? await communities.activeRelayUrl(RELAY_ONION_WS)
    : RELAY_ONION_WS;
  if (!relayUrl) {
    return;
  }

  // Open the ACTIVE community's own encrypted cache file (`stiq-cache-<cid>.db`) — the exact file
  // the foreground reads on that community (App.tsx makeStore). Passing no cid would open the legacy
  // shared DB the enrolled app never reads, so the warm-feed backlog would be downloaded to a file
  // nothing consumes. Un-enrolled (no cid) falls back to a throwaway RAM store below.
  const encrypted =
    secureStorage && activeCid
      ? await createEncryptedEventStore(secureStorage, activeCid)
      : null;
  const store = encrypted ?? new InMemoryEventStore();

  // Active identity's pubkey, so the plan can subscribe to the user's NIP-17 gift wraps (kind 1059)
  // — the highest-value background payload. Bound to the active KeyRing slot exactly as the
  // foreground binds Identity (rebuildIdentity), so it reads the right namespaced key. Best-effort:
  // a locked/absent key just yields no pubkey and the DM sub is skipped.
  let myPubkey: string | undefined;
  if (secureStorage) {
    try {
      const slotId = (await new KeyRing(secureStorage).getActiveSlotId()) ?? undefined;
      const identity = new Identity(secureStorage, slotId);
      if (await identity.isEnrolled()) {
        myPubkey = (await identity.info()).pubkey;
      }
    } catch {
      myPubkey = undefined;
    }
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

    if (cached && remaining() > WARM_TIMEOUT_MS && ownershipOk()) {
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
      // Cold cascade (abbreviated — skip GitHub fallback to stay under the wall). On a censored/
      // bridged preset, fetch the bridge list through the domain-fronted hop only so this task never
      // reveals Tor-bootstrap intent from the real IP to a non-fronted destination (audit #50). The
      // headless JS context starts with default prefs, so load the persisted choice first.
      if (secureStorage) {
        await new TorSettingsStore(secureStorage).load();
      }
      const prefs = getTorConnectionPrefs();
      const frontedOnly =
        prefs.mode === 'bridges' ||
        prefs.mode === 'reach' ||
        (prefs.mode === 'custom' &&
          (prefs.preferredTransport ?? inferCustomTransport(prefs)) !== 'direct');
      const webtunnel = await fetchFreshBridges('webtunnel', {frontedOnly});
      if (webtunnel.length > 0 && ownershipOk()) {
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
          plan: createFeedAndDmPlan({store, getMyPubkey: () => myPubkey}),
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
    // Release the native SQLite handle so the task leaves no open DB file behind.
    (store as Partial<SqliteEventStore>).close?.();
    // Only stop Tor if this task started it — otherwise we'd stopTor() on a daemon owned elsewhere.
    if (connected) {
      await manager.disconnect();
    }
    // Release ownership LAST (after the daemon this task started is actually torn down), so a
    // foreground resume that was waiting on waitForBackgroundSyncRelease() doesn't start its own
    // cascade while our disconnect() is still mid-flight.
    setBackgroundSyncOwnsTor(false);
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
