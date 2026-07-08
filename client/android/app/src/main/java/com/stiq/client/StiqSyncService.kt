package com.stiq.client

import android.content.Intent
import com.facebook.react.HeadlessJsTaskService
import com.facebook.react.bridge.Arguments
import com.facebook.react.jstasks.HeadlessJsTaskConfig

/**
 * HeadlessJsTaskService that launches the `StiqBackgroundSync` JS task (PLAN.md Obj. 4).
 *
 * Started by SyncWorker when the periodic WorkManager alarm fires. React Native runs the
 * registered headless task in a JS context with no UI — it connects Tor, drains the relay
 * to EOSE, persists new events to the encrypted SQLite cache, then disconnects.
 *
 * The 90-second task timeout matches the hard wall-clock bound enforced by the JS task
 * itself. `allowedInForeground = false` means RN skips the task when the app is already
 * in the foreground (the main connection loop handles sync there).
 */
class StiqSyncService : HeadlessJsTaskService() {
    override fun getTaskConfig(intent: Intent?): HeadlessJsTaskConfig? {
        return HeadlessJsTaskConfig(
            "StiqBackgroundSync",
            Arguments.createMap(),
            90_000L,  // hard wall — JS task self-enforces same limit
            false,    // not allowed in foreground (main loop is live) — see onStartCommand
        )
    }

    /**
     * `allowedInForeground = false` does NOT make RN silently skip the task: React Native's
     * HeadlessJsTaskService.startTask() THROWS IllegalStateException ("Tried to start task ... while
     * in foreground, but this is not allowed.") when the app is foregrounded. WorkManager's periodic
     * SyncWorker can fire in the exact window the app is (re)entering the foreground — e.g. right at
     * cold launch, before App.tsx's workManager.cancelSync() lands — so that throw would crash the
     * whole process. The foreground main connection loop already syncs, so swallow it and stop: skip
     * this one background run instead of taking the app down.
     */
    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        return try {
            super.onStartCommand(intent, flags, startId)
        } catch (e: IllegalStateException) {
            stopSelf(startId)
            START_NOT_STICKY
        }
    }
}
