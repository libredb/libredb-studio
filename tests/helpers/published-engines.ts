/**
 * The published engine set (D4): the engines every channel ships and the storefront copy counts. It is the legacy
 * engines of the one shipped list (tests/helpers/shipped-engines.ts, the repository's own committed declarations),
 * the external ones named by their `DB_UI_CONFIG` label, plus every external engine of the packages
 * `distribution/bundled-providers.json` lists (`bundledProviderPackages` in scripts/bundled-providers.ts), named by its
 * manifest's `displayName`, since every channel bundles those packages too. A `root` argument plants the list and its
 * packages only; the legacy half is always the repository's. An engine that moves from a declaration into a listed
 * package changes no published count.
 *
 * Read by the tests that hold a published numeral or a published engine list. A listed package that serves an engine
 * id Studio's bundled catalog serves, a list the reader refuses and a manifest that does not state each engine's id,
 * display name and location are each thrown by name, never counted twice or skipped.
 */
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { RegisterPackageRow } from "@libredb/grant-register";
import type { ProviderManifest } from "@libredb/provider-sdk/manifest";
import { DB_UI_CONFIG } from "@/lib/db-ui-config";
import { WIRE_COMPATIBLE_ENGINES } from "@/lib/db/compatibility";
import { isDatabaseType } from "@/lib/db/type-id";
import type { BundledEngineId } from "@/lib/db/engine-catalog/catalog.generated";
import { manifestGrantRows } from "@/lib/provider-host/manifest-grants";
import { bundledProviderPackages } from "../../scripts/bundled-providers";
import { legacyEngineIds, shippedEngines } from "./shipped-engines";
import { legacyRows } from "./legacy-rows";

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

/** The published external engines: the legacy engines', then each listed package's, in the list's order. */
export function publishedExternalEngines(root: string = REPOSITORY_ROOT): readonly PublishedEngine[] {
  const listed = bundledProviderPackages(root);
  if (!listed.ok) throw new Error(listed.refusal);
  const legacyExternal = shippedEngines().filter(
    ({ layout, declaration }) => layout === "legacy" && declaration.location === "external",
  );
  return [
    ...legacyExternal.map(({ id }) => ({ type: id, name: legacyRows(DB_UI_CONFIG)[id as BundledEngineId].label })),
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
 * The goal rules the listed packages' curated readings state, by verifier id, in the list's order: Studio resolves each
 * from its package's manifest once the package is admitted from the bundled providers directory, so a shipped Studio
 * judges a run by it although no rule of Studio's own states it.
 */
export function publishedPackageGoalVerifiers(root: string = REPOSITORY_ROOT): readonly string[] {
  const listed = bundledProviderPackages(root);
  if (!listed.ok) throw new Error(listed.refusal);
  return listed.packages.flatMap((directory) => {
    const manifestFile = path.join(root, ...directory.split("/"), "libredb-provider.json");
    const manifest = JSON.parse(readFileSync(manifestFile, "utf8")) as {
      engines: {
        statementLanguageData?: { agent: { readings?: { goal: { verifier: string } }[] } | null } | null;
      }[];
    };
    return manifest.engines.flatMap(({ statementLanguageData: data }) =>
      (data?.agent?.readings ?? []).map(({ goal }) => goal.verifier),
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

/** Every published engine id: the legacy engines' (`legacyEngineIds`), then each listed package's. */
export function publishedEngineIds(root: string = REPOSITORY_ROOT): readonly string[] {
  return [...legacyEngineIds(), ...publishedPackageEngineDeclarations(root).map(({ id }) => id)];
}

/**
 * The grant row of each engine of each listed package, read from its own manifest's `grants` member as boot reads a
 * bundled package's (`manifestGrantRows`, src/lib/provider-host/manifest-grants.ts), keyed by the package's name and
 * version from its package.json and one digest generated at run time per package, since nothing is keyed by a package
 * digest any more, in the list's order: what Studio grants a packaged engine once it admits the package.
 *
 * @throws {Error} Naming the package and the engine, where the engine's manifest states no grants.
 */
export function publishedPackageRegisterRows(root: string = REPOSITORY_ROOT): readonly RegisterPackageRow[] {
  const listed = bundledProviderPackages(root);
  if (!listed.ok) throw new Error(listed.refusal);
  return listed.packages.flatMap((directory) => {
    const base = path.join(root, ...directory.split("/"));
    const { name, version } = JSON.parse(readFileSync(path.join(base, "package.json"), "utf8")) as {
      name: string;
      version: string;
    };
    const manifest = JSON.parse(readFileSync(path.join(base, "libredb-provider.json"), "utf8")) as ProviderManifest;
    const digest = `sha256:${createHash("sha256").update(randomUUID()).digest("hex")}`;
    const rows = manifestGrantRows({ name, version, digest }, manifest);
    for (const { id } of manifest.engines) {
      if (!rows.some(({ engine }) => engine === id)) throw new Error(`${name} ${version} ${id} states no grants`);
    }
    return rows;
  });
}
