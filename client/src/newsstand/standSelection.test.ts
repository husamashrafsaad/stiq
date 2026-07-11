import {selectStand, selectStandFull, newestIssue, pickSlot, MAX_STAND} from './standSelection';
import type {Cadence, Issue, Publication, Subscription} from './types';

function issue(over: Partial<Issue> & {id: string; issuer: string; publishedAt: number}): Issue {
  return {
    label: 'L',
    title: 'T',
    cover: {template: 'plain-letter', params: {}},
    transport: 'onion',
    bundle: {size: 100, sha256: 'a'.repeat(64), entry: 'index.html'},
    sig: 'sig',
    ...over,
  };
}

function pub(pubkey: string, cadence: Cadence): Publication {
  return {pubkey, name: pubkey, cadence, transports: ['onion']};
}

function subs(entries: Record<string, Subscription>): Record<string, Subscription> {
  return entries;
}

describe('newestIssue (total order)', () => {
  it('picks highest publishedAt', () => {
    const a = issue({id: 'a', issuer: 'x', publishedAt: 10});
    const b = issue({id: 'b', issuer: 'x', publishedAt: 20});
    expect(newestIssue([a, b])?.id).toBe('b');
  });
  it('breaks ties by lowest id', () => {
    const a = issue({id: 'zzz', issuer: 'x', publishedAt: 10});
    const b = issue({id: 'aaa', issuer: 'x', publishedAt: 10});
    expect(newestIssue([a, b])?.id).toBe('aaa');
  });
  it('returns null for empty', () => {
    expect(newestIssue([])).toBeNull();
  });
});

describe('pickSlot pace=latest', () => {
  it('returns newest unfiled', () => {
    const p = pub('x', 'weekly');
    const cs = [issue({id: 'a', issuer: 'x', publishedAt: 1}), issue({id: 'b', issuer: 'x', publishedAt: 2})];
    expect(pickSlot(p, cs, 'latest', 100)?.id).toBe('b');
  });
});

describe('pickSlot pace=monthly', () => {
  const p = pub('x', 'weekly'); // weekly issuer: monthly pace should REQUIRE a month marker

  it('picks the month-marked candidate', () => {
    const marked = issue({id: 'm', issuer: 'x', publishedAt: 5, prominence: {period: 'month', periodKey: '2026-07'}});
    const plain = issue({id: 'n', issuer: 'x', publishedAt: 9});
    expect(pickSlot(p, [marked, plain], 'monthly', 100)?.id).toBe('m');
  });

  it('does NOT deliver a newer unmarked issue when a weekly issuer has no month marker and no period elapsed', () => {
    const plain = issue({id: 'n', issuer: 'x', publishedAt: 95});
    expect(pickSlot(p, [plain], 'monthly', 100)).toBeNull();
  });

  it('falls back to newest when a full month elapsed with no marker (anti-starvation)', () => {
    const old = issue({id: 'o', issuer: 'x', publishedAt: 1});
    // now far past old + 30d
    expect(pickSlot(p, [old], 'monthly', 1 + 31 * 86400)?.id).toBe('o');
  });

  it('anti-starve keys off the OLDEST unread, not the newest (S2): weekly issuer, monthly pace, no marker', () => {
    // A publisher more frequent than the pace always has a FRESH newest issue, so a newest-based
    // time fallback could never fire → permanent empty slot. Keying off the oldest fixes it.
    const oldIssue = issue({id: 'old', issuer: 'x', publishedAt: 100});
    const freshIssue = issue({id: 'fresh', issuer: 'x', publishedAt: 100 + 40 * 86400});
    const now = 100 + 40 * 86400 + 10; // newest is 10s old; oldest is 40 days old
    expect(pickSlot(p, [oldIssue, freshIssue], 'monthly', now)?.id).toBe('fresh');
  });
});

describe('pickSlot cadence fallback', () => {
  it('monthly issuer with monthly pace delivers newest (cadence no more frequent than pace)', () => {
    const p = pub('x', 'monthly');
    const cs = [issue({id: 'a', issuer: 'x', publishedAt: 1}), issue({id: 'b', issuer: 'x', publishedAt: 2})];
    expect(pickSlot(p, cs, 'monthly', 100)?.id).toBe('b');
  });
  it('weekly issuer with weekly pace delivers newest (== latest)', () => {
    const p = pub('x', 'weekly');
    const cs = [issue({id: 'a', issuer: 'x', publishedAt: 1}), issue({id: 'b', issuer: 'x', publishedAt: 2})];
    expect(pickSlot(p, cs, 'weekly', 100)?.id).toBe('b');
  });
});

describe('selectStand', () => {
  const px = pub('x', 'weekly');
  const py = pub('y', 'monthly');

  it('one slot per subscribed publication, filed excluded, newest-first', () => {
    const issues = [
      issue({id: 'x1', issuer: 'x', publishedAt: 10}),
      issue({id: 'x2', issuer: 'x', publishedAt: 20}),
      issue({id: 'y1', issuer: 'y', publishedAt: 30}),
    ];
    const out = selectStand({
      publications: [px, py],
      subscriptions: subs({x: {subscribed: true, pace: 'latest'}, y: {subscribed: true, pace: 'latest'}}),
      issues,
      read: ['x2'], // newest x filed → x falls back to x1
      now: 100,
    });
    expect(out.map(s => s.issue.id)).toEqual(['y1', 'x1']);
  });

  it('skips unsubscribed publications', () => {
    const issues = [issue({id: 'x1', issuer: 'x', publishedAt: 10})];
    const out = selectStand({
      publications: [px],
      subscriptions: subs({x: {subscribed: false, pace: 'latest'}}),
      issues,
      read: [],
      now: 100,
    });
    expect(out).toHaveLength(0);
  });

  it('caps at MAX_STAND', () => {
    const pubs: Publication[] = [];
    const issues: Issue[] = [];
    const s: Record<string, Subscription> = {};
    for (let i = 0; i < MAX_STAND + 3; i++) {
      const k = `p${i}`;
      pubs.push(pub(k, 'weekly'));
      s[k] = {subscribed: true, pace: 'latest'};
      issues.push(issue({id: `${k}i`, issuer: k, publishedAt: i}));
    }
    const full = selectStandFull({publications: pubs, subscriptions: s, issues, read: [], now: 100});
    const capped = selectStand({publications: pubs, subscriptions: s, issues, read: [], now: 100});
    expect(full.length).toBe(MAX_STAND + 3);
    expect(capped.length).toBe(MAX_STAND);
    // newest-first: p7 (publishedAt 7) leads
    expect(capped[0]!.issue.id).toBe(`p${MAX_STAND + 2}i`);
  });
});
