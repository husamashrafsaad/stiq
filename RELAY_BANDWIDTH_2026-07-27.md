# Relay bandwidth: permessage-deflate + honest NIP-11 limits — 2026-07-27

Closes the Tier-2 finding in `BEST_PRACTICES_GAP_AUDIT_2026-07-27.md` (lines 87-88):
> permessage-deflate on the relay WebSocket (verify khatru/fasthttp support) + honest NIP-11 limits
> advertising — compounding bandwidth wins over Tor.

**Scope discipline**: this document is READ-ONLY analysis. Nothing on the production box was
touched, no ssh session was opened. Every code diff below is a *proposal* — deploying any of it is
the user's decision.

**Headline result, ahead of the detail**: the compression half of this finding is **not the
one-line server config flip the audit phrasing implies**. Both ends of the wire are custom code, and
both would need to change:

1. **Server**: `khatru` v0.19.1's underlying `fasthttp/websocket` transport genuinely supports
   permessage-deflate, but khatru buries the `Upgrader` as an unexported field with no setter — it
   is architecturally impossible to turn on without vendoring a patched copy of khatru. Never fixed
   upstream either (checked `master` — same private field, same gap).
2. **Client**: STIQ does not use any off-the-shelf WebSocket library on either mobile platform.
   Both `StiqSocketModule.kt` (Android) and `StiqSocket.swift` (iOS) are **hand-rolled raw-socket WS
   implementations** written specifically to tunnel through Tor's SOCKS5 (neither OkHttp nor
   `URLSessionWebSocketTask` can be pointed at a SOCKS5 proxy). Neither implementation sends
   `Sec-WebSocket-Extensions` in its handshake, and neither frame reader/writer understands the RSV1
   bit or does any inflate/deflate. **A server-only patch is inert but safe**: khatru only negotiates
   compression if the client offers the extension, and our client never does, so turning on
   `EnableCompression` server-side today would change nothing observable. To realize an actual byte
   saving, the client's raw frame layer needs RFC 7692 support added on *both* platforms — this is
   materially more work than the audit item suggested, and the win it buys (see §3) is smaller than
   intuition suggests once you account for `no_context_takeover` and how much of our payload is
   already-encrypted, already-hex, high-entropy bytes.

Given that, the NIP-11 honesty half of the finding (§5) is the higher-value, much cheaper piece to
ship: it is a same-file, no-protocol-risk change with a direct payoff over Tor (a client that knows
the real caps ahead of time never burns a round trip discovering them by failing).

---

## 1. Does our pinned khatru support permessage-deflate? Which WebSocket lib does it actually use?

Pinned versions (`relay/go.mod:11-13`):
```
github.com/fiatjaf/khatru v0.19.1
github.com/gorilla/websocket v1.5.3      // direct dep, but NOT what khatru serves with — see below
...
github.com/fasthttp/websocket v1.5.12    // indirect — this is what khatru actually uses
```

`gorilla/websocket` is a **direct** dependency of the relay module, but grepping for it inside
`relay/` shows it is only imported by our own integration tests as a *test client* dialing the relay
(`relay/internal/relayapp/relay_multiuser_test.go`, `deletion_count_test.go`, `mediasize_probe_test.go`,
`relay_integration_test.go`) — never by the server path. The server's actual transport is:

```go
// C:\Users\husam\go\pkg\mod\github.com\fiatjaf\khatru@v0.19.1\websocket.go:8
import "github.com/fasthttp/websocket"
```
```go
// C:\Users\husam\go\pkg\mod\github.com\fiatjaf\khatru@v0.19.1\handlers.go:63
conn, err := rl.upgrader.Upgrade(w, r, nil)
```

`github.com/fasthttp/websocket` (despite the name) is a gorilla/websocket-compatible fork that can
run either over `net/http` (what khatru uses — `HandleWebsocket` is a plain `http.HandlerFunc`, not
a `fasthttp.RequestHandler`) or over raw `fasthttp`. khatru uses the `net/http`-flavored `Upgrader`,
constructed once in `NewRelay()`:

