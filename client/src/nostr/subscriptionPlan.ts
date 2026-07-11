/**
 * Subscription planning — turns the local cache state into the set of REQ filters the
 * client opens on each (re)connect. Two goals beyond "get the events":
 *
 *  1. The standing live feed REQ is LIMIT-ONLY, never `since`-bounded (see {@link buildLiveFeedFilter}).
 *     khatru (the relay this client targets) applies the REQ filter's `since` to EVERY
 *     live-broadcast event, not just the initial stored-event page (khatru's listener.go applies
 *     go-nostr filter matching uniformly) — so a since-bounded standing REQ would silently DROP
 *     newly-published events whose `created_at` happens to fall below the connect-time `since`:
 *     back-dated blind posts (created_at fuzzed backward — see blindPost.ts), a resent/delayed
 *     post, or ordinary clock skew. A Nostr REQ with a `since`/`limit` returns its initial page and
 *     then STAYS OPEN, streaming every new matching event as it's published — that live tail is the
 *     feed's only delivery mechanism, so it must never be omitted, and it must never risk dropping
 *     a live event by carrying a `since`. Incremental catch-up (asking only for what a warm cache
 *     is missing) still happens — via {@link buildFeedFilter} — but ONLY in the NIP-77
 *     reconciliation / gap-repair pass and in `requestOlder` scroll-back, where a `since`/`until`
 *     window is applied to a ONE-SHOT historical query, not to a subscription that stays open for
 *     future broadcasts. An optional NIP-77 reconciliation (RelayClient's `negentropy` option,
 *     gated by config's NEGENTROPY_SYNC) runs ADDITIONALLY on a warm cache, on its OWN subId,
 *     purely as a gap-repair pass — never in place of the live `feed` sub.
 *
 *  2. Identity-scoped privacy (PLAN.md §4): several subscriptions are inherently tied to the
 *     member's real npub — the DM inbox (gift wraps, kind 1059, tagged `#p == me`), the NIP-51
 *     self-lists (`authors == me`), and private-space key deliveries (kind 30079, `#p == me`).
 *     Asking the relay for any of these unscoped-to-me tells it which npub is behind the
 *     connection — and this is the SAME connection blind posts are published on, so the relay
 *     could otherwise link a member's real identity to their throwaway-key posts (audit #1).
 *     Every such subscription therefore carries a SHARED per-identity DECOY cover set: `me` mixed
 *     with member pubkeys harvested from feed authors, so `me` is one of k+1 candidates. The set
 *     is DETERMINISTIC per identity (not re-rolled per connection), so a relay logging the
 *     #p/authors arrays across reconnects sees a constant set and cannot isolate `me` by
 *     intersection (audit #19); it uses no Math.random, so there is no PRNG state to reconstruct
 *     and replay (audit #25). The decoy CANDIDATE pool is also FROZEN per identity (S6): decoys are
 *     ranked over a one-time snapshot, never the live (growing) feed-author set, so cover-set
 *     membership can't drift as new authors arrive — otherwise a relay intersecting the arrays
 *     across pool growth could subtract the drifting decoys and re-isolate the invariant `me`. When
 *     too few members are known to camouflage (cold start), each sub falls back to a form that still
 *     never pins `me` (unscoped firehose, or omitted).
 *
 * Pure and synchronous so it can run inside RelayClient's onOpen and be unit-tested without a
 * socket. The cover set is stable across reconnects for a given identity AND as the live
 * feed-author pool grows (the decoy candidate pool is frozen — S6).
 */
import type {EventStore} from './store';
import {warnKindDrift, type Subscription, type SubscriptionPlan} from './RelayClient';
import type {ReqFilter} from './protocol';
import {Kind} from './events';
import {
  FEED_KINDS,
  SUBSCRIBED_KINDS,
  KIND_VOICE_MESSAGE,
  KIND_VOICE_COMMENT,
  KIND_PICTURE,
} from '../contracts';
import {KIND_TAG_POLICY} from '../feed/tagPolicy';
import {D_IDENTITY_PROFILE} from '../profile/identityDoc';
import {COLD_FEED_LIMIT} from '../config';

/**
 * Feed content kinds pulled incrementally on the main subscription (DMs handled separately). This
 * MUST cover every kind a member can publish as visible community content — otherwise one user's
 * posts of that kind never reach anyone else (the relay stores them, but no one ever REQs them).
 * The canonical list now lives in the contract module ({@link ../contracts}); the ingest gate
 * SUBSCRIBED_KINDS is derived from it there, and the render/store-read set AppRuntime.FEED_KINDS is
 * being reconciled to it separately. Re-exported here so existing importers keep referencing it via
 * this module.
 */
