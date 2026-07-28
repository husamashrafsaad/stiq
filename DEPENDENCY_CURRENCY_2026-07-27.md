# Dependency currency — three Tier-2 findings from `BEST_PRACTICES_GAP_AUDIT_2026-07-27.md` (2026-07-27)

Investigates the three Tier-2 dependency-currency findings from `BEST_PRACTICES_GAP_AUDIT_2026-07-27.md`.
Scope: `client/package.json` + three report-only investigations. No `npm install`/`npm ci`
was run anywhere — `node_modules` was only *read* (plus a scratch `npm pack`/`npm view`, both read-only
registry calls, done in a temp dir that was deleted afterward and never touched this checkout's tree).

**2026-07-27 correction (post-review):** finding #1 below originally shipped an `overrides` block in
`client/package.json` and marked itself DONE. An adversarial review caught that this breaks the very
next `npm ci` — npm (confirmed 11.13.0 here, well past the 8.6 threshold where this was introduced)
hard-fails `npm ci` when `package.json` and `package-lock.json` are not structurally in sync, and
`package-lock.json`'s root `packages[""]` entry has no `overrides` key (grepped directly: zero matches
for `"overrides"` anywhere in the lockfile). `client/CLAUDE.md` itself says to **prefer `npm ci`** over
a bare `npm install` — so the very command this repo tells people to run would have been the one that
broke, for every agent/CI job touching this checkout, until someone happened to run the riskier
`npm install` first (the same command that can hoist `@noble/hashes` v2 over the pinned v1.8.0 root if
`npm run verify-deps` isn't re-run right after — the exact trap this override was trying to guard
against in the first place). This track is only permitted to touch `client/package.json` and this
report, never `client/package-lock.json`, and running `npm install`/`npm ci` to regenerate the lock is
out of scope here too — so the only fix available in this pass is to **revert the override** and
re-file it as DO-LATER, paired with a real install. Verdict for #1 below is corrected accordingly.

---

## 1. `@noble/hashes` v1/v2 dual-pin — reverted to DO-LATER (was wrongly marked DONE)

**Verdict: DO-LATER, not DONE.** An `overrides` block encoding today's already-correct resolution as
an npm guarantee was added to `client/package.json` in this pass, then **reverted** after review
because it desyncs `package.json` from `package-lock.json` and breaks `npm ci` (see the correction
note above) — and this track has no path to regenerate the lockfile to match (no `package-lock.json`
edits, no `npm install`/`npm ci` permitted here). `client/package.json` currently contains no
`overrides` key, same as before this pass touched it.

### What's actually resolved today (read off disk, not assumed)

```
node_modules/@noble/hashes/package.json                                  → 1.8.0   (top level)
node_modules/@noble/curves/node_modules/@noble/hashes/package.json       → 2.0.1
node_modules/@scure/bip32/node_modules/@noble/hashes/package.json        → 2.0.1
node_modules/@scure/bip39/node_modules/@noble/hashes/package.json        → 2.0.1
node_modules/nostr-tools/node_modules/@noble/hashes/package.json         → 2.0.1
```

