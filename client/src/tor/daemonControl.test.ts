/**
 * getTorDaemonControl() and getNetworkClass() both resolve NativeModules.StiqArti — the ONLY Tor
 * engine now that C-tor (NativeModules.StiqTor) and the USE_ARTI_BACKEND flag that used to select
 * between them have been removed.
 *
 * getNetworkClass()'s coverage moved here from the now-deleted nativeBackend.ts/.test.ts (it used
 * to read NativeModules.StiqTor directly; see the trap note in daemonControl.ts's header) — the
 * contract is unchanged: never throw, normalize whatever the native module hands back:
 *   - no native module at all (jest / older binary)         → 'unknown'
 *   - a module without the getNetworkClass method            → 'unknown'
 *   - a recognized class string                              → that class, verbatim
 *   - an unrecognized string                                 → 'unknown'
 *   - a rejected native promise                               → 'unknown'
 */
jest.mock('react-native', () => ({NativeModules: {}}));

import {NativeModules} from 'react-native';
import {getTorDaemonControl, getNetworkClass} from './daemonControl';

const nm = NativeModules as {
  StiqArti?: {newCircuit?: () => void; getNetworkClass?: () => Promise<string>};
};

afterEach(() => {
  delete nm.StiqArti;
});

describe('getTorDaemonControl', () => {
  it('returns the StiqArti module', () => {
    const arti = {newCircuit: () => {}};
    nm.StiqArti = arti;
    expect(getTorDaemonControl()).toBe(arti);
  });

  it('returns undefined when StiqArti is absent', () => {
    delete nm.StiqArti;
    expect(getTorDaemonControl()).toBeUndefined();
  });
});

describe('getNetworkClass', () => {
  it("resolves 'unknown' when the native module is absent", async () => {
    delete nm.StiqArti;
    await expect(getNetworkClass()).resolves.toBe('unknown');
  });

  it("resolves 'unknown' when the module lacks getNetworkClass", async () => {
    nm.StiqArti = {};
    await expect(getNetworkClass()).resolves.toBe('unknown');
  });

  it("passes a recognized class ('wifi') through unchanged", async () => {
    nm.StiqArti = {getNetworkClass: () => Promise.resolve('wifi')};
    await expect(getNetworkClass()).resolves.toBe('wifi');
  });

  it('accepts every recognized transport class', async () => {
    for (const cls of ['wifi', 'cellular', 'ethernet', 'vpn', 'other']) {
      nm.StiqArti = {getNetworkClass: () => Promise.resolve(cls)};
      await expect(getNetworkClass()).resolves.toBe(cls);
    }
  });

  it("normalizes an unrecognized value ('garbage') to 'unknown'", async () => {
    nm.StiqArti = {getNetworkClass: () => Promise.resolve('garbage')};
    await expect(getNetworkClass()).resolves.toBe('unknown');
  });

  it("normalizes the native 'unknown' sentinel to 'unknown'", async () => {
    nm.StiqArti = {getNetworkClass: () => Promise.resolve('unknown')};
    await expect(getNetworkClass()).resolves.toBe('unknown');
  });

  it("resolves 'unknown' (never rejects) when the native call rejects", async () => {
    nm.StiqArti = {getNetworkClass: () => Promise.reject(new Error('boom'))};
    await expect(getNetworkClass()).resolves.toBe('unknown');
  });
});
