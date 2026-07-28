# PoW under load — is client-side prop327 solving actually proven?

**Verdict: plausible-but-unproven, leaning toward "yes it works," and now closeable cheaply.**
Every source-level claim from the branch's earlier investigation checks out against the actual
vendored crate code, at the version that is genuinely pinned in `Cargo.lock` right now (this
session watched that pin move from `0.28.0` to `0.44.0` mid-investigation — see §1). The full
client-side code path from "descriptor says `pow-params`" to "INTRODUCE1 carries a solved Equi-X
proof" traces cleanly, with a hard, sane effort cap (10,000) and a hard, sane retry cap (6
attempts) — no unbounded growth, no infinite loop in the retry ladder. But nothing has ever
actually **run** `hashx`/`equix`'s compiled-or-interpreted solver on our Android build and checked
its output against a known answer. That is a real, cheap, closeable gap, not a deep one — §4 below
is a ready-to-paste on-device test that closes it without touching production. One real soft spot
survives even after that test: the `solve().await` call in `tor-hsclient` has **no timeout wrapped
around it** (unlike every other step in the connect ladder). See §3.

---

## 0. What changed under me while writing this

`client/arti-ffi/Cargo.toml` / `Cargo.lock` are being actively rewritten by another agent this
session (`ARTI_UPGRADE_EVALUATION_2026-07-27.md`, 0.28→0.44). Mid-investigation the pin moved:

| crate | at task start | now (confirmed twice, stable) |
|---|---|---|
| `arti-client` | 0.28.0 | **0.44.0** |
| `tor-hsclient` | 0.28.0 | **0.44.0** |
| `tor-hscrypto` | 0.28.0 | **0.44.0** |
| `equix` | 0.2.5 | **0.7.0** |
| `hashx` | 0.3.4 | **0.9.0** |
| `dynasm`/`dynasmrt` | 3.2.1 | **5.1.0** |

Everything below is checked against **0.44.0 / 0.7.0 / 0.9.0 / 5.1.0 — the versions actually in
`client/arti-ffi/Cargo.lock` at the time this doc was written** (all already fetched into
`~/.cargo/registry/src/index.crates.io-1949cf8c6b5b557f/`, i.e. that upgrade has already been
built at least once on this machine). Where the pre-upgrade sources said something different I
call it out explicitly; for the `hashx`/`equix`/`pow.rs`/`pow/v1.rs` material this held up: the
only differences were cosmetic (rustfmt reflow, `rand` 0.8→0.9 renames
`.gen()`→`.random()`/`thread_rng()`→`rand::rng()`, `std::time::Instant` → a `web_time_compat`
shim). No logic changed there.

**Correction (post-review):** that "only cosmetic" claim did *not* actually hold for
`tor-hsclient`'s `connect.rs` retry-loop/timeout region cited in §3 below. An earlier draft of
this doc was written against the 0.28.0 pin, and when the pin moved to 0.44.0 mid-task the
`pow.rs`/`pow/v1.rs`/`hashx` citations were re-verified and updated, but the `connect.rs` citations
for the outer attempt cap and the three per-step timeouts were carried over unchanged — they are
0.28.0's line numbers and variable names (`rend_timeout`, `intro_timeout`), not 0.44.0's. Between
those two versions `intro_rend_connect` was genuinely restructured, not just reformatted: its
return type changed from `Arc<ClientCirc!(R,M)>` to `DataTunnel!(R,M)`, the whole function moved to
different line numbers, and two of the three per-step timeouts were unified under one shared
variable name (`timeout_roundtrip`, reused at two call sites) instead of being three distinctly-
named locals. §3 below now cites the real 0.44.0 lines, re-derived directly from
`tor-hsclient-0.44.0/src/connect.rs` in the vendored registry checkout. The underlying conclusion
(6-attempt outer cap; `solve()` alone has no `.timeout()` wrap unlike its sibling steps) is
unchanged by this correction — only the citations were wrong, not the finding.

---

## 1. The two source-level facts, re-verified against the live pin

