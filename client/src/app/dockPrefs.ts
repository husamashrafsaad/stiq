/**
 * Dock member preferences — the fluid-bubble dock's default tab + collapsed/expanded state.
 *
 * The bubble dock (see ui/BottomDock.tsx) collapses the primary navigation into a small ≡ circle;
 * tapping a tab makes it the user's DEFAULT (the app opens on it next launch), and the dock's
 * open/collapsed state is remembered across launches too. First run defaults to EXPANDED (the tabs
 * are discoverable) on the 'feed' tab.
 *
 * Mirrors logPagePrefs.ts: in-memory mirror loaded once (synchronous reads before first paint —
 * AppRuntime.loadWorkspaceState switches the slot + eagerly loads on init/account-switch so there
 * is no flash of the wrong state), async best-effort writes, per-account (KeyRing slot) keys.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';

const TAB_KEY = 'stiq.dock.defaultTab';
const OPEN_KEY = 'stiq.dock.open';

export type DockTab = 'feed' | 'channels' | 'log';

let _slot: string | undefined;
const keyFor = (base: string): string => (_slot ? `${base}.${_slot}` : base);

let _loaded = false;
let _tab: DockTab = 'feed';
let _open = true;

/** Load persisted state into memory once. Safe to await repeatedly. */
export async function ensureDockPrefsLoaded(): Promise<void> {
  if (_loaded) return;
  _loaded = true;
  try {
    const [rawTab, rawOpen] = await Promise.all([
      AsyncStorage.getItem(keyFor(TAB_KEY)),
      AsyncStorage.getItem(keyFor(OPEN_KEY)),
    ]);
    if (rawTab === 'feed' || rawTab === 'channels' || rawTab === 'log') _tab = rawTab;
    if (rawOpen === '0' || rawOpen === '1') _open = rawOpen === '1';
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
  _open = true;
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

/** Whether the dock body is expanded (vs collapsed into the bubble). Synchronous — call after load. */
export function dockOpenPref(): boolean {
  return _open;
}

export async function setDockOpenPref(open: boolean): Promise<void> {
  await ensureDockPrefsLoaded();
  if (open === _open) return;
  _open = open;
  try {
    await AsyncStorage.setItem(keyFor(OPEN_KEY), open ? '1' : '0');
  } catch {
    /* best effort */
  }
}
