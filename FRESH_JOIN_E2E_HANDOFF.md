# Fresh-v3-join E2E — Handoff (blind posting × multi-community silo)

_Last updated: 2026-07-03. Repo: `D:\stiq` on `master` @ `b607f2e` (pushed to origin). This continues [BLIND_POSTING_HANDOFF.md](BLIND_POSTING_HANDOFF.md)._

---

## 0. STATE IN ONE SCREEN

**Shipped + green:** blind posting + advisory moderation is **MERGED to master `b607f2e` and pushed**. Client `tsc 0 / jest 952 (124 suites)`; relay `go build` + tests green. An APK built off `b607f2e` is **installed on the phone** (`R5CW41A60JP`, `lastUpdateTime 03:54`).

**The blind path fundamentally works:** a proper blind post reached the relay this session (`tok=YES attr=YES`, content "Post").

**OPEN BUGS — surfaced by the on-device fresh-v3-join E2E (NOT yet fixed):**
1. **Add-mode fresh v3 join → identity comes out NON-BLIND.** User did `＋Join another` with a v3 join code that **definitely carries the community key** (`ck`, verified server-side). Yet the new "Dusk Otter" identity posted a **non-blind** event (relay: real npub, `tok=no attr=no`) and **never drew tokens**. ⇒ `getActiveCommunityKey()` was **null** at post time (a fallback, not a `BlindTokensExhausted` throw). The key **parses + stores** fine — the bug is in **activation**.
2. **New account is not optimistic AT ALL** — posts *and* the **spark (✦ vote) button**. So the **whole optimistic snapshot/feed path is dead** for the new account, not just posting.
3. **Re-joining the SAME community replaced the old identity.** The silo keys a community by its **relay onion** (`communityId(relayUrl)`), so `＋Join another` with a code for a relay you're already on **overwrites the existing slot** instead of adding one. Should detect "already joined" and switch, not silently replace. This also likely fed the activation confusion in (1)/(2).

**A diagnosis Workflow is running** (id `wx8xcjjhs`) — 3 lenses (activation / re-join / optimistic) + adversarial verification. Read its result before fixing.

---

## 1. CONFIRMED FACTS (ground truth — don't re-litigate)

- Join code `STIQ-H4R6-LV23-9BHB` **has `ck`** (44 base64 chars) — verified in the organizer's `invites.json`.
- `client/src/onboarding/join.ts:205-207` **does** set `community.communityKey = json.ck`.
- `client/src/communities/communityStore.ts`: `toEnrolledCommunity()` (L82-93) copies `communityKey`; `upsert()` (L135-145) **merges** (`{...old, ...new}`) and `setActive()`. So the record keeps `ck`. `active()` returns the record whose `id === activeId`.
- `AppRuntime.loadActiveCommunityPolicy()` sets `this.activeCommunityKey = active?.communityKey` **and** (merge fix) `setActiveCommunityKey(active?.communityKey ? decodeCommunityKey(...) : null)` + `clearAuthorCache()`. It runs inside `loadWorkspaceState()`.
- `completeEnrollment` (merged, master) order: `communities.upsert(toEnrolledCommunity(session.community))` → `swapActiveStore()` → `loadWorkspaceState()` → `if(!isAddMode) pins.setPins(...)`.
- Relay: `ws://3uuljqe…onion` (query locally on the box via `ws://127.0.0.1:3334`). Organizer journal at 09:10 (server time): `signed enrollment for invite STIQ-H4R6`; a token draw only for the EARLIER blind identity, **none after the fresh enrollment**.

**Ruled out:** the join-code parser (parses `ck`), the community-store (carries `ck`). ⇒ Bug is downstream, in the **add-mode activation / snapshot** path.

## 2. LEADING HYPOTHESES (unverified — the Workflow is checking these)

