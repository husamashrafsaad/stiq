/**
 * Channels public API (PLAN.md §3.7 / Step 20).
 */
export {
  createChannel,
  broadcastToChannel,
  buildChannelCreate,
  buildChannelMessage,
  parseChannel,
  messageChannelId,
  getChannel,
  channelMessages,
  type Channel,
  type ChannelMetadata,
} from './channels';
export {buildChannelView, type ChannelViewModel} from './view';
export {ChannelView, type ChannelViewProps} from './components/ChannelView';
export {CreateChannel, type CreateChannelProps} from './components/CreateChannel';
