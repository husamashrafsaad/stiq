/**
 * Draft readiness + grouping — the Drafts screen's status chip must mirror the composer's
 * publish gate (same evaluatePost rules), and the list grouping must be deterministic.
 */
import type {Draft} from './drafts';
import {DEFAULT_POST_RULES, type PostRules} from './postRules';
import {
  draftBucket,
  draftCountLabel,
  draftKind,
  draftSnippet,
  draftStatus,
  draftWhen,
  filterDrafts,
  groupDrafts,
} from './draftStatus';

function mkDraft(over: Partial<Draft>): Draft {
  return {id: 'd1', title: '', content: 'hello world', tags: [], savedAt: 0, ...over};
}

// Rules resembling the design reference: notes ≤ 280 chars, articles ≥ 150 words + label.
const RULES: PostRules = {
  note: {min: 0, max: 280, labelRequired: false},
  article: {min: 150, max: 0, labelRequired: true},
  authorNoteMax: 280,
};

describe('draftKind / counts', () => {
  it('derives kind from the title, like the composer', () => {
    expect(draftKind(mkDraft({}))).toBe('note');
    expect(draftKind(mkDraft({title: 'A field guide'}))).toBe('article');
    expect(draftKind(mkDraft({title: '   '}))).toBe('note');
  });

  it('counts words for articles and chars for notes', () => {
    expect(draftCountLabel(mkDraft({content: 'one two three'}))).toBe('13 chars');
    expect(draftCountLabel(mkDraft({title: 'T', content: 'one two three'}))).toBe('3 words');
  });
});

describe('draftStatus', () => {
  it('marks a compliant note ready to publish', () => {
    expect(draftStatus(mkDraft({content: 'short note'}), RULES)).toEqual({
      level: 'ok',
      message: 'Ready to publish',
    });
  });

  it('warns with the overage when a note exceeds the cap', () => {
    const d = mkDraft({content: 'x'.repeat(292)});
    expect(draftStatus(d, RULES)).toEqual({level: 'warn', message: '12 over the 280 limit'});
  });

  it('warns with the missing word count for a short article', () => {
    const d = mkDraft({title: 'T', content: 'only five words are here'});
    expect(draftStatus(d, RULES)).toEqual({level: 'warn', message: '145 more words to publish'});
  });

  it('asks for a label once an article meets the length rule', () => {
    const d = mkDraft({title: 'T', content: Array(150).fill('w').join(' ')});
    expect(draftStatus(d, RULES)).toEqual({level: 'warn', message: 'Add a label to publish'});
    expect(draftStatus({...d, label: 'insight'}, RULES)).toEqual({
      level: 'ok',
      message: 'Ready to publish',
    });
  });

  it('prioritizes length over the label, like the composer hint order', () => {
    const d = mkDraft({title: 'T', content: 'too short'});
    expect(draftStatus(d, RULES).message).toBe('148 more words to publish');
  });

  it('warns on an empty draft instead of claiming it is publishable', () => {
    expect(draftStatus(mkDraft({content: '  '}), DEFAULT_POST_RULES)).toEqual({
      level: 'warn',
      message: 'Add some text to publish',
    });
  });

  it('does not hold a label-required rule against channel chat drafts', () => {
    const rules: PostRules = {...RULES, note: {min: 0, max: 280, labelRequired: true}};
    const chan = mkDraft({
      content: 'chat message',
      location: {kind: 'channel', channelId: 'c1', channelType: 'public', channelName: 'Relays'},
    });
    expect(draftStatus(chan, rules)).toEqual({level: 'ok', message: 'Ready to publish'});
    // …but the same note in the feed composer would need the label.
    expect(draftStatus(mkDraft({content: 'chat message'}), rules).message).toBe(
      'Add a label to publish',
    );
  });
});

describe('grouping + when', () => {
  const NOW = new Date(2026, 5, 20, 20, 0, 0).getTime(); // local Jun 20 2026, 20:00

  it('buckets by local calendar day and the trailing week', () => {
    expect(draftBucket(NOW - 2 * 3600_000, NOW)).toBe('Today');
    expect(draftBucket(NOW - 22 * 3600_000, NOW)).toBe('This week'); // yesterday
    expect(draftBucket(NOW - 5 * 86400_000, NOW)).toBe('This week');
    expect(draftBucket(NOW - 9 * 86400_000, NOW)).toBe('Older');
  });

  it('labels save times relative to now', () => {
    expect(draftWhen(NOW - 10_000, NOW)).toBe('Just now');
    expect(draftWhen(NOW - 35 * 60_000, NOW)).toBe('35m ago');
    expect(draftWhen(NOW - 2 * 3600_000, NOW)).toBe('2h ago');
    expect(draftWhen(NOW - 22 * 3600_000, NOW)).toBe('Yesterday');
    expect(draftWhen(NOW - 4 * 86400_000, NOW)).toBe('4d ago');
  });

  it('renders buckets in fixed order, newest first inside each, empty buckets omitted', () => {
    const a = mkDraft({id: 'a', savedAt: NOW - 3600_000});
    const b = mkDraft({id: 'b', savedAt: NOW - 60_000});
    const old = mkDraft({id: 'c', savedAt: NOW - 30 * 86400_000});
    const groups = groupDrafts([a, old, b], NOW);
    expect(groups.map(g => g.bucket)).toEqual(['Today', 'Older']);
    expect(groups.find(g => g.bucket === 'Today')?.drafts.map(d => d.id)).toEqual(['b', 'a']);
  });
});

describe('filterDrafts', () => {
  const note = mkDraft({id: 'n'});
  const article = mkDraft({id: 'a', title: 'T'});
  const chan = mkDraft({
    id: 'c',
    location: {kind: 'channel', channelId: 'c1', channelType: 'public', channelName: 'Relays'},
  });
  const all = [note, article, chan];

  it('selects by kind and by channel destination', () => {
    expect(filterDrafts(all, 'all').map(d => d.id)).toEqual(['n', 'a', 'c']);
    expect(filterDrafts(all, 'note').map(d => d.id)).toEqual(['n', 'c']);
    expect(filterDrafts(all, 'article').map(d => d.id)).toEqual(['a']);
    expect(filterDrafts(all, 'channel').map(d => d.id)).toEqual(['c']);
  });
});

describe('draftSnippet', () => {
  it('strips markdown chrome and collapses whitespace', () => {
    expect(draftSnippet('# Heading\n\nSome **bold** text with [a link](https://x.y).')).toBe(
      'Heading Some bold text with a link.',
    );
    expect(draftSnippet('look at nostr:nevent1qqsabc')).toBe('look at [reference]');
  });
});
