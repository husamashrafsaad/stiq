# Updates Tab Overhaul — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (inline) to implement this plan task-by-task. Styling tasks (Task 8, Task 5) additionally REQUIRE superpowers:frontend-design. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the "Updates" tab (the `log` hearth) a live, first-run-aware surface: land on it on first community entry, show live unread bubbles on its channels, add an organizer welcome message with a per-user countdown, switch the letter to the app font, fix the clipped "reopen" pill, and reopen a tucked note when a new message arrives.

**Architecture:** A single new per-(account, community) module `communityEntry.ts` stores `firstEnteredAt` (unix secs). First entry is the JOIN/ENROLL moment only (not cold start / switch), so existing members are untouched (their `firstEnteredAt` stays 0 → every new behavior is a no-op). That one timestamp drives: (1) initial tab = Updates, (6) the welcome countdown, (7) the unread floor that hides pre-join history + the "1" newcomer nudge. The welcome↔letter selection lives entirely in `resolveLogPage` so `LogScreen` renders one `hearth.note` unchanged. The organizer authors the welcome end-to-end in the issuer dashboard.

**Tech Stack:** React Native 0.76 (Android, Hermes, newArch off), TypeScript, Jest, Nostr kind-30078 organizer config; issuer = Node HTTP server + vanilla-JS dashboard.

## Global Constraints

- Work ONLY in the worktree `D:\w\upd` on branch `claude/updates-tab-overhaul`. NEVER edit `D:\stiq` (master) directly. node_modules is a junction — never run `npm install`/`npm ci`/`npm dedupe` here.
- Before any build: `npm run verify-deps` MUST print `✓ … resolves the blind-RSA sub-paths` and exit 0.
- Green gate before commit/build: `npm run typecheck` && `npm test` && `npm run lint`, all clean (run from `D:\w\upd\client`).
- The "Stiq." wordmark stays serif (`fonts.serif`). Only the letter/welcome/rules body text switches to the app system sans (drop `fontFamily`).
- Wire caps mirror BOTH `client/src/moderation/organizerConfig.ts` and `issuer/organizer-server.mjs` — keep the two parsers in lockstep (existing discipline).
- Note/welcome `version` is the tuck-away collapse key: it must change only when the text changes, and welcome vs letter versions must differ (welcome prefixed `w`, note prefixed `n`).
- Spawn only Sonnet subagents/workflows at effort ≤ high (per standing directive). Core cross-cutting logic is implemented inline (not delegated).
- Commit per task. APK build is HELD until the user says go.

---

## File Structure

**New files**
- `client/src/app/communityEntry.ts` — per-(slot,cid) first-entry signal (`firstEnteredAt`, `wasFirstEntry`, `recordEntry`, slot switch). Mirrors `dockPrefs.ts`.
- `client/src/app/communityEntry.test.ts` — unit tests for the module.
- `client/src/notifications/readState.test.ts` — unit tests for the new floor + nudge helper.

**Modified — client**
- `client/src/notifications/readState.ts` — `unreadCount(...floor?)` + new `spaceBadge(...)` helper (real unread, else the first-entry nudge).
- `client/src/channels/logPage.ts` — `LogPickRow.unread`; `ResolveLogPageOpts.unreadOf` + `firstEnteredAt`; welcome↔letter selection.
- `client/src/channels/logPage.test.ts` — welcome-window + unread-pick cases.
- `client/src/moderation/organizerConfig.ts` — `LogPageWelcome` type + parse `raw.welcome`.
- `client/src/moderation/organizerConfig.test.ts` — welcome parse cases.
- `client/src/app/AppRuntime.ts` — slot switch + eager load of communityEntry; `communityCid` in the snapshot; record first entry in `enroll()`; `getLogPage` passes `unreadOf` + `firstEnteredAt`.
- `client/src/app/AppShell.tsx` — thread `communityCid` prop.
- `client/App.tsx` — pass `communityCid={snapshot.communityCid}`.
- `client/src/app/screens/MainScreen.tsx` — initial tab + first-entry switch effect (Point 1); badge floor + `spaceBadge` (Point 7); `markSourceSeen` clears nudge (Point 7).
- `client/src/app/screens/LogScreen.tsx` — Point 4 (reopen clip) + Point 5 (serif→sans) + Point 2 (pick unread bubble).

**Modified — issuer (Point 6 authoring)**
- `issuer/organizer-server.mjs` — `sanitizeLogPage` emits `welcome {ver,t,s,b,sig,g,dur}`.
- `issuer/organizer-ui.js` — welcome fields in `loadLogPage`/`publishLogPage`; gradient helpers take an id prefix.
- `issuer/organizer.html` — welcome fieldset (title/sub/body/sig/gradient + duration number+unit).
- `issuer/log_page_test.mjs` (new) — sanitizeLogPage welcome cases (mirrors `log_offer_test.mjs`).

---

## Task 1: `communityEntry.ts` — the first-entry backbone

**Files:**
- Create: `client/src/app/communityEntry.ts`
- Test: `client/src/app/communityEntry.test.ts`

**Interfaces (Produces):**
- `setCommunityEntrySlot(slot: string | undefined, cid: string | undefined): void`
- `ensureCommunityEntryLoaded(): Promise<void>`
- `firstEnteredAt(): number` — persisted first-entry unix secs; `0` = no record (existing/untracked member).
- `wasFirstEntry(): boolean` — true from a `recordEntry` call until the next slot change (drives the land-on-Updates trigger); stable across `recordEntry`'s own write.
- `recordEntry(nowSec: number): void` — set `firstEnteredAt=nowSec` once (idempotent) and flip `wasFirstEntry` true; persist.

- [ ] **Step 1: Write the failing test** (`communityEntry.test.ts`)

