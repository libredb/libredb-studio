import { describe, expect, test } from "bun:test";
import { suggestedQueryEffect } from "@/lib/agent/suggested-query";
import type { EngineRecord } from "@/lib/db/server-catalog";
import { publishedServerCatalog } from "../../../helpers/planted-client-catalog";

/** What a query inside an answer is labelled (#3889): a read, a change, or not known. */

const engine = (id: string): EngineRecord => {
  const record = publishedServerCatalog().engines.get(id);
  if (record === undefined) throw new Error(`the published catalog serves no ${id}`);
  return record;
};

describe("the effect of a suggested query", () => {
  const postgres = engine("postgres");

  test("a bounded read is a read", () => {
    for (const sql of [
      "SELECT name FROM employee",
      "WITH a AS (SELECT 1 AS n) SELECT n FROM a;",
      "SELECT 'delete from t' AS note",
    ]) {
      expect(suggestedQueryEffect(sql, postgres)).toBe("read");
    }
  });

  test("a statement that writes is a change, wherever the write stands", () => {
    for (const sql of [
      "UPDATE employee SET salary = 1 WHERE id = 2",
      "INSERT INTO employee (name) VALUES ('A')",
      "DELETE FROM employee",
      "CREATE INDEX i ON employee (name)",
      "ALTER TABLE employee ADD COLUMN x int",
      "DROP TABLE employee",
      "WITH gone AS (DELETE FROM employee RETURNING id) SELECT count(*) FROM gone",
      "/* SELECT */ UPDATE employee SET salary = 1",
      "SELECT 1; DELETE FROM employee",
      "BEGIN; INSERT INTO employee (name) VALUES ('A'); COMMIT",
    ]) {
      expect({ sql, effect: suggestedQueryEffect(sql, postgres) }).toEqual({ sql, effect: "change" });
    }
  });

  test("everything the classifier does not recognise is not known, and never called a read", () => {
    for (const sql of ["VACUUM employee", "SELECT 'open", "please run it", "-- only a comment", "SELECT 1; SELECT 2"]) {
      expect({ sql, effect: suggestedQueryEffect(sql, postgres) }).toEqual({ sql, effect: "unknown" });
    }
  });

  test("an engine whose text Studio does not read as SQL has no known query", () => {
    const other = [...publishedServerCatalog().engines.values()].find(({ grants }) => !grants.readsSqlText);
    if (other === undefined) throw new Error("every published engine reads as SQL");
    expect(suggestedQueryEffect("SELECT 1", other)).toBe("unknown");
  });
});
