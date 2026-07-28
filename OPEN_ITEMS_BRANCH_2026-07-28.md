# OPEN ITEMS — claude/beat-bitchat-perf, as of vc14 "2.1-backfill" (2026-07-28)

The living punch list for this branch's build. Companion to
`HANDOFF_ARTI_CBT_OUTAGE_2026-07-28.md` (the outage root-cause + compatibility audit) and
`HANDOFF_ARTI_SESSION3_2026-07-28.md`. Branch is NOT merged to master; merging stays user-gated.

**On the phone right now:** vc14 `stiq-vc14-backfill-bc54e741-arm64.apk` (JS-only delta over vc13;
same .so). Smoke: 0.90s to Tor start, connected 4.4s, install-auth 2 creds, probe verified
attempt-1 in 5.8s, zero warnings.

## 1. Closed this session (context for what remains)

| Item | State |
|---|---|
| Arti CBT 10ms floor strangling ALL onion-service circuits (both field bugs) | **FIXED** vc13 — `cbtmintimeout=10000` override, device-verified |
| "Posts inside channels not loading for some channels" | **FIXED** vc14 — since-poisoned scoped subs; `buildOpenChatFilters` now always carries a newest-50 backfill page alongside the `since` tail (channels AND groups) |
| Exhaustion copy said "check your connection" for a genuinely SPENT allowance | **FIXED on branch, not yet in an installed build** — ok-but-empty draws now record `quotaSpent`; `exhaustionReason` says "allowance used, refills automatically". Rides the next APK. |
| openGroups: open-but-unjoined group lost its sub on reconnect | FIXED vc13 |
| Probe blocking connect / late Tor start / serial bridge fetch | FIXED vc13 (0.9s start, 4.4s connected) |

## 2. OPEN — needs code, workable client-side

### 2.1 "You're out of tokens to send here." after a TOKEN-LESS send — FIXED on branch (option a)
The wording the user reported comes from `calmRejection`'s `space_token_required` arm
(`feed/rejectionMessages.ts`), NOT from the wallet-exhaustion path. Mechanism during the outage:
EVENT frames rode the existing healthy WS while token DRAWS (fresh isolated rendezvous circuits)
died under the CBT bug — so a channel message could reach the relay token-less/stale and get
rejected as "out of tokens" while the member had plenty of quota. Implemented (rides next APK):
`AppRuntime.sendReasonsSnapshot` now substitutes the transport-honest
`DRAW_TIMEOUT_TOKEN_REASON` ("couldn't top up over the connection — cancel and send again") for
any token-family rejection recorded while `_lastDrawFailure` is a recent TIMEOUT; the structured
`timedOut`/`quotaSpent` markers now flow into `_lastDrawFailure` from every draw site, and an
ok-but-EMPTY refill finally distinguishes "allowance spent" from "connection" in
`exhaustionReason`. Tests: rejectionMessages 33/33, AppRuntime.exhaustionReason 9/9.

