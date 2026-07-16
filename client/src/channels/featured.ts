/**
 * Featured spaces — the organizer's curated, ordered rail at the top of the Log tab.
 *
 * The organizer publishes an ordered list of space refs (moderation/organizerConfig.ts,
 * d="stiq:featured"); this module resolves each ref against what the client actually knows about
 * that space and produces a render-ready row.
 *
 * TWO THINGS ARE DELIBERATELY SPLIT, and the split is the whole design:
 *   - The NAME belongs to the space's OWNER. It is read live from the space's own metadata
 *     (30311 for channels, 39000 for groups) so renaming a channel renames it everywhere,
 *     including here. The organizer cannot rewrite what someone else's space is called.
 *   - The LABEL belongs to the ORGANIZER. It is a short chip riding alongside ("Start here"),
 *     carried in the organizer's own signed doc.
 *
 * REACHABILITY. NIP-53 channels ride the firehose, so their 30311 is cached even for a member who
 * never joined — a featured channel always resolves. NIP-29 groups are membership-gated and
 * off-firehose: a non-member has no 39000 for a featured group, so `name` falls back to the
 * organizer's curation-time snapshot and `reachable` goes false. The rail still renders the row
 * (the organizer chose to feature it) but the caller can present it as a join-first affordance
 * rather than a dead tap. A featured USER is always reachable — any pubkey opens a profile with no
 * membership or firehose precondition — so its only variable is the name (the viewer's learned
 * display name, else the organizer's snapshot).
 */
import type {Channel} from './channels';
import type {GroupState} from './groups';
import type {FeaturedSpace} from '../moderation/organizerConfig';

/** The kind of entry a row points at — drives the icon and how a tap is routed. */
export type FeaturedKind =
  | 'channel' // NIP-53, owner-voiced broadcast
  | 'open' // NIP-53 with mode=open — a public channel with many voices
  | 'group' // NIP-29, open + public
  | 'group-closed' // NIP-29, join needs an admin's approval
  | 'group-private' // NIP-29, members-only readership
  | 'group-broadcast' // NIP-29, admins-only posting
  | 'user'; // a featured person — opens their profile

/** Per-kind glyph. Emoji-only by house rule (see the design-system handoff — no icon fonts). */
const KIND_GLYPH: Record<FeaturedKind, string> = {
  channel: '📢',
  open: '🌐',
  group: '👥',
  'group-closed': '🔒',
  'group-private': '🕶️',
  'group-broadcast': '📣',
  user: '👤',
};

export function featuredGlyph(kind: FeaturedKind): string {
  return KIND_GLYPH[kind];
}

/** A resolved, render-ready featured row. */
export interface FeaturedRow {
  /** The space ref — channel coordinate or group id. Stable; safe as a list key. */
  ref: string;
  /** Owner's live name when known, else the organizer's snapshot, else a type-appropriate stand-in. */
  name: string;
  /** Organizer's chip text, if they set one. */
  label?: string;
  kind: FeaturedKind;
  glyph: string;
  /** True when the space's own metadata is cached — i.e. the row can be opened right now. */
  reachable: boolean;
}

/** Narrow a channel to its precise featured kind. */
function channelKind(ch: Channel | undefined): FeaturedKind {
  return ch?.openCommunity ? 'open' : 'channel';
}

/**
 * Narrow a group to its precise featured kind. Order matters: `private` is the strongest signal
 * (members-only readership) and wins over closed/broadcast, because it is what a viewer most needs
 * to understand about the row before tapping it.
 */
function groupKind(g: GroupState | undefined): FeaturedKind {
  if (!g) return 'group';
  if (g.private) return 'group-private';
  if (g.closed) return 'group-closed';
  if (g.broadcast) return 'group-broadcast';
  return 'group';
}

/**
 * Resolve the organizer's featured list against what this client knows.
 *
 * Pure: takes the caches (and a name lookup for users) rather than a store, so it is trivially
 * testable and can't trigger a query. Preserves the organizer's order exactly. Never throws on an
 * unknown ref — an unresolvable channel/group degrades to an unreachable row with the organizer's
 * snapshot name.
 *
 * `nameForUser` resolves a user ref (hex pubkey) to the viewer's learned display name; it is the
 * only per-viewer input (the display-name phonebook), kept as a plain function so this stays pure.
 */
export function resolveFeatured(
  featured: readonly FeaturedSpace[] | undefined,
  channels: readonly Channel[],
  groups: readonly GroupState[],
  nameForUser?: (pubkey: string) => string | undefined,
): FeaturedRow[] {
  if (!featured || featured.length === 0) return [];
  const byChannel = new Map(channels.map(c => [c.id, c]));
  const byGroup = new Map(groups.map(g => [g.id, g]));

  return featured.map(f => {
    if (f.type === 'user') {
      return {
        ref: f.ref,
        name: nameForUser?.(f.ref) || f.name || 'Member',
        label: f.label,
        kind: 'user',
        glyph: KIND_GLYPH.user,
        // A pubkey always opens a profile — no membership/firehose precondition.
        reachable: true,
      };
    }
    if (f.type === 'channel') {
      const ch = byChannel.get(f.ref);
      const kind = channelKind(ch);
      return {
        ref: f.ref,
        name: ch?.name || f.name || 'Channel',
        label: f.label,
        kind,
        glyph: KIND_GLYPH[kind],
        reachable: !!ch,
      };
    }
    const g = byGroup.get(f.ref);
    const kind = groupKind(g);
    return {
      ref: f.ref,
      name: g?.name || f.name || 'Group',
      label: f.label,
      kind,
      glyph: KIND_GLYPH[kind],
      reachable: !!g,
    };
  });
}
