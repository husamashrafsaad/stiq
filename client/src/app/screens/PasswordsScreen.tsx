/**
 * PasswordsScreen — manage the in-app password vault (Settings → Passwords).
 *
 * Locked: unlock with fingerprint (biometric) or the app PIN (fallback). A duress PIN opens an
 * empty decoy — the list is read from the unlocked session's in-memory view, which is empty under
 * duress, so real logins never appear. Unlocked: review / add / delete saved third-party logins.
 * Everything is stored in the hardware-backed secure store and wiped by the duress wipe.
 */
import React, {useCallback, useEffect, useState} from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import {colors, radius, space, type as typeScale, weight} from '../../ui/theme';
import {PinPad} from '../../ui/PinPad';
import {useSubmitGuard} from '../../ui/useSubmitGuard';
import {getVaultServices} from '../../vault/vaultService';
import type {VaultMeta} from '../../vault/credentialVault';

/**
 * The vault's PIN fallback (VaultSession.unlockWithPin) verifies against the SAME app-wide
 * PinVault standard/duress slots as LockScreen (AppRuntime wires both to `this.pins`) — there is
 * no separate, variable-length vault PIN. Onboarding only ever enrolls a 4-digit PIN, so this is a
 * fixed, known length and safe to clamp/auto-submit on, exactly like LockScreen.
 */
const ENROLLED_PIN_LENGTH = 4;

export interface PasswordsScreenProps {
  visible: boolean;
  onClose: () => void;
}

export function PasswordsScreen({visible, onClose}: PasswordsScreenProps): React.JSX.Element {
  const services = getVaultServices();
  const [unlocked, setUnlocked] = useState(() => services?.session.isUnlocked() ?? false);
  const [items, setItems] = useState<VaultMeta[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({host: '', user: '', pass: ''});
  const guard = useSubmitGuard();

  const loadItems = useCallback((): void => {
    setItems(services?.session.list() ?? []);
  }, [services]);

  useEffect(() => {
    if (visible && unlocked) loadItems();
  }, [visible, unlocked, loadItems]);

  const tryBiometric = async (): Promise<void> => {
    if (!services) return;
    setError('');
    const r = await services.session.unlockWithBiometric();
    if (r === 'unlocked') {
      setUnlocked(true);
    } else if (r === 'unavailable') {
      setError('Biometric unavailable — enter your PIN');
    } else {
      setError('Could not verify — try your PIN');
    }
  };

  const submitPin = async (pin: string): Promise<void> => {
    if (!services) return;
    await guard(async () => {
      setBusy(true);
      setError('');
      try {
        const r = await services.session.unlockWithPin(pin);
        if (r === 'unlocked' || r === 'unlocked-empty') {
          setUnlocked(true);
        } else {
          setError('Incorrect PIN');
        }
      } finally {
        setBusy(false);
      }
    });
  };

  const save = async (): Promise<void> => {
    if (!services || !form.host.trim() || !form.pass) return;
    await services.vault.upsert({
      host: form.host.trim(),
      username: form.user.trim(),
      password: form.pass,
      savedAt: Date.now(),
    });
    await services.session.refresh();
    setForm({host: '', user: '', pass: ''});
    loadItems();
  };

  const remove = async (host: string, username: string): Promise<void> => {
    if (!services) return;
    await services.vault.remove(host, username);
    await services.session.refresh();
    loadItems();
  };

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <View style={s.root}>
        <View style={s.header}>
          <Pressable onPress={onClose} hitSlop={10} style={s.back}>
            <Text style={s.backText}>‹</Text>
          </Pressable>
          <Text style={s.title}>Passwords</Text>
          <View style={s.headSpacer} />
        </View>

        {!services ? (
          <View style={s.center}>
            <Text style={s.muted}>The password vault isn't available on this build.</Text>
          </View>
        ) : !unlocked ? (
          <ScrollView contentContainerStyle={s.unlockPad}>
            <Text style={s.lead}>Unlock your saved logins</Text>
            <Pressable style={s.bioBtn} onPress={() => void tryBiometric()}>
              <Text style={s.bioText}>🔐 Unlock with fingerprint</Text>
            </Pressable>
            <Text style={s.or}>or enter your PIN</Text>
            <PinPad
              title=""
              busy={busy}
              error={error}
              expectedLength={ENROLLED_PIN_LENGTH}
              onSubmit={pin => void submitPin(pin)}
            />
          </ScrollView>
        ) : (
          <ScrollView contentContainerStyle={s.listPad}>
            {items.length === 0 ? (
              <Text style={s.muted}>No saved logins yet. Sign in to a site over Tor and you'll be offered to save it.</Text>
            ) : (
              items.map(item => (
                <View key={`${item.host}:${item.username}`} style={s.row}>
                  <View style={s.rowMain}>
                    <Text style={s.rowHost}>{item.host}</Text>
                    {item.username ? <Text style={s.rowUser}>{item.username}</Text> : null}
                  </View>
                  <Pressable hitSlop={8} onPress={() => void remove(item.host, item.username)}>
                    <Text style={s.del}>Delete</Text>
                  </Pressable>
                </View>
              ))
            )}

            <Text style={s.addLabel}>Add a login</Text>
            <TextInput
              style={s.input}
              placeholder="site (e.g. instagram.com)"
              placeholderTextColor={colors.textMuted}
              autoCapitalize="none"
              autoCorrect={false}
              value={form.host}
              onChangeText={t => setForm(f => ({...f, host: t}))}
            />
            <TextInput
              style={s.input}
              placeholder="username or email"
              placeholderTextColor={colors.textMuted}
              autoCapitalize="none"
              autoCorrect={false}
              value={form.user}
              onChangeText={t => setForm(f => ({...f, user: t}))}
            />
            <TextInput
              style={s.input}
              placeholder="password"
              placeholderTextColor={colors.textMuted}
              autoCapitalize="none"
              autoCorrect={false}
              secureTextEntry
              value={form.pass}
              onChangeText={t => setForm(f => ({...f, pass: t}))}
            />
            <Pressable
              style={[s.saveBtn, (!form.host.trim() || !form.pass) && s.saveBtnOff]}
              disabled={!form.host.trim() || !form.pass}
              onPress={() => void save()}>
              <Text style={s.saveText}>Save login</Text>
            </Pressable>
            {busy ? <ActivityIndicator color={colors.accent} style={s.spin} /> : null}
            <Text style={s.foot}>
              Logins unlock with your fingerprint and re-lock with the app. The duress PIN shows an empty decoy instead of your saved logins.
            </Text>
          </ScrollView>
        )}
      </View>
    </Modal>
  );
}

