import {finalizeEvent, generateSecretKey, getPublicKey} from 'nostr-tools/pure';
import {v2 as nip44} from 'nostr-tools/nip44';
import {bytesToBase64} from '../util/base64';
import {runCredentialExchange, KIND_ENROLL_REQUEST, KIND_ENROLL_RESPONSE} from './exchange';
import {MockBlindRsa} from './blindrsa';
import {FakeRelaySocket} from '../nostr/socket.fake';
import type {Community} from './community';

const ONION = `ws://${'a'.repeat(56)}.onion`;
const tick = () => new Promise<void>(r => setTimeout(r, 0));

function organizer() {
  const sk = generateSecretKey();
  return {sk, pub: getPublicKey(sk)};
}

function community(organizerPubkey?: string): Community {
  return {relayUrl: ONION, issuerPublicKey: 'ISSUER', organizerPubkey, name: 'Acme', organizerLabel: 'Alice'};
}

/** Pull the REQ subId and the kind-9020 request event out of what the client sent. */
function readSent(socket: FakeRelaySocket) {
  let subId = '';
  let request: ReturnType<typeof JSON.parse> | undefined;
  for (const raw of socket.sent) {
    const arr = JSON.parse(raw);
    if (arr[0] === 'REQ') {
      subId = arr[1];
    } else if (arr[0] === 'EVENT' && arr[1]?.kind === KIND_ENROLL_REQUEST) {
      // publish form: ['EVENT', event]
      request = arr[1];
    }
  }
  return {subId, request};
}

describe('runCredentialExchange', () => {
  it('completes the round-trip and returns an enrolled session', async () => {
    const org = organizer();
    const socket = new FakeRelaySocket();

    const resultP = runCredentialExchange({
      socket,
      community: community(org.pub),
      inviteCode: 'STIQ-ABCD-2345-MNPQ',
      blindRsa: new MockBlindRsa(),
      powDifficulty: 0,
      timeoutMs: 5_000,
    });

    await tick(); // let Enrollment.begin + handler registration settle
    socket.simulateOpen();
    await tick();

    const {subId, request} = readSent(socket);
    expect(request).toBeDefined();
    expect(subId).toContain('enroll:');

    // Organizer side: decrypt the request, "blind-sign", encrypt the response back.
    const reqConvKey = nip44.utils.getConversationKey(org.sk, request.pubkey);
    const payload = JSON.parse(nip44.decrypt(request.content, reqConvKey)) as {
      blindedToken: string;
      replyPubkey: string;
      inviteCode: string;
    };
    expect(payload.inviteCode).toBe('STIQ-ABCD-2345-MNPQ');
    expect(payload.blindedToken.length).toBeGreaterThan(0);

    const blindSig = bytesToBase64(new Uint8Array([1, 2, 3, 4])); // mock pass-through signature
    const respConvKey = nip44.utils.getConversationKey(org.sk, payload.replyPubkey);
    const response = finalizeEvent(
      {
        kind: KIND_ENROLL_RESPONSE,
        created_at: Math.floor(Date.now() / 1000),
        tags: [['p', payload.replyPubkey]],
        content: nip44.encrypt(JSON.stringify({blindSig}), respConvKey),
      },
      org.sk,
    );
    socket.emitEvent(subId, response);

    const result = await resultP;
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.session.community.organizerPubkey).toBe(org.pub);
      expect(result.session.bindingEvent.kind).toBe(9011);
      // The reply key is NOT the posting key — unlinkability.
      expect(result.session.pubkey).not.toBe(payload.replyPubkey);
    }
  });

  it('falls back (timedOut) when the organizer never responds', async () => {
    const org = organizer();
    const socket = new FakeRelaySocket();
    const resultP = runCredentialExchange({
      socket,
      community: community(org.pub),
      inviteCode: 'STIQ-ABCD-2345-MNPQ',
      blindRsa: new MockBlindRsa(),
      powDifficulty: 0,
      timeoutMs: 30,
    });
    await tick();
    socket.simulateOpen();
    const result = await resultP;
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.timedOut).toBe(true);
    }
  });

  it('errors when the community has no organizer mailbox', async () => {
    const result = await runCredentialExchange({
      socket: new FakeRelaySocket(),
      community: community(undefined),
      inviteCode: 'STIQ-ABCD-2345-MNPQ',
      blindRsa: new MockBlindRsa(),
      powDifficulty: 0,
    });
    expect(result.ok).toBe(false);
  });

  it('surfaces a relay rejection of the request', async () => {
    const org = organizer();
    const socket = new FakeRelaySocket();
    const resultP = runCredentialExchange({
      socket,
      community: community(org.pub),
      inviteCode: 'STIQ-ABCD-2345-MNPQ',
      blindRsa: new MockBlindRsa(),
      powDifficulty: 0,
      timeoutMs: 5_000,
    });
    await tick();
    socket.simulateOpen();
    await tick();
    const {request} = readSent(socket);
    socket.emit(JSON.stringify(['OK', request.id, false, 'blocked: insufficient proof-of-work']));
    const result = await resultP;
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain('insufficient proof-of-work');
    }
  });
});
