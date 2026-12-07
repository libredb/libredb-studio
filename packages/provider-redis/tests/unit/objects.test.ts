/**
 * The object surface (src/objects.ts): the legacy provider suite's "object surface (#789)" titles but the object
 * edit's, which object-edit.test.ts holds, and its two object-read titles of the connect and reconnect sections, over
 * the stand-in driver (tests/helpers/fake-ioredis.ts) in place of `mock.module("ioredis")`. Every tree answer is read
 * back through the SDK's own check (`checkTreeAnswer`), every Source answer through `checkSourceAnswer`.
 *
 * The legacy titles that swapped a declaration in by spying on `getCapabilities` hand the package a model instead: the
 * object surface reads the levels and kinds it is given, the manifest's by default.
 */
import { beforeEach, describe, expect, test } from "bun:test";
import {
  checkSourceAnswer,
  checkTreeAnswer,
  type ObjectSourceDocument,
  sourceBoundTruncationReason,
  type TreeAnswerOf,
  type TreeRequest,
} from "@libredb/provider-sdk/calls";
import { composeObjectModel, type ObjectModel } from "@libredb/provider-sdk/manifest";
import manifest from "../../libredb-provider.json" with { type: "json" };
import { buildRedisConnectionOptions } from "../../src/connection-options";
import {
  AuthenticationError,
  CancelledError,
  ConnectionError,
  QueryError,
  RefusedBeforeSendError,
} from "../../src/kinds";
import { REDIS_OBJECT_MODEL, type RedisObjectModel, readRedisObjectSource, redisTree } from "../../src/objects";
import { closeRedisSession, openRedisSession, type RedisSession } from "../../src/session";
import { testCall } from "../helpers/call";
import { redisInput, type RedisOverrides } from "../helpers/connection";
import { FakeRedisServer, LEGACY_LIBRARY_CODE, replyError } from "../helpers/fake-ioredis";

let server: FakeRedisServer;
let session: RedisSession;

async function open(overrides: RedisOverrides = {}): Promise<RedisSession> {
  return openRedisSession(server.driver, buildRedisConnectionOptions(redisInput(overrides)), false, testCall());
}

beforeEach(async () => {
  server = new FakeRedisServer();
  session = await open();
  server.calls.length = 0;
});

/** Every (command, args) the package sent since the test started, as one line each. */
const commandsSent = (): string[] => server.calls.map((entry) => [entry.command, ...entry.args].join(" "));

/** The database each connection is in, in the order the connections were opened: the session's first. */
const openedDatabases = (): number[] => server.clients.map((client) => client.database);

/** A tree request's answer, held to the SDK's check of that request. */
async function tree<R extends TreeRequest>(request: R, model?: RedisObjectModel): Promise<TreeAnswerOf<R["action"]>> {
  const check = checkTreeAnswer(request, await redisTree(session, request, testCall(), model));
  if (check.kind !== "read") throw new Error(`the SDK refused the answer: ${JSON.stringify(check.refusals)}`);
  return check.answer;
}

const listContainers = async (parent?: string[]) =>
  (await tree({ action: "containers", ...(parent === undefined ? {} : { parent }) })).containers;
const countObjects = async (container: string[], model?: RedisObjectModel) =>
  (await tree({ action: "count", container }, model)).counts;
const listObjects = async (container: string[], kind: string, model?: RedisObjectModel) =>
  (await tree({ action: "list", container, kind }, model)).objects;
const describeObject = async (path: string[], kind: string, model?: RedisObjectModel) =>
  (await tree({ action: "describe", path, kind }, model)).detail;
const describeObjects = async (container: string[], kind: string, limit?: number, model?: RedisObjectModel) =>
  tree({ action: "describeMany", container, kind, ...(limit === undefined ? {} : { limit }) }, model);

/** A Source answer, held to the SDK's check of its request. */
async function readSource(
  path: string[],
  kind: string,
  options: { readonly model?: RedisObjectModel; readonly limit?: number } = {},
): Promise<ObjectSourceDocument> {
  const request = { path, kind };
  const answer = await readRedisObjectSource(session, request, testCall(), options.model, options.limit);
  const check = checkSourceAnswer(request, answer);
  if (check.kind !== "read") throw new Error(`the SDK refused the answer: ${JSON.stringify(check.refusals)}`);
  return check.answer;
}

/** The readable part of a one-part document; a refusal part is a fault of the test. */
function readablePart(document: ObjectSourceDocument) {
  const [part] = document.parts;
  if ("unavailable" in part) throw new Error("the fixture library is readable");
  return part;
}

/** Why `read` failed; a resolved read is a fault of the test. */
async function failure(read: () => Promise<unknown>): Promise<Error> {
  return read().then(
    () => new Error("the read resolved"),
    (error: Error) => error,
  );
}

/** The manifest's model with these container levels. */
const withLevels = (containerLevels: RedisObjectModel["containerLevels"]): RedisObjectModel => ({
  ...REDIS_OBJECT_MODEL,
  containerLevels,
});

