# STIQ Client — Functional Audit (on-device + code), 2026-07-08

**Device:** Samsung Galaxy S23 Ultra (SM-S918B), R5CW41A60JP · **APK:** `app-arm64-v8a-release.apk`
built 2026-07-08 19:28 = **master `a2f9460`/`d22230b`** (non-debuggable release).
**Method:** two parallel tracks —
(A) **live device driving**: 38 closed-loop captures (tap → screenshot → verify) + native `logcat`
correlation (`StiqSocket`/`GoLog`/`StiqTor`/`MediaPlayer`) + targeted source reads to root-cause
anything ambiguous;
(B) **code investigation**: a 16-subsystem fan-out that maps every feature, then an adversarial
verifier per subsystem that tries to *refute* each "works" claim by reading the code.
**Key constraint:** the release build strips JS `console`, so runtime truth came from native tags +
observed behavior, not JS logs.

Confidence labels below: **DEVICE-CONFIRMED** (I exercised it live) · **CODE-VERIFIED** (adversarially
read, not run here) · **BLOCKED** (needs a 2nd account / fresh install / server access).

---

## 1. Executive verdict

The **core product loop works end-to-end on a real device**: it connects over Tor in seconds, loads
a live relay-backed feed, renders every content type (notes, articles, RTL Arabic, inline audio,
pictures, gradients, display names), and the whole read/navigate/compose/settings/moderation-log
surface is functional and responsive (258 ms cold start, 0 crashes).

What it does **not** do falls into three buckets:

1. **One significant runtime defect (B1):** a post the relay *rejects* is stuck red-"failed" forever,
   **re-uploads on every reconnect** (wasting Tor bandwidth), and its **"Retry" button is futile** —
   only "Cancel" clears it. Device-proven.
2. **A cluster of "looks-done-but-inert" UI** — buttons that render but do nothing (feed **Mute**,
   Settings **storage-clear**, weight-priced tokens, standalone voice, read-token unlock). Code-verified.
3. **Cross-device / backend-contract gaps** — identity BEACON & encrypted PROFILE never converge to a
   second device; DM PoW / read-token / organizer-config-publish mismatches fail silently. These are
   invisible on one device and need a 2nd account or the relay to confirm.

The four hard requirements (anonymity, E2E, worldwide stability, append-only moderation) are
**architecturally intact** on the paths I could reach (see §6).

---

## 2. What WORKS — DEVICE-CONFIRMED

| Area | Result | Evidence |
|---|---|---|
| **Cold start / stability** | 258 ms to first frame, **0 FATAL crashes**, relaunch lands on Feed | `am start -W`; StiqSyncService foreground-crash fix holds |
| **Hardware Back** | Closes sheets/overlays, app stays foreground (Wave-1 BackHandler fix) | create-sheet → back → Channels, still resumed |
| **Tor** | Bootstrap 0→100 % in ~3.7 s; SOCKS+control up | `GoLog … Bootstrapped 100% (done)` |
| **Relay over onion** | Real REQ/EVENT/EOSE/OK round-trips; sub alive 35 min | `StiqSocket` frames |
| **Pull-to-refresh** | Fires fresh NIP-77 negentropy on the live sub | `NEG-OPEN → recv NEG-MSG → NEG-CLOSE` |
| **Feed rendering** | Notes, articles, **RTL Arabic**, gradients, timestamps, vote/comment counts | screenshots 05/11/24 |
| **Display-name phonebook** | "Grey Tern" shown beside npub (relay-blind) | screenshot 11 |
| **Per-post-type label** | "INSIGHT" badge (organizer `appliesTo`) | screenshot 11 |
| **Inline audio / voice** | Waveform + play/stop, native `MediaPlayer` "media started" | logcat + screenshot 12 |
| **Picture load-on-tap** | Expands + fetches over Tor (mechanism fires) | screenshot 06 ("Fetching over Tor…") |
| **Post detail / thread** | Back, Comments-sort, ⋯, comment composer + `+`menu parity | screenshots 13/14 |
| **Composer** | Two-step Write→Details, size meter, **adaptive NOTE→ARTICLE**, Insert bar, anon indicator | screenshots 22/26 |
| **Draft/discard** | "Keep writing / Discard / Save as draft" modal (always-mount StiqAlert) | screenshot 28 |
| **Search** | Full-text filter ("health" → healthcare posts) + date range + Top sort | screenshots 29/30 |
| **Channels** | Empty state + `+ New` with 4 shape-coded types; All/DMs/Public/Private/Group filters | screenshots 01/02/04b |
| **Profile / identity** | Gradient avatar, display name, **npub shown to user**, edit+Save | screenshots 15/16 |
| **Settings** | 2-identity siloing, Key backup, **Passwords vault**, Connection presets ×5, storage, browser | screenshots 19/20/21 |
| **Connection presets** | Automatic✓/Fastest/Censored/Max-reachability/Custom + Advanced | screenshot 21 |
| **Log / moderation** | Organizer guide, mod log (Grouped/Timeline), detail sheet, **append-only** notice | screenshots 31/32 |
| **JumpButton / topic filter / sort tabs** | Return-to-latest FAB; "help" filter isolates help posts | screenshots 24/36 |

