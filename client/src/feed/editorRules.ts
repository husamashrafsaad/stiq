/**
 * editorRules — the single source of truth for the Post Editor's size-rule meter, the two step
 * gates (Next / Publish), and the Drafts status chip.
 *
 * This is the "byte-for-byte validator" the design handoff insists on: the live composer meter and
 * the Drafts screen's status chip must NEVER disagree, so both read the same functions here. The
 * numbers (`Limits`) are organizer policy — derived from the community's PostRules — so changing a
 * limit re-renders both surfaces identically.
 *
 * The load-bearing asymmetry (from the handoff):
 *   • Note character cap  → HARD (over → blocked, red).
 *   • Article word floor  → HARD (under → blocked).
 *   • Article word ceiling → SOFT advisory (amber, NOT blocked) UNLESS the organizer set an explicit
 *     hard `article.max` in PostRules — that ceiling is relay-enforced, so we must block on it too.
 */
import {DEFAULT_POST_RULES, wordCount, type PostKind, type PostRules} from './postRules';
import {bodyForMeasure} from './inlineMedia';

/** A non-breaking space (U+00A0). Built from a char code so the source stays plain ASCII. */
const NBSP = String.fromCharCode(0xa0);

/** Note vs Article — DERIVED from the title, never stored as a toggle. */
export type Mode = PostKind; // 'note' | 'article'
export const modeOf = (title: string): Mode => (title.trim() !== '' ? 'article' : 'note');

/** Design defaults, used when the organizer's PostRules leave a bound unset (0 = "no bound"). */
export const DEFAULT_NOTE_MAX = 280; // characters — a tweet-style ceiling
export const DEFAULT_ARTICLE_MIN = 150; // words — "write enough to publish" floor
export const DEFAULT_ARTICLE_MAX = 2000; // words — soft advisory ceiling

/** Resolved organizer size rules the meter renders against. */
export interface Limits {
  /** Hard character cap for notes. */
  noteMax: number;
  /** Hard word floor for articles. */
  articleMin: number;
  /** Word ceiling for articles (soft unless {@link articleMaxHard}). */
  articleMax: number;
  /** True when the organizer set an explicit, relay-enforced `article.max` → the ceiling blocks. */
  articleMaxHard: boolean;
}

export const DEFAULT_LIMITS: Limits = {
  noteMax: DEFAULT_NOTE_MAX,
  articleMin: DEFAULT_ARTICLE_MIN,
  articleMax: DEFAULT_ARTICLE_MAX,
  articleMaxHard: false,
};

/**
 * Derive the meter's {@link Limits} from the community's PostRules. A bound left at 0 ("no bound")
 * falls back to the design default so the editor demonstrates its intended shape out of the box; an
 * organizer-set bound (>0) wins. An explicit `article.max` is relay-enforced, so it becomes a hard
 * ceiling rather than the default soft advisory.
 */
export function limitsFromRules(rules: PostRules = DEFAULT_POST_RULES): Limits {
  const hasHardArticleMax = rules.article.max > 0;
  return {
    noteMax: rules.note.max > 0 ? rules.note.max : DEFAULT_NOTE_MAX,
    articleMin: rules.article.min > 0 ? rules.article.min : DEFAULT_ARTICLE_MIN,
    articleMax: hasHardArticleMax ? rules.article.max : DEFAULT_ARTICLE_MAX,
    articleMaxHard: hasHardArticleMax,
  };
}

export interface CountStats {
  chars: number;
  words: number;
  /** True when there is nothing to publish (no text and no embed). */
  empty: boolean;
}

/**
 * Count characters/words of a body. Notes are gated on characters, articles on words — the same
 * measurement the relay uses, so client and relay agree. `hasEmbed` keeps a body that carries only
 * an inserted reference (an embed with no prose) from reading as empty.
 */
export function countStats(text: string, hasEmbed: boolean): CountStats {
  const t = text.split(NBSP).join(' ').trim();
  const chars = t.length;
  const words = t ? t.split(/\s+/).length : 0;
  return {chars, words, empty: chars === 0 && !hasEmbed};
}

export type WriteState = 'empty' | 'ok' | 'under' | 'over' | 'long';

export interface WriteValidation {
  /** Gates the Next button. */
  ok: boolean;
  /** Drives the meter treatment (neutral / green / accent / red / amber). */
  state: WriteState;
  /** The live count shown as `count / denom`. */
  count: number;
  denom: number;
  /** Progress-track fill, 0..1. */
  ratio: number;
  /** One of the seven meter messages. */
  msg: string;
}

