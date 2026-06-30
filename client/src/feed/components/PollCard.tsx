/**
 * PollCard — renders a NIP-88 poll (question + options with live result bars).
 *
 * Tapping an option casts/changes a vote via onVote(optionIds). Single-choice polls
 * replace the prior choice; multiple-choice toggles the option in/out of the set.
 * Once closed (past endsAt) the options are read-only.
 */
import React from 'react';
import {Pressable, StyleSheet, Text, View} from 'react-native';
import {colors, radius, space, type as typeScale, weight} from '../../ui/theme';
import {paragraphAlign} from '../../ui/textDirection';

export interface PollCardData {
  type: 'singlechoice' | 'multiplechoice';
  options: {id: string; label: string}[];
  endsAt?: number;
  counts: Record<string, number>;
  total: number;
  myResponse?: string[];
  closed: boolean;
}

export interface PollCardProps {
  question: string;
  poll: PollCardData;
  onVote?: (optionIds: string[]) => void;
}

export function PollCard({question, poll, onVote}: PollCardProps): React.JSX.Element {
  const mine = new Set(poll.myResponse ?? []);

  const choose = (id: string): void => {
    if (!onVote || poll.closed) return;
    if (poll.type === 'multiplechoice') {
      const next = new Set(mine);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      onVote([...next]);
    } else {
      onVote([id]);
    }
  };

  return (
    <View style={s.card}>
      {question.trim() ? <Text style={[s.question, paragraphAlign(question)]}>{question}</Text> : null}
      {poll.options.map(o => {
        const count = poll.counts[o.id] ?? 0;
        const pct = poll.total > 0 ? Math.round((count / poll.total) * 100) : 0;
        const chosen = mine.has(o.id);
        return (
          <Pressable
            key={o.id}
            style={[s.option, chosen && s.optionChosen]}
            onPress={() => choose(o.id)}
            disabled={poll.closed}>
            {/* Result fill bar */}
            <View style={[s.fill, {width: `${pct}%`}, chosen && s.fillChosen]} />
            <View style={s.optionRow}>
              <Text style={[s.optionLabel, chosen && s.optionLabelChosen, paragraphAlign(o.label)]} numberOfLines={2}>
                {chosen ? '✓ ' : ''}{o.label}
              </Text>
              <Text style={s.optionPct}>{pct}%</Text>
            </View>
          </Pressable>
        );
      })}
      <Text style={s.meta}>
        {poll.total} {poll.total === 1 ? 'vote' : 'votes'}
        {poll.type === 'multiplechoice' ? ' · choose any' : ''}
        {poll.closed ? ' · closed' : poll.endsAt ? ` · ends ${new Date(poll.endsAt * 1000).toLocaleDateString()}` : ''}
      </Text>
    </View>
  );
}

const s = StyleSheet.create({
  card: {gap: space.xs, marginTop: space.xs},
  question: {fontSize: typeScale.body, color: colors.textPrimary, fontWeight: weight.semibold, marginBottom: space.xs},
  option: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.sm,
    overflow: 'hidden',
    backgroundColor: colors.surfaceAlt,
    justifyContent: 'center',
    minHeight: 38,
  },
  optionChosen: {borderColor: colors.accent},
  fill: {
    ...StyleSheet.absoluteFillObject,
    right: undefined,
    backgroundColor: colors.surfaceHover,
  },
  fillChosen: {backgroundColor: colors.accent + '33'},
  optionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    gap: space.sm,
  },
  optionLabel: {flex: 1, fontSize: typeScale.label, color: colors.textPrimary},
  optionLabelChosen: {fontWeight: weight.semibold},
  optionPct: {fontSize: typeScale.caption, color: colors.textSecondary, fontWeight: weight.semibold},
  meta: {fontSize: typeScale.caption, color: colors.textMuted, marginTop: space.xs},
});
