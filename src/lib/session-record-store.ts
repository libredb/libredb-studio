/**
 * A bounded, expiring store for session records. Each authentication mode supplies its own global symbol, so separately
 * bundled server routes share that mode's records without sharing them with another mode.
 */
export interface SessionRecordStoreOptions<T extends object, SessionKey> {
  readonly key: symbol;
  /** The most records the store holds in all: a whole number of at least 1. */
  readonly maxRecords: number;
  /** The most records the store holds for one user: a whole number of at least 1. */
  readonly maxRecordsPerUser: number;
  readonly userId: (record: T) => string;
  readonly expiresAtMs: (record: T) => number;
  readonly isBound: (record: T, session: SessionKey) => boolean;
}

export interface SessionRecordStoreLimits {
  readonly maxRecords?: number;
  readonly maxRecordsPerUser?: number;
}

export interface SessionRecordStore<T extends object, SessionKey> {
  store(handle: string, record: T, nowMs?: number): void;
  get(handle: string, session: SessionKey, nowMs?: number): T | null;
  delete(handle: string): boolean;
  reset(limits?: SessionRecordStoreLimits): void;
}

interface StoredRecord<T extends object> {
  readonly value: T;
  readonly userId: string;
  readonly expiresAtMs: number;
}

interface StoreState<T extends object> {
  maxRecords: number;
  maxRecordsPerUser: number;
  readonly records: Map<string, StoredRecord<T>>;
}

type StoreHolder<T extends object> = Record<symbol, StoreState<T> | undefined>;

/**
 * `value`, a limit named `name`, where it is a whole number of at least 1.
 *
 * @throws {RangeError} Naming the limit and the value, for any other number: a store bounded by none would never
 * evict, and one bounded by less than 1 could never store.
 */
function recordLimit(name: keyof SessionRecordStoreLimits, value: number): number {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new RangeError(`${name} must be a whole number of at least 1, not ${value}.`);
  }
  return value;
}

/**
 * Creates a process-local store backed by `globalThis`. The key must be stable across server bundles and unique per
 * authentication mode.
 *
 * A store at its limit drops expired records first, then the oldest records of the user it is storing for, then the
 * oldest written. `get` answers a copy of the stored record, so no caller can change what another one reads.
 *
 * @throws {RangeError} Where `maxRecords` or `maxRecordsPerUser` is not a whole number of at least 1; `reset` refuses
 * the same limits and keeps the ones it had.
 */
export function createBoundedSessionRecordStore<T extends object, SessionKey>(
  options: SessionRecordStoreOptions<T, SessionKey>,
): SessionRecordStore<T, SessionKey> {
  const limits = {
    maxRecords: recordLimit("maxRecords", options.maxRecords),
    maxRecordsPerUser: recordLimit("maxRecordsPerUser", options.maxRecordsPerUser),
  };

  function state(): StoreState<T> {
    const holder = globalThis as StoreHolder<T>;
    return (holder[options.key] ??= { ...limits, records: new Map() });
  }

  return {
    store(handle, record, nowMs = Date.now()): void {
      const current = state();
      const snapshot = { ...record };
      const userId = options.userId(snapshot);
      const expiresAtMs = options.expiresAtMs(snapshot);
      current.records.delete(handle);
      if (current.records.size >= current.maxRecords) {
        for (const [stored, storedRecord] of current.records) {
          if (storedRecord.expiresAtMs <= nowMs) current.records.delete(stored);
        }
      }
      // Map order is insertion order, so the first entries are the oldest.
      const ofUser = [...current.records].filter(([, storedRecord]) => storedRecord.userId === userId);
      for (const [stored] of ofUser.slice(0, Math.max(0, ofUser.length - current.maxRecordsPerUser + 1))) {
        current.records.delete(stored);
      }
      for (const stored of current.records.keys()) {
        if (current.records.size < current.maxRecords) break;
        current.records.delete(stored);
      }
      current.records.set(handle, { value: snapshot, userId, expiresAtMs });
    },

    get(handle, session, nowMs = Date.now()): T | null {
      const current = state();
      const record = current.records.get(handle);
      if (record === undefined) return null;
      if (record.expiresAtMs <= nowMs) {
        current.records.delete(handle);
        return null;
      }
      return options.isBound(record.value, session) ? { ...record.value } : null;
    },

    delete(handle): boolean {
      return state().records.delete(handle);
    },

    reset(next): void {
      const maxRecords = recordLimit("maxRecords", next?.maxRecords ?? limits.maxRecords);
      const maxRecordsPerUser = recordLimit("maxRecordsPerUser", next?.maxRecordsPerUser ?? limits.maxRecordsPerUser);
      const current = state();
      current.records.clear();
      current.maxRecords = maxRecords;
      current.maxRecordsPerUser = maxRecordsPerUser;
    },
  };
}
