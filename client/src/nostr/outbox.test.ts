import {Outbox} from './outbox';
import {InMemorySecureStorage} from '../keys/keystore';
import type {Event} from 'nostr-tools/pure';

function evt(id: string): Event {
  return {id, pubkey: 'p', created_at: 1, kind: 1, tags: [], content: '', sig: 's'} as Event;
}

describe('Outbox', () => {
  it('tracks pending → sent and drops acknowledged events', async () => {
    const box = new Outbox();
    await box.add(evt('a'));
    expect(box.statuses().get('a')).toBe('pending');
    expect(box.unsent().map(e => e.id)).toEqual(['a']);

    await box.markSent('a');
    expect(box.has('a')).toBe(false);
    expect(box.unsent()).toEqual([]);
    expect(box.statuses().size).toBe(0);
  });

  it('marks failures and keeps them for retry', async () => {
    const box = new Outbox();
    await box.add(evt('a'));
    await box.markFailed('a');
    expect(box.statuses().get('a')).toBe('failed');
    expect(box.unsent().map(e => e.id)).toEqual(['a']); // still retryable
  });

  it('persists across a reload (crash recovery)', async () => {
    const storage = new InMemorySecureStorage();
    const box = new Outbox(storage);
    await box.add(evt('a'));
    await box.markFailed('a');

    const reloaded = new Outbox(storage);
    await reloaded.load();
    expect(reloaded.statuses().get('a')).toBe('failed');
    expect(reloaded.unsent().map(e => e.id)).toEqual(['a']);
  });
});
