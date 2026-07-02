/**
 * Global polyfills — imported as the FIRST statement in index.js so these
 * are set before any library code runs. No `import` statements here so
 * Babel does not hoist deps above the polyfill assignments.
 *
 * Hermes on some React Native 0.76 builds does not expose TextDecoder /
 * TextEncoder in the global scope; @noble/hashes and nostr-tools require them
 * for UTF-8 string ↔ Uint8Array conversion during Schnorr signing and event
 * serialisation.
 */

// Full WHATWG-compliant URL — the Hermes built-in URL class throws
// "not implemented" for most property getters (protocol, pathname, search…).
// whatwg-url is already in node_modules as a transitive dep; we replace
// global.URL when the built-in is broken.
//
// The probe must exercise the GETTERS real code relies on, not just the constructor: Hermes ships a
// URL whose constructor (and sometimes `.protocol`) succeeds while `.hostname` / `.pathname` /
// `.search` / `.searchParams` throw "not implemented", so a constructor-only probe passes yet real
// parsing still fails. We test each accessor and require the right value before trusting the built-in.
// (The app's own parsers — src/util/url.ts, onboarding/join, channels/invite, App's deep-link router
// — are string-based and never depend on this; this polyfill is defense-in-depth for library code.)
(function () {
  function urlIsUsable() {
    try {
      var t = new URL('https://user@example.com:8443/a/b?x=1&y=2#z');
      return (
        t.protocol === 'https:' &&
        t.hostname === 'example.com' &&
        t.pathname === '/a/b' &&
        t.search === '?x=1&y=2' &&
        !!t.searchParams &&
        t.searchParams.get('x') === '1'
      );
    } catch (_) {
      return false;
    }
  }
  if (!urlIsUsable()) {
    try {
      global.URL = require('whatwg-url').URL;
    } catch (_2) {
      // whatwg-url unavailable — the app's Hermes-safe string parsers handle URLs without it.
    }
  }
})();

// Polyfill globalThis.crypto.getRandomValues for Hermes (used by @noble/hashes,
// nostr-tools, and our blind-RSA blinding factor generation).
// Must be the first import so all downstream libs see it immediately.
require('react-native-get-random-values');

// Install a pure-JS global.crypto.subtle for Hermes (which ships no SubtleCrypto). The blind-RSA
// enrollment client (@cloudflare/blindrsa-ts, RFC 9474 SHA384-PSS-Deterministic — matches the
// relay's cloudflare/circl verifier) calls crypto.subtle.importKey/exportKey/digest/verify; without
// them onboarding's credential exchange throws "Cannot read property 'importKey' of undefined". We
// back exactly those four ops with @noble/hashes + BigInt (see onboarding/webcryptoShim.ts) rather
// than a native module: react-native-quick-crypto 0.7.9 leaves RSA-PSS verify unimplemented (so
// finalize() would throw) and its OpenSSL .so collides with op-sqlite's. The shim is pure JS, so it
// behaves identically here and under Jest, where it is round-trip tested against Node's WebCrypto.
// Must run after react-native-get-random-values (above) so global.crypto.getRandomValues exists.
try {
  require('./onboarding/webcryptoShim').installWebCryptoShim();
} catch (e) {
  // Leave the get-random-values crypto in place; blind-RSA enrollment will surface a clear error.
}

// RFC 3629 UTF-8 decode (all Unicode planes including surrogates).
if (typeof TextDecoder === 'undefined') {
  global.TextDecoder = class TextDecoder {
    decode(input) {
      if (input == null) return '';
      const bytes = ArrayBuffer.isView(input)
        ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
        : new Uint8Array(input);
      let out = '';
      let i = 0;
      while (i < bytes.length) {
        const b0 = bytes[i++];
        if (b0 < 0x80) {
          out += String.fromCharCode(b0);
        } else if ((b0 & 0xe0) === 0xc0) {
          out += String.fromCharCode(((b0 & 0x1f) << 6) | (bytes[i++] & 0x3f));
        } else if ((b0 & 0xf0) === 0xe0) {
          const b1 = bytes[i++] & 0x3f;
          const b2 = bytes[i++] & 0x3f;
          out += String.fromCharCode(((b0 & 0x0f) << 12) | (b1 << 6) | b2);
        } else {
          const b1 = bytes[i++] & 0x3f;
          const b2 = bytes[i++] & 0x3f;
          const b3 = bytes[i++] & 0x3f;
          const cp = ((b0 & 0x07) << 18) | (b1 << 12) | (b2 << 6) | b3;
          const u = cp - 0x10000;
          out += String.fromCharCode(0xd800 + (u >> 10), 0xdc00 + (u & 0x3ff));
        }
      }
      return out;
    }
  };
}

// RFC 3629 UTF-8 encode (all Unicode planes).
if (typeof TextEncoder === 'undefined') {
  global.TextEncoder = class TextEncoder {
    encode(str) {
      const bytes = [];
      for (let i = 0; i < str.length; ) {
        let c = str.charCodeAt(i++);
        if (c >= 0xd800 && c <= 0xdbff) {
          c = 0x10000 + ((c - 0xd800) << 10) + (str.charCodeAt(i++) - 0xdc00);
        }
        if (c < 0x80) {
          bytes.push(c);
        } else if (c < 0x800) {
          bytes.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
        } else if (c < 0x10000) {
          bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
        } else {
          bytes.push(
            0xf0 | (c >> 18),
            0x80 | ((c >> 12) & 0x3f),
            0x80 | ((c >> 6) & 0x3f),
            0x80 | (c & 0x3f),
          );
        }
      }
      return new Uint8Array(bytes);
    }
  };
}
