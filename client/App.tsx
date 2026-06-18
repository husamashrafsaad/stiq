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
import React, {useEffect, useRef, useState} from 'react';
import {ErrorBoundary} from './src/app/ErrorBoundary';
import {createTorManager} from './src/tor';
import type {ConnectionState} from './src/connection';
import {AppShell} from './src/app';
import {AppRuntime, type AppSnapshot} from './src/app/AppRuntime';
import {InMemoryEventStore} from './src/nostr/store';
import {createSecureStorage} from './src/keys';
import type {SecureStorage} from './src/keys/keystore';

function tryCreateSecureStorage(): SecureStorage | null {
  try {
    return createSecureStorage();
  } catch {
    return null; // native keystore not present on this build
  }
}

const INITIAL: AppSnapshot = {
  enrolled: false,
  lock: 'locked',
  feed: {items: [], log: []},
  inbox: [],
};

function App(): React.JSX.Element {
  const [connection, setConnection] = useState<ConnectionState>('disconnected');
  const [snapshot, setSnapshot] = useState<AppSnapshot>(INITIAL);
  const runtimeRef = useRef<AppRuntime | null>(null);

  useEffect(() => {
    const manager = createTorManager();
    const unsubscribeTor = manager.onChange(setConnection);
    void manager.connect();

    const runtime = new AppRuntime({
      secureStorage: tryCreateSecureStorage(),
      store: new InMemoryEventStore(),
    });
    runtimeRef.current = runtime;
    const unsubscribeRuntime = runtime.subscribe(setSnapshot);
    void runtime.init();

    return () => {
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
      onEnroll={async (session, pin, duressPin) => {
        await runtimeRef.current?.completeEnrollment(session, pin, duressPin);
      }}
      onSubmit={(content, tags) => {
        void runtimeRef.current?.post(content, tags);
      }}
      onSendDm={(peer, text) => {
        void runtimeRef.current?.sendDM(peer, text);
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