---

## 3. What's BROKEN — DEVICE-CONFIRMED defects

### B1 — Rejected posts re-upload forever; "Retry" is a dead end *(significant)*
**Symptom (device):** two posts sit red **"failed / Retry / Cancel"** (a note in `general`, 15 h; a
~55 KB picture note in `help`, 16 h). They never self-heal.
**Live proof:**
- On cold-relaunch, the reconnect **re-delivered them** (`socket-2/3 recv OK bytes=116`) — they
  **stayed failed**.
- User-approved **single Retry** on the note: fresh isolated circuit `send EVENT bytes=1582` →
  `recv OK bytes=116` → **still failed**.
- During the initial reconnect churn (19:32–19:35) the ~55 KB picture event was re-sent **~4×**
  (`send EVENT bytes=55189` on sockets 4/5/6), each ~42 s apart.

**Root cause (code):** `outbox.ts` lifecycle is `sending → accepted → confirmed(removed)`; only
**`confirmed`** clears, and confirmation requires the event to be **echoed back** (`markEchoed`).
`AppRuntime.onRelayConnected` re-delivers **every** non-confirmed event on **every reconnect**
(`outbox.unsent()`), with **no terminal give-up state**. On the blind/isolated publish path
(`RelayClient.publishIsolated`), a timeout or dropped circuit → `offline` → quiet "sending", but a
red **"failed" can only come from an `OK accepted=false` (relay rejection)**. The observed 116-byte OK
≈ `["OK",<64-hex id>,false,"<~35-char reason>"]` — consistent with a **blind-token / policy
rejection**. Because Retry re-sends the *same* signed event with its *same now-stale token*, it is
rejected again.
**Impact:** silent Tor-bandwidth waste on every reconnect + a **futile Retry button**; the only user
recovery is **Cancel**.
**Fix directions:** (a) add a terminal `rejected` state (stop auto-retry after an `accepted=false`;
keep it only for a *manual* retry that re-mints a fresh token); (b) surface the OK reason string to
the UI (currently discarded) so "failed" isn't opaque; (c) on manual Retry, re-sign / re-draw tokens
rather than replaying the stale event. *(Exact reason string needs relay logs or a debug build — see §7.)*

### Feed ⋯ "Mute this author" is a no-op *(minor, device-observed + code-confirmed)*
The per-post overflow menu renders **Mute this author**, but `PostCard.tsx:262` calls
`onMuteAuthor?.(); /* TODO wire mute */` and `FeedList` never passes a handler → tapping it does
nothing. (It *is* wired for **comment** authors via `ThreadView`→`CommentItem`, just not feed posts.)

### F1 — Transient card blur after media-expand *(cosmetic)*
After the picture load-on-tap animation, the on-screen cards render blurry (rasterized to a low-res
hardware texture) and stay blurry on a static frame; **scrolling (view recycle) restores crisp
rendering**. Reproducible on the media-expand path. Likely a `renderToHardwareTextureAndroid` /
`LayoutAnimation` layer not invalidated.

### Picture didn't render *(environment, not an app bug)*
Settings shows **image upload disabled** ("No server set"). The failed picture references remote media
fetched over Tor; with no reachable host it spins on "Fetching over Tor…" then collapses. App logic is
correct; it's a media-*availability* gap.

---

## 4. "Looks done but inert" — CODE-VERIFIED dead/stub UI

These render as normal, tappable controls but do nothing (or are unreachable). High-value because they
read as "covered" in any screenshot pass. Spot-checked the two I saw live (Mute, storage) — accurate.

| Control | Status | Evidence |
|---|---|---|
| Feed ⋯ **Mute this author** | no-op (`/* TODO wire mute */`) | `PostCard.tsx:262`; not threaded from `FeedList` |
| Settings **Delete rendered media** / **Clear old cache** | dead UI — storage unchanged | flagged likely-broken (Settings subsystem) |
| Settings **Sign out** | silently absent in this render | Settings subsystem |
| Composer **Add link** with `stiq:` scheme | silently dropped (composer allows `stiq:`, WebView editor rejects) | Composer subsystem |
| **Weight-priced tokens** (`ceil(weight/bytesPerToken)`) | inert — missing `setBytesPerToken` wiring; **enabling server-side today would break posting** | Wallet subsystem |
| **Standalone voice post** (kind 1222/1244, NIP-A0) | dead code — `postVoice` unreachable from UI (voice only ever embedded inline) | Media subsystem |
| **Read-token unlock economy** (9026/9027) | dead/dark code; posts publish as **plaintext** (no `nip44`/`ke` tags) | Wallet + Backend |

---

## 5. Silent-failure & cross-device gaps — CODE-VERIFIED (BLOCKED on-device)

Invisible on a single device; each needs a 2nd account / fresh install / relay access to see fail.

- **Identity BEACON + encrypted PROFILE never converge to a 2nd device** — no REQ subscribes to one's
  own kind-30078 identity carriers, so editing identity without posting never propagates. *(Also: the
  ProfileScreen name label is stale after Save until reopened — device-observable display-refresh bug.)*
