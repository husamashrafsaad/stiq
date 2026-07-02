# Channels & Groups — Settings Standardization + Enforcement Plan

**Status:** APPROVED + LARGELY IMPLEMENTED (tsc clean · 830 jest pass · no new lint errors). See "Implementation status" below.

## Implementation status (2026-07-02)

**Shipped (client-only, relay untouched):**
- ✅ Unified settings model + doc — `client/src/channels/spaceRules.ts` (`SpaceRuleSet`, `SpaceSettings`, `normalizeSpaceRules`, `getSpaceSettings`, `buildSpaceSettings`). Carried on a **non-reserved** `kind-30078` `d="space-settings:<spaceId>"` (avoids the `stiq:` organizer reservation that rejects the old per-post gating doc). +unit tests.
- ✅ Client-side enforcement engine — `client/src/moderation/spaceAutoModeration.ts` (`spaceAutoHidden` + reasons), reusing the feed's `restoredIds` (now exported). Applied in `AppRuntime.getChannelMessages` + `getGroupMessages`; violations surface in the mod log via `buildModLog` block 4. +unit tests.
- ✅ Per-space admin authority — NEW channel admin model (`ChannelMetadata.admins` via owner-signed `['p',pk,'admin']` on the 30311, `isChannelAdmin`); groups reuse 39001/39000. `AppRuntime.spaceAdmins`/`spaceAutoCfg`.
- ✅ Publish/read API — `AppRuntime.setSpaceSettings`/`getSpaceSettings`.
- ✅ Editor consolidation — GroupView's duplicate `EditGroupModal` deleted; both types now use the shared `EditChannelModal` (multiline about, unified delete-confirm, noun-parametrized).
- ✅ Reaction widget unified — ChannelDetail's free-text emoji input → shared `ReactionPicker`; single palette source (`DEFAULT_SPACE_REACTIONS` in the model layer, re-exported as `DEFAULT_REACTION_PALETTE`).
- ✅ Broadcast docstring corrected (admins-only, not firehose).
- ✅ **Pinned / saved-embed / insert-link for ALL types** (your explicit ask): saved-embed 🔖 picker + reference-insert added to GroupView (self-contained via `savedEmbeds`); pinned wired for groups through the settings doc (GroupView → MainScreen → AppShell → App.tsx → runtime).

**Remaining (follow-ups, not blocking the above):**
- ⏳ A dedicated **rules-editor UI section** (message length / links / allowed kinds / on-violation) inside the shared editor. The engine + publish API are done and enforced; wiring the form controls + `setSpaceSettings` call is the remaining user-facing surface.
- ⏳ Routing **custom group reaction sets** through the settings doc on save (today group reactions fall back to the shared default; the relay drops custom sets on 9002 — the doc carrier exists, the group edit-save just needs to write it).
- ⏳ **Privacy audit** of `groupCrypto.ts` (verify no plaintext fallback for private spaces) — Phase 4.

**Original plan (for reference):**

**Date:** 2026-07-01
**Goal:** Standardize the admin/owner settings across **channels** and **groups** to the maximum, *except* their inherent differences — (a) shape/icon, (b) permissions, (c) privacy — and make each standardized setting actually **enforced across board** — on every device, via the client-side enforcement model you chose (auto-remove → per-space mod log), with privacy provided by client-side encryption. The relay is not modified.

---

## 0. Decisions locked in (from your answers)

