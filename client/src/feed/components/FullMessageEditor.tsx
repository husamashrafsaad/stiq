/**
 * FullMessageEditor — the full-screen WYSIWYG message editor opened by the composer's `+` → "Expand
 * to editor" action. It is the SAME rich surface across every messaging surface (channels, group
 * chat, DMs, and comments): a RichEditor → Markdown body with inline Link, Voice, and saved-post
 * embeds, but no title/tags/labels. Edits sync back to the parent's inline draft (`onChangeDraft`)
 * so closing without sending keeps the text in the small composer; Send publishes it.
 *
 * Lives in `feed/` (its only dependencies are the feed RichEditor/VoiceComposer and the app theme),
 * so channels, DMs, and comments can all import it. `channels/components/ChannelEditorModal` is a
 * thin backward-compatible re-export of this component.
 */
import React, {useMemo, useRef, useState} from 'react';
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
import {colors, space, radius} from '../../ui/theme';
import {Icon} from '../../ui/icons';
import {RichEditor, type RichEditorHandle} from './RichEditor';
import {VoiceComposer} from './VoiceComposer';
import {encodeInlineVoice} from '../voice';
import {PictureComposer} from './PictureComposer';
import {extractInlinePictures} from '../picture';
import {MediaRefs} from '../mediaRefs';
import {DEFAULT_PICTURE_RULES, type PictureRules} from '../pictureRules';
import {savedEmbedUri} from '../../channels/savedEmbeds';

/**
 * A saved post/comment or SPACE (channel/private group) the author can embed into a message. A post
 * renders as a REFERENCED card; a space renders as a CHANNEL-CARD row (label + name, no snippet).
 */
export interface FullMessageEditorEmbed {
  id: string;
  pubkey: string;
  label: string;
  title: string;
  snippet: string;
  /**
   * Precomputed insertion token — set by the row builder for a SPACE embed (the `stiq:space:…`
   * token from {@link savedEmbedUri}), since only the caller has the full `SavedEmbed` (kind/name/
   * gradient) needed to encode it. Omitted for a plain post embed, where `insertEmbed` falls back to
   * `savedEmbedUri(item)` (equivalent to the previous `nostr:nevent…` behaviour).
   */
  uri?: string;
  /** Private CONTENT (a post carried out of a private space) — insert asks to confirm first. */
  private?: boolean;
}

