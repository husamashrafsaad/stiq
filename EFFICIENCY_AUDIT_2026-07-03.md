# STIQ Codebase Efficiency Audit — 2026-07-03

Multi-agent audit: 10 subsystem analyzers + coverage critic + adversarial verification of every finding. **99 raw findings → 61 confirmed, 23 refuted, 15 unverified** (verifier session limit).

> **Status note (2026-07-03):** Findings #1 and #6 (SqliteEventStore missing version counters → every version-keyed cache frozen on the device build) are the SAME root cause, independently confirmed by this audit — and already FIXED on master `cc2326d` (verified on-device in a parallel session; APK rebuild still pending). Consequence: with versionOf now bumping correctly, finding #2 (SqliteEventStore.query re-parsing JSON with no in-memory read layer) becomes MORE material, because cache misses now actually happen and recompute against raw SQLite.

## Confirmed findings (61)

### 1. [HIGH] Production SQLite store implements no version counters, so SwappableEventStore.versionOf() is a constant and every version-keyed cache silently never invalidates

**Where:** `client/src/nostr/sqliteStore.ts:34` · verifier confidence: high · area: feed-hot-path

All hot-path caches (_feedCache, _channelsCache in AppRuntime.ts:1143/1779, groupSummariesForIds' WeakMap cache in channels/groups.ts:525) key on store.versionOf(kinds). SqliteEventStore — the store actually used on device when op-sqlite links (App.tsx:781) — defines none of version()/versionOf()/kindVersion(). SwappableEventStore masks the absence: versionOf() returns `this.base + (inner.versionOf?.(kinds) ?? 0)` (store.ts:369-371), i.e. a constant between community switches, so `'versionOf' in store` checks pass, feedVer never changes, and the feed/channels/groups caches hit forever — new posts (including the user's own optimistic post) never render until an unrelated key component (identityVersion, moderator roster, autoKey) happens to change. This plausibly explains the open on-device bug 'made a post, nothing happened (no optimistic, no loader)'.

**Evidence:** sqliteStore.ts:34 `export class SqliteEventStore implements EventStore {` — the class body (lines 34-117) contains save/has/getById/query/getPosts/latestCreatedAt/size/clear only, no version API; store.ts:370 `versionOf(kinds: number[]): number { return this.base + ((this.inner as VersionedStore).versionOf?.(kinds) ?? 0); }`

**Suggested fix:** Add the same O(1) per-kind counter bookkeeping InMemoryEventStore has (bump in save/remove) to SqliteEventStore, or track counters inside SwappableEventStore itself on every save()/remove() so any inner store gets correct invalidation. Also make the `?? 0` path fail loudly (or fall back to global monotonic bump per save) instead of silently returning a constant.

**Verifier notes:** Verified end-to-end: SqliteEventStore (sqliteStore.ts:34-117) defines no version()/versionOf()/kindVersion(); SwappableEventStore.versionOf (store.ts:370) returns base+0 for it, a constant between community switches, while always satisfying the 'versionOf' in store guards at AppRuntime.ts:1143/1779 and groups.ts:525 — so feed/channels/groups caches never invalidate on new events on the op-sqlite device build (op-sqlite is a real installed dependency preferred at App.tsx:781). No mitigations exist (emit() re-snapshots but hits the stale cache; tests only exercise in-memory inners), and it plausibly explains the open on-device 'post made, nothing rendered' bug.

---

### 2. [HIGH] SqliteEventStore.query() JSON.parses every matching row synchronously per call, with no in-memory read layer

**Where:** `client/src/nostr/sqliteStore.ts:93` · verifier confidence: high · area: feed-hot-path

Every EventStore.query on the device build is a synchronous SQLite SELECT on the JS thread that re-parses the full `raw` JSON of every matching event. The snapshot path fires many such queries per emit even when the feed cache hits (moderationOverlay and bannedAuthors each scan the whole kind-1984 bucket, currentModerators/currentLimits/currentPermissions each scan the whole kind-30078 bucket, plus bookmarks, subscriptions, gift-wrap queries), and buildFeed alone fires ~9 kind queries per rebuild. At 4 emits/sec during a firehose this is thousands of redundant JSON.parse allocations per second — pure CPU + GC churn on the single JS thread, for events that are immutable and were parsed before.

**Evidence:** sqliteStore.ts:89-93 `const rows = this.db.execute(`SELECT raw FROM events ${clause} ORDER BY created_at DESC ${limit};`, params).rows._array as {raw: string}[]; return rows.map(r => JSON.parse(r.raw) as Event);`

**Suggested fix:** Layer an in-memory cache over SQLite: load hot kind buckets into an InMemoryEventStore-style index at open (or on first query per kind) and serve query() from memory, using SQLite only as the durable write-behind — the same architecture PersistentEventStore already has. At minimum, memoize parsed Event objects by id so a row is parsed once per session.

**Verifier notes:** Verified sqliteStore.ts:89-93 parses every matching row per query with no memo layer, that App.tsx wires SqliteEventStore as the device store via SwappableEventStore (pure passthrough), and that getSnapshot fires ~6+ uncached full-bucket queries per emit (currentModerators/latestConfig, moderationOverlay, bannedAuthors, currentLimits, currentPermissions, bookmarkedPostIds) at up to 4 emits/sec (emitDeferred 250ms throttle). One correction: buildFeed's ~9 queries rarely re-fire per emit on device because SqliteEventStore lacks versionOf, making SwappableEventStore.versionOf constant — which is a separate, worse staleness bug (feed cache never invalidates on new/optimistic events; flagged as its own task).

---

### 3. [HIGH] DM transcript is an unvirtualized ScrollView and every composer keystroke re-renders (and re-parses) every bubble

**Where:** `client/src/dm/components/ConversationView.tsx:267` · verifier confidence: high · area: react-renders

The whole conversation renders via ScrollView + visibleMessages.map(...), so every message mounts at once (no windowing) — a scaling cliff for long DM histories. Worse, the composer's `draft` state lives at ConversationView root, so every keystroke re-renders the component; DmBubble IS React.memo'd but receives fresh inline closures (onReply/onMenu/onReact/onShowReactors, lines 286-289) and a fresh `quote` element every render, so the memo never hits. Each bubble then runs decodeNameHeader plus a full RichText markdown parse (~6 regex passes) again — O(N messages) of string/regex work per keystroke on the single JS thread.

**Evidence:** ScrollView at line 251; `visibleMessages.map(m => { ... <DmBubble key={m.id} ... onReply={blocked ? undefined : () => beginReply(m)} onMenu={... () => setReactMenuFor(m) ...} onReact={... emoji => onReact(m.rumorId, emoji) ...} />})` (lines 267-292); composer `onChangeText={v => { setDraft(v); slot.persist(v); }}` (line 323).

**Suggested fix:** Switch the transcript to FlatList (inverted) with a keyExtractor, and make DmBubble's memo effective: bind per-message handlers via a small memoized row component keyed on the message (or pass the message and stable callbacks), so keystrokes only re-render the composer.

**Verifier notes:** Verified all three legs: unvirtualized ScrollView+map (lines 251/267), root-level controlled draft state re-rendering the transcript per keystroke (lines 96/322-323), and DmBubble's React.memo defeated by fresh inline closures/quote elements (286-289). Downstream ChatBubble and RichText are unmemoized and do decodeNameHeader plus multiple regex passes (EMBED/IMAGE/LINK replaces, whitespace collapse, per-line renderLine) per bubble per render — per-keystroke O(N) work on the single Hermes thread, the same defeated-memo lag class this codebase already fixed twice in the feed.

---

### 4. [HIGH] Open private group re-decrypts its entire history (NIP-44) and re-runs ~15 store-scan getters on every MainScreen render

**Where:** `client/src/app/screens/MainScreen.tsx:1793` · verifier confidence: high · area: react-renders

Unlike the open channel's messages — which are memoized on [openChannelId, feed] at line 806 — the open group's props are computed inline on every MainScreen render: onGetGroupMessages(openGroupId) (lines 1793-1795), onGetGroupState ×6 (1783-1789), onGetSpaceSettings ×2 (1789, 1807), onGetGroupMembers ×2 (1790, 1798), onGetGroupAdmins ×2 (1791, 1799). AppRuntime.getGroupMessages (AppRuntime.ts:2492-2506) does moderatorHides + spaceAutoHidden store scans and, for private spaces, decryptForSpace (NIP-44) on EVERY message via decryptSpaceMessages (AppRuntime.ts:2124-2150) — there is no plaintext cache, so each relay snapshot (~250ms during sync) re-decrypts the whole history synchronously. The fresh array identity also invalidates GroupView's four "once per snapshot" useMemos (commentCounts calls onGetChannelThread per message — another store scan each — plus reactionTallies/bubbleTallies which call onGetReactionsByTarget, a full reaction-store scan) on every render.

**Evidence:** messages={searchActive ? filterMessages(onGetGroupMessages?.(openGroupId) ?? [], m => m.content, m => m.created_at) : (onGetGroupMessages?.(openGroupId) ?? [])} — plus name/about/closed/isPrivate/gradient/broadcast each calling onGetGroupState?.(openGroupId) separately (lines 1783-1788).

**Suggested fix:** Mirror the channelMsgs pattern: useMemo groupMsgs, groupState, spaceSettings, members, admins, pending on [openGroupId, feed] so they compute once per snapshot. Longer term, cache decrypted plaintext per event id in AppRuntime so decryptForSpace runs once per message ever, not once per render.

**Verifier notes:** Verified line-by-line: group props are computed inline (getGroupState x6, members/admins x2, getGroupMessages) each MainScreen render while the adjacent channel path is memoized on [openChannelId, feed] with a comment warning these getters do full store scans; getGroupMessages re-runs NIP-44 decryptForSpace on every private-space message with no plaintext cache anywhere in client/src. Worse than claimed: searchQuery is MainScreen state, so each search keystroke synchronously re-decrypts the whole group history on the Hermes JS thread, and the fresh messages identity cascades into GroupView's tally/commentCount useMemos.

---

### 5. [HIGH] ChannelList rebuilds every row with per-row store scans (and full private-group decryption) on every MainScreen render

**Where:** `client/src/app/screens/MainScreen.tsx:2177` · verifier confidence: high · area: react-renders

ChannelList is not memoized and builds all rows in its render body with no useMemo: channelRow calls onGetChannelMessages(c.id) per channel (store query + spaceAutoHidden + ownerReportedIds scans, AppRuntime.ts:1547-1561), groupRow calls onGetGroupMessages(g.id) per group — which for private groups NIP-44-decrypts the entire message history just to compute a one-line preview and unread badge — plus onGetGroupState, and dmRow calls onGetProfile (buildProfile store scan) per conversation. lastMsgPreview then runs 3 regex replaces per row. All of this re-runs on every MainScreen render: every relay snapshot while the Channels tab is open, and every keystroke of the channels search box (searchQuery state lives at MainScreen top, and the search branch at lines 1720-1722 additionally calls onGetDisplayName/listMatches per row per keystroke).

**Evidence:** const channelRow = (c: Channel, section: ChSection): ChRow => { const msgs = onGetChannelMessages(c.id); const {text, at} = lastMsgPreview(msgs); ... unread: unreadCount(chSeenId(c.id), msgs, me), ... } (lines 2176-2192); groupRow's `const msgs = onGetGroupMessages?.(g.id) ?? []` (line 2198); rows assembled unconditionally at 2252-2271.

**Suggested fix:** Compute the resolved row list in a useMemo keyed on [channels, groups, inbox, filter, readVersion, feed] (feed as the per-snapshot token), and wrap ChannelList in React.memo. Consider a cheap 'latest message + count' runtime accessor so list previews never trigger full-history decryption.

**Verifier notes:** Verified all mechanics: ChannelList (MainScreen.tsx:2133-2271) is un-memoized and rebuilds every row in its render body; getChannelMessages/getGroupMessages (AppRuntime.ts:1547, 2492) have no version cache (unlike listChannels/buildFeed) and getGroupMessages NIP-44-decrypts the entire history of every private space per call with no plaintext cache — keys are cached at ingest, and group chats are E2E by default, so this fires per render. It re-runs on every search keystroke (searchQuery at MainScreen top) and up to 4x/s during relay sync (250ms emitDeferred throttle is the only mitigation); the "memoised wrappers" at MainScreen.tsx:1035 aren't even used at the call site.

---

### 6. [HIGH] SqliteEventStore has no version counters, so SwappableEventStore.versionOf() is a constant — every version-keyed cache freezes on the op-sqlite device build

**Where:** `client/src/nostr/store.ts:370` · verifier confidence: high · area: store-persistence

SwappableEventStore.versionOf() returns `base + (inner.versionOf?.() ?? 0)`. SqliteEventStore (client/src/nostr/sqliteStore.ts:34) implements only the EventStore interface and has no version()/versionOf()/kindVersion(), so when op-sqlite is linked (the on-device build) versionOf() collapses to the constant `base`. AppRuntime's `'versionOf' in this.deps.store` guards (AppRuntime.ts:1143, 1779; channels/groups.ts:525) always pass because the wrapper defines the method, so the code takes the cached branch — but `feedVer` never changes. Result: _feedCache, _channelsCache and the group-summary cache never invalidate on relay events or on the user's own publishOptimistic → store.save (AppRuntime.ts:894) — the feed can serve a frozen result until an unrelated key component (moderator roster, autoKey, identityVersion) happens to change. This both defeats the entire memoization design and matches the reported on-device 'made a post, nothing happened' symptom; and once fixed naively, every snapshot would instead recompute against raw SQLite, so the counters need to be real.

**Evidence:** store.ts:370 `return this.base + ((this.inner as VersionedStore).versionOf?.(kinds) ?? 0);` — SqliteEventStore declares `class SqliteEventStore implements EventStore` with no version methods; grep confirms no versioned wrapper exists for it.

**Suggested fix:** Maintain the version counters in SwappableEventStore itself: bump a per-kind counter in its save()/remove()/clear() whenever the inner call reports a change (works for any backing store), or give SqliteEventStore the same bumpKind bookkeeping InMemoryEventStore has.

**Verifier notes:** Verified end-to-end: SqliteEventStore (sqliteStore.ts:34) has no version methods, sqliteFactory.ts:94 returns it raw, App.tsx:781 prefers it on-device, so SwappableEventStore.versionOf (store.ts:370) is a constant while the 'versionOf' in-store guards (AppRuntime.ts:1143/1779, groups.ts:525) still take the cached branch; no other invalidation exists (clearSwitchCaches runs only on community switch, nothing bumps on save). The claim actually understates it — this freezes the feed/channels/group caches on the shipped op-sqlite build (a correctness bug matching the on-device "post did nothing" report), not just wasted memoization; jest/dev builds mask it because PersistentEventStore extends the versioned InMemoryEventStore.

---

### 7. [HIGH] Background sync opens the legacy shared DB, not the active community's per-cid DB — the whole periodic Tor sync is written where the app never reads

**Where:** `client/src/background/syncTask.ts:61` · verifier confidence: high · area: store-persistence

