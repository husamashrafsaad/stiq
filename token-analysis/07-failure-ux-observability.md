# STIQ Token Economy — Failure UX + Observability

Scope: when a token draw or a relay spend fails, what does the user SEE and what can they DO, across
every content type (feed post, channel message, group message, DM, media)? Plus: what field
observability exists for "my messages won't send"? Branch `worktree-token-pathway-analysis` (≡ master
`fdff7ec`). Prod flag posture (per handoff memory): only `space_tokens_required` is ON — which makes
every space-write finding below a **live-production** concern, not a dark-ship theoretical.

Method: traced every content-type's send path in `client/src/app/AppRuntime.ts` end-to-end (not just
grepped), read every render site that consumes `sendStatus`/`sendReasons`/`failureReason`, and
cross-checked against the relay's actual reject-code vocabulary (`relay/internal/policy/membership.go`)
and existing test coverage. A background research pass separately confirmed the observability findings
in §2 finding #8; both are corroborated against sibling reports `04-wallet-storage-stocking.md` and
`08-spec-vs-impl-backlog.md`, which independently found parts of the same picture from the
wallet-stocking and spec-reconciliation angles respectively (cited inline, §4).

---

## 1. The consistency matrix

Two matrices, because the two failure STAGES behave completely differently per content type and
collapsing them loses the most important findings.

### 1a. PRE-SIGN / DRAW failures (token exhausted, wallet empty, Tor draw fails, space key missing)

| Content type | Visible failure? | Specific reason? | Retry affordance? | Draft/content preserved? | Evidence |
|---|---|---|---|---|---|
| **Feed post / comment / pinned comment** | **YES** — placeholder renders instantly, flips to `'failed'` + ✕ | **NO** — `awaitingSign` stores only `'sending'\|'failed'`, no reason slot; `sendReasons` never merges it | **YES** — persisted, auto-retried on reconnect/draw/pull-refresh, manual Retry | **YES** — durable across restart (`pendingPosts` + `persistPendingCompose`) | `AppRuntime.ts:1038` (`awaitingSign` type), `:9378-9478` (`signPendingWrite` catch `:9456-9465`), `:9169-9179` (`sendStatusSnapshot` merges status but nothing merges reasons), `:4046,4101` (`sendReasons: this.outbox.reasons()`) |
| **Channel broadcast, text-only** | **NO** — nothing rendered before the draw at all | N/A (nothing rendered) | N/A | **partial** — composer draft text restored, but no in-thread record ever existed | `AppRuntime.ts:5881-5892` (`postToChannel` — `identity.sign` awaited directly, no `renderPlaceholder`); `ChannelView.tsx:320-352` (`sendText` restores `draft` on catch) |
| **Channel broadcast, WITH media** | **YES, then SILENTLY UNRENDERED** — placeholder renders, then is **discarded outright** on the broadcast's own space-token exhaustion (not marked failed) | Only in the one-shot `Alert` (see §2 finding #3), and that text is the **raw, unpolished** error string | **NO** — discarded from the durable queue too | **NO** — placeholder + its already-signed, already-locally-saved media blob are BOTH deleted | `AppRuntime.ts:9378-9478` catch's `else` branch `:9466-9477`; `dropMintedBlobs` `:9696-9699`; `discardPlaceholder` `:9131-9135` |
| **Group message (chat/thread/reply, +media)** | **NO** — zero try/catch around the space-token spend, nothing ever rendered | N/A | N/A | **partial** — composer draft text restored (`GroupView.tsx` `sendText`), but no local media/blob split exists for groups at all (`mintMediaBlobs` is never called for `postToGroup`) | `AppRuntime.ts:7017-7057` (`postToGroup`/`editGroupMessage`/`replyToGroupMessage` — bare `await this.identity.sign(...)`, no placeholder, no catch); `GroupView.tsx:879-916` (`sendText` restores draft) |
| **DM (+ invite, + reaction)** | **YES** — optimistic echo renders BEFORE seal/draw/PoW | **YES** — `echo.failureReason = err.message` (raw, but present) | **YES** — unconditional Retry whenever `status === 'failed'` | **YES** — echo + `inviteWire` retained for a faithful re-send | `dm.ts:44-57` (`DirectMessage.failureReason`/`inviteWire`); `AppRuntime.ts:7488-7547` (`sendDM` — echo first, catch at `:7524-7533`); `:7611-7621` (`retryDm`) |
| **Reactions (vote / channel react / group react)** | **YES, briefly** — placeholder renders, then is unconditionally discarded on ANY failure (no durable "failed" state) | N/A — placeholder gone before a reason could be shown | **NO** in-place — user just re-taps (idempotent action) | N/A — nothing to preserve for a one-tap reaction | `AppRuntime.ts:9775-9795` (`signOptimisticWrite`); `:9845-9868` (`vote`), `:6453-6471` (`reactToGroupMessage`) |

