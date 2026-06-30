# Stiq Channels Redesign — Handoff & Root-Cause Analysis

**Goal:** make the Channels area of the Stiq app a 1:1 reproduction of the interactive HTML mockup
(`C:\Users\husam\Downloads\thingathing\Stiq Channels.html`, source `templates/channels/Channels.dc.html`
in the Stiq Design System on claude.ai). Same fonts, sizes, colors, spacing, layout, and behavior.

This document exists because the work has repeatedly come out "close but wrong." Below is an honest
structural diagnosis of *why*, and the structural (not patch-level) changes needed to fix it.

---

## 1. The core problem in one sentence

**I have been editing whole *screen components* (`ChannelView`, `GroupView`) to chase a design whose
unit of repetition is a *message primitive* (a card / a bubble) — so every fix is a local patch in
one of several divergent places, and the pieces drift instead of converging.**

Everything below elaborates this.

---

## 2. Structural root causes (why patching keeps failing)

### RC-1 — Two divergent rendering engines for one design language
The Channels area renders through **two independent components**:
- `ChannelView.tsx` — NIP-53 public channels.
- `GroupView.tsx` — NIP-29 groups (private, broadcast, group-chat).

Each has its **own** message component, **own** StyleSheet, **own** reaction system, **own** composer,
**own** header, **own** embed handling. The mockup, by contrast, has exactly **two** message visuals:
- one **card** (used by public/private/broadcast channels, with an optional author header), and
- one **bubble** (DM + group chat).

Consequence: to match the mockup I must edit "the message card" in 2–3 unrelated places. They drift.
A fix in `ChannelView` doesn't reach `GroupView`. This is the #1 reason details keep being wrong — the
edits land at the wrong altitude of abstraction.

### RC-2 — Routing by *protocol*, not by *social layout*
The app picks the component by **Nostr protocol** (kind 30311 → `ChannelView`; NIP-29 → `GroupView`).
The mockup picks the layout by **social type**: broadcast-style (authored cards) vs chat-style (bubbles).
A NIP-29 *private channel* and a NIP-29 *group chat* are the **same component** but need **different
layouts**. I've been bolting `if (broadcast)` / `if (isPrivate)` booleans onto `GroupView`; each new
distinction adds another scattered conditional and more divergence. Layout is not a first-class concept
in the code, so it can't be reasoned about or kept consistent.

### RC-3 — The app theme is the wrong source of truth
I used the app's `colors` / `typeScale` / `space` tokens (tuned for the **old** look) as if they were
the mockup's values. They're *near* the mockup but not *equal*: message text was `typeScale` ≈ 14.5/22
when the mockup is 17/27; chips, paddings, and radii were "theme-ish," not exact. Reaching for
`typeScale.body` and hoping it matches the mockup is **structurally guaranteed to drift.**

### RC-4 — Building by subtraction from the old component, not construction from the spec
I started from the existing components and morphed them toward the mockup. So old chrome leaks through
as the *default I forgot to remove*: the bell, the green "Connected via Tor" banner, per-message author
headers, the blue "Owner" chip, the raw `nostr:` link preview. Each of these was a separate "oops, the
mockup doesn't have that" round-trip. Constructing fresh from the spec — and adding features back
deliberately — eliminates the leakage class entirely.

### RC-5 — Spec captured from screenshots/memory, not once-and-complete
I extracted computed styles piecemeal, under tool output limits, and filled gaps from recollection.
Lossy by construction. There was no single committed spec to build against, so "done" meant "matches my
memory of a screenshot," which the user then corrected.

### RC-6 — No verification loop
I declared done and shipped; the user found the diffs. There was no side-by-side screenshot comparison
against the mockup before shipping.

---

## 3. The taxonomy the code is missing

This table is the thing that should exist explicitly in code (it currently lives only implicitly,
scattered across conditionals):

