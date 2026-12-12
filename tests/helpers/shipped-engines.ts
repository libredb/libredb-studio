/**
 * The one list of engines Studio ships, as the census tests read it: every engine of every bundled provider package
 * (`bundledPackages`, scripts/bundled-set.mjs), in the list's order and each manifest's engine order. Every engine is
 * served by a provider package since M18a (#3204).
 *
 * A census test counts, lists and pins over this list instead of over a literal. tests/unit/shipped-engines.test.ts
 * holds the total; no other test holds a literal count.
 *
 * Each entry carries the engine's declaration, read whole from its manifest engine, and its grants, the manifest
 * engine's `grants` composed by the SDK (`composeEngineGrant`): every member stated, as the grant register reads the
 * row.
 *
 * It is the in-repo list, not the published one: tests/helpers/published-engines.ts reads the packages
 * distribution/bundled-providers.json lists, and tests/unit/shipped-engines.test.ts holds the two equal.
 *
 * Nothing is skipped or read twice: an id stated twice, a provider package with no readable manifest or no engines
 * array, an engine with no string id and an engine with no grants are each thrown by name, as is a list the bundled set
 * refuses. Every call reads the files again; nothing is cached, so a planted root reads as written.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { type ComposedGrantClaims, composeEngineGrant } from "@libredb/provider-sdk/compose";
import type { EngineDeclaration } from "@libredb/provider-sdk/manifest";
import { bundledPackages } from "../../scripts/bundled-set.mjs";

const REPOSITORY_ROOT = path.resolve(import.meta.dir, "..", "..");

/** One shipped engine: its id, its declaration, its grants and its package's directory. */
export interface ShippedEngine {
  readonly id: string;
  readonly declaration: EngineDeclaration;
  readonly grants: ComposedGrantClaims;
  /** The package's directory, relative to the root read and in POSIX form, such as `packages/provider-<name>`. */
  readonly packageDirectory: string;
}

/** The parsed JSON of `file`, or an error naming the file and what it is. */
function readJson(file: string, what: string): unknown {
  if (!existsSync(file)) throw new Error(`${file} is missing: ${what} is read from it`);
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(`${file} is not JSON: ${(error as Error).message}`, { cause: error });
  }
}

/** The string id `engine` states, or an error naming `source`. */
function idOf(engine: unknown, source: string): string {
  const id = (engine as { id?: unknown } | null)?.id;
  if (typeof id !== "string") throw new Error(`${source} states an engine with no string id`);
  return id;
}

/**
 * Every shipped engine under `root` (the repository by default), in the listing's and each manifest's order.
 *
 * @throws {Error} Naming the id, for an id stated twice; naming the file, for any other fault the module docblock lists.
 */
export function shippedEngines(root: string = REPOSITORY_ROOT): readonly ShippedEngine[] {
  const engines = bundledPackages(root).flatMap(({ directory, manifestFile: file }) => {
    const packageDirectory = path.relative(root, directory).split(path.sep).join("/");
    const manifest = readJson(file, `${packageDirectory}'s engines`) as { engines?: unknown };
    if (!Array.isArray(manifest.engines)) throw new Error(`${file} has no engines array`);
    return manifest.engines.map((engine: EngineDeclaration): ShippedEngine => {
      const id = idOf(engine, file);
      if (engine.grants === undefined) throw new Error(`${file} states no grants for ${id}`);
      return { id, declaration: engine, grants: composeEngineGrant(engine.grants).grants, packageDirectory };
    });
  });
  const seen = new Set<string>();
  for (const { id } of engines) {
    if (seen.has(id)) throw new Error(`${id} is shipped twice: an engine lives in exactly one package`);
    seen.add(id);
  }
  return Object.freeze(engines);
}

/** Every shipped engine id under `root`, in {@link shippedEngines}' order. */
export function shippedEngineIds(root: string = REPOSITORY_ROOT): readonly string[] {
  return Object.freeze(shippedEngines(root).map(({ id }) => id));
}