```ts
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  setCommunityEntrySlot,
  ensureCommunityEntryLoaded,
  firstEnteredAt,
  wasFirstEntry,
  recordEntry,
} from './communityEntry';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

beforeEach(async () => {
  await AsyncStorage.clear();
  setCommunityEntrySlot(undefined, undefined); // reset module state between tests
});

test('unknown community: no record, not a first entry, floor 0', async () => {
  setCommunityEntrySlot('slotA', 'cidA');
  await ensureCommunityEntryLoaded();
  expect(firstEnteredAt()).toBe(0);
  expect(wasFirstEntry()).toBe(false);
});

test('recordEntry marks first entry, sets the floor, and persists', async () => {
  setCommunityEntrySlot('slotA', 'cidA');
  await ensureCommunityEntryLoaded();
  recordEntry(1000);
  expect(firstEnteredAt()).toBe(1000);
  expect(wasFirstEntry()).toBe(true);
  // A reload of the SAME (slot,cid) sees the stored floor but is no longer a "first" entry.
  setCommunityEntrySlot('slotB', 'cidB'); // move away…
  setCommunityEntrySlot('slotA', 'cidA'); // …and back
  await ensureCommunityEntryLoaded();
  expect(firstEnteredAt()).toBe(1000);
  expect(wasFirstEntry()).toBe(false);
});

test('recordEntry is idempotent (never moves the floor)', async () => {
  setCommunityEntrySlot('slotA', 'cidA');
  await ensureCommunityEntryLoaded();
  recordEntry(1000);
  recordEntry(2000);
  expect(firstEnteredAt()).toBe(1000);
});

test('keys are namespaced per (slot,cid)', async () => {
  setCommunityEntrySlot('slotA', 'cidA');
  await ensureCommunityEntryLoaded();
  recordEntry(1000);
  setCommunityEntrySlot('slotA', 'cidB'); // same account, different community
  await ensureCommunityEntryLoaded();
  expect(firstEnteredAt()).toBe(0); // cidB has its own record
  expect(wasFirstEntry()).toBe(false);
});
```

- [ ] **Step 2: Run it, expect failure** — `npm test -- communityEntry` → FAIL (module not found).

- [ ] **Step 3: Implement** (`communityEntry.ts`)

```ts
/**
 * Per-(account, community) first-entry signal — the one timestamp that powers the Updates tab's
 * first-run behavior: land on Updates (Point 1), the welcome countdown (Point 6), and the
 * hide-pre-join-history + "1" newcomer nudge (Point 7).
 *
 * `firstEnteredAt` is written ONCE, at the JOIN/ENROLL moment (AppRuntime.enroll) — never on a cold
 * start or a community switch. So an already-joined member (no record) reads 0, and every new
 * behavior keyed on it is a clean no-op: no redirect, no welcome, no history clamp. Only a genuine
 * new join sets it to `now`.
 *
 * Mirrors dockPrefs.ts: in-memory mirror loaded once (synchronous reads before first paint —
 * AppRuntime.loadWorkspaceState switches the slot+cid and eagerly loads it), async best-effort
 * writes, keys namespaced per account (KeyRing slot) AND community (cid).
 */
import AsyncStorage from '@react-native-async-storage/async-storage';

const ENTERED_KEY = 'stiq.community.enteredAt';

let _slot: string | undefined;
let _cid: string | undefined;
const keyFor = (): string => `${ENTERED_KEY}.${_slot ?? 'g'}.${_cid ?? 'g'}`;

let _loaded = false;
let _enteredAt = 0;
/** True only for the activation that JUST recorded a first entry — stable across recordEntry's own
 *  write, reset when the (slot,cid) changes. Drives MainScreen's land-on-Updates trigger. */
let _wasFirst = false;

/** Switch the active (account, community); drops the mirror so the next access reloads. */
export function setCommunityEntrySlot(slot: string | undefined, cid: string | undefined): void {
  if (slot === _slot && cid === _cid) return;
  _slot = slot;
  _cid = cid;
  _loaded = false;
  _enteredAt = 0;
  _wasFirst = false;
}

/** Load persisted state into memory once. Safe to await repeatedly. */
export async function ensureCommunityEntryLoaded(): Promise<void> {
  if (_loaded) return;
  _loaded = true;
  try {
    const raw = await AsyncStorage.getItem(keyFor());
    const n = raw ? Number(raw) : 0;
    _enteredAt = Number.isFinite(n) && n > 0 ? n : 0;
  } catch {
    _enteredAt = 0;
  }
}

/** First-entry unix seconds; 0 = no record (an existing/untracked member). Synchronous — call after load. */
export function firstEnteredAt(): number {
  return _enteredAt;
}

/** Whether THIS activation is the community's first-ever entry. Synchronous — call after load. */
export function wasFirstEntry(): boolean {
  return _wasFirst;
}

/** Record the first entry once (join/enroll). No-op if already recorded. */
export function recordEntry(nowSec: number): void {
  _wasFirst = true;
  if (_enteredAt > 0 || !(nowSec > 0)) return;
  _enteredAt = nowSec;
  AsyncStorage.setItem(keyFor(), String(nowSec)).catch(() => {
    /* best effort — the in-memory mirror already updated */
  });
}
```

- [ ] **Step 4: Run tests** — `npm test -- communityEntry` → PASS.
- [ ] **Step 5: Commit** — `feat(updates): per-community first-entry signal (communityEntry)`

---

## Task 2: readState floor + `spaceBadge` nudge helper

**Files:**
- Modify: `client/src/notifications/readState.ts`
- Test: `client/src/notifications/readState.test.ts`

**Interfaces:**
- Consumes: `lastSeen`, `markSeen` (existing).
- Produces:
  - `unreadCount(sourceId, msgs, selfPubkey?, floor?)` — `since = max(lastSeen(sourceId), floor ?? 0)`.
  - `spaceBadge(sourceId, msgs, selfPubkey, floor): number` — real unread; else `1` when `floor>0 && lastSeen(sourceId) < floor` (first-entry nudge); else `0`.

**Point-7 semantics (why this shape):** `floor` = the community's `firstEnteredAt()`. Messages older than the join moment never count (robust to history that streams in AFTER join). A freshly-joined space shows `1` (nudge) until opened; opening advances `lastSeen ≥ floor` (Task 4) which clears the nudge even for an empty space; real post-join messages then accrue normally.

