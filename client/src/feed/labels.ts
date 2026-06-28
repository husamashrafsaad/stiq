/**
 * Post labels (post "types"). A titled post may carry exactly one label, stored as a NIP-32
 * label tag: ['l', <label>, 'stiq.type']. All labels require a title. Most are free-choice;
 * "insight" additionally requires the body to meet a substance threshold (long-form).
 */

export const LABEL_NAMESPACE = 'stiq.type';

export const POST_LABELS = ['insight', 'question', 'discussion', 'personal', 'fun'] as const;
export type PostLabel = (typeof POST_LABELS)[number];

export function isPostLabel(value: string): value is PostLabel {
  return (POST_LABELS as readonly string[]).includes(value);
}

import {colors} from '../ui/theme';

/** Display metadata for each label (chip text + accent color). */
export const LABEL_META: Record<PostLabel, {text: string; color: string; bg: string}> = {
  insight: {text: 'INSIGHT', color: colors.labelInsight, bg: colors.labelInsightBg},
  question: {text: 'QUESTION', color: colors.labelQuestion, bg: colors.labelQuestionBg},
  discussion: {text: 'DISCUSSION', color: colors.labelDiscussion, bg: colors.labelDiscussionBg},
  personal: {text: 'PERSONAL', color: colors.labelPersonal, bg: colors.labelPersonalBg},
  fun: {text: 'FUN', color: colors.labelFun, bg: colors.labelFunBg},
};

// Insight qualification thresholds. "Insight" means a substantial, long-form post — but the
// gate has to be reachable from a phone keyboard, where people press Enter once (not twice)
// between lines. So paragraphs are split on ANY line break, the brittle per-paragraph minimum
// is gone, and a long unbroken wall of prose still qualifies via its sentence count.
const INSIGHT_MIN_TOTAL_CHARS = 400;
const INSIGHT_MIN_PARAGRAPHS = 3;
const INSIGHT_MIN_SENTENCES = 5;

/** Split a body into non-empty paragraphs, breaking on any run of newlines (single Enter counts). */
export function paragraphsOf(content: string): string[] {
  return content
    .split(/\n+/)
    .map(p => p.trim())
    .filter(p => p.length > 0);
}

/** Rough sentence count: runs of text ended by . ! ? (or the trailing fragment). */
function sentenceCount(content: string): number {
  return content
    .split(/[.!?]+/)
    .map(s => s.trim())
    .filter(s => s.length > 0).length;
}

/**
 * Whether a post qualifies to be labelled an "Insight": a substantial body (over 400 chars)
 * that is either structured into 3+ paragraphs OR reads as 5+ sentences. (A title is required
 * separately.)
 */
export function qualifiesAsInsight(content: string): boolean {
  const trimmed = content.trim();
  if (trimmed.length <= INSIGHT_MIN_TOTAL_CHARS) return false;
  return (
    paragraphsOf(trimmed).length >= INSIGHT_MIN_PARAGRAPHS ||
    sentenceCount(trimmed) >= INSIGHT_MIN_SENTENCES
  );
}

/** Labels a user may currently apply to a post, given its title + body. */
export function availableLabels(title: string, content: string): PostLabel[] {
  if (!title.trim()) return []; // all labels require a title
  return POST_LABELS.filter(l => (l === 'insight' ? qualifiesAsInsight(content) : true));
}
