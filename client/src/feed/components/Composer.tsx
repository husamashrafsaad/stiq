/**
 * Composer — write a post with flair-style tags (PLAN.md §2 / Step 12). Controlled inputs;
 * the parent persists/publishes via onSubmit. Tag normalization happens on add.
 */
import React, {useState} from 'react';
import {Pressable, StyleSheet, Text, TextInput, View} from 'react-native';
import {normalizeTag} from '../tags';
import {dirAlign, firstStrongDir, paragraphAlign, splitParagraphs} from '../../ui/textDirection';

export interface ComposerProps {
  onSubmit: (content: string, tags: string[]) => void;
}

export function Composer({onSubmit}: ComposerProps): React.JSX.Element {
  const [content, setContent] = useState('');
  const [tagDraft, setTagDraft] = useState('');
  const [tags, setTags] = useState<string[]>([]);

  const addTag = (): void => {
    const normalized = normalizeTag(tagDraft);
    if (normalized && !tags.includes(normalized)) {
      setTags([...tags, normalized]);
    }
    setTagDraft('');
  };

  const submit = (): void => {
    if (!content.trim()) {
      return;
    }
    onSubmit(content, tags);
    setContent('');
    setTags([]);
  };

  // Auto-flip the body to its FIRST paragraph's direction. RN can't align individual paragraphs
  // differently inside one TextInput, so the field follows its first paragraph.
  const bodyDir = dirAlign(firstStrongDir(splitParagraphs(content)[0] ?? content));

  return (
    <View style={styles.root}>
      <TextInput
        style={[styles.input, bodyDir]}
        placeholder="Share something…"
        placeholderTextColor="#6a6a6a"
        value={content}
        onChangeText={setContent}
        multiline
      />
      <View style={styles.tagRow}>
        <TextInput
          style={[styles.tagInput, paragraphAlign(tagDraft)]}
          placeholder="add tag"
          placeholderTextColor="#6a6a6a"
          value={tagDraft}
          onChangeText={setTagDraft}
          onSubmitEditing={addTag}
          autoCapitalize="none"
        />
        {tags.map(tag => (
          <Text key={tag} style={styles.tag}>{`#${tag}`}</Text>
        ))}
      </View>
      <Pressable style={styles.button} onPress={submit}>
        <Text style={styles.buttonText}>Post</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {padding: 12, backgroundColor: '#101010'},
  input: {minHeight: 64, color: '#f2f2f2', fontSize: 15, textAlignVertical: 'top'},
  tagRow: {flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', marginTop: 8},
  tagInput: {color: '#f2f2f2', fontSize: 13, minWidth: 80, marginRight: 8},
  tag: {fontSize: 12, color: '#9ecbff', marginRight: 6},
  button: {marginTop: 10, backgroundColor: '#2b5fac', borderRadius: 8, padding: 10, alignItems: 'center'},
  buttonText: {color: '#ffffff', fontWeight: '600'},
});
