/**
 * The tree click and Generate Query requests of the query dialects whose generators Studio still holds as functions,
 * captured from those functions over a fixed set of paths before any of them moves into its provider package, into
 * tests/fixtures/dialect-requests/legacy-generator-requests.json, keyed by dialect: every path the legacy generator
 * tests hand them, and the edge set of the Kafka capture (a quote, a backslash, a line feed, a key-shaped text,
 * `__proto__`) at depths 1, 2 and 3, with an empty first segment.
 *
 * Each captured row is held to whatever writes its dialect's requests today, chosen by the served engine's catalog
 * entry and never by an id: Studio's dispatcher in the browser (`generateTableQuery`, `generateSelectQuery`), or, for an
 * engine whose package's dialect row names request functions, the package's functions on the server
 * (`writePackageRequest`), admitted with the function table its entry exports. So a switch whose package writes other bytes, or none, turns its rows red, and a switch that
 * states an answer change removes its dialect's rows in its own diff. The engines and dialects are read from the
 * published catalog at run time, so this file names none.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { requestWrittenOnServer } from "@/lib/db/query-generators";
import type { EngineRecord, ServerCatalog } from "@/lib/db/server-catalog";
import type { ProviderCapabilities } from "@/lib/db/types";
import { writePackageRequest } from "@/lib/provider-host/dialect-requests";
import { generateSelectQuery, generateTableQuery } from "@/lib/query-generators";
import { publishedServerCatalogWithFunctions } from "../../helpers/planted-client-catalog";
import { plantedEditorEngine } from "../../helpers/planted-editor-engine";

const ROOT = path.resolve(import.meta.dir, "../../..");

/** One captured answer of a legacy generator pair: the path, and what the click and Generate Query wrote. */
interface CapturedRequests {
  readonly path: readonly string[];
  readonly table: string;
  readonly select: string;
}

/** The captured rows, by dialect. */
type Captures = Readonly<Record<string, readonly CapturedRequests[]>>;

const CAPTURED = JSON.parse(
  readFileSync(path.join(ROOT, "tests/fixtures/dialect-requests/legacy-generator-requests.json"), "utf8"),
) as Captures;

/** What `engine`'s request writer answers for `at`: its package's functions where they write it, else the dispatcher. */
function writtenBy(engine: EngineRecord, at: readonly string[]): { readonly table: string; readonly select: string } {
  if (requestWrittenOnServer(engine)) {
    return {
      table: writePackageRequest(engine, "table", at, [], { namesKey: false, readOnly: false }),
      select: writePackageRequest(engine, "select", at, [], { namesKey: false, readOnly: false }),
    };
  }
  // A dialect's arm reads no capability; the language is the record's own.
  const capabilities = { queryLanguage: engine.client.editor.queryLanguage } as ProviderCapabilities;
  return {
    table: generateTableQuery(at, engine, capabilities),
    select: generateSelectQuery(at, [], engine, capabilities),
  };
}

/**
 * Each captured row of `captures` whose dialect's served engine in `catalog` writes other text, as its dialect and path
 * with what it wrote or the error it raised; none where every row is written as captured.
 *
 * @throws {Error} Naming the dialect, for a dialect no engine of `catalog` states.
 */
function differingRows(catalog: ServerCatalog, captures: Captures): readonly unknown[] {
  const differing: unknown[] = [];
  for (const [dialect, rows] of Object.entries(captures)) {
    const engine = [...catalog.engines.values()].find((record) => record.client.editor.queryDialect === dialect);
    if (engine === undefined) throw new Error(`no served engine states the dialect ${JSON.stringify(dialect)}`);
    for (const row of rows) {
      let written: unknown;
      try {
        written = writtenBy(engine, row.path);
      } catch (error) {
        written = (error as Error).message;
      }
      const expected = { table: row.table, select: row.select };
      if (JSON.stringify(written) !== JSON.stringify(expected)) differing.push({ dialect, path: row.path, written });
    }
  }
  return differing;
}

describe("the captured legacy generator requests", () => {
  test("each captured legacy generator request is what the engine's request writer answers", async () => {
    // Vacuity: four dialects, each with every captured path; OPC UA's rows left with its answer change.
    expect(Object.keys(CAPTURED)).toHaveLength(4);
    for (const rows of Object.values(CAPTURED)) expect(rows.length).toBeGreaterThan(20);
    expect(differingRows(await publishedServerCatalogWithFunctions(), CAPTURED)).toEqual([]);
  });

  test("a package engine whose request functions write other bytes than its captured rows is held red", () => {
    const rows = CAPTURED[Object.keys(CAPTURED)[0] as string] as readonly CapturedRequests[];
    const answered = new Map(rows.map((row) => [JSON.stringify(row.path), row]));
    const captured = (form: "table" | "select") => (at: readonly string[]) =>
      answered.get(JSON.stringify(at))?.[form] ?? null;
    const same = plantedEditorEngine({ requests: { table: captured("table"), select: captured("select") } });
    const other = plantedEditorEngine({
      requests: { table: (at: readonly string[]) => `other ${at.length}`, select: captured("select") },
    });
    const declining = plantedEditorEngine({ requests: { table: () => null, select: () => null } });
    const under = (planted: ReturnType<typeof plantedEditorEngine>): Captures => ({
      [planted.engine.client.editor.queryDialect as string]: rows,
    });

    expect(requestWrittenOnServer(same.record)).toBe(true);
    expect(differingRows(same.server, under(same))).toEqual([]);
    expect(differingRows(other.server, under(other))).toHaveLength(rows.length);
    expect(differingRows(declining.server, under(declining))).toHaveLength(rows.length);
  });
});
