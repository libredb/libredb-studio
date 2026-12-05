/**
 * The record as Studio's host reaches it, for the package's tests: served through the SDK's `serve` over a fake
 * `mysql2/promise` driver, opened with an editor's or an agent-mode policy, and every answer and refusal read as the
 * host reads it.
 *
 * THE FAKE DRIVER. `mock.module("mysql2/promise")` replaces the driver for the whole process, so a test file that
 * imports this helper runs alone in its own process (the runner runs every file so). The fake keeps the shapes the
 * session reads: `createPool` answering a pool with `getConnection`, `query`, `execute`, `on` and `end`; connections
 * with a thread id that answer `query` and `execute` as `[rows, fields]`, positional rows under `rowsAsArray` and keyed
 * rows otherwise, an OK packet as a header object, and a `CALL`'s sets followed by its header; and, on the read-only
 * pool (the one built with `multipleStatements: false`), the callback core's streamed `query` the agent's read is
 * counted through. What a statement answers is the test's (`fake.answer`); every statement is logged with how it was
 * sent and on which thread, so a test asserts what reached the driver.
 *
 * The server state the session reads is modelled, not answered from a table: `BEGIN` opens a transaction on its
 * connection, and a statement the server commits implicitly (`CREATE`, `ALTER`, `DROP`) ends it, each OK packet
 * carrying `SERVER_STATUS_IN_TRANS` while one is open; `KILL QUERY n` interrupts the statement held on thread `n`
 * with MySQL's 1317.
 */
import { Readable } from "node:stream";
import type { LookupFunction } from "node:net";
import { mock } from "bun:test";
import {
  type CallContext,
  type ConnectionFieldValues,
  defineProvider,
  encodedRowBytes,
  envReader,
  type ExecuteAnswer,
  type OpenContext,
  type OpenPolicy,
  type ProviderImpl,
} from "@libredb/provider-sdk/calls";
import { PROVIDER_ERROR_KEY } from "@libredb/provider-sdk/errors";
import { type ServedHandle, serve } from "@libredb/provider-sdk/testing";
import manifest from "../../libredb-provider.json" with { type: "json" };
import { MYSQL_FUNCTIONS } from "../../src/overlay";
import { mysqlProviderImpl } from "../../src/provider";

/** One column of a fake result: its name, and the protocol type code mysql2 reports for it where a test states one. */
export type FakeColumn = string | { readonly name: string; readonly columnType: number };

/** One result set of a fake answer: its columns and its rows, each positional under them. */
export interface FakeTable {
  readonly columns: readonly FakeColumn[];
  readonly rows: readonly (readonly unknown[])[];
}

/** An OK packet: the rows a statement changed, and the status flags the server sent with it. */
export interface FakeHeader {
  readonly affectedRows?: number;
}

/**
 * What a statement answers: one result set, a `CALL`'s sets and its OK packet, an OK packet alone, an error it fails
 * with, or a hold that only a `KILL QUERY` of its thread ends.
 */
export type FakeAnswer =
  | FakeTable
  | { readonly sets: readonly FakeTable[]; readonly header?: FakeHeader }
  | { readonly header: FakeHeader }
  | { readonly fails: Error }
  | "hold";

/** One statement the driver was sent: its text, its bound values, how it was sent, which pool and which thread. */
export interface SentStatement {
  readonly sql: string;
  readonly params: readonly unknown[] | undefined;
  readonly via: "query" | "execute" | "stream";
  readonly pool: "main" | "read-only";
  readonly thread: number | undefined;
}

/** The fake driver's state, which every test resets with `resetFake`. */
export interface FakeDriver {
  /** What a statement the session sends answers; the default answers the connect probes and empty answers otherwise. */
  answer: (sql: string) => FakeAnswer;
  /** What `SHOW GRANTS` answers, one line per grant. */
  grants: readonly string[];
  /** What `SELECT VERSION()` answers. */
  version: string;
  readonly sent: SentStatement[];
  readonly pools: FakePool[];
  /** The connections the read-only pool handed out, in order. */
  readonly readOnlyConnections: FakeConnection[];
  /** Resolves with the statement once a held statement reached the driver. */
  held: Promise<string>;
}

/** A principal granted SELECT on the application's database and nothing else. */
const LEAST_PRIVILEGE_GRANTS: readonly string[] = Object.freeze([
  "GRANT USAGE ON *.* TO `agent`@`%`",
  "GRANT SELECT ON `app`.* TO `agent`@`%`",
]);