This matches `client/CLAUDE.md`'s description exactly: v1.8.0 at the top (where
`onboarding/webcryptoShim.ts`'s `@noble/hashes/sha1|sha256|sha512` sub-path imports resolve), v2.0.1
nested under every transitive consumer that needs the relocated `/sha2`, `/legacy` paths
(`@noble/curves`, `@scure/bip32`, `@scure/bip39`, `nostr-tools`). `package-lock.json` agrees
(grepped `"@noble/hashes"` — one `^1.8.0` at the root manifest, four `"2.0.1"` pins under those four
packages' `dependencies` blocks).

Everything else those four packages depend on (`@noble/curves@2.0.1`, `@scure/bip32@2.0.1`,
`@scure/bip39@2.0.1`, `@scure/base@2.0.0`, `@noble/ciphers@2.1.1`) is satisfied by a single shared
top-level copy already — `@noble/hashes` is the *only* package in this graph that needs two
simultaneous major versions, because it's the only one where our own direct dependency (`^1.8.0`)
and the transitive requirement (`2.0.1` exact) are incompatible ranges.

### The edit that was tried, and why it's reverted

```json
"overrides": {
  "@noble/hashes": "^1.8.0",
  "@noble/curves": { "@noble/hashes": "^2.0.1" },
  "@scure/bip32": { "@noble/hashes": "^2.0.1" },
  "@scure/bip39": { "@noble/hashes": "^2.0.1" },
  "nostr-tools": { "@noble/hashes": "^2.0.1" }
}
```

npm's per-dependency-path override syntax reads as: "root project's own `@noble/hashes` (and anyone
else's, by default) → `^1.8.0`; but when `@noble/curves`/`@scure/bip32`/`@scure/bip39`/`nostr-tools`
specifically ask for `@noble/hashes`, give them `^2.0.1` instead." That is precisely the tree that
exists on disk right now, and the syntax itself is correct per npm's documented nested-override
semantics (a nested object without a `.` key overrides only that child dependency edge, not the
parent's own version) — **but syntactic correctness isn't the problem.** `overrides` is part of
`package.json`'s contribution to npm's dependency resolution, and `package-lock.json` records that
resolution as a single unit; adding an `overrides` key to one without regenerating the other leaves
them out of sync. `npm ci` refuses to proceed when they're out of sync (confirmed: grepped
`package-lock.json` for `"overrides"` — zero matches anywhere, including the root `packages[""]`
entry), and `client/CLAUDE.md` explicitly says to **prefer `npm ci`** in this repo. So this change, as
originally written, would have hard-failed the *next* `npm ci` anyone ran against this checkout — a
regression strictly worse than the accident-plus-postinstall-warning status quo it was meant to
harden. **This is why the override has been reverted out of `client/package.json`** in this pass:
this track cannot touch `package-lock.json` or run `npm install`/`npm ci` to bring the two files back
into sync, so there is no way to land the override safely from here.

**Conservative on purpose (design intent preserved for whoever revisits this):** the override was
deliberately scoped to encode today's already-correct resolution, not to move any version or touch
`webcryptoShim.ts` / drop the dual tree (the audit's "longer-term" suggestion) — that's a real code
change to the sub-path imports (`/sha256` → `/sha2`, `/sha1` → `/legacy`) owned by whoever touches
onboarding, out of scope for a dependency-currency pass that must not risk silently breaking blind-RSA
enrollment. `npm run verify-deps` / `postinstall` are untouched and remain the live guard in the
meantime — they still catch drift after the fact, just as they did before this pass started.

**Correct way to land this (for whoever has install access on this checkout):**
1. Add the `overrides` block above to `client/package.json`.
2. Run `npm install` (not `npm ci` — there's nothing to reproduce yet) so npm re-resolves and rewrites
   `package-lock.json` to include the override.
3. Run `npm run verify-deps` immediately after — it must still print the "✓ … resolves the blind-RSA
   sub-paths" success line, confirming the override didn't itself cause a hoist rather than prevent
   one.
4. Confirm `npm ci` then succeeds from the freshly-committed lockfile (the actual regression test for
   the bug this correction fixes) before merging both files together in the same commit — the
   `package.json` and `package-lock.json` changes must land atomically, never as two separate commits,
   or every commit in between reintroduces this exact `npm ci` break for anyone who checks out at that
   point.

**Not run in this pass:** `npm install`/`npm ci` (forbidden in this worktree by task scope —
`node_modules` is a junction shared by ~15 other agents, and this track is additionally restricted to
touching only `client/package.json` and this report). Verified instead by: reading the installed tree
directly (above — unchanged, since nothing was installed), and `npx tsc --noEmit` from `client/`
against the *current, unchanged* `node_modules` — clean, exit 0. That confirms the JSON edit (now
reverted) didn't perturb anything TypeScript resolves right now, which was always a weaker claim than
"the override is safe to ship" — the npm-ci-sync failure mode above is exactly the gap between those
two claims, and it's why this section's original DONE verdict was wrong.

---

## 2. SQLCipher currency (`@op-engineering/op-sqlite`) — DO-LATER, medium risk

**Verdict: DO-LATER**, not DO-NOW. The specific bug the audit flagged does not apply to how this
client currently uses the database, but the vendored SQLCipher is old enough that "we happen not to
hit this one" is not a permanent property, and the only fix path is a native-module major-version
bump, not a config change.

### What's actually vendored (read off disk)

`node_modules/@op-engineering/op-sqlite/cpp/sqlcipher/sqlite3.c` is a full amalgamation, not a
fetched-at-build-time source. Its embedded version markers:

```c
#define CIPHER_VERSION_NUMBER 4.6.1        // sqlite3.c:107096
#define CIPHER_VERSION_BUILD community
#define SQLITE_VERSION "3.46.1"            // sqlite3.h:149 (SQLCipher's own SQLite baseline)
```

So: **SQLCipher 4.6.1** (community edition), on **SQLite 3.46.1**. `package.json` pins
`@op-engineering/op-sqlite@^11.2.7`; the tree currently has `11.4.9` installed
(`node_modules/@op-engineering/op-sqlite/package.json`). Via `npm view @op-engineering/op-sqlite
versions` (read-only registry query, no install): `11.4.9` is the *highest* `11.x` release that
exists — i.e. we are already at the ceiling of our current semver range, and that ceiling still
vendors SQLCipher 4.6.1. Getting a newer SQLCipher means crossing a major version of op-sqlite
(current npm `latest` is `17.1.3`, published today; `12.0.0` shipped 2025-04-10, one week after our
`11.4.9`). That's a native-module major bump — new Android/iOS build config, likely API surface
changes, a real upgrade project — not something to fold into a dependency-currency pass.

### What the 4.14.0 fix actually is (confirmed via SQLite's own release notes, not just the
Zetetic announcement)

- SQLCipher 4.14.0 (2026-03-17) rebased onto SQLite 3.51.3, which fixes the "WAL-reset bug": a data
  race, present in every SQLite version from 3.7.0 (2010) through 3.51.2, that can corrupt a database
  file. [SQLite 3.51.3 release notes](https://sqlite.org/releaselog/3_51_3.html) state the precise
  trigger condition: **the database must be in WAL mode, with two or more connections open on the
  same file from separate threads or processes, both attempting to write or checkpoint at the same
  instant.** It is a narrow timing race, not a routine-usage bug.

### Does our usage pattern hit it? — checked, not assumed

Grepped `client/src` for `journal_mode`/`WAL` (case-insensitive): **zero matches.** Grepped
op-sqlite's own bridge C++ (`node_modules/@op-engineering/op-sqlite/cpp/bridge.cpp`) for the same:
**zero matches** — op-sqlite does not force WAL mode on open either. SQLite/SQLCipher's out-of-the-box
default is rollback-journal (`DELETE`) mode, and nothing in this app's dependency chain overrides
that default. (The one WAL-adjacent string that does exist,
`-DSQLITE_DEFAULT_WAL_SYNCHRONOUS=1` in `op-sqlite.podspec`, only takes effect *if* WAL mode is ever
turned on — it's an iOS compile flag we don't even ship, since this client is Android-only per
`client/CLAUDE.md`.)

`client/src/nostr/sqliteFactory.ts` opens one connection per `(cid, slotId)` via `op.open({name:
dbFileFor(cid, slotId), ...})` — a factory pattern, one DB file per community-silo, not an
obviously-multi-writer-per-file design. I did not exhaustively audit every call site for a case where
the same file gets opened twice concurrently (background sync task vs. foreground, say) — that would
need sign-off from whoever owns `sqliteFactory.ts`/`sqliteStore.ts` under the file-ownership split for
this track, and is the one assumption in this write-up that's worth someone re-checking before fully
discharging the risk.

### Risk rating: **Medium, not Critical, as of today**

- The specific fixed bug requires WAL mode; we don't use WAL mode anywhere in this codebase or in
  op-sqlite's own defaults. **We are very unlikely to be exposed to this exact corruption path right
  now.**
- But: (a) that's a property of *today's* code, and any future change that turns on WAL mode (a
  common, reasonable perf optimization — WAL is usually *faster* for concurrent readers, and could
  plausibly get proposed by whoever's doing the perf track this session is part of) would land
  directly on this exact, already-known bug in our vendored SQLCipher unless the upgrade happens
  first; (b) SQLCipher 4.6.1 → 4.14.0 spans 8 releases over roughly 18 months of a security-focused
  crypto library, and I did not audit every intervening changelog entry for corruption/crypto fixes
  beyond the one the audit named — there is real accumulated exposure here I haven't ruled out, I've
  only ruled out the one specific named bug.
- This is the database holding every user's messages and keys. "Probably fine today" is not the same
  bar as "confirmed fine," so this stays DO-LATER (tracked, not urgent) rather than DON'T (dismissed).

### Upgrade path (for whoever picks this up)

1. Confirm which op-sqlite major version first vendors SQLCipher ≥4.14.0 (needs a source read per
   candidate version — vendored, not fetched, so `CIPHER_VERSION_NUMBER` must be checked directly in
   each candidate's tarball the same way this report did for 11.4.9).
2. Treat it as a native-module major bump: new `npm install` (by someone who can run it), rebuild
   Android native bindings, re-run `npm run verify-deps` (unrelated to this but a good canary that the
   install didn't also perturb the noble-hashes tree), full migration/read-write smoke test against a
   real encrypted DB before shipping to the fleet.
3. Before then, if anyone ever proposes turning on `PRAGMA journal_mode=WAL` for this app (for read
   concurrency), that specific change must block on this upgrade first — flagging this explicitly
   since perf work is exactly the kind of change likely to reach for WAL mode.

---

## 3. `nostr-tools` 2.10 → 2.24 — DO-NOW is safe; low-value in isolation

**Verdict:** The bump itself is **safe to do** (no breaking change hits any API surface this client
actually calls), but it isn't worth a dedicated change on its own — bundle it into the next round that
already touches `client/package.json`, rather than opening a solo PR for it. **DO-NOW-ish / DO-LATER**
in practice: no blocker, no urgency.

### Correcting the audit's premise first

The audit asks to diff `pool.ts`/`abstract-relay.ts`/`nip44.ts`. I did — but grepping every
`from 'nostr-tools...'` import across `client/src` (100+ call sites) shows **this client never imports
`nostr-tools/pool`, `nostr-tools/abstract-relay`, or `nostr-tools/abstract-pool`, and never references
`SimplePool`/`AbstractRelay`/`relayInit` anywhere.** Relay transport is `client/src/nostr/RelayClient.ts`
— a hand-rolled WebSocket client (owned by another track this session), not nostr-tools' pool
machinery. The only nostr-tools sub-paths this client imports are: `nostr-tools/pure` (finalizeEvent,
verifyEvent, generateSecretKey, getPublicKey, validateEvent, getEventHash), `nostr-tools/nip19`,
`nostr-tools/nip44` (`v2` namespace — DM/blind-content encryption), `nostr-tools/nip17` (wrapEvent),
`nostr-tools/nip59` (createRumor, createSeal).

So the ~3,000 lines of diff in `pool.js`/`abstract-pool.js`/`abstract-relay.js` (2.10.0 → 2.24.1) —
which is a genuine near-rewrite: added ping/pong keepalive, auto-reconnect with backoff, idle-timeout
auto-close, a new `SendingOnClosedConnection` error class, `countWithHLL`, a changed `connect(opts)`
signature — is **completely irrelevant to us**, because we don't call any of it. I diffed it anyway to
confirm that, not to skip it. (Method used: `npm pack nostr-tools@2.10.0` / `@2.24.1` into a scratch
temp dir — read-only registry tarball fetch, no install, no lockfile touch, dir deleted after use —
then `diff -u` the shipped `lib/esm/*.js`, since nostr-tools ships compiled JS only, no `.ts` source,
so npm's own tarball is the most accurate diff target, more accurate than a GitHub tag diff would be
since GitHub's tag list stops at `v2.23.12` — 2.24.0/2.24.1 exist on npm without a corresponding git
tag yet.)

### `nip44.ts` — the one that matters, scrutinized

This is a **real wire-format extension**, not just an API-typing change:

- **Old (2.10.0):** length-prefixed padding uses a fixed 16-bit big-endian prefix. Max plaintext
  65,535 bytes; payload length bounds enforced (`plen` 132–87,472 chars, `dlen` 99–65,603 bytes).
- **New (2.24.1):** supports plaintexts up to 4,294,967,295 bytes (4 GiB) via a sentinel: if the first
  two bytes of the padded buffer are `0x0000`, the *next* four bytes are a 32-bit length instead. For
  any plaintext **under 65,536 bytes, the wire format is byte-for-byte identical** to the old format
  (same `writeU16BE` path, same padding formula) — so this is backward-compatible for every message
  our fleet has ever actually sent, as long as no message crosses 64 KB. The new code also *removes*
  the upper-bound checks on `plen`/`dlen` in `decrypt()` (they'd otherwise reject the new, longer
  extended-format payloads) — meaning a client on 2.24.x decrypting a normal-size message behaves
  identically to 2.10.x; only messages ≥64 KB are new territory.
- **Compatibility risk, not a bug:** if we bump and something on our side ever *produces* a >64 KB
  nip44 payload, an unbumped peer (older client still on 2.10.x-family, or the relay/organizer side if
  it has its own nostr-tools pin) cannot decrypt it — the old `unpad()` reads a plain `getUint16(0)`
  with no sentinel awareness. This is exactly the "wire-compatibility break with the deployed fleet"
  the task called out as the risk to check for. I checked whether our max content sizes can plausibly
  exceed 64 KB: `client/src/nostr/capabilities.ts`'s test fixtures show `max_content_length` values up
  to `524288` (512 KB) as a *relay-configurable* ceiling — i.e. the wire protocol already
  contemplates content bigger than 64 KB via the capabilities handshake, even though I didn't verify
  what any specific deployed relay is currently configured to. If content that large ever gets
  nip44-sealed (per the token-pathway `content_encryption` design — body sealed under rotating
  `K_E`), it would need every consumer of that ciphertext (client fleet + relay/organizer, if they
  also decrypt) on ≥2.24.x nostr-tools (or an equivalent nip44 implementation) before flipping the
  switch. **Recommendation: don't couple this bump to any change that starts producing >64 KB nip44
  payloads without confirming fleet-wide nip44 library currency first** — that's a rollout-ordering
  question, not a reason to avoid the bump itself.
- A secondary, functionally-inert change: `getConversationKey`'s HKDF `info` parameter changes from
  passing the literal string `"nip44-v2"` to `utf8Encoder.encode("nip44-v2")` (a `Uint8Array`), and
  `secp256k1.getSharedSecret` changes from taking a hex string directly to an explicit
  `hexToBytes(...)`. Both are API-strictness changes forced by `@noble/hashes` v2 / `@noble/curves` v2
  no longer accepting implicit string→bytes coercion — the actual bytes fed into HKDF/ECDH are
  identical (UTF-8 of an ASCII string is its own byte values), so **the derived conversation key is
  bit-for-bit unchanged**. Confirmed by reading the diff line-by-line, not inferred from the changelog.
- One more latent-bug fix worth noting: `unpad()`'s old `DataView` construction,
  `new DataView(padded.buffer).getUint16(0)`, ignores `padded.byteOffset` — if `padded` were ever a
  view into a larger buffer at a nonzero offset, this reads the wrong bytes. The new version passes
  `padded.byteOffset`/`padded.byteLength` explicitly. I didn't find a path in our code where this
  would currently be hit (the buffer handed to `unpad` comes straight out of chacha20 decryption, at
  offset 0), but it's a correctness fix nostr-tools itself needed, independent of us.

### `pure.ts`, `nip19.ts`, `nip17.ts`, `nip59.ts` — the ones we actually call

- **`pure.ts`:** same external function names/signatures (`finalizeEvent`, `verifyEvent`,
  `getPublicKey`, `generateSecretKey`, `getEventHash`). Internal-only changes: `schnorr.sign`/`.verify`
  now take `Uint8Array` instead of hex strings (same `@noble/curves` v2 strictness pattern), and
  `validateEvent`'s tag-shape check tightens from `typeof tag[j] === "object"` (only rejected object
  values — a number in a tag would have silently passed) to `typeof tag[j] !== "string"` (correctly
  requires every tag element to be a string, per NIP-01). This is a **stricter, more spec-correct**
  validator. Worth a quick check by whoever owns event construction that nothing in this codebase ever
  builds a tag array containing a non-string element (e.g. a raw number) expecting the old, looser
  validator to accept it — I did not do that audit here (out of file-ownership scope for most of the
  candidates: `channels.ts`, `feed/tags.ts`, etc.), but flag it since it's the one behavior change in
  this whole diff that could turn a previously-valid-looking event into a rejected one.
- **`nip19.ts`:** identical `decode()` signature/behavior for `npub`/`nsec`/`note`/`nprofile`/`nevent`/
  `naddr`; adds one new export, `decodeNostrURI()` (strips a `nostr:` prefix then decodes, returns
  `{type: "invalid", data: null}` instead of throwing on garbage) — purely additive. Also hardens
  TLV parsing to throw on a truncated buffer (`rest.length < 2`) instead of reading out-of-bounds —
  another defensive fix, not a behavior our code depends on today. No renames.
- **`nip17.ts` / `nip59.ts`:** no renamed exports (`wrapEvent`, `createRumor`, `createSeal` unchanged);
  their diffs are the same `pure`/`nip44` boilerplate duplicated inline, so the same notes above apply
  (DM gift-wrap payloads inherit the same >64 KB extended-format consideration `nip44.ts` does, since
  DMs are nip44-sealed).

### Net read

No renamed or removed API this client touches. The one real behavior change with fleet-compatibility
stakes is nip44's >64 KB extended format, and it's opt-in by payload size — anything we send today
(well under 64 KB, per current `max_content_length` fixtures I saw) round-trips byte-identically. The
stricter `validateEvent` tag check is the one thing worth a human glance before merging, not because
it's likely to break anything, but because it's cheap to check and silent event-rejection is an
annoying failure mode to debug after the fact.

**Given all that:** bump nostr-tools next time `client/package.json` is touched for something else;
don't treat it as urgent on its own, and don't let a bump be the trigger for producing >64 KB nip44
payloads without a fleet-currency check first.

---

## Verification run

```
$ cd client && npx tsc --noEmit
TSC_EXIT_CODE=0        # clean, no output
```

No `npm install`/`npm ci` was run at any point. The two read-only registry calls used for research
(`npm view @op-engineering/op-sqlite versions`, `npm view nostr-tools versions`, `npm pack
nostr-tools@2.10.0`/`@2.24.1` into a since-deleted scratch dir) do not touch this checkout's
`node_modules` or lockfile and were confirmed not to before/after via `git status`.
