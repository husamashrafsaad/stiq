/**
 * Subscription planning — turns the local cache state into the set of REQ filters the
 * client opens on each (re)connect. Two goals beyond "get the events":
 *
 *  1. Incremental sync (speed + less server load): ask only for events `since` the cache
 *     high-water mark, so a warm cache replays nothing it already holds. A cold cache falls
 *     back to a bounded `limit` instead.
 *
 *  2. DM metadata privacy (PLAN.md §4): NIP-17 gift wraps (kind 1059) are tagged with the
 *     recipient's pubkey in `#p`. Asking the relay for `#p = me` is cheap but tells the relay
 *     which npub is checking its inbox. The hybrid plan scopes to the user's pubkey but mixes
 *     in rotating DECOY `#p` values — real member pubkeys harvested from feed authors, so each
 *     decoy returns plausible envelopes and the relay can't isolate the real query. When too
 *     few members are known to camouflage (cold start), it falls back to the unscoped firehose,
 *     which leaks nothing about the recipient.
 *
 * Pure and synchronous so it can run inside RelayClient's onOpen and be unit-tested without a
 * socket. Decoys re-roll on every call, so the cover set rotates per connection.
 */
import type {EventStore} from './store';
import type {Subscription, SubscriptionPlan} from './RelayClient';
import type {ReqFilter} from './protocol';
import {Kind} from './events';
import {pickRandom} from '../tor/bridges';
import {KIND_TAG_POLICY} from '../feed/tagPolicy';

/**
 * Feed kinds pulled incrementally on the main subscription (DMs handled separately). This MUST
 * cover every kind a member can publish as visible community content — otherwise one user's
 * posts of that kind never reach anyone else (the relay stores them, but no one ever REQs them).
 * Kept in sync with the render set in AppRuntime.FEED_KINDS and the ingest gate SUBSCRIBED_KINDS.
 * Voice kinds are kept as literals to avoid a feed/ → nostr/ import cycle (same as AppRuntime).
 */
export const FEED_KINDS = [
  Kind.Post, //          1     — notes + stiq-comment hybrid
  Kind.Reaction, //      7     — up/down votes + reactions
  Kind.Comment, //       1111  — NIP-22 comments
  Kind.Report, //        1984  — moderation reports / hides
  Kind.Article, //       30023 — titled long-form posts
  Kind.Poll, //          1068  — NIP-88 polls
  Kind.PollResponse, //  1018  — NIP-88 poll votes
  1222, //                     — KIND_VOICE_MESSAGE (NIP-A0) voice note
  1244, //                     — KIND_VOICE_COMMENT (NIP-A0) voice reply
  Kind.LiveChat, //      1311  — NIP-53 channel messages
  Kind.LiveActivity, //  30311 — NIP-53 channel definitions (open/visible by design)
];

/**
 * NIP-17 lets a gift wrap's `created_at` be back-dated up to ~2 days to obscure timing, so a
 * `since` derived from stored wraps must reach back at least that far or it would miss
 * legitimately-recent DMs. We subtract this fuzz window (plus the caller's overlap) for the DM
 * subscription only. Re-requested wraps dedupe on id.
 */
const DM_TIMESTAMP_FUZZ_SECONDS = 2 * 24 * 60 * 60;

/** Minimum real members needed before scoped+decoy cover is safe; below this, use firehose. */
const MIN_DECOY_POOL = 3;

export interface FeedAndDmPlanOptions {
  store: EventStore;
  /** The user's hex pubkey, or undefined when locked / not enrolled (then no DM sub). */
  getMyPubkey: () => string | undefined;
  /** Organizer Nostr pubkey; when set, subscribes to kind-30078 for live tag policy updates. */
  getOrganizerPubkey?: () => string | undefined;
  /** Cold-sync bound applied to the feed when the cache is empty. */
  feedLimit?: number;
  /** Seconds subtracted from the high-water mark to absorb relay lag / clock skew. */
  overlapSeconds?: number;
  /** Target number of decoy recipients mixed into the DM request (cover traffic). */
  decoyCount?: number;
  /** Test seam for deterministic decoy selection. Defaults to pickRandom. */
  sample?: <T>(arr: readonly T[], n: number) => T[];
  /**
   * Omit the feed subscription. Set when NIP-77 reconciliation handles the feed instead, so the
   * plan returns only the DM sub (the feed is synced via RelayClient's negentropy path).
   */
  omitFeed?: boolean;
}

const DEFAULT_OVERLAP_SECONDS = 300;
const DEFAULT_DECOY_COUNT = 4;
const DEFAULT_FEED_LIMIT = 500;

/**
 * Newest cached `created_at` for `kinds` minus `overlap`, or undefined for a cold cache.
 */
export function highWaterSince(
  store: EventStore,
  kinds: number[],
  overlapSeconds: number,
): number | undefined {
  const latest = store.latestCreatedAt(kinds);
  if (latest === undefined) {
    return undefined;
  }
  return Math.max(0, latest - overlapSeconds);
}

/**
 * Distinct feed-author pubkeys (excluding the user) usable as DM cover-traffic decoys. These
 * are members the relay already knows posted, so querying their inbox is indistinguishable
 * from a real query.
 */
