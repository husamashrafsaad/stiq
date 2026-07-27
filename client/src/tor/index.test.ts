/**
 * createTorBackend() (index.ts) is the seam that selects the app's Tor backend. Now that C-tor
 * (NativeTorBackend, StiqTorModule.kt) and the USE_ARTI_BACKEND flag that used to gate it have been
 * removed, Arti is the ONLY backend — this covers its two outcomes: the StiqArti native module
 * present vs absent (safe-degrade to UnavailableTorBackend — offline, NEVER a clearnet path).
 *
 * getArtiTorModule() (artiBackend.ts) reads NativeModules.StiqArti at CALL time, not module load
 * time, so tests just mutate NativeModules.StiqArti per case — no isolateModules/doMock needed.
 */
jest.mock('react-native', () => ({
  NativeModules: {},
  NativeEventEmitter: class {
    constructor(_m: unknown) {}
    addListener() {
      return {remove: () => {}};
    }
    removeAllListeners() {}
  },
}));

import {NativeModules} from 'react-native';
import {createTorBackend} from './index';

const nm = NativeModules as {StiqArti?: unknown};

afterEach(() => {
  delete nm.StiqArti;
});

describe('createTorBackend', () => {
  it('returns ArtiTorBackend when the StiqArti module is present', () => {
    nm.StiqArti = {startTor: () => Promise.resolve(), stopTor: () => Promise.resolve()};
    expect(createTorBackend().constructor.name).toBe('ArtiTorBackend');
  });

  it('degrades to UnavailableTorBackend (offline, NEVER clearnet) when StiqArti is absent', () => {
    delete nm.StiqArti;
    expect(createTorBackend().constructor.name).toBe('UnavailableTorBackend');
  });
});
