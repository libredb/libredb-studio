/**
 * The lease of the transactions `POST /api/db/transaction` holds open, read apart from their records' query events: the
 * key of the process's store of records, the lease, the owner key, and whether a transaction is held under a key. The
 * records themselves, their events and every write to the store are src/lib/api/transaction-ownership.ts's, which
 * keeps them in the store under `TRANSACTION_RECORDS_KEY`; this module only reads that store, so a module that must
 * reach neither query events nor governance, by value or by type, can ask whether a transaction is held. The provider
 * factory asks it (`holdsTransaction`) before it closes a catalog session of a server-level connection for another
 * (`getOrCreateCatalogSession` in src/lib/db/factory.ts), and the factory is part of the published package and of the
 * VS Code extension's backend, which run outside Next.
 *
 * The records live in a global under this registered symbol, one map per process, because the governance loader that
 * tears down a revoked user's providers runs in another bundle than the route that claims them
 * (src/lib/db/owner-removal.ts).
 */

/** See the "owner never comes back" note of src/lib/api/transaction-ownership.ts: this is `TX_TIMEOUT_MS`, measured. */
export const OWNERSHIP_IDLE_MS = 5 * 60 * 1000;

/** The registered symbol the process's store of transaction records lives under, on `globalThis`. */
export const TRANSACTION_RECORDS_KEY = Symbol.for("libredb-studio.transaction-owners");

/** What the lease reads of a record: when its owner last acted on it, and whether a schema migration runs under it. */
interface TransactionLease {
  readonly lastActiveAt: number;
  readonly migrating: boolean;
}

/**
 * Whether `owner`'s lease has lapsed: `OWNERSHIP_IDLE_MS` since the owner last acted. The lease of a record a schema
 * migration holds does not lapse while the migration runs: Studio itself is acting on it, and the deadline of each of
 * the migration's calls bounds how long that lasts.
 */
export function leaseLapsed(owner: TransactionLease): boolean {
  return !owner.migrating && Date.now() - owner.lastActiveAt >= OWNERSHIP_IDLE_MS;
}

/**
 * A transaction's owner key: per database on a server-level connection, whose databases each hold one (#1530), and
 * under governance per owner, the identity provider subject whose own provider holds it
 * (docs/GOVERNANCE.md#per-user-providers). Without an owner the key is byte-identical to the key before owners existed.
 */
export function transactionKey(connectionId: string, catalog?: string, owner?: string): string {
  if (owner !== undefined) return JSON.stringify([connectionId, catalog ?? null, owner]);
  return catalog === undefined ? connectionId : JSON.stringify([connectionId, catalog]);
}

/**
 * Whether a transaction is held under `key`: the store holds a record there whose lease has not lapsed. A read only:
 * a lapsed record is left for `transactionOwner` (src/lib/api/transaction-ownership.ts) to release and record on its
 * next read, and a store no record was ever claimed into holds none.
 */
export function holdsTransaction(key: string): boolean {
  const store = (globalThis as { [TRANSACTION_RECORDS_KEY]?: ReadonlyMap<string, TransactionLease> })[
    TRANSACTION_RECORDS_KEY
  ];
  const owner = store?.get(key);
  return owner !== undefined && !leaseLapsed(owner);
}
