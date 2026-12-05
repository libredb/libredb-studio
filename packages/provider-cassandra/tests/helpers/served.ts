/**
 * The record as Studio's host reaches it, for the package's tests: served through the SDK's `serve` over a stand-in
 * transport, opened with an editor's or an agent-mode policy, and every answer and refusal read as the host reads it.
 *
 * THE STAND-IN TRANSPORT. The record takes the transports its sessions connect through as seams
 * (`cassandraProviderImpl`), so no module is mocked: every transport the record makes is a `StandInTransport`, which
 * answers each statement from `stand.answer` and logs it with the options it was sent with. The default answers are a
 * healthy Apache Cassandra 5.0.9 holding the `system_views` keyspace, whose connection's role holds only SELECT on the
 * connection's keyspace and whose server refuses the role a DROP as Unauthorized, so the agent profile's check passes
 * unless a test changes an answer.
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
import { CASSANDRA_AGENT_RELEASE_CQL, cassandraAgentStatements } from "../../src/agent-boundary";
import {
  CASSANDRA_CACHE_CQL,
  CASSANDRA_CLIENT_COUNT_CQL,
  CASSANDRA_IDENTITY_CQL,
  CASSANDRA_RUNNING_QUERY_CQL,
  CASSANDRA_VIRTUAL_KEYSPACE_CQL,
  cassandraIndexCountCql,
  cassandraTableCountCql,
} from "../../src/introspect";
import { SCYLLA_IDENTITY_CQL } from "../../src/objects";
import { CASSANDRA_FUNCTIONS } from "../../src/overlay";
import { cassandraProviderImpl } from "../../src/provider";
import {
  type CassandraExecuteOptions,
  type CassandraQueryResult,
  type CassandraTransport,
  CassandraTransportError,
} from "../../src/transport";

/** The keyspace and the role of the connection every served open names. */
export const KEYSPACE = "app";
export const ROLE = "studio";

/** What a statement answers: a result, or a failure it is refused with. */
export type StandInAnswer = CassandraQueryResult | CassandraTransportError;

/** One statement a stand-in transport was sent, with its options and the transport it was sent on. */
export interface SentStatement {
  readonly cql: string;
  readonly options: CassandraExecuteOptions;
  readonly transport: StandInTransport;
}

/** A result of `rows` under `fieldNames`, every column a text column, on the server's last page. */
export function rowsResult(
  fieldNames: readonly string[],
  rows: readonly Record<string, unknown>[],
): CassandraQueryResult {
  return {
    rows: rows.map((row) => ({ ...row })),
    fieldNames: [...fieldNames],
    columnTypes: Object.fromEntries(fieldNames.map((name) => [name, "text"])),
    pageState: null,
  };
}

/** The server's refusal of a statement, by category, with the protocol code the server gives it. */
export function refused(message: string, category: CassandraTransportError["category"]): CassandraTransportError {
  const codes: Partial<Record<CassandraTransportError["category"], number>> = {
    syntax: 8192,
    invalid: 8704,
    permission: 8448,
  };
  return new CassandraTransportError(message, category, codes[category] ?? null);
}

/** The answers of a healthy Apache Cassandra 5.0.9 whose connection's role holds only SELECT on `KEYSPACE`. */
function defaultAnswer(cql: string): StandInAnswer {
  const agent = cassandraAgentStatements(ROLE, KEYSPACE, "");
  switch (cql) {
    case CASSANDRA_IDENTITY_CQL:
      return rowsResult(
        ["release_version", "cluster_name", "data_center", "gossip_generation", "server_now"],
        [
          {
            release_version: "5.0.9",
            cluster_name: "Test Cluster",
            data_center: "datacenter1",
            gossip_generation: 1_700_000_000,
            server_now: new Date(1_700_000_000_000 + 90_000),
          },
        ],
      );
    case CASSANDRA_VIRTUAL_KEYSPACE_CQL:
      return rowsResult(
        ["keyspace_name"],
        [{ keyspace_name: "system_views" }, { keyspace_name: "system_virtual_schema" }],
      );
    case SCYLLA_IDENTITY_CQL:
      return refused("unconfigured table versions", "invalid");
    case CASSANDRA_AGENT_RELEASE_CQL:
      return rowsResult(["release_version"], [{ release_version: "5.0.9" }]);
    case agent.roles:
      return rowsResult(["role", "super"], [{ role: ROLE, super: false }]);
    case agent.permissions:
      return rowsResult(
        ["role", "resource", "permission"],
        [{ role: ROLE, resource: `<keyspace ${KEYSPACE}>`, permission: "SELECT" }],
      );
    case agent.masks:
      return rowsResult(["keyspace_name", "table_name", "column_name", "function_keyspace", "function_name"], []);
    case CASSANDRA_CLIENT_COUNT_CQL:
      return rowsResult(["count"], [{ count: "3" }]);
    case cassandraTableCountCql(KEYSPACE):
      return rowsResult(["count"], [{ count: "4" }]);
    case cassandraIndexCountCql(KEYSPACE):
      return rowsResult(["count"], [{ count: "1" }]);
    case CASSANDRA_CACHE_CQL:
      return rowsResult(
        ["name", "hit_ratio"],
        [
          { name: "keys", hit_ratio: 0.875 },
          { name: "rows", hit_ratio: null },
        ],
      );
    case CASSANDRA_RUNNING_QUERY_CQL:
      return rowsResult(
        ["thread_id", "queued_micros", "running_micros", "task"],
        [
          {
            thread_id: "Native-Transport-Requests-1",
            queued_micros: "4",
            running_micros: "1118",
            task: "SELECT * FROM app.t",
          },
        ],
      );
  }
  if (cql.startsWith(`DROP TABLE IF EXISTS "${KEYSPACE}".libredb_agent_probe_`)) {
    return refused(
      `User ${ROLE} has no DROP permission on <table ${KEYSPACE}.probe> or any of its parents`,
      "permission",
    );
  }
  return rowsResult([], []);
}

