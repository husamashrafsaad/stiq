# PLAN.md — Encrypted, Anonymous, Append-Only Community Platform

> **Status:** Steps 1–7 complete (scaffold; relay whitelist; Tor fronting; client Tor transport; Nostr relay/cache; invite onboarding; hardware-backed key storage). Steps 8–17 pending. Native seams scaffolded pending an on-device build: Tor daemon (`client/native/`), Tor-routed socket (`StiqSocket`), SQLite store, QR render/scan, secure keystore (`StiqKeystore`).
> **Last updated:** 2026-06-10
> **Purpose:** Single source of truth for the build. Every step is scoped so a fresh
> session (cold context) can pick it up and finish it inside **≤ 50% of one 5-hour
> Fable-low credit session** — targeted at ~30–45% each for headroom.

---

## 1. Product Summary

A private, append-only community platform for a closed, pre-authorized group, built on
**Nostr over Tor v3 hidden services**. The client is a cross-platform mobile app
(Android + iOS) presenting a **Reddit-style single-community feed** with tags, voting,
and threaded comments, plus **encrypted direct messages**. No proprietary cryptography
or routing is invented; everything maps to vetted open standards.

### Locked decisions (confirmed with stakeholder)

| Decision | Choice | Rationale |
|---|---|---|
| Network model | **Nostr relay model** (decentralized, relay-mediated) | Works over Tor + mobile; supports offline sync. Not true device-to-device P2P. |
| Community structure | **Single community + tags** | One shared feed with flair-style tag filtering instead of multiple subreddits. |
| Private messaging | **Yes — NIP-17 encrypted DMs** | Sealed, gift-wrapped, metadata-resistant. Deferrable after the public feed works. |

---

## 2. Core Technology Stack

Developers **must not** invent proprietary cryptography or routing. Execution relies
strictly on these vetted, open-source standards:

- **Protocol:** Nostr — NIP-01 (basic protocol), NIP-28 (public chat baseline).
- **Cryptography:** secp256k1 elliptic-curve key pairs (standard Bitcoin/Nostr crypto).
- **Network / transport:** Tor Onion Services (v3) with Pluggable Transports
  (obfs4 or Snowflake).
- **Backend (relay):** lightweight Rust or Go Nostr relay — fork of `strfry` or
  `nostr-rs-relay`.
- **Frontend (client):** cross-platform mobile framework (React Native or Flutter)
  with a **bundled** Tor daemon.

### Reddit-feature → Nostr-standard mapping

| Reddit concept | Nostr standard |
|---|---|
| Posts (single community feed) | kind 1 (NIP-01) |
| Tags / flairs | `t` tags (NIP-12) |
| Upvotes / downvotes | reactions, kind 7 (NIP-25) |
| Threaded comments | reply threading (NIP-10 / NIP-22) |
| Hot / New / Top sorting | client-side, computed over cached events |
| Moderation ("remove") | kind 1984 reports (NIP-56) |
| Private DMs | sealed gift wraps, kind 1059 (NIP-17) |

---

## 3. Architecture Mandates

### 3.1 Relay (backend) — a "dumb" message broker

- **Hidden-service only:** hosted exclusively as a Tor v3 `.onion`. Deny **all**
  incoming clearnet traffic. No public IPv4/IPv6 exposure.
- **Zero-logging:** all HTTP/TCP logging disabled. Never log incoming IPs — not even
  Tor exit nodes. Prefer removing any reverse proxy entirely over configuring it quiet.
- **Whitelist enforcement:** modified to include an `allowed_pubkeys` list. Any event
  signed by a pubkey not on the list is dropped **before storage**. Prevents spam,
  DDoS, and unauthorized access by actors who discover the `.onion` address.

### 3.2 Client (frontend) — interface, key manager, Tor proxy

- **Bundled routing:** bundles a Tor daemon natively. Must **not** depend on a separate
  app (e.g. Orbot).
- **Mandatory obfuscation:** defaults to Tor bridges (obfs4 or Snowflake) to disguise
  traffic as HTTPS/WebRTC and bypass DPI by hostile telecom providers.