/** `SERVER_STATUS_IN_TRANS` and `SERVER_STATUS_AUTOCOMMIT`, the two status bits an OK packet carries. */
const IN_TRANS = 1;
const AUTOCOMMIT = 2;

/** The statements MySQL commits implicitly which the fake models: the DDL a SANDBOX test sends. */
const COMMITS_IMPLICITLY = /^\s*(CREATE|ALTER|DROP)\b/i;

let releaseHeld: (sql: string) => void = () => {};
let nextThread = 100;

function defaultAnswer(sql: string): FakeAnswer {
  if (/^\s*(SELECT|SHOW|WITH|EXPLAIN|CALL)\b/i.test(sql)) return { columns: [], rows: [] };
  return { header: { affectedRows: 0 } };
}

export const fake: FakeDriver = {
  answer: defaultAnswer,
  grants: LEAST_PRIVILEGE_GRANTS,
  version: "26.7.0",
  sent: [],
  pools: [],
  readOnlyConnections: [],
  held: new Promise(() => {}),
};

/** Puts the fake driver back to its defaults, its logs emptied. */
export function resetFake(): void {
  fake.answer = defaultAnswer;
  fake.grants = LEAST_PRIVILEGE_GRANTS;
  fake.version = "26.7.0";
  fake.sent.length = 0;
  fake.pools.length = 0;
  fake.readOnlyConnections.length = 0;
  fake.held = new Promise((resolve) => {
    releaseHeld = resolve;
  });
}

/** A statement as mysql2 takes it: its text, or the options object carrying it and `rowsAsArray`. */
type Statement = string | { readonly sql: string; readonly rowsAsArray?: boolean };

/** The fields mysql2 reports for `table`. */
function fieldsOf(table: FakeTable): Record<string, unknown>[] {
  return table.columns.map((column) =>
    typeof column === "string" ? { name: column } : { name: column.name, columnType: column.columnType },
  );
}

/** The rows of `table` as mysql2 answers them: positional under `rowsAsArray`, keyed by column name otherwise. */
function rowsOf(table: FakeTable, rowsAsArray: boolean): unknown[] {
  if (rowsAsArray) return table.rows.map((row) => [...row]);
  const names = fieldsOf(table).map((field) => field.name as string);
  return table.rows.map((row) => Object.fromEntries(names.map((name, index) => [name, row[index]])));
}

/** A connection a pool hands out: a thread id, the transaction it holds, and what it is answering now. */
export class FakeConnection {
  readonly threadId = nextThread++;
  inTransaction = false;
  destroyed = false;
  released = 0;
  /** Interrupts the statement this connection is holding, as a KILL QUERY of its thread does. */
  interrupt: (() => void) | undefined;
  /** mysql2's callback connection under the promise one: its `query` with no callback is a streaming command. */
  readonly connection = {
    query: (statement: Statement) => this.streamingCommand(statement),
  };

  constructor(readonly pool: FakePool) {}

  /** The OK packet of a statement on this connection, its status the transaction state after it. */
  private header(affectedRows = 0): Record<string, unknown> {
    return { affectedRows, serverStatus: (this.inTransaction ? IN_TRANS : 0) | AUTOCOMMIT };
  }

