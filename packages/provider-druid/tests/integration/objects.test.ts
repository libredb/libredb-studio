/**
 * Druid's object surface (src/objects.ts) over a loopback Druid stand-in: the schemas, each kind's count and listing,
 * one object's and a folder's detail.
 *
 * Ported by title from Studio's tests/integration/db/druid-provider.test.ts at the parent of the move (0ebdf19d0), its
 * object surface, object surface internals and bulk column read blocks. The legacy suite drove the legacy provider's
 * object methods through a replaced `fetch`; here `ObjectProvider` below calls the same reads of src/objects.ts over
 * the package's own HTTP transport, which dials a node:http listener on 127.0.0.1 (tests/helpers/http-server.ts) whose
 * route answers each statement with the same captured payload, and maps a failure as the provider's calls map it. The
 * object model is the manifest's, and a test that swaps a declaration in spies on `getCapabilities`, as the legacy
 * suite did. The legacy suite's shared conformance helper is Studio's and a package imports nothing of Studio's tests,
 * so "satisfies the shared object surface contract" holds the tree to the same invariants written out in the test.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import type { ComposedObjectModel } from "@libredb/provider-sdk/manifest";
import { comparePaths } from "@libredb/provider-sdk/objects";
import { DruidAuthenticationError, mapDruidError } from "../../src/errors";
import { openHttpTransport } from "../../src/http-transport";
import type { DruidReader } from "../../src/introspect";
import * as objects from "../../src/objects";
import type { DruidQueryOptions, DruidTransport } from "../../src/transport";
import { fetchHandlerServer, type HttpServer, LOOPBACK_LOOKUP } from "../helpers/http-server";

// ============================================================================
// The loopback harness
// ============================================================================

interface Reply {
  status?: number;
  body: string;
}

function ok(body: string): Reply {
  return { body };
}

function fail(status: number, body: string): Reply {
  return { status, body };
}

/**
 * A denial, CONSTRUCTED: the live fixture cluster loads no security extension and ignores credentials entirely, so a
 * denial cannot be captured from it. The `category` values are Druid's own (transport.ts records the closed enum) and
 * the envelope shape is the live one; only the denial itself is synthesized.
 */
function deniedBody(category: "FORBIDDEN" | "UNAUTHORIZED" | "NOT_FOUND"): string {
  return JSON.stringify({
    error: "druidException",
    errorCode: "forbidden",
    persona: "USER",
    category,
    errorMessage: "Unauthorized",
    context: {},
  });
}

let server: HttpServer;
let sentSql: string[] = [];
let sentBodies: Record<string, unknown>[] = [];
/** The options of every statement the object reads sent, in order. */
let sentOptions: DruidQueryOptions[] = [];
let replyFor: (sql: string) => Reply;

/** A statement no object read sends: answered as Druid answers a statement it cannot plan, naming it. */
function unexpectedReply(sql: string): Reply {
  return fail(
    400,
    JSON.stringify({
      error: "druidException",
      errorCode: "invalidInput",
      persona: "USER",
      category: "INVALID_INPUT",
      errorMessage: `unexpected statement: ${sql}`,
      context: {},
    }),
  );
}

/** Every read fails the way a locked-down cluster's ordinary user sees it. */
function denyEverything(): void {
  replyFor = () => fail(403, deniedBody("FORBIDDEN"));
}

beforeAll(async () => {
  server = await fetchHandlerServer((_url, init) => {
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    const sql = String(body.query);
    sentBodies.push(body);
    sentSql.push(sql);
    const reply = replyFor(sql);
    // Live-verified: every answer, success and failure alike, is JSON.
    return new Response(reply.body, { status: reply.status ?? 200, headers: { "content-type": "application/json" } });
  });
});

afterAll(async () => {
  await server.close();
});

beforeEach(() => {
  sentSql = [];
  sentBodies = [];
  sentOptions = [];
  replyFor = unexpectedReply;
});

function indexOfStatement(match: string): number {
  const index = sentSql.findIndex((statement) => statement.includes(match));
  if (index === -1) throw new Error(`no statement matching "${match}" was sent`);
  return index;
}

/** The statement the reads sent that mentions `match`, or a failure naming it. */
function sqlWith(match: string): string {
  return sentSql[indexOfStatement(match)];
}

/** The whole request the reads sent for that statement. */
function bodyWith(match: string): Record<string, unknown> {
  return sentBodies[indexOfStatement(match)];
}

function sentAnything(match: string): boolean {
  return sentSql.some((statement) => statement.includes(match));
}

/**
 * The legacy provider's object methods over the package's reads: each sent on one session's transport under one call
 * signal, every statement's options recorded, a failure mapped as the provider's calls map it, and the count left
 * unmapped, as the legacy provider left it, since a refused count is reported per kind rather than thrown.
 */
class ObjectProvider {
  readonly #transport: DruidTransport = openHttpTransport(
    { host: "127.0.0.1", port: server.port, secure: false, identity: "127.0.0.1", tunnelled: false },
    LOOPBACK_LOOKUP,
  );

  readonly #reader: DruidReader = {
    transport: {
      query: (sql, options) => {
        sentOptions.push(options);
        return this.#transport.query(sql, options);
      },
    },
    signal: new AbortController().signal,
  };

  getCapabilities(): ComposedObjectModel {
    return objects.DRUID_OBJECT_MODEL;
  }

  async #mapped<T>(read: () => Promise<T>): Promise<T> {
    try {
      return await read();
    } catch (error) {
      throw mapDruidError(error);
    }
  }

  listContainers(parent?: readonly string[]) {
    return this.#mapped(() => objects.listContainers(this.#reader, parent));
  }

  countObjects(container: readonly string[]) {
    return objects.countObjects(this.#reader, this.getCapabilities(), container);
  }

  listObjects(container: readonly string[], kind: string) {
    return this.#mapped(() => objects.listObjects(this.#reader, this.getCapabilities(), container, kind));
  }

  describeObject(path: readonly string[], kind: string) {
    return this.#mapped(() => objects.describeObject(this.#reader, this.getCapabilities(), path, kind));
  }

  describeObjects(container: readonly string[], kind: string, limit?: number) {
    return this.#mapped(() => objects.describeObjects(this.#reader, this.getCapabilities(), container, kind, limit));
  }

  disconnect(): Promise<void> {
    return this.#transport.close();
  }
}

function objectProvider(): ObjectProvider {
  return new ObjectProvider();
}

// ============================================================================
// The object surface (#789)
// ----------------------------------------------------------------------------
// Every row below was captured from Apache Druid 37.0.0 (Studio's `database-compose.yml`
// seven-container stack, Router on 8888) against the fixture in Studio's
// `docker/druid-init/`, which is applied with
// `docker exec libredb-druid-router bash /opt/druid-init/apply.sh`.
//
// Three measurements shape the whole block, and the first one contradicts the plan
// this task was written from:
//
// 1. A LOOKUP IS IN SQL. `INFORMATION_SCHEMA.TABLES` carries one row per LOADED
//    lookup, with `TABLE_SCHEMA = 'lookup'` and `TABLE_TYPE = 'TABLE'`, and
//    `INFORMATION_SCHEMA.COLUMNS` carries its `k` and `v` columns. So the kind needs
//    no second transport and the Coordinator's REST API is not involved.
// 2. `INFORMATION_SCHEMA.SCHEMATA` reports FIVE schemas on a bare cluster -
//    `INFORMATION_SCHEMA`, `druid`, `lookup`, `sys` and `view` - not the three the
//    plan named. The container list is read from the server for that reason.
// 3. A backslash is NOT an escape inside a Druid string literal: measured,
//    `SELECT LENGTH('a\b')` is 3. Doubling the quote is the whole escape, which is
//    what `libredb_o'brien` in the fixture is for.
// ============================================================================

const OBJECT_SCHEMA = "druid";