- [ ] **Step 1: Write the failing test** (`readState.test.ts`)

```ts
import AsyncStorage from '@react-native-async-storage/async-storage';
import {unreadCount, spaceBadge, markSeen, chSeenId, setNotifReadSlot, ensureReadStateLoaded} from './readState';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

const msg = (created_at: number, pubkey = 'other') => ({created_at, pubkey});

beforeEach(async () => {
  await AsyncStorage.clear();
  setNotifReadSlot('t' + Math.random()); // fresh per-test slot
  await ensureReadStateLoaded();
});

test('floor hides pre-join history', () => {
  const id = chSeenId('c1');
  const msgs = [msg(100), msg(200), msg(900)]; // 100/200 are pre-join
  expect(unreadCount(id, msgs, 'me', 500)).toBe(1); // only the 900
});

test('floor default 0 preserves legacy counting', () => {
  const id = chSeenId('c2');
  expect(unreadCount(id, [msg(100), msg(200)], 'me')).toBe(2);
});

test('spaceBadge nudges 1 when no post-join unread and never opened', () => {
  const id = chSeenId('c3');
  expect(spaceBadge(id, [msg(100)], 'me', 500)).toBe(1); // history-only → nudge
});

test('spaceBadge shows the real count once post-join messages arrive', () => {
  const id = chSeenId('c4');
  expect(spaceBadge(id, [msg(100), msg(700), msg(800)], 'me', 500)).toBe(2);
});

test('opening (lastSeen >= floor) clears the nudge', async () => {
  const id = chSeenId('c5');
  await markSeen(id, 500); // opened, no newer messages
  expect(spaceBadge(id, [msg(100)], 'me', 500)).toBe(0);
});

test('floor 0 (existing member) never nudges', () => {
  const id = chSeenId('c6');
  expect(spaceBadge(id, [], 'me', 0)).toBe(0);
});
```

- [ ] **Step 2: Run it, expect failure** — `spaceBadge` not exported.

- [ ] **Step 3: Implement** — replace `unreadCount` and add `spaceBadge` in `readState.ts`:

```ts
/**
 * Unread count for a source: messages newer than the seen watermark, excluding the viewer's own.
 * `floor` clamps the lower bound (a community's first-entry timestamp, Point 7) so history posted
 * before the member joined never counts — even if it streams in after the fact. Default 0 keeps
 * the legacy behavior for every caller that doesn't pass one.
 */
export function unreadCount(
  sourceId: string,
  msgs: ReadonlyArray<{created_at: number; pubkey: string}>,
  selfPubkey?: string | null,
  floor = 0,
): number {
  const since = Math.max(lastSeen(sourceId), floor);
  let n = 0;
  for (const m of msgs) {
    if (m.created_at > since && m.pubkey !== selfPubkey) n++;
  }
  return n;
}

/**
 * Badge for a community space: the real post-join unread count, or — on first community entry, for a
 * space the member hasn't opened yet — a single "1" newcomer nudge (Point 7). `floor` is the
 * community's firstEnteredAt(): 0 for an established member disables the nudge entirely. Opening a
 * space advances lastSeen to >= floor (see MainScreen.markSourceSeen), which clears the nudge.
 */
export function spaceBadge(
  sourceId: string,
  msgs: ReadonlyArray<{created_at: number; pubkey: string}>,
  selfPubkey: string | null | undefined,
  floor: number,
): number {
  const real = unreadCount(sourceId, msgs, selfPubkey, floor);
  if (real > 0) return real;
  return floor > 0 && lastSeen(sourceId) < floor ? 1 : 0;
}
```

- [ ] **Step 4: Run tests** — `npm test -- readState` → PASS.
- [ ] **Step 5: Commit** — `feat(updates): unread floor + first-entry nudge (spaceBadge)`

---

## Task 3: organizerConfig — parse the `welcome` block

**Files:**
- Modify: `client/src/moderation/organizerConfig.ts`
- Test: `client/src/moderation/organizerConfig.test.ts`

**Interfaces (Produces):**
- `interface LogPageWelcome { version: string; title?: string; subline?: string; body: string; signature?: string; gradient?: GradientSpec | null; durSecs: number }`
- `LogPageDoc.welcome?: LogPageWelcome`
- Wire: `welcome: {ver,t,s,b,sig,g,dur}` where `dur` = seconds. Effective version = `w`-prefixed content hash folded with wire ver (mirrors the note).

- [ ] **Step 1: Write failing tests** — add to `organizerConfig.test.ts` (mirror the existing note cases):

```ts
test('parses a welcome block with duration', () => {
  const store = makeStoreWithLogPage({
    welcome: {b: 'Welcome aboard!', t: 'Hello', dur: 172800},
  });
  const doc = currentLogPage(store, ORG_NPUB)!;
  expect(doc.welcome?.body).toBe('Welcome aboard!');
  expect(doc.welcome?.title).toBe('Hello');
  expect(doc.welcome?.durSecs).toBe(172800);
  expect(doc.welcome?.version.startsWith('w')).toBe(true);
});

test('welcome absent body → no welcome', () => {
  const store = makeStoreWithLogPage({welcome: {t: 'Hi'}});
  expect(currentLogPage(store, ORG_NPUB)!.welcome).toBeUndefined();
});

test('welcome version differs from the note version for the same text', () => {
  const store = makeStoreWithLogPage({note: {b: 'X'}, welcome: {b: 'X', dur: 3600}});
  const doc = currentLogPage(store, ORG_NPUB)!;
  expect(doc.welcome?.version).not.toBe(doc.note?.version);
});
```

> Reuse/extend the file's existing helper for building a `stiq:log-page` event (grep the test for how it stamps `note`); if none is factored, publish a kind-30078 event with `d=stiq:log-page` and `content=JSON.stringify({...})`.

- [ ] **Step 2: Run it, expect failure.**

- [ ] **Step 3: Implement** in `organizerConfig.ts`:

