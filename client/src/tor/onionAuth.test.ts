import {
  isValidAuthKeyBase32,
  onionHostOf,
  authPrivateFileName,
  authPrivateFileContent,
} from './onionAuth';

const HOST = 'a'.repeat(56); // stand-in v3 onion host (56 base32 chars)
const KEY = 'A'.repeat(52); // stand-in x25519 key (52 base32 chars)

describe('onionAuth', () => {
  it('validates the base32 client-auth key shape', () => {
    expect(isValidAuthKeyBase32(KEY)).toBe(true);
    expect(isValidAuthKeyBase32('A'.repeat(51))).toBe(false); // too short
    expect(isValidAuthKeyBase32('a'.repeat(52))).toBe(false); // lowercase not allowed
    expect(isValidAuthKeyBase32('A'.repeat(50) + '01')).toBe(false); // 0/1 not in base32
    expect(isValidAuthKeyBase32(undefined)).toBe(false);
  });

  it('extracts the bare onion host from a relay ws url', () => {
    expect(onionHostOf(`ws://${HOST}.onion`)).toBe(HOST);
    expect(onionHostOf(`ws://${HOST}.onion/`)).toBe(HOST);
    expect(onionHostOf(`ws://${HOST}.onion:80/path`)).toBe(HOST);
    expect(onionHostOf(`wss://${HOST}.ONION`)).toBe(HOST); // case-insensitive suffix
  });

  it('rejects non-onion / malformed relay urls', () => {
    expect(onionHostOf('ws://example.com')).toBeNull();
    expect(onionHostOf(`ws://${'a'.repeat(40)}.onion`)).toBeNull(); // wrong length
    expect(onionHostOf('')).toBeNull();
  });

  it('builds the auth_private filename and line', () => {
    expect(authPrivateFileName(HOST)).toBe(`${HOST}.auth_private`);
    expect(authPrivateFileContent(HOST, KEY)).toBe(`${HOST}:descriptor:x25519:${KEY}\n`);
  });

  it('refuses to build a line for a malformed host or key', () => {
    expect(authPrivateFileContent('short', KEY)).toBeNull();
    expect(authPrivateFileContent(HOST, 'bad')).toBeNull();
  });
});
