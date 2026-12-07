import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { absentReading } from "@libredb/provider-sdk/absent-readings";

/** What an engine's grants state of its statement language, `null` for none. */
type Speaker = { readonly engine: string; readonly statementLanguage: string | null };

/**
 * The statement languages one engine alone speaks, as the isolation ratchet counts them (scripts/isolation-ratchet.ts,
 * `singleEngineLanguages`), read over every engine whose grants state one: each row of the grant register
 * (packages/grant-register/src/register.json) and each engine of a provider package's manifest
 * (packages/provider-<id>/libredb-provider.json, `/engines/<i>/grants/grants/statementLanguage`, read at its absent
 * reading where a grant leaves it out), since a moved engine's grants live in its manifest. An engine stated in both is counted once. The leg reads Studio's tree from the
 * repository root, as ./engine-ids does, and is dropped with it when the SDK leaves this repository.
 */
export function singleEngineStatementLanguages(): Set<string> {
  const root = path.join(import.meta.dir, "../../../..");
  const rows = JSON.parse(readFileSync(path.join(root, "packages/grant-register/src/register.json"), "utf8")) as {
    engine: string;
    grants: { statementLanguage: string | null };
  }[];
  const speakers: Speaker[] = rows.map((row) => ({
    engine: row.engine,
    statementLanguage: row.grants.statementLanguage,
  }));
  for (const directory of readdirSync(path.join(root, "packages"))) {
    if (!directory.startsWith("provider-") || directory === "provider-sdk") continue;
    const manifest = JSON.parse(
      readFileSync(path.join(root, "packages", directory, "libredb-provider.json"), "utf8"),
    ) as {
      engines: { id: string; grants: { grants: { statementLanguage?: string } } }[];
    };
    for (const engine of manifest.engines) {
      speakers.push({
        engine: engine.id,
        statementLanguage:
          engine.grants.grants.statementLanguage ?? absentReading("engines[].grants.grants.statementLanguage"),
      });
    }
  }
  const engines = new Map<string, Set<string>>();
  for (const { engine, statementLanguage } of speakers) {
    if (statementLanguage === null) continue;
    engines.set(statementLanguage, (engines.get(statementLanguage) ?? new Set<string>()).add(engine));
  }
  return new Set([...engines].filter(([, spoken]) => spoken.size === 1).map(([language]) => language));
}