Add the welcome version helper next to `noteVersionOf` (line ~670):
```ts
/** Welcome collapse-key hash — `w`-prefixed so it can never collide with a note version (`n`). */
function welcomeVersionOf(body: string): string {
  let h = 5381;
  for (let i = 0; i < body.length; i++) h = ((h << 5) + h + body.charCodeAt(i)) >>> 0;
  return `w${h.toString(16)}`;
}
```

Add the cap + type (near `MAX_LOG_NOTE_BODY` and `LogPageNote`):
```ts
export const MAX_LOG_WELCOME_BODY = 2000;

/** The organizer's welcome message — shown to a member for `durSecs` from their first entry, then
 *  replaced by the latest note (Point 6). Same shape as the note; its own `version` keys the
 *  tuck-away contract so the welcome→letter hand-off auto-reopens a tucked card (Point 3). */
export interface LogPageWelcome {
  version: string;
  title?: string;
  subline?: string;
  body: string;
  signature?: string;
  gradient?: GradientSpec | null;
  /** How long the welcome lasts from the member's first entry, in seconds. */
  durSecs: number;
}
```

Add `welcome?: LogPageWelcome;` to `LogPageDoc`.

In `currentLogPage`, after the note block (line ~718), parse the welcome:
```ts
// Welcome — same shape as the note, plus a duration; hidden entirely when there's no body.
let welcome: LogPageWelcome | undefined;
const welRaw = raw.welcome && typeof raw.welcome === 'object' ? (raw.welcome as Record<string, unknown>) : undefined;
const welBody = typeof welRaw?.b === 'string' ? welRaw.b.trim().slice(0, MAX_LOG_WELCOME_BODY) : '';
if (welBody) {
  const welSig = shortText(welRaw?.sig, 80);
  const welWireVer = shortText(welRaw?.ver, 64);
  const welContentVer = welcomeVersionOf(`${welBody}\u0000${welSig ?? ''}`);
  const durRaw = num(welRaw?.dur);
  welcome = {
    version: welWireVer ? `${welWireVer}~${welContentVer}` : welContentVer,
    title: shortText(welRaw?.t),
    subline: shortText(welRaw?.s),
    body: welBody,
    signature: welSig,
    gradient: typeof welRaw?.g === 'string' && welRaw.g ? decodeGradient(welRaw.g) : undefined,
    durSecs: durRaw && durRaw > 0 ? durRaw : 0,
  };
}
```

Add `welcome,` to the returned object (line ~800).

- [ ] **Step 4: Run tests** — `npm test -- organizerConfig` → PASS.
- [ ] **Step 5: Commit** — `feat(updates): parse organizer welcome block (client)`

---

## Task 4: logPage — welcome window + pick unread

**Files:**
- Modify: `client/src/channels/logPage.ts`
- Test: `client/src/channels/logPage.test.ts`

**Interfaces:**
- Consumes: `LogPageDoc.welcome` (Task 3), `LogPageWelcome`.
- Produces:
  - `LogPickRow.unread?: number`
  - `ResolveLogPageOpts.firstEnteredAt?: number` (secs) and `unreadOf?: (ref: string, type: 'channel' | 'group') => number`.
  - Welcome↔letter selection: the resolved `hearth.note` is the welcome while `nowSec < firstEnteredAt + welcome.durSecs` (tracked members only), else the latest note; welcome is the fallback only for tracked members with no note.

- [ ] **Step 1: Write failing tests** — add to `logPage.test.ts`:

```ts
const baseOpts = {channels: [], groups: [], nowMs: 10_000 * 1000};

test('welcome shows inside the window for a tracked member', () => {
  const doc = {...emptyDoc(), note: {version: 'n1', body: 'Letter'}, welcome: {version: 'w1', body: 'Welcome', durSecs: 3600}};
  const h = resolveLogPage(doc, {...baseOpts, firstEnteredAt: 9000, nowMs: 9500 * 1000});
  expect(h.note?.body).toBe('Welcome');
  expect(h.note?.version).toBe('w1');
});

test('after the window the letter takes over (auto-reopens: different version)', () => {
  const doc = {...emptyDoc(), note: {version: 'n1', body: 'Letter'}, welcome: {version: 'w1', body: 'Welcome', durSecs: 3600}};
  const h = resolveLogPage(doc, {...baseOpts, firstEnteredAt: 1000, nowMs: 9000 * 1000});
  expect(h.note?.body).toBe('Letter');
});

test('untracked member (firstEnteredAt 0) never sees the welcome', () => {
  const doc = {...emptyDoc(), note: {version: 'n1', body: 'Letter'}, welcome: {version: 'w1', body: 'Welcome', durSecs: 3600}};
  const h = resolveLogPage(doc, {...baseOpts, firstEnteredAt: 0});
  expect(h.note?.body).toBe('Letter');
});

test('welcome stays when there is no letter yet (tracked, in window)', () => {
  const doc = {...emptyDoc(), welcome: {version: 'w1', body: 'Welcome', durSecs: 3600}};
  const h = resolveLogPage(doc, {...baseOpts, firstEnteredAt: 9000, nowMs: 9500 * 1000});
  expect(h.note?.body).toBe('Welcome');
});

test('pick carries an unread count from unreadOf', () => {
  const doc = {...emptyDoc(), picks: [{ref: 'c1', type: 'channel' as const}]};
  const h = resolveLogPage(doc, {...baseOpts, unreadOf: ref => (ref === 'c1' ? 3 : 0)});
  expect(h.picks[0]?.unread).toBe(3);
});
```

> `emptyDoc()`: reuse the test's existing doc factory (grep `showPeople` in the test) or inline `{note: undefined, rules: undefined, picks: [], people: [], copy: {}, showPeople: true, aurora: true, updatedAt: 0}`.

- [ ] **Step 2: Run it, expect failure.**

- [ ] **Step 3: Implement** in `logPage.ts`:

Add to `LogPickRow`: `unread?: number;`

