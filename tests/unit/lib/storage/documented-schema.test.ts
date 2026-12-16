/**
 * The table definitions docs/STORAGE.md prints are the ones `initialize()` creates: a DBA who creates the tables by hand
 * before an upgrade (docs/STORAGE.md, "Manual Table Creation (Optional)") must end with the store the server would have
 * made. Both places that print them, the manual steps and the schema reference, are read, for both engines.
 */
import { describe, expect, mock, test } from "bun:test";
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";

const sent: string[] = [];
const query = async (sql: string, params?: unknown[][]) => {
  sent.push(sql);
  // Every index is missing, so initialize creates each one.
  return { rows: sql.includes("to_regclass(index_name)") ? params![0].map((index_name) => ({ index_name })) : [] };
};
mock.module("pg", () => ({
  Pool: class extends EventEmitter {
    query = query;
    connect = async () => Object.assign(new EventEmitter(), { query, release: () => {} });
    end = async () => {};
  },
}));

import { PostgresStorageProvider } from "@/lib/storage/providers/postgres";
import { SQLiteStorageProvider } from "@/lib/storage/providers/sqlite";

const DOCUMENT = readFileSync(join(import.meta.dir, "../../../../docs/STORAGE.md"), "utf8");

/** Every `CREATE` statement of `sql`, comments dropped and whitespace collapsed, in no order. */
function definitions(sql: string): string[] {
  return sql
    .replace(/--.*$/gm, "")
    .split(";")
    .map((statement) => statement.replace(/\s+/g, " ").trim())
    .filter((statement) => statement.startsWith("CREATE "))
    .sort();
}

/** The printed schemas of one engine: the SQL blocks that define every table in full. */
function printed(engine: "sqlite" | "postgres"): string[][] {
  const blocks = [...DOCUMENT.matchAll(/```sql\n([\s\S]*?)```/g)].map((match) => match[1]);
  const full = blocks.filter(
    (block) => block.includes("CREATE TABLE IF NOT EXISTS user_storage (") && !block.includes("..."),
  );
  return full
    .filter((block) => block.includes("TIMESTAMPTZ") === (engine === "postgres"))
    .map((block) => definitions(block).filter((statement) => !statement.includes("idx_user_storage_user_id")));
}

describe("the documented storage schema", () => {
  test("on SQLite, both printed schemas are what initialize creates", async () => {
    const dir = mkdtempSync(join(tmpdir(), "libredb-documented-schema-"));
    const file = join(dir, "store.db");
    try {
      const provider = new SQLiteStorageProvider(file);
      await provider.initialize();
      await provider.close();
      const store = new Database(file);
      const rows = store.prepare("SELECT sql FROM sqlite_master WHERE sql IS NOT NULL").all() as { sql: string }[];
      store.close();
      // SQLite keeps a definition as it was written, without IF NOT EXISTS.
      const created = rows.map(({ sql }) =>
        sql.replace(/^CREATE (TABLE|UNIQUE INDEX|INDEX) /, "CREATE $1 IF NOT EXISTS "),
      );
      expect(printed("sqlite")).toEqual([definitions(created.join(";")), definitions(created.join(";"))]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("on PostgreSQL, both printed schemas are what initialize creates", async () => {
    const provider = new PostgresStorageProvider("postgresql://localhost:5432/test");
    await provider.initialize();
    await provider.close();
    const created = definitions(sent.join(";"));
    expect(created).toHaveLength(14);
    expect(printed("postgres")).toEqual([created, created]);
  });
});
