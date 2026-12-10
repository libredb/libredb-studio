/**
 * The published engine set (D4): the engines every channel ships and the storefront copy counts. It is every external
 * engine of the packages `distribution/bundled-providers.json` lists (`bundledProviderPackages` in
 * scripts/bundled-providers.ts), named by its manifest's `displayName`, since every channel bundles those packages and
 * every engine is served by a provider package. A `root` argument plants the list and its packages.
 *
 * Read by the tests that hold a published numeral or a published engine list. A list the reader refuses and a manifest
 * that does not state each engine's id, display name and location are each thrown by name, never counted or skipped.
 */
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { RegisterPackageRow } from "@libredb/grant-register";
import type { ProviderManifest } from "@libredb/provider-sdk/manifest";
import { manifestGrantRows } from "@/lib/provider-host/manifest-grants";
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
    .map((engine) => ({ type: engine.id, name: engine.displayName }));
}

/** The published external engines: each listed package's, in the list's order. */
export function publishedExternalEngines(root: string = REPOSITORY_ROOT): readonly PublishedEngine[] {
  const listed = bundledProviderPackages(root);
  if (!listed.ok) throw new Error(listed.refusal);
  return listed.packages.flatMap((directory) => packageEngines(root, directory));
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
 * The published wire-compatible products' names: each listed package's declared relatives, in the list's order, the
 * names the login line shows a served Studio.
 */
export function publishedWireCompatibleNames(root: string = REPOSITORY_ROOT): readonly string[] {
  const listed = bundledProviderPackages(root);
  if (!listed.ok) throw new Error(listed.refusal);
  return listed.packages.flatMap((directory) => packageRelatives(root, directory));
}

/** The published connectable product count: the published external engines plus the wire-compatible products. */
export function publishedConnectableProductCount(root: string = REPOSITORY_ROOT): number {
  return publishedExternalEngines(root).length + publishedWireCompatibleNames(root).length;
}

/**
 * The published external engines' ids and display names and the published wire-compatible products' names that `text`
 * names, each as a whole word in any letter case, in that order: what copy Studio shows on every engine must leave
 * empty.
 */
export function enginesNamedIn(text: string, root: string = REPOSITORY_ROOT): readonly string[] {
  const words = [
    ...publishedExternalEngines(root).flatMap(({ type, name }) => [type, name]),
    ...publishedWireCompatibleNames(root),
  ];
  return words.filter((word) =>
    new RegExp(`(?<![A-Za-z0-9])${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![A-Za-z0-9])`, "i").test(text),
  );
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
