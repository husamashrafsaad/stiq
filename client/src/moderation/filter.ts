/**
 * Client-side moderation filtering (PLAN.md §3.4 / Step 9).
 *
 * Append-only: the relay never deletes posts. Before rendering, the client hides any post
 * that has a matching kind-1984 report from a hardcoded moderator. The Moderation Log
 * inverts this — it shows exactly those hidden posts, attributed to the moderator npub that
 * hid each. Reports from non-moderators are ignored.
 */
import {nip19} from 'nostr-tools';
import type {Event} from 'nostr-tools/pure';
import {Kind} from '../nostr/events';
import type {EventStore} from '../nostr/store';
import {isModerator} from './moderators';
import {reportedPostId} from './report';
import {isStiqComment} from '../feed/comments';

export interface ModerationEntry {
  /** The hidden post. */
  post: Event;
  /** The moderator report that hid it. */
  report: Event;
  /** The moderator's hex pubkey and npub (for attribution in the log). */
  moderatorPubkey: string;
  moderatorNpub: string;
}

export interface ModeratedFeed {
  /** Posts to render in the main feed (newest first). */
  visible: Event[];
  /** Hidden posts and who hid them (newest post first). */
  moderationLog: ModerationEntry[];
}

/**
 * Map of postId -> the earliest valid moderator report hiding it. Only reports signed by a
 * hardcoded moderator count.
 */
export function moderatorReportsByPost(
  reports: Event[],
  npubs?: readonly string[],
): Map<string, Event> {
  const byPost = new Map<string, Event>();
  for (const report of reports) {
    if (report.kind !== Kind.Report || !isModerator(report.pubkey, npubs)) {
      continue;
    }
    const postId = reportedPostId(report);
    if (!postId) {
      continue;
    }
    const existing = byPost.get(postId);
    if (!existing || report.created_at < existing.created_at) {
      byPost.set(postId, report);
    }
  }
  return byPost;
}

/** Split posts into the visible feed and the moderation log. */
export function filterFeed(
  posts: Event[],
  reports: Event[],
  npubs?: readonly string[],
): ModeratedFeed {
  const reportsByPost = moderatorReportsByPost(reports, npubs);
  const visible: Event[] = [];
  const moderationLog: ModerationEntry[] = [];

  for (const post of posts) {
    const report = reportsByPost.get(post.id);
    if (report) {
      moderationLog.push({
        post,
        report,
        moderatorPubkey: report.pubkey,
        moderatorNpub: nip19.npubEncode(report.pubkey),
      });
    } else {
      visible.push(post);
    }
  }

  visible.sort((a, b) => b.created_at - a.created_at);
  moderationLog.sort((a, b) => b.post.created_at - a.post.created_at);
  return {visible, moderationLog};
}

/** Build the moderated feed straight from the cache (posts + reports). */
export function buildModeratedFeed(store: EventStore, npubs?: readonly string[]): ModeratedFeed {
  // Exclude hybrid kind-1 'stiq-comment' notes — they are comments, not feed posts.
  const raw = store
    .query({kinds: [Kind.Post, Kind.Article, Kind.Poll]})
    .filter(ev => !isStiqComment(ev));
  // NIP-23 articles are addressable (replaceable by author+d): keep only the latest per
  // coordinate so an edited article doesn't appear twice.
  const latestArticle = new Map<string, Event>();
  const posts: Event[] = [];
  for (const ev of raw) {
    if (ev.kind === Kind.Article) {
      const d = ev.tags.find(t => t[0] === 'd')?.[1] ?? '';
      const coord = `${ev.pubkey}:${d}`;
      const prev = latestArticle.get(coord);
      if (!prev || ev.created_at > prev.created_at) latestArticle.set(coord, ev);
    } else {
      posts.push(ev);
    }
  }
  posts.push(...latestArticle.values());
  const reports = store.query({kinds: [Kind.Report]});
  return filterFeed(posts, reports, npubs);
}