| # | Decision | Choice |
|---|---|---|
| D1 | Deliverable | **Plan first** — this document. No code until you approve. |
| D2 | Enforcement of space **content rules** | **Client-side, on every device.** Rules are set by a space's admins; a violating event is **auto-removed locally and written to that space's mod log**. **Space admins have mod power inside their own space.** (Relay stays blind to content rules — consistent with STIQ's existing moderation model.) |
| D3 | Wire format | **Unify at the client-model/UI layer via a read-side normalizer.** Each type keeps its **native NIP tags on the wire**; only *new* shared constructs (SpaceRuleSet, channel-admin tags) use a single cross-type shape. |
| D4 | Private (members-only) **reads** | **Client-side encryption.** Private-group content is E2E encrypted (`groupCrypto.ts`); the relay stays blind and serves ciphertext to anyone. No NIP-42, no relay change, blinded-membership anonymity preserved. Trade-off: metadata (who/when/event-ids) still visible to the relay — accepted. |

> **Consequence:** with every decision settled, **this plan touches the client only. The relay is not modified.** Permissions keep their existing relay enforcement (no change), content rules are enforced client-side, and privacy is client-side encryption.

> **Constraint (per owner): the two distinct NIP architectures are preserved.** CHANNEL stays NIP-53 (addressable 30311 / kind-1311); GROUP + BROADCAST stay NIP-29 (kinds 9/11/12, 9000–9009, 39xxx). Standardization happens at the **client model, UI, and client-side enforcement** layers — **never** by merging protocols or rewriting one type's events into the other's kinds/tags. Existing per-type metadata keeps its NIP-native tag names; a client-side **normalizer** maps both vocabularies into one shared `SpaceMeta` model. No wire vocabulary is renamed.

---

## 1. The structural reality (what we're actually unifying)

There are **two protocol models, not three**:

- **CHANNEL** = NIP-53 (`kind='channel'`, addressable 30311). Open, no roster, `owner = signer` only.
- **GROUP** = NIP-29 (roster with owner/admin/member roles, relay state machine).
- **BROADCAST** = *a boolean flag on the group model* (`GroupMeta.broadcast`), not a separate type.

So "standardize channel & group settings" concretely means: **make the NIP-53 channel model and the NIP-29 group model expose the same admin settings, the same UI, and the same client-side enforcement — diverging only where the protocol forces it.**

Today divergence is severe: **2 create surfaces + 3 edit surfaces** (including two near-duplicate "edit" sheets), different tag names for identical concepts, different widgets, different defaults, and enforcement that is inconsistent-to-absent.

---

## 2. What is inherently different (stays type-specific) vs standardized

### Inherent differences — KEEP (your three buckets)

**(a) Shape / icon** — `SpaceShape` (`client/src/channels/layout.ts:12-18`) + type label. Pure visual identity.

**(b) Permissions** — require a roster, which only NIP-29 has:
- Broadcast mode (admins-only top-level posting) — relay-enforced `relay/internal/policy/groups.go:87-115`.
- Membership ops: invite / approve-deny / promote-demote / kick / transfer ownership — relay-enforced `relay/internal/groups/groups.go:298-357`.
- Closed (join needs admin approval) — relay-enforced `groups.go:349-357`.

**(c) Privacy** — Private (members-only reads) via **client-side encryption** (`groupCrypto.ts`); relay untouched — see §7.2.

### Everything else — STANDARDIZE

Name, about, picture, gradient/colour, reactions set, delete, per-post comment/reaction gating, pinned message, saved-embed/link insert, "mute", enable-replies. All conceptually type-agnostic; today all diverge.

---

## 3. Settings matrix (target state)

| Setting | Channel | Group | Broadcast | Who sets | Enforced | Change |
|---|---|---|---|---|---|---|
| Shape/icon | ✅ | ✅ | ✅ | owner | client | **keep** (inherent) |
| Name | ✅ | ✅ | ✅ | owner/admin | n/a | **unify model + UI**; keep native wire tag (`title` NIP-53 / `name` NIP-29); normalizer maps both |
| About/description | ✅ | ✅ | ✅ | owner/admin | n/a | **unify model + UI**; native wire tag (`summary`/`about`); multiline everywhere |
| Picture/avatar | ✅ | ✅ | ✅ | owner/admin | n/a | **unify model + UI**; native wire tag (`image`/`picture`) |
| Gradient/colour | ✅ | ✅ | ✅ | owner/admin | client | already shared codec; unify preview size |
| Reactions set | ✅ | ✅ | ✅ | owner/admin | **client (auto-mod)** | **unify widget + defaults + storage**; enforce allowed-set client-side |
| Per-post comment/reaction gate | ✅ | ✅ | ✅ | owner/admin | **client (auto-mod)** | **unify carrier + render the toggle UI** (today rendered for none) |
| Pinned message | ✅ | ✅ | ✅ | owner/admin | client | **available to ALL types** (add to group/broadcast) |
| Saved-embed / link insert | ✅ | ✅ | ✅ | author | client | **available to ALL types** (pass uniformly) |
| Insert link | ✅ | ✅ | ✅ | author | client | **available to ALL types** |
| Delete space | ✅ | ✅ | ✅ | owner | group: relay; channel: client | **unify confirm UX** |
| Broadcast toggle | — | — | ✅ | owner | relay | **keep** (permission); expose at edit too (§4) |
| Closed | — | ✅ | ✅ | admin | relay | **keep** (permission) |
| Private reads | — | ✅ | ✅ | admin | **client encryption** | **keep** (privacy); harden encrypted-at-rest, relay untouched |
| Membership ops | — | ✅ | ✅ | admin | relay | **keep** (permission) |
| **Per-space content rules** (length, allowed reactions, allowed kinds, links, audience, interaction defaults, on-violation) | ✅ new | ✅ new | ✅ new | owner/admin | **client (auto-mod → mod log)** | **NEW unified `SpaceRuleSet`** (§5, §6) |
| Voice insert allowed | ✅ | ✅ | ✅ | organizer (community ceiling) | relay | space may only **tighten** |

---

## 4. Workstream A — Client UI + model consolidation (zero wire risk)

Collapse the divergent surfaces into one shared, shape-driven set.

0. **Shared metadata normalizer (NIP-preserving).** One client-side `SpaceMeta` model; a reader maps NIP-53 (`title`/`summary`/`image`) and NIP-29 (`name`/`about`/`picture`) tags into it, and the shared editor writes back to **each type's native tags**. No wire vocabulary is renamed — the distinct NIP architectures are preserved (see Constraint in §0).
1. **One shared edit sheet** driven by `SpaceShape`. Delete the near-duplicate `EditGroupModal` (in `GroupView.tsx`) and the `variant`-branching in `EditChannelModal.tsx`; keep a single `SpaceEditorModal` that shows/hides the inherent-difference sections by type, and reads/writes through the normalizer. (S2)
2. **One reactions widget** — `ReactionPicker` everywhere; kill the free-text `TextInput` reaction editor in `ChannelDetail.tsx:238-246`. (S1)
3. **One default reaction palette** shared by all types (today: channel seeds a full palette, group falls back to hardcoded `['👍','❤️','🎉']`). (S5)
4. **Multiline About** everywhere (S12); **single gradient `previewSize` constant** (today 84/96/76). (S9)
5. **Pass `savedEmbeds` uniformly** so 🔖 appears in groups too. (S13)
6. **Pinned message type-agnostic** — add `pinnedMessageId` to the group model; wire `onTogglePin` in `GroupView` (today only `ChannelView`). (S7)
7. **One delete-confirm pattern** across surfaces. (S8)
8. **Expose broadcast + closed + private at both create and edit** (today broadcast is create-only, closed/private edit-only) — a single consistent "space type & privacy" section, with inherent-difference fields gated by type. (S10/S11)
9. **Fix broadcast semantics** — the docstring at `groups.ts:78` claims "forwarded to firehose"; the relay meaning is *admins-only posting* and no firehose logic exists. Align model/docstring to reality. (G8)

**Files:** `client/src/channels/components/{CreateChannel,EditChannelModal,ChannelDetail,ChannelView,GroupView,ChannelEditorModal,ReactionPicker}.tsx`, `client/src/channels/{channels,groups,layout}.ts`.

---

## 5. Workstream B — Unified per-space Rule Set (the new "standardized settings" object)

New `client/src/channels/spaceRules.ts`. Addressable doc `d = "stiq:space-rules:<spaceId>"`, **signed by the space authority** (channel owner/admin; group owner/admin) — **not** the community organizer.

```ts
export interface SpaceRuleSet {
  message: TypeRule;            // {min,max,labelRequired?} — reuse feed's postRules TypeRule (chars)
  allowLinks: boolean;
  allowedKinds?: number[];      // e.g. broadcast text-only vs text+voice
  postAudience?: 'owner' | 'admins' | 'members';
  allowVoice?: boolean;        // may only TIGHTEN the community allowVoice ceiling
  defaultComments: boolean;    // interaction default for NEW posts
  defaultReactions: boolean;
  allowedReactions: string[];  // absorbs today's Channel.reactions / GroupMeta.reactions
  onViolation: 'block' | 'autohide';
}
```

**Authority split (D2):**
- **Per-space (owner/admin):** message length, allowed reactions, interaction defaults, allowLinks, postAudience, allowedKinds, onViolation.
- **Community ceiling (organizer, unchanged):** rate limits, `allowVoice`, newcomer/create gov, feed tag-policy/labels. A space may only be **more restrictive** than the community for anything the relay hard-enforces (voice/rate).

**Wire + back-compat shim (D3):** abbreviated keys matching existing `postRules`/`tagPolicy` style (`m{mn,mx,lr}`, `al`, `ak`, `pa`, `av`, `dc`, `dr`, `ar`, `ov`), JSON in the doc content. A `normalizeSpaceRules(raw)` migrator (same pattern as `normalizeTagPolicy`/`normalizeLabels`, MEMORY b6ab8c2) reads the new doc if present, else **synthesizes** a rule set from today's scattered state (`Channel.reactions`/`GroupMeta.reactions` → `allowedReactions`; per-post interaction defaults → `defaultComments/Reactions`; community `allowVoice` → `allowVoice`). Always writes the new shape. Existing spaces keep working with no rule doc.

---

## 6. Workstream C — Client-side rule enforcement (auto-remove → mod log)

This clones the **existing feed auto-moderation loop** exactly — the only new authority check is "admin of THIS space" instead of "community moderator."

- **New evaluator** `client/src/moderation/spaceAutoModeration.ts`, modeled line-for-line on `autoModeration.ts`:
  - `spaceAutoHidden(store, spaceId, {rules, rulesAt, spaceAdmins}) → Map<msgId, AutoHide>`.
  - Iterates the space's messages (group: `groupChatMessagesOf`; channel: `channelMessages`, kind 1311).
  - **Retroactivity guard** kept verbatim (`created_at < rulesAt` → skip) so tightening a rule never retro-hides older then-legal messages.
  - **Restore override swaps authority** to `spaceAdmins` (the one new line) — restore reuses the existing kind-1984 `stig-action:restore` schema (`report.ts:120-127`), i.e. **restore is still the only written event**.
  - Reuse `evaluatePost` for length; add two new `AutoHide.code`s (`'link-blocked'`, `'kind-blocked'`) + `autoHideReason` strings.
- **Apply points (exact):**
  - Group/broadcast: `AppRuntime.getGroupMessages` (`AppRuntime.ts:2064-2076`), right after the community-mod filter — mirror of `filter.ts:205-208`.
  - Channel: `AppRuntime.getChannelMessages` (`AppRuntime.ts:1272-1285`), after the owner-hide filter.
- **Mod log:** extend `buildModLog` (`modlog.ts:191-211`) with a "block 4" emitting `auto:true` entries per hidden space message. **No `ModLogEntry` schema change** — `resolveWhere` already resolves channel + group names, so entries get their space label for free.
- **Composer soft-block:** for `onViolation:'block'` rules, gate Send in the space composers (mirror `ComposerScreen.tsx:296`). The `spaceAutoHidden` layer is the authoritative backstop for a jailbroken client.
- **Cache:** fold `rulesAt + rules hash + spaceAdmins` into the message-read cache key (mirror `autoKey`, `AppRuntime.ts:929`).

---

## 7. Workstream D — Per-space admin authority + private-reads (via encryption)

### 7.1 Admins of a space
- **Group/broadcast:** already exists — `spaceAdmins = 39001 admin p-tags ∪ 39000 owner` (`groups.ts:344-354`, surfaced `AppRuntime.isGroupAdmin/isGroupOwner`). Zero new signal.
- **Channel (NET-NEW):** NIP-53 channels have **no** admin concept today (only `owner = signer`). Minimal model-consistent addition: add `admins?: string[]` to `ChannelMetadata`, emit `['p', pk, 'admin']` tags on the owner-signed 30311 (reuse NIP-29's `['p', pk, role]` shape), parse in `parseChannel`, helper `isChannelAdmin`. `spaceAdmins = {owner} ∪ channel.admins`. **Client-only, zero relay change.**
- **Composition:** keep per-space admin authority **orthogonal** to the community organizer roster. Community mods do not gain channel authority by default; if you ever want them to, it's an explicit union at the read gate — a deliberate policy line, not an identity merge.

### 7.2 Private reads — via client-side encryption (DECIDED)

**Decision: private-group confidentiality is provided by client-side encryption; the relay is NOT modified.** This preserves STIQ's blinded-membership anonymity (no NIP-42, no subscriber deanonymization, no coordinated deploy).

Why not relay read-gating: the relay has **no NIP-42 AUTH** (REQ subscriptions are anonymous — `relay.go:213-214` advertises only NIP-29/53; zero NIP-42 anywhere), so it cannot know *who* is asking. Adding it would be a coordinated relay+client ship and would force subscribers to reveal+prove their npub to read a private group — a real anonymity regression. Rejected.

**What we build instead (client-only):**
1. **Audit + harden the existing encrypted-at-rest path.** `groupCrypto.ts` + the "encrypted-at-rest" work (MEMORY a18ad11) already exist. Verify end to end that for a **private** space: (a) every message body (kind 9/11/12) is encrypted to the group key before publish, (b) non-members cannot decrypt, (c) key delivery to newly-approved members works, (d) there is **no plaintext fallback** path (the first analysis flagged a dead `sealBody`/`private` path on channels — confirm nothing leaks plaintext).
2. **Make "private" a first-class, standardized privacy toggle** in the unified editor (§4 item 8), driving the encryption path — same switch shape across group/broadcast (channels remain public by nature; the toggle is hidden for the channel shape).
3. **Threat-model note to surface in UI/docs:** the relay still sees *metadata* (author npub, timestamp, event id, group id) for private spaces — only *content* is hidden. Accepted trade-off (D4).
4. **Relay:** unchanged. `Store.IsPrivate` stays as-is (still uncalled); optionally leave a code comment that read-gating is intentionally not done and why.

**No NIP-42, no RejectFilter/PreventBroadcast, no relay tests.** This subsumes the old enforcement gap G1: "private" now means *encrypted*, which is enforced by cryptography rather than by relay ACL.

---

## 8. Migration & back-compat

- **Metadata (name/about/picture/gradient/reactions):** read via the normalizer (both NIP-53 and NIP-29 vocabularies); **write each type's native tag** — no wire rename, NIP architectures preserved.
- **New shared constructs (SpaceRuleSet doc, channel-admin `p`-tags):** single cross-type shape; `normalizeSpaceRules` synthesizes a rule set for spaces that predate the doc.
- No forced re-publish; spaces upgrade lazily when an admin next edits.

---

## 9. Testing

- **Client:** unit tests for `normalizeSpaceRules` (old→new synthesis), `spaceAutoHidden` (length/links/kinds/reactions violations, retroactivity guard, space-admin restore override), `isChannelAdmin`. Snapshot the single shared editor per shape. Mirror existing `channels.test.ts` / `groups.test.ts` style.
- **Private-reads (encryption):** test that a private space's message bodies are ciphertext on the wire, a non-member cannot decrypt, an approved member can, and there is no plaintext fallback. Extend `groupCrypto.test.ts` / `groups.reactions.test.ts` style coverage.
- **Relay:** no changes → `go test ./...` should remain green untouched (sanity only).
- `npm run typecheck` + `jest` green.

---

## 10. Sequencing

1. **Phase 1 — UI/model consolidation (§4)** + **channel admin model (§7.1)**. Pure client, zero wire risk. Ships the visible "standardized settings" immediately.
2. **Phase 2 — `SpaceRuleSet` + back-compat shim (§5)**. Client + wire (additive, shimmed).
3. **Phase 3 — client-side rule enforcement (§6)**. Auto-remove → per-space mod log; per-space admin restore.
4. **Phase 4 — private reads via encryption (§7.2)**. Audit + harden the client-side encrypted-at-rest path; wire the standardized "private" toggle to it. Client-only; relay untouched.

All four phases are **client-only**. The relay is not modified anywhere in this plan.

---

## 11. Open decisions

**All major decisions are resolved** (D1–D4). Remaining minor implementation choices — I'll take these defaults unless you say otherwise:

- **Threaded group kinds (11/12):** include in the space rule scope alongside kind 9 chat (default: yes).
- **Retroactivity anchor:** editing a rule set produces a new `created_at`; tightened rules apply only to messages posted after that edit (default: yes — mirrors feed `postRulesAt`).
- **Community-mod reach into spaces:** keep per-space admin authority orthogonal (community mods do **not** get channel authority by default).
- **Broadcast pinning/audience:** broadcasts get pinning + `postAudience:'admins'` by default.

Everything else is settled; on approval I start at Phase 1.
