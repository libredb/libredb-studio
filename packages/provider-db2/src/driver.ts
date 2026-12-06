/**
 * Db2 driver seam (#786), moved from Studio's tree (src/lib/db/providers/sql/db2/driver.ts at 367669a4c).
 *
 * Everything that knows `db2-node` exists lives in this file: the import, and the narrow
 * shape the rest of the package consumes. The seam guard (tests/unit/seam-guard.test.ts) fails
 * when the driver is imported anywhere else under the package's `src/`.
 *
 * The driver is not bundled: its JavaScript loads a native addon by `require()`, which no ES
 * module bundle can carry. The package's build (build-steps.mjs) copies db2-node's own files into
 * `dist/db2-node/` beside the bundle, the addons included, and the bundle imports
 * `./db2-node/index.cjs` by that literal path, which the lock records and the import closure
 * admits. The addons a channel does not ship are pruned by its bundled step, and admission
 * admits only the addons the manifest declares under `runtime.native`.
 *
 * The import is DYNAMIC and lives in the default argument of `loadDb2Driver`, never at
 * module scope. db2-node carries eight prebuilt N-API addons, and a top-level import would
 * load one of them into Studio's process at admission, before any Db2 connection is opened.
 * The types below are written out rather than taken from the package,
 * so they name only what this provider uses and leave out two options on purpose:
 *
 * - `queryTimeout`: since 1.0.24 it cancels the statement on the server through
 *   `WLM_CANCEL_ACTIVITY` on a second session, which needs monitoring and cancel privileges a
 *   plain user may not hold, and then closes the connection. Wiring it, and `Client.cancel()`,
 *   is a change of its own (D392), measured with an unprivileged user. A transaction statement
 *   is bounded instead by `boundByClose` below, which needs no privilege.
 * - `currentSchema`: honoured since 1.0.24, and still not needed: every catalog statement binds
 *   its schema (M4), and a session schema would only change how the user's own SQL resolves.
 *
 * `securityMechanism` is named with exactly one value. db2-node 1.0.24 and later refuse to fall
 * back to the plaintext mechanism a stock `AUTHENTICATION=SERVER` server answers with, unless the
 * connection asks for it by name, so the insecure opt-in asks for `userPassword`.
 *
 * `query` takes one option, `rowMode: "array"`, and the provider's own `query()` is its one
 * caller: an object row keys by column name and keeps only the last of two columns named alike
 * (K15), an array row keeps both. The catalog reads stay on object rows, keyed by the names
 * their own statements give.
 */

import { ConnectionError, TimeoutError } from "./errors";

/** One result column as db2-node describes it. */
export interface Db2ColumnMeta {
  name: string;
  /** The driver's own spelling: `Integer`, `VarChar(50)`, `Decimal { precision: 9, scale: 2 }`. */
  typeName: string;
  /** Present only where the driver also names the Db2 type (measured: GRAPHIC and VARGRAPHIC). */
  db2TypeName?: string;
  nullable: boolean;
  precision?: number;
  scale?: number;
}

/** One statement's outcome. */
export interface Db2QueryResult {
  rows: Record<string, unknown>[];
  rowCount: number;
  columns: Db2ColumnMeta[];
  diagnostics: string[];
}

/** One statement's outcome under `rowMode: "array"`: each row holds its values in column order. */
export interface Db2ArrayQueryResult extends Omit<Db2QueryResult, "rows"> {
  rows: unknown[][];
}

/** The only query option this provider passes. */
export interface Db2ArrayRows {
  rowMode: "array";
}

/** The connection options this provider passes, and nothing it must not pass. */
export interface Db2ClientOptions {
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
  ssl?: boolean;
  rejectUnauthorized?: boolean;
  sslClientHostnameValidation?: "Basic" | "OFF";
  /** A FILE PATH to a PEM file, never the PEM text itself. */
  caCert?: string;
  /**
   * Only the plaintext mechanism (DRDA SECMEC 3), and only without TLS behind the insecure
   * opt-in. Left out, the driver uses its encrypted default.
   */
  securityMechanism?: "userPassword";
  connectTimeout?: number;
}

export interface Db2Client {
  connect(): Promise<void>;
  query(sql: string, params?: unknown[]): Promise<Db2QueryResult>;
  query(sql: string, params: unknown[] | undefined, options: Db2ArrayRows): Promise<Db2ArrayQueryResult>;
  /** Turns autocommit off on this connection until `commit()` or `rollback()`. */
  beginTransaction(): Promise<Db2Transaction>;
  close(): Promise<void>;
}

