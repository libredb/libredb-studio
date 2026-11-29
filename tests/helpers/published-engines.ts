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
import { type GrantRegister, parseGrantRegister, type RegisterPackageRow } from "@libredb/grant-register";
import { DB_UI_CONFIG } from "@/lib/db-ui-config";
import { EXTERNAL_DATABASE_TYPES, SHIPPED_DATABASE_TYPES, WIRE_COMPATIBLE_ENGINES } from "@/lib/db/compatibility";
import { isDatabaseType } from "@/lib/db/type-id";
import { bundledProviderPackages, PROVIDER_GRANTS } from "../../scripts/bundled-providers";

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

/**
 * The relatives the listed package `directory` under `root` declares: each compatibility entry of its manifest whose
 * product is not its engine's display name, in manifest order, as Studio composes an engine record's relatives.
 *
 * @throws {Error} Naming the manifest, where it states no compatibility array.
 */
function packageRelatives(root: string, directory: string): string[] {
  const manifestFile = path.join(root, ...directory.split("/"), "libredb-provider.json");
  const manifest = JSON.parse(readFileSync(manifestFile, "utf8")) as {
    engines?: { id: string; displayName: string }[];
    compatibility?: unknown;
  };
  if (!Array.isArray(manifest.compatibility)) throw new Error(`${manifestFile} states no compatibility array`);
  const ownProduct = new Map((manifest.engines ?? []).map(({ id, displayName }) => [id, displayName]));
  return (manifest.compatibility as { engine: string; product: string }[])
    .filter(({ engine, product }) => product !== ownProduct.get(engine))
    .map(({ product }) => product);
}

/**
 * The published wire-compatible products' names: Studio's bundled rows (`WIRE_COMPATIBLE_ENGINES`), then each listed
 * package's declared relatives, in the list's order, the names the login line shows a served Studio.
 */
export function publishedWireCompatibleNames(root: string = REPOSITORY_ROOT): readonly string[] {
  const listed = bundledProviderPackages(root);
  if (!listed.ok) throw new Error(listed.refusal);
  return [
    ...WIRE_COMPATIBLE_ENGINES.map(({ name }) => name),
    ...listed.packages.flatMap((directory) => packageRelatives(root, directory)),
  ];
}

/** The published connectable product count: the published external engines plus the wire-compatible products. */
export function publishedConnectableProductCount(root: string = REPOSITORY_ROOT): number {
  return publishedExternalEngines(root).length + publishedWireCompatibleNames(root).length;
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
 * LibreDB's reviewed grants of the packages it bundles, `distribution/provider-grants.json` under `root` (`PROVIDER_GRANTS`
 * in scripts/bundled-providers.ts), read by the grant register's own reader as a register of package rows alone, as
 * the lock command reads it when the bundled step writes them into the bundled lock.
 *
 * @throws {Error} Naming the file when it is not JSON, or the reader's refusal of its rows.
 */
export function reviewedPackageGrants(root: string = REPOSITORY_ROOT): GrantRegister {
  const file = path.join(root, ...PROVIDER_GRANTS.split("/"));
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(`${file} is not a readable JSON file`, { cause: error });
  }
  return parseGrantRegister(value, []);
}

/**
 * The reviewed grant row of each engine of each listed package (`reviewedPackageGrants`), keyed by the package's name
 * and version from its package.json, in the list's order: what the bundled lock grants a packaged engine, and so what
 * Studio grants it once it admits the package.
 *
 * @throws {Error} Naming the package and the engine, where the reviewed grants hold no row of them at that version.
 */
export function publishedPackageRegisterRows(root: string = REPOSITORY_ROOT): readonly RegisterPackageRow[] {
  const listed = bundledProviderPackages(root);
  if (!listed.ok) throw new Error(listed.refusal);
  const rows = reviewedPackageGrants(root).packageRows();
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
      if (row === undefined) throw new Error(`the reviewed grants hold no row of ${name} ${version} ${id}`);
      return row;
    });
  });
}
