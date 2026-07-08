/**
 * Join code — the single, self-contained code an organizer hands a new member (PLAN.md
 * §3.3, smoother-onboarding). It bundles everything a *blank* app needs to recognize the
 * community + organizer and start enrolling, so nothing is typed and no community is baked
 * into the build:
 *
 *   stiq:join:1:<base64url-json>
 *
 * where the JSON is:
 *   { v, r, ik, i, cn?, on?, op? }
 *     r  = relay onion ws URL
 *     ik = issuer RSA public key (base64 DER SPKI) of the inviting organizer
 *     i  = the member's single-use invite code (the "12-digit code")
 *     cn = community name        (shown so the member recognizes the community)
 *     on = organizer label       (shown so the member recognizes the organizer)
 *     op = organizer Nostr pubkey (hex) — mailbox recipient for the automated exchange
 *
 * JSON (base64url-wrapped) rather than `;`-delimited so the free-text name/label fields can
 * never break parsing. The whole code is copy-pasted or scanned as a QR — never hand-typed.
 */
import {bytesToBase64, base64ToBytes} from '../util/base64';
import {isOnionWsUrl} from '../util/onion';
import type {Community} from './community';
import {isValidAuthKeyBase32} from '../tor/onionAuth';
import {encodeTagPolicy, parseTagPolicy} from '../feed/tagPolicy';
import {decodeCommunityKey} from '../blind/communityKey';
import {log} from '../util/log';

export const JOIN_PREFIX = 'stiq:join:';
export const JOIN_VERSION = 1;
/**
 * Oldest join-code version this client still accepts. There is no version below JOIN_VERSION
 * today (the base64url-JSON envelope started at v1) — the constant exists so a future retirement
 * of an old version has somewhere to live instead of a magic number in the parser.
 */
export const MIN_JOIN_VERSION = 1;

/**
 * Hard caps on inbound join-code material. A join code reaches us from attacker-controllable
 * channels — a `stiq://join` deep link any web page can fire, or a scanned QR — so the parser
 * must bound and structurally validate every field before it touches the crypto or UI layers.
 * The relay stays the final trust boundary for credential issuance; these checks stop a crafted
 * code from stressing the parser, smuggling a malformed issuer key into the blind-RSA import, or
 * injecting an oversize string into the onboarding screen.
 */
export const MAX_JOIN_CODE_LEN = 4096; // whole `stiq:join:1:<b64url>` string
const MAX_ISSUER_KEY_BYTES = 2048; // decoded SPKI DER (RSA-4096 ≈ 550B; generous ceiling)
const MAX_LABEL_LEN = 200; // community name / organizer label shown in the UI
const HEX64_RE = /^[0-9a-f]{64}$/i; // Nostr pubkey: 32 bytes, lower/upper hex

/**
 * A plausibly-shaped issuer key: decodes as base64 and is within the SPKI size ceiling.
 * Exported so the sibling community-code parser (./community) can mirror the same bound.
 */
export function isPlausibleIssuerKey(b64: string): boolean {
  try {
    const bytes = base64ToBytes(b64);
    return bytes.length > 0 && bytes.length <= MAX_ISSUER_KEY_BYTES;
  } catch {
    return false;
  }
}

/**
 * Member invite code: `STIQ-XXXX-XXXX-XXXX` — three groups of four from a no-ambiguity
 * alphabet (no I/O/0/1, matching the organizer's generator). Twelve significant characters.
 */
export const INVITE_RE = /^STIQ-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/;

export function isInviteCode(s: string): boolean {
  return INVITE_RE.test(s.trim().toUpperCase());
}

export interface JoinCode {
  community: Community;
  inviteCode: string;
}

export type JoinResult = {ok: true; join: JoinCode} | {ok: false; error: string};

/** On-wire JSON shape (compact keys keep the QR small). */
interface JoinJson {
  v: number;
  r: string;
  ik: string;
  i: string;
  cn?: string;
  on?: string;
  op?: string;
  /** Tag policy (compact: {ct, pin, mem}). Absent = use community defaults. */
  tp?: {ct?: string[]; pin?: boolean; mem?: boolean};
  /** Shared community key (base64) — lets the member attribute blind posts. Absent for legacy. */
  ck?: string;
  /** Shared Tor v3 onion client-auth key (base32) — reach credential for an auth-gated relay onion
   *  (lever 2). Absent for a public onion. */
  oa?: string;
  /** Posting-token issuer public key (K_post, base64 SPKI) — token domain separation (#3/#4/#29).
   *  Absent when the organizer runs a single issuer key. */
  pk?: string;
  /** Read-token issuer public key (K_read, base64 SPKI) — read half of token domain separation.
   *  Absent when the organizer runs a single issuer key. */
  rk?: string;
}

interface TextCodec {
  encode?(input: string): Uint8Array;
  decode?(input: Uint8Array): string;
}

function utf8Encode(s: string): Uint8Array {
  const ctor = (globalThis as unknown as {TextEncoder: new () => TextCodec}).TextEncoder;
  return new ctor().encode!(s);
}

function utf8Decode(b: Uint8Array): string {
  const ctor = (globalThis as unknown as {TextDecoder: new () => TextCodec}).TextDecoder;
  return new ctor().decode!(b);
}

function toBase64Url(b64: string): string {
  return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/[=]+$/, '');
}

function fromBase64Url(u: string): string {
  return u.replace(/-/g, '+').replace(/_/g, '/');
}