  /** Answers `statement` as mysql2 does, logging it first. */
  async answer(statement: Statement, params: unknown[] | undefined, via: "query" | "execute"): Promise<unknown> {
    const sql = typeof statement === "string" ? statement : statement.sql;
    const rowsAsArray = typeof statement !== "string" && statement.rowsAsArray === true;
    fake.sent.push({ sql, params, via, pool: this.pool.kind, thread: this.threadId });
    if (this.destroyed) throw new Error("The connection is destroyed (fake)");
    const trimmed = sql.trim();
    if (/^(BEGIN|START TRANSACTION)$/i.test(trimmed)) {
      this.inTransaction = true;
      return [this.header(), undefined];
    }
    if (/^(COMMIT|ROLLBACK)$/i.test(trimmed)) {
      this.inTransaction = false;
      return [this.header(), undefined];
    }
    if (trimmed === "SELECT VERSION() AS version") return [[{ version: fake.version }], [{ name: "version" }]];
    if (trimmed === "SHOW GRANTS") {
      return [fake.grants.map((line) => ({ "Grants for agent@%": line })), [{ name: "Grants for agent@%" }]];
    }
    const kill = /^KILL QUERY (\d+)$/.exec(trimmed);
    if (kill !== null) {
      this.pool.interruptThread(Number(kill[1]));
      return [this.header(), undefined];
    }
    if (this.inTransaction && COMMITS_IMPLICITLY.test(sql)) this.inTransaction = false;
    const answer = fake.answer(sql);
    if (answer === "hold") {
      return new Promise((_resolve, reject) => {
        this.interrupt = () =>
          reject(
            Object.assign(new Error("Query execution was interrupted"), {
              errno: 1317,
              code: "ER_QUERY_INTERRUPTED",
              sqlState: "70100",
            }),
          );
        releaseHeld(sql);
      });
    }
    if ("fails" in answer) throw answer.fails;
    if ("header" in answer && !("sets" in answer)) return [this.header(answer.header.affectedRows), undefined];
    if ("sets" in answer) {
      return [
        [...answer.sets.map((table) => rowsOf(table, rowsAsArray)), this.header(answer.header?.affectedRows)],
        [...answer.sets.map(fieldsOf), undefined],
      ];
    }
    return [rowsOf(answer, rowsAsArray), fieldsOf(answer)];
  }

  query(statement: Statement, params?: unknown[]): Promise<unknown> {
    return this.answer(statement, params, "query");
  }

  execute(statement: Statement, params?: unknown[]): Promise<unknown> {
    return this.answer(statement, params, "execute");
  }

  async commit(): Promise<void> {
    await this.query("COMMIT");
  }

  async rollback(): Promise<void> {
    await this.query("ROLLBACK");
  }

  release(): void {
    this.released += 1;
  }

  destroy(): void {
    this.destroyed = true;
  }

  /** The streaming command of the callback core: its `fields` event, then its rows read through `stream()`. */
  private streamingCommand(statement: Statement) {
    const sql = typeof statement === "string" ? statement : statement.sql;
    const answer = fake.answer(sql);
    fake.sent.push({ sql, params: undefined, via: "stream", pool: this.pool.kind, thread: this.threadId });
    const listeners: ((fields: unknown) => void)[] = [];
    const command = {
      on(event: string, listener: (fields: unknown) => void) {
        if (event === "fields") listeners.push(listener);
        return command;
      },
      stream: () =>
        new Readable({
          objectMode: true,
          read() {
            if (answer === "hold" || "header" in answer || "sets" in answer) {
              this.destroy(new Error("the fake streams one result set only"));
              return;
            }
            if ("fails" in answer) {
              this.destroy(answer.fails);
              return;
            }
            for (const listener of listeners) listener(fieldsOf(answer));
            for (const row of rowsOf(answer, true)) this.push(row);
            this.push(null);
          },
        }),
    };
    return command;
  }
}

/** The pool `createPool(config)` builds: the main pool, or the read-only one, told apart by its configuration. */
export class FakePool {
  readonly kind: "main" | "read-only";
  ended = 0;
  readonly listeners: string[] = [];
  readonly connections: FakeConnection[] = [];

  constructor(readonly config: Record<string, unknown>) {
    this.kind = config.multipleStatements === false ? "read-only" : "main";
    fake.pools.push(this);
  }

  async getConnection(): Promise<FakeConnection> {
    const connection = new FakeConnection(this);
    this.connections.push(connection);
    if (this.kind === "read-only") fake.readOnlyConnections.push(connection);
    return connection;
  }

  /** A statement sent on the pool itself, on a connection of its own. */
  async query(statement: Statement, params?: unknown[]): Promise<unknown> {
    return (await this.getConnection()).query(statement, params);
  }

  async execute(statement: Statement, params?: unknown[]): Promise<unknown> {
    return (await this.getConnection()).execute(statement, params);
  }

  on(event: string): this {
    this.listeners.push(event);
    return this;
  }

  async end(): Promise<void> {
    this.ended += 1;
  }

  /** Interrupts the statement held on thread `thread` of any pool, as the server's KILL QUERY does. */
  interruptThread(thread: number): void {
    for (const pool of fake.pools) {
      for (const connection of pool.connections) {
        if (connection.threadId === thread) connection.interrupt?.();
      }
    }
  }
}

const createPool = (config: Record<string, unknown>) => new FakePool(config);

mock.module("mysql2/promise", () => ({ default: { createPool }, createPool }));

