# OPEN ITEMS — claude/beat-bitchat-perf, as of vc17 "2.4-parity" (2026-07-28)

The living punch list for this branch's build. Companion to
`HANDOFF_ARTI_CBT_OUTAGE_2026-07-28.md` (the outage root-cause + compatibility audit) and
`HANDOFF_ARTI_SESSION3_2026-07-28.md`. Branch is NOT merged to master; merging stays user-gated
— and merging is now the express GOAL: the user wants MASTER capable of building both engines,
which this branch's two-APK system delivers on merge.

**On the phone right now:** vc16 "2.3-embedfresh" (installed 2026-07-28 late evening; its smoke
CONFIRMED the relay outage over — probe verified attempt 7 / 25.9s on the first post-restart cold
start, server shows live client websockets). vc15's §2.1c/§3.1 feature smoke still pending manual
UI verification, plus vc16's embed/edit checklist.
**Staged next (phone was unplugged):** the vc17 "2.4-parity" PAIR @d8414ce4 —
`stiq-vc17-parity-d8414ce4-arti-arm64.apk` + `stiq-vc17-parity-d8414ce4-ctor-arm64.apk` in
`D:\stiq`. vc17 = master parity merge (swipe-back on every pushed page + space-join surfacing)
+ the TWO-APK system (`tor` flavor dimension: arti/ctor, same features, same appId+signing,
versionName suffix names the engine) + the gradient-propagation fix batch (new standing
`identity-beacons` sub — the beacon carrier had NO subscriber anywhere, so gradient edits only
reached peers via the editor's next post; header/compose avatars now read the runtime store, not
stale feed items; locked-key announce retried on unlock). Install the -arti one over vc16 with
`adb install -r`; the -ctor one is the crossgrade twin for engine A/B testing.
**2026-07-28 evening relay-onion outage (server-side, NOT a client bug):** all onions on
`tor@default` went dark while the daemon ran healthy with fresh consensus (12-day uptime,
`Log err file /dev/null` hides diagnostics). Ops findings: the local probe client `tor@stiqclient`
has NO `ClientOnionAuthDir` and BOTH service onions enforce v3 client-auth
(`authorized_clients/*.auth`) — so local curl probes are structurally blind, outage or not; the
only honest reachability oracle is an authenticated client (the phone). Control-port watch after
restart: descriptors CREATED + UPLOADED, 13 HSDirs acked (relay) / 4 (dashboard), zero FAILED.
Temporary notice log now at `/var/log/tor/notices.log` via `torrc.d/zz-temp-outage-log.conf` —
remove + `systemctl reload tor@default` to return to log-dark once stable.

## 1. Closed this session (context for what remains)

| Item | State |
|---|---|
| Arti CBT 10ms floor strangling ALL onion-service circuits (both field bugs) | **FIXED** vc13 — `cbtmintimeout=10000` override, device-verified |
| "Posts inside channels not loading for some channels" | **FIXED** vc14 — since-poisoned scoped subs; `buildOpenChatFilters` now always carries a newest-50 backfill page alongside the `since` tail (channels AND groups) |
| Exhaustion copy said "check your connection" for a genuinely SPENT allowance | **FIXED on branch, not yet in an installed build** — ok-but-empty draws now record `quotaSpent`; `exhaustionReason` says "allowance used, refills automatically". Rides the next APK. |
| openGroups: open-but-unjoined group lost its sub on reconnect | FIXED vc13 |
| Probe blocking connect / late Tor start / serial bridge fetch | FIXED vc13 (0.9s start, 4.4s connected) |
| Embed/edit freshness batch (two audits, 2026-07-28 evening): edit-stale embed previews (getEvent read raw store, never the fold), space-sealed NIP-44 ciphertext passed through as preview text, comment embeds with unfetched roots = dead taps, `requestedEventCoords` permanent blacklist ("Fetching event…" stranded all session), silent dead tap on any uncached embed target, edits re-notifying + outranking newer broadcasts (centre/live push/headless) | **FIXED vc16** @82958c65 — foldChannelEdit/foldGroupChatEdit into getEvent; decryptSpaceMessages on embeds; root id-fetch; fetchNaddr idiom completed in fetchEventDoc; MainScreen pending-open retry loop; editTargetId gates in all 3 notify paths. Tests: embedFresh 12, headlessNotify+1, regressions 172 green |
| Arti build behind master's UX (swipe-back gesture, space-join surfacing) | **FIXED vc17** @08352f07 — master merged into the branch; 3 conflicts (stamp, ChannelView, GroupView — both sides additive); 164 merge-suite tests green |
| Two-APK system: master should build BOTH engines | **BUILT vc17** @427273ca — `tor` flavor dimension (arti/ctor); C-tor engine resurrected byte-identical from c7047c05^ into `src/ctor/`; arti Kotlin + jniLibs moved to `src/arti/`; flavor-scoped deps/R8 keeps/manifest service; JS probes StiqArti→StiqTor→Unavailable (createTorBackend + daemonControl); CTorBackend speaks the classic 5-event contract (no installReach → TorManager returns false → restart path); torVersion pin gate restored; transportContract pins BOTH native ends. Both APKs built + lib-verified (arti: libarti_mobile+PTs, no tor/gojni; ctor: libtor+libgojni, no arti). Lands on master at merge |
| "Updating the gradient doesn't work" (field, vc16 smoke) | **FIXED vc17** @d8414ce4 — three pre-existing causes: beacon carrier (30078 d="identity") had NO subscriber anywhere (new author-unscoped, since-less, paginated `identity-beacons` sub); MainScreen header/compose avatar read stale feed-derived gradient for zero-post viewers (new myCraftedGradient prop off the runtime store); locked-key announce swallowed silently (pending flag, retried on unlock). Plus stale "first-claim-wins" comments corrected — gradients are latest-wins |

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

