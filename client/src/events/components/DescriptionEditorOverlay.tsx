/**
 * DescriptionEditorOverlay — the organizer's full-screen event-description editor (EventsOrganizer
 * org-05), opened from the editor's "⤢ Expand editor" / description field. Uses the app's full-screen
 * overlay shell idiom (SafeAreaView + Cancel / title / Done header, a format toolbar over a large
 * multiline TextInput), matching feed/components/FullMessageEditor.
 *
 * The format chips insert the DC's exact tokens (insDraft, EventsOrganizer.dc.html:823-828). Undo/redo
 * are shown for parity with the DC (which wires no handler for them). Pure VM: a local draft, seeded
 * from `initial` each time the overlay opens, handed up on Done.
 */
import React, {useEffect, useRef, useState} from 'react';
import {Modal, Pressable, SafeAreaView, ScrollView, StyleSheet, Text, TextInput, View} from 'react-native';
import {colors, radius as rad, type as typeScale, weight} from '../../ui/theme';

export interface DescriptionEditorOverlayProps {
  visible: boolean;
  initial: string;
  onDone: (text: string) => void;
  onCancel: () => void;
}

/** Format chips → inserted tokens (DC insDraft), left group; undo/redo in the right group. */
const FORMAT_CHIPS: Array<{glyph: string; label: string; token: string}> = [
  {glyph: 'Aa', label: 'Heading', token: '\n\n'},
  {glyph: '🔗', label: 'Link', token: '[link ↗] '},
  {glyph: '❝', label: 'Quote', token: '\n> '},
  {glyph: '☰', label: 'List', token: '\n• '},
  {glyph: '🖼', label: 'Image', token: '\n[📷 image]\n'},
  {glyph: '▦', label: 'Table', token: '\n[table]\n'},
];

export function DescriptionEditorOverlay({visible, initial, onDone, onCancel}: DescriptionEditorOverlayProps): React.JSX.Element {
  const [draft, setDraft] = useState(initial);
  const inputRef = useRef<TextInput>(null);

  // Re-seed the draft from `initial` each time the overlay is opened, then focus the field.
  useEffect(() => {
    if (visible) {
      setDraft(initial);
      const t = setTimeout(() => inputRef.current?.focus(), 120);
      return () => clearTimeout(t);
    }
    return undefined;
  }, [visible, initial]);

  const insert = (token: string): void => setDraft(cur => cur + token);

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onCancel}>
      <SafeAreaView style={s.page}>
        <View style={s.header}>
          <Pressable onPress={onCancel} hitSlop={8} accessibilityRole="button">
            <Text style={s.cancel}>Cancel</Text>
          </Pressable>
          <Text style={s.title}>Description</Text>
          <Pressable style={s.doneBtn} onPress={() => onDone(draft)} hitSlop={8} accessibilityRole="button">
            <Text style={s.doneText}>Done</Text>
          </Pressable>
        </View>

        <TextInput
          ref={inputRef}
          style={s.input}
          value={draft}
          onChangeText={setDraft}
          multiline
          textAlignVertical="top"
          placeholder="Write the full details — what happens, who it’s for, the schedule, what to bring…"
          placeholderTextColor={colors.textMuted}
          accessibilityLabel="Event description"
        />

        <Text style={s.hint}>Select text to format · tap a chip to insert</Text>

        <View style={s.toolbar}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={s.toolScroll} contentContainerStyle={s.toolScrollContent}>
            {FORMAT_CHIPS.map(chip => (
              <Pressable
                key={chip.label}
                onPress={() => insert(chip.token)}
                style={s.toolBtn}
                accessibilityRole="button"
                accessibilityLabel={chip.label}>
                <Text style={chip.glyph === 'Aa' ? s.toolGlyphAa : s.toolGlyph}>{chip.glyph}</Text>
              </Pressable>
            ))}
          </ScrollView>
          <View style={s.toolDivider}>
            <Pressable style={s.toolBtn} accessibilityRole="button" accessibilityLabel="Undo">
              <Text style={s.toolGlyphMuted}>↺</Text>
            </Pressable>
            <Pressable style={s.toolBtn} accessibilityRole="button" accessibilityLabel="Redo">
              <Text style={s.toolGlyphMuted}>↻</Text>
            </Pressable>
          </View>
        </View>
      </SafeAreaView>
    </Modal>
  );
}

const s = StyleSheet.create({
  page: {flex: 1, backgroundColor: colors.bg},
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingTop: 12,
    paddingBottom: 10,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  cancel: {color: colors.textSecondary, fontSize: typeScale.label, fontWeight: weight.semibold, paddingHorizontal: 8, paddingVertical: 4},
  title: {fontSize: typeScale.label, fontWeight: weight.bold, color: colors.textPrimary},
  doneBtn: {backgroundColor: colors.accent, borderRadius: rad.pill, paddingHorizontal: 16, paddingVertical: 8},
  doneText: {color: colors.onAccent, fontSize: 13.5, fontWeight: weight.semibold},

  input: {
    flex: 1,
    minHeight: 0,
    width: '100%',
    backgroundColor: colors.bg,
    color: colors.textPrimary,
    fontSize: typeScale.body,
    lineHeight: 27,
    paddingHorizontal: 18,
    paddingTop: 18,
    paddingBottom: 8,
  },
  hint: {fontSize: 11.5, color: colors.textMuted, paddingHorizontal: 18, paddingBottom: 8},

  toolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    backgroundColor: colors.surface,
  },
  toolScroll: {flex: 1},
  toolScrollContent: {gap: 6, alignItems: 'center'},
  toolDivider: {flexDirection: 'row', gap: 6, paddingLeft: 8, borderLeftWidth: 1, borderLeftColor: colors.border},
  toolBtn: {
    minWidth: 44,
    width: 44,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: rad.md,
    borderWidth: 1,
    borderColor: colors.borderLight,
    backgroundColor: colors.surfaceAlt,
  },
  toolGlyph: {fontSize: 17, color: colors.textPrimary},
  toolGlyphAa: {fontSize: typeScale.label, fontWeight: weight.bold, color: colors.textPrimary},
  toolGlyphMuted: {fontSize: 18, color: colors.textSecondary},
});
