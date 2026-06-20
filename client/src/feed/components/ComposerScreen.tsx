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
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import {colors, radius, space, type as typeScale, weight} from '../../ui/theme';
import type {DraftStore, Draft} from '../drafts';
import {newDraftId} from '../drafts';
import {normalizeTag} from '../tags';

export interface ComposerScreenProps {
  visible: boolean;
  onClose: () => void;
  onSubmit: (content: string, tags: string[], title?: string) => void;
  draftStore?: DraftStore;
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
  const draftId = useRef(initialDraft?.id ?? newDraftId());
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Reset form when visibility flips on (new post, not resumed draft)
  useEffect(() => {
    if (visible && !initialDraft) {
      setTitle('');
      setContent('');
      setTags([]);
      setTagDraft('');
      draftId.current = newDraftId();
    }
    if (visible && initialDraft) {
      setTitle(initialDraft.title);
      setContent(initialDraft.content);
      setTags(initialDraft.tags);
      draftId.current = initialDraft.id;
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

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

  const insertMarkdown = (wrap: string): void => {
    setContent(prev => `${prev}${wrap}`);
  };

  const handlePublish = (): void => {
    if (!content.trim() && !title.trim()) return;
    // Delete draft on successful publish
    void draftStore?.delete(draftId.current);
    onSubmit(content, tags, title.trim() || undefined);
    onClose();
  };

  const handleCancel = (): void => {
    // Draft already autosaved — just close
    onClose();
  };

  const isArticle = title.trim().length > 0;

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="fullScreen">
      <View style={s.root}>
        {/* Header */}
        <View style={s.header}>
          <Pressable onPress={handleCancel} hitSlop={8}>
            <Text style={s.headerCancel}>Cancel</Text>
          </Pressable>
          <Text style={s.headerTitle}>{isArticle ? 'New Article' : 'New Post'}</Text>
          <Pressable
            onPress={handlePublish}
            disabled={!content.trim() && !title.trim()}
            hitSlop={8}>
            <Text style={[s.headerPublish, !content.trim() && !title.trim() && s.headerPublishDisabled]}>
              Publish
            </Text>
          </Pressable>
        </View>

        <ScrollView style={s.body} keyboardShouldPersistTaps="handled">
          {/* Optional title */}
          <TextInput
            style={s.titleInput}
            placeholder="Title (makes this an article)"
            placeholderTextColor={colors.textMuted}
            value={title}
            onChangeText={handleTitleChange}
            returnKeyType="next"
          />

          {/* Formatting toolbar */}
          <View style={s.toolbar}>
            <ToolBtn label="B" onPress={() => insertMarkdown('**bold**')} />
            <ToolBtn label="I" onPress={() => insertMarkdown('_italic_')} />
            <ToolBtn label="H2" onPress={() => insertMarkdown('\n## ')} />
            <ToolBtn label="U" onPress={() => insertMarkdown('__underline__')} />
            <ToolBtn label="🖼" onPress={() => insertMarkdown('![image](url)')} />
          </View>

          {/* Body */}
          <TextInput
            style={s.bodyInput}
            placeholder="Share something… (Markdown supported)"
            placeholderTextColor={colors.textMuted}
            value={content}
            onChangeText={handleContentChange}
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
  headerPublish: {fontSize: typeScale.body, fontWeight: weight.bold, color: colors.accent},
  headerPublishDisabled: {opacity: 0.35},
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
