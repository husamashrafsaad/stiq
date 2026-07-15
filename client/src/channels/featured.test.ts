import {resolveFeatured, featuredGlyph} from './featured';
import type {Channel} from './channels';
import type {GroupState} from './groups';
import type {FeaturedSpace} from '../moderation/organizerConfig';

const OWNER = 'a'.repeat(64);
const COORD = `30311:${OWNER}:general`;

function channel(over: Partial<Channel> = {}): Channel {
  return {id: COORD, owner: OWNER, name: 'General', ...over} as Channel;
}
function group(over: Partial<GroupState> = {}): GroupState {
  return {id: 'g1', name: 'Team', closed: false, private: false, ...over} as GroupState;
}

describe('resolveFeatured', () => {
  it('returns [] for an absent or empty featured list', () => {
    expect(resolveFeatured(undefined, [], [])).toEqual([]);
    expect(resolveFeatured([], [channel()], [group()])).toEqual([]);
  });

  it("renders the OWNER's live name, not the organizer's snapshot", () => {
    // The organizer curated this row when the channel was still called "Old name". The owner has
    // since renamed it; the rail must follow the owner.
    const featured: FeaturedSpace[] = [{ref: COORD, type: 'channel', name: 'Old name'}];
    const [row] = resolveFeatured(featured, [channel({name: 'Renamed by owner'})], []);
    expect(row!.name).toBe('Renamed by owner');
    expect(row!.reachable).toBe(true);
  });

  it("keeps the organizer's label alongside the owner's name", () => {
    const featured: FeaturedSpace[] = [{ref: COORD, type: 'channel', label: 'Start here'}];
    const [row] = resolveFeatured(featured, [channel()], []);
    expect(row).toMatchObject({name: 'General', label: 'Start here'});
  });

  it("preserves the organizer's order exactly", () => {
    const c2 = `30311:${OWNER}:second`;
    const featured: FeaturedSpace[] = [
      {ref: 'g1', type: 'group'},
      {ref: c2, type: 'channel'},
      {ref: COORD, type: 'channel'},
    ];
    const rows = resolveFeatured(featured, [channel(), channel({id: c2, name: 'Second'})], [group()]);
    expect(rows.map(r => r.name)).toEqual(['Team', 'Second', 'General']);
  });

  it('falls back to the snapshot name and marks unreachable for an off-firehose group', () => {
    // A non-member has no 39000 for a featured private group — the row still renders, but the
    // caller needs to know it can't be opened yet.
    const featured: FeaturedSpace[] = [{ref: 'g-private', type: 'group', name: 'Organizers'}];
    const [row] = resolveFeatured(featured, [], []);
    expect(row).toMatchObject({name: 'Organizers', reachable: false});
  });

  it('degrades to a type stand-in when neither live metadata nor a snapshot exists', () => {
    const rows = resolveFeatured(
      [{ref: 'g-x', type: 'group'}, {ref: 'c-x', type: 'channel'}],
      [],
      [],
    );
    expect(rows.map(r => r.name)).toEqual(['Group', 'Channel']);
    expect(rows.every(r => !r.reachable)).toBe(true);
  });

  it('distinguishes an open community from an owner-voiced channel', () => {
    const rows = resolveFeatured(
      [{ref: COORD, type: 'channel'}],
      [channel({openCommunity: true})],
      [],
    );
    expect(rows[0]!.kind).toBe('open');
    expect(rows[0]!.glyph).toBe(featuredGlyph('open'));
  });

  it('narrows group kinds, with private winning over closed and broadcast', () => {
    const featured: FeaturedSpace[] = [
      {ref: 'g-open', type: 'group'},
      {ref: 'g-closed', type: 'group'},
      {ref: 'g-priv', type: 'group'},
      {ref: 'g-bc', type: 'group'},
    ];
    const groups = [
      group({id: 'g-open'}),
      group({id: 'g-closed', closed: true}),
      group({id: 'g-priv', private: true, closed: true, broadcast: true}),
      group({id: 'g-bc', broadcast: true}),
    ];
    expect(resolveFeatured(featured, [], groups).map(r => r.kind)).toEqual([
      'group',
      'group-closed',
      'group-private',
      'group-broadcast',
    ]);
  });

  it('gives every kind a distinct glyph', () => {
    const kinds = ['channel', 'open', 'group', 'group-closed', 'group-private', 'group-broadcast'] as const;
    const glyphs = kinds.map(featuredGlyph);
    expect(new Set(glyphs).size).toBe(kinds.length);
  });
});
