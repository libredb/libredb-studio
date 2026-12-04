/**
 * Every shipped engine's capabilities as its provider declares them before it connects, the census's read: each
 * provider built once through `createDatabaseProvider` with the engine's census connection (./census-connection.ts).
 *
 * The read runs in a child process, this module run as a script, with `CAPABILITY_READ_ENVIRONMENT` as its whole
 * environment and no `.env` file loaded, the environment the engine declaration generator reads capabilities in
 * (scripts/generate-engine-declarations.ts). A provider reads variables when it is built and some could change what it
 * declares (Firestore's legacy provider declared no explain format when `FIRESTORE_EMULATOR_HOST` was set), so a
 * variable set where the tests run changes neither the declarations nor the census that reads them back.
 *
 * The generator's child reads through `readProviderDeclarations` and this one through `createDatabaseProvider`, so the
 * two reads share the connection record, the environment and the JSON round trip check, `refuseInexactJson`, which
 * makes a capability JSON cannot carry exactly a thrown error naming the engine.
 *
 * `readCensusSessionCalls` reads, in the same child form, each provider's bridged session calls
 * (`bridgedConsole` in src/lib/provider-host/legacy-bridge.ts), its bridged session's maintenance before it connects
 * (`bridgedMaintenance` of its declared capabilities) and its cancel surface (`supportsQueryCancel` in
 * src/lib/db/query-cancel.ts), the stamp `POST /api/db/provider-meta` answers a legacy engine's `supportsQueryCancel`
 * with, so the census holds the calls and the maintenance a composed answer reads to that answer.
 *
 * Run as a script: bun --no-env-file tests/helpers/census-capabilities.ts <file> <capabilities|calls>
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { EngineMaintenance } from "@libredb/provider-sdk/calls";
import type { Calls } from "@libredb/provider-sdk/manifest";
import { CAPABILITY_READ_ENVIRONMENT } from "../../scripts/generate-engine-declarations";
import { refuseInexactJson } from "../../scripts/read-engine-capabilities";
import { SHIPPED_DATABASE_TYPES } from "@/lib/db/compatibility";
import { createDatabaseProvider } from "@/lib/db/factory";
import { supportsQueryCancel } from "@/lib/db/query-cancel";
import type { ProviderCapabilities } from "@/lib/db/types";
import { bridgedConsole, bridgedMaintenance } from "@/lib/provider-host/legacy-bridge";
import type { DatabaseType } from "@/lib/types";
import { CENSUS_CONNECTION } from "./census-connection";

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
  const answers = await Promise.all(
    SHIPPED_DATABASE_TYPES.map(async (type) => {
      const provider = await createDatabaseProvider(CENSUS_CONNECTION[type]);
      if (read === "calls") {
        const answer: CensusSessionCalls = {
          calls: bridgedConsole(provider, {}).session.calls,
          maintenance: bridgedMaintenance(provider, provider.getCapabilities()),
          supportsQueryCancel: supportsQueryCancel(provider),
        };
        return [type, answer] as const;
      }
      const capabilities = provider.getCapabilities();
      refuseInexactJson(type, capabilities);
      return [type, capabilities] as const;
    }),
  );
  writeFileSync(file, JSON.stringify(Object.fromEntries(answers)));
}
