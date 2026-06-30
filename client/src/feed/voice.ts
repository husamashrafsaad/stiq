/**
 * Voice messages (NIP-A0), adapted for STIQ's Tor-only / relay-only architecture.
 *
 * Standard NIP-A0 references an audio file hosted on a media server (URL in an `imeta` tag).
 * STIQ has NO media host and never opens a clearnet/media connection — everything rides the
 * relay over Tor. So we carry the audio INLINE: short Opus/AAC clips, base64-encoded into the
 * event content as a `data:` URI. The relay treats it like any other event; the organizer can
 * disable voice entirely (see the `allowVoice` policy + relay gate).
 *
 * Kinds (NIP-A0):
 *   1222 — voice message (a standalone voice note / post)
 *   1244 — voice comment (a voice reply to another event)
 *
 * Inline audio keeps clips small by design. `MAX_VOICE_BYTES` bounds the decoded size so a
 * single event can't bloat the relay DB; the recorder caps duration to stay under it.
 */
import type {Event, EventTemplate} from 'nostr-tools/pure';

export const KIND_VOICE_MESSAGE = 1222;
export const KIND_VOICE_COMMENT = 1244;

/** Hard cap on the decoded audio payload (~200 KB ≈ 30-40s of 48kbps AAC/Opus mono). */
export const MAX_VOICE_BYTES = 200 * 1024;
/** Recommended max clip length the recorder enforces (keeps payload under the byte cap). */
export const MAX_VOICE_SECONDS = 60;

export interface VoiceMessage {
  /** Base64 audio payload (no data-URI prefix). */
  audioBase64: string;
  /** MIME type, e.g. 'audio/mp4' (AAC) or 'audio/ogg' (Opus). */
  mimeType: string;
  /** Clip length in whole seconds (for the UI scrubber + duration label). */
  durationSec: number;
  /** Optional coarse amplitude samples (0..1) for a static waveform preview. */
  waveform?: number[];
}

/** A reference to the event a voice comment replies to (NIP-22 style). */
export interface VoiceRoot {
  id: string;
  pubkey: string;
  kind: number;
}

const DATA_URI_RE = /^data:([^;]+);base64,(.*)$/s;

/** Approximate decoded byte length of a base64 string (without allocating it). */
export function base64ByteLength(b64: string): number {
  const len = b64.length;
  if (len === 0) return 0;
  const padding = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0;
  return Math.floor((len * 3) / 4) - padding;
}

/**
 * Build an unsigned voice event. `root` present ⇒ a voice comment (1244) tagged onto its root;
 * absent ⇒ a standalone voice message (1222). Throws if the payload exceeds MAX_VOICE_BYTES.
 */
export function buildVoiceMessage(
  voice: VoiceMessage,
  createdAt: number,
  root?: VoiceRoot,
): EventTemplate {
  if (base64ByteLength(voice.audioBase64) > MAX_VOICE_BYTES) {
    throw new Error('voice clip too large — record a shorter message');
  }
  const tags: string[][] = [
    // NIP-92 imeta describing the inline audio (mime + duration); `url` is the data URI.
    ['imeta', `url data:${voice.mimeType};base64,${voice.audioBase64}`, `m ${voice.mimeType}`],
    ['duration', String(Math.max(0, Math.round(voice.durationSec)))],
  ];
  if (voice.waveform && voice.waveform.length > 0) {
    tags.push(['waveform', ...voice.waveform.map(n => n.toFixed(2))]);
  }
  if (root) {
    // NIP-22 uppercase tags address the root; lowercase address the immediate parent (= root here).
    tags.push(['E', root.id, '', root.pubkey], ['K', String(root.kind)], ['P', root.pubkey]);
    tags.push(['e', root.id, '', root.pubkey], ['k', String(root.kind)], ['p', root.pubkey]);
  }
  return {
    kind: root ? KIND_VOICE_COMMENT : KIND_VOICE_MESSAGE,
    created_at: createdAt,
    tags,
    // Content carries the data URI too, so a reader that ignores imeta still finds the audio.
    content: `data:${voice.mimeType};base64,${voice.audioBase64}`,
  };
}

