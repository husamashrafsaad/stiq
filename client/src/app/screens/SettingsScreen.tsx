/**
 * SettingsScreen — slide-up modal opened by tapping the "Stiq." header.
 *
 * Sections (in order):
 *   1. Profile     — tap to open own profile editor
 *   2. Drafts      — view/resume saved drafts
 *   3. Appearance  — dark / light mode toggle
 *   4. Storage     — delete rendered media, clear old cache
 *   5. Security    — disable PIN lock, kill switch
 */
import React, {useState} from 'react';
import {
  Alert,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
} from 'react-native';
import {colors, darkColors, lightColors, radius, space, type as typeScale, weight, type ColorMode, type Palette} from '../../ui/theme';
import type {Profile} from '../../profile/profile';

export interface SettingsScreenProps {
  visible: boolean;
  onClose: () => void;
  /** Current user's own profile. */
  profile?: Profile | null;
  /** Open the full profile editor view. */
  onOpenProfile?: () => void;
  /** Open the drafts list. */
  onOpenDrafts?: () => void;
  colorMode: ColorMode;
  onSetColorMode: (mode: ColorMode) => void;
  /** Called when the user requests a media cache clear. */
  onClearMediaCache?: () => void;
  /** Called when the user requests an old event cache clear. */
  onClearEventCache?: () => void;
  /** Whether PIN lock is currently enabled. */
  pinEnabled?: boolean;
  /** Toggle the PIN lock on/off (requires PIN verification externally). */
  onSetPinEnabled?: (enabled: boolean) => void;
}

