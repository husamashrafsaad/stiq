package com.stiq.client

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import java.io.File
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Encrypted-at-rest storage for downloaded issue bundles (NEWSSTAND_ARCHITECTURE.md §3, §4).
 *
 * A verified bundle zip is written to app-private storage, AES-256-GCM-encrypted under a
 * non-exportable AndroidKeystore key. The plaintext zip never lives on disk. Two consumers share
 * this vault IN-PROCESS so the plaintext bytes never cross the RN↔WebView bridge (which truncates
 * large payloads): the RN module (store/has/remove) at download time, and StiqIssueView (load) at
 * open time. At open time only the issueId crosses the bridge — the view reads + decrypts here.
 */
object BundleVault {
  private const val KEY_ALIAS = "stiq_newsstand_bundle_v1"
  private const val DIR = "newsstand_bundles"
  private const val IV_LEN = 12
  private const val TAG_BITS = 128

  /** issue ids are nostr event ids (exactly 64 lowercase hex) — validate before using as a filename. */
  private val ID_RE = Regex("^[0-9a-f]{64}$")

  private fun dir(ctx: Context): File = File(ctx.filesDir, DIR).apply { mkdirs() }

  private fun fileFor(ctx: Context, id: String): File? {
    if (!ID_RE.matches(id)) return null
    return File(dir(ctx), id)
  }

  private fun secretKey(): SecretKey {
    val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    (ks.getEntry(KEY_ALIAS, null) as? KeyStore.SecretKeyEntry)?.let { return it.secretKey }
    val kg = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
    kg.init(
      KeyGenParameterSpec.Builder(
        KEY_ALIAS,
        KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
      )
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .setKeySize(256)
        .build(),
    )
    return kg.generateKey()
  }

  @Synchronized
  fun store(ctx: Context, id: String, plain: ByteArray): Boolean {
    val f = fileFor(ctx, id) ?: return false
    val cipher = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE, secretKey()) }
    val iv = cipher.iv
    val ct = cipher.doFinal(plain)
    // Atomic-ish write: temp then rename, so a crash never leaves a half-written bundle.
    val tmp = File(f.parentFile, f.name + ".tmp")
    tmp.outputStream().use { it.write(iv); it.write(ct) }
    if (!tmp.renameTo(f)) {
      tmp.delete() // don't leak an orphaned encrypted .tmp on a failed replace (audit S6)
      return false
    }
    return true
  }

  @Synchronized
  fun load(ctx: Context, id: String): ByteArray? {
    val f = fileFor(ctx, id) ?: return null
    if (!f.exists()) return null
    return try {
      val all = f.readBytes()
      if (all.size <= IV_LEN) return null
      val iv = all.copyOfRange(0, IV_LEN)
      val ct = all.copyOfRange(IV_LEN, all.size)
      val cipher = Cipher.getInstance("AES/GCM/NoPadding").apply {
        init(Cipher.DECRYPT_MODE, secretKey(), GCMParameterSpec(TAG_BITS, iv))
      }
      cipher.doFinal(ct)
    } catch (e: Exception) {
      null
    }
  }

  fun has(ctx: Context, id: String): Boolean = fileFor(ctx, id)?.exists() == true

  @Synchronized
  fun remove(ctx: Context, id: String) {
    fileFor(ctx, id)?.delete()
  }

  @Synchronized
  fun clear(ctx: Context) {
    dir(ctx).listFiles()?.forEach { it.delete() }
  }
}

/**
 * RN module bridging the bundle vault. Bytes cross the native-MODULE bridge ONCE, at download time,
 * as base64 (the same path StiqImage already uses for large images). Nothing crosses at open time.
 */
class StiqNewsstandBundleModule(private val reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {

  override fun getName(): String = "StiqNewsstandBundle"

  @ReactMethod
  fun store(issueId: String, base64Zip: String, promise: Promise) {
    try {
      val bytes = Base64.decode(base64Zip, Base64.NO_WRAP)
      promise.resolve(BundleVault.store(reactContext, issueId, bytes))
    } catch (e: Exception) {
      promise.reject("store_failed", e)
    }
  }

  @ReactMethod
  fun has(issueId: String, promise: Promise) {
    promise.resolve(BundleVault.has(reactContext, issueId))
  }

  @ReactMethod
  fun remove(issueId: String, promise: Promise) {
    BundleVault.remove(reactContext, issueId)
    promise.resolve(null)
  }

  @ReactMethod
  fun clearAll(promise: Promise) {
    BundleVault.clear(reactContext)
    promise.resolve(null)
  }
}

/** Registers the newsstand bundle module AND the hermetic StiqIssueView. */
class StiqNewsstandBundlePackage : com.facebook.react.ReactPackage {
  override fun createNativeModules(
    reactContext: ReactApplicationContext,
  ): List<com.facebook.react.bridge.NativeModule> = listOf(StiqNewsstandBundleModule(reactContext))

  override fun createViewManagers(
    reactContext: ReactApplicationContext,
  ): List<com.facebook.react.uimanager.ViewManager<*, *>> = listOf(StiqIssueViewManager())
}
