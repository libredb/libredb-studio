/**
 * SQLite's table profile: the profile statement its overlay composes, its GLOB digit-run test run on a live in-process
 * engine, and a foreign key covered by the index SQLite builds for a UNIQUE constraint (#502), read out of the stored
 * DDL by SQLite's own parser. Each case was a case of the shared profile tests (tests/unit/lib/agent/table-profile.test.ts)
 * that used SQLite as one of its dialects; they moved here by title, so SQLite's switch moves this file into its
 * package, or names each title in its case table, and edits no shared test.
 */
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { parseSqliteTableDdl } from "@/lib/agent/languages/sql/engines/sqlite-ddl";
import {
  composeTableProfile,
  DIGIT_RUN_LENGTH,
  findUnindexedForeignKeys,
  readTableProfile,
} from "@/lib/agent/table-profile";
import type { AgentInventoryObject } from "@/lib/agent/types";
import { inspectAgentStatement } from "@/lib/db/operations/statement-guard";
import type { ColumnSchema } from "@/lib/types";

const column = (name: string, type = "text"): ColumnSchema => ({ name, type, nullable: true, isPrimary: false });

const COLUMNS: ColumnSchema[] = [column("id", "integer"), column("email", "character varying"), column("status")];

describe("the composed statement on SQLite", () => {
  test("SQLite's profile passes the same statement guard a model-drafted read does", () => {
    for (const depth of ["basic", "distribution", "pattern"] as const) {
      const sql = composeTableProfile("sqlite", { segments: ["employee"], depth }, COLUMNS);
      expect(inspectAgentStatement(sql), depth).toBeNull();
    }
  });

  // B26: `LIKE` cannot express a run of digits, since `_` means "any character". SQLite spells the run as a GLOB of
  // the class repeated, run against a live engine below.
  test("SQLite's digit run is a GLOB of the class repeated", () => {
    const sqlite = composeTableProfile("sqlite", { segments: ["t"], depth: "pattern" }, COLUMNS);

    expect(sqlite).toContain(`"email" GLOB '*${"[0-9]".repeat(DIGIT_RUN_LENGTH)}*'`);
    expect(sqlite).not.toContain(" ~ ");
  });

  test("a schema is omitted on SQLite when none is given", () => {
    expect(composeTableProfile("sqlite", { segments: ["t"], depth: "basic" }, COLUMNS)).toContain('FROM "t"');
  });
});

describe("a foreign key covered by a constraint-created index (#502)", () => {
  /**
   * The SQLite blind spot, end to end and against a real engine.
   *
   * SQLite stores NO DDL for the index it builds to enforce a `UNIQUE` constraint,
   * so the composed index read (`sql IS NOT NULL`) returns nothing for it and the
   * key looked uncovered. The covering index is declared in the table's own DDL, so
   * the inventory is assembled here exactly as the SQLite capture assembles it:
   * columns, foreign keys AND constraint-created indexes all out of one
   * `CREATE TABLE`, and the control table proves the finding still fires when
   * there really is no index.
   */
  const inventory = (statements: readonly string[], name: string): AgentInventoryObject => {
    const database = new Database(":memory:");
    try {
      for (const statement of statements) database.run(statement);
      const row = database.prepare("SELECT sql FROM sqlite_master WHERE name = ?").get(name) as { sql: string };
      const definition = parseSqliteTableDdl(row.sql);
      return {
        name,
        columns: [...definition.columns],
        indexes: [...definition.indexes],
        foreignKeys: [...definition.foreignKeys],
      };
    } finally {
      database.close();
    }
  };

  const SCHEMA = [
    "CREATE TABLE parents (id INTEGER PRIMARY KEY)",
    "CREATE TABLE covered (id INTEGER PRIMARY KEY, parent_id INTEGER UNIQUE REFERENCES parents (id))",
    "CREATE TABLE composite (id INTEGER PRIMARY KEY, parent_id INTEGER, note TEXT, UNIQUE (parent_id, note), FOREIGN KEY (parent_id) REFERENCES parents (id))",
    "CREATE TABLE trailing (id INTEGER PRIMARY KEY, note TEXT, parent_id INTEGER, UNIQUE (note, parent_id), FOREIGN KEY (parent_id) REFERENCES parents (id))",
    "CREATE TABLE bare (id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES parents (id))",
  ];

  test("a UNIQUE constraint covers the key, and the covering index is not presented as a user index", () => {
    const table = inventory(SCHEMA, "covered");

    expect(findUnindexedForeignKeys(table)).toEqual([]);
    expect(Array.isArray(table.indexes) ? table.indexes.map((index) => index.name) : []).toEqual([
      "(unique constraint)",
    ]);
  });

  test("a composite UNIQUE covers the key it LEADS on, and not one it merely mentions", () => {
    expect(findUnindexedForeignKeys(inventory(SCHEMA, "composite"))).toEqual([]);
    // Prefix, not membership: `UNIQUE (note, parent_id)` cannot serve a lookup on
    // `parent_id` alone, so the finding stands.
    expect(findUnindexedForeignKeys(inventory(SCHEMA, "trailing")).map((f) => f.code)).toEqual(["fk_unindexed"]);
  });

  test("the control: a key with no index at all is still reported", () => {
    expect(findUnindexedForeignKeys(inventory(SCHEMA, "bare")).map((f) => f.code)).toEqual(["fk_unindexed"]);
  });
});

