import {
  parseVoiceMessage,
  isVoiceEvent,
  base64ByteLength,
  encodeInlineVoice,
  extractInlineVoices,
  stripInlineVoices,
  hasInlineVoice,
  inlineVoiceSummary,
  KIND_VOICE_MESSAGE,
  MAX_VOICE_BYTES,
  type VoiceMessage,
} from './voice';
import type {Event} from 'nostr-tools/pure';

const sample: VoiceMessage = {
  audioBase64: 'AAAAAAAA', // 6 decoded bytes, stand-in payload
  mimeType: 'audio/mp4',
  durationSec: 12,
  waveform: [0.1, 0.8, 0.4],
};

function sampleEvent(overrides?: Partial<Event>): Event {
  return {
    kind: KIND_VOICE_MESSAGE,
    created_at: 100,
    tags: [
      ['imeta', `url data:${sample.mimeType};base64,${sample.audioBase64}`, `m ${sample.mimeType}`],
      ['duration', String(sample.durationSec)],
      ['waveform', ...(sample.waveform ?? []).map(n => n.toFixed(2))],
    ],
    content: `data:${sample.mimeType};base64,${sample.audioBase64}`,
    id: 'id',
    pubkey: 'p'.repeat(64),
    sig: 's',
    ...overrides,
  } as Event;
}

describe('voice messages (NIP-A0, inline)', () => {
  it('round-trips a standalone voice message (kind 1222)', () => {
    const ev = sampleEvent();
    expect(ev.kind).toBe(KIND_VOICE_MESSAGE);
    const parsed = parseVoiceMessage(ev);
    expect(parsed).toEqual({
      audioBase64: 'AAAAAAAA',
      mimeType: 'audio/mp4',
      durationSec: 12,
      waveform: [0.1, 0.8, 0.4],
    });
  });

  it('returns null for non-voice or malformed events', () => {
    expect(parseVoiceMessage({kind: 1, content: 'hi', tags: []} as unknown as Event)).toBeNull();
    expect(parseVoiceMessage({kind: 1222, content: 'not-a-data-uri', tags: []} as unknown as Event)).toBeNull();
    expect(isVoiceEvent({kind: 1, content: '', tags: []} as unknown as Event)).toBe(false);
    expect(isVoiceEvent({kind: 1222, content: '', tags: []} as unknown as Event)).toBe(true);
  });

  it('estimates decoded byte length from base64', () => {
    expect(base64ByteLength('')).toBe(0);
    expect(base64ByteLength('AAAA')).toBe(3);
    expect(base64ByteLength('AAA=')).toBe(2);
    expect(base64ByteLength('AA==')).toBe(1);
  });
});

describe('inline voice embedding (No.9)', () => {
  it('round-trips a clip embedded inside a text body', () => {
    const body = `Listen to this:\n\n${encodeInlineVoice(sample)}\n\nthoughts?`;
    expect(hasInlineVoice(body)).toBe(true);
    const voices = extractInlineVoices(body);
    expect(voices).toEqual([
      {audioBase64: 'AAAAAAAA', mimeType: 'audio/mp4', durationSec: 12, waveform: [0.1, 0.8, 0.4]},
    ]);
  });

  it('encodes a clip with no waveform', () => {
    const noWave: VoiceMessage = {audioBase64: 'BBBB', mimeType: 'audio/ogg', durationSec: 5};
    const [v] = extractInlineVoices(encodeInlineVoice(noWave));
    expect(v).toEqual({audioBase64: 'BBBB', mimeType: 'audio/ogg', durationSec: 5});
  });

  it('extracts multiple clips in document order', () => {
    const a = encodeInlineVoice({...sample, audioBase64: 'AAAA', durationSec: 1});
    const b = encodeInlineVoice({...sample, audioBase64: 'BBBB', durationSec: 2, waveform: undefined});
    const got = extractInlineVoices(`first ${a} then ${b}`);
    expect(got.map(v => v.audioBase64)).toEqual(['AAAA', 'BBBB']);
    expect(got.map(v => v.durationSec)).toEqual([1, 2]);
  });

  it('strips the raw token from the displayed text', () => {
    const body = `before ${encodeInlineVoice(sample)} after`;
    expect(stripInlineVoices(body)).toBe('before  after');
    expect(hasInlineVoice(stripInlineVoices(body))).toBe(false);
  });

  it('skips an oversized embedded clip', () => {
    const big = encodeInlineVoice({...sample, audioBase64: 'A'.repeat(MAX_VOICE_BYTES * 2)});
    expect(extractInlineVoices(big)).toEqual([]);
  });

  it('reports no inline voice for plain text', () => {
    expect(hasInlineVoice('just words')).toBe(false);
    expect(extractInlineVoices('just words')).toEqual([]);
  });

  it('inlineVoiceSummary keeps surrounding text but never leaks the base64 token', () => {
    // text + clip → just the text (no base64)
    expect(inlineVoiceSummary(`hello ${encodeInlineVoice(sample)} world`)).toBe('hello world');
    // voice-only → a label, not the ~270KB token
    expect(inlineVoiceSummary(encodeInlineVoice(sample))).toBe('🎙️ Voice message');
    expect(inlineVoiceSummary(encodeInlineVoice(sample))).not.toContain('AAAA');
    // plain text passes through; empty stays empty
    expect(inlineVoiceSummary('  just  words ')).toBe('just words');
    expect(inlineVoiceSummary('')).toBe('');
  });
});
