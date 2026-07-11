import {nip19} from 'nostr-tools';
import type {Event} from 'nostr-tools/pure';
import {InMemoryEventStore} from '../nostr/store';
import {Kind} from '../nostr/events';
import {
  currentModerators,
  currentLimits,
  currentStoragePolicy,
  toRetentionPolicy,
  ORGANIZER_D_MODERATORS,
  ORGANIZER_D_LIMITS,
  ORGANIZER_D_STORAGE,
} from './organizerConfig';
import {REACTION_RETENTION, TIMELINE_RETENTION} from '../nostr/sqliteStore';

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

describe('organizerConfig — storage policy (T16 stiq:storage)', () => {
  it('returns undefined with no organizer and with no published stiq:storage doc', () => {
    const store = new InMemoryEventStore();
    expect(currentStoragePolicy(store, undefined)).toBeUndefined();
    expect(currentStoragePolicy(store, ORGANIZER_NPUB)).toBeUndefined();
  });

  it('parses the compact wire keys {rc,tc,ma,cr}', () => {
    const store = new InMemoryEventStore();
    store.save(
      appData(ORGANIZER_HEX, ORGANIZER_D_STORAGE, [], JSON.stringify({rc: 500, tc: 400, ma: 30, cr: true})),
    );
    expect(currentStoragePolicy(store, ORGANIZER_NPUB)).toEqual({
      reactionCap: 500,
      timelineCap: 400,
      maxAgeDays: 30,
      collapseReplaceable: true,
    });
  });

  it('drops negative / non-numeric caps via the num() guard and defaults cr to false', () => {
    const store = new InMemoryEventStore();
    // rc negative, tc a string, ma NaN (JSON-serialized to null) → all dropped; cr absent → false.
    store.save(
      appData(ORGANIZER_HEX, ORGANIZER_D_STORAGE, [], JSON.stringify({rc: -5, tc: 'x', ma: NaN})),
    );
    expect(currentStoragePolicy(store, ORGANIZER_NPUB)).toEqual({
      reactionCap: undefined,
      timelineCap: undefined,
      maxAgeDays: undefined,
      collapseReplaceable: false,
    });
  });

  it('ignores a stiq:storage doc signed by a non-organizer', () => {
    const store = new InMemoryEventStore();
    store.save(appData(MOD_A, ORGANIZER_D_STORAGE, [], JSON.stringify({tc: 100})));
    expect(currentStoragePolicy(store, ORGANIZER_NPUB)).toBeUndefined();
  });

  it('tolerates malformed JSON', () => {
    const store = new InMemoryEventStore();
    store.save(appData(ORGANIZER_HEX, ORGANIZER_D_STORAGE, [], 'not json'));
    expect(currentStoragePolicy(store, ORGANIZER_NPUB)).toBeUndefined();
  });
});

describe('organizerConfig — toRetentionPolicy (StoragePolicy → RetentionPolicy mapping)', () => {
  it('returns {} for an absent policy (pure store defaults)', () => {
    expect(toRetentionPolicy(undefined)).toEqual({});
  });

  it('clamps caps up to the low-storage floor (min 200)', () => {
    expect(toRetentionPolicy({reactionCap: 10, timelineCap: 50})).toEqual({
      reactionCap: 200,
      timelineCap: 200,
    });
  });

  it('caps at the default ceiling so a policy can only shrink, never grow', () => {
    expect(toRetentionPolicy({reactionCap: 999999, timelineCap: 999999})).toEqual({
      reactionCap: REACTION_RETENTION,
      timelineCap: TIMELINE_RETENTION,
    });
  });

  it('passes a mid-range cap through unchanged', () => {
    expect(toRetentionPolicy({reactionCap: 1000, timelineCap: 800})).toEqual({
      reactionCap: 1000,
      timelineCap: 800,
    });
  });

  it('converts maxAgeDays → maxAgeSeconds (×86400) only for a positive bound', () => {
    expect(toRetentionPolicy({maxAgeDays: 30})).toEqual({maxAgeSeconds: 30 * 86400});
    expect(toRetentionPolicy({maxAgeDays: 0})).toEqual({}); // 0 = no age bound
  });

  it('passes collapseReplaceable through (both values)', () => {
    expect(toRetentionPolicy({collapseReplaceable: true})).toEqual({collapseReplaceable: true});
    expect(toRetentionPolicy({collapseReplaceable: false})).toEqual({collapseReplaceable: false});
  });

  it('maps a full policy end to end', () => {
    expect(
      toRetentionPolicy({reactionCap: 500, timelineCap: 400, maxAgeDays: 14, collapseReplaceable: true}),
    ).toEqual({
      reactionCap: 500,
      timelineCap: 400,
      maxAgeSeconds: 14 * 86400,
      collapseReplaceable: true,
    });
  });
});