export function decoyPool(store: EventStore, exclude: string | undefined): string[] {
  const seen = new Set<string>();
  for (const post of store.query({kinds: [Kind.Post]})) {
    if (post.pubkey !== exclude) {
      seen.add(post.pubkey);
    }
  }
  return [...seen];
}

/**
 * The legacy incremental feed filter: ask only for events `since` the cache high-water mark, or
 * a bounded `limit` on a cold cache. Shared by the plan and the NIP-77 fallback so they can't
 * drift apart.
 */
export function buildFeedFilter(
  store: EventStore,
  overlapSeconds = DEFAULT_OVERLAP_SECONDS,
  feedLimit = DEFAULT_FEED_LIMIT,
): ReqFilter {
  const filter: ReqFilter = {kinds: FEED_KINDS};
  const since = highWaterSince(store, FEED_KINDS, overlapSeconds);
  if (since !== undefined) {
    filter.since = since;
  } else {
    filter.limit = feedLimit;
  }
  return filter;
}

/**
 * Build a plan with a single incremental feed subscription plus, when enrolled, a DM
 * subscription that is either scoped+decoyed (warm, enough members known) or an unscoped
 * firehose (cold, can't camouflage yet). With `omitFeed`, the feed sub is dropped (NIP-77
 * reconciliation handles the feed instead).
 */
export function createFeedAndDmPlan(opts: FeedAndDmPlanOptions): SubscriptionPlan {
  const overlap = opts.overlapSeconds ?? DEFAULT_OVERLAP_SECONDS;
  const feedLimit = opts.feedLimit ?? DEFAULT_FEED_LIMIT;
  const decoyCount = opts.decoyCount ?? DEFAULT_DECOY_COUNT;
  const sample = opts.sample ?? pickRandom;

  return () => {
    const subs: Subscription[] = [];

    // 1. Feed: incremental since, or bounded on a cold cache (unless NIP-77 owns the feed).
    if (!opts.omitFeed) {
      subs.push({subId: 'feed', filter: buildFeedFilter(opts.store, overlap, feedLimit)});
    }

    // 2. DMs: only when we know who we are.
    const me = opts.getMyPubkey();
    if (me) {
      const dmFilter: Subscription['filter'] = {kinds: [Kind.GiftWrap]};
      const dmSince = highWaterSince(opts.store, [Kind.GiftWrap], overlap + DM_TIMESTAMP_FUZZ_SECONDS);
      if (dmSince !== undefined) {
        dmFilter.since = dmSince;
      }
      const pool = decoyPool(opts.store, me);
      if (pool.length >= MIN_DECOY_POOL && decoyCount > 0) {
        // Vary the decoy count (half..full) so the cover set size isn't a constant either.
        const jittered = decoyCount - Math.floor(Math.random() * Math.ceil(decoyCount / 2));
        const decoys = sample(pool, Math.max(1, jittered));
        // Shuffle so the user's own pubkey isn't always first in the #p list.
        dmFilter['#p'] = sample([me, ...decoys], decoys.length + 1);
      }
      // else: too few members to hide among — leave #p unset (privacy-preserving firehose).
      subs.push({subId: 'dm', filter: dmFilter});
    }

    // 3. Self lists: fetch the user's own NIP-51 list events (bookmarks, subscriptions, mutes)
    //    so they sync from the relay on reconnect.
    if (me) {
      subs.push({
        subId: 'self-lists',
        filter: {
          kinds: [Kind.ChannelSubscriptions, Kind.Bookmarks, Kind.MuteList],
          authors: [me],
          limit: 10,
        },
      });
    }

    // 3b. Private-space E2E key deliveries (kind 30079) addressed to me: a rotated/delivered space
    //     key arrives wrapped to my pubkey. Scoped by `#p == me` so the relay only carries my own
    //     deliveries; AppRuntime.handleIncomingEvent unwraps + stores them. since-bounded so a
    //     reconnect doesn't re-stream every historical delivery.
    if (me) {
      const keyFilter: Subscription['filter'] = {kinds: [Kind.SpaceKeyDelivery], '#p': [me]};
      const keySince = highWaterSince(opts.store, [Kind.SpaceKeyDelivery], overlap);
      if (keySince !== undefined) keyFilter.since = keySince;
      subs.push({subId: 'space-keys', filter: keyFilter});
    }

    // 4. Organizer config: fetch the organizer's kind-30078 events for live updates. The
    //    organizer publishes several addressable docs under this kind, one per `d` tag —
    //    stiq:moderators, stiq:limits, stiq:tag-policy, stiq:labels, stiq:post-rules,
    //    stiq:reasons, … A bare limit:1 would only return whichever was published most recently,
    //    so the others (notably the moderator roster) would never reach members — moderation
    //    wouldn't propagate. Fetch enough to cover all current addressable docs (the relay keeps
    //    the latest per d), with headroom for new config types.
    const organizerPubkey = opts.getOrganizerPubkey?.();
    if (organizerPubkey) {
      subs.push({
        subId: 'org-config',
        filter: {kinds: [KIND_TAG_POLICY], authors: [organizerPubkey], limit: 30},
      });
    }

    return subs;
  };
}
