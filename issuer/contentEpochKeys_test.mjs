/**
 * Content epoch key custody invariants (lever 1 read meter, organizer side).
 *
 * Pins: (1) volume-based rotation mints a fresh key every `rotateEvery` posts and advances the
 * write epoch; (2) unlockEpoch returns the requested K_E only for a token that verifies and hasn't
 * been spent; (3) the spent-set enforces one epoch unlock per token; (4) state round-trips through
 * the injected persistence (a restart keeps keys, counter, and spent-set). Pure — no fs, no relay.
 */
import assert from 'assert';
import {createContentKeyCustody} from './contentEpochKeys.mjs';

// In-memory persistence so the test never touches disk; deep-clone on save to mimic a real reload.
function memStore() {
  let saved = null;
  return {
    load: () => (saved ? JSON.parse(saved) : null),
    save: s => {
      saved = JSON.stringify(s);
    },
    raw: () => (saved ? JSON.parse(saved) : null),
  };
}

const alwaysValid = async () => true;
const neverValid = async () => false;

// ── 1. volume rotation ───────────────────────────────────────────────────────────
{
  const store = memStore();
  const c = createContentKeyCustody({rotateEvery: 3, load: store.load, save: store.save, verifyToken: alwaysValid});
  assert.strictEqual(c.currentEpoch(), 0, 'starts at epoch 0');
  const k0 = c.currentKey();
  assert.ok(k0 && Buffer.from(k0, 'base64').length === 32, 'epoch 0 key is 32 bytes');

  assert.deepStrictEqual(c.recordPost(), {epoch: 0, rotated: false});
  assert.deepStrictEqual(c.recordPost(), {epoch: 0, rotated: false});
  const r = c.recordPost(); // 3rd post → rotate
  assert.deepStrictEqual(r, {epoch: 1, rotated: true}, 'rotates after rotateEvery posts');
  assert.notStrictEqual(c.currentKey(), k0, 'a fresh key is minted on rotation');
  assert.strictEqual(c.keyFor(0), k0, 'the old epoch key is still custodied (past posts stay unlockable)');
  console.log('ok 1 — volume rotation');
}

// ── 2. unlock: valid token → K_E; wrong token → refused ────────────────────────────
{
  const store = memStore();
  const c = createContentKeyCustody({rotateEvery: 100, load: store.load, save: store.save, verifyToken: alwaysValid});
  const epoch = c.currentEpoch();
  const good = await c.unlockEpoch({token: Buffer.from('tok-A').toString('base64'), sig: Buffer.from('sig').toString('base64'), epoch});
  assert.strictEqual(good.key, c.currentKey(), 'valid token unlocks the current epoch key');
  assert.strictEqual(good.epoch, epoch);

  const unknown = await c.unlockEpoch({token: Buffer.from('tok-B').toString('base64'), sig: 'AA', epoch: 999});
  assert.ok(unknown.error && /unknown/.test(unknown.error), 'unknown epoch is refused');

  const cBad = createContentKeyCustody({rotateEvery: 100, load: memStore().load, save: () => {}, verifyToken: neverValid});
  const bad = await cBad.unlockEpoch({token: Buffer.from('x').toString('base64'), sig: 'AA', epoch: 0});
  assert.ok(bad.error && /invalid/.test(bad.error), 'a token that fails verification is refused');
  console.log('ok 2 — unlock verification');
}

// ── 3. spent-set: one unlock per token ─────────────────────────────────────────────
{
  const store = memStore();
  const c = createContentKeyCustody({rotateEvery: 100, load: store.load, save: store.save, verifyToken: alwaysValid});
  const token = Buffer.from('tok-reuse').toString('base64');
  const first = await c.unlockEpoch({token, sig: 'AA', epoch: 0});
  assert.ok(first.key, 'first redemption succeeds');
  const second = await c.unlockEpoch({token, sig: 'AA', epoch: 0});
  assert.ok(second.error && /already spent/.test(second.error), 'the same token cannot be redeemed twice');
  assert.strictEqual(c.spentCount(), 1);
  console.log('ok 3 — one unlock per token');
}

