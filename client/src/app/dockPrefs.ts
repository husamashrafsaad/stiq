/**
 * Dock member preferences — the bottom dock's default tab (what the app opens on).
 *
 * The centred pill dock (see ui/BottomDock.tsx) is always visible while mounted; tapping a tab makes
 * it the user's DEFAULT so the app opens on it next launch. (The dock no longer has a collapsed
 * state — it is always on when on — so only the default tab is persisted.)
 *
 * Mirrors logPagePrefs.ts: in-memory mirror loaded once (synchronous reads before first paint —
 * AppRuntime.loadWorkspaceState switches the slot + eagerly loads on init/account-switch so there
 * is no flash of the wrong state), async best-effort writes, per-account (KeyRing slot) keys.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';

const TAB_KEY = 'stiq.dock.defaultTab';

export type DockTab = 'feed' | 'channels' | 'log';

let _slot: string | undefined;
const keyFor = (base: string): string => (_slot ? `${base}.${_slot}` : base);

let _loaded = false;
let _tab: DockTab = 'feed';

/** Load persisted state into memory once. Safe to await repeatedly. */
export async function ensureDockPrefsLoaded(): Promise<void> {
  if (_loaded) return;
  _loaded = true;
  try {
    const rawTab = await AsyncStorage.getItem(keyFor(TAB_KEY));
    if (rawTab === 'feed' || rawTab === 'channels' || rawTab === 'log') _tab = rawTab;
  } catch {
    /* fresh state is fine */
  }
}

/** Switch the active account slot; drops the in-memory mirror so the next access reloads. */
export function setDockPrefsSlot(slotId: string | undefined): void {
  if (slotId === _slot) return;
  _slot = slotId;
  _loaded = false;
  _tab = 'feed';
}

/** The user's default (last-chosen) tab — what the app opens on. Synchronous — call after load. */
export function dockDefaultTab(): DockTab {
  return _tab;
}

export async function setDockDefaultTab(tab: DockTab): Promise<void> {
  await ensureDockPrefsLoaded();
  if (tab === _tab) return;
  _tab = tab;
  try {
    await AsyncStorage.setItem(keyFor(TAB_KEY), tab);
  } catch {
    /* best effort */
  }
}
