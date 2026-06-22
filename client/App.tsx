/**
 * Root component.
 *
 * Bootstraps the bundled Tor daemon (PLAN.md §3.2) and drives the AppShell from a live
 * AppRuntime: enrollment, lock state, and feed are derived from the real pieces, not
 * hardcoded. A blank app (or a build without the native secure store) resolves to
 * onboarding; once enrolled + unlocked it shows the feed (which reads from cache, so it
 * renders even while Tor is offline).
 *
 * On device, `secureStorage` is the native keystore, `store` is SQLite, and a Tor-routed
 * RelayClient supplies `publish` + cache updates. Here those native pieces are absent, so
 * the app resolves to onboarding — driven by real logic (see AppRuntime tests).
 */
import React, {useCallback, useEffect, useRef, useState} from 'react';
import {AppState, Linking, NativeModules, PermissionsAndroid, Platform} from 'react-native';

// Ask Tor for fresh circuits. Onion rendezvous circuits are per-circuit flaky on a throttling
// network, so the relay-retry path rotates the circuit instead of reusing the dead one.
const requestNewTorCircuit = (): void => {
  try {
    (NativeModules as {StiqTor?: {newCircuit?: () => void}}).StiqTor?.newCircuit?.();
  } catch {
    // native module absent (non-Android build) — ignore
  }
};
import {ErrorBoundary} from './src/app/ErrorBoundary';
import {createTorManager} from './src/tor';
import type {ConnectionState} from './src/connection';
import {AppShell} from './src/app';
import {AppRuntime, type AppSnapshot} from './src/app/AppRuntime';
import {InMemoryEventStore, PersistentEventStore} from './src/nostr/store';
import {createEncryptedEventStore} from './src/nostr/sqliteFactory';
import {createSecureStorage} from './src/keys';
import type {SecureStorage} from './src/keys/keystore';
import {RelayClient} from './src/nostr/RelayClient';
import {createFeedAndDmPlan} from './src/nostr/subscriptionPlan';
import {createTorRelaySocket} from './src/nostr/torSocket';
import {RELAY_ONION_WS} from './src/config';
import {fetchFreshBridges} from './src/tor/bridgeFetch';
import {DEFAULT_OBFS4_BRIDGES, pickRandom} from './src/tor/bridges';
import {
  loadCachedBridges,
  saveCachedBridges,
  clearCachedBridges,
} from './src/tor/bridgeCache';
import {workManager} from './src/background/syncTask';
import type {Draft, DraftStoreApi} from './src/feed/drafts';

function tryCreateSecureStorage(): SecureStorage | null {
  try {
    return createSecureStorage();
  } catch {
    return null; // native keystore not present on this build
  }
}

async function requestNotificationPermission(): Promise<void> {
  // POST_NOTIFICATIONS is required on Android 13+ for TorService to show its
  // foreground notification. Without it the service may be killed by the OS.
  if (
    Platform.OS === 'android' &&
    typeof Platform.Version === 'number' &&
    Platform.Version >= 33
  ) {
    const perm = PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS;
    if (perm) { await PermissionsAndroid.request(perm); }
  }
}

const INITIAL: AppSnapshot = {
  enrolled: false,
  lock: 'locked',
  feed: {items: [], log: []},
  inbox: [],
  channels: [],
  currentUserPubkey: null,
  isModerator: false,
  sendStatus: new Map(),
};

