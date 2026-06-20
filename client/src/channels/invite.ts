/**
 * Channel invite links (PLAN.md Phase 4).
 *
 * Generates a deep-link URL that recipients can tap to open the channel
 * in the app. The host app handles `stiq://channel/<id>` on startup.
 */

/** Build a shareable invite link for a channel. */
export function buildInviteLink(channelId: string): string {
  return `stiq://channel/${encodeURIComponent(channelId)}`;
}
