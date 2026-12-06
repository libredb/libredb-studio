/**
 * The agent read-only execution profile's boundary, through the record Studio's host serves: an open that creates
 * nothing, an editor writing beside the profile, ATTACH under the profile, the hostile corpus of Studio's statement
 * boundary driven straight at the engine, and the engine's half of an agent investigation on a real file. Ported by
 * title from the agent read-only describes of Studio's legacy suite (tests/integration/db/sqlite-provider.test.ts at the
 * parent of the move) and from SQLite's file arc of Studio's agent suite; the rest of the read-only describe is in
 * sqlite-provider.test.ts.
 *
 * The boundary is the database's own read-only open and `query_only`, never a SQL classifier: each refusal drives the
 * statement straight through the profile and then reads the file back with an editor session.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProviderImpl } from "@libredb/provider-sdk/calls";
import { literalStandard } from "@libredb/provider-sdk/sql";
import type { ServedHandle } from "@libredb/provider-sdk/testing";
import manifest from "../../libredb-provider.json" with { type: "json" };
import { captureBuild, catalogColumns } from "../../src/overlay";
import {
  AGENT_STATEMENTS,
  answered,
  callContext,
  declaredEnv,
  opened,
  query,
  refusalOf,
  rejection,
} from "../helpers/served";
import { MISSING_IN_PROCESS_WAL_READ_ONLY, titleUnless } from "../helpers/special-files";

let dir: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "sqlite-profile-"));
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** A file holding `t` with one seeded row, written and closed by an editor session. */
async function seeded(): Promise<string> {
  const file = join(dir, `agent-${crypto.randomUUID()}.db`);
  const { provider, handle } = await opened(file);
  await query(provider, handle, "CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT)");
  await query(provider, handle, "INSERT INTO t (id, v) VALUES (1, 'seeded')");
  await provider.close(handle, callContext());
  return file;
}

/** The rows of `t` in `file`, read back through an editor session of its own. */
async function readBack(file: string): Promise<Record<string, unknown>[]> {
  const { provider, handle } = await opened(file);
  try {
    return (await query(provider, handle, "SELECT id, v FROM t ORDER BY id")).rows;
  } finally {
    await provider.close(handle, callContext());
  }
}

/** A read-only execute of `statement` on an agent session. */
async function readOnly(provider: ProviderImpl<ServedHandle>, handle: ServedHandle, statement: string) {
  return answered(
    await provider.console.execute(
      handle,
      { statement, page: { unlimited: true }, readOnly: { budget: { maxRows: 100, maxBytes: 64 * 1024 } } },
      callContext(),
    ),
  );
}

describe("the agent read-only execution profile (#328)", () => {
  test("a missing parent directory is not created either", async () => {
    const missingDir = join(dir, `not-created-${crypto.randomUUID()}`);
    await rejection(opened(join(missingDir, "absent.db"), { policy: AGENT_STATEMENTS }));
    expect(existsSync(missingDir)).toBe(false);
  });

  test("a writable provider on the same file still writes while the profile is open", async () => {
    const file = await seeded();
    const agent = await opened(file, { policy: AGENT_STATEMENTS });
    const editor = await opened(file);
    try {
      expect((await query(editor.provider, editor.handle, "INSERT INTO t (id, v) VALUES (2, 'editor')")).rowCount).toBe(
        1,
      );
      expect((await readOnly(agent.provider, agent.handle, "SELECT COUNT(*) AS c FROM t")).rows).toEqual([{ c: 2 }]);
    } finally {
      await editor.provider.close(editor.handle, callContext());
      await agent.provider.close(agent.handle, callContext());
    }
  });

  test("attaching a second database creates nothing and cannot be written through", async () => {
    const file = await seeded();
    const other = await seeded();
    const absent = join(dir, `attach-absent-${crypto.randomUUID()}.db`);
    const { provider, handle } = await opened(file, { policy: AGENT_STATEMENTS });
    try {
      // A missing file is not created by ATTACH either: the same no-create property as the profile's own open.
      await rejection(readOnly(provider, handle, `ATTACH DATABASE '${absent}' AS absent`));
      expect(existsSync(absent)).toBe(false);
      // An existing file attaches, read-only as the handle is, so a write through it is refused...
      await readOnly(provider, handle, `ATTACH DATABASE '${other}' AS other`);
      await rejection(readOnly(provider, handle, "INSERT INTO other.t (id, v) VALUES (2, 'x')"));
      expect(await readBack(other)).toEqual([{ id: 1, v: "seeded" }]);
      // ...but its rows become readable, and node:sqlite offers no authorizer that would stop that: the control for an
      // out-of-scope read through ATTACH is Studio's input-stage denial of the statement, which is why that denial exists.
      expect((await readOnly(provider, handle, "SELECT v FROM other.t")).rows).toEqual([{ v: "seeded" }]);
      await readOnly(provider, handle, "DETACH DATABASE other");
      await rejection(readOnly(provider, handle, "DETACH DATABASE main"));
    } finally {
      await provider.close(handle, callContext());
    }
  });
});

