# STIQ Launch-Performance Audit — 2026-07-04

Scope: what still makes STIQ heavy on **cold launch** (splash → lock/feed for an enrolled user) and
**fresh download** (install size + first run), after the 2026-07-03 efficiency audit. Produced by a
43-agent fan-out/verify/synthesize workflow (7 profilers × adversarial verification). 21 findings
survived verification; de-duplicated into 13 programming + 3 design items below.

## Honest magnitude framing (read first)

- **Cold Tor bootstrap (30–90s) dominates the fresh-download experience** and cannot be shortened
  without weakening the security model. The biggest fresh-download UX lever is therefore *perceived*
  progress, not raw speed (→ D1/D3).
- **newArchEnabled=false** ⇒ native module calls (keystore decrypts) dispatch **serially on the
  native-modules thread** even under `Promise.all`. Parallelization wins come from removing JS-side
  await/microtask gaps and back-to-back native dispatch — not true parallel decrypt. Real, but modest.

Nothing below weakens Tor, SQLCipher, blind-RSA, or blindness semantics.

## ⭐ Do these first (highest leverage)

1. **P1 — ABI splits / drop emulator ABIs** — the only *large* (tens of MB) fresh-download win.
2. **P2 — phase-split `init()`** so the lock screen paints after ~2 reads — biggest cold-launch TTI win.
3. **D1 — live Tor % in the feed offline banner** — turns a static "Offline — Tor unavailable" into
   visible progress during the unavoidable 30–90s bootstrap.
4. **P3 — parallelize the serial keystore/settings reads** in `init()` + `loadWorkspaceState()`.
5. **P6 — ship a real minified release APK** instead of the debug APK (several MB + removes native-lib
   extraction + drops the debuggable flag = a privacy win for a Tor app).

---

## Programming changes

| ID | Impact | Risk | File(s) | Change |
|----|--------|------|---------|--------|
| **P1** | HIGH (fresh-dl) | low | `android/gradle.properties:28`, `android/app/build.gradle` | ABI splits (`armeabi-v7a`,`arm64-v8a`); drop emulator-only `x86`/`x86_64`. Fat 4-ABI universal APK duplicates every `.so` (Tor, IPtProxy, SQLCipher+OpenSSL, Hermes, RN, svg) 4×. |
| **P2** | MED–HIGH (cold) | med | `App.tsx:1268,1377`, `AppRuntime.ts:760-876` | Split `init()`: phase 1 awaits only `pinEnabled`+`enrolled` → `emit()` → paint lock screen; phase 2 (fire-and-forget, like DM decrypt at :788-792) opens the store + hydrates. Branch on `pinEnabled===false` (feed is first screen → still hydrate first). |
| **P3** | MED (cold) | low | `AppRuntime.ts:771-776,854-876` | `Promise.all` the independent keystore reads. Keep `enrolled=await isEnrolled()` first (loadPubkey guards on it), and `outbox.reload → loadSentMessages` chained (reconciles vs `outbox.has()`). |
| **P4** | MED (cold) | low-med | `nostr/sqliteStore.ts` | Add a **per-kind** newest-N retention trim (feed-content kinds only; NOT kind-1059 wraps), run **after** first `emit()`. Store grows unbounded → `warmKind` JSON.parses every row on first paint, heavier with install age. |
| **P5** | MED (cold) | low-med | `feed/feed.ts:138,252`; `MainScreen.tsx:1194-1312` | (a) Make `postIdentifier` (bech32) lazy — computed per-post but only used on share tap. (b) Gate the 6 sub-screens at the call site (`{open && <X/>}`) so ~4000 LOC of discarded JSX + a RichEditor WebView aren't built on first paint. **Do NOT** cap `warmKind` (marks kind fully-warm → truncates votes/comments app-wide) or cap the feed query (ranking runs over the full set). |
| **P6** | MED (fresh-dl) | low-med | `android/app/build.gradle`, `proguard-rules.pro` | Real release: `shrinkResources true`, real keystore, `assembleRelease`. Add keeps: `org.torproject.**`, `IPtProxy.**`, `com.stiq.client.**Module`. Needs a fresh-enroll + Tor + feed smoke test — the release variant has never been built. |
| **P7** | LOW (fresh-dl) | low | `android/app/build.gradle`, `AndroidManifest.xml` | `packaging { jniLibs { useLegacyPackaging = false } }` so even a debug APK loads `.so` in place (no first-run extraction/copy). Auto-fixed by P6. |
| **P8** | LOW (fresh-dl) | trivial | `android/app/build.gradle:112` | `shrinkResources true` on release (folds into P6). |
| **P9** | LOW (both) | low | `src/polyfills.js:39` | Lazy `global.URL` getter (mirror the crypto.subtle one-shot getter below it). whatwg-url pulls a 260KB tr46 IDNA table JSON.parsed at launch; app parsers are string-based and never read `global.URL`. |
| **P10** | LOW (both) | low | `AppRuntime.ts:168` +45 sites | Codemod `import {nip19} from 'nostr-tools'` → `nostr-tools/nip19`. Barrel eval-runs every NIP + SimplePool/relay (~100KB) never used here. |
| **P11** | LOW (cold) | low | `AppRuntime.ts:857-858` | `publicKeyOrNull()` — one sk decrypt for both `enrolled`+`myPubkey` instead of two. Fold into P3. |
| **P12** | LOW (cold) | low | `communities/communityStore.ts` | `byId(activeCid)` avoids re-reading `ACTIVE_KEY` already cached at :807. Fold into P3. |
| **P13** | LOW (cold) | trivial | `nostr/sqliteStore.ts:68-84` | Lazy-init `_size` (drop `SELECT COUNT(*)` at open; `size()` has zero production callers). Fold into P3. |

## Design changes

| ID | Value | File(s) | Change |
|----|-------|---------|--------|
| **D1** | MED | `connection.ts:17`, `MainScreen.tsx:1275`, `AppShell.tsx:298` | Thread `torBootstrap` into MainScreen; show `Connecting through Tor · N%` in the offline banner for `starting-tor`/`connecting-bridge`. Keep honest flat wording for terminal offline. Signal already exists (drives onboarding's bar). |
| **D2** | LOW | `SplashScreen.tsx` | Subtle liveness motion (slow accent-dot pulse) via `Animated` **useNativeDriver:true** — JS thread is blocked during init, so a JS-driven animation would stutter. Perceived-perf only; doesn't reduce TTI. |
| **D3** | LOW | `feed/components/FeedList.tsx:116` | Connection-aware empty state: 3–4 **static** dimmed PostCard silhouettes while `!connected` + empty cache (fresh download), honest copy once connected. Static, not shimmer (busy launch thread). |

## Notes / out of scope
- Cold Tor bootstrap (30–90s) is the true dominant fresh-download cost and is **untouchable** — D1/D3
  make the wait *feel* better.
- P2 has the most surface area (reorders when the store opens vs first paint) — safe as specified
  (identity/wallet rebind stays phase 1, locked UI stays locked) but warrants the most review.
- P6 has never been exercised (release always signed with the debug keystore) — smoke test required.
- Already in place (not re-reported): memory-first store, `_feedCache`/`_itemCache`/`_npubCache`,
  per-kind index, deferred DM decrypt off first paint. P4/P5 are about the *first* warm/build cost the
  warm-once design did not bound.
