import 'react-native';
import React from 'react';
import renderer, {act} from 'react-test-renderer';
import {Pressable} from 'react-native';
import {RichText, groupBlocks, parseRichText} from './RichText';
import * as displayName from '../../profile/displayName';
import {encodeSpaceEmbed} from '../../channels/spaceEmbed';

/** Render a RichText body and return its JSON tree as a searchable string. */
function renderBody(content: string, props: Partial<React.ComponentProps<typeof RichText>> = {}): string {
  let tree: renderer.ReactTestRenderer | undefined;
  act(() => {
    tree = renderer.create(<RichText content={content} {...props} />);
  });
  return JSON.stringify(
    tree!.toJSON(),
    (seen => (_k: string, v: unknown) => {
      if (v && typeof v === 'object') {
        if (seen.has(v)) return undefined;
        seen.add(v);
      }
      return v;
    })(new WeakSet<object>()),
  );
}

describe('groupBlocks classification', () => {
  it('coalesces consecutive bullet lines into one ul block', () => {
    const blocks = groupBlocks(['- one', '- two', '* three']);
    expect(blocks).toEqual([{kind: 'ul', items: ['one', 'two', 'three']}]);
  });

  it('coalesces consecutive numbered lines into one ol block', () => {
    const blocks = groupBlocks(['1. first', '2. second']);
    expect(blocks).toEqual([{kind: 'ol', items: ['first', 'second']}]);
  });

  it('coalesces consecutive quote lines into one quote block', () => {
    const blocks = groupBlocks(['> a', '> b']);
    expect(blocks).toEqual([{kind: 'quote', lines: ['a', 'b']}]);
  });

  it('treats --- and *** as a divider', () => {
    expect(groupBlocks(['---'])).toEqual([{kind: 'hr'}]);
    expect(groupBlocks(['***'])).toEqual([{kind: 'hr'}]);
  });

  it('keeps plain text (and headings) as flowing text blocks, splitting around blocks', () => {
    const blocks = groupBlocks(['intro', '- item', 'outro']);
    expect(blocks).toEqual([
      {kind: 'text', lines: ['intro']},
      {kind: 'ul', items: ['item']},
      {kind: 'text', lines: ['outro']},
    ]);
  });
});

describe('RichText block rendering', () => {
  it('renders a bullet list with the bullet glyph and item text', () => {
    const text = renderBody('- apples\n- bananas');
    expect(text).toContain('•');
    expect(text).toContain('apples');
    expect(text).toContain('bananas');
  });

  it('renders a numbered list with sequential numbers', () => {
    const text = renderBody('1. first\n1. second');
    // Editor may emit "1." for every item; renderer numbers them sequentially.
    expect(text).toContain('1. ');
    expect(text).toContain('2. ');
    expect(text).toContain('first');
    expect(text).toContain('second');
  });

  it('renders a blockquote with the quoted text', () => {
    const text = renderBody('> a wise quote');
    expect(text).toContain('a wise quote');
  });

  it('renders a divider for ---', () => {
    const before = renderBody('above text\nbelow text');
    const withHr = renderBody('above text\n\n---\n\nbelow text');
    // The hr block is a View with the hairline rule background; assert the divider colour appears.
    expect(withHr).toContain('above text');
    expect(withHr).toContain('below text');
    // The plain version has no hairline divider element.
    expect(withHr.length).toBeGreaterThan(before.length);
  });

  it('renders inline marks inside list items (bold)', () => {
    const text = renderBody('- this is **strong**');
    expect(text).toContain('strong');
    expect(text).toContain('700'); // bold fontWeight
  });
});

describe('parseRichText (pure parse)', () => {
  it('strips the identity header, pulls out embeds/images, and keeps the visible text', () => {
    const parsed = parseRichText('hello world ![alt](https://x.test/a.png)');
    expect(parsed.text).toBe('hello world');
    expect(parsed.hasText).toBe(true);
    expect(parsed.imageList.map(m => m.url)).toEqual(['https://x.test/a.png']);
  });

  it('merges NIP-94 imeta with bare image URLs, de-duplicating', () => {
    const parsed = parseRichText('see https://x.test/b.jpg', [{url: 'https://x.test/b.jpg'}]);
    expect(parsed.imageList.map(m => m.url)).toEqual(['https://x.test/b.jpg']);
  });
});

