# A critique of the Rising algorithm

2026-07-16. Written against `client/src/feed/sort.ts` as it stood at master `2323e3a`, after auditing
the full wiring (organizer → kind-30078 → client → `arrangeFeed`). Findings that are **fixed on this
branch** are marked FIXED; the rest are open, with a recommendation.

The wiring itself was never the problem. All 16 hops from the dashboard's `POST /api/ranking` to
`MainScreen`'s `arrangeFeed(…, ranking)` were connected, persisted across cold starts, and guarded
against config rollback. The problems are all in the *theory*.

---

## The model as it was

```
risingScore = Σ_votes exp(-λ·Δt)  +  scoreWeight · log(1 + |score|)
```

Two terms, two knobs (`hl`, `sw`). Everything below follows from those two lines.

---

## 1. Time did not exist as a signal — FIXED

The decay multiplied *vote* timestamps. So for a post with no votes:

```
risingScore = log(1 + 0) · sw = 0
```

A post published five seconds ago and one published three years ago **scored identically: zero**.
Recency only reached the ranking as a property of votes, so nothing could surface until someone
happened to vote on it — and nobody votes on what they can't see. "Rising" had no notion of new.

This is the defect that motivated everything else. Fixed by an independent freshness term on the
post's own `createdAt` with its own half-life (`tw`, `thl`), shipped live at 1.0 / 6h. `tw: 0`
restores the old shape exactly.

## 2. Downvotes promoted posts — FIXED

`voting.ts:145-147` pushed a timestamp into `voteTimestamps` for **both** directions:

```js
} else if (value < 0) {
  down += 1;
  voteTimestamps.push(reaction.created_at);   // ← counted as velocity
}
```

`risingScore` reads that array as approval velocity, so **a downvote made a post rise exactly as
fast as an upvote did**. The `|score|` in the second term did it again from the other side: a post
at −50 got precisely the boost of a post at +50. Two independent paths, both pointing the wrong way.
The most-disliked post in a community was, mechanically, its fastest riser.

Stiq has no downvote affordance at all — every `onVote` call site passes `'up'` — so this never
fired in production. But that is a UI accident, not a guarantee: nothing stops a patched client
emitting `'-'` reactions, and the client counted them. Fixed: a `'-'` contributes no velocity, and
the score term is floored at 0 (which also removes a **NaN** hazard — `log(1 + score)` is NaN once
score ≤ −1, and a single NaN in a comparator scrambles the entire feed).

## 3. The signals were on incompatible scales — FIXED

The deepest flaw, and the reason the dashboard was untunable.

| signal | shape | magnitude at "busy" |
|---|---|---|
| vote velocity | **linear, unbounded** — `Σ exp(-λΔt)` | 200 votes → **200** |
| comments | log-damped | 200 comments → ~5.3 |
| score | log-damped | +200 → ~5.3 |
| freshness | bounded [0,1] | brand new → **1.0** |

Votes outweighed everything else by two orders of magnitude. `timeWeight: 1` reads like "a new post
is worth one vote," but against a post with 200 recent votes it bought **0.5%** of the score. Every
other knob was decorative on any post that mattered. Worse, the numbers weren't comparable to each
other, so there was no way to reason about a change except by trial and error against a live feed.

Fixed by damping every signal onto one log scale, each with its own weight and half-life. A weight
of 1 now means the same thing to every signal; at equal weight a vote and a commenter contribute
equally. Reddit damps its vote count the same way, for the same reason. Velocities still decay to
zero, so old posts fall away regardless.

## 4. Future-dated posts pinned themselves to the top forever — FIXED

**Nothing in this stack validates `created_at`.** Verified end to end:

- the relay registers six `RejectEvent` hooks (signature, weight, membership, organizer, ratelimit,
  group) — **none** inspects timestamps, and no `created_at_upper_limit` is advertised in NIP-11;
- the client verifier checks id + signature only; `sqliteStore` stores the value verbatim;
- `fuzzBlindCreatedAt` clamps with `Math.min(nowSeconds, …)` where `nowSeconds` is **its own
  caller's argument**, not the wall clock — it's privacy jitter, not a bound.

So a member can publish `created_at = now + 1 year`. Under `decay()`'s original `Math.max(0, age)`
clamp that post sits at freshness **exactly 1.0 for a year** — unbeatable, permanently top of
Rising. Introduced by the freshness term in §1; caught before it shipped.

Fixed by decaying on `|now − createdAt|`: a post dated a year ahead is punished exactly as hard as
one a year old. Future-dating becomes strictly self-defeating, with no cross-layer validation to
negotiate and no relay change required. It also protects the vote and comment velocities for free.

