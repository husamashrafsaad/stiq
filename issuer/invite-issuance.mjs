/**
 * Idempotent one-shot invite issuance.
 *
 * A credential response can be lost after the organizer signs it. Retrying the exact blinded
 * request must return the same blind signature, while a different blinded request must never turn
 * one invite into two credentials. The request hash and signature are persisted in invites.json so
 * this guarantee survives organizer restarts.
 */
import {createHash} from 'crypto';

function requestHash(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function inviteError(message, drop = false) {
  const error = new Error(message);
  if (drop) error.drop = true;
  return error;
}

/**
 * @param {object} options
 * @param {string} options.inviteCode
 * @param {Uint8Array|Buffer} options.blindedBytes
 * @param {()=>object} options.loadInvites
 * @param {(invites:object)=>void} options.saveInvites
 * @param {(blinded:Buffer)=>Promise<Uint8Array|Buffer>} options.signBlinded
 * @param {boolean} [options.dropInvalid]
 * @param {()=>string} [options.now]
 * @returns {Promise<Buffer>}
 */
export async function issueInviteCredential(options) {
  const {
    inviteCode,
    loadInvites,
    saveInvites,
    signBlinded,
    dropInvalid = false,
    now = () => new Date().toISOString(),
  } = options;
  const blinded = Buffer.from(options.blindedBytes || []);
  if (blinded.length === 0 || blinded.length > 8192) {
    throw inviteError('Malformed blinded credential request', dropInvalid);
  }

  const hash = requestHash(blinded);
  const invites = loadInvites();
  const entry = invites[inviteCode];
  if (!entry) {
    throw inviteError('Invite code not found: ' + inviteCode, dropInvalid);
  }
  let reservedNow = false;
  if (entry.used) {
    // Legacy used invites have no request hash and remain strictly spent. A hash match is the only
    // safe replay: it proves this is the same blinded credential, not an attempt to mint another.
    if (entry.credentialRequestHash !== hash) {
      throw inviteError('Invite code already used');
    }
    if (typeof entry.blindSignature === 'string' && entry.blindSignature.length > 0) {
      return Buffer.from(entry.blindSignature, 'base64');
    }
    // Reserved before a process crash (or an in-flight same-request call): deterministically
    // re-sign the exact request and finish the persisted record below.
  } else {
    // Feature 4 expiry: gate a NEW reservation only — the single funnel for BOTH the automated Tor
    // mailbox and the manual HTTP sign path. A member who ALREADY minted a credential reaches the
    // replay branch above and can re-fetch it even past expiry: expiry blocks issuing NEW
    // credentials, never recovering an earned one whose response was lost. A present-but-unparseable
    // expiresAt is treated as expired (fail-closed) so a corrupted record never means "live forever".
    // Records without expiresAt (default Never) skip this. Surfaces like 'already used', not a drop.
    if (entry.expiresAt !== undefined && entry.expiresAt !== null) {
      const expMs = Date.parse(entry.expiresAt);
      if (!Number.isFinite(expMs) || Date.now() > expMs) {
        throw inviteError('This invite has expired');
      }
    }
    // Reserve synchronously before awaiting WebCrypto. Two different requests cannot both observe
    // an unused invite and race through blind signing.
    entry.used = true;
    entry.usedAt = now();
    entry.credentialRequestHash = hash;
    delete entry.blindSignature;
    saveInvites(invites);
    reservedNow = true;
  }

  let signature;
  try {
    signature = Buffer.from(await signBlinded(blinded));
  } catch (error) {
    // A local signer failure must not brick a previously unused invite. Roll back only our own
    // still-unfinished reservation; if a concurrent same-request call already persisted a
    // signature, leave its successful result intact.
    if (reservedNow) {
      const latest = loadInvites();
      const current = latest[inviteCode];
      if (
        current?.credentialRequestHash === hash &&
        !(typeof current.blindSignature === 'string' && current.blindSignature.length > 0)
      ) {
        current.used = false;
        delete current.usedAt;
        delete current.credentialRequestHash;
        delete current.blindSignature;
        saveInvites(latest);
      }
    }
    throw error;
  }
  if (signature.length === 0) {
    throw inviteError('Issuer returned an empty blind signature');
  }

  // Reload instead of writing the stale pre-await object. Preserve any unrelated dashboard edits,
  // and verify that the reservation still belongs to this exact request.
  const latest = loadInvites();
  const current = latest[inviteCode];
  if (!current || current.credentialRequestHash !== hash) {
    throw inviteError('Invite reservation changed during signing');
  }
  current.used = true;
  current.blindSignature = signature.toString('base64');
  saveInvites(latest);
  return signature;
}
