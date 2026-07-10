/**
 * Contract registry — the client half of the shared `/contracts` source of truth.
 *
 * One TS module so client constants can never drift from the relay/organizer. Everything the
 * client and relay must AGREE on — Nostr kind numbers, the `stiq_*` tag vocabulary, and the
 * protocol scalars (token width, mailbox TTL, epoch length) — is declared HERE exactly once.
 * Modules that used to declare these inline now import them from this file; a few keep a
 * back-compat re-export so their existing importers don't break (see events.ts, protocol.ts,
 * blindTokenSource.ts, enrollment.ts, exchange.ts, drawExchange.ts, readUnlock.ts).
 *
 * This module is a LEAF: it imports only a type from nostr-tools, never from the app, so any
 * module can depend on it without a cycle.
 */
import type {Event} from 'nostr-tools/pure';

export type {Event};

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Kind registry — every Nostr kind the client uses, mapped to the standards in proto/README.md.
// ─────────────────────────────────────────────────────────────────────────────────────────────
export const Kind = {
  /** Profile metadata (NIP-01 kind 0). */
  Metadata: 0,
  /** Post — single-community feed item (NIP-01), carries `t` tags (NIP-12). */
  Post: 1,
  /** Long-form article (NIP-23). A titled post; addressable via naddr. */
  Article: 30023,
  /** Channel create (NIP-28). Owned by the creator npub (§3.7). */
  ChannelCreate: 40,
  /** Channel metadata update (NIP-28). */
  ChannelMeta: 41,
  /** Channel message — owner broadcast (NIP-28). */
  ChannelMessage: 42,
  /** Reaction — up/down vote (NIP-25). */
  Reaction: 7,
  /** Deletion request (NIP-09) — `a`/`e` tags name the events to retract. */
  Delete: 5,
  /** Comment — threaded reply (NIP-22). */
  Comment: 1111,
  /** Report — moderation "remove" (NIP-56). */
  Report: 1984,
  /** Gift wrap — sealed DM envelope (NIP-17). */
  GiftWrap: 1059,
  /** Poll (NIP-88). Content is the question; `option` tags carry the choices. */
  Poll: 1068,
  /** Poll response/vote (NIP-88). `e` tags the poll, `response` tags the chosen option id(s). */
  PollResponse: 1018,
  /** Channel subscriptions — NIP-51 replaceable list (kind 10009), `a` tags = subscribed channels. */
  ChannelSubscriptions: 10009,
  /** NIP-53 live activity — addressable channel definition (kind 30311). Replaces NIP-28 kind 40. */
  LiveActivity: 30311,
  /** NIP-53 live chat message (kind 1311) — `a`-tags its channel. Replaces NIP-28 kind 42. */
  LiveChat: 1311,
  /** NIP-51 mute list (kind 10000) — used here as a content owner's commenter block list. */
  MuteList: 10000,
  /** NIP-51 bookmark list (kind 10003) — `e` tags = saved post ids. */
  Bookmarks: 10003,
  /**
   * NIP-78 application-specific data (kind 30078), addressable/replaceable by `d` tag. The
   * organizer publishes the moderation root of trust here, signed by the organizer key:
   *   d="stiq:moderators" → current moderator roster (`p` tags)
   *   d="stiq:limits"     → rate-limit policy (JSON content)
   * See moderation/organizerConfig.ts.
   */
  AppData: 30078,
  /** Set per-post interaction preferences (kind 9009). */
  SetInteractions: 9009,
  /**
   * Private-space E2E key delivery (#8). An addressable kind-30079 event the organizer publishes
   * ONE PER REMAINING MEMBER on rotation (and on out-of-band delivery). Addressed with `['p', member]`,
   * scoped with `['h', spaceId]` + `['ke', epoch]`, `d`-tagged `<spaceId>:<epoch>:<member>` so a
   * re-send replaces rather than duplicates. Content = the space key NIP-44-wrapped to that member
   * (getConversationKey(orgSK, memberPK)). The relay only ever sees ciphertext.
   */
  SpaceKeyDelivery: 30079,
} as const;

export type KindValue = (typeof Kind)[keyof typeof Kind];

/** Relay-emitted per-post interaction state (kind 39005). Not in the Kind enum as it is relay-generated and addressable. */
export const PostState = 39005;

