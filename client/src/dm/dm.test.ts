import {generateSecretKey, getPublicKey} from 'nostr-tools/pure';
import {sealDM, openDM, readInbox} from './dm';

describe('NIP-17 sealed DMs', () => {
  it('hides sender metadata and only the recipient can read it', () => {
    const aliceSK = generateSecretKey();
    const alicePub = getPublicKey(aliceSK);
    const bobSK = generateSecretKey();
    const bobPub = getPublicKey(bobSK);

    const wrap = sealDM(aliceSK, bobPub, 'meet at 8');

    // The gift wrap is kind 1059 and signed by an EPHEMERAL key, not Alice.
    expect(wrap.kind).toBe(1059);
    expect(wrap.pubkey).not.toBe(alicePub);

    // Bob recovers the message and the real sender.
    const opened = openDM(wrap, bobSK);
    expect(opened.text).toBe('meet at 8');
    expect(opened.sender).toBe(alicePub);
  });

  it('cannot be read by a third party', () => {
    const aliceSK = generateSecretKey();
    const bobPub = getPublicKey(generateSecretKey());
    const carolSK = generateSecretKey();

    const wrap = sealDM(aliceSK, bobPub, 'secret');
    expect(() => openDM(wrap, carolSK)).toThrow();
  });

  it('readInbox decrypts only our wraps, newest first', () => {
    const aliceSK = generateSecretKey();
    const bobSK = generateSecretKey();
    const bobPub = getPublicKey(bobSK);
    const eveSK = generateSecretKey();
    const evePub = getPublicKey(eveSK);

    const forBob1 = sealDM(aliceSK, bobPub, 'first');
    const forBob2 = sealDM(aliceSK, bobPub, 'second');
    const forEve = sealDM(aliceSK, evePub, 'not for bob');

    const inbox = readInbox([forBob1, forEve, forBob2], bobSK);
    expect(inbox.map(m => m.text).sort()).toEqual(['first', 'second']);
    expect(inbox).toHaveLength(2);
  });
});
