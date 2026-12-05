/**
 * The record as Studio's host reaches it, for the package's tests: served through the SDK's `serve` over a fake
 * db2-node driver handed to the implementation's seams (`db2ProviderImpl`), opened with an editor's or the agent's
 * policy, and every answer and refusal read as the host reads it. No module is mocked: the session loads its driver
 * only through the seam, so a test file importing this helper shares nothing with another.
 *
 * THE FAKE DRIVER. Each client the session builds records its options; each statement it is sent, on the shared
 * client or inside a unit of work, is logged with the client it reached; what a statement answers is the test's
 * (`fake.answer`), by default an empty result. The agent's check statements answer no finding, so the agent user is
 * admitted unless a test answers otherwise.
 */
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
import type { CaFileSystem } from "../../src/connection";
import type {
  Db2ArrayQueryResult,
  Db2ClientOptions,
  Db2Driver,
  Db2QueryResult,
  Db2Transaction,
} from "../../src/driver";
import { DB2_FUNCTIONS } from "../../src/overlay";
import { db2ProviderImpl } from "../../src/provider";

/** One statement the driver was sent: its text, its parameters, the client it reached and whether in a unit of work. */
export interface SentStatement {
  readonly sql: string;
  readonly params: readonly unknown[] | undefined;
  readonly client: number;
  readonly inTransaction: boolean;
}

/** What a statement answers: a driver result, or an error it fails with. */
export type FakeAnswer = Db2QueryResult | { readonly fails: Error };

/** The fake driver's state, which every test resets with `resetFake`. */
export interface FakeDriver {
  answer: (sql: string, params: readonly unknown[] | undefined) => FakeAnswer;
  readonly built: Db2ClientOptions[];
  readonly sent: SentStatement[];
  /** Each unit of work's end, by client: COMMIT or ROLLBACK. */
  readonly ended: { readonly client: number; readonly word: string }[];
  readonly closed: number[];
}

/** A result of `rows` under the columns `names`, each declared by the driver's `typeName`. */
export function result(names: readonly (readonly [string, string])[], rows: readonly unknown[][]): Db2QueryResult {
  return {
    rows: rows.map((row) => Object.fromEntries(names.map(([name], index) => [name, row[index]]))),
    rowCount: rows.length,
    columns: names.map(([name, typeName]) => ({ name, typeName, nullable: true })),
    diagnostics: [],
  };
}

const EMPTY: Db2QueryResult = { rows: [], rowCount: 0, columns: [], diagnostics: [] };

export const fake: FakeDriver = {
  answer: () => EMPTY,
  built: [],
  sent: [],
  ended: [],
  closed: [],
};

export function resetFake(): void {
  fake.answer = () => EMPTY;
  fake.built.length = 0;
  fake.sent.length = 0;
  fake.ended.length = 0;
  fake.closed.length = 0;
}

/** One answer, as `rowMode: "array"` reads it where asked. */
function answered(sql: string, params: unknown[] | undefined, array: boolean): Db2QueryResult | Db2ArrayQueryResult {
  const answer = fake.answer(sql, params);
  if ("fails" in answer) throw answer.fails;
  if (!array) return answer;
  return {
    ...answer,
    rows: answer.rows.map((row) => answer.columns.map((column) => (row as Record<string, unknown>)[column.name])),
  };
}

const driver: Db2Driver = {
  Client: class {
    readonly client: number;
    constructor(options: Db2ClientOptions) {
      this.client = fake.built.length;
      fake.built.push(options);
    }
    async connect() {}
    async query(sql: string, params?: unknown[], options?: { rowMode: "array" }) {
      fake.sent.push({ sql, params, client: this.client, inTransaction: false });
      return answered(sql, params, options?.rowMode === "array") as Db2QueryResult & Db2ArrayQueryResult;
    }
    async beginTransaction(): Promise<Db2Transaction> {
      const client = this.client;
      return {
        query: async (sql: string, params?: unknown[], options?: { rowMode: "array" }) => {
          fake.sent.push({ sql, params, client, inTransaction: true });
          return answered(sql, params, options?.rowMode === "array") as Db2QueryResult & Db2ArrayQueryResult;
        },
        commit: async () => {
          fake.ended.push({ client, word: "COMMIT" });
        },
        rollback: async () => {
          fake.ended.push({ client, word: "ROLLBACK" });
        },
      };
    }
    async close() {
      fake.closed.push(this.client);
    }
  } as unknown as Db2Driver["Client"],
};

/** A CA file system that writes nothing. */
const CA_FILES: CaFileSystem = {
  mkdtemp: async (prefix) => `${prefix}served`,
  writeFile: async () => {},
  rm: async () => {},
};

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
  };
}

/** The open context of a TLS connection to `db2.example.test`'s TESTDB, the opening's members beside it. */
export function openContext(
  policy: OpenPolicy = EDITOR,
  connection: ConnectionFieldValues = {},
  overrides: Partial<OpenContext> = {},
): OpenContext {
  return {
    ...callContext(),
    engine: "db2",
    connectionId: "db2-served",
    connection: { host: "db2.example.test", port: 50001, database: "TESTDB", user: "studio", ...connection },
    tls: { mode: "require" },
    egress: { blocksPrivateHosts: false, source: "default" },
    trust: { certificates: [] },
    policy,
    ...overrides,
  };
}

/** The served record over the package's own implementation, its driver the fake, and its function table. */
export function served(): ProviderImpl<ServedHandle> {
  return serve(
    defineProvider(
      manifest,
      db2ProviderImpl({ loadDriver: async () => driver, caFileSystem: CA_FILES }),
      DB2_FUNCTIONS,
    ),
  );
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
    answer.results.map(async (source) => {
      const fields = source.columns.map((column) => column.name);
      const batch = await source.next({ maxRows: 100_000, maxBytes: 64 * 1024 * 1024, measure: encodedRowBytes });
      return {
        columns: source.columns,
        rows: batch.rows.map((row) => Object.fromEntries(fields.map((name, i) => [name, row[i]]))),
        rowCount: source.rowCount,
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
