// StiqTorModule.swift — iOS native Tor module skeleton (PLAN.md Step 4).
//
// SCAFFOLD: build inside the generated ios/ project with Tor.framework + IPtProxy added
// via CocoaPods. Finish the TODOs. This file is not compiled in CI (no Xcode here).
//
// Satisfies the contract in client/src/tor/nativeBackend.ts:
//   - startTor(config) / stopTor()
//   - emits "StiqTorStatus" events shaped like TorBackendEvent
//
// Pods (Podfile):
//   pod 'Tor', '~> 408'        # Tor.framework (iCepa)
//   pod 'IPtProxy', '~> 4'     # bundles obfs4proxy + snowflake

import Foundation
import React
// import Tor
// import IPtProxy

@objc(StiqTor)
class StiqTorModule: RCTEventEmitter {

  private var hasListeners = false
  // private var torThread: TorThread?
  // private var torController: TorController?

  override static func requiresMainQueueSetup() -> Bool { false }
  override func supportedEvents() -> [String]! { ["StiqTorStatus"] }
  override func startObserving() { hasListeners = true }
  override func stopObserving() { hasListeners = false }

  private func emit(_ body: [String: Any]) {
    if hasListeners { sendEvent(withName: "StiqTorStatus", body: body) }
  }

  @objc(startTor:resolver:rejecter:)
  func startTor(_ config: NSDictionary,
                resolver resolve: @escaping RCTPromiseResolveBlock,
                rejecter reject: @escaping RCTPromiseRejectBlock) {
    emit(["kind": "starting"])

    // let transport = config["transport"] as? String ?? "obfs4"   // "obfs4" | "snowflake"
    // let bridgeLines = config["bridgeLines"] as? [String] ?? []
    // let socksPort = config["socksPort"] as? Int ?? 0

    // TODO:
    // 1. Start the bundled PT process via IPtProxy (obfs4 or snowflake).
    //      IPtProxyStart(...) -> gives the local PT port to reference in ClientTransportPlugin.
    // 2. Assemble torrc from torrc.template: DataDirectory, SOCKSPort, ClientTransportPlugin,
    //      UseBridges 1, and the Bridge <line> entries from bridgeLines.
    // 3. Launch TorThread with that configuration; attach a TorController.
    // 4. Observe bootstrap progress -> emit {kind:"bootstrapping", percent, summary}.
    // 5. On 100% bootstrapped, resolve the real SOCKS host/port ->
    //      emit {kind:"connected", socks:["host":"127.0.0.1","port": <port>]}.
    // 6. On failure, emit {kind:"error", message: ...}. NEVER open a non-Tor fallback.

    resolve(nil)
  }

  @objc(stopTor:rejecter:)
  func stopTor(_ resolve: @escaping RCTPromiseResolveBlock,
               rejecter reject: @escaping RCTPromiseRejectBlock) {
    // TODO: torController?.disconnect(); torThread?.cancel(); IPtProxyStop(...)
    emit(["kind": "stopped"])
    resolve(nil)
  }
}
