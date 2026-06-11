/**
 * NIP-13 proof-of-work (PLAN.md §4.1 / Step 16). The relay gates DM gift wraps on PoW; this
 * mines the required difficulty into an event before signing. (Wiring this into the NIP-17
 * gift wrap needs a custom wrap that exposes the nonce — see DEFERRED in dm/README.md.)
 */
import {getEventHash} from 'nostr-tools/pure';

export interface MinableEvent {
  pubkey: string;
  kind: number;
  created_at: number;
  tags: string[][];
  content: string;
}

/** Count the leading zero bits of a hex event id (the NIP-13 difficulty). */
export function countLeadingZeroBits(idHex: string): number {
  let count = 0;
  for (const char of idHex) {
    const nibble = parseInt(char, 16);
    if (Number.isNaN(nibble)) {
      break;
    }
    if (nibble === 0) {
      count += 4;
      continue;
    }
    // eslint-disable-next-line no-bitwise -- counting zero bits in a nibble
    for (let mask = 0x8; mask > 0; mask >>= 1) {
      // eslint-disable-next-line no-bitwise
      if (nibble & mask) {
        break;
      }
      count += 1;
    }
    break;
  }
  return count;
}

/**
 * Mine a `nonce` tag so the event id has at least `difficulty` leading zero bits. Returns a
 * new event (the caller signs it; signing recomputes the same id).
 */
export function mineEvent(event: MinableEvent, difficulty: number): MinableEvent {
  let nonce = 0;
  for (;;) {
    const tags = [
      ...event.tags.filter(tag => tag[0] !== 'nonce'),
      ['nonce', String(nonce), String(difficulty)],
    ];
    const candidate = {...event, tags};
    if (countLeadingZeroBits(getEventHash(candidate)) >= difficulty) {
      return candidate;
    }
    nonce += 1;
  }
}
