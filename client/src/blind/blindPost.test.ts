import {generateSecretKey, getPublicKey, verifyEvent} from 'nostr-tools/pure';
import {toBlindEvent, isBlindPost, readBlindAuthor, assembleBlindEvent} from './blindPost';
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

  it('fuzzes created_at backward within a coarse bucket, never into the future (audit #48, M4)', () => {
    const BUCKET = 180;
    // A wall-clock second well inside a bucket (150s past the boundary), so backward fuzz has room
    // to move and we can prove it never overshoots `now`.
    const bucketStart = Math.floor(1_700_000_123 / BUCKET) * BUCKET;
    const now = bucketStart + 150;
    const stamps = new Set<number>();
    for (let i = 0; i < 50; i++) {
      const ev = assembleBlindEvent(
        {kind: 1, created_at: now, tags: [], content: 'x'},
        [token],
        generateSecretKey(),
        'attr',
      );
      // The event id commits to the fuzzed timestamp, so it stays self-consistent.
      expect(verifyEvent(ev)).toBe(true);
      // Backward-only: never in the future. A future-dated created_at distorts feed ordering, is
      // rejected by relays enforcing created_at ≤ now, and can fall below the feed's incremental
      // `since` (which has no blind-fuzz margin) and be silently dropped on reconnect (M4).
      expect(ev.created_at).toBeLessThanOrEqual(now);
      // Still quantized DOWN to the bucket floor + CSPRNG jitter — decoupled from the true second.
      expect(ev.created_at).toBeGreaterThanOrEqual(bucketStart);
      stamps.add(ev.created_at);
    }
    // Randomized (not a single fixed value) and not pinned to the exact wall-clock second, so it is
    // not a per-second timing fingerprint.
    expect(stamps.size).toBeGreaterThan(1);
    expect([...stamps].some(s => s !== now)).toBe(true);
    // Max backward shift stays under the bucket (< 180s), safely below the feed overlap (300s), so a
    // fresh blind post is never skipped by a reader whose `since` = high-water − overlap.
    expect(now - Math.min(...stamps)).toBeLessThan(BUCKET);
  });
});
