/**
 * Cross-modality helpers for bodies that carry inline media tokens (voice + pictures).
 *
 * Both voice clips and pictures ride inside a message body as self-delimited base64 tokens. Two
 * places must treat that token as media, not prose:
 *   - one-line PREVIEWS (inbox, reply quotes, pinned bars) must show a short label, never the
 *     multi-KB base64 blob → `inlineMediaSummary`.
 *   - LENGTH MEASUREMENT (composer length gate, draft readiness, auto-moderation) must not count a
 *     base64 token's thousands of characters against a note's character limit → `bodyForMeasure`.
 */
import {stripInlineVoices, hasInlineVoice} from './voice';
import {stripInlinePictures, hasInlinePicture} from './picture';

/**
 * Replace inline media tokens with short placeholders IN PLACE, preserving surrounding text and
 * line breaks. Use where a body is shown verbatim (e.g. an edit-history view) rather than collapsed
 * to one line — so a media token never leaks its base64 blob but the rest of the text is intact.
 */
export function labelInlineMedia(text: string): string {
  return text.replace(/\[\[pic:[^\]]+\]\]/g, '🖼️ picture').replace(/\[\[voice:[^\]]+\]\]/g, '🎙 voice');
}

/** Strip every inline media token so a body can be measured as prose (chars/words). */
export function bodyForMeasure(body: string): string {
  let out = body;
  if (hasInlineVoice(out)) out = stripInlineVoices(out);
  if (hasInlinePicture(out)) out = stripInlinePictures(out);
  return out;
}

/**
 * Collapse a body into a one-line preview: prose if any, else a media label ("🎙️ Voice message" /
 * "🖼️ Picture"), else ''. Replaces per-modality summaries so a message that is media-only never
 * leaks its base64 into a quote/preview.
 */
export function inlineMediaSummary(text: string): string {
  const stripped = bodyForMeasure(text).replace(/\s+/g, ' ').trim();
  if (stripped) return stripped;
  if (hasInlineVoice(text)) return '🎙️ Voice message';
  if (hasInlinePicture(text)) return '🖼️ Picture';
  return '';
}
