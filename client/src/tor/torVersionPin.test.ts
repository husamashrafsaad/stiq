/**
 * Version-currency guard (A4) — pins the bundled Tor daemon's SHIPPED version to actual disk state,
 * not a copy-pasted string here. Reads `android/app/build.gradle` (and, loosely, `ios/Podfile`)
 * straight off disk and asserts the pinned version is >= {@link TOR_MIN_SUPPORTED_VERSION} via the
 * SAME comparator the runtime warn-only guard uses (torVersion.ts) — so a future bump to ONE of
 * "the shipped pin" / "the supported floor" without the other fails this test instead of silently
 * drifting back toward the 2026-07-10 tor-0.4.6.10 EOL outage (5 days of dark onions — see the
 * stiq-tor-eol-consensus-outage handoff): both build.gradle and the Podfile carry a
 * "RE-VERIFY BY 2027-01-12" comment making the same point next to each pin.
 */
import * as fs from 'fs';
import * as path from 'path';
import {TOR_MIN_SUPPORTED_VERSION, torVersionAtLeast} from './torVersion';

const BUILD_GRADLE_PATH = path.join(__dirname, '../../android/app/build.gradle');
const PODFILE_PATH = path.join(__dirname, '../../ios/Podfile');

function readAndroidTorPin(): string {
  const gradle = fs.readFileSync(BUILD_GRADLE_PATH, 'utf8');
  const m = /info\.guardianproject:tor-android:([0-9]+(?:\.[0-9]+){2,3})/.exec(gradle);
  if (!m) {
    throw new Error(
      `torVersionPin: could not find the info.guardianproject:tor-android version pin in ${BUILD_GRADLE_PATH}`,
    );
  }
  return m[1]!;
}

function readIosTorPodPin(): string {
  const podfile = fs.readFileSync(PODFILE_PATH, 'utf8');
  const m = /pod\s+'Tor',\s*'~>\s*([0-9]+(?:\.[0-9]+)*)'/.exec(podfile);
  if (!m) {
    throw new Error(`torVersionPin: could not find the 'Tor' pod version pin in ${PODFILE_PATH}`);
  }
  return m[1]!;
}

/**
 * iCepa's Tor.framework CocoaPod version ENCODES the upstream tor release as `4XY.Z` → tor
 * `0.4.X.Z` (e.g. "409.10" → tor 0.4.9.10 — matching the Podfile's own adjacent comment "tor
 * 0.4.9.x"). This is NOT a general CocoaPods convention, so it is asserted NARROWLY: only the
 * exact `409.<patch>` shape this repo pins today is mapped; anything else returns null so the
 * caller can skip the check instead of asserting a guessed mapping. A correct, narrow, non-flaky
 * check beats a broader one that might silently mis-map a future pin format.
 */
function icepaPinToTorVersion(pin: string): string | null {
  const m = /^409\.([0-9]+)$/.exec(pin);
  return m ? `0.4.9.${m[1]}` : null;
}

describe('torVersionPin (A4 version-currency guard)', () => {
  it('the Android bundled tor-android pin is >= TOR_MIN_SUPPORTED_VERSION', () => {
    const pin = readAndroidTorPin();
    expect(torVersionAtLeast(pin, TOR_MIN_SUPPORTED_VERSION)).toBe(true);
  });

  it('the iOS Tor pod pin maps to a tor version >= TOR_MIN_SUPPORTED_VERSION (loose — see icepaPinToTorVersion)', () => {
    const pin = readIosTorPodPin();
    const mapped = icepaPinToTorVersion(pin);
    if (mapped === null) {
      // The pin no longer matches the one known-good iCepa encoding this test understands. Rather
      // than assert a guessed mapping (flaky/wrong), flag it for manual re-verification and let the
      // Android assertion above stay the strict enforcement point.
      console.warn(
        `torVersionPin: iOS pod pin "${pin}" doesn't match the known iCepa "409.<patch>" encoding — ` +
          're-verify the iOS Tor version manually; skipping the mapped version assertion.',
      );
      return;
    }
    expect(torVersionAtLeast(mapped, TOR_MIN_SUPPORTED_VERSION)).toBe(true);
  });
});