STILL OPEN from the same family (deliberately not done now):
  b. Refuse to publish a space-gated kind token-less when `space_tokens_required` is known-true
     and the refill is in flight (queue via the durable-pending machinery instead).
  c. CONFIRMED (audited 2026-07-28): the constant fallback caps set `spaceTokensRequired: false`
     (`nostr/capabilities.ts`), and the reconnect flush resets to the fallback until the caps doc
     renegotiates. So whenever the relay WS is up but the NIP-11 fetch is failing/slow (its own
     circuit — the outage's exact split-brain), a token-enforcing community receives token-less
     space writes BY DESIGN and rejects them as "out of tokens". Fix design (not implemented —
     touches persistence + the reconnect flush contract): make enforcement flags STICKY per
     community — once a community has advertised `space_tokens_required: true`, keep attaching
     tokens until an explicit fresh caps doc says false; never downgrade on absence/fetch-failure.
     The inverse hazard (attaching against a non-enforcing relay kills writes) stays covered
     because the sticky bit only ever sets from an explicit advertisement.

### 2.2 Backfill depth is bounded at COLD_FEED_LIMIT (50)
vc14's on-open backfill heals holes ≤50 messages deep per space. A hole deeper than 50 below a
poisoned watermark stays invisible, and Channel/Group views have NO scroll-back pagination (the
feed has `requestOlder`; spaces don't). Proper fix: a `requestOlder`-style `until` pager for
`channel:<coord>` / `group:<id>` wired to the views' top-of-list. Medium-size UI+runtime feature.

### 2.3 Draw-timeout vs quota on the READ path — VERIFIED SOUND (no work)
Checked 2026-07-28: `unlockContentEpoch`'s read-draw returns `transient: drawn.timedOut === true`;
`noteLockedEpochs` keeps a transient failure on the short retry ladder as 'pending' and only marks
terminal (`lastFatal` → quiet members-only card) after UNLOCK_MAX_TRANSIENT_ATTEMPTS with no
answer, or on an explicit organizer refusal. Correct as-is.

## 3. OPEN — needs organizer/protocol work (not client-solo)

### 3.1 kind-30079 private-space key redelivery
A private space whose key delivery never reached this device renders a legitimate-looking
"No messages yet." (`decryptSpaceMessages` drops undecryptables; `hydrateSpaceKeys` never
re-requests). Needs a client → organizer "re-deliver keys for space X" request path (the organizer
holds the keys; the client can only ask). Sketch: reuse the mailbox request pattern draws use
(throwaway reply key, organizer answers with a fresh 30079 to the member's real pubkey mixed into
the normal delivery flow). Organizer-side deploy required — coordinate with the fleet.

## 4. WATCH — deliberate, monitored, no action

- `newCircuit()` = `retire_all_circuits()` (heavier than C-tor's rate-limited NEWNYM). App-level
  cadence is the only limiter and it is sound: no rotation before the 3rd consecutive failure,
  then every other (`reconnectBackoff.ts` RELAY_NEWNYM_AFTER/EVERY, tested). Benign under the CBT
  floor. Re-examine only if rotation storms show up in the field.
- `getHttpTunnelPort()` — Arti has no HTTP CONNECT front; StiqWebProxy falls back to reader mode.
  Accepted, documented gap.
- CBT learning still ON above the 10s floor — intended. If a future arti release changes
  `cbtmintimeout` semantics, re-verify (`arti_init_logging`'s comment has the debug recipe;
  env_filter costs ~+400KB, LOCAL builds only).
- Standing `channels` sub stays limit-only-50 across the cover set — by design (privacy shape);
  the vc14 on-open backfill is what compensates per space.

## 5. USER-GATED — operator decisions, not agent work

1. **Merge to master** — the whole branch (4+2 commits) remains unmerged on purpose.
2. **Fleet distribution + version stamp** — tree says 14/"2.1-backfill"; decide the fleet stamp
   and rebuild BOTH ABIs if it changes (`.so` is byte-compare, never trust timestamps).
3. **Field pass** — the direct verification of the two field bugs: open the previously-empty
   channels/groups/spaces, post in a channel, draw tokens. If a channel still looks thin, the hole
   is deeper than 50 (→ §2.2), which is diagnosable by posting once and seeing ONLY newest-50
   history around it.

## 6. Upstream report candidate — arti CBT × circuit-isolated mobile clients (draft, ready to file)

> **Title:** Learned CBT with 10ms `cbtmintimeout` starves onion-service circuits for
> circuit-per-stream clients
>
> **Component:** tor-circmgr (0.44.0), timeouts/pareto.rs
>
> A mobile client using `SocksAuthIsolation`-style per-stream isolation observes hundreds of fast
> 3-hop builds on a good network. Once `cbtmincircs` (100) is crossed, the learned 80th-percentile
> timeout collapses toward the floor — and arti's `cbt_min_timeout` default is **10ms** (C-tor's
> effective client floor is 1500ms plus a reset heuristic). Onion-service circuit work (HsDir,
> intro, rendezvous — inherently slower than bare 3-hop builds) then fails wholesale with
> `Circuit took too long to build` while bootstrap reports 100%; `hspool` logs "Too many
> preemptive onion service circuits failed". The state persists in the state dir, so the failure
> survives restarts ("worked day 1, broke day 2"). Workaround we ship:
> `override_net_params().insert("cbtmintimeout", 10_000)`. Suggested upstream remedies: raise the
> default floor to C-tor's; or exclude/duplicate the estimator for HS-purpose builds; or clamp the
> learned timeout by circuit purpose. Repro data available (Samsung S23, Android 14, arti-client
> 0.44.0, ~200 isolated streams/session).

File via GitLab (tpo/core/arti) from a non-attributable account if pursued — same identity rules
as the public mirror.

## 7. Standing constraints (unchanged)

Sonnet-only subagents ≤ high effort; never build+test concurrently on this 8GB box; Arti DEBUG
tracing never ships; public mirror carries no operator identity; agent shell can push the private
repo (verified again today) but merging is the user's.
