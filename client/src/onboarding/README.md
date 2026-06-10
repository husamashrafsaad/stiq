# src/onboarding — invite QR onboarding (PLAN.md Step 6)

Out-of-band onboarding: users do not register. An admin pre-authorizes them and hands over
a QR invite. This module is the tested, pure-TS core; the QR *rendering* and camera
*scanning* are thin native/RN pieces (see "Native seam" below).

## Flow

```
ADMIN (offline device)                         USER (blank app)
─────────────────────                          ────────────────
createInvite(relayOnionUrl)                     tap "Scan Invite"
  → generates a fresh keypair                   scan QR  → text
  → returns { invite, npub, nsec }              SessionManager.acceptInvite(text)
add npub to relay allow list  ───────────────▶    → importInvite() validates:
render `invite` as a QR code                          • prefix + version
hand QR to the user                                   • relay is an .onion (no clearnet)
                                                      • nsec decodes to a 32-byte key
                                                  → in-memory Session {sk, npub, relayUrl}
```

The admin must add the returned `npub` to the relay's `allowed_pubkeys` (relay Step 2/3)
**before** the user connects, or the relay will reject their events.

## Wire format

```
stiq:invite:1;<nsec>;<relay-onion-ws-url>
```

Single QR-friendly line, no base64 (cross-platform). `;` is a safe delimiter — a bech32
`nsec` and a ws onion URL never contain it.

## Security notes

- `importInvite` **refuses a clearnet relay** — the invite relay must be an `.onion`.
- The secret key lives **in memory only** at this step. Step 7 moves it into the
  hardware-backed keystore (Android Keystore / iOS Secure Enclave); the session then keeps
  only a handle. `SessionManager.clear()` scrubs and drops it (used by the Step 11 duress
  wipe).
- The QR contains a private key: treat it as a secret. Generate on an offline device; do
  not log or screenshot it.

## Native seam (complete during the native build)

| Side | Piece | Suggested library |
|---|---|---|
| Admin | Render `invite` string as a QR | `react-native-qrcode-svg` |
| User | Scan QR → text → `acceptInvite` | `react-native-vision-camera` (code scanner) |

These are presentation only; all validation lives in `invite.ts` / `session.ts` and is
covered by `onboarding.test.ts`.
