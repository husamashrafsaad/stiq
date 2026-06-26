import {
  reqMessage,
  closeMessage,
  countMessage,
  negOpenMessage,
  negMsgMessage,
  negCloseMessage,
  parseRelayMessage,
} from './protocol';

describe('NIP-01 framing', () => {
  it('builds REQ with a sub id and filters', () => {
    const msg = reqMessage('feed', [{kinds: [1, 7]}]);
    expect(JSON.parse(msg)).toEqual(['REQ', 'feed', {kinds: [1, 7]}]);
  });

  it('builds a NIP-45 COUNT request', () => {
    const msg = countMessage('c1', [{kinds: [7], '#e': ['abc']}]);
    expect(JSON.parse(msg)).toEqual(['COUNT', 'c1', {kinds: [7], '#e': ['abc']}]);
  });

  it('parses a COUNT response', () => {
    const parsed = parseRelayMessage(JSON.stringify(['COUNT', 'c1', {count: 42}]));
    expect(parsed).toEqual({type: 'COUNT', subId: 'c1', count: 42});
  });

  it('builds CLOSE', () => {
    expect(JSON.parse(closeMessage('feed'))).toEqual(['CLOSE', 'feed']);
  });

  it('parses EVENT / EOSE / OK / NOTICE / CLOSED', () => {
    const ev = {id: 'abc', kind: 1} as never;
    expect(parseRelayMessage(JSON.stringify(['EVENT', 'feed', ev]))).toMatchObject({
      type: 'EVENT',
      subId: 'feed',
    });
    expect(parseRelayMessage(JSON.stringify(['EOSE', 'feed']))).toEqual({
      type: 'EOSE',
      subId: 'feed',
    });
    expect(parseRelayMessage(JSON.stringify(['OK', 'id1', true, 'stored']))).toEqual({
      type: 'OK',
      id: 'id1',
      accepted: true,
      message: 'stored',
    });
    expect(parseRelayMessage(JSON.stringify(['NOTICE', 'hi']))).toEqual({
      type: 'NOTICE',
      message: 'hi',
    });
    expect(parseRelayMessage(JSON.stringify(['CLOSED', 'feed', 'bye']))).toEqual({
      type: 'CLOSED',
      subId: 'feed',
      message: 'bye',
    });
  });

  it('never throws on garbage', () => {
    expect(parseRelayMessage('not json').type).toBe('UNKNOWN');
    expect(parseRelayMessage('{}').type).toBe('UNKNOWN');
    expect(parseRelayMessage('[]').type).toBe('UNKNOWN');
  });

  it('builds NIP-77 NEG frames', () => {
    expect(JSON.parse(negOpenMessage('feed', {kinds: [1]}, '6100'))).toEqual([
      'NEG-OPEN',
      'feed',
      {kinds: [1]},
      '6100',
    ]);
    expect(JSON.parse(negMsgMessage('feed', '61abcd'))).toEqual(['NEG-MSG', 'feed', '61abcd']);
    expect(JSON.parse(negCloseMessage('feed'))).toEqual(['NEG-CLOSE', 'feed']);
  });

  it('parses NEG-MSG and NEG-ERROR (go-nostr emits the latter label)', () => {
    expect(parseRelayMessage(JSON.stringify(['NEG-MSG', 'feed', '61ff']))).toEqual({
      type: 'NEG-MSG',
      subId: 'feed',
      message: '61ff',
    });
    expect(parseRelayMessage(JSON.stringify(['NEG-ERROR', 'feed', 'blocked']))).toEqual({
      type: 'NEG-ERR',
      subId: 'feed',
      reason: 'blocked',
    });
    expect(parseRelayMessage(JSON.stringify(['NEG-ERR', 'feed', 'closed']))).toEqual({
      type: 'NEG-ERR',
      subId: 'feed',
      reason: 'closed',
    });
  });
});