describe("the shape tests against a live engine", () => {
  /**
   * The composed `pattern` statement, executed by SQLite itself.
   *
   * The point is the GRAMMAR: `GLOB '*[0-9]…*'` is SQLite's spelling of a digit run
   * and `~ '[0-9]{9,}'` is PostgreSQL's, so neither can be established by reading the
   * composed string. This runs the SQLite arm end to end: compose, execute, read
   * back, derive findings. The PostgreSQL arm was run the same way against a live
   * PostgreSQL 18 and returned the same counts for the same rows; the measurement is
   * recorded beside the predicate in `src/lib/agent/table-profile.ts`.
   */
  const COLUMNS_LIVE: ColumnSchema[] = [column("id", "integer"), column("contact"), column("note")];

  const profileLive = (rows: readonly (readonly [number, string | null, string])[]) => {
    const database = new Database(":memory:");
    try {
      database.run('CREATE TABLE "people" (id INTEGER, contact TEXT, note TEXT)');
      for (const row of rows) database.run('INSERT INTO "people" VALUES (?, ?, ?)', row as never);

      const sql = composeTableProfile("sqlite", { segments: ["people"], depth: "pattern" }, COLUMNS_LIVE);
      const aggregate = database.query(sql).get() as Record<string, unknown>;
      return readTableProfile("people", "pattern", COLUMNS_LIVE, [aggregate]);
    } finally {
      database.close();
    }
  };

  test("a column of national ids is counted as a digit run and suspected; a column of prose is not", () => {
    // 24 rows, so the ratio findings apply at all (MIN_ROWS_FOR_RATIO_FINDINGS).
    const rows = Array.from({ length: 24 }, (_, index) => {
      const id = `1234567${String(index).padStart(2, "0")}`;
      return [index, id, `note number ${index}`] as const;
    });

    const profile = profileLive(rows);

    expect(profile?.rowCount).toBe(24);
    // Nine consecutive digits in every `contact`, none in a `note`: SQLite agrees.
    expect(profile?.columns[1]?.digitRun).toBe(24);
    expect(profile?.columns[2]?.digitRun).toBe(0);
    expect(profile?.columns[1]?.shaped).toBe(0);

    const suspected = profile?.findings.filter((finding) => finding.code === "suspected_pii") ?? [];
    expect(suspected.map((finding) => finding.column)).toEqual(["contact"]);
    expect(suspected[0]?.detail).toContain(`a run of ${DIGIT_RUN_LENGTH} or more digits`);
  });

  test("a run one digit short of the bound does not match, so a year or a price is not a suspicion", () => {
    // Eight digits, and a four-digit year in the note.
    const rows = Array.from({ length: 24 }, (_, index) => [index, `1234567${index % 10}`, "sold in 2026"] as const);

    const profile = profileLive(rows);

    expect(profile?.columns[1]?.digitRun).toBe(0);
    expect(profile?.columns[2]?.digitRun).toBe(0);
    expect(profile?.findings.map((finding) => finding.code)).not.toContain("suspected_pii");
  });

  test("the email shape still matches on the live engine, beside the digit run", () => {
    const rows = Array.from({ length: 24 }, (_, index) => [index, `user${index}@example.com`, "hello"] as const);

    const profile = profileLive(rows);

    expect(profile?.columns[1]?.shaped).toBe(24);
    expect(profile?.columns[1]?.digitRun).toBe(0);
    expect(profile?.findings.filter((finding) => finding.code === "suspected_pii")[0]?.detail).toContain(
      "an email address",
    );
  });
});
