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

/** Display metadata for each label (chip text + accent color). */
export const LABEL_META: Record<PostLabel, {text: string; color: string; bg: string}> = {
  insight: {text: 'INSIGHT', color: '#9ecbff', bg: '#1f2b3a'},
  question: {text: 'QUESTION', color: '#c9a9ff', bg: '#2a1f3a'},
  discussion: {text: 'DISCUSSION', color: '#9ee6c4', bg: '#173026'},
  personal: {text: 'PERSONAL', color: '#ffc9a9', bg: '#3a261f'},
  fun: {text: 'FUN', color: '#ffe49e', bg: '#332b14'},
};

// Insight qualification thresholds.
const INSIGHT_MIN_PARAGRAPHS = 3;
const INSIGHT_MIN_PARAGRAPH_CHARS = 150;
const INSIGHT_MIN_TOTAL_CHARS = 550;

/** Split a body into non-empty paragraphs (blank-line separated). */
export function paragraphsOf(content: string): string[] {
  return content
    .split(/\n\s*\n/)
    .map(p => p.trim())
    .filter(p => p.length > 0);
}

/**
 * Whether a post qualifies to be labelled an "Insight": at least 3 paragraphs, each ≥150
 * characters, and a total body over 550 characters. (A title is required separately.)
 */
export function qualifiesAsInsight(content: string): boolean {
  const trimmed = content.trim();
  if (trimmed.length <= INSIGHT_MIN_TOTAL_CHARS) return false;
  const paras = paragraphsOf(trimmed);
  if (paras.length < INSIGHT_MIN_PARAGRAPHS) return false;
  return paras.every(p => p.length >= INSIGHT_MIN_PARAGRAPH_CHARS);
}

/** Labels a user may currently apply to a post, given its title + body. */
export function availableLabels(title: string, content: string): PostLabel[] {
  if (!title.trim()) return []; // all labels require a title
  return POST_LABELS.filter(l => (l === 'insight' ? qualifiesAsInsight(content) : true));
}
