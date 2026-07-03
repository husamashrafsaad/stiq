/**
 * CommentComposer — write a comment or reply. It is a thin wrapper over the shared
 * {@link MessageComposer}, so comments use the EXACT same bubble, `+` menu, and send button as
 * channels, group chat, and DMs. Commenters get the full standard `+`: Embed a post · Add a link ·
 * Expand to editor (the last two are built in / self-contained here). Voice is intentionally not
 * wired for comments.
 */
import React, {useEffect, useState} from 'react';
import {decodeNameHeader} from '../../profile/displayName';
import {
  ensureSavedEmbedsLoaded,
  listSavedEmbeds,
  savedEmbedLabel,
  savedEmbedUri,
} from '../../channels/savedEmbeds';
import {MessageComposer} from './MessageComposer';
import {SavedEmbedSheet} from './SavedEmbedSheet';
import {FullMessageEditor, type FullMessageEditorEmbed} from './FullMessageEditor';

export interface CommentComposerProps {
  onSubmit: (content: string) => void;
  placeholder?: string;
  /** Context label — "Comment" for a new top-level comment, "Reply" when replying. Titles the editor. */
  submitLabel?: string;
  /** Looks up a referenced event so embeds show its name/snippet. Optional (generic titles without it). */
  onGetEvent?: (id: string) => {name?: string; content?: string} | null | undefined;
}

export function CommentComposer({
  onSubmit,
  placeholder = 'Add a comment…',
  submitLabel = 'Reply',
  onGetEvent,
}: CommentComposerProps): React.JSX.Element {
  const [content, setContent] = useState('');
  const [savedOpen, setSavedOpen] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);
  // Bump a version counter once the async load finishes so the synchronously-read list re-renders.
  const [, setSavedVer] = useState(0);
  useEffect(() => { void ensureSavedEmbedsLoaded().then(() => setSavedVer(v => v + 1)); }, []);

  const submit = (): void => {
    if (content.trim()) {
      onSubmit(content);
      setContent('');
    }
  };

  const appendEmbed = (uri: string): void =>
    setContent(prev => (prev.trim() ? `${prev.trimEnd()}\n${uri}` : uri));

  // The saved posts, shaped for the full editor's embed picker.
  const editorEmbeds: FullMessageEditorEmbed[] = listSavedEmbeds().map(item => {
    const summary = onGetEvent?.(item.id);
    return {
      id: item.id,
      pubkey: item.pubkey,
      label: savedEmbedLabel(item),
      title: summary?.name?.trim() || 'Saved post',
      snippet: decodeNameHeader(summary?.content ?? '').text.replace(/\s+/g, ' ').trim(),
    };
  });

  return (
    <>
      <MessageComposer
        value={content}
        onChangeText={setContent}
        placeholder={placeholder}
        onSend={submit}
        onEmbed={() => setSavedOpen(true)}
        onExpand={() => setEditorOpen(true)}
        accessibilitySend="submit-comment"
      />
      <SavedEmbedSheet
        visible={savedOpen}
        onClose={() => setSavedOpen(false)}
        getSummary={onGetEvent}
        onPick={item => { appendEmbed(savedEmbedUri(item)); setSavedOpen(false); }}
      />
      <FullMessageEditor
        visible={editorOpen}
        onClose={() => setEditorOpen(false)}
        title={submitLabel}
        value={content}
        onChangeDraft={setContent}
        onSubmit={text => { onSubmit(text); setContent(''); }}
        savedEmbeds={editorEmbeds}
      />
    </>
  );
}