export function encodeJoinCode(j: JoinCode): string {
  const json: JoinJson = {
    v: JOIN_VERSION,
    r: j.community.relayUrl,
    ik: j.community.issuerPublicKey,
    i: j.inviteCode,
  };
  if (j.community.name) {
    json.cn = j.community.name;
  }
  if (j.community.organizerLabel) {
    json.on = j.community.organizerLabel;
  }
  if (j.community.organizerPubkey) {
    json.op = j.community.organizerPubkey;
  }
  if (j.community.tagPolicy) {
    json.tp = encodeTagPolicy(j.community.tagPolicy);
  }
  if (j.community.communityKey) {
    json.ck = j.community.communityKey;
  }
  if (j.community.onionAuthKey) {
    json.oa = j.community.onionAuthKey;
  }
  // Purpose-specific issuer keys (token domain separation, #3/#4/#29). Emitted only when present so
  // a single-issuer-key community's code is byte-identical to before.
  if (j.community.postIssuerPublicKey) {
    json.pk = j.community.postIssuerPublicKey;
  }
  if (j.community.readIssuerPublicKey) {
    json.rk = j.community.readIssuerPublicKey;
  }
  const b64 = bytesToBase64(utf8Encode(JSON.stringify(json)));
  return `${JOIN_PREFIX}${JOIN_VERSION}:${toBase64Url(b64)}`;
}

function err(error: string): JoinResult {
  return {ok: false, error};
}

export function parseJoinCode(text: string): JoinResult {
  const trimmed = text.trim();
  if (trimmed.length > MAX_JOIN_CODE_LEN) {
    return err('join code is too large');
  }
  if (!trimmed.startsWith(JOIN_PREFIX)) {
    return err('not a stiq join code');
  }
  const body = trimmed.slice(JOIN_PREFIX.length);
  const sep = body.indexOf(':');
  if (sep === -1) {
    return err('malformed join code');
  }
  const version = body.slice(0, sep);
  if (!/^\d+$/.test(version)) {
    return err(`malformed join code version: ${version}`);
  }
  const versionNum = Number(version);
  if (versionNum < MIN_JOIN_VERSION) {
    return err(`unsupported join code version: ${version}`);
  }
  // Forward-compat: a code from a newer organizer/client may carry a version we don't fully know
  // yet. The envelope is JSON (see file header), so unknown keys are already harmless to parse —
  // just warn and continue reading the fields this client does know, rather than bricking on
  // every version bump the organizer makes.
  if (versionNum > JOIN_VERSION) {
    log.warn('join', `join code is v${versionNum}, newer than this client's v${JOIN_VERSION}; parsing known fields only`);
  }

  let json: JoinJson;
  try {
    json = JSON.parse(utf8Decode(base64ToBytes(fromBase64Url(body.slice(sep + 1))))) as JoinJson;
  } catch {
    return err('malformed join code');
  }
  if (!json || typeof json !== 'object') {
    return err('malformed join code');
  }

  const relayUrl = String(json.r ?? '');
  const issuerPublicKey = String(json.ik ?? '');
  const inviteCode = String(json.i ?? '').toUpperCase();
  if (!isOnionWsUrl(relayUrl)) {
    return err('join code relay is not an onion address');
  }
  if (!issuerPublicKey) {
    return err('join code missing issuer key');
  }
  if (!isPlausibleIssuerKey(issuerPublicKey)) {
    return err('join code issuer key is malformed');
  }
  if (!isInviteCode(inviteCode)) {
    return err('join code has an invalid invite');
  }

  const community: Community = {relayUrl, issuerPublicKey};
  if (typeof json.cn === 'string' && json.cn) {
    if (json.cn.length > MAX_LABEL_LEN) {
      return err('join code community name is too long');
    }
    community.name = json.cn;
  }
  if (typeof json.on === 'string' && json.on) {
    if (json.on.length > MAX_LABEL_LEN) {
      return err('join code organizer label is too long');
    }
    community.organizerLabel = json.on;
  }
  if (typeof json.op === 'string' && json.op) {
    if (!HEX64_RE.test(json.op)) {
      return err('join code organizer key is malformed');
    }
    community.organizerPubkey = json.op;
  }
  if (json.tp) {
    const policy = parseTagPolicy(json.tp);
    if (policy) community.tagPolicy = policy;
  }
  // Shared community key (base64) — lets the member attribute blind posts (relay stays blind).
  // Mirrors the oa check below: must decode to exactly the expected 32-byte key width.
  if (typeof json.ck === 'string' && json.ck) {
    if (!decodeCommunityKey(json.ck)) {
      return err('join code community key is malformed');
    }
    community.communityKey = json.ck;
  }
  // Shared onion client-auth key (base32) — reach credential for an auth-gated relay onion.
  if (typeof json.oa === 'string' && isValidAuthKeyBase32(json.oa)) {
    community.onionAuthKey = json.oa;
  }
  // Purpose-specific issuer keys (token domain separation, #3/#4/#29). Validated with the SAME bound
  // as `ik` (isPlausibleIssuerKey) and rejected when malformed, so a crafted code can't smuggle a bad
  // key into the blind-RSA import. Absent ⇒ the token draws fall back to `issuerPublicKey`, so an
  // older code (or a single-issuer-key community) behaves exactly as today.
  if (typeof json.pk === 'string' && json.pk) {
    if (!isPlausibleIssuerKey(json.pk)) {
      return err('join code posting issuer key is malformed');
    }
    community.postIssuerPublicKey = json.pk;
  }
  if (typeof json.rk === 'string' && json.rk) {
    if (!isPlausibleIssuerKey(json.rk)) {
      return err('join code read issuer key is malformed');
    }
    community.readIssuerPublicKey = json.rk;
  }
  return {ok: true, join: {community, inviteCode}};
}
