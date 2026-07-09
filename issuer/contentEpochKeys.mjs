/**
 * Content epoch key custody (organizer side) — the server half of lever 1's read meter.
 *
 * The organizer mints the rotating content epoch keys K_E that seal blind-post bodies (see the
 * client's blind/contentKey.ts + blind/blindSigner.ts), and hands K_E to a member only when they
 * SPEND a valid blind read-token (mailbox kind 9026 → this module's unlockEpoch). It:
 *
 *   • custodies the keys (one 32-byte key per epoch), persisted to a JSON sidecar;
 *   • ROTATES volume-based — a fresh epoch key every `rotateEvery` posts, so a single unlocked K_E
 *     exposes at most that many posts (bounds a leaked-key blast radius);
 *   • enforces the read meter with a spent-set keyed on the token bytes: one epoch unlock per token,
 *     so a member's finite read-token budget caps how much reading they (or anyone they share tokens
 *     with) can unlock.
 *
 * Anonymity: token verification is blind (the injected `verifyToken` checks the issuer signature
 * over the opaque token; the organizer never learns which npub is reading). Retry-idempotency is
 * handled UPSTREAM by the mailbox's event-id dedupe + the relay replaying the stored 9027, so the
 * spent-set here only ever blocks a genuinely DISTINCT reuse of the same token.
 *
 * Pure-ish + injectable: pass `load`/`save` (defaults: fs JSON sidecar at `statePath`) and
 * `verifyToken` so the rotation + spent-set logic is unit-testable without fs or a real issuer.
 */
import {randomBytes, createHash} from 'crypto';
import {readFileSync, writeFileSync, renameSync, existsSync} from 'fs';

/** 32-byte content epoch key, base64 — used directly as a NIP-44 v2 conversation key by clients. */
function mintKeyB64() {
  return randomBytes(32).toString('base64');
}

function defaultLoad(statePath) {
  return () => {
    if (!statePath || !existsSync(statePath)) return null;
    let raw;
    try {
      raw = readFileSync(statePath, 'utf8');
    } catch (e) {
      console.error('[contentEpochKeys] WARNING: could not read ' + statePath + ' (' + (e?.message || e) + '); starting fresh.');
      return null;
    }
    try {
      return JSON.parse(raw);
    } catch (e) {
      // Corrupt sidecar. Returning null makes the caller mint a fresh epoch-0 and OVERWRITE this file,
      // DESTROYING every past K_E — and with it the ability to unlock every already-sealed post. Preserve
      // the corrupt bytes to a .corrupt backup and LOG loudly BEFORE that overwrite happens, so a human
      // can recover the keys instead of losing them silently.
      const bak = statePath + '.corrupt';
      try {
        writeFileSync(bak, raw);
        console.error('[contentEpochKeys] WARNING: ' + statePath + ' is corrupt (' + (e?.message || e) + '); backed up to ' + bak + ' before minting a fresh epoch. PAST CONTENT KEYS MAY BE UNRECOVERABLE — inspect the backup.');
      } catch (e2) {
        console.error('[contentEpochKeys] WARNING: ' + statePath + ' is corrupt (' + (e?.message || e) + ') AND the .corrupt backup could not be written (' + (e2?.message || e2) + '); past content keys are about to be overwritten.');
      }
      return null;
    }
  };
}

function defaultSave(statePath) {
  return state => {
    if (!statePath) return;
    try {
      // Temp + atomic rename so a crash mid-write can never leave a truncated sidecar that would then
      // read as "corrupt" and trigger a fresh-epoch overwrite (losing every past K_E).
      const tmp = statePath + '.tmp';
      writeFileSync(tmp, JSON.stringify(state));
      renameSync(tmp, statePath);
    } catch {
      /* best-effort persistence; an unwritable disk must not take the mailbox down */
    }
  };
}

