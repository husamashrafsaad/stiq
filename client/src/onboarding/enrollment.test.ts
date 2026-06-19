import {verifyEvent} from 'nostr-tools/pure';
import {nip19} from 'nostr-tools';
import {Enrollment, encodeIssuanceResponse, KIND_MEMBERSHIP_BINDING} from './enrollment';
import {MockBlindRsa} from './blindrsa';
import {base64ToBytes} from '../util/base64';
import type {Community} from './community';

const community: Community = {
  relayUrl: `ws://${'a'.repeat(56)}.onion`,
  issuerPublicKey: 'TUlJQklqQU5CZ2tx',
};

describe('Enrollment (two-way blind credential)', () => {
  it('generates the key on-device and a blinded request that hides the token', async () => {
    const {requestQr} = await Enrollment.begin(community, new MockBlindRsa(), 'STIQ-TEST-0001');
    expect(requestQr.startsWith('stiq:cred-req:1;STIQ-TEST-0001;')).toBe(true);
    // The request carries the blinded message, not a raw 32-byte token.
    const blinded = base64ToBytes(requestQr.slice('stiq:cred-req:1;STIQ-TEST-0001;'.length));
    expect(blinded.length).not.toBe(32);
  });

  it('completes into a session with a signed kind-9011 binding event', async () => {
    const blindRsa = new MockBlindRsa();
    const {enrollment} = await Enrollment.begin(community, blindRsa, 'STIQ-TEST-0001');

    // Organizer side (mock): blind-sign and return the response QR.
    const response = encodeIssuanceResponse(new Uint8Array([1, 2, 3, 4]));

    const result = await enrollment.complete(response);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    const {session} = result;

    expect(session.relayUrl).toBe(community.relayUrl);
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
    const {enrollment} = await Enrollment.begin(community, new MockBlindRsa(), 'STIQ-TEST-0001');
    expect((await enrollment.complete('not-a-response')).ok).toBe(false);
  });
});