/** `INFORMATION_SCHEMA.SCHEMATA`, verbatim, in SCHEMA_NAME order. */
const SCHEMATA_NAMES = ["INFORMATION_SCHEMA", "druid", "lookup", "sys", "view"];

/**
 * `INFORMATION_SCHEMA.TABLES` as the cluster answers it for the fixture, before any
 * projection of ours. The fake server below derives BOTH the counts and the listing
 * from this one array, so ruling 5f holds in the fixture the same way it holds in the
 * provider: there is no second place for the two to disagree.
 */
const CATALOG_TABLE_ROWS: { schema: string; name: string; type: string }[] = [
  { schema: "INFORMATION_SCHEMA", name: "COLUMNS", type: "SYSTEM_TABLE" },
  { schema: "INFORMATION_SCHEMA", name: "ROUTINES", type: "SYSTEM_TABLE" },
  { schema: "INFORMATION_SCHEMA", name: "SCHEMATA", type: "SYSTEM_TABLE" },
  { schema: "INFORMATION_SCHEMA", name: "TABLES", type: "SYSTEM_TABLE" },
  { schema: "druid", name: "libredb-objects-events", type: "TABLE" },
  // The second escape probe, and it proves the OPPOSITE rule to the apostrophe: this
  // datasource ingests, and `TABLE_NAME = 'libredb_back\\slash'` with the backslash
  // passed straight through is what matches it on the live cluster. Escaping the
  // backslash matches nothing at all.
  { schema: "druid", name: "libredb_back\\slash", type: "TABLE" },
  // The apostrophe is the fixture's escape probe and it really ingests: the
  // datasource exists on the live cluster under exactly this name.
  { schema: "druid", name: "libredb_o'brien", type: "TABLE" },
  { schema: "druid", name: "libredb_objects_orders", type: "TABLE" },
  { schema: "lookup", name: "libredb_country_names", type: "TABLE" },
  { schema: "lookup", name: "libredb_status_labels", type: "TABLE" },
  { schema: "sys", name: "segments", type: "SYSTEM_TABLE" },
  { schema: "sys", name: "server_properties", type: "SYSTEM_TABLE" },
  { schema: "sys", name: "server_segments", type: "SYSTEM_TABLE" },
  { schema: "sys", name: "servers", type: "SYSTEM_TABLE" },
  { schema: "sys", name: "supervisors", type: "SYSTEM_TABLE" },
  { schema: "sys", name: "tasks", type: "SYSTEM_TABLE" },
];

/** `INFORMATION_SCHEMA.COLUMNS` for the objects the tests describe, keyed by address. */
const CATALOG_COLUMN_ROWS: Record<string, [name: string, type: string, nullable: string][]> = {
  // Verbatim from the live 37.0.0 cluster. This datasource had no entry until the bulk
  // column read went looking for one (#789): the single read is only ever driven against
  // `libredb_objects_orders` here, so the gap was invisible while the batch describes
  // every object the folder lists.
  "druid.libredb-objects-events": [
    ["__time", "TIMESTAMP", "NO"],
    ["event", "VARCHAR", "YES"],
    ["actor", "VARCHAR", "YES"],
  ],
  "druid.libredb_objects_orders": [
    ["__time", "TIMESTAMP", "NO"],
    ["order_id", "VARCHAR", "YES"],
    ["country", "VARCHAR", "YES"],
    ["status", "VARCHAR", "YES"],
    ["quantity", "BIGINT", "YES"],
    ["amount", "DOUBLE", "YES"],
  ],
  "druid.libredb_back\\slash": [
    ["__time", "TIMESTAMP", "NO"],
    ["note", "VARCHAR", "YES"],
  ],
  "druid.libredb_o'brien": [
    ["__time", "TIMESTAMP", "NO"],
    ["note", "VARCHAR", "YES"],
  ],
  "lookup.libredb_country_names": [
    ["k", "VARCHAR", "YES"],
    ["v", "VARCHAR", "YES"],
  ],
  // Every column of this one is reported NOT NULL, which is the only place in the
  // fixture where `readColumn`'s nullable reading is exercised the other way round.
  "INFORMATION_SCHEMA.TABLES": [
    ["TABLE_CATALOG", "VARCHAR", "NO"],
    ["TABLE_SCHEMA", "VARCHAR", "NO"],
    ["TABLE_NAME", "VARCHAR", "NO"],
    ["TABLE_TYPE", "VARCHAR", "NO"],
    ["IS_JOINABLE", "VARCHAR", "NO"],
    ["IS_BROADCAST", "VARCHAR", "NO"],
  ],
  "sys.servers": [
    ["server", "VARCHAR", "YES"],
    ["host", "VARCHAR", "YES"],
  ],
};

/**
 * The wire format, built rather than pasted: three header rows and then positional
 * data rows. Everything in this block is text the server would send, so the real
 * transport parses it.
 */
function druidBody(fields: string[], rows: unknown[][]): string {
  const types = fields.map(() => "STRING");
  return JSON.stringify([fields, types, types, ...rows]);
}

/**
 * The schema the provider bound in its WHERE clause, with the SQL escape undone.
 *
 * Anchored on `WHERE` deliberately: the kind expression carries a
 * `TABLE_SCHEMA = 'lookup'` of its own, so an unanchored match reads the CASE arm and
 * serves every count out of the lookup schema.
 */
function boundSchema(sql: string): string {
  const match = /WHERE TABLE_SCHEMA = '((?:[^']|'')*)'/.exec(sql);
  if (match === null) throw new Error(`no TABLE_SCHEMA literal in: ${sql}`);
  return match[1].replace(/''/g, "'");
}

function boundTable(sql: string): string {
  const match = /TABLE_NAME = '((?:[^']|'')*)'/.exec(sql);
  if (match === null) throw new Error(`no TABLE_NAME literal in: ${sql}`);
  return match[1].replace(/''/g, "'");
}

/**
 * What the ENGINE would answer for the provider's kind expression.
 *
 * Derived from the captured `TABLE_TYPE` and `TABLE_SCHEMA` rather than from the
 * provider's own text, so the fake is a server and not a mirror of the code under
 * test. The exact expression the provider sends is pinned separately below, and it
 * was run against the live cluster.
 */
function engineKind(row: { schema: string; type: string }): string {
  if (row.type === "SYSTEM_TABLE") return "system_table";
  if (row.schema === "lookup") return "lookup";
  return "datasource";
}

/**
 * The bulk column read's one statement, served by APPLYING its clauses (#789).
 *
 * The fake dispatches on statement text, which standing ruling 5b says cannot see a
 * rewrite of that text. So this arm reads the kind predicate, the `LIMIT` and the join
 * key out of the statement and applies each one rather than assuming the provider wrote
 * them: a bulk statement that dropped its `LIMIT`, filtered on the wrong kind or joined
 * on the wrong schema answers differently here. The statement itself is pinned by
 * literal in the block below as well, and it was run against a live 37.0.0 cluster.
 */
function bulkColumnReply(sql: string): Reply {
  const schema = boundSchema(sql);
  const kindMatch = /"objectKind" = '([a-z_]+)'/.exec(sql);
  if (kindMatch === null) throw new Error(`no objectKind literal in: ${sql}`);
  const limitMatch = /LIMIT (\d+)\)/.exec(sql);
  // The join key. A statement joining on another schema's columns must not be served
  // this schema's, or the whole address derivation goes unchecked.
  const joinMatch = /ON c\.TABLE_SCHEMA = '((?:[^']|'')*)'/.exec(sql);
  if (joinMatch === null) throw new Error(`no join schema literal in: ${sql}`);
  const joinSchema = joinMatch[1].replace(/''/g, "'");

  const ordered = CATALOG_TABLE_ROWS.filter((row) => row.schema === schema)
    .filter((row) => engineKind(row) === kindMatch[1])
    .sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
  const targets = limitMatch === null ? ordered : ordered.slice(0, Number(limitMatch[1]));

  const rows = targets.flatMap((row) => {
    const columns = CATALOG_COLUMN_ROWS[`${joinSchema}.${row.name}`] ?? [];
    // A LEFT JOIN keeps an object with no column row at all, which is what makes
    // membership come from the TARGET read rather than from the column read.
    if (columns.length === 0) return [[row.name, null, null, null]];
    return columns.map(([name, type, nullable]) => [row.name, name, type, nullable]);
  });
  return ok(druidBody(["tableName", "columnName", "dataType", "isNullable"], rows));
}

