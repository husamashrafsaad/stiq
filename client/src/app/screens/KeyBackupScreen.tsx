/**
 * KeyBackupScreen — paper-key backup flow (Settings → Identity & account → Key backup).
 *
 * Three gated steps:
 *   1. Confirm with PIN  — re-enter the standard PIN before the key is ever materialised.
 *   2. Backup phrase     — show the 24-word BIP-39 phrase (a reversible encoding of the raw
 *                          secret key) in a numbered grid, plus a "Copy hex" escape hatch.
 *   3. Verify            — tap 3 randomly chosen words back, in order, to prove it was written
 *                          down. Wrong → bounce back to step 2.
 *
 * SECURITY: the key/phrase live only in this component's state while it is open, and are
 * scrubbed on close. Nothing here logs, persists, or transmits them. The phrase is derived on
 * device from the key the runtime hands back after a successful PIN check.
 */
import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  Modal,
  Pressable,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import Clipboard from '@react-native-clipboard/clipboard';
import {PinPad} from '../../ui/PinPad';
import {privkeyToMnemonic} from '../../keys/backup';
import {
  colors,
  radius,
  space,
  type as typeScale,
  weight,
  type Palette,
} from '../../ui/theme';

/** How many words the user must tap back to confirm they wrote the phrase down. */
const VERIFY_COUNT = 3;

/**
 * Auto-wipe the copied raw hex key from the system clipboard after this long (security finding #45).
 * The clipboard is shared/globally readable and, on Android 13+, kept in clipboard history — so the
 * 32-byte private key must not linger there. We also wipe on close/unmount.
 */
const CLIPBOARD_CLEAR_MS = 60_000;

type Step = 'pin' | 'phrase' | 'verify';

export interface KeyBackupScreenProps {
  visible: boolean;
  onClose: () => void;
  /** Verify the entered PIN against the standard slot. */
  onVerifyPin?: (pin: string) => Promise<boolean>;
  /** Return the raw hex secret key (only called after a successful PIN check). */
  onExportPrivkey?: () => Promise<string>;
}

