/**
 * MongoDB's provider record at its own seam: each call the manifest offers answers through the record's session, the
 * read-only statement open proves the agent profile before the session is used and refuses a writer, a call the
 * manifest does not offer is refused by the host, and a refusal leaves as the package's kind. Every call goes through
 * `serve` of `@libredb/provider-sdk/testing`, so each request and answer crosses as the contract's frames and each
 * answer is read by the SDK's checks; a thrown value crosses by reference.
 *
 * The driver is the stand-in of tests/helpers/driver.ts, handed as the record's driver seam. Every call's deadline is
 * one minute ahead on the wall clock, which the host's start check reads, and the record's clock is the test's, fixed
 * `TIME_LEFT` before that deadline, so the time an agent read is handed is exact. `mock.module()` is not used.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, test } from "bun:test";
import {
  type CallContext,
  defineProvider,
  envReader,
  type ExecuteAnswer,
  encodedRowBytes,
  type OpenPolicy,
  type ProviderImpl,
  type TreeDescribeAnswer,
} from "@libredb/provider-sdk/calls";
import { type ServedHandle, serve } from "@libredb/provider-sdk/testing";
import manifest from "../../libredb-provider.json" with { type: "json" };
import { AGENT_COMMAND_COMMENT } from "../../src/agent-read";
import { MONGODB_FUNCTIONS } from "../../src/functions";
import { mongodbProviderImpl } from "../../src/provider";
import { MockObjectId, mongoDriver, mongoServerError, resetMongoDriver, standInDriver } from "../helpers/driver";
import { AGENT_METADATA, AGENT_STATEMENTS, EDITOR, openContext, refusalOf, rejection } from "../helpers/served";

/** The time every call has left on the record's clock. */
const TIME_LEFT = 4_000;

/** Every call's deadline, one minute ahead on the wall clock, set before each test. */
let deadline = 0;

/** A call's context: the deadline every call shares, its signal never aborted. */
function call(): CallContext {
  return { deadline, signal: new AbortController().signal, env: envReader([], () => undefined) };
}

/** The record over the stand-in driver, its clock `TIME_LEFT` before every call's deadline, served behind frames. */
function served(): ProviderImpl<ServedHandle> {
  const now = () => deadline - TIME_LEFT;
  return serve(defineProvider(manifest, mongodbProviderImpl({ driver: standInDriver, now }), MONGODB_FUNCTIONS));
}

/** The connection's fields, with a password generated for this run. */
function connection(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { host: "localhost", port: 27017, user: "app", password: randomUUID(), database: "testdb", ...overrides };
}

/** An open of `fields` under `policy`, its handle. */
async function opened(
  record: ProviderImpl<ServedHandle>,
  policy: OpenPolicy = EDITOR,
  fields: Record<string, unknown> = connection(),
): Promise<ServedHandle> {
  return (await record.open(openContext(fields, policy, call()))).handle;
}

/**
 * The one result of `answer`, read to its end: its column names and its rows as objects of their own members. A sparse
 * result's absent cell is measured as `null`, as the host's pump measures it, and left out of the row's object.
 */
async function rowsOf(answer: ExecuteAnswer): Promise<{ fields: string[]; rows: Record<string, unknown>[] }> {
  expect(answer.results).toHaveLength(1);
  const [source] = answer.results;
  const fields = source.columns.map((column) => column.name);
  expect(source.sparseRows).toBe(true);
  const measure = (row: readonly unknown[]) => encodedRowBytes(row.map((cell) => (cell === undefined ? null : cell)));
  const batch = await source.next({ maxRows: 1_000, maxBytes: 1_048_576, measure });
  expect(batch.done).toBe(true);
  await source.close();
  const rows = batch.rows.map((row) =>
    Object.fromEntries(fields.flatMap((field, index) => (row[index] === undefined ? [] : [[field, row[index]]]))),
  );
  return { fields, rows };
}

