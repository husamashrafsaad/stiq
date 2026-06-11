# src/anoncomment — anonymous comments (PLAN.md §3.6 / Step 18)

Comments are **anonymous to the public but attributable to moderators**.

- `ephemeral.ts` — a fresh per-comment keypair signs the kind-1111 comment; the public never
  sees an author (cryptographic, not UI-only — the relay stores the events).
- `attribution.ts` — the author signs (with their real key) an attestation binding their
  npub to the ephemeral key. Only the author can produce it, so nobody can frame a member.
- `modcrypto.ts` — that attestation is NIP-44-encrypted from the ephemeral key to **each
  moderator**. Any moderator can decrypt (the ephemeral pubkey is public); non-moderators
  cannot.
- `comment.ts` — `createAnonymousComment` assembles it all (NIP-22 tags + encrypted
  attributions + NIP-13 PoW for the relay gate). `revealAuthor(comment, modSK)` recovers the
  author for a moderator; `publicAuthor()` is always null.

Relay: `relay/internal/policy/membership.go` admits ephemeral kind-1111 via PoW (like DMs),
not membership. Tested both sides:
- client — comment is ephemeral-signed, carries PoW, a moderator recovers the author, a
  non-moderator cannot;
- relay — anonymous comment with PoW accepted, without PoW rejected.

`AppRuntime.comment()` now produces anonymous comments; `CommentItem` shows "Anonymous"
(or the decrypted author on a moderator build).
