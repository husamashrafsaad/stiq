# Handoff — Arti hardening + the instant-refresh mission (2026-07-27, session 2)

Branch `claude/beat-bitchat-perf`, worktree `D:\w\bbperf`. Last commit `5468c886`.
**Everything below this line is UNCOMMITTED working-tree state** — 28 modified files,
+1361/−265. Nothing here has been committed or pushed yet.

Read `HANDOFF_BEAT_BITCHAT_2026-07-27.md` first for how Arti got here. This document covers
only what changed *after* it.

---

## 0. The goals, as the user stated them

Five, all still live. In their words:

1. Finish the Arti work from the previous handoff.
2. **Bridge connection must be functional on Arti** — added mid-session, "MAX PRIORITY".
3. **obfs4 / meek / snowflake / and most importantly webtunnel** must all be verified working.
4. **Instant refresh everywhere** — "the user doesn't have to drag to refresh… better than all
   and any social media platforms, this is the most important thing", and explicitly not just
   comments: channel posts, group chats, DMs, "all the other chats in the system".
5. Every **Arti/Tor-relevant** finding in `D:\stiq\BEST_PRACTICES_GAP_AUDIT_2026-07-27.md`
   must be "1. researched further, and 2. implemented properly".

Standing constraints: work on the worktree, never merge to master without being told, keep the
phone awake, use agents for token efficiency.

---

## 1. The headline result

**The C-tor-free build was installed and verified on hardware for the first time.**
S23 Ultra `R5CW41A60JP`, 2026-07-27 07:08. It boots, renders a live feed with real posts, and:

| path | connect time |
|---|---|
| direct | **2.8 s** (`connect 0.3s · certs 2.4s`, `socks=38569`) |
| obfs4 bridge, fresh process | **2.2 s**, 8 bridges, `libLyrebird.so` running as a real child PID |

That closes the previous handoff's #1 open item (§7.1, "the last build was never installed").

---

## 2. The bug that mattered most — and it was not a bridge bug

Switching to the "Censored network" preset produced this, forever:

```
state lock still held (attempt 1/8 … 8/8); the previous client is still unwinding
error: create client: tor: operation not implemented: Error setting up the guard manager
```

obfs4 → fail at 2.1 s → snowflake → fail instantly (no binary then) → obfs4 → … no recovery.

**Any second `startTor` in a process lifetime failed.** Direct only ever worked because it was
the first start after launch. So this was never about bridges — it silently broke preset
switches, network changes, background→foreground, and every reconnect. Worse, it converts *any*
transient failure into **permanent offline**.

**Root cause.** Each SOCKS connection task holds its own `TorClient` clone. `handle_conn`'s
shutdown `select!` only wrapped the *copy loop*, so a task parked in `client.connect()` — exactly
what the failing onion rendezvous was doing, retrying behind long internal timeouts — held its
clone indefinitely. Client never dropped → `state/state.lock` never released.

**Fix, three parts** (`client/arti-ffi/src/socks.rs`, `lib.rs`):
1. `accept_loop` now wraps the **whole** `handle_conn` future in the shutdown select, not just
   the copy phase. `handle_conn` lost its `shutdown` param — cancellation is the caller's job.
2. `SocksServer::shutdown` is **async and drains**: `Arc<()>` liveness token per task, polled to
   1, bounded 3 s, warns if it expires.
3. `arti_stop` runs inside `runtime().block_on` and awaits **`TorClient::wait_for_stop()`**
   (bounded 5 s) after dropping the client.

> ⚠️ **`wait_for_stop()` IS the state-lock release signal.** Arti's own source comment:
> *"We defer to the 'wait for unlock' handle on our statemgr… won't actually be unlocked until it
> is finally dropped."* It is gated on `experimental-api`, which this crate already enables. Use
> it — do not poll for the lock. The old 8×250 ms retry remains only as a backstop (now 32
> attempts, and it logs elapsed time so a regression is visible).

**NOT YET TESTED ON DEVICE.** The APK containing this fix has not been installed. This is the
single most important thing to verify next.

---

## 3. What else landed (all uncommitted)

### Arti / Rust
- **Onion-service PoW enabled** — `hs-pow-full` added to `arti-client` features. The relay
  *demands* it: `/etc/tor/torrc.d/stiq-relay.conf` has `HiddenServicePoWDefensesEnabled 1`
  (QueueRate 250, QueueBurst 2500). ⚠️ This was invisible in testing because prop327
  **deprioritises rather than rejects** — an idle service still serves non-PoW clients, so it
  only bites under the load the defense exists for. Pure Rust, cross-compiles clean.
