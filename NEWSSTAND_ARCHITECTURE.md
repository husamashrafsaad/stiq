# STIQ Newsstand — Device Architecture (v1 scope: viewer + UI/UX + security limits)

> Grounded against the codebase (3-explorer fan-out), the authoritative design handoff
> (`Downloads\Stiq Design System(1)\design_handoff_newsstand\` — `README.md` + `BACKEND.md`),
> and two adversarial reviews (5-lens: silo-escape/anonymity/transport/relay/handoff, 41
> findings → 27 survived; then a bundle-only + WebAssembly security/fidelity pass).
>
> **Content model: BUNDLE-ONLY.** Every issue is a full local web experience (HTML/CSS/JS +
> **WebAssembly**) rendered in the hermetic viewer. There is **no lightweight text tier**.
> "Letter" is a product metaphor, not a rendering tier.

## 0. What this document covers

The Newsstand turns STIQ into a general-audience zine reader: **publications** (signing
identities) put out **issues** (full web experiences); a reader — *including one in no community
at all* — subscribes locally, issues arrive slowly in the background, and each renders locally
inside a sealed one-way silo. The strategic payload is **deniability**: STIQ is fully useful to
an ordinary reader, so a community member reading it looks like anyone else.

### In scope for this build (all on-device, consumer side)
1. **The issue viewer** — the hermetic offline silo that renders a downloaded issue bundle.
2. **The Newsstand UI/UX** — every surface in the handoff (welcome/fan-hero, doormat/seal,
   stand + gestures, details sheet, reading view, archive, Newsstand Mode, reader-only boot).
3. **The security limitations** — everything that makes the silo one-way and the app deniable
   at rest, plus byte-frugality enforcement on the reader.

### Explicitly OUT of scope here (built later, not on device)
Issuing/authoring, packing, signing, hosting, upload, and the **transport/discovery
mechanism**. Per the product owner: *issues are not published through the community-event
mechanism, and issuing does not happen on device.* The device is a pure **consumer** — given an
issue, it verifies, stores locally, and renders. §8 lists the parked work and the invariants we
pin now so the later transport side can't reintroduce a leak.

Consequence: the whole chunk-over-relay transport an earlier draft proposed — slicing megabytes
into sub-64KB relay events, a `RelayClient` ingest-sink, world-open relay-as-CDN, issuer
allow-lists — is **not built now**. It lived entirely on the issuing/transport side.

---

## 1. The five pillars → where each is enforced

| Pillar | Enforced by |
|---|---|
| 1. Slow background download; viewable only when fully ready | Ready-gate: an issue is openable only when its bundle bytes are complete **and** verified (sha256 + issuer signature). Until then the stand shows the procedural cover + a "preparing" overlay. **Now universal — every issue is a bundle, so every issue passes through this gate.** Fetch itself is stubbed now (§8). |
| 2. Renders from local storage, never a server | The viewer serves **only** from the on-device verified bundle via `shouldInterceptRequest`; `setBlockNetworkLoads(true)`. No origin the issuer names can reach the network (§4). |
| 3. Siloed to a point of no return — data in, nothing out | Native fail-closed egress (§4.2) + **no content→app channel at all** for issuer JS/WASM (§4.4). The exit gesture is handled *natively*, so issuer code has no channel to reach the app. |
| 4. Client enforces byte-frugality on issuers | Ingest caps (bundle size, decompressed size, entry count, per-type asset caps) + zip-bomb guard (§5), applied to **100% of issues**. A bundle that violates them never becomes "ready". |
| 5. Total expressive freedom inside the silo | The viewer runs arbitrary HTML/CSS/**JS/WASM**, custom fonts, hi-res images, animation, interactive graphs — the sandbox constrains *egress and persistence*, never expressiveness (§4). |

---

## 2. Consumer data model (device side)

An **Issue** as the device sees it — independent of how bytes arrive. Every issue is a bundle;
the schema has **no** text tier and **no** bundle-presence router.

```
Issue {
  id            // sha256 of the signed manifest payload
  issuer        // publication pubkey (npub in UI); signature verified before honoring
  published_at
  label         // issuer's own numbering: "Issue #4", "№ 12", "Dispatch 02"
  title, dek
  about?[]      // details-sheet blurb (manifest metadata; README §4 "From <issuer>") —
                //   NOT the prose. The prose lives inside the bundle.
  tag?          // issuer-DECLARED freeform chip, rendered verbatim: "◷ 9 min" | "✷ interactive"
                //   (the client cannot measure read-time of an opaque bundle — never computed)
  cover         // { template ∈ {starfield, mast-photo, numbers-station, almanac, tape,
                //     plain-letter}, params:{…} } — procedural, renders with NO download (§3)
  transport     // DECLARED attribute: 'onion' | 'clearnet' | both → 🧅/🌐 chip + archive filter
  prominence?   // { period: 'week'|'month', period_key } — issuer's pick-of-period
  bundle        // REQUIRED: { size, sha256, entry:"index.html" }  — the web experience
  sig
}
```

Notes:
- **`bundle` is required**; there is no inline `body[]`, no `theme` field (per-publication
  reading theme — fonts, palette, type — now lives *inside* each issuer's bundle CSS, which
  pillar 5 already grants them).
- **`about[]` is retained** and is distinct from the deleted prose: it is the short details-sheet
  blurb, not the issue's content.
- **Cover is procedural** — a *named template + params*, never issuer-supplied HTML. A fixed
  template registry is not an injection surface; issuer-keyed markup would be. The 6 prototype
  covers map to the 6 templates (Aphelion→starfield, Nightjar→mast-photo, Cold
  Harbor→numbers-station, Rootwork→almanac, Static Fuzz→tape, The Quiet Post→plain-letter).

### Issue source is pluggable (fetch is stubbed now)
The viewer, store, verification, and all UI render from **local storage** regardless of where
bytes came from (pillar 2). One seam:

```ts
interface IssueSource {
  listPublications(): Promise<Publication[]>;
  syncManifests(pubs: Publication[]): Promise<Issue[]>;   // metadata + cover (no body)
  fetchBundle(issue: Issue, onProgress): Promise<void>;    // bytes → BundleStore, verify. Runs
                                                           //   for EVERY issue, not optionally.
}
```
- **Now:** a `FixtureIssueSource` backed by the prototype's `covers.js` metadata **plus a real
  bundle fixture per fixture issue** (~15) — because there is no inline-text fallback, the
  fixtures must be actual web bundles. This is a materially larger fixture task than hand-building
  a couple of demos, and it is on the critical path: it is what the viewer renders against.
- **Later (§8):** a `TorIssueSource` over the real separate (non-community, non-relay) mechanism,
  dropped in behind the same interface. Nothing above the seam changes.

---

## 3. Local store (community-independent, encrypted, duress-wiped)

Per `BACKEND.md §7`, subscriptions / pace / read-state / prefs **never leave the device**. The
review adds a hard **at-rest** requirement (device seizure is the deniability threat):

- **All newsstand state is encrypted at rest in the existing SQLCipher store**
  (`client/src/nostr/sqliteFactory.ts`, key in the Keystore secure store) — never plaintext
  `AsyncStorage`, never a plaintext filesystem bundle directory. State: `subs{issuer→bool}`,
  `cadence{issuer→'latest'|'weekly'|'monthly'}`, `read[]`, `readAt{}`,
  `prefs{retention, autodl, onionOnly, notify, nsMode}`, `visited`, `joined`, downloaded issue
  manifests + covers + **bundle bytes**. Storing issues encrypted means **there is no plaintext
  issue directory on disk to enumerate**.
- **Enroll newsstand state in the duress wipe** (load-bearing): extend `performDuressWipe`
  (`client/src/lock/duress.ts`) via its `cacheFile`/`extra` hooks (`AppRuntime.ts`) so the duress
  PIN drops the newsstand key and deletes its data alongside the community cache.
- Namespace: the existing zero-community DB path (`SwappableEventStore` with `cid = null`,
  `AppRuntime.swapActiveStore`) already exists and no-ops cleanly — the newsstand store lives
  here, independent of any community.

**Retention is the primary storage control (not housekeeping).** Every issue is now MBs (≤8 MB),
not KB text — `subscriptions × issues × ≤8 MB` blows past device budgets fast. Archived bundles +
cover data are deleted at `readAt + retention` (1w/1m/6m/1y/forever); keep a minimal tombstone
(id, issuer, title, date) for the archive grid's "expired" state; never silently re-download. The
**retention clock governs, not the count-based 3000-event prune**. Consider a lower default
retention given 100% bundles, and choose defaults against the storage-pressure math above.

---

## 4. The hermetic viewer — `StiqIssueView` (the one and only render path)

A **new native Android ViewManager** wrapping a raw `android.webkit.WebView` subclass — **not**
`react-native-webview`. Rationale (confirmed by exploration): the RN component always injects its
`ReactNativeWebView` bridge object and can't swap `WebChromeClient` from JS; a truly one-way,
bridge-free silo needs the native view. Follow the zero-dep module pattern of
`StiqAudioModule` / `NoCabViewManager` (registered in `MainApplication.kt`).

Because the feature is bundle-only, this viewer is on the critical path for **every** issue —
there is no "safe text tier" fallback, so its full posture below is non-negotiable before any
issue can ship. The guarantee that "nothing crosses out" is **native and layered** — no single
WebView control is sufficient, because Service Workers, WebRTC, and WebSocket/WebTransport each
bypass the obvious ones.

### 4.1 Local-only loading (pillar 2)
- `setBlockNetworkLoads(true)` — the WebView cannot touch the network at all.
- `WebViewClient.shouldInterceptRequest` serves **only** from the verified bundle zip under a
  synthetic per-issue origin `https://<issueId16>.issue.stiq/` — correct bytes + mime, and a
  strict CSP header on HTML responses. Anything outside the bundle returns an explicit **blocked**
  `WebResourceResponse` — **never `null`** (null would let the platform try the network).
- **CSP on every HTML response (WASM-enabled):**
  ```
  default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval';
  style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:;
  media-src 'self' blob:; connect-src 'self'; worker-src 'none'; form-action 'none';
  base-uri 'none'
  ```
  `'wasm-unsafe-eval'` is the **tighter** of the two WASM-enabling tokens (shipped
  Chrome/WebView M97, Jan-2022; the target's auto-updated System WebView is far past this). It
  permits **only** `WebAssembly.compile/instantiate` (incl. streaming). It does **NOT** enable
  `eval()`/`new Function()` — those need the strictly-broader `'unsafe-eval'`, which we do **not**
  add. Capability-wise nothing new is granted: `'unsafe-inline'` already lets the issuer run
  arbitrary JS; WASM adds arbitrary **compute**, not new reach. The `.wasm` fetch for
  `instantiateStreaming` is same-origin, served from the bundle, allowed by `'self'` — no hole.
  CSP is **belt, never the guarantee**.

### 4.2 Egress closed on every path (pillar 3)
- **HTTP(S)** — closed by §4.1 (`shouldInterceptRequest` + `blockNetworkLoads`).
- **Service Worker path** (separate — SW fetches bypass *both* `shouldInterceptRequest` and
  `blockNetworkLoads`, default ALLOW): CSP `worker-src 'none'` **plus** a process-global
  `ServiceWorkerController.setServiceWorkerClient(...)` returning a blocked response. SW
  registrations + CacheStorage are purged at close (they survive `WebStorage.deleteOrigin`).
- **UDP / bypass APIs closed by API-removal, not CSP or the network layer.** WebRTC ICE/STUN/TURN
  egresses over clearnet ignoring the proxy and Tor; **WebSocket** handshakes are not seen by
  `shouldInterceptRequest`; **WebTransport** rides HTTP/3 over QUIC/UDP and can bypass the proxy
  like WebRTC. Whether `blockNetworkLoads` reliably stops these is version-dependent — exactly the
  single-control reliance we distrust. So the every-frame prologue removes them at the JS API
  surface (which WASM must also traverse — a `.wasm` module referencing them finds them
  `undefined`):
  > A document-start prologue (`WebViewCompat.addDocumentStartJavaScript`, all origins) deletes/pins
  > `RTCPeerConnection` & family + `getUserMedia` + `sendBeacon`, **and `WebSocket`, `WebTransport`,
  > `EventSource`, and `caches` (CacheStorage)** — AND patches `Node.prototype.appendChild`/
  > `insertBefore` to scrub any iframe's `contentWindow` the instant it is attached, closing the
  > create-child-frame-then-read-`contentWindow.RTCPeerConnection` bypass. There is **no reliable
  > public native WebView API to disable WebRTC**, so this prologue IS the control (not a mere
  > backstop); an `onPageStarted` `evaluateJavascript` fallback covers builds without the
  > document-start feature. Because the prologue is load-bearing and a determined bypass may remain,
  > the on-device egress test (§9.3) is **mandatory before shipping to the deniability audience.**
  > (Worker scopes are moot — `worker-src 'none'`.) Land this **before** enabling WASM.
- **Navigation / scheme escape:** `shouldOverrideUrlLoading` denies everything except in-origin
  navigation (blocks `intent:`, `tel:`, `mailto:`, `market:`, external http, custom schemes);
  `setSupportMultipleWindows(false)`.
- **Permissions / downloads:** `onPermissionRequest` → deny all; `onGeolocationPermissionsShowPrompt`
  → deny; `mediaCapturePermissionGrantType='deny'`; `geolocationEnabled=false`; `DownloadListener`
  → no-op; `setSafeBrowsingEnabled(false)` (no GMS phone-home).

### 4.3 Per-issue isolation + ephemeral storage + threading
- The synthetic per-issue origin gives browser-grade storage partitioning between issues
  (localStorage/IndexedDB keyed by origin) — one issue cannot read another's storage.
- Per-origin WebView storage **cannot** be brought under SQLCipher/duress-wipe, so it is treated
  as **ephemeral**: provision the view with no-persistence/`incognito` semantics and wipe
  `WebStorage.deleteOrigin` + SW registrations + CacheStorage **at close**, not merely at
  retention. Seizure then yields no per-issue DOM-storage dossier.
- **WASM single-threaded only in v1. Do NOT set COOP/COEP headers** on the synthetic-origin
  responses. Cross-origin isolation stays off, so `SharedArrayBuffer` is absent and threaded
  (`-pthread`/emscripten) bundles fail at SAB construction **by design** — least-capability over
  convenience. The Spectre/SAB timing-side-channel risk is moot anyway (no network to exfiltrate
  to; each issue is its own origin with no cross-origin content). Revisit `COOP: same-origin` +
  `COEP: require-corp` (trivially satisfied — every subresource is same-origin) only if a concrete
  issuer needs pthreads; it is a one-line-per-header change.

### 4.4 No content→app channel (stronger than SafeWebView)
Our content is **untrusted issuer code**, so — unlike SafeWebView (which uses `onMessage` for
password autofill) — the issue viewer binds **no `onMessage` to any app capability**, sets **no
`addJavascriptInterface`**, and installs **no `WebMessageListener`**. The default
`WebChromeClient`/`WebViewClient` callbacks that *are* content→app channels are neutralized via a
hardened native `WebChromeClient`: `onJsAlert/Confirm/Prompt` → cancel + return true;
`onConsoleMessage` → drop (never logcat); `onReceivedTitle` → ignore; `onJsBeforeUnload` →
cancel. **The exit gesture is detected natively** inside the view (pull-down only when
`getScrollY()==0`, 0.55× damping, commit past 140px — handoff §5), emitting a close event to the
RN chrome from touch geometry alone — issuer JS/WASM never participates and cannot influence the
close-event payload. A value a WASM module fingerprints has **no JS-reachable sink**: it can only
touch per-origin storage (ephemeral, wiped at close) and has nowhere to send it.

---

## 5. Byte-frugality, ready-gate & runtime bounds (pillar 4 + 1, now universal)

Enforced at **ingest** (a violating bundle never becomes "ready") and at **open** — on **100% of
issues** (there is no minority text path anymore; pillar 4 is on the whole feed's hot path):
- Bundle total-size cap (default **8 MB** — sized for a single Tor circuit; do not add parallel
  circuits, they widen the fetch fingerprint).
- **Zip-bomb guard:** decompressed-size cap + entry-count cap when opening the zip; abort if
  either is exceeded.
- Per-asset-type caps (images, fonts) and a WOFF2-only font rule (issuer reading-body faces ship
  inside the bundle as WOFF2), mirroring existing per-type media caps (`pictureRules.ts`,
  `voice.ts MAX_VOICE_BYTES`).
- These are the **reader's** defense; the device never trusts the eventual issuer packer (§8) and
  re-checks on ingest.

**WASM runtime cost is NOT covered by file-size caps.** A ~20 KB `.wasm` can `Memory.grow`
toward the wasm32 4 GiB ceiling to OOM the renderer, or peg the main thread in a busy loop — and
no CSP/WebView setter caps WASM linear memory. The real bound is Chromium's multiprocess model:
Android System WebView runs content in a **separate sandboxed renderer process**, so an OOM/crash
kills only that renderer, *provided we handle it*:
- Add `WebViewClient.onRenderProcessGone` (API 26+) to **fail closed** — tear down the view and
  return to RN chrome on renderer death instead of crashing STIQ.
- **The native pull-down/close path must be independent of renderer responsiveness** — a native
  escape hatch even when JS/WASM spins; the close path must not `await` any renderer callback.
- Optional: a native watchdog force-closing an unresponsive view.
- Runtime OOM/CPU is an **accepted, sandbox-bounded issuer bug — not an egress risk** (§9).

**Ready-gate + "preparing" state is now the dominant path (net-new UI the prototype lacks —
its letters were instant on signature-verify).** Every issue requires full download + sha256 +
signature verify before it is openable:
- **Hold-to-open** (README §3, 1.3s radial ring) fires **only when the issue is ready**. Before
  ready it shows a **"preparing" overlay on the procedural cover** (stand + fan-hero) with
  download/verify progress — it never fires a fetch.
- **Filing** (swipe-←, "File this letter away") is metadata-only and stays available pre-ready.

---

## 6. Newsstand UI/UX (per handoff, high-fidelity)

Recreate the prototype pixel-for-pixel in the STIQ RN stack, mapping tokens onto STIQ's dark
surfaces. `design_files/newsstand/app.js` is the **behavioral spec** — every gesture threshold,
transition, and copy string is intentional.

- **Boot / entry (one component, one predicate).** Extend `client/src/app/route.ts`
  `resolveScreen`: `if(!enrolled) return readerOnly ? 'newsstand' : 'onboarding'; if(locked &&
  pinEnabled) return 'lock'; if(nsMode) return 'newsstand'; return 'feed'`. A single
  `<NewsstandHome>` serves both the pre-join (reader-only / no-community) path **and** the
  Newsstand-Mode boot path — never two divergent surfaces (honors `BACKEND §7.5`: Newsstand Mode
  changes only the boot surface, adds no second data path). `readerOnly` is a pure persistence
  flag; no keys are generated, `isEnrolled()` stays false. Mount in `AppShell.tsx` as a peer of
  `OnboardingScreen`; keep "Register to a community" reachable from it.
- **Enrolled entry:** doormat card (first visit; time-aware title "Tonight's/Today's post" from
  device clock) → collapses to the header **seal** with count badge on later visits.
- **Welcome / fan hero:** greeting + mono dateline + 5-cover fan (center = newest pending;
  positions alternate 0,−1,+1,−2,+2), tap anywhere → stand. **Renders from procedural covers
  only** (§3) — instant, before any bundle download.
- **Stand (full-bleed):** procedural cover per publication; gestures exactly per handoff — tap→next
  (wrap), hold 1.3s→open (only when ready; radial ring after 7%, haptic on fire), swipe←→file
  (track finger, commit past −110px), swipe↑→details sheet, swipe↓→feed (heavy: 0.42× damping,
  commit past 210px). Android back = pull-down semantics (return, never file).
- **Details sheet:** issuer + "letter N of M", title, meta line (label · date · 🧅/🌐 declared
  transport chip · relay count · issuer-declared `tag` · ✓ npub signature = a real verification
  result). Consider surfacing **bundle download-size** here (read-time can't be computed for an
  opaque bundle). "From \<issuer\>" `about[]` paragraphs, then **"File this letter away"** (the
  only file control in the reading flow; metadata-only, available pre-ready). Filing is the
  **only** state transition and always an explicit gesture.
- **Reading view:** **always → `StiqIssueView`** (one unconditional open; no router branch). The
  per-publication reading theme (bg/palette/type/fonts) lives inside the issuer's bundle. Exit is
  **only** pull-down from the very top (drag begins only at `scrollTop ≤ 0`; 0.55× damping; commit
  past 140px), handled natively. No back/file control inside a letter; leaving never files it.
- **Archive:** slides in from right; tabs **Letters** (filter chips All/🧅/🌐/per-pub, 2-col cover
  grid rendered from procedural covers, expiry + "unsubscribed" flags), **Subscriptions** (per-pub
  block + Updates **pace** row Latest/Weekly/Monthly), **Settings** (Newsstand Mode; Keep-downloads-
  for retention chips; Auto-download; Fetch-over-onion-only; New-letter notifications; "settings
  live only on this phone" footnote).
- **Fonts bundled, never fetched — scoped to cover + chrome.** Archivo Black, Archivo Narrow,
  Libre Baskerville, Space Mono ship as RN-linked APK assets (`react-native.config.js`) — they
  render the **procedural covers** (`covers.css`) and mono chrome (datelines/signatures). The
  prototype's Google Fonts `<link>` must not survive porting (a fetched font is both a phone-home
  and a byte-frugality violation). Reading-body faces an issuer wants ship **inside the bundle**
  as WOFF2 (§5), not as client assets.
- **"Letter" is a product metaphor, not a rendering tier.** README copy ("letter N of M", "N
  letters filed", "The doormat's clear.", README §5 title) is kept verbatim; every "letter" is a
  downloaded web experience. README §5's body spec (org line, h1 30px, italic dek, hairline rule,
  two paragraphs, ❦ finial, mono signature) is **an example an issuer's bundle template may
  follow**, not a client renderer. The only part of §5 that is a client/native control is the
  pull-down-from-top exit (§4.4).

### Stand selection — a pure, unit-tested function (`BACKEND §4`)
One slot per subscribed publication, max 5, newest-first. Candidates = unread issues of that
issuer; `pace=latest`→newest; `weekly`→newest with `prominence.period=='week'` (fallback: if the
issuer's declared cadence is no more frequent than weekly, newest unread); `monthly`→analogous.
Refinements from review:
- **Cadence order:** weekly < monthly < seasonal < irregular; the fallback fires when declared
  cadence is *no more frequent than* the reader's pace, so seasonal/irregular issuers deliver
  newest-unread rather than starve. Plus the time-fallback: a full pace period elapsed with unread
  candidates and no marker ⇒ deliver newest.
- **Effective prominence:** index `prominence` amendments by referenced issue-id; take the newest
  **signature-verified** marker (inline or amendment) by `published_at`; apply before selection;
  reject unverified (`§7.4`).
- **Total-order tie-break:** `newest()` breaks `published_at` ties by lowest event id
  (lexicographic) — deterministic; unit-test the equal-timestamp collision.

---

## 7. Security invariants (the "limitations in place")

Assert these with tests; they are the spec, not aspirations.

1. **Egress-closed** rests on three independent native controls — (a) fail-closed loading
   (`blockNetworkLoads` + non-null blocked `shouldInterceptRequest`), (b) a *separate* Service
   Worker controller block, (c) API-removal in every frame of WebRTC **+ WebSocket + WebTransport
   + EventSource** — **not** on CSP, not on any one of them alone. Test: a fixture whose network
   calls originate from a `.wasm` glue module is blocked **identically** to the JS fixtures.
2. **No content→app channel** for issuer JS/WASM: no `onMessage` capability, no
   `addJavascriptInterface`, hardened `WebChromeClient`; the exit gesture is native. Test: a
   bundle cannot influence the native close-event payload.
3. **Opening performs no network I/O.** A ready bundle is read from local storage only. No fetch
   is ever coupled to the open gesture (that would be a timestamped read receipt). "Auto-download
   off" is a *scope reduction* (how many bundles the batched/jittered background sync prefetches),
   **never** a fetch on hold-to-open. This resolves the `BACKEND §6` vs `§7.3` conflict — pin it
   before the §8 fetcher is built. (Enforced once §8's fetcher lands; invariant now.)
4. **No read receipts, ever.** Issuers cannot distinguish delivered / opened / filed.
5. **Signatures verified before honoring** an issue or a prominence amendment; the ✓+npub line is
   a real verification result. Bundle integrity = sha256 against the signed manifest.
6. **At rest:** all newsstand state encrypted (SQLCipher) and enrolled in the duress wipe;
   per-issue WebView DOM storage ephemeral (wiped at close). Seizure yields no reading dossier.
7. **Covers are procedural** (named template + params), never issuer HTML — no cover injection
   surface. **No stand surface (stand, fan-hero, doormat, archive) is ever gated on a bundle
   download**; they render entirely from signed manifest metadata (the `cover{template,params}`
   is the only issue content that renders pre-download).
8. **WASM is single-threaded, no COOP/COEP**; renderer OOM/crash fails closed via
   `onRenderProcessGone`; the native close path is independent of renderer responsiveness.
9. **Newsstand Mode / reader-only add no second data path** — boot-surface + persistence flag only.

---

## 8. Parked for the issuing/transport build (with invariants to preserve)

Not built now; pinned so the later side can't reintroduce a leak:

- **Transport is separate from community events.** Issues do **not** ride the khatru
  relay/event/blind-token pipe. The device consumes them via the `IssueSource` seam (§2). When the
  real source is built, the review's transport findings apply:
  - **Author-scoped fetch invariant:** any content-addressed fetch must carry
    `authors:[issuerPubkey]` (from the signed manifest), never a tag-only `#x` (pollutable —
    anyone can publish an event bearing a victim's hash to force a poison download).
  - **Batched + jittered + per-issuer-circuit** sync (`IsolateSOCKSAuth`); never a per-subscriber
    unique hash-set or per-subscriber relay code (either turns the fetch into an identity canary).
  - **Onion-only** honored as a hard rule (surface staleness rather than violate).
  - **Reusable infra found:** `client/src/media/torHttp.ts` (`torFetch` — the one sanctioned
    Tor-only HTTP path, per-request circuit isolation, size cap, no Referer/Cookie) and the
    dormant Blossom blob path (`media/upload.ts`, `nostr/imeta.ts`, `MEDIA_BLOSSOM_ENDPOINT`) are
    the natural bones for a content-addressed, non-relay **download** side.
- **Issuing/authoring/packing/signing/hosting** — off-device tooling; the device never trusts it
  and re-verifies everything (§5, §7.5). The packer will pre-enforce byte-frugality, but the
  device re-checks on ingest regardless.
- **Relay/distribution concerns** (issuer allow-list, orphan-chunk GC, anonymous read budget,
  shared-vs-dedicated relay pools as a subscription oracle) — all live with the transport build.

---

## 9. Residual risks accepted in v1

1. **Cross-cycle intersection attack** — circuit isolation + jitter don't hide day-over-day
   subscription-set recurrence to a relay coalition. Structurally mitigated (single active
   community today); future guardrail = independent per-community randomized poll phase. (Applies
   once §8 fetch lands.)
2. **Destination-identity oracle** — Tor hides the client IP, not *which* hidden service was
   dialed; a small dedicated relay collapses the anonymity set. Mitigated by preferring shared
   multi-publication pools; surfaced in-UI where unavoidable. (Transport build.)
3. **WebRTC/UDP egress via a runtime-created iframe or a document-start injection race.** WebRTC
   ICE/STUN/TURN bypasses the proxy, `blockNetworkLoads`, and Tor, and CSP does not constrain it, so
   the every-frame + iframe-attach API-removal prologue is the ONLY control (there is no public
   native WebView WebRTC-disable API). The prologue scrubs the top window and each iframe on attach,
   but a document-start injection race or an exotic frame-creation path could still theoretically
   expose a fresh `RTCPeerConnection`/`WebSocket`. **MANDATORY before shipping to the deniability
   audience: an on-device egress test that (a) creates an iframe at runtime and reads
   `contentWindow.RTCPeerConnection`/`WebSocket`, and (b) does the same from a `.wasm` glue module,
   asserting both are `undefined`.** Accepted for now as the single most load-bearing on-device
   verification.
4. **Mid-session seizure** could image live WebView DOM storage before the at-close wipe. Now
   applies to **100% of reads** (no text-tier minority). Accepted; the at-rest dossier is still
   eliminated for the common case.
5. **WASM runtime OOM/CPU** — a bundle can peg or OOM its renderer; bounded by process isolation
   (`onRenderProcessGone` fail-closed + a renderer-independent native close path), not by
   file-size caps. Accepted as a sandbox-bounded issuer bug, not an egress risk.

---

## 10. Build order (in-scope work)

Bundle-only makes the hermetic viewer **load-bearing for every issue** — there is no safe text
fallback — so it moves onto the critical path.

1. **Consumer data model + `IssueSource` seam + `FixtureIssueSource`.** Signature/sha256
   verification + ready-gate. Encrypted store rows + retention sweeper. **Fixtures are real web
   bundles (~15), one per fixture issue** — larger than inline data, and the thing step 3 renders
   against; produce them early enough to feed the viewer.
2. **Stand selection** as a pure, unit-tested function (§6) — the algorithmic core, no UI.
3. **`StiqIssueView` native ViewManager — P0, gates the whole feature.** The hermetic viewer (§4)
   with its full security posture, including the WASM-enabling changes: `'wasm-unsafe-eval'` CSP
   (§4.1), the WebRTC/WebSocket/WebTransport/EventSource removal prologue (§4.2),
   `onRenderProcessGone` + renderer-independent native close (§5), and native pull-down exit.
4. **Newsstand UI/UX** per handoff (§6): welcome/fan-hero, doormat/seal, stand+gestures, details
   sheet, unconditional `StiqIssueView` reading view, the **"preparing" overlay + ready-gate on
   hold-to-open** (net-new, prototype lacks it), archive (3 tabs), Newsstand Mode, reader-only
   `route.ts` predicate.
5. **Duress-wipe enrollment** (§3) + security invariant tests (§7, incl. the WASM-egress and
   close-event-payload tests) + byte-frugality + runtime-bound handling (§5).
6. Device smoke: fixture bundles render (incl. a WASM fixture), silo egress verified blocked
   (JS + WASM paths), renderer-death fails closed, duress wipe clears newsstand state, reader-only
   boot works with zero community.

**Net posture vs. the two-tier draft:** structurally **simpler** (one schema, one renderer, no
bundle-presence router, and no unescaped inline-`body[]` HTML-injection vector), while every
security/UX guarantee (preparing-state, no-fetch-on-open, retention, viewer hardening) moves from
a minority onto the universal hot path. Deniability and attack-surface both improve; the cost is
that the viewer's correctness is load-bearing everywhere.