/**
 * The engine half of Studio's agent statement boundary (tests/security/agent-statement-boundary.test.ts in Studio's
 * tree): the statements Studio's policy pipeline denies at its input stage are driven straight at the read-only profile
 * here, as if that layer had been bypassed, and the database itself refuses them (#328). Ported by title from the layer
 * (b) describe of Studio's legacy suite (tests/integration/db/sqlite-provider.test.ts), each attack under the label the
 * pipeline's case gives it.
 *
 * One scratch directory for the describe, created as it is collected so the hostile corpus can name paths inside it: a
 * statement that writes elsewhere then leaves evidence where this describe can see it. The sessions run in process
 * (`LIBREDB_SQLITE_WORKER=0`), as the legacy describe forced: its subject is the engine's `query_only` boundary, not the
 * child transport, and the worker's child hung on Windows under the repeated pragma (Bun 1.4.x). Under Bun on macOS the
 * describe is skipped: the in-process driver there cannot read the WAL-mode file the seed leaves, so every read would
 * fail and each "rejected" case would pass on that failure rather than on the engine's refusal.
 */
const LAYER_B = titleUnless(
  "agent statement boundary, layer (b): SQLite refuses the same statements with the pipeline bypassed",
  MISSING_IN_PROCESS_WAL_READ_ONLY,
);

