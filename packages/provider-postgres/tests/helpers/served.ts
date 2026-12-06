/**
 * The record as Studio's host reaches it, for the package's tests: served through the SDK's `serve` over a fake `pg`
 * driver, opened with an editor's or an agent-mode policy, and every answer and refusal read as the host reads it.
 *
 * THE FAKE DRIVER. `mock.module("pg")` replaces the driver for the whole process, so a test file that imports this
 * helper runs alone in its own process (the runner runs every file so). The package's provider is imported only after
 * the mock is in place, so the session's own client class (`NoticeKeepingClient`) extends the fake `Client`, and the
 * fake pool builds each client from the class the session's pool configuration names, as `pg-pool` does. `pg`'s type
 * parsers are the real ones, taken before the mock, since the session's parsers delegate to them.
 *
 * The fake keeps the shapes and the state the session reads: a pool that is an `EventEmitter` with its counts and its
 * `connect`, `release` and `error` events; clients that answer `query` with object rows, or with array rows under
 * `rowMode: "array"`; and each client's transaction status, which `BEGIN`, `COMMIT`, `ROLLBACK` and `END` move as
 * PostgreSQL moves it. A block a failing statement aborted refuses every later statement with `25P02` but `ROLLBACK`,
 * the way the session's maintenance probe and statement count read it, and a statement the test lists as outside the
 * grammar answers `42601` there instead. What any other statement answers is the test's (`fake.answer`); every
 * statement sent is logged, so a test asserts what reached the driver.
 */
import { EventEmitter } from "node:events";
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
import { POSTGRES_FUNCTIONS } from "../../src/overlay";
import { recordingEgress } from "./open-context";

/** One answer of a statement: its rows as records, its fields in order, and the count the server reported. */
export interface FakeResult {
  readonly rows: readonly Readonly<Record<string, unknown>>[];
  readonly fields?: readonly { readonly name: string; readonly dataTypeID?: number }[];
  readonly rowCount?: number | null;
}

/** What a statement answers: a result, one result per statement of a multi-statement text, a failure, or a hold. */
export type FakeAnswer = FakeResult | readonly FakeResult[] | { readonly fails: Error } | "hold";

/**
 * One statement a client was sent: its text, its values, whether it was named (a Parse), the client's id, and whether it
 * was sent inside a block an earlier statement aborted, where nothing but a ROLLBACK runs.
 */
export interface SentStatement {
  readonly sql: string;
  readonly params: readonly unknown[] | undefined;
  readonly named: boolean;
  readonly client: number;
  readonly aborted: boolean;
}

/** The fake driver's state, which every test resets with `resetFake`. */
export interface FakeDriver {
  /** What a statement the session sends answers, once the probes the fake models answered theirs. */
  answer: (sql: string, params: readonly unknown[] | undefined) => FakeAnswer;
  /** The role the agent profile's check reads: no forbidden capability held by default. */
  principal: Readonly<Record<string, unknown>>;
  /** Whether the routine edit's guard probe runs; a server that refuses it answers `42601`. */
  routineGuard: boolean;
  /** Statements an aborted block refuses as outside the grammar (`42601`) rather than with `25P02`. */
  readonly grammarRefused: Set<string>;
  /** The notices the server sends while a session opens, before the session's first statement. */
  startupNotices: readonly Readonly<Record<string, unknown>>[];
  /** The notices the server sends while the next statement that is no probe runs. */
  statementNotices: readonly Readonly<Record<string, unknown>>[];
  readonly sent: SentStatement[];
  readonly pools: FakePool[];
  /** Resolves with the statement once a held statement reached the driver. */
  held: Promise<string>;
}

/** A role holding none of the four capabilities the agent profile refuses. */
const LEAST_PRIVILEGE: Readonly<Record<string, unknown>> = Object.freeze({
  is_superuser: false,
  reads_server_files: false,
  writes_server_files: false,
  executes_programs: false,
});

const EMPTY: FakeResult = { rows: [], fields: [], rowCount: 0 };

let releaseHeld: (sql: string) => void = () => {};

export const fake: FakeDriver = {
  answer: () => EMPTY,
  principal: LEAST_PRIVILEGE,
  routineGuard: true,
  grammarRefused: new Set(),
  startupNotices: [],
  statementNotices: [],
  sent: [],
  pools: [],
  held: new Promise(() => {}),
};

