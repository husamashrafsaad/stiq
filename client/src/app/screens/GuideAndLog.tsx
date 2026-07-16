/**
 * GuideAndLog — the Log tab.
 *
 * Pixel-for-pixel port of the "Stiq Log" design spec:
 *   1. An expandable "FROM THE ORGANIZERS" standing-rules card (collapsed by default).
 *   2. The MODERATION LOG — a searchable, category-filterable timeline of every moderator action,
 *      in two layouts: Grouped (by day: Today / Yesterday / Earlier) or Timeline (connected rail).
 *      Each row shows the action, the moderator's gradient identity, the removed snippet and
 *      flair-style tags.
 *   3. Tapping a row opens a detail bottom-sheet revealing the removed content (tappable to open
 *      the original post & comments via `onOpenLogPost`) and the moderator's reason.
 *
 * The organizer guide is a NIP-23 kind-30023 event published by a moderator pubkey, fetched from
 * the in-memory cache (read-only). If none is found, the card is hidden. The mod log is built from
 * cached events by moderation/modlog and is visible to everyone.
 */
import React, {useCallback, useEffect, useMemo, useState} from 'react';
import {
  FlatList,
  type ListRenderItem,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import {safeNpubEncode, shortenNpub} from '../../util/npub';
import {
  type ModLogEntry,
  type ModAction,
  type ModTargetType,
  UNATTRIBUTED_REPORT_TYPE,
} from '../../moderation/modlog';
import {decodeNameHeader} from '../../profile/displayName';
import type {FeaturedRow as FeaturedSpaceRow} from '../../channels/featured';
import type {GradientSpec} from '../../media/gradient';
import {GradientDot} from '../../ui/GradientDot';
import {GradientAvatar} from '../../ui/GradientAvatar';
import {colors, space, weight} from '../../ui/theme';
import {relTime as relTimeStyled} from '../../ui/relTime';

// ── Exported types ────────────────────────────────────────────────────────────

/**
 * Payload handed to `onOpenLogPost` when the user taps the removed-content card in the
 * detail sheet. The integrator uses this to render a full-post overlay with the correct
 * banner tone and composer state.
 */
export interface LogPostOpenInfo {
  targetId: string;
  targetType: import('../../moderation/modlog').ModTargetType;
  /** 'Post' | 'Comment' | 'Locked thread' */
  kindLabel: string;
  /** 'removed' — red danger banner; 'intact' — neutral surface banner. */
  bannerTone: 'removed' | 'intact';
  /** e.g. "Removed by Maeve R. · Privacy & opsec" or "Locked by …" */
  bannerText: string;
  bannerReason: string;
  /** true when status is Removed, Banned, or Locked — composer is frozen. */
  composerClosed: boolean;
  /** "Commenting is closed on removed content." or "This thread is locked." */
  closedText: string;
}

// ── Props ──────────────────────────────────────────────────────────────────────

export interface GuideAndLogProps {
  /** True for the current user — mods may restore from the detail sheet. */
  isModerator: boolean;
  /** Organizer-published guide text (NIP-23 content), and its title + last-updated time. */
  guideText?: string;
  guideTitle?: string;
  /** Unix-seconds the guide was last published (for the "updated 2d ago" footer). */
  guideUpdatedAt?: number;
  /** Organizer announcement banner (kind-30078 stiq:community); shown atop the Log tab. */
  announcementText?: string;
  /** Organizer-curated space rail (kind-30078 stiq:featured), in the organizer's own order. */
  featuredSpaces?: readonly FeaturedSpaceRow[];
  /** Open a featured space. Absent = the rail renders but is inert. */
  onOpenFeatured?: (ref: string, type: 'channel' | 'group' | 'user') => void;
  /** Full moderator-action log, newest first. */
  entries?: ModLogEntry[];
  /** Resolve a peer's display name + gradient identity for rendering. */
  getProfile?: (pubkey: string) => {name?: string; gradient?: GradientSpec | null} | undefined;
  /** Open the original post/comment behind a log entry (by target event id). Legacy. */
  onOpenPost?: (targetId: string) => void;
  /** Richer post-open handoff — preferred over `onOpenPost` for the removed-content card. */
  onOpenLogPost?: (info: LogPostOpenInfo) => void;
  /** Moderator: restore a hidden post/comment, or unhide a user, from the log. */
  onRestore?: (targetId: string, targetType: ModTargetType, authorPubkey?: string) => void;
  /** Moderator-only: open the moderator console (reports queue + bans). Rendered only when set
   *  AND the viewer is a moderator, so non-moderators never see an entry point. */
  onOpenModTools?: () => void;
  /** Member reports awaiting review — drives the entry card's badge. */
  pendingReportCount?: number;
}

// ── Pure helpers ─────────────────────────────────────────────────────────────

function shortNpub(npub: string): string {
  return shortenNpub(npub, {lead: 12, tail: 4, minLen: 16});
}

/** Relative age, design-style: "25m" / "1h" / "3h" / "2d". */
function relTime(tsSeconds: number, nowMs: number): string {
  return relTimeStyled(tsSeconds, 'log', nowMs);
}

/** Day bucket from age, matching the design's Today / Yesterday / Earlier grouping. */
function dayBucket(tsSeconds: number, nowMs: number): 'Today' | 'Yesterday' | 'Earlier' {
  const mins = (nowMs / 1000 - tsSeconds) / 60;
  if (mins < 1440) return 'Today';
  if (mins < 2880) return 'Yesterday';
  return 'Earlier';
}

type StatusKind =
  | 'Removed'
  | 'Banned'
  | 'Restored'
  | 'Locked'
  | 'Edited'
  | 'Pinned'
  | 'Unlocked'
  | 'Unpinned';

interface Row {
  key: string;
  /** Filter category: maps to the All / Posts / Comments / Other chips. */
  cat: 'post' | 'comment' | 'other';
  /** Unix-seconds timestamp from the source entry (for day-bucket grouping). */
  timestamp: number;
  glyph: string;
  actionLabel: string;
  status: StatusKind;
  at: string;
  /** Channel or group display name, when the target belongs to one. */
  where?: string;
  // moderator identity
  modName: string;
  modSeed: string;
  modGradient?: GradientSpec | null;
  // targeted author identity
  authorName: string;
  authorSeed: string;
  authorGradient?: GradientSpec | null;
  snippet: string;
  reason: string;
  tags: string[];
  viewLabel: string;
  target: string;
  targetType: ModTargetType;
  targetAuthorPubkey?: string;
  action: ModAction;
  /** Structural removal (no member-signed attestation) — no member to reinstate, so hide Restore. */
  unattributable: boolean;
}

/** Map an action + target type to its glyph, human label, filter category and status. */
function actionShape(action: ModAction, targetType: ModTargetType): {
  glyph: string;
  label: string;
  cat: 'post' | 'comment' | 'other';
  status: StatusKind;
} {
  switch (action) {
    case 'hide':
      if (targetType === 'user') return {glyph: '🚫', label: 'Removed a member', cat: 'other', status: 'Banned'};
      if (targetType === 'comment') return {glyph: '🗑', label: 'Removed a comment', cat: 'comment', status: 'Removed'};
      return {glyph: '🗑', label: 'Removed a post', cat: 'post', status: 'Removed'};
    case 'restore':
      if (targetType === 'user') return {glyph: '↩️', label: 'Reinstated a member', cat: 'other', status: 'Restored'};
      if (targetType === 'comment') return {glyph: '↩️', label: 'Restored a comment', cat: 'comment', status: 'Restored'};
      return {glyph: '↩️', label: 'Restored a post', cat: 'post', status: 'Restored'};
    case 'lock':
      return {glyph: '🔒', label: 'Locked a thread', cat: 'other', status: 'Locked'};
    case 'unlock':
      return {glyph: '🔓', label: 'Unlocked a thread', cat: 'other', status: 'Unlocked'};
    case 'retag':
      return {glyph: '🏷️', label: 'Re-tagged a post', cat: 'post', status: 'Edited'};
    case 'pin':
      return {glyph: '📌', label: 'Pinned a note', cat: 'post', status: 'Pinned'};
    case 'unpin':
      return {glyph: '📌', label: 'Unpinned a note', cat: 'post', status: 'Unpinned'};
    case 'ban':
      return {glyph: '🚫', label: 'Banned a member', cat: 'other', status: 'Banned'};
    case 'unban':
      return {glyph: '↩️', label: 'Lifted a ban', cat: 'other', status: 'Restored'};
  }
}

/** Derive flair tags wired to the mod action: the NIP-56 report type, plus any #hashtags the
 *  moderator wrote in the reason. Falls back to a bare single-keyword reason. */
function deriveTags(reportType: string | undefined, reason: string | undefined): string[] {
  // Tags are stored and shown bare (no leading '#') everywhere in the app by design.
  const tags = new Set<string>();
  if (reportType?.trim()) tags.add(reportType.trim().toLowerCase());
  for (const h of reason?.match(/#[\p{L}\p{N}_-]+/gu) ?? []) tags.add(h.slice(1).toLowerCase());
  if (tags.size === 0 && reason) {
    const trimmed = reason.trim();
    // A bare report-type keyword (e.g. "spam", "harassment") becomes one tag; prose stays untagged.
    if (trimmed && !/\s/.test(trimmed) && trimmed.length <= 24) tags.add(trimmed.toLowerCase());
  }
  return [...tags].slice(0, 3);
}

/**
 * Build the display rows for the mod log. Exported for unit testing the per-snapshot profile
 * memoization (each distinct pubkey resolves its — expensive — profile at most once).
 */
export function buildRows(
  entries: ModLogEntry[],
  getProfile: GuideAndLogProps['getProfile'],
  nowMs: number,
): Row[] {
  // getProfile is AppRuntime.getProfile → buildProfile, which runs several full store scans and
  // maps every post the author ever wrote through toFeedItem — an expensive call we only mine for
  // {name, gradient}. Distinct pubkeys recur heavily across the log (the same handful of moderators,
  // repeat-offending authors), so resolve each pubkey at most once per snapshot instead of the naive
  // 2 calls per entry.
  const profileCache = new Map<string, ReturnType<NonNullable<typeof getProfile>>>();
  const profileOf = (pubkey: string): ReturnType<NonNullable<typeof getProfile>> => {
    if (profileCache.has(pubkey)) return profileCache.get(pubkey);
    const p = getProfile?.(pubkey);
    profileCache.set(pubkey, p);
    return p;
  };

  return entries.map(e => {
    const shape = actionShape(e.action, e.targetType);
    const modProfile = profileOf(e.moderatorPubkey);
    const modName = e.auto ? 'Automatic' : modProfile?.name?.trim() || shortNpub(e.moderatorNpub);

    // For user targets the "author" is the removed member; their pubkey is the target itself.
    const authorPubkey = e.targetAuthorPubkey ?? (e.targetType === 'user' ? e.target : undefined);
    const authorProfile = authorPubkey ? profileOf(authorPubkey) : undefined;
    const authorName =
      authorProfile?.name?.trim() || (authorPubkey ? shortNpub(safeNpubEncode(authorPubkey)) : 'a member');

    // For retag actions, synthesize a snippet from newLabel when targetContent is absent.
    let snippet: string;
    if (e.action === 'retag' && e.newLabel) {
      const labelCap = e.newLabel.charAt(0).toUpperCase() + e.newLabel.slice(1);
      snippet = e.targetContent
        ? decodeNameHeader(e.targetContent).text.trim() || `Re-labeled to ${labelCap}.`
        : `Re-labeled to ${labelCap}.`;
    } else {
      const cleanSnippet = e.targetContent ? decodeNameHeader(e.targetContent).text.trim() : '';
      snippet =
        cleanSnippet ||
        (e.targetType === 'user' ? 'Member removed from the community.' : 'Content removed by a moderator.');
    }

    return {
      key: e.key,
      cat: shape.cat,
      timestamp: e.timestamp,
      glyph: shape.glyph,
      actionLabel: shape.label,
      status: shape.status,
      at: relTime(e.timestamp, nowMs),
      where: e.where,
      modName,
      modSeed: e.moderatorPubkey,
      modGradient: modProfile?.gradient ?? null,
      authorName,
      authorSeed: authorPubkey ?? e.moderatorPubkey,
      authorGradient: authorProfile?.gradient ?? null,
      snippet,
      reason: e.reason?.trim() || 'Removed by a moderator under the community rules.',
      tags: deriveTags(e.reportType, e.reason),
      viewLabel: e.targetType === 'comment' ? 'View comment in context' : 'View post & comments',
      target: e.target,
      targetType: e.targetType,
      targetAuthorPubkey: e.targetAuthorPubkey,
      action: e.action,
      unattributable: e.reportType === UNATTRIBUTED_REPORT_TYPE,
    };
  });
}

/**
 * Status pill colors. Per design: "the only red is danger."
 * - Danger (Removed, Banned, Locked, Edited, Pinned) → danger fg/bg.
 * - Neutral/muted (Restored, Unlocked, Unpinned) → textSecondary on surfaceAlt (no green).
 */
function statusColors(status: StatusKind): {fg: string; bg: string} {
  switch (status) {
    case 'Restored':
    case 'Unlocked':
    case 'Unpinned':
      return {fg: colors.textSecondary, bg: colors.surfaceAlt};
    default:
      return {fg: colors.danger, bg: colors.dangerBg};
  }
}

// ── Organizer standing-rules card ────────────────────────────────────────────

/**
 * The organizer's curated rail. Renders in the SAME row style as the Channels tab (gradient avatar,
 * name, grey sub-line) so a featured channel/group/person looks identical to how it appears
 * elsewhere in the app — not a bespoke card.
 *
 * The sub-line is the organizer's label ("Start here") when set, else the entry's type. An
 * unreachable row — a featured group whose metadata this member can't see, because NIP-29 groups are
 * off-firehose — is dimmed and inert rather than hidden: the organizer chose to feature it, so it
 * stays visible, but tapping something we can't open would dead-end.
 */

/** Which open-route a featured row uses. Every group variant opens as a group; an open community is
 * still a NIP-53 channel; a user opens as their profile. */
function featuredRouteType(kind: FeaturedSpaceRow['kind']): 'channel' | 'group' | 'user' {
  if (kind === 'user') return 'user';
  if (kind === 'channel' || kind === 'open') return 'channel';
  return 'group';
}

/** Fallback sub-line when the organizer set no label — describes what the entry is. */
const FEATURED_TYPE_LABEL: Record<FeaturedSpaceRow['kind'], string> = {
  channel: 'Channel',
  open: 'Open community',
  group: 'Group',
  'group-closed': 'Closed group',
  'group-private': 'Private group',
  'group-broadcast': 'Broadcast channel',
  user: 'Featured member',
};

function FeaturedRail({
  spaces,
  onOpen,
}: {
  spaces: readonly FeaturedSpaceRow[];
  onOpen?: (ref: string, type: 'channel' | 'group' | 'user') => void;
}): React.JSX.Element {
  return (
    <View style={s.featuredWrap}>
      <View style={s.featuredSection}>
        <Text style={s.featuredHeading}>⭐ FEATURED</Text>
      </View>
      {spaces.map(sp => (
        <Pressable
          key={sp.ref}
          style={[s.featuredRow, !sp.reachable && s.featuredRowUnreachable]}
          disabled={!sp.reachable}
          onPress={() => onOpen?.(sp.ref, featuredRouteType(sp.kind))}
          accessibilityRole="button"
          accessibilityLabel={`Open ${sp.name}`}
        >
          <GradientAvatar gradient={sp.gradient} seed={sp.seed} size={44} shape={sp.shape} />
          <View style={s.featuredRowBody}>
            <Text style={s.featuredName} numberOfLines={1}>{sp.name}</Text>
            <Text style={s.featuredSub} numberOfLines={1}>
              {sp.label || FEATURED_TYPE_LABEL[sp.kind]}
            </Text>
          </View>
        </Pressable>
      ))}
    </View>
  );
}

function GuideCard({
  guideText,
  guideTitle,
  guideUpdatedAt,
  nowMs,
}: {
  guideText: string;
  guideTitle: string;
  guideUpdatedAt?: number;
  nowMs: number;
}): React.JSX.Element {
  const [expanded, setExpanded] = useState(false);
  const updated = guideUpdatedAt ? ` · updated ${relTime(guideUpdatedAt, nowMs)} ago` : '';
  return (
    <View style={s.guideWrap}>
      {/* Outlined rounded card with a curved 3px left accent (borderLeftWidth follows the radius —
          same technique as the content-warning box), unified with the other design-language boxes. */}
      <View style={s.guideCard}>
        <Text style={s.guideEyebrow}>📌 FROM THE ORGANIZERS</Text>
        <Text style={s.guideTitle}>{guideTitle}</Text>
        <Text style={s.guideBody} numberOfLines={expanded ? undefined : 5}>
          {guideText}
        </Text>
        <Pressable
          onPress={() => setExpanded(e => !e)}
          hitSlop={6}
          style={s.guideToggle}
          accessibilityLabel={expanded ? 'Collapse community rules' : 'Expand community rules'}>
          <Text style={s.guideToggleText}>
            {expanded ? 'Show less' : 'Read full rules'}
            <Text style={s.guideChevron}>{expanded ? '  ⌃' : '  ⌄'}</Text>
          </Text>
        </Pressable>
        <View style={s.guideFooter}>
          <Text style={s.guideMeta}>{`Set by the organizers${updated}`}</Text>
        </View>
      </View>
    </View>
  );
}

// ── Shared entry card body content ────────────────────────────────────────────

/** The inner content of a log entry card, shared by grouped and timeline layouts. */
function EntryCardContent({row}: {row: Row}): React.JSX.Element {
  return (
    <>
      <View style={s.entryTopRow}>
        <Text style={s.entryAction}>{row.actionLabel}</Text>
        <View style={s.flex1} />
        <Text style={s.entryAt}>{row.at}</Text>
      </View>
      <View style={s.entryModRow}>
        <GradientDot size={18} gradient={row.modGradient} seed={row.modSeed} />
        <Text style={s.entryModLine}>{`by ${row.modName}`}</Text>
      </View>
      <Text style={s.entrySnippet} numberOfLines={1}>
        {row.snippet}
      </Text>
      {row.tags.length > 0 && (
        <View style={s.entryTags}>
          {row.tags.map(t => (
            <View key={t} style={s.tagPill}>
              <Text style={s.tagPillText}>{t}</Text>
            </View>
          ))}
        </View>
      )}
    </>
  );
}

// ── Log entry card (grouped layout) ──────────────────────────────────────────

function EntryCard({row, onOpen}: {row: Row; onOpen: () => void}): React.JSX.Element {
  return (
    <Pressable
      onPress={onOpen}
      style={s.entryCard}
      accessibilityLabel={`${row.actionLabel} by ${row.modName}, ${row.at} ago. Tap to view details.`}>
      <View style={s.entryGlyphTile}>
        <Text style={s.entryGlyph}>{row.glyph}</Text>
      </View>
      <View style={s.entryBody}>
        <EntryCardContent row={row} />
      </View>
    </Pressable>
  );
}

// ── Timeline layout entry ─────────────────────────────────────────────────────

/**
 * A single row in the Timeline layout: a 30px-wide left rail with a 2px vertical connector
 * line and a 28px rounded-square glyph node, and a full-width entry card to the right.
 */
function TimelineEntry({row, onOpen}: {row: Row; onOpen: () => void}): React.JSX.Element {
  return (
    <View style={s.timelineRow}>
      {/* left rail: connector line + glyph node */}
      <View style={s.timelineRail}>
        <View style={s.timelineConnector} />
        <View style={s.timelineNode}>
          <Text style={s.timelineNodeGlyph}>{row.glyph}</Text>
        </View>
      </View>
      {/* entry card to the right */}
      <Pressable
        onPress={onOpen}
        style={s.timelineCard}
        accessibilityLabel={`${row.actionLabel} by ${row.modName}, ${row.at} ago. Tap to view details.`}>
        <EntryCardContent row={row} />
      </Pressable>
    </View>
  );
}

// ── Detail bottom-sheet ──────────────────────────────────────────────────────

/** Build a `LogPostOpenInfo` from a row for the `onOpenLogPost` handoff. */
function buildLogPostInfo(row: Row): LogPostOpenInfo {
  const kindLabel =
    row.targetType === 'comment'
      ? 'Comment'
      : row.status === 'Locked'
      ? 'Locked thread'
      : 'Post';

  const bannerTone: 'removed' | 'intact' =
    row.status === 'Removed' || row.status === 'Banned' ? 'removed' : 'intact';

  const displayStatus = row.status === 'Banned' ? 'Removed' : row.status;
  const bannerText = `${displayStatus} by ${row.modName}${row.where ? ' · ' + row.where : ''}`;

  const composerClosed = row.status === 'Removed' || row.status === 'Banned' || row.status === 'Locked';
  const closedText =
    row.status === 'Locked'
      ? 'This thread is locked.'
      : 'Commenting is closed on removed content.';

  return {
    targetId: row.target,
    targetType: row.targetType,
    kindLabel,
    bannerTone,
    bannerText,
    bannerReason: row.reason,
    composerClosed,
    closedText,
  };
}

/**
 * Detail sheet. Android's `<Modal>` reliably presents only when it stays mounted and its `visible`
 * prop toggles false→true — a conditionally-mounted `<Modal visible>` frequently fails to appear on
 * Android (the app-wide "always-mount + toggle visible" rule that every other shipped sheet follows).
 * So the Modal stays mounted at all times, driven by `visible`, and the last row is retained through
 * the slide-out so the sheet keeps its content while closing.
 */
function DetailSheet({
  visible,
  row,
  isModerator,
  onClose,
  onOpenPost,
  onOpenLogPost,
  onRestore,
}: {
  visible: boolean;
  row: Row | null;
  isModerator: boolean;
  onClose: () => void;
  onOpenPost?: (targetId: string) => void;
  onOpenLogPost?: (info: LogPostOpenInfo) => void;
  onRestore?: (targetId: string, targetType: ModTargetType, authorPubkey?: string) => void;
}): React.JSX.Element {
  // Retain the last non-null row so the slide-out still renders content after `row` clears on close.
  const [lastRow, setLastRow] = useState<Row | null>(row);
  useEffect(() => {
    if (row) setLastRow(row);
  }, [row]);
  const shown = row ?? lastRow;
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      {shown && (
        <DetailSheetBody
          row={shown}
          isModerator={isModerator}
          onClose={onClose}
          onOpenPost={onOpenPost}
          onOpenLogPost={onOpenLogPost}
          onRestore={onRestore}
        />
      )}
    </Modal>
  );
}

/** The inner surface of the detail sheet — only rendered with a non-null row. */
function DetailSheetBody({
  row,
  isModerator,
  onClose,
  onOpenPost,
  onOpenLogPost,
  onRestore,
}: {
  row: Row;
  isModerator: boolean;
  onClose: () => void;
  onOpenPost?: (targetId: string) => void;
  onOpenLogPost?: (info: LogPostOpenInfo) => void;
  onRestore?: (targetId: string, targetType: ModTargetType, authorPubkey?: string) => void;
}): React.JSX.Element {
  const sc = statusColors(row.status);

  // Whether we can open a post/comment view — user bans have no post to open.
  const canOpenPost = row.targetType !== 'user';

  function handleOpenPost(): void {
    if (!canOpenPost) return;
    if (onOpenLogPost) {
      onOpenLogPost(buildLogPostInfo(row));
    } else if (onOpenPost) {
      onOpenPost(row.target);
    }
  }

  // Sub-line in the header: "{where} · {at} ago" or just "{at} ago".
  const whereTime = `${row.where ? row.where + ' · ' : ''}${row.at} ago`;

  return (
    <View style={s.sheetRoot}>
      <Pressable style={s.scrim} onPress={onClose} accessibilityLabel="Close details" />
      <View style={s.sheet}>
        <View style={s.sheetHandleWrap}>
          <View style={s.sheetHandle} />
        </View>
        <ScrollView contentContainerStyle={s.sheetContent} showsVerticalScrollIndicator={false}>
          {/* header */}
          <View style={s.sheetHeader}>
            <View style={s.sheetGlyphTile}>
              <Text style={s.sheetGlyph}>{row.glyph}</Text>
            </View>
            <View style={s.flex1}>
              <Text style={s.sheetTitle}>{row.actionLabel}</Text>
              <Text style={s.sheetWhere}>{whereTime}</Text>
            </View>
          </View>

          {row.tags.length > 0 && (
            <View style={s.sheetTags}>
              {row.tags.map(t => (
                <View key={t} style={s.sheetTagPill}>
                  <Text style={s.sheetTagText}>{t}</Text>
                </View>
              ))}
            </View>
          )}

          {/* removed content */}
          <Text style={s.sheetEyebrow}>REMOVED CONTENT</Text>
          <Pressable
            style={s.removedCard}
            onPress={canOpenPost ? handleOpenPost : undefined}
            accessibilityLabel={canOpenPost ? row.viewLabel : 'Removed content'}>
            <View style={s.removedAuthorRow}>
              <GradientDot size={24} gradient={row.authorGradient} seed={row.authorSeed} />
              <Text style={s.removedAuthorName}>{row.authorName}</Text>
              <View style={s.flex1} />
              <View style={[s.statusTag, {backgroundColor: sc.bg}]}>
                <Text style={[s.statusTagText, {color: sc.fg}]}>{row.status.toUpperCase()}</Text>
              </View>
            </View>
            <Text style={s.removedSnippet}>{row.snippet}</Text>
            {canOpenPost && (onOpenLogPost || onOpenPost) && (
              <View style={s.removedViewRow}>
                <Text style={s.removedViewText}>{`${row.viewLabel} ›`}</Text>
              </View>
            )}
          </Pressable>

          {/* reason */}
          <Text style={s.sheetEyebrow}>REASON</Text>
          <Text style={s.reasonText}>{row.reason}</Text>

          {/* moderator */}
          <View style={s.modCard}>
            <GradientDot size={30} gradient={row.modGradient} seed={row.modSeed} />
            <View style={s.flex1}>
              <Text style={s.modCardName}>{row.modName}</Text>
              <Text style={s.modCardSub}>{`Moderator · ${row.at} ago`}</Text>
            </View>
            {isModerator && onRestore && row.action === 'hide' && !row.unattributable && (
              <Pressable
                hitSlop={8}
                onPress={() => onRestore(row.target, row.targetType, row.targetAuthorPubkey)}
                accessibilityLabel={row.targetType === 'user' ? 'Unhide this member' : 'Restore this content'}>
                <Text style={s.restoreBtn}>
                  {row.targetType === 'user' ? 'Unhide' : 'Restore'}
                </Text>
              </Pressable>
            )}
          </View>

          <Text style={s.sheetFooter}>
            🔒 Removed content stays hidden from the feed but is kept in this append-only log.
          </Text>
        </ScrollView>
      </View>
    </View>
  );
}

// ── Filter chips ─────────────────────────────────────────────────────────────

type CatFilter = 'all' | 'post' | 'comment' | 'other';
const CHIPS: {id: CatFilter; label: string}[] = [
  {id: 'all', label: 'All'},
  {id: 'post', label: 'Posts'},
  {id: 'comment', label: 'Comments'},
  {id: 'other', label: 'Other'},
];

// ── Layout toggle ─────────────────────────────────────────────────────────────

type Layout = 'grouped' | 'timeline';

function LayoutToggle({
  layout,
  onChange,
}: {
  layout: Layout;
  onChange: (l: Layout) => void;
}): React.JSX.Element {
  return (
    <View style={s.layoutToggle}>
      <Pressable
        onPress={() => onChange('grouped')}
        style={[s.layoutBtn, layout === 'grouped' ? s.layoutBtnActive : s.layoutBtnInactive]}
        accessibilityLabel="Grouped layout"
        accessibilityState={{selected: layout === 'grouped'}}>
        <Text style={[s.layoutBtnText, layout === 'grouped' ? s.layoutBtnTextActive : s.layoutBtnTextInactive]}>
          Grouped
        </Text>
      </Pressable>
      <Pressable
        onPress={() => onChange('timeline')}
        style={[s.layoutBtn, layout === 'timeline' ? s.layoutBtnActive : s.layoutBtnInactive]}
        accessibilityLabel="Timeline layout"
        accessibilityState={{selected: layout === 'timeline'}}>
        <Text style={[s.layoutBtnText, layout === 'timeline' ? s.layoutBtnTextActive : s.layoutBtnTextInactive]}>
          Timeline
        </Text>
      </Pressable>
    </View>
  );
}

// ── Flattened list model (for FlatList virtualization) ────────────────────────

/**
 * The mod log is virtualized via FlatList. Both layouts flatten to a single typed row stream so
 * the list windows instead of mounting every EntryCard/TimelineEntry at once (the log is an
 * unbounded, community-lifetime scan). The grouped layout interleaves day-label markers; per-item
 * spacing carries the exact margins the old nested `View`s produced (groupItems gap 9 / marginBottom
 * 16; timeline cards already own their marginBottom), so the rendered layout is pixel-identical.
 */
type ListItem =
  | {type: 'group-label'; key: string; label: string}
  | {type: 'entry'; key: string; row: Row; layout: Layout; lastInGroup: boolean};

/** Flatten grouped/timeline rows into one virtualizable stream, preserving order and spacing. */
function buildListData(
  layout: Layout,
  rows: Row[],
  groups: {label: string; items: Row[]}[],
): ListItem[] {
  if (layout === 'timeline') {
    return rows.map(r => ({type: 'entry' as const, key: r.key, row: r, layout, lastInGroup: false}));
  }
  const out: ListItem[] = [];
  for (const g of groups) {
    out.push({type: 'group-label', key: `label:${g.label}`, label: g.label.toUpperCase()});
    g.items.forEach((r, i) =>
      out.push({type: 'entry', key: r.key, row: r, layout, lastInGroup: i === g.items.length - 1}),
    );
  }
  return out;
}

// ── Screen ───────────────────────────────────────────────────────────────────

export function GuideAndLog({
  isModerator,
  guideText,
  guideTitle = 'Community standing rules',
  guideUpdatedAt,
  announcementText,
  featuredSpaces = [],
  onOpenFeatured,
  entries = [],
  getProfile,
  onOpenPost,
  onOpenLogPost,
  onRestore,
  onOpenModTools,
  pendingReportCount = 0,
}: GuideAndLogProps): React.JSX.Element {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<CatFilter>('all');
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [layout, setLayout] = useState<Layout>('grouped');

  // One "now" per entries-snapshot keeps every relative timestamp consistent and
  // prevents nowMs from changing every render and defeating the useMemo deps below.
  // `entries` is a deliberate non-reactive trigger: re-read the clock only when the log
  // changes, not on every unrelated re-render.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const nowMs = useMemo(() => Date.now(), [entries]);

  const allRows = useMemo(() => buildRows(entries, getProfile, nowMs), [entries, getProfile, nowMs]);

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return allRows.filter(r => {
      if (filter !== 'all' && r.cat !== filter) return false;
      if (!q) return true;
      return [r.actionLabel, r.snippet, r.modName, r.authorName, ...r.tags, r.where ?? '']
        .join(' ')
        .toLowerCase()
        .includes(q);
    });
  }, [allRows, query, filter]);

  // Group filtered rows by day, preserving the newest-first order within each bucket.
  const groups = useMemo(() => {
    const order: Array<'Today' | 'Yesterday' | 'Earlier'> = ['Today', 'Yesterday', 'Earlier'];
    const byDay: Record<string, Row[]> = {};
    for (const r of rows) {
      const bucket = dayBucket(r.timestamp, nowMs);
      (byDay[bucket] = byDay[bucket] ?? []).push(r);
    }
    return order.filter(o => byDay[o]?.length).map(o => ({label: o, items: byDay[o]!}));
  }, [rows, nowMs]);

  const total = allRows.length;
  const filtering = !!query.trim() || filter !== 'all';
  const countLabel = filtering ? `${rows.length} of ${total}` : `${total} action${total === 1 ? '' : 's'}`;

  const openRow = openKey ? allRows.find(r => r.key === openKey) ?? null : null;

  // Flattened, virtualizable row stream (day-label markers + entries) for the FlatList body.
  const listData = useMemo(() => buildListData(layout, rows, groups), [layout, rows, groups]);

  const keyExtractor = useCallback((it: ListItem) => it.key, []);

  const renderItem = useCallback<ListRenderItem<ListItem>>(
    ({item}) => {
      if (item.type === 'group-label') {
        return <Text style={s.groupLabelRow}>{item.label}</Text>;
      }
      const open = (): void => setOpenKey(item.row.key);
      if (item.layout === 'timeline') {
        // timelineCard already carries its own marginBottom; just pad it into the list gutter.
        return (
          <View style={s.timelineItem}>
            <TimelineEntry row={item.row} onOpen={open} />
          </View>
        );
      }
      // Grouped: 9px between siblings (groupItems gap), 16px after the last entry of a group.
      return (
        <View style={[s.groupedItem, item.lastInGroup ? s.groupedItemLast : s.groupedItemMid]}>
          <EntryCard row={item.row} onOpen={open} />
        </View>
      );
    },
    [],
  );

  const listHeader = (
    <>
      {/* moderator-only entry to the console — present only when the organizer-signed roster
          makes this viewer a moderator (the integrator passes onOpenModTools only then). */}
      {isModerator && onOpenModTools && (
        <Pressable style={s.modToolsCard} onPress={onOpenModTools} accessibilityLabel="Open moderator tools">
          <View style={s.modToolsIcon}>
            <Text style={s.modToolsGlyph}>🛡️</Text>
          </View>
          <View style={s.flex1}>
            <Text style={s.modToolsTitle}>Moderator tools</Text>
            <Text style={s.modToolsSub}>Review reports &amp; manage bans</Text>
          </View>
          {pendingReportCount > 0 && (
            <View style={s.modToolsBadge}>
              <Text style={s.modToolsBadgeText}>{pendingReportCount}</Text>
            </View>
          )}
          <Text style={s.modToolsChevron}>›</Text>
        </Pressable>
      )}
      {/* organizer announcement — an ephemeral notice, separate from the standing rules */}
      {!!announcementText && (
        <View style={s.announcement}>
          <Text style={s.announcementText}>📣 {announcementText}</Text>
        </View>
      )}
      {/* organizer-curated spaces — ordered by the organizer, below the notice */}
      {featuredSpaces.length > 0 && (
        <FeaturedRail spaces={featuredSpaces} onOpen={onOpenFeatured} />
      )}
      {/* organizer standing rules */}
      {!!guideText && (
        <GuideCard
          guideText={guideText}
          guideTitle={guideTitle}
          guideUpdatedAt={guideUpdatedAt}
          nowMs={nowMs}
        />
      )}

      {/* mod log header + count + layout toggle */}
      <View style={s.logHeader}>
        <Text style={s.logHeading}>MODERATION LOG</Text>
        <Text style={s.logCount}>{countLabel}</Text>
        <View style={s.flex1} />
        <LayoutToggle layout={layout} onChange={setLayout} />
      </View>

      {/* search */}
      <View style={s.searchWrap}>
        <View style={s.searchBox}>
          <Text style={s.searchIcon}>🔍</Text>
          <TextInput
            style={s.searchInput}
            placeholder="Search removals, tags, moderators…"
            placeholderTextColor={colors.textMuted}
            value={query}
            onChangeText={setQuery}
            autoCapitalize="none"
            autoCorrect={false}
          />
        </View>
      </View>

      {/* filter chips */}
      <View style={s.chipRow}>
        {CHIPS.map(c => {
          const active = filter === c.id;
          return (
            <Pressable
              key={c.id}
              onPress={() => setFilter(c.id)}
              style={[s.chip, active ? s.chipActive : s.chipInactive]}
              accessibilityLabel={`Filter by ${c.label}`}
              accessibilityState={{selected: active}}>
              <Text style={[s.chipText, active ? s.chipTextActive : s.chipTextInactive]}>
                {c.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </>
  );

  return (
    <View style={s.root}>
      <FlatList
        data={listData}
        keyExtractor={keyExtractor}
        renderItem={renderItem}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={s.scroll}
        ListHeaderComponent={listHeader}
        // Trailing gutter that matches the old list container's paddingBottom (16/18px). Only shown
        // when rows are present, so the empty state keeps its own generous padding.
        ListFooterComponent={listData.length > 0 ? <View style={s.listFooterPad} /> : null}
        ListEmptyComponent={
          <Text style={s.empty}>
            {total === 0 ? 'Nothing has been moderated yet.' : 'Nothing matches your search.'}
          </Text>
        }
      />

      {/* Always mounted — Android only reliably shows a Modal when `visible` toggles false→true,
          not when a `<Modal visible>` is conditionally mounted. Driven by whether a row is open. */}
      <DetailSheet
        visible={!!openRow}
        row={openRow}
        isModerator={isModerator}
        onClose={() => setOpenKey(null)}
        onOpenPost={
          onOpenPost
            ? targetId => {
                setOpenKey(null);
                onOpenPost(targetId);
              }
            : undefined
        }
        onOpenLogPost={
          onOpenLogPost
            ? info => {
                setOpenKey(null);
                onOpenLogPost(info);
              }
            : undefined
        }
        onRestore={onRestore}
      />
    </View>
  );
}

// ── Styles ───────────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.bg},
  scroll: {paddingBottom: 32},
  flex1: {flex: 1},

  // moderator-only entry card
  modToolsCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginHorizontal: 14,
    marginTop: 14,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.accent,
    borderRadius: 12,
    paddingVertical: 13,
    paddingHorizontal: 14,
  },
  modToolsIcon: {
    width: 36,
    height: 36,
    borderRadius: 10,
    backgroundColor: colors.surfaceAlt,
    borderWidth: 1,
    borderColor: colors.borderLight,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modToolsGlyph: {fontSize: 18},
  modToolsTitle: {fontSize: 15, fontWeight: '700', color: colors.textPrimary},
  modToolsSub: {fontSize: 12, color: colors.textMuted, marginTop: 2},
  modToolsBadge: {
    minWidth: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: colors.danger,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 6,
  },
  modToolsBadgeText: {color: '#ffffff', fontSize: 12, fontWeight: '700'},
  modToolsChevron: {fontSize: 20, color: colors.textMuted, marginLeft: 4},

  // organizer announcement banner. Insets match modToolsCard/guideWrap (14) — the list's
  // contentContainer has no horizontal padding of its own, so a card without a margin here
  // renders full-bleed against both screen edges.
  announcement: {
    backgroundColor: 'rgba(79,142,236,0.12)',
    borderColor: 'rgba(79,142,236,0.35)',
    borderWidth: 1,
    borderRadius: 10,
    padding: 12,
    marginHorizontal: 14,
    marginTop: 14,
  },
  announcementText: {color: '#9ecbff', fontSize: 14, fontWeight: '600'},

  // organizer-curated featured spaces rail
  // Featured rail — mirrors the Channels tab's section header + row styles (MainScreen channelSection
  // / channelRow) so a featured entry is visually identical to how it appears in the channel list.
  featuredWrap: {paddingBottom: 4},
  featuredSection: {paddingHorizontal: space.lg, paddingTop: 13, paddingBottom: 5},
  featuredHeading: {fontSize: 11, color: colors.textMuted, fontWeight: '700', letterSpacing: 0.6},
  featuredRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: space.lg,
    paddingVertical: 11,
    borderBottomColor: colors.border,
    borderBottomWidth: 1,
  },
  featuredRowUnreachable: {opacity: 0.5},
  featuredRowBody: {flex: 1, minWidth: 0, gap: 3},
  featuredName: {color: colors.textPrimary, fontSize: 16, fontWeight: weight.semibold},
  featuredSub: {color: colors.textSecondary, fontSize: 13.5, lineHeight: 19},

  // organizer card
  guideWrap: {paddingHorizontal: 14, paddingTop: 14, paddingBottom: 4},
  guideCard: {
    backgroundColor: colors.surfaceAlt,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 8,
    // Curved stiq-blue left accent: a 3px left border follows the rounded corners (same technique
    // as the content-warning box), unifying this card with the other design-language boxes.
    borderLeftWidth: 3,
    borderLeftColor: colors.accent,
    paddingVertical: 14,
    paddingHorizontal: 15,
  },
  guideEyebrow: {
    fontSize: 11,
    color: colors.textMuted,
    fontWeight: '700',
    letterSpacing: 0.88,
    marginBottom: 8,
  },
  guideTitle: {fontSize: 17, fontWeight: '700', color: colors.textPrimary, marginBottom: 9},
  guideBody: {fontSize: 14.5, lineHeight: 23.49, color: colors.textSecondary},
  guideToggle: {marginTop: 11, alignSelf: 'flex-start'},
  guideToggleText: {fontSize: 13.5, fontWeight: '600', color: colors.accent},
  guideChevron: {fontSize: 11, color: colors.accent},
  guideFooter: {marginTop: 12, paddingTop: 11, borderTopWidth: 1, borderTopColor: colors.border},
  guideMeta: {fontSize: 11.5, color: colors.textMuted},

  // mod log header
  logHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingTop: 16,
    paddingBottom: 9,
    gap: 8,
  },
  logHeading: {fontSize: 11, color: colors.textMuted, fontWeight: '700', letterSpacing: 0.88},
  logCount: {fontSize: 11.5, color: colors.textMuted},

  // layout toggle (segmented pill)
  layoutToggle: {flexDirection: 'row', gap: 2},
  layoutBtn: {borderRadius: 999, borderWidth: 1, paddingVertical: 3, paddingHorizontal: 9},
  layoutBtnActive: {backgroundColor: colors.accent, borderColor: colors.accent},
  layoutBtnInactive: {backgroundColor: 'transparent', borderColor: colors.borderLight},
  layoutBtnText: {fontSize: 11.5, fontWeight: '600'},
  layoutBtnTextActive: {color: '#ffffff'},
  layoutBtnTextInactive: {color: colors.textSecondary},

  // search
  searchWrap: {paddingHorizontal: 14, paddingBottom: 10},
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 10,
    paddingVertical: 9,
    paddingHorizontal: 12,
  },
  searchIcon: {fontSize: 14, opacity: 0.7},
  searchInput: {flex: 1, padding: 0, color: colors.textPrimary, fontSize: 14},

  // filter chips
  chipRow: {flexDirection: 'row', gap: 7, paddingHorizontal: 14, paddingBottom: 12},
  chip: {borderRadius: 999, borderWidth: 1, paddingVertical: 6, paddingHorizontal: 14},
  chipActive: {backgroundColor: colors.accent, borderColor: colors.accent},
  chipInactive: {backgroundColor: 'transparent', borderColor: colors.borderLight},
  chipText: {fontSize: 12.5, fontWeight: '600'},
  chipTextActive: {color: '#ffffff'},
  chipTextInactive: {color: colors.textSecondary},

  // grouped list — day label + per-item gutters that reproduce the old nested-View spacing under
  // FlatList (which has no `gap`): 14px horizontal list padding, 9px between siblings, 16px after
  // the last entry of a group; the day label keeps its old 2px inset inside the 14px gutter (→16).
  groupLabelRow: {
    fontSize: 11,
    color: colors.textMuted,
    fontWeight: '700',
    letterSpacing: 0.88,
    paddingTop: 6,
    paddingHorizontal: 16,
    paddingBottom: 9,
  },
  groupedItem: {paddingHorizontal: 14},
  groupedItemMid: {marginBottom: 9},
  groupedItemLast: {marginBottom: 16},
  timelineItem: {paddingHorizontal: 14},
  // Trailing gutter matching the old list container's paddingBottom (the inner list View sat inside
  // the scroll's paddingBottom:32, which is preserved on contentContainerStyle).
  listFooterPad: {height: 18},
  empty: {textAlign: 'center', color: colors.textMuted, fontSize: 14, paddingVertical: 30, paddingHorizontal: 24},

  // entry card (grouped layout)
  entryCard: {
    flexDirection: 'row',
    gap: 11,
    alignItems: 'flex-start',
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 12,
    paddingVertical: 12,
    paddingHorizontal: 13,
  },
  entryGlyphTile: {
    width: 30,
    height: 30,
    borderRadius: 9,
    backgroundColor: colors.surfaceAlt,
    borderWidth: 1,
    borderColor: colors.borderLight,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 1,
  },
  entryGlyph: {fontSize: 15},
  entryBody: {flex: 1, minWidth: 0},

  // entry card shared content (used in both grouped and timeline)
  entryTopRow: {flexDirection: 'row', alignItems: 'center', gap: 8},
  entryAction: {fontSize: 14.5, fontWeight: '600', color: colors.textPrimary},
  entryAt: {fontSize: 11.5, color: colors.textMuted},
  entryModRow: {flexDirection: 'row', alignItems: 'center', gap: 7, marginTop: 5},
  entryModLine: {fontSize: 12.5, color: colors.textSecondary},
  entrySnippet: {
    borderLeftWidth: 2,
    borderLeftColor: colors.borderLight,
    paddingLeft: 10,
    marginTop: 9,
    fontSize: 13,
    color: colors.textSecondary,
    lineHeight: 18.85,
    fontStyle: 'italic',
  },
  entryTags: {flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 10},
  tagPill: {
    backgroundColor: colors.surfaceAlt,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 999,
    paddingVertical: 2,
    paddingHorizontal: 8,
  },
  tagPillText: {fontSize: 11, color: colors.textSecondary},

  // timeline layout
  timelineRow: {flexDirection: 'row', gap: 0},
  timelineRail: {
    width: 30,
    flexShrink: 0,
    position: 'relative',
  },
  timelineConnector: {
    position: 'absolute',
    left: 14,
    top: 0,
    bottom: 0,
    width: 2,
    backgroundColor: colors.border,
  },
  timelineNode: {
    position: 'relative',
    zIndex: 1,
    marginTop: 2,
    width: 28,
    height: 28,
    borderRadius: 9,
    backgroundColor: colors.surfaceAlt,
    borderWidth: 1,
    borderColor: colors.borderLight,
    alignItems: 'center',
    justifyContent: 'center',
  },
  timelineNodeGlyph: {fontSize: 14},
  timelineCard: {
    flex: 1,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 11,
    paddingVertical: 12,
    paddingHorizontal: 13,
    marginBottom: 12,
    marginLeft: 4,
    minWidth: 0,
  },

  // detail sheet
  sheetRoot: {flex: 1, justifyContent: 'flex-end'},
  scrim: {...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(0,0,0,0.6)'},
  sheet: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
    borderTopWidth: 1,
    borderTopColor: colors.borderLight,
    paddingTop: 8,
    paddingBottom: 20,
    maxHeight: '90%',
  },
  sheetHandleWrap: {alignItems: 'center', paddingTop: 6, paddingBottom: 14},
  sheetHandle: {width: 38, height: 5, borderRadius: 3, backgroundColor: colors.borderLight},
  sheetContent: {paddingHorizontal: 18},
  sheetHeader: {flexDirection: 'row', alignItems: 'center', gap: 12},
  sheetGlyphTile: {
    width: 42,
    height: 42,
    borderRadius: 12,
    backgroundColor: colors.surfaceAlt,
    borderWidth: 1,
    borderColor: colors.borderLight,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sheetGlyph: {fontSize: 20},
  sheetTitle: {fontSize: 18, fontWeight: '700', color: colors.textPrimary},
  sheetWhere: {fontSize: 12.5, color: colors.textMuted, marginTop: 2},
  sheetTags: {flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 14},
  sheetTagPill: {
    backgroundColor: colors.surfaceAlt,
    borderWidth: 1,
    borderColor: colors.borderLight,
    borderRadius: 999,
    paddingVertical: 3,
    paddingHorizontal: 10,
  },
  sheetTagText: {fontSize: 11.5, color: colors.textSecondary},
  sheetEyebrow: {
    fontSize: 11,
    color: colors.textMuted,
    fontWeight: '700',
    letterSpacing: 0.88,
    marginTop: 18,
    marginBottom: 8,
  },
  removedCard: {
    backgroundColor: colors.surfaceAlt,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 12,
    paddingVertical: 13,
    paddingHorizontal: 14,
  },
  removedAuthorRow: {flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 9},
  removedAuthorName: {fontSize: 13, fontWeight: '600', color: colors.textSecondary},
  statusTag: {borderRadius: 999, paddingVertical: 2, paddingHorizontal: 8},
  statusTagText: {fontSize: 10, fontWeight: '700', letterSpacing: 0.4},
  removedSnippet: {fontSize: 15, color: colors.textPrimary, lineHeight: 22.48, opacity: 0.85},
  removedViewRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 11,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  removedViewText: {color: colors.accent, fontSize: 12.5, fontWeight: '600'},
  reasonText: {fontSize: 14.5, color: colors.textSecondary, lineHeight: 22.48},
  modCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    marginTop: 16,
    paddingVertical: 11,
    paddingHorizontal: 13,
    backgroundColor: colors.surfaceAlt,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 12,
  },
  modCardName: {fontSize: 13.5, fontWeight: '600', color: colors.textPrimary},
  modCardSub: {fontSize: 11.5, color: colors.textMuted},
  restoreBtn: {color: colors.accent, fontSize: 12.5, fontWeight: '600'},
  sheetFooter: {flexDirection: 'row', marginTop: 14, fontSize: 12, color: colors.textMuted, lineHeight: 18},
});
