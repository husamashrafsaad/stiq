/**
 * Identity — the enrolled user, backed by the secure key store (PLAN.md Step 7).
 *
 * Wraps KeyStore and also remembers the bound relay (non-secret) so the app can reconnect
 * after a restart without re-scanning the invite. reset() is the duress/logout hook
 * (Step 11) — it removes the key and the relay binding.
 */
import {nip19} from 'nostr-tools';
import type {Event} from 'nostr-tools/pure';
import {KeyStore, type SecureKeyStore, type SecureStorage, type UnsignedEvent} from './keystore';

const RELAY_ITEM = 'stiq.identity.relay';

export interface IdentityInfo {
  pubkey: string;
  npub: string;
  relayUrl: string;
}

export class Identity {
  private readonly store: SecureKeyStore;

  constructor(private readonly storage: SecureStorage) {
    this.store = new KeyStore(storage);
  }

  /** Persist the key in the secure store and bind the relay. Returns the public identity. */
  async enroll(secretKey: Uint8Array, relayUrl: string): Promise<IdentityInfo> {
    await this.store.enroll(secretKey);
    await this.storage.setItem(RELAY_ITEM, relayUrl);
    return this.info();
  }

  isEnrolled(): Promise<boolean> {
    return this.store.isEnrolled();
  }

  async info(): Promise<IdentityInfo> {
    const pubkey = await this.store.publicKey();
    const relayUrl = (await this.storage.getItem(RELAY_ITEM)) ?? '';
    return {pubkey, npub: nip19.npubEncode(pubkey), relayUrl};
  }

  sign(unsigned: UnsignedEvent): Promise<Event> {
    return this.store.sign(unsigned);
  }

  async reset(): Promise<void> {
    await this.store.reset();
    await this.storage.removeItem(RELAY_ITEM);
  }
}
