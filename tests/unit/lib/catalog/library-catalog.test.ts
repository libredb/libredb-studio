/**
 * The catalog the published library serves (src/workspace/library-catalog.ts): composed when the bundle loads from the
 * records its build bundles, by the composer the server's client catalog is composed with, so it equals what
 * GET /api/engines answers with nothing installed, but for the agent rail's words, which the library, holding no agent
 * module, composes none of; and read by the library alone.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { servedClientCatalog } from "@/lib/catalog/served-client-catalog";
import { canonicalJsonText } from "@/lib/db/canonical-json";
import { SHIPPED_DATABASE_TYPES } from "@/lib/db/compatibility";
import { forgetServerCatalog } from "@/lib/db/server-catalog";
import { LIBRARY_CATALOG } from "@/workspace/library-catalog";
import { valueImportsOf } from "../../../helpers/value-import-closure";

const REPO_ROOT = join(import.meta.dir, "..", "..", "..", "..");

/** Every `.ts` and `.tsx` file under `src`, repository-relative with forward slashes. */
function sourceFiles(): string[] {
  return readdirSync(join(REPO_ROOT, "src"), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.tsx?$/.test(entry.name))
    .map((entry) => relative(REPO_ROOT, join(entry.parentPath, entry.name)).split(sep).join("/"))
    .sort();
}

afterEach(() => {
  forgetServerCatalog();
});

describe("library catalog", () => {
  test("the library composes the bundled catalog", () => {
    forgetServerCatalog();
    const served = servedClientCatalog().catalog;
    // No bundled engine carries rail words since Kafka, the one engine granted a language declared as data, moved into
    // its provider package, which the library does not bundle yet; the library carries none either.
    expect(served.engines.some(({ agentRail }) => agentRail !== null)).toBe(false);
    expect(LIBRARY_CATALOG.engines.every(({ agentRail }) => agentRail === null)).toBe(true);
    const withoutRail = { ...served, engines: served.engines.map((engine) => ({ ...engine, agentRail: null })) };
    expect(canonicalJsonText(LIBRARY_CATALOG, "library catalog")).toBe(canonicalJsonText(withoutRail, "served"));
    expect(LIBRARY_CATALOG.engines.map(({ id }) => id)).toEqual([...SHIPPED_DATABASE_TYPES]);
    expect(LIBRARY_CATALOG.unavailable).toEqual([]);
  });

  test("only src/workspace and src/exports import the library's catalog", () => {
    const importers = sourceFiles().filter((file) => valueImportsOf(file).includes("src/workspace/library-catalog.ts"));
    expect(importers.length).toBeGreaterThan(0);
    expect(importers.filter((file) => !file.startsWith("src/workspace/") && !file.startsWith("src/exports/"))).toEqual(
      [],
    );
  });
});
