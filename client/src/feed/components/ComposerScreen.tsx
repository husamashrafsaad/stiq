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
  KeyboardAvoidingView,
  Modal,
  Platform,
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
import {DEFAULT_TAG_POLICY, type TagPolicy} from '../tagPolicy';
import {launchImageLibrary} from 'react-native-image-picker';
import {FormatToolbar} from './FormatToolbar';
import {PostBody} from './PostBody';
import {newOptionId} from '../polls';
import type {ImageMeta} from '../../nostr/imeta';

export interface ComposerScreenProps {
  visible: boolean;
  onClose: () => void;
  onSubmit: (content: string, tags: string[], title?: string, label?: PostLabel, contentWarning?: string) => void;
  /** Publish a NIP-88 poll instead of a post. */
  onCreatePoll?: (question: string, options: {id: string; label: string}[], type: 'singlechoice' | 'multiplechoice', endsAt?: number) => void;
  /** Upload a picked image (base64) over Tor; returns its NIP-94 imeta. Absent → no image button. */
  onUploadImage?: (base64: string) => Promise<ImageMeta>;
  draftStore?: DraftStoreApi;
  /** Pre-fill from a saved draft. */
  initialDraft?: Draft;
  /** Organizer-defined tag policy. Controls which tags are shown and whether free input is allowed. */
  tagPolicy?: TagPolicy;
}

const AUTOSAVE_DEBOUNCE_MS = 800;

