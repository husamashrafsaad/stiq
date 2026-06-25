import {buildPoll, buildPollVote, parsePoll, tallyVotes, newOptionId, type PollOption} from './polls';
import {Kind} from '../nostr/events';
import type {Event} from '../nostr/events';

function asEvent(partial: Partial<Event> & {kind: number; tags: string[][]; pubkey: string}): Event {
  return {
    id: Math.random().toString(36).slice(2),
    content: '',
    created_at: Math.floor(Date.now() / 1000),
    sig: '',
    ...partial,
  } as Event;
}

describe('polls', () => {
  const a: PollOption = {id: 'a', label: 'Apple'};
  const b: PollOption = {id: 'b', label: 'Banana'};

  it('builds and parses a poll round-trip', () => {
    const unsigned = buildPoll('Fruit?', [a, b], 'singlechoice');
    const ev = asEvent({...unsigned, pubkey: 'author', id: 'poll1'});
    const poll = parsePoll(ev)!;
    expect(poll).not.toBeNull();
    expect(poll.question).toBe('Fruit?');
    expect(poll.options.map(o => o.id)).toEqual(['a', 'b']);
    expect(poll.type).toBe('singlechoice');
  });

  it('rejects polls with fewer than two options', () => {
    const ev = asEvent({kind: Kind.Poll, pubkey: 'x', tags: [['option', 'a', 'A']]});
    expect(parsePoll(ev)).toBeNull();
  });

  it('counts the latest vote per voter (single choice)', () => {
    const unsigned = buildPoll('Fruit?', [a, b], 'singlechoice');
    const poll = parsePoll(asEvent({...unsigned, pubkey: 'author', id: 'poll1'}))!;
    const votes: Event[] = [
      asEvent({...buildPollVote('poll1', ['a']), pubkey: 'u1', created_at: 100}),
      asEvent({...buildPollVote('poll1', ['b']), pubkey: 'u1', created_at: 200}), // u1 changed mind
      asEvent({...buildPollVote('poll1', ['a']), pubkey: 'u2', created_at: 150}),
    ];
    const res = tallyVotes(poll, votes, 'u1');
    expect(res.counts).toEqual({a: 1, b: 1});
    expect(res.total).toBe(2);
    expect(res.myResponse).toEqual(['b']);
  });

  it('counts all chosen options for multiple choice', () => {
    const unsigned = buildPoll('Fruit?', [a, b], 'multiplechoice');
    const poll = parsePoll(asEvent({...unsigned, pubkey: 'author', id: 'poll2'}))!;
    const votes: Event[] = [
      asEvent({...buildPollVote('poll2', ['a', 'b']), pubkey: 'u1', created_at: 100}),
    ];
    const res = tallyVotes(poll, votes);
    expect(res.counts).toEqual({a: 1, b: 1});
    expect(res.total).toBe(1);
  });

  it('ignores votes after the deadline', () => {
    const unsigned = buildPoll('Fruit?', [a, b], 'singlechoice', 500);
    const poll = parsePoll(asEvent({...unsigned, pubkey: 'author', id: 'poll3'}))!;
    const votes: Event[] = [
      asEvent({...buildPollVote('poll3', ['a']), pubkey: 'u1', created_at: 400}),
      asEvent({...buildPollVote('poll3', ['b']), pubkey: 'u2', created_at: 600}), // too late
    ];
    const res = tallyVotes(poll, votes);
    expect(res.counts).toEqual({a: 1, b: 0});
    expect(res.total).toBe(1);
  });

  it('generates unique option ids', () => {
    expect(newOptionId()).not.toBe(newOptionId());
  });
});
