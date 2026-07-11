import {torActive, torDormant} from './dormancy';

describe('tor dormancy wrappers', () => {
  it('torDormant() calls the injected setDormant exactly once', () => {
    const setDormant = jest.fn();
    const setActive = jest.fn();
    torDormant({setDormant, setActive});
    expect(setDormant).toHaveBeenCalledTimes(1);
    // Only the dormant transition fires — active is left untouched.
    expect(setActive).not.toHaveBeenCalled();
  });

  it('torActive() calls the injected setActive exactly once', () => {
    const setDormant = jest.fn();
    const setActive = jest.fn();
    torActive({setDormant, setActive});
    expect(setActive).toHaveBeenCalledTimes(1);
    expect(setDormant).not.toHaveBeenCalled();
  });

  it('no-ops (no throw) when the injected native object is undefined', () => {
    expect(() => torDormant(undefined)).not.toThrow();
    expect(() => torActive(undefined)).not.toThrow();
  });

  it('no-ops (no throw) when the native object lacks the method', () => {
    expect(() => torDormant({})).not.toThrow();
    expect(() => torActive({})).not.toThrow();
  });

  it('no-ops (no throw) when a present method throws', () => {
    const boom = () => {
      throw new Error('control socket unavailable');
    };
    expect(() => torDormant({setDormant: boom})).not.toThrow();
    expect(() => torActive({setActive: boom})).not.toThrow();
  });

  it('no-ops with the default param when the native module is absent (jest/non-Android)', () => {
    // NativeModules.StiqTor is undefined under jest, so the default-arg path must be a safe no-op.
    expect(() => torDormant()).not.toThrow();
    expect(() => torActive()).not.toThrow();
  });
});
