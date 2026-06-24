/**
 * Threaded comments — event model (PLAN.md §2 / Step 14, sub-step 1).
 *
 * Comments are NIP-22 kind-1111 events. NIP-22 distinguishes the thread ROOT (uppercase
 * tags `E`/`K`/`P`) from the immediate PARENT (lowercase `e`/`k`/`p`):
 *   - a top-level comment on a post: root = parent = the post.
 *   - a reply to a comment: root = the post, parent = the comment.
 * This lets the thread builder (sub-step 2) reconstruct the tree from the cache.
 */
import type {Event} from 'nostr-tools/pure';
import {Kind} from '../nostr/events';
import type {UnsignedEvent} from '../keys/keystore';
import type {Signer} from './compose';

export interface EventRef {
  id: string;
  pubkey: string;
  kind: number;
}

export function refOf(event: Event): EventRef {
  return {id: event.id, pubkey: event.pubkey, kind: event.kind};
}

/** Build an unsigned kind-1111 comment under `parent`, scoped to thread `root`. */
export function buildComment(content: string, root: EventRef, parent: EventRef): UnsignedEvent {
  const trimmed = content.trim();
  if (!trimmed) {
    throw new Error('comment content is empty');
  }
  return {
    kind: Kind.Comment,
    created_at: Math.floor(Date.now() / 1000),
    tags: [
      // Root scope (uppercase).
      ['E', root.id, '', root.pubkey],
      ['K', String(root.kind)],
      ['P', root.pubkey],
      // Immediate parent (lowercase).
      ['e', parent.id, '', parent.pubkey],
      ['k', String(parent.kind)],
      ['p', parent.pubkey],
    ],
    content: trimmed,
  };
}

/**
 * Build a kind-1111 comment for a channel broadcast message, tagged with
 * `['context', 'channel']` so profile queries can exclude it.
 */
export function buildChannelComment(content: string, root: EventRef, parent: EventRef): UnsignedEvent {
  const base = buildComment(content, root, parent);
  return {...base, tags: [...base.tags, ['context', 'channel']]};
}

/** Sign a comment via the keystore. */
export function publishComment(
  signer: Signer,
  content: string,
  root: EventRef,
  parent: EventRef,
): Promise<Event> {
  return signer.sign(buildComment(content, root, parent));
}

function firstTagValue(event: Event, name: string): string | null {
  for (const tag of event.tags) {
    if (tag[0] === name && tag[1]) {
      return tag[1];
    }
  }
  return null;
}

/** The immediate parent id of a comment (lowercase `e`), or null. */
export function commentParentId(event: Event): string | null {
  if (event.kind !== Kind.Comment) {
    return null;
  }
  return firstTagValue(event, 'e');
}

/** The thread root id of a comment (uppercase `E`), or null. */
export function commentRootId(event: Event): string | null {
  if (event.kind !== Kind.Comment) {
    return null;
  }
  return firstTagValue(event, 'E');
}