- **16 KB page alignment** — every native lib shipped 4 KB-aligned (`0x1000`); Pixel-9-class
  devices with 16 KB kernels cannot mmap those and fail at launch. `build.rs` now passes
  `-Wl,-z,max-page-size=16384`; **verified `0x4000` on both ABIs**.
- **All four transports mapped**: `obfs4`+`meek_lite`→`libLyrebird.so`, `snowflake`→
  `libSnowflake.so`, `webtunnel`→`libWebtunnel.so`. Binaries built for arm64-v8a and armeabi-v7a.
- `docs/ARTI_MIGRATION_DECISION.md` — the 2026-07-11 **NO-GO is superseded** (+142 lines,
  original kept verbatim below a marker).
- `versionCode 8` / `versionName "1.6-arti-test2"`.

### Build infrastructure
- **`client/metro.config.js`** — added `arti-ffi/target` to the watcher blockList. A cargo target
  dir is the worst thing you can hand a file watcher, and it **took the release build down**:
  `ENOENT: watch …/target/aarch64-linux-android/debug/deps/rmetaFEyEHn` →
  `Execution failed for task ':app:createBundleReleaseJsAndAssets'`. The same guard already
  existed for `android/build`/`.gradle`/`.cxx`; Arti's dir was a new instance of a known trap.

### Client backend cleanup (task #14, from the previous handoff)
`App.tsx`, `dormancy.ts`, `foregroundLock.ts`, `reconnectBackoff.ts`, `bridges.ts`,
`TorManager.ts`, `backend.ts`, `syncTask.ts`, `torSettings.ts`, `types.ts` — C-tor-era timeouts
refitted to Arti's measured numbers, and stale "control socket" / "torrc" / "30–90s connect"
rationale rewritten to describe the engine that actually ships.

---

## 4. Audit items — status

From `D:\stiq\BEST_PRACTICES_GAP_AUDIT_2026-07-27.md`, Arti/Tor items only:

| item | status |
|---|---|
| 0.1a verify all transports on device | obfs4 ✅ proven. meek/snowflake/webtunnel: binaries built + bridge-line parse only — **not device-verified** |
| 0.1b supersede the NO-GO doc | ✅ done |
| 0.1c Arti version pin | ⚠️ **researched, not done** — see §6 |
| 0.1d warm-state persistence | ✅ **audited, no change needed** — see below |
| 0.1e onion PoW | ✅ `hs-pow-full` enabled (not yet exercised under real load) |
| T3 race direct + transport in parallel | ❌ **researched and rejected** — see §6 |
| T3 16 KB alignment | ✅ done and verified |

**0.1d came back clean and is worth recording so nobody re-audits it.** Arti's dirs live under
`Context.getDir("ArtiState")` → `/data/user/0/com.stiq.client/app_ArtiState`, split into durable
`state/` and disposable `cache/`. **No code path in the app can delete them** — all three
in-app "clear cache" surfaces were traced (SQLite rows, an in-memory Map, and SecureStorage KV),
and Android's own Storage→Clear cache only touches `cacheDir`, which `getDir()` is not.
`allowBackup=false`. And the reactor **is** long-lived: backgrounding sets
`DormantMode::Soft` on the same live `TorClient` and foregrounding sets it back to `Normal` —
no rebootstrap. Full stop+restart is reserved for daemon death. Already deliberate.

---

## 5. What is BROKEN or UNVERIFIED — start here

### 5.1 ⭐ The APK is BUILT but NOT INSTALLED — do this first
`assembleRelease` completed at **07:53** with the Metro fix in place. Both ABIs:

| APK | size |
|---|---|
| `app-arm64-v8a-release.apk` | **33.3 MB** |
| `app-armeabi-v7a-release.apk` | 32.3 MB |

⚠️ **Note the size: 23.9 → 33.3 MB.** That is the cost of shipping three Go PT binaries
(`libLyrebird.so` 17 MB + `libSnowflake.so` 17 MB + `libWebtunnel.so` 5 MB, compressed in the
APK) where before only lyrebird was bundled. Still below the 35.5 MB C-tor build, but the
"−33%" win from the previous handoff is now roughly break-even. If download bytes over Tor
matter more than having every rung, that is a deliberate trade to revisit — not a regression to
silently accept.

It has **not been installed**. Install and verify:

