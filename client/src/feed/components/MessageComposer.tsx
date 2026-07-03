/**
 * MessageComposer — the ONE message input used everywhere in Stiq: channels, group chat, private
 * chats (DMs), and comments/replies. It is a single rounded bubble (Telegram-style): a leading `+`
 * button, the text input, and a trailing accent round button, all inside one pill — nothing floats
 * outside it. Because every surface renders this same component, a change here updates the editor on
 * all of them at once.
 *
 * The `+` popover carries the standard attach actions: **Embed a post · Add a link · Add picture ·
 * Record voice · Expand to editor** (each shown only when the caller wires it, except "Add a link"
 * which is always available since it just appends a URL to the draft). Where every action is enabled
 * the menu is identical on all surfaces.
 *
 * Voice has TWO entry points, both gated on the same permission — whenever the caller passes
 * `onRecordVoice` (organizer-enabled on channels/groups, always on in DMs): pick **Record voice**
 * from the `+` to attach a clip at any time (even after typing text), OR — when the box is empty —
 * tap the trailing button, which shows a 🎙️ mic instead of the ↑ arrow (WhatsApp/Telegram style) and
 * flips back to ↑ the moment there's text to send.
 */
import React, {useState} from 'react';
import {
  Keyboard,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type NativeSyntheticEvent,
  type TextInputSelectionChangeEventData,
} from 'react-native';
import {colors} from '../../ui/theme';
import {Icon, hasIcon} from '../../ui/icons';
import {dirAlign, firstStrongDir, splitParagraphs} from '../../ui/textDirection';

/** Accent trailing round-button metrics (＋ and send/mic), matching the Channels mockup. */
const SEND = {size: 36, radius: 18} as const;

/** Prefix a bare host with https:// so a pasted "example.com" still renders as a link card. */
function normalizeLink(raw: string): string {
  const t = raw.trim();
  if (!t) return '';
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(t) || t.startsWith('nostr:') ? t : `https://${t}`;
}

export interface MessageComposerProps {
  value: string;
  onChangeText: (t: string) => void;
  onSelectionChange?: (e: NativeSyntheticEvent<TextInputSelectionChangeEventData>) => void;
  placeholder: string;
  /** Send the current draft (the parent guards empty). */
  onSend: () => void;
  /** `+` → "Embed a post": open the saved-post picker. Omit to hide the action. */
  onEmbed?: () => void;
  /** `+` → "Expand to editor": open the full WYSIWYG editor. Omit to hide the action. */
  onExpand?: () => void;
  /** `+` → "Add picture": open the pixel-picture composer and embed it inline. Omit to hide. */
  onAddPicture?: () => void;
  /**
   * Record a voice note. When provided, the trailing button becomes a 🎙️ mic while the box is empty
   * (tap to record); it returns to the ↑ send arrow as soon as there's text. Omit for no voice.
   */
  onRecordVoice?: () => void;
  accessibilityInput?: string;
  accessibilitySend?: string;
  accessibilityVoice?: string;
}

