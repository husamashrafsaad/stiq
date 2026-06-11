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
export {PostCard} from './components/PostCard';
export {FeedList} from './components/FeedList';
export {Composer, type ComposerProps} from './components/Composer';
export {VoteBar, type VoteBarProps} from './components/VoteBar';
