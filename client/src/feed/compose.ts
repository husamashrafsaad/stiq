/**
 * Post composition (PLAN.md §2 / Step 12). A post is a kind-1 event carrying flair-style
 * `t` tags (NIP-12), signed via the keystore.
 */
import type {Event} from 'nostr-tools/pure';
import {Kind} from '../nostr/events';
import type {UnsignedEvent} from '../keys/keystore';
import {normalizeTags} from './tags';

export interface Signer {
  sign(unsigned: UnsignedEvent): Promise<Event>;
}

/** Build an unsigned kind-1 post with normalized `t` tags. Throws on empty content. */
export function buildPost(content: string, tags: string[] = []): UnsignedEvent {
  const trimmed = content.trim();
  if (!trimmed) {
    throw new Error('post content is empty');
  }
  return {
    kind: Kind.Post,
    created_at: Math.floor(Date.now() / 1000),
    tags: normalizeTags(tags).map(t => ['t', t]),
    content: trimmed,
  };
}

/** Sign a post via the keystore. The result is ready to publish to the relay. */
export function publishPost(signer: Signer, content: string, tags: string[] = []): Promise<Event> {
  return signer.sign(buildPost(content, tags));
}

/** Build an unsigned NIP-23 article (kind 30023) with a `title` and `d` tag. */
export function buildArticle(title: string, content: string, tags: string[] = []): UnsignedEvent {
  const trimmedTitle = title.trim();
  const trimmedContent = content.trim();
  if (!trimmedTitle) throw new Error('article title is empty');
  if (!trimmedContent) throw new Error('article content is empty');
  // d-tag: URL-safe slug derived from title; falls back to timestamp hex
  const dTag =
    trimmedTitle
      .toLowerCase()
      .replace(/\s+/g, '-')
      .replace(/[^a-z0-9-]/g, '')
      .slice(0, 64) || Date.now().toString(36);
  return {
    kind: Kind.Article,
    created_at: Math.floor(Date.now() / 1000),
    tags: [
      ['title', trimmedTitle],
      ['d', dTag],
      ...normalizeTags(tags).map(t => ['t', t]),
    ],
    content: trimmedContent,
  };
}

/** Sign an article via the keystore. */
export function publishArticle(signer: Signer, title: string, content: string, tags: string[] = []): Promise<Event> {
  return signer.sign(buildArticle(title, content, tags));
}