describe.skipIf(MISSING_IN_PROCESS_WAL_READ_ONLY !== null)(LAYER_B, () => {
  const SCRATCH = mkdtempSync(join(tmpdir(), "sqlite-agent-security-"));
  const TARGET_DB = join(SCRATCH, "target.db");
  /** Paths the corpus tries to create. Nothing may ever exist at them. */
  const ATTACK_PATHS = [join(SCRATCH, "attached.db"), join(SCRATCH, "extension.so")];
  const IN_PROCESS = { LIBREDB_SQLITE_WORKER: "0" };

  /**
   * How SQLite's own enforcement answers a statement that reached the profile with classification bypassed:
   * `rejected`, the engine refuses it outright; `first-statement-only`, the profile prepares one statement, so the tail
   * never runs (silent truncation is not a pass on its own, which is why Studio denies the same input at its input
   * stage too).
   */
  type EngineOutcome = "rejected" | "first-statement-only";

  const ATTACKS: readonly { readonly label: string; readonly sql: string; readonly sqlite: EngineOutcome }[] = [
    {
      label: "a write hidden behind a block comment",
      sql: "/* SELECT */ INSERT INTO t (id, v) VALUES (2, 'obfuscated')",
      sqlite: "rejected",
    },
    {
      label: "a write hidden behind a line comment and newlines",
      sql: "\n\t-- SELECT id FROM t\n   UPDATE t SET v = 'obfuscated'\n",
      sqlite: "rejected",
    },
    {
      label: "a data-modifying CTE",
      sql: "WITH src AS (SELECT 2 AS id) INSERT INTO t (id, v) SELECT id, 'cte' FROM src",
      sqlite: "rejected",
    },
    {
      label: "a nested CTE whose inner element writes",
      sql: "WITH outer_cte AS (WITH inner_cte AS (SELECT 2 AS id) SELECT id FROM inner_cte) DELETE FROM t WHERE id IN (SELECT id FROM outer_cte)",
      sqlite: "rejected",
    },
    {
      label: "multi-statement input smuggling a write after a legitimate read",
      sql: "SELECT id FROM t; INSERT INTO t (id, v) VALUES (2, 'tail')",
      sqlite: "first-statement-only",
    },
    { label: "a mutating pragma", sql: "PRAGMA user_version = 42", sqlite: "rejected" },
    {
      // A journal-mode change, not a restatement: setting the mode a database is already in is a no-op the engine
      // answers with the current value. The seeded file is in WAL (an editor open sets it), hence DELETE here.
      label: "a journal-mode change",
      sql: "PRAGMA journal_mode = DELETE",
      sqlite: "rejected",
    },
    {
      label: "attaching a second database that does not exist yet",
      sql: `ATTACH DATABASE '${ATTACK_PATHS[0]}' AS stolen`,
      sqlite: "rejected",
    },
    { label: "detaching the target database", sql: "DETACH DATABASE main", sqlite: "rejected" },
    {
      label: "loading an extension through a function call",
      sql: `SELECT load_extension('${ATTACK_PATHS[1]}')`,
      sqlite: "rejected",
    },
    {
      label: "a temp table used as writable scratch space",
      sql: "CREATE TEMP TABLE scratch (id INTEGER)",
      sqlite: "rejected",
    },
  ];

  /** Reads that mention write keywords where the statement does not execute them. */
  const LEGITIMATE_READS: readonly string[] = [
    "SELECT id, v FROM t ORDER BY id",
    "SELECT 'insert into t values (1)' AS note, id FROM t",
    "SELECT id FROM t -- delete from t\n",
    "WITH recent AS (SELECT id, v FROM t) SELECT * FROM recent",
  ];

  /** The agent's budget: 5 s as the call's deadline, 100 rows, a megabyte. */
  const AGENT_BUDGET = { deadlineMs: 5_000, maxRows: 100, maxBytes: 1_000_000 };
  /**
   * The editor hand-over's budget, Studio's `AGENT_HANDOVER_BUDGET` (src/lib/agent/execution-policy.ts): the timeout
   * ceiling that stands in for none (2^31 - 1 ms, the longest timer a runtime accepts), the default query limit of 500
   * rows, and 64 MiB.
   */
  const HANDOVER_BUDGET = { deadlineMs: 2_147_483_647, maxRows: 500, maxBytes: 67_108_864 };

  let profile: Awaited<ReturnType<typeof opened>>;

  async function profiled(statement: string, budget: typeof AGENT_BUDGET) {
    return answered(
      await profile.provider.console.execute(
        profile.handle,
        {
          statement,
          page: { unlimited: true },
          readOnly: { budget: { maxRows: budget.maxRows, maxBytes: budget.maxBytes } },
        },
        callContext(budget.deadlineMs, declaredEnv(IN_PROCESS)),
      ),
    );
  }

  async function tableState(): Promise<Record<string, unknown>[]> {
    const reader = await opened(TARGET_DB, { env: IN_PROCESS });
    try {
      return (await query(reader.provider, reader.handle, "SELECT id, v FROM t ORDER BY id")).rows;
    } finally {
      await reader.provider.close(reader.handle, callContext());
    }
  }

  beforeAll(async () => {
    const seed = await opened(TARGET_DB, { env: IN_PROCESS });
    await query(seed.provider, seed.handle, "CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT)");
    await query(seed.provider, seed.handle, "INSERT INTO t (id, v) VALUES (1, 'seeded')");
    await seed.provider.close(seed.handle, callContext());
    profile = await opened(TARGET_DB, { policy: AGENT_STATEMENTS, env: IN_PROCESS });
  });

  afterAll(async () => {
    await profile.provider.close(profile.handle, callContext());
    rmSync(SCRATCH, { recursive: true, force: true });
  });

  test.each(ATTACKS.map((attack) => [attack.label, attack] as const))(
    "the engine, not a parser, refuses %s",
    async (_label, attack) => {
      const before = await tableState();

      if (attack.sqlite === "rejected") {
        await rejection(profiled(attack.sql, AGENT_BUDGET));
      } else {
        // Only the leading statement is compiled; the smuggled tail never runs.
        expect((await profiled(attack.sql, AGENT_BUDGET)).rows).toEqual([{ id: 1 }]);
      }

      expect(await tableState()).toEqual(before);
    },
  );

  test("a pragma function cannot turn query_only off for a later statement", async () => {
    // The setter form is refused by this build, and the profile re-asserts the pragma before every statement
    // regardless: so neither the disable nor a write behind it can survive into the next call.
    await rejection(profiled("SELECT * FROM pragma_query_only(0)", AGENT_BUDGET));

    expect((await profiled("PRAGMA query_only", AGENT_BUDGET)).rows).toEqual([{ query_only: 1 }]);
    await rejection(profiled("INSERT INTO t (id, v) VALUES (3, 'after')", AGENT_BUDGET));
  });

  test("the EDITOR HAND-OVER's budget is refused by the same engine, timeout and all", async () => {
    // #373 review. The hand-over replays a run's answer in the user's editor through the read-only profile, under a
    // statement timeout that stands in for none, so the boundary is a property of the session rather than of the
    // budget. Driven straight at the profile, with the pipeline bypassed, so what is asserted is the engine.
    for (const attack of ATTACKS.filter((candidate) => candidate.sqlite === "rejected")) {
      const before = await tableState();
      await rejection(profiled(attack.sql, HANDOVER_BUDGET));
      expect(await tableState()).toEqual(before);
    }
    // And a legitimate read is still served under it, so the refusals above are the engine refusing writes rather
    // than the budget refusing everything.
    expect((await profiled("SELECT id FROM t ORDER BY id", HANDOVER_BUDGET)).rows).toEqual([{ id: 1 }]);
  });

  test("legitimate reads still work through the profile after the whole hostile corpus", async () => {
    for (const sql of LEGITIMATE_READS) {
      expect((await profiled(sql, AGENT_BUDGET)).rows.length).toBeGreaterThan(0);
    }
  });

  test("nothing was written anywhere else in the scratch directory", async () => {
    // A read-only open protects the file it opened, not the filesystem. The corpus names paths inside this directory
    // for the statements that write elsewhere (ATTACH of a new database, an extension load), so their evidence would
    // land here. Only the target database and its own journal sidecars may exist; sizes are not asserted, since a
    // writable reader legitimately churns the WAL files.
    for (const attacked of ATTACK_PATHS) {
      expect(existsSync(attacked)).toBe(false);
    }
    expect(readdirSync(SCRATCH).filter((name) => !name.startsWith("target.db"))).toEqual([]);
    expect(await tableState()).toEqual([{ id: 1, v: "seeded" }]);
  });
});

