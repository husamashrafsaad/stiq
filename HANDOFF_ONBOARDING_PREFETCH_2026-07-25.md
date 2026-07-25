# Onboarding ladder rework + first-run community prefetch — 2026-07-25

Branch `claude/onboarding-prefetch` off `00eb005`.

## What changed, and why

The connecting step's checklist had four rows, but only two of them were phases a member could act
on, and the ladder ended the moment the credential was approved. So onboarding declared success
while the app was still completely empty: `completeEnrollment` opens a **fresh, empty** per-(cid,
slot) SQLCipher store, and App.tsx only points the feed relay at the community *after* that. The
first screen a new member ever sees is the Updates tab (MainScreen lands there on a first entry —
`communityEntry.ts`), and it rendered against a cold cache and filled in over Tor while they
watched. The join had already cost 30–90s connecting; the app then felt broken for another 30.

The ladder is now four **real** rungs:

| # | Row | Green when |
|---|-----|-----------|
| 0 | Starting Tor | unchanged — the daemon's real bootstrap state |
| 1 | Exchanging keys | the blind credential exchange returned a Session |
| 2 | Getting your community ready | the community's real store is warm |
| 3 | Approved — welcome in | terminal |

Rows 1+2 of the old ladder ("Building an encrypted circuit" / "Sending your one-time request code")
collapse into one: both narrated halves of a single authentication a member cannot act on
separately. The circuit-open proof was **not** dropped — it still drives the live subtitle, which is
where "we reached your community" belongs. Row 1 deliberately does *not* green on circuit-open: an
open circuit is a transport fact, not an accepted invite, and checking off "Exchanging keys" on it
would tell a member with a spent code that their exchange succeeded moments before it fails.

## Architecture

`client/src/onboarding/prefetchCommunity.ts` (new). The moment the exchange returns a Session we
already know everything needed to talk to the community for real:

- `cid = communityId(session.relayUrl)` — the store namespace
- a **pre-minted account slot** — handed to `completeEnrollment` so it adopts that exact database
- the organizer pubkey — the org-config subscription's author scope

So it opens that store through the host's own `createStore` factory and runs the **real**
`RelayClient` with the **real** `createFeedAndDmPlan` into it over a dedicated Tor socket. Nothing is
re-implemented — subscription shapes, ingest gate, signature verify, dedupe and the paced inbound
drain are all the production ones. (A second hand-written "what to REQ" list is exactly the shape
that goes stale silently; see `stiq-parallel-dev-divergent-elements`.)

`getMyPubkey` returns `undefined`, which reduces the plan to `feed` + `org-config` and drops the DM
inbox, self-lists, space-key deliveries, draft deliveries and self identity-enc profile. That is
correct, not a limitation: a member who has never existed in this community has none of those. What
*is* there — the organizer's kind-30078 docs (log page, guide, featured, rules, labels, limits,
moderators, `stiq:token-keys`), the kind-30311 channel definitions, and the feed's bounded first
page — is exactly what the Updates tab renders and what the first post needs.

**Nothing identity-bearing is written.** No secret key, no credential, no KeyRing slot, no community
record. A kill between the connecting step and "Enter the community" leaves an orphan DB file under
a slot id nothing references — not a half-enrolled account. Enrollment stays the single moment
identity is committed.

## Two waves

- **Essentials (blocks the connecting screen).** Resolves on the relay's EOSE of the plan, or a 20s
  cap, or a dead socket. Bounded and never rejects, so the ladder can await it unguarded and is
  still guaranteed to advance.
- **Bulk (does not block).** Recent messages for the newest 8 channel definitions, issued as one
  bounded `fetchByFilter`. Runs while the member picks a handle and a gradient — human time turned
  into download time. Under `SCOPED_CHANNEL_SYNC` those messages are off the firehose and the plan's
  `channels` sub is omitted for someone who has joined nothing, so without this, tapping into a
  space from Updates lands on an empty room.

## Tokens

`drawTokens` reads the credential from `identity` and the issuer keys from `communities.active()`,
so it genuinely cannot run before enrollment. Instead `onEnroll` kicks the first posting-token draw
the instant enrollment completes and `activeRelayUrl` has moved — rather than waiting for
`startRelay`'s proactive top-up, which cannot fire until the feed relay's onion rendezvous
completes. This only works *because* of the prefetch: `stiq:token-keys` is already in the store, so
the draw is one round-trip instead of the two the 2026-07-21 fresh-enroll gap cost.

## Handoff points (the fragile joints)

1. **`completeEnrollment(..., {slotId})`** — the slot id IS the store namespace. Mint a fresh one and
   everything downloaded is orphaned in a file nothing reopens, with no other symptom than the empty
   Updates tab this feature exists to prevent. Pinned by
   `client/src/app/enrollAdoptsPrefetchedStore.test.ts`.
2. **`prefetch.finish()` before `completeEnrollment`** — releases the native SQLCipher handle before
   the same file is reopened.
3. **`onExitAddCommunity`** — an abandoned additive join must release the handle; enrollment is the
   only other consumer.

## Known limit (stated, not papered over)

"Essentials in" means the relay EOSE'd the plan, and `RelayClient` also settles a subscription the
relay CLOSEs outright. If a relay ever enforced `read_auth_required` (false in production; this
connection carries no NIP-42 AUTH because it has no identity to authenticate with), the subs would
be refused, the rung would check off against an empty store, and the member would land on the cold
Updates tab they land on today. That is the correct failure: this makes a good case faster and is
never load-bearing for correctness.

## Verification

- `npm run typecheck` — clean.
- `npm test` — full suite, see the run recorded with this branch.
- New: `client/src/onboarding/prefetchCommunity.test.ts` (8 cases — plan shape incl. *no* npub-scoped
  filter, EOSE completion into the host store, cap, dead socket, unopenable store, bulk wave
  targeting, `finish()` idempotence).
- New: `client/src/app/enrollAdoptsPrefetchedStore.test.ts` (3 cases — adoption, no-slot control,
  empty-namespace safety).
- Rewritten: `OnboardingScreen.connecting.test.tsx` for the four-rung ladder.

**NOT device-smoked.** The prefetch's real behaviour over Tor — how long the essentials rung actually
holds on a live onion, whether 20s is the right cap — has only been reasoned about, not measured.
That is the first thing to check on a field build.
