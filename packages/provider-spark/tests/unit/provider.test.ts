/**
 * The package's record (`provider.ts`) over the fake Spark Connect server, every call through the SDK's testing kit
 * (`serve`), which admits the record and holds each answer to its contract form: the open through the call's egress
 * service, console execute in a scope, cancel and end scope, the tree's five requests and Source, the overview panel,
 * health and the Test Connection check. The client's own behaviour is client.test.ts's; this file holds what the record
 * adds: the call's deadline, the answer forms and the refusals the record makes itself.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  type CallContext,
  defineProvider,
  envReader,
  type ExecuteAnswer,
  type OpenContext,
  type ProviderImpl,
  type ResultSource,
  type SocketEgress,
} from "@libredb/provider-sdk/calls";
import { type ServedHandle, serve } from "@libredb/provider-sdk/testing";
import manifest from "../../libredb-provider.json" with { type: "json" };
import { SPARK_RESULT_ROW_BUDGET } from "../../src/constants";
import { SPARK_NO_EGRESS_SERVICE } from "../../src/egress";
import { SPARK_ERROR_SENTENCES } from "../../src/errors";
import { SPARK_FUNCTIONS } from "../../src/functions";
import { SPARK_RECORD_SENTENCES, sparkProviderImpl } from "../../src/provider";
import { SPARK_CUT_WARNINGS } from "../../src/result-stream";
import { passThroughEgress } from "../helpers/egress";
import { type SparkFakeServer, startSparkFake } from "../helpers/spark-connect-server";
import { columnsStream, int64Batch } from "../helpers/spark-ipc";

const DEFAULT = "`spark_catalog`.`default`";
const listing = (column: "tableName" | "viewName", names: readonly string[]) =>
  columnsStream([
    { name: "namespace", kind: "utf8", values: names.map(() => "default") },
    { name: column, kind: "utf8", values: [...names] },
    { name: "isTemporary", kind: "bool", values: names.map(() => false) },
  ]);

/** SHOW CURRENT NAMESPACE's answer: the session catalog's `default`. */
const CURRENT = {
  kind: "command",
  ipc: columnsStream([
    { name: "catalog", kind: "utf8", values: ["spark_catalog"] },
    { name: "namespace", kind: "utf8", values: ["default"] },
  ]),
} as const;

let fake: SparkFakeServer;
let port: number;
beforeAll(async () => {
  fake = await startSparkFake({
    progressEveryMs: 0,
    statements: {
      "SHOW CURRENT NAMESPACE": CURRENT,
      "SELECT 1": { kind: "command", ipc: columnsStream([{ name: "1", kind: "int32", values: [1] }]) },
      "CREATE TABLE x (id INT)": { kind: "command", ipc: new Uint8Array(0) },
      "BIG INLINE": { kind: "command", ipc: int64Batch(0, SPARK_RESULT_ROW_BUDGET + 1) },
      "SHOW CATALOGS": {
        kind: "command",
        ipc: columnsStream([{ name: "catalog", kind: "utf8", values: ["spark_catalog"] }]),
      },
      [`SHOW VIEWS IN ${DEFAULT}`]: { kind: "command", ipc: listing("viewName", []) },
      [`SHOW TABLES IN ${DEFAULT}`]: { kind: "command", ipc: listing("tableName", ["t"]) },
      [`SHOW USER FUNCTIONS IN ${DEFAULT}`]: {
        kind: "command",
        ipc: columnsStream([{ name: "function", kind: "utf8", values: [] }]),
      },
      [`DESCRIBE TABLE ${DEFAULT}.\`t\``]: {
        kind: "command",
        ipc: columnsStream([
          { name: "col_name", kind: "utf8", values: ["id"] },
          { name: "data_type", kind: "utf8", values: ["bigint"] },
          { name: "comment", kind: "utf8", values: [null] },
        ]),
      },
      [`SHOW CREATE TABLE ${DEFAULT}.\`t\``]: {
        kind: "command",
        ipc: columnsStream([{ name: "createtab_stmt", kind: "utf8", values: ["CREATE TABLE t (id BIGINT)\n"] }]),
      },
    },
  });
  port = Number(fake.target.split(":").at(-1));
});
afterAll(() => fake.close());

