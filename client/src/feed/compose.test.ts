import {generateSecretKey, getPublicKey, verifyEvent} from 'nostr-tools/pure';
import {buildPost, publishPost} from './compose';
import {postTags} from './tags';
import {KeyStore, InMemorySecureStorage} from '../keys/keystore';

describe('compose', () => {
  it('builds a kind-1 post with normalized t tags', () => {
    const post = buildPost('  hello world ', ['#News', 'news', 'Local']);
    expect(post.kind).toBe(1);
    expect(post.content).toBe('hello world');
    expect(post.tags).toEqual([['t', 'news'], ['t', 'local']]);
  });

  it('rejects empty content', () => {
    expect(() => buildPost('   ')).toThrow(/empty/);
  });

  it('signs a valid post via the keystore', async () => {
    const store = new KeyStore(new InMemorySecureStorage());
    const sk = generateSecretKey();
    await store.enroll(sk);

    const event = await publishPost(store, 'gm', ['announcements']);

    expect(verifyEvent(event)).toBe(true);
    expect(event.kind).toBe(1);
    expect(event.pubkey).toBe(getPublicKey(sk));
    expect(postTags(event)).toEqual(['announcements']);
  });
});
