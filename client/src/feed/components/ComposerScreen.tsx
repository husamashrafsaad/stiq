/**
 * ComposerScreen — full-screen "New Post" modal (picture 3).
 *
 * An optional Title field makes the post a NIP-23 article (kind 30023).
 * Without a title it publishes as a plain kind-1 note.
 * Draft autosave: the body + title are autosaved to DraftStore on every change;
 * resuming a draft pre-fills the form and deletes the draft on publish.
 */
import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  Alert,
  Dimensions,
  Modal,
  Pressable,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import {nip19} from 'nostr-tools';
import {colors, radius, space, type as typeScale} from '../../ui/theme';
import {paragraphAlign} from '../../ui/textDirection';
import {GradientAvatar} from '../../ui/GradientAvatar';
import type {GradientSpec} from '../../media/gradient';
import type {DraftStoreApi, Draft} from '../drafts';
import {newDraftId} from '../drafts';
import {normalizeTag} from '../tags';
import {labelMetaFor, normalizeLabels, DEFAULT_LABELS, type PostLabel, type LabelConfig} from '../labels';
import {
  evaluatePost,
  violationMessage,
  scopeAppliesTo,
  DEFAULT_POST_RULES,
  type PostRules,
  type PostKind,
} from '../postRules';
import {normalizeTagPolicy, type TagPolicy} from '../tagPolicy';
import {RichEditor, type RichEditorHandle} from './RichEditor';
import {VoiceComposer} from './VoiceComposer';
import {PictureComposer} from './PictureComposer';
import {encodeInlineVoice} from '../voice';
import {DEFAULT_PICTURE_RULES, type PictureRules} from '../pictureRules';
import {extractInlinePictures} from '../picture';
import {bodyForMeasure} from '../inlineMedia';
import {Icon} from '../../ui/icons';

export interface ComposerScreenProps {
  visible: boolean;
  onClose: () => void;
  onSubmit: (content: string, tags: string[], title?: string, label?: PostLabel, contentWarning?: string) => void;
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
  /** No.5: when set, the composer is promoting a channel post to the feed — shows this banner. */
  promoteNote?: string;
  /** No.9: when set, shows a 🎙️ button that records an inline voice clip embedded into the body. */
  allowVoice?: boolean;
  /** Organizer picture limits — gates the "Add picture" option + enforces size/allowance in the UI. */
  pictureRules?: PictureRules;
  /** Picture token bytes the member has already spent this period (for the allowance gate). */
  pictureSpentBytes?: number;
  /** Open the drafts list from inside the editor so a saved draft can be resumed (No.5). */
  onOpenDrafts?: () => void;
}

const AUTOSAVE_DEBOUNCE_MS = 800;

