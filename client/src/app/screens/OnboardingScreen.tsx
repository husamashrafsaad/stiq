/**
 * OnboardingScreen — one-code membership enrollment (PLAN.md §3.3, smoother-onboarding).
 *
 * Step 1 — Paste the single join code your organizer gave you. It carries the community +
 *          organizer identity AND your invite; nothing else is typed and no community is baked
 *          into the app.
 * Step 2 — Confirm you recognize the community + organizer, then the app fetches your
 *          credential AUTOMATICALLY over Tor (relay mailbox). If the organizer can't be reached,
 *          it falls back to the manual copy/paste exchange.
 * Step 3 — Set your unlock PIN (+ duress PIN that wipes the device).
 *
 * The member's key is generated on-device; the organizer never sees it. Unlinkability is
 * guaranteed by blind RSA (RFC 9474) + ephemeral mailbox keys + deferred binding.
 */
import React, {useEffect, useRef, useState} from 'react';
import {
  ActivityIndicator,
  Pressable,
  SafeAreaView,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import type {TextInput as TextInputType} from 'react-native';
import {Enrollment} from '../../onboarding/enrollment';
import {RealBlindRsa} from '../../onboarding/realBlindRsa';
import {parseJoinCode} from '../../onboarding/join';
import type {ExchangeResult} from '../../onboarding/exchange';
import type {Session} from '../../onboarding/enrollment';
import type {Community} from '../../onboarding/community';
import type {ConnectionState} from '../../connection';
import {describeConnection} from '../../connection';
import {PinPad} from '../../ui/PinPad';
import {GradientMaker} from '../../ui/GradientMaker';
import {randomGradient, type GradientSpec} from '../../media/gradient';
import {colors, space, radius, type as typeScale, weight} from '../../ui/theme';
import {QRScanner} from '../../ui/QRScanner';

type Step =
  | {kind: 'join'}
  | {kind: 'confirm'; community: Community; inviteCode: string}
  | {kind: 'exchanging'; community: Community; inviteCode: string}
  | {kind: 'manual'; enrollment: Enrollment; requestCode: string}
  | {kind: 'gradient'; session: Session}
  | {kind: 'pin'; session: Session}
  | {kind: 'done'};

export interface OnboardingScreenProps {
  connection?: ConnectionState;
  onEnroll?: (session: Session, pin: string, duressPin: string, gradient?: GradientSpec) => Promise<void>;
  /**
   * Run the automated credential exchange over Tor. Provided by App (it owns the Tor manager);
   * absent on builds without Tor, in which case onboarding uses the manual exchange directly.
   */
  onAutoExchange?: (community: Community, inviteCode: string) => Promise<ExchangeResult>;
  /** Join code received via deep link (stiq://join?c=…), prefilled into the paste field. */
  incomingJoinCode?: string | null;
  onJoinCodeConsumed?: () => void;
  /** Response code received via deep link (stiq://cred-resp) — manual-fallback auto-complete. */
  incomingResponseCode?: string | null;
  onResponseCodeConsumed?: () => void;
}

export function OnboardingScreen({
  connection = 'disconnected',
  onEnroll,
  onAutoExchange,
  incomingJoinCode,
  onJoinCodeConsumed,
  incomingResponseCode,
  onResponseCodeConsumed,
}: OnboardingScreenProps): React.JSX.Element {
  const [step, setStep] = useState<Step>({kind: 'join'});
  const [joinCode, setJoinCode] = useState('');
  const responseCodeRef = useRef('');
  const responseInputRef = useRef<TextInputType>(null);
  // PIN step runs in two phases: choose the unlock PIN, then a different duress PIN.
  const [pinPhase, setPinPhase] = useState<'unlock' | 'duress'>('unlock');
  const [unlockPin, setUnlockPin] = useState('');
  // Identity gradient chosen during onboarding (editable later from the profile).
  const [gradient, setGradient] = useState<GradientSpec>(() => randomGradient());
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  const [busy, setBusy] = useState(false);
  const [scannerOpen, setScannerOpen] = useState(false);

  // A join code arriving via deep link (scanned QR) prefills the paste field.
  useEffect(() => {
    if (incomingJoinCode && step.kind === 'join') {
      setJoinCode(incomingJoinCode);
      onJoinCodeConsumed?.();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [incomingJoinCode]);

  // Auto-complete the MANUAL exchange step when the organizer response QR is scanned.
  useEffect(() => {
    if (!incomingResponseCode || step.kind !== 'manual') return;
    responseCodeRef.current = incomingResponseCode;
    onResponseCodeConsumed?.();
    void handleManualComplete();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [incomingResponseCode]);

  function handleJoinContinue() {
    const result = parseJoinCode(joinCode.trim());
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setError('');
    setStep({kind: 'confirm', community: result.join.community, inviteCode: result.join.inviteCode});
  }

  /** Confirm the community/organizer, then run the automated exchange (with manual fallback). */
  async function handleConfirm(community: Community, inviteCode: string) {
    setError('');
    setInfo('');
    // Without an automated path (no Tor build) or organizer mailbox, go straight to manual.
    if (!onAutoExchange || !community.organizerPubkey) {
      await startManual(community, inviteCode);
      return;
    }
    setStep({kind: 'exchanging', community, inviteCode});
    let result: ExchangeResult;
    try {
      result = await onAutoExchange(community, inviteCode);
    } catch (e) {
      result = {ok: false, error: e instanceof Error ? e.message : 'exchange failed'};
    }
    if (result.ok) {
      setStep({kind: 'gradient', session: result.session});
      return;
    }
    // Couldn't reach the organizer automatically — fall back to the manual exchange.
    setInfo(
      result.timedOut
        ? "Couldn't reach your organizer automatically. You can exchange codes manually instead."
        : `Automatic exchange failed: ${result.error}. Try the manual exchange.`,
    );
    await startManual(community, inviteCode);
  }

  /** Begin a manual exchange: generate the on-device key + request code to show the organizer. */
  async function startManual(community: Community, inviteCode: string) {
    setBusy(true);
    try {
      const blindRsa = new RealBlindRsa();
      const {enrollment, requestQr} = await Enrollment.begin(community, blindRsa, inviteCode);
      setStep({kind: 'manual', enrollment, requestCode: requestQr});
    } catch {
      setError('Failed to start enrollment. Check the join code and try again.');
      setStep({kind: 'join'});
    } finally {
      setBusy(false);
    }
  }

  async function handleShare(code: string) {
    try {
      await Share.share({message: code});
    } catch {
      // user cancelled share sheet — ignore
    }
  }

  async function handleManualComplete() {
    if (step.kind !== 'manual') {
      return;
    }
    const responseCode = responseCodeRef.current;
    if (!responseCode.trim()) {
      setError('Paste the response code from your organizer.');
      return;
    }
    setError('');
    setBusy(true);
    try {
      const result = await step.enrollment.complete(responseCode.trim());
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setStep({kind: 'gradient', session: result.session});
    } catch {
      setError('Invalid response code. Check it and try again.');
    } finally {
      setBusy(false);
    }
  }

  // Phase 1 of the PIN step: accept the unlock PIN, then prompt for a duress PIN.
  function handleUnlockPin(value: string) {
    if (value.length < 4) {
      setError('PIN must be at least 4 digits.');
      return;
    }
    setError('');
    setUnlockPin(value);
    setPinPhase('duress');
  }

  // Phase 2: validate the duress PIN against the unlock PIN, then enroll.
  async function handleDuressPin(duress: string) {
    if (step.kind !== 'pin') {
      return;
    }
    if (duress.length < 4) {
      setError('Duress PIN must be at least 4 digits.');
      return;
    }
    if (duress === unlockPin) {
      setError('Duress PIN must be different from your unlock PIN.');
      return;
    }
    setError('');
    setBusy(true);
    try {
      await onEnroll?.(step.session, unlockPin, duress, gradient);
      setStep({kind: 'done'});
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Enrollment failed. Try again.');
    } finally {
      setBusy(false);
    }
  }

  const torColor =
    connection === 'connected'
      ? '#1d3a25'
      : connection === 'starting-tor' || connection === 'connecting-bridge'
        ? '#2a2010'
        : '#1e1414';
  const torDot =
    connection === 'connected'
      ? '#4caf80'
      : connection === 'starting-tor' || connection === 'connecting-bridge'
        ? '#c9a227'
        : '#d45';

  // PIN step gets the full screen — no scroll container, same layout as LockScreen.
  if (step.kind === 'pin') {
    return (
      <SafeAreaView style={s.root}>
        <View style={[s.torBar, {backgroundColor: torColor}]}>
          <View style={[s.torDot, {backgroundColor: torDot}]} />
          <Text style={s.torText}>{describeConnection(connection)}</Text>
        </View>
        <PinPad
          title={pinPhase === 'unlock' ? 'Choose your PIN' : 'Choose a duress PIN'}
          subtitle={
            pinPhase === 'unlock'
              ? '4+ digits'
              : 'Different from your unlock PIN — silently wipes device if entered'
          }
          error={error}
          busy={busy}
          onSubmit={pinPhase === 'unlock' ? handleUnlockPin : handleDuressPin}
        />
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={s.root}>
      <View style={[s.torBar, {backgroundColor: torColor}]}>
        <View style={[s.torDot, {backgroundColor: torDot}]} />
        <Text style={s.torText}>{describeConnection(connection)}</Text>
      </View>

      <ScrollView contentContainerStyle={s.scroll} keyboardShouldPersistTaps="handled">
        <StepIndicator current={stepIndex(step)} />

        {step.kind === 'join' && (
          <View style={s.card}>
            <Text style={s.title}>Join the community</Text>
            <Text style={s.body}>
              Paste the join code your organizer gave you. It privately sets up your identity on
              this device — no one else, not even the organizer, can see it.
            </Text>

            <View style={s.permBox}>
              <Text style={s.permTitle}>Permissions this app needs</Text>
              <Text style={s.permItem}>
                {'• '}
                <Text style={s.permBold}>Network access</Text>
                {' — granted automatically. All traffic goes through Tor; no clearnet connections are ever made.'}
              </Text>
              <Text style={s.permItem}>
                {'• '}
                <Text style={s.permBold}>Run in background</Text>
                {' — if Android asks, allow it. The Tor daemon must stay alive while the app is open.'}
              </Text>
              <Text style={s.permItem}>
                {'• '}
                <Text style={s.permBold}>Notifications</Text>
                {' — optional. Only used to alert you to new messages while the app is backgrounded.'}
              </Text>
            </View>

            <TextInput
              style={[s.input, s.monoInput]}
              placeholder="stiq:join:1:…"
              placeholderTextColor={colors.textMuted}
              value={joinCode}
              onChangeText={t => {
                setJoinCode(t);
                setError('');
              }}
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="off"
              spellCheck={false}
              multiline
            />
            <Pressable style={s.scanBtn} onPress={() => setScannerOpen(true)}>
              <Text style={s.scanBtnText}>📷  Scan QR code</Text>
            </Pressable>
            {error ? <Text style={s.error}>{error}</Text> : null}
            <Btn label="Continue →" onPress={handleJoinContinue} busy={busy} />
          </View>
        )}

        {step.kind === 'confirm' && (
          <View style={s.card}>
            <Text style={s.title}>Confirm your community</Text>
            <Text style={s.body}>Make sure this is who invited you before connecting.</Text>

            <View style={s.confirmBox}>
              <Text style={s.confirmLabel}>COMMUNITY</Text>
              <Text style={s.confirmValue}>{step.community.name ?? 'Unnamed community'}</Text>
              <Text style={[s.confirmLabel, {marginTop: space.md}]}>ORGANIZER</Text>
              <Text style={s.confirmValue}>{step.community.organizerLabel ?? 'Unknown organizer'}</Text>
              <Text style={[s.confirmLabel, {marginTop: space.md}]}>YOUR INVITE</Text>
              <Text style={[s.confirmValue, {fontFamily: 'monospace', color: colors.accent}]}>
                {step.inviteCode}
              </Text>
            </View>

            {error ? <Text style={s.error}>{error}</Text> : null}
            <Btn
              label="Connect →"
              onPress={() => handleConfirm(step.community, step.inviteCode)}
              busy={busy}
            />
            <Pressable style={s.secondaryBtn} onPress={() => setStep({kind: 'join'})}>
              <Text style={s.secondaryBtnText}>Use a different code</Text>
            </Pressable>
          </View>
        )}

        {step.kind === 'exchanging' && (
          <View style={[s.card, s.centerCard]}>
            <ActivityIndicator color={colors.accent} size="large" />
            <Text style={[s.title, {marginTop: space.xl}]}>Requesting your credential…</Text>
            <Text style={s.body}>
              Securely exchanging your membership request with the organizer over Tor. This can
              take a moment.
            </Text>
          </View>
        )}

        {step.kind === 'manual' && (
          <View style={s.card}>
            <Text style={s.title}>Send to organizer</Text>
            {info ? <Text style={s.info}>{info}</Text> : null}
            <Text style={s.body}>
              Copy this request code and send it to your organizer (via Signal, in person, etc.).
              They will sign it and send you a response code.
            </Text>

            <Text style={s.label}>YOUR REQUEST CODE</Text>
            <View style={s.codeBox}>
              <Text style={s.codeText} selectable>
                {step.requestCode}
              </Text>
            </View>
            <Pressable style={s.secondaryBtn} onPress={() => handleShare(step.requestCode)}>
              <Text style={s.secondaryBtnText}>Share / Copy</Text>
            </Pressable>

            <Text style={[s.label, {marginTop: 24}]}>ORGANIZER'S RESPONSE</Text>
            <Text style={[s.body, {fontSize: 12, marginBottom: 8}]}>
              Scan the QR code from the organizer's screen with your camera app — the app will open
              automatically. Or paste the response code below.
            </Text>
            <TextInput
              ref={responseInputRef}
              style={[s.input, s.monoInput]}
              placeholder="stiq:cred-resp:1;…"
              placeholderTextColor={colors.textMuted}
              defaultValue=""
              onChangeText={t => {
                responseCodeRef.current = t;
                setError('');
              }}
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="off"
              spellCheck={false}
              multiline={false}
              numberOfLines={1}
            />
            {error ? <Text style={s.error}>{error}</Text> : null}
            <Btn label="Verify response →" onPress={handleManualComplete} busy={busy} />
          </View>
        )}

        {step.kind === 'gradient' && (
          <View style={s.card}>
            <Text style={s.title}>Choose your look</Text>
            <Text style={s.body}>
              This gradient is how the community recognizes you — no name, no face. Make it yours.
              You can change it anytime from your profile.
            </Text>
            <View style={s.makerWrap}>
              <GradientMaker value={gradient} onChange={setGradient} previewSize={128} />
            </View>
            <Btn label="Continue →" onPress={() => setStep({kind: 'pin', session: step.session})} busy={false} />
          </View>
        )}

        {step.kind === 'done' && (
          <View style={s.card}>
            <Text style={s.title}>You're in. 🎉</Text>
            <Text style={s.body}>
              Enrollment complete. Lock and reopen the app to start.
            </Text>
          </View>
        )}
      </ScrollView>
      <QRScanner
        visible={scannerOpen}
        onScanned={code => {
          setScannerOpen(false);
          setJoinCode(code);
          setError('');
        }}
        onDismiss={() => setScannerOpen(false)}
      />
    </SafeAreaView>
  );
}

function stepIndex(step: Step): number {
  switch (step.kind) {
    case 'join':
    case 'confirm':
      return 0;
    case 'exchanging':
    case 'manual':
      return 1;
    case 'gradient':
      return 2;
    case 'pin':
      return 3;
    case 'done':
      return 4;
  }
}

function StepIndicator({current}: {current: number}): React.JSX.Element {
  const labels = ['Join', 'Connect', 'Identity', 'PIN'];
  return (
    <View style={s.steps}>
      {labels.map((label, i) => (
        <React.Fragment key={label}>
          <View style={s.stepItem}>
            <View style={[s.stepDot, i <= current && s.stepDotActive]}>
              <Text style={[s.stepNum, i <= current && s.stepNumActive]}>{i + 1}</Text>
            </View>
            <Text style={[s.stepLabel, i <= current && s.stepLabelActive]}>{label}</Text>
          </View>
          {i < labels.length - 1 && <View style={[s.stepLine, i < current && s.stepLineActive]} />}
        </React.Fragment>
      ))}
    </View>
  );
}

function Btn({
  label,
  onPress,
  busy,
}: {
  label: string;
  onPress: () => void;
  busy: boolean;
}): React.JSX.Element {
  return (
    <Pressable style={[s.btn, busy && s.btnBusy]} onPress={busy ? undefined : onPress}>
      {busy ? (
        <ActivityIndicator color="#0b0b0b" size="small" />
      ) : (
        <Text style={s.btnText}>{label}</Text>
      )}
    </Pressable>
  );
}

const s = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.bg},
  torBar: {flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.lg, paddingVertical: 7, gap: 7},
  torDot: {width: 7, height: 7, borderRadius: 4},
  torText: {fontSize: typeScale.micro + 1, color: '#cfcfcf'},
  scroll: {flexGrow: 1, padding: space.xl},

  permBox: {borderWidth: 1, borderColor: colors.border, borderRadius: radius.md, backgroundColor: colors.surfaceAlt, padding: space.md, marginBottom: space.xl, gap: space.sm},
  permTitle: {fontSize: typeScale.micro, color: colors.textMuted, fontWeight: weight.semibold, letterSpacing: .6, marginBottom: 2},
  permItem: {fontSize: typeScale.caption, color: colors.textSecondary, lineHeight: 18},
  permBold: {color: '#aaa', fontWeight: weight.semibold},

  steps: {flexDirection: 'row', alignItems: 'center', justifyContent: 'center', marginBottom: 32, marginTop: space.sm},
  stepItem: {alignItems: 'center'},
  stepDot: {width: 28, height: 28, borderRadius: 14, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, alignItems: 'center', justifyContent: 'center'},
  stepDotActive: {backgroundColor: colors.accent, borderColor: colors.accent},
  stepNum: {fontSize: typeScale.caption, color: colors.textMuted, fontWeight: weight.semibold},
  stepNumActive: {color: colors.onAccent},
  stepLabel: {fontSize: typeScale.micro, color: colors.textMuted, marginTop: 4},
  stepLabelActive: {color: colors.accent},
  stepLine: {flex: 1, height: 1, backgroundColor: colors.border, marginHorizontal: 6, marginBottom: 16},
  stepLineActive: {backgroundColor: colors.accent},

  card: {flex: 1},
  makerWrap: {marginBottom: space.xl},
  centerCard: {alignItems: 'center', justifyContent: 'center', paddingTop: 48},
  title: {fontSize: typeScale.title, fontWeight: weight.bold, color: colors.textPrimary, marginBottom: space.md, textAlign: 'center'},
  body: {fontSize: 14, color: colors.textSecondary, lineHeight: 20, marginBottom: space.xl, textAlign: 'center'},
  label: {fontSize: typeScale.micro, color: colors.textMuted, letterSpacing: 1, marginBottom: 6},
  error: {fontSize: typeScale.label, color: colors.danger, marginBottom: space.md},
  scanBtn: {
    marginTop: space.sm,
    marginBottom: space.md,
    alignSelf: 'center',
    paddingHorizontal: space.lg,
    paddingVertical: space.sm,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.accent,
    backgroundColor: colors.surfaceAlt,
  },
  scanBtnText: {fontSize: 14, color: colors.accent, fontWeight: weight.medium},
  info: {fontSize: typeScale.label, color: colors.accent, marginBottom: space.md},

  confirmBox: {borderWidth: 1, borderColor: colors.borderLight, borderRadius: radius.md, backgroundColor: colors.surfaceAlt, padding: space.lg, marginBottom: space.xl},
  confirmLabel: {fontSize: typeScale.micro, color: colors.textMuted, letterSpacing: 1, marginBottom: 4},
  confirmValue: {fontSize: 18, color: colors.textPrimary, fontWeight: weight.semibold},

  input: {
    borderWidth: 1,
    borderColor: colors.borderLight,
    borderRadius: radius.sm,
    backgroundColor: colors.surfaceAlt,
    color: colors.textPrimary,
    fontSize: 16,
    paddingHorizontal: space.md,
    paddingVertical: space.md,
    marginBottom: space.lg,
  },
  monoInput: {fontSize: typeScale.caption, minHeight: 80, fontFamily: 'monospace'},

  codeBox: {
    borderWidth: 1,
    borderColor: colors.borderLight,
    borderRadius: radius.sm,
    backgroundColor: colors.surfaceAlt,
    padding: space.md,
    marginBottom: space.sm,
  },
  codeText: {fontSize: typeScale.micro + 1, color: colors.accent, fontFamily: 'monospace', lineHeight: 16},

  btn: {backgroundColor: colors.accent, borderRadius: radius.sm, paddingVertical: 14, alignItems: 'center', marginTop: space.sm},
  btnBusy: {opacity: 0.7},
  btnText: {color: colors.onAccent, fontSize: typeScale.body, fontWeight: weight.bold},

  secondaryBtn: {borderWidth: 1, borderColor: colors.border, borderRadius: radius.sm, paddingVertical: 10, alignItems: 'center', marginBottom: space.sm, marginTop: space.sm},
  secondaryBtnText: {color: colors.accent, fontSize: typeScale.label},
});