Add to `ResolveLogPageOpts`:
```ts
  /** The member's first-entry timestamp for THIS community (secs), 0 if untracked. Gates the welcome
   *  window (Point 6) and the pick nudge floor (Point 7). */
  firstEnteredAt?: number;
  /** Live unread count for a picked space, already floor-clamped + nudged by the caller (Point 2). */
  unreadOf?: (ref: string, type: 'channel' | 'group') => number;
```

Replace the note-building block (lines ~191-211) so it selects welcome vs letter. Factor a builder:
```ts
  // Choose the active card: the welcome inside its per-member window, else the latest note. The
  // welcome is a fallback (no note yet) ONLY for a tracked entrant — an untracked/established member
  // never sees it. Its distinct version means the welcome→letter hand-off auto-reopens a tucked card.
  const enteredAt = opts.firstEnteredAt ?? 0;
  const tracked = enteredAt > 0;
  const nowSec = Math.floor(opts.nowMs / 1000);
  const welcomeActive = tracked && !!doc.welcome && nowSec < enteredAt + doc.welcome.durSecs;
  const noteSource = welcomeActive
    ? doc.welcome
    : doc.note ?? (tracked ? doc.welcome : undefined);

  let note: LogNoteData | undefined;
  if (noteSource) {
    const orgName = opts.organizer?.name?.trim();
    const orgNpub = opts.organizer?.pubkey ? safeNpubEncode(opts.organizer.pubkey) : '';
    const derivedTitle = (orgName
      ? `${welcomeActive ? 'A welcome from' : 'A note from'} ${orgName}`
      : `${welcomeActive ? 'A welcome from the organizer' : 'A note from the organizer'}`
    ).slice(0, MAX_LOG_TEXT);
    note = {
      version: noteSource.version,
      title: noteSource.title ?? derivedTitle,
      subline:
        noteSource.subline ??
        `started this community${orgNpub ? ` · ${shortenNpub(orgNpub, {lead: 12, tail: 4})}` : ''}`,
      body: noteSource.body,
      signature: noteSource.signature,
      gradient: noteSource.gradient ?? opts.organizer?.gradient ?? null,
      seed: opts.organizer?.pubkey ?? 'organizer',
    };
  }
```

(`LogPageWelcome` and `LogPageNote` share `{version,title?,subline?,body,signature?,gradient?}`, so the builder reads both.)

In the picks map (line ~239), add `unread`:
```ts
  const picks: LogPickRow[] = rows.map(row => {
    const cfg = cfgByRef.get(row.ref);
    const count = cfg ? opts.memberCountOf?.(row.ref, cfg.type) : undefined;
    const unread = cfg ? opts.unreadOf?.(row.ref, cfg.type) : undefined;
    return {
      ...row,
      blurb: cfg?.blurb,
      chip: cfg?.chip ?? KIND_CHIP[row.kind],
      membersLabel: count != null ? `${count} member${count === 1 ? '' : 's'}` : undefined,
      unread: unread && unread > 0 ? unread : undefined,
    };
  });
```

Import `LogPageWelcome` in the type import from organizerConfig (add to the existing `import {...}`).

- [ ] **Step 4: Run tests** — `npm test -- logPage` → PASS.
- [ ] **Step 5: Commit** — `feat(updates): welcome window + pick unread in resolveLogPage`

---

## Task 5: AppRuntime + AppShell + App.tsx wiring

**Files:**
- Modify: `client/src/app/AppRuntime.ts`
- Modify: `client/src/app/AppShell.tsx`
- Modify: `client/App.tsx`

**Interfaces:**
- Consumes: `communityEntry` (Task 1), `spaceBadge`/`unreadCount` (Task 2), `firstEnteredAt` (Task 1), `resolveLogPage` opts (Task 4).
- Produces: `AppSnapshot.communityCid: string | null`; `getLogPage()` picks carry live unread; first entry recorded in `enroll()`.

- [ ] **Step 1: Imports** in `AppRuntime.ts` (near the dockPrefs import, line ~533, and readState import):
```ts
import {
  setCommunityEntrySlot,
  ensureCommunityEntryLoaded,
  firstEnteredAt,
  recordEntry,
} from './communityEntry';
import {lastSeen, chSeenId, grpSeenId, spaceBadge} from '../notifications/readState';
```
(Check the existing readState import line and extend it rather than duplicating.)

- [ ] **Step 2: Slot switch + eager load** — in `loadWorkspaceState`, right after the dockPrefs block (line ~2659):
```ts
    // Per-(account, community) first-entry signal — eager-loaded here so MainScreen's initial tab
    // and getLogPage's welcome window read it synchronously on first paint (Points 1/6/7). The
    // ENTRY itself is recorded only by enroll() (a genuine join), never by a cold start/switch.
    setCommunityEntrySlot(slotId, cid);
    await ensureCommunityEntryLoaded();
```

- [ ] **Step 3: Record first entry on join** — in `enroll()`, immediately after `await this.loadWorkspaceState();` (line ~10359):
```ts
    // Point 1/6/7: this is the member's first-ever entry into THIS community (first-run enrollment
    // OR an add-mode join). Stamp it now so MainScreen lands on Updates, the welcome countdown
    // starts, and pre-join history stays out of the unread counts. loadWorkspaceState above already
    // pointed communityEntry at this (slot, cid).
    recordEntry(Math.floor(Date.now() / 1000));
```

- [ ] **Step 4: `communityCid` in the snapshot** — add to the `AppSnapshot` interface (near `communityName`, line ~837):
```ts
  /** The active community id (relay-derived). Lets MainScreen re-fire first-entry on a switch. */
  communityCid: string | null;
```
Set it at BOTH real return sites (after `communityName`, lines ~5470 and ~5531) and in `buildIdleSnapshot`:
```ts
      communityCid: this.activeCid ?? null,
```