/** The manifest's model with these kinds. */
const withKinds = (objectKinds: RedisObjectModel["objectKinds"]): RedisObjectModel => ({
  ...REDIS_OBJECT_MODEL,
  objectKinds,
});

const TWO_LEVELS = [
  { id: "catalog", label: "Cluster", labelPlural: "Clusters" },
  { id: "schema", label: "Database", labelPlural: "Databases" },
] as const;

/** The manifest's kinds and one more it declares with no command behind it. */
const WITH_STREAM = withKinds([
  ...REDIS_OBJECT_MODEL.objectKinds,
  { id: "stream", role: "relation", label: "S", labelPlural: "S", hasSource: false, sourceLanguage: null },
]);

describe("object surface (#789)", () => {
  test("declares one container level and the two kinds this engine really has", () => {
    expect(REDIS_OBJECT_MODEL.containerLevels).toEqual([{ id: "schema", label: "Database", labelPlural: "Databases" }]);
    expect(REDIS_OBJECT_MODEL.objectKinds).toMatchObject([
      { id: "keyspace", role: "relation", label: "Key Pattern", labelPlural: "Key Patterns", hasColumns: true },
      {
        id: "function",
        role: "routine",
        label: "Function Library",
        labelPlural: "Function Libraries",
        hasSource: true,
        sourceLanguage: "lua",
        acceptsSourceEdits: true,
      },
    ]);
    // The derived-grouping refusal, carried forward: `keyspace` rows are this server's own summary of a bounded SCAN,
    // so nothing may offer to write rows into one.
    const [engine] = manifest.engines;
    expect(engine.objects.objectKinds.find((kind) => kind.id === "keyspace")).not.toHaveProperty("acceptsRowWrites");
    expect(engine.objects.tablesAreDerivedGroupings).toBe(true);
    // The model the surface reads is the manifest's own, composed.
    expect(REDIS_OBJECT_MODEL).toEqual(composeObjectModel(engine.objects as ObjectModel));
  });

  test("reads a function library's Lua source, selecting the byte-equal name", async () => {
    const document = await readSource(["0", "libredb_probe"], "function");

    expect(document.path).toEqual(["0", "libredb_probe"]);
    expect(document.kind).toBe("function");
    expect(document.parts).toHaveLength(1);
    const part = readablePart(document);
    expect(part.id).toBe("definition");
    expect(part.label).toBe("Definition");
    expect(part.language).toBe("lua");
    expect(part.form).toBe("complete");
    expect(part.origin).toBe("stored");
    expect(part.truncated).toBeUndefined();
    expect(part.text).toBe(LEGACY_LIBRARY_CODE);
    // The case pair is why the selection is byte-equal: FUNCTION LIST LIBRARYNAME glob-matches case-INSENSITIVELY over
    // a case-SENSITIVE dictionary, so this reply carries two libraries and the FIRST of them is the wrong one.
    expect(part.text).not.toContain("LIBREDB_UPPER_PING");
    expect(commandsSent()).toContain("FUNCTION LIST LIBRARYNAME libredb_probe WITHCODE");
  });

  test("bounds one part at the caller's limit and reports the one shared sentence", async () => {
    const part = readablePart(await readSource(["0", "libredb_probe"], "function", { limit: 24 }));

    expect(part.text).toBe(LEGACY_LIBRARY_CODE.slice(0, 24));
    expect(part.truncated).toEqual({ limit: 24, reason: sourceBoundTruncationReason(24) });
  });

  test("raises for a library the server does not hold, because an empty reply is absence", async () => {
    // Measured on redis 8.10.0: FUNCTION LIST LIBRARYNAME no_such_library WITHCODE answers an EMPTY ARRAY rather than
    // an error, so emptiness is absence to whatever asks.
    server.functionWithCode = [];
    expect((await failure(() => readSource(["0", "no_such_library"], "function"))).message).toMatch(/no_such_library/);
  });

  test("raises for a kind that declares no source, so keyspace never reaches an editor", async () => {
    // A key prefix is a grouping this server derived from a bounded SCAN and nobody wrote a definition for it. The
    // refusal is driven off the DECLARATION and never off the kind id.
    expect((await failure(() => readSource(["0", "user:*"], "keyspace"))).message).toMatch(
      /no readable source for the kind "keyspace"/,
    );
  });

  test("raises for a kind this engine does not declare at all", async () => {
    expect((await failure(() => readSource(["0", "x"], "procedure"))).message).toMatch(
      /no readable source for the kind "procedure"/,
    );
  });

  test("carries the server's own refusal when the ACL denies FUNCTION", async () => {
    // MEASURED on redis 8.10.0 as the ACL user `libredb_nofunction` the legacy fixture creates.
    server.functionRefusal = "NOPERM User libredb_nofunction has no permissions to run the 'function|list' command";
    const [part] = (await readSource(["0", "libredb_probe"], "function")).parts;

    if (!("unavailable" in part)) throw new Error("a denied read is a refusal");
    expect(part.unavailable).toBe(
      "NOPERM User libredb_nofunction has no permissions to run the 'function|list' command",
    );
    expect("text" in part).toBe(false);
  });

  // A REFUSAL is the server answering "no"; a TRANSPORT failure is nobody answering at all, and the two must not
  // arrive at the same pane. MEASURED against ioredis 5.11.1 and redis 8.10.0: a dropped socket rejects with a PLAIN
  // Error reading "Connection is closed.", while an ACL denial rejects with a `ReplyError`.
  test("a dropped connection RAISES rather than being presented as the server's refusal", async () => {
    server.functionFailure = new Error("Connection is closed.");
    const error = await failure(() => readSource(["0", "libredb_probe"], "function"));
    expect(error).toBeInstanceOf(ConnectionError);
    expect(error.message).toBe('Failed to read the Redis function library "libredb_probe": Connection is closed.');
  });

  test("a rejection that is not an Error at all raises too, rather than becoming a refusal sentence", async () => {
    // A driver is free to reject with something that is not an `Error`, and the class check must not read that as a
    // server reply by omission.
    server.functionFailure = "socket hang up";
    const error = await failure(() => readSource(["0", "libredb_probe"], "function"));
    expect(error).toBeInstanceOf(ConnectionError);
    expect(error.message).toBe('Failed to read the Redis function library "libredb_probe": socket hang up');
  });

  test("a library whose code the server withheld is absence rather than an empty definition", async () => {
    server.functionWithCode = [["library_name", "libredb_probe", "engine", "LUA"]];
    expect((await failure(() => readSource(["0", "libredb_probe"], "function"))).message).toMatch(/libredb_probe/);
  });

  test("a library the server answers with an EMPTY code is absence, not an empty definition", async () => {
    // Distinct from the entry that carries no `library_code` at all: this one carries the key with nothing in it.
    server.functionWithCode = [["library_name", "libredb_probe", "engine", "LUA", "library_code", "   "]];
    const error = await failure(() => readSource(["0", "libredb_probe"], "function"));
    expect(error).toBeInstanceOf(QueryError);
    expect(error.message).toBe('Redis holds no function library called "libredb_probe"');
  });

  test("the part's language is the kind's DECLARED sourceLanguage, not a literal", async () => {
    const model = withKinds(
      REDIS_OBJECT_MODEL.objectKinds.map((kind) =>
        kind.id === "function" ? { ...kind, sourceLanguage: "luau" } : kind,
      ),
    );
    expect(readablePart(await readSource(["0", "libredb_probe"], "function", { model })).language).toBe("luau");
  });

  test("a source-bearing kind that declares no language RAISES rather than falling back to a literal", async () => {
    const model = withKinds(
      REDIS_OBJECT_MODEL.objectKinds.map((kind) => (kind.id === "function" ? { ...kind, sourceLanguage: null } : kind)),
    );
    expect((await failure(() => readSource(["0", "libredb_probe"], "function", { model }))).message).toBe(
      'Redis declares readable source for the kind "function" and no sourceLanguage to render it with',
    );
    // Nothing was sent: the declaration is checked before the round trip, so a lost language cannot cost a command.
    expect(commandsSent()).not.toContain("FUNCTION LIST LIBRARYNAME libredb_probe WITHCODE");
  });

  // Both directions are driven, because a length check written as `<` or as `>` passes one of them.
  test("a path that is not [database, name] is refused, in describeObject's own words", async () => {
    expect((await failure(() => readSource([], "function"))).message).toBe(
      'A Redis "function" path is [database, name], received []',
    );
    expect((await failure(() => readSource(["libredb_probe"], "function"))).message).toBe(
      'A Redis "function" path is [database, name], received ["libredb_probe"]',
    );
    expect((await failure(() => readSource(["0", "sub", "libredb_probe"], "function"))).message).toBe(
      'A Redis "function" path is [database, name], received ["0","sub","libredb_probe"]',
    );
    // Vacuity control: a well-shaped path still reads the library.
    expect((await readSource(["0", "libredb_probe"], "function")).parts).toHaveLength(1);
  });

  test("the refused shape follows the DECLARED levels, so a two-level declaration accepts three segments", async () => {
    const model = withLevels([
      { id: "catalog", label: "Catalog", labelPlural: "Catalogs" },
      { id: "schema", label: "Database", labelPlural: "Databases" },
    ]);
    expect((await failure(() => readSource(["0", "libredb_probe"], "function", { model }))).message).toBe(
      'A Redis "function" path is [catalog, database, name], received ["0","libredb_probe"]',
    );
    expect((await readSource(["main", "0", "libredb_probe"], "function", { model })).parts).toHaveLength(1);
  });

  // A package taking `path[1]` is behaviour-identical at depth 1 and silently wrong here.
  test("the library name comes from the declared depth, not from a fixed position", async () => {
    const model = withLevels([
      { id: "catalog", label: "Catalog", labelPlural: "Catalogs" },
      { id: "schema", label: "Database", labelPlural: "Databases" },
    ]);
    const document = await readSource(["main", "0", "libredb_probe"], "function", { model });

    expect(document.path).toEqual(["main", "0", "libredb_probe"]);
    expect(commandsSent()).toContain("FUNCTION LIST LIBRARYNAME libredb_probe WITHCODE");
  });

  test("the container list is the deployment's own database count, not a constant 16", async () => {
    server.configReply = ["databases", "1"];
    const containers = await listContainers();

    expect(containers.map((container) => container.path)).toEqual([["0"]]);
    expect(commandsSent()).toContain("CONFIG GET databases");
  });

  test("a nested container list is empty: this engine has one level", async () => {
    expect(await listContainers(["0"])).toEqual([]);
  });

  test("the session's own database is the one marked default", async () => {
    session = await open({ database: "3" });
    const containers = await listContainers();

    expect(containers.filter((container) => container.isSessionDefault).map((c) => c.name)).toEqual(["3"]);
    expect(containers.every((container) => container.level === 0)).toBe(true);
  });

  test("a CONFIG GET reply with no databases value raises rather than inventing a database list", async () => {
    server.configReply = [];
    expect((await failure(() => listContainers())).message).toMatch(/CONFIG GET databases/);
  });

  // #2163: a server that refuses the command still has the connection in one database.
  test("a server that does not know CONFIG lists the session database alone", async () => {
    session = await open({ database: "3" });
    server.configFailure = replyError("ERR unknown command 'CONFIG', with args beginning with: 'GET' 'databases'");

    expect(await listContainers()).toEqual([{ path: ["3"], name: "3", level: 0, isSessionDefault: true }]);
    expect(commandsSent()).toContain("CONFIG GET databases");
  });

  test("an ACL user refused CONFIG lists the session database alone", async () => {
    server.configFailure = replyError("NOPERM User noconf has no permissions to run the 'config|get' command");

    expect(await listContainers()).toEqual([{ path: ["0"], name: "0", level: 0, isSessionDefault: true }]);
  });

  test("any other CONFIG GET error reply still raises", async () => {
    server.configFailure = replyError("LOADING Valkey is loading the dataset in memory");
    expect((await failure(() => listContainers())).message).toMatch(/LOADING/);
  });

  // A reset while CONFIG GET waits is not sent again (`redisDriverOptions`), so the driver fails it, and the database
  // list names that failure as the editor does.
  test("a transport failure on CONFIG GET raises the editor's QueryError rather than listing one database", async () => {
    server.configFailure = new Error("Connection is closed.");
    const error = await failure(() => listContainers());
    expect(error).toBeInstanceOf(QueryError);
    expect(error.message).toBe("Redis error: Connection is closed.");
  });

  test("counts both kinds, seeded at zero before either read answers", async () => {
    expect(await countObjects(["0"])).toEqual({ keyspace: { count: 2 }, function: { count: 2 } });
    expect(commandsSent()).toContain("FUNCTION LIST");
  });

  test("an empty database counts zero rather than losing its folders", async () => {
    expect(await countObjects(["7"])).toEqual({ keyspace: { count: 0 }, function: { count: 2 } });
  });

  // Measured on three of the four Redis-wire relatives, each with its own sentence.
  test("a server with no FUNCTION command carries its own sentence, not a zero", async () => {
    server.functionRefusal = "ERR unknown command `FUNCTION`, with args beginning with: `LIST`, ";
    expect(await countObjects(["0"])).toEqual({
      keyspace: { count: 2 },
      function: { unavailable: "ERR unknown command `FUNCTION`, with args beginning with: `LIST`, " },
    });
  });

  test("a SCAN stopped by its key budget answers a FLOOR, while the function count beside it stays exact", async () => {
    // The walk stopped on its 1000-key budget, so the three groupings it saw are AT LEAST three; the `function` count
    // comes from `FUNCTION LIST`, which enumerates the whole server, and must NOT pick up the mark.
    server.scanOverflows = true;
    expect(await countObjects(["0"])).toEqual({
      keyspace: { count: 3, sampledFrom: "the first 1,000 keys of one SCAN walk" },
      function: { count: 2 },
    });
  });

  test("a SCAN that reached the end of the keyspace is NOT marked a sample", async () => {
    const counts = await countObjects(["0"]);

    expect(counts.keyspace).toEqual({ count: 2 });
    expect("sampledFrom" in counts.keyspace).toBe(false);
  });

  test("a refused SCAN leaves the keyspace count unavailable and the function count intact", async () => {
    server.scanRefusal = "NOPERM this user has no permissions to run the 'scan' command";
    expect(await countObjects(["0"])).toEqual({
      keyspace: { unavailable: "NOPERM this user has no permissions to run the 'scan' command" },
      function: { count: 2 },
    });
  });

  test("the count is the length of the listing it counted", async () => {
    const counts = await countObjects(["0"]);
    const keyspaces = await listObjects(["0"], "keyspace");
    const functions = await listObjects(["0"], "function");

    expect(counts.keyspace).toEqual({ count: keyspaces.length });
    expect(counts.function).toEqual({ count: functions.length });
  });

  test("a key with no colon is a grouping of its own, under its own name", async () => {
    server.scanPages = ["counter", "user:1"];
    expect((await listObjects(["0"], "keyspace")).map((object) => object.name)).toEqual(["counter", "user:*"]);
  });

  test("a key whose TYPE is refused still leaves its grouping described, with no type guessed", async () => {
    server.typeRefusals.add("user:1");
    server.typeRefusals.add("user:2");
    const detail = await describeObject(["0", "user:*"], "keyspace");
    expect(detail.columns.map((column) => [column.name, column.type])).toEqual([
      ["key", "string"],
      ["value", ""],
      ["type", ""],
    ]);
  });

  test("lists key groupings with their sampled key count", async () => {
    expect(await listObjects(["0"], "keyspace")).toEqual([
      { path: ["0", "session:*"], name: "session:*", kind: "keyspace", rowCount: 1 },
      { path: ["0", "user:*"], name: "user:*", kind: "keyspace", rowCount: 2 },
    ]);
  });

  test("lists function libraries by their library_name, not by position", async () => {
    // Sorted by `comparePaths`, which orders the segments: "LIBREDB_PROBE" precedes "libredb_probe" because the code
    // units do.
    expect(await listObjects(["0"], "function")).toEqual([
      { path: ["0", "LIBREDB_PROBE"], name: "LIBREDB_PROBE", kind: "function" },
      { path: ["0", "libredb_probe"], name: "libredb_probe", kind: "function" },
    ]);
    expect(commandsSent()).toContain("FUNCTION LIST");
  });

  // Field order is not part of the protocol contract (RESP3 answers a map), so a parser reading `entry[1]` would pass
  // every assertion built from the measured order.
  test("finds library_name wherever in the reply it sits", async () => {
    server.functionList = [["engine", "LUA", "library_name", "libredb_probe", "functions", []]];
    expect(await listObjects(["0"], "function")).toEqual([
      { path: ["0", "libredb_probe"], name: "libredb_probe", kind: "function" },
    ]);
  });

  test("an entry with no library_name is skipped rather than listed as undefined", async () => {
    server.functionList = [
      ["engine", "LUA"],
      ["library_name", "only_real_one", "engine", "LUA"],
    ];
    expect((await listObjects(["0"], "function")).map((object) => object.name)).toEqual(["only_real_one"]);
  });

  // `CONFIG GET` takes a glob and answers every parameter that matches it, so the position of a parameter in the reply
  // is a property of the request rather than of the parameter.
  test("finds the databases value by its key, not at index 1", async () => {
    server.configReply = ["maxmemory", "0", "databases", "4", "maxmemory-policy", "noeviction"];
    expect((await listContainers()).map((container) => container.name)).toEqual(["0", "1", "2", "3"]);
  });

  test("a databases value that is not a positive integer raises rather than being coerced", async () => {
    server.configReply = ["databases", "not-a-number"];
    expect((await failure(() => listContainers())).message).toMatch(/"not-a-number"/);
  });

  test("reads the CONTAINER's database and never the session's", async () => {
    expect((await listObjects(["3"], "keyspace")).map((object) => object.path)).toEqual([["3", "report:*"]]);
    // The session connection is db 0 and stays on it: nothing SELECTs underneath it.
    expect(openedDatabases()).toEqual([0, 3]);
    expect(commandsSent().filter((command) => command.startsWith("SELECT"))).toEqual([]);
  });

  test("describes a key grouping with the three columns every key row has", async () => {
    const detail = await describeObject(["0", "user:*"], "keyspace");

    expect(detail.path).toEqual(["0", "user:*"]);
    expect(detail.columns.map((column) => column.name)).toEqual(["key", "value", "type"]);
    expect(detail.columns[0]).toEqual({ name: "key", type: "string", nullable: false, isPrimary: true });
    expect(detail.indexes).toEqual([]);
    expect(detail.foreignKeys).toEqual([]);
  });

  test("declares hasColumns on keyspace alone, and describeObject agrees in both directions", async () => {
    const kinds = REDIS_OBJECT_MODEL.objectKinds;
    expect(kinds.filter((kind) => kind.hasColumns === true).map((kind) => kind.id)).toEqual(["keyspace"]);
    expect(kinds.find((kind) => kind.id === "function")?.hasColumns).toBe(false);

    const declared = await describeObject(["0", "user:*"], "keyspace");
    expect(declared.columns.length).toBeGreaterThan(0);
    const [first] = declared.columns;
    expect(first.name.trim()).not.toBe("");
    expect(first.type.trim()).not.toBe("");

    expect((await describeObject(["0", "libredb_probe"], "function")).columns).toEqual([]);
  });

  test("a grouping the current scan no longer holds raises rather than answering an empty shape", async () => {
    const error = await failure(() => describeObject(["0", "gone:*"], "keyspace"));
    expect(error).toBeInstanceOf(QueryError);
    expect(error.message).toBe('No key under "gone:*" was found in the 1000-key SCAN of database 0');
  });

  test("describes a function library as the columnless object it is", async () => {
    expect(await describeObject(["0", "libredb_probe"], "function")).toEqual({
      path: ["0", "libredb_probe"],
      columns: [],
      indexes: [],
      foreignKeys: [],
    });
    // Nothing is opened or sent for it.
    expect(openedDatabases()).toEqual([0]);
    expect(commandsSent()).toEqual([]);
  });

  test("an undeclared kind is refused by name on every method that takes one", async () => {
    expect((await failure(() => listObjects(["0"], "stream"))).message).toMatch(/declares no object kind "stream"/);
    expect((await failure(() => describeObject(["0", "x"], "stream"))).message).toMatch(
      /declares no object kind "stream"/,
    );
  });

  test("a container path of the wrong length is refused rather than read positionally", async () => {
    expect((await failure(() => countObjects([]))).message).toBe("A Redis container path is [database], received []");
    expect((await failure(() => listObjects(["0", "1"], "keyspace"))).message).toMatch(/\[database\]/);
    expect((await failure(() => describeObject(["0"], "keyspace"))).message).toMatch(/\[database, name\]/);
  });

  test("a database segment that is not a number is refused with the segment in the message", async () => {
    expect((await failure(() => countObjects(["main"]))).message).toBe('A Redis database is a number, received "main"');
  });

  // Unreachable from the manifest's model, which is the point: "is this a kind of mine" is answered from the
  // DECLARATION, so a kind declared without a reader fails by name rather than answering an empty folder.
  test("a declared kind with no command behind it is refused by name", async () => {
    // Exact: the read raised it inside its own connection, and a package failure it raises there passes unchanged,
    // never wrapped as "Redis error: ...".
    const error = await failure(() => listObjects(["0"], "stream", WITH_STREAM));
    expect(error).toBeInstanceOf(QueryError);
    expect(error.message).toBe('Redis declares the kind "stream" but has no command that lists it');
    // And the same kind counts as unavailable rather than as zero, carrying that sentence.
    expect((await countObjects(["0"], WITH_STREAM)).stream).toEqual({
      unavailable: 'Redis declares the kind "stream" but has no command that lists it',
    });
  });

  // The database segment is found by the level's declared id, so a declaration that names no such level raises
  // instead of falling through to `path[0]`.
  test("a declaration with no database level is refused rather than read positionally", async () => {
    const model = withLevels([{ id: "catalog", label: "Cluster", labelPlural: "Clusters" }]);
    expect((await failure(() => countObjects(["main"], model))).message).toBe(
      'A Redis path needs a "schema" container level and a segment for it; the declaration is [catalog] and the path is ["main"]',
    );
  });

  test("a two-level declaration binds the database from the level that declares it", async () => {
    const model = withLevels(TWO_LEVELS);
    const objects = await listObjects(["main", "3"], "keyspace", model);

    expect(objects.map((object) => object.path)).toEqual([["main", "3", "report:*"]]);
    expect(openedDatabases().at(-1)).toBe(3);
    expect((await describeObject(["main", "3", "report:*"], "keyspace", model)).path).toEqual([
      "main",
      "3",
      "report:*",
    ]);
  });
});