```go
// khatru@v0.19.1/relay.go:31-35
upgrader: websocket.Upgrader{
    ReadBufferSize:  1024,
    WriteBufferSize: 1024,
    CheckOrigin:     func(r *http.Request) bool { return true },
},
```
```go
// khatru@v0.19.1/relay.go:95 — the field is UNEXPORTED, no getter/setter anywhere in the package
upgrader websocket.Upgrader
```
Confirmed by grep: `Upgrader`/`EnableCompression` appear in khatru's source **only** at these two
lines (relay.go:31, relay.go:95) — no other file in the module references either. There is no
`WithUpgrader`, no `SetCompression`, no config struct passed to `NewRelay()`.

`fasthttp/websocket@v1.5.12` itself fully implements permessage-deflate (RFC 7692) on the server
side:
```go
// C:\Users\husam\go\pkg\mod\github.com\fasthttp\websocket@v1.5.12\server.go:71-76
// EnableCompression specify if the server should attempt to negotiate per
// message compression (RFC 7692). Setting this value to true does not
// guarantee that compression will be supported. Currently only "no context
// takeover" modes are supported.
EnableCompression bool
```
and the negotiation/handshake code exists and works (`server.go:163-173`, `216-219`, `236-237`) — it
is simply never reached because khatru's hardcoded `Upgrader{}` literal never sets the field, so it
defaults to `false`, and nothing in our `relay/` package can reach the private struct to flip it.

**Checked upstream master too** (via `raw.githubusercontent.com/fiatjaf/khatru/master/relay.go`,
2026-07-27): identical situation — `upgrader` is still private, `EnableCompression` still unset, no
commit in khatru's history ever mentions compression/deflate/gzip. **Upgrading khatru would not
close this gap**; only vendoring a patched copy would.

### The concrete patch, if we decide to take it

There is no supported extension point, so the only way to flip this bit is to fork khatru into the
module tree with a one-line change and a `replace` directive:

```
// go.mod
replace github.com/fiatjaf/khatru => ./vendor-khatru   # or a maintained fork
```
```go
// vendor-khatru/relay.go:31-35 (patched)
upgrader: websocket.Upgrader{
    ReadBufferSize:  1024,
    WriteBufferSize: 1024,
    CheckOrigin:     func(r *http.Request) bool { return true },
    EnableCompression: true,
},
```
Note there is also no way to raise the compression level above the library default — `newConn` hardcodes
`compressionLevel: defaultCompressionLevel` (`fasthttp/websocket@v1.5.12/conn.go:317`, and
`defaultCompressionLevel = 1` in `compression.go:19`, i.e. `flate.BestSpeed`) and khatru's
`WebSocket` wrapper (`khatru@v0.19.1/websocket.go:12-46`) never exposes `conn.SetCompressionLevel`
— so even a patched khatru gets level-1 (fastest/weakest) compression, not something tunable per
event size. For our small-message shape (see §3) this is close to a non-issue: level 1 vs level 6
on a <1 KB no-context-takeover deflate stream differs by single-digit percent, so it isn't worth
extending the patch to plumb a level through.

**This finding alone (server CAN support it, but only via a vendor patch, and even then only at
compression level 1 with no cross-message context) is why the "verify khatru/fasthttp support" half
of the audit item resolves to: technically yes, operationally no — not without forking a dependency
we don't otherwise need to touch.**

---

## 2. Is it ON or OFF today? Exact config change?

**OFF**, and not configurable — there is no flag in `relay/internal/config/config.go` for it (grepped
for `compress|deflate|Compression` across `relay/` — zero hits outside this investigation). It is a
compile-time default inside a third-party module we do not vendor.

There is no "exact config change" available at the config.json layer; the only lever is the vendor
patch in §1. If that patch lands, the config change is simply: nothing to add to `config.json` — the
patched `EnableCompression: true` applies to every connection unconditionally (matching how khatru
itself offers no per-connection toggle either).

---

## 3. Realistic win for OUR traffic shape

Two structural facts push the realistic number well below "gzip usually saves 60-80% on JSON":

**(a) `fasthttp/websocket` only supports `server_no_context_takeover` / `client_no_context_takeover`**
(`server.go:73-74`, hardcoded into the handshake response at `server.go:237`, no negotiation path to
anything else exists in this library version). That means **the DEFLATE dictionary resets on every
single WebSocket message** — there is no sliding window carried across messages the way plain HTTP
gzip or a compressed file would use it. A relay connection over Tor is a long stream of many *small*,
*structurally similar but not identical* JSON frames (`["EVENT","<subid>",{...}]`, `["REQ","<subid>",{...}]`,
`["OK", id, true, ""]`). Cross-message repetition — the biggest theoretical win for a chatty
protocol like this — is **not capturable** with this library. Only repetition *within* a single frame
compresses.

