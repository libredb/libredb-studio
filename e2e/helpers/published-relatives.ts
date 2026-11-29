/**
 * The wire-compatible products' names a served Studio's login line shows: Studio's bundled rows
 * (`WIRE_COMPATIBLE_ENGINES`), then the relatives each package `distribution/bundled-providers.json` lists declares,
 * each compatibility entry of its manifest whose product is not its engine's display name, in the list's order.
 *
 * The same rule as `publishedWireCompatibleNames` in tests/helpers/published-engines.ts, read here from the files
 * because Playwright loads a spec as CommonJS and that helper, with scripts/bundled-providers.ts, reads `import.meta`.
 * Paths are read from the working directory, the repository root Playwright runs from, as the other e2e helpers do.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { WIRE_COMPATIBLE_ENGINES } from "../../src/lib/db/compatibility";

/** The JSON file at `relative` under the repository root. */
function readJson(relative: string): unknown {
  return JSON.parse(readFileSync(path.join(process.cwd(), relative), "utf8"));
}

/**
 * The bundled rows' names, then each listed package's declared relatives.
 *
 * @throws {Error} Naming the file, for a list with no packages array or a manifest with no compatibility array.
 */
export function publishedRelativeNames(): readonly string[] {
  const list = readJson("distribution/bundled-providers.json") as { packages?: unknown };
  if (!Array.isArray(list.packages)) throw new Error("distribution/bundled-providers.json states no packages array");
  const declared = (list.packages as string[]).flatMap((directory) => {
    const file = `${directory}/libredb-provider.json`;
    const manifest = readJson(file) as {
      engines: { id: string; displayName: string }[];
      compatibility?: unknown;
    };
    if (!Array.isArray(manifest.compatibility)) throw new Error(`${file} states no compatibility array`);
    const ownProduct = new Map(manifest.engines.map(({ id, displayName }) => [id, displayName]));
    return (manifest.compatibility as { engine: string; product: string }[])
      .filter(({ engine, product }) => product !== ownProduct.get(engine))
      .map(({ product }) => product);
  });
  return [...WIRE_COMPATIBLE_ENGINES.map(({ name }) => name), ...declared];
}