### Fact A — `hashx` deliberately avoids `dynasmrt`'s stock assembler

`hashx-0.9.0/src/compiler/util.rs:15-19` (byte-identical to `hashx-0.3.4`):

```
/// Our own simple replacement for [`dynasmrt::Assembler`]
///
/// The default assembler in [`dynasmrt`] has a ton of features we don't need,
/// but more importantly it will panic if it can't make its memory region
/// executable. This is a no-go for us, since there is a fallback available.
```

Confirmed at both the pre- and post-upgrade pin. `hashx`'s own hand-rolled `Assembler` type is what
actually runs; `dynasmrt`/`dynasm` are still in the dependency tree (`Cargo.lock` at
`dynasmrt-5.1.0`/`dynasm-5.1.0`) purely for the x86-64/aarch64 instruction-encoding macros hashx's
compiler uses internally to build machine code into `hashx`'s own buffer — dynasmrt's own
`Assembler::finalize()` (the one that panics on a failed `mprotect`) is never called.

### Fact B — `tor-hscrypto` uses `RuntimeOption::TryCompile`, which falls back to a pure-Rust interpreter

`hashx-0.9.0/src/lib.rs:66-80` — the enum, unchanged from 0.3.4:

```rust
pub enum RuntimeOption {
    /// Choose the interpreted runtime, without trying the compiler at all.
    InterpretOnly,
    /// Choose the compiled runtime only, and fail if it experiences any errors.
    CompileOnly,
    /// Always try the compiler first but fall back to the interpreter on error.
    /// (This is the default)
    #[default]
    TryCompile,
}
```

`hashx-0.9.0/src/lib.rs:222-234` (`HashXBuilder::build_from_program`) — the fallback itself:

```rust
RuntimeOption::TryCompile => match Architecture::compile((&program).into()) {
    Ok(exec) => RuntimeProgram::Compiled(exec),
    Err(_) => RuntimeProgram::Interpret(program),
},
```

A failed `mmap`/`mprotect` surfaces as `Err(CompilerError::Runtime(io::Error))` from `Architecture::compile`,
which this match arm silently converts into `RuntimeProgram::Interpret` — **no panic, no propagated
error.**

