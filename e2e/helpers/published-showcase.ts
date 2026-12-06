/**
 * The engines a served Studio's login showcase lists: every id distribution/showcase-order.json states, in its order,
 * each with its display name and whether it is embedded, a bundled engine's from `DB_UI_CONFIG` and its location, a
 * bundled provider package's from its manifest's engine declaration.
 *
 * The same rule as `loginShowcaseOf` in src/lib/catalog/login-showcase.ts over a server serving every bundled engine and
 * every package distribution/bundled-providers.json lists, read here from the files because Playwright loads a spec as
 * CommonJS and the published catalog helper under tests/ reads `import.meta`. Paths are read from the working
 * directory, the repository root Playwright runs from, as the other e2e helpers do.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { DB_UI_CONFIG, type DatabaseUIConfig } from "../../src/lib/db-ui-config";
import { isExternalDatabaseType } from "../../src/lib/db/compatibility";

/** One engine the showcase lists: its display name and whether it is embedded. */
export interface PublishedShowcaseEntry {
  readonly id: string;
  readonly label: string;
  readonly embedded: boolean;
}

/** The JSON file at `relative` under the repository root. */
function readJson(relative: string): unknown {
  return JSON.parse(readFileSync(path.join(process.cwd(), relative), "utf8"));
}

/**
 * The showcase's engines in the distribution's order.
 *
 * @throws {Error} Naming the file, for a list with no packages array, or naming the id, for an engine the order lists
 *   that no bundled engine or bundled package serves.
 */
export function publishedShowcase(): readonly PublishedShowcaseEntry[] {
  const list = readJson("distribution/bundled-providers.json") as { packages?: unknown };
  if (!Array.isArray(list.packages)) throw new Error("distribution/bundled-providers.json states no packages array");
  const packaged = new Map<string, PublishedShowcaseEntry>();
  for (const directory of list.packages as string[]) {
    const manifest = readJson(`${directory}/libredb-provider.json`) as {
      engines: { id: string; displayName: string; location: string }[];
    };
    for (const engine of manifest.engines) {
      packaged.set(engine.id, { id: engine.id, label: engine.displayName, embedded: engine.location !== "external" });
    }
  }
  const order = (readJson("distribution/showcase-order.json") as { engines: string[] }).engines;
  return order.map((id) => {
    if (Object.hasOwn(DB_UI_CONFIG, id)) {
      const bundled = id as keyof typeof DB_UI_CONFIG;
      const row: DatabaseUIConfig = DB_UI_CONFIG[bundled];
      return { id, label: row.label, embedded: !isExternalDatabaseType(bundled) };
    }
    const entry = packaged.get(id);
    if (entry === undefined)
      throw new Error(`distribution/showcase-order.json lists ${id}, which nothing bundled serves`);
    return entry;
  });
}
