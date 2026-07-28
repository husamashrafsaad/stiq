# Warm-state audit — Arti guard/consensus persistence (2026-07-27)

Closes audit finding 0.1's warm-state bullet from `BEST_PRACTICES_GAP_AUDIT_2026-07-27.md`. **This
document is READ-ONLY analysis — no code was changed.** Every claim below cites `file:line`. Where I
could not settle something from source alone, I say so explicitly and name the exact command that
would.

---

## 0. Verdict up front

**Warm state is currently ACCIDENTAL, not deliberate — but it happens to work.** Nobody chose the
directory Arti's state lives in *for persistence reasons*; `getDir("ArtiState", MODE_PRIVATE)` was
picked because it's an app-private path Kotlin can resolve synchronously
(`StiqArtiModule.kt:136`), and it turns out to land in the correct (persistent, non-backed-up)
storage tier by luck of Android's defaults, not by any comment or test asserting that tier matters.
The `bootstrapTimeoutMs` comments in `App.tsx` are the only place in the repo that treat
warm-vs-cold as a first-class distinction, and even those exist to size *timeouts*, not to reason
about *where the cache lives or what could destroy it*. Nothing was found that deletes the directory
— that's good news for performance, but see §4 for why it's also an unreviewed privacy gap.

The measured delta is real and large: **~3.5s warm vs ~100s cold**, both captured on the same
device, in this repo's own comments (`App.tsx:668-676`, `HANDOFF_BEAT_BITCHAT_2026-07-27.md:17,299`).
Almost the entire "beat bitchat" story rests on the warm number. The cold number is what every
**upgrading existing user** will actually see on their first post-upgrade launch (§6) — that has not
been surfaced anywhere product-facing.

---

## 1. Where does the state directory live? (traced Kotlin → JNI → arti_start)

1. **Kotlin resolves the path.** `StiqArtiModule.kt:136`:
   ```kotlin
   val dataDir = reactContext.getDir("ArtiState", ReactApplicationContext.MODE_PRIVATE).absolutePath
   ```
   `Context.getDir(name, mode)` returns `/data/user/0/<pkg>/app_ArtiState` — a sibling of
   `files/`, **not** `cache/`. It is created once and is not evictable by Android's low-storage
   cache trimming the way `getCacheDir()` is. This is the "app-private Arti state root" comment at
   `StiqArtiModule.kt:132-135`.
2. **Marshaled into the JSON config.** `StiqArtiModule.kt:321`: `root.put("dataDir", dataDir)`.
3. **JNI/serde boundary.** `ffi.rs:59-62`:
   ```rust
   /// App-private dir for Arti's state/cache (guards, consensus). Resolved by Kotlin to
   /// getDir("ArtiState", MODE_PRIVATE). Arti REGENERATES this on first boot (see KEY_MIGRATION).
   #[serde(rename = "dataDir", default)]
   pub data_dir: Option<String>,
   ```
