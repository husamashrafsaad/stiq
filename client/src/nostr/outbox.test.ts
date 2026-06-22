import {Outbox} from './outbox';
import {InMemorySecureStorage} from '../keys/keystore';
import type {Event} from 'nostr-tools/pure';

function evt(id: string): Event {
  return {id, pubkey: 'p', created_at: 1, kind: 1, tags: [], content: '', sig: 's'} as Event;
}

describe('Outbox', () => {
  it('tracks sending → accepted → confirmed, and confirmed drops out of the retry set', async () => {
    const box = new Outbox();
    await box.add(evt('a'));
    expect(box.statuses().get('a')).toBe('sending');
    expect(box.unsent().map(e => e.id)).toEqual(['a']);

    await box.markAccepted('a');
    expect(box.statuses().get('a')).toBe('accepted');
    expect(box.unsent().map(e => e.id)).toEqual(['a']); // not delivered until echoed

    await box.markConfirmed('a');
    expect(box.statuses().get('a')).toBe('confirmed');
    expect(box.unsent()).toEqual([]); // delivered — no longer retried

    await box.remove('a');
    expect(box.has('a')).toBe(false);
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
