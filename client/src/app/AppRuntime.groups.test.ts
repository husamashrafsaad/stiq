// AppRuntime transitively imports native modules with no Jest mock in this repo; stub them so
// the runtime logic can be exercised in the test environment.
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);
jest.mock('@notifee/react-native', () => ({}), {virtual: true});

import type {Event} from 'nostr-tools/pure';
import {AppRuntime} from './AppRuntime';
import {InMemorySecureStorage} from '../keys/keystore';
import {InMemoryEventStore} from '../nostr/store';
import {Enrollment, type Session} from '../onboarding/enrollment';
import {MockBlindRsa} from '../onboarding/blindrsa';
import {GroupKind} from '../channels/groups';
import {Kind} from '../nostr/events';
import type {GradientSpec} from '../media/gradient';
import {encodeGradient} from '../media/gradient';

const community = {relayUrl: `ws://${'a'.repeat(56)}.onion`, issuerPublicKey: 'aXNz'};

async function makeSession(): Promise<Session> {
  const {enrollment} = await Enrollment.begin(community, new MockBlindRsa(), 'STIQ-TEST-0001');
  const result = await enrollment.complete('stiq:cred-resp:1;AQIDBA==');
  if (!result.ok) throw new Error('enrollment failed in setup');
  return result.session;
}

/** An enrolled, unlocked runtime plus the store, published events, and group-subscription calls. */
async function enrolledRuntime(): Promise<{
  runtime: AppRuntime;
  store: InMemoryEventStore;
  published: Event[];
  subscribed: string[];
  unsubscribed: string[];
}> {
  const store = new InMemoryEventStore();
  const published: Event[] = [];
  const subscribed: string[] = [];
  const unsubscribed: string[] = [];
  const runtime = new AppRuntime({
    secureStorage: new InMemorySecureStorage(),
    store,
    hash: async (d: Uint8Array) => d,
    autoLockMs: 60_000,
    publish: async (e: Event) => {
      published.push(e);
      return {accepted: true, message: 'ok'};
    },
    subscribeGroup: (id: string) => subscribed.push(id),
    unsubscribeGroup: (id: string) => unsubscribed.push(id),
  });
  await runtime.init();
  await runtime.completeEnrollment(await makeSession(), '1234', '9999');
  await runtime.submitPin('1234');
  return {runtime, store, published, subscribed, unsubscribed};
}

function lastOfKind(published: Event[], kind: number): Event | undefined {
  return [...published].reverse().find(e => e.kind === kind);
}

