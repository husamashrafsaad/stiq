/**
 * SHA-256 over raw bytes, returning lowercase hex.
 *
 * Used to verify that media fetched over Tor matches the `x` hash the poster signed into the
 * NIP-94 `imeta` tag (Tier 2 hash-pin) — a swapped or tampered payload is rejected before it
 * ever reaches an image decoder. node-forge is a direct dependency and works in Hermes.
 */
import forge from 'node-forge';

export function sha256Hex(bytes: Uint8Array): string {
  const md = forge.md.sha256.create();
  // Update in raw-byte mode (forge.util.binary.raw.encode maps each byte → one char code).
  md.update(forge.util.binary.raw.encode(bytes), 'raw');
  return md.digest().toHex();
}
