import {LockController} from './controller';
import {AutoLock} from './autolock';
import {PinVault} from './pin';
import {InMemorySecureStorage} from '../keys/keystore';

const identityHash = async (d: Uint8Array) => d;

async function setup() {
  const pins = new PinVault(new InMemorySecureStorage(), identityHash);
  await pins.setPins('1234', '9999');
  const autolock = new AutoLock(60_000);
  const onDuress = jest.fn(async () => undefined);
  const controller = new LockController(pins, autolock, onDuress);
  return {controller, autolock, onDuress};
}

describe('LockController', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('unlocks on the standard PIN without wiping', async () => {
    const {controller, autolock, onDuress} = await setup();
    expect(await controller.submitPin('1234')).toBe('unlocked');
    expect(autolock.getState()).toBe('unlocked');
    expect(onDuress).not.toHaveBeenCalled();
  });

  it('wipes then unlocks on the duress PIN', async () => {
    const {controller, autolock, onDuress} = await setup();
    expect(await controller.submitPin('9999')).toBe('wiped');
    expect(onDuress).toHaveBeenCalledTimes(1);
    // Indistinguishable from a normal unlock: the app opens either way.
    expect(autolock.getState()).toBe('unlocked');
  });

  it('rejects an invalid PIN and stays locked', async () => {
    const {controller, autolock, onDuress} = await setup();
    expect(await controller.submitPin('0000')).toBe('rejected');
    expect(autolock.getState()).toBe('locked');
    expect(onDuress).not.toHaveBeenCalled();
  });
});
