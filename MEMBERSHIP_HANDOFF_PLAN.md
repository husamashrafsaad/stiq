# Membership handoff — protocol + implementation plan

Source of truth: `C:\Users\husam\Downloads\Stiq Design System(4)\design_handoff_membership`
(SPEC.md + Channels.dc.html prototype). Three features: request-to-join with intro note,
admin review queue with silent decline, accept-first invites (never a direct add).

Scope: NIP-29 spaces only (Private channel = closed+private+broadcast, Group chat =
closed+private, plus any closed group). NIP-53 public/open channels have no membership and are
untouched.

## Wire protocol (ZERO relay changes)

Relay facts this leans on (verified in `relay/internal/groups/groups.go` + `policy/groups.go`):
- 9021 join-request: content is ignored by `Apply` but STORED like any accepted event; closed
  group → `Pending[pk]=true` (idempotent). 9021 is in `DefaultAllowedKinds`, NOT in
  `blindContentKinds` (bound-npub by design), NOT in `groupQueryKinds` (so any member could REQ
  it broadly → the note must be sealed).
- 9022 leave-request: clears Members+Admins+Pending → doubles as WITHDRAW for a requester.
- 9000 add-user (admin-only): adds member, clears Pending → APPROVE (+ existing kind-30079
  E2E key delivery). 9001 remove-user (admin-only): clears Pending → SILENT DECLINE.
- `RequirePrivateGroupReadAuth` ships dark ⇒ a non-member CAN scoped-`#d`-fetch 39000/39001/
  39002 today → locked preview shows real name/about/member/admin counts, and the requester can
  learn the admin set to seal the note to.

### 1. Join request + intro note (kind 9021)
`content` = `{v:1, s:{[adminPk]: nip44(sealed)}}` where sealed = JSON `{n?: displayName,
t?: noteText}`, NIP-44 v2 under conversationKey(requester sk, admin pk). Recipients = current
39001 admins + 39000 owner (fallback: SpaceRef.owner from the embed). Empty note → content ''
(byte-identical to today). Requester state machine is LOCAL (AsyncStorage per cid):
`none → pending` (send) · `pending → none` (withdraw, 9022) · `pending → member` (39002 lists
me) · decline is INVISIBLE — requester renders "pending" forever; never a rejected state.

### 2. Admin review queue
Queue = relay 39004 pending pubkeys (authoritative) ⋈ latest raw 9021 per pubkey (sealed note +
created_at). Client ingest: add 9021 to `GROUP_KINDS` (contracts) + add `{kinds:[9021],
'#h':[gid]}` to `subscribeGroup` (App.tsx). Approve/Decline = existing approveJoin/denyJoin.
Resolution is shared across admins via the relay's 39004 re-emit.

### 3. Invites (accept-first, delivered over DMs)
- NO DIRECT ADD anywhere: AddMemberModal ("+ Add member by pubkey") and the npub "INVITE A
  MEMBER" card are REMOVED. Promote/Demote/Transfer on existing members stay (role changes,
  not adds).
- Send ("+ Add people", phonebook multi-select): per recipient, a normal encrypted kind-14 DM
  whose body = leading invite frame `SOH i <base64url(JSON {v:1,g,n?,k?,m?})> SOH` + readable
  fallback line + `stiq:space:` embed token. Old clients render text+card; new clients strip
  the frame (displayName.parseHeaders learns 'i') and lift it into the inbox invitation card.
- Shared invited-strip state: kind-30078 `d="space-invites:<gid>"` per-AUTHOR doc, content
  sealed under the space's current epoch key (members-only readable; relay-blind), carrying
  `{v:1, inv:[{p,by,at}], rev:[{p,at}]}`. Read = union of docs from authorized authors
  (admins; any member for a non-broadcast group chat), fold adds minus newer revokes minus
  current members. Two admins inviting concurrently never clobber (per-author docs).
- Accept → 9021 tagged `['invite']` (+ trackGroup). Any online admin's client AUTO-APPROVES a
  pending pk that is in the folded invited set (queue UI shows those in the INVITED strip, not
  the request queue). Revoke = publish my doc with a `rev` entry; a later accept then lands in
  the queue as a normal request. Decline ("Not now") is local-only dismiss.

## UI (token-for-token from the prototype)
- Locked preview full-screen (replaces the bare joinReq modal, same always-mounted Modal
  shell): avatar 76 → name 22/700 → sub "Private channel · N members · M admins" → about →
  🔐 lock card → "INTRODUCE YOURSELF · OPTIONAL" + 3-row note field → "Request to join" pill →
  caption "Your display name and npub go with the request — nothing else." Pending: "⏳ Request
  sent" card + underlined "Withdraw request". On open, fetch 39000/39001/39002 by `#d`.
- GroupView info sheet → QUICK SHEET only: avatar/name/sub/about + "⚙️ Manage channel ›" (with
  accent pending-count badge) + Share + Mute + Leave. Everything else moves to a full MANAGE
  page: JOIN REQUESTS section (note in quoted block, Approve/Decline pills, "✓ Approved — added
  to members" / "Declined quietly — they'll keep seeing "pending".", footer "Any admin can
  approve. Declining is silent…", dashed "No pending requests."), MEMBERS · N (+ Add people
  chip, INVITED strip at 65% opacity with ✕ revoke + caption, NEW/ADMIN/OWNER/you tags,
  "+ N more members" expander), Edit, Leave/Delete.
- ADD PEOPLE page: search + phonebook multi-select (22px round check), invited rows dimmed
  unselectable, footer "Send N invites" / disabled "Select people to invite", sub-header "Each
  person gets an invite to {space} — nobody joins until they accept."
- Channels inbox: INVITATION card on top (accent-tinted border, ✉️ INVITATION, Accept / Not
  now, caption "Nothing is shared with the space until you accept.").

## Files
- NEW `client/src/channels/membership.ts` (+ .test.ts) — pure codecs/folds: note envelope,
  invite frame, invites doc, local request store.
- `client/src/profile/displayName.ts` — parseHeaders learns the 'i' frame (strips everywhere).
- `client/src/channels/groups.ts` — buildGroupJoinRequest(groupId, content?, invited?).
- `client/src/contracts/index.ts` — GROUP_KINDS += 9021.
- `client/src/keys/identity.ts` — sealForPeer/openFromPeer (nip44, transient sk).
- `client/src/app/AppRuntime.ts` — requestToJoin/withdrawJoinRequest/joinRequestStateFor/
  getJoinRequestDetails, inviteToSpaces/revokeSpaceInvite/getSpaceInvited, getIncomingInvites/
  acceptSpaceInvite/dismissSpaceInvite, auto-approve hook.
- `client/App.tsx` — subscribeGroup += 9021 filter; new props pass-through.
- `client/src/app/screens/MainScreen.tsx` — SpacePreview modal, inbox invitation card, wiring.
- `client/src/channels/components/GroupView.tsx` — quick sheet + Manage page + Add people.
- `client/src/app/AppShell.tsx` — prop threading.
