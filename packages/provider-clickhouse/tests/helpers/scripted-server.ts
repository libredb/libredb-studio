/**
 * A scripted ClickHouse server for the package's tests: a transport that answers each statement with a canned HTTP
 * answer read by the package's own response reader (`readResponse`), so the readers above the seam, the reader of an
 * answer and the error mapping all run, and only the server is fake.
 *
 * The answers are the ones Studio's legacy suite replayed through a replaced `fetch`
 * (tests/integration/db/clickhouse-provider.test.ts at the parent of the move, 4ea90e7c0), every payload captured from
 * a live ClickHouse 26.7.1.1315 server. The request that carries a statement over HTTP is not used here; its own tests
 * hold it.
 */
import { randomUUID } from "node:crypto";
import type { CallContext, ConnectionFieldValues, OpenContext, OpenPolicy } from "@libredb/provider-sdk/calls";
import { type ClickHouseResponse, readResponse } from "../../src/results";
import type {
  ClickHouseEndpoint,
  ClickHouseQueryOptions,
  ClickHouseQueryResult,
  ClickHouseTransport,
  OpenClickHouseTransport,
} from "../../src/transport";

/** One canned HTTP answer. Defaults describe a successful JSON result. */
export interface Reply {
  status?: number;
  body?: string;
  /** What the server says it USED; null omits the header, as a DDL answer does. */
  format?: string | null;
  summary?: Record<string, string> | null;
  exceptionCode?: number;
}

/**
 * The JSONCompact envelope, verbatim in shape: meta, data, rows, statistics. Each fixture row is written as an object
 * for readability and sent as the array of its values in `meta` order, the way the server sends it.
 */
function envelope(rows: Record<string, unknown>[], meta?: { name: string; type: string }[]): string {
  const columns = meta ?? Object.keys(rows[0] ?? {}).map((name) => ({ name, type: "String" }));
  const data = rows.map((row) => columns.map((column) => row[column.name]));
  return JSON.stringify({ meta: columns, data, rows: rows.length, statistics: { elapsed: 0.0012 } });
}

export function jsonReply(rows: Record<string, unknown>[], meta?: { name: string; type: string }[]): Reply {
  return { body: envelope(rows, meta) };
}

/** A write: 200, empty body, counters in the summary header only. */
export function writeReply(writtenRows: string): Reply {
  return { body: "", format: null, summary: { written_rows: writtenRows, elapsed_ns: "1200000" } };
}

/** An exception: the body is plain TEXT even under an application/json content type. */
export function exceptionReply(code: number, name: string, message: string, status = 400): Reply {
  return {
    status,
    exceptionCode: code,
    body: `Code: ${code}. DB::Exception: ${message}. (${name}) (version 26.7.1.1315 (official build))`,
  };
}

/** A missing grant, as ClickHouse answers it: 500 with code 497. */
export const DENIED = (): Reply =>
  exceptionReply(
    497,
    "ACCESS_DENIED",
    "libredb: Not enough privileges. To execute this query, it's necessary to have grant SELECT",
    500,
  );

/** The open's proof for `agent_ro`, checked on 26.7.1.1315 and 26.9.23.15, then `answer` for the rest. */
export function agentReply(answer: (sql: string) => Reply, version = "26.7.1.1315"): (sql: string) => Reply {
  return (sql) => {
    if (sql === "SELECT 1") return jsonReply([{ "1": 1 }]);
    if (sql.startsWith("SELECT version() AS version, currentUser()")) {
      return jsonReply([{ version, user: "agent_ro", readonly: "1" }]);
    }
    if (sql === "SELECT 1 SETTINGS readonly = 0") {
      return exceptionReply(164, "READONLY", "Cannot modify 'readonly' setting in readonly mode", 500);
    }
    if (sql.startsWith("CREATE DATABASE IF NOT EXISTS")) return DENIED();
    if (sql === "SHOW GRANTS FINAL") return jsonReply([{ "GRANTS FINAL": "GRANT SELECT ON demo.orders TO agent_ro" }]);
    if (sql === "SELECT 1 FROM system.query_log LIMIT 0") return DENIED();
    if (sql === "SELECT 1 FROM system.user_query_log LIMIT 0") {
      return exceptionReply(60, "UNKNOWN_TABLE", "Table system.user_query_log does not exist", 404);
    }
    if (sql.startsWith("SELECT database, name, engine FROM system.tables")) {
      return jsonReply(
        [],
        [
          { name: "database", type: "String" },
          { name: "name", type: "String" },
          { name: "engine", type: "String" },
        ],
      );
    }
    if (sql.startsWith("SELECT database, name FROM system.dictionaries")) return DENIED();
    if (sql.startsWith("SELECT name, origin FROM system.functions")) {
      return jsonReply(
        [],
        [
          { name: "name", type: "String" },
          { name: "origin", type: "String" },
        ],
      );
    }
    return answer(sql);
  };
}