- [ ] **Step 5: getLogPage unread + floor** — in `getLogPage()` (line ~5360), add to the `resolveLogPage` opts:
```ts
      firstEnteredAt: firstEnteredAt(),
      unreadOf: (ref, type) => {
        const sourceId = type === 'group' ? grpSeenId(ref) : chSeenId(ref);
        const msgs = type === 'group' ? this.getGroupMessages(ref) : channelMessages(this.deps.store, ref);
        return spaceBadge(sourceId, msgs, this.myPubkey ?? undefined, firstEnteredAt());
      },
```
(`channelMessages` is already imported at line 244; `getGroupMessages` is an existing method — see App.tsx:3611. Keep `nowMs: Date.now()` as-is; the welcome window reads it.)

- [ ] **Step 6: Thread `communityCid` prop** — `AppShell.tsx`: add `communityCid` to the props type and pass `communityCid={props.communityCid}` down to `MainScreen` (mirror `communityName`, line ~480 / render site). `App.tsx`: on the AppShell/MainScreen element, pass `communityCid={snapshot.communityCid}` (mirror `communityName`).

- [ ] **Step 7: Verify** — `npm run typecheck` → clean. Existing `AppRuntime.test.ts` snapshots may need the new field; add `communityCid: null` / expect it where a snapshot is asserted (grep the test for `communityName`).

- [ ] **Step 8: Commit** — `feat(updates): runtime wiring — first-entry record, communityCid, live pick unread`

---

## Task 6: MainScreen — land on Updates + badge floor/nudge

**Files:**
- Modify: `client/src/app/screens/MainScreen.tsx`

**Interfaces:**
- Consumes: `communityEntry` (`firstEnteredAt`, `wasFirstEntry`), `spaceBadge` (Task 2), `communityCid` prop (Task 5).

- [ ] **Step 1: Import**
```ts
import {firstEnteredAt, wasFirstEntry} from '../communityEntry';
import {spaceBadge} from '../../notifications/readState'; // extend existing readState import
```
Add `communityCid` to `MainScreenProps` (`communityCid?: string | null`).

- [ ] **Step 2: Point 1 — initial tab** — change line 858:
```ts
  // First-ever entry into a community lands on Updates (the only time Stiq overrides the member's
  // last tab); every later launch/switch restores whatever they left on. communityEntry is
  // eager-loaded in loadWorkspaceState, so this synchronous read is accurate at mount.
  const [tab, setTab] = useState<Tab>(() => (wasFirstEntry() ? 'log' : dockDefaultTab()));
```

- [ ] **Step 3: Point 1 — re-fire on switch** — add near the other tab effects (after line ~2534). MainScreen persists across community switches, so a fresh community activated via the switcher must also land on Updates:
```ts
  // A community SWITCH keeps MainScreen mounted, so the mount initializer above can't catch a fresh
  // join reached from inside the app. When the active community changes to one whose first entry was
  // just recorded (add-mode join), jump to Updates once. A normal return-switch leaves the tab alone.
  const firstEntryCidRef = useRef(communityCid);
  useEffect(() => {
    if (communityCid && communityCid !== firstEntryCidRef.current) {
      firstEntryCidRef.current = communityCid;
      if (wasFirstEntry()) setTab('log');
    }
  }, [communityCid]);
```

- [ ] **Step 4: Point 7 — badge floor/nudge** — replace the two unread computations:
  - line 4413 (`channelRow`): `unread: spaceBadge(chSeenId(c.id), msgs, me, firstEnteredAt()),`
  - line 4441 (`groupRow`): `unread: spaceBadge(grpSeenId(g.id), msgs, me, firstEnteredAt()),`
  (Leave the DM row unchanged — Point 7 is community spaces only.) Note `items` is a `useMemo`; `firstEnteredAt()` is a stable module read within the current community, so no dep change is required, but add a comment noting the read is intentional.

- [ ] **Step 5: Point 7 — opening clears the nudge** — update `markSourceSeen` (line 1146) so opening advances the watermark to at least the floor, clearing the nudge even for an empty space:
```ts
  const markSourceSeen = useCallback((sourceId: string, msgs: Event[]): void => {
    const newest = msgs.reduce((max, m) => (m.created_at > max ? m.created_at : max), 0);
    const to = Math.max(newest, firstEnteredAt());
    if (to > 0) void markSeen(sourceId, to).then(adv => { if (adv) setReadVersion(v => v + 1); });
  }, []);
```

- [ ] **Step 6: Verify** — `npm run typecheck` clean; run `npm test -- MainScreen` (the storeVersions/spaceEmbed suites) → PASS. Add `communityCid` to any MainScreen test harness that type-errors (optional prop, so likely none).

- [ ] **Step 7: Commit** — `feat(updates): land on Updates on first entry + first-entry space nudges`

---

## Task 7: LogScreen — Point 4 (reopen clip) + Point 5 (serif→sans)

**Files:**
- Modify: `client/src/app/screens/LogScreen.tsx`

**Point 4 root cause (verified):** `tuckText`/`rulesToggleText` nest the chevron in a child `<Text>` and never clip; `noteStripReopen` inlines `⌄` in a template string and clips mid-word on Android. Match the working idiom.

- [ ] **Step 1: Fix the collapsed strip** (`CollapsedNoteStrip`, line 558):
```tsx
        <Text style={s.noteStripReopen} numberOfLines={1}>
          {hearth.copy.reopenLabel}
          <Text style={s.noteStripReopenChevron}>{'  ⌄'}</Text>
        </Text>
```
Styles (line ~1485):
```ts
  noteStripReopen: {flexShrink: 0, color: colors.textMuted, fontSize: 11.5},
  noteStripReopenChevron: {fontSize: 11, color: colors.textMuted},
```

**Point 5:** the letter reads as a letter in the app's own sans (drop `fontFamily: fonts.serif` on the four letter styles; keep sizes). The "Stiq." wordmark elsewhere is untouched.

- [ ] **Step 2: Drop serif from the four letter styles** — `noteTitle` (line 1407), `noteBody` (1423), `noteSignature` (1431), `rulesBody` (1457): remove the `fontFamily: fonts.serif,` line from each. Keep everything else.

