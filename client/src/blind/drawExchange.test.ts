import {finalizeEvent, generateSecretKey, getPublicKey, getEventHash} from 'nostr-tools/pure';
import {v2 as nip44} from 'nostr-tools/nip44';
import {NativeModules} from 'react-native';
import {bytesToBase64} from '../util/base64';
import {runTokenDraw, KIND_DRAW_REQUEST, KIND_DRAW_RESPONSE} from './drawExchange';
import {countLeadingZeroBits} from '../dm/nip13';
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

  it('mines the request via the async miner (StiqPow absent → JS fallback) with the same shape', async () => {
    // Jest has no native StiqPow, so mineEventPow must fall back to the chunked-yield JS miner.
    expect((NativeModules as {StiqPow?: unknown}).StiqPow).toBeUndefined();

    const org = organizer();
    const socket = new FakeRelaySocket();
    const difficulty = 8; // small so the JS fallback finishes fast, but > 0 so it actually mines.
    const resultP = runTokenDraw({
      socket,
      community: community(org.pub),
      blindRsa: new MockBlindRsa(),
      credential,
      epoch: 7,
      count: 1,
      powDifficulty: difficulty,
      timeoutMs: 5_000,
    });

    await tick();
    socket.simulateOpen();
    await tick();

    const {request} = readSent(socket);
    expect(request).toBeDefined();
    // Same mined shape as the old sync mineEvent path: a ['nonce', <value>, String(difficulty)]
    // tag whose event id clears the target leading-zero-bit count (the relay's exact check).
    const nonce = request.tags.find((t: string[]) => t[0] === 'nonce');
    expect(nonce).toBeDefined();
    expect(nonce![2]).toBe(String(difficulty));
    expect(countLeadingZeroBits(getEventHash(request))).toBeGreaterThanOrEqual(difficulty);

    // The mined event still round-trips to a real draw (the PoW carried through finalizeEvent).
    const reqConvKey = nip44.utils.getConversationKey(org.sk, request.pubkey);
    const payload = JSON.parse(nip44.decrypt(request.content, reqConvKey)) as {
      blinded: string[];
      replyPubkey: string;
    };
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
    socket.emitEvent(readSent(socket).subId, response);

    const result = await resultP;
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.tokens).toHaveLength(1);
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
