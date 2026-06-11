/**
 * Moderation events (PLAN.md §3.4). "Remove" emits a signed NIP-56 report (kind 1984)
 * referencing the offending post. The data is append-only: the post is never deleted;
 * clients hide it when they see a report from a moderator (Step 9).
 */
import type {Event} from 'nostr-tools/pure';
import {Kind} from '../nostr/events';
import type {UnsignedEvent} from '../keys/keystore';

/** NIP-56 report types (the 3rd element of the `e` tag). */
export type ReportType =
  | 'nudity'
  | 'malware'
  | 'profanity'
  | 'illegal'
  | 'spam'
  | 'impersonation'
  | 'other';

export interface RemoveOptions {
  /** Author pubkey of the offending post (adds a `p` tag). */
  authorPubkey?: string;
  reportType?: ReportType;
  /** Human-readable reason (event content). */
  reason?: string;
}

/** Anything that can sign — `Identity` satisfies this (keystore-backed). */
export interface Signer {
  sign(unsigned: UnsignedEvent): Promise<Event>;
}

/** Build the unsigned kind-1984 report that hides `postId`. */
export function buildRemoveReport(postId: string, opts: RemoveOptions = {}): UnsignedEvent {
  const tags: string[][] = [['e', postId, opts.reportType ?? 'other']];
  if (opts.authorPubkey) {
    tags.push(['p', opts.authorPubkey]);
  }
  return {
    kind: Kind.Report,
    created_at: Math.floor(Date.now() / 1000),
    tags,
    content: opts.reason ?? '',
  };
}

/** Sign a removal report via the keystore. The result is ready to publish to the relay. */
export function removePost(
  signer: Signer,
  postId: string,
  opts: RemoveOptions = {},
): Promise<Event> {
  return signer.sign(buildRemoveReport(postId, opts));
}

/** The post id a report targets (its first `e` tag), or null. */
export function reportedPostId(report: Event): string | null {
  if (report.kind !== Kind.Report) {
    return null;
  }
  for (const tag of report.tags) {
    if (tag[0] === 'e' && tag[1]) {
      return tag[1];
    }
  }
  return null;
}