export {FEED_KINDS};

/**
 * The MEDIA-heavy feed kinds excluded from the low-bandwidth text-only reconcile: NIP-A0 voice note
 * (1222) / voice reply (1244) and the Stiq Pictures pixel-art kind (30351). Derived from the contract
 * constants (never bare literals). 30351 is not currently in FEED_KINDS, so filtering it is a defensive
 * no-op that stays correct if a dedicated picture event is later added to the feed.
 */
const TEXT_ONLY_EXCLUDED_KINDS: readonly number[] = [
  KIND_VOICE_MESSAGE,
  KIND_VOICE_COMMENT,
  KIND_PICTURE,
];

/**
 * FEED_KINDS with the media-heavy kinds removed — the kind set the LOW-BANDWIDTH degraded reconcile
 * uses (gated behind SYNC_LOW_BANDWIDTH at the App.tsx call site) so a metered / slow Tor circuit
 * fetches text posts/comments/reactions/reports/articles/polls/channel-messages FIRST and defers the
 * large voice/picture events. Kept text: Post(1)/Reaction(7)/Comment(1111)/Report(1984)/spend-witness
 * (1986)/Article(30023)/Poll(1068)/PollResponse(1018)/LiveChat(1311)/LiveActivity(30311).
 *
 * FEED_KINDS itself is UNCHANGED — this is a DERIVED subset. Both the wire reconcile filter and the
 * getItems snapshot must use this identical set in lockstep (see {@link buildReconcileFilter}'s `kinds`
 * override) or the two sides fingerprint different universes. NEW and currently UNUSED until App.tsx
 * wiring flips SYNC_LOW_BANDWIDTH (a later subtask), so introducing it changes no runtime behavior.
 */
export const TEXT_ONLY_FEED_KINDS: number[] = FEED_KINDS.filter(
  k => !TEXT_ONLY_EXCLUDED_KINDS.includes(k),
);

/**
 * NIP-17 lets a gift wrap's `created_at` be back-dated up to ~2 days to obscure timing, so a
 * `since` derived from stored wraps must reach back at least that far or it would miss
 * legitimately-recent DMs. We subtract this fuzz window (plus the caller's overlap) for the DM
 * subscription only.
 *
 * This window CANNOT safely shrink: because a wrap's timestamp is randomized, a genuinely-new DM
 * can arrive with a created_at up to 2 days old, and a narrower `since` would skip it. The cost of
 * re-streaming the window on every reconnect is now bandwidth-only, not CPU: RelayClient.ingest()
 * dedupes on store.has(id) BEFORE the schnorr verify (audit #17), so a re-delivered wrap already in
 * the cache is dropped without re-verifying. (A full NIP-77 reconciliation of kind 1059 would remove
 * even the bandwidth cost, but that is out of scope here.)
 */
const DM_TIMESTAMP_FUZZ_SECONDS = 2 * 24 * 60 * 60;

/** Minimum real members needed before scoped+decoy cover is safe; below this, use firehose. */
const MIN_DECOY_POOL = 3;

/**
 * Largest FROZEN decoy candidate snapshot kept per identity (S6). Decoys are ranked/selected from
 * this frozen snapshot rather than the live feed-author set, so cover-set membership can't drift as
 * new authors arrive. Capped so a large warm cache doesn't freeze (or persist) thousands of pubkeys;
 * the relay only ever sees the `count` selected decoys, so a bigger frozen pool buys no extra cover.
 */
const FROZEN_DECOY_POOL_MAX = 32;

/**
 * Module-scoped fallback store for the frozen per-identity decoy snapshot (S6), keyed by `me`. Lives
 * in module scope so the snapshot outlives the fresh plan closure App.tsx builds on every RelayClient
 * reconnect (each reconnect calls createFeedAndDmPlan anew). Callers can pass `frozenDecoyStore` to
 * extend stability across app restarts via secure/local storage.
 */
const frozenDecoyPools = new Map<string, readonly string[]>();

