/**
 * SQLite's grounding capture: the two catalog reads its overlay declares, the tables, keys and indexes its builder reads
 * out of the stored DDL, the kind words `sqlite_master` types objects with, and the guard that holds those words to the
 * kinds SQLite's provider declares. Each case was a case of the shared snapshot tests
 * (tests/unit/lib/agent/context-snapshot.test.ts) that used SQLite as its engine; they moved here by title, driven by
 * the shared statistics harness (tests/helpers/schema-stats-harness.ts), the same spy pair the snapshot suite uses, so
 * SQLite's switch moves this file into its package, or names each title in its case table, and edits no shared test.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { captureContextSnapshot } from "@/lib/agent/context-snapshot";
import { engineServerDialect } from "@/lib/agent/languages/engines/server";
import type { AgentContextSnapshot } from "@/lib/agent/types";
import { createDatabaseProvider } from "@/lib/db/factory";
import type { ObjectKindSpec } from "@/lib/db/types";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import type { DatabaseConnection, QueryResult } from "@/lib/types";
import { type Harness, harness, result } from "../../../helpers/schema-stats-harness";

// The agent's statements run through the host core's read-only execute, so this file installs one for its runs.
beforeAll(() => installHostCore(createHostCore(), "test"));
afterAll(forgetHostCore);

const SQLITE_OBJECTS = [
  {
    name: "orders",
    type: "table",
    sql: "CREATE TABLE orders (id INTEGER PRIMARY KEY, customer_id INTEGER NOT NULL REFERENCES customers (id), total REAL)",
  },
  { name: "customers", type: "table", sql: "CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT)" },
];

const SQLITE_INDEXES = [
  { name: "orders_customer_idx", tbl_name: "orders", sql: "CREATE INDEX orders_customer_idx ON orders (customer_id)" },
];

async function answerSqlite(sql: string): Promise<QueryResult> {
  return result(sql.includes("'index'") ? SQLITE_INDEXES : SQLITE_OBJECTS);
}

/**
 * An agent-mode run on a SQLite connection whose provider answers every statement with `answer`, its capabilities
 * declaring `objectKinds` where given.
 */
function sqliteRun(
  answer: (sql: string) => Promise<QueryResult> = answerSqlite,
  objectKinds?: readonly ObjectKindSpec[],
): Harness {
  const h = harness("sqlite", answer, "agent");
  if (objectKinds === undefined) return h;
  return { ...h, context: { ...h.context, capabilities: { ...h.context.capabilities, objectKinds } } };
}

async function captured(h: Harness): Promise<AgentContextSnapshot> {
  const capture = await captureContextSnapshot(h.context);
  if (capture.kind !== "captured") throw new Error(`expected a snapshot, got ${capture.kind}`);
  return capture.snapshot;
}

describe("captureContextSnapshot on SQLite", () => {
  test("takes two reads, because the table DDL carries the relations as well", async () => {
    const h = sqliteRun();

    await captureContextSnapshot(h.context);

    expect(h.statements()).toHaveLength(2);
    expect(h.statements()[0]).toContain("'table', 'view'");
    expect(h.statements()[1]).toContain("'index'");
  });

  test("reads columns, keys and relations out of the stored DDL", async () => {
    const snapshot = await captured(sqliteRun());
    const orders = snapshot.objects.find((table) => table.name === "orders");

    expect(orders?.columns).toEqual([
      { name: "id", type: "INTEGER", nullable: true, isPrimary: true },
      { name: "customer_id", type: "INTEGER", nullable: false, isPrimary: false },
      { name: "total", type: "REAL", nullable: true, isPrimary: false },
    ]);
    expect(orders?.foreignKeys).toEqual([
      { columnName: "customer_id", referencedTable: "customers", referencedColumn: "id" },
    ]);
    expect(orders?.indexes).toEqual([{ name: "orders_customer_idx", columns: ["customer_id"], unique: false }]);
  });

  test("an index whose DDL cannot be read leaves the table's other indexes alone", async () => {
    const h = sqliteRun(async (sql: string) =>
      sql.includes("'index'")
        ? result([{ name: "broken", tbl_name: "orders", sql: "CREATE INDEX broken ON orders" }, ...SQLITE_INDEXES])
        : result(SQLITE_OBJECTS),
    );

    const snapshot = await captured(h);

    expect(snapshot.objects.find((table) => table.name === "orders")?.indexes).toEqual([
      { name: "orders_customer_idx", columns: ["customer_id"], unique: false },
    ]);
  });

  test("an index on a table the inventory does not carry is dropped, not invented", async () => {
    const h = sqliteRun(async (sql: string) =>
      sql.includes("'index'")
        ? result([{ name: "ghost_idx", tbl_name: "ghost", sql: "CREATE INDEX ghost_idx ON ghost (id)" }])
        : result(SQLITE_OBJECTS),
    );

    const snapshot = await captured(h);

    expect(snapshot.objects.map((table) => table.name)).toEqual(["customers", "orders"]);
  });
});