/** A call's context: `ms` from now, and the egress service, none where `egress` is null. */
function callContext(ms = 30_000, egress: SocketEgress | null = passThroughEgress()): CallContext {
  return {
    deadline: Date.now() + ms,
    signal: AbortSignal.timeout(ms + 1_000),
    env: envReader([], () => undefined),
    ...(egress === null ? {} : { socketEgress: egress }),
  };
}

/** The open context Studio's host builds for the connection `fields` on the fake. */
function openContext(fields: Record<string, string | number> = {}, egress: SocketEgress | null = passThroughEgress()) {
  return {
    ...callContext(30_000, egress),
    engine: "spark",
    connectionId: `spark-record-${crypto.randomUUID()}`,
    connection: { host: "127.0.0.1", port, ...fields },
    egress: { blocksPrivateHosts: false, source: "default" },
    trust: { certificates: [] },
    policy: {
      readOnly: false,
      sendsStatements: true,
      allowExternalFileAccess: false,
      refuseWrites: false,
      managed: false,
      literalSeedFile: false,
    },
    statementTimeoutMs: 5_000,
  } satisfies OpenContext;
}

/** The record as Studio takes it in, through the SDK's testing kit, which refuses a record outside the contract. */
function served(): ProviderImpl<ServedHandle> {
  return serve(defineProvider(manifest, sparkProviderImpl(), SPARK_FUNCTIONS));
}

/** A served session over the fake, and its close. */
async function opened(fields: Record<string, string | number> = {}) {
  const provider = served();
  const { handle } = await provider.open(openContext(fields));
  return { provider, handle, close: () => provider.close(handle, callContext()) };
}

/** Every row of a source, read in one batch. */
async function rowsOf(source: ResultSource): Promise<readonly (readonly unknown[])[]> {
  const batch = await source.next({ maxRows: 1_000_000, maxBytes: 64 * 1024 * 1024, measure: () => 1 });
  await source.close();
  return batch.rows;
}

const failureOf = (pending: Promise<unknown>): Promise<unknown> =>
  pending.then(
    () => undefined,
    (error: unknown) => error,
  );

describe("the open", () => {
  test("an open handed no egress service is refused by name before the wire loads, and nothing is dialled", async () => {
    let loads = 0;
    const provider = serve(
      defineProvider(
        manifest,
        sparkProviderImpl({
          loadWire: async () => {
            loads += 1;
            return import("../../src/wire");
          },
        }),
        SPARK_FUNCTIONS,
      ),
    );
    fake.log.clear();
    const failure = await failureOf(provider.open(openContext({}, null)));
    expect(failure).toMatchObject({ message: SPARK_NO_EGRESS_SERVICE });
    expect(loads).toBe(0);
    expect(fake.log.entries).toStrictEqual([]);
  });

  test("an open loads the wire once, connects and answers a handle; the close releases every session it set up", async () => {
    let loads = 0;
    const provider = serve(
      defineProvider(
        manifest,
        sparkProviderImpl({
          loadWire: async () => {
            loads += 1;
            return import("../../src/wire");
          },
        }),
        SPARK_FUNCTIONS,
      ),
    );
    fake.log.clear();
    const { handle } = await provider.open(openContext());
    expect(loads).toBe(1);
    await provider.close(handle, callContext());
    const rpcs = fake.log.entries.map((entry) => entry.rpc);
    expect(rpcs.at(0)).toBe("AnalyzePlan");
    expect(rpcs.at(-1)).toBe("ReleaseSession");
  });

  test("a connection the option checks refuse fails the open as the config kind with the package's sentence", async () => {
    const failure = await failureOf(served().open(openContext({ host: " " })));
    expect(failure).toMatchObject({
      message:
        "Host is required: the name or address of the Spark Connect server, or of the TLS proxy in front of it. Nothing was sent.",
    });
  });
});