- **(1)/(2) may share a cause.** Strong candidate for (2): `AppRuntime.getSnapshot()` early-returns `this._lastSnapshot` while `this.switching` is true. If `switching` never reset to `false` after the add-mode enroll/activate, the feed **never updates optimistically** (posts *and* sparks) — exactly the symptom. Check `activateWorkspace` / add-mode enroll for a missing `this.switching = false` (or an early-return/throw that skips the reset).
- **(1)** may be: the add-mode `＋Join another` path does NOT go through the `completeEnrollment` that runs `loadWorkspaceState`→`loadActiveCommunityPolicy`, OR runs it before `upsert`/`setActive`, OR a later `rebuildIdentity`/switch reads a community whose `communityKey` is undefined and calls `setActiveCommunityKey(null)`. Verify the actual App.tsx `＋Join another` → AppRuntime call chain.
- **(3)** the same-community re-join has no "already enrolled in this cid" guard in `completeEnrollment`.

## 3. HOW TO REPRODUCE + VERIFY (all tooling proven this session)

**Relay SSH:** `ssh -i ~/.ssh/id_stiq root@43.98.175.213` (key present on this machine). Relay + organizer both on this box.

**Query relay for blindness** (run FROM `/opt/stiq-organizer/issuer`, which has `ws` — ESM resolves node_modules from the SCRIPT dir, so the .mjs MUST live there):
```js
// newest kind-1 with blind indicators
import WebSocket from 'ws';
const ws=new WebSocket('ws://127.0.0.1:3334'); const evs=[];
ws.on('open',()=>ws.send(JSON.stringify(['REQ','q',{kinds:[1],limit:400}])));
ws.on('message',d=>{const m=JSON.parse(d.toString()); if(m[0]==='EVENT')evs.push(m[2]);
 if(m[0]==='EOSE'){evs.sort((a,b)=>b.created_at-a.created_at); const now=Date.now()/1000|0;
  for(const e of evs.slice(0,12)) console.log((now-e.created_at)+'s',e.pubkey.slice(0,8),'tok='+e.tags.some(t=>t[0]==='stiq_token'),'attr='+e.tags.some(t=>t[0]==='stiq_attr'),JSON.stringify((e.content||'').slice(0,28))); process.exit(0);}});
setTimeout(()=>process.exit(1),9000);
```
A **blind** post = `pubkey` is a throwaway + `tok=YES` + `attr=YES` + content has NO `n<name>` header. A **non-blind** post = real npub + `tok=no` + content starts with the `n…` SOH name header.

**Mint a fresh v3 join code (deep link)** — org server is loopback:7799, password-gated; read the password as root:
```sh
cd /opt/stiq-organizer/issuer
PW=$(cat dashboard_auth/password.txt | tr -d '\r\n')
C=$(curl -s -D - -o /dev/null -X POST localhost:7799/api/login -H 'Content-Type: application/json' -d "{\"password\":\"$PW\"}" | grep -i '^set-cookie' | sed 's/.*stiq_org=\([^;]*\).*/\1/' | tr -d '\r')
curl -s -X POST localhost:7799/api/join -H "Cookie: stiq_org=$C" -H 'Content-Type: application/json' -d '{}'
# → {code, joinCode:"stiq:join:1:<b64>", joinUrl:"stiq://join?c=<urlenc>"}  (payload has "ck")
```
Fire the deep link at the phone (RELIABLE, no typing): `adb shell am start -a android.intent.action.VIEW -d '<joinUrl>'`. (This session it did NOT visibly open the join UI while already enrolled — unproven; the user joined via the dashboard instead.)

**Device:** adb at `D:/Programs/platform-tools/adb.exe`; device `R5CW41A60JP`. RN defeats `uiautomator dump` → drive via screenshots + `input tap`/`input text`. **Blind taps are unreliable** (composer post failed twice) — prefer having the user tap through enrollment, or drive with per-step screenshot verification. **ALWAYS** `dumpsys window | grep mCurrentFocus`==com.stiq.client BEFORE screencap (user's personal Telegram was foreground once — don't capture personal apps). Console.log is sparse in this build; to trace, serve `D:\stiq` (master) via Metro + `adb reverse tcp:8081 tcp:8081` and add temp `console.log('[STIQDBG]…')` (this is how the SqliteEventStore bug was found).

**APK rebuild:** `cd D:/stiq/client && npm run verify-deps` (must pass — `@noble/hashes 1.8.0`), then `cd android && JAVA_HOME="/c/Program Files/Android/Android Studio/jbr" ./gradlew assembleDebug`; install `adb install -r -d app/build/outputs/apk/debug/app-debug.apk` (**use `-d`** — plain `-r` failed with an empty error this session; `-d` succeeded).

