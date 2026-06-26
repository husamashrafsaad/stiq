//
//  StiqKeystore.swift — hardware-backed secure storage (PLAN.md §3.3 / Step 7).
//
//  iOS counterpart of android/.../StiqKeystoreModule.kt. Satisfies the JS SecureStorage
//  interface in client/src/keys/nativeKeystore.ts:
//      setItem(key, value) -> Promise<void>
//      getItem(key)        -> Promise<string | null>
//      removeItem(key)     -> Promise<void>
//
//  Values are stored as Keychain generic-password items with
//  kSecAttrAccessibleWhenUnlockedThisDeviceOnly: device-only (never synced to iCloud /
//  another device) and readable only while the device is unlocked. The item data is
//  protected at rest by the Secure Enclave-backed class key. There is no export path.
//
//  Note on the biometric gate: the app enforces its own PIN / duress-wipe lock layer
//  (client/src/lock), so this store intentionally does NOT attach a per-access biometry
//  ACL (which would prompt Face ID on every read and is what the Android module does in
//  practice — a non-exportable key with no per-op user-auth). Device-only + when-unlocked
//  is the faithful parity with android/StiqKeystoreModule.kt.
//

import Foundation
import Security

@objc(StiqKeystore)
class StiqKeystore: NSObject {

  /// Keychain service namespace. Keys map to kSecAttrAccount under this service.
  private let service = "com.stiq.client.secure"

  @objc static func requiresMainQueueSetup() -> Bool { false }

  private func baseQuery(_ key: String) -> [String: Any] {
    return [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: service,
      kSecAttrAccount as String: key,
    ]
  }

  @objc(setItem:value:resolver:rejecter:)
  func setItem(_ key: String,
               value: String,
               resolver resolve: @escaping RCTPromiseResolveBlock,
               rejecter reject: @escaping RCTPromiseRejectBlock) {
    DispatchQueue.global(qos: .userInitiated).async {
      guard let data = value.data(using: .utf8) else {
        reject("KEYSTORE_ERROR", "value not UTF-8 encodable", nil)
        return
      }
      // Delete any existing item first, then add — an idempotent "upsert".
      SecItemDelete(self.baseQuery(key) as CFDictionary)

      var attrs = self.baseQuery(key)
      attrs[kSecValueData as String] = data
      attrs[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly

      let status = SecItemAdd(attrs as CFDictionary, nil)
      if status == errSecSuccess {
        resolve(nil)
      } else {
        reject("KEYSTORE_ERROR", "SecItemAdd failed (\(status))", nil)
      }
    }
  }

  @objc(getItem:resolver:rejecter:)
  func getItem(_ key: String,
               resolver resolve: @escaping RCTPromiseResolveBlock,
               rejecter reject: @escaping RCTPromiseRejectBlock) {
    DispatchQueue.global(qos: .userInitiated).async {
      var query = self.baseQuery(key)
      query[kSecReturnData as String] = true
      query[kSecMatchLimit as String] = kSecMatchLimitOne

      var item: CFTypeRef?
      let status = SecItemCopyMatching(query as CFDictionary, &item)
      switch status {
      case errSecSuccess:
        if let data = item as? Data, let str = String(data: data, encoding: .utf8) {
          resolve(str)
        } else {
          resolve(nil)
        }
      case errSecItemNotFound:
        resolve(nil) // contract: missing key resolves to null, not an error
      default:
        reject("KEYSTORE_ERROR", "SecItemCopyMatching failed (\(status))", nil)
      }
    }
  }

  @objc(removeItem:resolver:rejecter:)
  func removeItem(_ key: String,
                  resolver resolve: @escaping RCTPromiseResolveBlock,
                  rejecter reject: @escaping RCTPromiseRejectBlock) {
    DispatchQueue.global(qos: .userInitiated).async {
      let status = SecItemDelete(self.baseQuery(key) as CFDictionary)
      if status == errSecSuccess || status == errSecItemNotFound {
        resolve(nil)
      } else {
        reject("KEYSTORE_ERROR", "SecItemDelete failed (\(status))", nil)
      }
    }
  }
}
