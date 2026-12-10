import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

/** The repository root, three directories above this package's tests/helpers/. */
const REPOSITORY_ROOT = path.join(import.meta.dir, "../../../..");

/**
 * Engine ids as the isolation ratchet defines them (scripts/isolation-ratchet.ts): the base name of every legacy
 * declaration under src/lib/db/engine-declarations/ and every `engines[].id` the manifest `libredb-provider.json` of
 * every packages/provider-<name>/ directory but the SDK's declares, so a package serving several type-ids has each of
 * them read. A provider directory with no manifest, a manifest with no `engines` array, or an engine with no string
 * `id` throws, naming it.
 * The leg reads Studio's tree from the repository root (`root`, a parameter so a test can plant one); when the SDK
 * leaves this repository it is dropped, since the ratchet's `nonEnginePackages` counter holds the same rule.
 */
/**
 * The entries of the declaration directory, or none when it does not exist: git keeps no empty directory, so a
 * checkout holds none once no engine is declared there, as since LibreDB's move into its provider package (#3182).
 */
function declarationEntries(directory: string): string[] {
  try {
    return readdirSync(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

export function engineIds(root: string = REPOSITORY_ROOT): Set<string> {
  const declarations = declarationEntries(path.join(root, "src/lib/db/engine-declarations"))
    .filter((file) => file.endsWith(".json"))
    .map((file) => file.slice(0, -".json".length));
  const packaged = readdirSync(path.join(root, "packages"))
    .filter(
      (directory) =>
        directory.startsWith("provider-") &&
        directory !== "provider-sdk" &&
        statSync(path.join(root, "packages", directory)).isDirectory(),
    )
    .flatMap((directory) => {
      const file = path.join(root, "packages", directory, "libredb-provider.json");
      if (!existsSync(file)) throw new Error(`packages/${directory} holds no libredb-provider.json`);
      const manifest = JSON.parse(readFileSync(file, "utf8")) as { readonly engines?: unknown };
      if (!Array.isArray(manifest.engines))
        throw new Error(`packages/${directory}/libredb-provider.json has no engines array`);
      return manifest.engines.map((engine: unknown, index: number) => {
        const id = (engine as { readonly id?: unknown } | null)?.id;
        if (typeof id !== "string") {
          throw new Error(`packages/${directory}/libredb-provider.json: engine ${index} has no string id`);
        }
        return id;
      });
    });
  return new Set([...declarations, ...packaged]);
}
