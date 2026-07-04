/**
 * Draw idempotency invariants (the reliability fix for the epoch-token mint).
 *
 * A member's client retries a draw over Tor until a response lands, resending the SAME blinded
 * batch each time. The organizer must (a) return the identical tokens on a repeat, and (b) charge
 * the per-epoch quota exactly once — else a few dropped round-trips would silently drain a member's
 * daily allowance for zero usable tokens. This test pins both:
 *   1. RSA blind-signing is DETERMINISTIC → re-signing a repeat yields byte-identical tokens.
 *   2. The seen-hash accounting counts a repeated request once, a distinct one again, caps at the
 *      quota, reports the remaining allowance on an over-quota draw (so a cap-aware client re-draws
 *      the remainder instead of bricking when the quota is lowered), and prunes stale epochs.
 */
import {RSABSSA} from '../client/node_modules/@cloudflare/blindrsa-ts/lib/src/index.js';
import {readFileSync, existsSync} from 'fs';
import {fileURLToPath} from 'url';
import {dirname} from 'path';
import {createHash} from 'crypto';
import assert from 'assert';

const __dirname = dirname(fileURLToPath(import.meta.url));
const suite = RSABSSA.SHA384.PSS.Deterministic();

// ── 1. blindSign is deterministic (the whole re-sign-on-retry premise) ──────────
// Needs the gitignored issuer_private.pem, so it only runs from a checkout that holds the keys
// (e.g. the deployed organizer). In a worktree without them, skip THIS check and still run the pure
// accounting/collision invariants below (sections 2–3), which is where the draw logic lives.
const PEM_PATH = `${__dirname}/issuer_private.pem`;
if (existsSync(PEM_PATH)) {
  const pubB64 = readFileSync(`${__dirname}/issuer_public.b64`, 'utf8').trim();
  const publicKey = await crypto.subtle.importKey(
    'spki', Buffer.from(pubB64, 'base64'), {name: 'RSA-PSS', hash: 'SHA-384'}, true, ['verify'],
  );
  const pem = readFileSync(PEM_PATH, 'utf8')
    .replace(/-----BEGIN PRIVATE KEY-----/, '').replace(/-----END PRIVATE KEY-----/, '').replace(/\s+/g, '');
  const privateKey = await crypto.subtle.importKey(
    'pkcs8', Buffer.from(pem, 'base64'), {name: 'RSA-PSS', hash: 'SHA-384'}, true, ['sign'],
  );

  const token = crypto.getRandomValues(new Uint8Array(32));
  const {blindedMsg} = await suite.blind(publicKey, suite.prepare(token));
  const sigA = Buffer.from(await suite.blindSign(privateKey, blindedMsg));
  const sigB = Buffer.from(await suite.blindSign(privateKey, blindedMsg));
  assert.ok(sigA.equals(sigB), 'blindSign must be deterministic so a retry re-issues identical tokens');
  console.log('✓ blindSign is deterministic (retry re-issues identical tokens)');
} else {
  console.log('· blindSign determinism SKIPPED (no issuer_private.pem — run from a keyed checkout)');
}

// ── 2. seen-hash accounting: count once per distinct request, cap, prune ────────
// Mirror of organizer-server.mjs epState/drawTokensForMember accounting (kept in lockstep).
function epState(v) {
  if (typeof v === 'number') return {used: v, seen: []};
  return v && typeof v.used === 'number' ? {used: v.used, seen: Array.isArray(v.seen) ? v.seen : []} : {used: 0, seen: []};
}
function draw(perCred, epoch, blinded, cap) {
  const ep = String(epoch);
  // Unambiguous encoding — a delimiter join would let ['a','b'] and ['a\nb'] collide (see below).
  const reqHash = createHash('sha256').update(JSON.stringify(blinded)).digest('hex');
  const state = epState(perCred[ep]);
  const already = state.seen.includes(reqHash);
  // Mirror organizer-server.mjs: an over-quota draw reports how many tokens the credential may STILL
  // draw this epoch, so a cap-aware client re-draws the remaining allowance instead of bricking.
  if (!already && state.used + blinded.length > cap) {
    return {error: 'cap', cap: Math.max(0, cap - state.used)};
  }
  if (!already) {
    state.used += blinded.length;
    state.seen.push(reqHash);
    perCred[ep] = state;
    for (const k of Object.keys(perCred)) { if (Number(k) < epoch - 1) delete perCred[k]; }
  }
  return {used: state.used, charged: !already};
}

const CAP = 100;
const perCred = {};
const batch = Array.from({length: 20}, (_, i) => `blinded-${i}`);

const first = draw(perCred, 20637, batch, CAP);
assert.deepStrictEqual([first.used, first.charged], [20, true], 'first draw charges 20');

// Same batch again (a retry) — identical request, must NOT re-charge.
const retry = draw(perCred, 20637, batch, CAP);
assert.deepStrictEqual([retry.used, retry.charged], [20, false], 'retry of the same batch charges nothing');

// A genuinely new batch this epoch — charges again.
const batch2 = Array.from({length: 20}, (_, i) => `other-${i}`);
const second = draw(perCred, 20637, batch2, CAP);
assert.deepStrictEqual([second.used, second.charged], [40, true], 'a distinct batch charges again');