/**
 * NIP-A0 inline voice kinds. A standalone voice note (1222) and a voice reply (1244). They ride the
 * feed firehose like posts/comments. Named here so the feed/subscription/ingest lists stop carrying
 * them as bare literals (the drift risk this registry exists to remove).
 */
export const KIND_VOICE_MESSAGE = 1222;
export const KIND_VOICE_COMMENT = 1244;

/**
 * Stiq Pictures pixel-art kind (v2 pixel format). Documented here for the shared source of truth;
 * the client itself renders pictures as inline base64 tokens inside kind-1 posts, so this number is
 * currently referenced only relay/organizer-side and by any future dedicated picture event.
 */
export const KIND_PICTURE = 30351;

/** Double-spend witness (kind 1986): a self-verifying conflict proof naming two DISTINCT events
 *  that each validly spend the SAME holder-bound token (P4). Advisory + VERIFY-NEVER-TRUST — a
 *  consumer re-derives the conflict from the referenced events before hiding a loser, so a false
 *  witness hides nothing. Signed by a bound member; the relay admits it like a report (it is in
 *  DefaultAllowedKinds). Regular/stored kind (NIP-16 1000-9999), not replaceable. Rides the feed
 *  firehose so mirrors/clients share the signal. See blind/spendWitness.ts. */
export const KIND_SPEND_WITNESS = 1986;

/**
 * NIP-29 group kinds (mirrors relay/internal/groups and channels/groups.ts `GroupKind`). Chat
 * (9/11/12) + member actions (9000–9022) + relay-emitted state (39000–39004). Canonical here so the
 * ingest allow-list and group code share one definition.
 * TODO(contract): channels/groups.ts `GroupKind` should import from here.
 */
export const GroupKind = {
  Chat: 9,
  Thread: 11,
  Reply: 12,
  AddUser: 9000,
  RemoveUser: 9001,
  EditMetadata: 9002,
  Create: 9007,
  Delete: 9008,
  JoinRequest: 9021,
  LeaveRequest: 9022,
  Metadata: 39000,
  Admins: 39001,
  Members: 39002,
  Roles: 39003,
  Pending: 39004,
} as const;

// ── Credential / mailbox kinds (NIP-44 organizer mailbox round-trips) ──
/** One-time membership binding published on first connect (enrollment.ts). */
export const KIND_MEMBERSHIP_BINDING = 9011;
/** Automated credential exchange over the mailbox (onboarding/exchange.ts). */
export const KIND_ENROLL_REQUEST = 9020;
export const KIND_ENROLL_RESPONSE = 9023;
/** Epoch posting/read-token draw (blind/drawExchange.ts). */
export const KIND_DRAW_REQUEST = 9024;
export const KIND_DRAW_RESPONSE = 9025;
/** Read-token unlock / content-epoch-key delivery (blind/readUnlock.ts). */
export const KIND_UNLOCK_REQUEST = 9026;
export const KIND_UNLOCK_RESPONSE = 9027;

/**
 * Kind of the internal author "attestation" that lives ENCRYPTED inside a `stiq_attr` tag. It is
 * a normal Nostr event signed by the author's real key, but it is NEVER published to a relay on
 * its own — it only ever travels as ciphertext, so its kind is arbitrary and outside every
 * subscribed range. It binds the real npub to a blind post's throwaway key (see blind/attribution).
 */
export const KIND_ATTESTATION = 27_555;

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Kind lists — feed content, firehose ingest gate, and group ingest allow-list.
// ─────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Feed content kinds — pulled incrementally on the main feed subscription. Mostly visible community
 * content a member publishes, plus the advisory anti-abuse signals that ride the SAME firehose but
 * are never rendered as posts: moderation reports (1984) and the P4 double-spend witness (1986).
 * This is the ONE canonical feed-content list: subscriptionPlan imports it as FEED_KINDS. Voice kinds
 * now come from the named constants above (no bare literals).
 *
 * NOTE — three lists, three jobs (do not collapse into one):
 *   • FEED_KINDS       — what the feed REQ asks for (this list).
 *   • SUBSCRIBED_KINDS — the firehose INGEST gate = FEED_KINDS + the firehose-only kinds (DMs,
 *                        organizer config, space-key deliveries) that arrive on the same connection.
 *   • AppRuntime.FEED_KINDS — the STORE-READ set buildFeed scans; it additionally reads MuteList and
 *                        omits LiveChat/LiveActivity/voice-reply and the double-spend witness (1986).
 *                        It is a superset in one dimension and subset in another, so it can't be the
 *                        same array without changing behavior.
 */