- **DMs can silently fail** — if the build's `pow_difficulty` disagrees with the relay, kind-1059 gift
  wraps are rejected "insufficient proof-of-work" with **no surfaced cause** (`config.ts:9-13`).
- **Organizer config publish silent divergence** — if `RELAY_WS` is unreachable from the dashboard
  host (no Tor/tunnel), settings save to local JSON but **never reach the relay/clients**.
- **Read-token content unlock** — the relay membership gate rejects the 9026 request; a locked post can
  **never unlock** (retries then times out).
- **Reference/quoted embeds:** `naddr` (addressable) embeds silently fail — `decodeNostrUri` returns
  `null` for `naddr` (only `nevent`/`note` decode).
- **Background sync likely never executes** — `SyncWorker`/`StiqSyncService` HeadlessJS: the
  `foregroundOwnsTorNow()` guard is sampled once and the foreground-ownership flag stays true for the
  whole alive-but-backgrounded process, so the task early-returns exactly when it's expected to run.
  *(This is the same service whose foreground-crash I fixed — the crash is gone, but the task's actual
  execution on Android 8+ is unproven/doubtful.)*
- **Incremental-sync high-water mark freeze** — DM & space-key incremental sync (not the feed, which is
  negentropy-shielded) can be **permanently frozen** by one injected far-future-dated event, no recovery.
- **Blind-eligible kinds bypass the wallet** — channel messages (42) / reactions (7) publish without a
  token; if the relay requires one, they're rejected.
- **Voice recording >~54 s** fails at Stop with a misleading "under 60s" error (byte-cap math); **voice
  playback leaks** (audio continues after leaving the screen).
- **Vault biometric over a Modal** — the fingerprint prompt appearing *over* the Passwords/SafeWebView
  modals is the most likely-broken native interaction (untested here).

---

## 6. Posture vs. the four hard requirements

- **Anonymity (npub hidden from relay/organizer/users):** upheld on observed paths — own profile shows
  **0 POSTS** because blind posts aren't attributable to npub at the relay; posts publish over
  **dedicated isolated Tor circuits**; npub is shown only to the local user. ✔ (B1 is a *delivery*
  bug, not an anonymity leak.)
- **E2E encryption:** DMs are NIP-17 sealed gift-wraps; private spaces use kind-30079 key delivery.
  Architecturally present; the **read-token content-sealing lever is dark** (posts are plaintext today),
  and DM PoW-mismatch can silently drop — both need a 2nd device to confirm.
- **Worldwide stability:** Tor connects fast with 5 presets (auto→bridges→max-reachability→custom);
  reconnect/negentropy work. Risks: B1's reconnect re-upload storm, ~44 s worst-case Send stall on
  on-demand token top-up over a bad circuit, and 2×150 s onboarding waits on a mis-provisioned onion.
- **Append-only moderation:** **confirmed on-device** — the mod-log detail sheet states "Removed content
  stays hidden from the feed but is kept in this **append-only log**"; removals are advisory (post-relay),
  attributed to a moderator with a reason. ✔ *(Report-to-moderator delivery and Restore-vs-standing-rule
  need a 2nd device to fully verify.)*

---

## 7. Coverage gaps (not verifiable on this one device)

Fresh **onboarding/enrollment** (blind-RSA — run `npm run verify-deps` first; a green tsc/jest is NOT
sufficient, the failure is Hermes-runtime sub-path drift), **DM E2E send**, **auth-gated onion
join/switch** (the documented lever-2 / `handleRemoveIdentity` bounce-not-restart path), **blind-token
draw under exhaustion**, **notifications** (confirm `notifee` is even linked), **vault duress/biometric
over modal**, and the **exact B1 rejection reason** (needs relay logs or a debug build that logs the OK
message).

---

## 8. Prioritized fixes

1. **B1 — terminal reject state + surfaced reason + re-mint-on-retry.** Stop auto-retrying
   `accepted=false` events on reconnect; show the relay's reason; make manual Retry re-draw a fresh token.
2. **Wire or hide the inert controls** (feed Mute, Settings storage-clear, Sign out, `stiq:` link) — a
   no-op button is worse than an absent one.
3. **Do not enable server-side weight-pricing** until `setBytesPerToken` is wired (would break posting).
4. **Identity BEACON/PROFILE cross-device convergence** — add the self-kind-30078 REQ; refresh the
   ProfileScreen name label on emit.
5. **DM/organizer silent-failure surfacing** — reconcile `pow_difficulty` with the relay and surface a
   cause when gift-wraps/config publishes are rejected.
6. **F1 blur** — invalidate the hardware-texture layer after the media-expand animation.
7. Verify **background sync actually runs** on Android 8+ (or drop the machinery).

---

*Evidence:* 38 screenshots + logcat under the session scratchpad `evidence/`; per-subsystem verified
maps + this device ledger under `scratchpad/`. Device left on the Feed tab, connected, no state changed
(the one composed test post was **discarded**, not published; no votes/publishes were made).
