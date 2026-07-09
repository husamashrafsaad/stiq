# Backend Contract for the Client Team — what the relay + organizer now provide
**Date:** 2026-07-09 · **Status:** DEPLOYED LIVE (relay `34442a3`, organizer `34442a3`) · **Companion to:** `CLIENT_ARCHITECTURE_REQUIRED_2026-07-08.md`

This is the exact backend surface the incoming client components consume. The relay and organizer are live with all of this; a generic Nostr client and the current shipped client are unaffected (everything here is additive).

---

## 1. Relay `stiq-capabilities` (NIP-11) — for client Components 1, 4, 5, 6

Fetch the relay's NIP-11 document over Tor: `GET <relay-onion>/` with header `Accept: application/nostr+json` (the client already has an onion HTTP transport — `torFetchText`). The document now carries a top-level `stiq-capabilities` object. Read it once per relay (re)connect; treat baked-in constants as fallback when the key is absent (older relay).

```jsonc
"stiq-capabilities": {
  "schema_version": 1,                      // config.SchemaVersion; bumped only on breaking change to this block
  "enforced": {
    "blind_required": false,                // blind-eligible content kinds MUST carry a per-post token
    "bytes_per_token": 0,                    // 0 = disabled; else tokens = ceil(chargeableSize / bytes_per_token), min 1
    "private_group_read_auth": false         // NIP-42 AUTH required to read private-group content
  },
  "pow": { "enroll": 12, "dm": 20 },         // enroll = PoW for 9020/9024/9026 mailbox requests; dm = kind-1059 gift-wrap PoW
  "token_domain_sep": true,                  // true when posting tokens verify against a distinct key
  "issuer_key_fingerprints": {
    "enroll":  ["sha256:<64hex>"],           // general issuer key(s); always >= 1
    "posting": ["sha256:<64hex>"],           // domain-sep posting key(s); [] when unset
    "binding": ["sha256:<64hex>"]            // domain-sep binding key(s); [] when unset
  },
  "allowed_kinds": [0,1,7,...],              // effective accepted content/group kinds (41 on live)
  "reject_codes_version": 1                  // version of the reject-code vocabulary (§2)
}
```

**Fingerprint = `"sha256:" + hex(sha256(DER SPKI bytes))`.** This is exactly what a base64-SPKI key decodes to. So for **domain-sep verification (Component 5)**: take the join code's `pk` (posting key, base64 SPKI), `sha256(base64decode(pk))`, prefix `sha256:`, and compare against `stiq-capabilities.issuer_key_fingerprints.posting`. A mismatch means the community is mis-provisioned (stale invite vs relay) — surface that instead of letting posts silently fail.

**PoW (Component 4):** mine enroll/draw/unlock requests to `pow.enroll`, DMs to `pow.dm`; fall back to the hardcoded 12/20 only if the block is absent.

**Allowed-kinds (Component 6):** validate the client's firehose `SUBSCRIBED_KINDS` are a subset of `allowed_kinds`; warn on drift. Note the mailbox kinds (9020–9027) are intentionally **not** in `allowed_kinds` — the relay admits them via its membership PoW gate, not the kind filter — so don't expect them here.

---

## 2. Reject codes — for client Component 3 (structured errors)

