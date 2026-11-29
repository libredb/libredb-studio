/**
 * The published engine set (D4): the engines every channel ships and the storefront copy counts. It is the engine
 * catalog's external engines, projected from the bundled engine declarations (`EXTERNAL_DATABASE_TYPES`, named by
 * their `DB_UI_CONFIG` label), plus every external engine of the packages `distribution/bundled-providers.json` lists
 * (`bundledProviderPackages` in scripts/bundled-providers.ts), named by its manifest's `displayName`, since every
 * channel bundles those packages too. `EXTERNAL_DATABASE_TYPES` keeps its meaning, the bundled declarations alone, so
 * an engine that moves from a declaration into a listed package changes no published count.
 *
 * Read by the tests that hold a published numeral or a published engine list. A listed package that serves an engine
 * id Studio's bundled catalog serves, a list the reader refuses and a manifest that does not state each engine's id,
 * display name and location are each thrown by name, never counted twice or skipped.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { type RegisterPackage, type RegisterRow, readGrantRegister } from "@libredb/grant-register";
import { DB_UI_CONFIG } from "@/lib/db-ui-config";
import { EXTERNAL_DATABASE_TYPES, SHIPPED_DATABASE_TYPES, WIRE_COMPATIBLE_ENGINES } from "@/lib/db/compatibility";
import { isDatabaseType } from "@/lib/db/type-id";
import { bundledProviderPackages } from "../../scripts/bundled-providers";

const REPOSITORY_ROOT = path.resolve(import.meta.dir, "..", "..");

/** One published engine: its type-id and the name the copy names it by. */
export interface PublishedEngine {
  readonly type: string;
  readonly name: string;
}

/** The external engines of the listed package `directory` under `root`, from its manifest. */
function packageEngines(root: string, directory: string): PublishedEngine[] {
  const manifestFile = path.join(root, ...directory.split("/"), "libredb-provider.json");
  const manifest = JSON.parse(readFileSync(manifestFile, "utf8")) as { engines?: unknown };
  const engines = Array.isArray(manifest.engines) ? manifest.engines : [];
  const stated = (engine: unknown): engine is { id: string; displayName: string; location: string } => {
    const fields = engine as Record<string, unknown> | null;
    return (
      typeof fields?.id === "string" && typeof fields.displayName === "string" && typeof fields.location === "string"
    );
  };
  if (engines.length === 0 || !engines.every(stated)) {
    throw new Error(`${manifestFile} does not state each engine's id, displayName and location`);
  }
  return engines
    .filter((engine) => engine.location === "external")
    .map((engine) => {
      if (isDatabaseType(engine.id)) {
        throw new Error(`${directory} serves the engine id ${engine.id}, which Studio's bundled catalog serves`);
      }
      return { type: engine.id, name: engine.displayName };
    });
}

/** The published external engines: the bundled declarations', then each listed package's, in the list's order. */
export function publishedExternalEngines(root: string = REPOSITORY_ROOT): readonly PublishedEngine[] {
  const listed = bundledProviderPackages(root);
  if (!listed.ok) throw new Error(listed.refusal);
  return [
    ...EXTERNAL_DATABASE_TYPES.map((type) => ({ type, name: DB_UI_CONFIG[type].label })),
    ...listed.packages.flatMap((directory) => packageEngines(root, directory)),
  ];
}

/** The published connectable product count: the published external engines plus the wire-compatible engines. */
export function publishedConnectableProductCount(root: string = REPOSITORY_ROOT): number {
  return publishedExternalEngines(root).length + WIRE_COMPATIBLE_ENGINES.length;
}

/**
 * The statement languages the listed packages state an agent part for, by name, in the list's order: Studio composes
 * each from its package's manifest when the package is admitted from the bundled providers directory, so a shipped
 * Studio serves it although no bundled declaration states it.
 */
export function publishedPackageAgentLanguages(root: string = REPOSITORY_ROOT): readonly string[] {
  const listed = bundledProviderPackages(root);
  if (!listed.ok) throw new Error(listed.refusal);
  return listed.packages.flatMap((directory) => {
    const manifestFile = path.join(root, ...directory.split("/"), "libredb-provider.json");
    const manifest = JSON.parse(readFileSync(manifestFile, "utf8")) as {
      engines: { statementLanguageData?: { name: string; agent: unknown } | null }[];
    };
    return manifest.engines.flatMap(({ statementLanguageData: data }) =>
      data !== null && data !== undefined && data.agent !== null ? [data.name] : [],
    );
  });
}

/**
 * The engine declarations of the listed packages' manifests, in the list's order, each engine as its manifest states
 * it: the data a published fact that a bundled declaration would state is read from for a packaged engine.
 */
export function publishedPackageEngineDeclarations(
  root: string = REPOSITORY_ROOT,
): readonly ({ readonly id: string } & Readonly<Record<string, unknown>>)[] {
  const listed = bundledProviderPackages(root);
  if (!listed.ok) throw new Error(listed.refusal);
  return listed.packages.flatMap((directory) => {
    const manifestFile = path.join(root, ...directory.split("/"), "libredb-provider.json");
    const { engines } = JSON.parse(readFileSync(manifestFile, "utf8")) as { engines: unknown };
    if (!Array.isArray(engines)) throw new Error(`${manifestFile} has no engines array`);
    return engines as ({ readonly id: string } & Readonly<Record<string, unknown>>)[];
  });
}

/** Every published engine id: the bundled declarations' (`SHIPPED_DATABASE_TYPES`), then each listed package's. */
export function publishedEngineIds(root: string = REPOSITORY_ROOT): readonly string[] {
  return [...SHIPPED_DATABASE_TYPES, ...publishedPackageEngineDeclarations(root).map(({ id }) => id)];
}

/**
 * The grant register's row of each engine of each listed package, keyed by the package's name and version from its
 * package.json, in the list's order: what Studio grants a packaged engine once it admits the package.
 *
 * @throws {Error} Naming the package and the engine, where the register holds no row of them at that version.
 */
export function publishedPackageRegisterRows(
  root: string = REPOSITORY_ROOT,
): readonly (RegisterRow & { readonly package: RegisterPackage })[] {
  const listed = bundledProviderPackages(root);
  if (!listed.ok) throw new Error(listed.refusal);
  const rows = readGrantRegister(SHIPPED_DATABASE_TYPES).packageRows();
  return listed.packages.flatMap((directory) => {
    const base = path.join(root, ...directory.split("/"));
    const { name, version } = JSON.parse(readFileSync(path.join(base, "package.json"), "utf8")) as {
      name: string;
      version: string;
    };
    const { engines } = JSON.parse(readFileSync(path.join(base, "libredb-provider.json"), "utf8")) as {
      engines: { id: string }[];
    };
    return engines.map(({ id }) => {
      const row = rows.find(
        (candidate) =>
          candidate.package.name === name && candidate.package.version === version && candidate.engine === id,
      );
      if (row === undefined) throw new Error(`the grant register holds no row of ${name} ${version} ${id}`);
      return row;
    });
  });
}
