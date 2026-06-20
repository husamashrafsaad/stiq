/**
 * PinPad — the reusable, "Telegram-like" numeric PIN entry (reference screenshot 1).
 *
 * Used by the lock screen and the onboarding PIN step so the design language is identical
 * everywhere. Self-contained: it manages the entered digits internally and clears them after
 * each submit; the parent supplies the title/subtitle/error and reacts to onSubmit.
 *
 * Security note (see LockScreen): this component never reveals or distinguishes a duress PIN.
 * Any `hint` passed in is generic copy — callers must NOT pass the real duress PIN.
 */
import React, {useState} from 'react';
import {Pressable, StyleSheet, Text, View} from 'react-native';
import {colors, radius, space, type, weight} from './theme';

const MAX_PIN = 12;

export interface PinPadProps {
  title: string;
  subtitle?: string;
  /** Generic helper line under the pad (never the real duress PIN). */
  hint?: string;
  error?: string;
  /** Minimum digits before submit is enabled (default 4). */
  minLength?: number;
  busy?: boolean;
  submitLabel?: string;
  onSubmit: (pin: string) => void;
  onChange?: (pin: string) => void;
}

export function PinPad({
  title,
  subtitle,
  hint,
  error,
  minLength = 4,
  busy = false,
  submitLabel = '✓',
  onSubmit,
  onChange,
}: PinPadProps): React.JSX.Element {
  const [pin, setPin] = useState('');

  const update = (next: string): void => {
    setPin(next);
    onChange?.(next);
  };
  const press = (digit: string): void => {
    if (busy || pin.length >= MAX_PIN) return;
    update(pin + digit);
  };
  const backspace = (): void => {
    if (busy) return;
    update(pin.slice(0, -1));
  };
  const submit = (): void => {
    if (busy || pin.length < minLength) return;
    onSubmit(pin);
    update(''); // clear for the next entry (re-prompt on rejection, next phase, etc.)
  };

  const dotCount = Math.max(pin.length, minLength);

  return (
    <View style={s.root}>
      <View style={s.header}>
        <View style={s.lockBadge}>
          <Text style={s.lockEmoji}>🔐</Text>
        </View>
        <Text style={s.title}>{title}</Text>
        {subtitle ? <Text style={s.subtitle}>{subtitle}</Text> : null}

        <View style={s.dots}>
          {Array.from({length: dotCount}).map((_, i) => (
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
          <Key
            label={submitLabel}
            onPress={submit}
            disabled={busy || pin.length < minLength}
            accent
          />
          <Key label="0" onPress={() => press('0')} disabled={busy} />
          <Key label="⌫" onPress={backspace} disabled={busy} muted />
        </View>
        {hint ? <Text style={s.hint}>{hint}</Text> : null}
      </View>
    </View>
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
      onPress={disabled ? undefined : onPress}
      android_ripple={{color: '#ffffff22', borderless: false}}>
      <Text style={[s.keyText, accent && s.keyTextAccent, muted && s.keyTextMuted]}>
        {label}
      </Text>
    </Pressable>
  );
}

const KEY_SIZE = 76;

const s = StyleSheet.create({
  root: {flex: 1, justifyContent: 'space-between'},
  header: {alignItems: 'center', paddingTop: 64, paddingHorizontal: space.xl},
  lockBadge: {
    width: 72,
    height: 72,
    borderRadius: 36,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: space.xl,
  },
  lockEmoji: {fontSize: 34},
  title: {fontSize: type.title, fontWeight: weight.bold, color: colors.textPrimary, marginBottom: space.sm},
  subtitle: {fontSize: type.label, color: colors.textSecondary},
  dots: {flexDirection: 'row', gap: 14, marginTop: space.xl},
  dot: {width: 12, height: 12, borderRadius: 6, borderWidth: 1, borderColor: colors.borderLight},
  dotFilled: {backgroundColor: colors.accent, borderColor: colors.accent},
  error: {fontSize: type.label, color: colors.danger, marginTop: space.lg, height: 18},

  pad: {paddingHorizontal: space.xxl, paddingBottom: 40, alignItems: 'center'},
  padRow: {flexDirection: 'row', justifyContent: 'space-between', marginBottom: space.lg, gap: space.lg},
  key: {
    width: KEY_SIZE,
    height: KEY_SIZE,
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  keyAccent: {backgroundColor: colors.accent},
  keyDisabled: {opacity: 0.35},
  keyText: {fontSize: 28, color: colors.textPrimary, fontWeight: weight.medium},
  keyTextAccent: {color: colors.onAccent, fontWeight: weight.bold},
  keyTextMuted: {color: colors.textSecondary},
  hint: {fontSize: type.caption, color: colors.textMuted, marginTop: space.sm, textAlign: 'center'},
});
