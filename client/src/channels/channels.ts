/**
 * Channels — NIP-53 Live Activities.
 *
 * A channel is an addressable `kind:30311` event signed by the owner, identified by a `d`
 * tag. Its stable identity is the NIP-01 address coordinate `30311:<owner-pubkey>:<d>`,
 * which is what messages, subscriptions, and the UI reference (NOT a one-shot event id, so
 * the owner can edit channel metadata by re-publishing the same coordinate — latest wins).
 *
 * Messages are `kind:1311` (NIP-53 live chat) carrying an `["a", "<coord>", "", "root"]`
 * tag. Channels are open and ride the firehose (NIP-53's openness rationale), unlike the old
 * NIP-28 channels which required scoped discovery.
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
  /** Addressable coordinate `30311:<owner>:<d>` — the stable channel identity. */
  id: string;
  owner: string; // hex pubkey
  name: string;
  about?: string;
  picture?: string;
}

/** NIP-01 addressable coordinate for a 30311 event. */
export function channelCoord(pubkey: string, d: string): string {
  return `${Kind.LiveActivity}:${pubkey}:${d}`;
}

function tagValue(event: Event, name: string): string | undefined {
  const t = event.tags.find(tag => tag[0] === name && tag[1]);
  return t?.[1];
}

/** Generate a short random `d` identifier for a new channel. */
function newChannelD(): string {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

export function buildChannelCreate(meta: ChannelMetadata): UnsignedEvent {
  const tags: string[][] = [
    ['d', newChannelD()],
    ['title', meta.name],
    ['status', 'live'],
  ];
  if (meta.about) tags.push(['summary', meta.about]);
  if (meta.picture) tags.push(['image', meta.picture]);
  return {
    kind: Kind.LiveActivity,
    created_at: Math.floor(Date.now() / 1000),
    tags,
    content: '',
  };
}

/** Create a channel owned by the signer's account. */
export function createChannel(signer: Signer, meta: ChannelMetadata): Promise<Event> {
  return signer.sign(buildChannelCreate(meta));
}

export function buildChannelMessage(channelCoordinate: string, content: string): UnsignedEvent {
  const trimmed = content.trim();
  if (!trimmed) {
    throw new Error('channel message is empty');
  }
  return {
    kind: Kind.LiveChat,
    created_at: Math.floor(Date.now() / 1000),
    tags: [['a', channelCoordinate, '', 'root']],
    content: trimmed,
  };
}

/** Owner broadcast into a channel. */
export function broadcastToChannel(
  signer: Signer,
  channelCoordinate: string,
  content: string,
): Promise<Event> {
  return signer.sign(buildChannelMessage(channelCoordinate, content));
}

export function parseChannel(event: Event): Channel | null {
  if (event.kind !== Kind.LiveActivity) {
    return null;
  }
  const d = tagValue(event, 'd');
  if (!d) return null;
  return {
    id: channelCoord(event.pubkey, d),
    owner: event.pubkey,
    name: tagValue(event, 'title') ?? 'channel',
    about: tagValue(event, 'summary'),
    picture: tagValue(event, 'image'),
  };
}

/** The channel coordinate a kind-1311 message targets (its `a` tag), or null. */
export function messageChannelId(event: Event): string | null {
  if (event.kind !== Kind.LiveChat) {
    return null;
  }
  for (const tag of event.tags) {
    if (tag[0] === 'a' && tag[1]) {
      return tag[1];
    }
  }
  return null;
}

/** A channel definition from the cache by coordinate — latest 30311 wins (addressable). */
export function getChannel(store: EventStore, channelCoordinate: string): Channel | null {
  const latest = store
    .query({kinds: [Kind.LiveActivity]})
    .filter(ev => {
      const ch = parseChannel(ev);
      return ch !== null && ch.id === channelCoordinate;
    })
    .sort((a, b) => b.created_at - a.created_at)[0];
  return latest ? parseChannel(latest) : null;
}

/** A channel's chat messages from the cache, oldest first. */
export function channelMessages(store: EventStore, channelCoordinate: string): Event[] {
  return store
    .query({kinds: [Kind.LiveChat]})
    .filter(message => messageChannelId(message) === channelCoordinate)
    .sort((a, b) => a.created_at - b.created_at);
}
