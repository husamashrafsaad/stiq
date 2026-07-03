package com.stiq.client

import android.media.MediaPlayer
import android.media.MediaRecorder
import android.util.Base64
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.WritableNativeMap
import java.io.File
import java.util.concurrent.Executors

/**
 * StiqAudioModule — self-contained voice recording + playback for NIP-A0 voice messages.
 *
 * STIQ has no media host: voice audio rides INLINE in the relay event (base64), so the module
 * records to a temp AAC/m4a file and returns the bytes as base64 (never a URL), and plays back
 * a base64 payload by staging it to a temp file. Mirrors the other Stiq* native modules; no
 * third-party audio dependency. RECORD_AUDIO must be granted (requested from JS) before record().
 */
class StiqAudioModule(private val reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

    private var recorder: MediaRecorder? = null
    private var recordFile: File? = null
    private var recordStartMs: Long = 0
    private var player: MediaPlayer? = null

    // MediaRecorder and MediaPlayer are NOT thread-safe: every prepare/start/stop/release plus the
    // temp-file I/O and base64 codec work must run off the shared NativeModules bridge thread yet
    // stay on ONE thread so lifecycle calls never race. A single-thread executor gives us both, and
    // it preserves the natural start→stop ordering the JS side issues.
    private val audio = Executors.newSingleThreadExecutor { r -> Thread(r, "StiqAudio").apply { isDaemon = true } }

    override fun getName(): String = "StiqAudio"

    @ReactMethod
    fun startRecording(promise: Promise) {
        audio.execute {
            try {
                stopRecorderQuietly()
                val file = File.createTempFile("stiq_voice_", ".m4a", reactContext.cacheDir)
                @Suppress("DEPRECATION")
                val rec = MediaRecorder().apply {
                    setAudioSource(MediaRecorder.AudioSource.MIC)
                    setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
                    setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
                    setAudioEncodingBitRate(48000)
                    setAudioSamplingRate(44100)
                    setOutputFile(file.absolutePath)
                    prepare()
                    start()
                }
                recorder = rec
                recordFile = file
                recordStartMs = System.currentTimeMillis()
                promise.resolve(null)
            } catch (e: Exception) {
                stopRecorderQuietly()
                promise.reject("RECORD_ERROR", e.message ?: "failed to start recording")
            }
        }
    }

    /** Stop recording and return {base64, mime, durationSec}. Deletes the temp file. */
    @ReactMethod
    fun stopRecording(promise: Promise) {
        audio.execute {
            val rec = recorder
            val file = recordFile
            if (rec == null || file == null) {
                promise.reject("RECORD_ERROR", "not recording")
                return@execute
            }
            try {
                val durationSec = ((System.currentTimeMillis() - recordStartMs) / 1000.0).toInt()
                try { rec.stop() } finally { rec.release() }
                recorder = null
                recordFile = null
                val bytes = file.readBytes()
                file.delete()
                if (bytes.isEmpty()) throw Exception("empty recording")
                val result = WritableNativeMap().apply {
                    putString("base64", Base64.encodeToString(bytes, Base64.NO_WRAP))
                    putString("mime", "audio/mp4")
                    putInt("durationSec", durationSec)
                    putInt("size", bytes.size)
                }
                promise.resolve(result)
            } catch (e: Exception) {
                recorder = null
                recordFile?.delete()
                recordFile = null
                promise.reject("RECORD_ERROR", e.message ?: "failed to stop recording")
            }
        }
    }

    /** Cancel an in-progress recording without returning audio. */
    @ReactMethod
    fun cancelRecording(promise: Promise) {
        audio.execute {
            stopRecorderQuietly()
            promise.resolve(null)
        }
    }

    /** Stage a base64 audio payload to a temp file and play it. Resolves when playback starts. */
    @ReactMethod
    fun playBase64(base64: String, promise: Promise) {
        audio.execute {
            try {
                stopPlayerQuietly()
                val bytes = Base64.decode(base64, Base64.DEFAULT)
                val file = File.createTempFile("stiq_play_", ".m4a", reactContext.cacheDir)
                file.writeBytes(bytes)
                val mp = MediaPlayer().apply {
                    setDataSource(file.absolutePath)
                    setOnCompletionListener {
                        it.release()
                        file.delete()
                        if (player === it) player = null
                    }
                    prepare()
                    start()
                }
                player = mp
                promise.resolve(null)
            } catch (e: Exception) {
                stopPlayerQuietly()
                promise.reject("PLAY_ERROR", e.message ?: "failed to play audio")
            }
        }
    }

    @ReactMethod
    fun stopPlayback(promise: Promise) {
        audio.execute {
            stopPlayerQuietly()
            promise.resolve(null)
        }
    }

    private fun stopRecorderQuietly() {
        try { recorder?.stop() } catch (_: Exception) {}
        try { recorder?.release() } catch (_: Exception) {}
        recorder = null
        try { recordFile?.delete() } catch (_: Exception) {}
        recordFile = null
    }

    private fun stopPlayerQuietly() {
        try { player?.stop() } catch (_: Exception) {}
        try { player?.release() } catch (_: Exception) {}
        player = null
    }

    override fun onCatalystInstanceDestroy() {
        // Tear down on the audio thread so MediaRecorder/MediaPlayer are only ever touched there,
        // then stop accepting new work.
        try {
            audio.execute {
                stopRecorderQuietly()
                stopPlayerQuietly()
            }
        } catch (_: Exception) {}
        audio.shutdown()
    }
}
