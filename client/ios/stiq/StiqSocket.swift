//
//  StiqSocket.swift — WebSocket tunnelled through Tor's SOCKS5 proxy (PLAN.md Step 5).
//  iOS counterpart of android/.../StiqSocketModule.kt.
//
//  JS contract (client/src/nostr/torSocket.ts):
//      connect(url, socksHost, socksPort) -> Promise<void>   (resolves on open)
//      send(message)                       -> Promise<void>
//      close()                             -> Promise<void>
//  Emits "StiqSocket" events:
//      {type:"open"} / {type:"message",data} / {type:"error",data} / {type:"close"}
//
//  Like the Android module, we do the SOCKS5 CONNECT and the WebSocket framing by hand on a
//  raw socket. The .onion hostname is sent to the proxy for remote resolution
//  (SOCKS5 ATYP=domain) — never resolved locally, so there is no DNS leak. A NSURLSession /
//  Network.framework WebSocket cannot be pointed at a SOCKS5 proxy on iOS, so a raw socket is
//  the correct primitive here.
//

import Foundation
import Darwin

@objc(StiqSocket)
class StiqSocket: RCTEventEmitter {

  private var hasListeners = false
  private var sockfd: Int32 = -1
  private var connId: Int = 0
  private let lock = NSLock()           // guards sockfd + writes (mirrors Kotlin writeLock)

  enum SocketError: Error { case fail(String) }

  override static func requiresMainQueueSetup() -> Bool { false }
  override func supportedEvents() -> [String]! { ["StiqSocket"] }
  override func startObserving() { hasListeners = true }
  override func stopObserving() { hasListeners = false }

  private func emit(_ type: String, _ data: String?) {
    guard hasListeners else { return }
    var body: [String: Any] = ["type": type]
    if let d = data { body["data"] = d }
    sendEvent(withName: "StiqSocket", body: body)
  }

  // ── React methods ──────────────────────────────────────────────────────────────────────

  @objc(connect:socksHost:socksPort:resolver:rejecter:)
  func connect(_ url: String,
               socksHost: String,
               socksPort: NSNumber,
               resolver resolve: @escaping RCTPromiseResolveBlock,
               rejecter reject: @escaping RCTPromiseRejectBlock) {
    let id = nextConnId()
    closeSocketQuietly()

    DispatchQueue.global(qos: .userInitiated).async {
      do {
        guard let comps = URLComponents(string: url), let host = comps.host else {
          throw SocketError.fail("invalid url")
        }
        let port = comps.port ?? 80
        let path = (comps.percentEncodedPath.isEmpty ? "/" : comps.percentEncodedPath)
          + (comps.percentEncodedQuery.map { "?\($0)" } ?? "")

        let fd = try self.tcpConnect(socksHost, Int32(socksPort.intValue))
        do {
          try self.socks5Connect(fd, host: host, port: port)
          try self.wsHandshake(fd, host: host, port: port, path: path)
        } catch {
          Darwin.close(fd)
          throw error
        }

        if self.currentConnId() != id { Darwin.close(fd); return }
        self.lock.lock(); self.sockfd = fd; self.lock.unlock()

        self.emit("open", nil)
        resolve(nil)

        self.readLoop(fd, id: id)
      } catch {
        if self.currentConnId() == id {
          self.emit("error", error.localizedDescription)
        }
        reject("WS_ERROR", error.localizedDescription, nil)
      }
    }
  }

  @objc(send:resolver:rejecter:)
  func send(_ message: String,
            resolver resolve: @escaping RCTPromiseResolveBlock,
            rejecter reject: @escaping RCTPromiseRejectBlock) {
    lock.lock()
    let fd = sockfd
    lock.unlock()
    guard fd >= 0 else { reject("WS_CLOSED", "socket not open", nil); return }
    do {
      try writeFrame(fd, opcode: 0x1, payload: Array(message.utf8))
      resolve(nil)
    } catch {
      reject("WS_CLOSED", error.localizedDescription, nil)
    }
  }

  @objc(close:rejecter:)
  func close(_ resolve: @escaping RCTPromiseResolveBlock,
             rejecter reject: @escaping RCTPromiseRejectBlock) {
    _ = nextConnId()
    closeSocketQuietly()
    resolve(nil)
  }

  // ── connId helpers (invalidate a stale reader so it can't emit after we move on) ─────────

