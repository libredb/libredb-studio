/**
 * The SQL segments composer (src/lib/db/sql-segments-compose.ts): the one module that composes an engine's SQL text,
 * SQL writing and migration DDL, each at its none where the declaration leaves it out. Each default is read from the
 * SDK's table of absent readings (`absentReading`), never written here, so the test reads the defaults from the same
 * table.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { absentReading } from "@libredb/provider-sdk/absent-readings";
import type { EngineDeclaration } from "@libredb/provider-sdk/manifest";
import { composeSqlSegments } from "@/lib/db/sql-segments-compose";

const MINIMAL_MANIFEST = join(
  import.meta.dir,
  "..",
  "..",
  "..",
  "packages/provider-sdk/tests/fixtures/minimal-manifest.json",
);

/** The one engine the SDK's minimal fixture declares, which states all three segments. */
function statingEngine(): EngineDeclaration {
  const manifest = JSON.parse(readFileSync(MINIMAL_MANIFEST, "utf8")) as { engines: EngineDeclaration[] };
  return manifest.engines[0] as EngineDeclaration;
}

describe("composeSqlSegments", () => {
  test("an engine that leaves its SQL text, SQL writing and migration DDL out composes each as none, and one that states them composes each as stated", () => {
    const stating = statingEngine();
    const { sqlText, sqlWriting, migrationDdl, ...rest } = stating;
    if (sqlText === undefined || sqlWriting === undefined || migrationDdl === undefined) {
      throw new Error("the minimal fixture states every SQL segment");
    }
    const leaving: EngineDeclaration = rest;

    expect(composeSqlSegments(leaving)).toEqual({
      sqlText: absentReading("engines[].sqlText"),
      sqlWriting: absentReading("engines[].sqlWriting"),
      migrationDdl: absentReading("engines[].migrationDdl"),
    });
    expect(absentReading("engines[].sqlText")).toBeNull();
    expect(absentReading("engines[].sqlWriting")).toBeNull();
    expect(absentReading("engines[].migrationDdl")).toBeNull();

    const composed = composeSqlSegments(stating);
    expect(composed.sqlText).toBe(sqlText);
    expect(composed.sqlWriting).toBe(sqlWriting);
    expect(composed.migrationDdl).toBe(migrationDdl);
  });
});
