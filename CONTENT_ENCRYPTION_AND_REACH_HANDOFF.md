# Content encryption + npub-blind relay-reach — HANDOFF

Branch: `claude/trusting-boyd-95d204` (NOT merged). Follows on from
`ANONYMIZATION_AND_KEY_HANDOFF.md` (which flagged that main-feed content was PLAINTEXT on the relay).

## The problem this solves

Before this work, a post to the main community feed was **relay-blind to authorship** (only the
`stiq_attr` attribution was encrypted) but its **body was plaintext on the relay**, and the relay
onion had **no client authorization** — so *anyone who learned the `.onion` address could connect
and read every post*. Two levers close that:

- **Lever 1 — content encryption:** seal the post BODY under a rotating **content epoch key** K_E so
  only members can read it. Reading is **metered**: a member spends a **blind read-token** to unlock
  an epoch, giving a large-but-finite budget so sharing the reading capability with a malicious
  actor merely burns the sharer's own budget.
- **Lever 2 — npub-blind relay-reach restriction:** Tor v3 client authorization on the relay onion,
  so an outsider who only knows the address cannot connect at all. One shared community auth keypair
  keeps reach **npub-blind** (the relay never learns which member connected).

### Locked design decisions (from the user)
- Metering granularity: **per time-window / epoch** (one token unlocks a whole epoch window).
- Read privacy: **blind read-tokens** (relay/organizer enforce the budget without learning who reads).
- Rotation: **volume-based** (a fresh epoch key every N posts).

## Two keys, two guarantees (important mental model)
- **Community key** (in the join code, every member holds it) → decrypts the `stiq_attr` attribution
  = *who* wrote a post. Authorship stays cheap + always member-readable (moderation needs it).
- **Content epoch key K_E** (NOT in the join code; rotates every N posts; obtained by spending a
  read-token) → decrypts the post *body* = *what* was written. This is the thing behind the meter.

## Commits on this branch
1. `e4d2efe` — lever 1 foundation: seal the body under a content epoch key (client).
2. `c970874` — lever 2: Tor v3 onion client-auth reach restriction (client + deploy + organizer + native).
3. `2a80082` — read-token metering: blind unlock of content epoch keys (client + organizer).

All three **ship dark** (no behavior change until provisioned) and are typecheck + jest green.

---

## Lever 1 — content encryption (DONE / REMAINING)

**DONE (tested):**
- `client/src/blind/contentKey.ts` — rotating per-epoch content keys: in-memory unlocked-epoch cache
  + SecureStorage persistence, per-community silo, `getWriteContentKey()` (newest unlocked epoch).
  Ships dark (no key → plaintext). Tested in `contentKey.test.ts`.
- `client/src/blind/blindSigner.ts` — `BlindSigner.sign()` seals `clean.content` under the write
  epoch key when one is provisioned, tags `['encrypted','nip44'],['ke',E]`. Weight-pricing counts
  the ciphertext. Attribution stays a separate key.
- `client/src/blind/blindPost.ts` — `resolveContent`/`isSealedContent`/`contentEpochOf`/
  `contentLockState`: decrypt-on-read; a sealed post with no unlocked epoch is **LOCKED** (body +
  media withheld, never rendered as ciphertext, no `ke`-strip downgrade).
- `client/src/feed/feed.ts` — `toFeedItem` resolves the body to plaintext (or withholds it + sets
  `locked`); lock state is in the per-post cache key so an unlock (L→u) rebuilds the card.

**REMAINING to make it live on the client:**
0. **Wire contentKey storage (REQUIRED — currently unwired):** `setContentKeyStorage(secureStorage)`
   is never called at app init, and `loadContentKeys(communityId)` is never called on community
   activation. Until both are wired, unlocked epoch keys live in memory only (lost on restart) and
   never hydrate. Wire `setContentKeyStorage` next to `setCommunityKeyStorage` in `App.tsx`/init, and
   call `loadContentKeys(activeCid)` in `AppRuntime.loadActiveCommunityPolicy` (next to
   `setActiveCommunityKey`), plus `clearActiveContentKeys()` on duress/logout.
