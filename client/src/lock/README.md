# src/lock — auto-lock + dual PIN (PLAN.md §3.5 / Step 10)

Protects the app at rest. The biometric prompt and the lock/PIN screens are native; this is
the state + verification logic behind them.

- `autolock.ts` — `AutoLock` locks after inactivity (default `AUTO_LOCK_MS` = 60s). `touch()`
  refreshes the timer on user activity; `unlock()` opens the app after a successful check;
  `lock()` is immediate (timeout / backgrounding). Holds lock **state** only — never touches
  keys or data.
- `pin.ts` — `PinVault` registers two PIN slots (standard + duress) salted-and-hashed in the
  hardware-backed `SecureStorage`. `verify(pin)` returns `'standard' | 'duress' | 'invalid'`
  and performs **no destructive action** — Step 11 wires the `'duress'` result to the wipe.

## Notes

- PINs are low-entropy: production should swap the injectable `HashFn` for a slow KDF
  (PBKDF2/scrypt/argon2) and rate-limit attempts. The default is a single WebCrypto SHA-256.
- Native seam: WebCrypto `subtle.digest` needs a polyfill on RN; the biometric gate uses the
  platform API (e.g. `react-native-keychain` biometrics).
