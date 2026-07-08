# C7 — content-encryption READ METER (client population loop) — HANDOFF

Status: **client side complete, SHIPS DARK.** The seal/open paths already existed; this change wires
the missing *population loop* — the read-token wallet, the content-key persistence, the
`unlockContentEpoch` flow, and the locked-body tap affordance — all behind one master capability gate.
Nothing changes in production until the relay advertises the capability **and** the organizer side
lands.

## The master gate

`RelayCapabilities.enforcedFlags.contentEncryption` (`src/nostr/capabilities.ts`).

- Parsed from the NIP-11 `stiq-capabilities.enforced.content_encryption` boolean.
- **Default `false`** in `defaultRelayCapabilities()`. With today's fallback caps (older relay / failed
  fetch) the flag is false, so the entire C7 subsystem is inert and behaviour is **byte-identical**:
  posts publish PLAINTEXT, no read draws happen, no locked feed item ever appears.
- Negotiated once per relay (re)connect in `AppRuntime.onRelayConnected` (same path as the existing
  PoW / weight-pricing / domain-sep consumers).

Every C7 activation is gated on this flag being `true`:

| Stage | Location | Gate |
|---|---|---|
| Read-token draw + organizer unlock | `AppRuntime.unlockContentEpoch` | early-returns `{ok:false,'content encryption not enabled'}` when the flag is false — before touching the wallet, identity, or organizer |
| Locked-body tap affordance | `PostCard` renders it only for `item.locked`; `feed.ts` only sets `locked` when a body is actually sealed | nothing seals a body while the flag is off, so no locked item exists to tap |

## What was added

1. **Caps flag** — `enforcedFlags.contentEncryption` + defensive parse + default false. `capabilities.test.ts`.
2. **Read-token wallet** — `src/blind/readWallet.ts`. `ReadWallet extends EpochWallet` bound to a
   DISTINCT storage base (`stiq.readwallet.*`) so read tokens are a **separate metered budget** from
   posting tokens, never sharing a pool. Inherits every EpochWallet property verbatim: in-memory
   source-of-truth + serialized write chain (concurrency), per-slot namespacing (siloing), and the
   issuer-key fingerprint self-heal (bound to **K_read** `readIssuerPublicKey` in
   `loadActiveCommunityPolicy`, so a K_read rotation / domain-sep cutover discards the stale batch).
   `EpochWallet`'s constructor + `walletStorageKeys` gained an optional `itemBase` param (default =
   the posting base, so every existing caller is byte-identical). `readWallet.test.ts`.
3. **Content-key storage wiring** — `setContentKeyStorage(deps.secureStorage)` at construction
   (unconditional and safe: it only enables persistence of keys that are only ever populated when the
   feature is active) + `loadContentKeys(slotId)` in `loadActiveCommunityPolicy`, co-located with
   `setActiveCommunityKey`, so per-account content keys rehydrate on cold init AND community switch
   (clearing the previous slot's keys first — no cross-silo leak).
4. **`AppRuntime.unlockContentEpoch(connect, epoch)`** — gated on the flag; spends a read token
   (drawing a `purpose:'read'` batch via `runTokenDraw` over Tor when the wallet is empty) →
   `runReadUnlock` → `setContentEpochKey` + `storeContentEpochKey` → `emit()`. Idempotent
   (short-circuits on `hasContentEpochKey`). The read draw + unlock ride Tor with throwaway keys and
   blind (unlinkable) tokens exactly like the posting-token draw — the npub is never revealed.
   `contentUnlock.test.ts`.
5. **UI seam** — `FeedItem.lockedEpoch` (the `ke` epoch to unlock) + an `onUnlockContent` handler
   threaded App.tsx → AppShell → MainScreen → FeedList → PostCard, matching the `onMuteAuthor` chain.
   PostCard renders a "Members-only content · Tap to unlock" placeholder in place of a withheld body.

## DORMANT proof

`contentUnlock.test.ts` asserts that with fallback caps (flag OFF): `unlockContentEpoch` is a no-op
(no `runReadUnlock`/`runTokenDraw` call, no content key, `getWriteContentKey()` stays null), AND
`runtime.post(...)` publishes a **plaintext** blind note (no `['encrypted','nip44']` / `['ke']` tags).

## WRITE SIDE STAYS DARK — remaining 3-party activation

Sealing new posts is **intentionally NOT activated here.** `BlindSigner` seals only when
`getWriteContentKey()` is non-null, which requires `contentKey._writeEpoch` to advance past `-1`, fed
by `setContentEpochKey`. Today the only caller of `setContentEpochKey` is `unlockContentEpoch`, which
is gated on the caps flag — so with the flag off `_writeEpoch` never advances and posts stay
plaintext. **No epoch is fabricated.**

Full activation is a 3-party handshake:

- **Relay** — DONE. Stores/forwards the 9026/9027 unlock pair (no read-side change) and can advertise
  `enforced.content_encryption`.
- **Client** — DONE (this change), ready-dark. Draws/spends read tokens, unlocks + persists content
  epoch keys, renders the locked affordance — all behind the caps flag.
- **Organizer** — **PENDING.** The organizer must (a) mint + rotate content epoch keys, (b) seal post
  bodies under the current epoch (the `recordPost` / publish-epoch path), and (c) answer 9026 unlock
  requests with K_E for a spent read token. Until the organizer seals posts under an advertised
  current epoch, there is nothing to unlock and no epoch for members to write into — so posts remain
  plaintext even with the caps flag on. When the organizer advertises the current epoch, a member who
  unlocks it to READ thereby also gains the write key for that window (the intended design), so writing
  activates as a consequence of reading the current epoch — never from a client-fabricated epoch.

See also `CLIENT_C5_FINGERPRINT_CONTRACT.md` — the K_read purpose-key fingerprint the relay advertises
(`purpose_key_fingerprints.read`) is verified against the invite's `rk` by the same
`verifyCommunityProvisioning` path, and gates the `purpose:'read'` draw's `readFingerprint` check.