- [ ] **Step 3: Fix the stale comments** — update the "one serif voice"/"the one serif body on the surface" comments (lines ~498, ~1402-1405, ~1447) to reflect the app-font letter. If `fonts` becomes unused after the edit, drop its import (line 67); if still used elsewhere, keep it. (Verify with `npm run lint`.)

- [ ] **Step 4: Verify** — `npm run typecheck` && `npm run lint` clean.
- [ ] **Step 5: Commit** — `fix(updates): un-clip "reopen" + letter uses the app font`

---

## Task 8: LogScreen — Point 2 pick unread bubble (frontend-design)

**Files:**
- Modify: `client/src/app/screens/LogScreen.tsx`

**REQUIRED SUB-SKILL: superpowers:frontend-design** — the bubble must sit neatly on the warm, gradient-bordered hearth (a compact count pill by the chevron/name row), not the flat Spaces-list badge dropped in as-is.

- [ ] **Step 1: Render the bubble** in `PickCard` (line 566). The pick row is `[avatar][pickBody: nameRow + blurb + members][chevron]`. Place a count pill on the name row (right of the chip) or immediately left of the chevron. Example (name-row placement):
```tsx
        <View style={s.pickNameRow}>
          <Text style={s.pickName} numberOfLines={1}>{pick.name}</Text>
          {pick.unread ? (
            <View style={s.pickUnread}>
              <Text style={s.pickUnreadText}>{pick.unread > 99 ? '99+' : pick.unread}</Text>
            </View>
          ) : null}
          <View style={s.pickChip}><Text style={s.pickChipText}>{pick.chip}</Text></View>
        </View>
```
Update the `accessibilityLabel` to include the unread count when present.

- [ ] **Step 2: Style the bubble** — add `pickUnread`/`pickUnreadText` styles per frontend-design (warm accent fill, ~18px min, centered, `fontSize` ~10.5, bold). Keep it visually consistent with the hearth (not a raw copy of MainScreen `unreadBadge`).

- [ ] **Step 3: Verify** — `npm run typecheck` && `npm run lint` clean.
- [ ] **Step 4: Commit** — `feat(updates): live unread bubble on picked channels`

---

## Task 9: Issuer — author the welcome (end-to-end)

**Files:**
- Modify: `issuer/organizer-server.mjs`
- Modify: `issuer/organizer-ui.js`
- Modify: `issuer/organizer.html`
- Create: `issuer/log_page_test.mjs`

**Interfaces:** Wire `welcome: {ver,t,s,b,sig,g,dur}` (`dur` = seconds); `ver` server-managed (`w` + now on text/sig change), mirroring the note.

- [ ] **Step 1: Write the failing server test** (`log_page_test.mjs`, mirror `log_offer_test.mjs`; import `sanitizeLogPage`). Since `sanitizeLogPage` isn't exported yet, first export it (or a small pure wrapper) from `organizer-server.mjs` the way `log-offer.mjs` split its pure helpers — or add a thin `export function sanitizeLogPage` re-export guarded so booting the server isn't required. Tests:
```js
import assert from 'node:assert';
import {sanitizeLogPage} from './organizer-server.mjs'; // add the export
// welcome present with duration
let doc = sanitizeLogPage({welcome: {b: 'Hi there', t: 'Hello', durN: 2, durU: 'days'}}, null);
assert.equal(doc.welcome.b, 'Hi there');
assert.equal(doc.welcome.dur, 172800);
assert.ok(doc.welcome.ver.startsWith('w'));
// unchanged text keeps the version; changed text bumps it
const doc2 = sanitizeLogPage({welcome: {b: 'Hi there', durN: 2, durU: 'days'}}, doc);
assert.equal(doc2.welcome.ver, doc.welcome.ver);
const doc3 = sanitizeLogPage({welcome: {b: 'Changed', durN: 2, durU: 'days'}}, doc);
assert.notEqual(doc3.welcome.ver, doc.welcome.ver);
// absent body → no welcome
assert.equal(sanitizeLogPage({welcome: {t: 'x'}}, null).welcome, undefined);
console.log('log_page_test ok');
```
Run: `node issuer/log_page_test.mjs` → FAIL (no export / no welcome handling).