export const FEED_KINDS: number[] = [
  Kind.Post, //           1     — notes + stiq-comment hybrid
  Kind.Reaction, //       7     — up/down votes + reactions
  Kind.Comment, //        1111  — NIP-22 comments
  Kind.Report, //         1984  — moderation reports / hides
  KIND_SPEND_WITNESS, //  1986  — P4 double-spend witness (advisory; verify-never-trust, not rendered)
  Kind.Article, //        30023 — titled long-form posts
  Kind.Poll, //           1068  — NIP-88 polls
  Kind.PollResponse, //   1018  — NIP-88 poll votes
  KIND_VOICE_MESSAGE, //  1222  — NIP-A0 voice note
  KIND_VOICE_COMMENT, //  1244  — NIP-A0 voice reply
  Kind.LiveChat, //       1311  — NIP-53 channel messages
  Kind.LiveActivity, //   30311 — NIP-53 channel definitions (open/visible by design)
];

/**
 * Store-READ kind set that AppRuntime.buildFeed (+ buildModeratedFeed) scans from the local cache.
 * This is NOT a subscription/REQ list — it is the third of the "three lists, three jobs" above and
 * differs from FEED_KINDS on purpose:
 *   • ADDS MuteList (10000) — buildFeed reads content owners' commenter block lists from the store.
 *   • OMITS LiveChat (1311), LiveActivity (30311), voice-reply (1244), and the double-spend witness
 *     (1986) — the feed builder does not render those from the store scan. The witness is a
 *     verify-never-trust anti-abuse signal (blind/spendWitness.ts), never a renderable feed item.
 * Its membership MUST stay byte-identical to AppRuntime's historical private FEED_KINDS literal (it is
 * imported there verbatim). C9 WARNING: this must NEVER be fed into the feed REQ — pulling MuteList
 * over the firehose would stream every member's mute list to every client. Kept here (not inlined in
 * AppRuntime) only so the store-read set has ONE declared home alongside the other kind lists.
 */
export const FEED_STORE_READ_KINDS: number[] = [
  Kind.Post, //           1     — posts + stiq-comment hybrid
  Kind.Article, //        30023 — titled long-form posts
  Kind.Poll, //           1068  — NIP-88 polls
  KIND_VOICE_MESSAGE, //  1222  — NIP-A0 voice note
  Kind.Reaction, //       7     — up/down votes + reactions
  Kind.Comment, //        1111  — NIP-22 comments
  Kind.PollResponse, //   1018  — NIP-88 poll votes
  Kind.Report, //         1984  — moderation reports / hides
  Kind.MuteList, //       10000 — content owners' commenter block lists (store-read only)
];

/**
 * Kinds the client accepts on the FIREHOSE feed (one broad, unscoped REQ) — the ingest gate. This
 * is FEED_KINDS plus the kinds that ALSO arrive on that connection but are not feed content:
 *   • GiftWrap (1059)         — DM inbox (Step 16/17) over the same connection.
 *   • AppData (30078)         — organizer moderation config (roster + limits).
 *   • SpaceKeyDelivery (30079)— private-space E2E key delivery, addressed by `#p == me`.
 *
 * Channels (NIP-28 kinds 40/41/42) and profiles (kind 0) are deliberately EXCLUDED: the relay's
 * RequireScopedDiscovery (§3.8) rejects any subscription touching those kinds unless scoped by
 * author/id/#e, to prevent enumeration; they are fetched via separate scoped subscriptions.
 *
 * Membership is a SET (used via `.includes()` and as an unordered REQ `kinds` filter), so deriving
 * it by concatenation — order-independent — matches the previous hand-written list exactly.
 */
export const SUBSCRIBED_KINDS: number[] = [
  ...FEED_KINDS,
  Kind.GiftWrap, //       1059  — DMs (inbox rides the firehose connection)
  Kind.AppData, //        30078 — organizer moderation config
  Kind.SpaceKeyDelivery, //30079 — private-space E2E key delivery, `#p == me`
];

export function isSubscribedKind(kind: number): boolean {
  return SUBSCRIBED_KINDS.includes(kind);
}

