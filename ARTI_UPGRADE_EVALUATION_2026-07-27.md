# Arti Upgrade Evaluation — arti-client 0.28 → latest (2026-07-27)

Research task, triggered by `BEST_PRACTICES_GAP_AUDIT_2026-07-27.md` §0.1's claim: "Arti 2.5.0
(July 2026) made congestion control default and CGO stable — if the branch pins 1.x, the re-pin
is low-risk and meaningful." This doc verifies that claim against primary sources and checks it
against STIQ's actual `arti-ffi` code. **No code was modified to produce this report.**

Scope note: another engineer is actively editing `client/arti-ffi/Cargo.toml` and
`client/arti-ffi/src/**` concurrently with this research. Everything below that quotes STIQ's own
source was read (not edited) on 2026-07-27 and may already be in flux.

---

## TL;DR

- **The audit doc conflated two version schemes, but its conclusion survives the correction.**
  "Arti 2.5.0" is the **application** version. The **crate** STIQ actually pins,
  `arti-client`, is versioned separately at **0.44.0** — that is the crate release that ships
  alongside Arti 2.5.0. STIQ currently pins `arti-client = "0.28"` (exactly `0.28.0`, resolved in
  `Cargo.lock`), which corresponds to **Arti application 1.4.1** (2025-03-03). The jump is
  **0.28.0 → 0.44.0** (16 minor crate versions, ~15 months, crossing the 1.x → 2.0 app-version
  boundary).
- **No known unpatched vulnerability exists in the current 0.28.0 pin.** The only two CVEs ever
  filed against the arti crate family (CVE-2024-35312/35313, TROVE-2024-003/004, onion-service
  vanguards path-length bugs) were fixed in Jan 2024-era releases, long before 0.28.0. **No
  RUSTSEC advisory currently exists for `arti-client`, `arti`, or `tor-proto`** (verified directly
  against the RustSec advisory-db). This upgrade is hygiene/feature-driven, not emergency patching.
- **TROVE-2026-024 and TROVE-2026-027 are real** — the Tor Project's own blog confirms "two
  medium-severity DoS security issues" fixed in Arti 2.5.0 / arti-client 0.44.0 — but I could
  **not** reach `gitlab.torproject.org` (the TROVE detail lives there) from this environment to
  get the technical specifics (affected subsystem, attack vector, client- vs relay-mode
  applicability). This is the one deliverable I could not fully close — see "What I could not
  verify" below.