Worth noting separately: `'new'` sort still orders by raw `createdAt`, so a future-dated post **does**
still pin the top of New. That's out of scope here, but it's the same root cause and it is live today.

## 5. Comment count was trivially inflatable — FIXED

Votes dedup per real voter (`scoreReactions` keys on `resolveAuthorPubkey`, which resolves a *blind*
voter's true identity through the encrypted attribution). Comments did not:

```js
for (const c of allComments) { countMap.set(root, (countMap.get(root) ?? 0) + 1); }
```

One author's 50 comments counted as 50. Since comments *are* token-metered (same
`feedSigner`→`BlindSigner`→relay `TokenCost` path as posts — I checked, they are not free), the
exploit isn't free, but it's cheap: spend N tokens, get `log(1+N)` of ranking credit that no
per-author collapse ever undoes.

Fixed by counting **distinct commenters** — one timestamp per commenter, their latest — mirroring
the vote path exactly, `resolveAuthorPubkey` included. `commentCount` stays the raw total, because
the card's "N ideas" counts comments, not people.

Comment velocity also decays now, so a thread that died yesterday stops rising however long it got.

---

## Open — not fixed on this branch

### 6. Length is a padding incentive

`wordCount` splits on whitespace, so `"a a a a a…"` is 500 words. The boost is log-saturating, and
`bodyForMeasure` keeps base64 media out of it, so this isn't catastrophic — but length is a proxy
for effort, and proxies get gamed. It ships dark (`lw: 0`); enable it deliberately.

**Recommendation:** if you turn it on, keep `lw` ≤ 0.3, and consider measuring distinct words rather
than total.

### 7. Type and length compound, silently

Articles are long *by definition*, so `ty.a` and `lw` multiply the same posts twice. At `ty.a: 1.5`
and `lw: 0.3` an article lands ~4–5× a short note, not 1.5×. The knobs look independent and aren't.
The dashboard now says so and the preview shows the real total, but the coupling is still there.

**Recommendation:** tune with the preview, not from the individual numbers. Accepted for now.

### 8. Type/length are dead when engagement is zero

The multipliers scale the sum, so `0 × 1.5 = 0`. This is deliberate — it's what stops a 1.5× article
weight floating dead articles — but it means type and length **only work while `tw > 0`**. Set
`timeWeight: 0` and a brand-new zero-vote article silently stops being promotable. A hidden coupling
between two knobs the UI presents as independent.

**Recommendation:** leave `tw > 0`. Document; revisit only if someone wants `tw: 0`.

### 9. No author diversity

Nothing stops one prolific author occupying the whole feed. Reddit and HN both cap this.

**Recommendation:** worth a per-author penalty (e.g. an author's Nth post in the visible feed scales
by `1/N`) if it's observed in practice. Not speculative work to do now.

### 10. Moderation does not demote

Reports and mod actions are advisory and client-rendered; a reported-but-unhidden post ranks exactly
like a clean one. Given the relay deliberately enforces authority but never effect (blind posting),
ranking is the natural place to express "this is contested" — and it's unused.

**Recommendation:** the highest-value *next* signal, and it needs a product decision, not just code.

### 11. `now` is client-local and only advances on re-render

Scores are computed at render with the device clock. The order is stale between renders, and two
devices with skewed clocks rank slightly differently. Harmless at hour-scale half-lives.

**Recommendation:** none. Noted so it isn't rediscovered.

### 12. The dashboard preview is a hand-mirror of `risingScore`

The preview (`organizer-ui.js`) reimplements the scoring in browser JS. That's a second copy of the
algorithm — the exact defect this codebase already knows it has (no shared wire contract). It's
contained: if it drifts, the preview misleads the organizer but the feed is unaffected, and
`issuer/ranking_config_test.mjs` evals the real preview functions and asserts they still behave like
`sort.ts` (symmetric decay, log damping, equal-weight equivalence, dark comments, proportional type).

**Recommendation:** accepted. The alternative — no preview — leaves nine knobs untunable, which is
worse than a pinned mirror.

---

## Where it landed

```
( tw·freshness + vw·log(1+voteVel) + cw·log(1+commenterVel) + sw·log(1+score) )
  × typeWeight × (1 + lw·log(1+words))
```

Four independent signals, each with a weight and its own clock, all on one comparable scale; two
proportional editorial multipliers. Every term is non-negative, so no multiplier can invert an
order. `tw`/`vw` ship live; `cw`/`lw`/`ty` ship dark.

The honest summary: **the old model ranked by "how many people clicked the arrow recently," and
called it Rising.** Time, comments, length and type were either absent, decorative, or pointing
backwards. This branch makes each of them a real, separately-tunable signal, and makes the weights
mean something to the person tuning them.
