/**
 * Headless notification derivation for the push-triggered background sync (T1 — real push over Tor).
 *
 * A UnifiedPush wake is CONTENT-FREE: it carries no title, npub, body, or event id (the whole point
 * of the keyless-watcher design — the relay stays author/content-blind and ntfy never sees anything).
 * So the actual notification text is derived here, locally, on-device, AFTER the wake's headless sync
 * has pulled the newly-arrived events over Tor. This module turns those freshly-STORED events into
 * title-only notifications by delegating to the SAME composers the foreground uses
 * ({@link notifyDm}/{@link notifyChannel} in ./notifications), so every gate is honoured verbatim:
 *   - the shared persisted per-source HWM (`stiq.notif.hwm`) dedupes against the foreground, so a
 *     wake never double-notifies an event the app already surfaced;
 *   - the headless session-floor override (setSessionFloor, PUSH_NOTIFY_LOOKBACK_SECONDS) lets a
 *     within-lookback event notify while an older backlog is marked seen without firing;
 *   - isNotifAllowed (prefs) + the legacy mute set still decide whether anything fires.
 *
 * PRIVACY: the DM composer is always called with an EMPTY displayName. Headless never resolves
 * profiles (no display-name phonebook is loaded in the background JS context), so the title collapses
 * to the anonymized "Message from Someone" / "New message" form — the title-only product lock holds
 * even on the push path. Comment/reply derivation is deliberately NOT done here (it needs deep name +
 * root resolution the headless context lacks); it stays on the foreground derive path.
 */
import {notifyChannel, notifyDm} from './notifications';
import {openDM} from '../dm/dm';
import {Kind, GroupKind} from '../contracts';
import type {Event} from '../nostr/events';

/**
 * Group/channel message kinds a headless wake derives a channel notification from: NIP-29 group chat
 * (9/11/12) and NIP-28 channel messages (42). Each carries its space in an `['h', id]` tag; we only
 * notify for a space the user actually follows. NIP-53 LiveChat (1311) is intentionally excluded — it
 * scopes by `a`-tag (an addressable coordinate), which the foreground already keys on, and headless
 * has no channel roster to resolve it against.
 */
const GROUP_CHANNEL_KINDS: ReadonlySet<number> = new Set<number>([
  GroupKind.Chat, //     9
  GroupKind.Thread, //   11
  GroupKind.Reply, //    12
  Kind.ChannelMessage, // 42
]);

export interface HeadlessNotifyDeps {
  /** Newly-STORED events collected from this sync (RelayClient.onEvent) — never the full store. */
  events: Event[];
  /** The active identity's secret key, held only for this derive pass, or null when locked/absent. */
  mySk: Uint8Array | null;
  /** The active identity's pubkey, to skip self-authored group posts. */
  myPubkey: string | undefined;
  /** The NIP-29 group ids the user follows — only these raise a channel notification. */
  followedGroupIds: Set<string>;
}

/**
 * Turn the events a headless sync just stored into title-only notifications, best-effort:
 *   (a) each kind-1059 gift wrap that decrypts with `mySk` → notifyDm(sender, '', dm.createdAt).
 *       Uses the inner rumor's true `createdAt` (a few seconds old) — NOT the wrap's fuzzed
 *       created_at (up to 2 days back) — so it lands within the lookback window and matches the
 *       foreground's HWM key so the shared dedupe works. An undecryptable wrap (not for us) throws
 *       from openDM and is silently skipped.
 *   (b) each followed-group/channel message authored by someone else → notifyChannel(hId, hId,
 *       'public', ev.created_at). The channel name isn't resolvable headless, so the h-tag id doubles
 *       as the display name (the composer renders "#<id> — new post").
 *
 * The composers own all suppression (HWM, session floor, isNotifAllowed, mute); this only picks which
 * events to offer them. Never throws — a bad event is skipped so the sync task always completes.
 */
export async function deriveHeadlessNotifications(deps: HeadlessNotifyDeps): Promise<void> {
  const {events, mySk, myPubkey, followedGroupIds} = deps;
  for (const ev of events) {
    if (ev.kind === Kind.GiftWrap) {
      if (!mySk) continue;
      try {
        const dm = openDM(ev, mySk);
        await notifyDm(dm.sender, '', dm.createdAt);
      } catch {
        // Not addressed to us / undecryptable — the wrap was for someone else. Skip, never throw.
      }
      continue;
    }
    if (GROUP_CHANNEL_KINDS.has(ev.kind)) {
      const hId = ev.tags.find(t => t[0] === 'h' && t[1])?.[1];
      if (!hId || !followedGroupIds.has(hId)) continue;
      // A self-authored message must never notify the author.
      if (myPubkey && ev.pubkey === myPubkey) continue;
      await notifyChannel(hId, hId, 'public', ev.created_at);
    }
  }
}