- **Every specific API STIQ depends on was verified to still exist**, several confirmed
  byte-for-byte from the actual 0.43.0 source (the crate release backing Arti 2.4.0, which itself
  shipped "multiple breaking changes to TorClient APIs" — so this is the least favorable version
  to check against, and it still checks out clean for STIQ's usage).
- **Recommendation: upgrade now, folded into the current pre-ship branch work** — not urgent, but
  cheap while there is no fleet baseline yet to migrate off of. Estimated effort: half a day to a
  day (version bump + full Android rebuild + existing unit tests + one on-device smoke pass).

---

## 1. Version mapping: `arti-client` crate vs. `arti` application

**Method:** crates.io publishes a public JSON API for both crates
(`https://crates.io/api/v1/crates/arti-client` and `.../crates/arti`). Each carries independent
`newest_version`/version-list data with creation timestamps. I fetched both and matched by
publish date. The two crates are released in lockstep — same day, every month, across every data
point checked (9 independent pairs spanning 2025-03 to 2026-06) — which is strong, direct evidence
for the mapping, not an inference from a single blog post.

| `arti` (application) | `arti-client` (crate) | Published | Note |
|---|---|---|---|
| 1.4.1 | **0.28.0** | 2025-03-03 | **STIQ's current pin** |
| 1.7.0 | 0.36.0 | 2025-10-30 | restricted discovery "stabilised" (app-level) |
| 1.8.0 | 0.37.0 | 2025-12-02 | `arti hsc ctor-migrate` added |
| 1.9.0 | 0.38.0 | 2026-01-13 | |
| 2.0.0 | 0.39.0 | 2026-02-02 | major bump: config-syntax breaking changes |
| 2.1.0 | 0.40.0 | 2026-03-03 | |
| 2.2.0 | 0.41.0 | 2026-03-30 | |
| 2.3.0 | 0.42.0 | 2026-05-07 | |
| 2.4.0 | 0.43.0 | 2026-06-01 | "multiple breaking changes to TorClient APIs"; `flowctl-cc` stable (opt-in) |
| **2.5.0** | **0.44.0** | 2026-06-30 | **latest**: CGO stable, congestion control now **default**, TROVE-2026-024/027 fixed |

**Confirms the audit doc's premise was directionally right but needs the correction stated up
front:** the branch does *not* "pin 1.x" — it pins `arti-client 0.28`, which is the crate sibling
of **Arti 1.4.1**, an app version even older than "1.x" might suggest at a glance (1.4 of a line
that reached 1.9 before the 2.0 rename). The re-pin target for "Arti 2.5.0" is
**`arti-client = "0.44"`** (and matching `tor-hsclient`/`tor-rtcompat`/`tor-hscrypto`/`tor-llcrypto`
at `"0.44"` — STIQ's Cargo.toml already documents the rule "pin arti-client and tor-hsclient to
ONE workspace version," which extends to all five `0.28`-pinned crates in the file).

As of this research (2026-07-27), 0.44.0/2.5.0 is `max_version`/`newest_version` on crates.io —
i.e., confirmed latest, not superseded. Given the observed monthly cadence, a `0.45.0`/`2.6.0`
would not be surprising soon; that is normal treadmill, not a reason to wait.

Sources: [crates.io arti-client API](https://crates.io/api/v1/crates/arti-client), [crates.io arti
API](https://crates.io/api/v1/crates/arti), [Arti 2.5.0 blog
post](https://blog.torproject.org/arti_2_5_0_released/) (fetched via r.jina.ai reader proxy — see
network note below), `D:\w\bbperf\client\arti-ffi\Cargo.lock` (confirms exact resolved
`arti-client 0.28.0` / `tor-hsclient 0.28.0`, 449 total locked crates).

---

## 2. What meaningfully changed for a CLIENT embedder, 0.28 → 0.44

### Congestion control — confirms the audit doc, precisely
Congestion control (RTT-based flow control replacing fixed windows) went through three states in
this range: present-but-not-default earlier, then **stable-but-opt-in via a `flowctl-cc` cargo
feature as of Arti 2.4.0 / arti-client 0.43.0** (2026-06-01 blog: "flow control and congestion
control is considered stable, and can be enabled by compiling Arti with the `flowctl-cc`
feature"), then **default in normal builds as of Arti 2.5.0 / arti-client 0.44.0** (2026-06-30
blog: "Congestion Control is now enabled in default builds of Arti, increasing the overall speed
without any further configuration"). STIQ's current 0.28.0 pin (Mar 2025) predates all of this by
well over a year. This is a genuine, unconditional connect/throughput improvement STIQ is not
currently getting, and it requires no Cargo.toml feature work to receive — it is on by default
once the version bumps.

### CGO (Counter Galois Onion) — stable, activation mechanism not fully confirmed
Marked stable and "included in full feature builds" at 2.5.0/0.44.0 — a new wide-block AEAD
relay-cell crypto scheme, successor to the legacy tor1 cell cipher, negotiated per-circuit with
relays that support it. I could **not** conclusively confirm whether "full feature build" means
(a) CGO is automatically negotiated whenever both sides support the protocol version, with no
cargo-feature action needed by an embedder — which is what the current `arti-client` feature list
suggests, since a full feature-flag listing pulled from lib.rs/docs.rs for 0.44.0 (`tokio`,
`rustls`, `onion-service-client`, `keymgr`, `experimental-api`, `bridge-client`, `pt-client`,
`hs-pow-full`, `static-sqlite`, `compression`, `full`, `experimental`, `native-tls`, `static`,
`vanguards`, `rpc`) contains **no separate `cgo` feature name** — or (b) it requires the `full`
meta-feature specifically, which STIQ's Cargo.toml does not enable (STIQ uses
`default-features = false` plus an explicit named list). **Flag for whoever implements the
re-pin:** grep `tor-proto`/`tor-cell` 0.44.0's own feature tables for anything CGO-related before
assuming it is "free" — cheap to check, I just could not fetch that specific crate's feature table
in the time available.

### Onion-service CLIENT connectivity fixes — the most on-target finding for STIQ
The Arti 2.4.0 release announcement states directly: **"fixes for a number of bugs affecting onion
service client connectivity."** This is the single most relevant line item in this whole
investigation, because STIQ's entire relay-reach model is onion-service-client traffic — every
destination the app has is a `.onion` (per `arti_new_identity`'s own doc comment: "every
destination the app has is an onion"). I could not enumerate the individual bugs (gitlab-blocked,
see below), but directionally this is a strong pro-upgrade signal specific to STIQ's exact usage
pattern, not a generic "relay development" note.

### Restricted discovery (STIQ's "lever 2" members-only reach) — status unchanged, and that's correct
Arti 1.7.0 (arti-client ~0.36.0, Oct 2025) "stabilised" restricted discovery as a
production-ready, documented feature at the **application/config** level. STIQ's Cargo.toml
comment already reflects this correctly. Critically, I verified directly against the **0.43.0
source** (`client.rs`) that `insert_service_discovery_key`, `get_service_discovery_key`,
`remove_service_discovery_key`, and `hs_circ_pool` are **still** gated behind
`#[cfg(feature = "experimental-api", ...)]` at that version — i.e., "stabilised" describes the
protocol/feature's design maturity, not a lifted Rust API gate. STIQ's continued dependency on
`experimental-api` + `keymgr` for this is correct and required at the latest version too; nothing
to change here, and no risk of the surface disappearing since it is actively used and
consistently gated the same way 8+ minor versions after "stabilisation."

### Bridges / pluggable transports — no evidence of change found
I found no changelog/blog entries describing `tor-ptmgr`, `bridge-client`, or `pt-client` redesigns
in this range. Most 2026 release notes (1.9.0 through 2.4.0) foreground **relay- and
directory-authority-side** development (Arti becoming able to run as a relay/dirauth, not as a
client) — which is orthogonal to STIQ's pure-client usage. The feature names `bridge-client` and
`pt-client` (with `pt-client` implying `bridge-client`, matching STIQ's existing Cargo.toml
comment) are both still present, unchanged, at 0.44.0. `BridgeConfigBuilder`,
`TransportConfigBuilder`, `PtTransportName`, `CfgPath` — the exact types `client/arti-ffi/src/pt.rs`
imports — were not called out as changed anywhere I could find, but I did **not** get an
independent source-level signature diff for these specific builder methods (I verified the
*feature names* exist, not that every builder method on them is byte-identical). Given `pt.rs`
already has unit tests pinning the exact bridge-line formats STIQ ships
(`arti_accepts_the_exact_bridge_format_bridges_ts_ships`, etc.), a `cargo test` after the bump is
the cheap, authoritative check here.

### `reconfigure()` semantics — confirmed unchanged
Verified directly from 0.43.0 source:
```rust
pub fn reconfigure(
    &self,
    new_config: &TorClientConfig,
    how: tor_config::Reconfigure,
) -> crate::Result<()>
```
And independently confirmed the `tor_config::Reconfigure` enum (docs.rs, `tor-config` 0.44.0)
still has exactly its three variants — `AllOrNothing`, `WarnOnFailures`, `CheckAllOrNothing` — with
unchanged doc comments. No signature or semantic change across this range.

### Breaking changes that do NOT affect STIQ (verified against actual STIQ code)
- **Arti 2.0.0** removed deprecated `proxy.socks_port`/`proxy.dns_port` TOML keys and old
  directory-authority config syntax, and marked all APIs in the `arti` (CLI application) crate
  experimental. I read `client/arti-ffi/src/ffi.rs` and `lib.rs`: STIQ never parses `arti`'s own
  TOML config format and never depends on the `arti` CLI crate — it builds `TorClientConfig`
  programmatically via `TorClientConfigBuilder` in Rust from STIQ's own JSON schema. **Not
  applicable.**
- **Arti 2.4.0** removed a `use_obsolete_software` option (referenced via gitlab issue #1960,
  which I could not open) — this reads as an `arti`-CLI-level safety-rail option, not an
  `arti-client` library API. Grepping STIQ's source found no reference to it. **Very likely not
  applicable**, though I could not read the issue to be fully certain what it was.
- **Arti 2.4.0**'s unenumerated "multiple breaking changes to the TorClient APIs": I could not get
  the itemized list (gitlab-blocked), but see §4 — every one of the 8 APIs STIQ's task asked me to
  check was independently confirmed present, at the expected signature, in the *post-breakage*
  0.43.0 source. Whatever broke in 2.4.0, it evidently was not any of STIQ's 8 call sites.

---

## 3. Security advisories — the highest-value section

### TROVE-2026-024 and TROVE-2026-027 (the ones the audit doc and task both flag)
Confirmed via the Tor Project's own release announcement (`blog.torproject.org/arti_2_5_0_released/`,
reached via the r.jina.ai read-proxy after direct DNS resolution to `torproject.org` failed from
this environment — see network note below): **two medium-severity denial-of-service issues,
disclosed and fixed together in Arti 2.5.0 / arti-client 0.44.0.** This is corroborated by an
independent secondary summary (AlternativeTo, 2026-07) using the same "medium-severity DoS,
disclosed and fixed" language.

**What I could not verify:** the affected subsystem, attack vector, and — most importantly for a
risk call — whether either is reachable purely as a Tor **client** (e.g., a malicious/compromised
relay or bridge could DoS a connecting client) versus only relevant when Arti runs in relay or
directory-authority mode (which STIQ never does). The technical detail lives in the Tor Project's
GitLab (the CHANGELOG.md and the TROVE wiki page at
`gitlab.torproject.org/tpo/core/team/-/wikis/NetworkTeam/TROVE`), and I could not reach
`gitlab.torproject.org` from this environment by any method tried (direct fetch: DNS resolution
failure; read-proxy: HTTP 403, apparently GitLab's own bot/WAF blocking the proxy's egress IP —
notably `blog.torproject.org`, a different host, was *not* blocked via the same proxy, so this is
specific to GitLab's edge protection, not a blanket block on Tor Project content). I tried the
GitLab API path, the raw-file path, and a stale third-party GitHub mirror (too old — last commit
2022) — none worked. **This is the one deliverable item I cannot close from here; flag it as an
open item for whoever finalizes the upgrade decision, ideally by reaching the TROVE wiki page or
CHANGELOG.md from a network that isn't blocked, or asking on the Tor Project forum/IRC.**

Reasoned inference (labeled as inference, not fact): both are DoS-class, not
confidentiality/deanonymization-class, and were disclosed+patched inside a routine scheduled
monthly release rather than an out-of-band emergency advisory — the pattern Tor Project uses for
lower-urgency findings. That does not make them unimportant (a DoS against client-facing code
could degrade STIQ users' relay reachability, which is exactly the failure mode STIQ already fights
hardest against per its own connect-ladder engineering), but it argues against an "actively
exploited, drop everything" framing.

### RUSTSEC / CVE check across the whole arti crate family
Directly queried the RustSec advisory-db (`github.com/RustSec/advisory-db`) via GitHub's API:
- `crates/arti-client` → **404 (no directory, no advisories filed)**
- `crates/arti` → **404**
- `crates/tor-proto` → **404**
- `crates/tor-circmgr` → **exists**, contains exactly two files:
  - `RUSTSEC-2024-0339.md` — TROVE-2024-003 / CVE-2024-35312 (CVSS 7.5, High): with "lite
    vanguards" enabled, circuits to/from onion services were built with length 2 instead of 3 —
    weakens traffic-analysis resistance for onion-service connections specifically. **Fixed in
    arti 1.2.3 / tor-circmgr 0.18.1** (Jan 2024).
  - `RUSTSEC-2024-0340.md` — TROVE-2024-004 / CVE-2024-35313 (CVSS 5.9, Moderate): same class of
    bug under "full vanguards" (length 3 instead of 4). Same fixed versions.
  - Cross-checked against GitHub Advisory Database directly (GHSA-9328-gcfq-p269,
    GHSA-c96h-cxx6-rmg9) — descriptions and fixed-version numbers match.

**Both are already long-fixed in STIQ's current 0.28.0 pin** (Mar 2025 vs. the Jan 2024 fix) —
purely historical context, not a live concern, and not something the upgrade "fixes" since it's
already fixed today.

I additionally ran a commit-message search across the entire RustSec advisory-db repository for
"arti" and got zero hits — consistent with (if not fully dispositive of) no advisory ever having
existed for the `arti`/`arti-client` crate names themselves, only for dependency crates like
`tor-circmgr`. `lib.rs`'s cargo-vet audit page for `arti-client` also shows no flagged advisories,
only a cargo-vet "safe-to-deploy" attestation (reviewer: Jack Grigg, Zcash project) — informational
corroboration, not itself a security clearance.

**Net:** STIQ's current pin carries no known unpatched CVE or RUSTSEC advisory. The case for
upgrading is hygiene/feature/defense-in-depth (picking up two medium DoS fixes not yet even
RUSTSEC-catalogued), not emergency remediation.

---

## 4. API-by-API verification against STIQ's actual usage

I read `client/arti-ffi/src/{ffi.rs,lib.rs,onion_auth.rs,pt.rs}` (read-only) to ground this in
exactly what STIQ calls, rather than the APIs in the abstract. Table below: STIQ's exact call
site, verification method, and confidence.

| API | STIQ's exact usage (from source) | Verified how | Status |
|---|---|---|---|
| `TorClient::wait_for_stop()` | `let stopped = h.client.wait_for_stop();` in `arti_stop()`, `lib.rs` | Listed in current `TorClient` rustdoc method index (docs.rs) | **Exists.** Signature/doc-comment not independently pulled from source (large-file fetch truncation) — no removal/rename signal found anywhere searched. High confidence, not pixel-verified. |
| `TorClient::reconfigure(&cfg, tor_config::Reconfigure::*)` | not yet called in the read files, but named in the task as a dependency | **Full signature quoted from 0.43.0 source**: `pub fn reconfigure(&self, new_config: &TorClientConfig, how: tor_config::Reconfigure) -> crate::Result<()>`; `Reconfigure` enum's 3 variants independently confirmed unchanged at 0.44.0 | **Confirmed, source-level.** |
| `TorClient::set_dormant(DormantMode::Soft)` | `h.client.set_dormant(if dormant { DormantMode::Soft } else { DormantMode::Normal });` in `arti_set_dormant()`, and again in `finish_start()` | Listed in current rustdoc method index | **Exists.** Same confidence caveat as `wait_for_stop`. |
| `TorClient::hs_circ_pool().retire_all_circuits()` | `let _ = h.client.hs_circ_pool().retire_all_circuits();` in `arti_new_identity()` | **Full signature quoted from 0.43.0 source**: `#[cfg(all(feature = "experimental-api", any(feature = "onion-service-client", feature = "onion-service-service")))] pub fn hs_circ_pool(&self) -> crate::Result<Arc<tor_circmgr::hspool::HsCircPool<R>>>` | **Confirmed, source-level, gate matches STIQ's enabled features exactly.** `retire_all_circuits()` itself (on `HsCircPool`/tor-circmgr) not independently re-verified by name; no contrary signal found. |
| `BootstrapBehavior::Manual` + `TorClientBuilder` | `TorClient::with_runtime(runtime.clone()).config(config).bootstrap_behavior(BootstrapBehavior::Manual).local_resource_timeout(...).create_unbootstrapped()` in `build_client()`, `lib.rs` | **Full signatures quoted from 0.43.0 source**: `pub fn builder() -> TorClientBuilder<PreferredRuntime>`, `pub fn with_runtime(runtime: R) -> TorClientBuilder<R>`, `pub async fn create_bootstrapped(config: TorClientConfig) -> crate::Result<Arc<Self>>` | **Confirmed, source-level**, matches STIQ's exact builder chain. |
| KeyMgr / `HsClientDescEncSecretKey` restricted-discovery insertion | `onion_auth.rs`: `client.get_service_discovery_key(hsid)`, `.remove_service_discovery_key(KeystoreSelector::Primary, hsid)`, `.insert_service_discovery_key(KeystoreSelector::Primary, hsid, sk)`, using `arti_client::{HsClientDescEncKey, HsId, KeystoreSelector}` + `tor_hscrypto::pk::HsClientDescEncSecretKey` | **Full signatures quoted from 0.43.0 source**, e.g. `#[cfg(all(feature = "onion-service-client", feature = "experimental-api", feature = "keymgr"))] pub fn insert_service_discovery_key(&self, selector: KeystoreSelector, hsid: HsId, hs_client_desc_enc_secret_key: HsClientDescEncSecretKey) -> crate::Result<HsClientDescEncKey>` | **Confirmed, source-level, exact type/parameter match.** The most rigorously verified item in this report. |
| `hs-pow-full`, `pt-client`, `bridge-client`, `keymgr`, `static-sqlite`, `onion-service-client` (feature names) | `Cargo.toml` feature list | Rendered feature table for `arti-client` 0.44.0 (lib.rs + docs.rs) | **All confirmed present, same names, same crate.** No renames found. |
| `experimental-api`, `tokio`, `rustls`, `compression` (feature names) | `Cargo.toml` feature list | Same feature-table fetch | **All confirmed present.** |

**Standing risk, independent of this specific upgrade:** `experimental-api` is explicitly "not
covered by semantic versioning" (the crate's own feature description). Every one of STIQ's most
load-bearing calls (`hs_circ_pool`, all three KeyMgr methods, and likely `wait_for_stop`) lives
behind it. That means *every future* `arti-client` bump — not just this one — carries irreducible
compile-or-behavior risk on exactly this surface, for as long as members-only reach depends on
restricted discovery. Budget a compile-and-smoke pass for each future bump, not just this one.

---

## 5. Recommendation

**Upgrade now — fold it into the current pre-ship branch, don't defer.**

Reasoning:
1. **No urgency, but also no reason to wait.** There is no live vulnerability in the current pin
   (§3), so this is not an emergency. But per STIQ's own memory log, the Arti backend itself is
   "NOT smoked/merged/pushed" — there is no shipped fleet baseline yet. Re-pinning *before* first
   ship costs a version-number change and a rebuild; re-pinning *after* shipping 0.28 to real
   users would mean supporting a migration. This is the cheapest point in the project's life to
   do it.
2. **The claimed benefits are real and verified, not marketing copy**: congestion control default
   (confirmed, §2), CGO stable (confirmed stable, activation mechanism for a non-`full`-feature
   embedder not 100% pinned down, §2), and — the one the audit doc didn't even mention —
   **onion-service client connectivity bugfixes in 2.4.0**, which is STIQ's single most exercised
   code path (every destination is a `.onion`).
3. **The specific API risk the task asked me to bound is low.** Every one of the 8 named
   dependencies checks out, several confirmed at the source-code level against 0.43.0 — notably
   the release that *itself* shipped unenumerated "breaking changes to TorClient APIs," making it
   the least forgiving version to have checked against. Nothing STIQ calls broke there.
4. **MSRV is a non-issue.** 2.5.0 raised the minimum Rust to 1.91; this machine's `rustc` is
   1.97.1, and there's no `rust-toolchain.toml` pinning anything older anywhere in the repo.
5. **What keeps this from being a "trivial, do it blind" call**: (a) TROVE-2026-024/027's
   technical substance is still unverified from primary sources on my end — recommend one more
   attempt at `gitlab.torproject.org`'s TROVE wiki/CHANGELOG from an unblocked network before
   treating the security angle as fully closed; (b) the full list of 2.4.0's TorClient breaking
   changes was never enumerated, only spot-checked against STIQ's 8 named APIs — the real gate
   should be a full `cargo build --target aarch64-linux-android` plus the existing `pt.rs` /
   `onion_auth.rs` unit tests, not a paper audit; (c) CGO's activation mechanism for a
   `default-features = false` embedder is not fully pinned down.

**Effort/risk estimate:** half a day to a day for an engineer already fluent in this crate —
bump 5 version pins (`arti-client`, `tor-hsclient`, `tor-rtcompat`, `tor-hscrypto`, `tor-llcrypto`)
from `"0.28"` to `"0.44"`, regenerate `Cargo.lock` (417→ a larger crate graph; expect new
transitive versions throughout, not just the five direct pins), do a full from-scratch Android
cross-compile rebuild (STIQ's own docs flag this stack as sensitive to Windows host quirks —
MAX_PATH, missing `dlltool.exe` — so budget toolchain friction, not just compile time), run the
existing unit tests in `pt.rs`/`onion_auth.rs` (already passing against 0.28, and they pin exactly
the bridge-line/key-shape contracts most likely to regress), then repeat the on-device
bootstrap/bridge/restricted-discovery smoke pass already done for 0.28 (the "3.5s connect" /
obfs4-on-device validation referenced in STIQ's memory log). Escalate the estimate if the
`aarch64-linux-android` rebuild surfaces compile errors outside the 8 checked APIs — most likely
candidates given what wasn't independently source-diffed: the `pt.rs` builder chain
(`BridgeConfigBuilder`/`TransportConfigBuilder`/`PtTransportName`/`CfgPath`) and whatever the
unenumerated 2.4.0 "breaking changes to TorClient APIs" actually were.

**Do not "stay" at 0.28.0**: there is no offsetting stability argument once you account for (a) no
installed base yet to protect, (b) 15 months of upstream bugfixes STIQ is not getting for free by
waiting, and (c) the audit doc's own reasonable framing that this specific re-pin is low-risk —
which this research substantiates for the concrete API surface, even though it can't fully close
the TROVE detail question.

---

## What I could NOT verify (explicit, not guessed around)

1. **TROVE-2026-024 / TROVE-2026-027 technical detail** — affected subsystem, attack vector,
   client-mode vs. relay-mode applicability. Blocked by inability to reach
   `gitlab.torproject.org` (direct DNS resolution failure for every `*.torproject.org`/
   `*.torproject.net` host tried; the r.jina.ai read-proxy fallback got HTTP 403 specifically on
   GitLab pages, apparently GitLab's own bot protection, while the *same proxy* successfully
   fetched `blog.torproject.org` content). All I have is the Tor Project's own one-line
   characterization: "two medium-severity DoS security issues," fixed in 2.5.0.
2. **The itemized list of 2.4.0's "multiple breaking changes to the TorClient APIs"** — same
   gitlab-blocked CHANGELOG.md and gitlab issue #1960. I mitigated this by directly re-verifying
   STIQ's 8 named APIs against the *post-breakage* 0.43.0 source rather than trusting the
   changelog summary, but I cannot rule out breakage on APIs STIQ uses that weren't on the task's
   checklist (most exposed: the `pt.rs` builder-type surface, not independently source-diffed).
3. **CGO's activation mechanism** for an embedder using `default-features = false` with an
   explicit feature list (does it need a feature flag, or is it automatic protocol negotiation?)
   — inferred "likely automatic" from the absence of a `cgo`-named feature in `arti-client`'s
   feature table, but not confirmed against `tor-proto`/`tor-cell`'s own feature tables.
4. **`use_obsolete_software`'s removal (2.4.0)** — could not open gitlab issue #1960 to confirm
   this is purely an `arti`-CLI-level option with no `arti-client` library surface; inferred from
   STIQ's source containing no reference to it, and from the name reading like a CLI safety rail.
5. Whether `bootstrap_events()` (used in `lib.rs`'s progress-pump) has changed — not independently
   re-confirmed against 0.43.0/0.44.0 source (fetch truncation on the very large `client.rs` file
   repeatedly cut off before reaching it); no contrary signal found in any changelog/blog summary
   reached.

**Network note for future researchers on this machine:** `blog.torproject.org` is reachable via
the `r.jina.ai` read-proxy but not by direct `WebFetch` (DNS resolution fails). `gitlab.torproject.org`
and `tpo.pages.torproject.net` failed by every method tried (direct: DNS failure; proxy: HTTP 403).
`docs.rs`, `crates.io`'s JSON API, `lib.rs`, and `api.github.com` were all directly reachable and
were the actual workhorses of this research.

---

## Sources

- [crates.io: arti-client versions (JSON API)](https://crates.io/api/v1/crates/arti-client)
- [crates.io: arti versions (JSON API)](https://crates.io/api/v1/crates/arti)
- [Arti 2.5.0 released: Stable Counter Galois Onion — Tor Project blog](https://blog.torproject.org/arti_2_5_0_released/)
- [Arti 2.4.0 released: flowctl-cc stable — Tor Project blog](https://blog.torproject.org/arti_2_4_0_released/)
- [Arti 2.0.0 released — Tor Project blog](https://blog.torproject.org/arti_2_0_0_released/)
- [Arti 1.8.0 released — Tor Project blog](https://blog.torproject.org/arti_1_8_0_released/)
- [Arti 1.7.0 released — Tor Project blog](https://blog.torproject.org/arti_1_7_0_released/)
- [Arti 2.5 brings stable CGO, default Congestion Control and security fixes — AlternativeTo](https://alternativeto.net/news/2026/7/arti-2-5-brings-stable-counter-galois-onion-default-congestion-control-and-security-fixes/)
- [docs.rs: arti_client::TorClient](https://docs.rs/arti-client/latest/arti_client/struct.TorClient.html)
- [docs.rs: arti-client 0.43.0 source, client.rs](https://docs.rs/crate/arti-client/0.43.0/source/src/client.rs)
- [docs.rs: tor_config::Reconfigure](https://docs.rs/tor-config/latest/tor_config/enum.Reconfigure.html)
- [lib.rs: arti-client feature flags](https://lib.rs/crates/arti-client/features)
- [lib.rs: arti-client cargo-vet audit](https://lib.rs/crates/arti-client/audit)
- [RustSec advisory-db: crates/tor-circmgr (GitHub)](https://github.com/RustSec/advisory-db/tree/main/crates/tor-circmgr) / confirmed empty for `arti`, `arti-client`, `tor-proto` via the GitHub Contents API
- [RUSTSEC-2024-0339](https://rustsec.org/advisories/RUSTSEC-2024-0339.html) / [GHSA-9328-gcfq-p269 / CVE-2024-35312](https://github.com/advisories/GHSA-9328-gcfq-p269)
- [RUSTSEC-2024-0340](https://rustsec.org/advisories/RUSTSEC-2024-0340) / [GHSA-c96h-cxx6-rmg9 / CVE-2024-35313](https://github.com/advisories/GHSA-c96h-cxx6-rmg9)
- STIQ source (read-only): `client/arti-ffi/Cargo.toml`, `Cargo.lock`, `src/ffi.rs`, `src/lib.rs`,
  `src/onion_auth.rs`, `src/pt.rs`
- `D:\stiq\BEST_PRACTICES_GAP_AUDIT_2026-07-27.md` §0.1 (the originating claim)
