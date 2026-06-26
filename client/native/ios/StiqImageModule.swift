// StiqImageModule.swift — iOS port of the Tier-2 image sanitizer (PLAN.md §3.2).
//
// SCAFFOLD: compiles inside the generated ios/ project. Mirrors Android StiqImageModule:
//   process(bytesBase64, maxDim) -> { base64, mime, width, height, size, sha256, thumb }
//
// Decoding to a UIImage then re-encoding to JPEG drops all EXIF/GPS/ICC metadata and
// normalizes the format — the same sanitization guarantee as Android. A non-decodable input
// rejects, so it never reaches a renderer.

import Foundation
import React
import UIKit
import CryptoKit

@objc(StiqImage)
class StiqImageModule: NSObject {

  @objc static func requiresMainQueueSetup() -> Bool { false }

  @objc(process:maxDim:resolver:rejecter:)
  func process(_ bytesBase64: String, maxDim: NSNumber,
               resolver resolve: @escaping RCTPromiseResolveBlock,
               rejecter reject: @escaping RCTPromiseRejectBlock) {
    DispatchQueue.global(qos: .userInitiated).async {
      guard let data = Data(base64Encoded: bytesBase64), let image = UIImage(data: data) else {
        reject("IMAGE_ERROR", "input is not a decodable image", nil); return
      }
      let limit = CGFloat(maxDim.intValue > 0 ? maxDim.intValue : 1280)
      let scaled = self.scaleWithin(image, maxDim: limit)
      guard let jpeg = scaled.jpegData(compressionQuality: 0.85) else {
        reject("IMAGE_ERROR", "re-encode failed", nil); return
      }
      let sha = SHA256.hash(data: jpeg).map { String(format: "%02x", $0) }.joined()

      // 32px-wide RGBA thumbnail for the JS BlurHash encoder.
      let thumb = self.scaleWithin(scaled, maxDim: 32)
      let (rgba, tw, th) = self.rgbaBytes(thumb)

      resolve([
        "base64": jpeg.base64EncodedString(),
        "mime": "image/jpeg",
        "width": Int(scaled.size.width),
        "height": Int(scaled.size.height),
        "size": jpeg.count,
        "sha256": sha,
        "thumb": ["width": tw, "height": th, "rgbaBase64": Data(rgba).base64EncodedString()],
      ])
    }
  }

  private func scaleWithin(_ image: UIImage, maxDim: CGFloat) -> UIImage {
    let w = image.size.width, h = image.size.height
    if w <= maxDim && h <= maxDim { return image }
    let ratio = maxDim / max(w, h)
    let size = CGSize(width: floor(w * ratio), height: floor(h * ratio))
    let renderer = UIGraphicsImageRenderer(size: size)
    return renderer.image { _ in image.draw(in: CGRect(origin: .zero, size: size)) }
  }

  private func rgbaBytes(_ image: UIImage) -> ([UInt8], Int, Int) {
    guard let cg = image.cgImage else { return ([], 0, 0) }
    let w = cg.width, h = cg.height
    var pixels = [UInt8](repeating: 0, count: w * h * 4)
    let cs = CGColorSpaceCreateDeviceRGB()
    let ctx = CGContext(data: &pixels, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
                        space: cs, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
    ctx?.draw(cg, in: CGRect(x: 0, y: 0, width: w, height: h))
    return (pixels, w, h)
  }
}
