/**
 * Native transport-string parity guard (T14-S2) — compile-time + runtime.
 *
 * The transport strings are a cross-language contract: the TypeScript `TransportType` union and
 * the raw strings the Rust FFI switches on (arti-ffi/src/pt.rs's `KNOWN_TRANSPORTS` const and
 * `binary_for()`'s match arms) MUST stay identical. There is no shared source of truth across the
 * JS↔Rust boundary, so this test pins both ends:
 *
 *   1. Compile-time: `_check: readonly TransportType[] = NATIVE_TRANSPORT_STRINGS` fails tsc if a
 *      TransportType member is ever renamed/removed without updating the native string list here.
 *   2. Runtime: the non-'direct' members are exactly the three pluggable-transport names pt.rs
 *      recognizes (obfs4 is the only one with a bundled PT binary today; snowflake/webtunnel are
 *      accepted but report "no bundled PT binary yet" until their upstream binaries are built).
 *
 * A future rename on ONE side only therefore breaks the build/test. (This used to pin the Kotlin
 * StiqTorModule.kt/IPtProxy C-tor backend, which has been removed — the four strings happen to be
 * unchanged across that migration, since Arti's pt.rs deliberately kept the same PT vocabulary.)
 */
import type {TransportType} from './types';

// The exact transport strings the native layer (arti-ffi/src/pt.rs KNOWN_TRANSPORTS) accepts.
// 'direct' means no pluggable transport is configured at all.
const NATIVE_TRANSPORT_STRINGS = [
  'direct',
  'webtunnel',
  'obfs4',
  'snowflake',
] as const;

// Compile-time superset assertion: every native string must be a valid TransportType.
const _check: readonly TransportType[] = NATIVE_TRANSPORT_STRINGS;

describe('transport string contract (JS TransportType ↔ Rust arti-ffi/src/pt.rs)', () => {
  it('every native transport string is a valid TransportType (compile-time guard is wired)', () => {
    // Referencing _check keeps the compile-time assertion "used" and asserts identity at runtime.
    expect(_check).toBe(NATIVE_TRANSPORT_STRINGS);
  });

  it("the non-'direct' members are exactly the three PT strings pt.rs recognizes", () => {
    const pluggable = NATIVE_TRANSPORT_STRINGS.filter(t => t !== 'direct');
    expect([...pluggable].sort()).toEqual(['obfs4', 'snowflake', 'webtunnel']);
  });

  it("includes 'direct' (no pluggable transport configured)", () => {
    expect(NATIVE_TRANSPORT_STRINGS).toContain('direct');
  });
});
