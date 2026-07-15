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

/**
 * NIP-22 conflict resolution: comments on a root *kind-1 note* are NOT valid kind-1111 targets
 * per NIP-22 (1111 is for non-kind-1 roots). Instead publish a standard kind-1 event with
 * NIP-10 positional threading and a `['t','stiq-comment']` marker, so it is 100% relay-standard
 * yet routable back into our dedicated comment UI on ingestion.
 */
export const STIQ_COMMENT_MARKER = 'stiq-comment';

export function buildNoteComment(content: string, root: EventRef, parent: EventRef): UnsignedEvent {
  const trimmed = content.trim();
  if (!trimmed) {
    throw new Error('comment content is empty');
  }
  const tags: string[][] = [['e', root.id, '', 'root']];
  if (parent.id !== root.id) {
    tags.push(['e', parent.id, '', 'reply']);
  }
  tags.push(['p', root.pubkey]);
  if (parent.pubkey !== root.pubkey) {
    tags.push(['p', parent.pubkey]);
  }
  tags.push(['t', STIQ_COMMENT_MARKER]);
  return {
    kind: Kind.Post,
    created_at: Math.floor(Date.now() / 1000),
    tags,
    content: trimmed,
  };
}

/** Whether an event is a hybrid kind-1 Stiq comment (NIP-10 + 'stiq-comment' marker). */
export function isStiqComment(event: Event): boolean {
  return event.kind === Kind.Post && event.tags.some(t => t[0] === 't' && t[1] === STIQ_COMMENT_MARKER);
}

/**
 * Build a comment under any root, choosing the representation per NIP-22:
 *   - root is a kind-1 note  → hybrid kind-1 + 'stiq-comment'
 *   - root is anything else  → kind-1111 (articles, polls, channel messages)
 */
export function buildPostComment(content: string, root: EventRef, parent: EventRef): UnsignedEvent {
  return root.kind === Kind.Post
    ? buildNoteComment(content, root, parent)
    : buildComment(content, root, parent);
}

/** The NIP-10 e-tag with a given marker (root/reply), or undefined. */
function markedETag(event: Event, marker: string): string | undefined {
  return event.tags.find(t => t[0] === 'e' && t[1] && t[3] === marker)?.[1];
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

/** The immediate parent id of a comment, across both kind-1111 and hybrid kind-1 forms. */
export function commentParentId(event: Event): string | null {
  if (event.kind === Kind.Comment) {
    return firstTagValue(event, 'e');
  }
  if (isStiqComment(event)) {
    // NIP-10: a 'reply' marker is the immediate parent; a top-level comment has only 'root'.
    return markedETag(event, 'reply') ?? markedETag(event, 'root') ?? firstTagValue(event, 'e');
  }
  return null;
}

/** The thread root id of a comment, across both kind-1111 and hybrid kind-1 forms. */
export function commentRootId(event: Event): string | null {
  if (event.kind === Kind.Comment) {
    return firstTagValue(event, 'E');
  }
  if (isStiqComment(event)) {
    return markedETag(event, 'root') ?? firstTagValue(event, 'e');
  }
  return null;
}

/**
 * The thread ROOT's author pubkey of a comment, across both kind-1111 and hybrid kind-1 forms.
 * NIP-22 kind-1111 comments carry it in the uppercase 'P' tag. Hybrid kind-1 'stiq-comment' notes
 * have no NIP-22 'P' tag at all — but `buildNoteComment` always pushes root.pubkey's 'p' tag BEFORE
 * the optional parent.pubkey one, so the FIRST lowercase 'p' tag on a hybrid comment is always the
 * root author, whether the comment is top-level or nested. Returns null for anything that isn't one
 * of the two comment shapes Stiq produces, or when the relevant tag is missing/empty.
 */
export function commentRootAuthor(event: Event): string | null {
  if (event.kind === Kind.Comment) {
    return firstTagValue(event, 'P');
  }
  if (isStiqComment(event)) {
    return firstTagValue(event, 'p');
  }
  return null;
}

/**
 * The immediate PARENT's author pubkey of a comment, across both kind-1111 and hybrid kind-1 forms.
 * NIP-22 kind-1111 comments carry it in the lowercase 'p' tag. Hybrid kind-1 'stiq-comment' notes have
 * no NIP-22 lowercase-'p' semantics — reasoning from `buildNoteComment` above: it always pushes
 * root.pubkey's 'p' tag FIRST, then pushes a SECOND 'p' tag for parent.pubkey only when
 * `parent.pubkey !== root.pubkey`. So a hybrid comment's 'p' tags mean:
 *   - two 'p' tags  → the SECOND one is the parent author (root and parent are different people).
 *   - one 'p' tag   → the parent author IS the root author — either because this is a genuine
 *     top-level comment (parent === root, so trivially same author), or because it's a nested reply
 *     whose parent happens to be authored by the same person as the root (buildNoteComment collapses
 *     that case to a single tag too, since it keys the second push on pubkey equality, not id
 *     equality). Either way the single tag correctly IS the parent author, so we return it rather
 *     than treating "only one tag" as "unknown".
 *
 * ORDERING-ASSUMPTION CAVEAT (read before reusing this for anything security-sensitive): the hybrid
 * branch relies on `buildNoteComment`'s tag EMISSION ORDER, which is a Stiq-only convention — NIP-10
 * does not define which 'p' tag is "the parent" for a plain kind-1 note. `isStiqComment()` only checks
 * for the `['t','stiq-comment']` marker, so a comment from a different (or future) client that reuses
 * this marker without replicating the exact push order would be misattributed here. It is NOT a
 * cross-client-robust discriminator, only a same-client one. A sturdier alternative — resolving
 * `commentParentId()`'s target event from the local store and reading its `.pubkey` directly — exists
 * for the in-app path, but headless push derivation (headlessNotify.ts) has no event store at all, so
 * any caller shared between both paths would still need to fall back to this same tag-order heuristic
 * there; that split isn't worth the extra code path for what is, in practice, an own-client format.
 * Returns null for anything that isn't one of the two comment shapes Stiq produces, or when no 'p' tag
 * is present at all.
 */
export function commentParentAuthor(event: Event): string | null {
  if (event.kind === Kind.Comment) {
    return firstTagValue(event, 'p');
  }
  if (isStiqComment(event)) {
    const pTags = event.tags.filter(t => t[0] === 'p' && t[1]).map(t => t[1]);
    if (pTags.length === 0) return null;
    return (pTags.length >= 2 ? pTags[1] : pTags[0]) ?? null;
  }
  return null;
}