`tor-hscrypto-0.44.0/src/pow/v1/solve.rs:32-38` (`SolverInput::runtime`, doc comment unchanged from
0.28.0's line 34):

```rust
/// Select the HashX runtime to use for this Solver input.
///
/// By default, uses [`RuntimeOption::TryCompile`].
pub fn runtime(&mut self, option: RuntimeOption) -> &mut Self {
```

And the actual client caller never touches it — `tor-hsclient-0.44.0/src/pow/v1.rs:93-94`:

```rust
let mut input = SolverInput::new(instance, self.effort);
// TODO: config option
input.runtime(Default::default());
```

`Default::default()` for `RuntimeOption` is `TryCompile` (the `#[default]` above). **Nothing in
arti's own client code, and nothing in `client/arti-ffi/src/**`** (checked: `grep -rn
"CompileOnly\|InterpretOnly\|RuntimeOption" src/` in `arti-ffi` returns zero hits) ever selects
`CompileOnly` — the one mode that *would* hard-fail on a blocked JIT instead of falling back. Both
claims hold, verbatim, at the version actually shipping.

One thing worth flagging that wasn't in the original claim: arti's own code has a `// TODO: config
option` sitting right on top of the `TryCompile` call — arti itself does not currently expose a way
for an embedder to *force* `InterpretOnly` (e.g. as defense-in-depth against a JIT that "succeeds"
on a device but produces subtly wrong code). If we ever wanted that as a config knob, it would need
an arti patch, not a Cargo feature.

---

## 2. Client-side PoW path, end to end, file:line

**1. Where arti learns a service wants PoW** — `tor-hsclient-0.44.0/src/pow.rs:28-38`
(`HsPowClient::new`), called from `intro_rend_connect` at `connect.rs:915`:

```rust
pub(crate) fn new(hs_blind_id: &HsBlindId, desc: &HsDesc) -> Self {
    let mut client: HsPowClient = Default::default();
    for params in desc.pow_params() {
        if let PowParams::V1(v1) = params {
            client.v1 = Some(HsPowClientV1::new(hs_blind_id, v1));
        }
    }
    client
}
```

`desc.pow_params()` reads the `pow-params` line(s) parsed out of the fetched `HsDesc` (that's the
descriptor's own `pow-params v1 <seed-b64> <suggested-effort> <expiry>` line, per hspow-spec) —
this is genuinely descriptor-driven, not something we configure.

**2. Effort selection at init, with the cap applied immediately** —
`tor-hsclient-0.44.0/src/pow/v1.rs:52-66` (`HsPowClientV1::new`):

```rust
effort: params
    .suggested_effort()
    .clamp(Effort::zero(), CLIENT_MAX_POW_EFFORT),
```

`CLIENT_MAX_POW_EFFORT = Effort::new(10_000)` (`v1.rs:36-37`) — a malicious or overloaded relay
that advertises an absurd `suggested-effort` cannot make our client spend more than effort-10,000
worth of work on the *first* attempt.

**3. Where it solves** — `intro_rend_connect`'s per-attempt loop, `connect.rs:972-982`:

```rust
let proof_of_work = match pow_client.solve().await {
    Ok(solution) => solution,
    Err(e) => {
        debug!("failing to compute proof-of-work, trying without. ({:?})", e);
        None
    }
};
```

Note this fail-open behavior: if the solver errors (`RuntimeErrorV1`, e.g. an underlying I/O error
from a *doubly*-failed compile-and-mmap, or the seed having expired between descriptor fetch and
now), arti does not abort the connection attempt — it just tries the introduction **without** a
PoW proof, which the relay's queue will simply deprioritize per prop327 (not reject). That is a
sane fail-open for us: a broken solver degrades to "slow under load," not "cannot connect at all."

`HsPowClientV1::solve` itself, `pow/v1.rs:88-136`: spawns a **real OS thread** (`std::thread::spawn`,
not a tokio task — correctly, since this is CPU-bound and would otherwise stall every other tokio
task on that worker), loops `solver.run_step()` until it gets a solution or the receiver is
dropped, and sends the result back over a oneshot channel that the async `solve()` awaits.

`Solver::run_step`, `tor-hscrypto-0.44.0/src/pow/v1/solve.rs:108-129`: builds an `EquiX` instance
for the current challenge (nonce + effort + seed + service id), runs `equix.solve_with_memory(...)`,
and for each candidate checks `challenge.check_effort(...)` (a Blake2b hash-and-multiply test against
the claimed effort, `challenge.rs:127-139`) — the first candidate to pass becomes the `Solution`;
otherwise it increments the nonce and returns `Ok(None)` so the caller's `loop` in `run()` tries again.

**4. Where the solution attaches to INTRODUCE1** — `connect.rs:1281`, inside `exchange_introduce`:

```rust
let payload = IntroduceHandshakePayload::new(
    rendezvous.rend_cookie,
    onion_key,
    linkspecs,
    proof_of_work,
);
```

This payload is then ntor-encrypted (`handshake_state.client_send_intro(...)`, `connect.rs:1299`)
into the `Introduce1` cell body — the PoW solution rides inside the **encrypted** introduce payload,
not in a cleartext cell field, matching hspow-spec (the intro point that relays INTRODUCE1 to the
service never sees the proof; only the service itself decrypts it).

**5. What happens on failure / "puzzle too hard" / seed rotation** — the outer retry loop in
`intro_rend_connect`, `connect.rs:1074-1080`:

```rust
Err(error) => {
    debug_report!(&error, "hs conn to {}: attempt failed", &self.hsid);
    ...
    errors.push(error);
    // If we are using proof-of-work DoS mitigation, try harder next time
    pow_client.increase_effort();
}
```

`increase_effort`, `pow/v1.rs:74-81`:

```rust
let effort = if self.effort < CLIENT_POW_EFFORT_DOUBLE_UNTIL {
    self.effort.saturating_mul_u32(2)
} else {
    self.effort.saturating_mul_f32(CLIENT_POW_RETRY_MULTIPLIER)
};
self.effort = effort.clamp(CLIENT_MIN_RETRY_POW_EFFORT, CLIENT_MAX_POW_EFFORT);
```

Doubles up to effort 1,000, then ×1.5 above that, **always re-clamped into
`[CLIENT_MIN_RETRY_POW_EFFORT=8, CLIENT_MAX_POW_EFFORT=10_000]`** — so a run of failures can only
ever climb effort *up to* 10,000, never past it, and a single spuriously-huge suggestion can't push
it there in fewer steps than the clamp already allows on attempt 1. **Seed rotation** is handled
separately and passively: the `Instance` is wrapped in a `TimerangeBound<Instance>`
(`pow/v1.rs:43-44`), and `solve()` calls `.check_valid_now()` (`pow/v1.rs:92`) before every solve —
if the service has rotated to a new seed and the old one's time-bound has expired, this returns an
error, which (per step 3 above) causes that attempt to proceed **without** a PoW proof rather than
hang waiting for a new descriptor fetch mid-attempt. A fresh `HsPowClient` (with the new seed) is
only constructed on the *next* full `intro_rend_connect` call, i.e. after a fresh descriptor fetch.

---

## 3. Effort cap and the one real gap: no timeout on `solve()` itself

**Is there a cap?** Yes, twice over — `CLIENT_MAX_POW_EFFORT = 10_000` bounds the *effort value*
both on first use (§2 step 2) and on every retry (§2 step 5). The client will never be talked into
spending more than effort-10,000 worth of expected work by a service's own advertised numbers.

**Does the client ever just give up?** Yes, cleanly. The outer loop in `intro_rend_connect` is
bounded by `max_total_attempts = self.config.retry.hs_intro_rend_attempts()`
(`connect.rs:836-839`), whose default is **6** (`tor-circmgr-0.44.0/src/config.rs:286-291`,
`default_hs_max_attempts()`, shared with the hsdir-fetch attempt cap). After 6 failed
intro/rendezvous attempts the `intro_attempts.next()` iterator is exhausted (`connect.rs:966-968`),
the loop returns `Ok(None)` (`connect.rs:967`), and the caller converts that into
`Err(CE::Failed(errors))` (`connect.rs:1067`) — a normal, surfaced connection-failure error, not a
hang and not a silent infinite retry.

**Is any individual step time-bounded?** Every step *except the solve itself* is wrapped in
`self.runtime.timeout(...)`. In 0.44.0 two of these three timeouts now share one variable name
(`timeout_roundtrip`) rather than three distinctly-named locals: it's computed and used around
rendezvous establishment (`connect.rs:1151-1152`, `.timeout(...)` at `:1176`), computed again and
used around the INTRODUCE1/ACK exchange (`connect.rs:1332-1333`, `.timeout(...)` at `:1364`), and
`rpt_ipt_timeout` wraps rendezvous completion (`connect.rs:1459-1487`, `.timeout(...)` at `:1491`).
**`pow_client.solve().await` at `connect.rs:972` has no `self.runtime.timeout(...)` wrapped around
it at all.** In the failure-injects-a-fresh-attempt design this isn't infinite — the *outer* 6-attempt
cap still bounds total attempts — but a single slow solve (worst case: JIT genuinely blocked by a
device policy, `RuntimeOption` silently fell back to the pure-Rust interpreter, *and* the service
suggested/we've climbed to close to the 10,000 effort ceiling) has no per-attempt deadline of its
own. That solve could plausibly run for tens of seconds to low minutes on the slow path before the
*attempt* even reaches the point where `intro_timeout` would apply to the network part. In the
field this reads as "the app just sits there," indistinguishable from a stalled Tor bootstrap,
until either the solve finishes or the whole operation's outer caller (not shown here — whatever
layer above `intro_rend_connect` initiated the connect) times out or the user gives up. **This is
the one part of the design worth a defensive follow-up** (e.g. our own wrapper around the whole
connect attempt with a user-visible "still working" state, since we cannot patch arti's internal
`solve().await` from the outside) — flagged in `followUps`, not fixed here.

---

## 4. Test design

### Option costs, compared honestly

| Option | Proves | Cost / risk | Touches prod? |
|---|---|---|---|
| **On-device Rust test, known Equi-X vector, `RuntimeOption::InterpretOnly` forced** | The pure-Rust interpreter fallback — the exact safety net our Cargo.toml comment relies on — compiles, links, and computes the mathematically correct answer on our actual `aarch64-linux-android` build. Cheap, deterministic, seconds to run. | Low. New standalone crate + `adb push`/`adb shell`. No app changes, no network, no relay involved. | No |
| Same, but with `RuntimeOption::TryCompile` (arti's actual default) | Whether *this specific device/ABI's* JIT path also produces the correct answer — i.e. the code path actually used in production, not just the documented fallback. | Same as above, plus it doesn't tell you *which* runtime ran (`Runtime::Compiled` vs `Interpret`) without also depending on `equix`/`hashx` directly to call `.runtime()` — see note below. | No |
| Full random-nonce solve at effort=10,000 from a fresh nonce, timed | The actual **wall-clock cost** of a worst-case real solve on-device — the number the "no timeout on `solve()`" finding in §3 actually needs. | Higher: non-deterministic runtime (the known-vector test above is fast *because* the C-tor vectors deliberately start one nonce below the answer — a real search from a random nonce for effort 10,000 has no such shortcut and its cost scales with effort, roughly effort × per-step cost). Still no network/relay needed. | No |
| Raise the relay's live PoW defenses (e.g. drop `PoWQueueRate`/`PoWQueueBurst` temporarily, or manually queue traffic) and connect for real | The only option that proves the **entire stack** end-to-end — real descriptor `pow-params`, real relay-side verification, real INTRODUCE1 acceptance under genuine deprioritization. | Touches the production relay's live defense posture (`relay/deploy/torrc:75-77`: `HiddenServicePoWDefensesEnabled 1`, `PoWQueueRate 250`, `PoWQueueBurst 2500`), even if only briefly. **This is the user's call, not something to do unilaterally** — it's the box real users connect to. | **Yes** |

**Recommendation:** do the first (known-vector, interpreter-forced) test — it is the cheap,
decisive one the task asked for, and it directly answers "can our Android build solve an Equi-X
puzzle at all" without touching anything live. Pair it with the `TryCompile` variant of the same
vector as a free bonus (same file, one more `#[test]`) to also confirm the actual default code path
works on-device, not just the fallback. Leave the timed random-nonce benchmark and the
production-defenses test as explicit follow-ups, not done here.

### A technical wrinkle worth recording: `arti-ffi` can't host this as an ordinary integration test

`client/arti-ffi/Cargo.toml` declares `[lib] crate-type = ["cdylib"]` **only** — no `"rlib"`. A
`cdylib`-only crate cannot be linked into a separate `tests/*.rs` integration-test binary (Cargo
needs an `rlib`/`lib`/`dylib` output to link against; a `cdylib` is an OS-level shared object with
no Rust linkage metadata). That's exactly why the crate's *existing* tests
(`src/lib.rs`, `src/onion_auth.rs`, `src/pt.rs`, `src/socks.rs`) are all inline `#[cfg(test)] mod
tests` blocks run via `cargo test --lib`, not files under `tests/`. Since this task's file
boundary forbids touching `client/arti-ffi/src/**` or its `Cargo.toml`, the cleanest route that
doesn't require the owning agent to accept any change to those files is a **brand-new, fully
standalone crate** that depends on `tor-hscrypto` directly (at the same `"0.44"` pin) and knows
nothing about `arti-mobile`/`arti-ffi` at all. It cross-compiles and runs exactly like the existing
`cargo test --target aarch64-linux-android --no-run` pattern `build.sh`'s own header comment
already documents (client/arti-ffi/build.sh:21-24) — it just lives in its own directory so it never
needs write access to anything already owned.

### Ready-to-paste: standalone crate

Create a new directory (anywhere outside `client/arti-ffi/`, e.g.
`client/pow-under-load-check/` — a name deliberately distinct from anything the concurrent arti
upgrade touches):

**`client/pow-under-load-check/Cargo.toml`**

```toml
[package]
name = "pow-under-load-check"
version = "0.1.0"
edition = "2021"
publish = false
description = "STIQ verification-only crate: proves tor-hscrypto's v1 PoW solver produces correct output on-device, forced through both the JIT and pure-Rust-interpreter HashX runtimes. Not part of the shipped app."

[lib]
# Deliberately a normal lib (not cdylib) so `cargo test --target ... --no-run` can link a test
# binary against it — see POW_UNDER_LOAD_2026-07-27.md for why arti-ffi itself can't host this.
name = "pow_under_load_check"
path = "src/lib.rs"

[dependencies]
# Pin to the SAME version arti-ffi/Cargo.toml pins, so this test exercises the exact solver code
# our shipped .so links. hs-pow-full turns on the equix/hashx/blake2/arrayvec chain.
tor-hscrypto = { version = "0.44", features = ["hs-pow-full"] }
```

**`client/pow-under-load-check/src/lib.rs`**

```rust
//! Nothing here — this crate exists only to host `tests/pow_under_load.rs`.
//! See POW_UNDER_LOAD_2026-07-27.md.
```

**`client/pow-under-load-check/tests/pow_under_load.rs`**

```rust
//! Proves tor-hscrypto's v1 PoW solver actually computes correct Equi-X solutions on THIS
//! Android build, under both HashX runtimes arti can select.
//!
//! Test vectors are the C-tor interop vectors shipped in tor-hscrypto's own test suite
//! (tor-hscrypto-0.44.0/tests/pow_v1_vectors.rs, fn solve_effort10k_aa_11_c8 and
//! solve_effort0_aa_11_55) — NOT invented here. They deliberately start the search one nonce
//! below the known answer, so these finish in a handful of steps regardless of effort: they prove
//! CORRECTNESS of the solve+verify round trip, not the wall-clock cost of a real effort-10000
//! search from a random nonce (that is a separate, more expensive benchmark — see
//! POW_UNDER_LOAD_2026-07-27.md §4).

use tor_hscrypto::pk::HsBlindId;
use tor_hscrypto::pow::v1::{Effort, Instance, Nonce, RuntimeOption, Seed, SolverInput, Verifier};

/// Turn a hex string into a fixed-size byte array without pulling in a `hex-literal` dependency.
fn hex_bytes<const N: usize>(s: &str) -> [u8; N] {
    assert_eq!(s.len(), N * 2, "hex string wrong length for [u8; {N}]");
    let mut out = [0u8; N];
    for i in 0..N {
        out[i] = u8::from_str_radix(&s[i * 2..i * 2 + 2], 16).expect("valid hex");
    }
    out
}

/// Runs the C-tor `solve_effort10k_aa_11_c8` vector end to end (solve, then verify) under the
/// given [`RuntimeOption`]. `10_000` is not an arbitrary round number: it is also
/// `CLIENT_MAX_POW_EFFORT` in tor-hsclient — our real-world effort ceiling.
fn run_10k_vector(runtime: RuntimeOption) {
    let service: HsBlindId =
        hex_bytes::<32>("1111111111111111111111111111111111111111111111111111111111111111")
            .into();
    let seed: Seed =
        hex_bytes::<32>("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa").into();
    let first_nonce: Nonce = hex_bytes::<16>("c5715555555555555555555555555555").into();
    let expected_nonce: Nonce = hex_bytes::<16>("c8715555555555555555555555555555").into();
    let expected_proof: [u8; 16] = hex_bytes::<16>("9f2d3d4ed831ac96ad34c25fb59ff3e2");
    let effort = Effort::new(10_000);

    let instance = Instance::new(service, seed);

    // `.runtime()` takes `&mut self` and returns `&mut Self`; `.solve_with_nonce()` takes `self`
    // by value. Mirror tor-hsclient's own idiom (pow/v1.rs:93-95) and keep these as separate
    // statements rather than chaining — chaining them does not type-check.
    let mut input = SolverInput::new(instance.clone(), effort);
    input.runtime(runtime);
    let solution = input
        .solve_with_nonce(&first_nonce)
        .run()
        .expect("solver must not error");

    assert_eq!(solution.nonce(), &expected_nonce, "wrong nonce for {runtime:?}");
    assert_eq!(solution.proof_to_bytes(), expected_proof, "wrong proof for {runtime:?}");
    assert_eq!(solution.effort(), effort);

    Verifier::new(instance)
        .check(&solution)
        .expect("service-side verifier must accept our own solution");
}

/// THE decisive test: force the pure-Rust interpreter (as if the JIT's mmap/mprotect were
/// blocked by device policy) and prove the solve+verify round trip still produces the exact
/// C-tor-interop-correct answer, at our real effort ceiling (10,000).
#[test]
fn solves_effort_10k_with_interpreter_forced() {
    run_10k_vector(RuntimeOption::InterpretOnly);
}

/// Bonus: the SAME vector through arti's actual default (TryCompile) — proves the code path
/// production really uses also works on this device/ABI, not just the documented fallback.
#[test]
fn solves_effort_10k_with_default_runtime() {
    run_10k_vector(RuntimeOption::TryCompile);
}

/// Cheapest possible smoke test (effort 0, the C-tor `solve_effort0_aa_11_55` vector) — if
/// EquiX/HashX crash or hang even here, something is wrong with the build/link, not with effort
/// handling.
#[test]
fn solves_effort_0_smoke() {
    let service: HsBlindId =
        hex_bytes::<32>("1111111111111111111111111111111111111111111111111111111111111111")
            .into();
    let seed: Seed =
        hex_bytes::<32>("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa").into();
    let nonce: Nonce = hex_bytes::<16>("55555555555555555555555555555555").into();
    let expected_proof: [u8; 16] = hex_bytes::<16>("4312f87ceab844c78e1c793a913812d7");
    let effort = Effort::new(0);

    let instance = Instance::new(service, seed);
    let mut input = SolverInput::new(instance.clone(), effort);
    input.runtime(RuntimeOption::InterpretOnly);
    let solution = input
        .solve_with_nonce(&nonce)
        .run()
        .expect("solver must not error");

    assert_eq!(solution.proof_to_bytes(), expected_proof);
    Verifier::new(instance).check(&solution).expect("verifier must accept");
}
```

> This snippet was written by reading the actual vendored `tor-hscrypto-0.44.0` source (types,
> signatures, and the three test vectors above are all quoted/derived from
> `tor-hscrypto-0.44.0/tests/pow_v1_vectors.rs`, not invented), but it has **not been compiled** —
> host `cargo build`/`check` cannot run on this machine at all (no host C compiler; see the
> environment note in the task header), and cross-compiling it was out of scope for producing this
> doc. Treat it as "reasoned to be correct, not proven to compile" and run
> `cargo check --target aarch64-linux-android` on it first, per this repo's own standing rule that
> an unverified snippet is not a working one.

### Exact commands (adapting the pattern already documented in `client/arti-ffi/build.sh:21-24`
and `HANDOFF_BEAT_BITCHAT_2026-07-27.md` §9)

