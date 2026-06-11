# src/moderation — moderation events (PLAN.md §3.4 / Step 8)

Moderation is **append-only**: posts are never deleted. A moderator's "Remove" emits a
signed NIP-56 report (kind 1984) referencing the offending post; clients hide reported
posts from a moderator (the client-side filter + Moderation Log tab are Step 9).

- `moderators.ts` — hardcoded `MODERATOR_NPUBS` and `isModerator(pubkey)`. Only reports
  signed by these npubs count. Moderators act on a posting npub, never the real identity.
- `report.ts` — `buildRemoveReport(postId, …)` → unsigned kind-1984 event;
  `removePost(signer, postId, …)` signs it via the keystore (`Identity`); `reportedPostId`
  extracts the targeted post id (used by the Step 9 filter).

A moderation event flows through the same membership gate as any post — the moderator is a
bound member, so the relay accepts their kind-1984 event (kind 1984 is permitted).

Populate `MODERATOR_NPUBS` per community deployment.
