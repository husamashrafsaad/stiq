# content_encryption flip runbook (mirror-aware, post-T5.2)

The fleet flip that turns on sealed bodies + metered reads. **Every step here is user-gated —
never executed autonomously.** Prereq state (verified 2026-07-29): prod relay advertises
`content_encryption:false` + `read_auth_required:false`; it was flipped true 2026-07-21 and rolled
back 2026-07-22 (stale-sealing hazard — the client guard now lives in `blindSigner.ts`, consulted
fresh on every sign). T5.2 (decrypt-everywhere) is DONE on `claude/t52-decrypt-everywhere`:
every client surface is sealed-content-safe and `blind/sealedEverywhere.test.ts` enforces it.
WI-4 verified late joiners can unlock every past epoch — history stays readable for new members.

## Order of operations

1. **Merge + build + distribute the T5.2 client to the WHOLE fleet first.** versionCode/versionName
   discipline (client/CLAUDE.md); confirm installed versions on the fleet — it has silently
   drifted before. A pre-T5.2 client on a sealing community renders empty bodies outside the feed
   and flatlined votes; that is what this ordering prevents.
2. **Only then flip — from the organizer dashboard (the primary mechanism):** Activation tab →
   "Content encryption — censorable reads". The toggle is guardrailed (requires domain
   separation), confirms the members-will-break-if-not-updated hazard, writes
   `content_encryption` + `read_auth_required` into the relay config write-before-mutate, the
   relay hot-reloads, and the organizer immediately re-broadcasts `stiq:token-keys` +
   `stiq:content-epoch` so the fleet picks the change up live. Everything ships dark until this
   switch; no SSH needed. (Headless alternative: the `STIQ_CONTENT_ENCRYPTION=1` path in
   `deploy/stiq-up.sh` 9c does the same via a re-run.) POSTING stays uncensorable regardless —
   this gates reads only.
3. **If you used the stiq-up.sh path** (relay restarted rather than hot-reloaded), restart
   `stiq-organizer` after the relay swap (its WS sticks CLOSING). The dashboard toggle path
   hot-reloads and needs no restarts.
4. **Mirrors (if any are attached): re-export + re-attach immediately after the flip.** On the
   primary: `stiq-up.sh --export-mirror-bundle <out>`; on each mirror: `stiq-up.sh --attach
   <bundle>`. The bundle carries the enforcement flags, so each mirror's NIP-11 advertises exactly
   what the primary enforces. (Client sealing keys off the PRIMARY's caps + per-cid sticky record
   only — a lagging mirror can't unseal anyone — but a drifted mirror advertisement is still
   operator noise; keep them in lock-step.)
5. **Rollback (avoid):** re-flipping false re-creates the 07-22 stale-sealing hazard. The client
   guard now fails closed (an explicit `content_encryption:false` from the primary stops sealing
   on the very next post, cached epoch key or not), but posts sealed while it was on stay sealed —
   readable only via the read-token unlock. Treat the flip as one-way in spirit.
6. **Marketing site:** after the flip settles, upgrade the privacy ledger's RELAY row (it
   deliberately still says the relay can read shared spaces). The ORGANIZER row stays as-is — the
   issuer holds every epoch key, and the organizer can still read shared spaces; the site must
   keep saying so.

## What the flip changes, per party

- **Members (updated client):** bodies seal automatically; sealed history unlocks via read tokens
  (one token per epoch, auto-driven by `noteLockedEpochs`). Late joiners can unlock every epoch
  ≤ now — the issuer retains all past K_E by design.
- **Relay + every mirror:** stores ciphertext only for blind-post kinds (1, 30023, 1111 + hybrid,
  feed/channel 7, 30351, 31925). Mirrors hold no decryption material at all (attach-mode ships
  only public keys) — blind by construction, not by policy.
- **Organizer:** unchanged power — mints/holds epoch keys, meters reads, can refuse a
  read-revoked member's future draws (`read_auth_required`). Already-delivered keys can't be
  un-delivered.