**(b) What's actually inside a frame, byte for byte:**

Every Nostr event carries three fixed hex fields that are large relative to typical event size and
are — despite being "random" — genuinely compressible by a deflate/Huffman coder, because hex text
uses only 16 symbols (4 bits of real information per byte-sized character):
- `id`: 64 hex chars (32 bytes)
- `pubkey`: 64 hex chars (32 bytes)
- `sig`: 128 hex chars (64 bytes)

That's 256 bytes of hex text per event that Huffman-codes down toward ~4 bits/char (~50%) regardless
of content, purely from the restricted alphabet — this is present on **every single event**,
independent of what's in `content`. Same logic applies to any `e`/`p` tag values (also 64-hex) and to
the anti-spam token tags (`stiq_token`/`stiq_sig`/`stiq_spend` — blind-RSA signatures, base64-encoded,
`relay/internal/policy/weight.go:53-63`): base64 has 64 symbols (6 bits/char vs. 8-bit storage), so
those compress a real but smaller ~20-25%, again independent of the fact that the underlying bytes
are cryptographically random.

Then there's the part that genuinely does **not** compress at all: bodies sealed under NIP-44
(`CONTENT_ENCRYPTION_AND_REACH_HANDOFF.md:48`, `['encrypted','nip44']` marker at
`CONTENT_ENCRYPTION_AND_REACH_HANDOFF.md:90`). NIP-44 v2 ciphertext is ChaCha20 + HMAC output,
base64-encoded — high-entropy at the byte level. Same alphabet-restriction argument as the token
tags gives it a ceiling of ~20-25% (from the base64 encoding, NOT from any structure in the
plaintext), never the 60-80% people associate with "compressing JSON."

Putting (a) and (b) together, split as asked:

| Traffic class | What's actually in the frame | Realistic per-frame savings | Why |
|---|---|---|---|
| **REQ filters + control frames** (`["REQ",...]`, `["CLOSE",...]`, `["EOSE",...]`, `["OK",...]`) | Plaintext JSON, repeated key names (`"kinds"`, `"authors"`, `"since"`, `"limit"`, `"#e"`...), hex author/id lists | **30-45%** on frames large enough to matter (a filter with several hex authors/ids) | Real key-repetition + hex-alphabet win, all inside one frame — this is deflate's best case here |
| **Small control frames** (`["EOSE","sub1"]`, `["OK",id,true,""]`) | A handful of bytes | **~0%, possibly negative** | permessage-deflate has a fixed per-message frame overhead (BFINAL/BTYPE bits, Huffman table or stored-block fallback); on a 20-40 byte message the overhead can exceed the saving. `fasthttp/websocket` compresses via `github.com/klauspost/compress/flate` (`compression.go:13`, already an indirect dep at `relay/go.mod:37`), whose writer has stored-block/near-incompressible-data handling that keeps this from being a net loss, but it isn't a win either |
| **Blind/encrypted EVENT payloads** (the bulk of steady-state feed/publish traffic) | 256 bytes fixed hex (id/pubkey/sig) + ~150-400 bytes base64 ciphertext content + base64 token tags | **~15-20%** blended | Almost entirely the alphabet-restriction effect on hex+base64, essentially nothing from the encrypted plaintext itself |
| **Large events near the cap** (inline media / long posts, up to `MaxEventBytes`, 64 KiB default, `config.go:40`) | Same shape, just longer ciphertext | **~15-20%**, same reasoning — ciphertext length doesn't change its compressibility | Encryption output is uniform regardless of size |

**Bottom line: expect roughly 15-25% off the median event frame, and 30-45% off REQ/filter traffic,
NOT the 60-80%+ that "compress the JSON" intuition suggests.** The reason is almost entirely the
`no_context_takeover` constraint plus the fact that our two biggest per-event byte contributors — the
hex signature triplet and the encrypted content — are both already at or near their information-
theoretic floor; deflate can only recover the alphabet-encoding tax on them, not their entropy. This
is still a genuine win worth taking over Tor (every byte crosses a circuit), but it is a "trim the fat
around the edges" win, not a "halve our egress" win. **Framing this as a big bandwidth unlock would
be overselling it — the honest framing is a consistent, real, single-digit-to-quarter reduction on
already-small messages, whose main value over Tor is fewer TCP segments / cells for the larger
frames (inline media, batched history replies) rather than latency on the small chatty ones.**