describe('AppRuntime NIP-29 group actions', () => {
  it('createGroup publishes a 9007 with metadata and returns the group id', async () => {
    const {runtime, published} = await enrolledRuntime();
    const groupId = await runtime.createGroup({name: 'My Group', closed: true});
    expect(groupId).toBeTruthy();

    const create = lastOfKind(published, GroupKind.Create);
    expect(create).toBeDefined();
    expect(create!.tags).toContainEqual(['h', groupId]);
    expect(create!.tags).toContainEqual(['name', 'My Group']);
    expect(create!.tags).toContainEqual(['closed']);
  });

  it('createGroup opens a scoped subscription so the new group becomes visible', async () => {
    const {runtime, subscribed} = await enrolledRuntime();
    const groupId = await runtime.createGroup({name: 'Visible'});
    // Without this subscription the relay never re-streams the 39002 member list and the
    // freshly-created group stays invisible — the bug this guards against.
    expect(subscribed).toContain(groupId);
  });

  it('joined groups are re-subscribed on every relay (re)connect', async () => {
    const {runtime, subscribed} = await enrolledRuntime();
    const groupId = await runtime.createGroup({name: 'Persisted'});
    subscribed.length = 0; // clear the create-time subscribe
    await runtime.onRelayConnected();
    expect(subscribed).toContain(groupId);
  });

  it('leaveGroup stops re-subscribing to the group', async () => {
    const {runtime, subscribed, unsubscribed} = await enrolledRuntime();
    const groupId = (await runtime.createGroup({name: 'Leaving'}))!;
    await runtime.leaveGroup(groupId);
    expect(unsubscribed).toContain(groupId);
    subscribed.length = 0;
    await runtime.onRelayConnected();
    expect(subscribed).not.toContain(groupId);
  });

  it('leaving a group you own removes it from your list (relay forbids owner-leave)', async () => {
    const {runtime} = await enrolledRuntime();
    const groupId = (await runtime.createGroup({name: 'Mine'}))!;
    expect(runtime.getSnapshot().groups.map(g => g.id)).toContain(groupId);

    // Even though the relay rejects an owner's 9022, the group must disappear from the owner's
    // own view — the exact "leaving isn't leaving" bug.
    await runtime.leaveGroup(groupId);
    expect(runtime.getSnapshot().groups.map(g => g.id)).not.toContain(groupId);
  });

  it('postToGroup publishes an h-tagged kind-9 chat', async () => {
    const {runtime, published} = await enrolledRuntime();
    await runtime.postToGroup('g1', 'hello group');
    const chat = lastOfKind(published, GroupKind.Chat);
    expect(chat).toBeDefined();
    expect(chat!.content).toBe('hello group');
    expect(chat!.tags).toContainEqual(['h', 'g1']);
  });

  it('join / leave / kick publish the right management kinds', async () => {
    const {runtime, published} = await enrolledRuntime();
    const target = 'b'.repeat(64);

    await runtime.joinGroup('g1');
    expect(lastOfKind(published, GroupKind.JoinRequest)!.tags).toContainEqual(['h', 'g1']);

    await runtime.leaveGroup('g1');
    expect(lastOfKind(published, GroupKind.LeaveRequest)).toBeDefined();

    await runtime.kickGroupMember('g1', target);
    const kick = lastOfKind(published, GroupKind.RemoveUser);
    expect(kick!.tags).toContainEqual(['p', target]);

    await runtime.addGroupMember('g1', target, true);
    const add = lastOfKind(published, GroupKind.AddUser);
    expect(add!.tags).toContainEqual(['p', target, 'admin']);
  });

  it('exposes member-of groups and admin status from cached relay state', async () => {
    const {runtime, store} = await enrolledRuntime();
    const me = runtime.getSnapshot().currentUserPubkey!;
    expect(me).toBeTruthy();

    // The viewer joins g1 (local membership intent drives the visible list).
    await runtime.joinGroup('g1');

    // Seed the relay-generated state naming the current user as an admin+member of g1.
    const state = (kind: number, tags: string[][]): Event =>
      ({id: Math.random().toString(36), pubkey: 'relay', created_at: 1000, kind, tags, content: '', sig: ''} as Event);
    store.save(state(GroupKind.Metadata, [['d', 'g1'], ['name', 'Seeded']]));
    store.save(state(GroupKind.Admins, [['d', 'g1'], ['p', me, 'admin']]));
    store.save(state(GroupKind.Members, [['d', 'g1'], ['p', me]]));

    const groups = runtime.getSnapshot().groups;
    expect(groups.map(g => g.id)).toContain('g1');
    expect(groups.find(g => g.id === 'g1')).toMatchObject({name: 'Seeded', isAdmin: true});
    expect(runtime.isGroupAdmin('g1')).toBe(true);
    expect(runtime.getGroupMembers('g1')).toEqual([me]);
  });
});

// ── editChannel ───────────────────────────────────────────────────────────────

