import {finalizeEvent, generateSecretKey, getPublicKey} from 'nostr-tools/pure';
import {v2 as nip44} from 'nostr-tools/nip44';
import {bytesToBase64} from '../util/base64';
import {runTokenDraw, KIND_DRAW_REQUEST, KIND_DRAW_RESPONSE} from './drawExchange';
import {MockBlindRsa} from '../onboarding/blindrsa';
import {FakeRelaySocket} from '../nostr/socket.fake';
import type {Community} from '../onboarding/community';

const ONION = `ws://${'a'.repeat(56)}.onion`;
const tick = () => new Promise<void>(r => setTimeout(r, 0));

function organizer() {
  const sk = generateSecretKey();
  return {sk, pub: getPublicKey(sk)};
}
function community(organizerPubkey?: string): Community {
  return {relayUrl: ONION, issuerPublicKey: 'ISSUER', organizerPubkey, name: 'Acme'};
}
const credential = {token: Uint8Array.of(1, 2, 3, 4), signature: Uint8Array.of(9, 9)};

function readSent(socket: FakeRelaySocket) {
  let subId = '';
  let request: any;
  for (const raw of socket.sent) {
    const arr = JSON.parse(raw);
    if (arr[0] === 'REQ') subId = arr[1];
    else if (arr[0] === 'EVENT' && arr[1]?.kind === KIND_DRAW_REQUEST) request = arr[1];
  }
  return {subId, request};
}

describe('runTokenDraw', () => {
  it('draws a batch of tokens and returns them for the wallet', async () => {
    const org = organizer();
    const socket = new FakeRelaySocket();
    const resultP = runTokenDraw({
      socket,
      community: community(org.pub),
      blindRsa: new MockBlindRsa(),
      credential,
      epoch: 42,
      count: 3,
      powDifficulty: 0,
      timeoutMs: 5_000,
    });

    await tick();
    socket.simulateOpen();
    await tick();

    const {subId, request} = readSent(socket);
    expect(request).toBeDefined();
    expect(subId).toContain('draw:');

    // Organizer: decrypt, verify it carries the credential + N blinded tokens for the epoch.
    const reqConvKey = nip44.utils.getConversationKey(org.sk, request.pubkey);
    const payload = JSON.parse(nip44.decrypt(request.content, reqConvKey)) as {
      credToken: string;
      credSig: string;
      epoch: number;
      blinded: string[];
      replyPubkey: string;
    };
    expect(payload.epoch).toBe(42);
    expect(payload.credToken).toBe(bytesToBase64(credential.token));
    expect(payload.blinded).toHaveLength(3);

    // Organizer blind-signs each blinded token and replies (mock: sign = pass-through bytes).
    const sigs = payload.blinded.map((_, i) => bytesToBase64(Uint8Array.of(100 + i)));
    const respConvKey = nip44.utils.getConversationKey(org.sk, payload.replyPubkey);
    const response = finalizeEvent(
      {
        kind: KIND_DRAW_RESPONSE,
        created_at: Math.floor(Date.now() / 1000),
        tags: [['p', payload.replyPubkey]],
        content: nip44.encrypt(JSON.stringify({sigs}), respConvKey),
      },
      org.sk,
    );
    socket.emitEvent(subId, response);

    const result = await resultP;
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.tokens).toHaveLength(3);
      // With the mock, finalize passes the sig through and prepared === token.
      expect(result.tokens[0]!.sig[0]).toBe(100);
    }
  });

  it('times out when the organizer never responds', async () => {
    const org = organizer();
    const socket = new FakeRelaySocket();
    const resultP = runTokenDraw({
      socket,
      community: community(org.pub),
      blindRsa: new MockBlindRsa(),
      credential,
      epoch: 1,
      count: 2,
      powDifficulty: 0,
      timeoutMs: 30,
    });
    await tick();
    socket.simulateOpen();
    const result = await resultP;
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.timedOut).toBe(true);
  });

  it('surfaces a relay rejection of the draw request', async () => {
    const org = organizer();
    const socket = new FakeRelaySocket();
    const resultP = runTokenDraw({
      socket,
      community: community(org.pub),
      blindRsa: new MockBlindRsa(),
      credential,
      epoch: 1,
      count: 1,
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
    if (!result.ok) expect(result.error).toContain('insufficient proof-of-work');
  });
});