const s = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.bg},
  header: {flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.md, paddingVertical: space.sm, borderBottomWidth: 1, borderBottomColor: colors.border},
  back: {width: 36, height: 36, alignItems: 'center', justifyContent: 'center'},
  backText: {color: colors.textSecondary, fontSize: 28, lineHeight: 30},
  title: {flex: 1, textAlign: 'center', color: colors.textPrimary, fontSize: typeScale.subheading, fontWeight: weight.bold},
  headSpacer: {width: 36},
  center: {flex: 1, alignItems: 'center', justifyContent: 'center', padding: space.xl},
  muted: {color: colors.textMuted, fontSize: typeScale.body, textAlign: 'center', lineHeight: 22},
  unlockPad: {padding: space.lg, gap: space.md, alignItems: 'stretch'},
  lead: {color: colors.textPrimary, fontSize: typeScale.heading, fontWeight: weight.bold, textAlign: 'center', marginTop: space.lg},
  bioBtn: {backgroundColor: colors.accent, borderRadius: radius.pill, paddingVertical: 14, alignItems: 'center'},
  bioText: {color: colors.onAccent, fontSize: typeScale.body, fontWeight: weight.bold},
  or: {color: colors.textMuted, fontSize: typeScale.caption, textAlign: 'center'},
  listPad: {padding: space.lg, gap: space.sm},
  row: {flexDirection: 'row', alignItems: 'center', backgroundColor: colors.surface, borderRadius: radius.md, padding: space.md, borderWidth: 1, borderColor: colors.border},
  rowMain: {flex: 1},
  rowHost: {color: colors.textPrimary, fontSize: typeScale.body, fontWeight: weight.semibold},
  rowUser: {color: colors.textSecondary, fontSize: typeScale.caption, marginTop: 2},
  del: {color: colors.danger, fontSize: typeScale.caption, fontWeight: weight.semibold},
  addLabel: {color: colors.textMuted, fontSize: typeScale.caption, fontWeight: weight.bold, letterSpacing: 0.6, marginTop: space.lg, marginBottom: space.xs, textTransform: 'uppercase'},
  input: {backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: radius.md, paddingHorizontal: space.md, paddingVertical: 11, color: colors.textPrimary, fontSize: typeScale.body},
  saveBtn: {backgroundColor: colors.accent, borderRadius: radius.pill, paddingVertical: 13, alignItems: 'center', marginTop: space.sm},
  saveBtnOff: {opacity: 0.4},
  saveText: {color: colors.onAccent, fontSize: typeScale.body, fontWeight: weight.bold},
  spin: {marginTop: space.sm},
  foot: {color: colors.textMuted, fontSize: typeScale.caption, textAlign: 'center', marginTop: space.lg, lineHeight: 19},
});
