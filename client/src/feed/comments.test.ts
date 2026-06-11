import {generateSecretKey, getPublicKey, verifyEvent, type Event} from 'nostr-tools/pure';
import {
  buildComment,
  publishComment,
  commentParentId,
  commentRootId,
  refOf,
} from './comments';
import {KeyStore, InMemorySecureStorage} from '../keys/keystore';

const post: Event = {
  id: 'post1',
  pubkey: 'author',
  created_at: 1,
  kind: 1,
  tags: [],
  content: 'p',
  sig: 's',
};

describe('comment event model', () => {
  it('builds a top-level comment with root = parent = the post', () => {
    const c = buildComment('nice', refOf(post), refOf(post));
    expect(c.kind).toBe(1111);
    expect(c.tags).toContainEqual(['E', 'post1', '', 'author']);
    expect(c.tags).toContainEqual(['e', 'post1', '', 'author']);
    expect(c.tags).toContainEqual(['K', '1']);
    expect(c.tags).toContainEqual(['k', '1']);
  });

  it('builds a reply: root = post, parent = the comment', () => {
    const comment: Event = {...post, id: 'c1', pubkey: 'commenter', kind: 1111};
    const reply = buildComment('agreed', refOf(post), refOf(comment));
    expect(reply.tags).toContainEqual(['E', 'post1', '', 'author']); // root
    expect(reply.tags).toContainEqual(['e', 'c1', '', 'commenter']); // parent
    expect(reply.tags).toContainEqual(['k', '1111']);
  });

  it('rejects empty content', () => {
    expect(() => buildComment('  ', refOf(post), refOf(post))).toThrow(/empty/);
  });

  it('signs a valid comment via the keystore', async () => {
    const store = new KeyStore(new InMemorySecureStorage());
    const sk = generateSecretKey();
    await store.enroll(sk);

    const event = await publishComment(store, 'hi', refOf(post), refOf(post));
    expect(verifyEvent(event)).toBe(true);
    expect(event.kind).toBe(1111);
    expect(event.pubkey).toBe(getPublicKey(sk));
    expect(commentParentId(event)).toBe('post1');
    expect(commentRootId(event)).toBe('post1');
  });

  it('returns null parent/root for a non-comment', () => {
    expect(commentParentId(post)).toBeNull();
    expect(commentRootId(post)).toBeNull();
  });
});
