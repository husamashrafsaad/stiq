package com.stiq.client

import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import java.util.concurrent.TimeUnit

private const val SYNC_WORK_NAME = "stiq_background_sync"

/**
 * React Native bridge module for scheduling and cancelling the periodic background sync
 * (PLAN.md Obj. 4). The JS side calls scheduleSync() when the app backgrounds and
 * cancelSync() when it comes back to the foreground.
 */
class StiqWorkManagerModule(private val reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

    override fun getName(): String = "StiqWorkManager"

    /**
     * Schedule a jittered periodic sync. intervalMinutes is the target period (min 15, OS
     * enforced); flexMinutes is the flex window within which it can fire (provides jitter that
     * defeats fixed-schedule timing correlation). KEEP policy means a live request survives
     * multiple foreground→background cycles without stacking.
     */
    @ReactMethod
    fun scheduleSync(intervalMinutes: Int, flexMinutes: Int) {
        val interval = intervalMinutes.toLong().coerceAtLeast(15L)
        val flex = flexMinutes.toLong().coerceAtLeast(5L)

        val request = PeriodicWorkRequestBuilder<SyncWorker>(interval, TimeUnit.MINUTES, flex, TimeUnit.MINUTES)
            .setConstraints(
                Constraints.Builder()
                    // A sync needs the network (Tor bootstrap + relay). Without this, WorkManager fires
                    // with zero connectivity and wastes a full RN context + Tor bootstrap attempt.
                    .setRequiredNetworkType(NetworkType.CONNECTED)
                    .build()
            )
            .build()

        WorkManager.getInstance(reactContext).enqueueUniquePeriodicWork(
            SYNC_WORK_NAME,
            ExistingPeriodicWorkPolicy.KEEP,
            request,
        )
    }

    /** Cancel any pending or scheduled background sync. Called when the app foregrounds. */
    @ReactMethod
    fun cancelSync() {
        WorkManager.getInstance(reactContext).cancelUniqueWork(SYNC_WORK_NAME)
    }
}
