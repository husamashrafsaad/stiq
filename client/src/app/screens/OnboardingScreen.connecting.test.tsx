/**
 * OnboardingScreen — ConnectingStep's real circuit-open gate (Finding A1).
 *
 * `ConnectingStep` and `classifyExchangeFailure` are exported (see OnboardingScreen.tsx) purely so
 * these two pieces can be exercised directly, mirroring the PinStep/DoneStep pattern in
 * OnboardingScreen.pinDone.test.tsx — no need to re-drive the whole welcome→code chain.
 *
 * Covers:
 *   - The connecting checklist's item 1 ("Building an encrypted circuit") stays active — NOT
 *     checked off — while the exchange phase is waiting for `onCircuitOpen`, and only completes
 *     once the credential socket's onOpen has actually fired (not the instant Tor's generic
 *     bootstrap hits 100%).
 *   - `classifyExchangeFailure`'s three buckets: relay-unreachable (circuit never opened), a
 *     rejected/stale invite (auth), and a generic post-circuit-open failure (relay, raw error).
 */
import 'react-native';
import React from 'react';
import renderer, {act} from 'react-test-renderer';
import {Text} from 'react-native';
import {ConnectingStep, classifyExchangeFailure} from './OnboardingScreen';
import type {Community} from '../../onboarding/community';
import type {ExchangeResult, CircuitHooks} from '../../onboarding/exchange';

const ONION = `ws://${'a'.repeat(56)}.onion`;

function community(): Community {
  return {relayUrl: ONION, issuerPublicKey: 'ISSUER', organizerPubkey: 'org-pubkey', name: 'Acme'};
}

/** Count of rendered "✓" glyphs = the checklist's `completed` count (one glyph per done row). */
function checkmarkCount(tree: renderer.ReactTestRenderer): number {
  return tree.root
    .findAllByType(Text)
    .filter(n => n.props.children === '✓').length;
}

describe('ConnectingStep — real circuit-open gate', () => {
  it('keeps item 1 active (completed stays 1) until onCircuitOpen fires, then advances to 2', async () => {
    let capturedHooks: CircuitHooks | undefined;
    let resolveExchange!: (r: ExchangeResult) => void;
    const onAutoExchange = jest.fn(
      (_c: Community, _code: string, hooks?: CircuitHooks) =>
        new Promise<ExchangeResult>(resolve => {
          capturedHooks = hooks;
          resolveExchange = resolve;
        }),
    );

    let tree!: renderer.ReactTestRenderer;
    await act(async () => {
      tree = renderer.create(
        <ConnectingStep
          community={community()}
          inviteCode="STIQ-ABCD-2345-MNPQ"
          connection="connected"
          onAutoExchange={onAutoExchange}
          onSession={() => {}}
          onBackToCode={() => {}}
        />,
      );
    });

    // phase is already 'exchange' (connection='connected' from mount) and circuitOpen is still
    // false — only "Starting Tor" (item 0) is done, item 1 ("Building an encrypted circuit") must
    // NOT be checked off yet even though the generic Tor bootstrap is long complete.
    expect(onAutoExchange).toHaveBeenCalledTimes(1);
    expect(checkmarkCount(tree)).toBe(1);
    expect(tree.root.findAllByType(Text).some(n => n.props.children === 'Connecting to your community…')).toBe(true);

    // The credential socket's onOpen actually lands — the real proof the circuit reached the
    // community relay, not just that Tor's own bootstrap hit 100%.
    act(() => {
      capturedHooks?.onCircuitOpen?.();
    });

    expect(checkmarkCount(tree)).toBe(2);
    expect(tree.root.findAllByType(Text).some(n => n.props.children === 'Verifying your request code…')).toBe(true);

    // Let the still-pending exchange promise settle so the effect's cleanup has nothing dangling.
    await act(async () => {
      resolveExchange({ok: false, error: 'stop'});
      await Promise.resolve();
    });
  });
});

describe('classifyExchangeFailure', () => {
  it('buckets as "relay" when the circuit never opened, regardless of the error text', () => {
    const result = classifyExchangeFailure(
      {ok: false, error: 'relay rejected the enrollment request: not accepted'},
      false,
    );
    expect(result.kind).toBe('relay');
    expect(result.message).toContain("couldn't reach your community's relay");
  });

  it('buckets as "auth" once the circuit opened but the invite itself was rejected', () => {
    const result = classifyExchangeFailure(
      {ok: false, error: 'relay rejected the enrollment request: invite already used'},
      true,
    );
    expect(result.kind).toBe('auth');
    expect(result.message).toContain("wasn't accepted");
  });

  it('buckets as "relay" for a generic post-circuit-open failure, keeping the raw error', () => {
    const result = classifyExchangeFailure({ok: false, error: 'boom'}, true);
    expect(result.kind).toBe('relay');
    expect(result.message).toBe('Connection failed: boom');
  });

  it('buckets a timeout as "relay" with the original timeout message', () => {
    const result = classifyExchangeFailure({ok: false, error: 'x', timedOut: true}, true);
    expect(result.kind).toBe('relay');
    expect(result.message).toBe("We couldn't reach your community over Tor in time.");
  });
});
