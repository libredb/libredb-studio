/**
 * The one list of engines this repository ships, as the census tests read it: every legacy engine, one per committed
 * declaration under src/lib/db/engine-declarations/, in the catalog's order (`SHIPPED_DATABASE_TYPES`), then every
 * engine of every in-repo provider package (`providerPackageDirectories`, scripts/workspace-packages.mjs), in that
 * listing's order and each manifest's engine order.
 *
 * A census test counts, lists and pins over this list instead of over a literal, so an engine that moves from the
 * legacy layout into its package leaves every answer over the union unchanged, and a count over the legacy set alone is
 * the legacy list's length. tests/unit/shipped-engines.test.ts holds the total; no other test holds a literal count.
 *
 * Each entry carries the engine's declaration, read whole from the declaration file or the manifest engine, and its
 * grants: a legacy engine's from its row of the grant register (packages/grant-register/src/register.json), a package
 * engine's from its manifest engine's `grants.grants`, so a census reads a grant over the union in one shape.
 *
 * It is the in-repo list, not the published one: tests/helpers/published-engines.ts reads the packages
 * distribution/bundled-providers.json lists, and tests/unit/shipped-engines.test.ts holds the two equal.
 *
 * Nothing is skipped or read twice: an id in both layouts, a declaration file whose id is not a catalog row, a catalog
 * row with no declaration file (a stale generated catalog), a provider package with no readable manifest or no engines
 * array, an engine with no string id, a legacy engine with no register row or with a row that has no grants member,
 * and a package engine with no grants are each thrown by name. Every call reads the files again; nothing is cached,
 * so a planted root reads as written.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { EngineDeclaration, GrantClaims } from "@libredb/provider-sdk/manifest";
import { SHIPPED_DATABASE_TYPES } from "@/lib/db/compatibility";
import type { BundledEngineId } from "@/lib/db/engine-catalog/catalog.generated";
import { providerPackageDirectories } from "../../scripts/workspace-packages.mjs";

const REPOSITORY_ROOT = path.resolve(import.meta.dir, "..", "..");

/** The committed legacy declarations' directory, relative to the root. */
const DECLARATIONS_DIRECTORY = path.join("src", "lib", "db", "engine-declarations");

/** The grant register's committed rows, relative to the root. */
const REGISTER_FILE = path.join("packages", "grant-register", "src", "register.json");

/** One shipped engine: its id, its layout, its declaration and its grants, and its package's directory for a package engine. */
export interface ShippedEngine {
  readonly id: string;
  readonly layout: "legacy" | "package";
  readonly declaration: EngineDeclaration;
  readonly grants: GrantClaims;
  /** The repository-relative `packages/provider-<name>` directory, for a package engine only. */
  readonly packageDirectory?: string;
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

/** The grants member of every legacy row of the register under `root`, keyed by engine; undefined for a row with none. */
function legacyGrants(root: string): ReadonlyMap<string, GrantClaims | undefined> {
  const file = path.join(root, REGISTER_FILE);
  const rows = readJson(file, "every legacy engine's grants");
  if (!Array.isArray(rows)) throw new Error(`${file} is not an array of rows`);
  return new Map(
    rows.map((row: { engine?: unknown; grants?: GrantClaims }) => [idOf({ id: row.engine }, file), row.grants]),
  );
}

/**
 * The entries of `directory`, or none when it does not exist: git holds a declaration set with no entry as no
 * directory, which is the set since LibreDB's move into its provider package (#3182).
 */
export function entriesOf(directory: string): string[] {
  try {
    return readdirSync(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

/** Every legacy engine under `root`, in the catalog's order. */
function legacyEngines(root: string): ShippedEngine[] {
  const directory = path.join(root, DECLARATIONS_DIRECTORY);
  const declarations = new Map<string, EngineDeclaration>();
  for (const name of entriesOf(directory).filter((file) => file.endsWith(".json"))) {
    const file = path.join(directory, name);
    const declaration = readJson(file, "a legacy engine's declaration") as EngineDeclaration;
    const id = idOf(declaration, file);
    if (!(SHIPPED_DATABASE_TYPES as readonly string[]).includes(id)) {
      throw new Error(
        `${file} declares ${id}, which the generated engine catalog holds no row for: run bun run engines:generate`,
      );
    }
    declarations.set(id, declaration);
  }
  const grants = legacyGrants(root);
  return SHIPPED_DATABASE_TYPES.map((id) => {
    const declaration = declarations.get(id);
    if (declaration === undefined) {
      throw new Error(
        `the generated engine catalog holds a row for ${id}, which ${directory} declares in no file: run bun run engines:generate`,
      );
    }
    if (!grants.has(id)) throw new Error(`${id} is a legacy engine with no row in ${path.join(root, REGISTER_FILE)}`);
    const granted = grants.get(id);
    if (granted === undefined) {
      throw new Error(`${id} has a register row with no grants member in ${path.join(root, REGISTER_FILE)}`);
    }
    return { id, layout: "legacy", declaration, grants: granted };
  });
}

/** Every engine of every in-repo provider package under `root`, in the listing's and each manifest's order. */
function packageEngines(root: string): ShippedEngine[] {
  return providerPackageDirectories(root).flatMap((packageDirectory: string) => {
    const file = path.join(root, ...packageDirectory.split("/"), "libredb-provider.json");
    const manifest = readJson(file, `${packageDirectory}'s engines`) as { engines?: unknown };
    if (!Array.isArray(manifest.engines)) throw new Error(`${file} has no engines array`);
    return manifest.engines.map((engine: EngineDeclaration): ShippedEngine => {
      const id = idOf(engine, file);
      const granted = engine.grants?.grants;
      if (granted === undefined) throw new Error(`${file} states no grants for ${id}`);
      return { id, layout: "package", declaration: engine, grants: granted, packageDirectory };
    });
  });
}

/**
 * Every shipped engine under `root` (the repository by default): the legacy engines, then the package engines.
 *
 * @throws {Error} Naming the id, for an id in both layouts or stated twice; naming the file, for any other fault the
 *   module docblock lists.
 */
export function shippedEngines(root: string = REPOSITORY_ROOT): readonly ShippedEngine[] {
  const engines = [...legacyEngines(root), ...packageEngines(root)];
  const seen = new Set<string>();
  for (const { id } of engines) {
    if (seen.has(id)) throw new Error(`${id} is shipped twice: an engine lives in exactly one layout`);
    seen.add(id);
  }
  return Object.freeze(engines);
}

/** The legacy engines' ids under `root`, in the catalog's order. */
export function legacyEngineIds(root: string = REPOSITORY_ROOT): readonly BundledEngineId[] {
  return Object.freeze(
    shippedEngines(root)
      .filter(({ layout }) => layout === "legacy")
      .map(({ id }) => id as BundledEngineId),
  );
}

/** The in-repo provider packages' engine ids under `root`, in the listing's order. */
export function packageEngineIds(root: string = REPOSITORY_ROOT): readonly string[] {
  return Object.freeze(
    shippedEngines(root)
      .filter(({ layout }) => layout === "package")
      .map(({ id }) => id),
  );
}

/** Every shipped engine id under `root`: the legacy ids, then the package ids. */
export function shippedEngineIds(root: string = REPOSITORY_ROOT): readonly string[] {
  return Object.freeze(shippedEngines(root).map(({ id }) => id));
}
