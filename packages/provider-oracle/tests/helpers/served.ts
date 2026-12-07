/**
 * The record as Studio's host reaches it, for the package's tests: served through the SDK's `serve` over a fake
 * `oracledb` driver, opened with an editor's or an agent-mode policy, and every answer and refusal read as the host
 * reads it.
 *
 * THE FAKE DRIVER. `mock.module("oracledb")` replaces the driver for the whole process, so a test file that imports this
 * helper runs alone in its own process (the runner runs every file so). The fake keeps the shapes the session reads: a
 * pool with its counts whose connections, like the standalone ones `oracledb.getConnection` opens, answer `execute`
 * with keyed rows and their metadata, or with a result set read in batches, and `break`, `commit`, `rollback` and
 * `close`. What a statement answers is the test's (`fake.answer`); every statement sent is logged with the connection
 * it was sent on and its options, so a test asserts what reached the driver.
 *
 * The agent user's check is modelled, not answered from a table: `SYS.USER_USERS` answers the user `AGENT` with
 * `fake.readOnly` as its READ_ONLY (YES by default), and every other statement of the check answers no row, which is a
 * user the check admits.
 */
import { mock } from "bun:test";
import type { EnvDeclaration } from "@libredb/provider-sdk/manifest";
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
import { AGENT_PRINCIPAL_STATEMENTS } from "../../src/agent-read";
import { ORACLE_FUNCTIONS } from "../../src/overlay";
import { oracleProviderImpl } from "../../src/provider";

/** One column of a fake result: its name, and the type the driver reports for it where a test states one. */
export type FakeColumn = string | { readonly name: string; readonly dbTypeName: string };

/** A fake result set: its columns and its rows, each positional under them. */
export interface FakeTable {
  readonly columns: readonly FakeColumn[];
  readonly rows: readonly (readonly unknown[])[];
}

/** What a statement answers: a result set, the rows it changed, an error it fails with, or a hold for a break. */
export type FakeAnswer =
  | { readonly table: FakeTable }
  | { readonly rowsAffected: number }
  | { readonly fails: Error }
  | "hold";

/** One statement the driver was sent: its text, its binds, its options and the connection it was sent on. */
export interface SentStatement {
  readonly sql: string;
  readonly binds: unknown;
  readonly options: Readonly<Record<string, unknown>>;
  readonly connection: FakeConnection;
}

/** The fake driver's state, which every test resets with `resetFake`. */
export interface FakeDriver {
  /** What a statement the session sends answers; the default answers no row. */
  answer: (sql: string) => FakeAnswer;
  /** The agent user's READ_ONLY, as `SYS.USER_USERS` answers it. */
  readOnly: "YES" | "NO";
  readonly sent: SentStatement[];
  readonly pools: FakePool[];
  readonly poolAttributes: Readonly<Record<string, unknown>>[];
  /** Every connection opened by `oracledb.getConnection`, outside any pool. */
  readonly standalone: FakeConnection[];
  /** Resolves with the statement once a held statement reached the driver. */
  held: Promise<string>;
}

let releaseHeld: (sql: string) => void = () => {};

function defaultAnswer(): FakeAnswer {
  return { table: { columns: [], rows: [] } };
}

export const fake: FakeDriver = {
  answer: defaultAnswer,
  readOnly: "YES",
  sent: [],
  pools: [],
  poolAttributes: [],
  standalone: [],
  held: new Promise(() => {}),
};

/** Puts the fake driver back to its defaults, its logs emptied. */
export function resetFake(): void {
  fake.answer = defaultAnswer;
  fake.readOnly = "YES";
  fake.sent.length = 0;
  fake.pools.length = 0;
  fake.poolAttributes.length = 0;
  fake.standalone.length = 0;
  fake.held = new Promise((resolve) => {
    releaseHeld = resolve;
  });
}

/** The driver's answer to one statement: keyed rows and their metadata for a result set, else the rows it changed. */
function driverResult(table: FakeTable): { rows: Record<string, unknown>[]; metaData: Record<string, unknown>[] } {
  const metaData = table.columns.map((column) =>
    typeof column === "string" ? { name: column } : { name: column.name, dbTypeName: column.dbTypeName },
  );
  const rows = table.rows.map((row) => Object.fromEntries(metaData.map((column, index) => [column.name, row[index]])));
  return { rows, metaData };
}

const PRINCIPAL_CHECK = new Set<string>(Object.values(AGENT_PRINCIPAL_STATEMENTS));

/** A connection, from a pool or standalone: its statements, its commits, rollbacks, breaks and closes. */
export class FakeConnection {
  readonly events: string[] = [];
  callTimeout = 0;
  private breakHeld: (() => void) | undefined;

  constructor(readonly origin: "pool" | "standalone") {}

