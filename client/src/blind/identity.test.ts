import {generateSecretKey, getPublicKey} from 'nostr-tools/pure';
import {nip19} from 'nostr-tools';
import {resolveAuthor, resolveAuthorPubkey, clearAuthorCache, isUnattributedBlindPost} from './identity';
import {setActiveCommunityKey} from './communityKey';
import {toBlindEvent, assembleBlindEvent} from './blindPost';
import {mintGroupKey} from '../channels/groupCrypto';
import {advisoryOverlay, buildLogUser} from '../moderation/advisory';
import {filterFeed} from '../moderation/filter';
import {finalizeEvent, type Event} from 'nostr-tools/pure';
import type {Token} from './wallet';

const communityKey = mintGroupKey();
const token: Token = {token: Uint8Array.of(1), sig: Uint8Array.of(2)};

const authorSk = generateSecretKey();
const authorPk = getPublicKey(authorSk);

const modSk = generateSecretKey();
const modNpub = nip19.npubEncode(getPublicKey(modSk));

function blindPostBy(sk: Uint8Array, content: string): Event {
  return toBlindEvent({kind: 1, created_at: 1000, tags: [], content}, [token], sk, communityKey, {
    name: 'alice',
  });
}

describe('blind-post identity resolution + moderation', () => {
  beforeEach(() => {
    clearAuthorCache();
    setActiveCommunityKey(communityKey);
  });
  afterAll(() => setActiveCommunityKey(null));

  it('resolves a blind post to its real author, not the throwaway signer', () => {
    const ev = blindPostBy(authorSk, 'hi');
    expect(ev.pubkey).not.toBe(authorPk);
    const got = resolveAuthor(ev);
    expect(got.blind).toBe(true);
    expect(got.pubkey).toBe(authorPk);
    expect(got.name).toBe('alice');
  });

  it('without the community key, a blind post resolves to its throwaway signer', () => {
    const ev = blindPostBy(authorSk, 'hi');
    clearAuthorCache();
    setActiveCommunityKey(null);
    expect(resolveAuthorPubkey(ev)).toBe(ev.pubkey);
    expect(resolveAuthorPubkey(ev)).not.toBe(authorPk);
  });

  it('a standing ban routes every blind post by that npub to the mod log', () => {
    // Two blind posts by the same author, each signed by a DIFFERENT throwaway key.
    const p1 = blindPostBy(authorSk, 'first');
    const p2 = blindPostBy(authorSk, 'second');
    expect(p1.pubkey).not.toBe(p2.pubkey); // fresh throwaway keys

    const logUser = finalizeEvent({...buildLogUser(authorPk), created_at: 2000}, modSk);
    const overlay = advisoryOverlay([logUser], pk => pk === getPublicKey(modSk));

    const {visible, moderationLog} = filterFeed([p1, p2], [logUser], [modNpub], undefined, overlay);
    expect(visible).toHaveLength(0);
    expect(moderationLog).toHaveLength(2); // BOTH posts, despite different signers
  });

  it('a moderated npub can still post (content stays; it just renders in the log)', () => {
    const p1 = blindPostBy(authorSk, 'still here');
    const logUser = finalizeEvent({...buildLogUser(authorPk), created_at: 2000}, modSk);
    const overlay = advisoryOverlay([logUser], pk => pk === getPublicKey(modSk));
    const {moderationLog} = filterFeed([p1], [logUser], [modNpub], undefined, overlay);
    // The post is not dropped — it is present, just in the log rather than the feed.
    expect(moderationLog.map(e => e.post.id)).toContain(p1.id);
  });
});

describe('isUnattributedBlindPost — patched-client anonymization enforcement', () => {
  beforeEach(() => {
    clearAuthorCache();
    setActiveCommunityKey(communityKey);
  });
  afterAll(() => setActiveCommunityKey(null));

  /** A blind post spending a token but carrying a garbage (undecryptable) attribution. */
  function garbageAttrPost(content: string): Event {
    return assembleBlindEvent(
      {kind: 1, created_at: 1000, tags: [], content},
      [token],
      generateSecretKey(),
      'garbage',
    );
  }

  it('a valid member-signed attestation is NOT flagged', () => {
    const ev = blindPostBy(authorSk, 'legit');
    expect(isUnattributedBlindPost(ev)).toBe(false);
  });

  it('a garbage stiq_attr IS flagged', () => {
    expect(isUnattributedBlindPost(garbageAttrPost('spoof'))).toBe(true);
  });

  it('a stripped stiq_attr (no attribution tag at all) IS flagged', () => {
    const ev = assembleBlindEvent(
      {kind: 1, created_at: 1000, tags: [], content: 'no attr'},
      [token],
      generateSecretKey(),
      '',
    );
    expect(isUnattributedBlindPost(ev)).toBe(true);
  });

  it('a non-token (non-blind) post is NOT flagged', () => {
    const plain = finalizeEvent({kind: 1, created_at: 1000, tags: [], content: 'plain'}, authorSk);
    expect(isUnattributedBlindPost(plain)).toBe(false);
  });

  it('defers (returns false) when the community key is not loaded', () => {
    const ev = garbageAttrPost('spoof');
    clearAuthorCache();
    setActiveCommunityKey(null);
    expect(isUnattributedBlindPost(ev)).toBe(false);
  });
});