/** Parse a voice event back into a VoiceMessage, or null if it isn't a well-formed one. */
export function parseVoiceMessage(event: Event): VoiceMessage | null {
  if (event.kind !== KIND_VOICE_MESSAGE && event.kind !== KIND_VOICE_COMMENT) return null;
  const m = DATA_URI_RE.exec(event.content.trim());
  if (!m) return null;
  const mimeType = m[1]!;
  const audioBase64 = m[2]!.trim();
  if (!audioBase64) return null;
  const durTag = event.tags.find(t => t[0] === 'duration');
  const durationSec = durTag ? parseInt(durTag[1] ?? '0', 10) || 0 : 0;
  const waveTag = event.tags.find(t => t[0] === 'waveform');
  const waveform = waveTag
    ? waveTag.slice(1).map(n => parseFloat(n)).filter(n => Number.isFinite(n))
    : undefined;
  return {audioBase64, mimeType, durationSec, waveform};
}

/** True when the event is a voice message or voice comment. */
export function isVoiceEvent(event: Event): boolean {
  return event.kind === KIND_VOICE_MESSAGE || event.kind === KIND_VOICE_COMMENT;
}

// ── Inline voice embedding (No.9) ──────────────────────────────────────────────────────────────
//
// A voice clip can be embedded INSIDE a text post or channel message, rendered inline like a
// referenced post. Consistent with the standalone-voice design (audio inlined as base64), the clip
// rides inside the body as a self-delimited token the renderer extracts into a player. `[[ ]]` never
// occurs in base64 or markdown, so the token is collision-free.

const INLINE_VOICE_RE = /\[\[voice:(audio\/[a-z0-9.+-]+);(\d+)(?:;wf=([\d.,]+))?;([A-Za-z0-9+/=]+)\]\]/g;

/** Encode a voice clip as an inline body token (No.9). */
export function encodeInlineVoice(voice: VoiceMessage): string {
  const dur = Math.max(0, Math.round(voice.durationSec));
  const wf = voice.waveform && voice.waveform.length > 0
    ? `;wf=${voice.waveform.map(n => n.toFixed(2)).join(',')}`
    : '';
  return `[[voice:${voice.mimeType};${dur}${wf};${voice.audioBase64}]]`;
}

/** Extract every inline voice clip from a body, in document order. Oversized clips are skipped. */
export function extractInlineVoices(body: string): VoiceMessage[] {
  const out: VoiceMessage[] = [];
  for (const m of body.matchAll(INLINE_VOICE_RE)) {
    const mimeType = m[1]!;
    const durationSec = parseInt(m[2] ?? '0', 10) || 0;
    const waveform = m[3]
      ? m[3].split(',').map(n => parseFloat(n)).filter(n => Number.isFinite(n))
      : undefined;
    const audioBase64 = m[4]!;
    if (!audioBase64 || base64ByteLength(audioBase64) > MAX_VOICE_BYTES) continue;
    out.push({audioBase64, mimeType, durationSec, ...(waveform ? {waveform} : {})});
  }
  return out;
}

/** Remove inline voice tokens from a body (so the raw token never renders as text). */
export function stripInlineVoices(body: string): string {
  return body.replace(INLINE_VOICE_RE, '');
}

/** True when the body contains at least one inline voice clip. */
export function hasInlineVoice(body: string): boolean {
  return body.includes('[[voice:audio/');
}

/**
 * Collapse a (name-header-decoded) message body into a one-line plain-text preview/quote, with any
 * inline voice clip replaced by a short label instead of leaking its ~270KB base64 token (No.9).
 * Returns '' for a genuinely empty body. Use everywhere a message is shown as a single line:
 * inbox previews, swipe-to-reply quotes, pinned bars.
 */
export function inlineVoiceSummary(text: string): string {
  const stripped = stripInlineVoices(text).replace(/\s+/g, ' ').trim();
  if (stripped) return stripped;
  return hasInlineVoice(text) ? '🎙️ Voice message' : '';
}
