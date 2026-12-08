/**
 * The seam to the driver, node-firebird 2.21.0: the only module of the package that imports it
 * (tests/unit/seam-guard.test.ts holds that), reached only through ./session, which the record imports on the first
 * open, so importing the package's entry loads no driver (build-steps.mjs holds that on the bundle).
 *
 * It states the narrow shape the rest of the package reads and nothing more, every member one the driver's published
 * declarations (`lib/**\/*.d.ts`, reachable through its `exports`) declare public: the pool `pool(max, options)`
 * answers, an attachment's transaction, a statement prepared in it with its output and input descriptions, its
 * execute, its fetch of a counted batch and its drop. No member whose name starts with `_` is read, and never an
 * attachment's `connection`.
 *
 * The options handed to the driver are built by ./connection from a fixed key list (`FirebirdOptions`), so a member
 * that loads code (`native`, `embedded`, `nativeLibrary`) or reads a local file (`messageFile`, `dbCryptConfig`) can
 * never reach the driver, whatever the connection holds.
 */
import { pool, type SupportedCharacterSet } from "node-firebird";

/** A character set the driver declares it reads (`SupportedCharacterSet`). */
export type FirebirdCharset = SupportedCharacterSet;

/**
 * The options the package hands the driver, the only keys it ever sets: the server's address (a checked address
 * literal, never a name: ./connection), the database path or alias, the credentials and role, the connection's
 * character set, exact numerics as strings, text BLOBs as text, and SRP-256 as the authentication plugin.
 */
export interface FirebirdOptions {
  readonly host: string;
  readonly port: number;
  readonly database: string;
  readonly user: string;
  readonly password: string;
  readonly role?: string;
  readonly encoding: FirebirdCharset;
  readonly numericMode: "string";
  readonly blobAsText: true;
  readonly pluginName: "Srp256";
}

/** One column of a prepared statement's output or one of its parameters, as the driver described it. */
export interface FirebirdColumn {
  readonly type: number;
  readonly subType: number;
  readonly scale: number;
  readonly length: number;
  readonly nullable: boolean;
  readonly field?: string;
  readonly relation?: string;
  readonly alias?: string;
}

/** A batch the driver fetched: the rows, each an array positional under the output, and whether the cursor is done. */
export interface FetchedBatch {
  readonly rows: readonly (readonly unknown[])[];
  readonly done: boolean;
}

/** A statement prepared in a transaction. */
export interface FirebirdStatement {
  /** The statement's type as the server reported it, one of the driver's `isc_info_sql_stmt_*` values. */
  readonly type: number;
  readonly output: readonly FirebirdColumn[];
  readonly input: readonly FirebirdColumn[];
  /** Executes the statement with `params`, positional, and answers the rows of a singleton result (EXECUTE PROCEDURE). */
  execute(params: readonly unknown[]): Promise<readonly (readonly unknown[])[]>;
  /** Fetches at most `count` rows of the statement's open cursor. */
  fetch(count: number): Promise<FetchedBatch>;
  /** Frees the statement on the server, its cursor with it. */
  drop(): Promise<void>;
}

/** A transaction of one attachment. */
export interface FirebirdTransaction {
  prepare(statement: string): Promise<FirebirdStatement>;
  commit(): Promise<void>;
  rollback(): Promise<void>;
}

/** One attachment the pool lent. */
export interface FirebirdAttachment {
  startTransaction(options: { readonly readOnly: boolean }): Promise<FirebirdTransaction>;
  /** Hands the attachment back to the pool. */
  release(): Promise<void>;
}

/** The pool of attachments one session holds. */
export interface FirebirdPool {
  acquire(): Promise<FirebirdAttachment>;
  destroy(): Promise<void>;
}

/** The driver's statement types the package reads: a cursor's, a cursor's taken for update, and a procedure's. */
export const STATEMENT_TYPES = Object.freeze({ select: 1, execProcedure: 8, selectForUpdate: 12 });

/** The shape the driver's `fetch` answers: rows positional where `asObject` is not set, and whether it read the end. */
interface DriverFetch {
  readonly data?: readonly (readonly unknown[])[];
  readonly fetched: boolean;
}

/** The members of the driver's statement the seam reads, each declared public by lib/wire/statement.d.ts. */
interface DriverStatement {
  readonly type: number;
  readonly output: readonly FirebirdColumn[];
  readonly input: readonly FirebirdColumn[];
  executeAsync(transaction: unknown, params?: unknown[]): Promise<unknown>;
  fetchAsync(transaction: unknown, count: number): Promise<DriverFetch>;
  dropAsync(): Promise<void>;
}

/** The members of the driver's transaction the seam reads, each declared public by lib/types.d.ts. */
interface DriverTransaction {
  newStatementAsync(query: string): Promise<DriverStatement>;
  commitAsync(): Promise<void>;
  rollbackAsync(): Promise<void>;
}

/** The members of the driver's database the seam reads, each declared public by lib/types.d.ts. */
interface DriverDatabase {
  transactionAsync(options: { readonly readOnly: boolean }): Promise<DriverTransaction>;
  detachAsync(): Promise<void>;
}

/** The rows a singleton execute answered: the driver's `{ data }` record holds them, positional. */
function singletonRows(answer: unknown): readonly (readonly unknown[])[] {
  if (typeof answer !== "object" || answer === null || !("data" in answer)) return [];
  const data = (answer as { data?: unknown }).data;
  return Array.isArray(data) ? (data as (readonly unknown[])[]) : [];
}

function statementOf(transaction: DriverTransaction, statement: DriverStatement): FirebirdStatement {
  return {
    type: statement.type,
    output: statement.output,
    input: statement.input,
    execute: async (params) => singletonRows(await statement.executeAsync(transaction, [...params])),
    fetch: async (count) => {
      const answer = await statement.fetchAsync(transaction, count);
      return { rows: answer.data ?? [], done: answer.fetched };
    },
    drop: () => statement.dropAsync(),
  };
}

function transactionOf(transaction: DriverTransaction): FirebirdTransaction {
  return {
    prepare: async (statement) => statementOf(transaction, await transaction.newStatementAsync(statement)),
    commit: () => transaction.commitAsync(),
    rollback: () => transaction.rollbackAsync(),
  };
}

/**
 * The pool of at most `max` attachments over `options`: each attachment the pool dials is attached with exactly these
 * options, so every one dials the same checked address.
 */
export function openPool(options: FirebirdOptions, max: number): FirebirdPool {
  const attachments = pool(max, { ...options });
  return {
    acquire: async () => {
      const database = (await attachments.getAsync()) as unknown as DriverDatabase;
      return {
        startTransaction: async (transactionOptions) =>
          transactionOf(await database.transactionAsync({ readOnly: transactionOptions.readOnly })),
        release: () => database.detachAsync(),
      };
    },
    destroy: () => attachments.destroyAsync(),
  };
}
