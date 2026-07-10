import 'react-native';
import React from 'react';
import {Text} from 'react-native';
import renderer, {act} from 'react-test-renderer';
import {embedFromSpaceRef, embedFromSummary, RefEmbed} from './RefEmbed';
import type {SpaceRef} from '../../channels/spaceEmbed';
import type {NostrEventSummary} from '../../ui/NostrLinkPreview';

/**
 * Chunk 2 — embedFromSpaceRef (fully-offline `stiq:space:…` card mapping) and the SPACE_KINDS
 * branch in embedFromSummary (a resolved naddr pointing straight at a 30311/39000 metadata event,
 * distinct from CHANNEL_KINDS which is a MESSAGE posted inside a channel).
 */
describe('embedFromSpaceRef', () => {
  it('maps a public channel ref to a CHANNEL card with the "Open" hint and square shape', () => {
    const ref: SpaceRef = {
      kind: 30311, owner: 'a'.repeat(64), identifier: 'd', coordinate: `30311:${'a'.repeat(64)}:d`,
      name: 'General', private: false,
    };
    const view = embedFromSpaceRef(ref);
    expect(view.kind).toBe('CHANNEL');
    expect(view.title).toBe('General');
    expect(view.name).toBe('Open');
    expect(view.shape).toBe('square');
    expect(view.seed).toBe(ref.coordinate);
    expect(view.owner).toBe(ref.owner);
  });

  it('maps a private space ref to a PRIVATE SPACE card with the "Request to join" hint and hexagon shape', () => {
    const ref: SpaceRef = {
      kind: 39000, owner: 'b'.repeat(64), identifier: 'grp', coordinate: `39000:${'b'.repeat(64)}:grp`,
      private: true,
    };
    const view = embedFromSpaceRef(ref);
    expect(view.kind).toBe('PRIVATE SPACE');
    expect(view.title).toBe('Private space'); // no carried name -> generic fallback
    expect(view.name).toBe('Request to join');
    expect(view.shape).toBe('hexagon');
    expect(view.owner).toBe(ref.owner);
  });
});

describe('embedFromSummary SPACE_KINDS branch', () => {
  it('renders a resolved 30311 channel-definition summary as a CHANNEL card, not a generic post', () => {
    const summary: NostrEventSummary = {pubkey: 'c'.repeat(64), content: '', kind: 30311, title: 'Announcements'};
    const view = embedFromSummary(summary);
    expect(view).not.toBeNull();
    expect(view!.kind).toBe('CHANNEL');
    expect(view!.title).toBe('Announcements');
    expect(view!.shape).toBe('square');
  });

  it('renders a resolved 39000 group-definition summary as a PRIVATE SPACE card', () => {
    const summary: NostrEventSummary = {pubkey: 'd'.repeat(64), content: '', kind: 39000};
    const view = embedFromSummary(summary);
    expect(view).not.toBeNull();
    expect(view!.kind).toBe('PRIVATE SPACE');
    expect(view!.shape).toBe('hexagon');
  });

  it('leaves an ordinary channel MESSAGE (not a space definition) on the existing path', () => {
    // Kind.ChannelMessage lives in CHANNEL_KINDS, not SPACE_KINDS — must still read as
    // "Referenced channel post", unaffected by the new branch.
    const summary: NostrEventSummary = {pubkey: 'e'.repeat(64), content: 'hello', kind: 42};
    const view = embedFromSummary(summary);
    expect(view).not.toBeNull();
    expect(view!.kind).toBe('Referenced channel post');
  });
});

describe('RefEmbed rendering (spoof-hardening: owner npub + title clamp)', () => {
  it('renders an owner npub line for a SPACE card view (distinguishes a spoof from the real space)', () => {
    const owner = 'a'.repeat(64);
    const ref: SpaceRef = {kind: 30311, owner, identifier: 'd', coordinate: `30311:${owner}:d`, name: 'General', private: false};
    const view = embedFromSpaceRef(ref);
    let tree!: renderer.ReactTestRenderer;
    act(() => {
      tree = renderer.create(<RefEmbed view={view} />);
    });
    const text = tree.root.findAll(n => n.type === Text).map(n => n.props.children).flat().join(' | ');
    expect(text).toMatch(/by npub1/);
  });

  it('clamps the title Text to 2 lines so an over-long/hostile title cannot push the card open-ended', () => {
    const ref: SpaceRef = {
      kind: 30311, owner: 'a'.repeat(64), identifier: 'd', coordinate: `30311:${'a'.repeat(64)}:d`,
      name: 'General', private: false,
    };
    const view = embedFromSpaceRef(ref);
    let tree!: renderer.ReactTestRenderer;
    act(() => {
      tree = renderer.create(<RefEmbed view={view} />);
    });
    const titleNode = tree.root.findAll(n => n.type === Text && n.props.children === view.title)[0];
    expect(titleNode!.props.numberOfLines).toBe(2);
  });
});