export function FullMessageEditor({
  visible,
  onClose,
  title,
  value,
  editing,
  allowVoice,
  pictureRules,
  picturesSpentBytes,
  onChangeDraft,
  onSubmit,
  savedEmbeds,
  onRemoveEmbed,
}: {
  visible: boolean;
  onClose: () => void;
  /** Header label (e.g. the channel name, "Comment", or "Edit message"). */
  title: string;
  /** The current draft markdown (owned by the parent, kept in sync via onChangeDraft). */
  value: string;
  /** Editing an existing message (changes the send button to "Save"). */
  editing?: boolean;
  allowVoice?: boolean;
  /** Organizer picture limits — gates the "Picture" insert + enforces size/allowance in the UI. */
  pictureRules?: PictureRules;
  /** Picture token bytes the member has already spent this period (for the allowance gate). */
  picturesSpentBytes?: number;
  /** Fires on every edit with the serialized markdown — the parent persists it as the draft. */
  onChangeDraft: (md: string) => void;
  /** Publish/send the message with the given text, then close. */
  onSubmit: (text: string) => void;
  /** Saved posts available to embed (omit to hide the 🔖 button). */
  savedEmbeds?: FullMessageEditorEmbed[];
  onRemoveEmbed?: (id: string) => void;
}): React.JSX.Element {
  const edRef = useRef<RichEditorHandle>(null);
  // Inline media (picture/voice) base64 must NOT cross the RichEditor WebView bridge — it silently
  // drops large payloads (see INLINE_MEDIA_POST_FAILURE.md §0). The editor holds only compact
  // PLACEHOLDER tokens; the parent draft (`value`) keeps the real base64. Ingest full→placeholder on
  // the way in, reassemble placeholder→full on change/submit. The map lives for the component's
  // lifetime (idempotent per token), so a full-token draft handed in is always resolvable.
  const mediaRefs = useRef(new MediaRefs());
  const editorValue = useMemo(() => mediaRefs.current.ingest(value), [value]);
  const [voiceOpen, setVoiceOpen] = useState(false);
  const [pictureOpen, setPictureOpen] = useState(false);
  const [savedOpen, setSavedOpen] = useState(false);
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkTitle, setLinkTitle] = useState('');
  const [linkUrl, setLinkUrl] = useState('');

  const openLink = (): void => { setLinkTitle(''); setLinkUrl(''); setLinkOpen(true); };
  const insertLink = (): void => {
    let url = linkUrl.trim();
    if (!url) return;
    // A bare `stiq:` deep link (stiq://join…, stiq://channel/…) must pass through untouched — only a
    // schemeless host/path (no recognized prefix) gets https:// prepended. Matches ComposerScreen's
    // insertLink so "Add a link" behaves identically everywhere it appears.
    if (!/^(https?:\/\/|stiq:)/i.test(url)) url = `https://${url}`;
    edRef.current?.insertLink(linkTitle.trim() || url, url);
    setLinkOpen(false);
  };
  const insertEmbed = (item: FullMessageEditorEmbed): void => {
    // A SPACE row carries its precomputed `stiq:space:…` token (the row builder is the only one with
    // the full SavedEmbed — kind/name/gradient — needed to encode it); a plain post falls back to the
    // existing savedEmbedUri(nevent) path.
    const uri = item.uri ?? savedEmbedUri(item);
    setSavedOpen(false);
    // A private-sourced post carries its content wherever it's inserted — confirm first.
    if (item.private) {
      Alert.alert(
        'Embed from a private space?',
        'This post is from a private space. Its content travels inside the embed — anyone who can see where you post it will be able to read it.',
        [
          {text: 'Cancel', style: 'cancel'},
          {text: 'Insert anyway', style: 'destructive', onPress: () => edRef.current?.insertToken(uri)},
        ],
      );
      return;
    }
    edRef.current?.insertToken(uri);
  };

  const canSend = value.trim().length > 0;
  const submit = (): void => {
    if (!canSend) return;
    // Flush the editor so the final keystrokes (still inside the 120ms change debounce) aren't lost,
    // then reassemble the editor's placeholder tokens back into real base64 for the published message.
    const publish = (text: string): void => {
      const full = mediaRefs.current.reassemble(text);
      if (!full.trim()) return;
      onSubmit(full);
      onClose();
    };
    if (edRef.current) edRef.current.requestMarkdown(publish);
    else publish(value);
  };

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <SafeAreaView style={s.page}>
        <View style={s.header}>
          <Pressable onPress={onClose} hitSlop={8}>
            <Text style={s.cancel}>Cancel</Text>
          </Pressable>
          <Text style={s.title} numberOfLines={1}>{title}</Text>
          <Pressable
            style={[s.sendBtn, !canSend && s.sendBtnDisabled]}
            onPress={submit}
            disabled={!canSend}
            hitSlop={8}>
            <Text style={s.sendText}>{editing ? 'Save' : 'Send'}</Text>
          </Pressable>
        </View>

        <View style={s.insertRow}>
          <Pressable style={s.insertBtn} onPress={openLink}>
            <Icon name="🔗" size={15} /><Text style={s.insertLabel}>Link</Text>
          </Pressable>
          <Pressable style={s.insertBtn} onPress={() => edRef.current?.paste()}>
            <Icon name="📋" size={15} /><Text style={s.insertLabel}>Paste</Text>
          </Pressable>
          {savedEmbeds && (
            <Pressable style={s.insertBtn} onPress={() => setSavedOpen(true)}>
              <Icon name="🔖" size={15} /><Text style={s.insertLabel}>Saved</Text>
            </Pressable>
          )}
          {allowVoice && (
            <Pressable style={s.insertBtn} onPress={() => setVoiceOpen(true)}>
              <Icon name="🎙️" size={15} /><Text style={s.insertLabel}>Voice</Text>
            </Pressable>
          )}
          {pictureRules?.allow && (
            <Pressable style={s.insertBtn} onPress={() => setPictureOpen(true)}>
              <Icon name="🖼️" size={15} /><Text style={s.insertLabel}>Picture</Text>
            </Pressable>
          )}
        </View>

        <ScrollView style={s.body} contentContainerStyle={s.bodyContent} keyboardShouldPersistTaps="handled">
          <RichEditor
            ref={edRef}
            value={editorValue}
            onChange={md => onChangeDraft(mediaRefs.current.reassemble(md))}
            placeholder="Write a message…"
            minHeight={220}
            maxHeight={Math.round(Dimensions.get('window').height * 0.5)}
            onRequestLink={openLink}
          />
        </ScrollView>

        {allowVoice && (
          <VoiceComposer
            visible={voiceOpen}
            onClose={() => setVoiceOpen(false)}
            onSend={voice => {
              edRef.current?.insertToken(mediaRefs.current.toPlaceholder(encodeInlineVoice(voice)));
              setVoiceOpen(false);
            }}
          />
        )}

        {pictureRules?.allow && (
          <PictureComposer
            visible={pictureOpen}
            onClose={() => setPictureOpen(false)}
            rules={pictureRules ?? DEFAULT_PICTURE_RULES}
            // Include pictures already in the editor body so one message can't exceed the allowance.
            spentBytes={(picturesSpentBytes ?? 0) + extractInlinePictures(value).reduce((n, p) => n + p.weightBytes, 0)}
            onAdd={token => edRef.current?.insertToken(mediaRefs.current.toPlaceholder(token))}
          />
        )}

        {/* Saved · tap to embed */}
        <Modal visible={savedOpen} transparent animationType="fade" onRequestClose={() => setSavedOpen(false)}>
          <Pressable style={s.savedBack} onPress={() => setSavedOpen(false)}>
            <Pressable style={s.savedSheet} onPress={() => {}}>
              <View style={s.savedHead}>
                <Text style={s.savedHeadTitle}>SAVED · TAP TO EMBED</Text>
                <Text style={s.savedHeadNum}>{savedEmbeds?.length ? `${savedEmbeds.length} saved` : ''}</Text>
              </View>
              <ScrollView style={s.savedList}>
                {!savedEmbeds || savedEmbeds.length === 0 ? (
                  <Text style={s.savedEmpty}>Nothing saved yet. Use a post's ⋯ → “Save to embed later”.</Text>
                ) : (
                  savedEmbeds.map(item => (
                    <View key={item.id} style={s.savedRow}>
                      <Pressable style={s.savedRowMain} onPress={() => insertEmbed(item)}>
                        <Text style={s.savedKind}>{item.label}</Text>
                        <Text style={s.savedTitle} numberOfLines={1}>{item.title}</Text>
                        {item.snippet ? <Text style={s.savedSnip} numberOfLines={1}>{item.snippet}</Text> : null}
                      </Pressable>
                      {onRemoveEmbed && (
                        <Pressable style={s.savedRemove} hitSlop={8} onPress={() => onRemoveEmbed(item.id)}>
                          <Text style={s.savedRemoveText}>✕</Text>
                        </Pressable>
                      )}
                    </View>
                  ))
                )}
              </ScrollView>
              <Pressable style={s.savedDone} onPress={() => setSavedOpen(false)}>
                <Text style={s.savedDoneText}>Done</Text>
              </Pressable>
            </Pressable>
          </Pressable>
        </Modal>

        {/* Insert-link dialog */}
        <Modal visible={linkOpen} transparent animationType="fade" onRequestClose={() => setLinkOpen(false)}>
          <Pressable style={s.linkOverlay} onPress={() => setLinkOpen(false)}>
            <Pressable style={s.linkDialog} onPress={() => {}}>
              <Text style={s.linkDialogTitle}>Insert link</Text>
              <TextInput
                style={s.linkInput}
                placeholder="Title (shown in the message)"
                placeholderTextColor={colors.textMuted}
                value={linkTitle}
                onChangeText={setLinkTitle}
              />
              <TextInput
                style={s.linkInput}
                placeholder="https://…  or  stiq:…"
                placeholderTextColor={colors.textMuted}
                value={linkUrl}
                onChangeText={setLinkUrl}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="url"
              />
              <View style={s.linkActions}>
                <Pressable style={[s.linkBtn, s.linkCancel]} onPress={() => setLinkOpen(false)}>
                  <Text style={s.linkCancelText}>Cancel</Text>
                </Pressable>
                <Pressable
                  style={[s.linkBtn, s.linkInsert, !linkUrl.trim() && s.linkInsertDisabled]}
                  disabled={!linkUrl.trim()}
                  onPress={insertLink}>
                  <Text style={s.linkInsertText}>Insert</Text>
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
  page: {flex: 1, backgroundColor: colors.bg},
  header: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: 12, paddingVertical: 10,
    borderBottomWidth: 1, borderBottomColor: colors.border,
  },
  cancel: {fontSize: 16, color: colors.textSecondary},
  title: {flex: 1, textAlign: 'center', fontSize: 16, fontWeight: '600', color: colors.textPrimary, marginHorizontal: 8},
  sendBtn: {backgroundColor: colors.accent, borderRadius: radius.pill, paddingHorizontal: 17, paddingVertical: 9},
  sendBtnDisabled: {opacity: 0.4},
  sendText: {color: colors.onAccent, fontSize: 14, fontWeight: '600'},
  insertRow: {
    flexDirection: 'row', alignItems: 'center', gap: 2,
    paddingHorizontal: 12, paddingVertical: 8,
    borderBottomWidth: 1, borderBottomColor: colors.border,
  },
  insertBtn: {flexDirection: 'row', alignItems: 'center', gap: 7, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 10},
  insertLabel: {color: colors.textSecondary, fontSize: 14, fontWeight: '500'},
  body: {flex: 1},
  bodyContent: {padding: 16},

  // ── saved picker ──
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
  savedTitle: {fontSize: 14.5, fontWeight: '600', color: colors.textPrimary, marginTop: 4},
  savedSnip: {fontSize: 12.5, color: colors.textSecondary, marginTop: 2, lineHeight: 18},
  savedEmpty: {paddingVertical: 26, paddingHorizontal: 20, fontSize: 13.5, lineHeight: 20, color: colors.textMuted, textAlign: 'center'},
  savedDone: {
    marginTop: 8, borderRadius: 16,
    backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border,
    paddingVertical: 15, alignItems: 'center',
  },
  savedDoneText: {fontSize: 16, fontWeight: '600', color: colors.accent},

  // ── link dialog ──
  linkOverlay: {flex: 1, backgroundColor: 'rgba(0,0,0,0.55)', alignItems: 'center', justifyContent: 'center', padding: space.lg},
  linkDialog: {
    width: '100%', maxWidth: 360, backgroundColor: colors.surface,
    borderRadius: 16, borderWidth: 1, borderColor: colors.border, padding: space.lg, gap: space.sm,
  },
  linkDialogTitle: {fontSize: 16, fontWeight: '600', color: colors.textPrimary},
  linkInput: {
    borderWidth: 1, borderColor: colors.borderLight, borderRadius: radius.sm,
    backgroundColor: colors.surfaceAlt, color: colors.textPrimary, fontSize: 15,
    paddingHorizontal: space.md, paddingVertical: space.sm,
  },
  linkActions: {flexDirection: 'row', gap: space.sm, marginTop: space.sm},
  linkBtn: {flex: 1, borderRadius: radius.pill, paddingVertical: 10, alignItems: 'center', justifyContent: 'center'},
  linkCancel: {backgroundColor: colors.surfaceAlt, borderWidth: 1, borderColor: colors.border},
  linkCancelText: {color: colors.textPrimary, fontSize: 13, fontWeight: '600'},
  linkInsert: {backgroundColor: colors.accent},
  linkInsertDisabled: {opacity: 0.5},
  linkInsertText: {color: colors.onAccent, fontSize: 13, fontWeight: '600'},
});
