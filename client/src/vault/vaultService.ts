/**
 * App-wide vault binding, mirroring [[../media/mediaService]]: deep UI (SafeWebView, the Passwords
 * screen) reads the live CredentialVault + VaultSession through this singleton rather than threading
 * them as props. AppRuntime sets it once at startup; when unset (tests / no native keystore) the
 * vault features simply don't appear.
 */
import type {CredentialVault} from './credentialVault';
import type {VaultSession} from './vaultSession';

export interface VaultServices {
  vault: CredentialVault;
  session: VaultSession;
}

let current: VaultServices | null = null;

export function setVaultServices(services: VaultServices | null): void {
  current = services;
}

export function getVaultServices(): VaultServices | null {
  return current;
}

export function getVaultSession(): VaultSession | null {
  return current?.session ?? null;
}
