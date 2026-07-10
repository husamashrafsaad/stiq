import 'react-native';
import React from 'react';
import {FlatList, TextInput} from 'react-native';
import renderer, {act} from 'react-test-renderer';
import {getPublicKey, generateSecretKey} from 'nostr-tools/pure';
import {nip19} from 'nostr-tools';
import {ConversationView} from './ConversationView';
import type {Conversation} from '../conversations';
import type {DirectMessage} from '../dm';
import * as displayName from '../../profile/displayName';
import {SwipeToReply} from '../../channels/components/primitives';
import type {GradientSpec} from '../../media/gradient';

const self = getPublicKey(generateSecretKey());
const peer = getPublicKey(generateSecretKey());

function msg(id: string, sender: string, text: string, createdAt: number): DirectMessage {
  return {id, rumorId: `r${id}`, sender, text, createdAt};
}

/** A conversation (messages oldest-first, both directions) between the viewer and one peer. */
function conversation(): Conversation {
  const messages = [
    msg('1', peer, 'first from peer', 1),
    msg('2', self, 'my reply', 2),
    msg('3', peer, 'third from peer', 3),
    msg('4', self, 'another from me', 4),
  ];
  return {peer, peerNpub: nip19.npubEncode(peer), messages, lastAt: 4, preview: 'another from me'};
}

it('renders the transcript as a FlatList with a stable keyExtractor over message ids', () => {
  let tree: renderer.ReactTestRenderer | undefined;
  act(() => {
    tree = renderer.create(
      <ConversationView conversation={conversation()} selfPubkey={self} onSend={() => undefined} />,
    );
  });
  const lists = tree!.root.findAllByType(FlatList);
  expect(lists.length).toBe(1);
  const list = lists[0]!;
  // Inverted (newest pinned to the visual bottom) + keyed by the stable message id.
  expect(list.props.inverted).toBe(true);
  expect(typeof list.props.keyExtractor).toBe('function');
  expect(list.props.keyExtractor(msg('99', peer, 'x', 9))).toBe('99');
  // Data is newest-first for the inverted list (message 4 is the newest).
  expect(list.props.data.map((m: DirectMessage) => m.id)).toEqual(['4', '3', '2', '1']);
});

it('renders every message body through the transcript', () => {
  let tree: renderer.ReactTestRenderer | undefined;
  act(() => {
    tree = renderer.create(
      <ConversationView conversation={conversation()} selfPubkey={self} onSend={() => undefined} />,
    );
  });
  const json = JSON.stringify(tree!.toJSON());
  expect(json).toContain('first from peer');
  expect(json).toContain('another from me');
});

it('isolates composer keystrokes — typing a draft does NOT re-render/re-parse the bubbles', async () => {
  // decodeNameHeader runs once per bubble body (and its quote) on render. If a composer keystroke
  // re-rendered the transcript, its call count would climb; with the draft isolated inside the
  // <Composer/> child and the rows memoized behind stable callbacks, it must stay flat.
  const spy = jest.spyOn(displayName, 'decodeNameHeader');
  let tree: renderer.ReactTestRenderer | undefined;
  act(() => {
    tree = renderer.create(
      <ConversationView conversation={conversation()} selfPubkey={self} onSend={() => undefined} />,
    );
  });
  // Let the mount settle (mute / saved-embeds / draft-restore effects resolve their promises).
  // eslint-disable-next-line @typescript-eslint/require-await
  await act(async () => undefined);
  const baseline = spy.mock.calls.length;

  // Find the composer input (placeholder "Message…") and type into it.
  const inputs = tree!.root.findAllByType(TextInput);
  const composer = inputs.find(i => i.props.placeholder === 'Message…');
  expect(composer).toBeDefined();
  act(() => {
    composer!.props.onChangeText('h');
  });
  act(() => {
    composer!.props.onChangeText('he');
  });
  act(() => {
    composer!.props.onChangeText('hey');
  });

  // No bubble re-decoded → the transcript did not re-render on the keystrokes.
  expect(spy.mock.calls.length).toBe(baseline);
  spy.mockRestore();
});

// ── No.13a: keyboardShouldPersistTaps ────────────────────────────────────────────────────────────

it('sets keyboardShouldPersistTaps="handled" on the transcript FlatList (No.13a)', () => {
  // RN's default 'never' makes the ScrollView capture every touch in the CAPTURE phase while the
  // keyboard is up, so SwipeToReply's PanResponder never even starts. 'handled' lets a row's own
  // responder claim the gesture first.
  let tree: renderer.ReactTestRenderer | undefined;
  act(() => {
    tree = renderer.create(
      <ConversationView conversation={conversation()} selfPubkey={self} onSend={() => undefined} />,
    );
  });
  const list = tree!.root.findAllByType(FlatList)[0]!;
  expect(list.props.keyboardShouldPersistTaps).toBe('handled');
});

