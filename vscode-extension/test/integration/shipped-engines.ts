// The engines the built child serves, as the integration leg expects them: the engines of each provider package
// distribution/bundled-providers.json lists, in the list's order, each read from its package's libredb-provider.json.
// Every engine is served by a provider package. The build packs exactly those packages into dist/providers
// (scripts/bundled-providers.mjs), the directory the supervisor's fork options name, so the child admits them at its
// start and serves their engines. Read as the server's published engine set is (tests/helpers/published-engines.ts at
// the repository root), so no expected list names a packaged engine.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { PickerOrdered } from "@/lib/catalog/engine-order";
import { HELD_BACK } from "../../src/backend/channel";

const REPOSITORY_ROOT = join(__dirname, "..", "..", "..");

const readJson = (file: string): unknown => JSON.parse(readFileSync(file, "utf8"));

/**
 * The engines of the listed packages, each as its manifest states it, in the list's order.
 *
 * @throws {Error} Naming the file, where the list holds no packages array or a manifest does not state each engine's
 *   id, displayName and location.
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
    return engines.map(({ id, displayName, location }) => ({ id, client: { displayName, location } }));
  });
}

/** Every engine the built child serves: the listed packages'. */
export function shippedEngines(): PickerOrdered[] {
  return packagedEngines();
}

/**
 * The engine ids the built child enables, in its catalog's order: each listed package's external engines the channel
 * does not hold back (`HELD_BACK`), the rule `channelEnabledEngines` applies to the records the child serves.
 */
export function shippedEnabledEngines(): string[] {
  return packagedEngines()
    .filter((engine) => engine.client.location === "external" && !Object.hasOwn(HELD_BACK, engine.id))
    .map((engine) => engine.id);
}
