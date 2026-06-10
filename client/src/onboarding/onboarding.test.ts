import {encodeInvite, parseInvite} from './invite';
import {importInvite, SessionManager} from './session';
import {createInvite} from './admin';

const ONION = `ws://${'a'.repeat(56)}.onion`;

describe('invite encode/parse', () => {
  it('round-trips', () => {
    const text = encodeInvite({nsec: 'nsec1abc', relay: ONION});
    const parsed = parseInvite(text);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.invite.nsec).toBe('nsec1abc');
      expect(parsed.invite.relay).toBe(ONION);
    }
  });

  it('rejects a non-stiq payload', () => {
    expect(parseInvite('https://evil.example').ok).toBe(false);
  });

  it('rejects an unsupported version', () => {
    expect(parseInvite('stiq:invite:2;nsec1abc;' + ONION).ok).toBe(false);
  });

  it('rejects a missing relay', () => {
    expect(parseInvite('stiq:invite:1;nsec1abc').ok).toBe(false);
  });
});

describe('admin → user onboarding round trip', () => {
  it('creates an invite the client can import into a session', () => {
    const created = createInvite(ONION);
    expect(created.ok).toBe(true);
    if (!created.ok) {
      return;
    }

    const result = importInvite(created.invite);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    // The imported session is bound to the same identity and relay.
    expect(result.session.npub).toBe(created.npub);
    expect(result.session.relayUrl).toBe(ONION);
    expect(result.session.secretKey).toHaveLength(32);
  });

  it('refuses to create an invite for a clearnet relay', () => {
    expect(createInvite('ws://relay.example.com').ok).toBe(false);
  });
});

describe('importInvite validation', () => {
  it('rejects an invite whose relay is clearnet', () => {
    const {nsec} = okCreate();
    const bad = encodeInvite({nsec, relay: 'ws://relay.example.com'});
    const result = importInvite(bad);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatch(/onion/);
    }
  });

  it('rejects a malformed nsec', () => {
    const bad = encodeInvite({nsec: 'not-an-nsec', relay: ONION});
    expect(importInvite(bad).ok).toBe(false);
  });
});

describe('SessionManager', () => {
  it('holds the session in memory and clears it', () => {
    const mgr = new SessionManager();
    expect(mgr.isOnboarded()).toBe(false);

    const {invite} = okCreate();
    const result = mgr.acceptInvite(invite);
    expect(result.ok).toBe(true);
    expect(mgr.isOnboarded()).toBe(true);
    expect(mgr.current()).not.toBeNull();

    mgr.clear();
    expect(mgr.isOnboarded()).toBe(false);
    expect(mgr.current()).toBeNull();
  });
});

function okCreate(): {invite: string; npub: string; nsec: string} {
  const created = createInvite(ONION);
  if (!created.ok) {
    throw new Error('createInvite failed in test setup');
  }
  return created;
}