/**
 * Validate the Write step. Returns the meter model + whether Next is enabled. Mirror of the handoff
 * `validateWrite`, extended only so an organizer's hard article ceiling blocks (see file header).
 */
export function validateWrite(mode: Mode, s: CountStats, L: Limits): WriteValidation {
  if (mode === 'article') {
    const min = L.articleMin;
    const max = L.articleMax;
    const w = s.words;
    if (s.empty || w === 0) {
      return {ok: false, state: 'empty', count: 0, denom: min, ratio: 0, msg: `${min}+ words to publish an article`};
    }
    if (w < min) {
      return {ok: false, state: 'under', count: w, denom: min, ratio: w / min, msg: `${min - w} more words to publish an article`};
    }
    if (w > max) {
      // Soft advisory unless the organizer set a hard cap (then it's a relay-enforced wall).
      return L.articleMaxHard
        ? {ok: false, state: 'over', count: w, denom: max, ratio: 1, msg: `${w - max} over the ${max}-word limit — shorten`}
        : {ok: true, state: 'long', count: w, denom: max, ratio: 1, msg: `${w - max} over the ${max}-word limit`};
    }
    return {ok: true, state: 'ok', count: w, denom: max, ratio: Math.min(w / max, 1), msg: 'Good length — ready for details'};
  }
  const cmax = L.noteMax;
  const c = s.chars;
  // A note is publishable once it has ANY content. Media (picture/voice/embed) counts as content:
  // `s.empty` is false when the body carries an inline picture, voice clip, or embed even with zero
  // prose characters (the base64 token is excluded from `c` upstream via bodyForMeasure). So a
  // caption-less picture — a "tweet" that is only an image — is valid; only a truly blank note is not.
  if (s.empty) {
    return {ok: false, state: 'empty', count: 0, denom: cmax, ratio: 0, msg: `Up to ${cmax} characters`};
  }
  if (c > cmax) {
    return {ok: false, state: 'over', count: c, denom: cmax, ratio: 1, msg: `${c - cmax} over the ${cmax} limit — shorten, or add a title`};
  }
  return {ok: true, state: 'ok', count: c, denom: cmax, ratio: c / cmax, msg: `${cmax - c} characters left`};
}

export interface DetailsValidation {
  /** Gates the Publish button. */
  ok: boolean;
  tagsOk: boolean;
  labelNeeded: boolean;
  labelOk: boolean;
}

/**
 * Validate the Details step. Tags are always required (≥1). A label is required for articles — but
 * only when the community actually offers article labels (`labelRequired`), so a community with no
 * article-scoped labels can't deadlock. Notes never surface the Label section.
 */
export function validateDetails(
  mode: Mode,
  tags: string[],
  label: string | null | undefined,
  labelRequired: boolean,
): DetailsValidation {
  const tagsOk = tags.length >= 1;
  const labelNeeded = mode === 'article' && labelRequired;
  const labelOk = !labelNeeded || label != null;
  return {ok: tagsOk && labelOk, tagsOk, labelNeeded, labelOk};
}

export type DraftStatus = {cls: 'ok' | 'warn'; msg: string};

/**
 * The composer's rule set collapsed onto a draft's stored numbers — this is why a draft's status
 * chip and the live editor can never contradict each other. Keep it identical to validateWrite +
 * validateDetails.
 */
export function draftStatus(
  kind: Mode,
  chars: number,
  words: number,
  label: string | null | undefined,
  L: Limits = DEFAULT_LIMITS,
): DraftStatus {
  if (kind === 'note') {
    if (chars > L.noteMax) return {cls: 'warn', msg: `${chars - L.noteMax} over the ${L.noteMax} limit`};
    return {cls: 'ok', msg: 'Ready to publish'};
  }
  if (words < L.articleMin) return {cls: 'warn', msg: `${L.articleMin - words} more words to publish`};
  if (!label) return {cls: 'warn', msg: 'Add a label to publish'};
  return {cls: 'ok', msg: 'Ready to publish'};
}

/** Convenience: measure a body + title into the numbers `draftStatus` wants. */
export function measureBody(title: string, body: string): {kind: Mode; chars: number; words: number} {
  // Strip inline media tokens (voice/picture base64) first so they don't inflate the char/word count
  // against the length rules — a picture is not prose.
  const measured = bodyForMeasure(body);
  const t = measured.split(NBSP).join(' ').trim();
  return {kind: modeOf(title), chars: t.length, words: wordCount(measured)};
}
