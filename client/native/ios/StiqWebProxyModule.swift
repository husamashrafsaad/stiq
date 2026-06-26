// StiqWebProxyModule.swift — iOS stub (PLAN.md §3.2).
//
// SCAFFOLD: iOS WKWebView does NOT support a per-app SOCKS/HTTP proxy override the way
// Android's androidx.webkit ProxyController does. There is therefore NO safe full-page WebView
// path on iOS — routing a WKWebView through Tor cannot be guaranteed, and we never fall back to
// the OS network stack. `isSupported` returns false, so the JS SafeWebView stays in reader-mode
// (fetch over Tor → extract text) on iOS, which is fully leak-free.

import Foundation
import React

@objc(StiqWebProxy)
class StiqWebProxyModule: NSObject {

  @objc static func requiresMainQueueSetup() -> Bool { false }

  @objc(isSupported:rejecter:)
  func isSupported(_ resolve: RCTPromiseResolveBlock, rejecter reject: RCTPromiseRejectBlock) {
    resolve(false)
  }

  @objc(setProxy:port:resolver:rejecter:)
  func setProxy(_ host: String, port: NSNumber,
                resolver resolve: RCTPromiseResolveBlock, rejecter reject: RCTPromiseRejectBlock) {
    reject("UNSUPPORTED", "WKWebView cannot be SOCKS-proxied on iOS; use reader-mode", nil)
  }

  @objc(clearProxy:rejecter:)
  func clearProxy(_ resolve: RCTPromiseResolveBlock, rejecter reject: RCTPromiseRejectBlock) {
    resolve(nil)
  }
}