function objectReply(sql: string): Reply {
  if (sql.includes("LEFT JOIN INFORMATION_SCHEMA.COLUMNS")) return bulkColumnReply(sql);
  if (sql.includes("containerName")) {
    return ok(
      druidBody(
        ["containerName"],
        SCHEMATA_NAMES.map((name) => [name]),
      ),
    );
  }
  if (sql.includes("objectCount")) {
    const counts = new Map<string, number>();
    for (const row of CATALOG_TABLE_ROWS.filter((row) => row.schema === boundSchema(sql))) {
      const kind = engineKind(row);
      counts.set(kind, (counts.get(kind) ?? 0) + 1);
    }
    return ok(
      druidBody(
        ["objectKind", "objectCount"],
        [...counts].map(([kind, count]) => [kind, count]),
      ),
    );
  }
  if (sql.includes("objectKind")) {
    const match = /"objectKind" = '([a-z_]+)'/.exec(sql);
    const rows = CATALOG_TABLE_ROWS.filter((row) => row.schema === boundSchema(sql)).filter(
      (row) => match === null || engineKind(row) === match[1],
    );
    return ok(
      druidBody(
        ["objectName"],
        rows.map((row) => [row.name]),
      ),
    );
  }
  if (sql.includes("columnName")) {
    const table = boundTable(sql);
    const columns = CATALOG_COLUMN_ROWS[`${boundSchema(sql)}.${table}`] ?? [];
    return ok(
      druidBody(
        ["tableName", "columnName", "dataType", "isNullable"],
        columns.map(([name, type, nullable]) => [table, name, type, nullable]),
      ),
    );
  }
  return unexpectedReply(sql);
}

function installObjectReplies(): void {
  replyFor = objectReply;
}

describe("object surface", () => {
  test("declares one schema container level and the three kinds Druid has", async () => {
    const provider = objectProvider();
    const capabilities = provider.getCapabilities();

    expect(capabilities.containerLevels).toEqual([{ id: "schema", label: "Schema", labelPlural: "Schemas" }]);
    expect((capabilities.objectKinds ?? []).map((kind) => ({ id: kind.id, role: kind.role }))).toEqual([
      { id: "datasource", role: "relation" },
      { id: "lookup", role: "config" },
      { id: "system_table", role: "relation" },
    ]);

    // The point of this engine. Druid has no view, no materialized view, no
    // user-defined function, no stored procedure and no trigger: `CREATE` is not in
    // the grammar in ANY form (live-verified, the parser lists what it expected and
    // no CREATE is among them), so none of them is declared. A declared kind draws a
    // folder, and a folder for a concept the engine cannot have is a lie its 0 badge
    // makes look like a fact (standing ruling 4).
    const ids = (capabilities.objectKinds ?? []).map((kind) => kind.id);
    for (const absent of ["view", "materialized_view", "function", "procedure", "trigger", "index"]) {
      expect(ids).not.toContain(absent);
    }

    // Druid SQL has no row-level DML at all, which is the same measurement behind
    // the manifest offering no inline row edit, so no kind accepts a row write.
    expect((capabilities.objectKinds ?? []).every((kind) => kind.acceptsRowWrites === false)).toBe(true);
    await provider.disconnect();
  });

  /**
   * The ABSENCE, asserted in both directions (#789).
   *
   * Druid contributes no Source tab, and this is what says so on purpose rather than by
   * nobody having written a read yet. The population is pinned BY NAME first, because a
   * `some`, a `filter` and an `every` over an empty array each answer the thing this test
   * wants to hear, so a declaration that lost every kind would certify the absence of
   * source over nothing at all.
   *
   * Both members Studio's `kindHasSource` reads are pinned per kind, `hasSource` and
   * `sourceLanguage`: that derivation is what the route and the row menu read, so it is the
   * answer that decides whether a Source tab can be opened at all.
   *
   * The pairing itself - a declaration and a method that must agree - is the module's:
   * src/objects.ts exports no source read. Which of the three reasons each kind's absence is,
   * is in `docs/providers/druid.md` section 6.1.
   */
  test("declares no source-bearing kind and implements no source read", async () => {
    const provider = objectProvider();
    const capabilities = provider.getCapabilities();
    const kinds = capabilities.objectKinds ?? [];

    expect(kinds.map((kind) => kind.id)).toEqual(["datasource", "lookup", "system_table"]);
    expect(kinds.filter((kind) => kind.hasSource === true).map((kind) => kind.id)).toEqual([]);
    expect(kinds.filter((kind) => kind.hasSource !== true).map((kind) => kind.id)).toEqual([
      "datasource",
      "lookup",
      "system_table",
    ]);
    expect(kinds.filter((kind) => kind.sourceLanguage !== null).map((kind) => kind.id)).toEqual([]);
    // The module, because the record's calls are built from what it exports: no source read
    // to offer, which is why the manifest offers none.
    expect("readObjectSource" in objects).toBe(false);

    await provider.disconnect();
  });

  /**
   * The PRESENCE, and it is the whole declaration on this engine (#789).
   *
   * Druid is one of the three type-ids that declare `hasColumns` on every kind they have, so
   * invariant 8's negative direction iterates zero times here and the positive direction is the
   * only one carrying this provider: that is why the contract test below holds every listed kind
   * to answering columns and why this test asserts the population by name first. A `filter` over a
   * declaration that lost a kind would answer the same thing as a declaration that is right.
   *
   * The answers are the measurement behind the declaration, not a restatement of it: a datasource
   * answers its dimensions and metrics, a lookup answers `k` and `v` - which is why `lookup` is
   * `role: "config"` and still declares columns - and a `sys` table answers its own projection.
   */
  test("declares hasColumns on every kind, and every kind answers a column a reader can be shown", async () => {
    installObjectReplies();
    const provider = objectProvider();
    const capabilities = provider.getCapabilities();
    const kinds = capabilities.objectKinds ?? [];

    expect(kinds.filter((kind) => kind.hasColumns === true).map((kind) => kind.id)).toEqual([
      "datasource",
      "lookup",
      "system_table",
    ]);
    // No kind abstains, so there is nothing here that answers `columns: []`.
    expect(kinds.filter((kind) => kind.hasColumns !== true).map((kind) => kind.id)).toEqual([]);

    const details = [
      await provider.describeObject([OBJECT_SCHEMA, "libredb_objects_orders"], "datasource"),
      await provider.describeObject(["lookup", "libredb_country_names"], "lookup"),
      await provider.describeObject(["sys", "servers"], "system_table"),
    ];
    for (const detail of details) {
      expect(detail.columns.length).toBeGreaterThan(0);
      for (const column of detail.columns) {
        expect(typeof column.name).toBe("string");
        expect(column.name.trim()).not.toBe("");
        expect(typeof column.type).toBe("string");
        expect(column.type.trim()).not.toBe("");
      }
    }

    await provider.disconnect();
  });

  test("satisfies the shared object surface contract", async () => {
    installObjectReplies();
    const provider = objectProvider();

    // The server orders the schemas by name, so the FIRST container it answers is
    // `INFORMATION_SCHEMA`, holding four system tables, while the datasources a person
    // came for sit in `druid`.
    //
    // The expectation names its container instead. `INFORMATION_SCHEMA`, `lookup` and
    // `sys` are each still exercised end to end - count, listing and describe - in the
    // internals block below, so nothing stops being measured.
    const container = [OBJECT_SCHEMA];
    const expectedKinds: Record<string, number> = { datasource: 4, lookup: 0, system_table: 0 };
    const sample = { path: [OBJECT_SCHEMA, "libredb_objects_orders"], kind: "datasource" };
    const declared = new Map(provider.getCapabilities().objectKinds.map((kind) => [kind.id, kind]));

    // The containers listed are the ones the engine publishes.
    expect((await provider.listContainers()).map((entry) => entry.path)).toEqual(SCHEMATA_NAMES.map((name) => [name]));

    // The counts name exactly the declared kinds, each with the expected count, none refused.
    const counts = await provider.countObjects(container);
    expect(Object.keys(counts).sort()).toEqual([...declared.keys()].sort());
    for (const [kind, count] of Object.entries(expectedKinds)) expect(counts[kind]).toEqual({ count });

    for (const kind of Object.keys(expectedKinds)) {
      // Every kind lists as many objects as it counted, each under its container, no two on one path.
      // oxlint-disable-next-line no-await-in-loop -- each kind is listed in turn, its count already read.
      const listed = await provider.listObjects(container, kind);
      expect(listed.length).toBe(expectedKinds[kind]);
      const paths = listed.map((object) => JSON.stringify(object.path));
      expect(new Set(paths).size).toBe(paths.length);
      for (const object of listed) expect(object.path.slice(0, container.length)).toEqual(container);
      if (listed.length === 0) continue;

      // The bulk read describes exactly the objects the listing named.
      // oxlint-disable-next-line no-await-in-loop -- the batch of a kind is read once its listing is.
      const batch = await provider.describeObjects(container, kind);
      expect(batch.details.map((detail) => JSON.stringify(detail.path))).toEqual(paths);
      // Every kind declares `hasColumns`, so every object a listed kind holds answers columns: the
      // negative direction runs zero times here, and the population is pinned by name above.
      expect(declared.get(kind)?.hasColumns).toBe(true);
      for (const detail of batch.details) expect(detail.columns.length).toBeGreaterThan(0);
    }

    // The sample is described by the path the listing gave it, not as the test typed it.
    const listedSample = (await provider.listObjects(container, sample.kind)).find(
      (object) => JSON.stringify(object.path) === JSON.stringify(sample.path),
    );
    if (listedSample === undefined) throw new Error(`the listing does not hold ${JSON.stringify(sample.path)}`);
    const detail = await provider.describeObject(listedSample.path, sample.kind);
    expect(detail.path).toEqual(listedSample.path);
    expect(detail.columns.length).toBeGreaterThan(0);
    await provider.disconnect();
  });
});