export function ComposerScreen({
  visible,
  onClose,
  onSubmit,
  onCreatePoll,
  onUploadImage,
  draftStore,
  initialDraft,
  tagPolicy = DEFAULT_TAG_POLICY,
}: ComposerScreenProps): React.JSX.Element {
  const [uploading, setUploading] = useState(false);
  const [title, setTitle] = useState(initialDraft?.title ?? '');
  const [content, setContent] = useState(initialDraft?.content ?? '');
  const [tagDraft, setTagDraft] = useState('');
  const [tags, setTags] = useState<string[]>(initialDraft?.tags ?? []);
  const [selection, setSelection] = useState({start: 0, end: 0});
  const [label, setLabel] = useState<PostLabel | undefined>(undefined);
  const [linkDialogOpen, setLinkDialogOpen] = useState(false);
  const [linkTitle, setLinkTitle] = useState('');
  const [linkUrl, setLinkUrl] = useState('');
  const [showPreview, setShowPreview] = useState(false);
  // Poll mode (NIP-88): body text is the question; options live here.
  const [pollMode, setPollMode] = useState(false);
  const [pollOptions, setPollOptions] = useState<string[]>(['', '']);
  const [pollMulti, setPollMulti] = useState(false);
  // Content warning (NIP-36): when enabled, adds a content-warning tag and the reason text.
  const [cwMode, setCwMode] = useState(false);
  const [cwText, setCwText] = useState('');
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
      setPollMode(false);
      setPollOptions(['', '']);
      setPollMulti(false);
      setCwMode(false);
      setCwText('');
      setShowPreview(false);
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

  // Organizer-configured cap on tags per post (0 = unlimited). The relay also enforces this.
  const atTagLimit = tagPolicy.maxTags > 0 && tags.length >= tagPolicy.maxTags;

  const addTag = (): void => {
    const normalized = normalizeTag(tagDraft);
    if (normalized && !tags.includes(normalized) && !atTagLimit) {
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

  /** Insert a [title](url) Markdown link at the caret (using the selection as title if present). */
  const openLinkDialog = (): void => {
    const {start, end} = selection;
    const sel = content.slice(Math.min(start, end), Math.max(start, end));
    setLinkTitle(sel);
    setLinkUrl('');
    setLinkDialogOpen(true);
  };

  const insertLink = (): void => {
    let url = linkUrl.trim();
    if (!url) return;
    if (!/^https?:\/\//i.test(url)) url = `https://${url}`;
    const linkLabel = linkTitle.trim() || url;
    const markdown = `[${linkLabel}](${url})`;
    setContent(prev => {
      const sIdx = Math.max(0, Math.min(selection.start, selection.end, prev.length));
      const eIdx = Math.min(Math.max(selection.start, selection.end), prev.length);
      const next = `${prev.slice(0, sIdx)}${markdown}${prev.slice(eIdx)}`;
      scheduleSave(title, next, tags);
      return next;
    });
    setLinkDialogOpen(false);
    setLinkTitle('');
    setLinkUrl('');
  };

  /** Pick an image, upload it over Tor (EXIF-stripped, hashed, BlurHashed), insert markdown. */
  const pickAndUploadImage = async (): Promise<void> => {
    if (!onUploadImage || uploading) return;
    try {
      const res = await launchImageLibrary({mediaType: 'photo', includeBase64: true, selectionLimit: 1});
      const asset = res.assets?.[0];
      if (!asset?.base64) return;
      setUploading(true);
      const meta = await onUploadImage(asset.base64);
      const alt = (asset.fileName ?? 'image').replace(/[[\]()]/g, '');
      setContent(prev => {
        const next = `${prev}${prev && !prev.endsWith('\n') ? '\n' : ''}![${alt}](${meta.url})\n`;
        scheduleSave(title, next, tags);
        return next;
      });
    } catch (e) {
      Alert.alert('Upload failed', e instanceof Error ? e.message : 'Could not upload image');
    } finally {
      setUploading(false);
    }
  };

  const filledPollOptions = pollOptions.map(o => o.trim()).filter(Boolean);

  const handlePublish = (): void => {
    if (pollMode) {
      if (!content.trim() || filledPollOptions.length < 2 || !onCreatePoll) return;
      const options = filledPollOptions.map(label => ({id: newOptionId(), label}));
      onCreatePoll(content.trim(), options, pollMulti ? 'multiplechoice' : 'singlechoice');
      if (saveTimer.current) clearTimeout(saveTimer.current);
      void draftStore?.delete(draftId.current);
      onClose();
      return;
    }
    if (!content.trim() && !title.trim()) return;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    // Delete draft on successful publish
    void draftStore?.delete(draftId.current);
    onSubmit(
      content,
      tags,
      title.trim() || undefined,
      title.trim() ? label : undefined,
      cwMode && cwText.trim() ? cwText.trim() : undefined,
    );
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

  const canPublish = pollMode
    ? Boolean(content.trim()) && filledPollOptions.length >= 2 && Boolean(onCreatePoll)
    : Boolean(content.trim() || title.trim());

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="fullScreen">
      <KeyboardAvoidingView
        style={s.root}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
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
            <Pressable
              style={[s.publishBtn, !canPublish && s.publishBtnDisabled]}
              onPress={handlePublish}
              disabled={!canPublish}
              hitSlop={8}>
              <Text style={s.headerPublish}>Publish</Text>
            </Pressable>
          </View>
        </View>

        <ScrollView style={s.body} keyboardShouldPersistTaps="handled">
          <View style={s.editorCard}>
          {/* Optional title */}
          <TextInput
            style={s.titleInput}
            placeholder="Title (optional — required to add a label)"
            placeholderTextColor={colors.textMuted}
            value={title}
            onChangeText={handleTitleChange}
            returnKeyType="next"
          />

          {/* Post-type labels */}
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

          {/* Insert toolbar: link, poll, and a published-preview toggle */}
          <View style={s.insertRow}>
            <Pressable style={s.linkInsertBtn} onPress={openLinkDialog}>
              <Text style={s.linkInsertText}>🔗 Link</Text>
            </Pressable>
            {onUploadImage && (
              <Pressable style={s.linkInsertBtn} onPress={pickAndUploadImage} disabled={uploading}>
                <Text style={[s.linkInsertText, uploading && s.linkInsertActive]}>
                  {uploading ? '⬆ Uploading…' : '🖼 Image'}
                </Text>
              </Pressable>
            )}
            {onCreatePoll && (
              <Pressable style={s.linkInsertBtn} onPress={() => { setPollMode(p => !p); setShowPreview(false); }}>
                <Text style={[s.linkInsertText, pollMode && s.linkInsertActive]}>📊 Poll</Text>
              </Pressable>
            )}
            <Pressable style={s.linkInsertBtn} onPress={() => setCwMode(p => !p)}>
              <Text style={[s.linkInsertText, cwMode && s.linkInsertActive]}>⚠ CW</Text>
            </Pressable>
            <View style={{flex: 1}} />
            {!pollMode && (
              <Pressable style={s.linkInsertBtn} onPress={() => setShowPreview(p => !p)}>
                <Text style={s.linkInsertText}>{showPreview ? '✎ Edit' : '👁 Preview'}</Text>
              </Pressable>
            )}
          </View>

          {/* Poll options editor */}
          {pollMode && (
            <View style={s.pollBox}>
              <Text style={s.pollHeading}>Poll options</Text>
              {pollOptions.map((opt, i) => (
                <View key={i} style={s.pollOptRow}>
                  <TextInput
                    style={s.pollOptInput}
                    placeholder={`Option ${i + 1}`}
                    placeholderTextColor={colors.textMuted}
                    value={opt}
                    onChangeText={v => setPollOptions(prev => prev.map((o, j) => (j === i ? v : o)))}
                  />
                  {pollOptions.length > 2 && (
                    <Pressable
                      hitSlop={8}
                      onPress={() => setPollOptions(prev => prev.filter((_, j) => j !== i))}>
                      <Text style={s.pollRemove}>✕</Text>
                    </Pressable>
                  )}
                </View>
              ))}
              {pollOptions.length < 8 && (
                <Pressable onPress={() => setPollOptions(prev => [...prev, ''])}>
                  <Text style={s.pollAdd}>+ Add option</Text>
                </Pressable>
              )}
              <Pressable style={s.pollMultiRow} onPress={() => setPollMulti(m => !m)}>
                <Text style={s.pollMultiBox}>{pollMulti ? '☑' : '☐'}</Text>
                <Text style={s.pollMultiLabel}>Allow multiple choices</Text>
              </Pressable>
            </View>
          )}

          {/* Content warning reason (NIP-36) */}
          {cwMode && (
            <TextInput
              style={s.cwInput}
              placeholder="Content warning reason (optional)…"
              placeholderTextColor={colors.textMuted}
              value={cwText}
              onChangeText={setCwText}
              returnKeyType="done"
            />
          )}

          {/* Body — editor, or live published preview (bubbles/embeds/formatting) */}
          {showPreview ? (
            <View style={s.preview}>
              {content.trim() ? (
                <PostBody content={content} style={s.previewText} />
              ) : (
                <Text style={s.previewEmpty}>Nothing to preview yet.</Text>
              )}
            </View>
          ) : (
          <TextInput
            style={s.bodyInput}
            placeholder={pollMode ? 'Ask a question…' : 'Share something… (select text to format)'}
            placeholderTextColor={colors.textMuted}
            value={content}
            onChangeText={handleContentChange}
            onSelectionChange={e => setSelection(e.nativeEvent.selection)}
            multiline
            textAlignVertical="top"
          />
          )}
          </View>

          {/* Tags */}
          <View style={s.tagSection}>
            {tagPolicy.maxTags > 0 && (
              <Text style={s.tagLimitHint}>
                {`${tags.length}/${tagPolicy.maxTags} tags${atTagLimit ? ' — limit reached' : ''}`}
              </Text>
            )}
            {/* Community-vetted tag chips (tap to toggle) */}
            {tagPolicy.communityTags.length > 0 && (
              <View style={s.tagRow}>
                {tagPolicy.communityTags.map(tag => {
                  const active = tags.includes(tag);
                  return (
                    <Pressable
                      key={tag}
                      style={[s.tagChip, active ? s.tagChipActive : s.tagChipCommunity]}
                      onPress={() => {
                        if (active) {
                          removeTag(tag);
                        } else if (!atTagLimit) {
                          const next = [...tags, tag];
                          setTags(next);
                          scheduleSave(title, content, next);
                        }
                      }}>
                      <Text style={[s.tagChipText, active && s.tagChipActiveText]}>
                        {active ? '✓ ' : ''}#{tag}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            )}
            {/* Free-text input — shown only when member tags are allowed */}
            {tagPolicy.allowMemberTags && (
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
            )}
            {/* Member-added tags (free-text, shown below community chips) */}
            {tags.filter(t => !tagPolicy.communityTags.includes(t)).length > 0 && (
              <View style={s.tagRow}>
                {tags.filter(t => !tagPolicy.communityTags.includes(t)).map(tag => (
                  <Pressable key={tag} style={s.tagChip} onPress={() => removeTag(tag)}>
                    <Text style={s.tagChipText}>#{tag} ×</Text>
                  </Pressable>
                ))}
              </View>
            )}
          </View>
        </ScrollView>

        {/* Telegram-style format toolbar — floats above keyboard when text is selected */}
        {hasSelection && (
          <FormatToolbar
            onBold={() => wrapSelection('**')}
            onItalic={() => wrapSelection('_')}
            onUnderline={() => wrapSelection('__')}
            onHeading={() => wrapSelection('## ', '')}
            onCode={() => wrapSelection('`')}
          />
        )}

        {/* Insert-link dialog: title + URL */}
        <Modal
          visible={linkDialogOpen}
          transparent
          animationType="fade"
          onRequestClose={() => setLinkDialogOpen(false)}>
          <Pressable style={s.linkDialogOverlay} onPress={() => setLinkDialogOpen(false)}>
            <Pressable style={s.linkDialog} onPress={() => {}}>
              <Text style={s.linkDialogTitle}>Insert link</Text>
              <TextInput
                style={s.linkDialogInput}
                placeholder="Title (shown in the post)"
                placeholderTextColor={colors.textMuted}
                value={linkTitle}
                onChangeText={setLinkTitle}
              />
              <TextInput
                style={s.linkDialogInput}
                placeholder="https://example.com"
                placeholderTextColor={colors.textMuted}
                value={linkUrl}
                onChangeText={setLinkUrl}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="url"
              />
              <View style={s.linkDialogActions}>
                <Pressable style={[s.linkDialogBtn, s.linkDialogCancel]} onPress={() => setLinkDialogOpen(false)}>
                  <Text style={s.linkDialogCancelText}>Cancel</Text>
                </Pressable>
                <Pressable
                  style={[s.linkDialogBtn, s.linkDialogInsert, !linkUrl.trim() && s.linkDialogInsertDisabled]}
                  disabled={!linkUrl.trim()}
                  onPress={insertLink}>
                  <Text style={s.linkDialogInsertText}>Insert</Text>
                </Pressable>
              </View>
            </Pressable>
          </Pressable>
        </Modal>
      </KeyboardAvoidingView>
    </Modal>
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
  headerPublish: {fontSize: typeScale.label, fontWeight: weight.bold, color: colors.onAccent},
  headerPublishDisabled: {opacity: 0.35},
  publishBtn: {
    backgroundColor: colors.accent,
    borderRadius: radius.pill,
    paddingHorizontal: space.lg,
    paddingVertical: 7,
  },
  publishBtnDisabled: {opacity: 0.4},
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
  body: {flex: 1, paddingHorizontal: space.md},
  editorCard: {
    marginTop: space.md,
    paddingHorizontal: space.lg,
    paddingTop: space.xs,
    paddingBottom: space.md,
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
  },
  titleInput: {
    fontSize: typeScale.heading,
    fontWeight: weight.bold,
    color: colors.textPrimary,
    paddingVertical: space.md,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
    marginBottom: space.sm,
  },
  bodyInput: {
    minHeight: 200,
    fontSize: typeScale.body,
    color: colors.textPrimary,
    lineHeight: 24,
    paddingVertical: space.sm,
  },
  insertRow: {flexDirection: 'row', alignItems: 'center', gap: space.xs, marginTop: space.sm},
  linkInsertBtn: {
    paddingHorizontal: space.sm,
    paddingVertical: 5,
    borderRadius: radius.pill,
    backgroundColor: colors.surfaceAlt,
    borderWidth: 1,
    borderColor: colors.border,
  },
  linkInsertText: {color: colors.link, fontSize: typeScale.caption, fontWeight: weight.semibold},
  linkInsertActive: {color: colors.accent},
  cwInput: {
    marginHorizontal: space.md,
    marginTop: space.sm,
    paddingHorizontal: space.md,
    paddingVertical: 8,
    borderRadius: 8,
    backgroundColor: colors.surfaceAlt,
    borderWidth: 1,
    borderColor: colors.warning,
    color: colors.textPrimary,
    fontSize: 14,
  },
  pollBox: {
    marginTop: space.sm,
    padding: space.md,
    borderWidth: 1,
    borderColor: colors.borderLight,
    borderRadius: radius.sm,
    backgroundColor: colors.surfaceAlt,
    gap: space.sm,
  },
  pollHeading: {fontSize: typeScale.caption, color: colors.textSecondary, fontWeight: weight.semibold},
  pollOptRow: {flexDirection: 'row', alignItems: 'center', gap: space.sm},
  pollOptInput: {
    flex: 1,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.sm,
    backgroundColor: colors.surface,
    color: colors.textPrimary,
    fontSize: typeScale.body,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
  },
  pollRemove: {color: colors.textMuted, fontSize: typeScale.body, paddingHorizontal: space.xs},
  pollAdd: {color: colors.accent, fontSize: typeScale.caption, fontWeight: weight.semibold},
  pollMultiRow: {flexDirection: 'row', alignItems: 'center', gap: space.sm, marginTop: space.xs},
  pollMultiBox: {color: colors.accent, fontSize: typeScale.body},
  pollMultiLabel: {color: colors.textSecondary, fontSize: typeScale.label},
  preview: {
    minHeight: 200,
    borderWidth: 1,
    borderColor: colors.borderLight,
    borderRadius: radius.sm,
    backgroundColor: colors.surfaceAlt,
    padding: space.md,
    marginTop: space.xs,
  },
  previewText: {fontSize: typeScale.body, color: colors.textPrimary, lineHeight: 24},
  previewEmpty: {fontSize: typeScale.body, color: colors.textMuted, fontStyle: 'italic'},
  linkDialogOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.6)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: space.lg,
  },
  linkDialog: {
    width: '100%',
    maxWidth: 360,
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: space.lg,
    gap: space.sm,
  },
  linkDialogTitle: {fontSize: typeScale.body, fontWeight: weight.semibold, color: colors.textPrimary},
  linkDialogInput: {
    borderWidth: 1,
    borderColor: colors.borderLight,
    borderRadius: radius.sm,
    backgroundColor: colors.surfaceAlt,
    color: colors.textPrimary,
    fontSize: typeScale.body,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
  },
  linkDialogActions: {flexDirection: 'row', gap: space.sm, marginTop: space.sm},
  linkDialogBtn: {flex: 1, borderRadius: radius.pill, paddingVertical: 10, alignItems: 'center', justifyContent: 'center'},
  linkDialogCancel: {backgroundColor: colors.surfaceAlt, borderWidth: 1, borderColor: colors.border},
  linkDialogCancelText: {color: colors.textPrimary, fontSize: typeScale.caption, fontWeight: weight.semibold},
  linkDialogInsert: {backgroundColor: colors.accent},
  linkDialogInsertDisabled: {opacity: 0.5},
  linkDialogInsertText: {color: colors.onAccent, fontSize: typeScale.caption, fontWeight: weight.semibold},
  tagSection: {marginTop: space.lg, paddingBottom: space.xxl},
  tagLimitHint: {fontSize: typeScale.caption, color: colors.textMuted, marginBottom: space.sm},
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
  tagChipCommunity: {
    backgroundColor: colors.surface,
    borderRadius: radius.pill,
    paddingHorizontal: space.sm,
    paddingVertical: 4,
    borderWidth: 1,
    borderColor: colors.accent,
  },
  tagChipActive: {
    backgroundColor: colors.accent,
    borderRadius: radius.pill,
    paddingHorizontal: space.sm,
    paddingVertical: 4,
  },
  tagChipActiveText: {color: colors.onAccent},
  tagChip: {
    backgroundColor: colors.tagBg,
    borderRadius: radius.pill,
    paddingHorizontal: space.sm,
    paddingVertical: 4,
  },
  tagChipText: {fontSize: typeScale.caption, color: colors.link},
});
