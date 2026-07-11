/**
 * T1 headless notify derivation. Exercises deriveHeadlessNotifications against the SAME composers +
 * shared HWM/floor/prefs the foreground uses, capturing the delivery provider via
 * setNotificationProvider (the @notifee native module is jest-stubbed, but this path never touches it
 * — it goes through the injected provider). Real NIP-17 gift wraps are built with sealDM and decrypted
 * with openDM so the DM path is end-to-end, not mocked.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import {generateSecretKey, getPublicKey, type Event} from 'nostr-tools/pure';
import {sealDM} from '../dm/dm';
import {GroupKind} from '../contracts';
import {
  ensureNotifLoaded,
  setNotificationProvider,
  setSessionFloor,
  type NavTarget,
} from './notifications';
import {deriveHeadlessNotifications} from './headlessNotify';

interface Fired {
  title: string;
  channelId: string;
  target: NavTarget;
}

let fired: Fired[];

async function installProvider(): Promise<void> {
  fired = [];
  setNotificationProvider(async (title, channelId, target) => {
    fired.push({title, channelId, target});
  });
  await ensureNotifLoaded();
}

const nowSec = (): number => Math.floor(Date.now() / 1000);

beforeEach(async () => {
  await AsyncStorage.clear();
  await installProvider();
});

describe('deriveHeadlessNotifications — DMs', () => {
  it('fires notifyDm exactly once for a within-lookback decryptable 1059, with the sealed sender', async () => {
    setSessionFloor(nowSec() - 900);
    const senderSk = generateSecretKey();
    const senderPub = getPublicKey(senderSk);
    const mySk = generateSecretKey();
    const myPubkey = getPublicKey(mySk);
    const wrap = sealDM(senderSk, myPubkey, 'hello');

    await deriveHeadlessNotifications({
      events: [wrap],
      mySk,
      myPubkey,
      followedGroupIds: new Set(),
    });

    expect(fired).toHaveLength(1);
    expect(fired[0]).toEqual({
      title: 'Message from Someone', // empty headless displayName → anonymized title
      channelId: 'dm',
      target: {kind: 'dm', peer: senderPub},
    });
  });

  it('suppresses a DM below the overridden floor and advances the shared HWM (no re-notify)', async () => {
    // Push the floor into the future so the just-sent DM (createdAt ≈ now) is "historical replay".
    setSessionFloor(nowSec() + 100_000);
    const senderSk = generateSecretKey();
    const senderPub = getPublicKey(senderSk);
    const mySk = generateSecretKey();
    const myPubkey = getPublicKey(mySk);
    const wrap = sealDM(senderSk, myPubkey, 'later');

    await deriveHeadlessNotifications({events: [wrap], mySk, myPubkey, followedGroupIds: new Set()});

    expect(fired).toHaveLength(0); // suppressed
    const hwmRaw = await AsyncStorage.getItem('stiq.notif.hwm');
    expect(hwmRaw).toBeTruthy();
    const hwm = JSON.parse(hwmRaw!) as Record<string, number>;
    expect(hwm[`dm:${senderPub}`]).toBeGreaterThan(0); // HWM advanced → won't re-notify next sync
  });

  it('does not notify or throw when the 1059 is not addressed to us (openDM throws)', async () => {
    setSessionFloor(nowSec() - 900);
    const senderSk = generateSecretKey();
    const otherPub = getPublicKey(generateSecretKey()); // wrap is sealed to someone else
    const notMySk = generateSecretKey();
    const wrap = sealDM(senderSk, otherPub, 'not for you');

    await expect(
      deriveHeadlessNotifications({
        events: [wrap],
        mySk: notMySk,
        myPubkey: getPublicKey(notMySk),
        followedGroupIds: new Set(),
      }),
    ).resolves.toBeUndefined();
    expect(fired).toHaveLength(0);
  });

  it('is a no-op for a gift wrap when mySk is null (locked/absent key)', async () => {
    setSessionFloor(nowSec() - 900);
    const wrap = sealDM(generateSecretKey(), getPublicKey(generateSecretKey()), 'x');
    await deriveHeadlessNotifications({
      events: [wrap],
      mySk: null,
      myPubkey: undefined,
      followedGroupIds: new Set(),
    });
    expect(fired).toHaveLength(0);
  });
});

describe('deriveHeadlessNotifications — group/channel', () => {
  const groupEvent = (pubkey: string, h: string, kind: number = GroupKind.Chat): Event =>
    ({
      id: 'e'.repeat(64),
      kind,
      pubkey,
      created_at: nowSec(),
      tags: [['h', h]],
      content: 'gm',
      sig: '0'.repeat(128),
    }) as Event;

  it('skips a followed-group message authored by self', async () => {
    setSessionFloor(nowSec() - 900);
    const myPubkey = getPublicKey(generateSecretKey());
    await deriveHeadlessNotifications({
      events: [groupEvent(myPubkey, 'group1')],
      mySk: null,
      myPubkey,
      followedGroupIds: new Set(['group1']),
    });
    expect(fired).toHaveLength(0);
  });

  it('fires notifyChannel for a followed-group message authored by someone else', async () => {
    setSessionFloor(nowSec() - 900);
    const myPubkey = getPublicKey(generateSecretKey());
    const otherPub = getPublicKey(generateSecretKey());
    await deriveHeadlessNotifications({
      events: [groupEvent(otherPub, 'group1', GroupKind.Thread)],
      mySk: null,
      myPubkey,
      followedGroupIds: new Set(['group1']),
    });
    expect(fired).toHaveLength(1);
    expect(fired[0]).toEqual({
      title: '#group1 — new post',
      channelId: 'channel',
      target: {kind: 'channel', channelId: 'group1', channelType: 'public'},
    });
  });

  it('ignores a group message for a group the user does not follow', async () => {
    setSessionFloor(nowSec() - 900);
    const otherPub = getPublicKey(generateSecretKey());
    await deriveHeadlessNotifications({
      events: [groupEvent(otherPub, 'unknown-group')],
      mySk: null,
      myPubkey: getPublicKey(generateSecretKey()),
      followedGroupIds: new Set(['group1']),
    });
    expect(fired).toHaveLength(0);
  });
});