// Legacy numeric epoch state migrates in place and still de-dupes/charges correctly.
const legacy = {'20637': 90};
const overCap = draw(legacy, 20637, batch, CAP); // 90 + 20 > 100
assert.deepStrictEqual(overCap, {error: 'cap', cap: 10}, 'over-quota reports the remaining allowance (100 - 90), not a bare error');
// A cap-aware client re-draws exactly the reported allowance — which tops the credential up to the
// quota (the fix for lowering TOKENS_PER_EPOCH below the client draw batch, which used to brick draws).
const topUp = draw(legacy, 20637, batch.slice(0, overCap.cap), CAP);
assert.deepStrictEqual([topUp.used, topUp.charged], [100, true], 're-drawing the reported cap fills to the quota');

// Stale epochs prune when a newer epoch is touched.
const aged = {'20000': {used: 5, seen: ['x']}, '20637': {used: 5, seen: ['y']}};
draw(aged, 20638, batch, CAP);
assert.ok(!('20000' in aged), 'stale epoch pruned');
assert.ok('20637' in aged && '20638' in aged, 'current + previous epoch kept');
console.log('✓ draw accounting: retry once, distinct re-charges, cap enforced, stale epochs pruned');

// ── 2b. per-credential request-count cap (mailbox flood defence) ─────────────────
// Mirror of the maxDrawsPerEpoch gate in drawTokensForMember: it bounds the number of DISTINCT
// draw requests a credential may make per epoch (on top of the token quota), while a RETRY of an
// already-seen request is idempotent and never counts. Over the cap it returns cap:0 so a cap-aware
// client stops (empty draw) instead of issuing yet another request. 0 = unlimited.
function drawCapped(perCred, epoch, blinded, tokenCap, maxDraws) {
  const ep = String(epoch);
  const reqHash = createHash('sha256').update(JSON.stringify(blinded)).digest('hex');
  const state = epState(perCred[ep]);
  const already = state.seen.includes(reqHash);
  if (!already && maxDraws > 0 && state.seen.length >= maxDraws) {
    return {error: 'request-cap', cap: 0};
  }
  if (!already && state.used + blinded.length > tokenCap) {
    return {error: 'token-cap', cap: Math.max(0, tokenCap - state.used)};
  }
  if (!already) { state.used += blinded.length; state.seen.push(reqHash); perCred[ep] = state; }
  return {used: state.used, requests: state.seen.length, charged: !already};
}

const MAX_DRAWS = 2;
const rc = {};
const b1 = ['r1-a', 'r1-b'], b2 = ['r2-a', 'r2-b'], b3 = ['r3-a', 'r3-b'];
assert.strictEqual(drawCapped(rc, 20637, b1, 1000, MAX_DRAWS).charged, true, '1st distinct request allowed');
// Retrying the 1st request does NOT consume a request slot.
assert.strictEqual(drawCapped(rc, 20637, b1, 1000, MAX_DRAWS).charged, false, 'retry of request 1 is idempotent');
assert.strictEqual(drawCapped(rc, 20637, b2, 1000, MAX_DRAWS).charged, true, '2nd distinct request allowed');
// The 3rd distinct request exceeds the cap → cap:0 (client stops), and it is NOT recorded.
assert.deepStrictEqual(drawCapped(rc, 20637, b3, 1000, MAX_DRAWS), {error: 'request-cap', cap: 0}, '3rd distinct request hits the request cap with cap:0');
// A retry of an ALREADY-seen request still succeeds even at the cap (idempotent, no new work).
assert.strictEqual(drawCapped(rc, 20637, b1, 1000, MAX_DRAWS).charged, false, 'a seen request still re-issues at the cap');
// Next epoch starts fresh.
assert.strictEqual(drawCapped(rc, 20638, b3, 1000, MAX_DRAWS).charged, true, 'the cap resets each epoch');
console.log('✓ per-credential request-count cap: distinct requests bounded, retries exempt, resets per epoch');

// ── 3. no delimiter-injection collision, and base64 validation rejects the vector ──
// ['ab','cd'] and ['ab\ncd'] both join to "ab\ncd"; JSON.stringify keeps them distinct.
const hJoin = a => createHash('sha256').update(a.join('\n')).digest('hex');
const hJson = a => createHash('sha256').update(JSON.stringify(a)).digest('hex');
assert.strictEqual(hJoin(['ab', 'cd']), hJoin(['ab\ncd']), 'the OLD join hash collides (why it was unsafe)');
assert.notStrictEqual(hJson(['ab', 'cd']), hJson(['ab\ncd']), 'JSON.stringify does NOT collide');
// And the injection vector never reaches the hash: a blinded entry with a newline is rejected.
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;
assert.ok(!BASE64_RE.test('ab\ncd'), 'a blinded entry containing a delimiter is rejected as malformed');
assert.ok(BASE64_RE.test('YWJjZA=='), 'clean base64 is accepted');
console.log('✓ idempotency hash is collision-safe (JSON) and malformed base64 is rejected');

console.log('\nAll draw-idempotency invariants hold.');
