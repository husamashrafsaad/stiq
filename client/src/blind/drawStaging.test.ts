import {InMemorySecureStorage} from '../keys/keystore';
import {saveDrawMarker, loadDrawMarker, clearDrawMarker} from './drawStaging';
import type {DrawMarker} from './drawExchange';
import type {Event} from 'nostr-tools/pure';

function fakeRequestEvent(id: string): Event {
  return {
    id,
    pubkey: 'a'.repeat(64),
    created_at: 0,
    kind: 9024,
    tags: [],
    content: 'cipher',
    sig: 'b'.repeat(128),
  };
}

function marker(overrides: Partial<DrawMarker> = {}): DrawMarker {
  return {
    schemaV: 1,
    credId: 'cred-1',
    epoch: 5,
    purpose: 'post',
    reqHash: 'hash-1',
    issuerPublicKey: 'ISSUER',
    organizerPubkey: 'c'.repeat(64),
    requestEvent: fakeRequestEvent('req-1'),
    replyPubkey: 'd'.repeat(64),
    respConvKey: 'Y29udmtleQ==',
    items: [{prepared: 'cA==', blinded: 'Yg==', blindingSecret: 'aQ==', secret: 'cQ=='}],
    savedAt: 1000,
    ...overrides,
  };
}

describe('drawStaging', () => {
  it('round-trips a marker: save then load returns an equal record', async () => {
    const storage = new InMemorySecureStorage();
    const m = marker();
    await saveDrawMarker(storage, 'slot-1', 'post', m);
    const loaded = await loadDrawMarker(storage, 'slot-1', 'post');
    expect(loaded).toEqual(m);
  });

  it('loads null when no marker was ever staged', async () => {
    const storage = new InMemorySecureStorage();
    expect(await loadDrawMarker(storage, 'slot-1', 'post')).toBeNull();
  });

  it('clear removes the marker so a later load sees null', async () => {
    const storage = new InMemorySecureStorage();
    await saveDrawMarker(storage, 'slot-1', 'post', marker());
    await clearDrawMarker(storage, 'slot-1', 'post');
    expect(await loadDrawMarker(storage, 'slot-1', 'post')).toBeNull();
  });

  it('a second save overwrites the first (cap-adjustment rebuild semantics)', async () => {
    const storage = new InMemorySecureStorage();
    await saveDrawMarker(storage, 'slot-1', 'post', marker({epoch: 5, reqHash: 'first'}));
    await saveDrawMarker(storage, 'slot-1', 'post', marker({epoch: 5, reqHash: 'second'}));
    const loaded = await loadDrawMarker(storage, 'slot-1', 'post');
    expect(loaded?.reqHash).toBe('second');
  });

  it('isolates markers by namespace (per-account siloing — never leak across slots)', async () => {
    const storage = new InMemorySecureStorage();
    await saveDrawMarker(storage, 'slotA', 'post', marker({credId: 'A'}));
    expect(await loadDrawMarker(storage, 'slotB', 'post')).toBeNull();
    expect((await loadDrawMarker(storage, 'slotA', 'post'))?.credId).toBe('A');
  });

  it('isolates markers by purpose (post / space-write / read draws run independently)', async () => {
    const storage = new InMemorySecureStorage();
    await saveDrawMarker(storage, 'slot-1', 'post', marker({credId: 'POST'}));
    await saveDrawMarker(storage, 'slot-1', 'space-write', marker({credId: 'SPACE'}));
    expect((await loadDrawMarker(storage, 'slot-1', 'post'))?.credId).toBe('POST');
    expect((await loadDrawMarker(storage, 'slot-1', 'space-write'))?.credId).toBe('SPACE');
    // Clearing one purpose's marker must not disturb a sibling purpose's marker under the same slot.
    await clearDrawMarker(storage, 'slot-1', 'post');
    expect(await loadDrawMarker(storage, 'slot-1', 'post')).toBeNull();
    expect((await loadDrawMarker(storage, 'slot-1', 'space-write'))?.credId).toBe('SPACE');
  });

  it('treats a corrupt/malformed record as no marker rather than throwing', async () => {
    const storage = new InMemorySecureStorage();
    await storage.setItem('stiq.wallet.drawMarker.post.slot-1', '{not json');
    expect(await loadDrawMarker(storage, 'slot-1', 'post')).toBeNull();
    await storage.setItem('stiq.wallet.drawMarker.post.slot-1', JSON.stringify({credId: 'x'})); // missing fields
    expect(await loadDrawMarker(storage, 'slot-1', 'post')).toBeNull();
  });

  it('the default namespace ("") is distinct from a named one', async () => {
    const storage = new InMemorySecureStorage();
    await saveDrawMarker(storage, '', 'post', marker({credId: 'UNNAMESPACED'}));
    expect(await loadDrawMarker(storage, 'slot-1', 'post')).toBeNull();
    expect((await loadDrawMarker(storage, '', 'post'))?.credId).toBe('UNNAMESPACED');
  });
});
