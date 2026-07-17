# STIQ iOS Build — Investigation & Status Report

_Last updated: 2026-07-17. Target: iOS 26.5 Simulator (iPhone 17 Pro), React Native 0.76.5,
Hermes, **old architecture** (`RCT_NEW_ARCH_ENABLED=0`). Community under test: **"stiq community"**
(organizer display name "BKF"), a membership‑gated Nostr‑over‑Tor community._

This document is the full record of the iOS‑build work: what was delivered and verified, the one
problem that is **not** solved (a published post not appearing on other members' feeds), the
end‑to‑end investigation of that problem, and everything left to do.

---

## 1. Executive summary

- **The iOS port works.** The native Tor‑only client builds, links, and runs; Tor bootstraps to
  100%; the app enrolls into the members‑only community over Tor; it publishes a `kind:1` note that
  the relay accepts and serves; and every screen header now renders **below the Dynamic Island**.
- **Verified reach is _relay‑level_.** A published post is provably delivered to the community relay
  and re‑served to independent Tor clients (live broadcast **and** persistence). This is not the same
  as the post _rendering_ in another member's app.
- **The one unsolved problem:** a post published from this iOS build **does not appear on other
  members' feeds** — specifically on the **older Android build** those members run. The post is on
  the relay, is cryptographically valid, is byte‑for‑byte the same shape as posts that _do_ show, and
  passes _this_ build's entire feed‑visibility pipeline. The remaining explanation is **version skew /
  delivery on the peer's client**, which could not be pinned because no Android device was connected
  to inspect.
- The iOS work is committed and **merged into `master`** as the iOS build.

---

## 2. What was delivered and verified

| Area | What | How it was verified | Commit |
|---|---|---|---|
| Native port | Tor‑only iOS client builds, links, tests green | `xcodebuild` device build + CI assertions (`tor 0.4.9` linked, single `SSL_CTX_new`) | `edbfb44` |
| Tor connect | Direct Tor reaches "connected" (bootstrap 100%) | Simulator run → UI flips "Starting Tor…" → live feed | `ae645c5` |
| Onion‑auth | `ONION_CLIENT_AUTH_ADD` submitted at runtime over the Tor control port; join links routed post‑enrollment; `react-native-get-random-values` pinned `1.11.0` (old‑arch crash fix) | Enrollment into the auth‑gated relay completed ("You're in") | `d7150d8` |
| Enrollment | Blind‑credential enrollment into "stiq community" over Tor | App shows the community feed with existing member posts | — (runtime) |
| Publish + reach | `kind:1` note published; relay `OK(accepted)`; served to independent Tor clients | See §2.1 | — (runtime) |
| Dynamic Island | Notifications, all full‑screen modals, and the MainScreen absolute overlays render below the island | Simulator screenshots (see §2.2) | `69220eb`, `b4c4a0f`, `0e5eb87`, `1e5b254` |
| Integration | iOS build merged to `master` | `git merge --no-ff` (clean; master was an ancestor) | `7abc720` |

### 2.1 Publish + reach verification (relay layer)

Published note (anonymous, `#general`):

> "Hello everyone this reaches all members"

- `id` `244586b6…301d9e0` · throwaway signer `3d4f83f9…be542` · real author (via attribution)
  `9ad042c2…` (display name "Ą") · `created_at 1784287981`.
- **Live broadcast:** an independent Nostr client (own isolated Tor circuit, filter
  `{kinds:[1,30023]}`, no `authors`) subscribed **before** publish and received the event **after
  EOSE** → a true live push, not a stored replay.
- **Persistence:** a second, fresh Tor client fetched it **by id** and received it before EOSE → the
  relay stores it and backfills it to members who connect later.
- **Membership gate cleared:** the accepted event carries valid blind‑token tags
  (`stiq_token`/`stiq_sig`/`stiq_attr`); the relay is `blind_required:true` and would not broadcast an
  unaccepted event.

> **Caveat (important):** this proves reach at the **relay**. It does **not** prove the post renders
> in another member's app — see §3.

### 2.2 Dynamic Island layout pass

Two distinct classes of surface, two fixes:

1. **Full‑screen `<Modal>` screens** (notifications, settings, moderator console, in‑app browser
   `SafeWebView`, dev sync‑debug): a Modal is a separate view controller, so wrapping its body in RN
   core `SafeAreaView` gives it the full top inset. Verified working. (`69220eb`, `b4c4a0f`.)
2. **MainScreen `position:absolute; top:0` overlays** (profile, post‑detail/thread, DM, channel‑post):
   these cover the root `SafeAreaView`. A `SafeAreaView` **nested inside** the root gets a **0 top
   inset** on iOS (the ancestor already consumed it), so the first attempt (`0e5eb87`, wrapping each
   overlay in `SafeAreaView`) compiled and passed tests but **did nothing at runtime**. The working
   fix (`1e5b254`): measure the top inset once via `StatusBarManager.getHeight` (equals the top
   safe‑area inset on notch/island iOS — no `react-native-safe-area-context` dependency, which would
   need a native rebuild) and apply it as `paddingTop`; convert the two `SafeAreaView` overlays to
   plain `View`s so the style `paddingTop` isn't clobbered by `SafeAreaView`'s own (0) inset.
   **Verified on‑device:** the profile and post‑detail back headers now sit below the island.

---

## 3. The unsolved problem — post not visible on other members' feeds

**Reported symptom:** a post published from this iOS build shows on _this_ device's feed but **not on
other members' feeds**. When asked, the user confirmed the missing view is on a **real member running
the (older) Android build**.

This was investigated exhaustively. My earlier claim that the post "reaches everybody" was only true
at the **relay** layer; rendering in a peer's app is a separate thing, and the user was right to push.

### 3.1 How the app decides what to render

- **Subscription** (`nostr/subscriptionPlan.ts`): the standing live feed REQ is **limit‑only, no
  `authors` filter** (`{kinds: FIREHOSE_FEED_KINDS, limit}`). So every member's app _receives_ the
  post. This matches the relay verification.
- **Display filter** (`feed/feed.ts` → `moderation/filter.ts` `buildModeratedFeed`): drops posts via
  (a) moderator reports/mutes, (b) **`isUnattributedBlindPost`** (blind posts whose `stiq_attr` can't
  be decrypted+verified under the community key), (c) organizer **auto‑moderation** (missing required
  label / over max length), (d) **holder double‑spend** losers.

### 3.2 What was ruled out (with evidence)

| Hypothesis | Verdict | Evidence |
|---|---|---|
| Subscription filters my post out | **No** | Standing REQ is limit‑only, no author filter (`buildLiveFeedFilter`). |
| Unattributable blind post (`isUnattributedBlindPost`) | **No** | Ran the real `parseAttribution` with the community key from the join code: my `stiq_attr` **decrypts + verifies + binds** to real author `9ad042c2` ("Ą"), exactly like peer posts (control passed; negative controls correctly returned null). |
| Wrong / unshared community key | **No** | Peer posts (e.g. "Cedar Larkin") decrypt under the **same** community key my post uses → the key is shared. |
| Double‑spent token | **No** | My `stiq_token` appears exactly once in the relay window; zero double‑spends. |
| Auto‑hide: missing required label | **No** | Real `stiq:post-rules` = `{"note":{"mn":8,"mx":280,"mm":1,"lr":false}, …}` → notes do **not** require a label. |
| Auto‑hide: too long | **No** | 39 chars, within `[8, 280]`. |
| Content sealing / epoch lock | **No** | Sealing only affects _display_ (locked vs unlocked); a plaintext post renders normally, never dropped. |
| Moderator hide (kind‑1984) | **No** | 6 reports exist on the relay; none target my post id or author. |
| Structural difference vs shown posts | **No** | Byte‑for‑byte identical tag set (`t`/`stiq_token`/`stiq_sig`/`stiq_attr`) and lengths (32/256/579) to the 17 other top‑level posts that show. |
| Membership binding missing | **N/A** | `KIND_MEMBERSHIP_BINDING = 9011` is legacy and not in the relay's `allowed_kinds`; membership is proven by the blind token + attribution, which mine has. |

**Empirical clincher:** a Jest harness ran the app's **real** `buildModeratedFeed` against the actual
40 relay events with the community key loaded (simulating a peer). **My post lands in `visible`** —
both with the key loaded (peer view) and without it (author view). No stage drops it in this build.

### 3.3 Conclusion

On **this** iOS build, a client that _receives_ the post _renders_ it. Since the post is
byte‑identical to the Android‑made posts that do show, an older Android client with the same
validation should render it too. The remaining, un‑pinned causes are **on the peer's side**:

1. **Version skew (most likely):** the Android members run an older build of this shared RN codebase
   whose post‑visibility / token / content‑epoch logic differs from this port. Several of these
   subsystems changed recently and some "ship dark" (behind flags): content‑epoch body sealing
   (`e4d2efe`), P3 holder‑bound tokens (`d83d9de`), weight‑priced blind tokens (`683f909`).
2. **Delivery / sync:** the peer's app may not have ingested the event (offline at publish time, no
   fresh reconnect). The post is the newest event on the relay and matches the standing limit‑only
   REQ, so a full reconnect should pull it in.

