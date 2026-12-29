/**
 * The wire-compatible products' names a served Studio's login line shows: the relatives each bundled package
 * (`bundledPackages`, scripts/bundled-set.mjs) declares, each compatibility entry of its manifest whose product is not
 * its engine's display name, in the list's order.
 *
 * The same rule as `publishedWireCompatibleNames` in tests/helpers/published-engines.ts, read here from the files
 * because Playwright loads a spec as CommonJS and that helper, with scripts/bundled-providers.ts, reads `import.meta`.
 * Paths are read from the working directory, the repository root Playwright runs from, as the other e2e helpers do.
 */
import { readFileSync } from "node:fs";
import { bundledPackages } from "../../scripts/bundled-set.mjs";

/**
 * Each bundled package's declared relatives.
 *
 * @throws {Error} With the bundled set's refusal, or naming the file, for a manifest with no compatibility array.
 */
export function publishedRelativeNames(): readonly string[] {
  return bundledPackages(process.cwd()).flatMap(({ manifestFile: file }) => {
    const manifest = JSON.parse(readFileSync(file, "utf8")) as {
      engines: { id: string; displayName: string }[];
      compatibility?: unknown;
    };
    if (!Array.isArray(manifest.compatibility)) throw new Error(`${file} states no compatibility array`);
    const ownProduct = new Map(manifest.engines.map(({ id, displayName }) => [id, displayName]));
    return (manifest.compatibility as { engine: string; product: string }[])
      .filter(({ engine, product }) => product !== ownProduct.get(engine))
      .map(({ product }) => product);
  });
}
