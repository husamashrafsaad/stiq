/**
 * ComposerScreen — full-screen "New Post" modal (picture 3).
 *
 * An optional Title field makes the post a NIP-23 article (kind 30023).
 * Without a title it publishes as a plain kind-1 note.
 * Draft autosave: the body + title are autosaved to DraftStore on every change;
 * resuming a draft pre-fills the form and deletes the draft on publish.
 */
import React, {useCallback, useEffect, useRef, useState} from 'react';
import {
  Alert,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import {colors, radius, space, type as typeScale, weight} from '../../ui/theme';
import type {DraftStoreApi, Draft} from '../drafts';
import {newDraftId} from '../drafts';
import {normalizeTag} from '../tags';
import {availableLabels, LABEL_META, type PostLabel} from '../labels';

export interface ComposerScreenProps {
  visible: boolean;
  onClose: () => void;
  onSubmit: (content: string, tags: string[], title?: string, label?: PostLabel) => void;
  draftStore?: DraftStoreApi;
  /** Pre-fill from a saved draft. */
  initialDraft?: Draft;
}

const AUTOSAVE_DEBOUNCE_MS = 800;

export function ComposerScreen({
  visible,
  onClose,
  onSubmit,
  draftStore,
  initialDraft,
}: ComposerScreenProps): React.JSX.Element {
  const [title, setTitle] = useState(initialDraft?.title ?? '');
  const [content, setContent] = useState(initialDraft?.content ?? '');
  const [tagDraft, setTagDraft] = useState('');
  const [tags, setTags] = useState<string[]>(initialDraft?.tags ?? []);
  const [selection, setSelection] = useState({start: 0, end: 0});
  const [label, setLabel] = useState<PostLabel | undefined>(undefined);
  const draftId = useRef(initialDraft?.id ?? newDraftId());
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Reset form when visibility flips on (new post, not resumed draft)
  useEffect(() => {
    if (visible && !initialDraft) {
      setTitle('');
      setContent('');
      setTags([]);
      setTagDraft('');
      setLabel(undefined);
      draftId.current = newDraftId();
    }
    if (visible && initialDraft) {
      setTitle(initialDraft.title);
      setContent(initialDraft.content);
      setTags(initialDraft.tags);
      setLabel(undefined);
      draftId.current = initialDraft.id;
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  // Drop a chosen label if it stops qualifying (e.g. Insight after the body is trimmed, or any
  // label once the title is cleared).
  const labelChoices = availableLabels(title, content);
  useEffect(() => {
    if (label && !labelChoices.includes(label)) {
      setLabel(undefined);
    }
  }, [label, labelChoices]);

  const scheduleSave = useCallback(
    (t: string, c: string, tgs: string[]) => {
      if (!draftStore) return;
      if (saveTimer.current) clearTimeout(saveTimer.current);
      saveTimer.current = setTimeout(() => {
        void draftStore.save({
          id: draftId.current,
          title: t,
          content: c,
          tags: tgs,
          savedAt: Date.now(),
        });
      }, AUTOSAVE_DEBOUNCE_MS);
    },
    [draftStore],
  );

  const handleTitleChange = (t: string): void => {
    setTitle(t);
    scheduleSave(t, content, tags);
  };
  const handleContentChange = (c: string): void => {
    setContent(c);
    scheduleSave(title, c, tags);
  };

  const addTag = (): void => {
    const normalized = normalizeTag(tagDraft);
    if (normalized && !tags.includes(normalized)) {
      const next = [...tags, normalized];
      setTags(next);
      scheduleSave(title, content, next);
    }
    setTagDraft('');
  };

  const removeTag = (tag: string): void => {
    const next = tags.filter(t => t !== tag);
    setTags(next);
    scheduleSave(title, content, next);
  };

  /**
   * Wrap the current text selection with a Markdown marker (e.g. ** for bold). With no
   * selection, inserts the marker pair at the caret so the user can type inside it.
   */
  const wrapSelection = (left: string, right: string = left): void => {
    const {start, end} = selection;
    setContent(prev => {
      const s = Math.max(0, Math.min(start, prev.length));
      const e = Math.max(s, Math.min(end, prev.length));
      const sel = prev.slice(s, e);
      const next = `${prev.slice(0, s)}${left}${sel}${right}${prev.slice(e)}`;
      scheduleSave(title, next, tags);
      return next;
    });
  };

  const hasSelection = selection.end > selection.start;

  const handlePublish = (): void => {
    if (!content.trim() && !title.trim()) return;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    // Delete draft on successful publish
    void draftStore?.delete(draftId.current);
    onSubmit(content, tags, title.trim() || undefined, title.trim() ? label : undefined);
    onClose();
  };

  const saveDraftNow = (): void => {
    if (saveTimer.current) clearTimeout(saveTimer.current);
    void draftStore?.save({
      id: draftId.current,
      title,
      content,
      tags,
      savedAt: Date.now(),
    });
  };

  const handleSaveDraft = (): void => {
    saveDraftNow();
    onClose();
  };

  const handleCancel = (): void => {
    const dirty = title.trim().length > 0 || content.trim().length > 0;
    // Nothing typed, or no place to save → just close.
    if (!dirty || !draftStore) {
      if (saveTimer.current) clearTimeout(saveTimer.current);
      onClose();
      return;
    }
    Alert.alert('Discard post?', 'Save it as a draft or discard it.', [
      {text: 'Save as draft', onPress: handleSaveDraft},
      {
        text: 'Discard',
        style: 'destructive',
        onPress: () => {
          if (saveTimer.current) clearTimeout(saveTimer.current);
          void draftStore?.delete(draftId.current);
          onClose();
        },
      },
      {text: 'Keep editing', style: 'cancel'},
    ]);
  };

  const canPublish = Boolean(content.trim() || title.trim());

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="fullScreen">
      <View style={s.root}>
        {/* Header */}
        <View style={s.header}>
          <Pressable onPress={handleCancel} hitSlop={8}>
            <Text style={s.headerCancel}>Cancel</Text>
          </Pressable>
          <Text style={s.headerTitle}>{label ? LABEL_META[label].text[0] + LABEL_META[label].text.slice(1).toLowerCase() : 'New Post'}</Text>
          <View style={s.headerActions}>
            {draftStore && (
              <Pressable onPress={handleSaveDraft} hitSlop={8} disabled={!canPublish}>
                <Text style={[s.headerSave, !canPublish && s.headerPublishDisabled]}>Save draft</Text>
              </Pressable>
            )}
            <Pressable onPress={handlePublish} disabled={!canPublish} hitSlop={8}>
              <Text style={[s.headerPublish, !canPublish && s.headerPublishDisabled]}>Publish</Text>
            </Pressable>
          </View>
        </View>

        <ScrollView style={s.body} keyboardShouldPersistTaps="handled">
          {/* Optional title */}
          <TextInput
            style={s.titleInput}
            placeholder="Title (optional — required to add a label)"
            placeholderTextColor={colors.textMuted}
            value={title}
            onChangeText={handleTitleChange}
            returnKeyType="next"
          />

          {/* Post-type labels — only available once a title is present. Insight unlocks once the
              body is long-form enough (see availableLabels / qualifiesAsInsight). */}
          {title.trim().length > 0 && (
            <View style={s.labelSection}>
              <Text style={s.labelHint}>Label (optional)</Text>
              <View style={s.labelRow}>
                {labelChoices.map(l => {
                  const meta = LABEL_META[l];
                  const active = label === l;
                  return (
                    <Pressable
                      key={l}
                      onPress={() => setLabel(active ? undefined : l)}
                      style={[
                        s.labelChip,
                        {borderColor: meta.color},
                        active && {backgroundColor: meta.bg},
                      ]}>
                      <Text style={[s.labelChipText, {color: meta.color}]}>{meta.text}</Text>
                    </Pressable>
                  );
                })}
              </View>
              {!labelChoices.includes('insight') && (
                <Text style={s.labelInsightHint}>
                  Insight unlocks once the body is long-form: 400+ characters across a few
                  paragraphs (or several sentences).
                </Text>
              )}
            </View>
          )}

          {/* Selection formatting popover — appears only when text is selected */}
          {hasSelection && (
            <View style={s.toolbar}>
              <ToolBtn label="B" onPress={() => wrapSelection('**')} />
              <ToolBtn label="I" onPress={() => wrapSelection('_')} />
              <ToolBtn label="U" onPress={() => wrapSelection('__')} />
              <ToolBtn label="H2" onPress={() => wrapSelection('## ', '')} />
              <ToolBtn label="`code`" onPress={() => wrapSelection('`')} />
            </View>
          )}

          {/* Body */}
          <TextInput
            style={s.bodyInput}
            placeholder="Share something… (select text to format)"
            placeholderTextColor={colors.textMuted}
            value={content}
            onChangeText={handleContentChange}
            onSelectionChange={e => setSelection(e.nativeEvent.selection)}
            multiline
            textAlignVertical="top"
          />

          {/* Tags */}
          <View style={s.tagSection}>
            <View style={s.tagInputRow}>
              <TextInput
                style={s.tagInput}
                placeholder="Add a tag…"
                placeholderTextColor={colors.textMuted}
                value={tagDraft}
                onChangeText={setTagDraft}
                onSubmitEditing={addTag}
                autoCapitalize="none"
                returnKeyType="done"
              />
              <Pressable style={s.tagAddBtn} onPress={addTag}>
                <Text style={s.tagAddBtnText}>+</Text>
              </Pressable>
            </View>
            {tags.length > 0 && (
              <View style={s.tagRow}>
                {tags.map(tag => (
                  <Pressable key={tag} style={s.tagChip} onPress={() => removeTag(tag)}>
                    <Text style={s.tagChipText}>#{tag} ×</Text>
                  </Pressable>
                ))}
              </View>
            )}
          </View>
        </ScrollView>
      </View>
    </Modal>
  );
}

function ToolBtn({label, onPress}: {label: string; onPress: () => void}): React.JSX.Element {
  return (
    <Pressable style={s.toolBtn} onPress={onPress} android_ripple={{color: '#ffffff18'}}>
      <Text style={s.toolBtnText}>{label}</Text>
    </Pressable>
  );
}

const s = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.bg},
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  headerCancel: {fontSize: typeScale.body, color: colors.textSecondary},
  headerTitle: {fontSize: typeScale.body, fontWeight: weight.semibold, color: colors.textPrimary},
  headerActions: {flexDirection: 'row', alignItems: 'center', gap: space.lg},
  headerSave: {fontSize: typeScale.body, fontWeight: weight.semibold, color: colors.textSecondary},
  headerPublish: {fontSize: typeScale.body, fontWeight: weight.bold, color: colors.accent},
  headerPublishDisabled: {opacity: 0.35},
  labelSection: {marginBottom: space.sm},
  labelHint: {fontSize: typeScale.caption, color: colors.textMuted, marginBottom: space.xs, letterSpacing: 0.3},
  labelRow: {flexDirection: 'row', flexWrap: 'wrap', gap: space.xs},
  labelChip: {
    borderWidth: 1,
    borderRadius: radius.pill,
    paddingHorizontal: space.md,
    paddingVertical: 5,
  },
  labelChipText: {fontSize: typeScale.micro + 1, fontWeight: weight.bold, letterSpacing: 0.5},
  labelInsightHint: {fontSize: typeScale.micro + 1, color: colors.textMuted, marginTop: space.xs, fontStyle: 'italic'},
  body: {flex: 1, paddingHorizontal: space.lg},
  titleInput: {
    fontSize: typeScale.heading,
    fontWeight: weight.bold,
    color: colors.textPrimary,
    paddingVertical: space.md,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
    marginBottom: space.sm,
  },
  toolbar: {
    flexDirection: 'row',
    gap: space.xs,
    paddingVertical: space.sm,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
    marginBottom: space.sm,
  },
  toolBtn: {
    paddingHorizontal: space.sm,
    paddingVertical: 4,
    borderRadius: radius.sm,
    backgroundColor: colors.surface,
  },
  toolBtnText: {
    fontSize: typeScale.label,
    fontWeight: weight.bold,
    color: colors.textSecondary,
  },
  bodyInput: {
    minHeight: 200,
    fontSize: typeScale.body,
    color: colors.textPrimary,
    lineHeight: 24,
    paddingVertical: space.sm,
  },
  tagSection: {marginTop: space.lg, paddingBottom: space.xxl},
  tagInputRow: {flexDirection: 'row', alignItems: 'center', gap: space.sm},
  tagInput: {
    flex: 1,
    borderWidth: 1,
    borderColor: colors.borderLight,
    borderRadius: radius.sm,
    backgroundColor: colors.surfaceAlt,
    color: colors.textPrimary,
    fontSize: typeScale.body,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
  },
  tagAddBtn: {
    backgroundColor: colors.surface,
    borderRadius: radius.sm,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
  },
  tagAddBtnText: {fontSize: typeScale.heading, color: colors.textSecondary},
  tagRow: {flexDirection: 'row', flexWrap: 'wrap', marginTop: space.sm, gap: 6},
  tagChip: {
    backgroundColor: colors.tagBg,
    borderRadius: radius.pill,
    paddingHorizontal: space.sm,
    paddingVertical: 4,
  },
  tagChipText: {fontSize: typeScale.caption, color: colors.link},
});
