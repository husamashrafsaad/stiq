/**
 * NostrLinkPreview — inline card for nostr:nevent1… / nostr:naddr1… / nostr:note1… URIs.
 *
 * If a lookup function is provided and the referenced event is in the local store, shows the
 * author name and a short content excerpt. Otherwise falls back to a generic "Nostr post" chip.
 * Tapping the card calls onOpen with the resolved event ID.
 */
import React from 'react';
import * as nip19 from 'nostr-tools/nip19';
import {RefEmbed, embedFromSummary, embedFromSpaceRef} from '../feed/components/RefEmbed';
import {SPACE_EMBED_PREFIX, parseSpaceEmbed} from '../channels/spaceEmbed';

export interface NostrEventSummary {
  /** Resolved hex event id of the referenced event (for navigation). */
  id?: string;
  pubkey: string;
  content: string;
  name?: string;
  /** Event kind — lets an embed label itself "Referenced post / comment / channel post". */
  kind?: number;
  /** Article title (NIP-23 `title` / NIP-14 `subject`), if any. */
  title?: string;
  /** The author's gradient identity, for the embed's avatar. */
  gradient?: import('../media/gradient').GradientSpec;
  /** For comment embeds: the title (or short excerpt) of the root post the comment lives under. */
  rootTitle?: string;
  /** For comment embeds: the id of the root post — lets a tapped embed open that thread. */
  rootId?: string;
}

export interface NostrLinkPreviewProps {
  uri: string;
  onLookup?: (id: string) => NostrEventSummary | null;
  onOpen?: (id: string) => void;
}

export function decodeNostrUri(uri: string): string | null {
  try {
    const ref = uri.replace(/^nostr:/, '');
    const decoded = nip19.decode(ref);
    if (decoded.type === 'nevent') return decoded.data.id;
    if (decoded.type === 'note') return decoded.data as string;
    if (decoded.type === 'naddr') {
      // Addressable event (e.g. a NIP-23 article) — there's no single event id to return, so
      // resolve to its {kind,pubkey,d-tag} coordinate instead (the same `kind:pubkey:identifier`
      // format the runtime's naddr lookup/fetch path keys on), rather than dropping the ref.
      const {kind, pubkey, identifier} = decoded.data;
      return `${kind}:${pubkey}:${identifier}`;
    }
    return null;
  } catch {
    return null;
  }
}

export function NostrLinkPreview({uri, onLookup, onOpen}: NostrLinkPreviewProps): React.JSX.Element {
  // A `stiq:space:…` token is SELF-CONTAINED (name + gradient carried in the token) — render it
  // fully offline, no onLookupEvent round-trip. Per the tap contract, the FULL raw token (not a
  // decoded id/coordinate) is handed to onOpen so the handler can read the carried name for the
  // request-to-join dialog. A malformed token (parseSpaceEmbed returns null) renders nothing.
  if (uri.startsWith(SPACE_EMBED_PREFIX)) {
    const ref = parseSpaceEmbed(uri);
    if (!ref) return <></>;
    return <RefEmbed view={embedFromSpaceRef(ref)} onPress={() => onOpen?.(uri)} />;
  }
  // Resolve straight from the URI so addressable refs (naddr / articles) work too — the resolver
  // returns the event's hex id for navigation. Fall back to the id/coordinate decodable directly
  // from a nevent/note/naddr URI (used when the ref hasn't resolved through onLookup yet).
  const summary = onLookup ? onLookup(uri) : null;
  const id = summary?.id ?? decodeNostrUri(uri);
  const view = embedFromSummary(summary) ?? {
    kind: 'Referenced post',
    where: 'the community',
    title: 'Tap to open',
  };
  return <RefEmbed view={view} onPress={() => { if (id && onOpen) onOpen(id); }} />;
}
