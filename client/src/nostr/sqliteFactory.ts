/**
 * Persistent, encrypted event cache factory (PLAN.md Step 5 + §4).
 *
 * Wires SqliteEventStore to the native op-sqlite driver with SQLCipher encryption at rest.
 * The DB key is 32 random bytes generated on first run and held in the Keystore-backed secure
 * store, so the cache file is unreadable if the device is seized — and the key is dropped on a
 * duress wipe (see wipeEncryptedCache). When the native module is absent (jest, non-Android
 * builds) the factory returns null and the caller falls back to the in-memory store, so the
 * app still runs (just without persistence).
 */
import {SqliteEventStore, type SqliteDb} from './sqliteStore';
import type {SecureStorage} from '../keys/keystore';
import {randomBytes} from '../util/random';
import {bytesToHex} from '../util/hex';

export const DB_NAME = 'stiq-cache.db';
export const CACHE_DB_KEY_ITEM = 'stiq.cache.dbkey';

/** op-sqlite's synchronous result; `rows` shape varies by version, so we normalize it. */
interface OpSqliteResult {
  rows?: unknown[] | {_array?: unknown[]};
  rowsAffected?: number;
}
interface OpSqliteDb {
  executeSync(sql: string, params?: unknown[]): OpSqliteResult;
  delete?(): void;
  close?(): void;
}
interface OpSqliteModule {
  open(opts: {name: string; encryptionKey?: string}): OpSqliteDb;
}

/** Lazy-load op-sqlite; returns undefined when the native module isn't linked. */
function loadOpSqlite(): OpSqliteModule | undefined {
  try {
    // require (not import) so Metro/jest only touch the native module on device.
    return require('@op-engineering/op-sqlite') as OpSqliteModule;
  } catch {
    return undefined;
  }
}

/** Adapt op-sqlite's synchronous API to the SqliteDb contract SqliteEventStore expects. */
function adapt(db: OpSqliteDb): SqliteDb {
  return {
    execute(sql, params = []) {
      const res = db.executeSync(sql, params);
      const raw = res.rows;
      const _array = Array.isArray(raw) ? raw : (raw?._array ?? []);
      return {rows: {_array}, rowsAffected: res.rowsAffected ?? 0};
    },
  };
}

/** Read the existing SQLCipher key (hex), or mint and persist a fresh 256-bit one. */
export async function ensureCacheKey(storage: SecureStorage): Promise<string> {
  const existing = await storage.getItem(CACHE_DB_KEY_ITEM);
  if (existing) {
    return existing;
  }
  const key = bytesToHex(randomBytes(32));
  await storage.setItem(CACHE_DB_KEY_ITEM, key);
  return key;
}

/**
 * Open the encrypted persistent event store, or return null when op-sqlite isn't available
 * (so the app degrades to the in-memory store instead of crashing).
 */
export async function createEncryptedEventStore(
  storage: SecureStorage,
): Promise<SqliteEventStore | null> {
  const op = loadOpSqlite();
  if (!op) {
    return null;
  }
  try {
    const key = await ensureCacheKey(storage);
    const db = op.open({name: DB_NAME, encryptionKey: key});
    return new SqliteEventStore(adapt(db));
  } catch {
    return null;
  }
}

/**
 * Duress hook: drop the SQLCipher key and delete the cache file so the (encrypted) events
 * can't be recovered even forensically. Best-effort and never throws.
 */
export async function wipeEncryptedCache(storage: SecureStorage): Promise<void> {
  try {
    await storage.removeItem(CACHE_DB_KEY_ITEM);
  } catch {
    // ignore
  }
  const op = loadOpSqlite();
  if (!op) {
    return;
  }
  try {
    // Re-open is unnecessary: op-sqlite can delete a DB file by name. Open then delete to be
    // robust across versions that only expose instance-level delete().
    const db = op.open({name: DB_NAME});
    db.delete?.();
    db.close?.();
  } catch {
    // ignore — the key is already gone, so the ciphertext is unreadable regardless
  }
}