/** Puts the fake driver back to its defaults, its logs emptied. */
export function resetFake(): void {
  fake.answer = () => EMPTY;
  fake.principal = LEAST_PRIVILEGE;
  fake.routineGuard = true;
  fake.grammarRefused.clear();
  fake.startupNotices = [];
  fake.statementNotices = [];
  fake.sent.length = 0;
  fake.pools.length = 0;
  fake.held = new Promise((resolve) => {
    releaseHeld = resolve;
  });
}

/** An error as `pg` raises a server's: its message and its SQLSTATE. */
export function serverError(message: string, code: string): Error {
  return Object.assign(new Error(message), { code });
}

/** The statements of the session's own connect probes, which the fake answers as a stock PostgreSQL 18 answers them. */
function probeAnswer(sql: string): FakeAnswer | undefined {
  if (sql.includes("AS executes_programs")) return { rows: [fake.principal] };
  // The explain probe's first form, which PostgreSQL answers, so the session asks no other (probeExplainFormat).
  if (sql === "EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) SELECT 1") return EMPTY;
  if (sql.startsWith("DO $probe$")) {
    return fake.routineGuard ? EMPTY : { fails: serverError('at or near ";": syntax error', "42601") };
  }
  if (sql.includes("current_setting('rw_implicit_flush', true)")) return { rows: [{ value: null }] };
  if (sql.includes("FROM pg_catalog.pg_type") && sql.includes("format_type")) return EMPTY;
  if (sql === "SELECT current_database() AS name") return { rows: [{ name: "app" }] };
  if (sql === "SELECT pg_backend_pid() as pid") return { rows: [{ pid: 4242 }] };
  return undefined;
}

/** Whether `sql` is a statement the session sends for itself rather than for its caller. */
function isProbe(sql: string): boolean {
  return (
    probeAnswer(sql) !== undefined ||
    sql.includes("pg_cancel_backend(") ||
    /^(BEGIN|COMMIT|ROLLBACK|SELECT 1\/0|SELECT 1|SET rw_implicit_flush = true)$/.test(sql) ||
    sql.startsWith("DISCARD ALL")
  );
}

/** One answer under `rowMode: "array"`: each row's values in its fields' order. */
function arrayRows(result: FakeResult): unknown {
  const fields =
    result.fields !== undefined && (result.fields.length > 0 || result.rows.length === 0)
      ? result.fields
      : Object.keys(result.rows[0] ?? {}).map((name) => ({ name }));
  return {
    rows: result.rows.map((row) => fields.map((field) => row[field.name])),
    fields,
    rowCount: result.rowCount ?? result.rows.length,
  };
}

/** One answer with object rows, as `pg` answers without a row mode. */
function objectRows(result: FakeResult): unknown {
  return { rows: result.rows, fields: result.fields ?? [], rowCount: result.rowCount ?? result.rows.length };
}

let clientIds = 0;

/**
 * The fake `pg.Client`: an `EventEmitter` holding one session's transaction status, which the session's own client
 * class extends. Its `processID` and `secretKey` are the BackendKeyData the wire cancel would read.
 */
export class FakeClient extends EventEmitter {
  readonly id = ++clientIds;
  readonly processID = 4242;
  readonly secretKey = 77;
  readonly host = "127.0.0.1";
  readonly port = 5432;
  status: "I" | "T" | "E" = "I";
  pool: FakePool | undefined;
  private cancelHeld: (() => void) | undefined;

  constructor(readonly clientConfig?: unknown) {
    super();
  }

  getTransactionStatus(): "I" | "T" | "E" {
    return this.status;
  }

  release(error?: Error): void {
    this.pool?.released(this, error);
  }

  /** Stops the statement this client holds, as `pg_cancel_backend` does. */
  cancel(): boolean {
    if (this.cancelHeld === undefined) return false;
    this.cancelHeld();
    this.cancelHeld = undefined;
    return true;
  }

  async query(arg: string | Readonly<Record<string, unknown>>, values?: readonly unknown[]): Promise<unknown> {
    const sql = typeof arg === "string" ? arg : String(arg.text);
    const params = typeof arg === "string" ? values : ((arg.values as readonly unknown[] | undefined) ?? values);
    const named = typeof arg !== "string" && typeof arg.name === "string";
    const array = typeof arg !== "string" && arg.rowMode === "array";
    fake.sent.push({ sql, params, named, client: this.id, aborted: this.status === "E" });
    const answer = this.answerOf(sql, params, named);
    if (answer === "hold") {
      return new Promise((_resolve, reject) => {
        this.cancelHeld = () => reject(serverError("canceling statement due to user request", "57014"));
        releaseHeld(sql);
      });
    }
    if ("fails" in answer) throw answer.fails;
    const shape = array ? arrayRows : objectRows;
    return Array.isArray(answer) ? answer.map(shape) : shape(answer as FakeResult);
  }