4. **Split into state/cache subdirs and built into the client config.** `lib.rs:786-809`:
   ```rust
   let state_dir = std::path::Path::new(data_dir).join("state");
   let cache_dir = std::path::Path::new(data_dir).join("cache");
   ...
   let mut builder = TorClientConfigBuilder::from_directories(&state_dir, &cache_dir);
   ```
   Both `state/` (guards, persisted state) and `cache/` (consensus, descriptors) are subdirectories
   of the **same** `getDir("ArtiState")` parent — i.e. **the same persistence tier**. The comment at
   `lib.rs:790-792` calls this out deliberately ("Keeping cache under the same app-private parent
   means Android's 'clear cache' cannot orphan the state half") but that reasoning is about Android's
   *user-facing* "Clear cache" button in Settings → Storage, not about OS-level cache eviction under
   storage pressure — `getDir()` output isn't subject to either.

**Verdict on Q1: `files/`-equivalent, persistent, not evictable under storage pressure.**
Confirmed-fine-as-is for the persistence-tier choice itself. Not "no-backup files/" specifically —
see §5 for why that distinction turns out not to matter here, and a hardening suggestion anyway.

---

## 2. Does it survive JS reload / process death / app upgrade?

- **(a) JS reload:** `libarti_mobile.so` is loaded via `System.loadLibrary` once per **process**
  (`StiqArtiModule.kt:87`, guarded by the `nativeLoaded` volatile at `StiqArtiModule.kt:75,84-97`),
  and the Rust side's live client lives in a process-global `Mutex<Option<Handle>>`
  (`lib.rs` — see `handle_slot()`, referenced at `lib.rs:765, 888, 950, 975`). A React Native JS
  reload (Fast Refresh / dev-menu "Reload") recreates the JS `ReactApplicationContext` and therefore
  a *new* `StiqArtiModule` Kotlin instance, but does **not** unload the `.so` or clear the Rust
  global — the TorClient a previous JS session started should still be alive underneath a reload.
  **However**, I found no code path that reconciles this: a fresh JS-side `TorManager` (recreated by
  `App.tsx`'s mount effect at `App.tsx:626`) starts from `state === 'disconnected'`
  (`TorManager.ts` constructor) and its next `connect()` will call `artiStart()` again while the old
  `Handle` may still be live, which is exactly the `ERR_ALREADY_RUNNING` case
  (`lib.rs:63: pub const ERR_ALREADY_RUNNING: i32 = -6; // a client is already live; stop first`).
  **This is UNVERIFIED — I did not find a test or comment addressing it either way.** It matters
  only for **debug/dev builds** with Metro attached; release builds ship a bundled Hermes bundle
  with no JS-reload affordance in the field (`client/CLAUDE.md` — release is the field build), so
  the blast radius in production is low. Command that would settle it: connect Tor on a debug build,
  trigger RN dev-menu "Reload JS", and grep logcat for `arti_start failed` / `ERR_ALREADY_RUNNING`
  immediately after.
- **(b) Full process death:** the on-disk `state/` and `cache/` directories are untouched by process
  death — they are regular files, not tmpfs. The *in-memory* reactor and `TorClient` are gone
  (nothing survives a killed process), but the **next** `arti_start` call reads the same
  `state_dir`/`cache_dir` off disk (`lib.rs:793-794,809`) and should resume from whatever guards/
  consensus were last persisted there. This is the mechanism the "~3.5s warm" number depends on
  (§6) — confirmed-fine-as-is in principle, but **not independently confirmed on-device** for this
  specific scenario (kill -9 the app, relaunch, time the reconnect) — see §6's command.
- **(c) App upgrade:** Android does not clear an app's private data directory on an APK update when
  the package name and signing certificate are unchanged. STIQ deliberately keeps the same debug
  keystore across releases specifically so updates "install cleanly over any previously distributed
  APK" (`client/CLAUDE.md`, "Field/distribution builds" section) — i.e. the same mechanism that lets
  updates install in place also guarantees `getDir("ArtiState")` is preserved across an update. No
  migration or first-run script touches it (`client/src/app/migration.ts` was grepped for
  `Tor|ArtiState|arti` and the only hit is an unrelated comment about the identity private key at
  `migration.ts:330`). **Confirmed-fine-as-is** for ordinary Arti→Arti version bumps.

  **The one upgrade that is NOT warm, unavoidably:** every user upgrading from a pre-Arti (C-tor)
  build to this branch's build hits a **guaranteed cold start**, because C-tor never wrote anything
  to `getDir("ArtiState")` — Arti's directory has never existed on that device before. This is
  already known and accepted by the team, in writing:
  `docs/ARTI_MIGRATION_DECISION.md:437-447`:
  > "A Tor **client** carries only **ephemeral** state — guards, consensus cache — which **Arti
  > regenerates on first bootstrap**... **Conclusion: no migration is required.** Arti simply
  > **cold-starts**, accepting a one-time slower first bootstrap (guard/consensus rebuild)."

  That one-time cost is exactly the measured ~100s cold path in §6, and it will hit **100% of the
  existing fleet** on their first launch of this build, with zero forewarning in the product UI.

---

## 3. Is the reactor long-lived, or rebuilt every foreground?

**Neither extreme.** Three distinct lifetimes are in play and the repo conflates them if you don't
read carefully:

- **Per app-foreground: reactor IS reused, deliberately.** `TOR_DORMANCY = true as boolean`
  ships on by default (`client/src/config.ts:94`). Backgrounding does **not** stop the daemon; after
  a 30s grace period `doEnter()` (`App.tsx:2887-2909`) calls `client.set_dormant(DormantMode::Soft)`
  via `arti_set_dormant` (`lib.rs:949-957`) and merely closes the relay socket — the `TorClient`
  itself, and therefore its guard manager / dirmgr / already-open circuits, is never dropped
  (`App.tsx:2876-2884`'s comment states this explicitly: "keep the daemon ALIVE (no
  manager.disconnect(), no stopService)"). On return to foreground, `exit()` (`App.tsx:2963-2992`)
  calls `torActive()` (native SIGNAL ACTIVE) only if it was actually dormant, and resumes the relay
  — no new `arti_start`. **This is the one place warm state is genuinely, deliberately exploited
  today**, and it is the reason a background↔foreground cycle within one app session is cheap.
- **Per OS-kill-while-backgrounded: reactor is rebuilt, and this is treated as the exceptional
  case, not the normal one.** Both the dormancy path's `doResume()` (`App.tsx:2949-2952`, "Daemon
  died while backgrounded (OEM kill): full cold reconnect cascade") and the legacy path
  (`App.tsx:1460-1477`, `if (!manager.isLive())`) detect this and fall through to `runCascade()`.
  Correct behavior, but it means an OEM-aggressive-killed background app (common on many Android
  skins) pays a **full cascade**, warm-from-disk at best (§2b) — not instant.
- **Per connect-attempt WITHIN a single cascade: reactor is torn down and rebuilt on every rung.**
  `lib.rs:864-866`'s own doc says so: "The caller's next act is almost always to start a new client
  on the same state directory (**the connect ladder does exactly that between rungs**)." Each rung
  (direct → obfs4 → …) is a full `artiStop()` (`lib.rs:871-942`, which aborts every tokio task and
  drops the client — this was the deliberate fix for the state-lock leak, see the `rt_slot()` doc at
  `lib.rs:105-120`) followed by a fresh `artiStart()`. The **directories on disk are untouched** by
  `arti_stop` (it only tears down the in-process reactor, never deletes files), so a second rung's
  `TorClientConfigBuilder::from_directories` call re-reads the same guard/consensus files — but it
  has to **re-open** the keystore, **re-build** the guard manager, and **re-run** dirmgr's warm-start
  logic from scratch each time, rather than reusing an already-warm in-memory `TorClient`.
  **UNVERIFIED whether this per-rung reopen cost is negligible (milliseconds) or material** — arti's
  own warm-start-from-disk cost was never isolated and measured separately from a full app-launch
  warm connect. Command that would settle it: force an escalation on a device with an already-warm
  `ArtiState/` (e.g. block UDP/TCP to the direct guard with `iptables`/a firewall profile so the
  `direct` rung's `DIRECT_REPROBE_TIMEOUT_MS` rung fails fast and falls to a bridge rung), and diff
  the bridge rung's own time-to-first-bootstrap-percent against a true cold start's.

**Answer to the literal question**: "one per daemon lifecycle" is **one per (start...stop) cycle**,
and those cycles are: one per app-session-that-stays-foreground-or-soft-dormant (good — reused), one
per OS-kill recovery (rebuilt, disk-warm), and — importantly — **one per ladder rung within a single
cold cascade** (rebuilt repeatedly, disk-warm each time but paying reopen cost repeatedly). It is
**not** one per every individual foreground event, which is the good half of the news.

---

## 4. Does anything delete or reset the state directory?

**No deletion path was found anywhere in the Kotlin or Rust source for `getDir("ArtiState")` /
`state_dir` / `cache_dir`.** Specifically checked and clean:

- No `deleteRecursively()`, `File(...).delete()`, or equivalent touching `ArtiState` anywhere under
  `client/android/app/src/main/java/com/stiq/client/*.kt` (grepped for
  `ArtiState|deleteRecursively|StiqArti` across that directory — only registration/loading hits).
- `arti_stop()` (`lib.rs:858-942`) tears down the in-process reactor only; it never touches the
  files on disk.
- `arti_set_dormant()` (`lib.rs:949-957`) only calls `client.set_dormant(...)`.
- The app's "Emergency kill switch" (Settings → Security, `SettingsScreen.tsx:85`) and the
  duress-PIN path both route through `AppRuntime.ts`'s `duressWipeTargets()`
  (`AppRuntime.ts:10832-10913`) and `wipeAllData()` (`AppRuntime.ts:10919-10938`). This wipe is
  **exhaustive on the JS/account side** — identity keys, community keys, per-slot caches, DM
  caches, drafts, and (relevant here) the **cached bridge list**: `AppRuntime.ts:10905-10910`
  explicitly clears `clearCachedBridges` / `clearAllNetworkClassBridges` ("Device-global Tor network
  memory... Erased here so a full reset leaves no trace of which transports/bridges reached the
  network"). **It does not touch the Rust-side `ArtiState/` directory at all** — no call into any
  Kotlin/Rust method that would delete `state/keystore` (which holds the restricted-discovery
  onion-auth private keys for every members-only community the device ever joined) or the guard
  state.
- `migration.ts` has no Tor-related migration step (grepped; only hit is an unrelated identity-key
  comment at line 330).

**Verdict on Q4: nothing wipes it — that's the accidental good news for warm-state, but it is a
CONFIRMED GAP relative to the wipe's own stated goal.** `wipeAllData()`'s doc claims "a true
fresh-install state" (`AppRuntime.ts:10813`) and the bridge-cache comment claims a full reset "leaves
no trace of which transports/bridges reached the network" (`AppRuntime.ts:10906-10907`) — both
claims are false as long as the onion-auth keystore and guard fingerprints in `ArtiState/state/`
survive a duress wipe. This is a **privacy finding adjacent to this task**, not itself a
warm-state-performance finding, but it belongs in the same patch plan below because the fix (a
"wipe Tor state" primitive) has to be built so it runs **only** on the duress/kill-switch path and
never on ordinary reconnects, or it would destroy the exact warm state this audit is about.

No "reset Tor" affordance, first-run migration, or dormancy handler that resets state was found
anywhere else.

---

## 5. Backup / data-extraction exposure

`client/android/app/src/main/AndroidManifest.xml:55`: `android:allowBackup="false"`, on the
`<application>` element that also declares `MainApplication`. `targetSdkVersion` is pinned at 34
(`client/android/build.gradle:6`, with an explicit guard at `build.gradle:52-61` blocking a bump to
35+ for unrelated foreground-service reasons). On Android 12+, `allowBackup="false"` disables **both**
cloud (Auto Backup / key-value backup) **and** the device-to-device "Copy your data" migration
feature — there is no separate `android:dataExtractionRules` needed to close the D2D gap when
`allowBackup` is already false; that attribute is ignored when backup is off. No
`fullBackupContent` / `dataExtractionRules` XML resource exists in the repo, which is consistent
with "backup is off entirely" rather than "backup is on with exclusions."

**Verdict on Q5: fine-as-is, confirmed.** `getDir("ArtiState")` is not literally
`getNoBackupFilesDir()`, but `allowBackup=false` makes that distinction moot for standard Android
backup — no cloud leak of guard identities, no restored-guard-state-on-a-different-device hazard via
that path.

One **suspected, low-priority hardening** worth flagging: this protection depends on a single
manifest attribute never regressing. An accidental `allowBackup="true"` in a future merge (a
dependency's manifest merge, or a well-meaning "let's back up drafts" change from someone unaware
this attribute is also gating Tor state) would silently start uploading `state/keystore` — onion-auth
private keys for every members-only community — to the user's cloud backup. Moving the directory to
`context.getNoBackupFilesDir()` would make that exemption independent of the manifest flag entirely
(defense in depth, not a fix for a currently-broken thing).

---

## 6. What is the measured delta, and how much of it is warm-cache-dependent?

Both numbers are captured **in this repo**, from the same on-device session (2026-07-27, Samsung S23
per `lib.rs:116`, device `R5CW41A60JP` per `HANDOFF_BEAT_BITCHAT_2026-07-27.md:25`):

- **Warm: ~3.5s.** `App.tsx:668-671`:
  > "Deadline for the 'warm' path (cached bridges + warm Tor dataDir). MEASURED (real device): a
  > genuinely warm Arti connect (directory already cached) finishes in ~3.5s"
  Also `HANDOFF_BEAT_BITCHAT_2026-07-27.md:17`: "**3.5 s warm connect** vs C-tor's documented 30–90
  s" — note the header itself calls it a *warm* connect; the C-tor comparison number (30-90s) is
  **not on a like-for-like warm/cold basis** — it's C-tor's general documented range, not a
  specifically-cold C-tor number pitted against a specifically-warm Arti number. That comparison is
  favorable to Arti but is comparing two different things.
- **Cold: ~100s, flat at 15% the whole time.** `App.tsx:669-676`:
  > "'warm' here only means the BRIDGES are known-good, not that Arti's own on-disk directory cache
  > is still valid. When it isn't, this pays the same cold consensus fetch as a fresh start, which
  > MEASURED ~100s on a real device while Arti's percent stream (conn\*0.15 + dir\*0.85) sat at a
  > FLAT 15% the whole time — no intermediate progress at all to re-arm a shorter timer against."
  Corroborated at `HANDOFF_BEAT_BITCHAT_2026-07-27.md:299,323,328` (independently written, same
  number, same "15% plateau" description).

**So: essentially the entire delta between "beats bitchat" (3.5s) and "no better than the C-tor
range" (~100s) is the on-disk directory-cache validity — i.e. exactly the warm state this audit was
asked to establish ground truth for.** The 96.5s gap is consensus + microdescriptor fetch time that
a warm `cache_dir` skips. This was **not** decomposed further (e.g., how much of the 100s is guard
selection vs consensus download vs microdescriptor fetch) — the percent stream itself can't
distinguish those (`conn*0.15 + dir*0.85` is arti's own composite, per the same comment), so that
breakdown would require instrumenting arti's `DirEvent`/`StatusEvent` stream directly, which no code
in this branch does today.

**Not measured anywhere in this repo: a true first-run number for an actual new user** (virgin
install, not an already-warm test device that had its cache directory cleared). The "~100s" figure
was captured by invalidating/simulating a cold cache on a device that had already connected before
(per `App.tsx`'s own framing: "When it isn't [valid]... pays the same cold consensus fetch as a
fresh start" — implying this was inferred/extrapolated from a forced-cold condition, not literally a
factory-reset device's very first launch). Given §2c's finding that this is also exactly the
experience of every upgrading existing user, ~100s is a reasonable stand-in, but it has not been
independently confirmed on a genuinely virgin device. Command that would settle it: wipe app data
(`adb shell pm clear com.stiq.client`) or uninstall/reinstall, launch, and time to first `connected`
event via `adb logcat | grep StiqArti`.

---

## Ordered patch plan for a follow-up agent

Each item is independently actionable; do them in this order because 1-2 are prerequisites for
trusting any number 3+ would produce, and 5-6 are the actual behavior changes.

1. **[confirmed-defect, small, do first] Measure the three unverified numbers named above** before
   changing anything, so the "fix" is graded against real deltas, not guesses:
   - Genuine virgin-install cold time: `adb shell pm clear com.stiq.client` (or reinstall), launch,
     time to `connected`.
   - Per-rung reopen cost within a warm-cache cascade: force a direct→bridge escalation on a
     warm device (block the direct path at the network level) and diff the bridge rung's
     time-to-first-progress against the ~100s cold number.
   - JS-reload-while-connected behavior on a debug build: reload via the RN dev menu while
     `connected`, grep logcat for `ERR_ALREADY_RUNNING` / `arti_start failed`.
2. **[confirmed-defect, small] Add a code comment + a jest/kotlin test asserting `dataDir` resolves
   under a persistent, non-cache directory** — right now this is true by accident of which API was
   called (`StiqArtiModule.kt:136`), with nothing pinning it. A future "let's move this to
   `cacheDir` to save space" edit would silently reintroduce a 100s connect for every user, every
   time Android trims cache under storage pressure, with no test failure to catch it.
3. **[suspected hardening, small] Move the state root from `getDir("ArtiState", MODE_PRIVATE)` to
   `File(reactContext.noBackupFilesDir, "ArtiState")`** (`StiqArtiModule.kt:136`) so the backup
   exemption (§5) does not depend solely on the manifest's `allowBackup` flag never regressing. Pure
   path change; `lib.rs`'s `build_config` (`lib.rs:783-845`) needs no change since it only consumes
   whatever path string it's given. **Verify after**: existing guard/consensus files will NOT be at
   the new path on any device that already ran the old path — this is itself a one-time cold-start
   for anyone who already has warm state under the old `getDir()` location, so ship it as its own
   commit with that cost called out, and consider a one-time move-not-copy migration in
   `StiqArtiModule.kt` (rename the old directory into the new location on first launch after this
   change, guarded by "old exists, new doesn't") rather than accepting the forced cold start.
4. **[confirmed-defect, medium] Give the duress-wipe / emergency-kill-switch path a real Tor-state
   wipe**, because §4 found `wipeAllData()` (`AppRuntime.ts:10919`) and its `duressWipeTargets()`
   (`AppRuntime.ts:10832`) never clear `ArtiState/state/keystore` (onion-auth private keys) or guard
   state, contradicting its own "true fresh-install state" claim (`AppRuntime.ts:10813`) and the
   bridge-cache comment's "no trace... reached the network" claim (`AppRuntime.ts:10906-10907`).
   Concrete shape: add a new `@ReactMethod fun wipeState(promise: Promise)` to
   `StiqArtiModule.kt` that (a) calls `artiStop()` first if a client is live (state.lock must be
   free before deleting), (b) `reactContext.getDir("ArtiState", MODE_PRIVATE).deleteRecursively()`
   (or the noBackupFilesDir path if #3 lands first), then wire `duressWipeTargets()`'s `extra`
   closure (`AppRuntime.ts:10844`) to call it. **This must NOT run on any normal reconnect path** —
   scope it strictly to the duress/kill-switch call sites, or it silently reintroduces a 100s connect
   on every ordinary use, defeating the entire point of this audit.
5. **[needs-design, not a quick patch] Re-examine whether ladder-rung escalation needs a full
   `artiStop()`/`artiStart()` per rung**, once #1's per-rung-cost measurement exists. The state-lock
   leak fix (`lib.rs:105-120`) is a hard constraint — do not revert to a shared runtime — but if #1
   shows the per-rung reopen cost is material, the fix is more likely "make the *ladder* escalate
   less eagerly" (tune `noProgressMs` further, per `ladder.ts`) than "keep one client across rungs,"
   given the state-lock hazard that motivated tearing it down in the first place.
6. **[product decision, not code] Surface the C-tor→Arti upgrade's unavoidable one-time cold start**
   (§2c, §6) to users, since it is guaranteed for 100% of the existing fleet and currently has zero
   in-app messaging distinguishing it from a hang or a broken build. Two independent options, either
   or both: (a) release-note/changelog language warning the first post-update connect may take up to
   ~100s; (b) a one-time background pre-warm (e.g. a WorkManager job scheduled at first-launch-after-
   update, before the user manually opens a connect flow) so the guard/consensus fetch happens off
   the foreground critical path. This is scoped as a product/UX call, not something to just implement
   silently — flagging it here so it isn't lost.

## What I did not verify (say so plainly)

- Whether arti's dirmgr/guardmgr actually reload a stale-but-still-technically-valid on-disk
  consensus fast, or whether STIQ's device sat outside arti's internal freshness window during the
  "~100s cold" capture for a reason unrelated to the directory being literally absent (e.g. a
  consensus that expired mid-test). This is an arti-internals question this audit's grep-based method
  cannot answer; would need to read arti's `tor-dirmgr` source or instrument its `DirEvent` stream.
- The exact on-disk byte layout / whether arti's cache is a single sqlite file or many small files
  (relevant to "does OS low-storage cache-trimming evict `cache/`" — moot here since `cache/` is
  under `getDir()`, not `cacheDir()`, so it was not evictable regardless of internal layout, but I
  did not open the actual files to confirm arti wrote anything there in this session's device runs).
- All three "UNVERIFIED" items named inline above (§2a JS-reload-while-connected, §3's per-rung
  reopen cost, §6's genuine-virgin-install number) — each has its exact settling command written
  next to it.