export const EDITOR: OpenPolicy = {
  readOnly: false,
  sendsStatements: true,
  allowExternalFileAccess: false,
  refuseWrites: false,
  managed: false,
  literalSeedFile: false,
};

/** The agent read-only profile's statement session: read-only and sent statements. */
export const AGENT_STATEMENTS: OpenPolicy = { ...EDITOR, readOnly: true, sendsStatements: true };

/** The agent's read-only metadata session: read-only and sent no statement but the ones Studio composed. */
export const AGENT_METADATA: OpenPolicy = { ...EDITOR, readOnly: true, sendsStatements: false };

/** A stand-in egress service: every lookup answers the loopback address, and no socket is dialled by the fake. */
const LOOPBACK_EGRESS = {
  lookup: (): LookupFunction =>
    ((_hostname: string, _options: unknown, callback: (...args: unknown[]) => void) =>
      callback(null, "127.0.0.1", 4)) as unknown as LookupFunction,
};

export function callContext(deadlineMs = 60_000): CallContext {
  return {
    deadline: Date.now() + deadlineMs,
    signal: AbortSignal.timeout(deadlineMs),
    env: envReader([], () => undefined),
    socketEgress: LOOPBACK_EGRESS,
  };
}

/** The open context of a connection to `db.example.test`'s `app` database, the opening's members beside it. */
export function openContext(
  policy: OpenPolicy = EDITOR,
  connection: ConnectionFieldValues = {},
  overrides: Partial<OpenContext> = {},
): OpenContext {
  return {
    ...callContext(),
    engine: "mysql",
    connectionId: "mysql-served",
    connection: { host: "db.example.test", database: "app", user: "studio", ...connection },
    egress: { blocksPrivateHosts: false, source: "default" },
    trust: { certificates: [] },
    policy,
    ...overrides,
  };
}

/** The served record over the package's own implementation and function table. */
export function served(): ProviderImpl<ServedHandle> {
  return serve(defineProvider(manifest, mysqlProviderImpl(), MYSQL_FUNCTIONS));
}

/** A served session opened with `policy`. */
export async function opened(policy: OpenPolicy = EDITOR) {
  const provider = served();
  const answer = await provider.open(openContext(policy));
  return { provider, handle: answer.handle, answer };
}

/** Each result of an execute answer: its columns, its rows keyed by column and its row count. */
export async function resultsOf(answer: ExecuteAnswer) {
  return Promise.all(
    answer.results.map(async (result) => {
      const fields = result.columns.map((column) => column.name);
      const batch = await result.next({ maxRows: 100_000, maxBytes: 64 * 1024 * 1024, measure: encodedRowBytes });
      return {
        columns: result.columns,
        rows: batch.rows.map((row) => Object.fromEntries(fields.map((name, i) => [name, row[i]]))),
        rowCount: result.rowCount,
      };
    }),
  );
}

/** What a call rejected with. */
export async function rejection(promise: Promise<unknown> | undefined): Promise<unknown> {
  if (promise === undefined) throw new Error("the call is not served");
  return promise.then(
    (answer) => {
      throw new Error(`expected a refusal, got ${JSON.stringify(answer)}`);
    },
    (error: unknown) => error,
  );
}

/** The kind, the message and the deny code of a refusal, as the host reads them: the record's own property alone. */
export function refusalOf(error: unknown): {
  readonly kind: unknown;
  readonly message: string;
  readonly reasonCode: unknown;
} {
  if (!(error instanceof Error)) throw new Error(`expected an Error, got ${String(error)}`);
  const record = Object.getOwnPropertyDescriptor(error, PROVIDER_ERROR_KEY)?.value as
    | { readonly kind?: unknown; readonly reasonCode?: unknown }
    | undefined;
  return { kind: record?.kind, message: error.message, reasonCode: record?.reasonCode };
}

/** The connect probes the session sends on its first connection, which a test of a later call leaves out. */
const PROBE = [
  /^EXPLAIN /,
  /^SELECT VERSION\(\) AS version$/,
  /^SELECT @@version_comment AS version_comment$/,
  /libredb_maintenance_probe_/,
  /^SELECT '\u{1F600}' AS probe$/u,
  /^SELECT \? AS bound$/,
  /^SELECT DATABASE\(\) AS name$/,
];

/** The statements sent after the open, the connect probes left out. */
export function statementsSent(): SentStatement[] {
  return fake.sent.filter((sent) => !PROBE.some((probe) => probe.test(sent.sql.trim())));
}
