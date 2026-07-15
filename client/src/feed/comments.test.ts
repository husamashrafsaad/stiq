import {generateSecretKey, getPublicKey, verifyEvent, type Event} from 'nostr-tools/pure';
import {
  buildComment,
  buildNoteComment,
  buildPostComment,
  isStiqComment,
  publishComment,
  commentParentAuthor,
  commentParentId,
  commentRootAuthor,
  commentRootId,
  refOf,
  type EventRef,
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

  it('NIP-22 hybrid: a comment on a kind-1 note is a kind-1 stiq-comment with NIP-10 tags', () => {
    const c = buildPostComment('hi', refOf(post), refOf(post));
    expect(c.kind).toBe(1);
    expect(c.tags).toContainEqual(['e', 'post1', '', 'root']);
    expect(c.tags).toContainEqual(['p', 'author']);
    expect(c.tags).toContainEqual(['t', 'stiq-comment']);
  });

  it('NIP-22 hybrid: a comment on a non-kind-1 root stays kind-1111', () => {
    const poll: Event = {...post, id: 'poll1', kind: 1068};
    const c = buildPostComment('hi', refOf(poll), refOf(poll));
    expect(c.kind).toBe(1111);
  });

  it('hybrid root/parent accessors + isStiqComment work on the kind-1 form', () => {
    const top = {...post, id: 'sc1', pubkey: 'u1', kind: 1,
      tags: [['e', 'post1', '', 'root'], ['p', 'author'], ['t', 'stiq-comment']]} as Event;
    const reply = {...post, id: 'sc2', pubkey: 'u2', kind: 1,
      tags: [['e', 'post1', '', 'root'], ['e', 'sc1', '', 'reply'], ['t', 'stiq-comment']]} as Event;
    expect(isStiqComment(top)).toBe(true);
    expect(isStiqComment(post)).toBe(false);
    expect(commentRootId(top)).toBe('post1');
    expect(commentParentId(top)).toBe('post1'); // top-level → parent is the root
    expect(commentRootId(reply)).toBe('post1');
    expect(commentParentId(reply)).toBe('sc1');  // reply → parent is the comment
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

  describe('commentRootAuthor', () => {
    it('reads the uppercase P tag for a kind-1111 comment', () => {
      const comment: Event = {...post, id: 'c1', pubkey: 'commenter', kind: 1111,
        tags: [['E', 'post1', '', 'author'], ['K', '1'], ['P', 'author']]};
      expect(commentRootAuthor(comment)).toBe('author');
    });

    it('reads the FIRST lowercase p tag for a hybrid reply, not the parent p tag', () => {
      // A reply to a comment: root author is 'author' (first 'p'), parent author is 'u1' (second 'p').
      const reply = {...post, id: 'sc2', pubkey: 'u2', kind: 1,
        tags: [
          ['e', 'post1', '', 'root'],
          ['e', 'sc1', '', 'reply'],
          ['p', 'author'],
          ['p', 'u1'],
          ['t', 'stiq-comment'],
        ]} as Event;
      expect(commentRootAuthor(reply)).toBe('author');
    });

    it('returns null for a non-comment kind-1 note', () => {
      expect(commentRootAuthor(post)).toBeNull();
    });

    it('returns null for an untagged comment', () => {
      const untaggedNip22: Event = {...post, id: 'c2', pubkey: 'commenter', kind: 1111, tags: []};
      expect(commentRootAuthor(untaggedNip22)).toBeNull();

      const untaggedHybrid = {...post, id: 'sc3', pubkey: 'u3', kind: 1,
        tags: [['t', 'stiq-comment']]} as Event;
      expect(commentRootAuthor(untaggedHybrid)).toBeNull();
    });
  });

  describe('commentParentAuthor', () => {
    it('reads the lowercase p tag for a kind-1111 comment', () => {
      const comment: Event = {...post, id: 'c1', pubkey: 'commenter', kind: 1111,
        tags: [['E', 'post1', '', 'author'], ['P', 'author'], ['e', 'c0', '', 'prev'], ['p', 'prev-author']]};
      expect(commentParentAuthor(comment)).toBe('prev-author');
    });

    it('reads the SECOND lowercase p tag for a nested hybrid reply (root and parent differ)', () => {
      const reply = {...post, id: 'sc2', pubkey: 'u2', kind: 1,
        tags: [
          ['e', 'post1', '', 'root'],
          ['e', 'sc1', '', 'reply'],
          ['p', 'author'], // root author
          ['p', 'u1'],     // parent (the comment) author
          ['t', 'stiq-comment'],
        ]} as Event;
      expect(commentParentAuthor(reply)).toBe('u1');
      expect(commentRootAuthor(reply)).toBe('author'); // sanity: root/parent authors genuinely differ
    });

    it('top-level hybrid reply (parent === root, real buildNoteComment shape): only one p tag, parent author = root author', () => {
      // Exercises the ACTUAL builder, not a hand-rolled tag list, to pin the finding that
      // buildNoteComment omits the second 'p' tag whenever parent.pubkey === root.pubkey — which
      // includes every genuine top-level comment (parent is literally the root).
      const root: EventRef = {id: 'post1', pubkey: 'author', kind: 1};
      const unsigned = buildNoteComment('hi', root, root);
      const pTags = unsigned.tags.filter(t => t[0] === 'p');
      expect(pTags).toHaveLength(1); // confirms the single-p-tag finding
      const ev: Event = {...unsigned, id: 'sc-top', pubkey: 'commenter', sig: 's'};
      expect(commentParentAuthor(ev)).toBe('author'); // parent IS root here, so this is correct
      expect(commentParentAuthor(ev)).toBe(commentRootAuthor(ev));
    });

    it('nested hybrid reply where the parent comment is authored by the root author: also collapses to one p tag', () => {
      // buildNoteComment keys the second 'p' push on pubkey equality, not id equality — so a NESTED
      // reply (parent.id !== root.id) whose parent happens to be authored by the root author ALSO
      // only emits one 'p' tag. commentParentAuthor must still resolve it correctly from that one tag.
      const root: EventRef = {id: 'post1', pubkey: 'author', kind: 1};
      const parentComment: EventRef = {id: 'sc1', pubkey: 'author', kind: 1}; // same author as root
      const unsigned = buildNoteComment('nested', root, parentComment);
      const pTags = unsigned.tags.filter(t => t[0] === 'p');
      expect(pTags).toHaveLength(1); // still collapses — id differs but pubkey doesn't
      const ev: Event = {...unsigned, id: 'sc-nested', pubkey: 'commenter', sig: 's'};
      expect(commentParentAuthor(ev)).toBe('author');
    });

    it('returns null for a non-comment kind-1 note', () => {
      expect(commentParentAuthor(post)).toBeNull();
    });

    it('returns null for an untagged comment', () => {
      const untaggedNip22: Event = {...post, id: 'c2', pubkey: 'commenter', kind: 1111, tags: []};
      expect(commentParentAuthor(untaggedNip22)).toBeNull();

      const untaggedHybrid = {...post, id: 'sc3', pubkey: 'u3', kind: 1,
        tags: [['t', 'stiq-comment']]} as Event;
      expect(commentParentAuthor(untaggedHybrid)).toBeNull();
    });
  });
});