| Mockup space type   | Protocol        | Avatar shape | Message layout       | Author header                | Composer            |
|---------------------|-----------------|--------------|----------------------|------------------------------|---------------------|
| Public channel      | NIP-53 (30311)  | square       | **authored card**    | **no** (single owner)        | "Broadcast a message…" |
| Private channel     | NIP-29 private  | diamond      | **authored card**    | **yes** (multi-author)       | "Broadcast a message…" |
| Broadcast channel   | NIP-29 broadcast| hexagon      | **authored card**    | **yes** (admins post)        | "Broadcast a message…" |
| Group chat          | NIP-29 group    | hexagon      | **bubble**           | sender name on incoming      | "Message…"          |
| DM                  | NIP-17          | circle       | **bubble**           | none                         | "Message…"          |

Key correction from the user (2026-06-29): **private channels use the channel card layout *with* a
header — NOT bubbles. Only DMs and group chats use bubbles.** (This is now patched in `GroupView` via an
`authored = broadcast || isPrivate` flag — but per RC-1/RC-2 that's still a patch; see the fix below.)

---

## 4. Structural solution (the real fix, in priority order)

### S-1 — Make layout a first-class concept
Add a pure mapping, the single place social-type → layout is decided:
```ts
export type SpaceLayout = 'card-plain' | 'card-authored' | 'bubble';
export function layoutForSpace(s: {protocol: 'channel'|'group'|'dm'; private?: boolean; broadcast?: boolean}): SpaceLayout {
  if (s.protocol === 'channel') return 'card-plain';       // public NIP-53: single owner, no header
  if (s.protocol === 'dm') return 'bubble';
  if (s.private || s.broadcast) return 'card-authored';     // private / broadcast channel
  return 'bubble';                                          // group chat
}
```
Everything downstream consumes `SpaceLayout`, never re-derives it from booleans.

### S-2 — Extract shared message primitives (one implementation each)
Create `client/src/channels/components/primitives/`:
- `MessageCard.tsx` — the channel card. Props: `{ authored: boolean, author?, body, reactions, footer }`.
- `ChatBubble.tsx` — DM/group bubble. Props: `{ mine, author?, body }`.
- `ReactionChips.tsx`, `ReferencedCard.tsx`, `MessageFooter.tsx`, `PinnedBar.tsx`,
  `SpaceHeader.tsx`, `ChannelComposer.tsx`.

`ChannelView` and `GroupView` (or, ideally, a single `SpaceScreen`) compose these. Now "the card" has
**one** definition; fixing it fixes every channel type at once. This directly dissolves RC-1.

### S-3 — One mockup-derived token module
Create `client/src/channels/tokens.ts` (or migrate the global theme) with the **exact** measured values
(see §6). Primitives consume *only* these. No `typeScale.body`-style approximations in channel UI. Fixes RC-3.

### S-4 — Construct from the spec, not from the old component
When building a primitive, start from the §6 spec and a blank StyleSheet. Add features (moderation,
voice, format toolbar) back **deliberately** as the mockup/PRD requires. Fixes RC-4.

### S-5 — Commit the spec + a verification step
This document + §6 is the committed spec. Process: after each build, screenshot the device screen and
diff against the mockup screenshot for the same state; ship only on match. Fixes RC-5/RC-6.

### Recommended sequencing
1. S-3 tokens → 2. S-2 primitives (MessageCard + ChatBubble + ReferencedCard first) →
3. S-1 layout map + wire both existing screens to the primitives → 4. delete dead per-component styles →
5. S-5 verify each screen against the mockup.

This is ~1–2 days of focused work and replaces an open-ended stream of patches with a convergent build.

---

## 5. Current state (what's done / patched / still wrong)

**Done & on-device (builds 1–6, app `com.stiq.client`):**
- Channels list redesign (run cards lighter, previews, unread bubbles) — solid.
- Per-channel reactions (model + chips + tap), pinned message, edit sheet, single-post view,
  ⋯ action sheet, save-to-embed, group info sheet, create flow.
- Global header: green banner + center dot removed (banner now only when offline).
- Embeds: regex extended to all nostr ref types; `ReferencedCard` decodes any ref.
- Message text 17/27; private channels now render authored cards (patched via `authored` flag).

**Still patches (should become S-1/S-2 structural):**
- Card-vs-bubble decided by `broadcast || isPrivate` boolean inside `GroupView`, not a layout enum.
- `ChannelView` and `GroupView` still duplicate the card/reaction/footer visuals.

**Known not-yet-matching the mockup:**
- Broadcast/private channels (GroupView) don't yet use the per-channel reaction **chips** or the
  "🔒 Invite-only · N admins · N members" **sub-bar** — they have GroupView's older reaction button.
  (ChannelView has the chips; GroupView doesn't — exactly the RC-1 duplication problem.)
- Composer fine details (embed-ribbon icon, input pill metrics) not yet measured to exact.
- Pixel verification pass (S-5) not yet run per-screen.

---

## 6. Exact measured spec (channel detail) — build against THIS

Phone frame renders at 411px ≈ device dp, so mockup px → RN dp 1:1. Colors are the dark theme.

```
PALETTE
  bg/page            #111111
  surface (card)     #1c1c1e   (rgb 28,28,30)
  surfaceAlt (chip/pinned/embed/run-card) #161618 (rgb 22,22,24)
  border             #2c2c2e   (0.74px hairline on device)
  borderLight        #3a3a3c
  accent             #4f8eec
  textPrimary        #f5f5f7   textSecondary #98989e   textMuted #6c6c70   onAccent #fff

GLOBAL HEADER
  status row (device): "Tor · obfs4 100%" 13/600 #f5f5f7  (NO green in-app banner)
  "Stiq." 23/700 Georgia, "." accent
  tabs: active 14/600 #f5f5f7 + 2px accent underline; inactive 14/400 #98989e; row border-bottom #2c2c2e

CHANNEL DETAIL
  back "‹ Channels"  14/600 accent, pad 9/12/8, border-bottom #2c2c2e
  header: square avatar 44; name 18/700 #f5f5f7; subtitle 13/400 accent "… ›";
          Owner pill bg #1c1c1e / border #3a3a3c / text #98989e 12/600 / r999 / pad 5×11
  PINNED bar: bg #161618, r12, pad 10/13, border #2c2c2e, side-margin 12, top-margin 10
              label "📌 PINNED" 11/700 ls .55 accent; preview 14/400 #98989e; chevron ▾ 13 #6c6c70
  message card: bg #1c1c1e, r14, pad 14/15/12, border #2c2c2e, side-margin 12, top-margin 10
  message body: 17/400 #f5f5f7, line-height 27   (mockup native 16/25.92 → user wants 17/27)
  author header (authored cards only): avatar 28 + name + npub
  reaction chips: row gap 8, top-margin 12; chip bg #161618 r999 pad 4×10 border #2c2c2e;
                  emoji 14; count 13 #98989e (viewer's own → accent)
  footer: row top-margin 12, gap 14; time 12 #6c6c70; 💬 count 13 accent; ⋯ 18 #6c6c70
  embed (REFERENCED POST/COMMENT/QUESTION): bg #161618, r10, pad 11/13, 3px accent LEFT bar, top-margin 8;
        label 10/700 ls .7 accent; title 14.5/600 #f5f5f7; snippet 13/400 #98989e lh18;
        author row: avatar 16 + name 11.5/400 #6c6c70
  composer: input pill; send btn accent circle 36 (r18), arrow ↑ 18/700 #fff; embed ribbon button left

BUBBLES (DM / group chat)
  incoming: bg #1c1c1e (surface), left; outgoing: bg accent, right; r14, pad 12/8 (approx — re-measure)
  group incoming: sender name + 18px avatar above bubble
```

Re-measure anything marked "approx" before finalizing.

---

## 7. Concrete next steps to reach 1:1

1. **Tokens (S-3):** create `channels/tokens.ts` from §6; no approximations.
2. **Primitives (S-2):** `MessageCard`, `ChatBubble`, `ReferencedCard`, `ReactionChips`, `MessageFooter`,
   `PinnedBar`, `SpaceHeader`, `ChannelComposer` — built straight from §6.
3. **Layout map (S-1):** `layoutForSpace()`; wire `ChannelView` + `GroupView` to compose the primitives
   by layout (or fold both into one `SpaceScreen`).
4. **Broadcast/private parity:** give GroupView's authored cards the SAME reaction chips + sub-bar as
   ChannelView (free once they share `MessageCard`/`ReactionChips`).
5. **Delete** the now-dead per-component styles.
6. **Verify (S-5):** screenshot each screen on-device, diff vs mockup, iterate to exact.

Doing 1–3 first is what turns this from "endless patches" into "converges to identical."
