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
            false,    // skip when app is foregrounded (main loop is live)
        )
    }
}
