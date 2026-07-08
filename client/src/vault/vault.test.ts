import {CredentialVault, hostMatches, normalizeHost} from './credentialVault';
import {VaultSession} from './vaultSession';
import {buildAutofillJs, CAPTURE_JS, parseCaptureMessage} from './autofill';
import type {SecureStorage} from '../keys/keystore';

function fakeStorage(): SecureStorage {
  const data = new Map<string, string>();
  return {
    getItem: async k => data.get(k) ?? null,
    setItem: async (k, v) => {
      data.set(k, v);
    },
    removeItem: async k => {
      data.delete(k);
    },
  };
}

const noopSchedule = (): {cancel: () => void} => ({cancel: () => undefined});

describe('credentialVault', () => {
  it('normalizes and matches hosts conservatively', () => {
    expect(normalizeHost('WWW.Instagram.com')).toBe('instagram.com');
    expect(hostMatches('www.instagram.com', 'instagram.com')).toBe(true);
    expect(hostMatches('m.instagram.com', 'instagram.com')).toBe(true);
    expect(hostMatches('instagram.com', 'instagram.com')).toBe(true);
    expect(hostMatches('evil-instagram.com', 'instagram.com')).toBe(false);
    expect(hostMatches('instagram.com.evil.com', 'instagram.com')).toBe(false);

    // A saved bare TLD / single label must NOT autofill across the whole TLD (finding #56).
    expect(hostMatches('anything.com', 'com')).toBe(false);
    expect(hostMatches('accounts.google.com', 'com')).toBe(false);
    expect(hostMatches('com', 'com')).toBe(true); // exact only
    expect(hostMatches('sub.localhost', 'localhost')).toBe(false);
  });

  it('upserts, matches, lists without passwords, removes, clears', async () => {
    const v = new CredentialVault(fakeStorage());
    await v.upsert({host: 'www.instagram.com', username: 'me', password: 'pw1', savedAt: 100});
    await v.upsert({host: 'youtube.com', username: 'yt', password: 'pw2', savedAt: 200});

    const m = await v.match('www.instagram.com');
    expect(m?.password).toBe('pw1');
    expect(m?.host).toBe('instagram.com'); // normalized on store

    const sub = await v.match('m.instagram.com');
    expect(sub?.username).toBe('me');

    const list = await v.list();
    expect(list).toHaveLength(2);
    expect(list[0]!.savedAt).toBe(200); // newest first
    expect((list[0] as {password?: string}).password).toBeUndefined();

    await v.remove('instagram.com', 'me');
    expect(await v.match('instagram.com')).toBeNull();

    await v.clear();
    expect(await v.list()).toHaveLength(0);
  });

  it('upsert overwrites the same host+username', async () => {
    const v = new CredentialVault(fakeStorage());
    await v.upsert({host: 'x.com', username: 'a', password: 'old', savedAt: 1});
    await v.upsert({host: 'x.com', username: 'a', password: 'new', savedAt: 2});
    expect((await v.list())).toHaveLength(1);
    expect((await v.match('x.com'))?.password).toBe('new');
  });
});

describe('vaultSession', () => {
  function setup(opts: {pin: (p: string) => 'standard' | 'duress' | 'invalid'; bio?: 'ok' | 'failed' | 'unavailable'; clock: {t: number}}) {
    const vault = new CredentialVault(fakeStorage());
    const onLock = jest.fn();
    const session = new VaultSession({
      vault,
      pins: {verify: async p => opts.pin(p)},
      biometric: opts.bio ? async () => opts.bio! : undefined,
      now: () => opts.clock.t,
      ttlMs: 1000,
      onLock,
      schedule: noopSchedule,
    });
    return {vault, session, onLock};
  }

  it('biometric unlock loads the real cache', async () => {
    const clock = {t: 0};
    const {vault, session} = setup({pin: () => 'invalid', bio: 'ok', clock});
    await vault.upsert({host: 'instagram.com', username: 'me', password: 'pw', savedAt: 1});
    expect(await session.unlockWithBiometric()).toBe('unlocked');
    expect(session.isUnlocked()).toBe(true);
    expect(session.match('www.instagram.com')?.password).toBe('pw');
  });

  it('reports unavailable / rejected from biometric', async () => {
    const clock = {t: 0};
    expect(await setup({pin: () => 'invalid', bio: 'unavailable', clock}).session.unlockWithBiometric()).toBe('unavailable');
    expect(await setup({pin: () => 'invalid', bio: 'failed', clock}).session.unlockWithBiometric()).toBe('rejected');
    expect(await setup({pin: () => 'invalid', clock}).session.unlockWithBiometric()).toBe('unavailable'); // no module
  });

  it('PIN standard unlocks; invalid is rejected', async () => {
    const clock = {t: 0};
    const {vault, session} = setup({pin: p => (p === '1111' ? 'standard' : 'invalid'), clock});
    await vault.upsert({host: 'x.com', username: 'a', password: 'pw', savedAt: 1});
    expect(await session.unlockWithPin('0000')).toBe('rejected');
    expect(session.isUnlocked()).toBe(false);
    expect(await session.unlockWithPin('1111')).toBe('unlocked');
    expect(session.match('x.com')?.password).toBe('pw');
  });

  it('DURESS PIN opens an empty decoy — real logins never surface', async () => {
    const clock = {t: 0};
    const {vault, session} = setup({pin: p => (p === '9999' ? 'duress' : 'invalid'), clock});
    await vault.upsert({host: 'x.com', username: 'a', password: 'secret', savedAt: 1});
    expect(await session.unlockWithPin('9999')).toBe('unlocked-empty');
    expect(session.isUnlocked()).toBe(true); // looks unlocked
    expect(session.match('x.com')).toBeNull(); // but nothing is revealed
  });

  it('expires after the window and fires onLock once', async () => {
    const clock = {t: 0};
    const {vault, session, onLock} = setup({pin: () => 'standard', clock});
    await vault.upsert({host: 'x.com', username: 'a', password: 'pw', savedAt: 1});
    await session.unlockWithPin('1111');
    expect(session.isUnlocked()).toBe(true);
    clock.t = 1001; // past ttl (1000)
    expect(session.isUnlocked()).toBe(false);
    expect(session.match('x.com')).toBeNull();
    expect(onLock).toHaveBeenCalledTimes(1);
  });
});

describe('autofill', () => {
  it('embeds credentials safely and never auto-submits', () => {
    const js = buildAutofillJs('user@example.com', 'p"; window.evil=1; //');
    expect(js.endsWith('true;')).toBe(true);
    expect(js).toContain(JSON.stringify('p"; window.evil=1; //')); // escaped, can't break out
    expect(js).not.toMatch(/\.submit\(\)/); // no auto-submit
  });

  it('CAPTURE_JS is idempotent-guarded and ends with true;', () => {
    expect(CAPTURE_JS).toContain('window.__stiqCap');
    expect(CAPTURE_JS.endsWith('true;')).toBe(true);
  });

  it('parses a capture message and rejects junk', () => {
    const ok = parseCaptureMessage(JSON.stringify({type: 'stiq-cred', host: 'x.com', username: 'a', password: 'p'}));
    expect(ok).toEqual({host: 'x.com', username: 'a', password: 'p'});
    expect(parseCaptureMessage(JSON.stringify({type: 'stiq-cred', host: 'x.com', password: ''}))).toBeNull();
    expect(parseCaptureMessage(JSON.stringify({type: 'other'}))).toBeNull();
    expect(parseCaptureMessage('not json')).toBeNull();
  });
});