/** The stand-in's state, which every test resets with `resetStandIn`. */
export interface StandIn {
  /** What a statement answers; the default is a healthy server (`defaultAnswer`). */
  answer: (cql: string, options: CassandraExecuteOptions) => StandInAnswer;
  /** Every statement sent, on any transport, in order. */
  readonly sent: SentStatement[];
  /** Every transport the record made: the open's and each agent call's. */
  readonly transports: StandInTransport[];
}

export const stand: StandIn = { answer: defaultAnswer, sent: [], transports: [] };

/** Puts the stand-in back to its defaults, its logs emptied. */
export function resetStandIn(): void {
  stand.answer = defaultAnswer;
  stand.sent.length = 0;
  stand.transports.length = 0;
}

/** A transport that answers from `stand` and records what it is sent, connected and closed. */
export class StandInTransport implements CassandraTransport {
  readonly kind = "native";
  connects = 0;
  closes = 0;

  constructor(
    /** The read timeout an agent call's session is made with; undefined for the open's own transport. */
    readonly readTimeoutMs: number | undefined,
  ) {
    stand.transports.push(this);
  }

  async connect(): Promise<void> {
    this.connects += 1;
  }

  async execute(cql: string, options: CassandraExecuteOptions = {}): Promise<CassandraQueryResult> {
    stand.sent.push({ cql, options, transport: this });
    const answer = stand.answer(cql, options);
    if (answer instanceof CassandraTransportError) throw answer;
    return answer;
  }

  async close(): Promise<void> {
    this.closes += 1;
  }
}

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

export function callContext(deadlineMs = 60_000): CallContext {
  return {
    deadline: Date.now() + deadlineMs,
    signal: AbortSignal.timeout(deadlineMs),
    env: envReader([], () => undefined),
  };
}

/** The open context of a connection to `cassandra.example.test`'s `KEYSPACE` as `ROLE`, the opening's members beside it. */
export function openContext(
  policy: OpenPolicy = EDITOR,
  connection: ConnectionFieldValues = {},
  overrides: Partial<OpenContext> = {},
): OpenContext {
  return {
    ...callContext(),
    engine: "cassandra",
    connectionId: "cassandra-served",
    connection: {
      host: "cassandra.example.test",
      database: KEYSPACE,
      user: ROLE,
      localDataCenter: "datacenter1",
      ...connection,
    },
    egress: { blocksPrivateHosts: false, source: "default" },
    trust: { certificates: [] },
    policy,
    ...overrides,
  };
}

/** The served record over the package's own implementation and function table, on stand-in transports. */
export function served(): ProviderImpl<ServedHandle> {
  const impl = cassandraProviderImpl({
    transport: () => new StandInTransport(undefined),
    agentTransport: (readTimeoutMs) => new StandInTransport(readTimeoutMs),
  });
  return serve(defineProvider(manifest, impl, CASSANDRA_FUNCTIONS));
}

/** A served session opened with `policy`. */
export async function opened(policy: OpenPolicy = EDITOR, overrides: Partial<OpenContext> = {}) {
  const provider = served();
  const answer = await provider.open(openContext(policy, {}, overrides));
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

/** The kind, the outcome, the deny code and the message of a refusal, as the host reads them: the record's own property. */
export function refusalOf(error: unknown): {
  readonly kind: unknown;
  readonly outcome: unknown;
  readonly reasonCode: unknown;
  readonly message: string;
} {
  if (!(error instanceof Error)) throw new Error(`expected an Error, got ${String(error)}`);
  const record = Object.getOwnPropertyDescriptor(error, PROVIDER_ERROR_KEY)?.value as
    | { readonly kind?: unknown; readonly outcome?: unknown; readonly reasonCode?: unknown }
    | undefined;
  return { kind: record?.kind, outcome: record?.outcome, reasonCode: record?.reasonCode, message: error.message };
}

/** The statements sent that are not the open's own probes: the identity, the server facts and the ScyllaDB check. */
export function statementsSent(): SentStatement[] {
  const probes = new Set([CASSANDRA_IDENTITY_CQL, CASSANDRA_VIRTUAL_KEYSPACE_CQL, SCYLLA_IDENTITY_CQL]);
  return stand.sent.filter((sent) => !probes.has(sent.cql));
}
