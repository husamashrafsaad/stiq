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
import {AppState, Linking, PermissionsAndroid, Platform} from 'react-native';
import {ErrorBoundary} from './src/app/ErrorBoundary';
import {createTorManager} from './src/tor';
import type {ConnectionState} from './src/connection';
import {AppShell} from './src/app';
import {AppRuntime, type AppSnapshot} from './src/app/AppRuntime';
import {InMemoryEventStore} from './src/nostr/store';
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

    const manager = createTorManager({transport: 'webtunnel', bootstrapTimeoutMs: 5 * 60 * 1000});

    // Short deadline for the "warm" path (cached bridges + warm Tor dataDir); the cold cascade
    // keeps the manager's longer default.
    const WARM_BOOTSTRAP_TIMEOUT_MS = 45_000;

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
      const state = await manager.connect({transport: 'obfs4', bridgeLines: obfs4Bridges});
      if (state === 'connected' && secureStorage) {
        await saveCachedBridges(secureStorage, 'obfs4', obfs4Bridges);
      }
    };

    // Connect with the best available transport. Fast path first: reuse the last bridge set
    // that actually bootstrapped (skipping the ~40s fetch cascade) under a short deadline. If
    // those bridges have since died, drop the cache and fall back to the full cold cascade.
    const connectBest = async (): Promise<void> => {
      const cached = secureStorage ? await loadCachedBridges(secureStorage) : null;
      if (cached) {
        const state = await manager.connect({
          transport: cached.transport,
          bridgeLines: cached.bridgeLines,
          bootstrapTimeoutMs: WARM_BOOTSTRAP_TIMEOUT_MS,
        });
        if (state === 'connected') {
          void primeFreshBridges(); // warm the in-memory set for the next cold fallback
          return;
        }
        // Cached bridges are stale — drop them and run the full cascade.
        if (secureStorage) {
          await clearCachedBridges(secureStorage);
        }
        await manager.disconnect();
      }
      await coldConnect();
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
      } else if (nextState === 'background') {
        workManager.scheduleSync(15, 5);
        // After a grace period, stop Tor so WorkManager owns background connectivity.
        // The onChange listener in setup() sees the state change and closes the relay.
        backgroundGraceTimer = setTimeout(() => {
          backgroundGraceTimer = undefined;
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
      const store =
        (secureStorage && (await createEncryptedEventStore(secureStorage))) ??
        new InMemoryEventStore();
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
      const startRelay = (): void => {
        if (relay !== null || manager.getState() !== 'connected') {
          return;
        }
        try {
          const socket = createTorRelaySocket(manager, RELAY_ONION_WS);
          socket.onClose(() => {
            relay = null;
            // Retry after 5 s so Tor can finish circuit building if we connected too early.
            setTimeout(startRelay, 5_000);
          });
          // Incremental, privacy-preserving subscription: pull the feed only since the cache
          // high-water mark, and DMs scoped to this user with rotating decoy recipients (cover
          // traffic) so the relay can't isolate which npub is checking its inbox.
          relay = new RelayClient(socket, store, {
            plan: createFeedAndDmPlan({store, getMyPubkey: () => runtime.getPubkey()}),
          });
          relay.onEvent(() => runtime.notifyStoreChanged());
          // Retry any binding event that survived a crash or offline enrollment.
          void runtime.onRelayConnected();
        } catch {
          // Native module not linked (non-Android build) — stays in offline state.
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
          // Auto-retry: stop cleanly, fetch fresh bridges from the moat API if the
          // bundled ones keep failing, then reconnect with the best available bridges.
          if (state === 'offline') {
            setTimeout(() => {
              void (async () => {
                // WebTunnel bridges rotate — drop the cached set so connectBest re-fetches
                // a fresh one from moat before falling back to obfs4.
                freshBridgesRef.current = [];
                await manager.disconnect();
                void connectBest();
              })();
            }, 30_000);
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
      void connectBest();
      void runtime.init();
    };
    void setup();

    return () => {
      disposed = true;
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
      onSubmit={(content, tags, title) => {
        void runtimeRef.current?.post(content, tags, title);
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
