import {segmentInlineMedia, bodyForMeasure, inlineMediaSummary, type BodySegment} from './inlineMedia';

// Minimal, strictly-valid inline tokens (mime/res/colours + a tiny base64 payload).
const PIC = '[[pic:2;2;AAAA]]';
const VOICE = '[[voice:audio/mp4;3;AAAA]]';

/** Collapse a segment list to a compact shape for order/type assertions. */
function shape(segs: BodySegment[]): string[] {
  return segs.map(s => (s.type === 'text' ? `t:${s.value}` : s.type));
}

describe('segmentInlineMedia', () => {
  it('returns a single text segment when there is no media', () => {
    expect(shape(segmentInlineMedia('just some prose'))).toEqual(['t:just some prose']);
  });

  it('splits text · picture · text in document order', () => {
    expect(shape(segmentInlineMedia(`before ${PIC} after`))).toEqual(['t:before ', 'pic', 't: after']);
  });

  it('keeps a LEADING picture before the following text', () => {
    expect(shape(segmentInlineMedia(`${PIC}caption`))).toEqual(['pic', 't:caption']);
  });

  it('handles a voice clip and preserves order with a following picture', () => {
    expect(shape(segmentInlineMedia(`${VOICE} then ${PIC}`))).toEqual(['voice', 't: then ', 'pic']);
  });

  it('decodes each token into its typed payload', () => {
    const segs = segmentInlineMedia(`hi ${PIC}`);
    expect(segs[0]).toEqual({type: 'text', value: 'hi '});
    expect(segs[1]!.type).toBe('pic');
    if (segs[1]!.type === 'pic') expect(segs[1]!.pic.res).toBe(2);
  });

  it('leaves a malformed token inside the surrounding text (never crashes)', () => {
    // Not a valid pic token (no res;colours;base64) → stays as literal text, exactly like strip/extract.
    expect(shape(segmentInlineMedia('a [[pic:nope]] b'))).toEqual(['t:a [[pic:nope]] b']);
  });
});

describe('bodyForMeasure / inlineMediaSummary still ignore media base64', () => {
  it('strips media tokens for measurement', () => {
    expect(bodyForMeasure(`caption ${PIC}`).trim()).toBe('caption');
  });
  it('summarises a media-only body with a label, not its base64', () => {
    expect(inlineMediaSummary(PIC)).toBe('🖼️ Picture');
    expect(inlineMediaSummary(VOICE)).toBe('🎙️ Voice message');
  });
});
