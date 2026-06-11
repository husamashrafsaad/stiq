# PLAN.md — Encrypted, Anonymous, Append-Only Community Platform

> **Status: all 21 steps complete** at the TS/Go layer (native modules are scaffolded seams pending an on-device build). Steps 18–21 (anonymous comments §3.6, profiles + discovery guard §3.8, account-owned channels §3.7) implemented + tested: client 138 jest tests green, relay all packages green. §4.1 resolved (NIP-13 PoW gates kind-1059 DMs and ephemeral kind-1111 anonymous comments). Steps 2/6/7 reworked for unlinkable membership (§4.3); Step 14 reworked for anonymous comments (§4.4). **Open follow-ups:** (1) wire NIP-13 PoW into the gift wrap; (2) navigation stack (post→profile→channel) + on-device build of the native seams; (3) §8 open decisions.
> **Plan change (2026-06-11) — DONE:** onboarding redesigned for **anonymous, unlinkable membership** (member's key generated on-device; organizers cannot link a member to their account, §3.3). Reworked relay (RFC 9474 blind credentials via circl, real-tested), client onboarding (on-device key + two-way blind exchange), and key storage (credential). Native/integration seams pending on-device build: Tor daemon (`client/native/`), Tor-routed socket (`StiqSocket`), SQLite store, QR render/scan, secure keystore (`StiqKeystore`), client blind-RSA (`@cloudflare/blindrsa-ts`).
> **Last updated:** 2026-06-11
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
| Membership | **Anonymous & unlinkable** — on-device key + blind-signed credential (RFC 9474), two-way sign-up | Organizers authorize members without learning their account, even if they run the relay (§3.3). Planned for either relay-operator model. |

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
| Anonymous comments | kind 1111 signed by a per-comment **ephemeral** key + mod-encrypted attribution (§3.6) |
| User channels (Telegram-like) | channel create kind 40 + broadcast kind 42 (NIP-28), owned by the creator npub (§3.7) |
| Profiles & discovery | kind 0 metadata; channels found only via a post author's profile (§3.8) |

---

## 3. Architecture Mandates

### 3.1 Relay (backend) — a "dumb" message broker

- **Hidden-service only:** hosted exclusively as a Tor v3 `.onion`. Deny **all**
  incoming clearnet traffic. No public IPv4/IPv6 exposure.
- **Zero-logging:** all HTTP/TCP logging disabled. Never log incoming IPs — not even
  Tor exit nodes. Prefer removing any reverse proxy entirely over configuring it quiet.
- **Membership enforcement:** the relay accepts events only from `npub`s that have bound a
  valid, unspent membership credential (§3.3); everything else is dropped **before
  storage**. Prevents spam, DDoS, and unauthorized access by actors who discover the
  `.onion` address — *without* the operator learning who any member is. (The shipped v1
  uses a static `allowed_pubkeys` list; see §4.3 for the credential rework.)

### 3.2 Client (frontend) — interface, key manager, Tor proxy

- **Bundled routing:** bundles a Tor daemon natively. Must **not** depend on a separate
  app (e.g. Orbot).
- **Mandatory obfuscation:** defaults to Tor bridges (obfs4 or Snowflake) to disguise
  traffic as HTTPS/WebRTC and bypass DPI by hostile telecom providers.
- **Stateless cache:** pulls messages via WebSockets over Tor; caches locally in SQLite
  for offline reading. **No** telemetry, crash reports, or analytics — anywhere.
- **No fallback:** if Tor fails, show an offline state. **Never** attempt a clearnet
  connection to the relay.

### 3.3 Identity & onboarding — anonymous, unlinkable membership

**Goal: authorizing a member must not reveal which account they post under.** Organizers
can let someone in, but they must not be able to tie that person to their posts — even if
the organizers also run the relay. To achieve this, the **member's app generates its own
key on the device**, the organizers never see it, and authorization is carried by a
separate, *unlinkable* membership credential.

- **Key format:** `nsec` (private) / `npub` (public). The keypair is generated **on the
  member's device** and never leaves it. Organizers never see the `npub`.
- **Membership credential (blind signatures, RFC 9474):** the organizer ("issuer") holds
  an RSA issuer keypair; its public key is bundled in the app and known to the relay. At
  sign-up the issuer signs a token the member chose **without seeing it** (blind
  signature), so the issuer cannot later recognize it. The member ends up with a valid
  credential `(token, signature)` that proves "a real organizer authorized me" but is
  **not** linkable to the sign-up session or to the member's identity.
- **Binding (first connect):** the member's app publishes a one-time binding event signed
  by their own `npub` that carries `(token, signature)`. The relay verifies the issuer
  signature, checks the token is unspent, marks it spent, and accepts that `npub` from
  then on. Because the token was blinded at issuance, the organizer cannot link
  `npub ↔ person`, even as the relay operator.
- **One credential = one account:** a token can be bound only once (the relay keeps a
  spent-token set), so credentials can't be shared to mint many accounts. A new member, a
  lost device, or a re-enroll needs a fresh credential from an organizer.
- **Hardware security:** the on-device `nsec` **and** the membership credential are stored
  in the device's hardware-backed Keystore (Android) / Secure Enclave (iOS). Never written
  to SQLite or logs; non-exportable.
- **Moderation is unaffected:** moderators still act on the posting `npub` (§3.4) — they
  just never learn the real-world identity behind it.

#### What sign-up looks like for a community member (friendly view)

> You don't make an account or a password, and you never type anything in. When you meet an
> organizer in person:
>
> 1. **Install the app.** It quietly creates your private identity *on your phone*. Nobody
>    else — not even the organizers — can see it or copy it off your device.
> 2. **Show your code.** The app shows a QR code. This code does **not** reveal your
>    identity; it's a sealed request for membership.
> 3. **The organizer scans it and shows you one back.** Their app stamps your request as
>    "approved" without being able to see what's inside it, then shows you a QR to scan.
> 4. **Scan their code. Done.** You're now a member and can read and post.
>
> The result: the organizer knows *they let someone in*, but has **no way to tell which
> account is yours** or which posts you wrote. Your membership and your identity are kept
> separate on purpose. Keep your phone locked — your membership lives only on this device,
> so look after it (and see the duress-PIN protection in §3.5).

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

### 3.6 Anonymous comments — public-anonymous, moderator-attributable

Comments must be **anonymous to the public but attributable to moderators**. Posts stay
pseudonymous under the author's `npub` (so a profile can be reached, §3.8); comments do not
reveal the author to the public, yet moderators can still see who commented and act on it.

- **Public anonymity (cryptographic, not UI-only):** each comment (kind 1111) is signed by
  a **fresh per-comment ephemeral key**, never the author's `npub`. The public — and anyone
  reading raw relay events — cannot link a comment to its author. (UI-only hiding is
  insufficient for this threat model, since the relay stores the events.)
- **Moderator attribution:** the comment carries an `attribution` tag = the author's `npub`
  plus a self-signature, **encrypted (NIP-44) to each hardcoded moderator** (§3.4). Only a
  moderator can decrypt it; they see exactly who commented. Non-moderators see an anonymous
  comment.
- **Relay admission:** the ephemeral signer is not a bound member, so (like NIP-17 DMs,
  §4.1) anonymous comments are admitted via **NIP-13 proof-of-work** rather than membership.
  A lower difficulty than DMs is acceptable.
- **Moderation:** "Remove" still works — a kind-1984 report references the comment id, and
  clients hide it (§3.4). Moderators additionally learn the underlying `npub` for
  out-of-band accountability. *Relay-level banning of an anonymous author's future comments
  is a known limitation (ephemeral keys) — see §4.4 / §8.*

### 3.7 Channels — Telegram-like, owned by an account

Users can create **channels**: an owner broadcasts; others read (and may react / comment
anonymously per §3.6). Built on **NIP-28**.

- **Create:** a `kind 40` channel-creation event, **signed by the owner's `npub`** — the
  channel is *attached to that account*. Metadata (name/about/picture) via `kind 41`.
- **Broadcast:** the owner posts `kind 42` messages tagged with the channel id. By default a
  channel is **owner-broadcast** (only the creator posts); reactions/comments by others
  follow the normal (anonymous-comment) rules.
- **Membership-gated:** the owner is a bound member; the relay accepts `kind 40/41/42` from
  bound npubs (added to the permitted kinds).
- **No global directory:** channels are **not** listed or searchable (§3.8).

### 3.8 Profiles & discovery — reachable only from a post

There is **no channel directory and no user search**. Discovery is organic and profile-bound:

- A **post** is pseudonymous under the author's `npub`. Seeing a post (e.g. liking it) lets
  a reader open that author's **profile** (`kind 0` metadata + the channels they created).
- A **channel is discoverable only through its owner's profile** — which is only reachable
  from one of the owner's posts. Comments (anonymous, §3.6) never expose an author, so they
  are not a discovery path.
- **Enforced at the relay:** a subscription for `kind 0/40/41/42` **must** include an
  `authors` or channel-`#e` filter — the relay rejects unbounded "give me all channels /
  all profiles" queries, so the channel/profile set cannot be enumerated.

---

## 4. Cross-Cutting Design Flags

### 4.1 Accepted-npub set vs NIP-17 DMs (must resolve before Step 16)

The relay accepts events only from a bound `npub` (one that redeemed a membership
credential, §3.3), but NIP-17 gift-wraps each DM under an **ephemeral random pubkey** to
hide the sender — so it will never be in the accepted set. Pick one:

- **(a)** Exempt kind `1059` from the accepted-set check — simple, but reopens the
  spam/DDoS vector membership control exists to close.
- **(b) [Recommended]** Require proof-of-work (NIP-13) on gift wraps — keeps spam cost
  high without identifying senders.
- **(c)** Rate-limit gift wraps per Tor circuit.

### 4.3 Unlinkable membership — rework of Steps 2, 6, 7 (added after Step 7)

The anonymous-membership requirement (§3.3) changes work already shipped. These steps are
functionally complete but must be **revised** before the unlinkable model is real:

- **Step 2/3 (relay):** replace the static `allowed_pubkeys` list with (i) bundled issuer
  RSA public key(s), (ii) a persistent **spent-token set**, (iii) a persistent
  **bound-npub set**. Admission: accept a binding event carrying a valid, unspent
  credential (then bind its `npub`); accept normal events from bound `npub`s; drop the
  rest. Still fails closed. Blind-RSA verify via a vetted lib (e.g. `cloudflare/circl`).
- **Step 6 (onboarding):** the QR no longer carries an `nsec`. The app generates the key
  on-device and runs the **two-way** blind-credential exchange (member shows a blinded
  token; issuer blind-signs; member unblinds). A separate non-secret community QR (relay
  `.onion` + issuer public key) bootstraps the app. Use a vetted RFC 9474 lib (e.g.
  `@cloudflare/blindrsa-ts`).
- **Step 7 (key storage):** additionally store the membership credential `(token,
  signature)` in the hardware keystore alongside the on-device key.
- **Issuer tool:** a small offline "issuer" app/CLI for organizers that holds the RSA
  issuer key and blind-signs members' tokens (scan QR → sign → show QR). New sub-task.

### 4.4 Anonymous comments — rework of Step 14 (added after Step 17)

The anonymous-comment requirement (§3.6) changes the shipped comment model, which signs
kind-1111 with the author's `npub` (publicly visible). Rework (Step 18):

- **Client:** sign comments with a per-comment ephemeral key; attach the author's `npub` +
  self-signature **encrypted (NIP-44) to each moderator**; mine NIP-13 PoW for relay
  admission; on the moderator build, decrypt the attribution to show the author.
- **Relay:** admit ephemeral-signed kind-1111 via PoW (like 1059), not membership.
- **Thread builder (Step 14):** unchanged — it keys on event ids, not author.
- **Known limitation:** moderators can hide a comment and learn its author, but cannot make
  the relay block that author's *future* (ephemeral) comments without a nullifier/revocation
  scheme — see §8.

### 4.2 Budget discipline

- A few smaller steps beat one borderline step. If a step trends toward ~45%, **stop,
  commit, and hand off** rather than cross 50%.
- Each step ends with a concrete, verifiable **exit criterion**.
- Credit consumption cannot be metered exactly; sizes are conservative estimates. When
  in doubt, split.

---

## 5. Step Plan (21 steps)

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

**Step 2 — Fork relay + admission middleware** — ~40% — *deps: 1* — *(parallel-safe)*
- Fork `nostr-rs-relay` (Rust) or `strfry` (Go). Add a rejection hook dropping any
  unauthorized event **before** storage. Permitted kinds 1, 7, comments, 1984 (and later
  the 1059 exemption per §4.1).
- **Exit:** unit test — authorized pubkey accepted, unauthorized rejected — passes over
  plain WebSocket (no Tor yet).
- **REVISION (§4.3):** the shipped version uses a static `allowed_pubkeys` list. For
  unlinkable membership, replace it with issuer-RSA-public-key verification + a
  spent-token set + a bound-`npub` set (accept a valid credential binding, then accept
  that `npub`). Still fails closed.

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

**Step 6 — Onboarding: on-device key + two-way blind-credential exchange** — ~45% — *deps: none*
- The app generates the keypair **on-device**; organizers never see the `npub`. A
  non-secret community QR (relay `.onion` + issuer RSA public key) bootstraps the app. The
  member runs the **two-way** sign-up: show a blinded membership token → issuer blind-signs
  it → member unblinds into a credential `(token, signature)` (RFC 9474, §3.3).
  Most fragile UX — build first.
- **Exit:** a member-generated identity holds a valid issuer-signed credential whose token
  is unlinkable to the issuance session (verified by the issuer public key in tests).
- *Shipped v1 (`4d0ec76`) encoded an admin-supplied `nsec` in a one-way QR. That is being
  replaced by this unlinkable model (§4.3). Includes a small offline **issuer** tool for
  organizers (hold RSA key; scan → blind-sign → show QR).*
- *Dense — split if needed: 6a (on-device key + credential storage) / 6b (two-way exchange
  + issuer tool).*

**Step 7 — Hardware-backed key + credential storage** — ~30% — *deps: 6*
- Persist the on-device `nsec` **and** the membership credential into Android Keystore /
  iOS Secure Enclave; never to SQLite or logs. Signing pulls from the secure store.
- **Exit:** key + credential survive restart, are non-exportable; the key signs an event
  and the credential is retrievable for the relay binding.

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

### Phase 8 — Anonymous comments, profiles & channels

**Step 18 — Anonymous comments rework** — ~45% — *deps: 14, 8, 16* — *(reworks Step 14, §4.4)*
- Client: sign comments with a per-comment ephemeral key; attach the author `npub` +
  self-signature **NIP-44-encrypted to each moderator**; mine NIP-13 PoW. Moderator build
  decrypts the attribution. Relay: admit ephemeral kind-1111 via PoW (reuse the §4.1 path).
- **Exit:** a comment carries no public author; a moderator key recovers the author; a
  non-moderator cannot; the relay accepts it via PoW. *Dense — split 18a (crypto) / 18b
  (relay PoW + mod-side reveal UI).*

**Step 19 — Profiles + discovery guard** — ~35% — *deps: 5, 12*
- Client: a profile screen for a post author's `npub` (kind-0 metadata + their channels),
  reachable by tapping a post author; **no user search / no channel directory**. Relay:
  reject unbounded `kind 0/40/41/42` subscriptions (require an `authors` or channel-`#e`
  filter) so the set can't be enumerated (§3.8).
- **Exit:** a channel/profile is reachable from a post author but not by any "browse all"
  query (relay rejects it); tested over the WebSocket.

**Step 20 — Channels: create + broadcast (NIP-28)** — ~40% — *deps: 5, 7, 19*
- Client: create a channel (kind 40, signed by the owner npub; metadata kind 41) and
  broadcast posts (kind 42) into it; subscribe/read a channel by id. Relay: accept kind
  40/41/42 from bound members. Channels are attached to the creator's account (§3.7).
- **Exit:** an owner creates a channel and broadcasts; a reader who has the channel id (from
  the owner's profile) syncs its messages over Tor.

**Step 21 — Channel + profile UI** — ~35% — *deps: 19, 20*
- Channel view (owner broadcast + anonymous comments/reactions), "create channel" + owner
  composer, and the channels list on a profile. Wire into navigation and the duress wipe.
- **Exit:** create → broadcast → read a channel in the UI; channels appear on the owner's
  profile and nowhere else.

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
        Step 14 + 16 ──> Step 18 (anonymous comments)
        Step 12 ──> Step 19 ──> Step 20 ──> Step 21 (profiles + channels)
(Step 16 also needs Step 7; Step 17 also needs Step 11)
```

- **Independent starters (can begin immediately):** Steps 1, 6, 10.
- **Relay track (Steps 2–3)** can run in parallel with the **client track** after Step 1.
- **DMs (Steps 16–17)** are cleanly deferrable — ship the public feed first.

---

## 7. Definition of Done (whole project)

- [ ] Relay reachable **only** via `.onion`; clearnet port scan returns nothing; no IPs
      in any log.
- [ ] Only members with a valid, unspent credential are accepted; organizers cannot link
      `npub` ↔ person (§3.3); DM spam mitigation (§4.1) in place.
- [ ] App bundles Tor, defaults to obfs4 bridges, never falls back to clearnet.
- [ ] No telemetry/analytics SDK linked (enforced in CI).
- [ ] Member key is generated on-device (organizers never see the `npub`); key + unlinkable
      membership credential live in the hardware-backed store, non-exportable, surviving
      restart.
- [ ] Single-community feed: post, tag, vote, comment, sort by Hot/New/Top.
- [ ] Moderation hides posts in the main feed and surfaces them in the Moderation Log
      with admin attribution.
- [ ] Auto-lock after 1 min; standard PIN opens normally.
- [ ] Duress PIN irrecoverably wipes key + SQLite cache (incl. DMs) to a blank state.
- [ ] NIP-17 DMs send/receive with sender metadata hidden; duress wipe clears DM history.
- [ ] Comments are anonymous to the public (ephemeral-signed) but a moderator key recovers
      the author (§3.6).
- [ ] Users create account-owned channels (NIP-28); owner broadcasts, others read.
- [ ] Channels/profiles are reachable only from a post author's profile; the relay rejects
      unbounded enumeration queries (§3.8).

---

## 8. Open Decisions (need an answer before the dependent step)

1. **React Native vs Flutter** — decided in Step 1.
2. **DM spam mitigation** — pick (a)/(b)/(c) from §4.1 — needed for Step 16.
3. **DM cache at rest** — encrypted-at-rest vs Secure-Enclave-gated — needed for Step 16.
4. **Snowflake** — ship in v1 or stub behind obfs4 — touched in Step 4.
5. **Issuer key management** — where the RSA issuer key lives, how organizers share signing
   duty, and rotation cadence — needed for the Step 6 revision (§4.3).
6. **Member revocation** — post-binding, organizers can ban a posting `npub`; revoking a
   credential *before* binding needs issuer-key rotation (mass re-issue). Confirm this is
   acceptable, or design epoch/short-lived credentials. Needed for Step 6 revision.
7. **Community bootstrap QR** — how the non-secret relay `.onion` + issuer public key reach
   a new member's blank app (printed QR, link, bundled). Needed for Step 6 revision.
8. **Anonymous-comment author banning** — moderators learn an anonymous commenter's `npub`
   but can't make the relay block their future ephemeral-signed comments. Accept (hide +
   out-of-band only), or add a nullifier/revocation scheme? Needed for Step 18 (§3.6, §4.4).
9. **Anonymous-comment PoW difficulty** — comments are more frequent than DMs; pick a
   difficulty that deters spam without hurting battery/UX. Needed for Step 18.
10. **Channel posting model** — owner-broadcast only (default), or allow designated
    co-posters / open membership channels? Needed for Step 20.
11. **Channel spam/abuse** — anyone bound can create channels (kind 40); cap per account or
    rely on no-directory obscurity + moderation? Needed for Step 20.
