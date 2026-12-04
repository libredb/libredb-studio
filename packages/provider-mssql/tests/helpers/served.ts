/**
 * The record as Studio's host reaches it, for the package's tests: served through the SDK's `serve` over a fake `mssql`
 * driver, opened with an editor's or an agent-mode policy, and every answer and refusal read as the host reads it.
 *
 * THE FAKE DRIVER. `mock.module("mssql")` replaces the driver for the whole process, so a test file that imports this
 * helper runs alone in its own process (the runner runs every file so). The fake keeps the shapes the session reads:
 * a pool that is an `EventEmitter` with its counts, requests that answer `query` and `batch`, positional in array row
 * mode and keyed by name otherwise, and transactions a request may be bound to. What a statement answers is the test's
 * (`fake.answer`); every statement sent is logged with what it was bound to, so a test asserts what reached the driver.
 *
 * The agent read-only profile's session modes are modelled, not answered from a table: `SET SHOWPLAN_ALL ON` makes
 * the next statement answer its plan (`fake.plan`, one `SELECT` root by default) until `OFF`, and `SET ROWCOUNT n`
 * cuts the next statement's rows at `n`, as SQL Server does.
 */
import { EventEmitter } from "node:events";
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
import { MSSQL_FUNCTIONS } from "../../src/overlay";
import { mssqlProviderImpl } from "../../src/provider";

/** One column of a fake result: its name, and the type SQL Server declares for it where a test states one. */
export type FakeColumn = string | { readonly name: string; readonly declaration: string };

/** One result set of a fake answer: its columns and its rows, each positional under them. */
export interface FakeTable {
  readonly columns: readonly FakeColumn[];
  readonly rows: readonly (readonly unknown[])[];
}

/** What a statement answers: its result sets, the rows it changed, or an error it fails with, or a hold for a cancel. */
export type FakeAnswer =
  | { readonly sets: readonly FakeTable[]; readonly rowsAffected?: readonly number[] }
  | { readonly fails: Error }
  | "hold";

/** One statement the driver was sent: its text, its bound inputs, how it was sent and what it was bound to. */
export interface SentStatement {
  readonly sql: string;
  readonly inputs: Readonly<Record<string, unknown>>;
  readonly via: "query" | "batch";
  readonly transaction: FakeTransaction | undefined;
}

/** The fake driver's state, which every test resets with `resetFake`. */
export interface FakeDriver {
  /** What a statement the session sends answers; the default answers the connect probe and empty sets otherwise. */
  answer: (sql: string) => FakeAnswer;
  /** The plan rows a statement compiled under `SET SHOWPLAN_ALL ON` answers. */
  plan: (sql: string) => readonly Readonly<Record<string, unknown>>[];
  /** The principal the agent profile's check reads: every forbidden privilege 0 and SHOWPLAN granted by default. */
  principal: Readonly<Record<string, number>>;
  readonly sent: SentStatement[];
  readonly transactions: FakeTransaction[];
  readonly pools: FakePool[];
  /** Resolves with the statement once a held statement reached the driver. */
  held: Promise<string>;
}

const FORBIDDEN_PRIVILEGES = [
  "srv_sysadmin",
  "srv_securityadmin",
  "srv_serveradmin",
  "srv_setupadmin",
  "srv_processadmin",
  "srv_diskadmin",
  "srv_dbcreator",
  "srv_bulkadmin",
  "db_owner",
  "db_accessadmin",
  "db_securityadmin",
  "db_ddladmin",
  "db_backupoperator",
  "db_datawriter",
  "control_server",
  "bulk_operations",
] as const;

/** A principal holding none of the forbidden privileges and granted SHOWPLAN. */
export const LEAST_PRIVILEGE: Readonly<Record<string, number>> = Object.freeze({
  ...Object.fromEntries(FORBIDDEN_PRIVILEGES.map((name) => [name, 0])),
  showplan: 1,
});

let releaseHeld: (sql: string) => void = () => {};

function defaultAnswer(sql: string): FakeAnswer {
  if (sql === "SELECT 1 AS test") return { sets: [{ columns: ["test"], rows: [[1]] }] };
  return { sets: [{ columns: [], rows: [] }] };
}

export const fake: FakeDriver = {
  answer: defaultAnswer,
  plan: () => [{ Parent: 0, Type: "SELECT", StmtId: 1, StmtText: "SELECT" }],
  principal: LEAST_PRIVILEGE,
  sent: [],
  transactions: [],
  pools: [],
  held: new Promise(() => {}),
};

/** Puts the fake driver back to its defaults, its logs emptied. */
export function resetFake(): void {
  fake.answer = defaultAnswer;
  fake.plan = () => [{ Parent: 0, Type: "SELECT", StmtId: 1, StmtText: "SELECT" }];
  fake.principal = LEAST_PRIVILEGE;
  fake.sent.length = 0;
  fake.transactions.length = 0;
  fake.pools.length = 0;
  fake.held = new Promise((resolve) => {
    releaseHeld = resolve;
  });
}

/** A recordset as `mssql` builds it: positional rows under a column list in array row mode, keyed rows otherwise. */
function recordset(table: FakeTable, arrayRowMode: boolean): unknown[] {
  const columns = table.columns.map((column, index) =>
    typeof column === "string"
      ? { index, name: column }
      : { index, name: column.name, type: { declaration: column.declaration } },
  );
  if (arrayRowMode)
    return Object.assign(
      table.rows.map((row) => [...row]),
      { columns },
    );
  const rows = table.rows.map((row) => Object.fromEntries(columns.map((column) => [column.name, row[column.index]])));
  return Object.assign(rows, { columns: Object.fromEntries(columns.map((column) => [column.name, column])) });
}

