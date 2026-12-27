/**
 * The store's tables as documents, for a store that has no schema of its own: a collection per table and a document per
 * row, under the names and with the columns of the SQL stores (docs/STORAGE.md), so the row readers beside this module
 * read them all.
 *
 * A row's id is its key, as in `accounts:ada@example.com`, or the JSON text of the list where the key is two columns, as
 * in `user_storage:["ada@example.com","history"]`: the text escapes what could run from one column into the next. What
 * the SQL stores leave to their schema is refused here, at every write: a key or a unique value another row has, and a
 * null in a column that takes none. Rows that belong together are removed together by whoever removes them.
 */
import { catalog, doc, type Doc, type DocCollection, type Store, type Transaction } from "@libredb/libredb";
import type { AccountRow } from "./account-row";
import type { OwnerClaimRow } from "./owner-claim-row";
import type { PasskeyRow } from "./passkey-row";
import type { ProviderPlanRow, ProviderSetVersionRow, ReplicaRow } from "./provider-set-row";
import type { SettingsVersionRow } from "./types";

type Column<Row> = keyof Row & string;

/** What names a row of a table, and what the table refuses. */
interface TableRules<Row> {
  /** The columns whose values together name a row. */
  readonly key: readonly Column<Row>[];
  /** The columns that may hold null. */
  readonly nullable?: readonly Column<Row>[];
  /** The columns in which no two rows have one value. */
  readonly unique?: readonly Column<Row>[];
  /** The rows `unique` is about; all of them when it is left out. */
  readonly uniqueAmong?: (row: Row) => boolean;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** `tx` as LibreDB's collections take a store; over the database itself, each of their calls would be a transaction. */
function inside(tx: Transaction): Store {
  return { transact: (run) => run(tx) };
}

export class DocumentTable<Row extends object> {
  constructor(
    readonly name: string,
    private readonly rules: TableRules<Row>,
  ) {}

  private documents(tx: Transaction): DocCollection {
    return doc(inside(tx), this.name);
  }

  /** No row has one that is not well-formed: no UTF-8 text holds a lone surrogate, and the library refuses the write. */
  private id(key: readonly string[]): string {
    return key.length === 1 ? key[0] : JSON.stringify(key);
  }

  private idOf(row: Row): string {
    return this.id(this.rules.key.map((column) => String(row[column])));
  }

  /** The row that `key` names, by the values of its key columns. */
  get(tx: Transaction, ...key: string[]): Row | undefined {
    const id = this.id(key);
    return id.isWellFormed() ? (this.documents(tx).get(id) as Row | undefined) : undefined;
  }

  /** Every row, in the byte order of the ids. */
  rows(tx: Transaction): Row[] {
    return Array.from(this.documents(tx).all(), (entry) => entry.doc as Row);
  }

  /**
   * The key of every row, or of every row whose first of two key columns is `first`. It reads the keys alone, which the
   * collection has no call for: a row of `user_storage` can be long, and a scan of the collection parses each one.
   */
  *keys(tx: Transaction, first?: string): Generator<string[]> {
    const prefix = first === undefined ? "" : `${JSON.stringify([first]).slice(0, -1)},`;
    const start = encoder.encode(`${this.name}:${prefix}`);
    // No UTF-8 text has the byte 0xff, so this is past every key with the prefix.
    const end = Uint8Array.of(...start, 0xff);
    for (const entry of tx.getRange(start, end)) {
      const id = decoder.decode(entry.key).slice(this.name.length + 1);
      yield this.rules.key.length === 1 ? [id] : (JSON.parse(id) as string[]);
    }
  }

  /** Adds a row under a key the table does not have. */
  insert(tx: Transaction, row: Row): void {
    if (this.documents(tx).get(this.idOf(row)) !== undefined) throw this.notUnique(this.rules.key);
    this.put(tx, row);
  }

  /**
   * Adds a row, or writes it over the one its key names. A column that `row` does not have keeps its value, as under the
   * UPDATE of a SQL store that does not name it: a later Studio may have added it, and this one goes on from its store.
   */
  put(tx: Transaction, row: Row): void {
    const { nullable = [], unique = [], uniqueAmong = () => true } = this.rules;
    for (const [column, value] of Object.entries(row)) {
      if ((value === null || value === undefined) && !(nullable as readonly string[]).includes(column)) {
        throw new Error(`NOT NULL constraint failed: ${this.name}.${column}`);
      }
    }
    if (unique.length > 0 && uniqueAmong(row)) {
      const others = this.rows(tx).filter((other) => this.idOf(other) !== this.idOf(row) && uniqueAmong(other));
      const taken = unique.find((column) => others.some((other) => other[column] === row[column]));
      if (taken !== undefined) throw this.notUnique([taken]);
    }
    const documents = this.documents(tx);
    documents.put(this.idOf(row), { ...documents.get(this.idOf(row)), ...(row as unknown as Doc) });
  }

