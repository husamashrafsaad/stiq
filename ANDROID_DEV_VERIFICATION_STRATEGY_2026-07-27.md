# Android Developer Verification — decision strategy (2026-07-27)

Private doc. Top-level `*.md` are denied from the public export (`scripts/export-public.ps1`), which
is exactly why this one lives here and not under `docs/`.

**Read this now, not later.** Of everything in `BEST_PRACTICES_GAP_AUDIT_2026-07-27.md` this is the
most time-boxed: the first enforcement date is roughly nine weeks out (Sept 30, 2026), and — this
is the important correction to the audit's one-line summary — **the decision that actually matters
for STIQ (2027 global sideloading enforcement) is also fixed and not far behind it.** There is no
version of "wait and see" that isn't itself a choice with a deadline.

Everything below is sourced from web research done today (2026-07-27) against Google's own
developer-verification pages, its blog posts, and independent reporting (Android Authority,
9to5Google, TheHackerNews, F-Droid's own forum/open letter, GrapheneOS's forum). **The rules have
changed shape at least twice already this year** (an "other ways to verify" fallback was added in
April 2026 after F-Droid/App-Manager pushback; the free "limited distribution" tier was announced
in March and detailed in June). Treat anything here dated more than a few months out as liable to
move again, and re-check `developer.android.com/developer-verification` before acting on this
document if meaningful time has passed.

---

## 1. What is actually required, per path

There are three distinct things people conflate as "developer verification." They have different
identity costs and, critically, different relevance to a sideloaded, Tor-distributed app like STIQ.

### 1a. Full ("verified") Android Developer Console account

- **Individual**: an official government identity document (accepted types vary by country;
  Google does not publish an exact list), a verified email (6-digit code) and a verified phone
  number (SMS/voice), and a **US$25 one-time fee**.
- **Organization**: all of the above, plus a **D-U-N-S number** (Dun & Bradstreet, free but up to
  28 days to obtain), an organization/business registration document that matches the D-U-N-S
  record, and proof of control of a website via Search Console.
