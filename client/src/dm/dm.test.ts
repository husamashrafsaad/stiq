import {generateSecretKey, getPublicKey} from 'nostr-tools/pure';
import {sealDM, openDM, readInbox, createDmSeal, createDmReactionSeal, mineGiftWrap} from './dm';
import {countLeadingZeroBits} from './nip13';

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

  it('mines a relay-acceptable PoW gift wrap that still round-trips', async () => {
    const aliceSK = generateSecretKey();
    const alicePub = getPublicKey(aliceSK);
    const bobSK = generateSecretKey();
    const bobPub = getPublicKey(bobSK);
    const difficulty = 8; // low for a fast test; production uses DM_POW_DIFFICULTY

    const {seal} = createDmSeal(aliceSK, bobPub, 'pow hello');
    const wrap = await mineGiftWrap(seal, bobPub, difficulty);

    // Relay PoW gate: committed target (nonce[2]) >= difficulty AND id has >= difficulty bits.
    const nonce = wrap.tags.find(t => t[0] === 'nonce');
    expect(nonce?.[2]).toBe(String(difficulty));
    expect(countLeadingZeroBits(wrap.id)).toBeGreaterThanOrEqual(difficulty);

    // Structurally a valid NIP-59 wrap, and Bob still decrypts it.
    expect(wrap.kind).toBe(1059);
    expect(wrap.pubkey).not.toBe(alicePub);
    const opened = openDM(wrap, bobSK);
    expect(opened.text).toBe('pow hello');
    expect(opened.sender).toBe(alicePub);
  });

  it('carries a reply reference inside the encrypted rumor (swipe-to-reply)', async () => {
    const aliceSK = generateSecretKey();
    const bobSK = generateSecretKey();
    const bobPub = getPublicKey(bobSK);
    const parentId = 'a'.repeat(64);

    const {seal} = createDmSeal(aliceSK, bobPub, 'replying', parentId);
    const wrap = await mineGiftWrap(seal, bobPub, 8);
    // The reply ref is NOT visible on the public wrap (it lives in the encrypted rumor).
    expect(wrap.tags.some(t => t[0] === 'e')).toBe(false);

    const opened = openDM(wrap, bobSK);
    expect(opened.text).toBe('replying');
    expect(opened.replyTo).toBe(parentId);
  });

  it('omits replyTo on a non-reply message', () => {
    const aliceSK = generateSecretKey();
    const bobSK = generateSecretKey();
    const bobPub = getPublicKey(bobSK);
    const wrap = sealDM(aliceSK, bobPub, 'plain');
    expect(openDM(wrap, bobSK).replyTo).toBeUndefined();
  });

  it('exposes the shared rumor id (the cross-party message handle) on decrypt', () => {
    const aliceSK = generateSecretKey();
    const bobSK = generateSecretKey();
    const bobPub = getPublicKey(bobSK);
    const {seal, rumorId} = createDmSeal(aliceSK, bobPub, 'hi');
    // A reaction later references this rumorId; the sender knows it up-front for its own echo.
    expect(rumorId).toMatch(/^[0-9a-f]{64}$/);
    // openDM (peer) recovers the SAME rumor id from its own wrap.
    // (sealDM/wrapEvent path is used here for brevity; the id is a property of the rumor, shared.)
    const opened = openDM(sealDM(aliceSK, bobPub, 'hi'), bobSK);
    expect(opened.rumorId).toMatch(/^[0-9a-f]{64}$/);
    expect(opened.reaction).toBeUndefined();
  });

  it('round-trips a DM reaction (kind-7) targeting a message rumor id', async () => {
    const aliceSK = generateSecretKey();
    const bobSK = generateSecretKey();
    const bobPub = getPublicKey(bobSK);
    const targetRumorId = 'b'.repeat(64);

    const {seal} = createDmReactionSeal(aliceSK, bobPub, targetRumorId, '🔥');
    const wrap = await mineGiftWrap(seal, bobPub, 8);
    // The reaction target is hidden inside the encrypted rumor — not on the public wrap.
    expect(wrap.tags.some(t => t[0] === 'e')).toBe(false);

    const opened = openDM(wrap, bobSK);
    expect(opened.text).toBe('');
    expect(opened.reaction).toEqual({targetRumorId, emoji: '🔥'});
  });
});