  private func nextConnId() -> Int { lock.lock(); connId += 1; let v = connId; lock.unlock(); return v }
  private func currentConnId() -> Int { lock.lock(); let v = connId; lock.unlock(); return v }

  // ── SOCKS5 + WebSocket handshake ─────────────────────────────────────────────────────────

  private func socks5Connect(_ fd: Int32, host: String, port: Int) throws {
    try writeAll(fd, [0x05, 0x01, 0x00])             // VER, 1 method, NO-AUTH
    let sel = try readFully(fd, 2)
    if sel[0] != 0x05 || sel[1] != 0x00 { throw SocketError.fail("SOCKS auth refused") }

    let h = Array(host.utf8)
    var req: [UInt8] = [0x05, 0x01, 0x00, 0x03, UInt8(h.count)]  // CONNECT, ATYP=domain
    req.append(contentsOf: h)
    req.append(UInt8((port >> 8) & 0xff))
    req.append(UInt8(port & 0xff))
    try writeAll(fd, req)

    let rep = try readFully(fd, 4)                   // VER, REP, RSV, ATYP
    if rep[1] != 0x00 { throw SocketError.fail("SOCKS connect failed rep=\(rep[1])") }
    switch rep[3] {
    case 0x01: _ = try readFully(fd, 6)              // IPv4 + port
    case 0x04: _ = try readFully(fd, 18)             // IPv6 + port
    case 0x03: let l = Int(try readFully(fd, 1)[0]); _ = try readFully(fd, l + 2)
    default: throw SocketError.fail("SOCKS bad ATYP")
    }
  }

  private func wsHandshake(_ fd: Int32, host: String, port: Int, path: String) throws {
    var key = [UInt8](repeating: 0, count: 16)
    _ = SecRandomCopyBytes(kSecRandomDefault, key.count, &key)
    let keyB64 = Data(key).base64EncodedString()
    let hostHeader = port == 80 ? host : "\(host):\(port)"
    let req = "GET \(path) HTTP/1.1\r\n"
      + "Host: \(hostHeader)\r\n"
      + "Upgrade: websocket\r\n"
      + "Connection: Upgrade\r\n"
      + "Sec-WebSocket-Key: \(keyB64)\r\n"
      + "Sec-WebSocket-Version: 13\r\n\r\n"
    try writeAll(fd, Array(req.utf8))

    // Read response headers up to CRLFCRLF.
    var bytes = [UInt8]()
    while true {
      let b = readOne(fd)
      if b < 0 { throw SocketError.fail("WS handshake EOF") }
      bytes.append(UInt8(b))
      if bytes.count >= 4
        && bytes[bytes.count - 4] == 0x0d && bytes[bytes.count - 3] == 0x0a
        && bytes[bytes.count - 2] == 0x0d && bytes[bytes.count - 1] == 0x0a { break }
    }
    let head = String(decoding: bytes, as: UTF8.self)
    let status = head.split(separator: "\r\n", maxSplits: 1).first.map(String.init) ?? ""
    if !status.contains("101") { throw SocketError.fail("WS upgrade failed: \(status)") }
  }

  // ── Frame I/O ────────────────────────────────────────────────────────────────────────────

  private func readLoop(_ fd: Int32, id: Int) {
    var message = [UInt8]()
    do {
      while currentConnId() == id {
        let b0 = readOne(fd)
        if b0 < 0 { break }
        let opcode = b0 & 0x0F
        let fin = (b0 & 0x80) != 0
        let b1 = readOne(fd)
        if b1 < 0 { break }
        let masked = (b1 & 0x80) != 0
        var len = UInt64(b1 & 0x7F)
        if len == 126 {
          let e = try readFully(fd, 2)
          len = (UInt64(e[0]) << 8) | UInt64(e[1])
        } else if len == 127 {
          let e = try readFully(fd, 8)
          len = 0
          for i in 0..<8 { len = (len << 8) | UInt64(e[i]) }
        }
        let mask = masked ? try readFully(fd, 4) : nil
        var payload = try readFully(fd, Int(len))
        if let m = mask {
          for i in 0..<payload.count { payload[i] ^= m[i % 4] }
        }

        switch opcode {
        case 0x1, 0x0:
          message.append(contentsOf: payload)
          if fin {
            let text = String(decoding: message, as: UTF8.self)
            message.removeAll(keepingCapacity: true)
            if currentConnId() == id { emit("message", text) }
          }
        case 0x9:                                   // ping -> pong
          try? writeFrame(fd, opcode: 0xA, payload: payload)
        case 0x8:                                    // close
          break
        default:                                     // 0xA pong: ignore
          break
        }
        if opcode == 0x8 { break }
      }
    } catch {
      // fall through to close
    }
    if currentConnId() == id {
      emit("close", nil)
      closeSocketQuietly()
    }
  }

