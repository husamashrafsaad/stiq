import {
  segmentInlineMedia,
  bodyForMeasure,
  countInlineMedia,
  inlineMediaSummary,
  type BodySegment,
} from './inlineMedia';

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

describe('countInlineMedia — the value checked against a post type mediaMax cap', () => {
  it('counts zero for a prose-only body', () => {
    expect(countInlineMedia('just prose, no media')).toBe(0);
  });
  it('counts a single picture and a single voice clip', () => {
    expect(countInlineMedia(`caption ${PIC}`)).toBe(1);
    expect(countInlineMedia(`${VOICE} listen`)).toBe(1);
  });
  it('counts pictures + voice together, in any arrangement', () => {
    expect(countInlineMedia(`${PIC}${VOICE}`)).toBe(2);
    expect(countInlineMedia(`a ${PIC} b ${VOICE} c ${PIC}`)).toBe(3);
  });
  it('counts exactly the tokens bodyForMeasure strips (exemption ⇔ cap symmetry)', () => {
    const body = `intro ${PIC} middle ${VOICE} end`;
    // The two media tokens are removed for length…
    expect(bodyForMeasure(body).includes('pic')).toBe(false);
    expect(bodyForMeasure(body).includes('voice')).toBe(false);
    // …and are exactly the two counted against the cap.
    expect(countInlineMedia(body)).toBe(2);
  });
  it('ignores a malformed token (matches strip/segment behaviour)', () => {
    expect(countInlineMedia('a [[pic:nope]] b')).toBe(0);
  });
});

describe('inline-media strip/count matches the relay byte-for-byte (cross-language contract)', () => {
  // The SAME body list + expected numbers live in the relay's
  // relay/internal/policy/organizer_test.go (TestInlineMediaStripMatchesClient). If a body the
  // composer measures as N prose chars is measured as M != N by the relay, the relay can hard-reject
  // a post the composer accepted — the exact "failed post" outage. Both strip voice-then-pic; the
  // nested cases below are where strip order matters and where the two used to diverge.
  const cases: Array<[body: string, proseLen: number, media: number]> = [
    ['', 0, 0],
    ['hello world', 11, 0],
    ['[[pic:8;4;AAAA]]', 0, 1],
    ['[[voice:audio/mp4;3;QQ==]]', 0, 1],
    ['a[[pic:8;4;AAAA]]b[[voice:audio/mp4;3;QQ]]c', 3, 2],
    ['[[pic:8;4;[[voice:audio/x;1;QQ]]AAAA]]', 0, 1], // valid voice inside an invalid pic frame
    ['[[voice:audio/x;1;[[pic:8;4;AAAA]]QQ]]', 22, 1], // valid pic inside an invalid voice frame
    ['[[pic:8;4;[[voice:audio/x;1;[[pic:2;2;ZZ]]QQ]]AA]]', 36, 1], // double-nested
  ];
  it.each(cases)('%j → prose %i, media %i', (body, proseLen, media) => {
    expect(bodyForMeasure(body).length).toBe(proseLen);
    expect(countInlineMedia(body)).toBe(media);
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
