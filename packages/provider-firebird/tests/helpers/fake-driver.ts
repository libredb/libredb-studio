/**
 * A stand-in for node-firebird's public surface, as src/driver.ts reads it: `pool(max, options)`, an attachment's
 * transaction, a statement prepared in it with its output description, its execute, its counted fetch and its drop.
 * A test installs it with `mock.module("node-firebird", ...)` before the record's open loads the driver, states each
 * statement's result by its text, and reads back what the package asked of the driver: every statement prepared, the
 * count of every fetch, the drops, the commits and the rollbacks.
 */
import type { FirebirdColumn } from "../../src/driver";
import { VERSION_STATEMENT } from "../../src/session";

/** A statement's result as the fake server answers it. */
export interface FakeResult {
  /** The server's statement type: 1 a cursor, 2 an INSERT, 8 a procedure. */
  readonly type: number;
  readonly output: readonly FirebirdColumn[];
  readonly rows: readonly (readonly unknown[])[];
}

/** What the package asked of the fake driver, in order. */
export interface FakeLog {
  readonly options: Record<string, unknown>[];
  readonly prepared: string[];
  readonly params: unknown[][];
  /** Each fetch, as the statement's text and the count it asked for. */
  readonly fetches: { readonly statement: string; readonly count: number }[];
  readonly drops: string[];
  readonly ends: ("commit" | "rollback")[];
  readonly detaches: number[];
}

/** A column of the output description, of `type`, named `alias`. */
export function described(alias: string, type: number, fields: Partial<FirebirdColumn> = {}): FirebirdColumn {
  return { type, subType: 0, scale: 0, length: 0, nullable: true, alias, ...fields };
}

/** The version the fake server answers for its system context. */
export const FAKE_VERSION = "5.0.4";

/**
 * The fake driver module over `results`, by statement text, and the log it writes. The version read the open makes is
 * answered by the fake itself; a statement no entry names is refused as the server refuses an unknown table.
 */
export function fakeDriver(results: ReadonlyMap<string, FakeResult>): {
  readonly module: object;
  readonly log: FakeLog;
} {
  const log: FakeLog = { options: [], prepared: [], params: [], fetches: [], drops: [], ends: [], detaches: [] };
  let attachments = 0;
  const resultOf = (statement: string): FakeResult => {
    if (statement === VERSION_STATEMENT) {
      return { type: 1, output: [described("RDB$GET_CONTEXT", 448)], rows: [[FAKE_VERSION]] };
    }
    const result = results.get(statement);
    if (result === undefined) {
      throw Object.assign(new Error(`Table unknown: ${statement}`), { gdscode: 335544580, gdsparams: [] });
    }
    return result;
  };
  const transaction = {
    async newStatementAsync(statement: string) {
      log.prepared.push(statement);
      const result = resultOf(statement);
      let position = 0;
      return {
        type: result.type,
        output: result.output,
        input: [],
        async executeAsync(_transaction: unknown, params: unknown[] = []) {
          log.params.push(params);
          return result.type === 8 ? { data: result.rows } : undefined;
        },
        async fetchAsync(_transaction: unknown, count: number) {
          log.fetches.push({ statement, count });
          const data = result.rows.slice(position, position + count);
          position += data.length;
          return { data, fetched: position >= result.rows.length };
        },
        async dropAsync() {
          log.drops.push(statement);
        },
      };
    },
    async commitAsync() {
      log.ends.push("commit");
    },
    async rollbackAsync() {
      log.ends.push("rollback");
    },
  };
  const driver = {
    pool(_max: number, options: Record<string, unknown>) {
      log.options.push(options);
      return {
        async getAsync() {
          const attachment = ++attachments;
          return {
            async transactionAsync() {
              return transaction;
            },
            async detachAsync() {
              log.detaches.push(attachment);
            },
          };
        },
        async destroyAsync() {},
      };
    },
  };
  return { module: driver, log };
}