describe("captureContextSnapshot on SQLite: what the reading charged", () => {
  test("charges two on SQLite, because the dialect has two catalog reads and not three", async () => {
    const h = sqliteRun();

    const capture = await captureContextSnapshot(h.context);

    if (capture.kind !== "captured") throw new Error("expected a snapshot");
    expect(capture.charged?.statements).toBe(2);
  });
});

describe("captureContextSnapshot on SQLite: the kind, composed on the catalog path", () => {
  /** The kinds SQLite's provider declares, as a connection's capabilities carry them. */
  const SQLITE_KINDS: readonly ObjectKindSpec[] = [
    { id: "table", role: "relation", label: "Table", labelPlural: "Tables", acceptsRowWrites: true },
    { id: "view", role: "relation", label: "View", labelPlural: "Views" },
    { id: "index", role: "config", label: "Index", labelPlural: "Indexes" },
  ];

  const SQLITE_KINDED_ROWS = [
    { name: "orders", type: "table", sql: "CREATE TABLE orders (id INTEGER PRIMARY KEY)" },
    { name: "paid_orders", type: "view", sql: "CREATE VIEW paid_orders AS SELECT id FROM orders" },
  ];

  const answerKindedSqlite = async (sql: string): Promise<QueryResult> =>
    result(sql.includes("'index'") ? [] : SQLITE_KINDED_ROWS);

  test("on SQLite, sqlite_master's own word becomes the declared kind id", async () => {
    const snapshot = await captured(sqliteRun(answerKindedSqlite, SQLITE_KINDS));

    expect(Object.fromEntries(snapshot.objects.map((object) => [object.name, object.kind]))).toEqual({
      orders: "table",
      paid_orders: "view",
    });
    expect(snapshot.kinds).toEqual([
      { id: "table", role: "relation", label: "Table", labelPlural: "Tables" },
      { id: "view", role: "relation", label: "View", labelPlural: "Views" },
    ]);
  });
});

/**
 * The mapping is the PROVIDER's, pinned to its declaration (#789 ruling 5a).
 *
 * The composed path reads the ENGINE's word and a run must be told the PROVIDER's kind
 * id, or the run and the tree disagree about what a thing is. The right-hand side of
 * SQLite's `catalogCapture.kindWords` is therefore a copy of its provider's own kind ids,
 * and a copy that nothing checks is a copy that drifts, so this guard asks the
 * constructed provider for them (#981).
 */
describe("SQLite's composed kind vocabulary cannot drift from the provider's declaration", () => {
  const composedMap = (): Record<string, string> => {
    const capture = engineServerDialect("sqlite").catalogCapture;
    return capture === "unsupported" ? {} : { ...capture.kindWords };
  };

  /**
   * The provider's own sqlite kind ids (#981). Asking the constructed provider rather than
   * reading its module as text is what makes the guard independent of how the declaration
   * is laid out: the scrape it replaced matched a single-line entry only.
   *
   * Capabilities are type-driven, so this needs no socket, the same reason the
   * `provider-meta` route can read them off a provider it never connects.
   */
  const declaredSqliteKindIds = async (): Promise<string[]> => {
    const provider = await createDatabaseProvider({
      id: "kind-vocabulary-guard",
      name: "kind-vocabulary-guard",
      type: "sqlite",
      // The provider validates its config in the constructor and wants a file path, even
      // though capabilities are read without ever connecting. `:memory:` is the documented
      // way to satisfy that without naming a file.
      database: ":memory:",
      createdAt: new Date(0),
    } satisfies DatabaseConnection);
    return (provider.getCapabilities().objectKinds ?? []).map((kind) => kind.id);
  };

  test("on SQLite, the four words sqlite_schema types objects with are the four ids declared", async () => {
    // Read through the provider rather than its module's text (#981). The scrape this
    // replaced matched a single-line `{ id: "..."` entry only, so a kind declared across
    // two lines left BOTH sides one word shorter and the guard passed over a kind nothing
    // maps. The provider answers the same question without caring how the array is laid out.
    const declaredIds = await declaredSqliteKindIds();

    expect(declaredIds.length).toBeGreaterThan(0);
    // The identity map, which is the claim: `sqlite_schema.type` and the declared kind
    // ids are the same vocabulary, so neither side may gain a word alone.
    expect(composedMap()).toEqual(Object.fromEntries(declaredIds.map((id) => [id, id])));
  });

  test("a fifth declared kind that nothing maps fails the guard, however its entry is laid out", async () => {
    const composed = composedMap();
    const declaredIds = await declaredSqliteKindIds();

    // Control: the real declaration agrees, so the mutant below is the only difference.
    expect(composed).toEqual(Object.fromEntries(declaredIds.map((id) => [id, id])));
    // Mutant: one more declared kind, and the SAME comparison must stop holding.
    expect(composed).not.toEqual(Object.fromEntries([...declaredIds, "fifth_kind"].map((id) => [id, id])));
  });
});