  private answerOf(sql: string, params: readonly unknown[] | undefined, named: boolean): FakeAnswer {
    const ending = /^\s*(COMMIT|ROLLBACK|END)\s*;?\s*$/i.test(sql);
    if (ending) {
      this.status = "I";
      return EMPTY;
    }
    if (this.status === "E") {
      return fake.grammarRefused.has(sql)
        ? { fails: serverError("syntax error", "42601") }
        : {
            fails: serverError(
              "current transaction is aborted, commands ignored until end of transaction block",
              "25P02",
            ),
          };
    }
    if (/^\s*BEGIN(\s+READ\s+ONLY)?\s*;?\s*$/i.test(sql)) {
      this.status = "T";
      return EMPTY;
    }
    if (sql === "SELECT 1/0") {
      if (this.status === "T") this.status = "E";
      return { fails: serverError("division by zero", "22012") };
    }
    if (named) return { fails: serverError("unnamed parse", "XX000") };
    if (sql.includes("pg_cancel_backend(")) {
      const stopped = fake.pools.flatMap((pool) => pool.clients).some((client) => client.cancel());
      return { rows: [{ cancelled: stopped }] };
    }
    const probe = probeAnswer(sql);
    if (probe !== undefined) return probe;
    for (const notice of fake.statementNotices) this.emit("notice", notice);
    fake.statementNotices = [];
    const answer = fake.answer(sql, params);
    if (answer !== "hold" && "fails" in answer && this.status === "T") this.status = "E";
    return answer;
  }
}

/** The pool `new pg.Pool(config)` builds: an emitter with its counts, building each client from the config's class. */
export class FakePool extends EventEmitter {
  readonly clients: FakeClient[] = [];
  readonly idle: FakeClient[] = [];
  waitingCount = 0;
  ended = false;

  constructor(readonly config: Readonly<Record<string, unknown>>) {
    super();
    fake.pools.push(this);
  }

  get totalCount(): number {
    return this.clients.length;
  }

  get idleCount(): number {
    return this.idle.length;
  }

  async connect(): Promise<FakeClient> {
    const reused = this.idle.pop();
    if (reused !== undefined) return reused;
    const ClientClass = (this.config.Client ?? FakeClient) as new (config: unknown) => FakeClient;
    const client = new ClientClass(this.config);
    client.pool = this;
    this.clients.push(client);
    for (const notice of fake.startupNotices) client.emit("notice", notice);
    this.emit("connect", client);
    return client;
  }

  released(client: FakeClient, error?: Error): void {
    this.emit("release", error, client);
    if (error !== undefined) {
      this.clients.splice(this.clients.indexOf(client), 1);
      return;
    }
    this.idle.push(client);
  }

  async end(): Promise<void> {
    this.ended = true;
  }
}

const { types: realTypes } = await import("pg");

mock.module("pg", () => {
  const Pool = function Pool(config: Readonly<Record<string, unknown>>) {
    return new FakePool(config);
  };
  return { default: { Pool, Client: FakeClient, types: realTypes }, Pool, Client: FakeClient, types: realTypes };
});

const { postgresProviderImpl } = await import("../../src/provider");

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
    env: envReader([], () => undefined),
    socketEgress: recordingEgress(),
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
    engine: "postgres",
    connectionId: "postgres-served",
    connection: { host: "db.example.test", database: "app", user: "studio", ...connection },
    egress: { blocksPrivateHosts: false, source: "default" },
    trust: { certificates: [] },
    policy,
    ...overrides,
  };
}

/**
 * The package's implementation itself, no host in front of it: for the one answer a host's own checks reach only in a
 * race, a call whose deadline passes after the host admitted it.
 */
export function implementation() {
  return postgresProviderImpl();
}

/** The served record over the package's own implementation and function table. */
export function served(): ProviderImpl<ServedHandle> {
  return serve(defineProvider(manifest, postgresProviderImpl(), POSTGRES_FUNCTIONS));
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

/** The statements sent that are not the session's own probes, its transaction control or asked in an aborted block. */
export function statementsSent(): SentStatement[] {
  return fake.sent.filter((sent) => !isProbe(sent.sql) && !sent.aborted);
}