describe("the bulk column read (#789)", () => {
  // `describeObject` runs a walk of its own, so a body looping it would walk the keyspace once per grouping.
  test("describeObjects walks the keyspace ONCE for a whole folder, not once per grouping", async () => {
    const batch = await describeObjects(["0"], "keyspace");

    expect(batch.details.map((detail) => detail.path)).toEqual([
      ["0", "session:*"],
      ["0", "user:*"],
    ]);
    expect(server.scanCalls).toBe(1);
    // The control: the single read pays one walk per object, so two objects cost two.
    server.scanCalls = 0;
    await describeObject(["0", "session:*"], "keyspace");
    await describeObject(["0", "user:*"], "keyspace");
    expect(server.scanCalls).toBe(2);
  });

  test("every grouping carries ITS OWN sampled types, not the first one's", async () => {
    const batch = await describeObjects(["0"], "keyspace");

    // `session:abc` is a HASH and the two `user:` keys are strings, so the two groupings answer two different lists.
    expect(batch.details.map((detail) => detail.columns.map((column) => column.type))).toEqual([
      ["string", "hash", "hash"],
      ["string", "string", "string"],
    ]);
    expect(batch.details[0].columns.map((column) => column.name)).toEqual(["key", "value", "type"]);
  });

  test("the bulk read spells a grouping exactly as the single read does", async () => {
    const batch = await describeObjects(["0"], "keyspace");
    const listed = await listObjects(["0"], "keyspace");
    const singles = await Promise.all(batch.details.map((detail) => describeObject([...detail.path], "keyspace")));

    expect(batch.details.map((detail) => detail.path)).toEqual(listed.map((object) => object.path));
    expect(batch.details).toEqual(singles);
  });

  // The assertion is on what was sent and opened, not on the empty array, because a read that listed the libraries and
  // then dropped every row would satisfy the array.
  test("a function library folder answers an empty batch with NO round trip", async () => {
    const batch = await describeObjects(["0"], "function");

    expect(batch).toEqual({ details: [] });
    expect(commandsSent()).toEqual([]);
    expect(server.scanCalls).toBe(0);
    expect(openedDatabases()).toEqual([0]);
  });

  test("the caller's bound cuts the sorted groupings and reports the caller's own limit", async () => {
    const batch = await describeObjects(["0"], "keyspace", 1);

    expect(batch.details.map((detail) => detail.path)).toEqual([["0", "session:*"]]);
    expect(batch.truncated).toEqual({ limit: 1, reason: "the bulk column read was bounded at 1 object by its caller" });
  });

  test("a bound the folder fits inside reports nothing, on either side of the boundary", async () => {
    expect((await describeObjects(["0"], "keyspace", 2)).truncated).toBeUndefined();
    expect((await describeObjects(["0"], "keyspace", 3)).truncated).toBeUndefined();
  });

  // The walk stops at 1,000 keys, so on a larger keyspace the groupings are those of a sample; a cap nobody can see is
  // what `truncated` exists to prevent, so it is reported on an unbounded read too.
  test("a SCAN stopped by its key budget is reported as truncation on an unbounded read", async () => {
    server.scanOverflows = true;
    const batch = await describeObjects(["0"], "keyspace");

    expect(batch.details.map((detail) => detail.path)).toEqual([
      ["0", "bulk:*"],
      ["0", "session:*"],
      ["0", "user:*"],
    ]);
    expect(batch.truncated).toEqual({
      limit: 3,
      reason: "the key walk stopped at the first 1,000 keys of one SCAN walk",
    });
    // The FUNCTION folder in the same state is not marked: `FUNCTION LIST` has no key budget at all.
    expect((await describeObjects(["0"], "function")).truncated).toBeUndefined();
  });

  test("a walk that reached the end of the keyspace reports nothing, which is the control", async () => {
    expect((await describeObjects(["0"], "keyspace")).truncated).toBeUndefined();
  });

  test("both bounds at once name both, and the limit reported is the caller's", async () => {
    server.scanOverflows = true;
    const batch = await describeObjects(["0"], "keyspace", 1);

    expect(batch.details.map((detail) => detail.path)).toEqual([["0", "bulk:*"]]);
    expect(batch.truncated).toEqual({
      limit: 1,
      reason:
        "the bulk column read was bounded at 1 object by its caller, and the key walk " +
        "stopped at the first 1,000 keys of one SCAN walk",
    });
  });

  test("a refused SCAN raises rather than answering an empty folder", async () => {
    server.scanRefusal = "NOPERM this user has no permissions to run the 'scan' command";
    const error = await failure(() => describeObjects(["0"], "keyspace"));
    expect(error).toBeInstanceOf(QueryError);
    expect(error.message).toBe("Redis error: NOPERM this user has no permissions to run the 'scan' command");
  });

  test("an undeclared kind is refused by the DECLARATION, naming the engine and the kind", async () => {
    expect((await failure(() => describeObjects(["0"], "stream"))).message).toBe(
      'Redis declares no object kind "stream"',
    );
  });

  test("a container path of the wrong shape is refused before anything is opened", async () => {
    expect((await failure(() => describeObjects([], "keyspace"))).message).toMatch(/\[database\]/);
    expect((await failure(() => describeObjects(["main"], "keyspace"))).message).toMatch(/"main"/);
    expect(openedDatabases()).toEqual([0]);
  });

  test("a limit that is not a positive whole number is refused, never clamped", async () => {
    const refusals = await Promise.all(
      [0, -1, 1.5, Number.NaN].map((limit) => failure(() => describeObjects(["0"], "keyspace", limit))),
    );
    for (const error of refusals)
      expect(error.message).toMatch(/bulk column read limit must be a positive whole number/);
    // Guard ORDER: the declaration first, then the container, then the limit.
    expect((await failure(() => describeObjects(["0"], "stream", 0))).message).toMatch(/declares no object kind/);
    expect((await failure(() => describeObjects([], "keyspace", 0))).message).toMatch(/\[database\]/);
  });

  // "This kind has no columns" and "this package has no command for this kind" are different facts, and only the
  // second is a defect.
  test("a declared kind with no command behind it is refused by name, not answered empty", async () => {
    expect((await failure(() => describeObjects(["0"], "stream", undefined, WITH_STREAM))).message).toMatch(
      /has no command that lists it/,
    );
  });

  test("the bulk read follows a two-level declaration to the database it binds", async () => {
    const batch = await describeObjects(["main", "3"], "keyspace", undefined, withLevels(TWO_LEVELS));

    expect(batch.details.map((detail) => detail.path)).toEqual([["main", "3", "report:*"]]);
    expect(batch.details[0].columns.map((column) => column.name)).toEqual(["key", "value", "type"]);
    expect(openedDatabases().at(-1)).toBe(3);
  });
});