describe("the console", () => {
  test("a statement answers its columns with Spark's types and its rows positional under them", async () => {
    const { provider, handle, close } = await opened();
    try {
      const answer: ExecuteAnswer = await provider.console.execute(
        handle,
        { statement: "SELECT 1", page: { unlimited: true } },
        callContext(),
      );
      expect(answer.results).toHaveLength(1);
      expect(answer.results[0].columns).toStrictEqual([{ name: "1", type: "int" }]);
      expect(await rowsOf(answer.results[0])).toStrictEqual([[1]]);
      expect(answer.warnings).toStrictEqual([]);
      expect(answer.pageApplied).toBe(false);
      expect(answer.boundApplied).toBeUndefined();
    } finally {
      await close();
    }
  });

  test("a statement that answers no column answers one result with no column and no row", async () => {
    const { provider, handle, close } = await opened();
    try {
      const answer = await provider.console.execute(
        handle,
        { statement: "CREATE TABLE x (id INT)", page: { unlimited: true } },
        callContext(),
      );
      expect(answer.results[0].columns).toStrictEqual([]);
      expect(await rowsOf(answer.results[0])).toStrictEqual([]);
    } finally {
      await close();
    }
  });

  test("a result cut at the statement budget carries its warning and states the bound the package applied", async () => {
    const { provider, handle, close } = await opened();
    try {
      const answer = await provider.console.execute(
        handle,
        { statement: "BIG INLINE", page: { unlimited: true } },
        callContext(),
      );
      expect(answer.warnings).toStrictEqual([{ message: SPARK_CUT_WARNINGS.rows }]);
      expect(answer.boundApplied).toBe(true);
      expect(await rowsOf(answer.results[0])).toHaveLength(SPARK_RESULT_ROW_BUDGET);
    } finally {
      await close();
    }
  });

  test("a statement in a scope runs in that scope's session, and end scope releases it and answers none", async () => {
    const { provider, handle, close } = await opened();
    try {
      fake.log.clear();
      await provider.console.execute(
        handle,
        { statement: "SELECT 1", page: { unlimited: true }, scope: "s1" },
        callContext(),
      );
      const session = fake.log.entries.find((entry) => entry.rpc === "ExecutePlan")?.sessionId;
      expect(await provider.console.endScope?.(handle, { scope: "s1" }, callContext())).toStrictEqual({
        openTransaction: "none",
      });
      expect(fake.log.entries.some((entry) => entry.rpc === "ReleaseSession" && entry.sessionId === session)).toBe(
        true,
      );
    } finally {
      await close();
    }
  });

  test("a read-only execute is refused before anything is sent: Spark offers no read-only boundary", async () => {
    // The kit refuses a read-only execute on an editor session itself, so the record is called directly.
    const impl = sparkProviderImpl();
    const { handle } = await impl.open(openContext());
    try {
      fake.log.clear();
      const failure = await failureOf(
        impl.console.execute(
          handle,
          { statement: "SELECT 1", page: { unlimited: true }, readOnly: { budget: { maxRows: 1, maxBytes: 1 } } },
          callContext(),
        ),
      );
      expect(failure).toMatchObject({ message: SPARK_RECORD_SENTENCES.readOnlyRefused });
      expect(fake.log.entries).toStrictEqual([]);
    } finally {
      await impl.close(handle, callContext());
    }
  });

  test("cancel of a run the session does not hold answers not cancelled", async () => {
    const { provider, handle, close } = await opened();
    try {
      expect(await provider.console.cancel?.(handle, { runId: "unknown" }, callContext())).toStrictEqual({
        cancelled: false,
      });
    } finally {
      await close();
    }
  });
});