/**
 * NIP-29 group kinds (chat + relay-generated state). These are NEVER on the feed firehose — the
 * relay requires a group-scoped query — but the client must still accept them when they arrive on an
 * explicitly-opened, group-scoped subscription, so they are an ingest allow-list separate from
 * SUBSCRIBED_KINDS.
 */
export const GROUP_KINDS: number[] = [
  GroupKind.Chat,
  GroupKind.Thread,
  GroupKind.Reply,
  GroupKind.Metadata,
  GroupKind.Admins,
  GroupKind.Members,
  GroupKind.Roles,
  GroupKind.Pending,
  Kind.Reaction,
  Kind.SetInteractions,
  PostState,
];

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Tag vocabulary — the `stiq_*` protocol tags and their sub-tags (see blind/protocol.ts docs).
// ─────────────────────────────────────────────────────────────────────────────────────────────

/** Tag carrying the base64 anti-spam token (shared with the legacy kind-9011 binding). */
export const TAG_TOKEN = 'stiq_token';
/** Tag carrying the base64 issuer blind signature over the token. */
export const TAG_SIG = 'stiq_sig';
/**
 * Tag carrying one token's base64 BIP-340 holder-proof signature (P3 holder-bound tokens; see
 * blind/holderProof). Positional: for a spent token at index i>=1, exactly one `stiq_spend` tag
 * proves that token's secret `q_i` signed {@link SPEND_DOMAIN}-bound digest over the event's own
 * pubkey. Token 0 needs no proof — it IS the event's throwaway signer (event.pubkey == Q0), so its
 * holder proof is the event's own BIP-340 signature. Excluded from chargeable weight on both sides
 * (relay weight.go, client blind/tokenCost.ts) so proofs never self-price.
 */
export const TAG_SPEND = 'stiq_spend';
/** Tag carrying the base64 NIP-44 ciphertext of the author attestation (see blind/attribution). */
export const TAG_ATTR = 'stiq_attr';

/**
 * Content-encryption markers on a blind post whose BODY is sealed under a content epoch key (see
 * blind/contentKey). `['encrypted','nip44']` marks the content as NIP-44 ciphertext and `['ke', E]`
 * names the epoch key needed to decrypt it — matching the private-space convention so the relay
 * cannot tell a members-only post apart from any other encrypted event. Absent on a plaintext post.
 */
export const TAG_ENC = 'encrypted';
export const ENC_NIP44 = 'nip44';
export const TAG_KE = 'ke';

/** Attestation sub-tag committing to the post's throwaway pubkey (prevents replay). */
export const ATTR_BIND = 'bind';
/** Attestation sub-tag carrying the author's chosen display name. */
export const ATTR_NAME = 'nm';
/** Attestation sub-tag carrying the author's gradient-identity wire form. */
export const ATTR_GRAD = 'g';

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Scalars — protocol constants the client and relay/organizer must agree on.
// ─────────────────────────────────────────────────────────────────────────────────────────────

/** Random token width (bytes). Enrollment credentials and posting/read tokens share it so the
 *  relay verifier is unchanged across all token kinds. */
export const TOKEN_BYTES = 32;

/**
 * Domain-separation prefix for the P3 holder-proof digest (blind/holderProof `spendMessage`):
 * `digest = sha256(utf8(SPEND_DOMAIN) || event.pubkey_bytes)`, a 32-byte digest bound to the
 * event's own pubkey (never `event.id` — that would create a tag-in-preimage circularity). 13
 * ASCII bytes. Must stay byte-identical to the relay's `spendDomain` const (policy/membership.go)
 * or every holder proof fails to verify.
 */
export const SPEND_DOMAIN = 'stiq-spend-v1';

/** NIP-40 expiration window for mailbox events: the relay may drop the event after this, so a
 *  request/response mailbox self-purges. Shared by enrollment, draw, and read-unlock exchanges. */
export const MAILBOX_TTL_SECONDS = 48 * 3600;

/**
 * Epoch length for token issuance (seconds). Tokens are drawn per-epoch and the organizer caps how
 * many a member may draw each epoch; a day is a reasonable default (short enough to bound the
 * spent-set / hoarding, long enough that a phone tops up rarely).
 */
export const EPOCH_SECONDS = 86_400;

/** The current issuance epoch (a day index). */
export function currentEpoch(nowMs: number = Date.now()): number {
  return Math.floor(nowMs / 1000 / EPOCH_SECONDS);
}
