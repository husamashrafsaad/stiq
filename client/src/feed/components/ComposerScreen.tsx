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
import {nip19} from 'nostr-tools';
import {colors, radius, space, type as typeScale} from '../../ui/theme';
import {GradientAvatar} from '../../ui/GradientAvatar';
import type {GradientSpec} from '../../media/gradient';
import type {DraftStoreApi, Draft} from '../drafts';
import {newDraftId} from '../drafts';
import {normalizeTag} from '../tags';
import {labelMetaFor, DEFAULT_LABELS, type PostLabel, type LabelConfig} from '../labels';
import {
  evaluatePost,
  violationMessage,
  scopeAppliesTo,
  DEFAULT_POST_RULES,
  type PostRules,
  type PostKind,
} from '../postRules';
import {DEFAULT_TAG_POLICY, type TagPolicy} from '../tagPolicy';
import {launchImageLibrary} from 'react-native-image-picker';
import {FormatToolbar} from './FormatToolbar';
import {PostBody} from './PostBody';
import {Icon} from '../../ui/icons';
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
  /** Organizer-defined post labels — the chips shown in the label picker. */
  labels?: LabelConfig;
  /** Organizer-defined per-post-type length/label rules (soft composer guardrail). */
  postRules?: PostRules;
  /** The viewer's gradient identity, for the "Posting to the community" context row. */
  myGradient?: GradientSpec | null;
  /** Saved (bookmarked) posts the author can embed as a reference via the 🔖 Saved button. */
  savedPosts?: {id: string; title: string; snippet: string; name?: string; gradient?: GradientSpec | null}[];
  /** Remove a post from the saved list (the ✕ on a Saved-picker row). */
  onRemoveSaved?: (id: string) => void;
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
  labels = DEFAULT_LABELS,
  postRules = DEFAULT_POST_RULES,
  myGradient,
  savedPosts = [],
  onRemoveSaved,
}: ComposerScreenProps): React.JSX.Element {
  const [uploading, setUploading] = useState(false);
  const [savedPickerOpen, setSavedPickerOpen] = useState(false);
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

  // Whether the post is currently an article (has a title) or a note — drives which labels and
  // community tags the organizer offers, plus the per-type length/label rules.
  const postKind: PostKind = title.trim() ? 'article' : 'note';

  // Drop a chosen label when the organizer removes it from the set, or when it is scoped to the
  // OTHER post type (e.g. an article-only label after the title is cleared back to a note).
  useEffect(() => {
    if (!label) return;
    const def = labels.find(l => l.id === label);
    if (!def || !scopeAppliesTo(def.appliesTo, postKind)) setLabel(undefined);
  }, [label, labels, postKind]);

  // Drop selected community tags scoped to the other post type when the type flips. Free-text
  // member tags (absent from tagScopes) are always kept.
  useEffect(() => {
    setTags(prev => {
      const next = prev.filter(t => scopeAppliesTo(tagPolicy.tagScopes[t] ?? 'all', postKind));
      return next.length === prev.length ? prev : next;
    });
  }, [postKind, tagPolicy]);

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

  /** Insert a reference embed to a saved post: a nostr:nevent the renderer turns into a card. */
  const insertSavedEmbed = (postId: string): void => {
    let uri: string;
    try { uri = `nostr:${nip19.neventEncode({id: postId})}`; }
    catch { setSavedPickerOpen(false); return; }
    setContent(prev => {
      const next = `${prev}${prev && !prev.endsWith('\n') ? '\n\n' : ''}${uri}\n`;
      scheduleSave(title, next, tags);
      return next;
    });
    setSavedPickerOpen(false);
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
      label,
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

  // Soft enforcement of the organizer's per-post-type rules (min/max length + label-required).
  const violations =
    pollMode ? [] : evaluatePost({kind: postKind, body: content, label: label ?? null}, postRules);

  const canPublish = pollMode
    ? Boolean(content.trim()) && filledPollOptions.length >= 2 && Boolean(onCreatePoll)
    : Boolean(content.trim() || title.trim()) && violations.length === 0;

  // Labels and community tags the organizer offers for the CURRENT post type (the "enforced at
  // local level" part of per-type rules — the other type's chips simply aren't shown).
  const visibleLabels = labels.filter(l => scopeAppliesTo(l.appliesTo, postKind));
  const visibleCommunityTags = tagPolicy.communityTags.filter(t =>
    scopeAppliesTo(tagPolicy.tagScopes[t] ?? 'all', postKind),
  );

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
          <Text style={s.headerTitle}>New post</Text>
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

        {/* Posting context — who & where */}
        <View style={s.context}>
          <GradientAvatar gradient={myGradient} seed="me" size={30} />
          <Text style={s.contextText}>
            Posting to <Text style={s.contextStrong}>the community</Text> · anonymously
          </Text>
        </View>

        <ScrollView style={s.body} keyboardShouldPersistTaps="handled">
          <View style={s.editorCard}>
          {/* Optional title */}
          <TextInput
            style={s.titleInput}
            placeholder="Add a title…  optional"
            placeholderTextColor={colors.textMuted}
            value={title}
            onChangeText={handleTitleChange}
            returnKeyType="next"
          />

          {/* Post-type labels (organizer-defined, scoped to the current post type) */}
          {visibleLabels.length > 0 && (
            <View style={s.labelSection}>
              <Text style={s.labelHint}>
                Label{postRules[postKind].labelRequired ? ' (required)' : ' (optional)'}
              </Text>
              <View style={s.labelRow}>
                {visibleLabels.map(l => {
                  const meta = labelMetaFor(l.id, labels);
                  const active = label === l.id;
                  return (
                    <Pressable
                      key={l.id}
                      onPress={() => setLabel(active ? undefined : l.id)}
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
            </View>
          )}

          {/* Per-post-type rule hints (length / required label) — only once the user starts. */}
          {(content.trim() || title.trim()) && violations.length > 0 ? (
            <View style={s.ruleHints}>
              {violations.map(v => (
                <Text key={v} style={s.labelInsightHint}>
                  {violationMessage(v, postKind, postRules)}
                </Text>
              ))}
            </View>
          ) : null}

          {/* Insert toolbar: link, poll, and a published-preview toggle */}
          <View style={s.insertRow}>
            <Pressable style={s.linkInsertBtn} onPress={openLinkDialog}>
              <View style={{flexDirection: 'row', alignItems: 'center', gap: 7}}>
                <Icon name="🔗" size={15} />
                <Text style={s.linkInsertText}>Link</Text>
              </View>
            </Pressable>
            {onUploadImage && (
              <Pressable style={[s.linkInsertBtn, uploading && s.linkInsertBtnActive]} onPress={pickAndUploadImage} disabled={uploading}>
                {uploading ? (
                  <Text style={[s.linkInsertText, s.linkInsertActive]}>↑ Uploading…</Text>
                ) : (
                  <View style={{flexDirection: 'row', alignItems: 'center', gap: 7}}>
                    <Icon name="🖼️" size={15} />
                    <Text style={s.linkInsertText}>Image</Text>
                  </View>
                )}
              </Pressable>
            )}
            {onCreatePoll && (
              <Pressable style={[s.linkInsertBtn, pollMode && s.linkInsertBtnActive]} onPress={() => { setPollMode(p => !p); setShowPreview(false); }}>
                <View style={{flexDirection: 'row', alignItems: 'center', gap: 7}}>
                  <Icon name="📊" size={15} />
                  <Text style={[s.linkInsertText, pollMode && s.linkInsertActive]}>Poll</Text>
                </View>
              </Pressable>
            )}
            <Pressable style={s.linkInsertBtn} onPress={() => setSavedPickerOpen(true)}>
              <View style={{flexDirection: 'row', alignItems: 'center', gap: 7}}>
                <Icon name="🔖" size={15} />
                <Text style={s.linkInsertText}>Saved</Text>
              </View>
            </Pressable>
            <Pressable style={[s.linkInsertBtn, cwMode && s.linkInsertBtnActive]} onPress={() => setCwMode(p => !p)}>
              <View style={{flexDirection: 'row', alignItems: 'center', gap: 7}}>
                <Icon name="⚠️" size={15} />
                <Text style={[s.linkInsertText, cwMode && s.linkInsertActive]}>CW</Text>
              </View>
            </Pressable>
            <View style={{flex: 1}} />
            {!pollMode && (
              <Pressable style={[s.linkInsertBtn, showPreview && s.linkInsertBtnActive]} onPress={() => setShowPreview(p => !p)}>
                <View style={{flexDirection: 'row', alignItems: 'center', gap: 7}}>
                  <Icon name={showPreview ? '✏️' : '👁️'} size={15} />
                  <Text style={[s.linkInsertText, {color: colors.accent}]}>{showPreview ? 'Edit' : 'Preview'}</Text>
                </View>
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
                      <Text style={s.pollOptRemove}>✕</Text>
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
            placeholder={pollMode ? 'Ask a question…' : 'Share something with the community…  Paste a link or a post URL to embed it.\n\nSelect any text to format it.'}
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
            <Text style={s.tagEyebrow}>Tags</Text>
            {tagPolicy.maxTags > 0 && (
              <Text style={s.tagLimitHint}>
                {`${tags.length}/${tagPolicy.maxTags} tags${atTagLimit ? ' — limit reached' : ''}`}
              </Text>
            )}
            {/* Community-vetted tag chips (tap to toggle, scoped to the current post type) */}
            {visibleCommunityTags.length > 0 && (
              <View style={s.tagRow}>
                {visibleCommunityTags.map(tag => {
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
                        {active ? '✓ ' : ''}{tag}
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
                  <Pressable key={tag} style={s.memberTagChip} onPress={() => removeTag(tag)}>
                    <Text style={s.memberTagChipText}>{tag}</Text>
                    <Text style={s.memberTagChipRemove}>✕</Text>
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

        {/* Saved picker — tap a saved post to embed it as a reference */}
        <Modal
          visible={savedPickerOpen}
          transparent
          animationType="fade"
          onRequestClose={() => setSavedPickerOpen(false)}>
          <Pressable style={s.savedBack} onPress={() => setSavedPickerOpen(false)}>
            <Pressable style={s.savedSheet} onPress={() => {}}>
              <View style={s.savedHead}>
                <Text style={s.savedHeadTitle}>SAVED · TAP TO EMBED</Text>
                <Text style={s.savedHeadNum}>{savedPosts.length ? `${savedPosts.length} saved` : ''}</Text>
              </View>
              <ScrollView style={s.savedList}>
                {savedPosts.length === 0 ? (
                  <Text style={s.savedEmpty}>No saved posts yet.{'\n'}Save any post or comment from its ⋯ menu to embed it later.</Text>
                ) : (
                  savedPosts.map(sp => (
                    <View key={sp.id} style={s.savedRow}>
                      <Pressable style={s.savedRowMain} onPress={() => insertSavedEmbed(sp.id)}>
                        <Text style={s.savedKind}>Referenced post <Text style={s.savedWhere}>· in the community</Text></Text>
                        <Text style={s.savedTitle} numberOfLines={1}>{sp.title}</Text>
                        <Text style={s.savedSnip} numberOfLines={1}>{sp.snippet}</Text>
                      </Pressable>
                      {onRemoveSaved && (
                        <Pressable
                          style={s.savedRemove}
                          hitSlop={8}
                          onPress={() => onRemoveSaved(sp.id)}
                          accessibilityLabel="remove-saved">
                          <Text style={s.savedRemoveText}>✕</Text>
                        </Pressable>
                      )}
                    </View>
                  ))
                )}
              </ScrollView>
              <Pressable style={s.savedDone} onPress={() => setSavedPickerOpen(false)}>
                <Text style={s.savedDoneText}>Done</Text>
              </Pressable>
            </Pressable>
          </Pressable>
        </Modal>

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
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  headerCancel: {fontSize: 16, fontWeight: '400', color: colors.textSecondary},
  headerTitle: {fontSize: 16, fontWeight: '600', color: colors.textPrimary},
  headerActions: {flexDirection: 'row', alignItems: 'center', gap: 6},
  headerSave: {fontSize: 13, fontWeight: '400', color: colors.textMuted},
  headerPublish: {fontSize: 14, fontWeight: '600', color: colors.onAccent},
  headerPublishDisabled: {opacity: 0.35},
  publishBtn: {
    backgroundColor: colors.accent,
    borderRadius: radius.pill,
    paddingHorizontal: 17,
    paddingVertical: 9,
  },
  publishBtnDisabled: {opacity: 0.4},
  labelSection: {marginBottom: space.sm},
  labelHint: {fontSize: typeScale.caption, fontWeight: '400', color: colors.textMuted, marginBottom: space.xs, letterSpacing: 0.3},
  labelRow: {flexDirection: 'row', flexWrap: 'wrap', gap: space.xs},
  labelChip: {
    borderWidth: 1,
    borderRadius: radius.pill,
    paddingHorizontal: space.md,
    paddingVertical: 5,
  },
  labelChipText: {fontSize: typeScale.micro + 1, fontWeight: '700', letterSpacing: 0.5},
  labelInsightHint: {fontSize: typeScale.micro + 1, fontWeight: '400', color: colors.textMuted, marginTop: space.xs, fontStyle: 'italic'},
  ruleHints: {marginTop: space.xs, marginBottom: space.sm, gap: 2},
  // Posting context row (design .np-context)
  context: {flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 20, paddingTop: 12},
  contextText: {fontSize: 14, fontWeight: '400', color: colors.textMuted, flexShrink: 1},
  contextStrong: {color: colors.textSecondary, fontWeight: '600'},
  body: {flex: 1},
  editorCard: {
    paddingHorizontal: 20,
    paddingTop: space.xs,
    paddingBottom: space.md,
  },
  titleInput: {
    fontSize: 24,
    fontWeight: '700',
    lineHeight: 30,
    color: colors.textPrimary,
    paddingTop: 14,
    paddingBottom: 12,
  },
  bodyInput: {
    minHeight: 200,
    fontSize: typeScale.body,
    fontWeight: '400',
    color: colors.textPrimary,
    lineHeight: 27,
    paddingVertical: 16,
  },
  insertRow: {
    flexDirection: 'row', alignItems: 'center', gap: 2, marginTop: space.sm,
    paddingBottom: 12, borderBottomWidth: 1, borderBottomColor: colors.border,
  },
  linkInsertBtn: {flexDirection: 'row', alignItems: 'center', gap: 7, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 10},
  linkInsertBtnActive: {backgroundColor: colors.accentSoft},
  linkInsertText: {color: colors.textSecondary, fontSize: 14, fontWeight: '500'},
  linkInsertActive: {color: colors.textPrimary},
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
    fontWeight: '400',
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
  pollHeading: {fontSize: typeScale.caption, color: colors.textSecondary, fontWeight: '600'},
  pollOptRow: {flexDirection: 'row', alignItems: 'center', gap: space.sm},
  pollOptInput: {
    flex: 1,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.sm,
    backgroundColor: colors.surface,
    color: colors.textPrimary,
    fontSize: typeScale.body,
    fontWeight: '400',
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
  },
  pollOptRemove: {color: colors.textMuted, fontSize: typeScale.body, fontWeight: '400'},
  pollAdd: {color: colors.accent, fontSize: typeScale.caption, fontWeight: '600'},
  pollMultiRow: {flexDirection: 'row', alignItems: 'center', gap: space.sm, marginTop: space.xs},
  pollMultiBox: {color: colors.accent, fontSize: typeScale.body, fontWeight: '400'},
  pollMultiLabel: {color: colors.textSecondary, fontSize: typeScale.label, fontWeight: '400'},
  preview: {
    minHeight: 200,
    borderWidth: 1,
    borderColor: colors.borderLight,
    borderRadius: radius.sm,
    backgroundColor: colors.surfaceAlt,
    padding: space.md,
    marginTop: space.xs,
  },
  previewText: {fontSize: typeScale.body, fontWeight: '400', color: colors.textPrimary, lineHeight: 24},
  previewEmpty: {fontSize: typeScale.body, fontWeight: '400', color: colors.textMuted, fontStyle: 'italic'},
  linkDialogOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.55)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: space.lg,
  },
  linkDialog: {
    width: '100%',
    maxWidth: 360,
    backgroundColor: colors.surface,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: colors.border,
    padding: space.lg,
    gap: space.sm,
  },
  linkDialogTitle: {fontSize: typeScale.body, fontWeight: '600', color: colors.textPrimary},
  linkDialogInput: {
    borderWidth: 1,
    borderColor: colors.borderLight,
    borderRadius: radius.sm,
    backgroundColor: colors.surfaceAlt,
    color: colors.textPrimary,
    fontSize: typeScale.body,
    fontWeight: '400',
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
  },
  linkDialogActions: {flexDirection: 'row', gap: space.sm, marginTop: space.sm},
  linkDialogBtn: {flex: 1, borderRadius: radius.pill, paddingVertical: 10, alignItems: 'center', justifyContent: 'center'},
  linkDialogCancel: {backgroundColor: colors.surfaceAlt, borderWidth: 1, borderColor: colors.border},
  linkDialogCancelText: {color: colors.textPrimary, fontSize: typeScale.caption, fontWeight: '600'},
  linkDialogInsert: {backgroundColor: colors.accent},
  linkDialogInsertDisabled: {opacity: 0.5},
  linkDialogInsertText: {color: colors.onAccent, fontSize: typeScale.caption, fontWeight: '600'},
  tagSection: {marginTop: space.lg, paddingBottom: space.xxl},
  tagEyebrow: {fontSize: 11, fontWeight: '700', letterSpacing: 0.99, textTransform: 'uppercase', color: colors.textSecondary, marginBottom: 10},
  tagLimitHint: {fontSize: typeScale.caption, fontWeight: '400', color: colors.textMuted, marginBottom: space.sm},
  tagInputRow: {flexDirection: 'row', alignItems: 'center', gap: space.sm},
  tagInput: {
    flex: 1,
    borderWidth: 1,
    borderColor: colors.borderLight,
    borderRadius: radius.sm,
    backgroundColor: colors.surfaceAlt,
    color: colors.textPrimary,
    fontSize: typeScale.body,
    fontWeight: '400',
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
  },
  tagAddBtn: {
    backgroundColor: colors.surface,
    borderRadius: radius.sm,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
  },
  tagAddBtnText: {fontSize: typeScale.heading, fontWeight: '400', color: colors.textSecondary},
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
  tagChipRemovable: {flexDirection: 'row', alignItems: 'center', gap: 3},
  tagChipText: {fontSize: typeScale.caption, fontWeight: '400', color: colors.link},
  tagChipRemove: {fontSize: typeScale.caption, fontWeight: '400', color: colors.link},
  memberTagChip: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderLight,
    borderRadius: 999,
    paddingTop: 5,
    paddingBottom: 5,
    paddingLeft: 11,
    paddingRight: 6,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
  },
  memberTagChipText: {fontSize: 14, fontWeight: '500', color: colors.textPrimary},
  memberTagChipRemove: {fontSize: 12, color: colors.textMuted},

  // ── Saved picker (embed a saved post) ──
  savedBack: {flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'flex-end'},
  savedSheet: {paddingHorizontal: 10, paddingBottom: 12},
  savedHead: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: 18, paddingTop: 14, paddingBottom: 10,
    backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border,
    borderTopLeftRadius: 16, borderTopRightRadius: 16,
  },
  savedHeadTitle: {fontSize: 11, fontWeight: '700', letterSpacing: 0.88, color: colors.textMuted},
  savedHeadNum: {fontSize: 11, fontWeight: '700', color: colors.textMuted},
  savedList: {
    maxHeight: 320, backgroundColor: colors.surface,
    borderLeftWidth: 1, borderRightWidth: 1, borderColor: colors.border,
    borderBottomLeftRadius: 16, borderBottomRightRadius: 16, overflow: 'hidden',
  },
  savedRow: {flexDirection: 'row', alignItems: 'stretch', borderTopWidth: 1, borderTopColor: colors.border},
  savedRowMain: {flex: 1, minWidth: 0, paddingLeft: 18, paddingRight: 8, paddingVertical: 13},
  savedRemove: {width: 48, alignItems: 'center', justifyContent: 'center', borderLeftWidth: 1, borderLeftColor: colors.border},
  savedRemoveText: {fontSize: 14, color: colors.textMuted},
  savedKind: {fontSize: 10, fontWeight: '700', letterSpacing: 0.6, color: colors.accent, textTransform: 'uppercase'},
  savedWhere: {color: colors.textMuted, fontWeight: '600', letterSpacing: 0},
  savedTitle: {fontSize: 14.5, fontWeight: '600', color: colors.textPrimary, marginTop: 4},
  savedSnip: {fontSize: 12.5, fontWeight: '400', color: colors.textSecondary, marginTop: 2, lineHeight: 18},
  savedEmpty: {paddingVertical: 26, paddingHorizontal: 20, fontSize: 13.5, fontWeight: '400', lineHeight: 20, color: colors.textMuted, textAlign: 'center'},
  savedDone: {
    marginTop: 8, borderRadius: 16,
    backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border,
    paddingVertical: 15, alignItems: 'center',
  },
  savedDoneText: {fontSize: 16, fontWeight: '600', color: colors.accent},
});
