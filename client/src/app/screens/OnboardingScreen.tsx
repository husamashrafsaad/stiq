/**
 * OnboardingScreen — two-way blind-credential enrollment (PLAN.md §3.3).
 *
 * Step 1 (community): member scans/enters the organizer's community code
 *   → generates on-device key + blinded request token.
 * Step 2 (request): member shows the request code to the organizer
 *   (organizer blind-signs it and shows a response code back).
 * Step 3 (response): member scans/enters the organizer's response code
 *   → unblinds into a credential; organizer never learns the npub or the token.
 * Step 4 (pin): member sets a standard PIN and a duress PIN.
 *
 * QR scanning requires a native camera module (Step 4 native seam); that tab
 * shows a placeholder until it is wired. Text-code entry is always available.
 */
import React, {useRef, useState} from 'react';
import {
  ActivityIndicator,
  SafeAreaView,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import {parseCommunity, type Community} from '../../onboarding/community';
import {Enrollment} from '../../onboarding/enrollment';
import {MockBlindRsa} from '../../onboarding/blindrsa';
import type {Session} from '../../onboarding/enrollment';

// Placeholder until @cloudflare/blindrsa-ts is wired to the native WebCrypto seam.
const BLIND_RSA = new MockBlindRsa();

type Step = 'invite' | 'community' | 'request' | 'response' | 'pin';
type InputMode = 'text' | 'qr';

interface Props {
  onEnroll: (session: Session, pin: string, duressPin: string) => Promise<void>;
}

export function OnboardingScreen({onEnroll}: Props): React.JSX.Element {
  const [step, setStep] = useState<Step>('invite');
  const [inputMode, setInputMode] = useState<InputMode>('text');
  const [inviteCode, setInviteCode] = useState('');
  const [communityCode, setCommunityCode] = useState('');
  const [responseCode, setResponseCode] = useState('');
  const [requestCode, setRequestCode] = useState('');
  const [standardPin, setStandardPin] = useState('');
  const [duressPin, setDuressPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const enrollmentRef = useRef<Enrollment | null>(null);
  const sessionRef = useRef<Session | null>(null);

  // ── Step 0 ────────────────────────────────────────────────────────────────

  function handleInviteSubmit() {
    const code = inviteCode.trim().toUpperCase();
    if (!code) {
      setError('Enter the invite code your organizer gave you.');
      return;
    }
    if (!/^STIQ-[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(code)) {
      setError('Invalid invite code format. It should look like STIQ-XXXX-XXXX.');
      return;
    }
    setError(null);
    setInviteCode(code);
    setStep('community');
  }

  // ── Step 1 ────────────────────────────────────────────────────────────────

  async function handleCommunitySubmit() {
    const code = communityCode.trim();
    if (!code) {
      setError('Paste or type the community code from your organizer.');
      return;
    }
    setError(null);
    setLoading(true);
    try {
      let community: Community;
      const result = parseCommunity(code);
      if (result.ok) {
        community = result.community;
      } else if (__DEV__ && result.error === 'community relay is not an onion address') {
        // Dev bypass: accept non-onion relay URLs so the flow can be tested
        // without a real Tor hidden service. Never reachable in production.
        const parts = code.replace(/^stiq:community:\d+;/, '').split(';');
        community = {relayUrl: parts[0] ?? '', issuerPublicKey: parts[1] ?? 'dev'};
      } else {
        setError(result.error);
        return;
      }
      const {enrollment, requestQr} = await Enrollment.begin(community, BLIND_RSA, inviteCode);
      enrollmentRef.current = enrollment;
      setRequestCode(requestQr);
      setStep('request');
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }

  // ── Step 3 ────────────────────────────────────────────────────────────────

  async function handleResponseSubmit() {
    const enr = enrollmentRef.current;
    if (!enr) return;
    const code = responseCode.trim();
    if (!code) {
      setError('Paste or type the code your organizer showed you.');
      return;
    }
    setError(null);
    setLoading(true);
    try {
      const result = await enr.complete(code);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      sessionRef.current = result.session;
      setStep('pin');
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }

  // ── Step 4 ────────────────────────────────────────────────────────────────

  async function handlePinSubmit() {
    const session = sessionRef.current;
    if (!session) return;
    if (standardPin.length < 4) {
      setError('PIN must be at least 4 digits.');
      return;
    }
    if (duressPin.length < 4) {
      setError('Duress PIN must be at least 4 digits.');
      return;
    }
    if (standardPin === duressPin) {
      setError('Your standard and duress PINs must be different.');
      return;
    }
    setError(null);
    setLoading(true);
    try {
      await onEnroll(session, standardPin, duressPin);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e));
      setLoading(false);
    }
  }

  // ── Shared helpers ────────────────────────────────────────────────────────

  function switchInputMode(mode: InputMode) {
    setError(null);
    setInputMode(mode);
  }

  function renderTabs(active: InputMode) {
    return (
      <View style={styles.tabs}>
        <TouchableOpacity
          style={[styles.tab, active === 'qr' && styles.tabActive]}
          onPress={() => switchInputMode('qr')}>
          <Text style={[styles.tabText, active === 'qr' && styles.tabTextActive]}>
            Scan QR
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.tab, active === 'text' && styles.tabActive]}
          onPress={() => switchInputMode('text')}>
          <Text style={[styles.tabText, active === 'text' && styles.tabTextActive]}>
            Enter code
          </Text>
        </TouchableOpacity>
      </View>
    );
  }

  function renderQrPlaceholder() {
    return (
      <View style={styles.qrPlaceholder}>
        <View style={styles.qrFrame} />
        <Text style={styles.qrPlaceholderText}>QR scanning not yet available</Text>
        <Text style={styles.qrPlaceholderSub}>Switch to "Enter code" to continue</Text>
      </View>
    );
  }

  function renderError() {
    if (!error) return null;
    return (
      <View style={styles.errorBox}>
        <Text style={styles.errorText}>{error}</Text>
      </View>
    );
  }

  function renderButton(label: string, onPress: () => void, disabled?: boolean) {
    return (
      <TouchableOpacity
        style={[styles.button, disabled && styles.buttonDisabled]}
        onPress={onPress}
        disabled={disabled || loading}>
        {loading ? (
          <ActivityIndicator color="#000" />
        ) : (
          <Text style={styles.buttonText}>{label}</Text>
        )}
      </TouchableOpacity>
    );
  }

  // ── Step renders ──────────────────────────────────────────────────────────

  function renderInvite() {
    return (
      <>
        <Text style={styles.title}>Enter your invite code</Text>
        <Text style={styles.body}>
          Your organizer will give you a personal invite code. It is single-use and
          unique to you — do not share it. Without a valid code you cannot proceed.
        </Text>
        <TextInput
          style={styles.codeInput}
          value={inviteCode}
          onChangeText={v => setInviteCode(v.toUpperCase())}
          placeholder="STIQ-XXXX-XXXX"
          placeholderTextColor="#555"
          autoCapitalize="characters"
          autoCorrect={false}
        />
        {renderError()}
        {renderButton('Continue', handleInviteSubmit)}
      </>
    );
  }

  function renderCommunity() {
    return (
      <>
        <Text style={styles.title}>Join the community</Text>
        <Text style={styles.body}>
          Your organizer has a community code. Scan it, or switch to "Enter code" and
          paste it in. Your identity is generated privately on this device — organizers
          never see it.
        </Text>
        {renderTabs(inputMode)}
        {inputMode === 'qr' ? (
          renderQrPlaceholder()
        ) : (
          <TextInput
            style={styles.codeInput}
            value={communityCode}
            onChangeText={setCommunityCode}
            placeholder="stiq:community:1;..."
            placeholderTextColor="#555"
            autoCapitalize="none"
            autoCorrect={false}
            multiline
            numberOfLines={4}
          />
        )}
        {renderError()}
        {renderButton('Continue', handleCommunitySubmit)}
      </>
    );
  }

  function renderRequest() {
    return (
      <>
        <Text style={styles.title}>Show this to your organizer</Text>
        <Text style={styles.body}>
          Your organizer needs to scan or copy this code. They will give you a response
          code in return. Your identity is not revealed.
        </Text>
        <ScrollView style={styles.codeDisplay} showsVerticalScrollIndicator={false}>
          <Text selectable style={styles.codeDisplayText}>
            {requestCode}
          </Text>
        </ScrollView>
        <TouchableOpacity
          style={styles.shareButton}
          onPress={() => Share.share({message: requestCode})}>
          <Text style={styles.shareButtonText}>Share / Copy code</Text>
        </TouchableOpacity>
        {renderError()}
        {renderButton('Organizer gave me a response code', () => {
          setError(null);
          setStep('response');
        })}
      </>
    );
  }

  function renderResponse() {
    return (
      <>
        <Text style={styles.title}>Enter organizer's code</Text>
        <Text style={styles.body}>
          Scan or type the response code your organizer showed you after approving your
          request.
        </Text>
        {renderTabs(inputMode)}
        {inputMode === 'qr' ? (
          renderQrPlaceholder()
        ) : (
          <TextInput
            style={styles.codeInput}
            value={responseCode}
            onChangeText={setResponseCode}
            placeholder="stiq:cred-resp:1;..."
            placeholderTextColor="#555"
            autoCapitalize="none"
            autoCorrect={false}
            multiline
            numberOfLines={4}
          />
        )}
        {renderError()}
        {renderButton('Complete', handleResponseSubmit)}
      </>
    );
  }

  function renderPin() {
    return (
      <>
        <Text style={styles.title}>Set your PINs</Text>
        <Text style={styles.body}>
          Your standard PIN unlocks the app. Your duress PIN looks like a normal unlock
          but silently and permanently wipes your identity — use it under coercion.
        </Text>

        <Text style={styles.pinLabel}>Standard PIN</Text>
        <TextInput
          style={styles.pinInput}
          value={standardPin}
          onChangeText={setStandardPin}
          placeholder="4+ digits"
          placeholderTextColor="#555"
          keyboardType="number-pad"
          secureTextEntry
          maxLength={12}
        />

        <Text style={styles.pinLabel}>Duress PIN</Text>
        <TextInput
          style={styles.pinInput}
          value={duressPin}
          onChangeText={setDuressPin}
          placeholder="4+ digits, different from standard"
          placeholderTextColor="#555"
          keyboardType="number-pad"
          secureTextEntry
          maxLength={12}
        />

        <Text style={styles.pinWarning}>
          There is no PIN recovery. If you forget both PINs your identity is lost.
        </Text>

        {renderError()}
        {renderButton('Finish setup', handlePinSubmit)}
      </>
    );
  }

  function renderStepContent() {
    switch (step) {
      case 'invite':    return renderInvite();
      case 'community': return renderCommunity();
      case 'request':   return renderRequest();
      case 'response':  return renderResponse();
      case 'pin':       return renderPin();
    }
  }

  const stepIndex = ({invite: 0, community: 1, request: 2, response: 3, pin: 4} as const)[step];

  return (
    <SafeAreaView style={styles.root}>
      <ScrollView
        contentContainerStyle={styles.scroll}
        keyboardShouldPersistTaps="handled">
        <View style={styles.progressRow}>
          {[0, 1, 2, 3, 4].map(i => (
            <View
              key={i}
              style={[styles.progressDot, i <= stepIndex && styles.progressDotActive]}
            />
          ))}
        </View>
        {renderStepContent()}
      </ScrollView>
    </SafeAreaView>
  );
}

const C = {
  bg: '#0b0b0b',
  surface: '#161616',
  border: '#2a2a2a',
  accent: '#e8f54e',
  text: '#f2f2f2',
  muted: '#888',
  error: '#ff5c5c',
};

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: C.bg},
  scroll: {padding: 24, paddingTop: 16, gap: 16},

  progressRow: {flexDirection: 'row', gap: 8, marginBottom: 8},
  progressDot: {
    width: 8, height: 8, borderRadius: 4,
    backgroundColor: C.border,
  },
  progressDotActive: {backgroundColor: C.accent},

  title: {fontSize: 22, fontWeight: '700', color: C.text},
  body: {fontSize: 14, color: C.muted, lineHeight: 21},

  tabs: {flexDirection: 'row', borderRadius: 10, backgroundColor: C.surface, padding: 3},
  tab: {flex: 1, paddingVertical: 8, alignItems: 'center', borderRadius: 8},
  tabActive: {backgroundColor: C.accent},
  tabText: {fontSize: 13, fontWeight: '600', color: C.muted},
  tabTextActive: {color: '#000'},

  qrPlaceholder: {
    borderWidth: 1, borderColor: C.border, borderRadius: 12,
    alignItems: 'center', justifyContent: 'center', gap: 10,
    paddingVertical: 48,
  },
  qrFrame: {
    width: 140, height: 140, borderWidth: 2,
    borderColor: C.border, borderRadius: 8,
  },
  qrPlaceholderText: {fontSize: 14, color: C.muted, fontWeight: '600'},
  qrPlaceholderSub: {fontSize: 12, color: C.border},

  codeInput: {
    borderWidth: 1, borderColor: C.border, borderRadius: 10,
    backgroundColor: C.surface, color: C.text,
    fontFamily: 'monospace', fontSize: 12,
    padding: 12, minHeight: 90, textAlignVertical: 'top',
  },

  codeDisplay: {
    borderWidth: 1, borderColor: C.border, borderRadius: 10,
    backgroundColor: C.surface, maxHeight: 120, padding: 12,
  },
  codeDisplayText: {
    fontFamily: 'monospace', fontSize: 11,
    color: C.accent, lineHeight: 18,
  },

  shareButton: {
    borderWidth: 1, borderColor: C.accent, borderRadius: 10,
    paddingVertical: 10, alignItems: 'center',
  },
  shareButtonText: {color: C.accent, fontWeight: '600', fontSize: 14},

  pinLabel: {fontSize: 13, color: C.muted, fontWeight: '600'},
  pinInput: {
    borderWidth: 1, borderColor: C.border, borderRadius: 10,
    backgroundColor: C.surface, color: C.text,
    fontSize: 18, padding: 14, letterSpacing: 4,
  },
  pinWarning: {
    fontSize: 12, color: C.error, lineHeight: 18,
    borderWidth: 1, borderColor: '#3a1a1a', borderRadius: 8,
    backgroundColor: '#1a0808', padding: 10,
  },

  errorBox: {
    backgroundColor: '#1a0808', borderWidth: 1,
    borderColor: '#3a1a1a', borderRadius: 8, padding: 10,
  },
  errorText: {color: C.error, fontSize: 13},

  button: {
    backgroundColor: C.accent, borderRadius: 12,
    paddingVertical: 14, alignItems: 'center',
  },
  buttonDisabled: {opacity: 0.4},
  buttonText: {color: '#000', fontWeight: '700', fontSize: 15},
});