export function ComposerScreen({
  visible,
  onClose,
  onSubmit,
  draftStore,
  initialDraft,
  tagPolicy: tagPolicyProp,
  labels: labelsProp,
  postRules = DEFAULT_POST_RULES,
  myGradient,
  savedPosts = [],
  onRemoveSaved,
  promoteNote,
  allowVoice,
  pictureRules = DEFAULT_PICTURE_RULES,
  pictureSpentBytes = 0,
  onOpenDrafts,
}: ComposerScreenProps): React.JSX.Element {
  const [savedPickerOpen, setSavedPickerOpen] = useState(false);
  const [title, setTitle] = useState(initialDraft?.title ?? '');
  const [content, setContent] = useState(initialDraft?.content ?? '');
  const [tagDraft, setTagDraft] = useState('');
  const [tags, setTags] = useState<string[]>(initialDraft?.tags ?? []);
  const [label, setLabel] = useState<PostLabel | undefined>(initialDraft?.label);
  const [linkDialogOpen, setLinkDialogOpen] = useState(false);
  const [linkTitle, setLinkTitle] = useState('');
  const [linkUrl, setLinkUrl] = useState('');
  const [voiceOpen, setVoiceOpen] = useState(false);
  const [pictureOpen, setPictureOpen] = useState(false);
  // The RichEditor manages its own selection/toolbar; the host drives it imperatively (link/embeds/voice).
  const edRef = useRef<RichEditorHandle>(null);
  // Progressive disclosure (No.3): a titleless post follows tweet-like rules; tapping "Add a title"
  // promotes the inline box into the article editor (title + label) without it becoming a full page.
  const [titleShown, setTitleShown] = useState(Boolean(initialDraft?.title));
  // Content warning (NIP-36): when enabled, adds a content-warning tag and the reason text.
  const [cwMode, setCwMode] = useState(false);
  const [cwText, setCwText] = useState('');
  const draftId = useRef(initialDraft?.id ?? newDraftId());
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Normalize the organizer config once, at the boundary. A tagPolicy/labels set persisted by an
  // older app version can lack fields added later (tagScopes, label appliesTo); reading them raw
  // crashed render with "Cannot convert undefined value to object". Normalizing here makes every
  // downstream use below safe regardless of the stored shape (defense-in-depth — the community
  // store also repairs on read). Undefined props fall back to the built-in defaults.
  const tagPolicy = useMemo(() => normalizeTagPolicy(tagPolicyProp), [tagPolicyProp]);
  const labels = useMemo(() => normalizeLabels(labelsProp) ?? DEFAULT_LABELS, [labelsProp]);

  // Reset form when visibility flips on (new post, not resumed draft)
  useEffect(() => {
    if (visible && !initialDraft) {
      setTitle('');
      setContent('');
      setTags([]);
      setTagDraft('');
      setLabel(undefined);
      setCwMode(false);
      setCwText('');
      draftId.current = newDraftId();
    }
    if (visible && initialDraft) {
      setTitle(initialDraft.title);
      setContent(initialDraft.content);
      setTags(initialDraft.tags);
      setLabel(initialDraft.label);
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
    (t: string, c: string, tgs: string[], lbl: PostLabel | undefined) => {
      if (!draftStore) return;
      if (saveTimer.current) clearTimeout(saveTimer.current);
      saveTimer.current = setTimeout(() => {
        void draftStore.save({
          id: draftId.current,
          title: t,
          content: c,
          tags: tgs,
          label: lbl,
          savedAt: Date.now(),
        });
      }, AUTOSAVE_DEBOUNCE_MS);
    },
    [draftStore],
  );

  const handleTitleChange = (t: string): void => {
    setTitle(t);
    scheduleSave(t, content, tags, label);
  };
  const handleContentChange = (c: string): void => {
    setContent(c);
    scheduleSave(title, c, tags, label);
  };
  /** Choose/clear a label — persisted into the draft like every other composer field. */
  const handleLabelChange = (l: PostLabel | undefined): void => {
    setLabel(l);
    scheduleSave(title, content, tags, l);
  };

  // Organizer-configured cap on tags per post (0 = unlimited). The relay also enforces this.
  const atTagLimit = tagPolicy.maxTags > 0 && tags.length >= tagPolicy.maxTags;

  const addTag = (): void => {
    const normalized = normalizeTag(tagDraft);
    if (normalized && !tags.includes(normalized) && !atTagLimit) {
      const next = [...tags, normalized];
      setTags(next);
      scheduleSave(title, content, next, label);
    }
    setTagDraft('');
  };

  const removeTag = (tag: string): void => {
    const next = tags.filter(t => t !== tag);
    setTags(next);
    scheduleSave(title, content, next, label);
  };

  /** Open the link dialog (collects title + URL); insertion is driven through the editor ref. */
  const openLinkDialog = (): void => {
    setLinkTitle('');
    setLinkUrl('');
    setLinkDialogOpen(true);
  };

  const insertLink = (): void => {
    let url = linkUrl.trim();
    if (!url) return;
    if (!/^https?:\/\//i.test(url)) url = `https://${url}`;
    const linkLabel = linkTitle.trim() || url;
    edRef.current?.insertLink(linkLabel, url);
    setLinkDialogOpen(false);
    setLinkTitle('');
    setLinkUrl('');
  };

  /** Insert a reference embed to a saved post: a nostr:nevent the editor renders as an atomic chip. */
  const insertSavedEmbed = (postId: string): void => {
    let uri: string;
    try { uri = `nostr:${nip19.neventEncode({id: postId})}`; }
    catch { setSavedPickerOpen(false); return; }
    edRef.current?.insertToken(uri);
    setSavedPickerOpen(false);
  };

  const handlePublish = (): void => {
    if (!content.trim() && !title.trim()) return;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    // Flush the editor first so the final keystrokes (still inside the 120ms change debounce) make it
    // into the published body; then delete the draft and submit against the freshest markdown.
    //
    // The flush round-trips to the RichEditor WebView, which can (a) call back with an EMPTY body
    // if the bridge is mid-race, or (b) never call back at all. Either would silently drop the post
    // — no submit, no optimistic item, no loader. So: fall back to the last debounced editor state
    // (`content`, already known non-empty by the guard above) when the flush is empty, and arm a
    // timeout that publishes that same state if the callback never fires. A `settled` latch makes
    // whichever path wins the only one that submits.
    let settled = false;
    let flushTimer: ReturnType<typeof setTimeout> | undefined;
    const finish = (body: string): void => {
      if (settled) return;
      settled = true;
      if (flushTimer) clearTimeout(flushTimer);
      const finalBody = body.trim() ? body : content;
      if (!finalBody.trim() && !title.trim()) return;
      void draftStore?.delete(draftId.current);
      onSubmit(
        finalBody,
        tags,
        title.trim() || undefined,
        label,
        cwMode && cwText.trim() ? cwText.trim() : undefined,
      );
      onClose();
    };
    if (edRef.current) {
      edRef.current.requestMarkdown(finish);
      flushTimer = setTimeout(() => finish(content), 500);
    } else {
      finish(content);
    }
  };

  const saveDraftNow = (): void => {
    if (saveTimer.current) clearTimeout(saveTimer.current);
    void draftStore?.save({
      id: draftId.current,
      title,
      content,
      tags,
      label,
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
  // postKind is declared above (drives the drop-on-type-flip effects); polls were removed.
  const violations = evaluatePost({kind: postKind, body: bodyForMeasure(content), label: label ?? null}, postRules);

  // Picture bytes already in THIS unsent body — added to the member's period spend so the allowance
  // gate accounts for pictures already dropped into the post (and self-corrects if one is deleted).
  const pendingPicBytes = useMemo(
    () => extractInlinePictures(content).reduce((n, p) => n + p.weightBytes, 0),
    [content],
  );

  const canPublish = Boolean(content.trim() || title.trim()) && violations.length === 0;

  // No.1: the composer is a FULL-PAGE editor again (a slide-up modal), not an inline panel atop the
  // feed. The Modal gates mounting (its WebView editor is created only while open) — no early return.
  // Auto-flip the short prose inputs (title, CW, tag) to their text's direction (first strong char).
  // The body uses the WYSIWYG RichEditor, which manages its own input, so it isn't flipped here.
  const titleDir = paragraphAlign(title);
  // Labels and community tags the organizer offers for the CURRENT post type (the "enforced at
  // local level" part of per-type rules — the other type's chips simply aren't shown).
  const visibleLabels = labels.filter(l => scopeAppliesTo(l.appliesTo, postKind));
  const visibleCommunityTags = tagPolicy.communityTags.filter(t =>
    scopeAppliesTo(tagPolicy.tagScopes[t] ?? 'all', postKind),
  );
  return (
   <Modal visible={visible} animationType="slide" onRequestClose={handleCancel}>
    <SafeAreaView style={s.page}>
      {/* Header */}
      <View style={s.header}>
        <Pressable onPress={handleCancel} hitSlop={8}>
          <Text style={s.headerCancel}>Cancel</Text>
        </Pressable>
        <Text style={s.headerTitle}>{promoteNote ? 'Enable replies' : postKind === 'article' ? 'New article' : 'New post'}</Text>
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

      {/* Posting context — who & where + a Drafts entry (No.5) */}
      <View style={s.context}>
        <GradientAvatar gradient={myGradient} seed="me" size={26} />
        <Text style={s.contextText}>
          Posting to <Text style={s.contextStrong}>the community</Text> · anonymously
        </Text>
        <View style={{flex: 1}} />
        {onOpenDrafts && draftStore && (
          <Pressable onPress={onOpenDrafts} hitSlop={8} accessibilityLabel="view drafts">
            <Text style={s.draftsLink}>🗂 Drafts</Text>
          </Pressable>
        )}
      </View>

      {promoteNote && (
        <View style={s.promoteNote}>
          <Text style={s.promoteNoteText}>💬 {promoteNote}</Text>
        </View>
      )}

      <ScrollView style={s.body} contentContainerStyle={s.bodyContent} keyboardShouldPersistTaps="handled">
        <View style={s.editorCard}>
          {/* Title (No.3): hidden in tweet mode; an "Add a title" affordance promotes the box into
              the article editor in place. A titleless post follows the tweet-like rules. */}
          {titleShown ? (
            <View style={s.titleRow}>
              <TextInput
                style={[s.titleInput, titleDir]}
                placeholder="Title…"
                placeholderTextColor={colors.textMuted}
                value={title}
                onChangeText={handleTitleChange}
                returnKeyType="next"
                autoFocus
              />
              <Pressable
                hitSlop={8}
                onPress={() => { setTitleShown(false); if (title) handleTitleChange(''); }}
                accessibilityLabel="remove-title">
                <Text style={s.titleRemove}>✕</Text>
              </Pressable>
            </View>
          ) : (
            <Pressable style={s.addTitleBtn} onPress={() => setTitleShown(true)}>
              <Text style={s.addTitleText}>＋ Add a title — write an article</Text>
            </Pressable>
          )}

          {/* Post-type labels (organizer-defined), scoped to the current post type. The organizer
              chooses which labels apply to articles, tweet-like notes, or both. */}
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
                      onPress={() => handleLabelChange(active ? undefined : l.id)}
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

          {/* Insert toolbar: link, saved embed, voice (optional), content warning */}
          <View style={s.insertRow}>
            <Pressable style={s.linkInsertBtn} onPress={openLinkDialog}>
              <View style={{flexDirection: 'row', alignItems: 'center', gap: 7}}>
                <Icon name="🔗" size={15} />
                <Text style={s.linkInsertText}>Link</Text>
              </View>
            </Pressable>
            <Pressable style={s.linkInsertBtn} onPress={() => setSavedPickerOpen(true)}>
              <View style={{flexDirection: 'row', alignItems: 'center', gap: 7}}>
                <Icon name="🔖" size={15} />
                <Text style={s.linkInsertText}>Saved</Text>
              </View>
            </Pressable>
            {allowVoice && (
              <Pressable style={s.linkInsertBtn} onPress={() => setVoiceOpen(true)}>
                <View style={{flexDirection: 'row', alignItems: 'center', gap: 7}}>
                  <Icon name="🎙️" size={15} />
                  <Text style={s.linkInsertText}>Voice</Text>
                </View>
              </Pressable>
            )}
            {pictureRules.allow && (
              <Pressable style={s.linkInsertBtn} onPress={() => setPictureOpen(true)}>
                <View style={{flexDirection: 'row', alignItems: 'center', gap: 7}}>
                  <Text style={s.picInsertGlyph}>▦</Text>
                  <Text style={s.linkInsertText}>Picture</Text>
                </View>
              </Pressable>
            )}
            <Pressable style={[s.linkInsertBtn, cwMode && s.linkInsertBtnActive]} onPress={() => setCwMode(p => !p)}>
              <View style={{flexDirection: 'row', alignItems: 'center', gap: 7}}>
                <Icon name="⚠️" size={15} />
                <Text style={[s.linkInsertText, cwMode && s.linkInsertActive]}>CW</Text>
              </View>
            </Pressable>
            <View style={{flex: 1}} />
          </View>

          {/* Content warning reason (NIP-36) */}
          {cwMode && (
            <TextInput
              style={[s.cwInput, paragraphAlign(cwText)]}
              placeholder="Content warning reason (optional)…"
              placeholderTextColor={colors.textMuted}
              value={cwText}
              onChangeText={setCwText}
              returnKeyType="done"
            />
          )}

          {/* Body — WYSIWYG editor with its own formatting toolbar; serializes to Markdown into `content`. */}
          <RichEditor
            ref={edRef}
            value={content}
            onChange={handleContentChange}
            placeholder={titleShown ? 'Write your article…' : 'Share an idea…'}
            minHeight={titleShown ? 200 : 110}
            maxHeight={Math.round(Dimensions.get('window').height * 0.45)}
            onRequestLink={openLinkDialog}
          />
          </View>

          {/* Tags */}
          <View style={s.tagSection}>
            <Text style={s.tagEyebrow}>Tags</Text>
            {tagPolicy.maxTags > 0 && (
              <Text style={s.tagLimitHint}>
                {`${tags.length}/${tagPolicy.maxTags} tags${atTagLimit ? ' — limit reached' : ''}`}
              </Text>
            )}
            {/* No.1: the organizer's standard tags ARE the picker — tap to add, no type-box.
                Scoped to the current post type (article/tweet/all). */}
            {visibleCommunityTags.length > 0 ? (
              <Text style={s.tagPickHint}>Tap to add a tag</Text>
            ) : !tagPolicy.allowMemberTags ? (
              <Text style={s.tagPickHint}>No tags available — your organizer hasn't set any yet.</Text>
            ) : null}
            {/* Community-vetted tag chips (tap to toggle), scoped to the current post type */}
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
                          scheduleSave(title, content, next, label);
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
            {/* Free-text custom tag — secondary affordance, only when the organizer allows member tags */}
            {tagPolicy.allowMemberTags && (
              <View style={s.tagInputRow}>
                <TextInput
                  style={[s.tagInput, paragraphAlign(tagDraft)]}
                  placeholder="Add a custom tag…"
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

        {/* No.9: inline voice recorder — the sent clip embeds as an atomic chip in the body. */}
        {allowVoice && (
          <VoiceComposer
            visible={voiceOpen}
            onClose={() => setVoiceOpen(false)}
            onSend={voice => {
              edRef.current?.insertToken(encodeInlineVoice(voice));
              setVoiceOpen(false);
            }}
          />
        )}

        {/* Add-a-picture flow — the framed picture embeds as an inline chip in the body. */}
        {pictureRules.allow && (
          <PictureComposer
            visible={pictureOpen}
            onClose={() => setPictureOpen(false)}
            rules={pictureRules}
            spentBytes={pictureSpentBytes + pendingPicBytes}
            onAdd={token => edRef.current?.insertToken(token)}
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
                style={[s.linkDialogInput, paragraphAlign(linkTitle)]}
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
    </SafeAreaView>
   </Modal>
  );
}

const s = StyleSheet.create({
  // Full-page editor (No.1): a slide-up modal surface that fills the screen.
  page: {
    flex: 1,
    backgroundColor: colors.bg,
  },
  draftsLink: {fontSize: 13, fontWeight: '600', color: colors.accent},
  titleRow: {flexDirection: 'row', alignItems: 'center', gap: 8},
  titleRemove: {fontSize: 16, color: colors.textMuted, paddingHorizontal: 4},
  addTitleBtn: {alignSelf: 'flex-start', paddingTop: 12, paddingBottom: 6},
  addTitleText: {fontSize: 14, fontWeight: '600', color: colors.accent},
  promoteNote: {
    marginHorizontal: 20,
    marginTop: 10,
    paddingVertical: 9,
    paddingHorizontal: 12,
    borderRadius: radius.sm,
    backgroundColor: colors.accentSoft,
    borderWidth: 1,
    borderColor: colors.accent,
  },
  promoteNoteText: {fontSize: 13, color: colors.textSecondary, lineHeight: 18},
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
  bodyContent: {paddingBottom: space.xxl},
  editorCard: {
    paddingHorizontal: 20,
    paddingTop: space.xs,
    paddingBottom: space.md,
  },
  titleInput: {
    flex: 1,
    fontSize: 24,
    fontWeight: '700',
    lineHeight: 30,
    color: colors.textPrimary,
    paddingTop: 14,
    paddingBottom: 12,
  },
  insertRow: {
    flexDirection: 'row', alignItems: 'center', gap: 2, marginTop: space.sm,
    paddingBottom: 12, borderBottomWidth: 1, borderBottomColor: colors.border,
  },
  linkInsertBtn: {flexDirection: 'row', alignItems: 'center', gap: 7, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 10},
  linkInsertBtnActive: {backgroundColor: colors.accentSoft},
  linkInsertText: {color: colors.textSecondary, fontSize: 14, fontWeight: '500'},
  picInsertGlyph: {color: colors.textSecondary, fontSize: 15},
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
  tagPickHint: {fontSize: typeScale.caption, fontWeight: '400', color: colors.textMuted, marginBottom: space.xs},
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