```sh
adb install -r client/android/app/build/outputs/apk/release/app-arm64-v8a-release.apk
adb logcat -c && adb shell monkey -p com.stiq.client -c android.intent.category.LAUNCHER 1
adb logcat -v time -s StiqArti:V ReactNativeJS:V
```

**The specific thing to verify:** switch presets (Settings → Connection → Advanced → *Censored
network*, then back to *Automatic*) and confirm the second `startTor` **connects** instead of
logging `state lock still held`. That is the whole point of §2.

### 5.2 ⭐ The relay .onion is unreachable over a bridge
Tor bootstraps fine over obfs4, but then:

```
arti_mobile::socks: connect to 3uuljqei…:80 failed: kind=TorAccessFailed rep=0x01:
  tor: error connecting to Tor: Failed to obtain hidden service circuit
```

repeatedly, with backoff. **Direct reaches the same onion fine**, so it is not descriptor
parsing, not client auth, and not PoW (a non-PoW client succeeded on direct).
This predates Arti — see memory `stiq-posting-fails-onion-over-bridges`.

Untested leads, cheapest first:
- **Re-test after the §2 fix.** Every bridge rung previously started with cold guard/vanguard
  state because the client was rebuilt per rung and the rebuild was failing.
- **Probe a public onion over the same bridge** to separate "HS-over-bridge is broken" from
  "our onion is unreachable". `curl` and `nc` both exist at `/system/bin` on the device, and the
  app's SOCKS port is on loopback: `adb shell curl --socks5-hostname 127.0.0.1:<port> …`.
  Get `<port>` from the `connected 100% … socks=NNNNN` logcat line.
- Arti product **2.4.0** release notes claim *"fixes for a number of bugs affecting onion service
  client connectivity"* — see §6.
- Bridge quality: 8 hardcoded obfs4 bridges; if most are dead the HS circuits (descriptor fetch +
  intro + rendezvous) may simply time out.

Relay facts already gathered (SSH works: `ssh -i ~/.ssh/id_stiq root@43.98.175.213`):
onion `3uuljqeievngydytuwjxviz4wjf3pjajqpxjv722pnjtbym5jq7iayyd.onion`, tor 0.4.9.11,
single-onion (`HiddenServiceSingleHopMode 1`), client auth active
(`authorized_clients/community.auth`), IntroDoS 25/s burst 200, PoW as above.

### 5.3 meek / snowflake / webtunnel are unproven on hardware
Binaries exist and `BridgeConfigBuilder::from_str` accepts the bridge lines, but none has been
run against `tor-ptmgr` on the device. **webtunnel is the user's stated priority** of the three.

### 5.4 `compression` is still off — and the blocker is the HOST, not Android
Enabling it is desirable (directory bytes on cold bootstrap are the biggest chunk of connect
time). It is **not** an Android problem — Guardian Project's arti-android build ships it. It
fails on *this Windows host*: the feature grows the host-side build-dep graph until something
needs MinGW's `dlltool`, and the build dies before touching Android code —
`error calling dlltool 'dlltool.exe': program not found` while compiling `getrandom`. Same
missing tool that stops cargo-ndk installing here. **Fix is host-side** (install MinGW binutils,
or build on Linux), not a manifest change. The attempt is reverted; `Cargo.toml` now records all
of this in a comment so nobody retries it blind.

---

## 6. Researched, with verdicts

- **arti-client is far behind.** Pinned **0.28.0 (2025-03-03)**; latest crate is **0.44.0**.
  ⚠️ Do not conflate the crate counter with the *product* numbering (Arti 1.7 → 2.5). Product
  **2.4.0** = onion-service client connectivity fixes (top lead for §5.2); **2.2.0** stabilised
  the HTTP CONNECT proxy (would close our `arti_http_port() = -1` WebView gap); **2.5.0** =
  congestion control by default + **TROVE-2026-24/27 security fixes we do not have**.
  Task #18. High value, ~16 minor versions of breaking `TorClient` API — do it only on top of a
  device-validated build, and keep it revertable.
- **bitchat's Arti wrapper never drops the `TorClient`** — it reuses one across start/stop
  cycles ("we do NOT clear ARTI_CLIENT here"). That is the deeper fix for §2 if the ladder is
  ever restructured. `reconfigure(&cfg, Reconfigure::CheckAllOrNothing)` can *probe* whether a
  bridge/PT change applies to a live client without mutating it — nobody has run that probe yet.