export function KeyBackupScreen({
  visible,
  onClose,
  onVerifyPin,
  onExportPrivkey,
}: KeyBackupScreenProps): React.JSX.Element {
  const c: Palette = colors;

  const [step, setStep] = useState<Step>('pin');
  const [pinError, setPinError] = useState('');
  const [pinBusy, setPinBusy] = useState(false);

  // Secret material — held only while the modal is open; scrubbed by reset().
  const [hex, setHex] = useState('');
  const [words, setWords] = useState<string[]>([]);
  const [copied, setCopied] = useState(false);

  // Verify step
  const [targets, setTargets] = useState<number[]>([]); // word indices to confirm, in order
  const [progress, setProgress] = useState(0); // how many confirmed so far
  const [verifyError, setVerifyError] = useState(false);
  const [done, setDone] = useState(false);

  // Auto-clear plumbing for the "Copy hex" escape hatch (finding #45). We track ONLY the key we put
  // on the clipboard so we can wipe it later without clobbering anything the user copied since.
  const clearTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copiedKeyRef = useRef<string>('');

  /** Cancel the pending timer and, if OUR key is still on the clipboard, wipe it now. */
  const wipeCopiedKey = useCallback((): void => {
    if (clearTimerRef.current) {
      clearTimeout(clearTimerRef.current);
      clearTimerRef.current = null;
    }
    const key = copiedKeyRef.current;
    if (!key) return;
    copiedKeyRef.current = '';
    void Clipboard.getString()
      .then(cur => {
        if (cur === key) Clipboard.setString('');
      })
      .catch(() => undefined);
  }, []);

  const handleCopyHex = useCallback((): void => {
    Clipboard.setString(hex);
    copiedKeyRef.current = hex;
    setCopied(true);
    if (clearTimerRef.current) clearTimeout(clearTimerRef.current);
    clearTimerRef.current = setTimeout(() => {
      clearTimerRef.current = null;
      wipeCopiedKey();
    }, CLIPBOARD_CLEAR_MS);
  }, [hex, wipeCopiedKey]);

  // Wipe the clipboard (best effort) if the screen unmounts while the key is still copied.
  useEffect(() => wipeCopiedKey, [wipeCopiedKey]);

  const reset = useCallback((): void => {
    setStep('pin');
    setPinError('');
    setPinBusy(false);
    setHex('');
    setWords([]);
    setCopied(false);
    setTargets([]);
    setProgress(0);
    setVerifyError(false);
    setDone(false);
  }, []);

  const close = useCallback((): void => {
    wipeCopiedKey();
    reset();
    onClose();
  }, [reset, onClose, wipeCopiedKey]);

  const handlePin = useCallback(
    async (pin: string): Promise<void> => {
      if (pinBusy || !onVerifyPin || !onExportPrivkey) return;
      setPinBusy(true);
      setPinError('');
      try {
        const ok = await onVerifyPin(pin);
        if (!ok) {
          setPinError('Incorrect PIN. Try again.');
          return;
        }
        const rawHex = await onExportPrivkey();
        setHex(rawHex);
        setWords(privkeyToMnemonic(rawHex).split(' '));
        setStep('phrase');
      } catch {
        setPinError('Could not unlock the key. Try again.');
      } finally {
        setPinBusy(false);
      }
    },
    [pinBusy, onVerifyPin, onExportPrivkey],
  );

  const startVerify = useCallback((): void => {
    setTargets(pickIndices(words.length, VERIFY_COUNT));
    setProgress(0);
    setVerifyError(false);
    setStep('verify');
  }, [words.length]);

  const onTapWord = useCallback(
    (index: number): void => {
      const expected = targets[progress];
      if (index === expected) {
        const next = progress + 1;
        setProgress(next);
        setVerifyError(false);
        if (next >= targets.length) setDone(true);
      } else {
        // Wrong word — surface a gentle error and send them back to re-read the phrase.
        setVerifyError(true);
        setProgress(0);
        setTimeout(() => {
          setStep('phrase');
          setVerifyError(false);
        }, 900);
      }
    },
    [targets, progress],
  );

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={close}>
      <SafeAreaView style={[s.page, {backgroundColor: c.bg}]}>
        {/* Header */}
        <View style={[s.header, {borderBottomColor: c.border}]}>
          <Pressable onPress={close} hitSlop={10} style={s.backBtn}>
            <Text style={[s.backText, {color: c.accent}]}>‹</Text>
          </Pressable>
          <Text style={[s.title, {color: c.textPrimary}]}>Key backup</Text>
          <View style={s.backBtn} />
        </View>

        {step === 'pin' && (
          <PinPad
            title="Confirm with PIN"
            subtitle="Re-enter your PIN to reveal your backup phrase"
            error={pinError}
            busy={pinBusy}
            onSubmit={pin => { void handlePin(pin); }}
          />
        )}

        {step === 'phrase' && (
          <PhraseStep
            c={c}
            words={words}
            hex={hex}
            copied={copied}
            onCopyHex={handleCopyHex}
            onDone={startVerify}
          />
        )}

        {step === 'verify' && (
          <VerifyStep
            c={c}
            words={words}
            targets={targets}
            progress={progress}
            error={verifyError}
            done={done}
            onTapWord={onTapWord}
            onFinish={close}
          />
        )}
      </SafeAreaView>
    </Modal>
  );
}

// ── Step 2: phrase ──────────────────────────────────────────────────────────

function PhraseStep({
  c,
  words,
  hex,
  copied,
  onCopyHex,
  onDone,
}: {
  c: Palette;
  words: string[];
  hex: string;
  copied: boolean;
  onCopyHex: () => void;
  onDone: () => void;
}): React.JSX.Element {
  return (
    <ScrollView style={s.scroll} contentContainerStyle={s.scrollBody} showsVerticalScrollIndicator={false}>
      <Text style={[s.stepTitle, {color: c.textPrimary}]}>Your backup phrase</Text>
      <Text style={[s.stepSub, {color: c.textSecondary}]}>
        These {words.length} words are your account key. Anyone with them controls your identity.
      </Text>

      {/* Red warning */}
      <View style={[s.warnBox, {backgroundColor: c.dangerBg, borderColor: c.danger}]}>
        <Text style={[s.warnText, {color: c.danger}]}>
          Write these down on paper. Never take a screenshot, and never type them into another app.
        </Text>
      </View>

      {/* 4-column numbered grid */}
      <View style={[s.grid, {backgroundColor: c.surface, borderColor: c.border}]}>
        {words.map((w, i) => (
          <View key={`${i}-${w}`} style={s.wordCell}>
            <Text style={[s.wordNum, {color: c.textMuted}]}>{i + 1}</Text>
            <Text style={[s.wordText, {color: c.textPrimary}]}>{w}</Text>
          </View>
        ))}
      </View>

      {/* Copy hex escape hatch */}
      <Pressable
        style={[s.secondaryBtn, {borderColor: c.border, backgroundColor: c.surfaceAlt}]}
        onPress={onCopyHex}
        android_ripple={{color: '#ffffff10'}}>
        <Text style={[s.secondaryBtnText, {color: copied ? c.success : c.accent}]}>
          {copied ? 'Hex copied ✓' : 'Copy hex'}
        </Text>
      </Pressable>
      {copied ? (
        <Text style={[s.copyHint, {color: c.warning}]} numberOfLines={2}>
          Hex is on your clipboard — paste it somewhere safe now. It auto-clears in a minute (and
          when you leave this screen). Prefer the words above.
        </Text>
      ) : (
        <Text style={[s.copyHint, {color: c.textMuted}]} numberOfLines={2}>
          Prefer raw hex? Copy the {hex.length}-character key instead of the words.
        </Text>
      )}

      <Pressable
        style={[s.primaryBtn, {backgroundColor: c.accent}]}
        onPress={onDone}
        android_ripple={{color: '#ffffff20'}}>
        <Text style={[s.primaryBtnText, {color: c.onAccent}]}>Done — I wrote it down</Text>
      </Pressable>
    </ScrollView>
  );
}

