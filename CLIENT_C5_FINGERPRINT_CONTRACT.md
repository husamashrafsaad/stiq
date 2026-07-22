# C5 purpose-key fingerprint wire-format contract (client ↔ relay)

The STIQ client's C5 domain-separation check (`verifyCommunityProvisioning` in
`client/src/app/AppRuntime.ts`) compares the active community's **posting / read** issuer-key
fingerprints against the relay's advertised fingerprints. For this cross-process check to be sound,
the client and the Go relay must derive the **same fingerprint from the same bytes**. This document
pins that format so the relay can reproduce it exactly — mirroring how `tokenCost` pins
`bytes_per_token` against the relay's weight-price.

## Wire format (as the live relay actually serves it, captured 2026-07-09)

The relay advertises fingerprints in its NIP-11 `stiq-capabilities` block under the key
**`issuer_key_fingerprints`** (the client also accepts the legacy name `purpose_key_fingerprints`):

```json
"issuer_key_fingerprints": {
  "posting": ["sha256:660093783235c521fbf2bc9551853971c8ac1f5e01700d77a13ed363060a9fef"],
  "binding": ["sha256:81794a5d1532737e35df67b6d32b909819f2ae5c13dc185765a03285acaf6b25"],
  "enroll":  ["sha256:81794a5d1532737e35df67b6d32b909819f2ae5c13dc185765a03285acaf6b25"]
}
```

- Each value is a **JSON array** of algorithm-prefixed strings; the client reads the **first** entry.
- Each string is `"sha256:" + <hex>` where `<hex>` is the **FULL** (64-char) lowercase sha256 hex.
- The client normalizes by stripping the `sha256:` prefix and lowercasing, then compares its own
  **16-hex** `walletKeyFingerprint` as a **PREFIX** of the relay's full hash (`relay[:16] == client`).
  So the underlying hash must match; the client's truncation length is not part of the wire format.
- The relay currently advertises `posting`, `binding`, `enroll`. The client verifies `posting` and
  (once relays carry it) `read`; `binding`/`enroll` are informational.

## The hash contract

For each purpose key, the hex the relay puts after `sha256:` is:

```
<hex> = sha256_hex( utf8( base64_standard_DER_SPKI_string_of_the_issuer_public_key ) )
```