/**
 * @param {object} opts
 * @param {number} opts.rotateEvery   posts per epoch before a fresh key is minted (volume rotation)
 * @param {string} [opts.statePath]   JSON sidecar path (default persistence)
 * @param {() => any} [opts.load]     injected loader (tests)
 * @param {(s:any) => void} [opts.save] injected saver (tests)
 * @param {(token:Buffer, sig:Buffer) => Promise<boolean>} opts.verifyToken  blind read-token check
 * @param {() => boolean} [opts.dropInvalid]  when it returns true, invalid/absent/malformed unlock
 *   requests resolve with `{drop:true}` so the mailbox sends NO mined+signed reply (anti-amplification)
 */
export function createContentKeyCustody(opts) {
  const rotateEvery = Math.max(1, Number(opts.rotateEvery) || 500);
  const load = opts.load || defaultLoad(opts.statePath);
  const save = opts.save || defaultSave(opts.statePath);
  const verifyToken = opts.verifyToken || (async () => false);
  const dropInvalid = typeof opts.dropInvalid === 'function' ? opts.dropInvalid : () => false;

  const state = load() || {current: 0, postsInEpoch: 0, keys: {}, spent: []};
  if (!state.keys || typeof state.keys !== 'object') state.keys = {};
  if (!state.keys[state.current]) state.keys[state.current] = mintKeyB64();
  const spent = new Set(Array.isArray(state.spent) ? state.spent : []);

  function persist() {
    state.spent = [...spent];
    save(state);
  }
  // Mint the initial epoch key on first run.
  persist();

  function currentEpoch() {
    return state.current;
  }
  /** The key new posts are sealed under (the newest epoch) — base64. */
  function currentKey() {
    return state.keys[state.current];
  }
  function keyFor(epoch) {
    return Object.prototype.hasOwnProperty.call(state.keys, epoch) ? state.keys[epoch] : null;
  }

  /**
   * Record one observed post; rotate to a fresh epoch key once `rotateEvery` posts have accrued.
   * Returns the (possibly advanced) current epoch and whether a rotation happened.
   */
  function recordPost() {
    state.postsInEpoch += 1;
    let rotated = false;
    if (state.postsInEpoch >= rotateEvery) {
      state.current += 1;
      state.postsInEpoch = 0;
      state.keys[state.current] = mintKeyB64();
      rotated = true;
    }
    persist();
    return {epoch: state.current, rotated};
  }

  /**
   * Redeem one blind read-token for a content epoch key. Verifies the token's issuer signature,
   * enforces one-unlock-per-token via the spent-set, and returns the requested K_E. Shape mirrors
   * o.drawTokens: resolves to `{key, epoch}` on success or `{error}` on refusal (never throws).
   */
  async function unlockEpoch(payload) {
    // A request that is malformed or carries an invalid/absent token is unauthenticated junk: mark it
    // `drop` so the mailbox skips the mined+signed 9027 reply, removing the attacker-forced PoW work a
    // 9026 flood could otherwise wedge the single JS thread with (#31). A VALID-but-refused request
    // (already-spent token) is authenticated, so it still gets a reply telling the member why.
    const drop = dropInvalid() === true;
    const epoch = payload && payload.epoch;
    if (!Number.isInteger(epoch) || epoch < 0) return {error: 'bad epoch', drop};
    const key = keyFor(epoch);
    if (!key) return {error: 'unknown content epoch', drop};
    if (typeof payload.token !== 'string' || typeof payload.sig !== 'string') {
      return {error: 'missing read-token', drop};
    }
    let tokenBuf, sigBuf;
    try {
      tokenBuf = Buffer.from(payload.token, 'base64');
      sigBuf = Buffer.from(payload.sig, 'base64');
    } catch {
      return {error: 'malformed read-token', drop};
    }
    const ok = await verifyToken(tokenBuf, sigBuf);
    if (!ok) return {error: 'invalid read-token', drop};
    // One epoch unlock per token. Keyed on the token bytes so the meter is enforced regardless of
    // which epoch was requested; genuine retries are deduped upstream (mailbox event-id + relay
    // replay), so this only blocks a distinct reuse.
    const id = createHash('sha256').update(tokenBuf).digest('hex');
    if (spent.has(id)) return {error: 'read-token already spent'};
    spent.add(id);
    persist();
    return {key, epoch};
  }

  return {currentEpoch, currentKey, keyFor, recordPost, unlockEpoch, spentCount: () => spent.size};
}
