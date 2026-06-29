# Feed fidelity — Round 2 (on-device review, user feedback 2026-06-29)

Source: user reviewed the installed APK on their phone and gave a detailed punch list with 5 screenshots. This doc is the durable, expanded record so nothing is lost to context compaction. Do NOT start coding until the OPEN QUESTIONS are answered.

Reference design = `C:\Users\husam\Downloads\Stiq Design System Feed\design_handoff_feed\` (Feed.html + screenshots). Picture 3 (below) is an additional authoritative target the user attached for embeds + author's note.

---

## PICTURE 1 — Feed (a tweet/short post "Thinga!!" + article "Embed", both with reference embeds)

### ISSUE 1A — Embed feature is broken (HIGH)
The reference-embed card renders the **raw URI** as its title: it literally shows `Embed nostr:naddr1qvzqqqr4gupzpgh5n67cxcwzup6rnq57876nva9tde0tvg7d623sm5d7u7yx7cr4qqshw6r…` instead of resolving the referenced post.
- Correct behavior (see Picture 3): resolve the referenced event and show its **real title** + **2-line snippet** + **author (avatar + name)**.
- Likely causes to investigate: (a) `naddr1…` (NIP-19 addressable / kind-30023 article) refs aren't resolved by `onLookupEvent` / `embedFromSummary` / `NostrLinkPreview` (maybe only `nevent`/`note` handled); (b) the referenced event isn't in the local store so it falls back to raw text; (c) the post body literally contains `Embed nostr:naddr1…` and that raw text is being shown as the card title AND the body — the raw `nostr:` URI (and any leading "Embed" text) should be stripped from the visible body, leaving only the resolved embed card (paste-to-embed parity from the mockup).
- Files: `src/ui/NostrLinkPreview.tsx`, `src/feed/components/RefEmbed.tsx` (`embedFromSummary`), `src/feed/components/RichText.tsx` (EMBED_RE only matches `nevent1|note1|naddr1` — confirm naddr handled end-to-end), and whatever resolves events for embeds in the runtime.

### ISSUE 1B — Tweet-like post: avatar floats too high, text sits too low (MED)
In the short/tweet post, the gradient avatar bubble is near the top but the first line of body text is far below it (big vertical gap); they should sit aligned in one horizontal row.
- Investigate tweet-card layout in `PostCard.tsx` (`s.tweet`, `s.twAv` marginTop, `s.twBody`, gap) — esp. when the body leads with an embed block or when the author name/npub row is absent.

---

## PICTURE 2 — Post detail ("What is it in this world") + author's note + comments

### ISSUE 2A — Reply expansion (HIGH) — NEEDS CLARIFY
User: "when clicking on the reply, the replies['] replies should expand." A comment shows "▸ 1 reply hidden" but expansion isn't behaving as expected. Best guess: tapping the toggle / comment should reveal nested replies, and expansion should cascade to replies-of-replies. EXACT expected behavior is question Q2.
- Files: `src/feed/components/ThreadView.tsx`, `src/feed/collapse.ts`, `CommentItem.tsx`.

### ISSUE 2B — Comment ⋯ menu should match the post ⋯ menu (MED)
A reply/comment's `⋯` currently only offers "Copy link" (+ moderator hide options). It must offer the SAME rows as a post: **Copy link · Save · Mute this author · Report** (Report = danger). Keep moderator rows when applicable.
- Files: `CommentItem.tsx` (its action-sheet) — mirror `PostCard.tsx`/`MainScreen.tsx` post sheet. Will need Save/Mute/Report handlers wired for comments.

### ISSUE 2C — Embed + author's-note visual design must match Picture 3 (HIGH)
Current note/embed styling differs from the target. Target (Picture 3): a **vivid accent-blue LEFT BORDER bar** on both the reference-embed card and the author's-note card (brighter/more saturated than current), with the exact eyebrow/title/snippet/author/tag-pill layout. Re-check left-border width/color, card bg, radius, padding against Picture 3.
- Files: `RefEmbed.tsx`, author's-note styles in `MainScreen.tsx` (`note`, `noteLabel`, etc.).

### ISSUE 2D — Detail must still show ✦ upvotes + 💬 replies counters (HIGH)
Opening a post (article OR tweet) currently HIDES the ✦ vote count and 💬 reply count. They must remain visible in the detail view.
- Files: detail render in `MainScreen.tsx`.

### ISSUE 2E — "Comments ↓ / Post ↑" jump toggle is unreliable (MED)
The app-bar jump button doesn't always scroll to comments / back to post.
- Files: jump logic in `MainScreen.tsx` (FlatList ref scroll), `useScrollChrome`/`JumpButton`.

---

## PICTURE 3 — CORRECT design reference (target for 2C)
- **Reference embed**: vivid accent-blue left bar; rounded card; eyebrow "REFERENCED POST  in the community"; bold title ("Is "anonymous by default" actually good for community?"); 2-line snippet ("Pseudonyms lower the cost of honesty but also of cruelty."); author row = colored avatar + name ("Even Keel"); below the embed, mono tag pills ("keys" "backup").
- **Author's note**: vivid accent-blue left bar; 📌 AUTHOR'S NOTE eyebrow; ✏️ Add note (accent); italic empty prompt "No note yet — add context, a correction, or an update for readers."; footer "You · only you can edit this note".
- NOTE: the emoji in Picture 3 render as a **pink/magenta 📌** and **red-orange ✏️** — a DIFFERENT set than the current Twemoji (red pin, yellow pencil). Ties directly into the icons decision (Q1).

---

## PICTURE 4 — Feed shows a red error line
### ISSUE 4A — Remove the red "blocked: event kind NNNN not permitted" line (MED) — NEEDS CLARIFY
A red line appears under the composer (seen: "blocked: event kind 10003 not permitted"; earlier "9009"). Kind 10003 = NIP-51 bookmarks (the Save/bookmark action); it's being rejected by the relay and surfaced as a persistent red banner. Not in the mockup.
- Q3: hide the UI line only, or ALSO make the underlying action (Save/bookmark, kind 10003) actually succeed on the relay (relay-policy/server change)?

---

## PICTURE 5 — Tweet-like post detail ("Multiple things don't track")
### ISSUE 5A — Tweet-like detail meta must be ONE horizontal row (HIGH)
Currently the byline is stacked (name on top, "npub · 10h" below). User wants a single horizontal line: **gradient avatar · npub · date · ✦ upvotes · 💬 replies** — nothing stacked. (Combines with 2D: the counters belong in this row.)
- CONFIRM (Q4-ish): display name omitted (npub-only) for tweet-like, per the user's list which named only "gradient, npub, date, upvotes & replies".
- Files: tweet-detail render in `MainScreen.tsx` (`dtMeta`, `dtName`, `dtSub`).

### ISSUE 5B — GLOBAL: replace the bundled Twemoji emoji font with HIGH-QUALITY SVG ICONS (HIGH) — NEEDS CLARIFY
User: "the icons are not exactly as in the html, I'd rather have high quality svgs instead of this whole package that doesn't give me what I want." → Remove Twemoji font (`fonts.emoji`, `<Emoji>`, the bundled TTF + RN/iOS wiring) and replace with crisp SVG icons.
- Q1: which style? colorful emoji-style vector SVGs matching the mockup (e.g. Twemoji/OpenMoji SVG source) vs a monochrome line-icon set vs match Picture 3's exact emoji artwork. If "match the mockup exactly," need to identify which emoji set rendered the handoff/Picture-3 screenshots.
- This reverses the earlier "bundle a flat emoji font" decision (user has now seen it on-device and rejected it). See memory [[stiq-design-system-handoff]] — will need updating once decided.

---

## RESOLVED DECISIONS (answered by user 2026-06-29)
1. **Icons (Q1) → Colorful emoji-style SVGs.** Drop the bundled Twemoji FONT; render the emoji as crisp colorful vector SVGs (Twemoji/OpenMoji SVG source) via react-native-svg (already a dep). Only ~14–20 glyphs are used (💬📌🔗✏️🖼️📊🔖👁️🔕🚩✅🔍🎙️⚠ +mod/Tor). Build an `<Icon>`/emoji-SVG component set; remove `fonts.emoji`, `<Emoji>`, the TTF + RN/iOS/gitignore wiring. (User picked Twemoji-style colorful, NOT "match Picture 3 exact," so standard Twemoji SVG is acceptable.)
2. **Reply expansion (Q2) → ONE LEVEL PER TAP.** Tapping a comment/"N replies hidden" reveals only its DIRECT child replies; each child must be tapped to reveal its own replies. (Make sure tap-to-expand actually works per-node, one level at a time.)
3. **Red line (Q3) → HIDE IT **and** MAKE SAVE WORK.** Remove the red "blocked: kind NNNN not permitted" banner from the feed UI, AND fix the underlying cause so bookmarks (kind 10003) persist — relay-policy/server change (add the kind to the relay allow-list) on the deployed relay. (Also check 9009.)
4. **Tweet meta (Q4) → INCLUDE display name.** One horizontal row: gradient avatar · **display name** · npub · date · ✦ upvotes · 💬 replies. Nothing stacked.

(Original open questions are now resolved above; kept for history in git.)

## Verification model
tsc + jest must stay green; build APK; on-device screenshot audit per surface (feed / article detail / tweet detail / comments / composer / action sheet) — emoji/icons + the above fixes.
