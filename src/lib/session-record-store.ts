/**
 * A bounded, expiring store for session records. Each authentication mode supplies its own global symbol, so separately
 * bundled server routes share that mode's records without sharing them with another mode.
 */
export interface SessionRecordStoreOptions<T extends object, SessionKey> {
  readonly key: symbol;
  readonly maxRecords: number;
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
  readonly createdAtMs: number;
  readonly expiresAtMs: number;
}

interface StoreState<T extends object> {
  maxRecords: number;
  maxRecordsPerUser: number;
  readonly records: Map<string, StoredRecord<T>>;
}

type StoreHolder<T extends object> = Record<symbol, StoreState<T> | undefined>;

/**
 * Creates a process-local store backed by `globalThis`. The key must be stable across server bundles and unique per
 * authentication mode.
 */
export function createBoundedSessionRecordStore<T extends object, SessionKey>(
  options: SessionRecordStoreOptions<T, SessionKey>,
): SessionRecordStore<T, SessionKey> {
  function state(): StoreState<T> {
    const holder = globalThis as unknown as StoreHolder<T>;
    holder[options.key] ??= {
      maxRecords: options.maxRecords,
      maxRecordsPerUser: options.maxRecordsPerUser,
      records: new Map(),
    };
    return holder[options.key]!;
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
      while (current.records.size >= current.maxRecords) current.records.delete(current.records.keys().next().value!);
      current.records.set(handle, { value: snapshot, userId, createdAtMs: nowMs, expiresAtMs });
    },

    get(handle, session, nowMs = Date.now()): T | null {
      const current = state();
      const record = current.records.get(handle);
      if (record === undefined) return null;
      if (record.expiresAtMs <= nowMs) {
        current.records.delete(handle);
        return null;
      }
      return options.isBound(record.value, session) ? record.value : null;
    },

    delete(handle): boolean {
      return state().records.delete(handle);
    },

    reset(limits): void {
      const current = state();
      current.records.clear();
      current.maxRecords = limits?.maxRecords ?? options.maxRecords;
      current.maxRecordsPerUser = limits?.maxRecordsPerUser ?? options.maxRecordsPerUser;
    },
  };
}