/** One captured server reply, by its fixture name. */
function captured(name: string): Record<string, unknown> {
  const text = readFileSync(join(import.meta.dir, "..", "fixtures", `${name}.json`), "utf8");
  return (JSON.parse(text) as { reply: Record<string, unknown> }).reply;
}

const FIND = JSON.stringify({ collection: "users", operation: "find" });

beforeEach(() => {
  deadline = Date.now() + 60_000;
  resetMongoDriver();
  mongoDriver.collectionData = [
    { _id: new MockObjectId("aaa"), name: "Alice", email: "alice@test.com" },
    { _id: new MockObjectId("bbb"), name: "Bob" },
  ];
});

describe("the open", () => {
  test("an editor open connects the session the context names, pings and sends no proof", async () => {
    const record = served();
    const handle = await opened(record);
    expect(mongoDriver.lastUri).toMatch(/^mongodb:\/\/app:[^@]+@localhost:27017\/testdb$/);
    expect(mongoDriver.commands.map(({ command }) => Object.keys(command)[0])).toEqual(["ping"]);
    expect(mongoDriver.lastOptions).not.toHaveProperty("appName");
    await record.close(handle, call());
    expect(mongoDriver.clientCloses).toEqual([1]);
  });

  test("an open with neither a host nor a connection string is refused as the config kind, with no client made", async () => {
    const error = await rejection(served().open(openContext(connection({ host: "" }), EDITOR, call())));
    expect(refusalOf(error)).toEqual({ kind: "config", message: "Host or connection string is required for MongoDB" });
    expect(mongoDriver.clientCloses).toEqual([]);
  });

  test("a connection string beside an SSH tunnel is refused before any client is made", async () => {
    const context = {
      ...openContext(connection({ connectionString: "mongodb://far.example:27017/app" }), EDITOR, call()),
      tunnelFarEnd: { host: "far.example", port: 27017 },
    };
    const error = await rejection(served().open(context));
    expect(refusalOf(error).kind).toBe("config");
    expect(refusalOf(error).message).toContain("This connection names its server twice");
    expect(mongoDriver.clientCloses).toEqual([]);
  });

  test("the read-only statement open proves the profile on the server before the session is used", async () => {
    const record = served();
    const handle = await opened(record, AGENT_STATEMENTS);
    expect(mongoDriver.commands.map(({ command }) => Object.keys(command)[0])).toEqual([
      "ping",
      "buildInfo",
      "connectionStatus",
      "delete",
    ]);
    expect(mongoDriver.lastOptions).toMatchObject({ retryWrites: false, appName: AGENT_COMMAND_COMMENT });
    await record.close(handle, call());
  });

  test("the read-only statement open refuses a user who may write, as the profile's kind with its reason", async () => {
    mongoDriver.connectionStatus = captured("connection-status-root-9.0.4");
    const error = await rejection(served().open(openContext(connection(), AGENT_STATEMENTS, call())));
    expect(refusalOf(error)).toMatchObject({ kind: "execution-profile", reasonCode: "PROFILE_PRIVILEGES_TOO_BROAD" });
    expect(mongoDriver.clientCloses).toEqual([1]);
  });

  test("the operations profile's open names itself as the agent and sends no proof", async () => {
    const record = served();
    const handle = await opened(record, AGENT_METADATA);
    expect(mongoDriver.commands.map(({ command }) => Object.keys(command)[0])).toEqual(["ping"]);
    expect(mongoDriver.lastOptions).toMatchObject({ retryWrites: false, appName: AGENT_COMMAND_COMMENT });
    await record.close(handle, call());
  });

  test("the connect waits the shorter of the open's statement timeout and the time its call has left", async () => {
    mongoDriver.connectBehavior = () => new Promise(() => undefined);
    mongoDriver.heartbeatFailure = new Error("connect ECONNREFUSED 127.0.0.1:27017");
    const context = { ...openContext(connection(), EDITOR, call()), statementTimeoutMs: 20 };
    const error = await rejection(served().open(context));
    expect(refusalOf(error)).toEqual({
      kind: "connection",
      message: "Failed to connect to MongoDB: connect ECONNREFUSED 127.0.0.1:27017",
    });
  });
});

