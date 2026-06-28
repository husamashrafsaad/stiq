import {
  DisplayNameStore,
  encodeNameHeader,
  decodeNameHeader,
  sanitizeName,
  MAX_DISPLAY_NAME,
} from './displayName';

const A = 'a'.repeat(64);
const B = 'b'.repeat(64);
const C = 'c'.repeat(64);

describe('name header', () => {
  it('round-trips a name + text', () => {
    const body = encodeNameHeader('hello world', 'Ada');
    const {name, text} = decodeNameHeader(body);
    expect(name).toBe('Ada');
    expect(text).toBe('hello world');
  });

  it('is a no-op when the name is empty', () => {
    expect(encodeNameHeader('hi', '')).toBe('hi');
    expect(decodeNameHeader('hi')).toEqual({text: 'hi'});
  });

  it('sanitizes control chars and clamps length', () => {
    expect(sanitizeName('Ada')).toBe('Ada');
    expect(sanitizeName('x'.repeat(100)).length).toBe(MAX_DISPLAY_NAME);
  });

  it('a header injected mid-text is NOT decoded (only a leading header counts)', () => {
    expect(decodeNameHeader('hi nEve')).toEqual({text: 'hi nEve'});
  });
});

describe('DisplayNameStore — longest-held-wins', () => {
  it('learns a name and renders it for its owner', async () => {
    const s = new DisplayNameStore(null);
    await s.learn(A, 'Ada', 100);
    expect(s.nameFor(A)).toBe('Ada');
    expect(s.nameFor(B)).toBeUndefined();
  });

  it('gives a clashed name to the earliest claimant; later claimant shows npub', async () => {
    const s = new DisplayNameStore(null);
    await s.learn(A, 'Ada', 100); // A claims first
    await s.learn(B, 'Ada', 200); // B claims the same name later
    expect(s.nameFor(A)).toBe('Ada');
    expect(s.nameFor(B)).toBeUndefined();
    expect(s.ownerOf('Ada')).toBe(A);
  });

  it('ownership is order-independent (B learned before A still loses)', async () => {
    const s = new DisplayNameStore(null);
    await s.learn(B, 'Ada', 200); // learned first, but claimed later
    await s.learn(A, 'Ada', 100); // learned second, but claimed earlier
    expect(s.nameFor(A)).toBe('Ada');
    expect(s.nameFor(B)).toBeUndefined();
  });

  it('keeps only the earliest claim time when the same pubkey re-claims', async () => {
    const s = new DisplayNameStore(null);
    await s.learn(A, 'Ada', 300);
    await s.learn(A, 'Ada', 100); // earlier sighting wins
    await s.learn(B, 'Ada', 200);
    expect(s.nameFor(A)).toBe('Ada'); // A now beats B (100 < 200)
    expect(s.nameFor(B)).toBeUndefined();
  });

  it('frees a vacated name for the next-earliest claimant when the owner renames', async () => {
    const s = new DisplayNameStore(null);
    await s.learn(A, 'Ada', 100);
    await s.learn(B, 'Ada', 200); // B blocked by A
    expect(s.nameFor(B)).toBeUndefined();
    await s.learn(A, 'Bob', 300); // A abandons "Ada"
    expect(s.nameFor(A)).toBe('Bob');
    expect(s.nameFor(B)).toBe('Ada'); // B inherits the freed name
  });

  it('breaks exact-time ties deterministically by pubkey order', async () => {
    const s = new DisplayNameStore(null);
    await s.learn(C, 'Ada', 100);
    await s.learn(A, 'Ada', 100);
    expect(s.ownerOf('Ada')).toBe(A); // 'aaa…' < 'ccc…'
    expect(s.nameFor(C)).toBeUndefined();
  });

  it('persists and reloads the phonebook with claim times', async () => {
    const mem = new Map<string, string>();
    const storage = {
      getItem: async (k: string) => mem.get(k) ?? null,
      setItem: async (k: string, v: string) => void mem.set(k, v),
      removeItem: async (k: string) => void mem.delete(k),
    };
    const s1 = new DisplayNameStore(storage);
    await s1.load();
    await s1.learn(A, 'Ada', 100);
    await s1.learn(B, 'Ada', 200);
    await s1.flush(); // persist is debounced; force the write before reload

    const s2 = new DisplayNameStore(storage);
    await s2.load();
    expect(s2.nameFor(A)).toBe('Ada');
    expect(s2.nameFor(B)).toBeUndefined();
  });
});
