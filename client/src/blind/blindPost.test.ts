import {generateSecretKey, getPublicKey, verifyEvent} from 'nostr-tools/pure';
import {toBlindEvent, isBlindPost, readBlindAuthor} from './blindPost';
import {mintGroupKey} from '../channels/groupCrypto';
import {TAG_ATTR, TAG_SIG, TAG_TOKEN} from './protocol';
import type {Token} from './wallet';

describe('toBlindEvent', () => {
  const communityKey = mintGroupKey();
  const token: Token = {token: Uint8Array.of(1, 2, 3), sig: Uint8Array.of(9, 8, 7)};

  const unsigned = {
    kind: 1,
    created_at: 1000,
    tags: [['t', 'general']],
    content: 'hello world',
  };

  it('signs with a throwaway key, not the author npub', () => {
    const authorSk = generateSecretKey();
    const authorPk = getPublicKey(authorSk);
    const ev = toBlindEvent(unsigned, [token], authorSk, communityKey, {name: 'alice'});

    expect(verifyEvent(ev)).toBe(true);
    expect(ev.pubkey).not.toBe(authorPk); // relay never sees the real npub
    expect(ev.kind).toBe(1);
    expect(ev.content).toBe('hello world');
    expect(ev.tags).toContainEqual(['t', 'general']); // original tags preserved
  });

  it('carries the token, sig and encrypted attribution tags', () => {
    const ev = toBlindEvent(unsigned, [token], generateSecretKey(), communityKey);
    expect(isBlindPost(ev)).toBe(true);
    expect(ev.tags.find(t => t[0] === TAG_TOKEN)?.[1]).toBeTruthy();
    expect(ev.tags.find(t => t[0] === TAG_SIG)?.[1]).toBeTruthy();
    expect(ev.tags.find(t => t[0] === TAG_ATTR)?.[1]).toBeTruthy();
  });

  it('lets a member recover the real author; a host cannot', () => {
    const authorSk = generateSecretKey();
    const authorPk = getPublicKey(authorSk);
    const ev = toBlindEvent(unsigned, [token], authorSk, communityKey, {
      name: 'alice',
      gradient: 'grad1',
    });

    const asMember = readBlindAuthor(ev, communityKey);
    expect(asMember?.pubkey).toBe(authorPk);
    expect(asMember?.name).toBe('alice');
    expect(asMember?.gradient).toBe('grad1');

    // A host without the community key sees only a throwaway signer.
    expect(readBlindAuthor(ev, mintGroupKey())).toBeNull();
  });

  it('treats a plain (non-blind) event as not a blind post', () => {
    expect(isBlindPost({tags: [['t', 'x']]})).toBe(false);
    expect(readBlindAuthor({pubkey: 'p', tags: [['t', 'x']]}, communityKey)).toBeNull();
  });
});