export function MessageComposer({
  value,
  onChangeText,
  onSelectionChange,
  placeholder,
  onSend,
  onEmbed,
  onExpand,
  onAddPicture,
  onRecordVoice,
  accessibilityInput,
  accessibilitySend = 'send',
  accessibilityVoice = 'record-voice',
}: MessageComposerProps): React.JSX.Element {
  const [menuOpen, setMenuOpen] = useState(false);
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkDraft, setLinkDraft] = useState('');

  // Auto-flip the input to its FIRST paragraph's direction (per-paragraph, first strong char). RN
  // can't align individual paragraphs differently within one TextInput, so it follows paragraph 1.
  const inputDir = dirAlign(firstStrongDir(splitParagraphs(value)[0] ?? value));

  // Empty box + voice enabled → the trailing button records instead of sending.
  const voiceMode = !!onRecordVoice && !value.trim();

  // Standard `+` actions. "Add a link" is always offered (it just appends a URL to the draft); the
  // rest appear only when the caller wires them, so the menu matches everywhere they're all enabled.
  // "Record voice" is gated on the SAME condition as the empty-box mic (onRecordVoice), so voice is
  // reachable both ways: tap the mic on an empty box, or pick it here to attach one after typing.
  const items: {icon: string; label: string; onPress: () => void}[] = [];
  if (onEmbed) items.push({icon: '🚀', label: 'Embed a post', onPress: onEmbed});
  items.push({icon: '🔗', label: 'Add a link', onPress: () => { setLinkDraft(''); setLinkOpen(true); }});
  if (onAddPicture) items.push({icon: '🖼️', label: 'Add picture', onPress: onAddPicture});
  if (onRecordVoice) items.push({icon: '🎙️', label: 'Record voice', onPress: onRecordVoice});
  if (onExpand) items.push({icon: '✏️', label: 'Expand to editor', onPress: onExpand});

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
        <Pressable
          style={[s.roundBtn, s.sendBtn]}
          onPress={voiceMode ? onRecordVoice : onSend}
          accessibilityLabel={voiceMode ? accessibilityVoice : accessibilitySend}>
          {voiceMode ? (
            <Text style={s.micText}>🎙️</Text>
          ) : (
            // Geometric ↑ (stem + rotated chevron) rather than a font glyph, so it's provably
            // centered in the accent circle regardless of font metrics (verified: ink center is
            // within 0.01px of the circle center on both axes).
            <View style={s.arrow}>
              <View style={s.arrowStem} />
              <View style={s.arrowHead} />
            </View>
          )}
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
              {/* Functional emoji render as flat Twemoji SVG via <Icon> (identical on every device,
                  matching the Expand editor's insert bar); a glyph with no Twemoji falls back to text. */}
              <View style={s.menuIcon}>
                {hasIcon(it.icon) ? <Icon name={it.icon} size={16} /> : <Text style={s.menuIconTxt}>{it.icon}</Text>}
              </View>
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
  // The whole composer is ONE pill: `+`, input, and the trailing button sit inside a single bordered
  // surface. A modest 22px radius keeps a clean rounded-rect as the input grows (never an ellipse).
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
    width: SEND.size,
    height: SEND.size,
    borderRadius: SEND.radius,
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
  // A crisp ↑ drawn from Views (a stem + a rotated chevron head) instead of a font glyph. Geometry is
  // font-independent, so it's dead-centered in the 36px accent circle: measured ink center sits within
  // 0.01px of the circle center on both axes. The 22×22 wrap is centered by the button's flexbox; the
  // stem/head offsets below place the arrow's ink center exactly at the wrap center (11,11).
  arrow: {width: 22, height: 22},
  arrowStem: {
    position: 'absolute', left: 9.7, top: 6.3, width: 2.6, height: 13,
    borderRadius: 2, backgroundColor: colors.onAccent,
  },
  arrowHead: {
    position: 'absolute', left: 6, top: 4.8, width: 10, height: 10,
    borderTopWidth: 2.6, borderRightWidth: 2.6, borderColor: colors.onAccent,
    transform: [{rotate: '-45deg'}],
  },
  micText: {
    fontSize: 17,
    lineHeight: 19,
    textAlign: 'center',
    textAlignVertical: 'center',
    includeFontPadding: false,
  },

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
  menuIcon: {width: 22, alignItems: 'center', justifyContent: 'center'},
  menuIconTxt: {fontSize: 15, textAlign: 'center'},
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
  linkTitle: {fontSize: 16, fontWeight: '700', color: colors.textPrimary, marginBottom: 12},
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
  linkCancel: {fontSize: 15, color: colors.textSecondary, fontWeight: '600'},
  linkAttach: {fontSize: 15, color: colors.accent, fontWeight: '700'},
});