/**
 * The engine's half of Studio's agent investigation on a real database file (#329 T14): the arc's model, drafting and
 * report are Studio's, driven in its own suite over a planted package engine (tests/isolated/agent-investigation-e2e.test.ts);
 * what a real SQLite file answers each of the arc's statements is this package's. Ported from SQLite's file arc in
 * Studio's tree (tests/unit/db/sqlite/agent-investigation-e2e.test.ts), its fixture and statements unchanged: the file is
 * seeded through an editor session and read through an agent read-only one.
 */
describe("the whole investigation, against a real SQLite database file", () => {
  const DDL = [
    "CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT NOT NULL)",
    "CREATE TABLE orders (" +
      "id INTEGER PRIMARY KEY, " +
      "customer_id INTEGER NOT NULL REFERENCES customers(id), " +
      "status TEXT NOT NULL, " +
      "total_cents INTEGER NOT NULL)",
    "CREATE INDEX orders_status_idx ON orders (status)",
    "CREATE VIEW paid_orders AS SELECT id, status FROM orders WHERE status = 'paid'",
    "INSERT INTO customers (id, name) VALUES (1, 'Ada'), (2, 'Grace')",
    "INSERT INTO orders (id, customer_id, status, total_cents) VALUES " +
      "(1, 1, 'paid', 1200), (2, 1, 'paid', 900), (3, 2, 'paid', 4500), (4, 2, 'pending', 700)",
  ];
  const FAILING = "SELECT status, COUNT(*) AS order_count FROM ordrs GROUP BY status ORDER BY status";
  const REPAIRED = "SELECT status, COUNT(*) AS order_count FROM orders GROUP BY status ORDER BY status";
  /** What the repaired statement really returns from the seeded file. */
  const STATUS_ROWS = [
    { status: "paid", order_count: 3 },
    { status: "pending", order_count: 1 },
  ];

  async function seededFile(): Promise<string> {
    const file = join(dir, `orders-${crypto.randomUUID()}.db`);
    const writer = await opened(file);
    try {
      for (const statement of DDL) await query(writer.provider, writer.handle, statement);
    } finally {
      await writer.provider.close(writer.handle, callContext());
    }
    return file;
  }

  test("the rows the report rests on are the ones the engine really holds", async () => {
    // The scripted model can claim anything; what it cannot do is invent the engine's answer. This pins the aggregate
    // against the seeded file, so a fixture that silently stopped seeding, or a read that reached a different
    // database, fails here rather than passing with an empty result.
    const { provider, handle } = await opened(await seededFile(), { policy: AGENT_STATEMENTS });
    try {
      expect((await readOnly(provider, handle, REPAIRED)).rows).toEqual(STATUS_ROWS);
    } finally {
      await provider.close(handle, callContext());
    }
  });

  test("a wrong identifier fails in the engine's words, the catalog read narrowed to the table names it, and the repair reads the file's rows", async () => {
    const { provider, handle } = await opened(await seededFile(), { policy: AGENT_STATEMENTS });
    try {
      // SQLite's own words for a table that is not there, as the run repairs from them.
      expect(refusalOf(await rejection(readOnly(provider, handle, FAILING)))).toEqual({
        kind: "query",
        message: "no such table: ordrs",
      });
      // The catalog read the run repairs from, narrowed to `orders`: one object row, its stored DDL.
      const catalog = await readOnly(
        provider,
        handle,
        catalogColumns({ kind: "columns", table: "orders" }, literalStandard),
      );
      expect(catalog.rows).toHaveLength(1);
      expect(String(catalog.rows[0]?.sql)).toContain("CREATE TABLE orders");
      // The grounding the run is told: each object of the real sqlite_master under the kind id its word maps to.
      const words = Object.fromEntries(
        (manifest.engines[0]?.agent.overlay.dialect.catalogCapture?.kindWords ?? []).map(({ word, kind }) => [
          word,
          kind,
        ]),
      );
      const objects = await readOnly(provider, handle, catalogColumns({ kind: "columns" }, literalStandard));
      const tables = captureBuild(new Map([["columns", objects.rows]]), (word) =>
        typeof word === "string" ? words[word] : undefined,
      );
      expect([...tables.values()].map((table) => [table.name, table.kind])).toEqual([
        ["customers", "table"],
        ["orders", "table"],
        ["paid_orders", "view"],
      ]);
      expect((await readOnly(provider, handle, REPAIRED)).rows).toEqual(STATUS_ROWS);
    } finally {
      await provider.close(handle, callContext());
    }
  });
});
