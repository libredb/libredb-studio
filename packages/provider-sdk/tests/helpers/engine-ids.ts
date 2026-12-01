import { readdirSync } from "node:fs";
import path from "node:path";

/**
 * Engine ids as the isolation ratchet defines them (scripts/isolation-ratchet.ts): the base name of every legacy
 * declaration under src/lib/db/engine-declarations/ and the id of every packages/provider-<id>/ directory but the SDK's.
 * The leg reads Studio's tree from the repository root; when the SDK leaves this repository it is dropped, since the
 * ratchet's `nonEnginePackages` counter holds the same rule.
 */
export function engineIds(): Set<string> {
  const root = path.join(import.meta.dir, "../../../..");
  const declarations = readdirSync(path.join(root, "src/lib/db/engine-declarations"))
    .filter((file) => file.endsWith(".json"))
    .map((file) => file.slice(0, -".json".length));
  const packaged = readdirSync(path.join(root, "packages"))
    .filter((directory) => directory.startsWith("provider-") && directory !== "provider-sdk")
    .map((directory) => directory.slice("provider-".length));
  return new Set([...declarations, ...packaged]);
}
