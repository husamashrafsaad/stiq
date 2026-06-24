/**
 * Persists the user's choice to enable or disable the PIN lock screen.
 * Stored in AsyncStorage so it survives restarts without touching the secure keystore.
 * Default: enabled (true) — new installs always start with lock protection active.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';

const KEY = 'stiq.lock.pinEnabled';

export async function loadPinEnabled(): Promise<boolean> {
  try {
    const v = await AsyncStorage.getItem(KEY);
    return v !== 'false';
  } catch {
    return true;
  }
}

export async function savePinEnabled(enabled: boolean): Promise<void> {
  try {
    await AsyncStorage.setItem(KEY, enabled ? 'true' : 'false');
  } catch {
    // best effort
  }
}