- **Stateless cache:** pulls messages via WebSockets over Tor; caches locally in SQLite
  for offline reading. **No** telemetry, crash reports, or analytics — anywhere.
- **No fallback:** if Tor fails, show an offline state. **Never** attempt a clearnet
  connection to the relay.

### 3.3 Identity & onboarding — pre-authorized, out-of-band

- **Key format:** `nsec` (private) / `npub` (public).
- **Flow:** (1) admin generates a key pair on an offline device → (2) admin adds the
  new `npub` to the relay whitelist → (3) admin generates a QR containing the `nsec`
  and the relay `.onion` URL → (4) user installs the blank app, taps "Scan Invite,"
  scans the QR.
- **Hardware security:** `nsec` stored in the device's hardware-backed Keystore
  (Android) or Secure Enclave (iOS). Never written to SQLite or logs; non-exportable.

### 3.4 Moderation — append-only, client-side filtered

- **Role designation:** moderator `npub`s are **hardcoded** in the frontend.
- **Moderation events:** "Remove" emits a signed kind-1984 (NIP-56) event referencing
  the offending post ID, signed by the moderator's key.
- **Client-side filter:** on sync, download all kind-1 and kind-1984 events. Before
  rendering the main feed, hide any post whose ID matches a 1984 event from an
  authorized moderator `npub`.
- **Transparency log:** a secondary "Moderation Log" tab inverts the filter — shows only
  hidden posts, each alongside the `npub` of the admin who hid it.

### 3.5 Wrench-attack mitigation — device compromise

- **Auto-lock:** biometric or PIN required after 1 minute of inactivity.
- **Dual PIN:**
  - *Standard PIN* — opens the app normally.
  - *Duress PIN* — silently and permanently deletes the `nsec` from the Secure
    Enclave/Keystore, wipes the SQLite cache (including DMs), and opens a blank,
    unconfigured state, indistinguishable from a fresh install.

---

## 4. Cross-Cutting Design Flags

### 4.1 Whitelist vs NIP-17 DMs (must resolve before Step 16)

The relay whitelist (Step 2) rejects events from non-whitelisted pubkeys, but NIP-17
gift-wraps each DM under an **ephemeral random pubkey** to hide the sender — so a strict
pubkey whitelist would reject **every** DM. Pick one:

- **(a)** Exempt kind `1059` from the whitelist — simple, but reopens the spam/DDoS
  vector the whitelist exists to close.
- **(b) [Recommended]** Require proof-of-work (NIP-13) on gift wraps — keeps spam cost
  high without identifying senders.
- **(c)** Rate-limit gift wraps per Tor circuit.

### 4.2 Budget discipline

- A few smaller steps beat one borderline step. If a step trends toward ~45%, **stop,
  commit, and hand off** rather than cross 50%.
- Each step ends with a concrete, verifiable **exit criterion**.
- Credit consumption cannot be metered exactly; sizes are conservative estimates. When
  in doubt, split.

---

## 5. Step Plan (17 steps)

Budgets are fractions of one 5-hour Fable-low session. **(parallel-safe)** = no
dependency on an unfinished step.

### Phase 0 — Foundations

**Step 1 — Framework decision + monorepo scaffold** — ~30% — *deps: none*
- Choose React Native vs Flutter on one hard gate: which has the better-maintained
  native Tor binding for **both** platforms (`Tor.framework` iOS;
  `tor-onion-proxy-library` or `arti` Android). Record the decision + rationale in an ADR.
- Scaffold repo: `/relay`, `/client`, `/docs`, `/proto`. Wire CI lint/build only.
- **Exit:** empty app builds on one platform; ADR committed.

### Phase 1 — Relay (backend)

**Step 2 — Fork relay + whitelist middleware** — ~40% — *deps: 1* — *(parallel-safe)*
- Fork `nostr-rs-relay` (Rust) or `strfry` (Go). Add `allowed_pubkeys` config + a
  rejection hook dropping any event whose signer isn't whitelisted, **before** storage.
  Whitelist must pass kinds 1, 7, comments, 1984 (and later the 1059 exemption per §4.1).
