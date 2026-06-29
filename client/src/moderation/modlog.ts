/**
 * Unified moderation log (Phase D). Every moderator action — hiding a post, hiding a comment,
 * hiding a user, or restoring something — is recorded as a Nostr event (kind-1984 report /
 * restore, or kind-10000 mute list). This module reconstructs a flat, searchable, filterable
 * timeline of those actions from the cache, joining each action to the content it targeted.
 *
 * Pure functions over the EventStore — no UI, fully unit-testable.
 */
import {nip19} from 'nostr-tools';
import type {Event} from 'nostr-tools/pure';
import {Kind} from '../nostr/events';
import type {EventStore} from '../nostr/store';
import {moderatorPubkeySet} from './moderators';
import {reportedPostId, reportAction} from './report';
import {isStiqComment} from '../feed/comments';

export type ModAction = 'hide' | 'restore';
export type ModTargetType = 'post' | 'comment' | 'user';

export interface ModLogEntry {
  /** Stable id for list keys (the action event id + target). */
  key: string;
  action: ModAction;
  targetType: ModTargetType;
  /** The targeted event id (post/comment) or pubkey (user). */
  target: string;
  /** Author pubkey of the targeted content, when known (posts/comments). */
  targetAuthorPubkey?: string;
  /** Snapshot of the targeted content for display, when the target is cached. */
  targetContent?: string;
  moderatorPubkey: string;
  moderatorNpub: string;
  /** When the action was taken (unix seconds). */
  timestamp: number;
  /** Free-text reason / report type (kind-1984 content / e-tag type). */
  reason?: string;
  /** NIP-56 report-type keyword (the e-tag's 3rd element, e.g. "spam"), when present. Surfaced
   * as a flair tag in the log UI. Absent for restores and user (mute-list) actions. */
  reportType?: string;
}

/** A comment is either a kind-1111 event or a hybrid kind-1 'stiq-comment' note. */
function isComment(ev: Event): boolean {
  return ev.kind === Kind.Comment || isStiqComment(ev);
}

function targetTypeOf(store: EventStore, targetId: string): {type: ModTargetType; ev?: Event} {
  const ev = store.getById(targetId);
  if (!ev) return {type: 'post'}; // not cached — assume post; refined if we ever see it
  return {type: isComment(ev) ? 'comment' : 'post', ev};
}

/**
 * Build the full moderation-action log (newest first) from the cache. Includes only actions
 * signed by a current moderator (per `npubs`).
 */
export function buildModLog(store: EventStore, npubs?: readonly string[]): ModLogEntry[] {
  const mods = moderatorPubkeySet(npubs);
  const entries: ModLogEntry[] = [];

  // 1. kind-1984 reports/restores on posts & comments.
  for (const r of store.query({kinds: [Kind.Report]})) {
    if (!mods.has(r.pubkey)) continue;
    const targetId = reportedPostId(r);
    if (!targetId) continue;
    const {type, ev} = targetTypeOf(store, targetId);
    entries.push({
      key: `${r.id}:${targetId}`,
      action: reportAction(r),
      targetType: type,
      target: targetId,
      targetAuthorPubkey: ev?.pubkey,
      targetContent: ev?.content,
      moderatorPubkey: r.pubkey,
      moderatorNpub: nip19.npubEncode(r.pubkey),
      timestamp: r.created_at,
      reason: r.content || reportTypeOf(r),
      reportType: reportTypeOf(r),
    });
  }

  // 2. kind-10000 mute lists → one "hide user" entry per muted pubkey in the latest list.
  const latestMutePerMod = new Map<string, Event>();
  for (const ev of store.query({kinds: [Kind.MuteList]})) {
    if (!mods.has(ev.pubkey)) continue;
    const prev = latestMutePerMod.get(ev.pubkey);
    if (!prev || ev.created_at > prev.created_at) latestMutePerMod.set(ev.pubkey, ev);
  }
  for (const ev of latestMutePerMod.values()) {
    for (const t of ev.tags) {
      if (t[0] === 'p' && t[1]) {
        entries.push({
          key: `${ev.id}:${t[1]}`,
          action: 'hide',
          targetType: 'user',
          target: t[1],
          targetAuthorPubkey: t[1],
          moderatorPubkey: ev.pubkey,
          moderatorNpub: nip19.npubEncode(ev.pubkey),
          timestamp: ev.created_at,
        });
      }
    }
  }

  entries.sort((a, b) => b.timestamp - a.timestamp);
  return entries;
}

function reportTypeOf(report: Event): string | undefined {
  const e = report.tags.find(t => t[0] === 'e');
  return e?.[2];
}

export interface ModLogFilter {
  /** Free-text — matches target id, content, moderator npub, target author npub, reason. */
  search?: string;
  action?: ModAction;
  targetType?: ModTargetType;
  /** Restrict to a single moderator (hex pubkey). */
  moderatorPubkey?: string;
  /** Inclusive unix-second bounds. */
  since?: number;
  until?: number;
}

function matchesSearch(entry: ModLogEntry, q: string): boolean {
  const hay = [
    entry.target,
    entry.targetContent ?? '',
    entry.moderatorNpub,
    entry.reason ?? '',
    entry.reportType ?? '',
    entry.targetAuthorPubkey ? safeNpub(entry.targetAuthorPubkey) : '',
  ]
    .join(' ')
    .toLowerCase();
  return hay.includes(q);
}

function safeNpub(hex: string): string {
  try {
    return nip19.npubEncode(hex);
  } catch {
    return hex;
  }
}

/** Apply search + filters to a built log. Pure; does not re-query. */
export function filterModLog(entries: ModLogEntry[], filter: ModLogFilter): ModLogEntry[] {
  const q = filter.search?.trim().toLowerCase();
  return entries.filter(e => {
    if (filter.action && e.action !== filter.action) return false;
    if (filter.targetType && e.targetType !== filter.targetType) return false;
    if (filter.moderatorPubkey && e.moderatorPubkey !== filter.moderatorPubkey) return false;
    if (filter.since !== undefined && e.timestamp < filter.since) return false;
    if (filter.until !== undefined && e.timestamp > filter.until) return false;
    if (q && !matchesSearch(e, q)) return false;
    return true;
  });
}

/** The distinct moderators that appear in a built log (for a filter dropdown). */
export function moderatorsInLog(entries: ModLogEntry[]): {pubkey: string; npub: string}[] {
  const seen = new Map<string, string>();
  for (const e of entries) seen.set(e.moderatorPubkey, e.moderatorNpub);
  return [...seen].map(([pubkey, npub]) => ({pubkey, npub}));
}
