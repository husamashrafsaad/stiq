/**
 * RichText — minimal, dependency-free Markdown renderer for post bodies.
 *
 * Supports the same subset the composer's formatting controls produce:
 *   **bold**, _italic_ / *italic*, __underline__, `code`, and `## headings`.
 * Anything else renders as plain text. Deliberately tiny — no tables/lists/links
 * (links get their own bubble UI elsewhere).
 */
import React from 'react';
import {StyleSheet, Text, type StyleProp, type TextStyle} from 'react-native';
import {colors, type as typeScale, weight} from '../../ui/theme';

export interface RichTextProps {
  content: string;
  style?: StyleProp<TextStyle>;
  numberOfLines?: number;
}

// Inline tokens, longest markers first so `__`/`**` win over `_`/`*`.
const INLINE = /(\*\*[^*]+\*\*|__[^_]+__|\*[^*\n]+\*|_[^_\n]+_|`[^`\n]+`)/g;

function renderInline(text: string, keyBase: string): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  let i = 0;
  for (const part of text.split(INLINE)) {
    if (!part) continue;
    const key = `${keyBase}-${i++}`;
    if (part.startsWith('**') && part.endsWith('**')) {
      out.push(<Text key={key} style={s.bold}>{part.slice(2, -2)}</Text>);
    } else if (part.startsWith('__') && part.endsWith('__')) {
      out.push(<Text key={key} style={s.underline}>{part.slice(2, -2)}</Text>);
    } else if (part.startsWith('`') && part.endsWith('`')) {
      out.push(<Text key={key} style={s.code}>{part.slice(1, -1)}</Text>);
    } else if ((part.startsWith('*') && part.endsWith('*')) || (part.startsWith('_') && part.endsWith('_'))) {
      out.push(<Text key={key} style={s.italic}>{part.slice(1, -1)}</Text>);
    } else {
      out.push(part);
    }
  }
  return out;
}

export function RichText({content, style, numberOfLines}: RichTextProps): React.JSX.Element {
  const lines = content.split('\n');
  return (
    <Text style={style} numberOfLines={numberOfLines}>
      {lines.map((line, li) => {
        const heading = /^(#{1,3})\s+(.*)$/.exec(line);
        const prefix = li > 0 ? '\n' : '';
        if (heading) {
          const level = (heading[1] ?? '#').length;
          const hStyle = level === 1 ? s.h1 : level === 2 ? s.h2 : s.h3;
          return (
            <Text key={li}>
              {prefix}
              <Text style={hStyle}>{renderInline(heading[2] ?? '', `h${li}`)}</Text>
            </Text>
          );
        }
        return (
          <Text key={li}>
            {prefix}
            {renderInline(line, `l${li}`)}
          </Text>
        );
      })}
    </Text>
  );
}

const s = StyleSheet.create({
  bold: {fontWeight: weight.bold},
  italic: {fontStyle: 'italic'},
  underline: {textDecorationLine: 'underline'},
  code: {fontFamily: 'monospace', color: colors.link},
  h1: {fontSize: typeScale.heading, fontWeight: weight.bold, color: colors.textPrimary},
  h2: {fontSize: typeScale.subheading, fontWeight: weight.bold, color: colors.textPrimary},
  h3: {fontSize: typeScale.body, fontWeight: weight.semibold, color: colors.textPrimary},
});
