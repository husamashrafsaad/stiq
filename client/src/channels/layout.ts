/**
 * Social layout map — the ONE place a space's social type is turned into a visual layout (S-1 of the
 * redesign). The mockup has exactly three message visuals; everything downstream consumes a
 * `SpaceLayout`, never re-derives it from scattered `broadcast`/`private` booleans (RC-2).
 *
 *   card-plain    — public NIP-53 channel: single owner, authored card WITHOUT a per-message header.
 *   card-authored — private / broadcast NIP-29 channel: authored card WITH a header (multi-author).
 *   bubble        — DM (NIP-17) and group chat (NIP-29 group): left/right chat bubbles.
 */
export type SpaceLayout = 'card-plain' | 'card-authored' | 'bubble';

export interface SpaceShape {
  protocol: 'channel' | 'group' | 'dm';
  /** NIP-29 group flagged private (members-only read). */
  private?: boolean;
  /** NIP-29 group flagged broadcast (only admins post top-level). */
  broadcast?: boolean;
}

/** Map a space's social type to its message layout. Pure; the single decision point. */
export function layoutForSpace(s: SpaceShape): SpaceLayout {
  if (s.protocol === 'channel') return 'card-plain'; // public NIP-53: owner implicit, no header
  if (s.protocol === 'dm') return 'bubble';
  if (s.private || s.broadcast) return 'card-authored'; // private / broadcast channel
  return 'bubble'; // plain group chat
}

/** Whether a layout renders the authored card chrome (vs chat bubbles). */
export function isCardLayout(layout: SpaceLayout): boolean {
  return layout === 'card-plain' || layout === 'card-authored';
}

/** Whether a card layout shows the per-message author header. */
export function showsAuthorHeader(layout: SpaceLayout): boolean {
  return layout === 'card-authored';
}