describe('AppRuntime channel + interaction actions', () => {
  it('editChannel publishes a kind-30311 reusing the channel d (stable coordinate)', async () => {
    const {runtime, published} = await enrolledRuntime();
    const me = runtime.getSnapshot().currentUserPubkey!;

    // Build a channelId in the form 30311:<owner>:<d> with me as owner.
    const d = 'my-chan-d';
    const channelId = `${Kind.LiveActivity}:${me}:${d}`;

    await runtime.editChannel(channelId, {name: 'Updated Name'});

    const editEv = lastOfKind(published, Kind.LiveActivity);
    expect(editEv).toBeDefined();
    // The d tag must be the same as the original d (stable coordinate).
    const dTag = editEv!.tags.find(t => t[0] === 'd');
    expect(dTag).toBeDefined();
    expect(dTag![1]).toBe(d);
    // Title should be updated.
    expect(editEv!.tags).toContainEqual(expect.arrayContaining(['title', 'Updated Name']));
  });

  it('editChannel does nothing when the owner does not match the current user', async () => {
    const {runtime, published} = await enrolledRuntime();
    const initialLen = published.length;
    const wrongOwner = 'b'.repeat(64);
    const channelId = `${Kind.LiveActivity}:${wrongOwner}:some-d`;
    await runtime.editChannel(channelId, {name: 'Spoofed'});
    // Should NOT have published anything (owner guard).
    expect(published.length).toBe(initialLen);
  });

  // ── setChannelInteractions ─────────────────────────────────────────────────

  it('setChannelInteractions publishes a kind-30078 with the correct d and flags', async () => {
    const {runtime, published} = await enrolledRuntime();
    const msgId = 'msg' + '0'.repeat(61);
    await runtime.setChannelInteractions(msgId, {comments: true, reactions: false});

    const ev = lastOfKind(published, Kind.AppData);
    expect(ev).toBeDefined();
    expect(ev!.tags).toContainEqual(['d', `stiq:interactions:${msgId}`]);
    expect(ev!.tags).toContainEqual(['comments', '1']);
    expect(ev!.tags).toContainEqual(['reactions', '0']);
  });

  it('setChannelInteractions with both flags true', async () => {
    const {runtime, published} = await enrolledRuntime();
    const msgId = 'msg' + '1'.repeat(61);
    await runtime.setChannelInteractions(msgId, {comments: true, reactions: true});

    const ev = lastOfKind(published, Kind.AppData);
    expect(ev!.tags).toContainEqual(['comments', '1']);
    expect(ev!.tags).toContainEqual(['reactions', '1']);
  });

  // ── setGroupInteractions ───────────────────────────────────────────────────

  it('setGroupInteractions publishes a kind-9009 with h and e tags plus flags', async () => {
    const {runtime, published} = await enrolledRuntime();
    const msgId = 'msg' + '2'.repeat(61);
    await runtime.setGroupInteractions('group1', msgId, {comments: true, reactions: false});

    const ev = lastOfKind(published, Kind.SetInteractions);
    expect(ev).toBeDefined();
    expect(ev!.kind).toBe(Kind.SetInteractions);
    expect(ev!.tags).toContainEqual(['h', 'group1']);
    expect(ev!.tags).toContainEqual(['e', msgId]);
    expect(ev!.tags).toContainEqual(['comments', '1']);
    expect(ev!.tags).toContainEqual(['reactions', '0']);
  });

  it('setGroupInteractions with reactions=true', async () => {
    const {runtime, published} = await enrolledRuntime();
    await runtime.setGroupInteractions('g1', 'post1', {comments: false, reactions: true});
    const ev = lastOfKind(published, Kind.SetInteractions);
    expect(ev!.tags).toContainEqual(['comments', '0']);
    expect(ev!.tags).toContainEqual(['reactions', '1']);
  });
});

// ── createGroup with broadcast ────────────────────────────────────────────────

describe('AppRuntime createGroup broadcast flag', () => {
  it('createGroup with broadcast:true results in a kind-9007 carrying the broadcast flag', async () => {
    const {runtime, published} = await enrolledRuntime();
    const groupId = await runtime.createGroup({name: 'Broadcast Group', broadcast: true});
    expect(groupId).toBeTruthy();

    const create = lastOfKind(published, GroupKind.Create);
    expect(create).toBeDefined();
    expect(create!.tags).toContainEqual(['h', groupId]);
    // The broadcast flag must be present in the metadata tags.
    expect(create!.tags).toContainEqual(['broadcast']);
  });

  it('createGroup without broadcast does NOT carry the broadcast flag', async () => {
    const {runtime, published} = await enrolledRuntime();
    await runtime.createGroup({name: 'Normal Group'});

    const create = lastOfKind(published, GroupKind.Create);
    expect(create).toBeDefined();
    expect(create!.tags.find(t => t[0] === 'broadcast')).toBeUndefined();
  });

  it('createGroup with gradient includes the gradient tag in the kind-9007', async () => {
    const {runtime, published} = await enrolledRuntime();
    const gradient: GradientSpec = {type: 'linear', angle: 135, stops: ['#7ec8ff', '#8a5bd0']};
    await runtime.createGroup({name: 'Gradient Group', gradient});

    const create = lastOfKind(published, GroupKind.Create);
    expect(create).toBeDefined();
    const gradTag = create!.tags.find(t => t[0] === 'gradient');
    expect(gradTag).toBeDefined();
    expect(gradTag![1]).toBe(encodeGradient(gradient));
  });
});
