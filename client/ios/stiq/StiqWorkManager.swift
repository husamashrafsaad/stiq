//
//  StiqWorkManager.swift — periodic background sync scheduler (PLAN.md Obj. 4).
//  iOS counterpart of android/.../StiqWorkManagerModule.kt (Android WorkManager).
//
//  JS contract (client/src/background/syncTask.ts):
//      scheduleSync(intervalMinutes, flexMinutes) -> void   (called when app backgrounds)
//      cancelSync()                               -> void   (called when app foregrounds)
//
//  iOS has no periodic background API; instead BGTaskScheduler runs a one-shot task that we
//  re-submit each time it fires. The task identifier "com.stiq.client.sync" is declared in
//  Info.plist (BGTaskSchedulerPermittedIdentifiers) and registered at launch in AppDelegate,
//  whose handler drives the sync and re-schedules the next run. `flexMinutes` provides random
//  jitter on earliestBeginDate that defeats fixed-schedule timing correlation, mirroring the
//  Android flex window.
//
//  NOTE: iOS BGAppRefreshTask grants only a short wall-clock budget and the OS — not the app —
//  decides if/when it runs (and never on a foregrounded app or in the simulator). Running the
//  full React Native headless JS sync inside that budget is a platform gap tracked in
//  docs/HANDOFF.md; the scheduling plumbing below is complete and correct.
//

import Foundation
import BackgroundTasks

@objc(StiqWorkManager)
class StiqWorkManager: NSObject {

  /// Must match Info.plist BGTaskSchedulerPermittedIdentifiers and AppDelegate registration.
  @objc static let taskIdentifier = "com.stiq.client.sync"

  @objc static func requiresMainQueueSetup() -> Bool { false }

  @objc(scheduleSync:flexMinutes:)
  func scheduleSync(_ intervalMinutes: NSNumber, flexMinutes: NSNumber) {
    // Coerce to sane floors, mirroring the Android module (interval >= 15, flex >= 5).
    let interval = max(intervalMinutes.doubleValue, 15.0)
    let flex = max(flexMinutes.doubleValue, 5.0)
    let jitter = Double.random(in: 0...(flex * 60.0))
    let earliest = Date(timeIntervalSinceNow: interval * 60.0 + jitter)

    let request = BGAppRefreshTaskRequest(identifier: Self.taskIdentifier)
    request.earliestBeginDate = earliest

    // Replace any in-flight request for this identifier so background cycles don't stack.
    BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: Self.taskIdentifier)
    do {
      try BGTaskScheduler.shared.submit(request)
    } catch {
      // Simulator and unentitled builds reject submit(); never surface to JS as a crash.
      NSLog("[StiqWorkManager] submit failed: \(error.localizedDescription)")
    }
  }

  @objc func cancelSync() {
    BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: Self.taskIdentifier)
  }
}