### 1b. POST-SIGN / SPEND failures (event signed + sent, relay's OK frame rejects it)

Every content type funnels through the SAME `deliver()` → `Outbox.markRejected/markFailed` machinery
(`AppRuntime.ts:3508-3609`), so the DATA is uniform (`sendStatus`/`sendReasons` carries every content
type's rejection identically). The divergence is entirely in the **render layer**:

| Content type | Renders reason via `calmRejection`? | Retry wired to a control? | Cancel wired? | Evidence |
|---|---|---|---|---|
| Feed post / comment / pinned | **YES** — full treatment | **YES** (`'failed'` only; `'rejected'` shows Cancel-only by design) | **YES** | `SendProgress.tsx` (used by `PostCard.tsx:238,278`, `CommentItem.tsx:160`) |
| Channel broadcast (public or private/diamond) | **YES** — identical `SendProgress` | **YES** | **YES** | `BroadcastCard.tsx:186` (`<SendProgress status reason onRetry onCancel .../>`), used by both `ChannelView.tsx:540-550` and `GroupView.tsx`'s `authored` branch `:450-465` |
| Channel-post comment thread (post detail view) | **YES** | **YES** | **YES** | `ChannelPostView.tsx:189,316-324` (`CommentItem`/`SendProgress`) |
| **Group CHAT message (non-broadcast, the "hexagon" mode)** | **NO** — `reason` prop is threaded down but never rendered | **NO** — `onRetry` prop threaded down but never attached to any `Pressable` | **NO** — same; the bubble's only action-sheet has "Copy link"/dismiss | `GroupView.tsx:501-531` (bare `✕` glyph, plain `<Text>`, no `onPress`); `:532-550` (action Modal has no send-related row); contrast the `authored` branch `:450-465` which DOES route to `BroadcastCard` |
| DM | Yes, but **no retryable/terminal distinction** — Retry always offered even for a terminal `blocked`/`invalid` relay rejection | **YES, always** (arguably too eagerly — see §2 finding #7) | N/A (no cancel concept for DMs) | `ConversationView.tsx:625-702` (`DmBubble`) |

**Headline read of both tables:** DMs are the correct reference implementation for the DRAW-side failure
(table 1a) and are close to gold-standard broadly. But for the SPEND-side failure (table 1b), **feed
posts, channel broadcasts, and channel-post comments are ALL equally gold-standard** (same shared
`SendProgress` widget) — it is specifically **group CHAT messages** (not broadcasts) that fall through
every dimension in the SPEND table, and **channel broadcasts with media / all group content** that fall
through every dimension in the DRAW table. The "DM-grade treatment" question posed by the task is best
answered: *inconsistent, and the specific failure is concentrated in exactly the two paths
(`postToGroup*` family, and the non-broadcast branch of `GroupView.tsx`) that never got the same pass
`sendDM` got.*

---

## 2. Gaps, bugs, and risks

Numbered by severity. CONFIRMED = traced through actual code with no unverified assumption. THEORETICAL
= mechanism is real but occurrence/impact unverified here.

### #1 — Channel broadcast + media: optimistic placeholder is silently DISCARDED on space-token exhaustion — **HIGH, CONFIRMED, PROD-LIVE**

This is the clearest "silent drop after optimistic accept" in the whole audit. `postToChannelWithBlobs`
(`AppRuntime.ts:5905-5919`) renders a placeholder, then calls `signPendingWrite` (`:9378-9478`), which:
1. Mints the message's media blob(s) via the BLIND signer (`mintMediaBlobs`, `:9610-9661`, using
   `feedSigner`) — exhaustion here throws `BlindTokensExhausted` and IS handled correctly (durable
   'failed'+Retry).
2. Then signs the broadcast event ITSELF (`signPendingEvent`'s `type === 'channel'` branch,
   `:9501-9503`: `this.identity!.sign(...)`). Because kind 1311 is a `spaceContentKind`
   (`membership.go:206-212`, mirrored client-side at `AppRuntime.ts:2495-2508`), `identity.sign` runs
   the pre-sign hook `spaceTokenTagsFor` (`:2525-2533`) → `spendSpaceTokens` (`:2541-2560`), which on
   exhaustion throws a **plain** `Error('out of space tokens (organizer allowance spent) — message not
   sent')` (`:2558`) — **not** `BlindTokensExhausted`.

`signPendingWrite`'s catch (`:9456-9477`) only durably-queues when `e instanceof BlindTokensExhausted`.
Every other error (the `else` branch, `:9466-9475`) calls `dropMintedBlobs(intent)` (deletes the
already-signed, already-locally-saved blob from the store — `:9696-9699`), `discardPlaceholder(intent.id)`
(removes the rendered placeholder from the store AND from `awaitingSign` — `:9131-9135`), drops the
recovery-queue entry, and re-throws for a one-shot alert only.

**Failure scenario:** an admin composes a channel broadcast with a picture. The blob mints fine (posting
wallet has tokens). The broadcast's own space-write spend finds the SEPARATE space wallet empty and the
Tor top-up draw also fails (offline, or the organizer's shared per-epoch quota is exhausted — see
`04-wallet-storage-stocking.md` #5's compounding note). The picture+message the admin just watched appear
in the channel **vanishes without a trace** — no ✕, no persisted retry, and the picture bytes are gone
from local storage too. The only signal is a one-shot Alert with the raw string "out of space tokens
(organizer allowance spent) — message not sent" (see #3 below).

**Corroboration:** `mediaBlobPublish.channel.test.ts:457-460` contains the test
`'an empty wallet leaves the broadcast durable + retryable, never lost'` with the comment *"A
broadcast's own signature can't exhaust tokens — but its blobs can, which is the whole reason it queues
on the PendingWrite path at all."* That test only drains the POSTING `EpochWallet` (`:462-463`), never
`ctx.runtime`'s space wallet. **The assumption in that comment predates `spaceTokenTagsFor` and is now
false** — the broadcast's own signature CAN exhaust tokens (a distinct pool), and when it does, the
durability the test is asserting does not apply. No test exercises this path. Independently confirmed
by `04-wallet-storage-stocking.md` Gap #3 (same root cause, from the wallet-stocking angle) — see §4.

### #2 — Group messages: zero optimistic placeholder AND zero try/catch around the space-token spend — **HIGH, CONFIRMED, PROD-LIVE**

`postToGroup` / `editGroupMessage` / `replyToGroupMessage` (`AppRuntime.ts:7017-7057`) call
`await this.identity.sign(...)` with no `renderPlaceholder` before it and no `try/catch` around it. Since
kinds 9/11/12 are `spaceContentKind`s, the SAME `spaceTokenTagsFor`/`spendSpaceTokens` exhaustion
(`:2558`) fires here too — as a bare rejected promise. Unlike #1, there was never anything to discard:
nothing renders in the thread while the (potentially multi-second, Tor-routed) draw is in flight, and a
failure leaves no trace beyond the composer's draft-restore (`GroupView.tsx:879-916`) and the App-level
Alert (`App.tsx`'s `runWrite`, see #3). This is the exact class of bug `post()`'s "Publish-durability
FIX (#3/#5)" (`AppRuntime.ts:9294-9336`) was written to eliminate for feed posts — group writes never
received the equivalent fix. Independently confirmed by `04-wallet-storage-stocking.md` Gap #4.

**Failure scenario:** a member in an active group chat sends several messages while the space wallet is
draining (see `04`'s Gap #1: a rate-limited retry burns a token for nothing). Each of those sends that
hits the empty wallet just silently fails to appear — composer clears, nothing shows up, one Alert
flashes and disappears. A user unfamiliar with the "type again" recovery has no way to tell from the UI
that anything was even attempted.

### #3 — Space-token exhaustion Alert leaks raw internal jargon, breaking the codebase's own "never mention tokens" rule — **MEDIUM-HIGH, CONFIRMED, PROD-LIVE**

`App.tsx`'s `runWrite` (`:3192-3210`), which wraps `onPostToChannel`/`onPostToGroup`/`onEditGroupMessage`/
etc., classifies the caught error only two ways: `e.name === 'BlindTokensExhausted'` → calm connectivity
copy, or `e.message === 'SPACE_KEY_UNAVAILABLE'` → calm "still unlocking" copy. **Every other error**,
including `spendSpaceTokens`'s plain `Error('out of space tokens (organizer allowance spent) — message
not sent')`, falls through to `e.message` verbatim (`:3199-3206`) — shown to the user in an `Alert`
titled "Couldn't send."

This directly contradicts an explicit, adjacent design decision in the SAME file: `postFailureAlert`
(`:3165-3178`, feed posts) and the inline `onComment` catch (`:3452-3462`, feed comments) both go out of
their way to say **"Never mentions the token… a failed background refill reads as a transient
connectivity hiccup, never 'draw more tokens'."** That principle was applied per-call-site rather than at
the error's source, so the ONE error class that didn't exist yet when those two call sites were written
(`spendSpaceTokens`'s space-token exhaustion) slipped through with no reframing anywhere. Since
`space_tokens_required` is live, this is the single most likely failure message a member composing in a
channel or group sees today, and it reads as raw internal debug text ("organizer allowance spent")
rather than product copy.

### #4 — Group CHAT bubble: `reason`/`onRetry`/`onCancel` are threaded all the way down and then never wired to a control — a rejected message is stuck forever with a dead ✕ — **HIGH, CONFIRMED**

This is the "relay-rejected posts stick failed" defect class re-appearing in a new, unfixed spot (the
memory file's prior instance, for feed posts, is confirmed fixed — see §4). `GroupView.tsx`'s
`MessageItem` accepts `status`/`reason`/`onRetry`/`onCancel` as props (`:373-376,430-434`) and correctly
routes them to `BroadcastCard`'s `SendProgress` **only** in the `authored` (broadcast/private-channel)
branch (`:450-465`). The plain group-CHAT branch (the function's remaining body, `:501-531`) renders only
a bare glyph:

```tsx
{isMine && statusIcon ? (
  <Text style={[s.msgStatus, (status === 'failed' || status === 'rejected') && s.msgStatusFailed]}>
    {statusIcon}
  </Text>
) : null}
```

— a plain `<Text>`, never a `Pressable`, never showing `reason`. The bubble's own action Modal
(`:532-550`) offers only "Copy link" and dismiss — no retry/cancel/reason row. Since a `'rejected'`
outbox status is TERMINAL and deliberately excluded from `unsent()`'s auto-resend
(`nostr/outbox.ts:238-247`), a group chat message the relay permanently rejects (bad space token, role
denial, a stale client that attached no token at all — see #5) is **stuck showing a static, unexplained
✕ forever**, with the backend `retry(eventId)`/`cancelSend(eventId)` machinery fully able to fix it
(`AppRuntime.ts:3699-3724,3672-3690`) but nothing in this render branch able to call it. Public channels
are unaffected (`ChannelView.tsx` always renders via `BroadcastCard`, confirmed by grep — no `ChatBubble`
usage there at all); this is specific to non-broadcast group chats, almost certainly the single most
common "group" content type in the app.

### #5 — `calmRejection` has no case for `space_token_required` — the SPACE-write equivalent of "you're out of tokens" shows raw relay prose — **MEDIUM, CONFIRMED**

The relay's `gateSpaceTokens` (`membership.go:875-934`) uses its own bracket code
`codeSpaceTokenRequired = "space_token_required"` (`:147,878`) for "no token attached at all" — the
single most common space-write rejection once enforcement is on and a client is out of sync (exactly the
scenario the recent `stiq:token-keys` fix targeted). `feed/rejectionMessages.ts`'s `calmRejection` switch
(`:38-146`) has cases for every BLIND-path token code (`token_required`, `token_insufficient`,
`token_invalid`, `token_malformed`, `token_spent`, `too_many_tokens`, `holder_proof_invalid`) but **no
`case 'space_token_required'`** — confirmed by direct grep of the file, zero matches for `space_token`.
It falls to the `default` branch (`:144-146`): raw prose ("blocked: this community requires a space
token for this content") with no next-step ("Get more tokens, then resend"). This affects EVERY content
type's `SendProgress`/`DmBubble` rendering of a live rejection of this kind — the one gap in an otherwise
thorough reject-code→calm-copy table.

Secondary, lower-priority related note: `gateSpaceTokens` reuses `codeKindNotPermitted` when the relay
has **no space-write issuer keys configured at all** (`membership.go:889-891`, `"event kind %d does not
accept tokens here"`) — an OPERATOR misconfiguration (exactly last cycle's "swk only shipped in join
code, no live sync" bug class) — and `calmRejection`'s `kind_not_permitted` case shows the generic
"This kind of message isn't allowed here," which reads as "your content type is forbidden" rather than
"the server isn't configured yet," misdirecting a user (or a support conversation) away from the real
cause.

### #6 — Compose-placeholder token exhaustion never carries a reason, even though the code knows exactly why — **MEDIUM, CONFIRMED**

`awaitingSign` (`AppRuntime.ts:1038`) is typed `Map<string, 'sending' | 'failed'>` — no third slot for a
reason string. `sendStatusSnapshot()` (`:9169-9179`) merges `awaitingSign` into `sendStatus`, but
`sendReasons` (`:4046,4101`) is `this.outbox.reasons()` alone — it never looks at `awaitingSign` at all.
So when a FEED post/comment/pinned-comment (or a channel broadcast's OWN sign step, per #1) throws
`BlindTokensExhausted` (`blindSigner.ts:47-52`, message `"no posting tokens left — draw more before
posting"`), the placeholder correctly shows `'failed'` with a Retry (confirmed via `PostCard.tsx:238,278`
→ `SendProgress`), but `reason` is `undefined` — `SendProgress`'s `calm = reason ? calmRejection(reason)
: null` (`SendProgress.tsx:91`) renders bare **"failed"** with no explanation, for what is likely the
single most common failure mode in the entire system (an empty/exhausted wallet). Compare: the SAME
underlying exhaustion, hit via `sendDM`'s pre-relay catch (`AppRuntime.ts:7524-7533`), DOES set
`echo.failureReason = err.message`, so DMs at least show *something* (see #3's cousin: still raw,
unpolished text, but present). Feed content shows nothing at all for this specific stage.

### #7 — DM retry never distinguishes retryable from terminal rejections, unlike every other content type — **LOW-MEDIUM, CONFIRMED**

`SendStatus` (feed/channel/group) deliberately splits `'failed'` (ambiguous/transient, Retry offered) from
`'rejected'` (a genuine relay "no," Retry withheld, Cancel only — `nostr/outbox.ts:18-33`,
`SendProgress.tsx:82-116`) specifically because re-sending the same signed event with the same now-stale
token "just earns the same 'no' and wastes Tor bandwidth" (`outbox.ts:24-27`). `DirectMessage.status`
(`dm.ts:45`) has no equivalent split — only `'sending' | 'sent' | 'failed'` — and `ConversationView.tsx`'s
`DmBubble` (`:682-698`) shows Retry unconditionally whenever `status === 'failed'`, regardless of whether
the underlying cause (via `retryDm` → the generic `retry()` → `deliver()`) was a transient timeout or a
permanent relay `blocked`/`invalid` rejection. Tapping Retry on a terminally-rejected DM burns another PoW
mine and another Tor round-trip for a guaranteed repeat rejection. Not dangerous, but an inconsistency
the task specifically asks about — DMs are *less* refined than posts on this one dimension even though
they are the reference implementation everywhere else.

### #8 — No wallet/token-economy status surface anywhere; the one diagnostics log that exists has zero UI consumers — **HIGH for observability, CONFIRMED**

Directly answers the task's observability question ("if a user reports 'my messages won't send,' what
diagnostics exist to tell draw-side vs spend-side?"): **effectively none.**

- No screen anywhere (Settings, dev tools, or otherwise) shows a token count, wallet balance, epoch, or
  last-draw outcome. `AppRuntime.walletBalance()` exists (`AppRuntime.ts:2376-2377`, wraps
  `wallet.count()`) but its only callers are unit tests. `AppSnapshot` (`:693-808`) — the ENTIRE object
  the UI renders from — has no wallet/token/epoch field; the closest is `picturesSpentBytes`, a picture
  *allowance* meter, not a balance.
- `client/src/util/log.ts`'s 200-entry in-memory ring buffer (consumed internally at
  `AppRuntime.ts:3656,3658,9621,9639,9655` etc. via `log.warn`/`log.info`) is memory-only, never
  persisted, and — confirmed by direct grep — `getRecentLogs`/`clearRecentLogs` are imported **only** by
  test files (`log.test.ts`, `RelayClient.test.ts`, `subscriptionPlan.test.ts`, `relayConsumers.test.ts`,
  `capabilityConsumers.test.ts`, `ErrorBoundary.test.tsx`). Even `ErrorBoundary.tsx`'s own crash screen
  renders from `error.message`/`error.stack` directly, not from the ring buffer it also writes to. There
  is no "copy diagnostics" action anywhere in the app.
- `RelayCapabilities` (`nostr/capabilities.ts:21-90`) DOES model exactly the fields that would let a
  screen distinguish draw-side from spend-side (`spaceTokensRequired`, `dmPow`, `rejectCodesVersion`,
  `mediaWriteDomains`) — `AppRuntime.relayCapabilities()` (`:3044`) returns it — but its only non-test
  caller is the internal retry-classification check (`:3582`); no component reads it. The existing
  Settings → Relays / Connection sheets are transport-only (add/mute relay URLs, Tor bridges) and surface
  none of these flags.

**Practical consequence:** the ONLY thing a draw-side failure (empty wallet, Tor down, wrong issuer key)
and a spend-side failure (relay rejected the token) have in common today, from the user's or a
developer's vantage point, is a bare "failed" badge or a generic Alert — there is no way, even for
someone with adb access, to answer "is the wallet actually empty?" without attaching a debugger.

### #9 — Reactions (vote / channel react / group react) fully discard the optimistic placeholder on ANY failure — **LOW, CONFIRMED, likely by design**

`signOptimisticWrite` (`AppRuntime.ts:9775-9795`) renders a placeholder, and on ANY thrown error
(`BlindTokensExhausted`, a bearer-token exhaustion, a signing error) discards it and re-throws — no
durable 'failed'+Retry state, unlike posts/comments/pinned. In practice this is probably fine: a
vote/reaction is a single idempotent tap, so "just tap again" is a reasonable recovery UX, and the
`App.tsx` `runWrite` wrapper still shows a generic Alert. Listed for completeness of the matrix, not as a
priority fix — flagging only because it means votes/reactions are internally consistent with each other
but categorically different from posts/DMs, a third distinct treatment tier in the same codebase.

### #10 — `onPostChannelComment` fire-and-forgets with no `.catch` at all — **LOW, mostly THEORETICAL**

`App.tsx:3473-3477`: `void runtimeRef.current?.postChannelComment(...)` has no `.catch`, unlike every
sibling call (`onComment`, `onPostToChannel`, `onPostToGroup` all wrap via `runWrite`/an inline catch). A
throw here becomes an unhandled promise rejection with zero user feedback. Low real-world impact today
because kind 1111 (channel comment) is NOT a `spaceContentKind` (confirmed against
`membership.go:206-212`), so it never hits the space-token pre-sign hook and `identity.sign()` rarely
fails for other reasons — but it is the one fire-and-forget call in the file that got missed when the
"never a silent failure" pattern was applied everywhere else, and would activate immediately if channel
comments are ever brought into a token-gated kind set.

---

## 3. Better practices / smoother-system recommendations

1. **(Highest leverage, closes #1 + #3 together) Give `spendSpaceTokens`'s exhaustion its own
   recognizable error type.** Either reuse `BlindTokensExhausted` (rename/generalize it, since
   `signPendingWrite`'s catch and `postFailureAlert` already special-case it by `instanceof`/`.name`) or
   add a sibling `SpaceTokensExhausted extends Error` and have BOTH `signPendingWrite`'s catch (durable
   queue) and `App.tsx`'s `runWrite`/`postFailureAlert` classifiers (calm copy) recognize it. One error
   class change fixes the silent-placeholder-discard bug AND the raw-jargon Alert leak in the same
   commit, everywhere it's thrown (channel broadcast sign, group message sign, DM token attach).

2. **Give `postToGroup`/`editGroupMessage`/`replyToGroupMessage` the same placeholder-first treatment
   `post()`/`comment()` already have** (closes #2). Either add a `'group'` `PendingWrite` variant and
   route through `signPendingWrite` (most consistent — reuses the existing durable-queue/auto-recovery
   machinery verbatim), or at minimum wrap the existing calls in `renderPlaceholder` +
   try/catch-mark-failed, matching `sendDM`'s recent fix that this exact gap was modeled after.

3. **Wire `GroupView.tsx`'s non-broadcast chat bubble's `reason`/`onRetry`/`onCancel` props to actual
   controls** (closes #4) — this is a pure render-layer fix, since the data already flows correctly
   (`sendStatus`/`sendReasons` are already passed as props). Either route the bubble's status line
   through `SendProgress` (as `BroadcastCard` already does) or add the equivalent of `DmBubble`'s
   `failedBlock` (✕ + reason text + a `Pressable` "Retry"/"Cancel"). Highest-visibility fix relative to
   effort in this whole report — no backend change needed.

4. **Add `space_token_required` to `calmRejection`'s switch** (closes #5), phrased like the existing
   token-family cases ("You're out of posting tokens. Get more tokens, then resend.") rather than
   exposing "space token" jargon. Consider also giving `gateSpaceTokens`'s "no issuer keys configured"
   branch its own distinct code (rather than reusing `kind_not_permitted`) so that specific
   operator-misconfiguration case is distinguishable from a genuine kind-gate rejection in logs/support.

5. **Attach a reason string to the compose-placeholder failure path** (closes #6): extend `awaitingSign`
   to `Map<string, {status: 'sending'|'failed'; reason?: string}>` (or a parallel reasons map alongside
   it), set from `BlindTokensExhausted`'s (or the new shared exhaustion type's) message at the catch site
   in `signPendingWrite`, and merge it into `sendReasons` the same way `sendStatusSnapshot` already merges
   status. Then either let it flow through `calmRejection` normally, or special-case it the same calm way
   `postFailureAlert` already phrases token exhaustion, so posts/comments/channel-media failures explain
   themselves instead of showing a bare "failed."

6. **Pick one policy for retry-on-terminal-rejection and apply it uniformly** (closes #7): either give
   `DirectMessage.status` a `'rejected'` variant mirroring `SendStatus` (more consistent, more work), or
   explicitly accept DMs' "always offer Retry" as a deliberate simplification and document why it's fine
   to diverge from the posts/channels model — noting that `RETRYABLE_CODES`
   (`nostr/rejection.ts:127-132`) is actually a SHORT list (`rate_limited_dm`/`rate_limited_mailbox`/
   `record_token_error`/`record_membership_error`); most DM-relevant terminal codes (`pow_insufficient`,
   a `blocked`/`invalid` refusal, and — per finding #5 — `space_token_required`) are classified
   non-retryable, so today's "always show Retry" is not a narrow edge case, it is the common case for a
   genuinely terminal DM rejection.

7. **Build a minimal wallet/economy status surface** (closes #8) — this is the single highest-leverage
   OBSERVABILITY change since literally none of the UI plumbing exists today, even though every
   ingredient does (`EpochWallet.count()`/`walletBalance()` on every wallet, `RelayCapabilities` already
   models the relevant flags). Even a `__DEV__`-gated screen (mirroring the existing
   `SyncDebugScreen.tsx` pattern, reached the same way via Settings → Diagnostics) showing: posting /
   space / media wallet counts, last-draw ok/error, and the live `spaceTokensRequired`/`dmPow`/
   `rejectCodesVersion` capability flags, would turn "my messages won't send" from a guessing game into a
   two-tap check. A "copy diagnostics" action dumping `getRecentLogs()` (already collecting exactly the
   right warn-level events — relay NOTICEs, sub-errors, media-blob fallbacks) would cost almost nothing
   and currently returns literally nothing to anyone who asks for it.

8. **Unify all sends onto ONE documented optimistic-write pattern.** Today there are FOUR distinct shapes
   doing conceptually the same "render now, draw/sign in background, reconcile on success/failure" dance:
   `signPendingWrite` (post/comment/pinned/channel — durable, persisted), `signOptimisticWrite`
   (votes/reactions — placeholder discarded on failure, no persistence), `sendDM` (bespoke echo-based,
   the most complete), and `postToGroup`'s family (none of the above — direct sign, no placeholder at
   all). Recommend consolidating around `signPendingWrite`'s durable-queue model (extended with a
   `dm`/`group` `PendingWrite` variant) as the ONE shape, with `signOptimisticWrite`'s lighter "discard on
   fail" behavior kept as an explicit, named, opt-in mode for genuinely idempotent one-tap actions
   (reactions) rather than a second organically-grown pattern.

---

## 4. Cross-cutting notes for the synthesizer

- **This report substantially deepens and independently corroborates
  `04-wallet-storage-stocking.md` Gaps #3 and #4.** That report found the same root cause (plain `Error`
  vs `BlindTokensExhausted` in `spendSpaceTokens`) from the wallet-stocking angle and already recommends
  the same fix direction (its recommendation #3). This report adds: the precise severity split between
  "silently discarded placeholder" (channel+media, #1 here) vs "never rendered at all" (group, #2 here);
  the specific Alert-text jargon leak that contradicts the codebase's own "never mention tokens" policy
  (#3, not previously identified); the dead `onRetry`/`onCancel`/`reason` UI wiring specific to
  `GroupView.tsx`'s non-broadcast chat bubble (#4, a pure render-layer bug independent of the backend
  fix); and the `calmRejection` code-table gap (#5). Recommend synthesizing these as one unified
  workstream — fixing `spendSpaceTokens`'s error type (this report's rec #1) is the shared prerequisite
  both reports converge on.

- **This report CONFIRMS `08-spec-vs-impl-backlog.md` backlog item #6** ("DM `sendDM` 'never reject' vs
  `spendSpaceTokens` throws… confirm the throw is caught and surfaced as retryable, not an unhandled
  rejection"). Verdict: **confirmed fine for DMs** — `sendDM`'s catch (`AppRuntime.ts:7524-7533`) reliably
  converts the throw into a visible `failureReason` + Retry, and `sendDM` itself never rejects (verified
  by reading every throw site inside it). The SAME underlying `spendSpaceTokens` throw is, however, **not
  fine** for channels/groups (this report's #1/#2) — the DM fix that motivated backlog item #6 was never
  extended to the other two content types that share the identical exhaustion path.

- **Prod-live weight.** `space_tokens_required` is ON in production right now (per shared context and
  memory), so findings #1, #2, #3, and #4 are current, live-production defects affecting real members
  today — not future risk gated behind an unflipped flag. This matches `04`'s cross-cutting note making
  the same point about its own findings; both reports' space-write findings should be weighted as
  live bugs in any prioritization.

- **Observability is a genuine blank slate (#8), which compounds every other finding here.** Because
  nothing surfaces wallet counts or a capability snapshot, none of #1/#2/#3's failures are currently
  diagnosable by anyone (user, support, or developer) without attaching a debugger or re-reading this
  report's source citations. Any fix to #1-#6 becomes much lower-risk to verify once #8's minimal debug
  surface exists — recommend sequencing a small piece of #8 (even just the wallet-counts screen) ALONGSIDE
  the #1/#2 fix so the fix itself can be verified in the field.

- **DMs are the right reference model for the DRAW stage (table 1a), not necessarily for the SPEND stage
  (table 1b, see #7).** When the synthesizer writes guidance like "bring every content type up to
  DM-grade," it should mean specifically: render an optimistic placeholder/echo BEFORE the draw, capture
  a reason on a pre-relay failure, and persist enough to support a Retry — NOT necessarily "always offer
  Retry regardless of terminal-vs-transient," which is DMs' own minor regression relative to the
  posts/channels model.

- **Test coverage gap worth flagging on its own:** `mediaBlobPublish.channel.test.ts:457-476`'s durability
  test only exhausts the POSTING wallet, and its own comment asserts an invariant ("a broadcast's own
  signature can't exhaust tokens") that `spaceTokenTagsFor` silently invalidated. This is a good example
  of a stale test-encoded assumption surviving a later feature add with no update — worth a general
  callout that "SHIPS DARK" feature additions (tokens-everywhere) should trigger a pass over existing
  durability/recovery tests whose comments assert something the new gate now contradicts.