/** The answer as the request hands it to the reader. */
function toResponse(reply: Reply): ClickHouseResponse {
  const headers = new Map<string, string>([["content-type", "application/json"]]);
  const format = reply.format === undefined ? "JSONCompact" : reply.format;
  if (format !== null) headers.set("x-clickhouse-format", format);
  const summary = reply.summary === undefined ? { written_rows: "0", elapsed_ns: "1200000" } : reply.summary;
  if (summary !== null) headers.set("x-clickhouse-summary", JSON.stringify(summary));
  if (reply.exceptionCode !== undefined) headers.set("x-clickhouse-exception-code", String(reply.exceptionCode));
  return { status: reply.status ?? 200, header: (name) => headers.get(name), text: reply.body ?? "" };
}

/** One statement the scripted server was sent, with its options and the endpoint of the transport that sent it. */
export interface SentStatement {
  readonly sql: string;
  readonly options: ClickHouseQueryOptions;
  readonly endpoint: ClickHouseEndpoint;
}

/** A scripted server: the transport factory an open is handed, and what it was sent. */
export interface ScriptedServer {
  readonly openTransport: OpenClickHouseTransport;
  readonly sent: SentStatement[];
  /** The text of each statement the server was sent, in order: one array for the server's life, cleared in place. */
  readonly sqls: string[];
  readonly endpoints: ClickHouseEndpoint[];
  /** How many transports the server's sessions closed. */
  closed: number;
  /** The answer to each statement; replaced by a test to script another server. */
  replyFor: (sql: string) => Reply | Promise<Reply>;
  /** Thrown by the transport in place of any answer, as a request that never reached the server is. */
  failure: Error | null;
  /** The statement the server was sent that mentions `match`, or a failure naming it. */
  sqlWith(match: string): string;
  /** The statements the server was sent, in order. */
  statements(): string[];
}

/** A scripted server answering each statement with `replyFor`. */
export function scriptedServer(replyFor: (sql: string) => Reply | Promise<Reply>): ScriptedServer {
  const server: ScriptedServer = {
    sent: [],
    sqls: [],
    endpoints: [],
    closed: 0,
    replyFor,
    failure: null,
    openTransport: (endpoint) => {
      server.endpoints.push(endpoint);
      const transport: ClickHouseTransport = {
        async query(sql: string, options: ClickHouseQueryOptions): Promise<ClickHouseQueryResult> {
          server.sent.push({ sql, options, endpoint });
          server.sqls.push(sql);
          if (server.failure !== null) throw server.failure;
          return readResponse(toResponse(await server.replyFor(sql)));
        },
        close() {
          server.closed += 1;
        },
      };
      return transport;
    },
    sqlWith(match) {
      const statement = server.sent.find((sent) => sent.sql.includes(match));
      if (statement === undefined) throw new Error(`no statement matching "${match}" was sent`);
      return statement.sql;
    },
    statements() {
      return server.sent.map((sent) => sent.sql);
    },
  };
  return server;
}

/** The database the fixtures' rows live in. */
export const DATABASE = "demo";

/** A host the tests name: a reserved example name, never dialled. */
export const DB_HOST = "ch.example.test";

const EDITOR_POLICY: OpenPolicy = {
  readOnly: false,
  sendsStatements: false,
  allowExternalFileAccess: false,
  refuseWrites: false,
  managed: false,
  literalSeedFile: false,
};

/** A call's context: a deadline a minute away, its signal, an environment that sets nothing, and an egress service. */
export function callContext(): CallContext {
  return {
    deadline: Date.now() + 60_000,
    signal: new AbortController().signal,
    env: { get: () => undefined },
    // The scripted server dials nothing, so the lookup is never asked for.
    socketEgress: {
      lookup: () => {
        throw new Error("the scripted server dials nothing");
      },
    },
  };
}

/**
 * An open's context for a connection to `DB_HOST` as a user whose password is made up at run time, in `DATABASE`,
 * under the editor's policy unless `overrides` says otherwise.
 */
export function openContext(
  overrides: { connection?: ConnectionFieldValues; policy?: Partial<OpenPolicy> } & Partial<
    Omit<OpenContext, "connection" | "policy">
  > = {},
): OpenContext {
  const { connection, policy, ...rest } = overrides;
  return {
    ...callContext(),
    engine: "clickhouse",
    connectionId: "ch-1",
    connection: {
      host: DB_HOST,
      port: 8123,
      user: "libredb",
      password: randomUUID(),
      database: DATABASE,
      ...connection,
    },
    egress: { blocksPrivateHosts: true, source: "default" },
    trust: { certificates: [] },
    policy: { ...EDITOR_POLICY, ...policy },
    ...rest,
  };
}
