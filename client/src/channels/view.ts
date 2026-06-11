/**
 * Channel view-model (PLAN.md §3.7 / Step 21). Assembles a channel + its broadcast messages
 * from the cache and whether the viewer owns it (owner-only broadcast).
 */
import type {Event} from 'nostr-tools/pure';
import type {EventStore} from '../nostr/store';
import {getChannel, channelMessages, type Channel} from './channels';

export interface ChannelViewModel {
  channel: Channel | null;
  messages: Event[];
  isOwner: boolean;
}

export function buildChannelView(
  store: EventStore,
  channelId: string,
  viewerPubkey: string,
): ChannelViewModel {
  const channel = getChannel(store, channelId);
  return {
    channel,
    messages: channelMessages(store, channelId),
    isOwner: channel !== null && channel.owner === viewerPubkey,
  };
}