describe("the console", () => {
  test("a command answers its documents as one result of sparse rows, a key a document lacks left out", async () => {
    const record = served();
    const handle = await opened(record);
    const answer = await record.console.execute(handle, { statement: FIND, page: { unlimited: true } }, call());
    expect(await rowsOf(answer)).toEqual({
      fields: ["_id", "name", "email"],
      rows: [
        { _id: "aaa", name: "Alice", email: "alice@test.com" },
        { _id: "bbb", name: "Bob" },
      ],
    });
    expect(answer.pageApplied).toBe(false);
    await record.close(handle, call());
  });

  test("a command the server refuses leaves as the package's kind, in the mapped words", async () => {
    mongoDriver.findErrors["testdb.users"] = Object.assign(mongoServerError(13, "not authorized on testdb"), {
      codeName: "Unauthorized",
    });
    const record = served();
    const handle = await opened(record);
    const error = await rejection(
      record.console.execute(handle, { statement: FIND, page: { unlimited: true } }, call()),
    );
    expect(refusalOf(error)).toEqual({ kind: "permission", message: "Permission denied: not authorized on testdb" });
    await record.close(handle, call());
  });

  test("a call the manifest does not offer is not served", () => {
    const record = served();
    expect(record.console.cancel).toBeUndefined();
    expect(record.console.endScope).toBeUndefined();
    expect(record.console.transaction).toBeUndefined();
    expect(record.objects?.keyScan).toBeUndefined();
    expect(record.objects?.edit).toBeUndefined();
    expect(record.maintenance?.preview).toBeUndefined();
    expect(record.monitoring?.poolStats).toBeUndefined();
  });
});

describe("the agent's bounded read", () => {
  test("a read-only execute is the agent's read under the budget's rows and the call's time left", async () => {
    mongoDriver.collectionData = Array.from({ length: 3 }, (_, i) => ({ n: i }));
    const record = served();
    const handle = await opened(record, AGENT_STATEMENTS);
    const answer = await record.console.execute(
      handle,
      { statement: FIND, page: { unlimited: true }, readOnly: { budget: { maxRows: 5, maxBytes: 65_536 } } },
      call(),
    );
    expect((await rowsOf(answer)).rows).toEqual([{ n: 0 }, { n: 1 }, { n: 2 }]);
    const cursor = mongoDriver.cursors.at(-1);
    expect(cursor?.options).toMatchObject({ maxTimeMS: TIME_LEFT, limit: 6, comment: AGENT_COMMAND_COMMENT });
    await record.close(handle, call());
  });

  test("a read past the row budget leaves as the row budget's refusal, and an estimate answers the plan", async () => {
    mongoDriver.collectionData = Array.from({ length: 8 }, (_, i) => ({ n: i }));
    const record = served();
    const handle = await opened(record, AGENT_STATEMENTS);
    const error = await rejection(
      record.console.execute(
        handle,
        { statement: FIND, page: { unlimited: true }, readOnly: { budget: { maxRows: 5, maxBytes: 65_536 } } },
        call(),
      ),
    );
    expect(refusalOf(error).kind).toBe("row-budget-refusal");
    const plan = await record.console.execute(
      handle,
      {
        statement: FIND,
        page: { unlimited: true },
        readOnly: { budget: { maxRows: 5, maxBytes: 65_536 }, mode: "estimate-plan" },
      },
      call(),
    );
    expect((await rowsOf(plan)).rows).toHaveLength(1);
    await record.close(handle, call());
  });

  test("a command the agent's reader refuses is refused before anything is sent, as not sent", async () => {
    const record = served();
    const handle = await opened(record, AGENT_STATEMENTS);
    const sessions = mongoDriver.sessions.length;
    const error = await rejection(
      record.console.execute(
        handle,
        {
          statement: JSON.stringify({ collection: "users", operation: "deleteMany" }),
          page: { unlimited: true },
          readOnly: { budget: { maxRows: 5, maxBytes: 65_536 } },
        },
        call(),
      ),
    );
    expect(refusalOf(error)).toMatchObject({ kind: "refused-before-send", outcome: "not-sent" });
    expect(mongoDriver.sessions).toHaveLength(sessions);
    await record.close(handle, call());
  });
});