## 4. WHAT'S ALREADY DONE (commits on master, pushed)
- `cc2326d` SqliteEventStore version counters (the earlier "post not optimistic" fix — for the OLD account this WORKS; verified on-device: feedVer 1→2, post appears "now").
- `5d220a6` (user's) App.tsx onSubmit try/catch + ComposerScreen flush guard.
- `b607f2e` Merge master into blind-posting + 2 integration fixes: `loadActiveCommunityPolicy` syncs the blind global key; `rebuildIdentity` rebuilds `contentSigner` (else stale identity → "no key enrolled").

## 5. NEXT STEPS
1. Read the Workflow `wx8xcjjhs` result → confirmed root cause(s) for (1)/(2)/(3).
2. Fix; add regression tests (jest — e.g. an add-mode enroll into an existing cid keeps the community key active + snapshot updates; a same-cid re-join is guarded).
3. tsc + jest + relay tests, commit, rebuild APK, re-run the E2E: fresh v3 join (ideally a DIFFERENT community or clear-data to avoid the same-cid confound) → post → confirm blind on the relay + optimistic on device.

Memory: `stiq-blind-posting-advisory-moderation.md`, `stiq-post-silent-drop-sqlite-versionof.md`, `stiq-multicommunity-silo.md`.

---

## 6. FOLLOW-THROUGH STATUS (2026-07-03, post-merge audit)

The fixes LANDED on master via the hungry-rhodes merge `027e3f9` (branch commits `aa80e9c` /
`3c33b05` / `5f2e68d`):

- **Bug 1 (fresh v3 join → non-blind): FIXED.** Root cause was key ERASURE on re-join, not parsing:
  `toEnrolledCommunity` emitted `undefined` for absent fields and `upsert`'s `{...old, ...new}`
  merge let that wipe a stored `ck` → `getActiveCommunityKey()` read null → silent non-blind
  fallback. Now `toEnrolledCommunity` OMITS absent fields and `upsert` refuses to erase a held
  `communityKey` (defence in depth). The token wallet is also per-community now —
  `EpochWallet(storage, cid)` rebound inside `rebuildIdentity` — so a switch/enroll can't spend the
  wrong issuer's tokens or let another community's balance suppress a needed top-up.
- **Bug 2 (new account not optimistic at all): FIXED.** `SqliteEventStore.save()` decides "new row"
  via an indexed `has(id)` existence check instead of the driver's `rowsAffected`, making the
  versionOf bump chain (optimistic posts AND sparks) independent of op-sqlite/SQLCipher reporting
  quirks. Also added `remove()` so cancelSend works on device. Bonus: thread "Hide"/"Hide user"
  resolves the REAL author of blind posts (`5f2e68d`).
- **Bug 3 (same-cid re-join replaced the identity): MITIGATED, guard NOT built.** Re-join is now
  data-safe (key + learned tagPolicy survive the merge; posting stays blind — regression-tested)
  and every enrollment mints a fresh slot, so nothing is destroyed. The §0.3 "detect
  already-joined → switch instead of re-enrolling" UX was not implemented — OPEN product decision;
  as shipped, a same-cid re-join amounts to a safe identity rotation within that community.

Regression nets (green in the 140-suite / 1135-test gate): `app/blindEnroll.test.ts` (BUG1a/1b/1c +
BUG2 at runtime level), `app/blindSilo.regression.test.ts` (no-ck re-join keeps key + blind;
tagPolicy survives; live config doesn't null the key; per-community wallets don't bleed), plus
`communityStore.test.ts` / `sqliteStore.test.ts` additions. Client tsc/lint/jest and relay go tests
all green on the merged tree (audited at `5f4a625`).

**REMAINS — §5.3's on-device loop with a FIXED build.** The previously installed APK predates these
fixes (no post-fix build existed on disk at audit time). Rebuild off current master, install with
`adb install -r -d`, then re-run: fresh v3 join (different community, or clear-data, to avoid the
same-cid confound) → post → confirm blind on the relay (§3 query: throwaway pubkey + `tok=YES` +
`attr=YES`) + optimistic on device (post AND ✦ spark render immediately).
