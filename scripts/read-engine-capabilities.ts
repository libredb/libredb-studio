#!/usr/bin/env bun
/**
 * Writes every shipped engine's capabilities, as its provider declares them before it connects, to the JSON file its
 * one argument names. Studio builds no provider of its own since every engine moved into a provider package, and the
 * bundled catalog is empty, so it writes an empty record, and a bundled engine left in the catalog is refused by name.
 *
 * `readEngineCapabilities` in scripts/generate-engine-declarations.ts runs this script as a child process in a stated
 * environment, with no variable of the environment it runs in and no `.env` file loaded, because a provider reads
 * variables when it is built and some change what it declares (the legacy Firestore provider, before it moved into its
 * provider package, declared no explain format when `FIRESTORE_EMULATOR_HOST` was set). So a committed declaration
 * never depends on where the generator ran.
 *
 * The capabilities cross the process boundary as JSON, so each engine's is held to its own JSON round trip first, and
 * a capability JSON cannot carry exactly (a function, an undefined member, a class instance) is a thrown error naming
 * the engine, never a member dropped on the way.
 *
 * Run: bun --no-env-file scripts/read-engine-capabilities.ts <file>
 */
import { writeFileSync } from "node:fs";
import { SHIPPED_DATABASE_TYPES } from "../src/lib/db/compatibility";
import type { ProviderCapabilities } from "../src/lib/db/types";
import type { DatabaseType } from "../src/lib/types";

/** Throws an error naming `type` when `capabilities` is not exactly what its JSON text reads back as. */
export function refuseInexactJson(type: DatabaseType, capabilities: ProviderCapabilities): void {
  if (!Bun.deepEquals(JSON.parse(JSON.stringify(capabilities)), capabilities, true)) {
    throw new Error(`${type}: the provider's capabilities hold a value JSON cannot carry exactly`);
  }
}

async function main(argv: readonly string[]): Promise<number> {
  if (argv.length !== 1) {
    console.error("Usage: bun --no-env-file scripts/read-engine-capabilities.ts <file>");
    return 2;
  }
  // Studio builds no provider of its own since every engine moved into a provider package, so a bundled engine left
  // in the catalog has no capabilities to read: it is refused by name.
  const read = SHIPPED_DATABASE_TYPES.map((type): readonly [DatabaseType, ProviderCapabilities] => {
    throw new Error(
      `${type}: LibreDB Studio builds no provider of its own, so no bundled engine's capabilities can be read`,
    );
  });
  writeFileSync(argv[0], JSON.stringify(Object.fromEntries(read)));
  return 0;
}

if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2));
}