describe("the tree, Source, maintenance, monitoring and health", () => {
  beforeEach(() => {
    mongoDriver.databaseList = [{ name: "admin" }, { name: "app" }];
    mongoDriver.collectionsByDb = {
      app: [
        { name: "orders", type: "collection" },
        { name: "open_orders", type: "view", options: { viewOn: "orders", pipeline: [{ $match: { open: true } }] } },
      ],
    };
    mongoDriver.documentsByNs = { "app.orders": [{ _id: 1, total: 5 }] };
  });

  test("each tree action answers through the session's object surface", async () => {
    const record = served();
    const handle = await opened(record);
    const tree = record.objects?.tree;
    if (tree === undefined) throw new Error("the record offers no tree");
    expect(await tree(handle, { action: "containers" }, call())).toMatchObject({
      containers: [{ path: ["app"], name: "app", level: 0 }],
    });
    expect(await tree(handle, { action: "count", container: ["app"] }, call())).toEqual({
      counts: { collection: { count: 1 }, view: { count: 1 } },
    });
    expect(await tree(handle, { action: "list", container: ["app"], kind: "view" }, call())).toEqual({
      objects: [{ path: ["app", "open_orders"], name: "open_orders", kind: "view" }],
    });
    const described = await tree(handle, { action: "describe", path: ["app", "orders"], kind: "collection" }, call());
    expect((described as TreeDescribeAnswer).detail.columns.map(({ name }) => name)).toEqual(["_id", "total"]);
    const batch = await tree(
      handle,
      { action: "describeMany", container: ["app"], kind: "collection", limit: 5 },
      call(),
    );
    expect((batch as { details: unknown[] }).details).toHaveLength(1);
    await record.close(handle, call());
  });

  test("a view's source is its rendered definition, and the maintenance run answers the session's sentence", async () => {
    const record = served();
    const handle = await opened(record, EDITOR, connection({ database: "app" }));
    const source = await record.objects?.source?.(handle, { path: ["app", "open_orders"], kind: "view" }, call());
    expect(source?.parts[0]).toMatchObject({
      id: "definition",
      language: "json",
      form: "complete",
      origin: "rendered",
    });
    const run = await record.maintenance?.run?.(handle, { operation: "analyze", target: "orders" }, call());
    expect(run).toMatchObject({ success: true, message: "Validated collection: orders" });
    await record.close(handle, call());
  });

  test("each monitoring panel and health answer through the session's readings", async () => {
    const record = served();
    const handle = await opened(record);
    const panel = record.monitoring?.panel;
    if (panel === undefined) throw new Error("the record offers no panel");
    const answers = [
      await panel(handle, { panel: "overview" }, call()),
      await panel(handle, { panel: "performance" }, call()),
      await panel(handle, { panel: "slowQueries", limit: 5 }, call()),
      await panel(handle, { panel: "activeSessions", limit: 5 }, call()),
      await panel(handle, { panel: "tables" }, call()),
      await panel(handle, { panel: "indexes" }, call()),
      await panel(handle, { panel: "storage" }, call()),
    ];
    expect(answers.map((answer) => Object.keys(answer)[0])).toEqual([
      "overview",
      "performance",
      "slowQueries",
      "activeSessions",
      "tables",
      "indexes",
      "storage",
    ]);
    expect((answers[0] as { overview: { tableCount: number } }).overview.tableCount).toBe(2);
    const health = await record.health(handle, call());
    expect(health).toMatchObject({ activeConnections: 5, databaseSize: "2.5 KB" });
    await record.close(handle, call());
  });
});