`reject_codes_version: 1`. Every publish/enroll/draw/binding reject reason and rate-limit reason is now `"[code] <human prose>"`. The prose is unchanged (so the current client's display still works); a new client parses the leading `[code]`.

| Path | Codes |
|---|---|
| membership (publish/enroll/draw/bind) | `not_a_member`, `token_required`, `kind_not_permitted`, `pow_disabled`, `pow_insufficient_committed`, `pow_insufficient`, `token_malformed`, `too_many_tokens`, `token_invalid`, `token_insufficient`, `token_spent`, `binding_malformed`, `credential_invalid`, `credential_used`, `record_token_error`, `record_membership_error` |
| weight | `too_many_tags`, `event_too_large` |
| rate limit | `rate_limited` (daily/weekly/monthly — period in prose), `rate_limited_dm`, `rate_limited_mailbox` |

Examples the client can switch on:
```
[not_a_member] blocked: not a member (no bound credential)
[token_spent] blocked: token already spent
[token_insufficient] blocked: event needs 3 tokens, has 1
[event_too_large] blocked: event too large (70000 bytes, max 65536)
[rate_limited] blocked: daily post limit reached
```
Parse: if `reject_codes_version >= 1`, extract `^\[([a-z_]+)\]` for the code and treat the rest as display prose; else fall back to the coarse prefix split (`blocked:`/`invalid:`/`auth-required:`/`restricted:`/`error:`). Codes not yet stabilized this round: the group/organizer/discovery reject reasons (still prose-only) — a follow-up.

---

## 3. `stiq:content-epoch` event — for client Component 7 (read-meter seal side)

The organizer publishes a signed **kind-30078** replaceable event, `d=stiq:content-epoch`, signed by the organizer key (the same key that signs `stiq:limits`/`stiq:moderators`, which the client already trusts). Fetch it like other config docs:

```
REQ  kinds:[30078]  authors:[<organizer pubkey>]  #d:["stiq:content-epoch"]  limit:1
```
`content` (JSON string — parse before use):
```jsonc
{ "epoch": 0, "rotateEvery": 500 }
```
- `epoch` — the content epoch a client should **seal new post bodies under** right now, and the epoch to expect back from a 9027 unlock for "current" content.
- `rotateEvery` — how many sealed posts before the epoch increments (default 500).

**Current live value: `{epoch:0, rotateEvery:500}`.** Rotation is now **live** (as of `ff819f9`): the organizer watches the relay firehose for sealed posts (those carrying a `['ke', …]` tag) and rolls the epoch every `rotateEvery`, **re-publishing this event with the new `epoch`** each time it rolls. It stays at `epoch:0` until client sealing actually produces sealed posts (dormant today), then advances precisely per sealed post. **Always seal under the `epoch` from this event (re-read it), not a hardcoded 0** — it will move once sealing is live. Every past epoch's key is retained, so any post's `['ke']` epoch is unlockable forever.

### Read-meter status (what's ready vs what the client builds)
- **Unlock (9026→9027) is production-ready.** Draw a read token (`purpose:'read'` in the draw exchange — the organizer signs it under K_read), then send kind-9026 to the organizer mailbox; it verifies + meters the token and returns K_E as kind-9027. The relay admits 9026/9027 (PoW-gated, like the draw kinds).
- **Seal side:** the writer obtains the current K_E by unlocking the current `epoch` (the same 9026 path), then seals the body with it (`encryptForSpace`), tagging `['encrypted','nip44'],['ke',<epoch>]`. Sealed posts are ordinary token-carrying blind posts to the relay — no relay change needed; `blind_required` is satisfied because they carry tokens.
- The client still needs to wire content-key **storage** (`setContentKeyStorage`/`loadContentKeys`) and the `unlockContentEpoch` flow (Component 7) — those are unbuilt on the client per the architecture doc.

---

## 4. Domain separation (live state)

Domain separation is **ON** on the live relay (`token_domain_sep: true`; posting + binding fingerprints present). Read tokens verify against K_read on the organizer; posting tokens against K_post on the relay; binding (kind-9011) against K_enroll. The join code carries `pk` (posting) and `rk` (read); the client blinds each token purpose against the matching key. Verify `pk` against the relay's advertised posting fingerprint (§1) before drawing.

---

## 5. One decision left to the owner

**Rotation is now DONE** (`ff819f9`, live) at the default cadence of 500 sealed posts per key — tunable via `STIQ_CONTENT_ROTATE_EVERY` (or `token_policy`) with no code change. So the only remaining decision is policy, not plumbing:

- **Read-token budget denomination.** Read draws currently share the single per-day `TOKENS_PER_EPOCH` quota (1000) with posting draws — the tokens are cryptographically separate (domain-sep), but the *draw allowance* is shared. A clean feature wants a **separate daily read allowance**. Tell me the number (e.g. a separate 1000/day, or leave it shared) and I'll wire the purpose-keyed quota; until then reading and posting compete for the same 1000/day, which works fine for development and integration testing.

The read-meter is now **fully functional end-to-end on the backend** (unlock ready, current epoch published, rotation live). What's left is entirely the client-side wiring (Component 7) the client team is building, plus this one budget number before a hardened production launch.

---

## Rollback (if needed)
- Relay binary backup on server: `/usr/local/bin/stiq-relay.bak-20260709-055704` → `install` + `systemctl restart stiq-relay`.
- Organizer backup: `/root/org-backup-20260709-055833/organizer-server.mjs` → copy back + `systemctl restart stiq-organizer`.