// ── Step 3: verify ──────────────────────────────────────────────────────────

function VerifyStep({
  c,
  words,
  targets,
  progress,
  error,
  done,
  onTapWord,
  onFinish,
}: {
  c: Palette;
  words: string[];
  targets: number[];
  progress: number;
  error: boolean;
  done: boolean;
  onTapWord: (index: number) => void;
  onFinish: () => void;
}): React.JSX.Element {
  // The word the user is being asked to tap right now (0-based index into the phrase).
  // Falls back to the last target once every word is confirmed (the `done` view renders first).
  const askIndex = targets[progress] ?? targets[targets.length - 1] ?? 0;

  // Build a stable, shuffled set of choices: the current target plus a few decoys.
  const choices = useMemo(
    () => buildChoices(words, targets, progress),
    [words, targets, progress],
  );

  if (done) {
    return (
      <View style={s.centerBody}>
        <View style={[s.successBadge, {backgroundColor: c.successBg, borderColor: c.success}]}>
          <Text style={[s.successCheck, {color: c.success}]}>✓</Text>
        </View>
        <Text style={[s.stepTitle, {color: c.textPrimary}]}>Backup confirmed</Text>
        <Text style={[s.stepSub, {color: c.textSecondary, textAlign: 'center'}]}>
          Keep your written phrase somewhere safe and private. You can restore your account with
          it if you lose this device.
        </Text>
        <Pressable
          style={[s.primaryBtn, {backgroundColor: c.accent, marginTop: space.xl}]}
          onPress={onFinish}
          android_ripple={{color: '#ffffff20'}}>
          <Text style={[s.primaryBtnText, {color: c.onAccent}]}>Finish</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <View style={s.scrollBody}>
      <Text style={[s.stepTitle, {color: c.textPrimary}]}>Verify your phrase</Text>
      <Text style={[s.stepSub, {color: c.textSecondary}]}>
        Tap word{' '}
        <Text style={{color: c.textPrimary, fontWeight: weight.bold}}>#{askIndex + 1}</Text> from
        your written-down phrase.
      </Text>

      {/* Progress pips */}
      <View style={s.pips}>
        {targets.map((_, i) => (
          <View
            key={i}
            style={[
              s.pip,
              {borderColor: c.borderLight},
              i < progress && {backgroundColor: c.success, borderColor: c.success},
            ]}
          />
        ))}
      </View>

      {error ? (
        <Text style={[s.verifyError, {color: c.danger}]}>That's not the right word — let's look again.</Text>
      ) : (
        <Text style={s.verifyError}> </Text>
      )}

      {/* Choice chips */}
      <View style={s.choices}>
        {choices.map(idx => (
          <Pressable
            key={idx}
            style={[s.choiceChip, {backgroundColor: c.surface, borderColor: c.border}]}
            onPress={() => onTapWord(idx)}
            android_ripple={{color: '#ffffff15'}}>
            <Text style={[s.choiceText, {color: c.textPrimary}]}>{words[idx]}</Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

// ── Helpers ─────────────────────────────────────────────────────────────────

/** Pick `count` distinct word indices in [0, length), returned in ascending order. */
function pickIndices(length: number, count: number): number[] {
  const pool = Array.from({length}, (_, i) => i);
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = pool[i]!;
    pool[i] = pool[j]!;
    pool[j] = tmp;
  }
  return pool.slice(0, Math.min(count, length)).sort((a, b) => a - b);
}

/**
 * Build the tap-choices for the current verify position: the correct word's index plus decoy
 * indices drawn from the rest of the phrase, shuffled. Distinct words only (a phrase can repeat
 * a word; we key choices by index so duplicates stay tappable but visually we avoid collisions).
 */
function buildChoices(words: string[], targets: number[], progress: number): number[] {
  const correct = targets[progress];
  if (correct === undefined) return [];
  const decoys: number[] = [];
  const used = new Set<string>([words[correct]!]);
  const order = pickIndices(words.length, words.length); // reuse the shuffler for decoys
  for (const idx of order) {
    if (decoys.length >= 5) break;
    if (idx === correct) continue;
    const w = words[idx]!;
    if (used.has(w)) continue;
    used.add(w);
    decoys.push(idx);
  }
  const all = [correct, ...decoys];
  // Shuffle the final 6 so the correct answer isn't always first.
  for (let i = all.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = all[i]!;
    all[i] = all[j]!;
    all[j] = tmp;
  }
  return all;
}

// ── Styles ──────────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  page: {flex: 1},
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: space.lg,
    paddingTop: space.md,
    paddingBottom: space.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  backBtn: {minWidth: 44},
  backText: {fontSize: 22, fontWeight: weight.regular},
  title: {fontSize: 17, fontWeight: weight.bold},

  scroll: {flex: 1},
  scrollBody: {padding: space.lg, paddingBottom: space.xxl},
  centerBody: {flex: 1, alignItems: 'center', justifyContent: 'center', padding: space.xl},

  stepTitle: {fontSize: typeScale.heading, fontWeight: weight.bold, marginBottom: space.sm},
  stepSub: {fontSize: typeScale.label, lineHeight: 21, marginBottom: space.lg},

  warnBox: {
    borderWidth: 1,
    borderRadius: radius.md,
    padding: space.md,
    marginBottom: space.lg,
  },
  warnText: {fontSize: typeScale.label, fontWeight: weight.semibold, lineHeight: 20},

  // 4-column word grid
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    borderWidth: 1,
    borderRadius: radius.md,
    paddingVertical: space.sm,
    paddingHorizontal: space.xs,
  },
  wordCell: {
    width: '25%',
    flexDirection: 'row',
    alignItems: 'baseline',
    paddingVertical: 7,
    paddingHorizontal: space.xs,
  },
  wordNum: {fontSize: typeScale.micro, width: 20, textAlign: 'right', marginRight: 5, fontVariant: ['tabular-nums']},
  wordText: {fontSize: typeScale.label, fontWeight: weight.semibold, flexShrink: 1},

  secondaryBtn: {
    marginTop: space.lg,
    borderWidth: 1,
    borderRadius: radius.md,
    paddingVertical: space.md,
    alignItems: 'center',
  },
  secondaryBtnText: {fontSize: typeScale.label, fontWeight: weight.semibold},
  copyHint: {fontSize: typeScale.caption, marginTop: space.xs, textAlign: 'center'},

  primaryBtn: {
    marginTop: space.lg,
    borderRadius: radius.md,
    paddingVertical: space.md,
    alignItems: 'center',
  },
  primaryBtnText: {fontSize: typeScale.body, fontWeight: weight.bold},

  // Verify step
  pips: {flexDirection: 'row', gap: 10, marginBottom: space.sm},
  pip: {width: 12, height: 12, borderRadius: 6, borderWidth: 1.5},
  verifyError: {fontSize: typeScale.label, fontWeight: weight.medium, marginBottom: space.md, minHeight: 20},
  choices: {flexDirection: 'row', flexWrap: 'wrap', gap: space.sm},
  choiceChip: {
    borderWidth: 1,
    borderRadius: radius.pill,
    paddingVertical: space.sm,
    paddingHorizontal: space.lg,
  },
  choiceText: {fontSize: typeScale.body, fontWeight: weight.semibold},

  // Success
  successBadge: {
    width: 72,
    height: 72,
    borderRadius: 36,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: space.lg,
  },
  successCheck: {fontSize: 38, fontWeight: weight.bold},
});