```bash
# Host `cargo build`/`cargo check` with no --target CANNOT run on this machine (no host C
# compiler for ring's build script) — cross-compile for Android and run on-device, same as every
# other Rust artifact in this repo.
export PATH="$HOME/.cargo/bin:$PATH"
NDK="D:/Programs/ndk/27.2.12479018"
B="$NDK/toolchains/llvm/prebuilt/windows-x86_64/bin"
export ANDROID_NDK_HOME="$NDK"
export CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER="$B/aarch64-linux-android21-clang.cmd"
export CC_aarch64_linux_android="$B/aarch64-linux-android21-clang.cmd"
export AR_aarch64_linux_android="$B/llvm-ar.exe"
export RANLIB_aarch64_linux_android="$B/llvm-ranlib.exe"

cd D:/w/bbperf/client/pow-under-load-check
rustup target add aarch64-linux-android   # no-op if already installed

# --no-run: cross-compile the test binary without trying to execute it on the host (which would
# fail immediately — this is an ARM binary on an x86_64 Windows host).
cargo test --target aarch64-linux-android --no-run 2>&1 | tee /tmp/pow_test_build.log
# The last "Executable" line it prints is the path to push, e.g.:
#   target/aarch64-linux-android/debug/deps/pow_under_load-<hash>

export PATH="/d/Android/platform-tools:$PATH" MSYS_NO_PATHCONV=1
adb devices                                  # if empty: adb kill-server; adb start-server
TESTBIN="$(find target/aarch64-linux-android/debug/deps -maxdepth 1 -type f -name 'pow_under_load-*' ! -name '*.d')"
adb push "$TESTBIN" /data/local/tmp/pow_under_load
adb shell chmod 755 /data/local/tmp/pow_under_load
# /data/local/tmp is exec-able for the shell user; app-data dirs are not (per this repo's own
# standing environment note).
adb shell /data/local/tmp/pow_under_load --test-threads=1 --nocapture
```

