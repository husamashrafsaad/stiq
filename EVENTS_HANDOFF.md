# Events surface — REMAINING: install + on-device walkthrough

Everything is committed and pushed (origin/master `fdff7ec..f21b48c`, 8 commits). Relay deployed
(31923/31925 accepted, additive/dark; organizer restarted and reconnected). tsc 0, jest green
(contract pins updated deliberately), verify-deps ✓, StiqFiles Kotlin compile ✓. Full detail lives
in memory topic `stiq-events-surface-build.md` + `EVENTS_BUILD_STATE.md` (worktree, untracked).

## 1. Install (device off adb — replug first)

```sh
adb install -r D:/stiq/stiq-events-f21b48c-arm64.apk
```

## 2. On-device walkthrough

**Organizer loop (host identity):**
- Settings → **Your events** → ＋New event: type radios drive location fields (in-person → area+exact;
  online → stream link; AMA → channel select); hide-toggles cycle 👁/🙈/auto-hidden; live card preview
  updates as you type; cover = gradient sheet (HSV + presets) — Publish.
- Publish with auto-add ON mints a private group (check Channels tab); Manage opens with stat strip.
- Manage → Applications: approve one (from the guest device below) → guest count bumps, waitlist
  positions fan out; decline another → zero details leak; undo an approve → group key rotates.
- Message everyone → both approved guests' DM tabs get it. Guest CSV → real file in Downloads.
- Edit event → "Save changes & notify" → guests get the update DM. Cancel event → cards flip cancelled.

**Guest loop (second identity):**
- Add the card to your embeds (Share sheet → "Add to my embeds"), then insert it from the 🔖 Embed
  picker into a feed post, a channel message, a group message, and a DM — all four render the live
  EventCard (Feed density in the post, Compact elsewhere); tap → detail screen.
- ☆ Interested toggles and the count updates on every rendered card (relay-blind path).
- Apply to attend (note optional) → ⏳ applied card; after host approves: ✓ approved row, exact
  address + entry notes REVEAL (they exist nowhere public before this), auto-joined the group.
- Reminder editor: set 30 min → notification fires → tapping it opens the event detail.
- Add to calendar → real `.ics` lands in Downloads. Share sheet → Add to my embeds / Forward to a
  channel I run, a group, or a DM peer — forwarded message renders the live card; ✓ inline confirms.
- Full event → "Join waitlist" pill; leaving/rejoining keeps position honest.
- Cancelled event → danger bar on detail, strikethrough dim on cards everywhere.

**Privacy spot-checks:** guest device NEVER sees the guest list (counts only); the shared/forwarded
token carries no exact address (inspect the inserted `stiq:event:` payload); cover images fetch only
on tap.

**Round-2 fixes (2026-07-20):** date/time are real picker sheets + timezone is a dropdown; the
cover image opens the pixel studio (publish mints it a media blob so the doc/embed carry a compact
ref); Copy card is now "Add to my embeds" (insertable from every composer's 🔖 picker, including
the feed post composer).

**Round-3 fixes (2026-07-20, fd011ca):** the description now opens the REAL post editor
(ComposerScreen body-only: rich blocks, Aa sheet, links, 🔖 embeds, pictures, voice, tables —
no title, article word ceiling only, no floor, no tweet mode); publish blob-splits description
media like a post body. Channel auto-add is closed guest-side: an approve frame naming a channel
now auto-subscribes the guest to it (walkthrough: set auto-add target = "a channel I run", approve
a guest, check the channel appears in their Channels tab).

Delete this file when the walkthrough passes.
