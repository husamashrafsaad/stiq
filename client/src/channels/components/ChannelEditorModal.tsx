/**
 * ChannelEditorModal — backward-compatible alias for the shared {@link FullMessageEditor}.
 *
 * The full-screen "expand to editor" surface now lives in `feed/` so channels, group chat, DMs, and
 * comments all reach the SAME editor (see FullMessageEditor's docblock). This file preserves the old
 * import path/names used by ChannelView and GroupView.
 */
export {
  FullMessageEditor as ChannelEditorModal,
  type FullMessageEditorEmbed as ChannelEditorEmbed,
} from '../../feed/components/FullMessageEditor';
