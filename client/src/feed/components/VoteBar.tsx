/**
 * VoteBar — up/down vote control with the live score (PLAN.md §2 / Step 13). Presentational;
 * the parent casts the vote (optimistic UI) and supplies the recomputed score.
 */
import React from 'react';
import {Pressable, StyleSheet, Text, View} from 'react-native';
import type {VoteDirection} from '../voting';
export interface VoteBarProps {
  score: number;
  myVote?: VoteDirection | null;
  onVote: (direction: VoteDirection) => void;
}

export function VoteBar({score, myVote, onVote}: VoteBarProps): React.JSX.Element {
  return (
    <View style={styles.row}>
      <Pressable accessibilityLabel="upvote" onPress={() => onVote('up')}>
        <Text style={[styles.arrow, myVote === 'up' && styles.up]}>▲</Text>
      </Pressable>
      <Text style={styles.score}>{score}</Text>
      <Pressable accessibilityLabel="downvote" onPress={() => onVote('down')}>
        <Text style={[styles.arrow, myVote === 'down' && styles.down]}>▼</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {flexDirection: 'row', alignItems: 'center'},
  arrow: {fontSize: 16, color: '#8a8a8a', paddingHorizontal: 6, fontWeight: '400'},
  up: {color: '#5fae6b'},
  down: {color: '#c75f5f'},
  score: {fontSize: 13, color: '#cfcfcf', minWidth: 24, textAlign: 'center', fontWeight: '400'},
});