export function SettingsScreen({
  visible,
  onClose,
  profile,
  onOpenProfile,
  onOpenDrafts,
  colorMode,
  onSetColorMode,
  onClearMediaCache,
  onClearEventCache,
  pinEnabled,
  onSetPinEnabled,
}: SettingsScreenProps): React.JSX.Element {
  const [clearing, setClearing] = useState(false);

  const handleClearMedia = (): void => {
    Alert.alert(
      'Delete rendered media?',
      'All locally cached images will be removed. They will reload when you scroll past them.',
      [
        {text: 'Cancel', style: 'cancel'},
        {
          text: 'Delete',
          style: 'destructive',
          onPress: () => {
            setClearing(true);
            onClearMediaCache?.();
            setTimeout(() => setClearing(false), 500);
          },
        },
      ],
    );
  };

  const handleClearCache = (): void => {
    Alert.alert(
      'Clear old cache?',
      'Events older than 30 days will be removed from local storage. Recent posts remain unaffected.',
      [
        {text: 'Cancel', style: 'cancel'},
        {text: 'Clear', style: 'destructive', onPress: () => { onClearEventCache?.(); }},
      ],
    );
  };

  const handlePinToggle = (value: boolean): void => {
    if (onSetPinEnabled) {
      onSetPinEnabled(value);
    }
  };

  const c: Palette = colorMode === 'light' ? lightColors : darkColors;

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <Pressable style={s.overlay} onPress={onClose}>
        <Pressable style={[s.sheet, {backgroundColor: c.surface}]}>
          {/* Drag indicator */}
          <View style={[s.dragHandle, {backgroundColor: c.border}]} />

          <Text style={[s.sheetTitle, {color: c.textPrimary}]}>Settings</Text>

          <ScrollView showsVerticalScrollIndicator={false} style={s.scroll}>

            {/* ── Profile ────────────────────────────────── */}
            <SectionHeader label="ACCOUNT" color={c.textMuted} />
            <SettingsRow
              icon="👤"
              label={profile?.name?.trim() || 'Anonymous member'}
              subtitle={profile ? `${profile.npub.slice(0, 16)}…` : undefined}
              onPress={() => { onOpenProfile?.(); onClose(); }}
              c={c}
            />
            <SettingsRow
              icon="📝"
              label="Drafts"
              onPress={() => { onOpenDrafts?.(); onClose(); }}
              c={c}
            />

            {/* ── Appearance ─────────────────────────────── */}
            <SectionHeader label="APPEARANCE" color={c.textMuted} />
            <View style={[s.row, {backgroundColor: c.surfaceAlt}]}>
              <Text style={s.rowIcon}>🌙</Text>
              <View style={s.rowBody}>
                <Text style={[s.rowLabel, {color: c.textPrimary}]}>Dark mode</Text>
              </View>
              <Switch
                value={colorMode === 'dark'}
                onValueChange={v => onSetColorMode(v ? 'dark' : 'light')}
                trackColor={{false: c.border, true: c.accent}}
                thumbColor={colorMode === 'dark' ? c.onAccent : c.textSecondary}
              />
            </View>

            {/* ── Storage ────────────────────────────────── */}
            <SectionHeader label="STORAGE" color={c.textMuted} />
            <SettingsRow
              icon="🖼"
              label="Delete rendered media"
              subtitle="Free up image cache"
              onPress={handleClearMedia}
              destructive
              c={c}
              disabled={clearing}
            />
            <SettingsRow
              icon="🗂"
              label="Clear old cache"
              subtitle="Remove events older than 30 days"
              onPress={handleClearCache}
              destructive
              c={c}
            />

            {/* ── Security ───────────────────────────────── */}
            {onSetPinEnabled !== undefined && (
              <>
                <SectionHeader label="SECURITY" color={c.textMuted} />
                <View style={[s.row, {backgroundColor: c.surfaceAlt}]}>
                  <Text style={s.rowIcon}>🔒</Text>
                  <View style={s.rowBody}>
                    <Text style={[s.rowLabel, {color: c.textPrimary}]}>PIN lock</Text>
                    <Text style={[s.rowSub, {color: c.textSecondary}]}>
                      {pinEnabled ? 'App locks when idle' : 'Lock screen disabled'}
                    </Text>
                  </View>
                  <Switch
                    value={pinEnabled ?? true}
                    onValueChange={handlePinToggle}
                    trackColor={{false: c.border, true: c.accent}}
                    thumbColor={c.onAccent}
                  />
                </View>
              </>
            )}

            <View style={s.bottomPad} />
          </ScrollView>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

function SectionHeader({label, color}: {label: string; color: string}): React.JSX.Element {
  return (
    <Text style={[s.sectionLabel, {color}]}>{label}</Text>
  );
}

function SettingsRow({
  icon,
  label,
  subtitle,
  onPress,
  destructive,
  disabled,
  c,
}: {
  icon: string;
  label: string;
  subtitle?: string;
  onPress?: () => void;
  destructive?: boolean;
  disabled?: boolean;
  c: Palette;
}): React.JSX.Element {
  return (
    <Pressable
      style={[s.row, {backgroundColor: c.surfaceAlt}, disabled && s.rowDisabled]}
      onPress={onPress}
      disabled={disabled}
      android_ripple={{color: '#ffffff10'}}>
      <Text style={s.rowIcon}>{icon}</Text>
      <View style={s.rowBody}>
        <Text style={[s.rowLabel, {color: destructive ? colors.danger : c.textPrimary}]}>{label}</Text>
        {subtitle ? <Text style={[s.rowSub, {color: c.textSecondary}]}>{subtitle}</Text> : null}
      </View>
      <Text style={[s.rowChevron, {color: c.textMuted}]}>›</Text>
    </Pressable>
  );
}

const s = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.55)',
    justifyContent: 'flex-end',
  },
  sheet: {
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
    maxHeight: '88%',
    paddingTop: space.sm,
  },
  dragHandle: {
    width: 36,
    height: 4,
    borderRadius: 2,
    alignSelf: 'center',
    marginBottom: space.sm,
  },
  sheetTitle: {
    fontSize: typeScale.subheading,
    fontWeight: weight.bold,
    paddingHorizontal: space.lg,
    paddingBottom: space.md,
  },
  scroll: {flex: 1},
  sectionLabel: {
    fontSize: typeScale.micro,
    fontWeight: weight.semibold,
    letterSpacing: 0.8,
    paddingHorizontal: space.lg,
    paddingTop: space.lg,
    paddingBottom: space.xs,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
    gap: space.md,
  },
  rowDisabled: {opacity: 0.5},
  rowIcon: {fontSize: 20, width: 28, textAlign: 'center'},
  rowBody: {flex: 1},
  rowLabel: {fontSize: typeScale.body},
  rowSub: {fontSize: typeScale.caption, marginTop: 2},
  rowChevron: {fontSize: 20},
  bottomPad: {height: 32},
});
