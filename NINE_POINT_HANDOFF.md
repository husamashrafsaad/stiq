# 9-point round — REMAINING: install + on-device walkthrough

Everything is committed and **PUSHED** (origin/master `b5d6569..a0cbce2`, 13 commits). Relay deployed. Full jest 3230/3231 (1 pre-existing skip), tsc 0, eslint 0, verify-deps ✓. Full detail lives in memory topic `stiq-9point-round-2026-07-18.md`.

## 1. Install (device R5CW41A60JP dropped adb — replug the cable first)

```sh
adb install -r D:/stiq/stiq-9point-a0cbce2-arm64.apk
```

## 2. On-device walkthrough (the 9 points)

- **Back = back**: Notifications → open item → back ⇒ returns to Notifications. Profile → Message → back ⇒ profile. Group member tap → back ⇒ group. Log pick → back ⇒ Log.
- **Tab scroll memory**: scroll feed deep → Channels → back to Feed ⇒ same spot, jump-bubble visible; at top ⇒ no bubble. Channels list position survives drill-in/out. Hearth scroll survives.
- **Membership (two identities)**: invite → accept ⇒ "Joining… · waiting for approval" row appears; admin device delivers key automatically (space readable/writable, no empty render); kick → old-grant replay lands PENDING; fresh re-invite resurfaces the card even after an old "Not now" and admits.
- **Send failures visible**: with a space still unlocking, composer shows "Unlocking this space…" and a failed send restores the draft (+ reply target) instead of losing it.
- **Private channel parity**: cards look like public cards; gradient circle left of the date opens the author; no ADMIN badge, no members bar; ⋯ → Turn on replies works on your own message and the edit-back still renders sealed.
- **Reactions**: react in a public channel AND a group — both stick, no error alert.
- **Chips bar**: filter chips read as a scrollable strip sliding under the pinned ✏️/+New.
- **Log tab**: letter typography; aurora fades into the header with no hard line.
- **Dock**: ≡ bubble expands/collapses fluidly; chosen tab jumps leftmost and persists; app relaunches on it with the saved open/collapsed state.

Delete this file when the walkthrough passes.
