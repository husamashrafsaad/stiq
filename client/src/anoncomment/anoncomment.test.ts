import {generateSecretKey, getPublicKey, verifyEvent} from 'nostr-tools/pure';
import {createAnonymousComment, revealAuthor} from './comment';
import {buildAnonymousComment, generateEphemeral} from './ephemeral';
import {countLeadingZeroBits} from '../dm/nip13';
import {KeyStore, InMemorySecureStorage} from '../keys/keystore';
import {refOf} from '../feed/comments';
import type {Event} from 'nostr-tools/pure';

const post: Event = {
  id: 'post1',
  pubkey: 'a'.repeat(64),
  created_at: 1,
  kind: 1,
  tags: [],
  content: 'p',
  sig: 's',
};

describe('anonymous comments', () => {
  it('signs with an ephemeral key, not the author (18.1)', () => {
    const ephemeral = generateEphemeral();
    const comment = buildAnonymousComment(ephemeral, 'hi', refOf(post), refOf(post));
    expect(comment.kind).toBe(1111);
    expect(comment.pubkey).toBe(ephemeral.pubkey);
    expect(verifyEvent(comment)).toBe(true);
  });

  it('is anonymous to the public but recoverable by a moderator', async () => {
    const authorSK = generateSecretKey();
    const authorPub = getPublicKey(authorSK);
    const store = new KeyStore(new InMemorySecureStorage());
    await store.enroll(authorSK);

    const modSK = generateSecretKey();
    const modPub = getPublicKey(modSK);
    const difficulty = 8;

    const comment = await createAnonymousComment(
      store,
      'this is anonymous',
      refOf(post),
      refOf(post),
      [modPub],
      difficulty,
    );

    // Public view: kind-1111, ephemeral signer, no author anywhere in the clear.
    expect(comment.kind).toBe(1111);
    expect(comment.pubkey).not.toBe(authorPub);
    expect(verifyEvent(comment)).toBe(true);
    expect(JSON.stringify(comment.tags)).not.toContain(authorPub);

    // Carries PoW for the relay gate.
    expect(countLeadingZeroBits(comment.id)).toBeGreaterThanOrEqual(difficulty);

    // A moderator recovers the real author.
    expect(revealAuthor(comment, modSK)).toBe(authorPub);

    // A non-moderator cannot.
    expect(revealAuthor(comment, generateSecretKey())).toBeNull();
  });
});
