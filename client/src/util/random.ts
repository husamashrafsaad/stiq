/**
 * Cryptographic random bytes. Uses WebCrypto, available in Node and in RN once
 * `react-native-get-random-values` is imported at app entry (the same polyfill nostr-tools
 * relies on for key generation).
 */
interface WebCryptoLike {
  getRandomValues<T extends ArrayBufferView>(array: T): T;
}

export function randomBytes(n: number): Uint8Array {
  const webcrypto = (globalThis as unknown as {crypto: WebCryptoLike}).crypto;
  const bytes = new Uint8Array(n);
  webcrypto.getRandomValues(bytes);
  return bytes;
}