- [ ] **Step 2: Server** — in `sanitizeLogPage` (after the note block, line ~1003):
```js
  // Welcome message — same shape as the note plus a duration (Point 6). `ver` is `w`-prefixed and
  // server-managed: it bumps only when the welcome text/signature changes, so an unrelated edit
  // never re-expands a member's tucked welcome, and it can never collide with a note version.
  const welB = typeof body?.welcome?.b === 'string' ? body.welcome.b.trim().slice(0, MAX_LOG_NOTE_BODY) : '';
  if (welB) {
    const welSig = logText(body?.welcome?.sig, 80);
    const prevWelB = typeof prev?.welcome?.b === 'string' ? prev.welcome.b : '';
    const prevWelSig = typeof prev?.welcome?.sig === 'string' ? prev.welcome.sig : '';
    let welVer = logText(prev?.welcome?.ver, 64);
    if (!welVer || welB !== prevWelB || welSig !== prevWelSig) welVer = 'w' + now;
    const durN = Number(body?.welcome?.durN);
    const unit = body?.welcome?.durU === 'hours' ? 3600 : 86400; // default days
    const dur = Number.isFinite(durN) && durN > 0 ? Math.min(Math.round(durN * unit), 365 * 86400) : 86400;
    const welcome = {ver: welVer, b: welB, dur};
    const wt = logText(body?.welcome?.t); if (wt) welcome.t = wt;
    const ws = logText(body?.welcome?.s); if (ws) welcome.s = ws;
    if (welSig) welcome.sig = welSig;
    const wg = typeof body?.welcome?.g === 'string' ? body.welcome.g.trim() : '';
    if (/^[LR]\d{0,3}:[0-9a-fA-F]{3,6}(,[0-9a-fA-F]{3,6}){1,2}$/.test(wg)) welcome.g = wg.slice(0, MAX_FEATURED_GRADIENT);
    doc.welcome = welcome;
  }
```
Export `sanitizeLogPage` (add to the module's exports so the test can import it).

- [ ] **Step 3: HTML** (`organizer.html`) — add a "Welcome message" fieldset just after the note fieldset (~line 743, before the gradient block or as a sibling section). Fields, mirroring the note markup:
```html
  <label>Welcome title <span class="hint">(optional)</span></label>
  <input type="text" id="lp-wel-title" placeholder="Welcome!" style="width:100%;height:36px;padding:0 11px;font-size:13px">
  <label>Welcome sub-line <span class="hint">(optional)</span></label>
  <input type="text" id="lp-wel-sub" placeholder="glad you're here" style="width:100%;height:36px;padding:0 11px;font-size:13px">
  <label>Welcome body</label>
  <textarea id="lp-wel-body" rows="6" placeholder="Welcome to the community…" style="width:100%;padding:11px;font-size:13px;font-family:inherit;line-height:1.5;resize:vertical"></textarea>
  <label>Welcome signature <span class="hint">(optional)</span></label>
  <input type="text" id="lp-wel-sig" placeholder="— the organizers" style="width:260px;height:36px;padding:0 11px;font-size:13px">
  <label>Shows for
    <input type="number" id="lp-wel-dur-n" min="1" value="2" style="width:70px;height:34px;padding:0 8px;font-size:13px">
    <select id="lp-wel-dur-u" style="height:34px;padding:0 10px;font-size:13px;background:var(--surf);border:1px solid var(--bdr);color:var(--tx);border-radius:6px">
      <option value="days">days</option>
      <option value="hours">hours</option>
    </select>
    from each member's first entry, then the latest note takes over.
  </label>
```
(Optional gradient picker for the welcome may be added by parameterizing `lpGradToControls`/`lpGradFromControls` with an id prefix; if omitted, the welcome inherits the organizer's identity gradient client-side — acceptable v1.)

- [ ] **Step 4: UI** (`organizer-ui.js`) — in `loadLogPage` (after the note fields, line ~1159):
```js
  var wel = d.welcome || {};
  document.getElementById('lp-wel-title').value = wel.t || '';
  document.getElementById('lp-wel-sub').value = wel.s || '';
  document.getElementById('lp-wel-body').value = wel.b || '';
  document.getElementById('lp-wel-sig').value = wel.sig || '';
  var durSecs = Number(wel.dur) || 0;
  if (durSecs && durSecs % 86400 === 0) { document.getElementById('lp-wel-dur-n').value = durSecs / 86400; document.getElementById('lp-wel-dur-u').value = 'days'; }
  else if (durSecs) { document.getElementById('lp-wel-dur-n').value = Math.round(durSecs / 3600); document.getElementById('lp-wel-dur-u').value = 'hours'; }
```
In `publishLogPage` (add to the posted `body`, after `note`):
```js
    welcome: {
      t: document.getElementById('lp-wel-title').value,
      s: document.getElementById('lp-wel-sub').value,
      b: document.getElementById('lp-wel-body').value,
      sig: document.getElementById('lp-wel-sig').value,
      durN: document.getElementById('lp-wel-dur-n').value,
      durU: document.getElementById('lp-wel-dur-u').value,
    },
```

- [ ] **Step 5: Run tests** — `node issuer/log_page_test.mjs` → `log_page_test ok`. Also re-run `node issuer/log_offer_test.mjs` to confirm nothing regressed.
- [ ] **Step 6: Commit** — `feat(organizer): author the Updates welcome message (dur + versioned)`

---

## Task 10: Point 3 verification + full green gate

**Point 3 falls out of the version-keyed dismissal:** the server bumps the note `ver` only on text change (auto-reopens a tucked letter), and welcome vs letter carry distinct versions (welcome→letter transition auto-reopens). No new code; add one guard test and verify on device.

- [ ] **Step 1: Guard test** — in `organizerConfig.test.ts`, assert a changed note body yields a changed `version` (if not already covered) and that welcome/note versions never collide (covered in Task 3). 
- [ ] **Step 2: Full gate** — from `D:\w\upd\client`: `npm run verify-deps` && `npm run typecheck` && `npm test` && `npm run lint`, all clean.
- [ ] **Step 3: Commit** — `test(updates): version-keyed reopen guard` (if any test added).

---

## Self-Review checklist (run before execution handoff)

- **Point 1** → Task 5 (record on enroll, communityCid) + Task 6 (initial tab + switch effect). ✓
- **Point 2** → Task 4 (unreadOf/LogPickRow.unread) + Task 5 (getLogPage unreadOf) + Task 8 (bubble). ✓
- **Point 3** → Task 3/Task 4 distinct versions + Task 10 guard. ✓
- **Point 4** → Task 7 Step 1. ✓
- **Point 5** → Task 7 Step 2-3. ✓
- **Point 6** → Task 3 (parse) + Task 4 (window) + Task 9 (author). ✓
- **Point 7** → Task 2 (floor+nudge) + Task 5 (getLogPage floor) + Task 6 (badge+markSourceSeen). ✓
- **Type consistency:** `spaceBadge(sourceId, msgs, self, floor)`, `unreadCount(...floor?)`, `firstEnteredAt(): number`, `wasFirstEntry(): boolean`, `LogPickRow.unread?`, `ResolveLogPageOpts.{firstEnteredAt?, unreadOf?}`, `AppSnapshot.communityCid`, `LogPageWelcome.durSecs` — used consistently across tasks. ✓
- **No master edits; junctioned node_modules; verify-deps gate before build.** ✓

## Delivery

- Green gate passing (Task 10). Then, ON THE USER'S WORD, build the arm64 debug APK (`verify-deps` → `gradlew assembleDebug`) from a short path (fall back to `D:\b` if the worktree path trips MAX_PATH), named `stiq-updates-tab-<sha>-arm64.apk`.
- Issuer changes are dashboard-only; note for deploy to `/opt/stiq-organizer/issuer` (server + ui + html), then restart `stiq-organizer`.