export interface FeedAndDmPlanOptions {
  store: EventStore;
  /** The user's hex pubkey, or undefined when locked / not enrolled (then no DM sub). */
  getMyPubkey: () => string | undefined;
  /** Organizer Nostr pubkey; when set, subscribes to kind-30078 for live tag policy updates. */
  getOrganizerPubkey?: () => string | undefined;
  /** Cold-sync bound applied to the feed when the cache is empty. */
  feedLimit?: number;
  /** Cold-sync bound applied to the self identity-enc firehose when no decoy cover is available. */
  selfProfileLimit?: number;
  /** Seconds subtracted from the high-water mark to absorb relay lag / clock skew. */
  overlapSeconds?: number;
  /** Target number of decoy recipients mixed into the DM request (cover traffic). */
  decoyCount?: number;
  /** Maximum gift wraps delivered in one history page. */
  dmPageSize?: number;
  /** Cooperative pause between older gift-wrap pages. */
  dmPageDelayMs?: number;
  /**
   * Test seam for decoy selection. When set, it selects both the decoys and the array order; the
   * production default is a deterministic, per-identity keyed selection (no Math.random, stable
   * across reconnects — see buildCoverSet).
   */
  sample?: <T>(arr: readonly T[], n: number) => T[];
  /**
   * Persistence seam for the FROZEN per-identity decoy snapshot (S6). When provided, the frozen
   * candidate pool survives app restarts — wire it to secure/local storage so cover-set membership
   * is stable across restarts, not just reconnects. `load` returns the stored snapshot for `me` (or
   * undefined if none frozen yet); `save` persists a freshly-frozen snapshot. When omitted, the
   * snapshot lives in module scope and stays stable across reconnects within one process. Also a
   * test seam for isolating the frozen store per test.
   */
  frozenDecoyStore?: {
    load: (me: string) => readonly string[] | undefined;
    save: (me: string, decoys: readonly string[]) => void;
  };
  /**
   * The relay's advertised allow-list (`caps.allowedKinds`). A GETTER because caps are negotiated
   * once per (re)connect — after this plan is built — so it must be read live when the plan runs. Used
   * only to WARN (never reject) when the client's firehose kinds drift from what the relay serves
   * (C6). Absent / caps fallback (a superset of the client's kinds) → no warning, unchanged behaviour.
   */
  getAllowedKinds?: () => readonly number[];
  /**
   * Durable feed-state snapshot floor (T16-S3): a per-kind high-water map (from feedSnapshot.ts)
   * seeded on cold boot so an aggressive compaction that age-expired a low-volume kind's only rows
   * can't drop the incremental `since` back to the cold horizon and re-stream a large window over
   * Tor. Threaded into the since-derived subscriptions via {@link highWaterSince} (the floor only
   * ever RAISES `since` and only for kinds actually present in the snapshot). Omitted ⇒ byte-identical
   * to today; the standing live feed REQ stays limit-only regardless (it never carries a `since`).
   */
  snapshotHighWater?: Record<number, number>;
}

const DEFAULT_OVERLAP_SECONDS = 300;
const DEFAULT_DECOY_COUNT = 4;
/** Cold-sync bound for the feed. Sourced from config so the feed REQ, a fresh group's chat
 * resubscription, and the older-page primitive all default to the same "latest ~50" shape. */
const DEFAULT_FEED_LIMIT = COLD_FEED_LIMIT;
const DEFAULT_DM_PAGE_SIZE = 25;
const DEFAULT_DM_PAGE_DELAY_MS = 50;
/**
 * Cold-sync bound for the self identity-enc firehose. On a fresh device (empty cache, no cover yet)
 * the self-profile sub can't be author-scoped without leaking `me`, so it firehoses every member's
 * identity-enc profile bounded by this limit and adopts only the one that decrypts (ours). The bound
 * must be generous enough to include our own profile among the newest-per-author the relay returns —
 * kind-30078 identity-enc is one-per-author (addressable/replaceable), so this covers communities up
 * to ~this many members; once feed authors arrive the reliable author-scoped warm path takes over.
 */
const DEFAULT_SELF_PROFILE_LIMIT = 500;

/**
 * Newest cached `created_at` for `kinds` minus `overlap`, or undefined for a cold cache.
 *
 * `snapshotHighWater` (T16-S3, optional) is a durable per-kind floor: when aggressive compaction
 * (COMPACTION_V2) age-expires a low-volume kind's ONLY cached rows, the live store high-water would
 * drop back to the cold horizon and re-stream a large window over Tor. Flooring `latest` at the
 * snapshot's recorded high-water for any of `kinds` prevents that regression. It only ever RAISES
 * `latest` (max), and is entirely inert when omitted (the default path is byte-identical).
 */
export function highWaterSince(
  store: EventStore,
  kinds: number[],
  overlapSeconds: number,
  snapshotHighWater?: Record<number, number>,
): number | undefined {
  let latest = store.latestCreatedAt(kinds);
  if (snapshotHighWater) {
    for (const kind of kinds) {
      const snap = snapshotHighWater[kind];
      if (snap !== undefined && (latest === undefined || snap > latest)) {
        latest = snap;
      }
    }
  }
  if (latest === undefined) {
    return undefined;
  }
  return Math.max(0, latest - overlapSeconds);
}

