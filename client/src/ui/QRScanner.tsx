/**
 * QRScanner — full-screen camera overlay for reading a QR code.
 *
 * Behavior (per spec):
 *   - Opens camera, scans continuously until a QR code is found
 *   - On first scan: saves the code to AsyncStorage (key: 'stiq_scanned_code')
 *     and calls onScanned(code)
 *   - Does NOT navigate or start any flow — the caller decides what to do with it
 *   - User can dismiss with the ✕ button without scanning anything
 */
import React, {useEffect, useRef, useState} from 'react';
import {
  Modal,
  PermissionsAndroid,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import {Camera, CameraType} from 'react-native-camera-kit';
import type {OnReadCodeData} from 'react-native-camera-kit/dist/CameraProps';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {colors, radius, space, weight} from './theme';

const SAVED_CODE_KEY = 'stiq_scanned_code';

export async function loadSavedScanCode(): Promise<string | null> {
  try {
    return await AsyncStorage.getItem(SAVED_CODE_KEY);
  } catch {
    return null;
  }
}

export async function clearSavedScanCode(): Promise<void> {
  try {
    await AsyncStorage.removeItem(SAVED_CODE_KEY);
  } catch {
    // ignore
  }
}

interface QRScannerProps {
  visible: boolean;
  onScanned: (code: string) => void;
  onDismiss: () => void;
}

async function requestCameraPermission(): Promise<boolean> {
  if (Platform.OS !== 'android') return true;
  try {
    const perm = PermissionsAndroid.PERMISSIONS.CAMERA;
    if (!perm) return false;
    const status = await PermissionsAndroid.request(perm, {
      title: 'Camera permission',
      message: 'STIQ needs the camera to scan join codes.',
      buttonPositive: 'Allow',
    });
    return status === PermissionsAndroid.RESULTS.GRANTED;
  } catch {
    return false;
  }
}

export function QRScanner({visible, onScanned, onDismiss}: QRScannerProps): React.JSX.Element {
  const [permitted, setPermitted] = useState(false);
  const [denied, setDenied] = useState(false);
  const scannedRef = useRef(false);

  useEffect(() => {
    if (!visible) {
      scannedRef.current = false;
      return;
    }
    void (async () => {
      const ok = await requestCameraPermission();
      if (ok) {
        setPermitted(true);
      } else {
        setDenied(true);
      }
    })();
  }, [visible]);

  const handleRead = (event: OnReadCodeData): void => {
    if (scannedRef.current) return;
    const code = event.nativeEvent.codeStringValue;
    if (!code) return;
    scannedRef.current = true;
    void AsyncStorage.setItem(SAVED_CODE_KEY, code).catch(() => {});
    onScanned(code);
  };

  return (
    <Modal
      visible={visible}
      animationType="slide"
      statusBarTranslucent
      onRequestClose={onDismiss}>
      <View style={s.root}>
        {permitted && (
          <Camera
            style={s.camera}
            cameraType={CameraType.Back}
            scanBarcode
            onReadCode={handleRead}
            showFrame
          />
        )}
        {denied && (
          <View style={s.denied}>
            <Text style={s.deniedText}>Camera permission denied.</Text>
            <Text style={s.deniedSub}>Allow camera access in Settings to scan QR codes.</Text>
          </View>
        )}
        {!permitted && !denied && (
          <View style={s.denied}>
            <Text style={s.deniedText}>Requesting camera…</Text>
          </View>
        )}
        {/* Viewfinder frame overlay */}
        <View style={s.overlay} pointerEvents="none">
          <View style={s.frame} />
          <Text style={s.hint}>Align the QR code inside the frame</Text>
        </View>
        <Pressable style={s.closeBtn} onPress={onDismiss} hitSlop={16}>
          <Text style={s.closeText}>✕</Text>
        </Pressable>
      </View>
    </Modal>
  );
}

const s = StyleSheet.create({
  root: {flex: 1, backgroundColor: '#000'},
  camera: {flex: 1},
  overlay: {
    ...StyleSheet.absoluteFillObject,
    justifyContent: 'center',
    alignItems: 'center',
  },
  frame: {
    width: 220,
    height: 220,
    borderWidth: 2,
    borderColor: colors.accent,
    borderRadius: radius.md,
    backgroundColor: 'transparent',
  },
  hint: {
    marginTop: space.md,
    color: '#fff',
    fontSize: 13,
    fontWeight: weight.medium,
    textShadowColor: 'rgba(0,0,0,0.8)',
    textShadowOffset: {width: 0, height: 1},
    textShadowRadius: 3,
  },
  closeBtn: {
    position: 'absolute',
    top: 52,
    right: 20,
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: 'rgba(0,0,0,0.5)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  closeText: {fontSize: 18, color: '#fff'},
  denied: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: space.xl,
  },
  deniedText: {color: '#fff', fontSize: 16, fontWeight: weight.semibold, textAlign: 'center'},
  deniedSub: {color: '#aaa', fontSize: 13, marginTop: space.sm, textAlign: 'center'},
});
