//
//  StiqTor.swift — bundled Tor daemon + obfs4/snowflake (PLAN.md Step 4).
//  iOS counterpart of android/.../StiqTorModule.kt.
//
//  JS contract (client/src/tor/nativeBackend.ts + types.ts):
//      startTor({transport, bridgeLines, socksPort, dataDir}) -> Promise<void>
//      stopTor()                                              -> Promise<void>
//      newCircuit()                                           -> Promise<void>   (App.tsx)
//  Emits "StiqTorStatus" with bodies shaped like TorBackendEvent:
//      {kind:"starting"} / {kind:"bootstrapping",percent,summary} /
//      {kind:"connected",socks:{host,port}} / {kind:"error",message} / {kind:"stopped"}
//
//  There is NO clearnet fallback: on any failure we emit {kind:"error"} and the JS layer goes
//  offline (mirrors the Android module and UnavailableTorBackend).
//
//  Tor.framework (iCepa, pod 'Tor') provides TORConfiguration / TORThread / TORController.
//  IPtProxy (pod 'IPtProxy' 5.x) provides the obfs4/webtunnel/snowflake transports via its
//  Controller API (same Go API as the Android build). Both are compiled in only when their
//  pods are present; the app always builds. When Tor.framework is absent the module reports
//  the Tor seam as unavailable — the documented device-gated state in docs/HANDOFF.md.
//
//  Direct (plain) Tor works with just pod 'Tor'. obfs4/webtunnel/snowflake additionally require
//  pod 'IPtProxy'; if a bridged transport is requested without it, we emit an error.
//

import Foundation

#if canImport(Tor)
import Tor
#endif
#if canImport(IPtProxy)
import IPtProxy
#endif

#if canImport(Tor)

@objc(StiqTor)
class StiqTor: RCTEventEmitter {

  private var hasListeners = false
  private var torThread: TORThread?
  private var torController: TORController?
  private var startResolve: RCTPromiseResolveBlock?
  private var resolved = false
  private var lastSocksPort = 9050

  #if canImport(IPtProxy)
  // IPtProxy permits ONE Controller per process; create lazily and reuse for the lifetime.
  private static var ptController: IPtProxyController?
  #endif

  override static func requiresMainQueueSetup() -> Bool { false }
  override func supportedEvents() -> [String]! { ["StiqTorStatus"] }
  override func startObserving() { hasListeners = true }
  override func stopObserving() { hasListeners = false }

  private func emit(_ body: [String: Any]) {
    if hasListeners { sendEvent(withName: "StiqTorStatus", body: body) }
  }

  // ── React methods ──────────────────────────────────────────────────────────────────────