// ── No.13b: focus-on-reply ───────────────────────────────────────────────────────────────────────

it('focuses the composer input when a swipe-to-reply begins (No.13b)', () => {
  let tree: renderer.ReactTestRenderer | undefined;
  act(() => {
    tree = renderer.create(
      <ConversationView conversation={conversation()} selfPubkey={self} onSend={() => undefined} />,
    );
  });

  // The composer's TextInput host instance is what MessageComposer's forwardRef exposes; spy on its
  // (mocked-native) `.focus` to stand in for "was the ref told to focus" without reaching into the
  // component's private `inputRef`.
  const composerInput = tree!.root.findAllByType(TextInput).find(i => i.props.placeholder === 'Message…')!;
  expect(composerInput).toBeDefined();
  expect(typeof (composerInput.instance as {focus?: unknown} | null)?.focus).toBe('function');
  const focusSpy = jest.spyOn(composerInput.instance as {focus: () => void}, 'focus');

  // Trigger swipe-to-reply directly via its onReply callback (mirrors how other tests here drive
  // the composer's onChangeText directly rather than simulating the raw gesture).
  const swipeRows = tree!.root.findAllByType(SwipeToReply);
  expect(swipeRows.length).toBeGreaterThan(0);
  act(() => {
    swipeRows[0]!.props.onReply();
  });

  expect(focusSpy).toHaveBeenCalled();
  focusSpy.mockRestore();
});

// ── No.9: live gradient lookup ───────────────────────────────────────────────────────────────────

it('calls getPeerGradient with the peer hex pubkey at render time and renders its result', () => {
  const liveGradient: GradientSpec = {type: 'linear', angle: 90, stops: ['#abcdef', '#123456']};
  const getPeerGradient = jest.fn((pubkeyHex: string) => (pubkeyHex === peer ? liveGradient : undefined));
  let tree: renderer.ReactTestRenderer | undefined;
  act(() => {
    tree = renderer.create(
      <ConversationView
        conversation={conversation()}
        selfPubkey={self}
        onSend={() => undefined}
        getPeerGradient={getPeerGradient}
      />,
    );
  });
  expect(getPeerGradient).toHaveBeenCalledWith(peer);
  const json = JSON.stringify(tree!.toJSON()).toLowerCase();
  expect(json).toContain('#abcdef');
});

it('falls back to the deprecated static peerGradient prop when getPeerGradient is absent/returns undefined', () => {
  const staticGradient: GradientSpec = {type: 'linear', angle: 45, stops: ['#fedcba', '#654321']};
  let tree: renderer.ReactTestRenderer | undefined;
  act(() => {
    tree = renderer.create(
      <ConversationView
        conversation={conversation()}
        selfPubkey={self}
        onSend={() => undefined}
        peerGradient={staticGradient}
      />,
    );
  });
  const json = JSON.stringify(tree!.toJSON()).toLowerCase();
  expect(json).toContain('#fedcba');
});

// ── No.10: "View profile" sheet row ──────────────────────────────────────────────────────────────

it('adds a "View profile" row to the DM detail sheet when onOpenProfile is provided, closes the sheet and calls it on press', () => {
  const onOpenProfile = jest.fn();
  let tree: renderer.ReactTestRenderer | undefined;
  act(() => {
    tree = renderer.create(
      <ConversationView
        conversation={conversation()}
        selfPubkey={self}
        onSend={() => undefined}
        onOpenProfile={onOpenProfile}
      />,
    );
  });
  // Open the sheet (identity header press — same target as the ⋯ button).
  act(() => {
    tree!.root.findByProps({accessibilityLabel: 'open-dm-detail'}).props.onPress();
  });
  const row = tree!.root.findByProps({accessibilityLabel: 'view-profile'});
  act(() => {
    row.props.onPress();
  });
  expect(onOpenProfile).toHaveBeenCalledTimes(1);
});

it('hides the "View profile" row when onOpenProfile is not provided', () => {
  let tree: renderer.ReactTestRenderer | undefined;
  act(() => {
    tree = renderer.create(
      <ConversationView conversation={conversation()} selfPubkey={self} onSend={() => undefined} />,
    );
  });
  act(() => {
    tree!.root.findByProps({accessibilityLabel: 'open-dm-detail'}).props.onPress();
  });
  expect(() => tree!.root.findByProps({accessibilityLabel: 'view-profile'})).toThrow();
});