**One genuine anomaly worth the organizer's attention:** my post is the **only** post created _after_
the `stiq:content-epoch` doc (`{"epoch":0,"rotateEvery":500}`, published ~34 min before it). Every
other post predates it, so there is a content‑epoch boundary exactly at my post — if the deployed
Android build enforces epoch‑0 sealing while this port posts plaintext (sealing ships dark here), that
is the single most likely real incompatibility.

### 3.4 What is needed to close it

- **Connect an Android device/emulator** (the installed APK is a debuggable dev build) and `adb
  logcat` while it syncs — this shows whether it **receives‑then‑drops** the post (and the reason) or
  **never receives** it. This is the decisive next step and was blocked only because no Android device
  was attached during the session.
- **Or** provide the Android build's git commit; diff its `moderation/filter.ts`,
  `blind/*`, and content‑epoch logic against this build to find the exact divergence.
- **Quick delivery test:** fully restart / reconnect the Android member's app and check whether the
  post appears (rules delivery in or out in ~1 minute).

---

## 4. Other open items / left to do

- **Content‑epoch sealing on publish (iOS):** this build posts **plaintext**; body sealing under the
  content‑epoch key is present on the read side but not wired into publish here ("foundation" —
  `e4d2efe`). If the community has enabled sealing, iOS should seal on publish. Needs a decision +
  wiring.
