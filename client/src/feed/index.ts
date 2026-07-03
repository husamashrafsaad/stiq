/**
 * Feed public API (PLAN.md §2 / Step 12).
 */
export {normalizeTag, normalizeTags, postTags} from './tags';
export {buildPost, publishPost, type Signer} from './compose';
export {
  createPostPublisher,
  type PostPublisher,
  type PostResult,
  type RelayPublisher,
} from './publisher';
export {
  buildFeed,
  toFeedItem,
  itemsWithTag,
  type FeedItem,
  type Feed,
  type ModeratedLogItem,
} from './feed';
export {
  buildReaction,
  castVote,
  reactionValue,
  reactionTarget,
  scoreReactions,
  scoreForPost,
  myVote,
  type VoteDirection,
  type Score,
} from './voting';
export {
  buildComment,
  publishComment,
  commentParentId,
  commentRootId,
  refOf,
  type EventRef,
} from './comments';
export {buildThread, countComments, flattenThread, type CommentNode} from './thread';
export {visibleNodes, ThreadCollapse} from './collapse';
export {PostCard} from './components/PostCard';
export {FeedList} from './components/FeedList';
export {Composer, type ComposerProps} from './components/Composer';
export {VoteBar, type VoteBarProps} from './components/VoteBar';
export {CommentItem, type CommentItemProps} from './components/CommentItem';
export {ThreadView, type ThreadViewProps} from './components/ThreadView';
export {CommentComposer, type CommentComposerProps} from './components/CommentComposer';
export {MessageComposer, type MessageComposerProps} from './components/MessageComposer';
export {SavedEmbedSheet} from './components/SavedEmbedSheet';
export {FullMessageEditor, type FullMessageEditorEmbed} from './components/FullMessageEditor';
export {
  sortFeed,
  arrangeFeed,
  feedTags,
  type SortMode,
  type FeedView,
  type TagCount,
} from './sort';