/**
 * The rest of the object surface: the catalog reads behind each kind, the detail rows,
 * the refusals and the two derivations standing ruling 5g names. Kept OUT of the
 * `object surface` describe above so `-t "object surface"` still runs exactly the two
 * conformance tests.
 */
describe("object surface internals", () => {
  test("the container list is READ from the server, not hardcoded to three schemas", async () => {
    installObjectReplies();
    const provider = objectProvider();

    const containers = await provider.listContainers();

    // Five, measured on a bare 37.0.0 cluster. The plan behind #789 said three. `view`
    // is a real schema this build can hold nothing in, and `INFORMATION_SCHEMA` is a
    // real schema holding four system tables, so both are containers.
    expect(containers).toEqual([
      { path: ["INFORMATION_SCHEMA"], name: "INFORMATION_SCHEMA", level: 0, isSessionDefault: false },
      { path: ["druid"], name: "druid", level: 0, isSessionDefault: true },
      { path: ["lookup"], name: "lookup", level: 0, isSessionDefault: false },
      { path: ["sys"], name: "sys", level: 0, isSessionDefault: false },
      { path: ["view"], name: "view", level: 0, isSessionDefault: false },
    ]);
    expect(sqlWith("containerName")).toBe(
      'SELECT SCHEMA_NAME AS "containerName" FROM INFORMATION_SCHEMA.SCHEMATA ORDER BY SCHEMA_NAME',
    );
    // And the statement carries no schema list of its own: a cluster whose extensions
    // publish a schema this code has never heard of still shows it.
    expect(sqlWith("containerName")).not.toContain("IN (");
  });

  test("nothing nests under a schema, so a parent path answers empty without a read", async () => {
    installObjectReplies();
    const provider = objectProvider();

    expect(await provider.listContainers(["druid"])).toEqual([]);
    // The control: no statement was sent at all, so this is an answer rather than an
    // empty read.
    expect(sentAnything("containerName")).toBe(false);
  });

  test("a container row with no usable name is skipped rather than addressed as empty", async () => {
    replyFor = (sql) =>
      sql.includes("containerName") ? ok(druidBody(["containerName"], [[""], ["druid"]])) : objectReply(sql);
    const provider = objectProvider();

    expect((await provider.listContainers()).map((container) => container.name)).toEqual(["druid"]);
  });

  test("the count and the listing read ONE subquery, which is what makes them agree", async () => {
    installObjectReplies();
    const provider = objectProvider();

    await provider.countObjects([OBJECT_SCHEMA]);
    await provider.listObjects([OBJECT_SCHEMA], "datasource");

    // Standing ruling 5f, held by construction rather than by two statements agreeing:
    // the count GROUPs the same text the listing FILTERs, so there is no second WHERE
    // clause for the two to drift apart in.
    const subquery = [
      'SELECT TABLE_NAME AS "objectName",',
      "CASE WHEN TABLE_TYPE = 'SYSTEM_TABLE' THEN 'system_table'",
      "WHEN TABLE_SCHEMA = 'lookup' THEN 'lookup'",
      "ELSE 'datasource' END AS \"objectKind\"",
      "FROM INFORMATION_SCHEMA.TABLES",
      "WHERE TABLE_SCHEMA = 'druid'",
    ].join(" ");
    expect(sqlWith("objectCount")).toContain(subquery);
    expect(sqlWith("\"objectKind\" = 'datasource'")).toContain(subquery);
  });

  test("the kind expression is TOTAL, so a TABLE_TYPE this build never saw is still an object", async () => {
    installObjectReplies();
    const provider = objectProvider();

    await provider.countObjects([OBJECT_SCHEMA]);
    const counting = sqlWith("objectCount");

    // Standing ruling 5a. The last arm has no predicate, so every row of
    // INFORMATION_SCHEMA.TABLES lands in exactly one declared kind. An inclusion list
    // of known TABLE_TYPEs would drop an unknown one out of the count AND the listing
    // at once, which keeps the badge agreeing with the folder while the object cannot
    // be reached at all.
    expect(counting).toContain("ELSE 'datasource' END");
    expect(counting).not.toContain("TABLE_TYPE IN (");
    expect(counting).not.toContain("TABLE_TYPE = 'TABLE'");
  });

  test("a lookup is told from a datasource by its SCHEMA, because both are TABLE", async () => {
    installObjectReplies();
    const provider = objectProvider();

    const lookups = await provider.listObjects(["lookup"], "lookup");
    const datasources = await provider.listObjects([OBJECT_SCHEMA], "datasource");

    // Measured on 37.0.0: a LOADED lookup has an INFORMATION_SCHEMA.TABLES row whose
    // TABLE_TYPE is 'TABLE', exactly like a datasource's, so the type cannot tell them
    // apart and the schema is the only thing that can.
    expect(lookups.map((object) => object.name)).toEqual(["libredb_country_names", "libredb_status_labels"]);
    expect(lookups.every((object) => object.kind === "lookup")).toBe(true);
    expect(datasources.every((object) => object.kind === "datasource")).toBe(true);
    expect(datasources.map((object) => object.name)).not.toContain("libredb_country_names");
  });

  test("the system tables of sys and INFORMATION_SCHEMA are objects, not a hidden schema", async () => {
    installObjectReplies();
    const provider = objectProvider();

    const counts = await provider.countObjects(["sys"]);
    const listed = await provider.listObjects(["sys"], "system_table");

    // Six in `sys`, measured. Without this kind both system schemas would open onto
    // nothing at all while `sys.segments` is right there to be selected from.
    expect(counts.system_table).toEqual({ count: 6 });
    expect(listed.map((object) => object.name)).toEqual([
      "segments",
      "server_properties",
      "server_segments",
      "servers",
      "supervisors",
      "tasks",
    ]);
  });

  test("every declared kind is counted in every schema, so an empty folder still badges", async () => {
    installObjectReplies();
    const provider = objectProvider();

    // The seeded zeros. `druid` holds three datasources and no lookup and no system
    // table, and both of those are `{count: 0}` rather than missing: a missing kind
    // means the ENGINE has no such concept, which would draw no folder at all.
    expect(await provider.countObjects([OBJECT_SCHEMA])).toEqual({
      datasource: { count: 4 },
      lookup: { count: 0 },
      system_table: { count: 0 },
    });
    // The schema the engine publishes and this build can put nothing in: three zeros,
    // no refusal, no missing kind.
    expect(await provider.countObjects(["view"])).toEqual({
      datasource: { count: 0 },
      lookup: { count: 0 },
      system_table: { count: 0 },
    });
  });

  test("a count row for a kind Druid never declared cannot create a folder", async () => {
    // `toString` is the shape that matters: `row.kind in counts` walks the prototype
    // chain and would pass, so the guard is `Object.hasOwn`.
    replyFor = (sql) =>
      sql.includes("objectCount")
        ? ok(
            druidBody(
              ["objectKind", "objectCount"],
              [
                ["toString", 9],
                ["datasource", 2],
              ],
            ),
          )
        : objectReply(sql);
    const provider = objectProvider();

    const counts = await provider.countObjects([OBJECT_SCHEMA]);

    expect(Object.keys(counts).sort()).toEqual(["datasource", "lookup", "system_table"]);
    expect(counts.datasource).toEqual({ count: 2 });
  });

  test("a count row with no readable kind or no readable number leaves the seed alone", async () => {
    replyFor = (sql) =>
      sql.includes("objectCount")
        ? ok(
            druidBody(
              ["objectKind", "objectCount"],
              [
                ["", 4],
                ["datasource", "not a number"],
              ],
            ),
          )
        : objectReply(sql);
    const provider = objectProvider();

    expect(await provider.countObjects([OBJECT_SCHEMA])).toEqual({
      datasource: { count: 0 },
      lookup: { count: 0 },
      system_table: { count: 0 },
    });
  });

  test("a count that arrives as a quoted decimal string is still a number", async () => {
    // The transport quotes an integer at the edge of the JS safe range before parsing,
    // so both encodings reach the mapper (spec section 3). 2^53 is used rather than
    // 2^53 + 1 because `KindCount.count` is a JS number: the larger value cannot be
    // written as a literal at all, and asserting what it rounds to would pin a lie.
    replyFor = (sql) =>
      sql.includes("objectCount")
        ? ok(druidBody(["objectKind", "objectCount"], [["datasource", "9007199254740992"]]))
        : objectReply(sql);
    const provider = objectProvider();

    expect(await provider.countObjects([OBJECT_SCHEMA])).toEqual({
      datasource: { count: 9007199254740992 },
      lookup: { count: 0 },
      system_table: { count: 0 },
    });
  });

  test("a refused count carries Druid's own sentence against every kind, never a zero", async () => {
    replyFor = (sql) => (sql.includes("objectCount") ? fail(403, deniedBody("FORBIDDEN")) : objectReply(sql));
    const provider = objectProvider();

    const counts = await provider.countObjects([OBJECT_SCHEMA]);

    // A `druid-basic-security` cluster answers FORBIDDEN for a schema a role may not
    // see. "You may not read this" and "this schema holds nothing" are different facts,
    // and the sentence is Druid's own rather than this product's prefix of it.
    for (const kind of ["datasource", "lookup", "system_table"]) {
      expect(counts[kind]).toEqual({ unavailable: "Unauthorized" });
    }
  });

  test("an apostrophe in a datasource name is escaped by DOUBLING and nothing else", async () => {
    installObjectReplies();
    const provider = objectProvider();

    const detail = await provider.describeObject([OBJECT_SCHEMA, "libredb_o'brien"], "datasource");

    // The fixture really holds this datasource: `libredb_o'brien` ingests and appears in
    // INFORMATION_SCHEMA.TABLES, so the escape is exercised rather than asserted. The
    // fake parses the literal back out, which is why a broken escape fails here rather
    // than returning the wrong object.
    expect(detail.columns.map((column) => column.name)).toEqual(["__time", "note"]);
    expect(sqlWith("columnName")).toContain("AND TABLE_NAME = 'libredb_o''brien'");
    // And measured: a backslash is an ordinary character inside a Druid literal
    // (`SELECT LENGTH('a\b')` is 3), so a backslash rule would corrupt a legal name
    // rather than protect anything.
    expect(sqlWith("columnName")).not.toContain("\\");
  });

  test("a backslash in a datasource name is passed straight through, because it is not an escape", async () => {
    installObjectReplies();
    const provider = objectProvider();

    const detail = await provider.describeObject([OBJECT_SCHEMA, "libredb_back\\slash"], "datasource");

    // The fixture holds this datasource too, and this is the measurement that decides
    // the rule: on the live cluster `TABLE_NAME = 'libredb_back\slash'` with ONE
    // backslash matches it and `'libredb_back\\slash'` matches nothing. So the
    // ClickHouse spelling of this helper, which escapes both, would draw the object in
    // the tree and then fail to describe it.
    expect(detail.columns.map((column) => column.name)).toEqual(["__time", "note"]);
    expect(sqlWith("columnName")).toContain("AND TABLE_NAME = 'libredb_back\\slash'");
  });

  test("the listing is ordered over the path SEGMENTS, not over a stringified path", async () => {
    installObjectReplies();
    const provider = objectProvider();

    const names = (await provider.listObjects([OBJECT_SCHEMA], "datasource")).map((object) => object.name);

    // Code points, and the apostrophe (0x27) sorts below both the hyphen's successors
    // and the underscore (0x5F). `JSON.stringify` would compare the escape sequences
    // instead, which is the spelling standing ruling 5g forbids.
    expect(names).toEqual([
      "libredb-objects-events",
      "libredb_back\\slash",
      "libredb_o'brien",
      "libredb_objects_orders",
    ]);
  });

  test("the tree's order is the provider's own, not the order the rows arrived in", async () => {
    // The statement carries `ORDER BY "objectName"` and the live cluster honours it, so
    // the segment sort is belt and braces there. It is not decoration: the tree
    // addresses by PATH, this is the one rule shared with every other provider in #789,
    // and nothing in the transport promises that a proxy, a merge across Brokers or a
    // later build preserves the server's order. So the rows arrive reversed here and
    // the answer must still be ordered.
    replyFor = (sql) =>
      sql.includes("objectKind") && !sql.includes("objectCount")
        ? ok(
            druidBody(
              ["objectName"],
              [["libredb_objects_orders"], ["libredb_o'brien"], ["libredb_back\\slash"], ["libredb-objects-events"]],
            ),
          )
        : objectReply(sql);
    const provider = objectProvider();

    const names = (await provider.listObjects([OBJECT_SCHEMA], "datasource")).map((object) => object.name);

    expect(names).toEqual([
      "libredb-objects-events",
      "libredb_back\\slash",
      "libredb_o'brien",
      "libredb_objects_orders",
    ]);
  });

  test("an object row with no usable name is skipped rather than addressed as empty", async () => {
    replyFor = (sql) =>
      sql.includes("objectKind") && !sql.includes("objectCount")
        ? ok(druidBody(["objectName"], [[""], ["libredb_objects_orders"]]))
        : objectReply(sql);
    const provider = objectProvider();

    const objects = await provider.listObjects([OBJECT_SCHEMA], "datasource");

    expect(objects.map((object) => object.name)).toEqual(["libredb_objects_orders"]);
  });

  test("a kind Druid does not declare is refused by the DECLARATION, before any read", async () => {
    installObjectReplies();
    const provider = objectProvider();

    // The kinds this engine does not have. Each one is a folder the tree never draws,
    // and asking for it is a caller mistake rather than an empty answer.
    for (const kind of ["view", "function", "procedure", "trigger"]) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal is awaited in turn, so a read sent by one cannot hide behind another.
      await expect(provider.listObjects([OBJECT_SCHEMA], kind)).rejects.toThrow(
        `Druid declares no object kind "${kind}"`,
      );
      // oxlint-disable-next-line no-await-in-loop -- as above.
      await expect(provider.describeObject([OBJECT_SCHEMA, "x"], kind)).rejects.toThrow(
        `Druid declares no object kind "${kind}"`,
      );
    }
    expect(sentAnything("objectName")).toBe(false);
    expect(sentAnything("columnName")).toBe(false);
  });

  test("a container path of the wrong shape raises instead of reading a segment of it", async () => {
    installObjectReplies();
    const provider = objectProvider();

    // An empty folder looks exactly like a schema holding nothing, which is the worst
    // way to report a caller that built the path from another engine's model.
    await expect(provider.countObjects([])).rejects.toThrow("A Druid container path is [schema], received []");
    await expect(provider.listObjects(["a", "b"], "datasource")).rejects.toThrow(
      'A Druid container path is [schema], received ["a","b"]',
    );
    await expect(provider.describeObject([OBJECT_SCHEMA], "datasource")).rejects.toThrow(
      'A Druid "datasource" path is [schema, name], received ["druid"]',
    );
  });

  test("describeObject reads the LAST segment as the name and the DECLARED level as the schema", async () => {
    installObjectReplies();
    const provider = objectProvider();

    const detail = await provider.describeObject([OBJECT_SCHEMA, "libredb_objects_orders"], "datasource");

    expect(detail.path).toEqual([OBJECT_SCHEMA, "libredb_objects_orders"]);
    expect(sqlWith("columnName")).toContain("WHERE TABLE_SCHEMA = 'druid' AND TABLE_NAME = 'libredb_objects_orders'");
    expect(detail.columns).toEqual([
      { name: "__time", type: "TIMESTAMP", nullable: false, isPrimary: false },
      { name: "order_id", type: "VARCHAR", nullable: true, isPrimary: false },
      { name: "country", type: "VARCHAR", nullable: true, isPrimary: false },
      { name: "status", type: "VARCHAR", nullable: true, isPrimary: false },
      { name: "quantity", type: "BIGINT", nullable: true, isPrimary: false },
      { name: "amount", type: "DOUBLE", nullable: true, isPrimary: false },
    ]);
    // `__time` is mandatory, sorted and NOT unique - 50 rows carry 30 distinct values
    // on the #265 fixture - and `isPrimary` means PRIMARY KEY to every consumer of it.
    // Nothing in a Druid datasource is unique, so no column is ever primary.
    expect(detail.columns.every((column) => column.isPrimary === false)).toBe(true);
    // No index and no foreign key, by construction rather than by omission: every
    // dimension is indexed inside its segment and there is no DDL that could declare
    // either one.
    expect(detail.indexes).toEqual([]);
    expect(detail.foreignKeys).toEqual([]);
  });

  test("one catalog answers the columns of all three kinds", async () => {
    installObjectReplies();
    const provider = objectProvider();

    const lookup = await provider.describeObject(["lookup", "libredb_country_names"], "lookup");
    const systemTable = await provider.describeObject(["sys", "servers"], "system_table");

    // Measured: INFORMATION_SCHEMA.COLUMNS answers for a lookup's k and v and for a
    // `sys` table's own columns, so no kind here answers three empty arrays and there
    // is no per-kind branch to get wrong.
    expect(lookup.columns.map((column) => column.name)).toEqual(["k", "v"]);
    expect(systemTable.columns.map((column) => column.name)).toEqual(["server", "host"]);
  });

  test("a describe that matches no catalog row raises instead of describing an empty object", async () => {
    installObjectReplies();
    const provider = objectProvider();

    // Every object of every declared kind has at least one column - a datasource always
    // has `__time`, a lookup always has `k` and `v` - so no rows means it is not there
    // under that name in this schema.
    await expect(provider.describeObject([OBJECT_SCHEMA, "gone"], "datasource")).rejects.toThrow(
      "No Druid datasource named gone in druid",
    );
  });

  test("a column row the catalog could not place is skipped rather than named empty", async () => {
    replyFor = (sql) =>
      sql.includes("columnName")
        ? ok(
            druidBody(
              ["tableName", "columnName", "dataType", "isNullable"],
              [
                ["libredb_objects_orders", "", "VARCHAR", "YES"],
                ["libredb_objects_orders", "order_id", "", "YES"],
              ],
            ),
          )
        : objectReply(sql);
    const provider = objectProvider();

    const detail = await provider.describeObject([OBJECT_SCHEMA, "libredb_objects_orders"], "datasource");

    // The nameless row is gone, and the one whose DATA_TYPE the server left empty keeps
    // Druid's own word for a type its SQL layer cannot name rather than showing a blank.
    expect(detail.columns).toEqual([{ name: "order_id", type: "OTHER", nullable: true, isPrimary: false }]);
  });

  test("a refused object read reaches the caller as this repo's own error type", async () => {
    const provider = objectProvider();
    denyEverything();

    // Unlike the count, which answers `{unavailable}` per kind, the three reads that
    // throw go through the provider's own mapping, so a permission failure is the
    // package's DruidAuthenticationError and not a bare transport error.
    await expect(provider.listContainers()).rejects.toBeInstanceOf(DruidAuthenticationError);
    await expect(provider.listObjects([OBJECT_SCHEMA], "datasource")).rejects.toBeInstanceOf(DruidAuthenticationError);
    await expect(provider.describeObject([OBJECT_SCHEMA, "x"], "datasource")).rejects.toBeInstanceOf(
      DruidAuthenticationError,
    );
  });

  test("both object reads arm the client deadline LATER than the server's", async () => {
    installObjectReplies();
    const provider = objectProvider();

    await provider.countObjects([OBJECT_SCHEMA]);

    // Equal deadlines are a race the client wins, and winning it replaces Druid's
    // classified TIMEOUT envelope with a bare abort that says nothing useful.
    const deadline = sentOptions[sentOptions.length - 1]?.clientDeadlineMs;
    expect(deadline).toBe(15_000 + 5_000);
    expect(bodyWith("objectCount").context).toEqual({ timeout: 15_000 });
  });

  // ==========================================================================
  // Standing ruling 5g: the two derivations, pinned on a ONE-LEVEL engine
  // --------------------------------------------------------------------------
  // Druid declares one container level, so `path[0]` for the schema and a hardcoded
  // depth of 1 are both behaviour-identical to the derived form here, and this
  // provider's own fixture can never tell them apart. Three spellings of that defect
  // shipped in this epic for exactly that reason, each found a review later than the
  // last. So the declaration is swapped for a TWO-level one through `getCapabilities`
  // and the reads are driven all the way to a BOUND VALUE. A test that stopped at the
  // refusal path is how the third spelling survived two providers and a review round.
  // ==========================================================================

  test("a two-level declaration binds the SCHEMA level, not the first segment", async () => {
    installObjectReplies();
    const provider = objectProvider();
    const real = provider.getCapabilities();
    spyOn(provider, "getCapabilities").mockReturnValue({
      ...real,
      containerLevels: [
        { id: "catalog", label: "Catalog", labelPlural: "Catalogs" },
        { id: "schema", label: "Schema", labelPlural: "Schemas" },
      ],
    });

    // The catalog segment is deliberately NOT the string "druid". Druid's own catalog
    // really is called `druid` and so is its main schema, so a two-level test written
    // with the engine's own names binds the same string either way and certifies the
    // defect it exists to catch - which is how standing ruling 5g's third spelling
    // survived two providers and a review round.
    await provider.countObjects(["other_catalog", OBJECT_SCHEMA]);
    await provider.listObjects(["other_catalog", OBJECT_SCHEMA], "datasource");
    const detail = await provider.describeObject(
      ["other_catalog", OBJECT_SCHEMA, "libredb_objects_orders"],
      "datasource",
    );

    // The BOUND VALUE, three times. `path[0]` would bind `other_catalog` here and read
    // a schema that does not exist.
    expect(sqlWith("objectCount")).toContain("WHERE TABLE_SCHEMA = 'druid'");
    expect(sqlWith("\"objectKind\" = 'datasource'")).toContain("WHERE TABLE_SCHEMA = 'druid'");
    expect(sqlWith("columnName")).toContain("WHERE TABLE_SCHEMA = 'druid' AND TABLE_NAME = 'libredb_objects_orders'");
    // And the object's own name is the LAST segment rather than `path[1]`, which is the
    // second spelling of the same defect.
    expect(detail.path).toEqual(["other_catalog", OBJECT_SCHEMA, "libredb_objects_orders"]);
  });

  test("a two-level declaration makes the DEPTH follow the declaration, not a constant", async () => {
    installObjectReplies();
    const provider = objectProvider();
    const real = provider.getCapabilities();
    spyOn(provider, "getCapabilities").mockReturnValue({
      ...real,
      containerLevels: [
        { id: "catalog", label: "Catalog", labelPlural: "Catalogs" },
        { id: "schema", label: "Schema", labelPlural: "Schemas" },
      ],
    });

    // A hardcoded `container.length !== 1` would refuse the two-segment path the
    // declaration now requires, and accept the one-segment path it now forbids. Both
    // arms are asserted, and the message names the declared levels rather than a
    // constant shape.
    await expect(provider.countObjects([OBJECT_SCHEMA])).rejects.toThrow(
      'A Druid container path is [catalog, schema], received ["druid"]',
    );
    await expect(provider.describeObject([OBJECT_SCHEMA, "libredb_objects_orders"], "datasource")).rejects.toThrow(
      'A Druid "datasource" path is [catalog, schema, name], received ["druid","libredb_objects_orders"]',
    );
  });

  test("comparePaths orders by SEGMENT, which a stringified path does not", () => {
    // The two shapes standing ruling 5g forbids `JSON.stringify` for. Druid's own
    // listing is all one depth and every name is a plain identifier, so neither case
    // can arise from this engine's fixture: the function is exported and driven
    // directly rather than left to a mutation nothing could kill.
    //
    // Mixed depth: `["a"]` before `["a","b"]`. Stringified, `["a","b"]` sorts FIRST,
    // because the separator `,` (0x2C) is below the terminator `]` (0x5D).
    expect(comparePaths(["a"], ["a", "b"])).toBeLessThan(0);
    expect(comparePaths(["a", "b"], ["a"])).toBeGreaterThan(0);
    expect(comparePaths(["a", "b"], ["a", "b"])).toBe(0);
    // And the escape: a quote (0x22) is below a backslash (0x5C) by code point, while
    // JSON writes both as `\"` and `\\` and reverses them.
    expect(comparePaths(['a"b'], ["a\\b"])).toBeLessThan(0);
    // The first differing segment decides, not the last.
    expect(comparePaths(["a", "z"], ["b", "a"])).toBeLessThan(0);
  });

  test("a declaration with no schema level raises rather than reading 'undefined'", async () => {
    installObjectReplies();
    const provider = objectProvider();
    const real = provider.getCapabilities();
    spyOn(provider, "getCapabilities").mockReturnValue({
      ...real,
      containerLevels: [{ id: "catalog", label: "Catalog", labelPlural: "Catalogs" }],
    });

    // Falling through to `undefined` would reach the literal as the string "undefined"
    // and quietly read a schema of that name, which returns an empty folder rather than
    // an error.
    await expect(provider.countObjects(["druid"])).rejects.toThrow(
      'A Druid path needs a "schema" container level and a segment for it; the declaration is [catalog] and the path is ["druid"]',
    );
  });
});

