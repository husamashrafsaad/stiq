/**
 * blindTokenSource — wires a real {@link MintToken} from the client blind-RSA and an issuer
 * signing callback. Kept separate from the wallet so the wallet stays pure/testable and the
 * RSA + network wiring lives in one place.
 *
 * The mint runs the RFC 9474 blind flow (identical to enrollment): pick a random token, blind
 * it under the issuer public key, hand the blinded bytes to the issuer to sign (it never sees
 * the token), then unblind into a spendable credential.
 */
import {randomBytes} from '../util/random';
import {bytesToBase64, base64ToBytes} from '../util/base64';
import type {BlindRsaClient} from '../onboarding/blindrsa';
import type {MintToken, Token} from './wallet';

/** Random token width — matches enrollment's TOKEN_BYTES so the relay verifier is unchanged. */
export const TOKEN_BYTES = 32;

/** Blind-signs a base64 blinded message and returns the base64 blind signature (the issuer). */
export type BlindSign = (blindedB64: string) => Promise<string>;

/**
 * Build a {@link MintToken} that draws one blind token per call.
 *
 * @param blindRsa the client blind-RSA (blind/finalize)
 * @param issuerPublicKeyB64 the community's published issuer public key (base64 SPKI)
 * @param blindSign hands the blinded bytes to the organizer's issuer and returns its signature
 */
export function makeMint(
  blindRsa: BlindRsaClient,
  issuerPublicKeyB64: string,
  blindSign: BlindSign,
): MintToken {
  return async (): Promise<Token> => {
    const token = randomBytes(TOKEN_BYTES);
    const {prepared, blinded, state} = await blindRsa.blind(issuerPublicKeyB64, token);
    const blindSigB64 = await blindSign(bytesToBase64(blinded));
    const sig = await blindRsa.finalize(state, base64ToBytes(blindSigB64));
    // Deterministic RFC 9474 variant: `prepared` === the token the relay verifies against.
    return {token: prepared, sig};
  };
}
