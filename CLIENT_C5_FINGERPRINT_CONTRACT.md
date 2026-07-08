# C5 purpose-key fingerprint wire-format contract (client ↔ relay)

The STIQ client's C5 domain-separation check (`verifyCommunityProvisioning` in
`client/src/app/AppRuntime.ts`) compares the active community's **posting / read** issuer-key
fingerprints against the relay's advertised `stiq-capabilities.purpose_key_fingerprints`. For this
cross-process check to be sound, the client and the Go relay must derive the **same fingerprint from
the same bytes**. This document pins that format so the relay can reproduce it exactly — mirroring
how `tokenCost` pins `bytes_per_token` against the relay's weight-price.

## The contract

For each purpose key (`posting`, `read`, `binding`):

```
fingerprint = sha256_hex( utf8( base64_standard_DER_SPKI_string_of_the_issuer_public_key ) )[:16]
```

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
(`= 1`, in `client/src/nostr/capabilities.ts`) — the schema at/above which the relay **guarantees**
it advertises `purpose_key_fingerprints` in the format pinned above.

- **Below** that schema (including today's fallback `schema_version = 0`): a mismatch — or a
  read-metered relay facing an `rk`-less invite — is **advisory only** (`log.warn`), never a block.
- **At caps fallback** (older relay or a failed NIP-11 fetch): `purpose_key_fingerprints` is empty,
  so the check finds nothing and posting behaves byte-for-byte as today.

**Relay rollout order:** first advertise `purpose_key_fingerprints` using the format above **while
keeping `schema_version` below `1`** (advisory phase — clients log but never block). Confirm advertised
fingerprints match members' invites in the field, then bump `schema_version` to `1` to switch clients
into hard enforcement. Bumping the schema **before** the format is confirmed correct would block every
member's posts with "community mis-provisioned — update your invite".
