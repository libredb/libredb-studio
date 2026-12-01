/**
 * The three tables of bundled rows, `DB_UI_CONFIG` and `READ_QUERY_FORMS`, written by hand, and `ENGINE_FACETS`, read
 * from the generated legacy module index, each keyed by `BundledEngineId`: a served engine no declaration bundles, a provider package's, has
 * no row of its own in any of them, so every surface that draws or refuses it reads its record instead.
 */
import { expect } from "bun:test";
import { DB_UI_CONFIG } from "@/lib/db-ui-config";
import { ENGINE_FACETS } from "@/lib/db/engine-facets";
import { READ_QUERY_FORMS } from "@/lib/sql/read-query-forms";

/** Asserts that none of the three bundled tables holds an own row for `id`, naming each table that does. */
export function expectNoBundledRows(id: string): void {
  const tables: Readonly<Record<string, object>> = { DB_UI_CONFIG, ENGINE_FACETS, READ_QUERY_FORMS };
  expect(Object.keys(tables).filter((name) => Object.hasOwn(tables[name], id))).toEqual([]);
}