function App(): React.JSX.Element {
  const [connection, setConnection] = useState<ConnectionState>('disconnected');
  const [snapshot, setSnapshot] = useState<AppSnapshot>(INITIAL);
  const [incomingResponseCode, setIncomingResponseCode] = useState<string | null>(null);
  const runtimeRef = useRef<AppRuntime | null>(null);
  // Lazy draft store: delegates to the runtime's DraftStore once it exists. Stable identity so
  // the composer's autosave effect doesn't churn.
  const draftStoreRef = useRef<DraftStoreApi>({
    all: () => runtimeRef.current?.drafts.all() ?? Promise.resolve([] as Draft[]),
    save: (d: Draft) => runtimeRef.current?.drafts.save(d) ?? Promise.resolve(),
    delete: (id: string) => runtimeRef.current?.drafts.delete(id) ?? Promise.resolve(),
  });
  // Bridges fetched at runtime from the moat API; empty = use bundled bridges.
  const freshBridgesRef = useRef<string[]>([]);

  // Deep-link handler: organizer sends stiq://cred-resp?data=<b64> as a QR code.
  // Scanning it with the phone camera launches the app and fires this handler.
  const handleDeepLink = useCallback((url: string) => {
    try {
      const parsed = new URL(url);
      if (parsed.hostname === 'cred-resp') {
        const data = parsed.searchParams.get('data');
        if (data) {
          setIncomingResponseCode('stiq:cred-resp:1;' + data);
        }
      }
    } catch {
      // malformed URL — ignore
    }
  }, []);

  useEffect(() => {
    let disposed = false;
    const cleanups: Array<() => void> = [];

    // Created once and shared by the bridge cache, the encrypted store, and the runtime.
    const secureStorage = tryCreateSecureStorage();

    // Default per-attempt deadline (used by the cold bridge attempts). 90s: long enough for a
    // live bridge to load the consensus, short enough that a dead-bridge stall fails fast and
    // we retry instead of hanging for minutes.
    const manager = createTorManager({transport: 'webtunnel', bootstrapTimeoutMs: 90_000});

    // Deadline for the "warm" path (cached bridges + warm Tor dataDir). It must be generous:
    // cached bridges that reach the consensus stage (~25%) are working but routinely need
    // 60-90s to load the consensus + relay descriptors over a bridge. A too-short deadline
    // abandons a working bridge set and falls back to a cold fetch that may get *worse*
    // (dead) bridges.
    const WARM_BOOTSTRAP_TIMEOUT_MS = 120_000;

    // Deadline for a DIRECT Tor connection. Direct Tor to public guards bootstraps in
    // ~10-20s on an open network; 60s is a generous ceiling before we conclude direct Tor is
    // blocked here and fall back to bridges.
    const DIRECT_BOOTSTRAP_TIMEOUT_MS = 60_000;

    // Whether we currently WANT a live Tor connection. Set false while the app is backgrounded
    // (after the grace period) so the reconnect cascade stops cleanly instead of fighting the
    // deliberate shutdown. Every async step in the cascade re-checks this.
    let desiredConnected = true;
    // Single-flight guard: only one connect cascade runs at a time. Without it the warm-fail
    // fallthrough, the offline auto-retry, and the foreground-resume can each launch an
    // overlapping cascade — and a disconnect() from one tears down a Tor start from another,
    // which is exactly how Tor failed to come back after the warm path expired.
    let cascadeRunning = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    // Set once we learn the network blocks DIRECT Tor's onion circuits (Tor bootstraps to 100%
    // but the relay rendezvous circuit times out — "SOCKS: TTL expired"). When true the cascade
    // skips direct and uses bridges, which disguise the traffic and get usable circuits on a
    // throttling network. Sticky for the session so we don't flap back to a dead direct path.
    let forceBridges = false;

    // Pre-fetch fresh WebTunnel bridges into memory (not the verified persistent cache) so a
    // later cold fallback doesn't pay the moat round-trip. Runs in the background.
    const primeFreshBridges = async (): Promise<void> => {
      if (freshBridgesRef.current.length > 0) {
        return;
      }
      const wt = await fetchFreshBridges('webtunnel');
      if (wt.length > 0) {
        freshBridgesRef.current = wt;
      }
    };

    // Direct Tor: no pluggable transport, no bridges — a normal circuit to public guard
    // relays. By far the most reliable/fastest path on an open (uncensored) network, where
    // flaky bridges are the main cause of failed connects. Returns true on success and caches
    // 'direct' as the preferred mode for the next launch.
    const directConnect = async (): Promise<boolean> => {
      if (!desiredConnected) {
        return false;
      }
      const state = await manager.connect({
        transport: 'direct',
        bridgeLines: [],
        bootstrapTimeoutMs: DIRECT_BOOTSTRAP_TIMEOUT_MS,
      });
      if (state === 'connected' && secureStorage) {
        await saveCachedBridges(secureStorage, 'direct', []);
      }
      return state === 'connected';
    };

    // The full cold cascade: WebTunnel (moat-fetched) → obfs4 (moat → CDN77 → GitHub, merged
    // with the bundled pool). On success the exact working set is cached so the next launch
    // can take the warm fast path above.
    const coldConnect = async (): Promise<void> => {
      let webtunnel = freshBridgesRef.current;
      if (webtunnel.length === 0) {
        webtunnel = await fetchFreshBridges('webtunnel');
        if (webtunnel.length > 0) {
          freshBridgesRef.current = webtunnel;
        }
      }
      if (!desiredConnected) {
        return;
      }
      if (webtunnel.length > 0) {
        const state = await manager.connect({transport: 'webtunnel', bridgeLines: webtunnel});
        if (state === 'connected' && secureStorage) {
          await saveCachedBridges(secureStorage, 'webtunnel', webtunnel);
        }
        return;
      }
      // moat blocked — try fetching fresh obfs4 bridges (moat → CDN77 → GitHub collector)
      const freshObfs4 = await fetchFreshBridges('obfs4');
      // Build the obfs4 bridge set, balancing two competing failure modes:
      //   1. Too many bridges (40+) → Tor probes them all at once, hits its 32-circuit
      //      limit, and stalls bootstrap at 45-50% until the timeout fires.
      //   2. Too few RANDOM bundled bridges → only ~2 of the 34 bundled bridges are live
      //      at any moment, so a random 8 can be all-dead and stall at 2% (conn_done_pt).
      // The freshly fetched bridges (GitHub collector / moat) are current and almost always
      // live, so use ALL of them first, then top up with a small random sample of bundled
      // bridges as a backstop. The total stays well under 32 to avoid the circuit overload.
      const bundledTopUp = pickRandom(DEFAULT_OBFS4_BRIDGES, 6);
      const obfs4Bridges =
        freshObfs4.length > 0
          ? [...new Set([...freshObfs4, ...bundledTopUp])]
          : pickRandom(DEFAULT_OBFS4_BRIDGES, 8);
      if (!desiredConnected) {
        return;
      }
      const state = await manager.connect({transport: 'obfs4', bridgeLines: obfs4Bridges});
      if (state === 'connected' && secureStorage) {
        await saveCachedBridges(secureStorage, 'obfs4', obfs4Bridges);
      }
    };

    // Connect with the best available transport, in reliability order:
    //   1. The last mode that actually bootstrapped (cached) — direct or a bridge set — under
    //      a warm deadline, so a relaunch reconnects immediately.
    //   2. DIRECT Tor — fast and reliable on an open network.
    //   3. The full cold bridge cascade (WebTunnel → obfs4) — for censored networks.
    // Each step that fails drops to the next; on success the working mode is cached.
    const connectBest = async (): Promise<void> => {
      let cached = secureStorage ? await loadCachedBridges(secureStorage) : null;
      // If direct Tor proved unusable for the onion this session, ignore a cached 'direct' and
      // never try direct below — go straight to bridges.
      if (forceBridges && cached?.transport === 'direct') {
        cached = null;
      }
      if (!desiredConnected) {
        return;
      }
      let triedDirect = false;
      if (cached) {
        const isDirect = cached.transport === 'direct';
        const state = await manager.connect({
          transport: cached.transport,
          bridgeLines: cached.bridgeLines,
          bootstrapTimeoutMs: isDirect ? DIRECT_BOOTSTRAP_TIMEOUT_MS : WARM_BOOTSTRAP_TIMEOUT_MS,
        });
        if (state === 'connected') {
          if (!isDirect) {
            void primeFreshBridges(); // warm the in-memory set for the next cold fallback
          }
          return;
        }
        triedDirect = isDirect;
        if (!desiredConnected) {
          return; // superseded by a deliberate disconnect (e.g. backgrounded)
        }
        // Cached mode is stale — drop it and run the full cascade.
        if (secureStorage) {
          await clearCachedBridges(secureStorage);
        }
        await manager.disconnect();
        if (!desiredConnected) {
          return;
        }
      }
      // Prefer direct Tor unless we just tried the cached direct mode, or direct has proven
      // unusable for the onion on this network (then jump straight to bridges).
      if (!triedDirect && !forceBridges) {
        if (await directConnect()) {
          return;
        }
        if (!desiredConnected) {
          return;
        }
        await manager.disconnect();
        if (!desiredConnected) {
          return;
        }
      }
      // Direct Tor is blocked here — fall back to bridges.
      await coldConnect();
    };

    const clearRetry = (): void => {
      if (retryTimer !== undefined) {
        clearTimeout(retryTimer);
        retryTimer = undefined;
      }
    };

    // Run the connect cascade under the single-flight guard. No-op if a cascade is already
    // running or we no longer want a connection (backgrounded). This is the ONLY entry point
    // for (re)connecting, so the triggers below can never overlap.
    const runCascade = async (): Promise<void> => {
      if (cascadeRunning || !desiredConnected) {
        return;
      }
      cascadeRunning = true;
      try {
        await connectBest();
      } catch {
        // Swallow — the onChange 'offline' handler reschedules a retry.
      } finally {
        cascadeRunning = false;
      }
    };

    const scheduleRetry = (ms: number): void => {
      clearRetry();
      retryTimer = setTimeout(() => {
        retryTimer = undefined;
        void runCascade();
      }, ms);
    };

    // Handle deep links that arrive while the app is running.
    const linkingSub = Linking.addEventListener('url', ({url}) => handleDeepLink(url));
    cleanups.push(() => linkingSub.remove());
    // Handle deep links that launched the app cold.
    void Linking.getInitialURL().then(url => { if (url) handleDeepLink(url); });

    // AppState: schedule the WorkManager periodic sync when we go to background; cancel it
    // when we return to foreground (the live connection loop handles sync there). Jittered
    // ~15-min period with a 5-min flex window defeats fixed-schedule timing correlation.
    // On background, Tor is stopped after a 30-second grace period so the OS can reclaim
    // resources; WorkManager reconnects on the next jittered wake cycle.
    let backgroundGraceTimer: ReturnType<typeof setTimeout> | undefined;
    const appStateSub = AppState.addEventListener('change', nextState => {
      if (nextState === 'active') {
        if (backgroundGraceTimer !== undefined) {
          clearTimeout(backgroundGraceTimer);
          backgroundGraceTimer = undefined;
        }
        workManager.cancelSync();
        desiredConnected = true;
        // Tor may have been stopped while backgrounded — by our grace timer, or by the OS
        // killing the service. The native control-socket monitor now reports such a death, so
        // the manager state is trustworthy: if it isn't actually connected, reconnect now.
        if (manager.getState() !== 'connected') {
          void runCascade();
        }
      } else if (nextState === 'background') {
        workManager.scheduleSync(15, 5);
        // After a grace period, stop Tor so WorkManager owns background connectivity.
        // The onChange listener in setup() sees the state change and closes the relay.
        backgroundGraceTimer = setTimeout(() => {
          backgroundGraceTimer = undefined;
          // Mark intent BEFORE disconnecting so any in-flight cascade bails instead of
          // immediately reconnecting, and cancel any pending auto-retry.
          desiredConnected = false;
          clearRetry();
          void manager.disconnect();
        }, 30_000);
      }
    });
    cleanups.push(() => {
      appStateSub.remove();
      if (backgroundGraceTimer !== undefined) {
        clearTimeout(backgroundGraceTimer);
      }
    });

    // Async setup: build the persistent encrypted cache first, then wire the runtime + relay.
    const setup = async (): Promise<void> => {
      // Persistent, SQLCipher-encrypted cache so the feed renders instantly offline and only
      // deltas are fetched on reconnect. Falls back to RAM when the native SQLite module isn't
      // linked (e.g. a non-Android build), so the app still runs without persistence.
      // Prefer the SQLCipher store; if its native module isn't built in, fall back to the
      // hardware-encrypted PersistentEventStore so the feed STILL survives a restart (only a
      // build without any secure storage drops to RAM-only).
      const store = secureStorage
        ? ((await createEncryptedEventStore(secureStorage)) ??
           (await PersistentEventStore.create(secureStorage)))
        : new InMemoryEventStore();
      if (disposed) {
        return;
      }

      let relay: RelayClient | null = null;

      const runtime = new AppRuntime({
        secureStorage,
        store,
        // Lazy publish: delegates to the relay once it's connected.
        publish: event =>
          relay
            ? relay.publish(event)
            : Promise.resolve({accepted: false, message: 'relay not connected'}),
      });
      runtimeRef.current = runtime;

      // Open the relay WebSocket through Tor and auto-retry if the socket closes.
      // The relay WS can fail during bootstrap (TorService broadcasts STATUS_ON when SOCKS
      // is ready, before 100% consensus is loaded) — the retry fires after Tor is fully up.
      // Consecutive relay connections that died WITHOUT ever delivering data. A streak while
      // Tor claims "connected" means the transport reaches Tor but not the onion (circuits
      // throttled, or a half-broken circuit whose WS opens but never carries frames) — so we
      // escalate to bridges, which get usable circuits where direct can't on such networks.
      let relayFailureStreak = 0;
      const RELAY_DATA_TIMEOUT_MS = 45_000;
      const startRelay = (): void => {
        if (relay !== null || manager.getState() !== 'connected') {
          return;
        }
        try {
          let receivedData = false;
          let settled = false;
          let dataWatchdog: ReturnType<typeof setTimeout> | undefined;
          const socket = createTorRelaySocket(manager, RELAY_ONION_WS);

          // Handle a dead relay connection exactly once, from either a close/failure OR the
          // watchdog (a WS that opened but never delivered — a half-broken onion circuit).
          const onRelayDown = (): void => {
            if (settled) {
              return;
            }
            settled = true;
            if (dataWatchdog !== undefined) {
              clearTimeout(dataWatchdog);
              dataWatchdog = undefined;
            }
            relay = null;
            relayFailureStreak = receivedData ? 0 : relayFailureStreak + 1;
            // The onion was unreachable over this circuit — rotate to a fresh one before the
            // next attempt so we don't keep riding the same dead rendezvous circuit.
            if (!receivedData) {
              requestNewTorCircuit();
            }
            // Last resort: if rotating circuits still can't reach the onion after several tries,
            // the transport itself may be throttled — switch direct→bridges once.
            if (relayFailureStreak >= 4 && !forceBridges && manager.getState() === 'connected') {
              forceBridges = true;
              relayFailureStreak = 0;
              if (secureStorage) {
                void clearCachedBridges(secureStorage);
              }
              void (async () => {
                await manager.disconnect();
                void runCascade();
              })();
              return;
            }
            // Quick retry: NEWNYM takes a moment to provision fresh circuits.
            setTimeout(startRelay, 3_000);
          };

          // A WS that opens but never carries a single frame must count as a failure, or we'd
          // sit "Connected" forever with an empty feed and unsendable posts.
          dataWatchdog = setTimeout(() => {
            if (!receivedData) {
              try { socket.close(); } catch { /* ignore */ }
              onRelayDown();
            }
          }, RELAY_DATA_TIMEOUT_MS);

          socket.onClose(onRelayDown);
          // Incremental, privacy-preserving subscription: pull the feed only since the cache
          // high-water mark, and DMs scoped to this user with rotating decoy recipients (cover
          // traffic) so the relay can't isolate which npub is checking its inbox.
          relay = new RelayClient(socket, store, {
            plan: createFeedAndDmPlan({store, getMyPubkey: () => runtime.getPubkey()}),
          });
          relay.onEvent(ev => {
            receivedData = true;
            relayFailureStreak = 0;
            if (dataWatchdog !== undefined) {
              clearTimeout(dataWatchdog);
              dataWatchdog = undefined;
            }
            // If this is one of our own optimistic writes echoed back, it's now fully delivered.
            runtime.markEchoed(ev.id);
            runtime.notifyStoreChanged();
          });
          // Retry the enrollment bind AND any posts that failed to send while offline, so a
          // post made before the relay was up still gets published once it connects.
          void runtime.onRelayConnected();
          void runtime.resendUnsent();
        } catch {
          // Native socket module not linked (non-Android build) — stays offline.
        }
      };

      const unsubscribeTor = manager.onChange(state => {
        setConnection(state);

        // Step 5: when Tor finishes bootstrapping, open the relay WebSocket through it.
        if (state === 'connected' && relay === null) {
          startRelay();
        }

        if (state === 'offline' || state === 'disconnected') {
          relay?.close();
          relay = null;
          // Iron-clad foreground: the moment Tor drops, reconnect. A tiny delay (not 0)
          // avoids a hot loop if a connect fails instantly, and lets the single-flight
          // runCascade collapse duplicate triggers. WebTunnel bridges rotate, so drop the
          // in-memory set first so the next cascade re-fetches fresh ones.
          if (state === 'offline' && desiredConnected) {
            freshBridgesRef.current = [];
            scheduleRetry(1_500);
          }
        }
      });

      const unsubscribeRuntime = runtime.subscribe(setSnapshot);

      cleanups.push(() => {
        relay?.close();
        relay = null;
        unsubscribeTor();
        unsubscribeRuntime();
        runtime.dispose();
        runtimeRef.current = null;
      });

      await requestNotificationPermission();
      if (disposed) {
        return;
      }
      void runCascade();
      void runtime.init();
    };
    void setup();

    return () => {
      disposed = true;
      // Stop any pending auto-retry and signal the cascade to bail before we tear down.
      desiredConnected = false;
      if (retryTimer !== undefined) {
        clearTimeout(retryTimer);
        retryTimer = undefined;
      }
      for (const cleanup of cleanups) {
        cleanup();
      }
      void manager.disconnect();
    };
  }, []);

  return (
    <AppShell
      enrolled={snapshot.enrolled}
      lock={snapshot.lock}
      connection={connection}
      feed={snapshot.feed}
      inbox={snapshot.inbox}
      channels={snapshot.channels}
      currentUserPubkey={snapshot.currentUserPubkey}
      isModerator={snapshot.isModerator}
      sendStatus={snapshot.sendStatus}
      incomingResponseCode={incomingResponseCode}
      onResponseCodeConsumed={() => setIncomingResponseCode(null)}
      onEnroll={async (session, pin, duressPin) => {
        await runtimeRef.current?.completeEnrollment(session, pin, duressPin);
      }}
      onUserActivity={() => runtimeRef.current?.touch()}
      onSubmitPin={async pin =>
        (await runtimeRef.current?.submitPin(pin)) ?? 'rejected'
      }
      onSubmit={(content, tags, title, label) => {
        void runtimeRef.current?.post(content, tags, title, label);
      }}
      onSendDm={(peer, text) => {
        void runtimeRef.current?.sendDM(peer, text);
      }}
      onVote={(postId, authorPubkey, direction) => {
        void runtimeRef.current?.vote(postId, authorPubkey, direction);
      }}
      onCreateChannel={meta => {
        void runtimeRef.current?.createChannel(meta);
      }}
      onPostToChannel={(channelId, content) => {
        void runtimeRef.current?.postToChannel(channelId, content);
      }}
      onGetThread={postId => runtimeRef.current?.getThread(postId) ?? []}
      onGetChannelMessages={channelId =>
        runtimeRef.current?.getChannelMessages(channelId) ?? []
      }
      onRetry={eventId => {
        void runtimeRef.current?.retry(eventId);
      }}
      onCancelSend={eventId => {
        void runtimeRef.current?.cancelSend(eventId);
      }}
      onComment={(content, rootId, rootPubkey, rootKind, parentId, parentPubkey, parentKind) => {
        void runtimeRef.current?.comment(
          content,
          {id: rootId, pubkey: rootPubkey, kind: rootKind},
          {id: parentId, pubkey: parentPubkey, kind: parentKind},
        );
      }}
      onSetPinnedComment={(postId, postAuthorPubkey, postKind, content) => {
        void runtimeRef.current?.setPinnedComment(postId, postAuthorPubkey, postKind, content);
      }}
      onGetProfile={pubkey => runtimeRef.current?.getProfile(pubkey) ?? {
        pubkey, npub: '', channels: [], posts: [],
      }}
      onGetPinnedHistory={(postId, postAuthor) =>
        runtimeRef.current?.getPinnedHistory(postId, postAuthor) ?? {latest: null, history: []}
      }
      onGetGuide={() => runtimeRef.current?.getGuide() ?? null}
      draftStore={draftStoreRef.current}
      onSetDisplayName={name => { void runtimeRef.current?.setMyDisplayName(name); }}
    />
  );
}

function AppWithBoundary(): React.JSX.Element {
  return (
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  );
}

export default AppWithBoundary;
