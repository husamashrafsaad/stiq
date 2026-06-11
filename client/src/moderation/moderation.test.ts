import {generateSecretKey, getPublicKey, verifyEvent} from 'nostr-tools/pure';
import {nip19} from 'nostr-tools';
import {isModerator, moderatorPubkeySet} from './moderators';
import {buildRemoveReport, removePost, reportedPostId} from './report';
import {KeyStore, InMemorySecureStorage} from '../keys/keystore';

describe('moderators', () => {
  it('recognizes a hardcoded moderator by pubkey', () => {
    const sk = generateSecretKey();
    const pk = getPublicKey(sk);
    const npub = nip19.npubEncode(pk);

    expect(isModerator(pk, [npub])).toBe(true);
    expect(moderatorPubkeySet([npub]).has(pk)).toBe(true);

    const other = getPublicKey(generateSecretKey());
    expect(isModerator(other, [npub])).toBe(false);
  });

  it('ignores malformed npubs', () => {
    expect(moderatorPubkeySet(['not-an-npub']).size).toBe(0);
  });
});

describe('removal report (NIP-56 / kind 1984)', () => {
  it('builds a report referencing the offending post', () => {
    const report = buildRemoveReport('post123', {reportType: 'spam', reason: 'spam'});
    expect(report.kind).toBe(1984);
    expect(report.tags).toContainEqual(['e', 'post123', 'spam']);
    expect(report.content).toBe('spam');
  });

  it('includes the author pubkey when given', () => {
    const report = buildRemoveReport('post123', {authorPubkey: 'authorhex'});
    expect(report.tags).toContainEqual(['p', 'authorhex']);
  });

  it('signs a valid moderation event via the keystore', async () => {
    const store = new KeyStore(new InMemorySecureStorage());
    const sk = generateSecretKey();
    await store.enroll(sk);

    const event = await removePost(store, 'offendingPostId', {reason: 'off-topic'});

    expect(verifyEvent(event)).toBe(true);
    expect(event.kind).toBe(1984);
    expect(event.pubkey).toBe(getPublicKey(sk));
    expect(reportedPostId(event)).toBe('offendingPostId');
  });

  it('reportedPostId returns null for a non-report', () => {
    expect(reportedPostId({kind: 1, tags: [], id: 'x'} as never)).toBeNull();
  });
});
