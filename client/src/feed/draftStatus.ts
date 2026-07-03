/**
 * Draft readiness + list grouping for the Drafts screen.
 *
 * The status chip on a draft card is computed with the SAME rule engine the composer uses to
 * gate publishing (`evaluatePost` against the organizer's PostRules) — so a draft and the
 * editor never disagree about whether it's publishable. Only the wording differs: the card
 * phrases the first blocker as a short actionable message ("12 more words to publish").
 */
import type {Draft} from './drafts';
import {evaluatePost, wordCount, type PostKind, type PostRules} from './postRules';
import {bodyForMeasure} from './inlineMedia';

/** Title present ⇒ article (kind-30023); otherwise a note (kind-1). Same rule as the composer. */
export function draftKind(d: Pick<Draft, 'title'>): PostKind {
  return d.title.trim() ? 'article' : 'note';
}

/** The measured length shown on the card: words for articles, characters for notes. Inline media
 * tokens (voice/picture base64) are stripped first so they don't inflate the count. */
export function draftMeasure(d: Pick<Draft, 'title' | 'content'>): number {
  const body = bodyForMeasure(d.content);
  return draftKind(d) === 'article' ? wordCount(body) : body.length;
}

/** "436 words" / "104 chars" — the card's footer count. */
export function draftCountLabel(d: Pick<Draft, 'title' | 'content'>): string {
  const n = draftMeasure(d);
  return draftKind(d) === 'article' ? `${n} words` : `${n} chars`;
}

export interface DraftStatus {
  level: 'ok' | 'warn';
  message: string;
}

/**
 * Readiness of a draft under the community's post rules. Mirrors the composer's publish gate:
 * empty drafts and rule violations warn; everything else is "Ready to publish".
 *
 * Channel drafts are chat messages, not feed posts — they carry no label picker, so a
 * label-required rule is not held against them.
 */
export function draftStatus(d: Draft, rules: PostRules): DraftStatus {
  if (!d.title.trim() && !d.content.trim()) {
    return {level: 'warn', message: 'Add some text to publish'};
  }
  const kind = draftKind(d);
  const isChannelDraft = d.location?.kind === 'channel';
  let violations = evaluatePost({kind, body: bodyForMeasure(d.content), label: d.label ?? null}, rules);
  if (isChannelDraft) violations = violations.filter(v => v !== 'label-required');
  const rule = kind === 'article' ? rules.article : rules.note;
  const measure = draftMeasure(d);
  const unit = kind === 'article' ? 'words' : 'characters';
  // Blocker priority mirrors the composer's hint order: length first, then the label.
  if (violations.includes('too-short')) {
    return {level: 'warn', message: `${rule.min - measure} more ${unit} to publish`};
  }
  if (violations.includes('too-long')) {
    return {level: 'warn', message: `${measure - rule.max} over the ${rule.max} limit`};
  }
  if (violations.includes('label-required')) {
    return {level: 'warn', message: 'Add a label to publish'};
  }
  return {level: 'ok', message: 'Ready to publish'};
}

// ── Recency grouping ─────────────────────────────────────────────────────────

export const DRAFT_BUCKETS = ['Today', 'This week', 'Older'] as const;
export type DraftBucket = (typeof DRAFT_BUCKETS)[number];

/** Local-midnight timestamp for a given moment. */
function dayStart(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** Which list section a draft belongs to, from its save time. */
export function draftBucket(savedAt: number, nowMs: number = Date.now()): DraftBucket {
  const today = dayStart(nowMs);
  if (savedAt >= today) return 'Today';
  if (savedAt >= today - 6 * 86400_000) return 'This week';
  return 'Older';
}

/** Relative save-time label: "Just now", "35m ago", "2h ago", "Yesterday", "4d ago", "Jun 12". */
export function draftWhen(savedAt: number, nowMs: number = Date.now()): string {
  const diff = Math.max(0, nowMs - savedAt);
  if (diff < 60_000) return 'Just now';
  if (diff < 3600_000) return `${Math.floor(diff / 60_000)}m ago`;
  const today = dayStart(nowMs);
  if (savedAt >= today) return `${Math.floor(diff / 3600_000)}h ago`;
  if (savedAt >= today - 86400_000) return 'Yesterday';
  if (savedAt >= today - 6 * 86400_000) return `${Math.floor((today - savedAt) / 86400_000) + 1}d ago`;
  return new Date(savedAt).toLocaleDateString(undefined, {month: 'short', day: 'numeric'});
}

// ── Filtering ────────────────────────────────────────────────────────────────

export type DraftFilter = 'all' | 'note' | 'article' | 'channel';

/**
 * Apply a filter chip. `note`/`article` select by post kind; `channel` selects drafts headed
 * for a named channel/group/DM destination (saved mid-compose in that space).
 */
export function filterDrafts(drafts: readonly Draft[], filter: DraftFilter): Draft[] {
  switch (filter) {
    case 'all':
      return [...drafts];
    case 'channel':
      return drafts.filter(d => d.location?.kind === 'channel');
    default:
      return drafts.filter(d => draftKind(d) === filter);
  }
}

/** Group + sort drafts for the list: fixed bucket order, newest first inside each bucket. */
export function groupDrafts(
  drafts: readonly Draft[],
  nowMs: number = Date.now(),
): {bucket: DraftBucket; drafts: Draft[]}[] {
  const byBucket = new Map<DraftBucket, Draft[]>();
  for (const d of drafts) {
    const b = draftBucket(d.savedAt, nowMs);
    const list = byBucket.get(b);
    if (list) list.push(d);
    else byBucket.set(b, [d]);
  }
  return DRAFT_BUCKETS.filter(b => byBucket.has(b)).map(bucket => ({
    bucket,
    drafts: byBucket.get(bucket)!.sort((a, b) => b.savedAt - a.savedAt),
  }));
}

/** One-line plain-text preview of a draft body (markdown markers stripped, whitespace collapsed). */
export function draftSnippet(content: string): string {
  return content
    .replace(/\[\[pic:[^\]]+\]\]/g, '▦ picture')
    .replace(/\[\[voice:[^\]]+\]\]/g, '🎙 voice')
    .replace(/nostr:[a-z0-9]+/gi, '[reference]')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '[image]')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^[#>\-*\s]+/gm, '')
    .replace(/[*_`~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}
