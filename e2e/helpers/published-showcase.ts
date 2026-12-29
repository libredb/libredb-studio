/**
 * The engines a served Studio's login showcase lists: every id distribution/showcase-order.json states, in its order,
 * each with its display name and whether it is embedded, read from its bundled provider package's manifest.
 *
 * The same rule as `loginShowcaseOf` in src/lib/catalog/login-showcase.ts over a server serving every bundled package
 * (`bundledPackages`, scripts/bundled-set.mjs), read here from the files because Playwright loads a spec as CommonJS
 * and the published catalog helper under tests/ reads `import.meta`. Paths are read from the working directory, the
 * repository root Playwright runs from, as the other e2e helpers do.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { bundledPackages } from "../../scripts/bundled-set.mjs";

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
 * @throws {Error} With the bundled set's refusal, or naming the id, for an engine the order lists that no bundled
 *   package serves.
 */
export function publishedShowcase(): readonly PublishedShowcaseEntry[] {
  const packaged = new Map<string, PublishedShowcaseEntry>();
  for (const { manifestFile } of bundledPackages(process.cwd())) {
    const manifest = JSON.parse(readFileSync(manifestFile, "utf8")) as {
      engines: { id: string; displayName: string; location: string }[];
    };
    for (const engine of manifest.engines) {
      packaged.set(engine.id, { id: engine.id, label: engine.displayName, embedded: engine.location !== "external" });
    }
  }
  const order = (readJson("distribution/showcase-order.json") as { engines: string[] }).engines;
  return order.map((id) => {
    const entry = packaged.get(id);
    if (entry === undefined)
      throw new Error(`distribution/showcase-order.json lists ${id}, which no bundled package serves`);
    return entry;
  });
}