  async execute(sql: string, binds: unknown = [], options: Record<string, unknown> = {}): Promise<unknown> {
    fake.sent.push({ sql, binds, options, connection: this });
    if (sql === AGENT_PRINCIPAL_STATEMENTS.readOnly) {
      return driverResult({ columns: ["USERNAME", "READ_ONLY"], rows: [["AGENT", fake.readOnly]] });
    }
    if (PRINCIPAL_CHECK.has(sql) || sql === "SET TRANSACTION READ ONLY") return { rows: [], metaData: [] };
    const answer = fake.answer(sql);
    if (answer === "hold") {
      return new Promise((_resolve, reject) => {
        this.breakHeld = () =>
          reject(Object.assign(new Error("ORA-01013: user requested cancel of current operation"), { errorNum: 1013 }));
        releaseHeld(sql);
      });
    }
    if ("fails" in answer) throw answer.fails;
    if ("rowsAffected" in answer) return { rowsAffected: answer.rowsAffected };
    const result = driverResult(answer.table);
    if (options.resultSet !== true) return result;
    let at = 0;
    return {
      metaData: result.metaData,
      resultSet: {
        getRows: async (count: number) => {
          const batch = result.rows.slice(at, at + count);
          at += batch.length;
          return batch;
        },
        close: async () => {
          this.events.push("resultSet.close");
        },
      },
    };
  }

  async break(): Promise<void> {
    this.events.push("break");
    this.breakHeld?.();
  }

  async commit(): Promise<void> {
    this.events.push("commit");
  }

  async rollback(): Promise<void> {
    this.events.push("rollback");
  }

  async close(): Promise<void> {
    this.events.push("close");
  }
}

/** The pool `oracledb.createPool(attributes)` builds: its counts, its connections and its close drain times. */
export class FakePool {
  connectionsOpen = 4;
  connectionsInUse = 1;
  readonly connections: FakeConnection[] = [];
  readonly closes: unknown[] = [];

  async getConnection(): Promise<FakeConnection> {
    const connection = new FakeConnection("pool");
    this.connections.push(connection);
    return connection;
  }

  async close(drainTime: unknown): Promise<void> {
    this.closes.push(drainTime);
  }
}

/** The driver's sparse VECTOR value, which the session tells apart by `instanceof`; no test answers one. */
class SparseVector {
  constructor(
    readonly numDimensions: number,
    readonly indices: Uint32Array,
    readonly values: Float64Array,
  ) {}
}

/** A type identity of the driver, compared by reference only. */
function dbType(num: number, name: string) {
  return Object.freeze({ num, name });
}

mock.module("oracledb", () => ({
  default: {
    OUT_FORMAT_OBJECT: 4002,
    STRING: 2001,
    BUFFER: 2005,
    DB_TYPE_CLOB: dbType(112, "DB_TYPE_CLOB"),
    DB_TYPE_NCLOB: dbType(1112, "DB_TYPE_NCLOB"),
    DB_TYPE_BLOB: dbType(113, "DB_TYPE_BLOB"),
    DB_TYPE_INTERVAL_YM: dbType(2016, "DB_TYPE_INTERVAL_YM"),
    DB_TYPE_INTERVAL_DS: dbType(2015, "DB_TYPE_INTERVAL_DS"),
    DB_TYPE_DATE: dbType(2011, "DB_TYPE_DATE"),
    DB_TYPE_TIMESTAMP: dbType(2012, "DB_TYPE_TIMESTAMP"),
    DB_TYPE_BFILE: dbType(2020, "DB_TYPE_BFILE"),
    DB_TYPE_CURSOR: dbType(2021, "DB_TYPE_CURSOR"),
    DB_TYPE_OBJECT: dbType(2023, "DB_TYPE_OBJECT"),
    DB_TYPE_VECTOR: dbType(2033, "DB_TYPE_VECTOR"),
    SparseVector,
    createPool: async (attributes: Record<string, unknown>) => {
      fake.poolAttributes.push(attributes);
      const pool = new FakePool();
      fake.pools.push(pool);
      return pool;
    },
    getConnection: async () => {
      const connection = new FakeConnection("standalone");
      fake.standalone.push(connection);
      return connection;
    },
  },
}));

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

export function callContext(deadlineMs = 60_000): CallContext {
  return {
    deadline: Date.now() + deadlineMs,
    signal: AbortSignal.timeout(deadlineMs),
    // The environment the manifest declares, none of it set: Thin mode.
    env: envReader(manifest.runtime.env as readonly EnvDeclaration[], () => undefined),
  };
}

/** The open context of a connection to `ora.example.test`'s `FREEPDB1` service, the opening's members beside it. */
export function openContext(
  policy: OpenPolicy = EDITOR,
  connection: ConnectionFieldValues = {},
  overrides: Partial<OpenContext> = {},
): OpenContext {
  return {
    ...callContext(),
    engine: "oracle",
    connectionId: "oracle-served",
    connection: { host: "ora.example.test", serviceName: "FREEPDB1", user: "studio", ...connection },
    egress: { blocksPrivateHosts: false, source: "default" },
    trust: { certificates: [] },
    policy,
    ...overrides,
  };
}

/** The served record over the package's own implementation and function table. */
export function served(): ProviderImpl<ServedHandle> {
  return serve(defineProvider(manifest, oracleProviderImpl(), ORACLE_FUNCTIONS));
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

/** The statements sent that are not the agent user's check or its READ ONLY transaction. */
export function statementsSent(): SentStatement[] {
  return fake.sent.filter((sent) => !PRINCIPAL_CHECK.has(sent.sql) && sent.sql !== "SET TRANSACTION READ ONLY");
}