- **`topInset` precision:** the overlay fix uses `StatusBarManager.getHeight` (status‑bar frame
  height). On some devices this can read a few points under the true safe‑area top (54 vs 59).
  Verified visually correct here; if a device shows a small overlap, switch the inset source to an
  `onLayout` measurement of the root `SafeAreaView`'s applied padding, or add
  `react-native-safe-area-context` (native rebuild).
- **Full test run:** `npm test` (Jest) was **not** run to completion this session — a Jest run left
  by a sub‑agent hung (open handles) and was killed. Run the suite in CI before shipping.
- **DM / channel‑post overlays:** fixed by the same `View` + `paddingTop` pattern as the verified
  profile/thread overlays, but were not each screenshotted individually. Spot‑check them.
- **Android parity:** whatever the §3 root cause turns out to be will likely require an Android build
  bump (or a backward‑compat shim) so the community's current clients render new‑format posts.

---

## 5. Technical reference

- **Community relay (onion):** `ws://3uuljqeievngydytuwjxviz4wjf3pjajqpxjv722pnjtbym5jq7iayyd.onion`
  (khatru). Reached only via Tor v3 onion **client‑auth** (`ONION_CLIENT_AUTH_ADD <host>
  x25519:<base64>` — the join code carries the key in **base32**; convert base32→32 bytes→base64).
- **Community key** (the membership secret that decrypts blind‑post attribution): carried in the v2
  join code's `ck` field (base64, 32 bytes), stored per‑community in `EnrolledCommunity.communityKey`,
  loaded to memory by `AppRuntime` (`setActiveCommunityKey`). Shared by all members.