- **Signing key**: the app's release signing key(s) must be registered against the account. If you
  use Play App Signing, Google already holds the key and auto-claims the package. If you don't
  (STIQ doesn't ship through Play), you register the key yourself, and — this is the part that
  bites — Google's default rule assigns a package name to **whichever registered key already has
  the majority of real-world installs**. A late-arriving impersonator with more installs than you
  can out-register you; an "other ways to verify" manual-request fallback exists (added April 2026
  after exactly this complaint from F-Droid-adjacent developers) but Google retains discretion to
  reject it.
- **What's public vs retained**: Google's support page says explicitly that verified **contact
  information (email, phone) "is not shown publicly."** It does *not* say the same for the
  government ID, the organization's registration papers, or the D-U-N-S number — their public/private
  status is simply undocumented, which we should read as "assume Google decides later, don't rely on
  privacy that isn't written down." Separately and importantly: Google states developer verification
  **does not change its existing legal process for government requests for data** — i.e. whatever
  identity you hand over is subject to Google's normal warrant/subpoena compliance, not "hidden by
  design." For a project whose whole model is *the operator cannot be identified even under legal
  pressure*, that sentence is the crux of the problem, not a footnote.

### 1b. "Limited distribution" account (the free, no-ID tier)

- Free, no government ID, no fee. Aimed explicitly at "teachers, students, and hobbyists."
- Registration is per-app and mechanically different: apps are pushed to devices via a **QR
  code/link handshake with explicit on-device user consent**, capped at **20 devices total**.
- This is **not a public-distribution channel** — it is a testing/personal-use allowance. It
  cannot be the answer for "anyone who finds our .onion can install the app," because the cap is
  20 devices, full stop, and there is no path from this tier back to anonymity at scale (Google's
  own docs note you can upgrade to full distribution but not downgrade back).
- Public signup was announced for August 2026; as of this research the exact registration UX
  (does it ask for *any* identity beyond an email account?) is not fully documented yet. Treat as
  unsettled.

### 1c. No registration at all (unregistered app, sideloaded)

- No Google account, no identity, no fee, nothing registered.
- Two install mechanisms survive, both device-side, neither requiring the *developer* to be known
  to Google at all:
  - **ADB** — install via `adb install`, developer mode on. No 24-hour wait, no cap, works exactly
    as it does today, on any Android version. This is explicitly carved out as "the standard method
    for development work" and is not scheduled to change.
  - **"Advanced flow"** — a one-time, per-*device* (not per-app) setting the end user enables
    themselves: developer-mode toggle → an anti-coaching confirmation → device reboot +
    re-authentication (this is specifically designed to break a live scam-call's control of the
    victim's screen) → **a 24-hour wait** → biometric/PIN confirmation → choice of "7 days" or
    "indefinite" advanced-flow enablement. Once enabled, the user can sideload **any** number of
    unregistered apps from **any** source, indefinitely, with no further per-app friction. Google's
    own framing is that this is a deliberate deterrent against *social-engineering scams that need
    urgency*, not a technical ceiling on legitimate use.
- The friction here is **entirely borne by the end user, once**, not by the developer at all. This
  is the one path fully compatible with STIQ's anonymity model, and it is Google's own explicit
  design intent to keep it available — the stated goal of the whole program is to stop anonymous
  *malicious* developers from repeat-offending, not to eliminate sideloading.

---

## 2. What breaks, and when, for a user sideloading this APK

**On the "certified device" concept**: no source found — including Google's own blog and FAQ —
gives a crisp technical definition. Reporting and forum consensus (GrapheneOS's own discussion
threads) converge on "Play Protect certified" — i.e. commercial Android devices shipping Google
Play Services with a valid Google certification, which is the large majority of Android phones
sold outside China. This is enforced by a system service (`com.google.android.verifier`,
"Android Developer Verifier"), which Google began pushing to Android 8+ (one source) / Android 7+
(another source) certified devices via Play Services starting June 2026, ahead of any enforcement
switch being flipped.

### Certified device, Brazil/Indonesia/Singapore/Thailand, after Sept 30 2026

**This is the point on which sources genuinely disagree, and it matters a lot.** Google's own
June 2026 blog post, quoted directly, says enforcement on that date makes "**app registration...
required for participating stores** in Brazil, Indonesia, Singapore, and Thailand" — naming seven
specific storefronts (Play, Honor App Market, Oppo App Market, Galaxy Store, Palm Store,
V-Appstore, GetApps) — and separately says the *global, all-apps, certified-device* requirement
(the one that would catch a raw sideloaded APK) arrives "**in 2027**." Read literally, that means
Sept 30, 2026 gates those seven stores' own catalogs, and a directly-sideloaded STIQ APK in those
four countries is *not yet* blocked on that date.

Multiple secondary outlets (TheHackerNews, mobigyaan, Android Authority in places) describe Sept 30
as the date unregistered apps stop installing "through the normal path" full stop, requiring
ADB/advanced-flow already in those four countries — i.e. sideloading-inclusive, four months before
the primary source's own "2027 = global, all apps" line would suggest. This is not a case where I
can tell you which reporting is stale; it reads as the same ambiguity that produced the April 2026
"tweak" after community pushback, and Google has form for narrowing scope reactively. **Treat Sept
30, 2026 as "somewhere between 'nothing changes for sideloaders' and 'the full advanced-flow/ADB
requirement already applies,' in four specific countries only,** and re-verify close to the date.
Either way, the worst case in this window is the 24-hour advanced-flow delay, once, per device —
never a hard block, and never for ADB.

### Certified device, everywhere else, before 2027

Nothing changes. A user downloads the APK and installs it exactly as today.

### Certified device, anywhere, from 2027 (global rollout)

This is the date to actually plan around. Google's own wording — "expand the Android verification
requirement globally for all apps on certified Android devices in 2027" — is the point at which a
directly-sideloaded, unregistered STIQ APK stops installing through a plain "tap the APK" gesture
on a stock, Play-Services-carrying phone, worldwide. The install doesn't vanish: the user must
either use ADB, or burn the one-time 24-hour advanced-flow delay on that device. After that
one-time cost, updates to an unregistered app install exactly as before (the advanced-flow
setting persists 7 days or indefinitely, user's choice) — this is a friction event, not a wall,
but it is a real, permanent piece of onboarding friction added to "install a censorship-resistant
chat app," which is exactly the moment a nervous or coached user is least likely to push through.
No exact month within 2027 has been published as of this research.

### Uncertified device (custom ROM without Google certification — GrapheneOS, LineageOS, etc.)

Exempt, by construction, at every phase. The enforcement lives in Google Play Services / the
Play-Protect-certified device attestation; a device that was never certified has nothing to
enforce it. GrapheneOS's own community concluded the same thing independently and is tracking it
as "does not apply to us." This is durable for as long as the enforcement mechanism stays tied to
device certification rather than, say, the Play Store account doing the download — nothing found
suggests Google intends to change that architecture, but nothing guarantees it either.

---

## 3. The options, with honest costs

**F-Droid or a similar established channel.** Does not insulate the operator from anything —
F-Droid itself is one of the loudest objectors to this policy precisely because it *cannot* protect
its pseudonymous contributors from the same registration requirement once the 2027 global,
all-apps rule lands; F-Droid published an open letter opposing the policy in February 2026 for
this exact reason. It also doesn't obviously *help* distribution for STIQ specifically: F-Droid
requires reproducible, auditable build metadata and a public source repo under F-Droid's own
inclusion process, which is a mismatch with a project that deliberately keeps a private repo and a
sanitized public mirror with no operator trace. F-Droid moves the compliance problem to a
different party (F-Droid's own maintainers, who are themselves fighting the same fight) rather than
removing it. Verdict: does not solve this for STIQ; worth revisiting only if F-Droid or a
comparable index wins an explicit anonymous/organizational-proxy carve-out from Google, which has
not happened.

**Uncertified devices / custom ROMs.** Fully exempt, cleanly, for as long as the mechanism stays
device-certification-based. The honest cost is the addressable-user-fraction: GrapheneOS,
LineageOS, and similar are a small single-digit-percent sliver of the Android install base — this
is a real userbase for a privacy tool's *core* audience, but it is not "most users," and STIQ's
threat model (ordinary people needing censorship-resistant comms, not just security researchers)
argues for not treating this as sufficient on its own.

**Region timing.** Genuinely just a delay, and a short one. BR/ID/SG/TH hit first (Sept 30, 2026,
scope disputed per §2); everywhere else hits in 2027. There is no region where this doesn't
eventually apply — "wait" buys months, not permanence, and the operative planning horizon (2027)
is close enough that "we'll deal with it when it lands" is barely different from deciding now.

**A verified identity that is not the operator's own (an entity, a proxy).** This is the option
that most needs an honest look rather than a hopeful one:
- It is legitimate in the sense that Google's org-verification path exists exactly for this
  (a legal entity, not a natural person, is submitted). Using a properly formed, arm's-length
  legal entity is not fraud.
- It is **not** an anonymity guarantee. Whoever forms and controls that entity is discoverable
  through the entity's own formation records (jurisdiction-dependent — some let you form an LLC
  with real anonymity, most don't fully), through payment for the $25 fee, through the D-U-N-S
  registration, through the phone/email verification Google demands even for orgs, and — the point
  from §1a worth repeating — through Google's ordinary legal-process compliance if a government
  ever compels disclosure. A proxy entity is a *speed bump* against casual identification, not a
  structural guarantee against a subpoena, and treating it as the latter would be the exact kind
  of unverified assumption this task asked me to flag rather than assert.
- It also creates a **new** durable artifact: a signing key now permanently associated with that
  entity's registration (see §4). If the entity is ever unwound or the person behind it is
  identified, that identification retroactively attaches to every APK signed with that key,
  forever — there's no "re-anonymize the key" option once it's registered.
- Durability verdict: legitimate to set up, not durable as a guarantee, and it converts "the
  operator has no registered identity anywhere" into "the operator has one degree of legal
  indirection," which is a real but bounded improvement.

**Accepting non-installability in enforcing regions.** The plain fallback: ship the APK as today,
accept that from 2027 a certified-device user in an enforcing region pays a one-time 24-hour
advanced-flow tax (or needs ADB) to install it. This is not "the app doesn't work" — it's "the app
has an unusual, Tor-Browser-style install ritual," which is a UX cost STIQ can document and walk
users through, not an existential one. This preserves the anonymity model completely and costs
nothing except user friction that scales with how coached/nervous the installer is.

**Anything this list misses.** Two worth flagging:
- *Google's "other ways to verify" discretionary fallback* (added April 2026) could theoretically
  let a maintainer register a package without the install-share majority check, but it is a
  request Google can simply deny, and nothing found describes it accepting pseudonymous registrants
  — it solves "impersonator has more installs than the real maintainer," not "the maintainer wants
  to stay unidentified."
- *Sanctioned countries are exempt entirely* per Google's own FAQ (no verification checks are
  performed there at all) — not a strategy, just a fact worth knowing: it is not a carve-out STIQ
  should route through, and it says nothing about the non-sanctioned countries STIQ actually cares
  about.

---

## 4. Interaction with the release-keystore decision — ORDER MATTERS

This project's own `BUILDING.md` already flags the keystore decision as live and unresolved: STIQ
release builds currently ship signed with the **committed, public debug keystore**
(`app/build.gradle`, `debug.keystore` / `androiddebugkey`) — explicitly a placeholder, and already
called out there as "generate your own keystore before you hand the first APK to anyone," because
Android identifies an installed app by `applicationId` + signing certificate: switch keys later and
every existing install refuses the update as a different, untrusted app.

Developer verification adds a **second, harder** one-way door on top of the existing one, and it
changes which decision has to come first:

- Whichever signing key ends up as STIQ's real release key is the key that would need to be
  registered, if this project ever registers at all (verified account, org proxy, or even the
  install-share heuristic silently crediting whoever's key first accumulates installs). Once a key
  is registered against an identity, **that binding is permanent and Google states explicitly that
  a lost/rotated key cannot be recovered or re-registered** — there is no "unregister and go
  anonymous again" path.
- This means: **decide whether STIQ will ever pursue any form of Google registration (verified,
  org-proxy, or even opportunistically responding to an "other ways to verify" request) *before*
  generating the permanent release keystore that `BUILDING.md` already says is overdue.** If the
  keystore is generated and shipped first, under the assumption "we'll never register," and that
  assumption later changes (say, because a future team decides the org-proxy path in §3 is worth
  it), the key that's already in millions of installed APKs is the one that has to be registered —
  there's no clean way to introduce a *new* identity binding onto an *already-deployed* key without
  either accepting the old key's install history counts against you under the majority-install
  heuristic, or breaking every existing install with a key rotation.
- Concretely: **the identity/registration decision is upstream of the keystore decision, not the
  reverse.** If the answer in §5 is "never register, sideload-only, forever" — as recommended below
  — then the keystore decision in `BUILDING.md` can proceed on its own schedule with no new
  constraint from this document. If there's any chance the answer becomes "register via a proxy
  entity later," the keystore should be generated *by or in coordination with* whatever proxy
  identity would eventually register it, not generated first and retrofitted.

---

## 5. Recommendation

**Do not register with Google in any form — verified, limited, or proxy-entity — for STIQ.
Commit explicitly to the "no registration, sideload via ADB/advanced-flow" path, and treat the
2027 global rollout as the real planning date, not Sept 30, 2026.**

Reasoning:

1. The project's foundational commitment (this repo's own CLAUDE.md) is that the operator's
   identity appears nowhere, ever, including under legal process — that's why the public mirror
   sanitizes commit authorship down to a fixed pseudonymous identity. Google's own documentation
   states plainly that developer-verification data is subject to ordinary government legal
   process. Registering anything — even via a proxy entity — trades a *structural* guarantee (no
   identity exists to compel) for a *procedural* one (an identity exists, and is one legal step
   removed) at exactly the layer this project has decided not to compromise on for anything else.
2. The actual cost of *not* registering is bounded and known: a one-time, user-side, 24-hour
   advanced-flow delay (or ADB) starting sometime in 2027, on certified devices, in enforcing
   regions. That is a real UX tax, comparable in kind to the friction Tor Browser or F-Droid users
   already accept, and it is fully mitigable with in-app install instructions — it is not a wall.
3. The proxy-entity option (§3) does not remove the exposure this project cares about; it narrows
   it by one hop while adding a brand-new permanent artifact (a registered signing key tied to that
   entity) that cannot later be un-bound. That is a worse trade than accepting the friction.
4. Custom-ROM exemption and region-timing are real but partial mitigations, not substitutes for a
   decision — they reduce how many users hit the friction, not whether the project has a stance.

**Act on this by:** treat the keystore decision in `BUILDING.md` as now explicitly informed by this
choice — generate the real release keystore on the assumption it will **never** be registered with
Google, store it exactly as sensitively as any other durable operator-linkable secret, and do not
revisit that assumption casually, because reversing it later is the expensive direction (§4).

**Date to act by:** the keystore decision should be closed **before** the next public release
build is cut with a permanent key — that is the actual forcing function, not a calendar date, and
per `BUILDING.md` it is already overdue independent of this document. For the verification question
specifically, there is no action required before 2027, but this document's conclusion (never
register) should be treated as settled *now* precisely so it doesn't get revisited under time
pressure once 2027 enforcement actually starts landing. If Google's scope for Sept 30, 2026 turns
out to be the broader, sideloading-inclusive reading described by secondary sources in §2 rather
than the store-only reading in its own blog post, that would move real friction for
Brazil/Indonesia/Singapore/Thailand users into this year — worth a specific re-check in
September 2026, close to the date, rather than waiting for 2027 to confirm.

---

## Sources consulted (2026-07-27)

- `developer.android.com/developer-verification` (main page), `.../guides/faq`,
  `.../guides/limited-distribution`
- `support.google.com/android-developer-console/answer/16561738` (overview),
  `.../answer/16641416` (identity verification specifics)
- `android-developers.googleblog.com` posts: March 2026 ("Balancing openness and choice with
  safety"), June 2026 ("Building a safer ecosystem together")
- Android Authority: sideloading-changes-timeline; how-android-app-verification-works;
  24-hour-lock announcement
- 9to5Google, June 2026: verifier rollout / progress timeline
- TheHackerNews, June 2026: Sept 30 deadline announcement
- PiunikaWeb, April 2026: the "other ways to verify" scope tweak (App Manager / F-Droid friction)
- F-Droid: open letter opposing developer verification (Feb 2026); F-Droid forum thread on
  sideloading scope
- GrapheneOS discussion forum: device-certification exemption reasoning
- Help Net Security, June 2026: rollout-by-market summary

Everything above was retrieved via live web search/fetch during this session; none of it was
answered from training-data memory, per the task's instruction that this topic has moved since any
plausible training cutoff.
