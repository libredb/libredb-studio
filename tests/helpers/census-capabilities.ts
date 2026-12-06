/**
 * Every shipped engine's capabilities and bridged session calls as its provider declared them before it connected, the
 * census's read, in a child process: this module run as a script, with `CAPABILITY_READ_ENVIRONMENT` as its whole
 * environment and no `.env` file loaded (scripts/generate-engine-declarations.ts). Studio builds no provider of its
 * own since every engine moved into a provider package, and the bundled catalog is empty, so the child writes an empty
 * record, and a bundled engine left in the catalog is refused by name.
 *
 * Run as a script: bun --no-env-file tests/helpers/census-capabilities.ts <file> <capabilities|calls>
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { EngineMaintenance } from "@libredb/provider-sdk/calls";
import type { Calls } from "@libredb/provider-sdk/manifest";
import { CAPABILITY_READ_ENVIRONMENT } from "../../scripts/generate-engine-declarations";
import { SHIPPED_DATABASE_TYPES } from "@/lib/db/compatibility";
import type { ProviderCapabilities } from "@/lib/db/types";
import type { DatabaseType } from "@/lib/types";

const ROOT = path.resolve(import.meta.dir, "../..");

/** What the child reads of each provider: its declared capabilities, or its bridged session's calls. */
type CensusRead = "capabilities" | "calls";

/**
 * A provider's bridged session calls and its maintenance before it connects, with the cancel surface provider-meta
 * stamps a legacy engine's answer with.
 */
interface CensusSessionCalls {
  readonly calls: Calls;
  readonly maintenance: EngineMaintenance;
  readonly supportsQueryCancel: boolean;
}

/**
 * The child's read `read` of every shipped engine. A child that fails rejects the read with its exit code, after its
 * own error, which it writes to this process's output.
 */
async function readCensus(read: CensusRead): Promise<unknown> {
  const directory = mkdtempSync(path.join(tmpdir(), "census-capabilities-"));
  try {
    const file = path.join(directory, `${read}.json`);
    const child = Bun.spawn([process.execPath, "--no-env-file", import.meta.path, file, read], {
      cwd: ROOT,
      env: { ...CAPABILITY_READ_ENVIRONMENT },
      stdin: "ignore",
      stdout: "inherit",
      stderr: "inherit",
    });
    const exitCode = await child.exited;
    if (exitCode !== 0) throw new Error(`the census's ${read} read exited with code ${exitCode}`);
    return JSON.parse(readFileSync(file, "utf8"));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

/** Every shipped engine's capabilities, read by this module in a child process (`readCensus`). */
export async function readCensusCapabilities(): Promise<Readonly<Record<DatabaseType, ProviderCapabilities>>> {
  // The child writes one entry per member of SHIPPED_DATABASE_TYPES: one per bundled engine.
  return Object.freeze((await readCensus("capabilities")) as Record<DatabaseType, ProviderCapabilities>);
}

/** Every shipped engine's bridged session calls, maintenance and cancel surface, read by this module in a child process. */
export async function readCensusSessionCalls(): Promise<Readonly<Record<DatabaseType, CensusSessionCalls>>> {
  return Object.freeze((await readCensus("calls")) as Record<DatabaseType, CensusSessionCalls>);
}

if (import.meta.main) {
  const [file, read] = process.argv.slice(2);
  if (read !== "capabilities" && read !== "calls") {
    throw new Error(`the census reads capabilities or calls, and was asked for ${JSON.stringify(read)}`);
  }
  // Studio builds no provider of its own since every engine moved into a provider package, so a bundled engine left in
  // the catalog has nothing to read: it is refused by name.
  const answers = SHIPPED_DATABASE_TYPES.map((type): readonly [DatabaseType, unknown] => {
    throw new Error(`${type}: LibreDB Studio builds no provider of its own, so the census reads no bundled engine`);
  });
  writeFileSync(file, JSON.stringify(Object.fromEntries(answers)));
}
