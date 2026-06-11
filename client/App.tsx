/**
 * Root component.
 *
 * Bootstraps the bundled Tor daemon (PLAN.md §3.2) and renders the AppShell, which selects
 * the screen for the current state. A blank app shows onboarding; once enrolled + unlocked
 * it shows the feed. The feed reads from cache, so it renders even while Tor is offline.
 *
 * NOTE: enrollment + lock state are placeholders here (enrolled=false → onboarding) until
 * the native secure keystore is built; they are wired through `Identity` / `LockController`
 * on device. The feed/composer data path is fully exercised by the AppShell tests.
 */
import React, {useEffect, useState} from 'react';
import {createTorManager} from './src/tor';
import type {ConnectionState} from './src/connection';
import {AppShell} from './src/app';
import type {Feed} from './src/feed/feed';

const EMPTY_FEED: Feed = {items: [], log: []};

function App(): React.JSX.Element {
  const [connection, setConnection] = useState<ConnectionState>('disconnected');

  useEffect(() => {
    const manager = createTorManager();
    const unsubscribe = manager.onChange(setConnection);
    void manager.connect();
    return () => {
      unsubscribe();
      void manager.disconnect();
    };
  }, []);

  return (
    <AppShell
      enrolled={false}
      lock="unlocked"
      connection={connection}
      feed={EMPTY_FEED}
      onSubmit={() => undefined}
    />
  );
}

export default App;
