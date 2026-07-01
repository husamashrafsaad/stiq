/**
 * Nostr event kinds used by stiq, mapped to the standards in proto/README.md.
 */
import type {Event} from 'nostr-tools/pure';

export type {Event};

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

/** Relay-emitted per-post interaction state (kind 39005). Not in the Kind enum as it is relay-generated and addressable. */
export const PostState = 39005;

export type KindValue = (typeof Kind)[keyof typeof Kind];

/**
 * Kinds the client subscribes to on the FIREHOSE feed (one broad, unscoped REQ). kind 1059
 * (DMs) is included so the inbox (Step 16/17) receives gift wraps over the same connection.
 *
 * Channels (NIP-28 kinds 40/41/42) and profiles (kind 0) are deliberately EXCLUDED here:
 * the relay's RequireScopedDiscovery (§3.8) rejects any subscription touching those kinds
 * unless it is scoped by author/id/#e, to prevent enumeration of the channel/profile set.
 * They must be fetched via separate scoped subscriptions, never this firehose.
 */
export const SUBSCRIBED_KINDS: number[] = [
  Kind.Post,
  Kind.Reaction,
  Kind.Comment,
  Kind.Report,
  Kind.GiftWrap,
  Kind.Article,
  Kind.Poll,
  Kind.PollResponse,
  // NIP-A0 inline voice — a standalone voice note (1222) and a voice reply (1244). Ride the feed
  // firehose like posts/comments; kept as literals to avoid a feed/ → nostr/ import cycle.
  1222,
  1244,
  // NIP-53 channels are open/visible by design (vs NIP-28's scoped discovery), so they ride
  // the firehose. They are not in the relay's scoped-discovery gate, so an unscoped REQ is fine.
  Kind.LiveActivity,
  Kind.LiveChat,
  // Organizer moderation config (roster + limits). Two replaceable events; rides the
  // firehose so every client honors the latest grant/withdraw without a scoped fetch.
  Kind.AppData,
  // Private-space E2E key delivery (kind 30079), addressed to me by `#p`. Accepted on ingest so a
  // rotated/delivered space key reaches the member; the relay only ever carries the wrapped blob.
  Kind.SpaceKeyDelivery,
];

export function isSubscribedKind(kind: number): boolean {
  return SUBSCRIBED_KINDS.includes(kind);
}

/**
 * NIP-29 group kinds (chat + relay-generated state). These are NEVER on the feed firehose — the
 * relay requires a group-scoped query — but the client must still accept them when they arrive
 * on an explicitly-opened, group-scoped subscription, so they are an ingest allow-list separate
 * from SUBSCRIBED_KINDS.
 */
export const GROUP_KINDS: number[] = [9, 11, 12, 39000, 39001, 39002, 39003, 39004, Kind.Reaction, Kind.SetInteractions, PostState];
