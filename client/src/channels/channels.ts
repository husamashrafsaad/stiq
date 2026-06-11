/**
 * Channels (PLAN.md §3.7 / Step 20) — Telegram-like, account-owned, NIP-28.
 *
 * A channel is created by a `kind 40` event signed by the owner's npub (so it's attached to
 * that account). The owner broadcasts `kind 42` messages referencing the channel id. Readers
 * who have the channel id (from the owner's profile, §3.8) fetch its messages.
 */
import type {Event} from 'nostr-tools/pure';
import {Kind} from '../nostr/events';
import type {EventStore} from '../nostr/store';
import type {UnsignedEvent} from '../keys/keystore';
import type {Signer} from '../feed/compose';

export interface ChannelMetadata {
  name: string;
  about?: string;
  picture?: string;
}

export interface Channel {
  id: string; // the kind-40 event id
  owner: string; // hex pubkey
  name: string;
  about?: string;
  picture?: string;
}

function safeJson(content: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(content) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

export function buildChannelCreate(meta: ChannelMetadata): UnsignedEvent {
  return {
    kind: Kind.ChannelCreate,
    created_at: Math.floor(Date.now() / 1000),
    tags: [],
    content: JSON.stringify(meta),
  };
}

/** Create a channel owned by the signer's account. */
export function createChannel(signer: Signer, meta: ChannelMetadata): Promise<Event> {
  return signer.sign(buildChannelCreate(meta));
}

export function buildChannelMessage(channelId: string, content: string): UnsignedEvent {
  const trimmed = content.trim();
  if (!trimmed) {
    throw new Error('channel message is empty');
  }
  return {
    kind: Kind.ChannelMessage,
    created_at: Math.floor(Date.now() / 1000),
    tags: [['e', channelId, '', 'root']],
    content: trimmed,
  };
}

/** Owner broadcast into a channel. */
export function broadcastToChannel(
  signer: Signer,
  channelId: string,
  content: string,
): Promise<Event> {
  return signer.sign(buildChannelMessage(channelId, content));
}

export function parseChannel(event: Event): Channel | null {
  if (event.kind !== Kind.ChannelCreate) {
    return null;
  }
  const meta = safeJson(event.content);
  return {
    id: event.id,
    owner: event.pubkey,
    name: str(meta.name) ?? 'channel',
    about: str(meta.about),
    picture: str(meta.picture),
  };
}

/** The channel id a kind-42 message targets (its root `e` tag), or null. */
export function messageChannelId(event: Event): string | null {
  if (event.kind !== Kind.ChannelMessage) {
    return null;
  }
  for (const tag of event.tags) {
    if (tag[0] === 'e' && tag[1]) {
      return tag[1];
    }
  }
  return null;
}

/** A channel definition from the cache (the kind-40 event by id). */
export function getChannel(store: EventStore, channelId: string): Channel | null {
  const event = store.getById(channelId);
  return event ? parseChannel(event) : null;
}

/** A channel's broadcast messages from the cache, oldest first. */
export function channelMessages(store: EventStore, channelId: string): Event[] {
  return store
    .query({kinds: [Kind.ChannelMessage]})
    .filter(message => messageChannelId(message) === channelId)
    .sort((a, b) => a.created_at - b.created_at);
}