**Expected output on success:** three `test ... ok` lines
(`solves_effort_10k_with_interpreter_forced`, `solves_effort_10k_with_default_runtime`,
`solves_effort_0_smoke`) and `test result: ok. 3 passed; 0 failed`. That is the proof: the
pure-Rust interpreter path — the one our Cargo.toml comment stakes the whole "safe on Android even
if W^X is enforced" claim on — actually executes and computes the C-tor-interop-correct answer on
our real `aarch64-linux-android` build, at our real effort ceiling, via `adb shell` on a real
device. Nothing here needs the relay, the network, or Tor at all.

**If `solves_effort_10k_with_default_runtime` passes but takes noticeably longer than
`..._forced`**, that is incidental evidence this device's JIT compiled successfully (the interpreter
and compiled runtimes only differ in speed, not correctness, for this vector's tiny step count) —
but do not over-read a single timing sample; it is not a substitute for the dedicated timing
benchmark in the table above if that number is ever actually needed.

---

## 5. What this does NOT prove (stated plainly, not glossed over)

- **Not proven:** the real wall-clock cost of a from-scratch effort-10,000 solve on a random nonce,
  interpreted. The known-vector test above is fast by deliberate construction (a handful of steps
  from a pre-chosen near-hit nonce) — that is what makes it cheap, but it means it does not measure
  the thing §3's "no timeout" finding actually worries about. That needs a separate, explicitly
  slower benchmark (`SolverInput::new(instance, Effort::new(10_000)).runtime(RuntimeOption::InterpretOnly).solve(&mut rand::rng()).run()`,
  timed, from a fresh random nonce) — not written here, and it should be run once, its number
  recorded, and then not re-run routinely (it is not free).
- **Not proven:** relay-side acceptance under genuine load. The known-vector test never talks to
  our relay, never fetches a real descriptor's `pow-params`, and never gets deprioritized by
  `PoWQueueRate`/`PoWQueueBurst`. Only the "raise the relay's live defenses" row in §4's table
  proves that, and that is explicitly the user's call, not exercised here.
- **Not proven:** which `Runtime` (`Compiled` vs `Interpret`) our actual shipped app takes on a real
  user's device by default. `tor_hscrypto::pow::v1` re-exports `RuntimeOption` but not `Runtime`
  or `EquiX` itself, so introspecting the *actual* selected runtime from outside would need `equix`
  as a direct dependency of whatever crate asks — not added here, on the theory that "both paths
  independently proven correct" (the two `#[test]`s above) makes the question of which one a given
  device happens to pick a performance question, not a correctness one.
- **Not proven:** that the `solve().await`-has-no-timeout gap in §3 actually manifests as a
  user-visible freeze in the shipped app — that depends on what caller sits above
  `intro_rend_connect` and whether *it* has an outer deadline arti-ffi/lib.rs already enforces.
  Not traced in this pass; flagged as a follow-up.
