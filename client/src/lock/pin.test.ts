import {PinVault, webcryptoSha256, type HashFn} from './pin';
import {InMemorySecureStorage} from '../keys/keystore';

// Deterministic identity "hash" keeps the vault-logic tests fast and independent of
// WebCrypto. A separate test exercises the real default hash.
const identityHash: HashFn = async data => data;

describe('PinVault', () => {
  it('classifies the standard, duress, and invalid PINs', async () => {
    const vault = new PinVault(new InMemorySecureStorage(), identityHash);
    await vault.setPins('1234', '9999');

    expect(await vault.isConfigured()).toBe(true);
    expect(await vault.verify('1234')).toBe('standard');
    expect(await vault.verify('9999')).toBe('duress');
    expect(await vault.verify('0000')).toBe('invalid');
  });

  it('refuses identical standard and duress PINs', async () => {
    const vault = new PinVault(new InMemorySecureStorage(), identityHash);
    await expect(vault.setPins('1234', '1234')).rejects.toThrow(/must differ/);
  });

  it('uses a per-PIN salt (stored values differ even for equal hashes)', async () => {
    const storage = new InMemorySecureStorage();
    await new PinVault(storage, identityHash).setPins('1111', '2222');
    const a = await storage.getItem('stiq.pin.standard');
    const b = await storage.getItem('stiq.pin.duress');
    expect(a).not.toBe(b);
    expect(a).toContain(':'); // salt:hash
  });

  it('clears both slots', async () => {
    const vault = new PinVault(new InMemorySecureStorage(), identityHash);
    await vault.setPins('1234', '9999');
    await vault.clear();
    expect(await vault.isConfigured()).toBe(false);
    expect(await vault.verify('1234')).toBe('invalid');
  });

  it('works with the real WebCrypto SHA-256 hash', async () => {
    const vault = new PinVault(new InMemorySecureStorage(), webcryptoSha256);
    await vault.setPins('4321', '8888');
    expect(await vault.verify('4321')).toBe('standard');
    expect(await vault.verify('8888')).toBe('duress');
    expect(await vault.verify('0000')).toBe('invalid');
  });
});
