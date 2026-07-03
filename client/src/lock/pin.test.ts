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

  // --- Session cache (audit item 8): fewer keystore reads, no probing an absent duress slot ---

  /** Counts getItem calls per key so we can assert the cache short-circuits keystore reads. */
  class CountingStorage extends InMemorySecureStorage {
    readonly reads: Record<string, number> = {};
    override async getItem(key: string): Promise<string | null> {
      this.reads[key] = (this.reads[key] ?? 0) + 1;
      return super.getItem(key);
    }
  }

  it('does not re-read the keystore or re-probe the duress slot on repeated attempts', async () => {
    const storage = new CountingStorage();
    const vault = new PinVault(storage, identityHash);
    await vault.setPins('1234'); // standard only — NO duress slot configured
    const base = {...storage.reads};

    // Three wrong attempts + one correct: only the FIRST attempt should read each slot from the
    // keystore; the rest serve from the session cache. The absent duress slot is read at most once.
    await vault.verify('0000');
    await vault.verify('1111');
    await vault.verify('2222');
    expect(await vault.verify('1234')).toBe('standard');

    const stdReads = (storage.reads['stiq.pin.standard'] ?? 0) - (base['stiq.pin.standard'] ?? 0);
    const durReads = (storage.reads['stiq.pin.duress'] ?? 0) - (base['stiq.pin.duress'] ?? 0);
    expect(stdReads).toBe(1); // read once, then cached across all four attempts
    expect(durReads).toBe(1); // absent duress slot probed once, not once-per-attempt
  });

  it('still verifies correctly and does not verify a rotated-away PIN (cache invalidated on setPins)', async () => {
    const vault = new PinVault(new CountingStorage(), identityHash);
    await vault.setPins('1234', '9999');
    expect(await vault.verify('1234')).toBe('standard');

    await vault.setPins('5678'); // rotate: new standard, duress removed
    expect(await vault.verify('1234')).toBe('invalid'); // old PIN must no longer unlock
    expect(await vault.verify('9999')).toBe('invalid'); // removed duress must no longer classify
    expect(await vault.verify('5678')).toBe('standard'); // new PIN unlocks
  });

  it('forgetCached() forces a fresh keystore read on the next attempt', async () => {
    const storage = new CountingStorage();
    const vault = new PinVault(storage, identityHash);
    await vault.setPins('1234');
    await vault.verify('1234'); // populates the cache
    const afterFirst = storage.reads['stiq.pin.standard'] ?? 0;

    await vault.verify('1234'); // cached — no new read
    expect(storage.reads['stiq.pin.standard']).toBe(afterFirst);

    vault.forgetCached();
    await vault.verify('1234'); // cache dropped — one fresh read
    expect(storage.reads['stiq.pin.standard']).toBe(afterFirst + 1);
  });
});