  /// Write a client frame (always masked, single FIN frame). Thread-safe.
  private func writeFrame(_ fd: Int32, opcode: Int, payload: [UInt8]) throws {
    lock.lock()
    defer { lock.unlock() }
    var header = [UInt8]()
    header.append(UInt8(0x80 | opcode))
    let len = payload.count
    if len < 126 {
      header.append(UInt8(0x80 | len))
    } else if len < 65536 {
      header.append(0x80 | 126)
      header.append(UInt8((len >> 8) & 0xff))
      header.append(UInt8(len & 0xff))
    } else {
      header.append(0x80 | 127)
      for i in stride(from: 7, through: 0, by: -1) {
        header.append(UInt8((UInt64(len) >> (8 * UInt64(i))) & 0xff))
      }
    }
    var mask = [UInt8](repeating: 0, count: 4)
    _ = SecRandomCopyBytes(kSecRandomDefault, 4, &mask)
    header.append(contentsOf: mask)
    var masked = [UInt8](repeating: 0, count: len)
    for i in 0..<len { masked[i] = payload[i] ^ mask[i % 4] }
    try writeAllLocked(fd, header)
    try writeAllLocked(fd, masked)
  }

  // ── Raw POSIX socket helpers ─────────────────────────────────────────────────────────────

  private func tcpConnect(_ host: String, _ port: Int32) throws -> Int32 {
    var hints = addrinfo()
    hints.ai_family = AF_UNSPEC
    hints.ai_socktype = SOCK_STREAM
    hints.ai_protocol = IPPROTO_TCP
    var res: UnsafeMutablePointer<addrinfo>?
    let rc = getaddrinfo(host, String(port), &hints, &res)
    guard rc == 0, let first = res else { throw SocketError.fail("getaddrinfo \(host):\(port) failed") }
    defer { freeaddrinfo(res) }

    var fd: Int32 = -1
    var p: UnsafeMutablePointer<addrinfo>? = first
    while let info = p {
      fd = socket(info.pointee.ai_family, info.pointee.ai_socktype, info.pointee.ai_protocol)
      if fd >= 0 {
        if Darwin.connect(fd, info.pointee.ai_addr, info.pointee.ai_addrlen) == 0 { break }
        Darwin.close(fd); fd = -1
      }
      p = info.pointee.ai_next
    }
    if fd < 0 { throw SocketError.fail("connect failed to \(host):\(port)") }
    return fd
  }

  private func writeAll(_ fd: Int32, _ data: [UInt8]) throws {
    var off = 0
    try data.withUnsafeBytes { raw in
      guard let base = raw.baseAddress else { return }
      while off < data.count {
        let n = write(fd, base + off, data.count - off)
        if n <= 0 { throw SocketError.fail("write failed") }
        off += n
      }
    }
  }

  /// writeAll variant used while `lock` is already held (writeFrame holds it).
  private func writeAllLocked(_ fd: Int32, _ data: [UInt8]) throws {
    var off = 0
    try data.withUnsafeBytes { raw in
      guard let base = raw.baseAddress else { return }
      while off < data.count {
        let n = write(fd, base + off, data.count - off)
        if n <= 0 { throw SocketError.fail("write failed") }
        off += n
      }
    }
  }

  private func readFully(_ fd: Int32, _ n: Int) throws -> [UInt8] {
    var buf = [UInt8](repeating: 0, count: max(n, 0))
    if n <= 0 { return buf }
    var off = 0
    try buf.withUnsafeMutableBytes { raw in
      guard let base = raw.baseAddress else { return }
      while off < n {
        let r = read(fd, base + off, n - off)
        if r <= 0 { throw SocketError.fail("EOF") }
        off += r
      }
    }
    return buf
  }

  private func readOne(_ fd: Int32) -> Int {
    var b: UInt8 = 0
    let r = read(fd, &b, 1)
    return r == 1 ? Int(b) : -1
  }

  private func closeSocketQuietly() {
    lock.lock()
    if sockfd >= 0 { Darwin.close(sockfd); sockfd = -1 }
    lock.unlock()
  }
}
