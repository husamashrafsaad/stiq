/**
 * voiceRecorder — JS bridge to the native StiqAudio module for NIP-A0 voice messages.
 *
 * Records to a temp AAC/m4a file natively and returns the audio as base64 (STIQ carries voice
 * INLINE in the relay event — no media host). Requests RECORD_AUDIO on demand and enforces the
 * size/duration caps from feed/voice.ts so a clip never bloats the relay.
 */
import {NativeModules, PermissionsAndroid, Platform} from 'react-native';
import {MAX_VOICE_BYTES, MAX_VOICE_SECONDS, base64ByteLength, type VoiceMessage} from '../feed/voice';

interface StiqAudioNative {
  startRecording(): Promise<void>;
  stopRecording(): Promise<{base64: string; mime: string; durationSec: number; size: number}>;
  cancelRecording(): Promise<void>;
  playBase64(base64: string): Promise<void>;
  stopPlayback(): Promise<void>;
}

function native(): StiqAudioNative | undefined {
  return (NativeModules as {StiqAudio?: StiqAudioNative}).StiqAudio;
}

/** True when the native audio module is linked (voice can be recorded/played on this build). */
export function voiceSupported(): boolean {
  return !!native();
}

/** Ask for microphone permission (Android runtime). Returns true when granted. */
export async function ensureMicPermission(): Promise<boolean> {
  if (Platform.OS !== 'android') return true;
  try {
    const perm = PermissionsAndroid.PERMISSIONS.RECORD_AUDIO;
    if (!perm) return false;
    const granted = await PermissionsAndroid.request(
      perm,
      {
        title: 'Microphone access',
        message: 'Allow recording a voice message.',
        buttonPositive: 'Allow',
        buttonNegative: 'Cancel',
      },
    );
    return granted === PermissionsAndroid.RESULTS.GRANTED;
  } catch {
    return false;
  }
}

/** Begin recording. Throws if the module is missing or permission is denied. */
export async function startRecording(): Promise<void> {
  const mod = native();
  if (!mod) throw new Error('voice recording is not available on this build');
  if (!(await ensureMicPermission())) throw new Error('microphone permission denied');
  await mod.startRecording();
}

/**
 * Stop recording and return the clip as a VoiceMessage. Rejects (and the caller should discard)
 * if the clip exceeds the inline size cap.
 */
export async function stopRecording(): Promise<VoiceMessage> {
  const mod = native();
  if (!mod) throw new Error('voice recording is not available on this build');
  const {base64, mime, durationSec} = await mod.stopRecording();
  if (base64ByteLength(base64) > MAX_VOICE_BYTES) {
    throw new Error(`clip too long — keep it under ${MAX_VOICE_SECONDS}s`);
  }
  return {audioBase64: base64, mimeType: mime, durationSec};
}

/** Discard an in-progress recording. */
export async function cancelRecording(): Promise<void> {
  await native()?.cancelRecording();
}

/** Play an inline voice clip. */
export async function playVoice(voice: VoiceMessage): Promise<void> {
  const mod = native();
  if (!mod) throw new Error('voice playback is not available on this build');
  await mod.playBase64(voice.audioBase64);
}

/** Stop any current playback. */
export async function stopPlayback(): Promise<void> {
  await native()?.stopPlayback();
}
