# Transport-race design — closing the "fixed ladder" audit finding (2026-07-27)

Private doc. Top-level `*.md` files are denied from the public export
(`scripts/export-public.ps1`'s `'^[^/]+\.md$'` denylist rule) — this stays private by construction.

**Scope of this doc: design only.** No code changes. The connect ladder lives in `client/App.tsx`,
owned by another agent this session — I did not touch it, `MainScreen.tsx`, `AppShell.tsx`,
`useRuntimeSlice.ts`, `deferredSnapshotSlot.ts`, `AppRuntime.ts`, or any `client/src/app/**/*.test.tsx`.
Everything below is read-only reconnaissance plus a design a follow-up agent can execute mechanically.

Closes the Tier-3 finding from `D:\stiq\BEST_PRACTICES_GAP_AUDIT_2026-07-27.md` (lines 112–115):

> **Censorship transport trend**: obfs4/meek/snowflake reported unusable vs GFW (Apr 2025);
> WebTunnel is the front line and gets blocked fast. We ship all three PTs — good — but have a
> fixed ladder. Gap worth filling ourselves: **race direct + last-known-good transport in
> parallel** (Connection-Assist-style, but concurrent) instead of serial `coldTimeoutFor` steps.

---

## 0. Executive summary

- The app actually runs **two different ladders** today, not one, and they disagree about whether
  Snowflake exists. The one real users hit by default (`GUIDED_AUTO_LADDER = true`,
  `client/src/config.ts:84`) **does not include Snowflake at all** — a correctness gap discovered
  while mapping ground truth for this doc (§1.4). Flagging it here because it changes what "the
  last rung" means for a censored user, but it is **not this doc's fix** — see Phase 0 in §7.
- Worst-case serial cost for a censored user whose only working transport is the last rung of the
  *live default* ladder is **≈ 9 minutes** (§2). The equivalent number for the legacy/preset ladder
  (the one that actually reaches Snowflake) is **≈ 7–9 minutes** depending on preset. Either number
  is the bar this design has to beat.
- Arti's daemon here is a **singleton over one shared state directory** — this session's own
  keystone fix (state-lock leak, `arti-ffi/src/lib.rs` `rt_slot()`) exists *because* two starts
  contending for `state/state.lock` is a real, already-hit failure mode. Any racing design must
  confront this directly (§3).
- **Recommendation: two-phase, not one mechanism.**
  - **Phase 1 (the cheap 80% win, §7): race at the TCP-reachability layer only** — parallel raw-socket
    probes to candidate bridge host:ports, no Arti/tokio involvement at all, so the state-lock
    hazard is structurally inapplicable. This directly targets the measured failure mode
    (`EHOSTUNREACH` in ~4ms) that an 80–240s bootstrap ceiling cannot catch cheaply.
  - **Phase 2 (the audit's literal ask): race direct vs. last-known-good inside Rust**, as a genuine
    2-way concurrent bootstrap with **separate state directories per racer** and a single new FFI
    entry point that owns cancellation of the loser using the *exact* `Runtime::shutdown_timeout`
    pattern this session already proved safe. Gated to fire only when there both (a) *is* an LKG
    entry, and (b) direct hasn't already proven dead this session — so it is never worse than
    today, only sometimes faster.
- Privacy cost is real and I'm not going to round it down: racing direct + a PT **simultaneously**
  is a joint traffic signature ordinary apps don't produce, and it's the wrong trade against an
  adversary who correlates flows rather than inspecting them one at a time (§6). The design gates
  and jitters specifically to bound this, not to pretend it's free.

---

## 1. Ground truth — the ladder(s) as they exist today

### 1.1 There are two ladders, and only one of them is live by default

`client/src/config.ts:84`:
```ts
export const GUIDED_AUTO_LADDER = true as boolean;
```
This flag is **on**, and it gates which of two independent implementations `runCascade()` calls
(`client/App.tsx:1385–1389`):
```ts
do {
  rerunRequested = false;
  // T2: the guided auto-ladder replaces preset-driven connect when GUIDED_AUTO_LADDER is on.
  // Flag OFF → connectByMode() exactly as before (connectGuided is never entered).
  await (GUIDED_AUTO_LADDER ? connectGuided() : connectByMode());
```
So for the default `'auto'` preset, **`connectGuided()` (App.tsx:1231–1345) is what real users run**,
walking `AUTO_LADDER` from `client/src/tor/ladder.ts`. `connectByMode()` and the legacy
`BRIDGE_LADDER` cascade (`connectBest`/`coldConnect`/`connectBridgesOnly`, App.tsx:711–1203) only run
for non-`'auto'` presets (`'bridges'`, `'reach'`, `'custom'`) or if the flag is ever flipped off.

### 1.2 The live default ladder: `AUTO_LADDER` (`client/src/tor/ladder.ts:53–93`)

Three rungs, in order:

| Rung | Transport | `noProgressMs` (inner) | `hardCeilingMs` (outer) | Source |
|---|---|---|---|---|
| 0 | `direct` | 120,000 | 180,000 | ladder.ts:54–66 |
| 1 | `obfs4-bundled` (transport `obfs4`) | 120,000 | 240,000 | ladder.ts:67–82 |
| 2 | `fetched-bridges` (transport `webtunnel`) | 120,000 | 240,000 | ladder.ts:83–92 |

**Snowflake is not a rung.** `AUTO_LADDER` has exactly these three entries; there is no fourth. The
walker (`App.tsx:1283`, `for (let i = bridgeStartTierToRungIndex(); i !== -1; i = nextRungIndex(i))`)
can only ever visit indices 0, 1, 2.

**Success criterion per rung:** `manager.connect()` resolving to `'connected'`
(`App.tsx:1316–1317`, `r === 'connected'`). As of this session that itself requires the reachability
probe to pass — see §1.4.

**Failure criterion per rung:** either `manager.connect()` resolves to anything else (its own
`.catch` maps a rejection to `'offline'`, App.tsx:1312), or the **outer race** decides first:
```ts
const connectP = manager.connect({...}).catch((): ConnectionState => 'offline');
const ceilingP = new Promise<'ceiling'>(res =>
  setTimeout(() => res('ceiling'), rung.hardCeilingMs + CEILING_GRACE_MS),
);
const r = await Promise.race([connectP, ceilingP]);
```
(App.tsx:1306–1316). `CEILING_GRACE_MS = 3_000` (App.tsx:683).

**Where `coldTimeoutFor` fits:** it does **not** apply to the guided path at all —
`coldTimeoutFor` (App.tsx:711–712) is consumed only by the legacy `connectTransport`/`coldConnect`
functions (App.tsx:948, 979) that `connectByMode()` uses. The guided path uses
`rung.noProgressMs`/`rung.hardCeilingMs` from `ladder.ts` instead. The audit finding's phrase
"serial `coldTimeoutFor` steps" describes the **legacy** ladder precisely; the **live default**
ladder already replaced flat per-transport timeouts with the inner/outer pair above — but it is
still **serial**, which is the actual property this design has to fix.

**Inner vs. outer, and why the outer number is the true worst case:** `TorManager.connect()`
(`client/src/tor/TorManager.ts:355–383`) re-arms its own no-progress timer (`armTimeout`) on every
bootstrap-percent *increase* (`TorManager.ts:408–411`). `ladder.ts:26–29`'s own invariant comment
says the outer ceiling exists precisely because a rung that keeps slowly advancing can outlive its
own `noProgressMs` many times over ("Snowflake on a slow network routinely climbs past 50% well
after a fixed 180s ceiling"). So the number that **always** fires, regardless of how a rung
behaves, is `hardCeilingMs + CEILING_GRACE_MS` — that's the bound this doc's worst-case math uses.

### 1.3 The legacy/preset ladder: `BRIDGE_LADDER` (`client/src/tor/bridges.ts:44`)

```ts
export const BRIDGE_LADDER: readonly TransportType[] = ['webtunnel', 'obfs4', 'snowflake'];
```
This **is** the ladder that includes all three PTs, and it's what a user actually reaches by
picking the `'bridges'` or `'reach'` preset (`connectByMode()` → `connectBridgesOnly()` →
`coldConnect()`, App.tsx:1078–1203). Its per-transport deadline is exactly the
`coldTimeoutFor`/`longTimeoutFor` functions the audit finding names:
```ts
const coldTimeoutFor = (transport: TransportType): number =>
  transport === 'snowflake' ? 180_000 : 120_000;          // App.tsx:711–712
const longTimeoutFor = (transport: TransportType): number =>
  transport === 'snowflake' ? 240_000 : 120_000;          // App.tsx:1073–1074 ('reach' preset)
```
**Success/failure criteria** are the same `manager.connect()` resolution as §1.2, but there is no
separate outer-ceiling race here — `bootstrapTimeoutMs` passed to `manager.connect()` (i.e.
`coldTimeoutFor(transport)` or `longTimeoutFor(transport)`) **is** TorManager's own no-progress
timeout directly (`connectTransport`, App.tsx:946–970). Between failed rungs, `coldConnect()`
explicitly disconnects before trying the next (App.tsx:993, `await manager.disconnect()`).

### 1.4 How the ERR_NO_CIRCUIT = -7 probe (this session) changed rung-failure semantics

Before this session, `manager.connect() === 'connected'` was rung success, full stop. Arti was
observed emitting `connected 100%` **12ms after** `tor_circmgr: No usable guards` — bootstrap
reaching 100% only proves the *directory* is usable, which a cached consensus satisfies with zero
working channels (`arti-ffi/src/lib.rs:412–427`, device capture in the comment there). Every ladder
above inherited this: a dead rung could report `'connected'` and the walk would simply stop,
parked, never reaching a tier that might actually have worked.

**The fix** (`arti-ffi/src/lib.rs:444–479`) inserts a reachability probe *after* Arti's
`bootstrap()` returns Ok and *before* `finish_start` binds the SOCKS listener:
- Opens one real stream to the community's relay onion (`probe_reachability`, lib.rs:600–646),
  bounded by `PROBE_TIMEOUT = 45s` (lib.rs:78–90).
- Classifies the outcome three ways (lib.rs:484–594):
  - `Reachable` — a stream opened. Rung stays a success.
  - `ServiceUnreachable` (kinds like `OnionService*`, `Remote*`) — Tor itself worked, the relay
    just didn't answer; **keeps the rung** (a relay outage must not cycle every transport
    identically and land nowhere — lib.rs:499–503).
  - `TransportDead` (kinds like `TorAccessFailed`, `NoPath`, `TorDirectoryUnusable`,
    `DirectoryExpired`, or a probe **timeout**) — no circuit could be built at all. **Fails the
    rung** with the new code `ERR_NO_CIRCUIT = -7` (lib.rs:67, 475), which the JS side now sees as
    a rejected/failed `manager.connect()` instead of a false `'connected'`.
- Emitted as bootstrap percent **99** (lib.rs:459, `"Checking relay reachability"`) — deliberately
  a percent *increase* over the 1–98 range the pump clamps to (lib.rs:394), so it re-arms
  `TorManager`'s no-progress timer with a fresh budget instead of sharing the tail of bootstrap's.

**Net effect on rung-failure semantics for this design:**
1. A rung that reaches "bootstrap 100%" is no longer trustworthy on its own — "success" now always
   costs one extra probe RTT (measured **12–18s** on a real successful connect, HANDOFF §3.2), up
   to a **45s** worst case if the probe itself times out before returning `TransportDead`.
2. This is universal — it applies to *both* ladders (§1.2 and §1.3), and to the race design below,
   since it lives in the shared Rust `arti_start` path, not JS. Any racer design still pays this
   cost per candidate that reaches bootstrap-complete.
3. **Known gap, not yet closed** (lib.rs:21–25, HANDOFF §5.2): the probe only runs when the config
   names a relay host. The Rust side now accepts `relay_onion` so a **public** (non-auth-gated)
   community gets the same protection, but nothing upstream populates it yet — three specific TS
   edits are already scoped in `HANDOFF_ARTI_SESSION2_2026-07-27.md` §5.2. Not this doc's problem,
   but worth carrying forward: a public-community censored user currently still hits the false-
   `connected` bug this probe exists to fix.
4. **Also known**: "on a cold directory cache a dead rung never reaches the probe — `bootstrap()`
   itself never returns (no Rust-side bound)" (HANDOFF §3.2). This is exactly the scenario §2's
   worst-case math assumes for a *failing* rung — the JS-side outer ceiling is the only thing that
   ever fires.

---

## 2. Worst-case serial cost — the number this design has to beat

**Scenario:** a censored user's device has never connected successfully before (cold state, no
last-known-good cache) and the *only* transport that actually works on this network is the last
rung of whichever ladder applies. This is deliberately the worst case, not the typical one — the
typical case already benefits from the warm-cache paths in both ladders.

### 2.1 Live default ladder (`connectGuided`, `AUTO_LADDER`) — last working rung = `webtunnel`

Because Snowflake isn't a rung here (§1.4), "the last rung" for this ladder is `webtunnel`
(`fetched-bridges`), not Snowflake.

| Step | Bound | Citation |
|---|---|---|
| Rung 0 `direct` fails | `180,000 + 3,000` = 183.0s | ladder.ts:64, App.tsx:683 |
| Teardown before rung 1 | ≤ ~5s (`arti_stop`, session fix: 8s→~5s) | HANDOFF §3.4 |
| Rung 1 `obfs4-bundled` fails | `240,000 + 3,000` = 243.0s | ladder.ts:80, App.tsx:683 |
| Teardown before rung 2 | ≤ ~5s | HANDOFF §3.4 |
| Rung 2 `webtunnel` succeeds (cold consensus) | ~100s measured plateau | App.tsx:670–676, 706–710 |
| Reachability probe on success | 12–18s measured (up to 45s worst) | HANDOFF §3.2; lib.rs:78–90 |
| **Total** | **≈ 551–554s ≈ 9m 11s – 9m 14s** (up to ~581s / 9m 41s at the probe's own worst case) | |

### 2.2 Legacy/preset ladder (`connectByMode`, `BRIDGE_LADDER`) — last working rung = `snowflake`

This is the ladder a `'bridges'` or `'reach'` preset user actually walks, and the only one that can
reach Snowflake at all today.

**`'bridges'` preset** (`coldTimeoutFor`): `webtunnel` fails at 120s, `obfs4` fails at 120s,
`snowflake` succeeds — cap 180s (App.tsx:711–712). Two `manager.disconnect()` teardowns
(App.tsx:993) at ≤5s each.
```
120 + 5 + 120 + 5 + 180 (snowflake connect, up to its own cap) + probe(12–18s, up to 45s)
≈ 442s to 475s ≈ 7m22s – 7m55s
```

**`'reach'` preset** (`longTimeoutFor`, App.tsx:1073–1074, patient Snowflake): `webtunnel` fails at
120s, `obfs4` fails at 120s, `snowflake` succeeds — cap 240s.
```
120 + 5 + 120 + 5 + 240 + probe(12–45s)
≈ 502s to 535s ≈ 8m22s – 8m55s
```

### 2.3 The number to beat

**≈ 9 minutes** for the default experience most users actually have (§2.1); **≈ 7.5–9 minutes** for
the two presets that can reach Snowflake (§2.2). Either way, the shape of the cost is the same and
is the thing worth attacking: **two full ceiling-length waits are spent on transports that turn out
to be completely dead**, before the one that works is even tried. Racing doesn't need to beat the
successful rung's own connect time (~100–115s of that is real, unavoidable protocol cost on a cold
consensus) — it needs to eliminate the ~430–530s spent proving *dead* rungs are dead.

---

## 3. Confronting the Arti-singleton problem head-on

### 3.1 Why this is not a hypothetical risk

This session's own keystone fix exists *because* this exact failure already happened. Root cause,
verbatim from `arti-ffi/src/lib.rs:648–654` and `HANDOFF_ARTI_SESSION2_2026-07-27.md` §3.1:

> Dropping a `TorClient` does NOT abort the tokio tasks arti spawned from it. dirmgr/chanmgr keep
> retrying on their own tasks, each holding an `Arc` of the state manager, so `state/state.lock`
> stays held. Against unreachable bridges those loops are unbounded. `wait_for_stop()` is **not** a
> reliable release signal — measured resolving in 845ms on a stop whose lock was still held 30s
> later. Retrying harder does not work — measured: 32 attempts (8s) and 120 attempts (30s) failed
> identically.

The fix now in place: a **fresh tokio runtime per daemon lifecycle** (`rt_slot()`), and
`arti_stop`/the failed-start path call `Runtime::shutdown_timeout`, which *aborts* tasks instead of
hoping they exit on their own. This is the load-bearing precondition that makes racing *survivable*
at all — without it, a second concurrent bootstrap attempt is not "slower," it's a **guaranteed**
repeat of "operation not implemented: Error setting up the guard manager" on whichever side loses
the race, and every start after that until the process restarts.

**Two independent `TorClient`s pointed at the same state directory will contend for
`state/state.lock` exactly like two sequential starts did.** Nothing about running them
concurrently instead of sequentially changes that; it only removes the ~800ms gap that used to
exist between one starting and the other's lock attempt.

### 3.2 Three options, weighed honestly

**Option A — one `TorClient`, multiple bridge configs, race happens inside Arti's own guard
selection.**
Feasibility: Arti's config format supports a `bridges` list mixing lines from different
`PtTransportName`s in one client (`pt.rs:64–128` configures transports per-bridge-line, not
per-client), and `tor_ptmgr` can launch multiple PT subprocesses from one client if the bridge set
names more than one transport. This is architecturally the cleanest fit for "one state dir, no
lock contention by construction" — there is only ever one `TorClient`, so §3.1's failure mode
simply cannot occur.
The problem: **it isn't actually a race we control.** Arti's guard/channel manager decides
internally which candidate guards to attempt and in what order/parallelism (a "sample a few, try
serially with a small stagger" heuristic descended from tor's own guard algorithm) — not "dial N
transports concurrently, keep whichever answers first, cancel the rest," and I found no
document or code in this tree proving it parallelizes across *transport methods* (as opposed to
guards within one method) the way the audit's "Connection-Assist-style, but concurrent" framing
wants. Making this actually race the way we want would mean either (a) trusting an unverified
internal Arti heuristic that could change between Arti versions, or (b) forking guard-selection
behavior — both bigger asks than either of the other two options. Also: for the specific "direct vs
LKG" framing the audit actually asks for, "direct" isn't a bridge at all, so it wouldn't even be a
candidate in this scheme — direct and bridged Tor are configured as mutually exclusive modes on one
`TorClientConfig`, not two entries in one bridge list.

**Option B — separate state directories per racer, reconcile the winner.**
Feasibility: confirmed workable for the audit's actual 2-way ask (direct vs. LKG, not a 3-way PT
race). Each racer gets its own dataDir → its own `state/state.lock` → **zero contention with the
other racer, by construction**, at the cost of running the bootstrap twice. PT subprocess ports are
negotiated per-client via the managed-PT `CMETHOD ... socks5 127.0.0.1:<port>` handshake
(`pt.rs:10–36`), not hardcoded, so two clients each spinning up a PT (e.g. one direct, one
webtunnel) don't collide on a fixed port. SOCKS ports are already requestable as 0/ephemeral
(`bridges.ts:47`, `DEFAULT_SOCKS_PORT = 0`), so neither racer needs a reserved port before winning.
"Reconcile the winner's guard state" is the part to keep simple: **don't** try to migrate Arti's raw
on-disk state files from the winner's private dir into the canonical one while a live `TorClient`
might still have them open — that's inventing a new file-lifetime hazard in the same family as the
one just fixed. Persist only `(transport, bridgeLines)` through the *existing*, already-tested
`bridgeCache.ts` (`saveCachedBridgesForClass`, `bridgeCache.ts:235–255`) so the next cold start
warms up through the ordinary single-instance path. The winning `TorClient`/SOCKS instance itself
just becomes the app's live daemon; no state-file surgery needed at all.
Cost: genuinely 2x concurrent CPU/RAM/battery/PT-subprocess overhead for the race window (bounded —
this is a 2-way race, not 3-way), and it's the option most exposed on the privacy axis (§6) because
it guarantees two real, simultaneous protocol handshakes on the wire, not just a probe.

**Option C — race only at the TCP-reachability layer, keep bootstrap serial.**
Feasibility: highest. This never touches Arti/tokio at all — it's a raw TCP `connect()` to each
candidate bridge's `host:port`, done from a small native module, with the *existing* serial ladder
walking straight past any rung whose candidates all failed the probe. No `TorClient`, no state
dir, no lock, nothing to leak — the state-lock bug class is structurally inapplicable because there
is no second Tor daemon involved, ever.
This is exactly the shape of the network's own measured failure: **`EHOSTUNREACH` in ~4ms**
(HANDOFF §2, "24/24 bundled obfs4 bridges dead, ICMP rejection = filtering, not downtime"). A
bounded (single-digit-second) TCP probe catches that in milliseconds; the 120–243s ceiling the
current ladder pays instead is pure waste on exactly this failure mode.
Real limitation, stated plainly: **TCP reachability is necessary but not sufficient.** A censor
that lets the TCP handshake through and then resets on the obfuscated payload (a known DPI pattern)
would false-positive as "reachable" on a probe and still fail during the real PT handshake — so the
probe is a *dead-rung skip*, not a connectivity guarantee, and the ladder still needs to actually
attempt whatever passes the probe. It also doesn't apply cleanly to Snowflake: a Snowflake "bridge"
isn't a fixed relay `host:port` in the same sense — real connectivity depends on WebRTC NAT
traversal through a broker plus a domain-fronted signaling channel, so there's no single TCP target
whose reachability is a meaningful proxy for "will Snowflake actually work here." Snowflake stays
outside this layer's coverage.

### 3.3 Recommendation

**Neither A nor B alone; do C first, and only add a narrow slice of B second, gated tightly.**

- **Reject A.** It asks Arti's internal guard-selection heuristic to do a job it was never verified
  to do (race across *transport methods*, on our schedule, with our cancellation semantics), and it
  can't even represent "direct" as a race candidate the way the audit's framing needs. Revisit only
  if a future Arti upgrade (0.28→0.44 is already evaluated and deferred per
  `ARTI_UPGRADE_EVALUATION_2026-07-27.md`) documents an explicit multi-transport racing primitive —
  don't build against an assumption this tree can't confirm.
- **Reject B as the primary/only mechanism**, but keep it as Phase 2 for the audit's literal ask,
  narrowly scoped: exactly two racers (`direct`, last-known-good), never three, gated so it only
  ever engages when there's an LKG entry to race against and direct hasn't already proven dead this
  session (§5). Wider than that (racing all three PTs at once) multiplies both the resource cost and
  the §6 fingerprinting cost for no benefit the audit actually asked for.
- **Recommend C as Phase 1** because it is cheap, it has no new failure class to reason about
  (§3.1's entire hazard doesn't apply), it fixes the *exact* measured failure mode, and it composes
  with both existing ladders without touching Rust at all. See §7 for why this is the 80% win.

---

## 4. Cancellation — precise, because this is exactly the bug class that bit us once already

### 4.1 Phase 1 (TCP-probe layer): there is nothing to cancel, by design

A probe is a single bounded native-socket `connect()` — no tokio runtime, no Arti client, no
`state.lock` is ever touched. Concretely:

- New native module, `StiqReachability.probeHosts(targets: {host, port}[], timeoutMs)`, implemented
  in Kotlin as one coroutine per target on `Dispatchers.IO`, each doing
  `Socket().apply { connect(InetSocketAddress(host, port), timeoutMs) }` inside a `try/finally` that
  always closes the socket.
- **Timeout is the only cancellation path needed for the happy/unhappy probe outcome** — a
  `SocketTimeoutException` closes the socket and the coroutine returns `reachable: false` for that
  target. No orphaned resource: a Java `Socket` that times out or is closed has no background task
  that outlives the call, unlike a `TorClient`.
- **App-teardown cancellation** (user backgrounds the app mid-probe): cancel the parent
  `CoroutineScope` the probes were launched under. `Socket.connect()` isn't itself
  coroutine-cancellation-aware, so the timeout above (kept short — see §7) is what actually bounds
  wall-clock exposure; the scope cancellation just stops any *further* probes from starting and lets
  in-flight ones's `finally` close their sockets when they resolve or time out.
- No change to the ladder's own single-in-flight-`TorClient` discipline: Phase 1 only decides
  *which* rung to attempt next (or to skip). The bootstrap phase that follows is the existing,
  already-correct serial `manager.connect()`/`manager.disconnect()` lifecycle — one `TorClient` at a
  time, torn down through the already-fixed `rt_slot()`/`shutdown_timeout` path exactly as today.

### 4.2 Phase 2 (direct-vs-LKG race): the loser must be torn down through the exact §3.1 fix, per racer

The current `arti_start`/`arti_stop` FFI shape assumes **one** global `Mutex<Option<Handle>>`
(HANDOFF §3.1) — that invariant should stay true for the *rest of the app*, which only ever wants
one live daemon. The race needs to keep two live `TorClient`s only for the duration of the race
itself, entirely inside Rust, and only ever install ONE of them into that global handle at the end.

Concrete shape:
- One new FFI entry, `arti_start_race(direct_cfg_json, lkg_cfg_json) -> RaceResult`, instead of
  exposing two independently-startable handles to Kotlin/JS. This keeps every bit of
  lock/runtime bookkeeping inside the file that already has to reason about it correctly
  (`lib.rs`), rather than asking the Kotlin/TS layer to orchestrate concurrent native lifecycles it
  has no visibility into.
- Internally: build **two** `TorClient`s, each under **its own fresh tokio `Runtime`** (literally
  the same `rt_slot()` pattern already used per-lifecycle, just instantiated twice instead of once
  for the duration of the race) and **its own state directory** (`<app-data>/tor-race-a`,
  `<app-data>/tor-race-b` — never the canonical `state/` dir, so a race can never contend with a
  *non-racing* start either).
- Race with `tokio::select!` (or `futures::select!` across two boxed futures) on "reaches
  `'connected'` per §1.4's probe-gated definition" for each side. The moment one resolves
  `Reachable`:
  1. Immediately call `Runtime::shutdown_timeout` on the **loser's** runtime — the identical call
     `arti_stop` already makes (lib.rs, session-fixed budget: ~3s graceful + 2s hard abort, HANDOFF
     §3.4). This aborts every task the loser spawned (dirmgr/chanmgr retries included), which is
     the specific class of leak `rt_slot()` exists to prevent — reusing it here means the loser
     cannot leak state-lock-holding tasks any more than a normal failed `arti_stop` can today.
  2. Delete the loser's private state directory (`<app-data>/tor-race-{a,b}`) — it's disposable
     scratch, not the canonical dir, so deleting it can't corrupt anything the winner or a future
     cold start reads.
  3. Install the **winner's** `TorClient`/socks handle into the existing global
     `Mutex<Option<Handle>>` exactly as a normal `arti_start` does, so every subsequent
     `arti_stop`/reconnect call sees one, ordinary, singular daemon — the race is invisible to the
     rest of the Rust file once it's decided.
- **If both racers fail** (both resolve `TransportDead`/timeout): tear down both the same way, and
  the JS caller (App.tsx) falls through to the normal serial cold ladder unchanged — the race is
  purely additive, never a replacement for the existing fallback path.
- **If the app wants to abandon the race entirely** (backgrounded mid-race, teardownTor() called):
  a `race_cancel` flag checked at the `select!` boundary, or simply dropping the whole
  `arti_start_race` future — since each racer already owns its own runtime, dropping the future and
  then explicitly calling `shutdown_timeout` on *both* runtimes (not relying on `Drop` order,
  exactly the lesson from §3.1: dropping a `TorClient` alone does not abort its tasks) tears both
  down cleanly with no partial state left registered anywhere the rest of the app can see.

This confines every new failure mode to a single, already-battle-tested pattern (`rt_slot()` +
`shutdown_timeout`) applied twice instead of once, rather than inventing a new teardown story.

---

## 5. Last-known-good memory — what's persisted, when it's invalidated, how staleness is prevented from wedging a user

### 5.1 What already exists (this is not being built from scratch)

`client/src/tor/bridgeCache.ts` already implements a working LKG substrate, keyed by coarse
**network class** (`wifi`/`cellular`/`ethernet`/`vpn`/`other`; `unknown` is deliberately never
persisted — bridgeCache.ts:172–184):

- `saveCachedBridgesForClass(storage, netClass, transport, lines)` (bridgeCache.ts:235–255) —
  written only on an actual `'connected'` result (`connectGuided`, App.tsx:1319–1321).
- `loadCachedBridgesForClass(storage, netClass)` (bridgeCache.ts:197–228) — enforces
  `MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000` (bridgeCache.ts:21), i.e. **entries older than 14 days are
  treated as absent**, no matter what.
- `clearCachedBridgesForClass` is already called the moment a warm attempt with a cached entry
  *fails* to reconnect (`connectGuided`, App.tsx:1272–1275, `"Warm set is stale on this class — drop
  that class entry and run the cold walk"`) — this is the existing **self-healing** mechanism: a
  stale LKG entry survives exactly one failed use before it's gone.
- Wired into duress/identity reset (`clearAllNetworkClassBridges`, bridgeCache.ts:281–285) so the
  cache can't outlive an intentional wipe.

**Known gap in the existing mechanism, relevant here:** invalidation is keyed by *network class*,
not network *identity* — there's no SSID/BSSID granularity. A home Wi-Fi and a censored public
Wi-Fi both classify as `'wifi'` and share one cache slot. That's a pre-existing property of
`bridgeCache.ts`, not something this design should quietly fix by inventing new keying (SSID
tracking is its own privacy question — persisting SSIDs is exactly the kind of location-correlated
data this app otherwise goes out of its way to avoid storing). Flagging it, not fixing it.

### 5.2 What the race needs beyond what exists

Nothing new to persist. The race's LKG input is **exactly** `loadCachedBridgesForClass()`'s existing
return value — same 14-day TTL, same self-healing-on-failure behavior, same duress-wipe wiring. This
is a deliberate design choice: inventing a *second*, race-specific "known good" signal (e.g. an
optimistic per-race hit counter, or a longer TTL because "it's just a hint, not the sole path") would
be exactly the kind of divergent, untested state this repo's own audit already warns about
elsewhere. Reusing the existing mechanism means:

- **When it's invalidated:** identical to today — 14-day age-out, or immediately on the next failed
  use (whether that failed use happened via the ordinary warm-reconnect path in `connectGuided` or
  via losing a race in Phase 2 — either way, call the same `clearCachedBridgesForClass`).
- **How staleness is prevented from wedging a user:** the race makes this *strictly better* than
  today, not just equal. Today, a stale LKG that fails during the ordinary warm-reconnect attempt
  still costs the full `WARM_BOOTSTRAP_TIMEOUT_MS` (120s, App.tsx:677) before falling back to the
  cold ladder. Under the race, a stale LKG that fails **loses the race to direct** (assuming direct
  now works — the entire point of racing) and the user is online in however long direct takes,
  without ever paying the 120s warm-timeout tax for the stale entry. The failed racer still gets
  torn down and its cache entry cleared exactly as today, so it self-heals for next time regardless
  of which racer wins.
- **New network detection:** `getNetworkClass()` (`daemonControl.ts:69`) is already re-read per
  cascade attempt (App.tsx:1240), so a network change is already naturally handled — a different
  class means a different (or absent) cache bucket, no new signal needed.

### 5.3 One new invalidation this design does add

A racer that **loses because it never even completed the reachability probe within the race window**
(the other side won first) should **not** be treated as evidence the LKG entry is dead — it simply
lost a race, it didn't fail. Only clear the LKG entry when the LKG racer *itself* resolves
`TransportDead`/probe-timeout/bootstrap-error, exactly the failure semantics §1.4 already defines.
This distinction matters: without it, a fast `direct` on a healthy network would silently evict a
perfectly good LKG bridge entry every single time it wins the race, which would quietly rot the
cache for the day direct stops working and the user actually needs it.

---

## 6. Privacy: does racing make the user MORE fingerprintable than the serial ladder does?

**Yes, for the specific 2-way race this design recommends (Phase 2), and the honest answer matters
more than a reassuring one.**

**What does NOT change:** each individual flow's own DPI signature is identical whether it's raced
or not. Direct Tor still looks like direct Tor; obfs4/webtunnel still looks like whatever it always
looks like to a censor doing per-flow inspection. Racing doesn't make any single flow more
identifiable in isolation.

**What DOES change, and is a real cost:** the serial ladder produces *temporally separated* attempts
— one connection type, and only if that fails (a full ceiling later), a differently-shaped attempt.
That's still visible to an observer watching one host over time, but it's the kind of pattern lots
of ordinary flaky-network retry behavior also produces, and it doesn't require *correlating two
simultaneous flows* to notice. The race, by construction, produces:

- Two new outbound TCP connections, to two different destination IPs, within a deliberately short
  window of each other, at the moment the app opens or reconnects.
- One of those two connections carrying a **recognizable circumvention-tool signature** (obfs4's
  randomized-looking bytes, webtunnel's HTTPS-shaped-but-not-quite framing, or snowflake's WebRTC
  negotiation) co-occurring with the other looking like a bare TLS-ish handshake to a Tor guard IP.

That co-occurrence — "this host tries Tor twice, differently, at the same moment" — is a joint
signal that a *volumetric or flow-correlation* observer (not just per-packet DPI) can use, and it's
a stronger, narrower signature than either flow alone. This is specifically bad for this app's
threat model: the entire reason it ships pluggable transports at all is to not be identifiable as
"a Tor user" to a network-level observer, and a race pattern is not something an ordinary browser,
game, or messaging app produces. Against a censor sophisticated enough to do this kind of
correlation (which GFW-class adversaries are documented to attempt, per the audit's own "reported
unusable vs GFW" framing), the race is a worse bet than the serial ladder's slower-but-quieter
pattern.

**What this design does to bound that cost, rather than ignore it:**

1. **Gate the race to exactly the case where it can help and rarely fires more than once per
   session.** Only engage Phase 2 when (a) an LKG entry exists (§5) *and* (b) direct hasn't already
   proven dead this session (`bridgeStartTier < 0`, App.tsx:772, 1023 — the same guard the existing
   direct-first logic already uses). Once direct is known-dead this session, there is nothing to
   race it against — go straight to the (now `bridgeStartTier`-gated) serial ladder as today, never
   race two bridge transports against each other. This keeps the race to the specific
   "probably-open-network hedge" case the audit actually asked for, not a general-purpose racing
   mechanism that fires on every reconnect.
2. **Jitter the second racer's start** by a small random delay (e.g. 200–800ms after the first) so
   the two connections are not a hard, machine-precise simultaneous burst — cheap to add, and it
   turns "exactly co-incident" into "within about a second of each other," which is a meaningfully
   weaker correlation signal for very little cost to the actual speed win (the race is about saving
   *minutes*, not sub-second precision).
3. **Never race on a preset the user has already told the app is censored.** `'bridges'`/`'reach'`
   presets mean the user already knows direct doesn't work here — racing it anyway only adds
   fingerprint risk for zero expected benefit (direct isn't going to win). Phase 2 should only ever
   engage under the `'auto'`/`'fast'` presets, i.e. exactly where the app is *assuming* an open
   network and hedging against being wrong.
4. **Leave Phase 1 (TCP probes) out of this cost entirely.** A bare TCP `connect()`/`SYN` to a
   bridge's port, with nothing sent, is a much weaker signal than a full PT handshake — it looks
   like a routine connectivity check, not a circumvention attempt, and critically it never
   co-occurs with a *second* real protocol handshake the way Phase 2 does. If minimizing
   fingerprint risk is the priority for a given deployment, **Phase 1 alone, with Phase 2 left
   permanently off, is a legitimate and reasonable configuration** — it captures most of the time
   win (§2's dead-rung waits) with none of the co-occurrence signature.

I'm not going to claim these mitigations make the cost zero. They don't. The honest framing is:
Phase 2 trades a real, narrow-audience fingerprinting cost for a real, common-case time win, and the
gating above is what keeps that trade from being paid by users who get no benefit from it (already-
censored-preset users) or paid needlessly often (every reconnect instead of the specific
first-attempt-of-session hedge).

---

## 7. Phased implementation plan

### Phase 0 — prerequisite correctness fix (not part of the race, but blocks reasoning about it)

`AUTO_LADDER` (`ladder.ts:53–93`) has no Snowflake rung, and `bridgeStartTierToRungIndex()`
(`App.tsx:1222`, `bridgeStartTier < 0 ? 0 : 1`) collapses every escalated tier ≥ 0 onto rung index 1
(`obfs4-bundled`) regardless of `bridgeStartTier`'s actual value — even though the *other* escalation
path (`App.tsx:2535`, `nextTier = Math.max(0, activeTier + 1)`) computes tiers against
`BRIDGE_LADDER.length` (which includes Snowflake) as if the guided ladder could reach index 2. Net
effect: **under the live default (`'auto'`) preset, a user whose only working transport is Snowflake
can never reach it** — the guided ladder loops direct→obfs4→webtunnel forever (each lap costing the
§2.1 ~9 minutes) and never tries the one PT that would work.
- **Files:** `client/src/tor/ladder.ts` (add a fourth `AutoRung` for `snowflake`, matching
  `BRIDGE_LADDER`'s ordering intent), `client/App.tsx`'s `bridgeStartTierToRungIndex()` (map by
  actual `bridgeStartTier` value, not just sign — owned by the other agent, flag for them).
- **Tests:** extend `client/src/tor/ladder.test.ts` for the new rung; a `connectGuided` integration
  test asserting a `bridgeStartTier` of 2 starts the cold walk at the Snowflake rung, not rung 1.
- **Estimate:** ~half a day including tests. **Recommend doing this before or alongside Phase 1**,
  since Phase 1's probe-based skip logic is most valuable exactly when there are more rungs to skip
  past.

### Phase 1 — TCP-reachability pre-probe (the cheap 80% win)

- **New native module** (Kotlin): `StiqReachabilityModule.probeHosts(targets, timeoutMs)` per §4.1.
  Small, no Arti/tokio dependency, testable in isolation.
- **New pure TS helper**: parse `host:port` out of an obfs4/webtunnel bridge line (the shape is
  already validated elsewhere — `validateBridgeLine`, referenced at `App.tsx:891`; reuse its parsing
  rather than re-deriving it) — this is a leaf, jest-testable function with no native dependency.
- **Wiring**: in `resolveBridges()`/`connectTransport()` (legacy ladder) and the guided walker's
  bridge-line resolution (`App.tsx:1290–1301`), run the probe against all candidate `host:port`s for
  a bridge rung *before* calling `manager.connect()`. If **every** candidate fails the probe, skip
  the rung immediately (recording it as failed) instead of paying its `noProgressMs`/`hardCeilingMs`.
  If **any** candidate passes, proceed exactly as today (probe failure of individual lines doesn't
  need to reorder `bridgeLines` for a first cut — that's a reasonable follow-up, not required to
  capture the win).
  Snowflake is exempted from this layer entirely (§3.2) — its rungs are always attempted as today.
- **Timeout choice**: short — 2–3 seconds. The measured failure mode is `EHOSTUNREACH` in ~4ms
  (HANDOFF §2); a network path that takes multiple seconds just to complete a TCP handshake to a
  bridge is not one where waiting the full ceiling was ever going to pay off either, so a short
  timeout costs nothing in the case that matters and saves nothing by being longer.
- **Tests**: jest unit tests for the host:port parser and for the skip-logic against a mocked
  native module (all-dead → skip, one-live → proceed, native module absent/older binary → fall back
  to today's unconditional-attempt behavior, matching the repo's existing pattern for optional
  native surfaces like `getNetworkClass`'s `'unknown'` fallback, `daemonControl.ts:69–76`). One
  on-device timing smoke test: with all obfs4 bundled bridges known-dead (this session's own
  measured environment), confirm the ladder reaches the webtunnel rung in low single-digit seconds
  instead of ~243s.
- **Estimate**: 1–2 days including the native module, wiring into both ladders, and tests. **This is
  the phase marked as the 80% win** — it removes the ~430–530s of §2's total that is pure
  dead-rung-waiting, using no new concurrency model and no Arti/Rust changes, and it stacks with
  Phase 0's fix (more rungs to skip past cheaply) and with Phase 2 (a race candidate that fails its
  own TCP probe can be pre-excluded from ever racing at all).

### Phase 2 — direct-vs-LKG concurrent race (the audit's literal ask)

- **Files (Rust):** `client/arti-ffi/src/lib.rs` — new `arti_start_race` FFI entry, per §4.2. Reuses
  `rt_slot()`'s pattern (instantiated twice) and the existing `describe_arti_error`/probe/
  `transport_is_dead` logic unchanged. `client/arti-ffi/src/jni_bridge.rs` — new
  `Java_com_stiq_client_StiqArtiModule_startRace` export.
- **Files (Kotlin):** the native module wrapper exposing `startRace(directConfig, lkgConfig):
  Promise<RaceResult>` alongside the existing `start`/`stop`.
- **Files (TS, owned by the other agent — flag, don't edit):** `client/src/tor/TorManager.ts` needs
  a `connectRace()` sibling to `connect()`; `client/App.tsx`'s `connectGuided()` needs the gating
  from §6 point 1 (LKG exists AND `bridgeStartTier < 0`) to call it instead of the plain
  direct-then-fallback sequence at the top of the cascade.
- **Tests:**
  - Rust: a fake/mock two-racer unit test asserting (a) exactly one `Handle` is ever installed into
    the global slot after a race, (b) the loser's runtime received `shutdown_timeout`, (c) a
    both-fail race leaves the global slot empty and returns a failure the JS layer can fall back
    from, (d) a race-cancel (simulating `teardownTor()` mid-race) tears down both runtimes.
  - Device: with the known obfs4-dead / direct-works environment from this session, measure
    wall-clock time-to-connected for a race where LKG=webtunnel (known-good from a prior connect)
    vs. today's serial direct-first path, on a network where direct is artificially slowed (confirm
    the race's total time tracks the *faster* of the two, not their sum).
  - Jest (TS side, coordinate with the App.tsx owner rather than edit their tests): a
    `connectGuided` test asserting the race is only invoked when both gating conditions hold, and
    that a loss-of-LKG-racer (not a race-loss) is what triggers `clearCachedBridgesForClass`.
- **Estimate:** 3–5 days — the Rust FFI surface and its tests are the bulk of it; the TS wiring is
  small once `connectRace()` exists, but coordinate timing with whichever agent owns `App.tsx` at
  execution time, since this phase's TS half is entirely inside files this doc's author was
  forbidden from touching.

### Phase 3 — optional hardening (do not block Phase 1/2 ship on this)

- Implement the §6 jitter (200–800ms) on the LKG racer's start.
- Local-only (never transmitted) debug logging of race outcomes, gated the same way arti's own INFO-
  level logging already is (HANDOFF §3.4's "ship at INFO" rule) — useful for a future session
  diagnosing why a race went one way, without adding telemetry.
- Revisit whether Phase 1's probe result can also reorder (not just filter) `bridgeLines` within a
  surviving rung, so the fastest-responding candidate within a transport is tried first too — a
  smaller, independent win on top of the rung-skip behavior.

---

## 8. What this doc deliberately does not do

- Does not touch `client/App.tsx` or any file on the other agent's ownership list — every code
  reference above is a citation of existing lines, not a diff.
- Does not fix Phase 0's Snowflake-in-`AUTO_LADDER` gap, or the §1.4 public-community probe gap —
  both are flagged as prerequisites/adjacent work for a follow-up agent, not silently rolled into
  "the race design."
- Does not invent new persistent state for last-known-good (§5.2) — deliberately reuses
  `bridgeCache.ts` as-is rather than adding a second, less-tested caching layer.
- Does not claim the privacy cost in §6 is solved — it's gated and reduced, not eliminated, and
  Phase 1-only (no Phase 2) is presented as a legitimate configuration for a deployment that weighs
  fingerprinting risk above the additional time win.