describe("the tree, Source and the panels", () => {
  test("the five tree requests and Source answer the tree's reads in their contract forms", async () => {
    const { provider, handle, close } = await opened();
    const container = ["spark_catalog", "default"];
    try {
      expect(await provider.objects?.tree?.(handle, { action: "containers" }, callContext())).toStrictEqual({
        containers: [{ path: ["spark_catalog"], name: "spark_catalog", level: 0, isSessionDefault: true }],
      });
      expect(await provider.objects?.tree?.(handle, { action: "count", container }, callContext())).toStrictEqual({
        counts: { table: { count: 1 }, view: { count: 0 }, function: { count: 0 } },
      });
      expect(
        await provider.objects?.tree?.(handle, { action: "list", container, kind: "table" }, callContext()),
      ).toStrictEqual({
        objects: [{ path: [...container, "t"], name: "t", kind: "table" }],
      });
      const detail = {
        path: [...container, "t"],
        columns: [{ name: "id", type: "bigint", nullable: true, isPrimary: false }],
        indexes: [],
        foreignKeys: [],
      };
      expect(
        await provider.objects?.tree?.(
          handle,
          { action: "describe", path: [...container, "t"], kind: "table" },
          callContext(),
        ),
      ).toStrictEqual({ detail });
      expect(
        await provider.objects?.tree?.(handle, { action: "describeMany", container, kind: "table" }, callContext()),
      ).toStrictEqual({ details: [detail] });
      expect(
        await provider.objects?.source?.(handle, { path: [...container, "t"], kind: "table" }, callContext()),
      ).toStrictEqual({
        path: [...container, "t"],
        kind: "table",
        parts: [
          {
            id: "ddl",
            label: "Definition",
            text: "CREATE TABLE t (id BIGINT)\n",
            language: "sql",
            form: "complete",
            origin: "regenerated",
          },
        ],
      });
    } finally {
      await close();
    }
  });

  test("the overview panel and health answer the client's reads", async () => {
    const { provider, handle, close } = await opened();
    try {
      const panel = await provider.monitoring?.panel?.(handle, { panel: "overview" }, callContext());
      expect(panel).toMatchObject({ overview: { version: "4.2.0", tableCount: 1, maxConnections: 0 } });
      expect(await provider.health(handle, callContext())).toStrictEqual({
        databaseSize: "N/A",
        cacheHitRatio: "N/A",
        slowQueries: [],
        activeSessions: [],
      });
    } finally {
      await close();
    }
  });

  test("a panel the manifest does not offer is refused by the record with its sentence", async () => {
    const impl = sparkProviderImpl();
    const { handle } = await impl.open(openContext());
    try {
      const failure = await failureOf(
        impl.monitoring?.panel?.(handle, { panel: "storage" }, callContext()) ?? Promise.resolve(),
      );
      expect(failure).toMatchObject({ message: SPARK_RECORD_SENTENCES.panelNotOffered("storage") });
    } finally {
      await impl.close(handle, callContext());
    }
  });
});

describe("the Test Connection check", () => {
  test("a connection that sends no token answers the tokenless caution, and sends nothing for it", async () => {
    const { provider, handle, close } = await opened();
    try {
      fake.log.clear();
      expect(await provider.testConnection?.check?.(handle, callContext(15_000))).toStrictEqual({
        cautions: [{ id: "spark-tokenless", text: SPARK_ERROR_SENTENCES.tokenlessCaution("127.0.0.1", port) }],
      });
      expect(fake.log.entries).toStrictEqual([]);
    } finally {
      await close();
    }
  });

  test("a connection with a token whose server runs a call without it answers the token-unchecked caution", async () => {
    const token = crypto.randomUUID();
    const { provider, handle, close } = await opened({ password: token });
    try {
      expect(await provider.testConnection?.check?.(handle, callContext(15_000))).toStrictEqual({
        cautions: [{ id: "spark-token-unchecked", text: SPARK_ERROR_SENTENCES.tokenUnchecked("127.0.0.1", port) }],
      });
    } finally {
      await close();
    }
  });

  test("a server that refuses a call without the token answers no caution", async () => {
    const token = crypto.randomUUID();
    const guarded = await startSparkFake({ token, statements: { "SHOW CURRENT NAMESPACE": CURRENT } });
    const guardedPort = Number(guarded.target.split(":").at(-1));
    try {
      const { provider, handle, close } = await opened({ port: guardedPort, password: token });
      try {
        expect(await provider.testConnection?.check?.(handle, callContext(15_000))).toStrictEqual({ cautions: [] });
      } finally {
        await close();
      }
    } finally {
      guarded.close();
    }
  });
});
