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
import {Linking, PermissionsAndroid, Platform} from 'react-native';
import {ErrorBoundary} from './src/app/ErrorBoundary';
import {createTorManager} from './src/tor';
import type {ConnectionState} from './src/connection';
import {AppShell} from './src/app';
import {AppRuntime, type AppSnapshot} from './src/app/AppRuntime';
import {InMemoryEventStore} from './src/nostr/store';
import {createSecureStorage} from './src/keys';
import type {SecureStorage} from './src/keys/keystore';
import {RelayClient} from './src/nostr/RelayClient';
import {createTorRelaySocket} from './src/nostr/torSocket';
import {RELAY_ONION_WS} from './src/config';
import {fetchFreshBridges} from './src/tor/bridgeFetch';
import {DEFAULT_OBFS4_BRIDGES, pickRandom} from './src/tor/bridges';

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
    const store = new InMemoryEventStore();
    let relay: RelayClient | null = null;

    const manager = createTorManager({transport: 'webtunnel', bootstrapTimeoutMs: 5 * 60 * 1000});

    // Connect with the best available transport. WebTunnel is preferred — it hides Tor as
    // ordinary HTTPS traffic — but its bridges rotate and aren't bundled, so they're fetched
    // live from the moat API. If moat is blocked, fetchFreshBridges('obfs4') falls through
    // to a GitHub-hosted bridge collector as a third source. If that also fails, a random
    // 8-bridge subset of the bundled 34-bridge pool is used so each client presents a
    // different fingerprint and dead bridges rotate out without a full app update.
    const connectBest = async (): Promise<void> => {
      let webtunnel = freshBridgesRef.current;
      if (webtunnel.length === 0) {
        webtunnel = await fetchFreshBridges('webtunnel');
        if (webtunnel.length > 0) {
          freshBridgesRef.current = webtunnel;
        }
      }
      if (webtunnel.length > 0) {
        await manager.connect({transport: 'webtunnel', bridgeLines: webtunnel});
        return;
      }
      // moat blocked — try fetching fresh obfs4 bridges (moat → CDN77 → GitHub collector)
      const freshObfs4 = await fetchFreshBridges('obfs4');
      const obfs4Bridges =
        freshObfs4.length > 0 ? freshObfs4 : pickRandom(DEFAULT_OBFS4_BRIDGES, 8);
      await manager.connect({transport: 'obfs4', bridgeLines: obfs4Bridges});
    };

    const runtime = new AppRuntime({
      secureStorage: tryCreateSecureStorage(),
      store,
      // Lazy publish: delegates to the relay once it's connected.
      publish: event =>
        relay
          ? relay.publish(event)
          : Promise.resolve({accepted: false, message: 'relay not connected'}),
    });
    runtimeRef.current = runtime;

    const unsubscribeTor = manager.onChange(state => {
      setConnection(state);

      // Step 5: when Tor finishes bootstrapping, open the relay WebSocket through it.
      if (state === 'connected' && relay === null) {
        try {
          const socket = createTorRelaySocket(manager, RELAY_ONION_WS);
          relay = new RelayClient(socket, store);
          relay.onEvent(() => runtime.notifyStoreChanged());
          // Retry any binding event that survived a crash or offline enrollment.
          void runtime.onRelayConnected();
        } catch {
          // Native module not linked (non-Android build) — stays in offline state.
        }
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

    // Handle deep links that arrive while the app is running.
    const linkingSub = Linking.addEventListener('url', ({url}) => handleDeepLink(url));
    // Handle deep links that launched the app cold.
    void Linking.getInitialURL().then(url => { if (url) handleDeepLink(url); });

    const start = async () => {
      await requestNotificationPermission();
      void connectBest();
    };
    void start();

    const unsubscribeRuntime = runtime.subscribe(setSnapshot);
    void runtime.init();

    return () => {
      relay?.close();
      relay = null;
      linkingSub.remove();
      unsubscribeTor();
      void manager.disconnect();
      unsubscribeRuntime();
      runtime.dispose();
      runtimeRef.current = null;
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