(the client's `walletKeyFingerprint` is that same value truncated to its first 16 characters)

Precisely:

1. Take the issuer public key in **DER-encoded SubjectPublicKeyInfo (SPKI)** form (raw DER bytes).
2. **base64-encode** those DER bytes using **standard** base64 (RFC 4648 `+`/`/` alphabet), **with
   padding (`=`)**, and **no newlines / no line wrapping**. This is the EXACT string the STIQ
   join/community code carries in its `pk` (posting) and `rk` (read) fields — the relay must produce
   the identical string.
3. UTF-8 encode that base64 **string** (i.e. hash the ASCII characters of the base64 text, NOT the
   raw DER bytes and NOT the PEM text).
4. SHA-256 it, hex-encode (lowercase), and take the **first 16 hex characters** (64-bit prefix).

### Common WRONG choices that would break every member

- ❌ Hashing the **PEM** text (`-----BEGIN PUBLIC KEY-----\n…\n-----END PUBLIC KEY-----`).
- ❌ Hashing the **raw DER bytes** directly (skipping the base64 step).
- ❌ base64**url** (`-`/`_`) or **unpadded** base64, or base64 with `\n` line wrapping (e.g. Go's
  `pem.Encode` / OpenSSL default 64-col wrapping).

Any of these produces a fingerprint that differs from the client's for **every** member. Because the
hard block is schema-gated (see below), a format mismatch cannot cause an outage today — but it would
the moment the relay bumped its schema to the enforcement threshold. Match the format before then.

## Client reference implementation

`client/src/blind/wallet.ts` → `walletKeyFingerprint(issuerPublicKey)`:

```ts
export function walletKeyFingerprint(issuerPublicKey: string): string {
  // issuerPublicKey === the base64-standard DER-SPKI string from the join/community code
  return sha256Hex(utf8ToBytes(issuerPublicKey)).slice(0, 16);
}
```

`sha256Hex` = `bytesToHex(sha256(bytes))` (plain SHA-256, lowercase hex). Do **not** change this
function — it is also the local wallet-siloing key and must stay stable.

## Test vectors (the relay MUST reproduce these)

The fingerprint is `sha256_hex(utf8(INPUT_STRING))[:16]` where `INPUT_STRING` is the base64 string
exactly as carried in the community/join code.

| INPUT_STRING (base64-standard DER-SPKI, as carried in the code) | 16-hex fingerprint |
| --- | --- |
| `MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAu1SU1LfVLPHCozMxH2Mo4lgOEePzNm0tRgeLezV6ffAt0gunVTLw7onLRnrq0/IzW7yWR7QkrmBL7jTKEn5u+qKhbwKfBstIs+bMY2Zkp18gnTxKLxoS2tMk5m1Zg5wOxNjSAxeGH0pubOb9pk5ea2yjrJvYb7B0N6PdV1ZgpljR0OarwjTYs2mkVU1zAaHnrqOSLnKHXPcMDkzQwHzY+eDT0e8Al8j+wm/JzZBOx5+2+M6xdYyJ+z+w9AgMBAAE=` | `7186fe20b5facfb0` |
| `aXNz` (degenerate short vector — the client unit-test issuer key) | `7d8bfd74a49541a4` |

### Reproduce (Go)

```go
import (
    "crypto/sha256"
    "encoding/hex"
)

func purposeKeyFingerprint(b64DerSpki string) string {
    sum := sha256.Sum256([]byte(b64DerSpki)) // hash the base64 STRING, not the DER bytes
    return hex.EncodeToString(sum[:])[:16]
}
// purposeKeyFingerprint("aXNz") == "7d8bfd74a49541a4"
```

Where `b64DerSpki` is produced by, e.g.:

```go
der, _ := x509.MarshalPKIXPublicKey(pub)            // DER-SPKI bytes
b64DerSpki := base64.StdEncoding.EncodeToString(der) // standard, padded, NO newlines
```

### Reproduce (shell sanity check)

```sh
printf %s 'aXNz' | openssl dgst -sha256 -r | cut -c1-16   # -> 7d8bfd74a49541a4
```

## Schema gate (why this is ship-ahead-safe)

The client only turns a fingerprint mismatch into a **hard posting block** when the relay advertises
`stiq-capabilities.schema_version >= CAPS_SCHEMA_PURPOSE_FINGERPRINTS`
(`= 2`, in `client/src/nostr/capabilities.ts`) — the schema at/above which the relay **guarantees**
it has FROZEN the fingerprint format pinned above.

- **Below** that schema (which includes the **live relay's current `schema_version: 1`** and the
  fallback `0`): a mismatch — or a read-metered relay facing an `rk`-less invite — is **advisory only**
  (`log.warn`), never a block.
- **At caps fallback** (older relay or a failed NIP-11 fetch): the fingerprint map is empty, so the
  check finds nothing and posting behaves byte-for-byte as today.

> ⚠️ **CRITICAL INVARIANT:** `CAPS_SCHEMA_PURPOSE_FINGERPRINTS` **must stay strictly ABOVE the schema
> the live relay advertises.** The production relay already serves `schema_version: 1` — so the
> threshold was moved from `1` to `2`. Had it stayed at `1`, the hard block would be **armed against
> every current member**, and any parse/format discrepancy (e.g. the client historically read the
> wrong field name) would be a **community-wide posting outage**. A regression test in
> `capabilities.test.ts` asserts `parseRelayCapabilities(<live NIP-11>).schemaVersion < CAPS_SCHEMA_PURPOSE_FINGERPRINTS`.

**Relay rollout order to enable hard enforcement:** the relay is already advertising the format above
at `schema_version: 1` (advisory phase — clients parse and log but never block). (1) Confirm in the
field that advertised `posting` fingerprints prefix-match members' invites; (2) FREEZE the wire format;
(3) bump the relay's `schema_version` to `2` **and** raise the client's `CAPS_SCHEMA_PURPOSE_FINGERPRINTS`
to `3` in the same coordinated release, keeping the threshold above the relay. Bumping the relay to the
client's current threshold **before** the format is confirmed would block every member's posts with
"community mis-provisioned — update your invite".

## Draw error code contract (2026-07-21)

The 2026-07-21 members-only/post-fail incident investigation found that a member drawing a token
under a **stale purpose key** (holding an out-of-date `pk`/`rk`/`pwk`/`prk`/`awk`/`ark`/`swk` after a
key rotation the client never picked up via `stiq:token-keys`) surfaced on the organizer as an opaque
crypto error — `blindrsa-ts`'s own range check throws **"signature representative out of range"** when
the blinded input was blinded under a public key that doesn't match the private key resolved for the
requested purpose. The organizer-side draw path (`drawTokensForMember` in
`issuer/organizer-server.mjs`) now classifies this specific failure and the mailbox draw reply
(`issuer/mailbox.mjs` → kind 9025) carries machine-readable fields alongside the existing plain-string
`error`, so an updated client can recover automatically instead of surfacing a dead-end error to the
member.

### Wire shape

The existing `error` string field is **always present and unchanged** on any draw failure (old clients
that only read `error` keep working exactly as before). On a classified stale-key failure, THREE
additional fields are present:

```json
{
  "error": "signature representative out of range",
  "code": "stale-blind-key",
  "purpose": "post",
  "expectedFingerprint": "<sha256 hex of the base64 SPKI DER of the key the organizer resolved for this purpose>"
}
```

- `code` — present and equal to the literal string `"stale-blind-key"` **only** when the failure was
  classified as a stale/wrong purpose key. Absent on every other failure (malformed request, unknown
  purpose, invalid credential, read-access/revocation refusals, request-count/epoch-quota limits). A
  future distinct failure class may introduce a different `code` value — a client should treat any
  `code` it doesn't recognize the same as `code` being absent (fail as before), and only special-case
  `code === "stale-blind-key"`.
- `purpose` — the wire purpose string from `PURPOSE_ORDER` (`post`, `read`, `picture-write`,
  `picture-read`, `audio-write`, `audio-read`, `space-write`) the draw request was for. Present
  whenever `code` is present.
- `expectedFingerprint` — the fingerprint of the key the organizer actually resolved and attempted to
  sign under for that purpose, in the **exact hash contract pinned above**:
  `sha256_hex(utf8(base64_standard_DER_SPKI_string))`, **full 64-char hex, no `sha256:` prefix, not
  truncated** (unlike the NIP-11 `issuer_key_fingerprints` block, which truncates to 16 chars — this
  field does not). Present whenever `code` is present.

`code`/`purpose`/`expectedFingerprint` are additive fields on the same kind-9025 draw-response body an
old client already parses only `error`/`sigs`/`cap` from, so this ships with no wire-format bump and no
coordinated client/relay rollout — an unaware client simply never reads the new fields and behaves
exactly as it does today (surfaces `error` as a generic draw failure).

### When `code:"stale-blind-key"` is set

Only when the blind-signing step itself throws an RSA verify/range error consistent with the client
having blinded its request under a DIFFERENT public key than the one the organizer resolved for the
requested `purpose` — currently matched by `/representative out of range|invalid signature
representative/i` against the underlying library error message. Every other draw rejection (malformed
request, unknown purpose, invalid membership credential, read-access requirements/revocation, request-
count or epoch-token quota limits) never sets `code`.

### Expected client behavior

On receiving `code === "stale-blind-key"` for a purpose it just tried to draw:

1. Re-fetch the current `stiq:token-keys` kind-30078 doc (or otherwise re-resolve the organizer's
   current purpose keys).
2. Rebuild the purpose key(s) — in particular the one named by `purpose` — from that fresh doc.
3. Retry the draw **once** against the rebuilt key. If it fails again with the same code, treat it as a
   genuine failure (surface to the member / log) rather than retrying indefinitely — a repeat failure
   after a successful key refresh means something else is wrong (e.g. the organizer itself is
   mis-configured), and an unbounded auto-retry loop would just repeat the same silent-failure pattern
   this fix exists to close.

Organizer-side, every draw rejection (classified or not) is also logged with a single grep-able line —
`[draw-fail] purpose=<purpose> fp=<fingerprint> err=<message>` — in `issuer/organizer-server.mjs`
(`logDrawFail`) and, as a fallback for a failure that escapes that classification entirely, in
`issuer/mailbox.mjs`'s draw-request catch — so a fleet-wide stale-key storm is diagnosable from the
organizer's own logs even before any client-side auto-recovery lands.
