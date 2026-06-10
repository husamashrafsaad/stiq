# relay/

Forked Nostr relay — a "dumb" message broker that only verifies signatures and stores
text. **Not yet implemented** — this is the Step 1 placeholder.

## Scope (PLAN.md Steps 2–3)

- **Step 2** — Fork `nostr-rs-relay` (Rust) or `strfry` (Go); add an `allowed_pubkeys`
  config plus a rejection hook that drops any event whose signer is not whitelisted,
  **before storage**. Whitelist must pass kinds `1`, `7`, comments, `1984` (and a
  `1059` exemption per PLAN.md §4.1 for NIP-17 DMs).
- **Step 3** — Deploy as a Tor v3 `.onion`; bind localhost only; deny all clearnet;
  disable all access logging (no IPs, not even Tor exit nodes).

## Decisions pending

- **Rust (`nostr-rs-relay`) vs Go (`strfry`)** — decide at the start of Step 2.
- **DM spam mitigation** for the `1059` whitelist exemption — (a) exempt / (b) NIP-13
  proof-of-work [recommended] / (c) per-circuit rate limit. See PLAN.md §4.1.

## Do not commit key material

`.onion` host keys (`hs_ed25519_secret_key`, `hostname`) are git-ignored. Never commit them.
