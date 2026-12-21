import type { DestructiveVocabulary } from "@/lib/db/destructive-vocabulary";
import { type EngineRecord, forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import { withEngineRecord } from "./package-catalog";
import { STAND_IN_TYPE, type StandInFields, standInCatalog } from "./stand-in-vocabulary";

/**
 * The stand-in statement language row of `tests/helpers/stand-in-vocabulary.ts` on a record of the server's engine
 * catalog, for the tests of the server's readers of the confirmation gate, which read the engine's record and never the
 * table keyed by type: the planted stand-in engine's record as Studio composes it (`standInCatalog`), with its statement
 * language row replaced by a frozen row that asks about nothing and decides alone, changed by `fields`, as a package
 * whose own confirmation reader the server binds answers its row.
 *
 * The record keeps every other member, so its grants are the stand-in's restrictive ones and do not grant the row's
 * decides-alone claim: the gate reads a text as SQL under its grammar as well as through the row, as it reads the
 * stand-in vocabulary row.
 * A unit test hands the record to the reader it tests; a route test installs it with `installStandInRecord`.
 *
 * @throws {Error} When the stand-in's catalog serves no stand-in, a defect of the stand-in's catalog.
 */
export function standInRecord(fields: StandInFields): EngineRecord {
  const row: DestructiveVocabulary = Object.freeze({
    operations: Object.freeze(new Set<string>()),
    read: () => [],
    decidesAlone: true,
    ...fields,
  });
  const engine = standInCatalog().server.engines.get(STAND_IN_TYPE);
  if (engine === undefined) throw new Error(`the stand-in's catalog serves no ${STAND_IN_TYPE}`);
  return Object.freeze({ ...engine, statementLanguageRow: row });
}

/**
 * Installs the stand-in's catalog, the published one with the stand-in planted (`standInCatalog`), with the stand-in's
 * record replaced by `standInRecord(fields)`, so a route that reads the connection's engine through the catalog reads
 * the stand-in row, and returns the function that forgets it. The install is once per process, so a test forgets it
 * before the next one installs.
 */
export function installStandInRecord(fields: StandInFields): () => void {
  installServerCatalog(withEngineRecord(standInCatalog().server, STAND_IN_TYPE, () => standInRecord(fields)));
  return forgetServerCatalog;
}
