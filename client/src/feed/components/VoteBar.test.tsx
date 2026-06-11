import 'react-native';
import React from 'react';
import renderer, {act} from 'react-test-renderer';
import {VoteBar} from './VoteBar';

it('renders the score and casts a vote on press', () => {
  const votes: string[] = [];
  let tree: renderer.ReactTestRenderer | undefined;
  act(() => {
    tree = renderer.create(<VoteBar score={7} myVote="up" onVote={d => votes.push(d)} />);
  });

  expect(JSON.stringify(tree!.toJSON())).toContain('7');

  // Press the downvote control.
  const downvote = tree!.root.findAll(
    node => node.props.accessibilityLabel === 'downvote',
  )[0]!;
  act(() => {
    downvote.props.onPress();
  });
  expect(votes).toEqual(['down']);
});
