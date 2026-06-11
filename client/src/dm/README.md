# src/dm — encrypted direct messages (PLAN.md §3, §4.1 / Step 16)

NIP-17 sealed DMs via nostr-tools (seal = NIP-44 encryption, gift-wrap = NIP-59). The gift
wrap (kind 1059) is signed by an **ephemeral** key, so the relay and any observer never learn
the sender — only the recipient's key opens it.

- `dm.ts` — `sealDM(senderSK, recipientPub, text)` → kind-1059 wrap; `openDM(wrap, mySK)` →
  `{sender, text}`; `readInbox(wraps, mySK)` decrypts only our wraps (others throw and are
  skipped). Decrypted plaintext is **never persisted** — only the sealed wraps live in the
  cache (PLAN.md §4.1); they decrypt in memory on demand.
- `nip13.ts` — `mineEvent(event, difficulty)` mines a `nonce` tag to the target leading-zero
  bits; `countLeadingZeroBits`. This is how a sender pays the relay's DM proof-of-work gate
  (the §4.1 resolution; the relay verifies it in `relay/internal/membership/pow.go`).

## DEFERRED (needs your go-ahead / a follow-up)

**Wire NIP-13 PoW into the gift wrap.** nostr-tools' `wrapEvent` signs the kind-1059 wrap
internally and does not expose the `nonce` tag, so we can't mine PoW into it after the fact.
To publish DMs to *our* relay (which requires PoW on 1059), the gift wrap must be assembled
with a custom outer-wrap step that adds + mines the nonce before signing with the ephemeral
key. Both halves work and are tested independently (sealing + PoW mining); only this join is
left. Options: (a) build the custom wrap, or (b) switch the relay's DM gate to per-circuit
rate-limiting (§4.1 option c) instead of PoW. **Flagging for a decision.**

## Inbox (Step 17)

- `conversations.ts` — `buildConversations(messages)` groups decrypted DMs by peer (newest
  conversation first). `Identity.readInbox(wraps)` does the decryption via the keystore's
  transient `useSecretKey`, so plaintext never persists. `AppRuntime.sendDM`/`refreshInbox`
  wire it in; the duress wipe clears the gift wraps with the cache (tested).
- `components/InboxList`, `components/ConversationView` — the Messages tab UI.

## Native / on-device

- WebCrypto/randomness for sealing needs the RN polyfill (same as elsewhere).