describe("an object read on its own connection", () => {
  test("an object read on its own connection raises the same typed error", async () => {
    server.connectFailure = [replyError("WRONGPASS invalid username-password pair or user is disabled.")];
    expect(await failure(() => countObjects(["0"]))).toBeInstanceOf(AuthenticationError);
  });

  test("fails an object read whose own connection's SELECT is refused on a reconnect with the refusal", async () => {
    const refusedSelect = Object.assign(replyError("ERR DB index is out of range"), {
      command: { name: "select", args: ["1"] },
    });
    server.beforeScan = () => {
      const listeners = server.errorListeners[server.errorListeners.length - 1];
      for (const listener of listeners) listener(refusedSelect);
    };
    const error = await failure(() => listObjects(["1"], "keyspace"));
    expect(error).toBeInstanceOf(QueryError);
    expect(error.message).toBe("Redis refused database 1 after a reconnect: ERR DB index is out of range");
    expect(server.scanCalls).toBe(0);
    // The object read's own connection is closed; the session's stays open and serving.
    expect(server.clients).toEqual([
      { database: 0, disconnected: false },
      { database: 1, disconnected: true },
    ]);
  });

  test("waits its own call's time left to connect, and is closed after its read", async () => {
    await redisTree(session, { action: "list", container: ["3"], kind: "keyspace" }, testCall({ deadline: 4_000 }));
    expect(server.options.at(-1)).toMatchObject({ connectTimeout: 4_000, db: 3 });
    expect(server.clients.at(-1)).toEqual({ database: 3, disconnected: true });
  });

  test("a read the call stops waiting on raises the call's stop and closes its connection", async () => {
    const call = testCall();
    server.beforeScan = () => call.controller.abort();
    const error = await failure(() => redisTree(session, { action: "list", container: ["3"], kind: "keyspace" }, call));
    expect(error).toBeInstanceOf(CancelledError);
    expect(error.message).toBe(
      "The caller stopped the call before Redis answered; the command was sent and may still run on the server.",
    );
    expect(server.clients.at(-1)).toEqual({ database: 3, disconnected: true });
  });

  test("a count the call stops waiting on raises the call's stop, never a count of unavailable kinds", async () => {
    const call = testCall();
    server.beforeScan = () => call.controller.abort();
    expect(await failure(() => redisTree(session, { action: "count", container: ["0"] }, call))).toBeInstanceOf(
      CancelledError,
    );
  });

  test("a read on a closed session is refused before anything is opened", async () => {
    await closeRedisSession(session);
    const before = server.clients.length;
    const error = await failure(() => listObjects(["3"], "keyspace"));
    expect(error).toBeInstanceOf(RefusedBeforeSendError);
    expect(error.message).toBe("The Redis session is closed, so nothing was sent.");
    expect(server.clients).toHaveLength(before);
  });

  test("a function's detail and a function folder's bulk read refuse a closed session as every other read does", async () => {
    await closeRedisSession(session);
    const before = server.clients.length;
    server.calls.length = 0;
    const errors = [
      await failure(() => describeObject(["0", "libredb_probe"], "function")),
      await failure(() => describeObjects(["0"], "function")),
    ];
    for (const error of errors) {
      expect(error).toBeInstanceOf(RefusedBeforeSendError);
      expect(error.message).toBe("The Redis session is closed, so nothing was sent.");
    }
    expect(server.clients).toHaveLength(before);
    expect(server.calls).toEqual([]);
  });
});

describe("the reads on the session's client stop with the call", () => {
  test("the database list the call stops waiting on raises the call's stop, never the session database alone", async () => {
    const call = testCall();
    server.beforeCommand = () => call.controller.abort();
    expect(await failure(() => redisTree(session, { action: "containers" }, call))).toBeInstanceOf(CancelledError);
  });

  test("the Source read the call stops waiting on raises the call's stop, never a refusal part", async () => {
    const call = testCall();
    server.beforeCommand = () => call.controller.abort();
    const request = { path: ["0", "libredb_probe"], kind: "function" };
    expect(await failure(() => readRedisObjectSource(session, request, call))).toBeInstanceOf(CancelledError);
  });

  test("a closed session refuses the database list and the Source read before anything is sent", async () => {
    await closeRedisSession(session);
    server.calls.length = 0;
    const errors = await Promise.all([
      failure(() => redisTree(session, { action: "containers" }, testCall())),
      failure(() => readRedisObjectSource(session, { path: ["0", "libredb_probe"], kind: "function" }, testCall())),
    ]);
    for (const error of errors) expect(error).toBeInstanceOf(RefusedBeforeSendError);
    expect(server.calls).toEqual([]);
  });
});
