// The engines the built child serves, as the integration leg expects them: the bundled catalog's records
// (LEGACY_ENGINES), then the engines of each provider package distribution/bundled-providers.json lists, in the list's
// order, each read from its package's libredb-provider.json. The build packs exactly those packages into
// dist/providers (scripts/bundled-providers.mjs), the directory the supervisor's fork options name, so the child admits
// them at its start and serves their engines after the bundled ones. Read as the server's published engine set is
// (tests/helpers/published-engines.ts at the repository root), so no expected list names a packaged engine.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { PickerOrdered } from "@/lib/catalog/engine-order";
import { LEGACY_ENGINES } from "@/lib/provider-host/legacy-adapter/records";
import { channelEnabledEngines } from "../../src/backend/channel";

const REPOSITORY_ROOT = join(__dirname, "..", "..", "..");

const readJson = (file: string): unknown => JSON.parse(readFileSync(file, "utf8"));

/**
 * The engines of the listed packages, each as its manifest states it, in the list's order.
 *
 * @throws {Error} Naming the file, where the list holds no packages array or a manifest does not state each engine's
 *   id, displayName and location; naming the package, where it serves an id the bundled catalog serves.
 */
function packagedEngines(): PickerOrdered[] {
  const listFile = join(REPOSITORY_ROOT, "distribution", "bundled-providers.json");
  const { packages } = readJson(listFile) as { packages?: unknown };
  if (!Array.isArray(packages) || !packages.every((entry) => typeof entry === "string")) {
    throw new Error(`${listFile} holds no packages array of directories`);
  }
  return packages.flatMap((directory: string) => {
    const manifestFile = join(REPOSITORY_ROOT, ...directory.split("/"), "libredb-provider.json");
    const { engines } = readJson(manifestFile) as { engines?: unknown };
    const stated = (
      engine: unknown,
    ): engine is { id: string; displayName: string; location: "external" | "embedded" } => {
      const fields = engine as Record<string, unknown> | null;
      return (
        typeof fields?.id === "string" &&
        typeof fields.displayName === "string" &&
        (fields.location === "external" || fields.location === "embedded")
      );
    };
    if (!Array.isArray(engines) || engines.length === 0 || !engines.every(stated)) {
      throw new Error(`${manifestFile} does not state each engine's id, displayName and location`);
    }
    return engines.map(({ id, displayName, location }) => {
      if (LEGACY_ENGINES.has(id)) throw new Error(`${directory} serves ${id}, which the bundled catalog serves`);
      return { id, client: { displayName, location } };
    });
  });
}

/** Every engine the built child serves: the bundled catalog's, then the listed packages'. */
export function shippedEngines(): PickerOrdered[] {
  return [...LEGACY_ENGINES.values(), ...packagedEngines()];
}

/**
 * The engine ids the built child enables, in its catalog's order: the bundled catalog's enabled set
 * (`channelEnabledEngines`), then each listed package's external engines. The channel's held-back list names bundled
 * type ids alone, and a package engine never takes a bundled id (`packagedEngines` throws), so it holds none of them back.
 */
export function shippedEnabledEngines(): string[] {
  return [
    ...channelEnabledEngines(LEGACY_ENGINES),
    ...packagedEngines()
      .filter((engine) => engine.client.location === "external")
      .map((engine) => engine.id),
  ];
}