STILL OPEN from the same family:
  b. Refuse to publish a space-gated kind token-less when `space_tokens_required` is known-true
     and the refill is in flight (queue via the durable-pending machinery instead). Much smaller
     now that (c) is closed — the known-true signal is finally reliable.
  c. **CLOSED (vc15, 2026-07-28)** — sticky per-community enforcement flags, exactly the design
     above: `explicitEnforcedFlags` (capabilities.ts) recovers which fields a NIP-11 doc REALLY
     advertised; AppRuntime keeps the union of explicit advertisements per community
     (`_stickyEnforced`, persisted via app/stickyEnforcement.ts under `stiq.caps.enforced.sticky.
     <cid>`) and overlays it on `_relayCaps` after every parse, workspace load, and switch. An
     explicit fresh advertisement still flips flags in EITHER direction (T-G3b preserved —
     reconnectCapsFlush suite still green); absence/fetch-failure never downgrades; the record
     survives restarts so the cold-start pre-fetch window attaches tokens too. Tests:
     capabilitiesSticky (5) + AppRuntime.capsSticky (3).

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

### 2.4 Embed/edit freshness — residuals NOT fixed in vc16 (deliberate scope cut)
From the two 2026-07-28 audits; ranked, none data-loss class:
  a. A post the moderation filter excludes (hidden/muted/auto-modded/double-spend loser) still
     DEAD-TAPS: getEvent resolves it and renders a real preview card, but openEmbedTarget's only
     post path is `feed.items.find` (buildModeratedFeed output) so navigation can never land.
     Needs a product decision: honest "not available" affordance vs read-only detail view.
  b. No scroll/highlight-to-target: a comment embed opens the ROOT at the top (no anchor to the
     comment); a group-message embed opens the whole group view (no single-message overlay
     exists). Medium UI feature.
  c. `stiq:msg:` tokens are frozen decrypted snapshots BY DESIGN (msgEmbed.ts documents the
     privacy tradeoff) — a later edit never updates them. Flagged, not a bug.
  d. SUSPECTED (no numeric repro): an edit to a message in a joined-but-NEVER-OPENED channel can
     miss the reconnect window — the standing `channels` sub is limit-only-50 across the whole
     real+decoy cover set (privacy shape, structurally can't carry per-coordinate `since`).
     Opening the channel heals it via the per-space backfill. Same family as §2.2.
  e. No loading affordance on a pending embed tap: the tap now COMPLETES when the fetch lands
     (vc16), but during the up-to-15s window the card shows no spinner/progress state.

## 3. OPEN — needs organizer/protocol work (not client-solo)

### 3.1 kind-30079 private-space key redelivery — **CLOSED (vc15, 2026-07-28), client-only**
The original sketch here was WRONG about who holds the keys: space keys are minted and delivered
by the OWNER/ADMIN DEVICES (createGroup/rotateSpaceKey → per-member 30079 wraps), never by the
organizer — so no organizer deploy was ever needed. Shipped, zero relay changes (verified against
relay source: 30078/30079 in DefaultAllowedKinds; GroupGuard passes non-group kinds; only `stiq:`
d-tags are organizer-reserved; 30078 outside both token gates):
  • REQUESTER: opening a private space with no usable key (or holding an older epoch than cached
    messages' `ke` proves is in use) publishes ONE addressable kind-30078
    `d="space-key-request:<spaceId>"`, h-tagged (AppRuntime.maybeRequestSpaceKeyRedelivery, fired
    from sweepInvitedAfterKeys after hydration; once per space per session).
  • RESPONDER: any keyed admin ingesting the request re-runs deliverCurrentSpaceKeyTo for that
    member — deliberately BYPASSING the `_deliveredKeyTo` watermark (the watermark says "sent",
    the request proves "never arrived"; the request wins). Roster-gated (39002) so an outsider can
    never extract a key; CURRENT epoch only, so a rejoiner never recovers rotation-locked history;
    created_at-deduped per (space, requester).
  • RECOVERY FILTERS: the group's on-open scoped sub now also carries
    `{kinds:[30079], '#h':[id], limit:100}` (the standing space-keys sub's GLOBAL since can pin
    above a missed delivery — same since-poisoning shape as the vc14 message bug, healed the same
    way) and the exact-`d` request filter so admins actually receive the asks
    (buildSpaceKeyRecoveryFilters; never `#p` — no member deanonymization on this connection).
  Liveness contract: an admin must OPEN the space to answer — identical to the existing
  39002-driven key backfill, so no new availability assumption. Tests: membership.keyRequest (3),
  subscriptionPlan.keyRecovery (2), AppRuntime.keyRedelivery (8).
  Residual (minor, documented): a member missing only OLD epochs keeps that history hidden — by
  design (current-epoch-only matches every other delivery path's security posture); NIP-53
  channels are plaintext today so nothing to heal there.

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