- **Relay `stiq-capabilities` (from NIP‑11):** `blind_required: true` (posting needs a blind token);
  `pow` map `{dm:20, enroll:12}` — **kind‑1 notes need no PoW**; `auth_required:false`,
  `payment_required:false`; `max_content_length 524288`. Posting is gated by the **blind token**, not
  PoW/payment/AUTH.
- **Organizer config docs** (kind‑30078 by `4e9c60b4…`): `stiq:post-rules`, `stiq:tag-policy`
  (`ct:["general"]`, max 2 topic tags), `stiq:labels`, `stiq:limits`, `stiq:content-epoch`,
  `stiq:community` (`nm:"BKF"`), etc.
- **Blind attribution** (`blind/attribution.ts`): a post is signed by a throwaway key; `stiq_attr` is
  a NIP‑44 (community‑key) ciphertext of an attestation event signed by the member's real key,
  binding the throwaway pubkey. `parseAttribution` succeeds iff it decrypts + `verifyEvent` passes +
  the `bind` tag equals the post's signer.
- **Diagnostic tooling** (session scratchpad — Tor control + SOCKS5 + WebSocket + Nostr, all reusable):
  `relay_verify.py` (fetch by `--event-id`), `relay_verify_content.py` (match by `--match` substring,
  stays live past EOSE), `dump_posts.py` (dump recent events), `org_dump.py` (dump one author's
  events), `nip11_fetch.py` (NIP‑11 over Tor). Set
  `DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer` so `xcrun simctl` resolves.

---

## 6. Commit map (on `master` after the merge)

```
7abc720  Merge: iOS build — Tor-over-Nostr client + Dynamic Island layout pass
1e5b254  fix(ui): pad MainScreen overlays by the measured top inset (Dynamic Island) — WORKING overlay fix
0e5eb87  fix(ui): render MainScreen overlay headers under the Dynamic Island — SafeAreaView wrap (inert at runtime; superseded by 1e5b254)
b4c4a0f  fix(ui): render full-screen modal headers under the Dynamic Island
69220eb  fix(ui): render the Notifications header under the Dynamic Island
d7150d8  fix(ios): register onion-auth at runtime + route join links post-enrollment + get-random-values 1.11.0
ae645c5  iOS Tor: fix connect + bootstrap so direct Tor actually reaches 'connected'
edbfb44  iOS: complete the native port — Tor-only client builds, links & tests green
```

---

## 7. Gotchas & lessons (so the next person doesn't relearn them)

- **RN core `SafeAreaView` nesting:** a `SafeAreaView` nested inside another `SafeAreaView` gets a
  **0** inset on iOS. It works for `<Modal>` bodies (separate VC) but **not** for `position:absolute`
  overlays under the root `SafeAreaView`. Measure the inset and pad, or un‑nest.
- **Tor one‑start invariant:** Tor starts **once per process**. A JS "Reload" (RN dev menu / Fast
  Refresh full reload) re‑runs Tor init → SIGABRT. To pick up JS changes, **relaunch the app**
  (`simctl terminate` + `launch`), never "Reload".
- **Metro cache staleness:** Metro's file watcher can miss programmatic edits; a fresh app launch may
  serve a stale module. When in doubt, restart Metro with `--reset-cache` and relaunch.
- **iOS Simulator text entry:** with the hardware keyboard "connected," synthetic keystrokes and ⌘V
  don't reach RN fields; disconnect it (I/O ▸ Keyboard) and tap the on‑screen keyboard, or set the
  pasteboard with `xcrun simctl pbcopy`. The post composer is a rich‑text editor that suppresses the
  Paste menu.
- **Screen capture:** computer‑use screenshots can intermittently fail (`SCContentFilter`); `xcrun
  simctl io <udid> screenshot` captures the simulator directly and is more reliable.
- **Relay reach ≠ feed visibility:** proving a post is on the relay and served to a raw subscriber is
  **not** proof it renders in another member's app. Always verify at the app/render layer for
  "reaches everybody" claims.
