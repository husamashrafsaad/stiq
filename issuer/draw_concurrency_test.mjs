/**
 * Draw concurrency invariant (finding #15 — TOCTOU race in drawTokensForMember).
 *
 * The draw critical section is: loadDraws() (reads the WHOLE draws.json) → check the per-epoch quota
 * → blind-sign (an await) → saveDraws() (overwrites the WHOLE draws.json). The mailbox runs handlers
 * concurrently (maxConcurrent), so the section must be serialized. A PER-CREDENTIAL lock is NOT
 * enough: because the file is read and rewritten whole, two concurrent draws for DIFFERENT credentials
 * each load a snapshot and both write it back, and the earlier committer's record is silently
 * clobbered — that member then re-draws a fresh quota, defeating the per-epoch mint cap.
 *
 * This test exercises the REAL whole-file load/save path against a scratch draws.json (not an in-place
 * store[credId].used++), so the cross-credential lost update actually reproduces. It pins:
 *   1. WITHOUT a lock, two DIFFERENT credentials racing lose an update (a record vanishes / resets).
 *   2. WITHOUT a lock, two SAME-credential draws over-mint past the cap.
 *   3. WITH the global lock, two different credentials BOTH persist their full record — no lost update.
 *   4. WITH the global lock, the per-epoch quota holds for same-credential concurrency (charged once).
 *   5. WITH the global lock, a repeated request (same reqHash) is charged exactly once (idempotent).
 */
import assert from 'assert';
import {readFileSync, writeFileSync, existsSync, rmSync, mkdtempSync} from 'fs';
import {join} from 'path';
import {tmpdir} from 'os';

const CAP = 20;
const EP = '0'; // one fixed epoch bucket for the whole test

// ── The REAL persistence path (byte-for-byte mirror of organizer-server.mjs loadDraws/saveDraws) ──
// loadDraws reads the ENTIRE file; saveDraws rewrites the ENTIRE file. That whole-file rewrite is
// exactly what makes a per-credId lock insufficient and a cross-credential draw lose updates.
const DRAWS_PATH = join(mkdtempSync(join(tmpdir(), 'stiq-draws-')), 'draws.json');
function loadDraws() {
  try { return existsSync(DRAWS_PATH) ? JSON.parse(readFileSync(DRAWS_PATH, 'utf8')) : {}; }
  catch { return {}; }
}
function saveDraws(d) { try { writeFileSync(DRAWS_PATH, JSON.stringify(d, null, 2) + '\n'); } catch {} }
function resetDraws() { try { rmSync(DRAWS_PATH); } catch { /* absent */ } }

// epState mirror (tolerates the legacy numeric shape, like organizer-server.mjs).
function epState(v) {
  if (typeof v === 'number') return {used: v, seen: []};
  return v && typeof v.used === 'number' ? {used: v.used, seen: Array.isArray(v.seen) ? v.seen : []} : {used: 0, seen: []};
}

// The GLOBAL draw mutex — the exact shape now used in organizer-server.mjs (withDrawLock).
function makeGlobalLock() {
  let chain = Promise.resolve();
  return function withLock(fn) {
    const run = chain.then(fn, fn);
    chain = run.catch(() => {});
    return run;
  };
}

// The draw critical section against the real file, with an await between the whole-file load and the
// whole-file save to model the blind-sign round-trip that opens the race window. This is the core of
// drawTokensForMember: load → quota-check → (sign) → mutate → save.
async function drawCore(credId, reqHash, n) {
  const draws = loadDraws();
  const perCred = draws[credId] || {};
  const state = epState(perCred[EP]);
  const already = state.seen.includes(reqHash);
  if (!already && state.used + n > CAP) {
    return {error: 'cap', cap: Math.max(0, CAP - state.used), charged: false};
  }
  await new Promise(r => setTimeout(r, 20)); // ← blind-sign await: the race window
  if (!already) {
    state.used += n;
    state.seen.push(reqHash);
    perCred[EP] = state;
    draws[credId] = perCred;
    saveDraws(draws); // ← whole-file overwrite
  }
  return {used: state.used, charged: !already};
}

function used(credId) {
  const v = loadDraws()[credId];
  return v ? epState(v[EP]).used : 0;
}

