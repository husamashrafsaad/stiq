import {verifyEvent} from 'nostr-tools/pure';
import {nip19} from 'nostr-tools';
import {Enrollment, encodeIssuanceResponse, KIND_MEMBERSHIP_BINDING} from './enrollment';
import {MockBlindRsa} from './blindrsa';
import {base64ToBytes} from '../util/base64';
import type {Community} from './community';
import {RELAY_ONION_WS, ISSUER_PUBLIC_KEY_B64} from '../config';

// Simulate using the baked-in community config (same as OnboardingScreen does at runtime).
const community: Community = {
  relayUrl: RELAY_ONION_WS,
  issuerPublicKey: ISSUER_PUBLIC_KEY_B64,
};

describe('Enrollment — code-based flow', () => {
  it('generates the key on-device and a request code that hides the token', async () => {
    const {requestQr: requestCode} = await Enrollment.begin(community, new MockBlindRsa());
    // Code must carry the blinded message, not a raw 32-byte token.
    expect(requestCode.startsWith('stiq:cred-req:1;')).toBe(true);
    const blinded = base64ToBytes(requestCode.slice('stiq:cred-req:1;'.length));
    expect(blinded.length).not.toBe(32);
  });

  it('completes into a session with a signed kind-9011 binding event', async () => {
    const blindRsa = new MockBlindRsa();
    const {enrollment} = await Enrollment.begin(community, blindRsa);

    // Organizer side (mock): blind-sign and return the response code.
    const responseCode = encodeIssuanceResponse(new Uint8Array([1, 2, 3, 4]));
    expect(responseCode.startsWith('stiq:cred-resp:1;')).toBe(true);

    const result = await enrollment.complete(responseCode);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    const {session} = result;

    expect(session.relayUrl).toBe(RELAY_ONION_WS);
    expect(session.npub).toBe(nip19.npubEncode(session.pubkey));
    expect(session.credential.token).toHaveLength(32);

    // The binding event is a valid Nostr event of the membership kind, signed on-device.
    expect(session.bindingEvent.kind).toBe(KIND_MEMBERSHIP_BINDING);
    expect(session.bindingEvent.pubkey).toBe(session.pubkey);
    expect(verifyEvent(session.bindingEvent)).toBe(true);
    expect(session.bindingEvent.tags).toEqual(
      expect.arrayContaining([
        ['stiq_token', expect.any(String)],
        ['stiq_sig', expect.any(String)],
      ]),
    );
  });

  it('rejects a malformed response code', async () => {
    const {enrollment} = await Enrollment.begin(community, new MockBlindRsa());
    expect((await enrollment.complete('not-a-response')).ok).toBe(false);
    expect((await enrollment.complete('stiq:cred-resp:1;!!!invalid-base64')).ok).toBe(false);
  });

  it('full simulation: invite → request code → organizer mock-signs → complete', async () => {
    // Step 1: member enters invite code (any non-empty string) — gate only, no crypto
    const inviteCode = 'STIQ-TEST-1234';
    expect(inviteCode.length).toBeGreaterThan(0);

    // Step 2: member app generates enrollment
    const blindRsa = new MockBlindRsa();
    const {enrollment, requestQr: requestCode} = await Enrollment.begin(community, blindRsa);
    expect(requestCode).toMatch(/^stiq:cred-req:1;/);

    // Step 3: organizer receives request code, signs it (organizer dashboard does this via HTTP)
    const blindedB64 = requestCode.slice('stiq:cred-req:1;'.length);
    const blinded = base64ToBytes(blindedB64);
    // Mock sign: in production the organizer dashboard calls membership.NewIssuer(sk).BlindSign()
    const mockSig = new Uint8Array([0xde, 0xad, 0xbe, 0xef]);
    const responseCode = encodeIssuanceResponse(mockSig);

    // Step 4: member enters response code → enrolled
    const result = await enrollment.complete(responseCode);
    expect(result.ok).toBe(true);
    if (!result.ok) { return; }

    expect(result.session.relayUrl).toBe(RELAY_ONION_WS);
    expect(verifyEvent(result.session.bindingEvent)).toBe(true);

    // Confirm blinded token is not the raw token (unlinkability property)
    expect(blinded).not.toEqual(result.session.credential.token);
  });
});
