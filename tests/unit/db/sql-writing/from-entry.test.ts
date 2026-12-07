/**
 * The browser reads an engine's SQL writing from its catalog entry, never its type (#2677, part c2): `sqlWritingOf`
 * composes the entry's SQL writing once per entry from Studio's SQL writing function table under the engine's id, so a
 * package engine naming Studio's shared functions (docs/providers/CONTRACT.md, clause S-16) composes as the server
 * composes its record's row. A name Studio holds no
 * function for under the engine's id is refused by name; no connection reads Studio's no-connection writing, and an
 * entry stating none has none.
 *
 * Every engine is read from a browser's copy of a catalog (tests/helpers/generator-engine.ts and
 * tests/helpers/planted-client-catalog.ts), the published one or one serving planted package engines whose ids are
 * generated at run time.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { ClientEngine } from "@/lib/catalog/client-catalog";
import type { SqlWritingFacts } from "@libredb/provider-sdk/manifest";
import type { SqlWritingEntry } from "@/lib/db/engine-catalog/projection";
import { SqlWrittenOnServerError, sqlWritingOf } from "@/lib/db/sql-writing";
import { NO_CONNECTION_SQL_WRITING } from "@/lib/db/sql-writing/no-connection";
import type { SqlWritingSpec } from "@/lib/db/sql-writing/types";
import { generatorEngine, plantedEngineId } from "../../../helpers/generator-engine";
import { withSqlWritingFacts } from "../../../helpers/package-catalog";
import { plantedClientCatalog } from "../../../helpers/planted-client-catalog";

/** Every function `value` holds, with its path, in member order: a type pattern and a type name set hold none. */
function functionsOf(value: unknown, at = "row"): [string, unknown][] {
  if (typeof value === "function") return [[at, value]];
  if (typeof value !== "object" || value === null || value instanceof RegExp || value instanceof Set) return [];
  return Object.entries(value).flatMap(([member, inner]) => functionsOf(inner, `${at}.${member}`));
}

/** `actual` equals `expected`, and each function it holds is the same function at the same path. */
function expectSameRow(actual: SqlWritingSpec | null, expected: SqlWritingSpec, id: string): void {
  expect([id, actual]).toEqual([id, expected]);
  const want = functionsOf(expected);
  const got = functionsOf(actual);
  expect([id, got.map(([at]) => at)]).toEqual([id, want.map(([at]) => at)]);
  for (const [index, [at, fn]] of want.entries()) expect([id, at, got[index][1] === fn]).toEqual([id, at, true]);
}

/** `engine` with its entry's SQL writing replaced by `sqlWriting`, a new entry object as a later catalog serves. */
function withSqlWriting(engine: ClientEngine, sqlWriting: SqlWritingEntry | null): ClientEngine {
  return { ...engine, client: { ...engine.client, sqlWriting } };
}

/** The served entry's SQL writing facts, a record of its own, which every engine these cases read states. */
function statedWriting(engine: ClientEngine): SqlWritingFacts {
  const { sqlWriting } = engine.client;
  if (sqlWriting === null || sqlWriting === "standard") throw new Error(`${engine.id} states no SQL writing facts`);
  return sqlWriting;
}

/** The engine `catalog` serves under `id`. */
function servedOf(engines: readonly ClientEngine[], id: string): ClientEngine {
  const engine = engines.find((candidate) => candidate.id === id);
  if (engine === undefined) throw new Error(`the catalog serves no ${id}`);
  return engine;
}

describe("an engine's SQL writing from its catalog entry", () => {
  test("a changed function name in an entry composes a different row", () => {
    // SQLite's entry of the published catalog, an engine stating SQL writing facts of its own: LibreDB's stood here
    // until it took Studio's standard SQL writing by name (#3253).
    const sqlite = generatorEngine("sqlite");
    const backticked = withSqlWriting(sqlite, {
      ...structuredClone(statedWriting(sqlite)),
      quoteIdentifier: "identifierBacktickDoubled",
    });
    expect(sqlWritingOf(backticked)?.quoteIdentifier).not.toBe(sqlWritingOf(sqlite)?.quoteIdentifier);
    expect(sqlWritingOf(backticked)?.quoteIdentifier("a")).toBe("`a`");
  });

  test("an entry's SQL writing is composed once", () => {
    // SQLite's entry of the published catalog: a bundled entry stood here until it moved into its provider package
    // (#3182), and LibreDB's until it took Studio's standard SQL writing by name (#3253).
    const engine = generatorEngine("sqlite");
    const first = sqlWritingOf(engine);
    expect(sqlWritingOf(engine)).toBe(first);
    expect(sqlWritingOf({ ...engine })).toBe(first);
    const cloned = sqlWritingOf(withSqlWriting(engine, structuredClone(statedWriting(engine))));
    expect(cloned).not.toBe(first);
    expect(cloned).toEqual(first);
  });

  test("no connection reads Studio's no-connection writing, and an entry stating none has none", () => {
    expect(sqlWritingOf(undefined)).toBe(NO_CONNECTION_SQL_WRITING);
    const id = plantedEngineId();
    const { client } = plantedClientCatalog([id], [], {
      [id]: (engine) => {
        delete (engine as Record<string, unknown>).sqlWriting;
        delete (engine as Record<string, unknown>).migrationDdl;
      },
    });
    const engine = servedOf(client.engines, id);
    expect(engine.client.sqlWriting).toBeNull();
    expect(sqlWritingOf(engine)).toBeNull();
  });

  test("a package engine's SQL writing in shared names is composed from its entry as the server composes it", () => {
    const id = plantedEngineId();
    const { server, client } = plantedClientCatalog([id], [], { [id]: withSqlWritingFacts });
    const record = server.engines.get(id);
    if (record?.sqlWriting == null) throw new Error(`the planted record ${id} states no SQL writing`);
    expectSameRow(sqlWritingOf(servedOf(client.engines, id)), record.sqlWriting, id);
  });

  test("an entry naming a function Studio does not hold is refused by name", () => {
    const id = plantedEngineId();
    const { client } = plantedClientCatalog([id], [], { [id]: withSqlWritingFacts });
    const engine = servedOf(client.engines, id);
    const writing = statedWriting(engine);
    // An engine's own function name at a slot no package may name its own function at, the slot's own name, is none
    // of Studio's shared functions. At a slot a package may name its own function at it composes, the function
    // Studio's refusal, since Studio's server writes that SQL.
    const ownName = "binaryLiteral";
    const ownNamed = withSqlWriting(engine, {
      ...structuredClone(writing),
      export: { ...structuredClone(writing.export), binaryLiteral: ownName },
    });
    expect(() => sqlWritingOf(ownNamed)).toThrow(
      `${id} names the SQL writing function ${JSON.stringify(ownName)} at sqlWriting.export.binaryLiteral, which is none of Studio's shared SQL writing functions.`,
    );
    const packageNamed = withSqlWriting(engine, {
      ...structuredClone(writing),
      export: { ...structuredClone(writing.export), typedLiteral: "typedLiteral" },
    });
    expect(() => sqlWritingOf(packageNamed)?.export.typedLiteral?.(1, "INT", String)).toThrow(SqlWrittenOnServerError);
    const unknownName = `acme${randomUUID().replaceAll("-", "")}`;
    const unknown = withSqlWriting(engine, { ...structuredClone(writing), escapeLiteral: unknownName });
    expect(() => sqlWritingOf(unknown)).toThrow(
      `${id} names the SQL writing function ${JSON.stringify(unknownName)} at sqlWriting.escapeLiteral, which is none of Studio's shared SQL writing functions.`,
    );
  });
});