// ── 1. WITHOUT the lock, concurrent DIFFERENT-credential draws LOSE an update (the cross-cred bug) ──
{
  resetDraws();
  const draw = (credId, reqHash, n) => drawCore(credId, reqHash, n); // no lock
  await Promise.all([
    draw('credA', 'reqA', CAP),
    draw('credB', 'reqB', CAP),
  ]);
  const persisted = Object.keys(loadDraws());
  // Both loaded {} before either wrote, then each rewrote the whole file with only its own record →
  // the second writer's snapshot (lacking the first's record) wins, so ONE credential's draw is lost.
  assert.ok(persisted.length < 2,
    'unsynchronized cross-credential draws lose a record via whole-file overwrite (demonstrates #15)');
  console.log('ok 1 — unsynchronized cross-cred draws lose an update (persisted ' +
    JSON.stringify(persisted) + ', expected 2 records)');
}

// ── 2. WITHOUT the lock, concurrent SAME-credential draws over-mint past the cap ─────────────────
// With the whole-file path the over-mint hides in the persisted `used` (last-write-wins records only
// CAP), but each racing handler independently passed the quota check and SIGNED a full CAP batch, so
// the member actually receives charged×CAP tokens — well past the epoch quota.
{
  resetDraws();
  const draw = (credId, reqHash, n) => drawCore(credId, reqHash, n); // no lock
  // 4 DISTINCT batches of the full cap, fired concurrently for one credential.
  const results = await Promise.all([0, 1, 2, 3].map(i => draw('cred', 'req-' + i, CAP)));
  const charged = results.filter(r => r.charged).length;
  const tokensSigned = charged * CAP;
  assert.ok(charged > 1 && tokensSigned > CAP,
    'unsynchronized same-credential draws sign more than the cap (demonstrates #15), signed=' + tokensSigned);
  console.log('ok 2 — unsynchronized same-cred draws over-mint (batches charged=' + charged +
    ' → ' + tokensSigned + ' tokens signed > cap=' + CAP + ', persisted used=' + used('cred') + ')');
}

// ── 3. WITH the global lock, two DIFFERENT credentials BOTH persist — no lost update ─────────────
{
  resetDraws();
  const withLock = makeGlobalLock();
  const draw = (credId, reqHash, n) => withLock(() => drawCore(credId, reqHash, n));
  await Promise.all([
    draw('credA', 'reqA', CAP),
    draw('credB', 'reqB', CAP),
  ]);
  const persisted = loadDraws();
  assert.strictEqual(Object.keys(persisted).length, 2, 'both credentials persist under the global lock');
  assert.strictEqual(used('credA'), CAP, 'credA keeps its full drawn quota');
  assert.strictEqual(used('credB'), CAP, 'credB keeps its full drawn quota');
  console.log('ok 3 — global lock preserves BOTH cross-cred records (credA=' + used('credA') +
    ', credB=' + used('credB') + ')');
}

// ── 4. WITH the global lock, the per-epoch quota holds under same-credential concurrency ─────────
{
  resetDraws();
  const withLock = makeGlobalLock();
  const draw = (credId, reqHash, n) => withLock(() => drawCore(credId, reqHash, n));
  const results = await Promise.all([0, 1, 2, 3].map(i => draw('cred', 'req-' + i, CAP)));
  assert.strictEqual(used('cred'), CAP, 'serialized draws never exceed the cap');
  const charged = results.filter(r => r.charged).length;
  assert.strictEqual(charged, 1, 'exactly one full-cap batch is charged; the rest hit the cap');
  console.log('ok 4 — global lock holds the quota (used=' + used('cred') + ', charged=' + charged + ')');
}

// ── 5. WITH the global lock, a repeated request (same reqHash) is still charged once ─────────────
{
  resetDraws();
  const withLock = makeGlobalLock();
  const draw = (credId, reqHash, n) => withLock(() => drawCore(credId, reqHash, n));
  const results = await Promise.all([
    draw('cred', 'same', 5),
    draw('cred', 'same', 5),
    draw('cred', 'same', 5),
  ]);
  assert.strictEqual(used('cred'), 5, 'a repeated request charges the quota exactly once');
  assert.strictEqual(results.filter(r => r.charged).length, 1, 'only the first of the identical requests is charged');
  console.log('ok 5 — idempotent retry charges once under the lock');
}

resetDraws();
console.log('\nall draw-concurrency invariants hold.');