/**
 * NIP-29 group chat kinds (message / thread root / reply). Reactions (kind 7) are intentionally
 * EXCLUDED from the high-water calculation: kind 7 is shared with the feed, so the store's global
 * kind-7 high-water mark is polluted by feed reactions and would produce a `since` far newer than
 * the group's own reaction history — silently dropping older group reactions on resubscribe.
 */
const GROUP_CHAT_KINDS = [9, 11, 12];

/**
 * Incremental `since` for a single group's chat resubscription: the newest cached chat message
 * (kinds 9/11/12) tagged with this `#h` group id, minus `overlapSeconds`, or undefined when we
 * hold no chat for it yet (a fresh device must still receive the full history). Computed PER GROUP
 * (not a global chat high-water mark) so a quiet group can't inherit an active group's newer HWM
 * and miss its own backlog. Re-requested messages within the overlap dedupe on id in ingest().
 */
export function groupChatSince(
  store: EventStore,
  groupId: string,
  overlapSeconds: number,
): number | undefined {
  let latest: number | undefined;
  for (const kind of GROUP_CHAT_KINDS) {
    for (const ev of store.query({kinds: [kind]})) {
      // `#h` scopes the event to its group; skip chat belonging to other joined groups.
      if (ev.tags.some(t => t[0] === 'h' && t[1] === groupId)) {
        if (latest === undefined || ev.created_at > latest) latest = ev.created_at;
      }
    }
  }
  return latest === undefined ? undefined : Math.max(0, latest - overlapSeconds);
}

/**
 * Incremental `since` for the self identity-enc profile resubscription: the newest cached
 * kind-30078 `d="identity-enc"` event authored by `me`, minus `overlapSeconds`, or undefined when
 * we hold none yet (a fresh device must still pull the full profile). Scoped to `me` — NOT a global
 * kind-30078 high-water — because kind 30078 also carries identity beacons / space-settings /
 * org-config whose newer timestamps would otherwise push `since` past our own not-yet-adopted
 * profile and silently skip it on backfill (same pollution hazard groupChatSince avoids for kind 7).
 * Only our own profile is ever adopted (adoptEncryptedProfile decrypts self-ciphertext), so bounding
 * to our own last profile never excludes a strictly-newer one.
 */