/**
 * The bulk column read (#789), the fifth method.
 *
 * Druid was one of the two type-ids that fell out of the four implementation waves, and
 * nothing went red because the shared conformance helper skipped a provider that did not
 * declare the method at all. So the property the helper could not check is asserted here
 * directly rather than delegated: the batch describes EVERY object `listObjects` names for
 * that container and kind, and an unbounded call leaves `truncated` absent.
 *
 * Everything here was measured against the running Apache Druid 37.0.0 cluster rather than
 * reasoned about: the `LEFT JOIN` over `INFORMATION_SCHEMA`, the `ORDER BY` and `LIMIT`
 * inside the target subquery, and the collation the cut runs under.
 */
describe("the bulk column read", () => {
  const DATASOURCES = ["libredb-objects-events", "libredb_back\\slash", "libredb_o'brien", "libredb_objects_orders"];

  test("describes EVERY object the listing names, in ONE round trip, with no truncation", async () => {
    installObjectReplies();
    const provider = objectProvider();

    const listed = await provider.listObjects([OBJECT_SCHEMA], "datasource");
    sentSql = [];
    const batch = await provider.describeObjects([OBJECT_SCHEMA], "datasource");

    // The property the helper could not check until this wave. Not "every detail was
    // listed", which a batch dropping one object also satisfies, but the two sets being
    // EQUAL: a bulk read that quietly loses a table is the #414 absence this epic exists
    // to stop.
    expect(batch.details.map((detail) => detail.path)).toEqual(listed.map((object) => object.path));
    expect(batch.details.map((detail) => detail.path[1])).toEqual(DATASOURCES);
    // Unbounded, so nothing may claim a bound.
    expect(batch.truncated).toBeUndefined();
    // ONE round trip for the folder, not one per object.
    expect(sentSql).toHaveLength(1);
  });

  test("every column set is what describeObject answers for the same object, column for column", async () => {
    installObjectReplies();
    const provider = objectProvider();

    const batch = await provider.describeObjects([OBJECT_SCHEMA], "datasource");
    for (const detail of batch.details) {
      // oxlint-disable-next-line no-await-in-loop -- each detail is compared with its single read in turn.
      const single = await provider.describeObject(detail.path, "datasource");
      expect(detail).toEqual(single);
    }
    // The control: the loop above is only worth anything if it ran over more than one
    // object, and a zero-iteration loop certifies nothing (standing ruling 5b).
    expect(batch.details.length).toBe(4);
  });

  test("all three declared kinds answer, because no Druid kind is columnless", async () => {
    installObjectReplies();
    const provider = objectProvider();

    const lookups = await provider.describeObjects(["lookup"], "lookup");
    const system = await provider.describeObjects(["sys"], "system_table");

    expect(lookups.details.map((detail) => detail.path)).toEqual([
      ["lookup", "libredb_country_names"],
      ["lookup", "libredb_status_labels"],
    ]);
    expect(lookups.details[0].columns.map((column) => column.name)).toEqual(["k", "v"]);
    // Measured: `INFORMATION_SCHEMA.COLUMNS` answers for a lookup, for a `sys` table and
    // for a datasource alike, so unlike every other engine in this epic there is no kind
    // here that answers an empty batch without a round trip.
    expect(system.details).toHaveLength(6);
  });

  test("a bounded read returns the bound, reports it, and reports the CALLER's limit", async () => {
    installObjectReplies();
    const provider = objectProvider();

    const batch = await provider.describeObjects([OBJECT_SCHEMA], "datasource", 2);

    expect(batch.details.map((detail) => detail.path[1])).toEqual(DATASOURCES.slice(0, 2));
    // The ONE sentence, built by the shared helper rather than spelled here: a reason a
    // provider phrased for itself is how the same bound came to read three ways.
    expect(batch.truncated).toEqual({
      limit: 2,
      reason: "the bulk column read was bounded at 2 objects by its caller",
    });
    // `limit + 1` reaches the statement, which is what tells a saturated read from an
    // exact one without a second count, and the extra object is dropped here.
    expect(sqlWith("LEFT JOIN")).toContain("LIMIT 3)");
  });

  test("a bound that is not reached reports no truncation", async () => {
    installObjectReplies();
    const provider = objectProvider();

    const exact = await provider.describeObjects([OBJECT_SCHEMA], "datasource", 4);
    const spare = await provider.describeObjects([OBJECT_SCHEMA], "datasource", 9);

    expect(exact.details).toHaveLength(4);
    expect(exact.truncated).toBeUndefined();
    expect(spare.details).toHaveLength(4);
    expect(spare.truncated).toBeUndefined();
  });

  test("a limit that is not a positive whole number is refused rather than clamped", async () => {
    installObjectReplies();
    const provider = objectProvider();

    for (const limit of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal is awaited in turn, before the wire is checked.
      await expect(provider.describeObjects([OBJECT_SCHEMA], "datasource", limit)).rejects.toThrow(
        /positive whole number/,
      );
    }
    // Refused BEFORE the wire, which matters more here than on a binding engine: this
    // transport has no parameter channel, so the guard is what keeps anything but digits
    // out of the statement text.
    expect(sentAnything("LEFT JOIN")).toBe(false);
  });

  test("an undeclared kind is refused by name, and a container path of the wrong length too", async () => {
    installObjectReplies();
    const provider = objectProvider();

    await expect(provider.describeObjects([OBJECT_SCHEMA], "view")).rejects.toThrow(
      'Druid declares no object kind "view"',
    );
    await expect(provider.describeObjects([], "datasource")).rejects.toThrow(
      "A Druid container path is [schema], received []",
    );
    expect(sentAnything("LEFT JOIN")).toBe(false);
  });

  test("an object with no column row at all is still in the batch, because membership is the TARGET's", async () => {
    // A LEFT JOIN, not an inner one. The engine says every Druid object has at least one
    // column, so no fixture row can produce this - and a bulk read whose membership came
    // from the COLUMN read would lose an object the folder lists the moment one did.
    replyFor = (sql) =>
      sql.includes("LEFT JOIN INFORMATION_SCHEMA.COLUMNS")
        ? ok(
            druidBody(
              ["tableName", "columnName", "dataType", "isNullable"],
              [
                ["libredb-objects-events", null, null, null],
                ["libredb_objects_orders", "__time", "TIMESTAMP", "NO"],
              ],
            ),
          )
        : objectReply(sql);
    const provider = objectProvider();

    const batch = await provider.describeObjects([OBJECT_SCHEMA], "datasource");

    expect(batch.details.map((detail) => [detail.path[1], detail.columns.length])).toEqual([
      ["libredb-objects-events", 0],
      ["libredb_objects_orders", 1],
    ]);
  });

  test("the bulk statement is the listing's own target, joined to the column catalog", async () => {
    installObjectReplies();
    const provider = objectProvider();

    await provider.describeObjects([OBJECT_SCHEMA], "datasource");
    const unbounded = sqlWith("LEFT JOIN");
    sentSql = [];
    await provider.describeObjects([OBJECT_SCHEMA], "datasource", 2);
    const bounded = sqlWith("LEFT JOIN");

    // Pinned by LITERAL, because the fake dispatches on statement text and cannot see a
    // rewrite of it (standing ruling 5b). Both were run against the live 37.0.0 cluster.
    expect(unbounded).toBe(
      'SELECT t."objectName" AS "tableName", c.COLUMN_NAME AS "columnName", ' +
        'c.DATA_TYPE AS "dataType", c.IS_NULLABLE AS "isNullable" FROM (' +
        'SELECT "objectName" FROM (SELECT TABLE_NAME AS "objectName", ' +
        "CASE WHEN TABLE_TYPE = 'SYSTEM_TABLE' THEN 'system_table' WHEN TABLE_SCHEMA = 'lookup' THEN 'lookup' " +
        "ELSE 'datasource' END AS \"objectKind\" FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = 'druid') " +
        'WHERE "objectKind" = \'datasource\' ORDER BY "objectName") t ' +
        "LEFT JOIN INFORMATION_SCHEMA.COLUMNS c ON c.TABLE_SCHEMA = 'druid' AND c.TABLE_NAME = t.\"objectName\" " +
        'ORDER BY t."objectName", c.ORDINAL_POSITION',
    );
    // The bound is the ONLY difference, and it is inside the target rather than on the
    // joined rows: a `LIMIT` on the outer statement would cut COLUMNS, not objects.
    expect(bounded).toBe(unbounded.replace('ORDER BY "objectName") t', 'ORDER BY "objectName" LIMIT 3) t'));
  });

  test("the target is built by the SAME function the listing uses", async () => {
    installObjectReplies();
    const provider = objectProvider();

    await provider.listObjects([OBJECT_SCHEMA], "datasource");
    const listing = sqlWith("\"objectKind\" = 'datasource'");
    sentSql = [];
    await provider.describeObjects([OBJECT_SCHEMA], "datasource");

    // Every caller joins the two answers on path, so the two statements share one target
    // rather than being two that happen to agree.
    expect(sqlWith("LEFT JOIN")).toContain(`FROM (${listing}) t`);
  });

  test("a two-level declaration binds the SCHEMA segment and builds paths at the declared depth", async () => {
    installObjectReplies();
    const provider = objectProvider();
    const real = provider.getCapabilities();
    spyOn(provider, "getCapabilities").mockReturnValue({
      ...real,
      containerLevels: [
        { id: "catalog", label: "Catalog", labelPlural: "Catalogs" },
        { id: "schema", label: "Schema", labelPlural: "Schemas" },
      ],
    });

    const batch = await provider.describeObjects(["other_catalog", OBJECT_SCHEMA], "datasource");

    // Standing ruling 5g, driven to a BOUND VALUE and not to a refusal. `container[0]`
    // would bind `other_catalog` into both the target and the join key.
    expect(sqlWith("LEFT JOIN")).toContain("WHERE TABLE_SCHEMA = 'druid'");
    expect(sqlWith("LEFT JOIN")).toContain("ON c.TABLE_SCHEMA = 'druid'");
    expect(batch.details.map((detail) => detail.path)).toEqual(
      DATASOURCES.map((name) => ["other_catalog", OBJECT_SCHEMA, name]),
    );
    // And a hardcoded depth would have refused this path outright.
    await expect(provider.describeObjects([OBJECT_SCHEMA], "datasource")).rejects.toThrow(
      'A Druid container path is [catalog, schema], received ["druid"]',
    );
  });

  test("the batch is sorted by comparePaths, which is not the order the cluster cut by", async () => {
    // The cross-cutting finding Task 26a-2 measured on three engines, re-measured here:
    // `U&'\+00e000' < U&'\+01f600'` is TRUE on this cluster, the UTF-8 byte order, while
    // a JavaScript sort compares UTF-16 code units and puts U+1F600 first. So a bounded
    // cut's MEMBERSHIP is the cluster's and the ORDER of the answer is ours.
    replyFor = (sql) =>
      sql.includes("LEFT JOIN INFORMATION_SCHEMA.COLUMNS")
        ? ok(
            druidBody(
              ["tableName", "columnName", "dataType", "isNullable"],
              [
                ["\u{e000}", "a", "VARCHAR", "YES"],
                ["\u{1f600}", "b", "VARCHAR", "YES"],
              ],
            ),
          )
        : objectReply(sql);
    const provider = objectProvider();

    const batch = await provider.describeObjects([OBJECT_SCHEMA], "datasource");

    expect(batch.details.map((detail) => detail.path[1])).toEqual(["\u{1f600}", "\u{e000}"]);
  });
});
