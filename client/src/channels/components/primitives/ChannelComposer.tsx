/**
 * ChannelComposer — the message input as ONE rounded bubble (Channels 2.0 §1–2): a leading `+`
 * button, the text input, and the accent circular ↑ send button all live inside a single pill, like
 * Telegram's composer — nothing floats outside it. The `+` opens a small popover with the attach
 * actions that used to be separate icons: **Embed a post · Add a link · Expand to editor** (plus a
 * voice note when the organizer allows it). One composer visual for channels and group chat; callers
 * vary the placeholder, which `+` actions appear, and accessibility labels.
 */
import React, {useState} from 'react';
import {Keyboard, Modal, Pressable, StyleSheet, Text, TextInput, View, type NativeSyntheticEvent, type TextInputSelectionChangeEventData} from 'react-native';
import {dirAlign, firstStrongDir, splitParagraphs} from '../../../ui/textDirection';
import {colors, ctSend, ctWeight} from '../../tokens';

/** Prefix a bare host with https:// so a pasted "example.com" still renders as a link card. */
function normalizeLink(raw: string): string {
  const t = raw.trim();
  if (!t) return '';
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(t) || t.startsWith('nostr:') ? t : `https://${t}`;
}

export function ChannelComposer({
  value,
  onChangeText,
  onSelectionChange,
  placeholder,
  onSend,
  onEmbed,
  onExpand,
  onRecordVoice,
  onAddPicture,
  accessibilityInput,
  accessibilitySend = 'send',
}: {
  value: string;
  onChangeText: (t: string) => void;
  onSelectionChange?: (e: NativeSyntheticEvent<TextInputSelectionChangeEventData>) => void;
  placeholder: string;
  onSend: () => void;
  /** `+` → "Embed a post": open the saved-post picker. Omit to hide the action. */
  onEmbed?: () => void;
  /** `+` → "Expand to editor": open the full WYSIWYG editor. Omit to hide the action. */
  onExpand?: () => void;
  /** `+` → "Record a voice note": record a clip and embed it inline. Omit to hide the action. */
  onRecordVoice?: () => void;
  /** `+` → "Add picture": open the pixel-picture composer and embed it inline. Omit to hide. */
  onAddPicture?: () => void;
  accessibilityInput?: string;
  accessibilitySend?: string;
}): React.JSX.Element {
  const [menuOpen, setMenuOpen] = useState(false);
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkDraft, setLinkDraft] = useState('');

  // Auto-flip the input to its FIRST paragraph's direction (per-paragraph, first strong char). RN
  // can't align individual paragraphs differently within one TextInput, so it follows paragraph 1.
  const inputDir = dirAlign(firstStrongDir(splitParagraphs(value)[0] ?? value));

  // "Add a link" is always offered (it just appends a URL to the draft); the other actions appear
  // only when the caller wires them.
  const items: {icon: string; label: string; onPress: () => void}[] = [];
  if (onEmbed) items.push({icon: '🚀', label: 'Embed a post', onPress: onEmbed});
  items.push({icon: '🔗', label: 'Add a link', onPress: () => { setLinkDraft(''); setLinkOpen(true); }});
  if (onExpand) items.push({icon: '✏️', label: 'Expand to editor', onPress: onExpand});
  if (onRecordVoice) items.push({icon: '🎙️', label: 'Record a voice note', onPress: onRecordVoice});
  if (onAddPicture) items.push({icon: '▦', label: 'Add picture', onPress: onAddPicture});

  const attachLink = (): void => {
    const url = normalizeLink(linkDraft);
    setLinkOpen(false);
    if (!url) return;
    onChangeText(value.trim() ? `${value.trimEnd()}\n${url}` : url);
  };

  return (
    <View style={s.wrap}>
      <View style={s.bubble}>
        <Pressable
          style={s.roundBtn}
          onPress={() => { Keyboard.dismiss(); setMenuOpen(true); }}
          accessibilityLabel="composer-add">
          <Text style={s.plusIcon}>＋</Text>
        </Pressable>
        <TextInput
          style={[s.input, inputDir]}
          value={value}
          onChangeText={onChangeText}
          onSelectionChange={onSelectionChange}
          placeholder={placeholder}
          placeholderTextColor={colors.textMuted}
          multiline
          blurOnSubmit={false}
          accessibilityLabel={accessibilityInput}
        />
        <Pressable style={[s.roundBtn, s.sendBtn]} onPress={onSend} accessibilityLabel={accessibilitySend}>
          <Text style={s.sendText}>↑</Text>
        </Pressable>
      </View>

      {/* `+` popover — anchored just above the composer bar (bottom-left), dark scrim to dismiss. */}
      <Modal visible={menuOpen} transparent animationType="fade" onRequestClose={() => setMenuOpen(false)}>
        <Pressable style={s.menuBackdrop} onPress={() => setMenuOpen(false)} />
        <View style={s.menuCard}>
          {items.map((it, i) => (
            <Pressable
              key={it.label}
              style={[s.menuRow, i === items.length - 1 && s.menuRowLast]}
              accessibilityLabel={`composer-add-${it.label}`}
              onPress={() => { setMenuOpen(false); it.onPress(); }}>
              <Text style={s.menuIcon}>{it.icon}</Text>
              <Text style={s.menuLabel}>{it.label}</Text>
            </Pressable>
          ))}
        </View>
      </Modal>

      {/* "Add a link" — a minimal URL prompt (Android-safe; RN Alert.prompt is iOS-only). */}
      <Modal visible={linkOpen} transparent animationType="fade" onRequestClose={() => setLinkOpen(false)}>
        <Pressable style={s.linkBackdrop} onPress={() => setLinkOpen(false)} />
        <View style={s.linkCard}>
          <Text style={s.linkTitle}>Add a link</Text>
          <TextInput
            style={s.linkInput}
            value={linkDraft}
            onChangeText={setLinkDraft}
            placeholder="https://…"
            placeholderTextColor={colors.textMuted}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            autoFocus
            accessibilityLabel="composer-link-input"
          />
          <View style={s.linkActions}>
            <Pressable onPress={() => setLinkOpen(false)} hitSlop={8}>
              <Text style={s.linkCancel}>Cancel</Text>
            </Pressable>
            <Pressable onPress={attachLink} hitSlop={8} accessibilityLabel="composer-link-attach">
              <Text style={s.linkAttach}>Attach</Text>
            </Pressable>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const s = StyleSheet.create({
  wrap: {paddingHorizontal: 10, paddingVertical: 8, borderTopWidth: 1, borderTopColor: colors.border},
  // The whole composer is ONE pill: `+`, input, and ↑ sit inside a single bordered surface. A modest
  // 22px radius keeps a clean rounded-rect as the input grows onto multiple lines (never an ellipse).
  bubble: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 4,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 22,
    paddingHorizontal: 5,
    paddingVertical: 5,
  },
  roundBtn: {
    width: ctSend.size,
    height: ctSend.size,
    borderRadius: ctSend.radius,
    alignItems: 'center',
    justifyContent: 'center',
  },
  plusIcon: {fontSize: 20, color: colors.textSecondary, marginTop: -1},
  input: {
    flex: 1,
    paddingHorizontal: 6,
    paddingVertical: 7,
    color: colors.textPrimary,
    fontSize: 15,
    // Grow with the message to a modest height, then scroll internally; `+` → Expand for anything longer.
    maxHeight: 132,
    textAlignVertical: 'top',
  },
  sendBtn: {backgroundColor: colors.accent},
  sendText: {color: colors.onAccent, fontSize: ctSend.arrow, fontWeight: ctWeight.bold},

  // `+` popover
  menuBackdrop: {...StyleSheet.absoluteFillObject},
  menuCard: {
    position: 'absolute',
    left: 12,
    bottom: 74,
    minWidth: 190,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 14,
    overflow: 'hidden',
    shadowColor: '#000',
    shadowOpacity: 0.45,
    shadowRadius: 16,
    shadowOffset: {width: 0, height: 4},
    elevation: 8,
  },
  menuRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 15,
    paddingVertical: 13,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  menuRowLast: {borderBottomWidth: 0},
  menuIcon: {fontSize: 15, width: 20, textAlign: 'center'},
  menuLabel: {fontSize: 15, color: colors.textPrimary},

  // "Add a link" prompt (centered card)
  linkBackdrop: {...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(0,0,0,0.55)'},
  linkCard: {
    position: 'absolute',
    left: 24,
    right: 24,
    top: '38%',
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 16,
    padding: 16,
  },
  linkTitle: {fontSize: 16, fontWeight: ctWeight.bold, color: colors.textPrimary, marginBottom: 12},
  linkInput: {
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    color: colors.textPrimary,
    fontSize: 15,
  },
  linkActions: {flexDirection: 'row', justifyContent: 'flex-end', gap: 22, marginTop: 14},
  linkCancel: {fontSize: 15, color: colors.textSecondary, fontWeight: ctWeight.semibold},
  linkAttach: {fontSize: 15, color: colors.accent, fontWeight: ctWeight.bold},
});