runBackgroundSync calls createEncryptedEventStore(secureStorage) with no cid, which opens the legacy file (sqliteFactory.ts:26 `dbFileFor(cid?) => cid ? sqliteDbFile(cid) : LEGACY_SQLITE_DB`). The foreground runtime, on a silo-enrolled device, opens per-community files via makeStore(cid) (App.tsx:781). So every WorkManager run bootstraps Tor, downloads the feed/DM backlog (first run: the full 500-event cold-sync, since the legacy DB's high-water mark is independent), and persists it into stiq-cache.db — which the enrolled app never queries. The foreground then re-downloads the same events into the per-cid DB anyway. Pure recurring battery + Tor bandwidth + duplicate storage cost, and the sync it exists to provide (warm feed on app open) silently doesn't happen.

**Evidence:** syncTask.ts:60-62 `const store = (secureStorage && (await createEncryptedEventStore(secureStorage))) ?? new InMemoryEventStore();` — no cid argument, while the same function already resolves the active community via `new CommunityStore(secureStorage).activeRelayUrl(...)` two lines later.

**Suggested fix:** Resolve the active community id from the CommunityStore that is already constructed for the relay URL and pass it: `createEncryptedEventStore(secureStorage, activeCid)`. Also close the DB handle when the task ends.

**Verifier notes:** Verified: syncTask.ts:61 omits cid → legacy stiq-cache.db (nostr/sqliteFactory.ts:26, not store/ as claimed), while the enrolled foreground always opens per-cid DBs (App.tsx:778-784, AppRuntime.swapActiveStore) and migration.ts never reads the legacy cache back. The task is scheduled every 15 min only when enrolled (App.tsx:741-744), so 100% of its Tor bootstrap + backlog download lands where the app never reads, and the warm-feed purpose silently fails; no mitigating merge/read path exists.

---

### 8. [HIGH] Gift-wrap inbox decrypt is one long synchronous loop (2 ECDH per wrap) with no yield, awaited before the app's first snapshot

**Where:** `client/src/dm/dm.ts:229` · verifier confidence: high · area: crypto

readInbox() unwraps every fresh wrap back-to-back in a tight synchronous loop inside a single useSecretKey callback. Each unwrapEvent (nostr-tools nip59) performs TWO secp256k1 getConversationKey ECDH derivations plus two NIP-44 decrypts and two JSON.parses — pure-JS bigint math that is very slow on Hermes. AppRuntime.init() awaits refreshInbox() (AppRuntime.ts:637) before emitting the first snapshot, and activateWorkspace does the same on community switch (line 2813), so a few hundred persisted wraps translate into seconds of fully-blocked JS thread during startup/switch with zero yields for touch handling or rendering.

**Evidence:** for (const wrap of wraps) { ... messages.push(openDM(wrap, recipientSecretKey)); ... } — called via identity.readInbox(fresh) in AppRuntime.refreshInbox, awaited in init() before emit()

**Suggested fix:** Chunk the decrypt loop with periodic `await new Promise(r => setTimeout(r, 0))` yields (the mineJs fallback in the same file already does this every 64k iterations), and don't block init()'s first emit on the full historical decrypt — emit the snapshot, then stream conversations in as chunks complete.

**Verifier notes:** Verified: dm.ts:229 loop is yield-free and awaited before init()'s first emit (AppRuntime.ts:637-639) and on every community switch (2813), where clearSwitchCaches() wipes the seenWrapIds/decryptedWraps mitigation, forcing full re-decrypt. Worse than claimed: the DM subscription adds decoy #p wraps (subscriptionPlan.ts:162-171) which persist and each burn an ECDH since readInbox never pre-filters by the plaintext p-tag. Pure-JS secp256k1 on Hermes at ~2 ECDH/wrap over an unpruned, growing wrap set = seconds of blocked JS thread per launch/switch.

---

### 9. [HIGH] Inline voice clip embeds ~270KB of base64 into composer text — re-serialized across the WebView bridge every 120ms and re-sent per keystroke in plain TextInputs

**Where:** `client/src/feed/voice.ts:126` · verifier confidence: high · area: media-misc

encodeInlineVoice puts the full audio payload (MAX_VOICE_BYTES=200KB → ~270KB base64) into the draft text itself. In the rich editor the clip becomes a chip whose data-token holds the whole payload, so every in-page change tick (richEditorHtml.ts emitChange, 120ms debounce) re-runs domToMarkdown over it and posts the entire ~270KB markdown as JSON across the WebView bridge, where RN JSON.parses it and setStates it into the composer (richEditorHtml.ts:165-171). In ChannelView.tsx:451, GroupView.tsx:867 and ConversationView.tsx:343 the raw token is appended to a controlled TextInput value, so after attaching a clip every single keystroke round-trips a ~270KB string between JS and the native text widget, and the debounced draft persist re-encrypts the whole blob through the Keystore. Typing after attaching a voice clip visibly janks.

**Evidence:** return `[[voice:${voice.mimeType};${dur}${wf};${voice.audioBase64}]]`; consumed via setDraft(d => `${d}...${encodeInlineVoice(voice)} `) into TextInput values and via edRef.current?.insertToken(encodeInlineVoice(voice)) into the WebView editor

**Suggested fix:** Keep the payload out of the editable text: insert a short placeholder token (e.g. [[voice:#id]]) referencing an in-memory side table, and splice the real base64 in only at publish time (ComposerScreen already owns the flush step). The editor chip and TextInput then carry ~20 bytes instead of ~270KB.

**Verifier notes:** Verified all four paths: voice.ts:126 embeds the full ~270KB base64 in the draft text; richEditorHtml.ts re-runs domToMarkdown and posts the full markdown over the WebView bridge on each debounced (120ms) edit with RN JSON.parse+setState; ChannelView:451/GroupView:867/ConversationView:343 put the raw token into controlled TextInput values so every keystroke moves the whole string; useInProgressDraft (600ms) re-writes the entire blob through Keystore-encrypted storage. No caches or placeholder indirection mitigate it. Only overstatement: the editor emit is per-edit (120ms debounce, skips unchanged md), not a periodic 120ms timer — materiality stands regardless on the old-arch bridge and single Hermes thread.

---

### 10. [MEDIUM] getSnapshot() runs unversioned full-bucket scans (moderator roster, moderation overlay, banned authors, org config, bookmarks) on every emit, even when all caches hit

**Where:** `client/src/app/AppRuntime.ts:1139` · verifier confidence: high · area: feed-hot-path

Every emit — every user action plus every 250ms firehose tick — pays for: moderatorNpubs()→currentModerators (full kind-30078 bucket copy+filter+sort; this bucket scales with member count because every member's identity beacon AND encrypted profile are kind-30078), moderationOverlay (full kind-1984 scan), bannedAuthors + the `[...banned].sort().join(',')` autoKey string built at line 1139-1142 BEFORE the _feedCache version check at line 1143 (another full kind-1984 scan), currentLimits for allowVoice (another full 30078 scan), currentPermissions when moderator (another), bookmarkedPostIds and subscribedChannelIds (each a query plus a redundant second sort). None of these are version-keyed, so they run even when versionOf(FEED_KINDS) is unchanged and the feed cache hits — the memoization only covers buildFeed itself, not the ~6-8 scans wrapped around it.

**Evidence:** AppRuntime.ts:1138-1143 `const banned = new Set(bannedAuthors(this.deps.store, moderators, nowSec).keys()); ... const autoKey = `${this.postRulesAt}|...|${[...banned].sort().join(',')}`; if ('versionOf' in this.deps.store ...` — the scans precede the cache check; plus :1076 `const moderators = this.moderatorNpubs();` and :1082 `moderationOverlay(this.deps.store, moderators)` run unconditionally per snapshot

**Suggested fix:** Version-key each derived value exactly like _feedCache: cache moderatorNpubs/currentLimits/currentPermissions on versionOf([Kind.AppData]), and moderationOverlay/bannedAuthors on versionOf([Kind.Report]) — recompute autoKey only on a Report/config version change. This makes a cache-hit snapshot O(1) instead of O(members + reports).

**Verifier notes:** Verified in AppRuntime.ts (lines 1076-1142) + organizerConfig.ts/modActions.ts/bans.ts/store.ts: every getSnapshot unconditionally does 2-3 full kind-30078 bucket copies+sorts (bucket scales with members via identity beacons + encrypted profiles) and 2 full kind-1984 scans, with the bannedAuthors scan + autoKey built before the _feedCache version check; no cache covers them (moderatorNpubs is documented "recomputed on each read"). Downgraded to medium: emits are burst-coalesced (max 4/s during firehose, not a constant tick), buckets are already per-kind indexed, and at hundreds-to-low-thousands of events the waste is low-single-digit ms per snapshot on the single Hermes thread — a real hot-path cost worth version-keying as suggested, but not high-severity jank by itself.

---

### 11. [MEDIUM] getSnapshot() mints fresh array identities (pinnedPostIds/lockedPostIds/bookmarkedPostIds/subscribedChannelIds) each call, defeating MainScreen memoization and forcing a full arrangeFeed re-sort every emit

**Where:** `client/src/app/AppRuntime.ts:1117` · verifier confidence: high · area: feed-hot-path

lockedPostIds/pinnedPostIds are spread from the freshly recomputed overlay, and bookmarkedPostIds/subscribedChannelIds/modScopes are rebuilt arrays, so their references change on every snapshot even when contents are identical. MainScreen memoizes pinnedSet on [pinnedPostIds] (MainScreen.tsx:636) and `arranged` on pinnedSet (:642-651), so every emit — 4x/sec during a firehose — re-runs arrangeFeed: an O(N) tag filter plus O(N log N) sort with Math.exp per vote timestamp for the Rising sort, then produces a new `arranged`/`pagedItems` array that gives FlatList a new data identity and re-diffs the whole list, even when the feed object itself was a stable cache hit. The _feedCache/_itemCache work to keep FeedItem references stable is thereby wasted downstream.

**Evidence:** AppRuntime.ts:1116-1117 `lockedPostIds: overlay ? [...overlay.lockedPostIds] : [], pinnedPostIds: overlay ? [...overlay.pinnedPostIds] : [],` feeding MainScreen.tsx:636 `const pinnedSet = useMemo(() => new Set(pinnedPostIds), [pinnedPostIds]);` and :647 `const base = arrangeFeed(searched, {tags: selectedTags, sort: activeSort}, undefined, ranking);`

**Suggested fix:** Keep these arrays referentially stable: cache them alongside the overlay (version-keyed on Kind.Report / Kind.Bookmarks / Kind.ChannelSubscriptions) and return the previous array when contents are unchanged (cheap length+element compare, or reuse when the version counter is unchanged). Then MainScreen's arrangeFeed memo only fires on real changes.

**Verifier notes:** Verified the full chain: AppRuntime.ts:1115-1117 spreads fresh arrays each getSnapshot(), App.tsx:1126 setSnapshot re-renders per emit (4/sec throttle), and MainScreen.tsx:636→647-653 re-runs arrangeFeed + mints new pagedItems on every emit even when _cachedBuildFeed hit (non-FEED_KINDS emits: DMs, group/channel chatter, outbox). Downgraded from high to medium: sortFeed's per-comparison Math.exp was already fixed (scores precomputed once), _itemCache keeps FlatList rows memo-stable, and during real feed firehoses the feed cache misses anyway so arrangeFeed would re-run regardless — the pure waste is a few ms of filter+sort plus a shallow FlatList re-diff at ≤4Hz on the feed tab.

---

### 12. [MEDIUM] ThreadView's per-comment getScore triggers a full reaction-bucket query + sort + filter per comment row per render

**Where:** `client/src/app/AppRuntime.ts:1453` · verifier confidence: high · area: feed-hot-path

getEventScore(id) runs store.query({kinds:[Kind.Reaction]}) — a full copy and created_at sort of every reaction in the store (a SQLite SELECT + JSON.parse of the whole bucket on device) — then linearly filters by target, PER comment. ThreadView.tsx:91 calls it inside renderItem for every visible comment, and the thread re-renders on every snapshot emit while open, so an open thread costs O(comments x reactions log reactions) per 250ms firehose tick. The codebase already has the right pattern (getReactionsByTarget at AppRuntime.ts:1568 buckets all reactions in one pass for channels) but the thread path doesn't use it.

**Evidence:** AppRuntime.ts:1453 `const reactions = this.deps.store.query({kinds: [Kind.Reaction]}).filter(r => reactionTarget(r) === id);` invoked from ThreadView.tsx:91 `const sc = getScore ? getScore(item.event.id) : undefined;` inside renderItem

**Suggested fix:** Compute the reaction buckets once per thread render (pass getReactionsByTarget's map, or a version-cached map, down to ThreadView) and have getScore do an O(1) map lookup; scoreReactions/myVoteFor then run only over that comment's own reactions.

**Verifier notes:** Verified: AppRuntime.ts:1453 getEventScore has no cache and on-device the store is SqliteEventStore (App.tsx:781), so each call is a synchronous SELECT + JSON.parse of the entire kind-7 bucket; ThreadView renderItem (client/src/feed/components/ThreadView.tsx:91, not client/src/feed/ThreadView.tsx) calls it per mounted comment, and App.tsx:1396 passes a fresh inline getScore closure every render so renderItem re-fires on every snapshot emit — CommentItem's React.memo can't help since getScore runs before element construction. Correction to the claim: the SELECT is index-assisted (kind index), not a full-store scan, and cost is bounded by ~10-20 mounted rows while a thread is open — real and worth fixing via the existing getReactionsByTarget bucketing, but medium not higher.

---

### 13. [MEDIUM] getChannelMessages/getGroupMessages re-derive edit-folding, space settings (full AppData scan), and restore-overrides on every call, per render, with no version cache

**Where:** `client/src/app/AppRuntime.ts:1556` · verifier confidence: medium · area: feed-hot-path

While a channel or group is open these run on every snapshot emit: channelMessages/groupChatMessagesOf do a full kind-1311/kind-9 scan plus edit folding that allocates fresh {...m, tags:[...]} objects (new identities defeat downstream memo) and a re-sort; spaceAutoCfg → readSpaceSettingsDoc (spaceRules.ts:229-232) copies, filters and sorts the ENTIRE kind-30078 bucket — which grows with member count since identity beacons share that kind; spaceAutoHidden → restoredIds does another full kind-1984 scan; and getGroupMessages adds moderatorHides (Report + MuteList scans). None of these are keyed on version counters, so an open chat view repeats all of it 4x/sec during a firehose.

**Evidence:** AppRuntime.ts:1556 `const auto = spaceAutoHidden(this.deps.store, msgs, this.spaceAutoCfg(channelId, 'channel'));` and spaceRules.ts:229-232 `store.query({kinds: [Kind.AppData]}).filter(ev => authorized.has(ev.pubkey) && dTag(ev) === d).sort(...)`

**Suggested fix:** Version-cache the per-space derived message list keyed on versionOf([LiveChat/GroupKind.Chat, Kind.Report, Kind.AppData, group-state kinds]) + spaceId, mirroring _channelsCache; inside readSpaceSettingsDoc filter by d-tag before sorting and consider indexing 30078 by author or d-tag.

**Verifier notes:** Verified: getChannelMessages/getGroupMessages (AppRuntime.ts:1547/2492) are uncached (unlike _feedCache/_channelsCache) and each call re-runs the full 1311/kind-9 scan+fold+sort plus a whole-kind-30078 filter (spaceRules.ts:229-232, bucket includes identity beacons so it grows with members); worst offender is ChannelList (MainScreen.tsx:2177/2198) calling them per-space per-render at up to 4 emits/sec (RELAY_EMIT_THROTTLE_MS=250). Corrections: the OPEN chat view is already memoized on [openChannelId, feed] (MainScreen.tsx:806-809) so "repeats 4x/sec while open" only holds when feed-kind events also arrive; spaceAutoHidden skips the restoredIds kind-1984 scan for default no-op rules; and getSpaceSettings already filters before sorting.

---

### 14. [MEDIUM] Thread view scans the entire reaction store once per comment on every render

**Where:** `client/src/feed/components/ThreadView.tsx:91` · verifier confidence: high · area: react-renders

ThreadView's renderItem calls getScore(item.event.id) for each visible comment. That prop is wired to AppRuntime.getEventScore (AppRuntime.ts:1452-1457), which queries ALL kind-7 reactions in the store and filters them per call — O(comments × total reactions) per list render. Because MainScreen passes ThreadView a dozen fresh inline-arrow props every render (MainScreen.tsx:1359-1387), the thread re-renders on every relay snapshot (~250ms during sync) and on every author's-note keystroke while a post is open. The single-pass bucketing already exists (AppRuntime.getReactionsByTarget, used by channels) but the feed thread doesn't use it.

**Evidence:** const sc = getScore ? getScore(item.event.id) : undefined; — with AppRuntime.getEventScore: `const reactions = this.deps.store.query({kinds: [Kind.Reaction]}).filter(r => reactionTarget(r) === id);` (AppRuntime.ts:1453).

**Suggested fix:** Bucket reactions once per snapshot (reuse getReactionsByTarget via a useMemo keyed on [openPost, feed] in MainScreen) and pass a Map lookup down as getScore, eliminating the per-comment store scan.

**Verifier notes:** Verified end-to-end: ThreadView.tsx:91 calls getScore per mounted cell every render (fresh `visible` dep defeats the useCallback; CommentItem's React.memo doesn't gate the call), wired via App.tsx:1396 inline arrow to getEventScore (app/AppRuntime.ts:1452) which copies AND sorts the whole kind-7 bucket per call with zero caching; snapshots re-render at 250ms and noteDraft keystrokes (MainScreen.tsx:540) re-render the screen. Downgraded high→medium: cost is bounded by the FlatList window (~10-25 cells, windowSize=5) and only runs while a post detail is open, so it's low-teens-ms-per-render waste, not feed-wide jank; the existing getReactionsByTarget (AppRuntime.ts:1568) is the correct fix. Claim's file path should be client/src/app/AppRuntime.ts (line numbers correct).

---

### 15. [MEDIUM] Search and author's-note text state hoisted to MainScreen root — each keystroke re-renders the entire 2752-line screen and re-sorts the feed

**Where:** `client/src/app/screens/MainScreen.tsx:475` · verifier confidence: high · area: react-renders

searchQuery (line 475) and noteDraft (line 540) are useState at MainScreen top. Every keystroke re-renders the whole screen: on the feed tab the searched/arranged memos re-run searchFeed + arrangeFeed (a full filter + O(N log N) sort of the feed) per character (lines 638-651); on the channels tab ChannelList fully rebuilds with its store scans; in an open channel/group filterMessages runs decodeNameHeader + toLowerCase over every cached message per keystroke (lines 766-775 applied at 1793/1919); with a post open, the ThreadView listHeader IIFE (line 1388) rebuilds and the full article body re-parses through RichText per noteDraft character.

**Evidence:** const [searchQuery, setSearchQuery] = useState(''); ... renderSearchBar's <TextInput value={searchQuery} onChangeText={setSearchQuery} .../> (lines 749-757); const [noteDraft, setNoteDraft] = useState(''); with <TextInput value={noteDraft} onChangeText={setNoteDraft} .../> at line 1515-1524.

**Suggested fix:** Move the TextInput state into leaf components (a SearchBar that debounce-commits the query upward, a self-contained NoteEditor that reports on save), or debounce the committed searchQuery so the heavy derived work runs at most a few times per second.

**Verifier notes:** Verified every cited mechanism: searchQuery/noteDraft useState at MainScreen root (lines 475/540), searched/arranged memos re-running searchFeed (full-content toLowerCase filter) + arrangeFeed sort per keystroke (638-651), filterMessages decodeNameHeader scans inline at 1794/1919, and the line-1388 listHeader IIFE feeding a non-memoized RichText (plain function, RichText.tsx:247) that re-parses the article per noteDraft character; no debounce exists in the file. Partial mitigations exist (onFeedTab gating, React.memo'd PostCard/BroadcastCard rows with a stable item cache) which cap it at medium, but the per-keystroke whole-screen re-render with fresh inline lambdas into un-memoized ChannelView/GroupView/ThreadView is real and material on a single Hermes thread.

---

### 16. [MEDIUM] RichText re-parses markdown from scratch on every render with no memoization (and message content is name-header-decoded up to 3× per bubble)

**Where:** `client/src/feed/components/RichText.tsx:269` · verifier confidence: high · area: react-renders

RichText's render body runs decodeNameHeader, inline-voice extraction, embed/image regex replaces, whitespace collapsing, groupBlocks, and per-line LINK_RE/INLINE matchAll splitting — all unconditionally, with no useMemo keyed on content. Every host re-render (see the ConversationView/ChannelView/GroupView findings) repeats the full parse. In the chat path the same string is additionally decoded three times per render: ConversationView's DmBubble passes decodeNameHeader(item.text).text (ConversationView.tsx:507), ChatBubble decodes again for bodyAlign (ChatBubble.tsx:78), and RichText decodes a third time (line 269).

**Evidence:** const rawBody = decodeNameHeader(content).text; const voices = hasInlineVoice(rawBody) ? extractInlineVoices(rawBody) : []; ... const withoutEmbeds = body.replace(EMBED_RE, ...); let work = withoutEmbeds.replace(IMAGE_MD, ...); work = work.replace(LINK_RE, ...); const text = work.replace(/\n{3,}/g, '\n\n')... (lines 269-288), all in the component body.

**Suggested fix:** Memoize the parse pipeline with useMemo keyed on [content, imageMetas, numberOfLines, paragraphSpacing, flow] (the output blocks/embeds/images are pure functions of those), and decode the name header once at the bubble boundary, passing the decoded text down.

**Verifier notes:** Verified: RichText.tsx:269-339 runs the full parse (decodeNameHeader, voice/embed/image regex passes, groupBlocks, per-line inline splitting) in the render body with zero useMemo, and the 3x decodeNameHeader chain (ConversationView:507 → ChatBubble:78 → RichText:269) is exact. The one candidate mitigation — React.memo on DmBubble — is defeated at the call site by fresh inline closures and a fresh quote element (ConversationView:281-290), and the composer draft state lives in ConversationView (line 96/323) with messages .map'd in an unvirtualized ScrollView, so every keystroke re-parses every message on the Hermes thread; medium severity stands.

---

### 17. [MEDIUM] Signature verification runs before the dedupe check — full schnorr verify is repeated for every replayed/echoed duplicate

**Where:** `client/src/nostr/RelayClient.ts:543` · verifier confidence: high · area: store-persistence

ingest() verifies (pure-JS @noble schnorr under Hermes, several ms each on a mid-range phone) before consulting the store, and only then dedupes via store.save. But the sync design deliberately re-sends duplicates: incrementalSince subtracts a 300s overlap on every reconnect (RelayClient.ts:161-167), pull-to-refresh re-issues the same incremental REQ (resyncFeed), and every optimistic publish is echoed back by the relay (comment at lines 546-551). All of those already-stored events pay a full signature verification just to be dropped as duplicates one line later — wasted CPU on the single JS thread precisely during reconnect/refresh bursts.

**Evidence:** RelayClient.ts:543 `if (!this.verify(event)) { return false; }` precedes line 554 `if (!this.store.save(event)) { return false; // duplicate }`.

**Suggested fix:** Check `this.store.has(event.id)` first and skip verification for known ids (the stored copy was verified when first ingested; the id is the event hash). Fire the seen-listeners for known-id events as today, then return early.

**Verifier notes:** Verified RelayClient.ts:543 verifies (pure-JS @noble schnorr under Hermes, no custom verify passed anywhere) before the store.save dedupe at :554, with O(1) store.has(id) available and unused; nostr-tools' per-object verifiedSymbol cache cannot survive re-parsed duplicate frames. Correction: the cited 300s feed overlap is mostly mitigated (NEGENTROPY_SYNC=true routes the feed through NIP-77 missing-id delta; overlap REQ is only the NEG-ERR fallback), but the DM sub replays a 2-day gift-wrap window and org-config (limit 30)/self-lists have no `since`, so every Tor reconnect still burns ~30-100+ redundant schnorr verifies (several-to-tens of ms each) on the single JS thread, plus one per publish echo. Real and material at reconnect frequency; medium stands.

---

### 18. [MEDIUM] Decoy and undecryptable gift wraps are stored forever — unbounded ciphertext growth that every inbox refresh and the persisted cache keep paying for

**Where:** `client/src/app/AppRuntime.ts:2535` · verifier confidence: high · area: store-persistence

The DM subscription intentionally pulls other members' gift wraps as cover traffic (subscriptionPlan.ts:168 mixes ~4 decoy pubkeys into #p on every connect). Those wraps ingest into the event store like any event, fail decryption once, get marked in seenWrapIds — and then stay in the store forever. Nothing ever evicts kind-1059 events that aren't ours: they inflate the sqlite DB, are re-fetched by refreshInbox's full GiftWrap query on every DM burst, and on the PersistentEventStore fallback they compete inside the 2000-event persisted cap (undecryptable ciphertext can evict real posts from the offline cache). Growth is unbounded across sessions since decoys re-roll per connection.

**Evidence:** refreshInbox: `const fresh = wraps.filter(w => !this.seenWrapIds.has(w.id)); ... for (const w of fresh) this.seenWrapIds.add(w.id);` — undecryptable wraps (not in newMessages) are remembered but never removed from this.deps.store.

**Suggested fix:** After the decrypt attempt, delete wraps that failed to unwrap from the event store (store.remove(w.id)) — filtering happens locally after download, so it costs no privacy — or add a periodic prune of kind-1059 events older than the NIP-17 fuzz window that aren't in decryptedWraps.

**Verifier notes:** Verified: decoy #p (and a no-limit unscoped firehose on cold start) pulls foreign kind-1059 wraps that RelayClient stores and nothing ever removes (no prune in AppRuntime, SqliteEventStore, or PersistentEventStore beyond the 2000-newest persisted cap they compete inside). Materiality is worse than a disk nit: seenWrapIds is in-memory only and dm.ts readInbox does a full NIP-44 ECDH unwrap attempt per wrap with no #p pre-filter, so every cold start re-decrypt-attempts the entire ever-growing foreign ciphertext set on the single Hermes JS thread. Caveat on the fix: store.remove of failed wraps causes 2-day-window re-download churn; persist the seen-set or prune by age instead.

---

### 19. [MEDIUM] Community switch swaps the event store without closing the previous op-sqlite handle — native SQLCipher connection leak per switch

**Where:** `client/src/app/AppRuntime.ts:663` · verifier confidence: high · area: store-persistence

swapActiveStore() does `store.setInner(await createStore(...))` and simply drops the old inner store. SqliteEventStore exposes no close(), and the adapt() wrapper in sqliteFactory.ts:55-64 discards the OpSqliteDb's optional close()/delete() methods, so the underlying native connection (SQLCipher page cache, WAL file handles) is never released — the only close in the codebase is inside wipeEncryptedCache. Every community switch (and every activateWorkspace, including switching back to a community already opened this session) opens a fresh handle to the same file, so native memory and fds grow monotonically with switches within a session.

**Evidence:** AppRuntime.ts:662-664 `if (createStore && store instanceof SwappableEventStore) { store.setInner(await createStore(this.activeCid ?? null)); }` — no close on the displaced inner store; SqliteEventStore has no close method.

**Suggested fix:** Add close() to SqliteEventStore (delegating to the OpSqliteDb handle kept by the factory), and have swapActiveStore/setInner close the outgoing store before replacing it. Optionally cache one open store per cid to make repeated switches free.

**Verifier notes:** Verified end-to-end: swapActiveStore/setInner drops the old store with no close, makeStore (App.tsx:778) has no per-cid cache, adapt() discards close(), and — worse than claimed — op-sqlite's native bindings.cpp retains every opened DBHostObject in a global shared_ptr vector cleared only on JS-context invalidation, so each leaked SQLCipher connection (page cache + fds) is unreclaimable even by GC until process death. Growth is per user-initiated switch (slow), but the process is long-lived (foreground Tor service), so it accumulates monotonically; medium severity stands.

---

### 20. [MEDIUM] Decrypt-attempt cache is session-only: every app launch re-attempts NIP-44 unwrap of the entire persisted wrap store, including permanently-undecryptable decoy wraps

**Where:** `client/src/app/AppRuntime.ts:393` · verifier confidence: medium · area: crypto

decryptedWraps and seenWrapIds are plain in-memory members, so the audit-#2 fix only helps within one session. Gift wraps persist across restarts (PersistentEventStore/sqlite), and the DM subscription's decoy `#p` values (subscriptionPlan.ts:168) deliberately pull OTHER members' wraps into the store — wraps that can NEVER decrypt with our key. Every launch, refreshInbox re-attempts the full ECDH+HKDF+HMAC unwrap on all of them (each failed attempt still pays the full ECDH cost before the MAC check fails), and this waste grows with community DM traffic for the life of the install.

**Evidence:** private readonly decryptedWraps = new Map<string, DirectMessage>(); private readonly seenWrapIds = new Set<string>(); ... const fresh = wraps.filter(w => !this.seenWrapIds.has(w.id));

**Suggested fix:** Persist the NEGATIVE result set (wrap ids proven not-addressed-to-us) per identity slot — ids are public, so this does not violate the plaintext-never-persisted invariant. On launch, seed seenWrapIds from it so only genuinely new wraps are ever attempted.

**Verifier notes:** Verified: cache is in-memory only, init() calls refreshInbox over the full persisted wrap store every launch, decoy #p values (nostr/subscriptionPlan.ts:168) do persist undecryptable wraps, and readInbox pays full ECDH per failure with no p-tag pre-filter (a free fix, since the recipient pubkey is plaintext in the wrap's p tag). Corrections: waste is bounded by the 2000-event persistence cap (not unbounded growth), and wraps addressed to us must re-decrypt each launch anyway, so only alien wraps are waste — a launch-only cost of likely hundreds of ms on the single Hermes thread, not per-event/per-render.

---

### 21. [MEDIUM] Group re-subscriptions have no since/limit — full group chat history re-streamed over Tor on every reconnect for every joined group

**Where:** `client/App.tsx:827` · verifier confidence: high · area: network

subscribeGroup opens `{kinds: [9, 11, 12, 7], '#h': [groupId]}` with no `since` and no `limit`, and AppRuntime.resubscribeGroups() (AppRuntime.ts:853) re-opens it for EVERY remembered group on EVERY onRelayConnected. The feed sub has a high-water-mark incremental system; group chat does not, so each reconnect (every app foreground after the 30s background grace stops Tor, every network change, every circuit failure) re-downloads the entire chat/reaction history of every joined group over Tor, then Schnorr-verifies each event (ties into the verify-before-dedupe finding) before deduping.

**Evidence:** subscribeGroup: `relay?.subscribeScoped(`group:${groupId}`, [{kinds: [9, 11, 12, 7], '#h': [groupId]}, {kinds: [39000, ...39004], '#d': [groupId]}, {kinds: [39005], '#h': [groupId]}])` — no since/limit on the unbounded chat kinds

**Suggested fix:** Compute an incremental `since` for the chat kinds (e.g. store.latestCreatedAt([9,11,12]) minus the standard overlap — even a global HWM across groups eliminates the full replay), or at minimum add a bounded `limit` on cold open, mirroring buildFeedFilter.

**Verifier notes:** Verified: subscribeGroup (App.tsx:826-830) sends no since/limit, resubscribeGroups (AppRuntime.ts:853) re-opens it for every joined group on every onRelayConnected (App.tsx:1086), and ingest Schnorr-verifies before dedupe (RelayClient.ts:543). Correction: the replay is not unbounded — the relay's badger backend (eventstore v0.17.5) silently caps no-limit filters at MaxLimit/4 = 250 events per filter, so each reconnect re-streams up to ~250 chat events + reactions per group (at community scale that is effectively the full history), costing ~100-200KB/group over Tor plus seconds of JS-thread verification, downgrading severity from high to medium.

---

### 22. [MEDIUM] Negentropy getItems SELECTs and JSON.parses every feed event in the SQLite cache on every connect and every pull-to-refresh, just to extract {id, created_at}

**Where:** `client/App.tsx:1051` · verifier confidence: high · area: network

The NIP-77 getItems callback is `store.query({kinds: FEED_KINDS})`, which on the production SqliteEventStore runs `SELECT raw FROM events WHERE kind IN (...) ORDER BY created_at DESC` with no limit and JSON.parses the FULL raw event for every row (sqliteStore.ts:89-93) — synchronously on the JS thread via op-sqlite executeSync — only to immediately throw everything away except id and created_at. The SQLite table has no row cap, so this cost grows without bound over the app's life. It runs on every successful relay (re)connect (startNegentropy) and on every pull-to-refresh (resyncFeed), and the ORDER BY sort is wasted because NegentropyStorage.fromItems re-sorts anyway.

**Evidence:** `getItems: () => store.query({kinds: FEED_KINDS}).map(e => ({id: e.id, timestamp: e.created_at}))` feeding sqliteStore.query which does `SELECT raw FROM events ... ORDER BY created_at DESC` then `rows.map(r => JSON.parse(r.raw) as Event)`

**Suggested fix:** Add a dedicated store method (e.g. idsAndTimestamps(kinds)) that runs `SELECT id, created_at FROM events WHERE kind IN (...)` — no raw column, no JSON.parse, no ORDER BY — and use it for getItems.

**Verifier notes:** Verified every element: NEGENTROPY_SYNC=true, getItems at App.tsx:1049-1052 calls store.query({kinds: FEED_KINDS}) which on the production SqliteEventStore (op-sqlite executeSync, synchronous JS thread) does an unbounded SELECT raw + JSON.parse of every feed event (sqliteStore.ts:89-93), discarding all but id/created_at; SwappableEventStore is a cache-free delegate and the table is never pruned. Downgraded to medium: it fires only on relay (re)connect and pull-to-refresh — already latency-tolerant, spinner-covered moments — so at community scale (hundreds to low thousands of events) it's a recurring ~tens-of-ms JS-thread hitch, not per-render/per-event waste; Tor reconnect churn keeps it recurring, and the suggested id/created_at-only SELECT is a correct trivial fix.

---

### 23. [MEDIUM] Cold-cache negentropy sync is unbounded, and the resulting giant fetchById is truncated at 12s with the missing ids permanently blacklisted

**Where:** `client/src/nostr/RelayClient.ts:369` · verifier confidence: high · area: network

With NEGENTROPY_SYNC=true the feed filter is `{kinds: FEED_KINDS}` with no limit (App.tsx:1048), so on a fresh/cold cache reconciliation computes `need` = every event id on the relay (the legacy path caps a cold sync at limit 500 via buildFeedFilter). finishNegentropy then calls fetchById(negNeed) which sends ALL ids in one REQ frame (~67 bytes/id) and arms a fixed 12-second cleanup (line 263) that closes the sub and removes it from knownSubIds — over Tor a large backlog cannot arrive in 12s, so remaining EVENT frames are dropped by handleMessage's knownSubIds check. Worse, line 254 adds every id to fetchedIds up front, so the truncated ids are never re-requested for the session: every subsequent reconnect's reconciliation recomputes them as 'need' (wasted rounds) and fetchById skips them.

**Evidence:** `if (this.negNeed.length > 0) { this.fetchById(this.negNeed); }` with fetchById doing `for (const id of want) this.fetchedIds.add(id); ... setTimeout(cleanup, 12_000); this.socket.send(reqMessage(subId, [{ids: want}]))`

**Suggested fix:** Chunk the need-list into bounded REQs (e.g. 100 ids each), only add an id to fetchedIds when its event actually ingests (or remove un-received ids on cleanup), and scale or drop the per-fetch timeout for delta fetches; consider bounding the cold-cache reconciliation filter with since/limit like the legacy path.

**Verifier notes:** Verified all claimed mechanics in RelayClient.ts/App.tsx/subscriptionPlan.ts: NEGENTROPY_SYNC=true, cold-cache neg filter {kinds:FEED_KINDS} has no limit (legacy path caps at limit 500 and has no 12s timer), fetchById sends one unchunked ids REQ with a 12s cleanup that drops later EVENTs via the knownSubIds check, and fetchedIds is populated up front and never pruned, so truncated ids are blacklisted for the whole app session (reconnects/resyncs recompute them as need but skip fetching). Downgraded to medium because it only fires on a cold cache (first join / rejoin per community) and a typical few-hundred-event backlog usually completes within 12s even over Tor; at low-thousands of events on a slow circuit it silently loses feed content until app restart, so it is real and worth fixing (chunk + un-blacklist on cleanup).

---

### 24. [MEDIUM] Background sync pays a full Tor bootstrap every WorkManager cycle but never subscribes to DMs

**Where:** `client/src/background/syncTask.ts:131` · verifier confidence: high · area: network

runBackgroundSync boots the entire Tor daemon (bridge fetch, consensus, up to the 85s wall — the most expensive network+battery operation in the app) roughly every 15 minutes, but builds its subscription plan with `getMyPubkey: () => undefined`, so createFeedAndDmPlan emits no DM, self-lists, space-keys, or org-config subscriptions. The file's own header says it 'subscribes with the incremental since + hybrid DM plan', but the DM branch is unreachable: the task pays the full connection cost and syncs only public feed kinds, leaving the data background sync exists for (new DMs for notifications) unfetched.

**Evidence:** `relayRef.current = new RelayClient(socket, store, { plan: createFeedAndDmPlan({store, getMyPubkey: () => undefined}), });` — subscriptionPlan.ts only adds the 'dm' sub when getMyPubkey() returns a value

**Suggested fix:** Load the identity pubkey from secure storage (it is available — CommunityStore is already opened) and pass a real getMyPubkey, or if DM sync is deliberately excluded, lengthen the WorkManager period since feed-only warming rarely justifies a full Tor bootstrap.

**Verifier notes:** Verified: syncTask.ts:131 passes getMyPubkey: () => undefined, making the dm/self-lists/space-keys subs (and org-config, since getOrganizerPubkey is absent) unreachable in subscriptionPlan.ts, directly contradicting the file's own header ("hybrid DM plan"); App.tsx deliberately stops Tor after backgrounding so each 15-min WorkManager cycle really does pay a full Tor bootstrap for feed-only sync. The fix is feasible — the headless task already opens the same secure storage the foreground uses to get the pubkey (App.tsx:1041), so no mitigation or environmental constraint refutes the claim.

---

### 25. [MEDIUM] "SAVED · TAP TO EMBED" picker sheet copy-pasted across 6 surfaces (plus 4 copies of its load/refresh state machine)

**Where:** `client/src/channels/components/ChannelView.tsx:467` · verifier confidence: high · area: duplication

The saved-embeds picker (Modal + backdrop + SAVED header + empty-state text + row mapper doing decodeNameHeader().text.replace(/\s+/g,' ') + Done button) is re-implemented near-verbatim in six files: ChannelView.tsx:467-504, ChannelPostView.tsx:222-254, GroupView.tsx:952-989, dm/components/ConversationView.tsx:351-383, plus variants in ChannelEditorModal.tsx:164 and ComposerScreen.tsx:589. The companion state pattern `useEffect(() => { void ensureSavedEmbedsLoaded().then(() => setVer(v => v+1)); }, [])` + `useMemo(() => listSavedEmbeds().slice(), ...)` is also copied 4x (ChannelPostView:181-182, ChannelView:186-187, GroupView:501-502, ConversationView:117-118). The copies have already diverged: ChannelView/GroupView rows have a remove-✕ affordance, ChannelPostView/ConversationView rows don't, and each carries its own duplicated StyleSheet block (savedHeaderLabel/savedRow/savedRowSnippet re-declared in 4+ files). The adjacent "WHO REACTED" sheet is likewise duplicated between GroupView.tsx:926-950 and ConversationView.tsx:396-425.

**Evidence:** ChannelView.tsx:473 `<Text style={s.savedHeaderLabel}>SAVED · TAP TO EMBED</Text>` — byte-identical header/empty-state/snippet-row code at ChannelPostView.tsx:228, GroupView.tsx:958, ConversationView.tsx:357; `ensureSavedEmbedsLoaded().then(() => setSavedVer(v => v + 1))` repeated at ChannelPostView.tsx:181, ChannelView.tsx:186, GroupView.tsx:501, ConversationView.tsx:117

**Suggested fix:** Extract one `<SavedEmbedSheet visible onPick onRemove?>` component (and a `useSavedEmbeds()` hook wrapping ensureSavedEmbedsLoaded/listSavedEmbeds) next to channels/savedEmbeds.ts; all six surfaces render it with a callback. Kills ~200 duplicated lines and re-converges the remove-✕ behavior.

**Verifier notes:** Verified by reading ChannelView.tsx:467-504, GroupView.tsx:952-989, ConversationView.tsx:351-383 and grepping: the "SAVED · TAP TO EMBED" Modal/header/empty-state/row-mapper is near-verbatim in 4 files plus 2 variants (ChannelEditorModal:164, ComposerScreen:589), and the ensureSavedEmbedsLoaded().then(setVer) load pattern is copied exactly 4x. The claimed divergence is real: ChannelView/GroupView rows have a remove-✕ Pressable, ConversationView (and ChannelPostView) rows do not — a user-visible inconsistency, matching this repo's known parallel-worktree divergence pattern. Not a runtime-perf issue, but as a duplication finding it is accurate and material for maintenance; medium severity is correct.

---

### 26. [MEDIUM] Relay-generated 39000-39005 group state stored via raw SaveEvent — stale versions accumulate in badger forever

**Where:** `relay/internal/relayapp/relay.go:110` · verifier confidence: high · area: relay-go

GroupGuard.emitState persists the relay-signed replaceable/addressable state events through the saveEvent closure, which is wired to db.SaveEvent (lines 110 and 140). I verified in eventstore@v0.17.5/badger/save.go that SaveEvent is a raw insert with no replaceable-event handling — old versions of the same (kind, author, d) are only deleted by ReplaceEvent (replace.go) or khatru's AddEvent path, both bypassed here. So every accepted management event permanently appends 5 + len(interactions) new state events (each with a fresh created_at, hence a new id), and none of the superseded ones are ever removed. Over months of joins/leaves/toggles this is unbounded event + index growth in badger, and every REQ for group state scans a progressively larger candidate set.

**Evidence:** relayapp/relay.go:110 `saveEvent = db.SaveEvent` (badger path; same at line 140 for slicestore), consumed by policy/groups.go:134 `gg.saveEvent(&e)`; badger SaveEvent only dedups by exact event id and then `return b.save(txn, evt)` — no old-version deletion

**Suggested fix:** Wire saveEvent to db.ReplaceEvent for these addressable kinds (badger backend implements it), so each 39000-39005 emission deletes its predecessor; kinds 39000-39005 are all addressable so ReplaceEvent's d-tag filter applies directly.

**Verifier notes:** Verified the full chain: relay.go:110/140 wires raw db.SaveEvent into GroupGuard (relay.go:193), emitState stamps fresh created_at per emission (new ids), and eventstore@v0.17.5 badger SaveEvent is a dedup-by-id raw insert with ReplaceEvent never used anywhere in the relay; the Badger value-log GC only reclaims deleted data so nothing removes superseded state. Growth is real and unbounded (each management event appends 5+interactions events, members list re-emitted in full each time), but at one-community scale it accumulates MBs over months rather than hot-path waste, so severity is medium not high.

---

### 27. [MEDIUM] Membership credential double-spend race still present: IsSpent check and Bind are not atomic

**Where:** `relay/internal/policy/membership.go:185` · verifier confidence: high · area: relay-go

handleBinding calls m.store.IsSpent(id) and then m.store.Bind(id, event.PubKey) as two separate lock acquisitions, and MemStore.Bind unconditionally marks spent/bound without re-checking. khatru handles each websocket message in its own goroutine (handlers.go:152 `go func(message string)`), so two concurrent kind-9011 bindings carrying the same token (different pubkeys → different event ids, so no dedup) can both pass IsSpent and both Bind — one credential mints two accounts. This is the exact race the previous audit flagged; the current code has not fixed it (the Store interface comment claims Bind is atomic, but the check-then-act spans two calls).

**Evidence:** if m.store.IsSpent(id) { return true, ... } ... if err := m.store.Bind(id, event.PubKey); (policy/membership.go:185-188); MemStore.Bind just sets s.spent[tokenID]=true with no spent-check (membership/store.go:101-107)

**Suggested fix:** Make Bind reject already-spent tokens under its own write lock (e.g. return a sentinel ErrSpent when s.spent[tokenID] is already true) and have handleBinding treat that as 'credential already used'; the separate IsSpent pre-check can stay as a fast path.

**Verifier notes:** Verified: policy/membership.go:185-188 does IsSpent then Bind as two lock acquisitions, MemStore.Bind (store.go:101-107) never re-checks spent, and khatru v0.19.1 handlers.go:152 runs each ws message in its own goroutine, so concurrent same-token/different-pubkey 9011 events (distinct event IDs, no dedup) can both bind. No mitigations exist anywhere (only call sites are these two lines). Deliberately exploitable by a credential holder to mint multiple accounts (defeats ban-by-npub), but requires an already-issued credential, so medium; fix is a spent re-check inside Bind's write lock.

---

### 28. [MEDIUM] Non-atomic persistence writes: crash mid-write corrupts membership.json / groups.json and bricks relay startup

**Where:** `relay/internal/membership/store.go:130` · verifier confidence: high · area: relay-go

Both MemStore.save and groups.Store.save persist with a direct os.WriteFile to the live path — no temp-file + rename, no fsync. A crash or power loss mid-write leaves a truncated JSON file; on restart LoadMemStore/LoadStore return the unmarshal error, relayapp.New fails, and main.go log.Fatal's — the relay refuses to start until an operator hand-repairs the file, and if the file is wiped instead, all bound members are locked out and all spent tokens become replayable. This is the non-atomic-write issue the previous audit flagged, unchanged. As a bonus inefficiency, save() serializes every bound pubkey twice (the legacy Bound slice AND the BoundAt map, lines 117-122), doubling the file size.

**Evidence:** return os.WriteFile(s.path, data, 0o600) (membership/store.go:130); identical pattern at groups/groups.go:159 `return os.WriteFile(s.path, data, 0o600)`

**Suggested fix:** Write to path+".tmp", fsync, then os.Rename over the target (atomic on POSIX; the deploy target is Linux). Drop the redundant Bound slice for pubkeys already present in BoundAt.

**Verifier notes:** Verified: membership/store.go:130 and groups/groups.go:159 both do a direct os.WriteFile to the live path with no temp+rename/fsync, and a resulting unmarshal error propagates from relayapp.New (relay.go:151-154, 181-184) to main.go:49 log.Fatalf, so a truncated file does brick startup; no mitigation exists in these stores (cmd/organizer/main.go:68-73 already uses the tmp+Rename pattern, proving the fix is idiomatic here). The bonus double-serialization claim is also accurate (every bound pubkey written to both Bound and BoundAt, store.go:117-122) but immaterial at hundreds of members. Write frequency is low (per-enrollment / per-group-mutation) so the crash window is small, but the consequence (relay refuses to start; wiped file = locked-out members + replayable tokens) justifies medium.

---

### 29. [MEDIUM] Mailbox replays every stored enrollment request on each reconnect — full decrypt + PoW-mined error response per stale event

**Where:** `issuer/mailbox.mjs:131` · verifier confidence: high · area: organizer-issuer

The mailbox REQ subscription has no `since` filter and handleRequest keeps no processed-event-id set, so every reconnect (relay restart, any Tor blip — retried every 5s) makes the relay replay ALL stored kind-9020 events in the 48h NIP-40 window. Each replayed request is NIP-44-decrypted, hits signToken (invite already used → throw), and then the error path calls sendResponse, which NIP-44-encrypts, PoW-mines (synchronous busy loop, ~2^12 hashes each), signs, and re-publishes a duplicate kind-9023 error event to the relay. With M enrollment attempts in the window, every reconnect costs M decrypts + M PoW mines (blocking the shared event loop that also serves the dashboard) and spams M redundant events at the relay.

**Evidence:** ws.send(JSON.stringify(['REQ', subId, {kinds: [KIND_ENROLL_REQUEST], '#p': [o.organizerPub]}])); ... on 'message': if (msg[0]==='EVENT' ...) void handleRequest(ws, msg[2]) — and in handleRequest's catch: `if (replyPubkey) sendResponse(ws, replyPubkey, {error: ...})` where sendResponse runs `finalizeEvent(mine(unsigned, o.enrollPoW), o.organizerSk)`

**Suggested fix:** Keep a persisted (or at least in-memory) Set of handled event ids and skip duplicates before decrypting; additionally pass `since: lastSeenCreatedAt` on the REQ after the first session, and never mine a PoW response for a request that failed with 'invite already used'.

**Verifier notes:** Verified in issuer/mailbox.mjs:131/84-98: no since/limit on the REQ, no processed-id set, and every replayed already-used request hits signToken's throw (organizer-server.mjs:406) then PoW-mines+publishes a duplicate 9023; the relay stores 9020 as a regular kind and implements NO NIP-40 purge (membership.go:37 comment is aspirational) and no default_limit, so the replay set grows unboundedly, worse than the claimed 48h window. Downgraded to medium: enroll PoW is only 12 (~4096 hashes, tens of ms per mine), M is bounded by community-scale enrollment attempts (tens-to-hundreds), and replay fires only on actual WS reconnects — seconds of blocked event loop on an admin-only process plus M junk events per reconnect, not sustained crypto burn.

---

### 30. [MEDIUM] Log tab builds two full profiles (all posts mapped to FeedItems) per mod-log entry, on every feed snapshot

**Where:** `client/src/app/screens/GuideAndLog.tsx:209` · verifier confidence: high · area: app-shell

buildRows() calls getProfile() for the moderator AND the targeted author of every log entry, but only reads `.name` and `.gradient`. getProfile is AppRuntime.getProfile -> buildProfile (client/src/profile/profile.ts:51), which runs four store queries per call and maps EVERY post+article the pubkey ever wrote through toFeedItem(), plus counts all their comments. MainScreen recomputes `modLog` on every feed snapshot while the Log tab is open (useMemo keyed on [tab, feed], MainScreen.tsx:822), which gives `entries` a new identity, so the allRows useMemo re-runs buildRows — 2N full profile builds up to 4x/second during a relay firehose. Cost scales with (log entries x posts-per-author).

**Evidence:** GuideAndLog.tsx:209-214: `const modProfile = getProfile?.(e.moderatorPubkey); ... const authorProfile = authorPubkey ? getProfile?.(authorPubkey) : undefined;` where profile.ts:62-66 does `const allPosts = store.query({kinds: [Kind.Post, Kind.Article], authors: [pubkey]}); const posts = allPosts.filter(...).sort(...).map(ev => toFeedItem(ev));`

**Suggested fix:** Pass a lightweight `getIdentity(pubkey) => {name, gradient}` into GuideAndLog backed by the O(1) displayNames.nameFor / gradientFor lookups the runtime already has, instead of buildProfile. Alternatively memoize profiles per pubkey inside buildRows.

**Verifier notes:** Verified the full chain: GuideAndLog buildRows calls uncached AppRuntime.getProfile→buildProfile (full Post+Article bucket copy, toFeedItem map of every authored post, full Comment bucket scan) twice per log entry, and MainScreen's modLog useMemo keyed on [tab, feed] gives entries a new identity per feed snapshot, defeating the allRows memo — no cache, dedupe, or React.memo mitigates it. The wanted name/gradient are already available via O(1) displayNames/gradientFor lookups, so the fix is trivial. Downgraded to medium: real per-snapshot waste that scales with log-entries × author-posts on the single JS thread, but confined to the moderator-only Log tab while open.

---

### 31. [MEDIUM] Settings effects keyed on per-render inline callbacks: native browser enumeration re-runs and text input is clobbered up to 4x/s while the modal is open

**Where:** `client/src/app/screens/SettingsScreen.tsx:181` · verifier confidence: high · area: app-shell

Three useEffects depend on `onGetConnectionPrefs`, `onGetBlossomEndpoint`, and `onGetPreferredBrowser`/`onListBrowsers`. App.tsx creates all four as inline arrows on every render (App.tsx:1466-1471), and App re-renders on every runtime emit (up to 4 Hz during relay sync). While Settings is visible, each emit therefore re-runs all three effects: onListBrowsers() is a native PackageManager query (browserData.ts:65 -> StiqWebProxy.listInstalledBrowsers) fired repeatedly, and `setBlossomInput(onGetBlossomEndpoint?.() ?? '')` resets the Blossom URL field to the persisted value — wiping whatever the user is currently typing whenever a relay event lands.

**Evidence:** SettingsScreen.tsx:174-187: `useEffect(() => { if (!visible) return; setBlossomInput(onGetBlossomEndpoint?.() ?? ''); setBlossomSaved(false); }, [visible, onGetBlossomEndpoint]); ... useEffect(() => { ... if (onListBrowsers) { void onListBrowsers().then(setBrowsers)... } }, [visible, onGetPreferredBrowser, onListBrowsers]);` with App.tsx:1466-1471 passing `onGetBlossomEndpoint={() => runtimeRef.current?.getBlossomEndpoint() ?? ''}` etc.

**Suggested fix:** Wrap the getter/list callbacks in useCallback in App.tsx (they only touch runtimeRef, so [] deps), or key the SettingsScreen effects on `visible` alone (they intentionally seed state once per open).

**Verifier notes:** Verified end-to-end: App.tsx:1466-1471 (client/App.tsx, not src/app/) recreates the four getters inline every render, App re-renders on every runtime emit (RELAY_EMIT_THROTTLE_MS=250ms, AppRuntime.ts:3454), no memo/useCallback anywhere in the App→AppShell→MainScreen→SettingsScreen chain, listInstalledBrowsers is an uncached native PackageManager call, and the Blossom field is a controlled input so SettingsScreen.tsx:176 really wipes in-progress typing on each emit. Downgraded to medium: the clobbering is a genuine bug but confined to the Settings modal and only manifests when relay events arrive mid-edit; the repeated native enumeration is modest waste.

---

### 32. [MEDIUM] Image load decodes 5MB base64 in JS then re-encodes it right back to base64 for the data URI

**Where:** `client/src/media/image.ts:140` · verifier confidence: high · area: media-misc

On tap-to-load, the native StiqHttp module already delivers the image body as a base64 string across the bridge (torHttp.ts:157 decodes it with the slow JS codec into bytes), and fetchImage then re-encodes those exact same bytes back into base64 char-by-char to build the data URI, which is held in React state and crosses the bridge a second time for <Image>. For a MEDIA_MAX_BYTES=5MB image that is ~6.8M chars decoded (indexOf per char), sha256 over 5MB, then ~6.8M chars re-encoded via `out +=`, all on the single Hermes JS thread — hundreds of ms of freeze per image on a mid-range phone, plus ~14MB of transient string/byte garbage.

**Evidence:** return {mime: sniffed, bytes, dataUri: `data:${sniffed};base64,${bytesToBase64(bytes)}`}; — where `bytes` was itself produced by base64ToBytes(res.bodyBase64) in torFetch (torHttp.ts:157)

**Suggested fix:** Keep the native bodyBase64 string on TorHttpResponse and build the data URI from it directly (decode(encode(x)) round-trips, so re-encoding is pure waste). Better: have StiqHttp return the body sha256 and the first ~4KB separately so sniffing/animation/hash-pin checks never materialize the full bytes in JS at all.

**Verifier notes:** Verified: torHttp.ts:157 decodes bodyBase64 with the per-char indexOf JS codec, and image.ts:140 re-encodes the identical bytes char-by-char (`out +=`) for the data URI — pure waste since the native base64 string is dropped from TorHttpResponse; no cache exists (re-tapping a collapsed image redoes fetch+decode+sha256+encode). Downgraded to medium: it runs only on explicit tap-to-load, is amortized against a multi-second Tor fetch and a necessary pure-JS sha256, and app-uploaded images are native-resized to ~hundreds of KB, so the 5MB/hundreds-of-ms freeze is the worst case (external URLs), not the norm.

---

### 33. [MEDIUM] Hand-rolled base64 codec is O(64) per char (indexOf scan) and builds output with per-char string appends — runs on every Tor fetch

**Where:** `client/src/util/base64.ts:28` · verifier confidence: high · area: media-misc

base64ToBytes decodes with `for (const ch of clean)` (an iterator allocation per char) plus `ALPHABET.indexOf(ch)` (a linear scan of a 64-char string per input char), and bytesToBase64 encodes with four `out +=` single-char appends per 3 input bytes. This codec sits on the hot path of every torFetch response — images and reader-mode pages up to 5MB (≈6.8M base64 chars ≈ 400M+ char comparisons per page on the interpreter-only Hermes engine) — and on the upload and voice paths.

**Evidence:** for (const ch of clean) { const idx = ALPHABET.indexOf(ch); ... } (base64ToBytes) and out += ALPHABET.charAt((triplet >> 18) & 63); ×4 per triplet (bytesToBase64)

**Suggested fix:** Use a precomputed 256-entry Uint8Array reverse-lookup table and an indexed for-loop for decode; for encode, accumulate char codes in a chunk array and join via String.fromCharCode.apply in ~8K batches (or emit 3-byte→4-char lookup strings). ~10-50x faster with no behavior change.

**Verifier notes:** Verified: base64.ts decode is per-char indexOf + iterator and encode is per-char string append, sitting on torFetch (torHttp.ts:157, 5MB cap) with image.ts:140 additionally RE-encoding fetched bytes for the data URI — no cache or native atob/btoa mitigation despite Hermes providing them (noted in groupCrypto.ts:75). Downgraded high→medium: images are tap-to-load and reader pages user-initiated, so this runs per explicit fetch (not per-render/per-event), but each run synchronously blocks the single Hermes JS thread for likely hundreds of ms to seconds on ~1MB payloads. The "voice path" part of the claim is unsupported (no voice usage of this util found).

---

### 34. [MEDIUM] utf8Decode appends one char at a time for reader-mode pages up to 5MB, freezing the JS thread on every link open

**Where:** `client/src/util/utf8.ts:14` · verifier confidence: high · area: media-misc

Reader-mode (the automatic fallback in SafeWebView and the only iOS mode) runs torFetchText → utf8Decode over the full HTML body (default cap 5MB). The decoder does `out += String.fromCharCode(b0)` once per character — millions of tiny string concatenations on Hermes — before node-html-parser then parses the whole document. Combined with the base64 decode of the same body, opening a large article blocks the single JS thread for seconds; every touch/scroll in the app stalls during that window.

**Evidence:** while (i < n) { const b0 = bytes[i++]!; if (b0 < 0x80) { out += String.fromCharCode(b0); } ... } — called from torFetchText (torHttp.ts:173) via readPage for every reader-mode open

**Suggested fix:** Decode into a code-unit array and flush with String.fromCharCode.apply(null, chunk) in ~8K-unit batches (the standard Hermes-safe pattern), or expose a native decode. Also consider a smaller maxBytes for reader fetches than the 5MB media cap — extractReadable keeps at most 300 paragraphs anyway.

**Verifier notes:** Verified: utf8Decode (utf8.ts:14) concatenates one char at a time and torFetchText→readPage decodes the full body (5MB cap, no reader-specific limit) before node-html-parser parses it; base64ToBytes in the same path adds a per-char ALPHABET.indexOf scan. However, on Android (the only shipped platform) reader mode is only the fallback when the Tor HTTP proxy fails — full-page WebView is primary (SafeWebView.tsx:91-98) — so "every link open" is overstated; downgraded from high to medium: a real multi-hundred-ms-to-seconds one-shot Hermes stall, but on an occasional fallback path, not a hot path.

---

### 35. [MEDIUM] Fetched images have no cache — toggling or list recycling throws away hash-verified bytes and refetches multi-MB payloads over Tor

**Where:** `client/src/feed/components/ImagePlaceholderCard.tsx:62` · verifier confidence: high · area: media-misc

The loaded image lives only in component-local state: tapping the loaded image resets to {phase:'idle'} and discards the data URI, and FlatList unmount/remount during scrolling does the same. The next 'Load' tap runs the whole pipeline again — a fresh Tor circuit (torFetch generates a new random circuitTag per call), full download up to 5MB, base64 decode, sha256 verify, base64 re-encode. There is no in-memory cache anywhere between ImagePlaceholderCard and torFetch, so viewing the same image twice costs two full Tor downloads on a transport where each fetch takes many seconds.

**Evidence:** <Pressable onPress={() => setState({phase: 'idle'})} ...> around the loaded <Image>, and load() → service.fetchImage(meta) with no caching layer (mediaService.ts:92 → image.ts fetchImage → torFetch)

**Suggested fix:** Add a small in-memory LRU in mediaService keyed by meta.sha256 (or URL) holding the final dataUri (e.g. 5-10 entries / ~15MB cap), consulted before torFetch. Bytes are already integrity-pinned by sha256, so caching is safe and privacy-neutral (nothing touches disk).

**Verifier notes:** Verified: dataUri lives only in useState (reset to idle on tap at ImagePlaceholderCard.tsx:62, lost on FlatList unmount), mediaService.fetchImage is a cacheless passthrough to image.ts fetchImage → torFetch, and torHttp.ts:122 mints a random circuitTag per call so every re-load pays a fresh isolated Tor circuit + full download + JS sha256. No mitigation exists (RN image cache is bypassed by data: URIs); medium is right since fetches are explicit-tap-gated rather than per-render, but re-viewing a scrolled-past image is a common, multi-second Tor-cost path.

---

### 36. [MEDIUM] Upload path decodes the native-processed image from base64 only to re-encode the same bytes for the request body

**Where:** `client/src/media/upload.ts:76` · verifier confidence: high · area: media-misc

StiqImage.process returns the sanitized image as base64; mediaService.processImage immediately decodes it to bytes (mediaService.ts:81 base64ToBytes(r.base64)), and uploadToBlossom then re-encodes those bytes back to base64 (bytesToBase64(img.bytes)) to hand to torFetch, which sends bodyBase64 to native. sha256 and dimensions already come from native, and the only uses of the byte array are the redundant re-encode and img.bytes.length — so a full decode+encode of a few-hundred-KB JPEG with the slow char-at-a-time codec (base64.ts) runs on the JS thread for nothing, right when the user taps Post.

**Evidence:** bodyBase64: bytesToBase64(img.bytes) in uploadToBlossom, where img.bytes = base64ToBytes(r.base64) from the native module's own base64 output (mediaService.ts:81)

**Suggested fix:** Carry the native base64 string through ProcessedImage (e.g. add `base64: r.base64`) and pass it straight to torFetch's bodyBase64; compute size with base64ByteLength (feed/voice.ts already has it) instead of materializing bytes.

**Verifier notes:** Verified the exact roundtrip: mediaService.ts:81 decodes the native base64 (base64ToBytes) and upload.ts:76 re-encodes the same bytes (bytesToBase64) for torFetch's bodyBase64; the only other use is img.bytes.length at upload.ts:106, while native already returns an unused r.size, and sha256/blurhash never touch the full bytes. The util/base64.ts codec is char-at-a-time with ALPHABET.indexOf per char (no TextEncoder/Buffer fast path), so a few-hundred-KB image costs a perceptible single-JS-thread stall on Hermes right at Post tap, with no cache or other mitigation. Runs once per image upload (not per render/event), so medium — not high — is the right severity; the suggested fix (pass r.base64 through, use r.size) is correct and eliminates the byte array entirely.

---

### 37. [MEDIUM] BlurhashView renders every image placeholder as a grid of 73 native Views

**Where:** `client/src/ui/BlurhashView.tsx:37` · verifier confidence: medium · area: media-misc

Each placeholder decodes the blurhash to an 8×8 grid and mounts 64 cell Views + 8 row Views + 1 container — 73 native views per image card, each participating in flex layout. A feed screen with a handful of image posts pays several hundred extra native views just for previews, inflating mount/layout time on the UI thread and slowing FlatList recycling on mid-range devices. The comment cites a no-SVG stance, but react-native-svg is already a dependency (the gradient system was migrated to it), so the constraint no longer holds.

**Evidence:** {rows.map((row, ri) => (<View key={ri} style={styles.row}>{row.map((color, ci) => (<View key={ci} style={[styles.cell, {backgroundColor: color}]} />))}</View>))} with resolution = 8

**Suggested fix:** Render the decoded grid as a single <Svg> with 64 <Rect>s (one native view instead of 73), or drop the default resolution to 4×4 (16 cells is visually indistinguishable at card sizes given the hash only carries 4×3 components).

**Verifier notes:** Verified: BlurhashView.tsx defaults resolution=8 and mounts 73 Views (64 colored cells cannot be view-flattened); ImagePlaceholderCard keeps the grid mounted persistently as every feed image card's default state on the FlatList path, old RN architecture. useMemo/React.memo mitigate re-renders but not native view count or mount/layout cost during scroll recycling; react-native-svg is confirmed already a dependency so the stated constraint is stale. Material but bounded (only posts with imeta blurhashes, no per-frame recurrence) — low end of medium; confidence medium because impact is reasoned, not profiled.

---

### 38. [MEDIUM] Keystore module re-initializes AndroidKeyStore and runs Binder-IPC crypto + disk I/O synchronously on the shared NativeModules thread for every getItem/setItem

**Where:** `client/android/app/src/main/java/com/stiq/client/StiqKeystoreModule.kt:42` · verifier confidence: high · area: gap:Android native bridge modules (Kotlin) — the JS/native boundary itself

Every setItem/getItem call executes getOrCreateKey(), which does KeyStore.getInstance + load(null) + containsAlias + getEntry — each a Binder IPC round-trip to the keystore daemon (getEntry alone is typically 10-50ms) — then Cipher.getInstance + init/doFinal (more keystore-daemon IPC for the hardware key) plus a synchronous file read/write and an mkdirs() stat, all directly in the @ReactMethod body. With newArchEnabled=false, all @ReactMethods of all modules run serially on the single mqt_native_modules thread, so every keystore op stalls every other bridge call (StiqSocket.send frames, StiqTor status, StiqAudio). This is the hottest bridge path: identity.sign has 42 call sites in client/src/app/AppRuntime.ts (every post, comment, reaction, group op, bookmark), each sign() does a keystore getItem, a post does ~5 keystore writes, and app boot / community switch does a burst of reads (key ring slots, credentials, relay URL, SQLite cache key).

**Evidence:** getOrCreateKey(): `val ks = KeyStore.getInstance(ANDROID_KEYSTORE).also { it.load(null) }` then `ks.getEntry(KEYSTORE_ALIAS, null)` — called at the top of setItem (line 63) and getItem (line 88), whose bodies run inline in the @ReactMethod with no executor.

**Suggested fix:** Cache the SecretKey in a @Volatile field after the first getOrCreateKey() (the Keystore key object is stable for the process lifetime), and dispatch the cipher + file I/O to a background executor (like StiqHttp/StiqImage already do), resolving the promise from the worker thread.

**Verifier notes:** Verified in StiqKeystoreModule.kt: getOrCreateKey() (getInstance+load+containsAlias+getEntry, all Binder IPC) runs uncached inline in every setItem/getItem @ReactMethod with no executor, while sibling modules (StiqHttp/StiqImage/StiqPow) do offload to Thread{}; JS side has no cache either (keystore.ts scrubs the key after every sign, and AppRuntime.ts really has 42 sign call sites, each one native getItem). Downgraded high→medium: calls are user-action-paced (post/reaction/vote) plus boot/community-switch bursts, ~10-50ms each — real serialized bridge-thread stalls but not per-render/per-event, and Tor latency dominates perceived responsiveness; also note SecretKey caching only removes getEntry, since Cipher.init/doFinal with a Keystore key does IPC regardless, so the executor move is the material part of the fix.

---

### 39. [MEDIUM] StiqHttp returns entire response bodies (up to 5 MB) as one base64 string across the bridge instead of a file path

**Where:** `client/android/app/src/main/java/com/stiq/client/StiqHttpModule.kt:121` · verifier confidence: high · area: gap:Android native bridge modules (Kotlin) — the JS/native boundary itself

The full body is buffered through 3-4 native copies (ByteArrayOutputStream growth, toByteArray at line 273, Base64.encodeToString, WritableMap put), then a 5 MB image becomes a ~6.7 MB base64 Java string, crosses JNI, and materializes as a ~13 MB UTF-16 Hermes string. JS (client/src/media/torHttp.ts:157) then base64-decodes it char-by-char on the single JS thread and client/src/media/image.ts:140 re-encodes the same bytes back to base64 for a data: URI — multiple seconds of JS-thread freeze per tap-to-load image on a mid-range phone, plus ~25 MB of transient allocations. This is the sanctioned path for every inbound image (ImagePlaceholderCard) and reader-mode page.

**Evidence:** `putString("bodyBase64", Base64.encodeToString(body, Base64.NO_WRAP))` in request(); JS side: `const bytes = res.bodyBase64 ? base64ToBytes(res.bodyBase64) : ...` then `dataUri: `data:${sniffed};base64,${bytesToBase64(bytes)}`` in image.ts.

**Suggested fix:** Stream the body to a file in cacheDir and return {path, size, sha256} (compute the digest while streaming, plus the first ~64 bytes base64 for JS magic-byte sniffing); render with <Image source={{uri:'file://…'}}> and do the imeta hash-pin check against the native sha256. This removes both bridge crossings and the Hermes base64 decode/re-encode entirely.

**Verifier notes:** Verified the full path: StiqHttpModule.kt:121 does return the whole capped-5MB body as one base64 string, torHttp.ts:157 decodes it in Hermes via base64ToBytes whose per-char ALPHABET.indexOf (util/base64.ts:28, no lookup table) makes it even slower than claimed, and image.ts:140 re-encodes the bytes to a data: URI that crosses the bridge again; no cache exists anywhere in src/media and ImagePlaceholderCard refetches on every re-tap. Downgraded to medium: it only runs on explicit tap-to-load (blurhash is the default), so it is a 1-3s user-initiated JS-thread freeze per image rather than per-render/per-event systemic waste, and the "13 MB UTF-16 Hermes string" is overstated (Hermes stores ASCII at 1 byte/char).

---

### 40. [MEDIUM] Remote WebSocket close leaks the NativeEventEmitter listener, so every relay frame is re-processed once per past reconnect

**Where:** `client/src/nostr/torSocket.ts:75` · verifier confidence: high · area: gap:Android native bridge modules (Kotlin) — the JS/native boundary itself

createTorRelaySocket removes its 'StiqSocket' listener on the 'error' event and in close(), but the 'close' event case only flips isOpen and fires onCloseCb — sub.remove() is never called. App.tsx's onRelayDown then schedules startRelay(), which creates a new socket with a new listener on the same global native event channel. Every stale listener still holds the old RelayClient's onMessage callback, so after N remote closes (routine over flaky Tor mobile circuits — the design expects repeated drops), every incoming frame is JSON.parsed and dispatched N+1 times on the single JS thread, including ~270 KB inline-voice events.

**Evidence:** case 'close': `isOpen = false; onCloseCb?.(); break;` — no sub.remove(), unlike case 'error' which does `sub.remove()`; App.tsx:1030 wires socket.onClose(onRelayDown) → setTimeout(startRelay, 3000) → a fresh createTorRelaySocket + addListener.

**Suggested fix:** Call sub.remove() in the 'close' case too (the socket object is dead either way), or remove the listener inside onRelayDown via socket.close().

**Verifier notes:** Verified: torSocket.ts 'close' case lacks sub.remove() while 'error' and close() have it, and App.tsx's onRelayDown (wired at line 1030) reconnects via setTimeout(startRelay,3000) without closing the old socket. StiqSocketModule.kt makes it worse than claimed: readLoop emits 'close' for ALL mid-session drops (EOF, exceptions, close frame) — 'error' fires only on connect failures — so the routine flaky-Tor drop is exactly the leaking path, and each leaked listener re-parses every frame (plus flushes its stale sendQueue on the next 'open') on the single Hermes thread.

---

### 41. [MEDIUM] StiqSocket.send performs blocking socket writes and full-payload masking on the shared NativeModules thread

**Where:** `client/android/app/src/main/java/com/stiq/client/StiqSocketModule.kt:90` · verifier confidence: medium · area: gap:Android native bridge modules (Kotlin) — the JS/native boundary itself

send() runs writeFrame inline in the @ReactMethod: it allocates a full masked copy of the payload, then does o.write + o.flush while holding writeLock. The write targets the local Tor SOCKS socket, which applies backpressure when the onion circuit is slow — once the kernel send buffer fills (easy with queued posts, NIP-77 frames, and ~270 KB inline-voice events over a throttled circuit), the write blocks the single mqt_native_modules thread, freezing every other native module call app-wide (keystore reads, StiqTor calls, StiqAudio) until Tor drains. It also contends with readLoop's ping→pong writes on the same lock.

**Evidence:** `@ReactMethod fun send(message: String, promise: Promise) { ... writeFrame(o, 0x1, message.toByteArray(Charsets.UTF_8)) ... }` with writeFrame doing `o.write(header.toByteArray()); o.write(masked); o.flush()` under synchronized(writeLock).

**Suggested fix:** Give each connection a dedicated writer thread with a bounded queue; send() enqueues and resolves, the writer masks and writes. Masking can also be done in place on the owned byte array instead of allocating a second full-size buffer.

**Verifier notes:** Verified: send() runs writeFrame inline on the shared NativeModules thread (connect() spawns a thread; send() does not), doing blocking write+flush to the Tor SOCKS loopback socket under writeLock, with no writer thread or queue at either the Kotlin or JS (torSocket.ts) layer. For typical few-KB frames the loopback write is instant, so this only bites when Tor's ~250KB stream window + kernel buffers fill — realistic with ~270KB inline-voice events or queued-post flushes over a stalled circuit, at which point all native module calls app-wide freeze and readLoop's pong is also blocked on the shared writeLock. Real but conditional, so medium (not high) severity; confidence medium because materiality hinges on how often large writes coincide with stalled circuits.

---

### 42. [LOW] moderatorReportsByPost bech32-decodes the entire moderator roster once per report — O(reports x roster) nip19 decodes per feed rebuild

**Where:** `client/src/moderation/filter.ts:60` · verifier confidence: high · area: feed-hot-path

Inside the loop over every kind-1984 report, isModerator(report.pubkey, npubs) is called, and isModerator (moderators.ts:32-37) rebuilds moderatorPubkeySet — a bech32 decode (checksum over ~63 chars) of every roster npub — from scratch on each call. With R reports and M moderators that is R x M redundant decodes per buildModeratedFeed run, which executes on every feed rebuild (each 250ms tick that carries a feed event) and again per moderatorHides call for thread views. Compounding this, currentModerators (organizerConfig.ts:83) npubEncodes each roster hex pubkey per snapshot only for every consumer to immediately decode npub back to hex — a pointless hex→bech32→hex round trip.

**Evidence:** filter.ts:59-60 `for (const report of reports) { if (report.kind !== Kind.Report || !isModerator(report.pubkey, npubs)) { continue; }` with moderators.ts:36 `return moderatorPubkeySet(npubs).has(pubkeyHex);` rebuilding the decoded set per call

**Suggested fix:** Hoist `const mods = moderatorPubkeySet(npubs)` out of the loop (as moderationOverlay already does) and test `mods.has(report.pubkey)`. Longer term, keep the roster in hex end-to-end (moderatorNpubs is only consumed via decode-back) and memoize the decoded set on the roster's joined string.

**Verifier notes:** Verified: filter.ts:60 calls isModerator per kind-1984 report and moderators.ts:36 rebuilds the bech32-decoded Set on each call, while every sibling (filter.ts:104, queue.ts, modlog.ts, bans.ts, autoModeration.ts) correctly hoists moderatorPubkeySet once; the hex→npub→hex round trip in currentModerators is also real. Downgraded to low severity: AppRuntime._cachedBuildFeed memoizes buildFeed on a store-version key so this runs only on feed-changing ticks (plus uncached per thread-view via moderatedThread), and at this app's scale (tens-to-low-hundreds of reports × 2-10 moderators) the waste is low-single-digit ms of µs-scale decodes plus Set-allocation GC churn per rebuild — a worthwhile one-line hoist, not a major hotspot.

---

### 43. [LOW] BroadcastCard's React.memo is defeated by inline closure/element props; channel/group composer keystrokes re-render every visible card

**Where:** `client/src/channels/components/ChannelView.tsx:379` · verifier confidence: medium · area: react-renders

ChannelView's renderItem creates ~15 fresh closures per card per render (onReact, onPostComment, onRetry, onEdit, onTogglePin, onSaveToEmbed, ...) plus a fresh authorTrailing element, so BroadcastCard's default shallow React.memo never matches. The composer's `draft` state lives at ChannelView root (line 161), so every keystroke re-renders the list and every visible card re-runs decodeNameHeader + full RichText markdown parsing. GroupView has the same pattern but worse: its MessageItem row (GroupView.tsx:201) is not memoized at all, and its renderItem (GroupView.tsx:766-822) builds fresh closures + a fresh QuotedReply element per row per render, so group-chat typing re-renders the whole visible window per keystroke.

**Evidence:** renderItem={({item}) => { ... <BroadcastCard ... onReact={onReactToMessage ? emoji => onReactToMessage(item.id, item.pubkey, emoji) : undefined} onPostComment={onPostChannelComment ? c => onPostChannelComment(item.id, item.pubkey, item.kind, c) : undefined} authorTrailing={... <Text style={s.adminBadge}>ADMIN</Text> ...} ... /> }} (ChannelView.tsx:379-419); the file even declares `EMPTY_TALLIES` "so React.memo'd rows don't churn" (line 53) while the closures churn anyway.

**Suggested fix:** Extract a memoized row component that takes the Event plus stable handlers (handlers taking (id, pubkey) instead of pre-bound closures), or give BroadcastCard a custom comparator like PostCard's that ignores function props and compares event/reactions/commentCount/isPinned.

**Verifier notes:** The headline claim is wrong: BroadcastCard's React.memo has a custom comparator (BroadcastCard.tsx:238-267) that ignores all function props and authorTrailing — the exact suggested fix already exists — so ChannelView composer keystrokes do not re-run decodeNameHeader/RichText per card. Only the GroupView group-chat path survives verification: MessageItem (GroupView.tsx:201) is unmemoized and ChatBubble→RichText re-parses markdown for every mounted bubble per keystroke (default FlatList windowing, single Hermes thread); the authored/broadcast mode is mitigated because it delegates to the memoized BroadcastCard. Downgraded to low: the real residual is per-keystroke re-render of short chat bubbles in group chats only, roughly half the claimed scope.

---

### 44. [LOW] ComposerScreen's savedPosts prop computed inline on every MainScreen render — even while the composer is closed

**Where:** `client/src/app/screens/MainScreen.tsx:1248` · verifier confidence: high · area: react-renders

The always-mounted ComposerScreen receives savedPosts built inline in JSX: for each bookmarked id it does feed.items.find (O(feed size)) and then maps to fresh objects with two regex-replace + slice passes. This is O(bookmarks × feed items) plus GC garbage on every single MainScreen render — every relay snapshot, every search keystroke, every readVersion bump — despite the composer being closed almost all the time (its Modal renders null when invisible, but this prop computation happens in the parent regardless).

**Evidence:** savedPosts={bookmarkedPostIds.map(id => feed.items.find(f => f.id === id)).filter((f): f is FeedItem => !!f).map(f => ({id: f.id, title: f.title || f.content.replace(/\s+/g, ' ').trim().slice(0, 80) || 'post', snippet: (f.summary || f.content).replace(/\s+/g, ' ').trim().slice(0, 100), ...}))} (lines 1248-1257).

**Suggested fix:** Wrap in useMemo keyed on [bookmarkedPostIds, feed] and gate on composerOpen (return [] when closed); build an id→item Map once instead of a find per bookmark.

**Verifier notes:** Verified MainScreen.tsx:1248-1257: savedPosts is built inline (O(bookmarks × feed.items) find + fresh objects with two regex passes) on every MainScreen render, including per search keystroke (searchQuery is local state at line 475), with no useMemo, no React.memo on ComposerScreen, and no composerOpen gate — the always-mounted ComposerScreen receives it while closed. However the outer loop is bookmark count (typically 0-tens), so worst-case cost is ~1ms-class per render, not medium: real, unmitigated, but downgraded to low severity.

---

### 45. [LOW] NewMessageScreen contact list rebuilt inline per render: bech32 encode + profile store scan per contact, group-member store scan per group

**Where:** `client/src/app/screens/MainScreen.tsx:1848` · verifier confidence: high · area: react-renders

The contacts prop is an inline IIFE with no memoization: for every DM peer, channel owner, and every member of every group it calls safeNpubEncode (bech32 encoding — real CPU per key) and onGetProfile (buildProfile, a store scan per contact), plus onGetGroupMembers per group (another store scan). This whole phone-book rebuild re-runs on every MainScreen render while the New-Message screen is open — including each relay snapshot and each search keystroke — even though the underlying data changes at most once per snapshot. The channels prop below it (line 1866) similarly maps to fresh objects each render.

**Evidence:** contacts={(() => { const map = new Map<string, Contact>(); const add = (pk) => { ... map.set(pk, {pubkey: pk, npub: safeNpubEncode(pk), name: onGetDisplayName?.(pk) ?? undefined, gradient: onGetProfile?.(pk)?.gradient ?? null}); }; inbox.forEach(c => add(c.peer)); channels.forEach(c => add(c.owner)); groups.forEach(g => onGetGroupMembers?.(g.id)?.forEach(add)); return [...map.values()]; })()} (lines 1848-1865).

**Suggested fix:** Compute contacts in a useMemo keyed on [showNewMessage, inbox, channels, groups, feed] and return [] when the screen is closed; safeNpubEncode results per pubkey can also be cached module-level.

**Verifier notes:** Code matches: unmemoized IIFE at MainScreen.tsx:1848 calls uncached AppRuntime.getProfile→buildProfile (4 store queries + toFeedItem over all the contact's posts, just for a gradient) per contact, per MainScreen render while the screen is open — no cache exists on this path. However the "each search keystroke" amplifier is refuted: the search query state is local to NewMessageScreen (useState at NewMessageScreen.tsx:52), so rebuilds happen only per relay snapshot during the brief window the picker is open, downgrading it to low severity at this app's scale.

---

### 46. [LOW] Per-sender NIP-44 conversation key is re-derived for every DM instead of being cached per peer

**Where:** `client/src/dm/dm.ts:204` · verifier confidence: high · area: crypto

openDM delegates to nostr-tools unwrapEvent, whose seal-layer decrypt calls getConversationKey(recipientSk, seal.pubkey) — an secp256k1 ECDH — separately for every message. The seal pubkey is the actual sender, so a 300-message history with one peer performs 300 identical ECDH derivations (roughly half of all ECDH work in readInbox; the other half, the ephemeral wrap keys, is unavoidable). nip44 exposes the two-step API (getConversationKey + decrypt) precisely so callers can cache the derived key.

**Evidence:** const rumor = unwrapEvent(wrap, recipientSecretKey); — nostr-tools nip59: `nip44Decrypt = (data, privateKey) => JSON.parse(decrypt(data.content, nip44ConversationKey(privateKey, data.pubkey)))` runs a fresh ECDH per call

**Suggested fix:** Unroll unwrapEvent locally: decrypt the wrap layer, then look up/derive the seal sender's conversation key in a Map<senderPubkey, key32> scoped to the readInbox batch (scrubbed with the sk). Halves ECDH work for the common few-peers case.

**Verifier notes:** Verified: openDM (dm.ts:204) delegates to nostr-tools unwrapEvent, whose seal-layer nip44Decrypt runs a fresh secp256k1 ECDH per message keyed on the sender pubkey, and no conversation-key cache exists in client/src. However, AppRuntime.refreshInbox already decrypts each wrap only once per session (seenWrapIds + decryptedWraps memo, coalesced refreshes), so the redundant ECDH is confined to the once-per-launch cold decrypt of the wrap history plus one extra ECDH per new DM — real but a one-time ~halving of cold-start crypto that only matters with hundreds of DMs, so low, not medium.

---

### 47. [LOW] saveSentMessages rewrites the entire unbounded sent-DM history to the hardware keystore three times per DM send and once per delivery status flip

**Where:** `client/src/app/AppRuntime.ts:698` · verifier confidence: high · area: crypto

saveSentMessages JSON-serializes ALL sent-DM echoes across all peers and writes the whole blob through the native Keystore (an AES-GCM encrypt + RN bridge round-trip) on every call. sendDM calls it three times per message (optimistic echo at 2634, wrap-id adoption at 2660, then again via syncDmEcho at 2703 when the OK arrives), and resendUnsent triggers one more full-blob write (plus a refreshInbox/emit) per queued DM on reconnect. sentByPeer is never pruned or capped, so the cost of each write grows linearly with lifetime DM volume.

**Evidence:** const obj: Record<string, DirectMessage[]> = {}; for (const [peer, msgs] of this.sentByPeer) obj[peer] = msgs; await this.deps.secureStorage.setItem(this.sentDmsItem(), JSON.stringify(obj));

**Suggested fix:** Debounce/coalesce saveSentMessages like DisplayNameStore.schedulePersist already does for the phonebook, and cap the persisted echo history (e.g. newest N per peer, mirroring MAX_PERSISTED_EVENTS in PersistentEventStore).

**Verifier notes:** Verified all mechanics: 3 full-blob keystore writes per sendDM (lines 2634/2660/2703), whole-map serialization in saveSentMessages (698), no prune/cap on sentByPeer, no debounce, and the on-device storage is the native AES-GCM StiqKeystoreModule. Downgraded to low: writes fire at human DM-send frequency (not per-keystroke/render), crypto+file I/O run off the JS thread, and PoW mining + Tor latency dominate the same path — so it's a real unbounded-growth/redundant-write flaw but marginal at hundreds-to-low-thousands of DMs.

---

### 48. [LOW] Relay reconnect loop has no backoff and requests a NEWNYM circuit on every failed attempt

**Where:** `client/App.tsx:1018` · verifier confidence: medium · area: network

onRelayDown retries with a fixed `setTimeout(startRelay, 3_000)` forever (the transport-ladder escalation resets the streak, and at the bottom tier it loops at 3s indefinitely), and every no-data failure also calls requestNewTorCircuit() (line 992). Tor rate-limits NEWNYM (~10s) and circuit builds are expensive on a throttled network, so a 3s cadence both wastes the rotation and churns half-built circuits; each successful re-open also re-runs the full subscription plan (decoyPool scan, negentropy getItems full-table parse), multiplying the other reconnect costs when the relay is flapping.

**Evidence:** `if (!receivedData) { requestNewTorCircuit(); } ... setTimeout(startRelay, 3_000);` — constant 3s delay, NEWNYM per failure, no exponential backoff or jitter

**Suggested fix:** Use exponential backoff with jitter (e.g. 3s → 30-60s cap) keyed on relayFailureStreak, and rate-limit requestNewTorCircuit to at most once per ~10s so consecutive fast failures don't burn rotations Tor will ignore.

**Verifier notes:** Verified: constant 3s retry at App.tsx:1018 with no backoff, and requestNewTorCircuit() at :992 with zero rate-limiting in JS or the native StiqTorModule.kt (sends SIGNAL NEWNYM unconditionally). However the claim overstates cost: Tor itself coalesces NEWNYM to ~once/10s, the dominant no-data failure is gated by a 90s watchdog (cycle ~93s, not 3s), each fast-fail cycle still takes seconds of rendezvous time, and the loop halts whenever Tor isn't connected — leaving only a modest, intentional (per comments) reachability-first battery/network drain during extended relay outages, so severity is low rather than medium.

---

### 49. [LOW] decoyPool loads and JSON.parses every kind-1 post from SQLite on every reconnect just to collect distinct author pubkeys

**Where:** `client/src/nostr/subscriptionPlan.ts:107` · verifier confidence: high · area: network

createFeedAndDmPlan's plan closure runs on every socket open, and decoyPool iterates `store.query({kinds: [Kind.Post]})` — on the production SqliteEventStore that is a full SELECT of every post's raw JSON plus a JSON.parse per row and an unnecessary ORDER BY, all synchronously on the JS thread, merely to build a Set of distinct pubkeys for 4-5 DM decoys. Cost grows with the uncapped posts table and repeats on every reconnect.

**Evidence:** `for (const post of store.query({kinds: [Kind.Post]})) { if (post.pubkey !== exclude) { seen.add(post.pubkey); } }` called from the per-connect plan closure

**Suggested fix:** Add a store method backed by `SELECT DISTINCT pubkey FROM events WHERE kind = 1` (no raw parse), or cache the decoy pool keyed on store.kindVersion(1) so it only recomputes when a new post arrives.

**Verifier notes:** Verified end-to-end: App.tsx injects createFeedAndDmPlan with a real pubkey, RelayClient calls plan() on every socket open, and decoyPool does an uncached, unlimited SELECT of every kind-1 row's raw JSON + JSON.parse per row synchronously via op-sqlite executeSync (SqliteEventStore.query); no cache/memo exists in this path. However the ORDER BY is index-served (idx_events_kind_created) and the scan runs only per reconnect over N=hundreds-to-low-thousands posts (~tens of ms), coinciding with already-heavy reconnect work — real but modest, so severity downgraded to low.

---

### 50. [LOW] DM subscription re-downloads ~2 days of gift wraps on every reconnect

**Where:** `client/src/nostr/subscriptionPlan.ts:158` · verifier confidence: medium · area: network

The DM sub's since is the gift-wrap high-water mark minus DM_TIMESTAMP_FUZZ_SECONDS (2 days) plus overlap, to cover NIP-17 created_at back-dating. The consequence is that EVERY reconnect re-streams every gift wrap from the last ~2 days (for the user plus all decoy recipients, or the whole community on the unscoped cold-start firehose) over Tor, each of which is then Schnorr-verified before the store dedupes it. Reconnects are frequent (every app foreground after the 30s background grace, every network change), so this window is the app's dominant repeat traffic.

**Evidence:** `const dmSince = highWaterSince(opts.store, [Kind.GiftWrap], overlap + DM_TIMESTAMP_FUZZ_SECONDS);` with `DM_TIMESTAMP_FUZZ_SECONDS = 2 * 24 * 60 * 60`

**Suggested fix:** Extend the NIP-77 reconciliation (already implemented for the feed) to kind 1059: id-based set reconciliation sidesteps the back-dating problem entirely and fetches only genuinely missing wraps. At minimum, pair with the ingest dedupe-before-verify fix so the re-delivered window costs bandwidth but not CPU.

**Verifier notes:** Verified: DM since = high-water minus 2d fuzz (subscriptionPlan.ts:54,158), plan re-runs on every socket open (RelayClient.ts:152,299), and ingest Schnorr-verifies before store.save dedupe (RelayClient.ts:543 vs 554) with no NIP-77 coverage for kind 1059 — so each reconnect does re-stream and re-verify the ~2-day wrap window. But the window is a spec-mandated NIP-17 correctness requirement, and at this scale (tens of wraps to me+~5 decoys per 2 days) the repeat cost is tens of KB and sub-second CPU per reconnect; the "30s background grace" reconnect trigger cited in the claim doesn't exist in this tree. Real but modest: severity low, not medium.

---

### 51. [LOW] The ⋯ bottom action sheet is re-implemented per surface with divergent chrome, and every list card mounts its own Modal trees

**Where:** `client/src/feed/components/PostCard.tsx:243` · verifier confidence: high · area: duplication

The same design element — transparent Modal, dim backdrop, rounded row card (emoji icon + label rows), Cancel/Done button — is hand-built in at least 7 files: PostCard.tsx:243-310 (styles 423-450), CommentItem.tsx:162-219 (styles 292-300), BroadcastCard.tsx:181-235 (styles 294-303), ChannelPostView.tsx (sheetBackdrop :405, sheetCancel :417), ChannelView.tsx (styles 602-609), GroupView.tsx (menu :348, sheetBackdrop :1026), MainScreen.tsx (detail ⋯ menu, aSheet* styles ~2551). They have visibly diverged: backdrop is rgba(0,0,0,0.5) in feed (PostCard:423, CommentItem:292), 0.55 in channels (ChannelPostView:405, BroadcastCard:294), 0.6 in GroupView:1026; animation is fade in some, slide in others. Runtime cost: PostCard mounts TWO always-present Modals per feed card (action sheet + re-tag sheet) and CommentItem one per comment, so every feed snapshot re-render allocates the full closed-sheet element tree for every visible row — pure GC churn on the single JS thread.

**Evidence:** PostCard.tsx:423 `sheetBack: {flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', ...}` vs BroadcastCard.tsx:294 `sheetBackdrop: {...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(0,0,0,0.55)'}` vs GroupView.tsx:1026 `backgroundColor: 'rgba(0,0,0,0.6)'`; PostCard.tsx:246 `<Modal visible={menuOpen} ...>` rendered unconditionally inside every card

**Suggested fix:** Build one shared `ActionSheet` component (rows: {icon, label, danger?, onPress}) in ui/, and host a SINGLE instance per screen (FeedList/ThreadView/ChannelView) parameterized by the currently-targeted item, instead of one Modal pair per card. Unifies backdrop/animation and removes N closed-Modal element trees per list render.

**Verifier notes:** Duplication verified: the same emoji-row action sheet is hand-built with diverged backdrops (0.5 in PostCard:423/CommentItem:292, 0.55 in ChannelPostView:405/BroadcastCard:294, 0.6 in GroupView:1026/MainScreen:2605). But the runtime claim is mostly wrong: PostCard (line 336) and CommentItem (line 63/222) are React.memo'd with custom comparators over identity-stable feed items, and RN Modal renders null natively when visible=false, so closed-sheet trees are not re-allocated per feed snapshot. Downgraded to low — a valid maintainability/consistency refactor, not a material perf issue.

---

### 52. [LOW] Three divergent comment-thread renderers; the two channel ones render the whole thread eagerly (non-virtualized recursion)

**Where:** `client/src/channels/components/ChannelPostView.tsx:323` · verifier confidence: high · area: duplication

The NIP-22 reply thread is implemented three separate ways: (1) feed's virtualized ThreadView (FlatList) + memoized CommentItem; (2) channels primitive CommentThread.tsx:16-80, a plain recursive component; (3) a third inline `Comment` inside ChannelPostView.tsx:84-167 whose header comment (lines 9-12) explicitly says it re-implements the thread because "that primitive is owned by another stream" — a parallel-worktree artifact now shipped. Both channel variants map the entire tree inside a ScrollView (ChannelPostView.tsx:323-338 `thread.map(node => <Comment .../>)`), so a post with hundreds of replies mounts every comment, avatar SVG, and per-comment state at once on the single JS thread — a scaling cliff the feed side already solved with FlatList. Visuals/behavior have diverged too (Author badge, reply toggles, and time format exist only in copy #3).

**Evidence:** ChannelPostView.tsx:9-12 doc comment: "The comment thread is rendered INLINE here (not via the shared CommentThread primitive)... that primitive is owned by another stream — so the spec'd layout lives here rather than mutating shared code."; ChannelPostView.tsx:324 `thread.map(node => (<Comment ...` inside the ScrollView; primitives/CommentThread.tsx:66 recursive `<CommentThread nodes={node.children} .../>`

**Suggested fix:** Converge on one thread renderer: give feed's ThreadView/CommentItem the two missing props (Author badge, replies toggle) and reuse it from ChannelPostView (it already accepts CommentNode[]); delete primitives/CommentThread or reduce it to a thin wrapper. Virtualization comes for free.

**Verifier notes:** Verified: three thread renderers exist and ChannelPostView.tsx:323-335 does map the thread inside a ScrollView with the cited doc comment. But primitives/CommentThread is dead code (never rendered anywhere), and the live inline Comment collapses child replies by default, so eager mounting is bounded by top-level comment count — the perf cliff is overstated at this app's scale; what remains is a real but low-severity duplication/dead-code cleanup.

---

### 53. [LOW] Relative-time formatting exists in TWO shared modules plus three local copies, with user-visible divergent output

**Where:** `client/src/ui/relTime.ts:9` · verifier confidence: high · area: duplication

There are seven implementations of the same "now/5m/3h/2d" formatter across five files: ui/relTime.ts (relTimeShort + relTimeAgo — the intended consolidation, months-aware) and channels/components/primitives/format.ts:19-34 (relativeTime + relTimeShort — no month unit), plus locals at MainScreen.tsx:2110, ChannelPostView.tsx:38, and CommentItem.tsx:22. MainScreen simultaneously imports relTimeShort from ui/relTime (line 29) AND defines its own identical `relativeTime` at 2110 for the channels list. Output diverges for anything older than 30 days: the feed shows "1mo" (ui/relTime caps at months) while channel rows and comments show "45d" (format.ts and the locals never roll to months).

**Evidence:** ui/relTime.ts:14 `if (diff < 2592000) return `${Math.floor(diff / 86400)}d`; return `${Math.floor(diff / 2592000)}mo`;` vs primitives/format.ts:33 `return `${Math.floor(diff / 86400)}d`;` — MainScreen.tsx:29 `import {relTimeShort} from '../../ui/relTime'` coexists with MainScreen.tsx:2110 `function relativeTime(ts: number)`

**Suggested fix:** Make ui/relTime.ts the single source: re-export it from primitives/format.ts (or delete format.ts's copies) and replace the three local functions with imports. One-line change per call site; ages older than a month become consistent app-wide.

**Verifier notes:** Read all five cited files; every quoted line matches. ui/relTime.ts rolls to months while format.ts and the three locals cap at days, so content >30d shows "1mo" on feed cards but "45d" in channel rows/comments — a genuine user-visible divergence with no mitigation. Finder undercounted: two more day-capped locals exist (GuideAndLog.tsx:97, ModeratorConsole.tsx:70), i.e. nine copies in seven files; severity low is right since impact is consistency/maintainability, not performance.

---

### 54. [LOW] npub shortening re-implemented ~12 times with divergent truncation lengths despite two shared helpers

**Where:** `client/src/channels/components/primitives/format.ts:14` · verifier confidence: high · area: duplication

format.ts exports a parameterized shortNpub and util/npub.ts exports safeNpubEncode (whose docstring says the copies were 'previously copy-pasted in five places'), yet local re-implementations persist: InboxList.tsx:12 (12…4), GuideAndLog.tsx:92 (12…4), ChannelPostView.tsx:34 (12…4, plus its own npubFor at :30 duplicating both format.ts:5 and util/npub.ts:8), ChannelDetail.tsx:76 (12…4), ProfileScreen.tsx:39 (10…8), PostCard.tsx:30 (8…4), RefEmbed.tsx:32 (10…), ModeratorConsole.tsx:65 (12…4), GroupView.tsx:141 (`short`, 8…4) AND GroupView.tsx:446-449 (`npubShort`, 11…3 — two different truncators in one file), plus inline slices at MainScreen.tsx:1398/2035/2227 and SettingsScreen.tsx:317/365/433. The same identity renders with different visible lengths depending on which tab shows it, and every future change (e.g. tail length) must be made in a dozen places.

**Evidence:** GroupView.tsx:141 `function short(pubkey){return `${pubkey.slice(0,8)}…${pubkey.slice(-4)}`}` and GroupView.tsx:448 `return `${n.slice(0,11)}…${n.slice(-3)}`` in the SAME file; ProfileScreen.tsx:40 uses 10…8 while PostCard.tsx:31 uses 8…4

**Suggested fix:** Move shortNpub (with its lead/tail params) into util/npub.ts beside safeNpubEncode, delete the local copies, and pick one house truncation per context (list row vs chip). Mechanical find-and-replace; no behavior risk beyond intentional visual convergence.

**Verifier notes:** Verified by grep: shortNpub (format.ts:14) and safeNpubEncode (util/npub.ts:8, docstring admits prior 5-way copy-paste) coexist with ~14 local truncators at divergent lengths (12…4, 8…4, 11…3, 10…8, 10…4, 20…, 18…, 16…), including two different ones inside GroupView.tsx (lines 142 and 448) and a duplicate npubFor in ChannelPostView. Zero runtime cost — purely a maintainability/UI-consistency issue, so low severity is correct; a few cited line numbers drift by 1-3 but every instance exists.

---

### 55. [LOW] Dead components and barrels: legacy Composer, VoteBar, FormatToolbar, PostBody, PinnedBar, channels/layout.ts, and 6 unused index.ts barrels

**Where:** `client/src/feed/components/Composer.tsx:14` · verifier confidence: high · area: duplication

Verified never imported by any non-test module reachable from App.tsx/index.js: feed/components/Composer.tsx (79 LOC, the pre-redesign posting box, exported only via the dead feed/index.ts barrel at line 43), feed/components/VoteBar.tsx (35 LOC ▲/▼ bar superseded by the inline ✦ pill — zero component imports, only VoteBar.test.tsx keeps it compiled and running in jest), feed/components/FormatToolbar.tsx (92 LOC), feed/components/PostBody.tsx (103 LOC), channels/layout.ts (36 LOC, layoutForSpace/isCardLayout have zero references anywhere, not even a test), and primitives/PinnedBar.tsx (58 LOC — exported at primitives/index.ts:13 but never rendered; ChannelView re-implemented the same pinned bar inline at ChannelView.tsx:543-566 with near-identical styles). The barrels app/index.ts, feed/index.ts, channels/index.ts, dm/index.ts, profile/index.ts, onboarding/index.ts are themselves never imported (all real imports resolve to same-named module files like channels/channels.ts). Cost: stale near-duplicates invite future edits to the wrong copy (PinnedBar vs ChannelView's inline bar is exactly that trap), and dead tests burn CI time.

**Evidence:** grep across src/App.tsx/index.js finds zero imports of Composer/VoteBar/FormatToolbar/PostBody/layoutForSpace/PinnedBar outside their own files and tests; primitives/index.ts:13 `export {PinnedBar} from './PinnedBar';` while ChannelView.tsx:543 comment `// ── pinned post: collapsed bar + expanded toggle row ──` re-implements it

**Suggested fix:** Delete the six dead components/modules and their tests, and either delete the six unused barrels or start actually importing through them. If PinnedBar is the spec'd design, swap ChannelView's inline bar for it instead of deleting.

**Verifier notes:** Verified by grep: Composer/VoteBar/FormatToolbar/PostBody/layout.ts have zero non-test importers, and PinnedBar is barrel-exported but never rendered while ChannelView.tsx:543-566 duplicates it inline. One correction: the claim's "6 unused barrels" is wrong about app/index.ts — App.tsx:29 imports AppShell from './src/app', so that barrel is live and must not be deleted; the other five (feed/channels/dm/profile/onboarding) are indeed unimported. Dead code has no runtime cost, so severity stays low (maintenance-trap duplication plus one dead test in CI).

---

### 56. [LOW] Channels use the deprecated React Native core Clipboard while the rest of the app uses @react-native-clipboard/clipboard

**Where:** `client/src/channels/components/GroupView.tsx:12` · verifier confidence: high · area: duplication

GroupView.tsx:12 and BroadcastCard.tsx:11 import `Clipboard` from 'react-native' — the core module that has been deprecated since RN 0.60 and emits a runtime deprecation warning on every use in 0.76 (the project's pinned version), slated for removal from core. Six other files (KeyBackupScreen.tsx:25, MainScreen.tsx:35, OnboardingScreen.tsx:32, CommentItem.tsx:10, PostCard.tsx:15, LinkChip.tsx:10) use the installed community package @react-native-clipboard/clipboard. Same feature (Copy link on channel/group messages), two different native modules — a divergence that will hard-break the channels copy path on the next RN upgrade.

**Evidence:** GroupView.tsx:12 `Clipboard,` inside `import {Alert, Clipboard, FlatList, ...} from 'react-native'` and BroadcastCard.tsx:11 same pattern; vs PostCard.tsx:15 `import Clipboard from '@react-native-clipboard/clipboard'`; package.json pins react-native 0.76.5 and @react-native-clipboard/clipboard ^1.16.3

**Suggested fix:** Change the two imports to `import Clipboard from '@react-native-clipboard/clipboard'` — call sites (`Clipboard.setString(...)`) are API-compatible, so it is a two-line fix.

**Verifier notes:** Verified: GroupView.tsx:12 and BroadcastCard.tsx:11 import Clipboard from 'react-native', and the installed RN 0.76.5 core (index.js:229-236) wraps that getter in a warnOnce "extracted from react-native core and will be removed in a future release" deprecation, while six other files use @react-native-clipboard/clipboard (^1.16.3). The claim actually undercounts: client/src/profile/components/ProfileScreen.tsx:7 also imports core Clipboard (3 setString call sites), so the suggested fix should cover three files, not two. Functionally works today, so severity stays low — it's a consistency/deprecation debt with a trivial import-swap fix, not a performance issue.

---

### 57. [LOW] gradientSpecEqual helper exists but both React.memo comparators still carry inline copies (helper has zero consumers)

**Where:** `client/src/media/gradient.ts:36` · verifier confidence: high · area: duplication

media/gradient.ts:36-46 defines gradientSpecEqual whose docstring says it is 'Used by the React.memo comparators on avatar-bearing list rows (CommentItem, ChannelView)' — but grep shows zero imports outside its own test. CommentItem.tsx:225-228 and BroadcastCard.tsx:241-244 each re-implement the identical structural comparison inline inside their memo comparators. These comparators are the perf-critical guard that keeps feed/channel rows from re-rendering every snapshot (the _itemCache work depends on them); if one inline copy drifts (e.g. a new GradientSpec field compared in one place but not the other), rows silently start re-rendering or, worse, skip legitimate updates — and the divergence would be invisible because the 'shared' helper everyone assumes is in use is dead.

**Evidence:** gradient.ts:32-34 docstring claims CommentItem uses it; CommentItem.tsx:225 `const gradSame = (!a && !b) || (!!a && !!b && a.type === b.type && a.angle === b.angle && a.stops.length === b.stops.length && a.stops.every((s, i) => s === b.stops[i]));` — byte-equivalent copy at BroadcastCard.tsx:241-244; `grep -rn gradientSpecEqual` outside gradient.ts/test returns nothing

**Suggested fix:** Import gradientSpecEqual in CommentItem and BroadcastCard memo comparators and delete the inline copies (2-line change each), or delete the unused helper if inline is preferred — either way, one source of truth for the memo-equality contract.

**Verifier notes:** Verified: gradient.ts:36 gradientSpecEqual has zero consumers in the worktree (grep hits only its own definition), yet its docstring claims CommentItem/ChannelView use it; CommentItem.tsx:225-228 and BroadcastCard.tsx:241-244 carry byte-equivalent inline copies inside React.memo comparators that guard per-snapshot row re-renders. No runtime cost — this is purely a duplication/drift hazard plus a misleading docstring, so low severity is correct; the two-line import fix is accurate.

---

### 58. [LOW] Semantic colors hardcoded divergently outside the theme — two different 'danger' reds in the same ⋯ sheets

**Where:** `client/src/feed/components/PostCard.tsx:445` · verifier confidence: high · area: duplication

The theme (ui/theme.ts) defines danger #d4504e and success #4caf80, but destructive rows in the feed action sheets hardcode a different red, #e5837a (PostCard.tsx:445 sheetDanger, CommentItem.tsx:299, MainScreen.tsx:2551 aSheetDanger), while the channel sheets correctly use colors.danger (BroadcastCard.tsx:319, ChannelView.tsx:625) — so 'Report'/'Hide' rows are literally two different reds depending on tab. More one-off values bypass the palette: GroupView.tsx:1000/1008/1012/1018 admin-management buttons (#1b2233, #1a3a6b, #3a2a5a, #2a2a2a, #c4b5fd), MainScreen.tsx:2375 bannerText #cfcfcf, and dead VoteBar's #5fae6b/#c75f5f green/red. Because there is exactly one dark palette and no theme toggle, these are pure drift from the parallel-worktree builds, and they make any future palette adjustment (or the flagged cross-tab unification audit) miss these surfaces.

**Evidence:** PostCard.tsx:445 `sheetDanger: {color: '#e5837a'}` and MainScreen.tsx:2551 `aSheetDanger: {color: '#e5837a'}` vs ChannelView.tsx:625 `menuDanger: {color: colors.danger}` (theme.ts:44 danger: '#d4504e'); GroupView.tsx:1008 `promoteBtn: {backgroundColor: '#1a3a6b', ...}`

**Suggested fix:** Pick one danger treatment: either add `dangerSoft: '#e5837a'` to the theme and use it everywhere sheets need the softer red, or switch the three feed call sites to colors.danger. Sweep GroupView's admin-button hexes into named tokens in the same pass.

**Verifier notes:** Verified every cited line: #e5837a hardcoded in exactly PostCard.tsx:445, CommentItem.tsx:299, MainScreen.tsx:2551 while ChannelView.tsx:625 and BroadcastCard.tsx:319 use colors.danger (#d4504e from theme.ts:44), so the same destructive sheet row is two different reds across tabs; GroupView.tsx:1000-1018 one-off hexes also confirmed adjacent to correct token usage. No dangerSoft token or other mitigation exists in theme.ts. Pure consistency/maintenance drift with zero runtime cost, so low severity is correct.

---

### 59. [LOW] emitState re-signs and re-stores ALL group state events (5 + one per gated post) on every management event, with a 500ms sleep retry in the admission path

**Where:** `relay/internal/policy/groups.go:124` · verifier confidence: medium · area: relay-go

After any accepted management event, emitState calls StateEvents which rebuilds metadata/admins/members/roles/pending PLUS one kind-39005 event per entry in g.Interactions (groups.go:504-517), then Schnorr-signs and stores each one synchronously inside the RejectEvent hook — i.e. before the publisher gets its OK. A kind-9009 toggle only changes one 39005, and a join only changes 39002/39004, yet everything is re-signed and re-written: for a channel where the admin has gated N posts, the Nth toggle costs N+5 signatures and N+5 storage writes, O(N²) cumulative. The members event alone is O(member-count) tags re-serialized per join. On sign failure the code additionally does time.Sleep(500ms) inline, freezing that client's event handling for half a second.

**Evidence:** for _, tmpl := range gg.store.StateEvents(groupID, gg.now()) { e := tmpl; if err := e.Sign(gg.relaySK); err != nil { ...; time.Sleep(500 * time.Millisecond); ... } gg.saveEvent(&e) } (policy/groups.go:124-135) and StateEvents' `for _, postID := range sortedInteractionKeys(g.Interactions)` loop (groups.go:504)

**Suggested fix:** Emit only the state events actually affected by the applied kind (9009 → the one 39005; 9021/9000/9001/9022 → 39002/39004; 9002 → 39000), and move signing/storing off the admission path (queue to a background goroutine). Drop the sleep-retry — Sign only fails on a bad key, which a retry cannot fix.

**Verifier notes:** Code matches the claim exactly (policy/groups.go:124-135, groups/groups.go:504-517; no caching/diffing mitigation), but it only runs on management events (joins/toggles/metadata edits), which are infrequent at single-community scale — ~5+N signs at realistic N≤300 is tens of ms of relay CPU vs multi-second Tor latency, blocking only that client's goroutine. The 500ms sleep is a practically-dead path (Sign fails only on a malformed relay key). Real, unmitigated waste worth the suggested fix, but severity is low, not high.

---

### 60. [LOW] readBody accumulates request bodies with no size limit, reachable pre-auth via /api/login

**Where:** `issuer/organizer-server.mjs:436` · verifier confidence: high · area: organizer-issuer

readBody concatenates every data chunk into a string with no cap and no content-length check. It is invoked on /api/login before any authentication, and on every POST route after auth. When the dashboard is fronted by its Tor onion (the installer's default, DASHBOARD_ONION=1), anyone holding just the onion client-auth key — not the password — can stream an arbitrarily large body and balloon the heap of the process that holds the issuer RSA and organizer Nostr secret keys. Even benign oversized pastes buffer fully into memory before JSON.parse throws.

**Evidence:** function readBody(req) { return new Promise((ok, fail) => { let d = ''; req.on('data', c => { d += c; }); req.on('end', () => ok(d)); req.on('error', fail); }); } — called as JSON.parse(await readBody(req)) in /api/login and all POST handlers

**Suggested fix:** Track accumulated length and destroy the request past a small cap (e.g. 64KB is generous for every route here), returning 413 — three lines inside the existing 'data' handler.

**Verifier notes:** Verified: readBody (line 436) has no size cap/content-length check/destroy, is called pre-auth in /api/login (line 496) and in 15 other POST routes, and no mitigation exists anywhere in the file or in front of the loopback bind. However the claim's "anyone holding just the onion client-auth key" is a tiny audience (the organizer's own devices) in the default onion deployment, so it's an availability-only hardening gap rather than a medium-severity exposure; it only becomes seriously exploitable if STIQ_BIND is set non-loopback without Tor. Fix is trivially cheap and worth doing, hence real but low.

---

### 61. [LOW] Moderation log renders every entry eagerly in a non-virtualized ScrollView

**Where:** `client/src/app/screens/GuideAndLog.tsx:652` · verifier confidence: high · area: app-shell

The Log tab maps the entire (unbounded, community-lifetime) mod-log row list into EntryCard/TimelineEntry components inside a plain ScrollView, so every entry — each with a GradientDot, tag chips and several nested Views — mounts at once when the tab opens, and reconciles on every snapshot-driven rebuild. FeedList elsewhere in the app is virtualized; this screen is the one long list that is not, and its data source is a full-history buildModLog scan, so mount cost grows linearly with community age.

**Evidence:** GuideAndLog.tsx:652 `<ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={s.scroll}>` wrapping lines 746-765: `{groups.map(g => ... g.items.map(r => (<EntryCard key={r.key} row={r} .../>)))}` / `{rows.map(r => (<TimelineEntry key={r.key} .../>))}`.

**Suggested fix:** Render the log with a FlatList (SectionList for the grouped layout) so rows virtualize, using the guide card/search/chips as ListHeaderComponent — the same listHeader pattern LogPostView already uses.

**Verifier notes:** Verified: GuideAndLog.tsx:652 renders the full mod log via .map() in a plain ScrollView with no virtualization and no React.memo on EntryCard; MainScreen.tsx:822 also rebuilds modLog (full-store buildModLog scan) on every `feed` change while the Log tab is open, forcing full-list reconciliation per incoming event and per search keystroke. Mitigations exist (list only mounts on the Log tab; rows are useMemo'd) and mod-log N is modest (tens to low hundreds), so severity stays low — real but a moderator-facing occasional screen, not a hot path.

---

## Unverified (verifier hit session limit — treat as plausible, re-check before acting)

- Background sync work request uses NetworkType.NOT_REQUIRED, so a full RN context + Tor bootstrap is attempted every ~15 min even with zero connectivity — `client/android/app/src/main/java/com/stiq/client/StiqWorkManagerModule.kt:39`
- StiqImage decodes untrusted images at full resolution with no inSampleSize before downscaling — `client/android/app/src/main/java/com/stiq/client/StiqImageModule.kt:37`
- StiqAudio runs MediaRecorder/MediaPlayer prepare, file I/O, and base64 codec work synchronously on the NativeModules thread — `client/android/app/src/main/java/com/stiq/client/StiqAudioModule.kt:111`
- Thread-per-call concurrency in StiqHttp/StiqImage/StiqPow/StiqTor.newCircuit with no pooling — `client/android/app/src/main/java/com/stiq/client/StiqHttpModule.kt:50`
- Enrollment PoW mined with the naive synchronous JS loop, blocking the JS thread for seconds during onboarding, despite a native hardware miner existing — `client/src/onboarding/exchange.ts:99`
- mineEvent re-serializes the whole event and allocates 4+ objects per nonce attempt, with no event-loop yield — `client/src/dm/nip13.ts:47`
- TextEncoder polyfill builds a boxed-number JS array per byte on the hottest crypto path in the app (every event hash, sign, verify, and PoW attempt) — `client/src/polyfills.js:104`
- Every 5-minute auto-lock unmounts the entire MainScreen; every unlock re-mounts and re-renders the full feed/channels/DM tree from scratch — `client/src/app/AppShell.tsx:277`
- PIN verification re-reads hardware-keystore items on every attempt and probes the duress slot even when none was ever configured — `client/src/lock/pin.ts:60`
- Join code is fully parsed twice per keystroke in the onboarding code step — `client/src/app/screens/OnboardingScreen.tsx:170`
- Jest forces nostr-tools' prebuilt CJS (1.9MB, 99 files) through Babel on every cold cache — and every worktree starts cold — `client/jest.config.js:13`
- tsc --noEmit re-checks all 56k LOC every run — no incremental build info — `client/tsconfig.json:3`
- eslint runs without --cache: 22.5s re-linting all 354 files on every `npm run lint` — `client/package.json:11`
- react-native-camera-kit and react-native-image-picker are dead dependencies compiled into every APK (CameraX + MLKit barcode + face detection + CAMERA permission) — `client/package.json:27`
- polyfills.js eagerly loads the 449-line blind-RSA WebCrypto shim (+3 @noble hash modules) on every app launch for enrollment-only functionality — `client/src/polyfills.js:63`

## Refuted (claimed by a finder, struck down by adversarial verification)

- **buildFeed re-runs the identity learn pass (2 regex decodes + an async learn() promise) over every visible post on every rebuild despite events being immutable** (`client/src/feed/feed.ts:193`) — The pass-1 loop exists as quoted, but it is far cheaper than claimed and already fenced: AppRuntime._feedCache (keyed on store.versionOf(FEED_KINDS)) means buildFeed only runs when feed events actually change, NAME_RE/GRAD_RE are ^-anchored so header-less posts cost O(1) not a full-content scan, and learn()/record() early-returns on repeated identical claims so re-learning is a map lookup plus one Promise allocation. Relative to the reaction/comment scans and per-item key-string work in the same rebuild, pass 1 is a minor constant-factor cost that only recurs during transient cold-sync bursts — not material at hundreds-to-low-thousands of events.
- **store.query() unconditionally copies and sorts every result while most hot consumers are order-independent; the Report bucket alone is re-copied+sorted 3-5 times per snapshot** (`client/src/nostr/store.ts:158`) — The code matches the claim literally — store.ts:158 sorts unconditionally, moderationOverlay/bannedAuthors/moderatorMutedAuthors are latest-wins (filterFeed even re-sorts its own outputs), and bannedAuthors runs before the _feedCache check so ~2 Report-bucket copy+sorts happen per snapshot (3-5 only on cache miss). But it fails materiality: emits are throttled to 250ms, the kind-1984 bucket at this app's scale is tens-to-low-hundreds of events, so the redundant copy+sorts cost microseconds-to-sub-millisecond per emit — noise next to the full component-tree re-render and snapshot allocation each emit already performs, and existing mitigations (per-kind index, _cachedBuildFeed version cache, shared overlay, emit throttle) already bound frequency and N.
- **Gift-wrap notification loop copies and reverses every conversation's full message history on each DM burst and re-invokes notifyDm for all conversations** (`client/src/app/AppRuntime.ts:3220`) — Verified AppRuntime.ts:3219-3226 and notifications.ts:105-119. The copy+reverse per conversation exists but runs once per 250ms-coalesced gift-wrap burst over at most a few thousand small message refs (sub-ms, negligible GC), and notifyDm is already mitigated: no-op without a provider, in-memory HWM Map early-return for unchanged conversations, saveHwm only on genuinely novel timestamps. The preceding refreshInbox rebuilds all conversations wholesale anyway, so the notify loop and mergeSent sort are not material at this app's scale.
- **Single-channel-post overlay does a full reaction-store scan and rebuilds a pubkey Set inline on every MainScreen render** (`client/src/app/screens/MainScreen.tsx:1966`) — Code matches textually (unmemoized IIFE at MainScreen.tsx:1951-1979), but materiality is refuted: the comment draft is local useState inside ChannelPostView so keystrokes never re-render MainScreen, the store's per-kind index (store.ts byKind) bounds the "reaction scan" to kind-7 events only (hundreds at this scale), and while the overlay is open MainScreen re-renders essentially only on feed-snapshot changes — the exact key the suggested useMemo would use, so the fix would save almost nothing. Residual cost is ~1-3ms per coalesced snapshot; style inconsistency with the memoized siblings at line 806, not a material inefficiency.
- **PersistentEventStore.flush rewrites the entire capped store (full scan + sort + JSON.stringify of up to 2000 events + AES-GCM write) for any single new event** (`client/src/nostr/store.ts:291`) — Verified store.ts:289-296 and App.tsx:778-783: the full-scan+stringify flush exists exactly as described, but PersistentEventStore only runs when op-sqlite is absent or fails to open, and the shipped APK links op-sqlite (package.json pins it; on-device builds use per-cid SQLCipher DBs), making this a dormant fallback. When active, the 1.5s debounce bounds it to one ~2000-event serialize per burst, and the dominant stringify+encrypt cost is inherent to whole-blob persistence (the suggested fix only shaves the trivial copy+sort). The clear()-vs-in-flight-flush resurrection race (line 276 vs 292) is real but is a narrow correctness issue in the same rarely-active path, not an efficiency problem.
- **Outbox rewrites and re-encrypts the full serialized queue on every status transition — ~5 native keystore writes per post, one on the optimistic render path** (`client/src/nostr/outbox.ts:78`) — Code citations are accurate (full-blob setItem per transition at outbox.ts:78; awaited add before emit at AppRuntime.ts:895), but not material: the queue holds only 1-3 in-flight entries, the 4-5 writes are spread across a multi-second Tor post lifecycle on the native-modules thread, and the one render-path write is a single-digit-ms TEE encrypt dwarfed by the preceding identity.sign/PoW. The claimed out-of-order stale-snapshot race is refuted: JSON.stringify happens synchronously at mutation time on the single JS thread and old-arch RN (newArchEnabled=false) executes native module calls sequentially in dispatch order, so the freshest snapshot always lands last.
- **Notification high-water-mark map grows unboundedly and is fully rewritten to AsyncStorage on every notification** (`client/src/notifications/notifications.ts:65`) — The full-map-write-per-notify and unpruned co: keys exist as described, but the material scenario is refuted: the relay (khatru/eventstore) delivers stored events newest-first per NIP-01, so a backlog replay sets the HWM once per channel and all older messages early-return at `ts <= hwm` — not one write per message. Remaining writes are KB-scale blobs at live human message rate (each accompanied by an actual system notification), and lifetime map growth is tens-to-hundreds of tiny entries, immaterial on this app's scale.
- **The ✦ vote pill is re-implemented in at least three live places with separate style stacks** (`client/src/app/screens/MainScreen.tsx:1410`) — Verified all three cited sites: the "third copy" (LogPostView.tsx:187) is a different control entirely — a non-pressable "▲ score ▼" replica, not the ✦ pill — and the drift claim is refuted because MainScreen's pvVoteGlyph/pvVoteText (MainScreen.tsx:2502-2503) are byte-identical to PostCard's vglyph/vsc including the lineHeight-16/includeFontPadding fix (comment at 1406 even notes it was deliberately shared). What remains is two in-sync copies of a ~15-line pill (plus a dead-but-exported VoteBar), which is cosmetic duplication with zero runtime cost — below materiality for this codebase.
- **Group store write mutex held across full-file JSON marshal + disk write on every management event** (`relay/internal/groups/groups.go:390`) — Verified the code matches the claim (relay/internal/groups/groups.go: Apply holds s.mu.Lock at line 267 across save() at line 390, which json.Marshals all groups + os.WriteFile; readers RLock-block). Not material at this scale: save runs only on infrequent management events, groups.json for one community is at most a few hundred KB so marshal+non-fsync write is single-digit milliseconds, and a rare few-ms stall on group admission checks is imperceptible under Tor latency. Holding the lock across the persist also buys write-ordering consistency, so the pattern is defensible.
- **Every event's Schnorr signature is verified twice — khatru already checks before the hook chain** (`relay/internal/policy/signature.go:16`) — Verified the double-verification is factually accurate (khatru v0.19.1 handlers.go:166-178 checks CheckSignature before handleNormal runs RejectEvent hooks, and nothing calls AddEvent directly), but it is not material: ~100-200µs duplicated per written event on a Go VPS core, at a single-community write rate of at most a few events/sec, is <0.1% CPU. The hook is also explicitly documented defense-in-depth for the membership-binding invariant (signature.go:12-14), so it's a deliberate safety choice, not waste worth removing.
- **MemStore.Bind holds the store write lock across the disk write, stalling IsBound on the event-admission hot path** (`relay/internal/membership/store.go:107`) — Verified the lock-across-IO shape exists exactly as claimed (store.go:101-131, IsBound RLock on admission at policy/membership.go:135), but Bind fires once per member ever (one-shot credential binding) and the persisted JSON is a few KB at community scale, so the exclusive section costs ~1ms a few hundred times over the relay's lifetime — invisible next to Tor round-trip latency. Deliberate documented tradeoff in the file; not material.
- **Rate-limiter per-user entries (and ConfigHolder modActions) are created but never removed** (`relay/internal/ratelimit/ratelimit.go:96`) — Verified the code pattern is exactly as claimed (l.users entries and modActions entries are created but never deleted; prune only trims day buckets). However, growth is hard-bounded by distinct member pubkeys (~150-250 bytes each, so ~200 KB for 1,000 members over the whole process lifetime) and modActions by moderator count; state is in-memory and reset on every restart/deploy. Not material at one-community VPS scale; the unbounded throwaway-key scenario is speculative (different branch, and that design would require a limiter rework anyway).
- **NIP-13 PoW mining runs as a synchronous busy loop on the shared event loop** (`issuer/mailbox.mjs:74`) — Verified mine() at issuer/mailbox.mjs:74 is a synchronous busy loop as described, but it runs once per member enrollment (~4096 iterations ≈ 10-30ms at difficulty 12) and only blocks the organizer's loopback-only dashboard process, not the relay (separate Go binary). The 2^16-20 escalation arm is precluded: difficulty is a protocol invariant pinned at 12 (client hardcodes ENROLL_POW_DIFFICULTY=12; deploy/README.md says it "must stay 12 to match shipped clients"), so the stall is a rare tens-of-ms blip — not material.
- **Every enrollment does a synchronous full read + full rewrite of an unbounded invites.json** (`issuer/organizer-server.mjs:403`) — Code matches the claim (signToken at issuer/organizer-server.mjs:403 does full readFileSync/writeFileSync of invites.json, no cache), but it is not material: it runs once per member enrollment (a few per day at most, once per member ever), on a file bounded by total invites minted (~tens-to-hundreds of KB, worst case a few MB = low-ms sync I/O), on a near-zero-concurrency organizer VPS where the same request already does RSA blind-signing over multi-second Tor round-trips. The suggested debounced async write would also widen the invite double-spend window that the immediate sync write currently narrows.
- **publish() leaks the relay WebSocket when the publish fails, and opens a fresh connection per event** (`issuer/organizer-nostr.mjs:135`) — Verified the missing relay.close() in the catch path of publish() (organizer-nostr.mjs:134-141) — the defect exists textually, but it only triggers when a whitelisted organizer publish is rejected on an already-live socket, and every caller is a human-rate dashboard config save (organizer-server.mjs) or a one-shot 2-event CLI (publish-config.mjs) that exits immediately. In the actual deployment RELAY_WS is loopback (relay co-located), so per-save dialing and the hypothetical Tor-rendezvous-per-event cost are immaterial; a try/finally is worthwhile hygiene but not a material inefficiency at this scale.
- **GET /api/invites re-reads tag_policy.json from disk once per legacy invite entry** (`issuer/organizer-server.mjs:580`) — Verified the code is as claimed (buildJoinCode → uncached loadTagPolicy readFileSync per legacy entry, no cache in module), but it only fires for legacy invites minted before joinCode persistence — a fixed, non-growing N, likely near zero — reading a tiny OS-cached JSON file on an occasional organizer-dashboard request. Worst case is single-digit milliseconds per /api/invites call on the VPS, immaterial at this scale.
- **organizerIdentity() re-reads and re-parses the secret-key file on every signed event** (`issuer/organizer-nostr.mjs:51`) — Verified the code matches the claim (organizer-nostr.mjs:50-65 re-reads/parses organizer_nostr.json on every signConfig/signGuide with no memoization), but all callers are human-triggered dashboard save handlers in organizer-server.mjs, firing a handful of times per admin session. The ~150-byte sync file read is dwarfed by the Schnorr signature computed on the same path, so the redundancy is immaterial at this app's scale — a valid micro-cleanup, not a real efficiency problem.
- **Dashboard UI fetches all 14 config panels at page load, then re-fetches each panel again on tab switch** (`issuer/organizer-ui.js:878`) — Verified the code matches the claim exactly (14 loaders at organizer-ui.js:878-891, per-tab re-fetch in switchTab, no caching), but it is not material: it fires once per page load of a single-organizer dashboard, requests are tiny concurrent background JSON fetches (readFileSync of small config files server-side), and the eager load doubles as prefetch so tabs paint with data instantly. Redundant but negligible cost at this app's scale; a cleanup nicety at most.
- **Cold-sync channel replay fires a local notification and a full HWM-map JSON write per historical message; DM notify loop copies every conversation per burst** (`client/src/app/AppRuntime.ts:3238`) — Refuted the headline: notifyChannel's in-memory HWM guard (notifications.ts:134) runs before saveHwm/notify, and the khatru+eventstore relay streams cold-sync events newest-first (NIP-01), so the first message per channel sets the HWM and all older replayed messages bail — cold sync costs ~1 notification + 1 map write per channel, not per historical message. The DM copy+reverse per burst is real but immaterial: shallow copies over hundreds of refs, 250ms-debounced, dwarfed by refreshInbox's NIP-44 decryption. Residual low-severity UX nit: one stale notification per channel/peer on a fresh join (no app-start recency guard).
- **Moderator roster round-trips hex->npub->hex through bech32 several times per snapshot** (`client/src/moderation/organizerConfig.ts:83`) — Verified the round-trip exists exactly as claimed (organizerConfig.ts:83 encodes, moderatorPubkeySet decodes in moderationOverlay/bannedAuthors/isModerator x2 per getSnapshot, bannedAuthors even on feed-cache hits). Not material: N is the moderator roster (organizer + a few mods, single digits), so the waste is ~tens of microsecond-scale bech32 ops per snapshot — noise next to the full-store scans in the same paths, which are separate findings. Valid as a cleanliness refactor (keep hex end-to-end), not as a performance finding.
- **Safe Browsing verdicts are never cached — every link open re-does 30 SHA-256s plus a full Tor round trip to the relay** (`client/src/safebrowsing/check.ts:84`) — Verified the code matches the claim (no cache anywhere in checkUrl/service.ts/App.tsx:256/SafeWebView useEffect[url]), but the check is non-blocking: the page loads immediately and the verdict only drives an optional warning overlay, so the Tor round trip adds zero user-visible latency. Waste occurs only on repeat opens of the same URL — a rare explicit user action costing a few-hundred-byte POST to the community's own relay plus microsecond-scale hashing — which is not material at this app's scale. A TTL cache is reasonable polish, not a real efficiency problem.
- **encodeBlurhash recomputes sRGB→linear (Math.pow) per pixel for each of the 12 DCT components** (`client/src/media/blurhashEncode.ts:80`) — The redundant per-component sRGBToLinear calls exist as described, but the thumbnail is capped at 32px by the native sanitizer (StiqImageModule.kt makeThumb(scaled, 32)), so it's ~37K pow calls (~1-3ms on Hermes), not the claimed 147K, and it runs once per image post alongside a multi-second Tor upload. Not material at this scale; the code also matches the reference BlurHash encoder.
- **StiqSocket emits one bridge event per WebSocket frame with no coalescing and two redundant payload copies per message** (`client/android/app/src/main/java/com/stiq/client/StiqSocketModule.kt:186`) — The code pattern exists exactly as quoted (per-frame emit + BAOS double-copy in StiqSocketModule.kt:180-187), but it is not material: readLoop runs on a background native thread so the copies never touch the JS thread; the app uses the legacy RN bridge (newArchEnabled=false) which already batches native→JS emit deliveries per flush; and each message's JS-side cost is dominated by JSON.parse + pure-JS schnorr verifyEvent (RelayClient.ts:543, milliseconds/event on Hermes), which batching would not reduce. The backfill burst is once-per-launch, Tor-throughput-limited, and downstream snapshot emits are already coalesced.
