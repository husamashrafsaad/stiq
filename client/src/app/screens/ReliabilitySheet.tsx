/**
 * ReliabilitySheet — bottom sheet for the battery-optimization exemption + OEM reliability guidance
 * (W3, Tor stability+speed). Structurally mirrors ConnectionSheet: same Modal/overlay/sheet/header
 * chrome, same StyleSheet tokens (radius/space/type/weight), same "Done" close button.
 *
 * Shows live exemption status (re-checked on open and after returning from the system dialog), a
 * primary "Allow background connection" button that fires the OS request and re-checks, the detected
 * device's OEM-specific step list (dontkillmyapp.com-style), and a "lock the app in recents" tip. All
 * copy is pulled from reliability.ts's RELIABILITY_COPY — this file holds no strings of its own.
 */
import React, {useCallback, useEffect, useState} from 'react';
import {Modal, Pressable, ScrollView, StyleSheet, Text, View} from 'react-native';
import {DENSE_MAX_FONT_SCALE, radius, space, type as typeScale, weight, type Palette} from '../../ui/theme';
import {
  RELIABILITY_COPY,
  classifyOem,
  getDeviceVendorInfo,
  getOemGuidance,
  isIgnoringBatteryOptimizations,
  requestIgnoreBatteryOptimizations,
  type DeviceVendorInfo,
} from '../../power/reliability';

export interface ReliabilitySheetProps {
  visible: boolean;
  onClose: () => void;
  c: Palette;
}

