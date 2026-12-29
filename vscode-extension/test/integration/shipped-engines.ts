// The engines the built child serves, as the integration leg expects them: the engines of each bundled provider package
// (`bundledPackages`, scripts/bundled-set.mjs at the repository root), in the list's order, each read from its manifest.
// Every engine is served by a provider package. The build packs exactly those packages into dist/providers
// (scripts/bundled-providers.mjs), the directory the supervisor's fork options name, so the child admits them at its
// start and serves their engines. Read as the server's published engine set is (tests/helpers/published-engines.ts at
// the repository root), so no expected list names a packaged engine.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { PickerOrdered } from "@/lib/catalog/engine-order";
import { bundledPackages } from "../../../scripts/bundled-set.mjs";
import { HELD_BACK } from "../../src/backend/channel";

const REPOSITORY_ROOT = join(__dirname, "..", "..", "..");

const readJson = (file: string): unknown => JSON.parse(readFileSync(file, "utf8"));

/**
 * The engines of the bundled packages, each as its manifest states it, in the list's order.
 *
 * @throws {Error} With the bundled set's refusal, or naming the file, where a manifest does not state each engine's id,
 *   displayName and location.
 */
function packagedEngines(): PickerOrdered[] {
  return bundledPackages(REPOSITORY_ROOT).flatMap(({ manifestFile }) => {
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