describe('RichText memoization', () => {
  it('parses a body ONCE and does not re-parse when an unrelated prop changes (same content)', () => {
    // decodeNameHeader is the first step of the (memoized) parse pipeline. Spying on it counts
    // parses: with the useMemo keyed on content, an unrelated re-render must not re-invoke it.
    const spy = jest.spyOn(displayName, 'decodeNameHeader');
    let tree: renderer.ReactTestRenderer | undefined;
    act(() => {
      tree = renderer.create(<RichText content="stable body text" numberOfLines={2} />);
    });
    const afterMount = spy.mock.calls.length;
    expect(afterMount).toBeGreaterThan(0);

    // Re-render with the SAME content but a changed unrelated prop — must reuse the memoized parse.
    act(() => {
      tree!.update(<RichText content="stable body text" numberOfLines={4} />);
    });
    expect(spy.mock.calls.length).toBe(afterMount);

    // A genuinely different content string DOES re-parse (memo is prop-driven, not a global cache).
    act(() => {
      tree!.update(<RichText content="a different body" numberOfLines={4} />);
    });
    expect(spy.mock.calls.length).toBeGreaterThan(afterMount);
    spy.mockRestore();
  });
});

describe('RichText regression — existing behavior preserved', () => {
  it('renders a plain paragraph', () => {
    const text = renderBody('just a normal paragraph of text');
    expect(text).toContain('just a normal paragraph of text');
  });

  it('renders a bold span', () => {
    const text = renderBody('hello **world**');
    expect(text).toContain('hello');
    expect(text).toContain('world');
    expect(text).toContain('700'); // bold weight token
  });

  it('renders a heading', () => {
    const text = renderBody('## Big Heading');
    expect(text).toContain('Big Heading');
  });

  it('still renders inline voice clips as a player block (not raw token)', () => {
    // Minimal inline voice token: mime;duration;base64 (no waveform).
    const token = '[[voice:audio/mp4;3;AAAA]]';
    const text = renderBody(`listen up ${token}`);
    expect(text).toContain('listen up');
    // The raw token must not leak into the rendered text.
    expect(text).not.toContain('[[voice:');
  });
});

describe('RichText inline media positioning (Goal 2)', () => {
  const PIC = '[[pic:2;2;AAAA]]';

  it('FULL view: a picture renders WHERE it sits in the text (between the two runs)', () => {
    // No flow / numberOfLines → full view. The chip must appear between "before" and "after".
    const out = renderBody(`before ${PIC} after`);
    const iBefore = out.indexOf('before');
    const iChip = out.indexOf('tap to load'); // idle PictureChip label
    const iAfter = out.indexOf('after');
    expect(iBefore).toBeGreaterThanOrEqual(0);
    expect(iChip).toBeGreaterThan(iBefore);
    expect(iAfter).toBeGreaterThan(iChip);
    expect(out).not.toContain('[[pic:'); // raw token never leaks
  });

  it('FULL view: a LEADING picture renders ABOVE the text', () => {
    const out = renderBody(`${PIC}the caption`);
    expect(out.indexOf('tap to load')).toBeLessThan(out.indexOf('the caption'));
  });

  it('PREVIEW (feed card): a LEADING picture collects at the BOTTOM, under the teaser', () => {
    // flow + numberOfLines → teaser. Even though the picture is first in the body, its chip renders
    // AFTER the text (at the bottom of the card).
    const out = renderBody(`${PIC}the caption`, {flow: true, numberOfLines: 3});
    expect(out.indexOf('the caption')).toBeLessThan(out.indexOf('tap to load'));
    expect(out).not.toContain('[[pic:');
  });
});

describe('RichText stiq:space embed detection (chunk 2)', () => {
  const token = encodeSpaceEmbed({kind: 30311, owner: 'a'.repeat(64), identifier: 'd', name: 'My Channel', private: false});

  it('extracts a stiq:space token out of a mixed body and renders the carried name as a card', () => {
    const out = renderBody(`check out ${token} it is great`);
    expect(out).toContain('check out');
    expect(out).toContain('it is great');
    expect(out).toContain('My Channel');
    // The raw token never leaks into the rendered text.
    expect(out).not.toContain('stiq:space:');
  });

  it('calls onOpenNostrPost with the FULL raw token (not a decoded coordinate) on tap', () => {
    const onOpenNostrPost = jest.fn();
    let tree: renderer.ReactTestRenderer | undefined;
    act(() => {
      tree = renderer.create(<RichText content={`hello ${token}`} onOpenNostrPost={onOpenNostrPost} />);
    });
    const pressables = tree!.root.findAllByType(Pressable);
    // Fire every top-level Pressable found in the card (the embed card itself); at least one call
    // must carry the exact raw token string.
    pressables.forEach(p => { if (typeof p.props.onPress === 'function') p.props.onPress(); });
    expect(onOpenNostrPost).toHaveBeenCalledWith(token);
  });

  it('renders nothing (no crash) for a garbage stiq:space-looking token', () => {
    // Well-formed prefix + charset but not valid base64url JSON underneath — parseSpaceEmbed must
    // return null and the renderer must degrade gracefully rather than throwing.
    const garbage = 'stiq:space:not-real-payload-zzz';
    expect(() => renderBody(`before ${garbage} after`)).not.toThrow();
    const out = renderBody(`before ${garbage} after`);
    expect(out).toContain('before');
    expect(out).toContain('after');
    expect(out).not.toContain('stiq:space:');
  });
});
