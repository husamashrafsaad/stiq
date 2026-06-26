import {nip19} from 'nostr-tools';
import type {Event} from 'nostr-tools/pure';
import {InMemoryEventStore} from '../nostr/store';
import {Kind} from '../nostr/events';
import {
  currentModerators,
  currentLimits,
  ORGANIZER_D_MODERATORS,
  ORGANIZER_D_LIMITS,
} from './organizerConfig';

const ORGANIZER_HEX = 'a'.repeat(64);
const ORGANIZER_NPUB = nip19.npubEncode(ORGANIZER_HEX);
const MOD_A = 'b'.repeat(64);
const MOD_B = 'c'.repeat(64);

let seq = 0;
function appData(
  pubkey: string,
  d: string,
  tags: string[][],
  content = '',
  created_at = ++seq,
): Event {
  return {
    id: `${d}-${created_at}-${pubkey.slice(0, 4)}`,
    pubkey,
    kind: Kind.AppData,
    created_at,
    tags: [['d', d], ...tags],
    content,
    sig: '',
  };
}

describe('organizerConfig — roster', () => {
  it('returns undefined when no organizer is configured', () => {
    const store = new InMemoryEventStore();
    expect(currentModerators(store, undefined)).toBeUndefined();
  });

  it('returns undefined when the organizer has published no roster', () => {
    const store = new InMemoryEventStore();
    expect(currentModerators(store, ORGANIZER_NPUB)).toBeUndefined();
  });

  it('reads moderator pubkeys from the latest roster as npubs', () => {
    const store = new InMemoryEventStore();
    store.save(appData(ORGANIZER_HEX, ORGANIZER_D_MODERATORS, [['p', MOD_A]], '', 1));
    store.save(
      appData(ORGANIZER_HEX, ORGANIZER_D_MODERATORS, [['p', MOD_A], ['p', MOD_B]], '', 2),
    );
    const mods = currentModerators(store, ORGANIZER_NPUB);
    expect(mods).toEqual([nip19.npubEncode(MOD_A), nip19.npubEncode(MOD_B)]);
  });

  it('ignores a roster signed by a non-organizer (grant withdrawn / impostor)', () => {
    const store = new InMemoryEventStore();
    store.save(appData(MOD_A, ORGANIZER_D_MODERATORS, [['p', MOD_B]]));
    expect(currentModerators(store, ORGANIZER_NPUB)).toBeUndefined();
  });
});

describe('organizerConfig — limits', () => {
  it('parses a full limits policy', () => {
    const store = new InMemoryEventStore();
    store.save(
      appData(
        ORGANIZER_HEX,
        ORGANIZER_D_LIMITS,
        [],
        JSON.stringify({
          posts: {daily: 20, weekly: 100, monthly: 300},
          comments: {daily: 100},
          dm_global_per_min: 60,
          exempt_moderators: true,
        }),
      ),
    );
    const limits = currentLimits(store, ORGANIZER_NPUB);
    expect(limits?.posts).toEqual({daily: 20, weekly: 100, monthly: 300});
    expect(limits?.comments).toEqual({daily: 100, weekly: undefined, monthly: undefined});
    expect(limits?.dmGlobalPerMin).toBe(60);
    expect(limits?.exemptModerators).toBe(true);
  });

  it('tolerates malformed JSON', () => {
    const store = new InMemoryEventStore();
    store.save(appData(ORGANIZER_HEX, ORGANIZER_D_LIMITS, [], 'not json'));
    expect(currentLimits(store, ORGANIZER_NPUB)).toBeUndefined();
  });
});
