package com.stiq.client

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.util.Base64
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.WritableNativeMap
import java.io.ByteArrayOutputStream
import java.security.MessageDigest

/**
 * StiqImageModule — Tier 2 image sanitization (PLAN.md §3.2).
 *
 * Decodes untrusted image bytes into a Bitmap, downscales, and RE-ENCODES to a fresh JPEG.
 * Re-encoding from a decoded Bitmap inherently DROPS all metadata (EXIF GPS/camera, ICC
 * profiles, embedded thumbnails) and normalizes the file to a single known-safe format —
 * neutering both the privacy leak of a geotagged photo and most "malicious file" polyglots.
 * A file the platform decoder rejects (or that isn't really an image) throws, so it never
 * reaches a renderer.
 *
 * Returns the sanitized bytes, their sha256 (the value pinned into the NIP-94 `imeta` `x`
 * tag), the dimensions, and a small RGBA thumbnail used by the JS BlurHash encoder.
 */
class StiqImageModule(reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

    override fun getName(): String = "StiqImage"

    @ReactMethod
    fun process(bytesBase64: String, maxDim: Int, promise: Promise) {
        Thread {
            try {
                val input = Base64.decode(bytesBase64, Base64.DEFAULT)
                val src = BitmapFactory.decodeByteArray(input, 0, input.size)
                    ?: throw Exception("input is not a decodable image")

                val limit = if (maxDim > 0) maxDim else 1280
                val scaled = scaleWithin(src, limit)

                val out = ByteArrayOutputStream()
                scaled.compress(Bitmap.CompressFormat.JPEG, 85, out)
                val processed = out.toByteArray()

                val thumb = makeThumb(scaled, 32)
                val tw = thumb.width
                val th = thumb.height
                val pixels = IntArray(tw * th)
                thumb.getPixels(pixels, 0, tw, 0, 0, tw, th)
                val rgba = ByteArray(tw * th * 4)
                for (i in pixels.indices) {
                    val p = pixels[i]
                    rgba[i * 4] = ((p shr 16) and 0xff).toByte()     // R
                    rgba[i * 4 + 1] = ((p shr 8) and 0xff).toByte()  // G
                    rgba[i * 4 + 2] = (p and 0xff).toByte()          // B
                    rgba[i * 4 + 3] = ((p shr 24) and 0xff).toByte() // A
                }

                val result = WritableNativeMap().apply {
                    putString("base64", Base64.encodeToString(processed, Base64.NO_WRAP))
                    putString("mime", "image/jpeg")
                    putInt("width", scaled.width)
                    putInt("height", scaled.height)
                    putInt("size", processed.size)
                    putString("sha256", sha256Hex(processed))
                    putMap("thumb", WritableNativeMap().apply {
                        putInt("width", tw)
                        putInt("height", th)
                        putString("rgbaBase64", Base64.encodeToString(rgba, Base64.NO_WRAP))
                    })
                }
                promise.resolve(result)
            } catch (e: Exception) {
                promise.reject("IMAGE_ERROR", e.message ?: "image processing failed")
            }
        }.start()
    }

    private fun scaleWithin(src: Bitmap, maxDim: Int): Bitmap {
        val w = src.width
        val h = src.height
        if (w <= maxDim && h <= maxDim) return src
        val ratio = maxDim.toDouble() / maxOf(w, h)
        val nw = maxOf(1, (w * ratio).toInt())
        val nh = maxOf(1, (h * ratio).toInt())
        return Bitmap.createScaledBitmap(src, nw, nh, true)
    }

    private fun makeThumb(src: Bitmap, maxDim: Int): Bitmap {
        val w = src.width
        val h = src.height
        val ratio = maxDim.toDouble() / maxOf(w, h)
        val nw = maxOf(1, (w * ratio).toInt())
        val nh = maxOf(1, (h * ratio).toInt())
        return Bitmap.createScaledBitmap(src, nw, nh, true)
    }

    private fun sha256Hex(bytes: ByteArray): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
        return digest.joinToString("") { "%02x".format(it) }
    }
}