- **Exit:** unit test — whitelisted pubkey accepted, non-whitelisted rejected — passes
  over plain WebSocket (no Tor yet).

**Step 3 — Tor hidden service + zero-logging hardening** — ~35% — *deps: 2*
- Deploy relay as Tor v3 `.onion`. Bind to localhost only; firewall/deny all clearnet
  ingress. Disable all access logging; ideally remove any reverse proxy.
- **Exit:** relay reachable only via `.onion`; no IPs in logs; external port scan returns
  nothing.

### Phase 2 — Client transport

**Step 4 — Bundle Tor daemon + bridge obfuscation** — ~45% — *deps: 1*
- Embed Tor daemon natively (no Orbot). Default to obfs4 bridges; stub Snowflake as a
  togglable second transport. Enforce **no clearnet fallback** — one path only (Tor),
  surfacing an offline state on failure.
- **Exit:** app bootstraps Tor, shows "connected via bridge," shows offline state when
  Tor is force-failed.
- *Densest native step. Split if needed: 4a (Tor embed) / 4b (bridges + no-fallback).*

**Step 5 — Nostr WebSocket client + SQLite cache** — ~40% — *deps: 4*
- Connect to relay `.onion` over the Tor socket; subscribe to kinds 1, 7, comments,
  1984, 1059. Cache events in SQLite for offline reads. CI check fails on known
  analytics/telemetry packages.
- **Exit:** posts sync over Tor and render from cache while offline.

### Phase 3 — Identity

**Step 6 — Onboarding: QR generate + scan + import** — ~40% — *deps: none*
- Admin-side QR generator (encodes `nsec` + relay `.onion`); client "Scan Invite" flow
  parses and validates both fields. Build before key storage — it's the most fragile UX.
- **Exit:** scanning a generated QR populates an in-memory session bound to the relay.

**Step 7 — Hardware-backed key storage** — ~30% — *deps: 6*
- Persist `nsec` into Android Keystore / iOS Secure Enclave; never to SQLite or logs.
  Signing pulls from the secure store.
- **Exit:** key survives restart, is non-exportable, signs an event.

### Phase 4 — Moderation

**Step 8 — Moderation events + hardcoded mod npubs** — ~30% — *deps: 5*
- Hardcode moderator `npub`s. "Remove" emits a signed kind-1984 event referencing the
  offending post ID.
- **Exit:** a mod action produces a valid signed 1984 event that lands on the relay.

**Step 9 — Client-side filter + Moderation Log tab** — ~35% — *deps: 8*
- Main feed hides posts with a matching 1984 event from an authorized mod. "Moderation
  Log" tab inverts the filter, showing hidden posts + the admin `npub` that hid each.
- **Exit:** a removed post leaves the main feed and appears in the log with attribution.

### Phase 5 — Device-compromise mitigation

**Step 10 — Auto-lock + dual PIN scaffolding** — ~30% — *deps: none*
- Biometric/PIN gate after 1 min inactivity. Register two PIN slots (standard + duress)
  without destructive behavior yet.
- **Exit:** app locks on timeout; both PINs unlock to a placeholder.

**Step 11 — Duress wipe** — ~40% — *deps: 7, 10*
- Duress PIN silently deletes `nsec` from secure store, wipes SQLite cache (incl. DMs),
  resets to blank unconfigured state — visually identical to a normal unlock until done.
- **Exit:** entering the duress PIN leaves a clean device with the key irrecoverable;
  verify the key is gone from the secure store, not just the DB. *Test destructively
  against throwaway data in its own focused session — irreversible by design.*

### Phase 6 — Reddit-like content UI

**Step 12 — Feed shell + tagged post composer** — ~45% — *deps: 5*
- Reddit-style card list for the single-community feed. Composer emits kind 1 with `t`
  tags (NIP-12) via a flair-style tag picker.
