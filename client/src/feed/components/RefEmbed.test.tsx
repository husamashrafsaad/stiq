import 'react-native';
import React from 'react';
import renderer, {act} from 'react-test-renderer';
import {embedFromSpaceRef, embedFromSummary} from './RefEmbed';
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
