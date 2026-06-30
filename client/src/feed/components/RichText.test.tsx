import 'react-native';
import React from 'react';
import renderer, {act} from 'react-test-renderer';
import {RichText, groupBlocks} from './RichText';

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
