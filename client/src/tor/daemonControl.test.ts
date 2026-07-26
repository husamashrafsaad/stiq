/**
 * getTorDaemonControl() must select the SAME engine createTorBackend() does.
 *
 * The regression this locks down: newCircuit/setDormant/setActive used to read
 * `NativeModules.StiqTor` directly, so flipping USE_ARTI_BACKEND would have left them pointing at
 * a module that is not there — silently no-opping NEWNYM and background dormancy while the backend
 * happily drove Arti. Nothing would have thrown, logged, or failed a test.
 *
 * USE_ARTI_BACKEND is a compile-time const, so we mock '../config' per-case with
 * resetModules + doMock, exactly as index.test.ts does for the factory.
 */
jest.mock('react-native', () => ({NativeModules: {}}));

// This file loads everything through require() inside isolateModules, so it has no top-level
// import/export of its own. Without this marker TS treats it as a SCRIPT, putting `Mods` in the
// global scope where it collides with index.test.ts's identically-named local type.
export {};

type Mods = {StiqTor?: unknown; StiqArti?: unknown};

/** (Re)load ./daemonControl with the flag forced and only the named modules present. */
function load(flag: boolean, mods: Mods) {
  let api!: typeof import('./daemonControl');
  jest.isolateModules(() => {
    jest.doMock('../config', () => ({
      USE_ARTI_BACKEND: flag,
      ALLOW_CLEARNET_FALLBACK: false,
    }));
    const rn = require('react-native') as {NativeModules: Mods};
    Object.assign(rn.NativeModules, mods);
    api = require('./daemonControl');
  });
  return api;
}

afterEach(() => {
  jest.resetModules();
  jest.dontMock('../config');
});

describe('getTorDaemonControl — flag OFF (shipped default)', () => {
  it('returns the StiqTor module', () => {
    const tor = {newCircuit: () => {}};
    const {getTorDaemonControl} = load(false, {StiqTor: tor});
    expect(getTorDaemonControl()).toBe(tor);
  });

  it('returns undefined when StiqTor is absent', () => {
    const {getTorDaemonControl} = load(false, {});
    expect(getTorDaemonControl()).toBeUndefined();
  });

  it('never reaches for StiqArti while the flag is off', () => {
    const arti = {newCircuit: () => {}};
    const {getTorDaemonControl} = load(false, {StiqArti: arti});
    expect(getTorDaemonControl()).toBeUndefined();
  });
});

describe('getTorDaemonControl — flag ON (Arti)', () => {
  it('returns the StiqArti module', () => {
    const arti = {newCircuit: () => {}, setDormant: () => {}, setActive: () => {}};
    const {getTorDaemonControl} = load(true, {StiqArti: arti});
    expect(getTorDaemonControl()).toBe(arti);
  });

  it('does NOT fall back to StiqTor when StiqArti is absent', () => {
    // THE regression guard. createTorBackend() degrades to UnavailableTorBackend here, so
    // signalling a C-tor daemon that no backend is driving would be worse than not signalling.
    const tor = {newCircuit: () => {}, setDormant: () => {}, setActive: () => {}};
    const {getTorDaemonControl} = load(true, {StiqTor: tor});
    expect(getTorDaemonControl()).toBeUndefined();
  });

  it('picks Arti even when BOTH modules are linked into the binary', () => {
    const tor = {newCircuit: () => {}};
    const arti = {newCircuit: () => {}};
    const {getTorDaemonControl} = load(true, {StiqTor: tor, StiqArti: arti});
    expect(getTorDaemonControl()).toBe(arti);
  });
});
