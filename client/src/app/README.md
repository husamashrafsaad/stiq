# src/app — navigation shell (PLAN.md §3.3, §3.5, §2)

Ties the screens together. A lightweight router (no navigation library — those pull heavy
native deps) selects one screen from app state; production can swap in `@react-navigation`.

- `route.ts` — `resolveScreen({enrolled, lock})` → `'onboarding' | 'lock' | 'feed'`.
  Onboarding gates everything; then the lock gates an enrolled app; then the feed.
- `AppShell.tsx` — renders the screen for the current state; supplied state by `App.tsx`.
- `screens/OnboardingScreen` — blank-app entry (two-way scan plugs in here).
- `screens/LockScreen` — locked entry (PIN pad / biometric plugs into the lock controller).
- `screens/MainScreen` — **Feed** / **Moderation Log** tabs + the composer + a connection
  banner. The feed reads from cache, so it renders even while offline.
- `screens/ModerationLogList` — hidden posts attributed to the moderator npub (Step 9).

## Wiring still pending the native build

`App.tsx` currently renders onboarding (`enrolled=false`) because reading the stored
identity and lock state needs the native secure keystore. On device:

- `enrolled` ← `Identity.isEnrolled()`; `lock` ← `LockController` / `AutoLock`.
- feed ← `buildFeed(store)` over the Tor-synced cache (Step 5).
- `onSubmit` ← `createPostPublisher(identity, relayClient)` — sign + publish over Tor.

All of those pieces exist and are unit-tested; only the native keystore/socket binding is
left, and the `MainScreen` feed/log/composer is render-tested with sample data.