  /** Removes the row that `key` names; whether there was one. */
  delete(tx: Transaction, ...key: string[]): boolean {
    const id = this.id(key);
    return id.isWellFormed() && this.documents(tx).delete(id).changed > 0;
  }

  /** Removes every row `gone` answers true for; how many there were. */
  deleteWhere(tx: Transaction, gone: (row: Row) => boolean): number {
    const rows = this.rows(tx).filter(gone);
    for (const row of rows) this.documents(tx).delete(this.idOf(row));
    return rows.length;
  }

  /** The error in SQLite's words, by which src/lib/local-accounts.ts knows an account that exists. */
  private notUnique(columns: readonly string[]): Error {
    return new Error(`UNIQUE constraint failed: ${columns.map((column) => `${this.name}.${column}`).join(", ")}`);
  }
}

/** The row with `values` in `columns`, a column list as a SELECT has it, in the same order. */
export function rowOf<Row>(columns: string, values: readonly unknown[]): Row {
  return Object.fromEntries(columns.split(", ").map((column, index) => [column, values[index]])) as Row;
}

/** `rows` in ascending order of `columns`, a column list as an ORDER BY has it. */
export function sorted<Row>(rows: readonly Row[], columns: string): Row[] {
  const order = columns.split(", ") as (keyof Row)[];
  return rows.toSorted((a, b) => {
    const column = order.find((each) => a[each] !== b[each]);
    if (column === undefined) return 0;
    return a[column] < b[column] ? -1 : 1;
  });
}

export const STORAGE_META = new DocumentTable<{ key: string; value: string; updated_at: string }>("storage_meta", {
  key: ["key"],
});

/** `data` is the collection's JSON text, as in the SQL stores: it is handed over and compared as it was written. */
export const USER_STORAGE = new DocumentTable<{
  user_id: string;
  collection: string;
  data: string;
  updated_at: string;
}>("user_storage", { key: ["user_id", "collection"] });

export const ACCOUNTS = new DocumentTable<AccountRow>("accounts", {
  key: ["email"],
  nullable: ["totp_secret", "totp_pending"],
});

export const PASSKEY_USERS = new DocumentTable<{ account_email: string; user_handle: string; created_at: string }>(
  "passkey_users",
  { key: ["account_email"], unique: ["user_handle"] },
);

export const PASSKEY_CREDENTIALS = new DocumentTable<PasskeyRow>("passkey_credentials", {
  key: ["id"],
  nullable: ["last_used_at"],
  unique: ["credential_id"],
});

export const PASSKEY_SPENT_CHALLENGES = new DocumentTable<{ challenge_hash: string; expires_at: string }>(
  "passkey_spent_challenges",
  { key: ["challenge_hash"] },
);

export const PROVIDER_SET_VERSIONS = new DocumentTable<ProviderSetVersionRow>("provider_set_versions", {
  key: ["version"],
});

export const PROVIDER_SET_PLANS = new DocumentTable<ProviderPlanRow>("provider_set_plans", { key: ["id"] });

export const PROVIDER_REPLICAS = new DocumentTable<ReplicaRow>("provider_replicas", {
  key: ["replica"],
  nullable: ["running_version", "running_digest", "detail"],
});

/** An earlier key moves to one subject, and a subject takes one earlier key. */
export const OWNER_CLAIMS = new DocumentTable<OwnerClaimRow>("storage_owner_claims", {
  key: ["legacy_key", "subject"],
  nullable: ["blocked_reason", "decided_at", "decided_by"],
  unique: ["legacy_key", "subject"],
  uniqueAmong: (row) => row.state === "moved",
});

export const SETTINGS_VERSIONS = new DocumentTable<SettingsVersionRow>("settings_versions", { key: ["version"] });

export const SETTINGS_SECRETS = new DocumentTable<{ name: string; sealed: string }>("settings_secrets", {
  key: ["name"],
});

/** Every table of the store. */
export const STORE_TABLES = [
  STORAGE_META,
  USER_STORAGE,
  ACCOUNTS,
  PASSKEY_USERS,
  PASSKEY_CREDENTIALS,
  PASSKEY_SPENT_CHALLENGES,
  PROVIDER_SET_VERSIONS,
  PROVIDER_SET_PLANS,
  PROVIDER_REPLICAS,
  OWNER_CLAIMS,
  SETTINGS_VERSIONS,
  SETTINGS_SECRETS,
] as const;

/** Whether no row was ever written to the store: LibreDB notes a collection with its first document, for good. */
export function neverWritten(tx: Transaction): boolean {
  const written = catalog(inside(tx));
  return STORE_TABLES.every((table) => !written.has(table.name));
}