- **Parallel transport racing (audit Tier 3): rejected, with reason.** Racing direct against a
  bridge means two `TorClient`s at once, and they cannot share one state directory — that is the
  very lock in §2. Separate state dirs would mean separate directory caches, doubling the
  bootstrap cost the racing was meant to save. Not worth it as specified.
- **bitchat is not beatable on its fast path and that is fine** — its speed is BLE mesh, i.e. no
  Tor at all. The fair comparison is its Nostr-relay-over-Tor path, and there STIQ is already
  ahead (it has no PTs, no onion client auth, and scrapes log strings for bootstrap progress).

---

## 7. The refresh mission (goal #4) — mapped, partly in flight

A full architecture map was produced. The essentials:

- **One subscription for the whole app**: `App.tsx:3037 runtime.subscribe(s => setSnapshot(s))`,
  prop-drilled. `useRuntimeSlice` exists but has **zero non-test call sites** — so every relay
  event re-renders the entire tree. This is the biggest structural lever and is **untouched**.
- **Throttle**: `RELAY_EMIT_THROTTLE_MS` 250 ms, **widened to 1000 ms while syncing** — i.e. the
  moment you open the app, when you most want fresh content, is the least responsive.
- **Two hard parks** drop delivery to zero: backgrounded (uncapped) and scrolling (1200 ms).
- **Notifications center is the one architecturally non-live surface** — snapshotted once at
  open (`MainScreen.tsx:1086-1094`).
- Pull-to-refresh exists on **exactly one** content surface: the feed (`FeedList.tsx:253-256`).
  Channels, groups, DMs, comments, events have none — they rely on live subs already.
- DMs fold through a 250 ms-coalesced `refreshInbox()`; comments ride the feed sub and recompute
  behind `InteractionManager.runAfterInteractions`.

**Two agents were mid-flight on this when the session ended** (see §8) — one rewriting the emit
pipeline in `AppRuntime.ts`, one making notifications live. **Not yet started**: the
Twitter-style "N new posts" pill + auto-insert at top, `maintainVisibleContentPosition` so
inserts don't jump the scroll, per-surface slices, and scoped-sub re-arm without a full reconnect.

---

## 8. In-flight agents — CHECK THESE BEFORE EDITING

Strict file ownership was assigned to avoid collisions. Two may still be running and may land
edits after this was written. **`git status` first.**

| agent | owns | state |
|---|---|---|
| PT binaries / meek / alignment | `pt.rs`, `build-pt.sh`, `bridges.ts`, `types.ts`, `torSettings.ts`, `ConnectionSheet.tsx`, `transportContract.test.ts` | binaries built; was asked to add the 16 KB gate to build-pt.sh + re-verify all six outputs |
| AppRuntime emit pipeline | **only** `client/src/nostr/AppRuntime.ts` + its tests | had written nothing as of the last check |
| Notifications live | `MainScreen.tsx`, `client/src/notifications/**` | `MainScreen.tsx` modified; added `MainScreen.notificationsLive.test.tsx` |
| Warm-state + decision doc | `docs/ARTI_MIGRATION_DECISION.md` | ✅ finished, reported in §4 |

---

## 9. Housekeeping

- `npx tsc --noEmit` from `client/` was **clean** at the last check.
- **Full jest has not been run this session.** ⚠️ Never run two full suites at once
  (nondeterministic MainScreen teardown leak).
- Delete before committing: `client/jest_out.txt`, `client/tsc_out.txt`, `tsc_out.txt`,
  `.pt-scratch/`. `client/arti-ffi/SIZE_REPORT.md` is a build product — decide deliberately.
- `.gitignore` gained `libSnowflake.so` / `libWebtunnel.so` (recipes are committed, not outputs).
- Phone kept awake with `settings put system screen_off_timeout 1800000` +
  `stay_on_while_plugged_in 7`. It locks anyway if left; `KEYCODE_WAKEUP` + swipe up recovers.
- **Settings UI entry point is the "Stiq." wordmark** in the header — not the avatar (that's the
  profile). Then Connection → Advanced for the transport presets.

## 10. Suggested order when resuming

1. Did `bbm6j31dl` produce an APK? Install it. Verify §5.1 (preset switch → reconnect works).
2. Then §5.2 with the public-onion probe — that one experiment splits the diagnosis cleanly.
3. Let the two refresh agents land; review, typecheck, run jest.
4. Device-verify webtunnel (§5.3).
5. Commit and push. **Do not merge to master** — the user was explicit: "no merging until I tell
   you myself."
6. Then the bigger swings: arti upgrade (#18), per-surface slices, the new-posts pill.