export function ReliabilitySheet({visible, onClose, c}: ReliabilitySheetProps): React.JSX.Element {
  const [exempt, setExempt] = useState<boolean | null>(null);
  const [vendor, setVendor] = useState<DeviceVendorInfo | null>(null);
  const [checking, setChecking] = useState(false);

  const recheck = useCallback(async () => {
    setChecking(true);
    try {
      const [nextExempt, nextVendor] = await Promise.all([
        isIgnoringBatteryOptimizations(),
        getDeviceVendorInfo(),
      ]);
      setExempt(nextExempt);
      setVendor(nextVendor);
    } finally {
      setChecking(false);
    }
  }, []);

  // Re-check every time the sheet opens — the exemption may have changed since a prior visit (the
  // user could have granted it from Android's own Settings app, outside this sheet entirely).
  useEffect(() => {
    if (!visible) {
      return;
    }
    void recheck();
  }, [visible, recheck]);

  const handleAllow = useCallback(() => {
    requestIgnoreBatteryOptimizations();
    // The system dialog is a separate Activity; there's no callback for when it closes, so poll once
    // after a beat (long enough for a quick tap-through) rather than leaving stale status showing.
    setTimeout(() => {
      void recheck();
    }, 1200);
  }, [recheck]);

  const tier = vendor ? classifyOem(vendor.manufacturer, vendor.brand) : 'clean';
  const guidance = vendor ? getOemGuidance(vendor.manufacturer, vendor.brand) : null;
  const showOemSteps = vendor !== null && (tier === 'aggressive' || tier === 'moderate');
  const statusColor = exempt === null ? c.textMuted : exempt ? c.success : c.warning;
  const statusLabel = exempt === null
    ? RELIABILITY_COPY.recheckingLabel
    : exempt
      ? RELIABILITY_COPY.statusGrantedLabel
      : RELIABILITY_COPY.statusNotGrantedLabel;
  const statusSub = exempt === null ? '' : exempt ? RELIABILITY_COPY.statusGrantedSub : RELIABILITY_COPY.statusNotGrantedSub;

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <View style={s.overlay}>
        <View style={[s.sheet, {backgroundColor: c.bg, borderColor: c.border}]}>
          <View style={[s.header, {borderBottomColor: c.border}]}>
            <View style={s.headerLeft}>
              <Text style={{color: statusColor, fontSize: 12}}>●</Text>
              <Text style={[s.title, {color: c.textPrimary}]} maxFontSizeMultiplier={DENSE_MAX_FONT_SCALE}>
                {RELIABILITY_COPY.sheetTitle}
              </Text>
            </View>
            <Pressable onPress={onClose} hitSlop={10}>
              <Text style={[s.done, {color: c.accent}]} maxFontSizeMultiplier={DENSE_MAX_FONT_SCALE}>
                Done
              </Text>
            </Pressable>
          </View>

          <ScrollView style={s.list} showsVerticalScrollIndicator={false}>
            <View
              style={[
                s.statusCard,
                {
                  borderColor: exempt === null ? c.border : exempt ? c.success : c.warning,
                  backgroundColor: exempt === null ? c.surfaceAlt : exempt ? c.successBg : c.warningBg,
                },
              ]}>
              <Text style={[s.statusTitle, {color: c.textPrimary}]} maxFontSizeMultiplier={DENSE_MAX_FONT_SCALE}>
                {statusLabel}
              </Text>
              {statusSub ? (
                <Text
                  style={[s.statusSub, {color: c.textSecondary}]}
                  maxFontSizeMultiplier={DENSE_MAX_FONT_SCALE}>
                  {statusSub}
                </Text>
              ) : null}
            </View>

            {exempt === false && (
              <Pressable
                style={[s.allowBtn, {backgroundColor: c.accent}]}
                onPress={handleAllow}
                disabled={checking}
                android_ripple={{color: '#ffffff20'}}>
                <Text
                  style={[s.allowText, {color: c.onAccent}]}
                  maxFontSizeMultiplier={DENSE_MAX_FONT_SCALE}>
                  {RELIABILITY_COPY.allowButtonLabel}
                </Text>
              </Pressable>
            )}
            {exempt === false && (
              <Text
                style={[s.allowSub, {color: c.textSecondary}]}
                maxFontSizeMultiplier={DENSE_MAX_FONT_SCALE}>
                {RELIABILITY_COPY.allowButtonSub}
              </Text>
            )}

            {showOemSteps && guidance && (
              <>
                <Text
                  style={[s.sectionLabel, {color: c.textPrimary}]}
                  maxFontSizeMultiplier={DENSE_MAX_FONT_SCALE}>
                  {RELIABILITY_COPY.oemSectionTitle(guidance.label)}
                </Text>
                {guidance.steps.map((step, i) => (
                  <View key={i} style={s.stepRow}>
                    <Text
                      style={[s.stepBullet, {color: c.accent}]}
                      maxFontSizeMultiplier={DENSE_MAX_FONT_SCALE}>
                      {i + 1}.
                    </Text>
                    <Text
                      style={[s.stepText, {color: c.textSecondary}]}
                      maxFontSizeMultiplier={DENSE_MAX_FONT_SCALE}>
                      {step}
                    </Text>
                  </View>
                ))}
              </>
            )}

            <Text style={[s.sectionLabel, {color: c.textPrimary}]} maxFontSizeMultiplier={DENSE_MAX_FONT_SCALE}>
              {RELIABILITY_COPY.recentsTipTitle}
            </Text>
            <Text style={[s.tipBody, {color: c.textSecondary}]} maxFontSizeMultiplier={DENSE_MAX_FONT_SCALE}>
              {RELIABILITY_COPY.recentsTipBody}
            </Text>

            <View style={s.bottomPad} />
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const s = StyleSheet.create({
  overlay: {flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'flex-end'},
  sheet: {
    maxHeight: '88%',
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
    borderTopWidth: 1,
    paddingBottom: space.lg,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerLeft: {flexDirection: 'row', alignItems: 'center', gap: space.sm},
  title: {fontSize: typeScale.subheading, fontWeight: weight.bold},
  done: {fontSize: typeScale.body, fontWeight: weight.semibold},
  list: {paddingHorizontal: space.md, paddingTop: space.md},

  statusCard: {
    borderRadius: radius.md,
    borderWidth: 1,
    paddingVertical: 14,
    paddingHorizontal: 14,
    marginBottom: space.sm,
  },
  statusTitle: {fontSize: typeScale.body, fontWeight: weight.semibold},
  statusSub: {fontSize: typeScale.caption, marginTop: 4, lineHeight: 18},

  allowBtn: {
    alignSelf: 'flex-start',
    marginTop: space.sm,
    borderRadius: radius.sm,
    paddingHorizontal: space.lg,
    paddingVertical: space.sm,
  },
  allowText: {fontSize: typeScale.label, fontWeight: weight.semibold},
  allowSub: {fontSize: typeScale.caption, marginTop: 6, marginBottom: space.sm, lineHeight: 18},

  sectionLabel: {fontSize: typeScale.label, fontWeight: weight.semibold, marginTop: space.md},
  stepRow: {flexDirection: 'row', gap: 6, marginTop: space.xs, paddingRight: 4},
  stepBullet: {fontSize: typeScale.caption, fontWeight: weight.semibold, minWidth: 16},
  stepText: {fontSize: typeScale.caption, lineHeight: 18, flex: 1},
  tipBody: {fontSize: typeScale.caption, lineHeight: 18, marginTop: 4},

  bottomPad: {height: 32},
});