1. **Current-epoch tracking:** the client must learn the organizer's *current* content epoch number
   (to know which epoch to write/read under). Publish it as an organizer kind-30078 config
   (e.g. `d=stiq:content-epoch`, signed by the organizer key) and read it in `AppRuntime` alongside
   the other org configs. The write path uses the newest *unlocked* epoch today; align that with the
   published current epoch.
2. **Read-token wallet + draw:** add a second `EpochWallet` (or a `purpose:'read'` flavor) filled via
   the existing `runTokenDraw` (drawExchange). Decide budget separation — see "Read-token
   denomination" below.
3. **Unlock trigger:** when the feed contains a `locked` post (or before posting into an epoch the
   device hasn't unlocked), call `runReadUnlock` (already built) with a read-token + the epoch, then
   `setContentEpochKey(epoch,key)` + `storeContentEpochKey(communityId,epoch,key)`. Rebuild the feed
   (lock state is already in the cache key).
4. **Provisioning/UX:** a "Unlock to read" affordance on locked cards; auto-unlock the current epoch
   on community activation if a read-token is available.
5. **Only the MAIN FEED decrypt-path is wired.** `resolveContent` is called only in `feed.ts`
   `toFeedItem`. The **thread/comment** render path (kind 1111 + stiq-comments), article body view,
   saved-embeds (`AppRuntime.feedItemFor`/`getLogPost`), and search all still read `event.content`
   raw — they'd show ciphertext (or nothing) for a sealed post once sealing is live. Route each
   through `resolveContent` before wiring the write path to seal comments too. (Comments are signed,
   not blind today — decide whether comments get sealed at all.)
6. **Media/tags:** a sealed post still leaks `imeta`/URL media tags + article `title`/`summary` tags
   (plaintext on the wire). `toFeedItem` withholds them when locked, but to hide them from the relay
   they must be encrypted too (or moved into the sealed body). Follow-up.
7. **Moderation/search:** the mod log + search only see unlocked content (they run over plaintext).
   Decide whether moderators auto-unlock (spend read-tokens) or get a separate mod capability.

**Robustness note:** `isSealedContent` is intentionally gated on `isBlindPost` so the shared
`['encrypted','nip44']` marker (also used by private spaces) can never make a space message be
mis-read as a sealed body if it ever reaches the feed render path.

---

## Lever 1 meter — read-tokens (DONE / REMAINING)

**DONE (tested):**
- `client/src/blind/readUnlock.ts` — `runReadUnlock()`: kind **9026/9027** mailbox round-trip (spend
  one read-token → receive K_E), retry-idempotent. Tested in `readUnlock.test.ts`.
- `issuer/contentEpochKeys.mjs` — `createContentKeyCustody`: mints/persists rotating epoch keys,
  `recordPost()` (volume rotation), `unlockEpoch()` (verify token via injected verifier + read
  spent-set + return K_E). Node test `contentEpochKeys_test.mjs` passes.
- `issuer/mailbox.mjs` — `handleUnlock` + 9026/9027 subscribe/route alongside the draw pair.
- `issuer/organizer-server.mjs` — instantiates the custody (`STIQ_CONTENT_ROTATE_EVERY`, default 500)
  with `verifyToken: verifyCredential` (RFC 9474, same as posting tokens) and passes `unlockEpoch`.

**REMAINING on the organizer:**
1. **Drive `recordPost()`** — the custody rotates by post count, but nothing calls `recordPost()` yet.
   The organizer must observe posts (a deduped feed subscription counting the blind content kinds) and
   call `contentCustody.recordPost()` per new post. Reliable counting across reconnects needs the same
   id-dedupe discipline as the mailbox `shouldProcess`.
2. **Publish the current epoch** — expose `contentCustody.currentEpoch()` (and let the client seal
   under `currentKey()`), e.g. via a kind-30078 `d=stiq:content-epoch` event signed by the organizer,
   so members know which epoch is live.
3. **Seed writers:** a member must hold the *current* epoch key to POST. Either auto-deliver the
   current K_E on unlock, or let posting trigger an unlock of the current epoch.

**Read-token denomination (design decision to finalize):** read-tokens are currently the *same*
blind-RSA object as posting tokens (verified by `verifyCredential`). The read spent-set (organizer)
is separate from the posting spent-set (relay), so a token could be spent once for a read AND once
for a post — the two budgets bleed. For a clean *separate* read budget, domain-separate read-tokens
(e.g. sign over a tagged message, or draw them from a distinct per-epoch read allowance) so a read
token can't double as a posting token. "Limits are a lot" = that read allowance.

---

## Lever 2 — npub-blind relay-reach restriction (DONE / REMAINING)

**DONE (tested where possible):**
- `client/src/tor/onionAuth.ts` — pure helpers: validate the base32 x25519 key, derive the bare
  onion host, build the `<host>.auth_private` line, hold the active reach credential
  (`getActiveOnionAuth`). Tested in `onionAuth.test.ts`.
- Community-code **v4** + JSON join-code `oa` field carry the shared auth key (`community.ts`,
  `join.ts`); `communityStore` persists `onionAuthKey` (erase-guarded like `communityKey`). Tested.
- `TorStartConfig.onionAuth` threaded through `buildStartConfig` + `TorManager`; `resolveOnionAuth`
  pulls the active community's credential at each connect (`App.tsx`); `AppRuntime` sets it on every
  community switch. `TorManager.setOnionAuth` for explicit control.
- Native Android `StiqTorModule.kt` writes `onion_auth/<host>.auth_private` and adds
  `ClientOnionAuthDir` before boot; `torrc.template` documents it.
- Deploy (`deploy/stiq-up.sh`, **opt-in `RELAY_ONION_AUTH=0` default**): provisions a shared
  community x25519 keypair, drops the pubkey in the relay HS `authorized_clients/`, passes the
  privkey to the organizer. `organizer-server.mjs` emits a v4 community code + `oa` join field when
  `STIQ_ONION_AUTH_KEY` is set.

**REMAINING / to verify:**
1. **On-device activation:** verify the native `.auth_private` write + `ClientOnionAuthDir` actually
   lets the bundled IPtProxy/Tor resolve an auth-gated relay onion (Android + iOS). The iOS
   `StiqTorModule.swift` was **not** updated — mirror the Android change there.
2. **Reconnect on activation:** `resolveOnionAuth` applies on the *next* connect. Confirm the app
   reconnects after a v4 community becomes active so it switches to the auth-gated onion.
3. **⚠ Enabling is a coordinated breaking change:** turning on `RELAY_ONION_AUTH=1` LOCKS OUT any
   client not yet carrying the key. Sequence: ship the v4-capable app → members update → set
   `RELAY_ONION_AUTH=1` and redeploy → reissue the join code (now v4). Rotating the key (delete
   `/opt/stiq/organizer/relay_auth/community_priv.pem`) re-locks removed members' reach.

---

## End-to-end "turn it on" checklist (once the REMAINING items land)
1. Ship the app with v4 community codes + read-token wallet + current-epoch tracking + unlock-on-lock.
2. Organizer: set `STIQ_CONTENT_ROTATE_EVERY`, drive `recordPost()`, publish the current epoch.
3. Members update; the organizer reissues the v4 join code (carries community key + onion-auth key).
4. Flip `RELAY_ONION_AUTH=1`, redeploy (`deploy/stiq-up.sh`), reissue the join code.
5. Verify on device: outsider with only the `.onion` cannot connect; a member reads current-epoch
   posts after one read-token unlock; a locked (un-unlocked) epoch shows "Unlock to read", never
   ciphertext.

## Test/verify commands
- Client: `cd client && npm run typecheck && npx jest src/blind src/feed src/tor src/onboarding src/communities`
- Organizer: `cd issuer && node contentEpochKeys_test.mjs && node --check organizer-server.mjs && node --check mailbox.mjs`
- Worktrees lack `client/node_modules` — junction the main checkout's in first.