Do not manufacture a bigger number than this: content bodies are sealed ciphertext, and ciphertext
is (correctly, by design) indistinguishable from random bytes.

---

## 4. CRIME/BREACH-style concern

**CRIME/BREACH exploit a compression oracle where attacker-controlled plaintext is compressed
*together with* a secret in the same compressed stream**, and the attacker can observe the
resulting *compressed length* across many attempts to infer the secret byte-by-byte (the "secret
byte matches attacker's guess ⇒ better compression ⇒ shorter output" side channel).

For our shape, walk the two attack preconditions:

1. **Attacker-influenced plaintext alongside a secret, in the same compression context.**
   `no_context_takeover` means every WebSocket *message* gets its own fresh deflate stream — so the
   only way this applies is if a single frame mixes attacker-chosen bytes with a secret. Look at what
   we actually put in one frame: a single Nostr event is `{id, pubkey, sig, kind, created_at, tags,
   content}` — content is either plaintext the *author themselves* wrote (no cross-user secret to
   leak) or NIP-44 ciphertext (already indistinguishable from random; compressing ciphertext next to
   more ciphertext leaks nothing about the key or plaintext, since the compressor cannot find
   structure in either). REQ filters are also single-author-authored (a client's own filter, sent
   over their own connection) — there is no scenario in this protocol where one party's compressed
   frame contains another party's still-secret plaintext next to that same party's attacker-
   controllable input. There is no session-token-in-a-cookie-style construct (no auth cookie
   riding alongside content the way BREACH's classic HTTP case works) — NIP-42 AUTH challenges are
   single-purpose per-connection nonces, sent standalone, not concatenated with anything secret.
2. **The attacker must be able to observe individual compressed *frame* lengths.** Over Tor,
   traffic is cell-padded and multiplexed with everything else on the circuit; measuring individual
   WebSocket frame lengths from outside the circuit is already defeated by Tor's own cell structure
   before compression enters the picture. An attacker who *is* on-path between the client and the
   relay (i.e., runs the relay, or is the relay) already sees the plaintext frames pre-compression
   and needs no oracle at all.

**Conclusion: no CRIME/BREACH-shaped exposure applies to this protocol's message shape.** The
classic vulnerable pattern (attacker-reflectable plaintext + a fixed secret token, compressed
together, observed over many requests by a network attacker) does not exist here: there's no
secret-plus-reflected-input frame, and the transport (Tor) already denies frame-length observation
to anyone who isn't already the relay operator. This is a genuine "checked, doesn't apply" result,
not a hand-wave — worth stating explicitly in any PR description if the vendor patch in §1 is ever
taken, since "did you think about CRIME" is the first question a reviewer will ask.

---

## 5. NIP-11 limits: advertised vs. enforced

Advertisement is built in `relay/internal/relayapp/relay.go:195-221`:
```go
lim := &nip11.RelayLimitationDocument{}
if cfg.MaxEventBytes > 0 {
    lim.MaxContentLength = cfg.MaxEventBytes
}
if cfg.MaxTagsPerEvent > 0 {
    lim.MaxEventTags = cfg.MaxTagsPerEvent
}
relay.Info.Limitation = lim

if cfg.MaxLimit > 0 || cfg.DefaultLimit > 0 {
    if cfg.MaxLimit > 0 { lim.MaxLimit = cfg.MaxLimit }
    if cfg.DefaultLimit > 0 { lim.DefaultLimit = cfg.DefaultLimit }
    ...
    relay.OverwriteFilter = append(relay.OverwriteFilter, func(...) { ... })
}
```

The full `nip11.RelayLimitationDocument` shape (`go-nostr@v0.52.3/nip11/types.go:45-59`) has 13
fields. Field-by-field, what we set vs. what's actually true:

| Field | Advertised? | Actually enforced? | Verdict |
|---|---|---|---|
| `max_content_length` | Yes — `cfg.MaxEventBytes` | Yes, but the enforced quantity is **content + all tag bytes combined**, not just `content` (`policy/weight.go:43-51`, `eventSize` sums `len(event.Content)` plus every tag string's `len(s)+1`). Per NIP-11's own semantics this field means "characters in the `content` field," full stop. | **Wrong semantics, not wrong number.** A client that sizes only its `content` string to this value and *also* attaches many/long tags can still get rejected — the advertised field name promises something narrower than what's actually checked. Either rename the enforcement comment to be explicit that this is really "max total event weight," or add a distinct `stiq-capabilities.limits.max_event_bytes` key (there's already a precedent for a custom block — `relayapp/capabilities.go:43-159`) so a stiq-aware client gets the true number under its true name, while a generic client at least still gets *a* number under `max_content_length` that happens to be a conservative (tighter) bound. |
| `max_event_tags` | Yes — `cfg.MaxTagsPerEvent` | Yes, `policy/weight.go:29-30`, exact match | **Honest.** |
| `max_limit` | Only if `cfg.MaxLimit > 0` | Only if `cfg.MaxLimit > 0` (`relay.go:204-221`, `OverwriteFilter`) | **Consistent, but check the deployed config**: `relay/config.example.json` (the file this repo ships as the template) sets neither `max_limit` nor `default_limit`. `config.Load` itself (`config.go:283-288`) only defaults `MaxEventBytes`/`MaxTagsPerEvent` inline — there is **no fallback default for MaxLimit/DefaultLimit**. If the real production `config.json` mirrors the example (unverified — this investigation did not, and was told not to, ssh to the box), REQ `limit` is **completely unbounded today**, both in enforcement and in advertising. That's a bandwidth risk in its own right (a client — or a hostile scanner — can ask for `"limit":100000000` and the relay will try to honor it), independent of the NIP-11 honesty question. |
| `default_limit` | Same gate as above | Same gate as above | Same caveat as above. |
| `max_message_length` | **Never set** (always 0 → omitted, field has `omitempty`) | **Yes, enforced, and different from `max_content_length`**: `relay.MaxMessageSize = effectiveMaxEventBytes + 64*1024` (`relay.go:182-186`) is the actual WebSocket transport frame ceiling — khatru closes the connection with code 1009 (no OK, no error message — see the comment at `relay.go:164-181` describing exactly this silent-drop failure mode, which is the ORIGINAL bug this ceiling was added to fix) above this size. | **Missing.** This is the single most Tor-relevant gap: `max_message_length` exists specifically so a client can know the hard transport ceiling *before* sending, and we compute that exact number already — it's just never written into the NIP-11 doc. A client near the cap (inline media posts, which is what triggered `relay.go:164-181`'s comment in the first place) currently has no honest way to know it's about to get silently dropped short of trying it and eating a failed round trip over Tor. **One-line fix**, see diff below. |
| `max_subscriptions` | **Never set** | **Not enforced anywhere** — grepped `khatru@v0.19.1/listener.go` (subscription bookkeeping) for any cap: none exists in khatru itself, and nothing in `relay/internal/policy` or `relay/internal/ratelimit` caps distinct subscription IDs per connection either. | **Consistent (both silent), but this is a real hardening gap**, not just an honesty one: a connection can open unbounded concurrent subscriptions today. Out of scope for "honest advertising" (there's genuinely no number to advertise), but worth a follow-up ticket — flagged in `followUps` below, not fixed here. |
| `max_subid_length` | **Never set** | **Not enforced** — same grep, no length check on the subscription id string anywhere in khatru or `relay/`. | Same as above: consistent-but-unenforced, follow-up territory, not a false-advertising bug. |
| `min_pow_difficulty` | **Never set** | **N/A as a general per-event requirement.** `cfg.PoWDifficulty`/`cfg.EnrollPoW` (`config.go:159-166`) gate NIP-13 PoW specifically on kind-1059 gift-wrap mailbox events (enrollment/DM), not on ordinary posts — that's a narrower, kind-scoped rule NIP-11's single relay-wide `min_pow_difficulty` field can't represent accurately anyway. | **Correctly omitted** — advertising a blanket PoW floor here would itself be dishonest, since most kinds need none. No change recommended. |
| `created_at_lower_limit` / `created_at_upper_limit` | **Never set** (both lack `omitempty` on the Go struct, so they serialize as literal `0` in the JSON today) | **Not enforced** — grepped every `RejectEvent` hook (`relay.go:476-484`: signature, weight, membership, organizer, ratelimit, group, commit) — none of them checks `event.CreatedAt` against a bound. | **Actively misleading as shipped**: because these two fields have no `omitempty` tag, the current NIP-11 document emits `"created_at_lower_limit": 0, "created_at_upper_limit": 0` literally — which per the NIP-11 spec reads as "only accepting events timestamped at exactly the Unix epoch," the opposite of the truth (we accept anything, no bound). A spec-following client parsing this literally would conclude the relay is broken. **This is the clearest "advertised value is wrong" finding in this audit** — not absent, actively wrong. Fix: since there's genuinely no enforced bound, omit the fields (add `omitempty`-equivalent handling — the library's struct doesn't tag them `omitempty`, so we'd need to either marshal `Limitation` through our own wrapper type or accept upstream's choice and document the `0`s as "unbounded" in our capabilities block instead). Simplest fix without forking the nip11 package: don't rely on the zero value reading as "unbounded" — most relay implementations in the wild have the same nip11 library quirk, so this may be a lower-priority documentation note rather than a fix, but it should not be left unexamined. |
| `auth_required` | **Never set** (same no-`omitempty` situation — emits literal `false`) | **Conditionally true**: `groupGuard.RequirePrivateGroupReadAuth` (`relay.go:499-501`) can require NIP-42 AUTH for private-group reads when `cfg.PrivateGroupReadAuth` is on. Default is off (dark), so `false` is accurate for a default deployment. | **Honest today** (because the feature it would flag is itself dark by default) — but if `private_group_read_auth` is ever flipped on for a deployment, `auth_required` will still say `false` relay-wide even though AUTH becomes mandatory for a subset of reads. NIP-11's `auth_required` is a blunt whole-relay boolean and doesn't have a "sometimes" state, so this is a known modeling limitation rather than a bug to fix here — flagging for awareness if/when that flag ever flips. |
| `payment_required` | **Never set** → emits `false` | No payment gate anywhere in the codebase | **Honest.** |
| `restricted_writes` | **Never set** → emits `false` | **False advertising in the other direction.** This relay's entire model is a membership-gated write path (`policy.NewMembership`, `relay.go:325`) plus an organizer allow-list (`policy.NewConfigHolder`, `relay.go:390`) — writes are about as restricted as a Nostr relay gets. `restricted_writes` exists in the spec for exactly this case ("this relay limits who can publish, beyond what NIP-42 AUTH alone conveys"). Leaving it `false` tells a generic Nostr client "anyone can write here," which is untrue and could cause a well-behaved discovery client to treat this as an open public relay. | **Should be `true`. One-line fix**, see diff below. |

### The concrete diff

```go
// relay/internal/relayapp/relay.go, inside New(), right after the existing Limitation block
// (currently ends at line 202: `relay.Info.Limitation = lim`)

lim := &nip11.RelayLimitationDocument{
    // NEW: this relay is membership-gated end to end (policy.Membership + organizer allow-list) —
    // advertise it truthfully instead of leaving the zero value, which reads as "open to anyone."
    RestrictedWrites: true,
}
if cfg.MaxEventBytes > 0 {
    lim.MaxContentLength = cfg.MaxEventBytes
}
if cfg.MaxTagsPerEvent > 0 {
    lim.MaxEventTags = cfg.MaxTagsPerEvent
}
// NEW: advertise the REAL transport ceiling khatru enforces (see the MaxMessageSize comment a few
// lines above — this is the exact number a frame gets silently dropped above, no OK, no error).
// Compute it the same way relay.MaxMessageSize itself is computed, so the two numbers can never
// drift apart.
lim.MaxMessageLength = effectiveMaxEventBytes + 64*1024
relay.Info.Limitation = lim
```

(`effectiveMaxEventBytes` is already in scope two lines above this block at `relay.go:182-186` —
this diff intentionally reuses it rather than recomputing, so `MaxMessageSize` and the newly
advertised `MaxMessageLength` are structurally guaranteed to match, closing exactly the kind of
drift that caused the original silent-drop bug this file already documents.)

And in `config.example.json` / the real deployed config, set explicit values instead of leaving
`max_limit`/`default_limit` unbounded:
```json
{
  "max_limit": 500,
  "default_limit": 100
}
```
(Numbers are a starting suggestion, not a measured optimum — pick something the client's actual
feed/history page sizes already assume, so this becomes documentation of existing behavior rather
than a new restriction. Whatever is chosen, it will now be simultaneously true in the NIP-11 doc
and in `OverwriteFilter`'s clamp, which is the whole point.)

No change is proposed for `created_at_lower_limit`/`created_at_upper_limit` or `min_pow_difficulty`
beyond documenting them here — see the table above for why each is either N/A or a pre-existing
library quirk rather than something our code got wrong.

---

## Deploy checklist (if any of this is taken to production)

This section describes what deploying would look like — **it is not something this investigation
did or was authorized to do.**

- [ ] §5 NIP-11 diff (`RestrictedWrites: true` + `MaxMessageLength`) — no protocol risk, no client
      change required, safe to ship alone.
- [ ] `max_limit`/`default_limit` config values — verify against what the shipped client's feed/
      history pagination actually requests before picking numbers, so existing behavior doesn't
      start getting silently clamped.
- [ ] §1 khatru vendor patch (`EnableCompression: true`) — **inert until the client also speaks
      permessage-deflate** (see the headline section). Safe to land in isolation (nothing observes a
      difference), but shipping it alone produces zero measurable benefit and would misleadingly
      close out this audit item. Do not check this box as "done" without also shipping client-side
      RFC 7692 support on both `StiqSocketModule.kt` and `StiqSocket.swift`.
- [ ] Client-side permessage-deflate (both platforms) — NOT designed or estimated here; this was
      out of scope for a read-only relay-bandwidth pass. Needs its own investigation: RSV1 bit
      handling in the frame reader, `Deflater`/`Inflater` wired with `NO_WRAP` + the RFC 7692
      sync-flush trim/append convention, parsing `Sec-WebSocket-Extensions` from the handshake
      response, and matching Android/iOS behavior exactly (§1's no-context-takeover constraint
      applies to both).
- [ ] **Operational trap already on record and directly relevant here**: any relay binary swap
      (which a khatru vendor patch requires — it changes the relay binary) must be followed by
      `systemctl restart stiq-organizer` — the organizer's WebSocket client to the relay sticks in
      `CLOSING` across a relay-side restart otherwise (per `deploy/README.md:67`,
      `deploy/stiq-up.sh:1485`, and the operational lesson already recorded in this repo's
      deployment memory). A relay-only restart without the organizer restart will look like the
      relay came back fine while the organizer silently stops seeing config/roster updates.
- [ ] Whichever pieces ship, re-run `relay/internal/relayapp/*_test.go` narrow globs (not the full
      suite — see this worktree's shared trap) covering `relay_integration_test.go` and
      `mediasize_probe_test.go`, since both directly exercise the `MaxMessageSize`/transport-ceiling
      path this document's NIP-11 diff reads from.

---

## What I did not do (explicitly out of scope / unverified)

- Did not ssh to the production box or read the real deployed `config.json` — the `max_limit`/
  `default_limit` "currently unbounded in prod" claim is inferred from `config.example.json` +
  `config.Load` having no fallback default for those two fields, not confirmed against the
  live file. Flagged as inferred, not measured, throughout §5.
- Did not measure actual compressed-byte counts on real traffic (no device/production access was
  in scope for this pass) — §3's percentages are derived analytically from alphabet-entropy math
  (hex = 4 bits/char, base64 = 6 bits/char, both stored as 8-bit bytes) and from
  `no_context_takeover`'s well-documented effect of resetting the deflate window every message, not
  from a packet capture. They are order-of-magnitude estimates, not a benchmark result.
- Did not design or estimate cost for the client-side RFC 7692 implementation that would actually
  be needed to realize any of §3's numbers — that is new client work, not part of this relay-focused
  investigation, and belongs in its own plan if it's ever pursued.
- Did not check whether `nak` (also vendored at `github.com/fiatjaf/nak@v0.20.0` in the module
  cache) or any other tool in this repo's dependency tree offers a maintained khatru fork with
  compression already wired up — worth a quick look before hand-rolling the vendor patch in §1 if
  this is ever actually pursued.
