/**
 * Polls (NIP-88).
 *
 * A poll is a kind-1068 event: content holds the question, and each choice is an
 * `["option", "<id>", "<label>"]` tag. `["polltype", "singlechoice"|"multiplechoice"]`
 * sets the vote mode and an optional `["endsAt", "<unix>"]` closes voting.
 *
 * A vote is a kind-1018 event: `["e", "<pollId>"]` references the poll and one
 * `["response", "<optionId>"]` tag per chosen option. One vote per pubkey — the
 * latest response by created_at wins.
 */
import type {Event} from '../nostr/events';
import {Kind} from '../nostr/events';
import type {UnsignedEvent} from '../keys/keystore';

export type PollType = 'singlechoice' | 'multiplechoice';

export interface PollOption {
  id: string;
  label: string;
}

export interface Poll {
  id: string;
  pubkey: string;
  question: string;
  options: PollOption[];
  type: PollType;
  endsAt?: number;
  createdAt: number;
}

export interface PollResults {
  /** Votes per option id. */
  counts: Record<string, number>;
  /** Total distinct voters counted. */
  total: number;
  /** The viewer's chosen option ids, if they voted. */
  myResponse?: string[];
  /** Whether voting has closed (endsAt in the past). */
  closed: boolean;
}

/** Parse a kind-1068 event into a Poll, or null if malformed. */
export function parsePoll(event: Event): Poll | null {
  if (event.kind !== Kind.Poll) return null;
  const options: PollOption[] = [];
  for (const t of event.tags) {
    if (t[0] === 'option' && t[1]) options.push({id: t[1], label: t[2] ?? t[1]});
  }
  if (options.length < 2) return null;
  const typeTag = event.tags.find(t => t[0] === 'polltype')?.[1];
  const type: PollType = typeTag === 'multiplechoice' ? 'multiplechoice' : 'singlechoice';
  const endsAtRaw = event.tags.find(t => t[0] === 'endsAt')?.[1];
  const endsAt = endsAtRaw ? Number(endsAtRaw) : undefined;
  return {
    id: event.id,
    pubkey: event.pubkey,
    question: event.content,
    options,
    type,
    endsAt: endsAt && Number.isFinite(endsAt) ? endsAt : undefined,
    createdAt: event.created_at,
  };
}

let optionCounter = 0;
/** Generate a short, unique option id. */
export function newOptionId(): string {
  optionCounter += 1;
  return `${Date.now().toString(36)}${optionCounter.toString(36)}`;
}

/** Build an unsigned kind-1068 poll event. */
export function buildPoll(
  question: string,
  options: PollOption[],
  type: PollType,
  endsAt?: number,
): UnsignedEvent {
  const tags: string[][] = [['polltype', type]];
  for (const o of options) tags.push(['option', o.id, o.label]);
  if (endsAt) tags.push(['endsAt', String(Math.floor(endsAt))]);
  return {kind: Kind.Poll, content: question, tags, created_at: Math.floor(Date.now() / 1000)};
}

/** Build an unsigned kind-1018 vote referencing a poll, one `response` tag per chosen option. */
export function buildPollVote(pollId: string, optionIds: string[]): UnsignedEvent {
  const tags: string[][] = [['e', pollId]];
  for (const id of optionIds) tags.push(['response', id]);
  return {kind: Kind.PollResponse, content: '', tags, created_at: Math.floor(Date.now() / 1000)};
}

/**
 * Tally votes for a poll. Keeps only the latest kind-1018 per voter; for single-choice polls
 * a voter's first response option is counted, for multiple-choice all of their options count.
 */
export function tallyVotes(
  poll: Poll,
  responses: Event[],
  viewerPubkey?: string,
): PollResults {
  const validIds = new Set(poll.options.map(o => o.id));
  // Keep the latest response per voter.
  const latestByVoter = new Map<string, Event>();
  for (const r of responses) {
    if (r.kind !== Kind.PollResponse) continue;
    const refsPoll = r.tags.some(t => t[0] === 'e' && t[1] === poll.id);
    if (!refsPoll) continue;
    // Respect the deadline: votes after endsAt don't count.
    if (poll.endsAt && r.created_at > poll.endsAt) continue;
    const prev = latestByVoter.get(r.pubkey);
    if (!prev || r.created_at > prev.created_at) latestByVoter.set(r.pubkey, r);
  }

  const counts: Record<string, number> = {};
  for (const o of poll.options) counts[o.id] = 0;
  let total = 0;
  let myResponse: string[] | undefined;

  for (const [voter, r] of latestByVoter) {
    let chosen = r.tags.filter(t => t[0] === 'response' && validIds.has(t[1] ?? '')).map(t => t[1]!);
    if (chosen.length === 0) continue;
    if (poll.type === 'singlechoice') chosen = [chosen[0]!];
    for (const id of chosen) counts[id] = (counts[id] ?? 0) + 1;
    total += 1;
    if (viewerPubkey && voter === viewerPubkey) myResponse = chosen;
  }

  const closed = poll.endsAt ? Math.floor(Date.now() / 1000) > poll.endsAt : false;
  return {counts, total, myResponse, closed};
}