/**
 * One unit of work on one connection, as `Db2Client.beginTransaction()` opens it. The agent's check reads object rows
 * there, keyed by the names its own statements give; every other statement reads array rows.
 */
export interface Db2Transaction {
  query(sql: string, params?: unknown[]): Promise<Db2QueryResult>;
  query(sql: string, params: unknown[] | undefined, options: Db2ArrayRows): Promise<Db2ArrayQueryResult>;
  commit(): Promise<void>;
  rollback(): Promise<void>;
}

export interface Db2Driver {
  Client: new (options: Db2ClientOptions) => Db2Client;
}

/** The driver, as every failure that is about its absence names it. */
const DRIVER_PACKAGE = "db2-node";

/**
 * What db2-node's loader throws when it holds no addon file for the platform it runs on: the build keeps the loader's
 * own last refusal and replaces its fallback to a per-platform npm package with that same refusal (build-steps.mjs),
 * so this is the message.
 */
const NO_NATIVE_BINDING = "Failed to load native binding";

/** The refusal of a Db2 open in a build that does not carry the driver, or its addon for this platform. */
function driverAbsentMessage(): string {
  return (
    `Db2 is not available in this deployment: the Db2 driver's native addon for ${process.platform}-${process.arch} ` +
    "is not in this build. Use an image or a payload built for this platform, which ships it, to open Db2 connections."
  );
}

/**
 * The absence of the driver, or of its addon for this platform, told apart from every other import failure.
 *
 * NARROW ON PURPOSE: only a resolution failure that names the driver, and the loader's own refusal when it holds no
 * addon file for this platform, are translated. A corrupt addon, an addon the platform cannot load or another missing
 * module answers null and is re-raised untouched, because "not in this build" would be a false statement about
 * either.
 */
export function describeDriverAbsence(error: unknown): ConnectionError | null {
  if (!(error instanceof Error)) return null;

  if (error.message === NO_NATIVE_BINDING) return new ConnectionError(driverAbsentMessage());
  const code = (error as Error & { code?: unknown }).code;
  const unresolved =
    code === "MODULE_NOT_FOUND" || code === "ERR_MODULE_NOT_FOUND" || error.message.includes("Cannot find module");
  if (!unresolved || !error.message.includes(DRIVER_PACKAGE)) return null;

  return new ConnectionError(driverAbsentMessage());
}

/**
 * The driver import, behind a function so the absence path has a seam.
 *
 * The loader is a parameter with a default rather than a module-scope import: making a
 * real import fail is not something a test can arrange, and both arms of the catch are
 * load-bearing.
 */
export async function loadDb2Driver(
  // db2-node's index.cjs sets `module.exports` to its API object, which an ES import answers as `default`.
  load: () => Promise<Db2Driver> = async () => (await import("./db2-node/index.cjs")).default as Db2Driver,
): Promise<Db2Driver> {
  try {
    return await load();
  } catch (error) {
    const absence = describeDriverAbsence(error);
    if (absence) throw absence;
    throw error;
  }
}

/**
 * A statement's wait, bounded at `deadlineMs` by closing the connection it runs on.
 *
 * At the deadline `retire` is called, which forgets the connection and closes it without
 * waiting, and the wait ends with a `TimeoutError` whose message ends with `consequence`, what
 * closing that connection means to its caller. No server-side cancel is sent, so no privilege is
 * needed.
 *
 * Closing ends the wait, not the work. Measured on 12.1.0.0 through 1.0.25: `close()` called
 * while a statement runs returns only once that statement has ended on the server (43.9 s into a
 * cross join that ran 45.9 s), and the connection closes then; a transaction's uncommitted insert
 * was rolled back at that close. Cancelling the statement itself is D392's.
 */
export function boundByClose<T>(
  statement: Promise<T>,
  deadlineMs: number,
  retire: () => void,
  sql: string,
  consequence: string,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      retire();
      reject(
        new TimeoutError(
          `Db2 did not answer within ${deadlineMs} ms, so Studio stopped waiting and closed this statement's connection. ` +
            `The statement is not cancelled: it runs on the server until it ends, and the connection closes then. ${consequence}`,
        ),
      );
    }, deadlineMs);
    // A statement that settles after the deadline settles a promise already rejected, which is a no-op.
    statement.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}