- **Exit:** compose a tagged post; it renders as a feed card.
- *Dense — split into 12a (feed list) / 12b (composer + tags) if it crowds budget.*

**Step 13 — Voting + score** — ~30% — *deps: 12*
- Up/down via NIP-25 reactions (kind 7); score aggregated client-side from cached
  reactions; optimistic UI.
- **Exit:** vote emits kind 7; score updates and persists across restart.

**Step 14 — Threaded comments** — ~40% — *deps: 12*
- NIP-10 / NIP-22 reply threading; nested, collapsible comment view.
- **Exit:** reply renders nested under its parent; threads survive offline.

**Step 15 — Tag browse/filter + Hot/New/Top sort** — ~40% — *deps: 12, 13*
- Flair-style tag bar filters the feed. Sorting computed over cached events: New =
  `created_at`, Top = score, Hot = score with recency decay.
- **Exit:** switching tag/sort reorders the cached feed with no refetch.

### Phase 7 — Encrypted DMs

**Step 16 — NIP-17 DM send/receive plumbing** — ~40% — *deps: 5, 7*
- Gift-wrapped sealed DMs: subscribe to kind 1059, unwrap, decrypt. Resolve the
  whitelist conflict here (recommend NIP-13 PoW, §4.1). Decide encrypted-at-rest vs
  Secure-Enclave-gated cache.
- **Exit:** two test keys exchange a sealed DM over the relay; sender metadata hidden.

**Step 17 — DM inbox + thread UI** — ~35% — *deps: 16, 11*
- Inbox list, conversation view, composer. Wire into duress wipe so DM history is
  cleared too.
- **Exit:** full DM round-trip in UI; duress wipe leaves no DM trace.

---

## 6. Sequencing & Parallelism

```
Step 1 ─┬─> Step 2 ──> Step 3                 (relay track)
        ├─> Step 4 ──> Step 5 ─┬─> Step 8 ──> Step 9        (moderation)
        │                      ├─> Step 12 ─┬─> Step 13 ─> Step 15
        │                      │            └─> Step 14
        │                      └─> Step 16 ──> Step 17      (DMs)
Step 6 ──> Step 7 ─┐
Step 10 ───────────┴─> Step 11
(Step 16 also needs Step 7; Step 17 also needs Step 11)
```

- **Independent starters (can begin immediately):** Steps 1, 6, 10.
- **Relay track (Steps 2–3)** can run in parallel with the **client track** after Step 1.
- **DMs (Steps 16–17)** are cleanly deferrable — ship the public feed first.

---

## 7. Definition of Done (whole project)

- [ ] Relay reachable **only** via `.onion`; clearnet port scan returns nothing; no IPs
      in any log.
- [ ] Non-whitelisted pubkeys rejected; DM spam mitigation (§4.1) in place.
- [ ] App bundles Tor, defaults to obfs4 bridges, never falls back to clearnet.
- [ ] No telemetry/analytics SDK linked (enforced in CI).
- [ ] QR onboarding imports a key into the hardware-backed secure store; key
      non-exportable and survives restart.
- [ ] Single-community feed: post, tag, vote, comment, sort by Hot/New/Top.
- [ ] Moderation hides posts in the main feed and surfaces them in the Moderation Log
      with admin attribution.
- [ ] Auto-lock after 1 min; standard PIN opens normally.
- [ ] Duress PIN irrecoverably wipes key + SQLite cache (incl. DMs) to a blank state.
- [ ] NIP-17 DMs send/receive with sender metadata hidden; duress wipe clears DM history.

---

## 8. Open Decisions (need an answer before the dependent step)

1. **React Native vs Flutter** — decided in Step 1.
2. **DM spam mitigation** — pick (a)/(b)/(c) from §4.1 — needed for Step 16.
3. **DM cache at rest** — encrypted-at-rest vs Secure-Enclave-gated — needed for Step 16.
4. **Snowflake** — ship in v1 or stub behind obfs4 — touched in Step 4.