/** The session modes one connection carries, which the agent profile sets and resets. */
interface SessionModes {
  showplan: boolean;
  rowcount: number;
}

class FakeRequest {
  arrayRowMode: boolean | null = null;
  private readonly inputs: Record<string, unknown> = {};
  private cancelHeld: (() => void) | undefined;

  constructor(
    private readonly modes: SessionModes,
    readonly transaction?: FakeTransaction,
  ) {}

  input(name: string, value: unknown): this {
    this.inputs[name] = value;
    return this;
  }

  query(sql: string): Promise<unknown> {
    return this.run(sql, "query");
  }

  batch(sql: string): Promise<unknown> {
    return this.run(sql, "batch");
  }

  cancel(): void {
    this.cancelHeld?.();
  }

  private async run(sql: string, via: "query" | "batch"): Promise<unknown> {
    fake.sent.push({ sql, inputs: { ...this.inputs }, via, transaction: this.transaction });
    const arrayRowMode = this.arrayRowMode === true;
    const set = /^SET (\w+) (.+)$/.exec(sql);
    if (set !== null) {
      if (set[1] === "SHOWPLAN_ALL") this.modes.showplan = set[2] === "ON";
      if (set[1] === "ROWCOUNT") this.modes.rowcount = Number(set[2]);
      return { recordset: undefined, recordsets: [], rowsAffected: [] };
    }
    if (this.modes.showplan) {
      const plan = fake.plan(sql);
      const columns = Object.keys(plan[0] ?? {});
      const table = { columns, rows: plan.map((row) => columns.map((column) => row[column])) };
      const planSet = recordset(table, false);
      return { recordset: planSet, recordsets: [planSet], rowsAffected: [] };
    }
    if (sql.includes("IS_SRVROLEMEMBER('sysadmin')")) {
      const columns = Object.keys(fake.principal);
      const principalSet = recordset(
        { columns, rows: [columns.map((column) => fake.principal[column])] },
        arrayRowMode,
      );
      return { recordset: principalSet, recordsets: [principalSet], rowsAffected: [1] };
    }
    if (sql === "SELECT 1 AS libredb_plan_mode_probe") {
      const probe = recordset({ columns: ["libredb_plan_mode_probe"], rows: [[1]] }, arrayRowMode);
      return { recordset: probe, recordsets: [probe], rowsAffected: [1] };
    }
    const answer = fake.answer(sql);
    if (answer === "hold") {
      return new Promise((_resolve, reject) => {
        this.cancelHeld = () => reject(Object.assign(new Error("Canceled."), { code: "ECANCEL" }));
        releaseHeld(sql);
      });
    }
    if ("fails" in answer) throw answer.fails;
    const cut = this.modes.rowcount;
    const sets = answer.sets.map((table) =>
      recordset(cut > 0 ? { columns: table.columns, rows: table.rows.slice(0, cut) } : table, arrayRowMode),
    );
    return {
      recordset: sets[0],
      recordsets: sets,
      rowsAffected: answer.rowsAffected ?? sets.map((rows) => rows.length),
    };
  }
}

/** A transaction over one held connection, as `new mssql.Transaction(pool)` builds it. */
export class FakeTransaction {
  readonly events: string[] = [];

  constructor(readonly pool: FakePool) {
    fake.transactions.push(this);
  }

  async begin(): Promise<void> {
    this.events.push("begin");
  }

  async commit(): Promise<void> {
    this.events.push("commit");
  }

  async rollback(): Promise<void> {
    this.events.push("rollback");
  }
}

/** The pool `new mssql.ConnectionPool(config)` builds: an emitter with its counts, its config and its close count. */
export class FakePool extends EventEmitter {
  size = 4;
  available = 3;
  pending = 1;
  closed = 0;
  /** The session modes of the pool's connection, which every request of it shares. */
  readonly modes: SessionModes = { showplan: false, rowcount: 0 };

  constructor(readonly config: unknown) {
    super();
    fake.pools.push(this);
  }

  async connect(): Promise<this> {
    return this;
  }

  async close(): Promise<void> {
    this.closed += 1;
  }

  request(): FakeRequest {
    return new FakeRequest(this.modes);
  }
}

mock.module("mssql", () => ({
  default: {
    ConnectionPool: FakePool,
    Transaction: FakeTransaction,
    Request: class extends FakeRequest {
      constructor(transaction: FakeTransaction) {
        super(transaction.pool.modes, transaction);
      }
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

/** The open context of a connection to `sql.example.test`'s `app` database, the opening's members beside it. */
export function openContext(
  policy: OpenPolicy = EDITOR,
  connection: ConnectionFieldValues = {},
  overrides: Partial<OpenContext> = {},
): OpenContext {
  return {
    ...callContext(),
    engine: "mssql",
    connectionId: "mssql-served",
    connection: { host: "sql.example.test", database: "app", user: "studio", ...connection },
    egress: { blocksPrivateHosts: false, source: "default" },
    trust: { certificates: [] },
    policy,
    ...overrides,
  };
}

/** The served record over the package's own implementation and function table. */
export function served(): ProviderImpl<ServedHandle> {
  return serve(defineProvider(manifest, mssqlProviderImpl(), MSSQL_FUNCTIONS));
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

/** The statements sent through `query` or `batch` that are not the session's own probes and modes. */
export function statementsSent(): SentStatement[] {
  return fake.sent.filter(
    (sent) =>
      sent.sql !== "SELECT 1 AS test" &&
      !sent.sql.startsWith("SET ") &&
      !sent.sql.includes("IS_SRVROLEMEMBER('sysadmin')") &&
      sent.sql !== "SELECT 1 AS libredb_plan_mode_probe",
  );
}
