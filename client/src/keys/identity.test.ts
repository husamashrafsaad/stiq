import {generateSecretKey, getPublicKey} from 'nostr-tools/pure';
import {nip19} from 'nostr-tools';
import {Identity} from './identity';
import {InMemorySecureStorage} from './keystore';

const ONION = `ws://${'a'.repeat(56)}.onion`;
const unsigned = {kind: 1, created_at: 1, tags: [] as string[][], content: 'x'};

describe('Identity', () => {
  it('enrolls, persists across restart, signs, and resets', async () => {
    const storage = new InMemorySecureStorage();
    const sk = generateSecretKey();

    const info = await new Identity(storage).enroll(sk, ONION);
    expect(info.npub).toBe(nip19.npubEncode(getPublicKey(sk)));
    expect(info.relayUrl).toBe(ONION);

    // Restart: a fresh Identity over the same secure storage.
    const reopened = new Identity(storage);
    expect(await reopened.isEnrolled()).toBe(true);
    expect((await reopened.info()).relayUrl).toBe(ONION);

    const event = await reopened.sign(unsigned);
    expect(event.pubkey).toBe(getPublicKey(sk));

    await reopened.reset();
    expect(await reopened.isEnrolled()).toBe(false);
    await expect(reopened.sign(unsigned)).rejects.toThrow(/no key enrolled/);
  });
});
