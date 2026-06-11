# src/moderation — moderation (PLAN.md §3.4 / Steps 8–9)

Moderation is **append-only**: posts are never deleted. A moderator's "Remove" emits a
signed NIP-56 report (kind 1984) referencing the offending post; clients then hide it.

- `moderators.ts` — hardcoded `MODERATOR_NPUBS` and `isModerator(pubkey)`. Only reports
  signed by these npubs count. Moderators act on a posting npub, never the real identity.
- `report.ts` — `buildRemoveReport(postId, …)` → unsigned kind-1984 event;
  `removePost(signer, postId, …)` signs it via the keystore (`Identity`); `reportedPostId`
  extracts the targeted post id.
- `filter.ts` (Step 9) — `filterFeed(posts, reports)` / `buildModeratedFeed(store)` split
  the cache into `visible` (main feed) and `moderationLog` (hidden posts + the moderator
  npub that hid each). The "Moderation Log" tab renders `moderationLog`; both views come
  from this one pure function. The tabbed UI itself lands with the feed UI (Step 12).

A moderation event flows through the same membership gate as any post — the moderator is a
bound member, so the relay accepts their kind-1984 event (kind 1984 is permitted).

Populate `MODERATOR_NPUBS` per community deployment.
