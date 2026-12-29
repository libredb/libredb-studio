#!/usr/bin/env bun
/**
 * The bundled step's admission (scripts/bundled-providers.ts, step 9): admits a bundled providers directory the step
 * wrote with the server's own boot admission (`bootAdmission`, src/lib/provider-host/boot.ts), against Studio's grant
 * register with each package's manifest grants and the module languages' MCP statement tools, exactly as the server's
 * boot admits its bundled directory. It runs in a process of its own, since admission registers each package it admits
 * in its process's loader registry, where a second admission of the same package, the library's stage step's, would
 * find it already registered.
 *
 * `admitBundledDirectory(directory)` answers one sentence for a lock the admission refuses as a whole and one for each
 * package it refuses, naming the package and its refusal's code; the admission logs each refusal's own sentence before.
 * The command prints each sentence on standard output, where the bundled step reads them, and answers 0 when nothing
 * was refused, 1 when anything was, and 2 for any command line but one absolute directory.
 *
 * Run: bun scripts/bundled-admission.ts <absolute directory>
 */
import path from "node:path";
import { MODULE_MCP_TOOLS } from "../src/lib/agent/languages/mcp";
import { STUDIO_GRANT_REGISTER } from "../src/lib/db/claim-grants";
import { bootAdmission, PROVIDER_IMPORT_DEADLINE_MS } from "../src/lib/provider-host/boot";

const USAGE = "Usage: bun scripts/bundled-admission.ts <absolute directory>";
const PREFIX = "bundled-providers";

/** Admits the bundled providers directory `directory`; answers every refusal, see the module's docblock. */
export async function admitBundledDirectory(directory: string): Promise<readonly string[]> {
  const answer = await bootAdmission(
    { bundled: directory, operator: null },
    PROVIDER_IMPORT_DEADLINE_MS,
    STUDIO_GRANT_REGISTER,
    MODULE_MCP_TOOLS,
  );
  if (!answer.read) return [`${PREFIX}: ${answer.refusal.sentence}`];
  return answer.refused.map(
    (pkg) =>
      `${PREFIX}: the listed package ${pkg.name} ${pkg.version} is refused by the server's admission with ${pkg.code}, as logged above`,
  );
}

export async function main(argv: readonly string[]): Promise<number> {
  const [directory, ...rest] = argv;
  if (directory === undefined || rest.length > 0 || !path.isAbsolute(directory)) {
    console.error(USAGE);
    return 2;
  }
  const refusals = await admitBundledDirectory(directory);
  for (const refusal of refusals) console.log(refusal);
  return refusals.length > 0 ? 1 : 0;
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
