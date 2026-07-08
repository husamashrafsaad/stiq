# src/lock — auto-lock, dual PIN, duress wipe (PLAN.md §3.5 / Steps 10–11)

Protects the app at rest. The biometric prompt and the lock/PIN screens are native; this is
the state + verification logic behind them.

- `autolock.ts` — `AutoLock` locks after inactivity (default `AUTO_LOCK_MS` = 60s). `touch()`
  refreshes the timer on user activity; `unlock()` opens the app after a successful check;
  `lock()` is immediate (timeout / backgrounding). Holds lock **state** only — never touches
  keys or data.
- `pin.ts` — `PinVault` registers two PIN slots (standard + duress) sealed with a slow, memory-hard
  **scrypt** KDF over a per-PIN salt in the hardware-backed `SecureStorage`. `verify(pin)` returns
  `'standard' | 'duress' | 'invalid'`. Blobs are scheme-tagged (`scrypt1:…`); a legacy single-SHA-256
  blob is still accepted and re-sealed to the KDF on the next successful entry.
- `attemptLimiter.ts` — `PinAttemptLimiter` persists a consecutive-failure counter in secure storage
  and, past a small free allowance, imposes an escalating lockout (verify rejects without checking the
  PIN). Wired into every PIN surface via `PinVault.verify`.
- `duress.ts` (Step 11) — `performDuressWipe` irrecoverably clears the key + credential
  (`Identity.reset`), both PINs (`PinVault.clear`), the cache incl. DMs (`EventStore.clear`),
  and the in-memory session. Each step is best-effort and independent, so a partial failure
  still leaves the device as clean as possible.
- `controller.ts` (Step 11) — `LockController.submitPin` routes: standard → unlock; duress →
  wipe then unlock to a now-blank app (**indistinguishable** from a normal unlock); invalid →
  stay locked. The `'wiped'` outcome is internal/test-only; the UI renders it identically to
  `'unlocked'`.

## Notes

- PINs are low-entropy, so the default `HashFn` is a slow, memory-hard scrypt KDF (finding #20) and
  `PinAttemptLimiter` rate-limits attempts (finding #21). The `HashFn` seam stays injectable so tests
  substitute a fast hash. scrypt params live in `pin.ts` and are self-described by the scheme tag, so
  they can be raised behind a new tag with verify re-sealing old blobs automatically.
- Native seam: WebCrypto `subtle.digest` needs a polyfill on RN; the biometric gate uses the
  platform API (e.g. `react-native-keychain` biometrics).
