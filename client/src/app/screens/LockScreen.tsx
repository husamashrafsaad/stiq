/**
 * LockScreen — shown when an enrolled app is locked (PLAN.md §3.5). A numeric PIN pad
 * submits to onSubmitPin, which routes through LockController (standard vs duress).
 *
 * Security-critical UI rule (lock/controller.ts): a 'wiped' (duress) outcome MUST be
 * indistinguishable from a normal 'unlocked' — both simply let the app open. Only a
 * 'rejected' outcome surfaces anything to the user, and it shows a generic error so a
 * shoulder-surfer can't tell a wrong PIN from a duress PIN. On success this component does
 * nothing visible: the snapshot's lock state flips and routing moves on by itself.
 */
import React, {useState} from 'react';
import {Pressable, SafeAreaView, StyleSheet, Text, View} from 'react-native';
import type {UnlockOutcome} from '../../lock/controller';

const MAX_PIN = 12;

export interface LockScreenProps {
  /** Verifies the PIN; resolves to the unlock outcome. Absent on builds without a vault. */
  onSubmitPin?: (pin: string) => Promise<UnlockOutcome>;
}

export function LockScreen({onSubmitPin}: LockScreenProps): React.JSX.Element {
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const press = (digit: string) => {
    if (busy || pin.length >= MAX_PIN) return;
    setError('');
    setPin(prev => prev + digit);
  };

  const backspace = () => {
    if (busy) return;
    setError('');
    setPin(prev => prev.slice(0, -1));
  };

  const submit = async () => {
    if (busy || pin.length < 4 || !onSubmitPin) {
      if (pin.length < 4) setError('PIN must be at least 4 digits.');
      return;
    }
    setBusy(true);
    try {
      const outcome = await onSubmitPin(pin);
      // 'unlocked' and 'wiped' both just open the app (routing reacts to the snapshot).
      // Only a rejected PIN is surfaced — with a generic message (no duress disclosure).
      if (outcome === 'rejected') {
        setPin('');
        setError('Incorrect PIN. Try again.');
      }
    } catch {
      setPin('');
      setError('Incorrect PIN. Try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <SafeAreaView style={s.root}>
      <View style={s.header}>
        <Text style={s.title}>Locked</Text>
        <Text style={s.body}>Enter your PIN to continue.</Text>

        <View style={s.dots}>
          {Array.from({length: Math.max(pin.length, 4)}).map((_, i) => (
            <View key={i} style={[s.dot, i < pin.length && s.dotFilled]} />
          ))}
        </View>
        <Text style={s.error}>{error || ' '}</Text>
      </View>

      <View style={s.pad}>
        {[['1', '2', '3'], ['4', '5', '6'], ['7', '8', '9']].map(row => (
          <View key={row[0]} style={s.padRow}>
            {row.map(d => (
              <Key key={d} label={d} onPress={() => press(d)} disabled={busy} />
            ))}
          </View>
        ))}
        <View style={s.padRow}>
          <Key label="⌫" onPress={backspace} disabled={busy} muted />
          <Key label="0" onPress={() => press('0')} disabled={busy} />
          <Key label="✓" onPress={submit} disabled={busy || pin.length < 4} accent />
        </View>
      </View>
    </SafeAreaView>
  );
}

function Key({
  label,
  onPress,
  disabled,
  accent,
  muted,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  accent?: boolean;
  muted?: boolean;
}): React.JSX.Element {
  return (
    <Pressable
      style={[s.key, accent && s.keyAccent, disabled && s.keyDisabled]}
      onPress={disabled ? undefined : onPress}>
      <Text style={[s.keyText, accent && s.keyTextAccent, muted && s.keyTextMuted]}>
        {label}
      </Text>
    </Pressable>
  );
}

const s = StyleSheet.create({
  root: {flex: 1, backgroundColor: '#0b0b0b', justifyContent: 'space-between'},
  header: {alignItems: 'center', paddingTop: 80, paddingHorizontal: 28},
  title: {fontSize: 22, fontWeight: '700', color: '#f2f2f2', marginBottom: 8},
  body: {fontSize: 14, color: '#bbbbbb'},
  dots: {flexDirection: 'row', gap: 14, marginTop: 32},
  dot: {width: 12, height: 12, borderRadius: 6, borderWidth: 1, borderColor: '#444'},
  dotFilled: {backgroundColor: '#e8d5b0', borderColor: '#e8d5b0'},
  error: {fontSize: 13, color: '#d45', marginTop: 18, height: 18},

  pad: {paddingHorizontal: 36, paddingBottom: 48},
  padRow: {flexDirection: 'row', justifyContent: 'space-between', marginBottom: 18},
  key: {
    width: 76,
    height: 76,
    borderRadius: 38,
    backgroundColor: '#161616',
    borderWidth: 1,
    borderColor: '#262626',
    alignItems: 'center',
    justifyContent: 'center',
  },
  keyAccent: {backgroundColor: '#e8d5b0', borderColor: '#e8d5b0'},
  keyDisabled: {opacity: 0.4},
  keyText: {fontSize: 26, color: '#f2f2f2', fontWeight: '500'},
  keyTextAccent: {color: '#0b0b0b', fontWeight: '700'},
  keyTextMuted: {color: '#888'},
});