export function selfProfileSince(
  store: EventStore,
  me: string,
  overlapSeconds: number,
): number | undefined {
  let latest: number | undefined;
  for (const ev of store.query({kinds: [Kind.AppData]})) {
    if (ev.pubkey !== me) continue;
    if (!ev.tags.some(t => t[0] === 'd' && t[1] === D_IDENTITY_PROFILE)) continue;
    if (latest === undefined || ev.created_at > latest) latest = ev.created_at;
  }
  return latest === undefined ? undefined : Math.max(0, latest - overlapSeconds);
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
 * The historical/incremental feed filter: ask only for events `since` the cache high-water mark,
 * or a bounded `limit` on a cold cache. This is NOT used for the standing live feed REQ (see
 * {@link buildLiveFeedFilter} for why) — it now serves only ONE-SHOT historical queries: the
 * NIP-77 reconciliation window/fallback filter (RelayClient) and getItems' recent-delta window
 * (App.tsx), where a `since` bound is safe because the query terminates rather than staying open
 * for future broadcasts.
 */
export function buildFeedFilter(
  store: EventStore,
  overlapSeconds = DEFAULT_OVERLAP_SECONDS,
  feedLimit = DEFAULT_FEED_LIMIT,
  snapshotHighWater?: Record<number, number>,
): ReqFilter {
  const filter: ReqFilter = {kinds: FEED_KINDS};
  const since = highWaterSince(store, FEED_KINDS, overlapSeconds, snapshotHighWater);
  if (since !== undefined) {
    filter.since = since;
  } else {
    filter.limit = feedLimit;
  }
  return filter;
}

/**
 * Rolling floor for a routine (watermarked) reconcile: never reconcile further back than this many
 * seconds ago, even if the persisted watermark is older. Bounds the fingerprint universe a warm
 * refresh touches so routine syncs stay a small recent window rather than the full cold horizon. A
 * one-week floor absorbs a device that's been offline for days without re-reconciling the whole
 * history. (T10 — negentropy Tor-RTT tuning; gated behind SYNC_TOR_TUNING at the App.tsx call site.)
 */
export const SYNC_ROUTINE_WINDOW_SECONDS = 7 * 24 * 60 * 60;

/**
 * The routine reconcile-window filter (NIP-77 gap-repair) — like {@link buildFeedFilter} it is a
 * ONE-SHOT historical query (never the standing live REQ), but it bounds routine refreshes to a
 * recent window instead of the full cold horizon so a warm sync costs fewer Tor round-trips.
 *
 * Logic:
 *   - Base filter is `{kinds: FEED_KINDS}`.
 *   - `hw` is the cache high-water `since` (undefined on a cold cache).
 *   - When a `watermarkSince` is supplied (the persisted per-community reconcile watermark): use
 *     `max(watermarkSince - overlap, hw ?? 0)` and clamp it UP to the rolling-window floor
 *     (`now - windowSeconds`) so the window is at most `windowSeconds` wide; assign `filter.since`.
 *   - No watermark but a warm store (`hw` defined): `filter.since = hw` — identical to buildFeedFilter.
 *   - No watermark AND cold store: `filter.limit = feedLimit` — identical to buildFeedFilter cold,
 *     preserving today's cold-cache behavior.
 * NEVER sets both `since` and `limit`.
 *
 * The optional `kinds` override (default FEED_KINDS) drives BOTH the wire filter's `kinds` AND the
 * high-water computation, so the low-bandwidth path can pass {@link TEXT_ONLY_FEED_KINDS} and keep the
 * two sides reconciling the identical universe (the getItems snapshot at the App.tsx call site MUST be
 * given the SAME kind set — a bound mismatch would corrupt the round).
 *
 * NEW and currently UNUSED (App.tsx wiring is a later subtask): buildFeedFilter stays the negFallback
 * regression firewall, so introducing this changes no runtime behavior until it is wired behind the
 * SYNC_TOR_TUNING flag.
 */
export function buildReconcileFilter(
  store: EventStore,
  opts: {
    overlapSeconds?: number;
    feedLimit?: number;
    watermarkSince?: number;
    windowSeconds?: number;
    kinds?: number[];
    /** T16-S3 durable snapshot floor — never let the reconcile `since` regress below a compaction-
     *  blanked kind's last-known high-water (see {@link highWaterSince}). Inert when omitted. */
    snapshotHighWater?: Record<number, number>;
  },
): ReqFilter {
  const overlap = opts.overlapSeconds ?? DEFAULT_OVERLAP_SECONDS;
  const feedLimit = opts.feedLimit ?? DEFAULT_FEED_LIMIT;
  const windowSeconds = opts.windowSeconds ?? SYNC_ROUTINE_WINDOW_SECONDS;
  const kinds = opts.kinds ?? FEED_KINDS;

  const filter: ReqFilter = {kinds};
  const hw = highWaterSince(store, kinds, overlap, opts.snapshotHighWater);

  if (opts.watermarkSince !== undefined) {
    let since = Math.max(opts.watermarkSince - overlap, hw ?? 0);
    // Clamp UP to the rolling-window floor: a watermark older than the window still only reconciles
    // the last `windowSeconds`, never the whole backlog.
    const windowFloor = Math.floor(Date.now() / 1000) - windowSeconds;
    since = Math.max(since, windowFloor);
    filter.since = since;
  } else if (hw !== undefined) {
    // Warm store, no watermark yet: same incremental `since` as buildFeedFilter.
    filter.since = hw;
  } else {
    // True cold cache (no watermark AND no stored high-water): bounded page, exactly like
    // buildFeedFilter cold. Never both since + limit.
    filter.limit = feedLimit;
  }
  return filter;
}

/**
 * The standing LIVE feed REQ filter — deliberately LIMIT-ONLY, never `since`-bounded.
 *
 * WHY: khatru (the relay this client targets) applies the REQ filter's `since` to every
 * live-broadcast event, not only the initial backlog page it replays on subscribe (listener.go
 * runs the same go-nostr filter.go matching for both) — so a `since` on this subscription would
 * silently DROP any newly-published event whose `created_at` falls below the connect-time
 * `since`. That happens more than in theory:
 *   - blind posts intentionally back-date `created_at` by up to BLIND_TS_BUCKET_SECONDS
 *     (see blindPost.ts) as a timing-correlation defense;
 *   - a post can be resent/delayed (queued while offline, retried after a failed publish);
 *   - ordinary clock skew between the poster's device and the relay.
 * Any of these can land a live, brand-new event at a `created_at` under `since`, and khatru would
 * never forward it to this connection — a silent drop, not a delay, since the REQ stays open and
 * won't re-offer it later.
 *
 * Time-windowing (incremental `since` / bounded scroll-back `until`) still exists — it belongs
 * ONLY to the NIP-77 gap-repair pass and `requestOlder` history paging (both one-shot historical
 * queries, not a subscription kept open for future events). See {@link buildFeedFilter} for that.
 */
export function buildLiveFeedFilter(feedLimit = DEFAULT_FEED_LIMIT): ReqFilter {
  return {kinds: FEED_KINDS, limit: feedLimit};
}

/**
 * Deterministic 32-bit FNV-1a of a string. NOT a security hash — used only to RANK decoy
 * candidates by a key that depends on the member's own pubkey, so the ranking is stable across
 * reconnects yet not reproducible by a relay that does not know `me`.
 */
function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * Build the SHARED per-identity cover set `[me, ...decoys]` for the npub-scoped subscriptions
 * (audit #1/#19/#25).
 *
 * The decoys are a STABLE subset of `pool` selected by ranking each candidate on fnv1a(me|candidate)
 * and taking the lowest `count`. Because the selection depends only on `me` and the pool — never on
 * Math.random or a per-connection draw — the same cover set accompanies `me` on every reconnect, so a
 * relay intersecting the #p/authors arrays across reconnects recovers the whole set, not just `me`
 * (audit #19), and there is no reconstructible PRNG state to replay (audit #25). The final order is
 * likewise keyed so `me` is not pinned to index 0. The same set is reused for the DM, self-lists and
 * space-key subs on one connection, so intersecting those subs against each other also yields the
 * whole set, never just `me`.
 *
 * The caller MUST pass a `pool` that is itself stable across reconnects: ranking over a live, growing
 * feed-author set would let a newly-arrived author out-rank (and displace) a currently-selected decoy,
 * drifting the emitted set while `me` stays invariant. createFeedAndDmPlan therefore freezes the
 * candidate pool per identity before calling here (S6).
 *
 * `sample`, when supplied (tests), overrides both the decoy selection and the ordering.
 */
export function buildCoverSet(
  me: string,
  pool: readonly string[],
  count: number,
  sample?: <T>(arr: readonly T[], n: number) => T[],
): string[] {
  const k = Math.max(1, count);
  if (sample) {
    const decoys = sample(pool, k);
    return sample([me, ...decoys], decoys.length + 1);
  }
  const byKey = (sep: string) => (a: string, b: string) =>
    fnv1a(me + sep + a) - fnv1a(me + sep + b) || (a < b ? -1 : a > b ? 1 : 0);
  const decoys = [...pool].sort(byKey(':')).slice(0, Math.min(k, pool.length));
  return [me, ...decoys].sort(byKey('|'));
}

/**
 * Build a plan with a single limit-only standing feed subscription (see {@link buildLiveFeedFilter}
 * for why it carries no `since`) plus, when enrolled, a DM subscription that is either
 * scoped+decoyed (warm, enough members known) or an unscoped firehose (cold, can't camouflage
 * yet). The feed sub is ALWAYS present — it is both the initial sync and the live delivery tail
 * (see the module doc); a caller wanting incremental time-windowed gap-repair layers that on
 * separately via RelayClient's `negentropy` option (its own subId, never this one).
 */
export function createFeedAndDmPlan(opts: FeedAndDmPlanOptions): SubscriptionPlan {
  const overlap = opts.overlapSeconds ?? DEFAULT_OVERLAP_SECONDS;
  const feedLimit = opts.feedLimit ?? DEFAULT_FEED_LIMIT;
  const selfProfileLimit = opts.selfProfileLimit ?? DEFAULT_SELF_PROFILE_LIMIT;
  const decoyCount = opts.decoyCount ?? DEFAULT_DECOY_COUNT;
  const dmPageSize = Math.max(1, Math.trunc(opts.dmPageSize ?? DEFAULT_DM_PAGE_SIZE));
  const dmPageDelayMs = Math.max(0, Math.trunc(opts.dmPageDelayMs ?? DEFAULT_DM_PAGE_DELAY_MS));

  // Memoize the DISTINCT-author decoy pool across reconnects, keyed on the kind-1 bucket version
  // (O(1)). The pool only changes when a new post arrives; the plan runs on every socket open, and
  // decoyPool iterates the whole (uncapped) kind-1 bucket each call — only the scan is skipped, so
  // the deterministic per-identity cover set (buildCoverSet) stays stable across reconnects. When the
  // store predates the version API (no kindVersion), fall back to recomputing every call.
  const versionedStore = opts.store as {kindVersion?: (kind: number) => number};
  let cachedPool: string[] | undefined;
  let cachedPoolVersion: number | undefined;
  let cachedPoolMe: string | undefined;
  const cachedDecoyPool = (me: string): string[] => {
    const v = versionedStore.kindVersion?.(Kind.Post);
    if (v === undefined) return decoyPool(opts.store, me); // no version counter — can't memoize
    if (cachedPool === undefined || v !== cachedPoolVersion || me !== cachedPoolMe) {
      cachedPool = decoyPool(opts.store, me); // excludes `me`, so re-derive if `me` changed too
      cachedPoolVersion = v;
      cachedPoolMe = me;
    }
    return cachedPool;
  };

  // Freeze the decoy CANDIDATE pool per identity (S6). The emitted decoys are ranked over this frozen
  // snapshot — never the live, growing feed-author set — so cover-set membership is identical across
  // reconnects AND as new authors arrive. Without it, a newly-arrived author with a smaller keyed hash
  // displaces a currently-selected decoy, drifting the #p/authors arrays while the real `me` stays
  // invariant, and a relay intersecting across pool growth could subtract the drift and re-isolate
  // `me`. Backed by module scope by default (survives the fresh plan closure App.tsx builds per
  // reconnect) or by `frozenDecoyStore` (survives app restarts). Only called once already eligible
  // (>= MIN_DECOY_POOL live authors), so the snapshot always holds enough candidates — `me` is never
  // frozen alone — and the existing cold-start fallbacks (firehose / omit) are untouched.
  const loadFrozenDecoys = opts.frozenDecoyStore?.load ?? ((me: string) => frozenDecoyPools.get(me));
  const saveFrozenDecoys =
    opts.frozenDecoyStore?.save ??
    ((me: string, decoys: readonly string[]) => {
      frozenDecoyPools.set(me, decoys);
    });
  const frozenCandidatePool = (me: string, live: readonly string[]): readonly string[] => {
    const existing = loadFrozenDecoys(me);
    if (existing && existing.length > 0) return existing;
    // First eligibility: snapshot the first N distinct live authors once and freeze them.
    const snapshot = live.slice(0, FROZEN_DECOY_POOL_MAX);
    saveFrozenDecoys(me, snapshot);
    return snapshot;
  };

  // Allowed-kinds lockstep (C6): warn once per drifted kind for the life of this plan (App rebuilds
  // the plan per reconnect, so the set resets then). Compares the canonical firehose kind set — NOT
  // the self-scoped list kinds (10000/10003/10009), which the relay's content allow-list needn't carry.
  const warnedPlanKinds = new Set<number>();

  return () => {
    const subs: Subscription[] = [];

    // 0. Warn (never reject) when the relay's advertised allow-list omits a kind we subscribe to.
    if (opts.getAllowedKinds) {
      warnKindDrift(SUBSCRIBED_KINDS, opts.getAllowedKinds(), 'feed-plan', warnedPlanKinds);
    }

    // 1. Feed: the standing live REQ — LIMIT-ONLY (newest-first), deliberately NEVER `since`-bounded.
    //    khatru applies the REQ filter's `since` to every live-broadcast event, not just the
    //    initial page, so a `since` here would silently drop newly-published events whose
    //    created_at falls below it (back-dated blind posts, delayed/resent posts, clock skew —
    //    see buildLiveFeedFilter's doc comment). ALWAYS present: this is the ONLY delivery
    //    mechanism for posts/comments/channel messages/reactions reaching other members (the REQ
    //    stays open and streams new matches after its initial page). Time-windowing (incremental
    //    `since`) is NOT applied here — it lives only in the NIP-77 gap-repair pass
    //    (buildFeedFilter, its own subId, see RelayClient) and in requestOlder scroll-back, both
    //    one-shot historical queries rather than a subscription kept open for future events.
    subs.push({subId: 'feed', filter: buildLiveFeedFilter(feedLimit)});

    // 2/3/3b. Identity-scoped subs (DM inbox, self-lists, space-key deliveries) — only when we know
    //   who we are. Each would otherwise reveal the member's real npub to the relay on the SAME
    //   connection blind posts are published on, linking real identity to throwaway-key posts (audit
    //   #1). They share ONE deterministic, per-identity DECOY cover set (audit #1/#19/#25): mixing
    //   `me` with `me`-keyed decoys drawn from feed authors, stable across reconnects. When too few
    //   members are known to camouflage, each degrades to a form that still never pins `me`.
    const me = opts.getMyPubkey();
    if (me) {
      // Eligibility gates on the LIVE pool (cold-start safety: never emit cover, hence never pin
      // `me`, until >= MIN_DECOY_POOL members are known). The decoys themselves are ranked over the
      // FROZEN candidate snapshot (S6) so membership can't drift as the live pool grows.
      const live = cachedDecoyPool(me);
      const cover =
        live.length >= MIN_DECOY_POOL && decoyCount > 0
          ? buildCoverSet(me, frozenCandidatePool(me, live), decoyCount, opts.sample)
          : null;

      // 2. DMs: gift wraps (kind 1059) tagged `#p == recipient`. Cover-mixed when warm; unscoped
      //    firehose when cold (leaks nothing about the recipient). RelayClient keeps the bounded
      //    root sub live for new wraps and backfills older history with short-lived pages.
      const dmFilter: Subscription['filter'] = {kinds: [Kind.GiftWrap], limit: dmPageSize};
      const dmSince = highWaterSince(
        opts.store,
        [Kind.GiftWrap],
        overlap + DM_TIMESTAMP_FUZZ_SECONDS,
        opts.snapshotHighWater,
      );
      if (dmSince !== undefined) dmFilter.since = dmSince;
      if (cover) dmFilter['#p'] = cover;
      subs.push({
        subId: 'dm',
        filter: dmFilter,
        pagination: {pageSize: dmPageSize, delayMs: dmPageDelayMs},
      });

      // 3. Self lists (NIP-51 bookmarks/subscriptions/mutes). `authors == me` leaks the npub, so mix
      //    in the SAME decoy authors when warm. A decoy's own list events are inert to us — every
      //    consumer reads them filtered by `authors:[me]` or by the moderator set — and are
      //    replaceable (per-pubkey), so they never overwrite ours; the limit scales with the author
      //    count so the user's own lists aren't crowded out. When cover isn't available we OMIT this
      //    sub rather than leak `me`: a brand-new member has no lists yet, and a cache-cleared member
      //    re-syncs on the next warm reconnect.
      if (cover) {
        subs.push({
          subId: 'self-lists',
          filter: {
            kinds: [Kind.ChannelSubscriptions, Kind.Bookmarks, Kind.MuteList],
            authors: cover,
            limit: Math.max(10, cover.length * 5),
          },
        });
      }

      // 3b. Private-space E2E key deliveries (kind 30079) addressed to me, `#p == me`. Mix in the
      //     SAME decoy set when warm — deliveries addressed to decoys are NIP-44-encrypted to THEIR
      //     keys and simply fail to unwrap here, exactly like DM decoys. When cover isn't available,
      //     fall back to an unscoped (since-bounded) firehose so a rotated key is never missed and
      //     `me` is never revealed. since-bounded so a reconnect doesn't re-stream every delivery.
      const keyFilter: Subscription['filter'] = {kinds: [Kind.SpaceKeyDelivery]};
      const keySince = highWaterSince(
        opts.store,
        [Kind.SpaceKeyDelivery],
        overlap,
        opts.snapshotHighWater,
      );
      if (keySince !== undefined) keyFilter.since = keySince;
      if (cover) keyFilter['#p'] = cover;
      subs.push({subId: 'space-keys', filter: keyFilter});

      // 3c. Self identity-enc profile (kind-30078, `d="identity-enc"`) — multi-device convergence.
      //     Our OWN NIP-44 self-encrypted profile, published by another device of the SAME identity,
      //     is adopted here (adoptEncryptedProfile decrypts + converges local name/gradient). Nothing
      //     else delivers this carrier: the feed sub omits 30078 and the org-config sub is scoped to
      //     the organizer, so without this sub a second device never RECEIVES the profile. `#d` bounds
      //     the pull to identity-enc only (30078 also carries beacons / space-settings / org-config).
      //
      //     `authors:[me]` ALONE would reveal our real npub to the relay on the SAME connection blind
      //     posts ride, linking real identity to throwaway-key posts (audit #1). So, exactly like the
      //     DM / self-lists / space-key subs:
      //       • WARM (cover available): `authors: cover` — the SAME shared per-identity decoy set, so
      //         `me` is one of k+1 and intersecting subs (or reconnects) never isolates it. A decoy's
      //         identity-enc is encrypted to THEIR key and fails to decrypt here (adopt no-ops), just
      //         like DM/space-key decoys. since-bounded off our own last profile so a reconnect doesn't
      //         re-stream — the live sub still delivers anything published after connect.
      //       • COLD (no cover — the KEY fresh-device case: same identity, empty cache, can't yet
      //         camouflage): unscoped-by-author firehose bounded by `limit`, leaking NOTHING about `me`
      //         (exactly like the DM cold firehose). It pulls every member's identity-enc; we adopt only
      //         ours (the one that decrypts). NEVER `authors:[me]` alone in either path.
      const profileFilter: Subscription['filter'] = {
        kinds: [Kind.AppData],
        '#d': [D_IDENTITY_PROFILE],
      };
      if (cover) {
        profileFilter.authors = cover;
        const profileSince = selfProfileSince(opts.store, me, overlap);
        if (profileSince !== undefined) profileFilter.since = profileSince;
      } else {
        profileFilter.limit = selfProfileLimit;
      }
      subs.push({subId: 'self-profile', filter: profileFilter});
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