  @objc(startTor:resolver:rejecter:)
  func startTor(_ config: NSDictionary,
                resolver resolve: @escaping RCTPromiseResolveBlock,
                rejecter reject: @escaping RCTPromiseRejectBlock) {
    emit(["kind": "starting"])
    startResolve = resolve
    resolved = false

    let transport = (config["transport"] as? String) ?? "obfs4"
    let bridgeLines = (config["bridgeLines"] as? [String]) ?? []

    DispatchQueue.global(qos: .userInitiated).async {
      do {
        // App-private state directory (Tor refuses group/other-accessible dirs).
        let support = try FileManager.default.url(
          for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
        let dataDir = support.appendingPathComponent("tor", isDirectory: true)
        try FileManager.default.createDirectory(at: dataDir, withIntermediateDirectories: true,
                                                attributes: [.posixPermissions: 0o700])
        let controlSocket = dataDir.appendingPathComponent("control.sock")

        var ptPort: Int? = nil
        if transport != "direct" {
          guard !bridgeLines.isEmpty else {
            throw NSError(domain: "StiqTor", code: 1,
                          userInfo: [NSLocalizedDescriptionKey: "bridgeLines required for \(transport)"])
          }
          ptPort = try Self.startPluggableTransport(transport, stateDir: dataDir)
        }

        let configuration = TORConfiguration()
        configuration.cookieAuthentication = true
        configuration.ignoreMissingTorrc = true
        configuration.dataDirectory = dataDir
        configuration.controlSocket = controlSocket

        var options: [String: String] = [
          "SocksPort": "auto",
          "AvoidDiskWrites": "1",
          "SafeLogging": "1",
          "ConfluxEnabled": "0",
          // Connection liveness / keep-alive (see docs/HANDOFF.md "Keeping Tor alive").
          // Keep the bundled Tor's connection + onion rendezvous circuit warm across idle
          // periods so the relay socket survives carrier-NAT timeouts, without churning a new
          // identity. iOS suspends the process when backgrounded regardless, so this matters
          // most while in use; reconnect-on-foreground covers the rest.
          "KeepalivePeriod": "60",                    // default 300
          "MaxCircuitDirtiness": "3600",              // don't rotate the live onion circuit (default 600)
          "CircuitsAvailableTimeout": "3600",         // keep a clean circuit pre-warmed (default 1800)
          "ConnectionPadding": "1",                   // keep TLS connection + NAT mapping warm
          "ReducedConnectionPadding": "0",            // favor liveness over battery on an active session
          "DormantTimeoutDisabledByIdleStreams": "1", // held-open relay socket counts as activity
          "DormantCanceledByStartup": "1",            // each launch starts ACTIVE, never dormant
        ]

        var args: [String] = []
        if transport != "direct", let pt = ptPort {
          options["UseBridges"] = "1"
          args += ["--ClientTransportPlugin", "\(transport) socks5 127.0.0.1:\(pt)"]
          for line in bridgeLines { args += ["--Bridge", line] }
        } else {
          options["UseBridges"] = "0"
        }
        configuration.options = NSMutableDictionary(dictionary: options)
        if !args.isEmpty { configuration.arguments = NSMutableArray(array: args) }

        let thread = TORThread(configuration: configuration)
        self.torThread = thread
        thread.start()

        // Give tor a moment to open the control socket, then connect + authenticate.
        Thread.sleep(forTimeInterval: 0.8)
        let controller = TORController(socketURL: controlSocket)
        self.torController = controller
        try self.connectAndAuthenticate(controller, dataDir: dataDir)
        self.observeBootstrap(controller)
      } catch {
        self.emit(["kind": "error", "message": error.localizedDescription])
        self.startResolve?(nil)
        self.startResolve = nil
      }
    }
  }

  @objc(stopTor:rejecter:)
  func stopTor(_ resolve: @escaping RCTPromiseResolveBlock,
               rejecter reject: @escaping RCTPromiseRejectBlock) {
    torController?.disconnect()
    torController = nil
    torThread?.cancel()
    torThread = nil
    Self.stopPluggableTransport()
    emit(["kind": "stopped"])
    resolve(nil)
  }

  @objc(newCircuit:rejecter:)
  func newCircuit(_ resolve: @escaping RCTPromiseResolveBlock,
                  rejecter reject: @escaping RCTPromiseRejectBlock) {
    guard let controller = torController else { resolve(nil); return }
    // SIGNAL NEWNYM: only used between FAILED onion attempts so each retry rides a new
    // rendezvous circuit — not to "refresh" a healthy connection (that would only cost
    // reachability). The observer returns true to stop after the first reply line.
    controller.sendCommand("SIGNAL", arguments: ["NEWNYM"], data: nil) { _, _, _ in
      resolve(nil)
      return true
    }
  }

  // ── Control connection / bootstrap ───────────────────────────────────────────────────────

  private func connectAndAuthenticate(_ controller: TORController, dataDir: URL) throws {
    if !controller.isConnected { try controller.connect() }
    let cookie = try Data(contentsOf: dataDir.appendingPathComponent("control_auth_cookie"))
    let sem = DispatchSemaphore(value: 0)
    var authError: Error?
    controller.authenticate(withData: cookie) { success, error in
      if !success {
        authError = error ?? NSError(domain: "StiqTor", code: 2,
                                     userInfo: [NSLocalizedDescriptionKey: "control auth failed"])
      }
      sem.signal()
    }
    _ = sem.wait(timeout: .now() + 10)
    if let e = authError { throw e }
  }

  private func observeBootstrap(_ controller: TORController) {
    controller.addObserver(forStatusEvents: {
      [weak self] (type, _, action, arguments) -> Bool in
      guard let self = self else { return true }
      guard type == "STATUS_CLIENT", action == "BOOTSTRAP" else { return true }
      let pct = Int(arguments?["PROGRESS"] ?? "0") ?? 0
      let summary = arguments?["SUMMARY"] ?? "Connecting"
      if pct >= 100 {
        if !self.resolved {
          self.resolved = true
          self.resolveConnected(controller)
        }
      } else if pct > 0 {
        self.emit(["kind": "bootstrapping", "percent": pct, "summary": summary])
      }
      return true
    })
  }

  private func resolveConnected(_ controller: TORController) {
    controller.getInfo(forKeys: ["net/listeners/socks"]) { [weak self] values in
      guard let self = self else { return }
      var port = self.lastSocksPort
      if let raw = values.first,
         let match = raw.range(of: #":(\d+)"#, options: .regularExpression) {
        let digits = raw[match].dropFirst() // drop ':'
        if let p = Int(digits) { port = p }
      }
      self.lastSocksPort = port
      self.emit(["kind": "connected", "socks": ["host": "127.0.0.1", "port": port]])
      self.startResolve?(nil)
      self.startResolve = nil
    }
  }

  // ── Pluggable transports (obfs4 / webtunnel / snowflake via IPtProxy) ────────────────────

  #if canImport(IPtProxy)
  private static func startPluggableTransport(_ transport: String, stateDir: URL) throws -> Int {
    let ctrl: IPtProxyController
    if let existing = ptController {
      ctrl = existing
    } else {
      guard let c = IPtProxyNewController(stateDir.path, false, false, "ERR", nil) else {
        throw NSError(domain: "StiqTor", code: 3,
                      userInfo: [NSLocalizedDescriptionKey: "IPtProxy controller init failed"])
      }
      ptController = c
      ctrl = c
    }
    let method: String
    switch transport {
    case "snowflake": method = IPtProxySnowflake
    case "webtunnel": method = IPtProxyWebtunnel
    default:          method = IPtProxyObfs4
    }
    try ctrl.start(method, proxy: nil)
    let port = ctrl.port(method)
    guard port > 0 else {
      throw NSError(domain: "StiqTor", code: 3,
                    userInfo: [NSLocalizedDescriptionKey: "IPtProxy failed to start \(transport) (port=\(port))"])
    }
    return Int(port)
  }

  private static func stopPluggableTransport() {
    // Stop the transports but keep the Controller (process singleton) for the next start.
    StiqTor.ptController?.stop(IPtProxyObfs4)
    StiqTor.ptController?.stop(IPtProxySnowflake)
    StiqTor.ptController?.stop(IPtProxyWebtunnel)
  }
  #else
  private static func startPluggableTransport(_ transport: String, stateDir: URL) throws -> Int {
    throw NSError(domain: "StiqTor", code: 4, userInfo: [NSLocalizedDescriptionKey:
      "pluggable transport \(transport) requires the IPtProxy pod; only 'direct' Tor is built"])
  }
  private static func stopPluggableTransport() {}
  #endif
}

#else
// ── Tor.framework not bundled in this build ──────────────────────────────────────────────
// The Tor native seam is device-gated (docs/HANDOFF.md §A). With no Tor.framework, the module
// reports the transport as unavailable so the JS layer surfaces a clean offline state — never
// a non-Tor fallback. Add `pod 'Tor'` (and optionally `pod 'IPtProxy'`) to activate it.

@objc(StiqTor)
class StiqTor: RCTEventEmitter {

  private var hasListeners = false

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
    emit(["kind": "error", "message": "Tor.framework not bundled — add pod 'Tor' to enable the bundled Tor daemon"])
    resolve(nil)
  }

  @objc(stopTor:rejecter:)
  func stopTor(_ resolve: @escaping RCTPromiseResolveBlock,
               rejecter reject: @escaping RCTPromiseRejectBlock) {
    emit(["kind": "stopped"])
    resolve(nil)
  }

  @objc(newCircuit:rejecter:)
  func newCircuit(_ resolve: @escaping RCTPromiseResolveBlock,
                  rejecter reject: @escaping RCTPromiseRejectBlock) {
    resolve(nil)
  }
}
#endif