// ── 4. persistence round-trips (restart keeps keys, counter, spent-set) ─────────────
{
  const store = memStore();
  const c1 = createContentKeyCustody({rotateEvery: 5, load: store.load, save: store.save, verifyToken: alwaysValid});
  c1.recordPost();
  c1.recordPost();
  const token = Buffer.from('tok-persist').toString('base64');
  await c1.unlockEpoch({token, sig: 'AA', epoch: 0});
  const keyBefore = c1.currentKey();

  // "Restart": a new custody instance loading the same persisted state.
  const c2 = createContentKeyCustody({rotateEvery: 5, load: store.load, save: store.save, verifyToken: alwaysValid});
  assert.strictEqual(c2.currentKey(), keyBefore, 'the current key survives a restart');
  const replay = await c2.unlockEpoch({token, sig: 'AA', epoch: 0});
  assert.ok(replay.error && /already spent/.test(replay.error), 'the spent-set survives a restart');
  // c1 recorded 2 posts (counter persisted); rotateEvery=5, so posts 3 and 4 don't rotate but the
  // 5th does — proving the counter carried across the restart boundary.
  assert.strictEqual(c2.recordPost().rotated, false, 'post 3 (across restart) does not rotate');
  assert.strictEqual(c2.recordPost().rotated, false, 'post 4 does not rotate');
  assert.strictEqual(c2.recordPost().rotated, true, 'post 5 rotates (counter persisted across restart)');
  console.log('ok 4 — persistence round-trips');
}

// ── 5. drop-on-invalid: junk unlock requests are silently dropped (#31) ─────────────
// When dropInvalid() is true, invalid/absent/malformed requests resolve with {drop:true} so the
// mailbox skips the mined+signed 9027 reply (anti-amplification). A VALID-but-refused request
// (already-spent token) is authenticated and must NOT be dropped — the member still hears why.
{
  const c = createContentKeyCustody({
    rotateEvery: 100, load: memStore().load, save: () => {},
    verifyToken: neverValid, dropInvalid: () => true,
  });
  const invalid = await c.unlockEpoch({token: Buffer.from('x').toString('base64'), sig: 'AA', epoch: 0});
  assert.strictEqual(invalid.drop, true, 'an invalid read-token is dropped when dropInvalid is on');
  const badEpoch = await c.unlockEpoch({token: Buffer.from('x').toString('base64'), sig: 'AA', epoch: 999});
  assert.strictEqual(badEpoch.drop, true, 'an unknown epoch is dropped when dropInvalid is on');
  const missing = await c.unlockEpoch({epoch: 0});
  assert.strictEqual(missing.drop, true, 'a missing read-token is dropped when dropInvalid is on');

  // dropInvalid off ⇒ never dropped (the client hears the error).
  const cKeep = createContentKeyCustody({
    rotateEvery: 100, load: memStore().load, save: () => {},
    verifyToken: neverValid, dropInvalid: () => false,
  });
  const kept = await cKeep.unlockEpoch({token: Buffer.from('x').toString('base64'), sig: 'AA', epoch: 0});
  assert.ok(kept.error && !kept.drop, 'with dropInvalid off, an invalid request still gets an error reply');

  // A valid-but-refused (already-spent) request is authenticated ⇒ never dropped, even with the flag on.
  const cSpent = createContentKeyCustody({
    rotateEvery: 100, load: memStore().load, save: () => {},
    verifyToken: alwaysValid, dropInvalid: () => true,
  });
  const tok = Buffer.from('spent-tok').toString('base64');
  await cSpent.unlockEpoch({token: tok, sig: 'AA', epoch: 0});
  const reuse = await cSpent.unlockEpoch({token: tok, sig: 'AA', epoch: 0});
  assert.ok(reuse.error && /already spent/.test(reuse.error) && !reuse.drop,
    'an already-spent (authenticated) token is refused with a reply, never dropped');
  console.log('ok 5 — drop-on-invalid for junk unlock requests, reply for authenticated refusals');
}

console.log('\nall contentEpochKeys invariants passed');
