/**
 * The function table slots Studio calls a package's function for (docs/providers/CONTRACT.md, clauses M-32 and M-68):
 * of the thirty-eight slots the SDK's function table serves (`FUNCTION_TABLE_SLOTS`), the thirteen of an engine's agent
 * overlay, its statement language's request reader, the four request functions of its editor's dialect row, the two of
 * its SQL statement facts, its connection string's seed check, its SQL text's command redaction reader, its statement
 * language's confirmation reader, its connection import's reader, its statement language's recommendation card check,
 * its connection string's paste reader, the four SQL writing and six migration DDL functions of its own a package's
 * engine may name, its container discovery's function and its statement language's inventory check, the thirty-seven
 * ./package-functions binds, every slot but the overlay's grounding derivation: the twelve `callPackageFunction` calls
 * for the agent overlay's dialect, the four catalog composers, the schema fold, the catalog read retry's match and
 * rewrite, the row mapper, the two profile shape tests, the statistics builder and the capture builder; the request
 * reader `readPackageRequest` calls; the four request functions of the editor's dialect row, the tree click's, Generate
 * Query's, a row action's and Generate Count Query's, and the two of the SQL statement facts, the tree click's and
 * Generate Query's, `callPackageFunction` calls for ./dialect-requests; the seed check `checkPackageSeed` calls for the
 * seed load (src/lib/seed/types.ts); the command redaction reader `readPackageKeptStatement` calls for the query event
 * log (src/lib/db/sql-grammar/statement-redaction.ts); the confirmation reader `readPackageConfirmation` calls for the
 * confirmation gate (src/lib/db/server-catalog-compose.ts binds it into the engine record's statement language row);
 * the connection import's reader `readPackageConnectionImport` calls for the connection dialog's import
 * (src/app/api/connections/import/route.ts); the recommendation card check `readPackageCardCheck` calls for agent
 * mode's recommend_change (src/lib/agent/languages/declared-card.ts); the paste reader `readPackagePaste` calls for the
 * connection dialog's Paste URL box (src/app/api/connections/paste/route.ts) and the VS Code extension's backend; the
 * typed literal, the type read from a sample, the bound edit, the CREATE TABLE key clause and the six migration DDL
 * functions `callPackageFunction` calls for ./server-sql-writing, which writes such an engine's result export, inline
 * edit and migration on Studio's server; the container discovery's function `readPackageDiscoveredConnection` calls for
 * CapRover service discovery (src/lib/seed/discovery-fingerprint.ts); and the inventory check
 * `readPackageInventoryCheck` calls for agent mode's run_read_query and plan drafts
 * (src/lib/agent/languages/declared-inventory-check.ts); each a slot whose answer form the SDK states
 * (`FUNCTION_ANSWER_FORMS`).
 *
 * A package engine that states a name at the one other slot of the table, the overlay's grounding derivation, is
 * refused at admission's step 3, before any of its code runs, as `PROVIDER_SCHEMA_INVALID`,
 * `value-not-allowed` at the slot: Studio would never call that function, so the surface the manifest declares would be
 * lost without a word. The engine that first states one binds its slot here.
 *
 * Pure and engine-neutral: it reads no declaration, only the names the SDK's reader of the slots answers for one
 * (`readFunctionSlots`), and no table of Studio's keyed by engine id, so admission's import closure stays free of them.
 */
import type { AnsweredFunctionSlot, StatedFunctionName } from "@libredb/provider-sdk/calls";

/** The slots Studio binds, in the order of the SDK's slots; each is typed as one whose answer form the SDK states. */
export const BOUND_FUNCTION_SLOTS: readonly AnsweredFunctionSlot[] = Object.freeze([
  "/agent/overlay/dialect/catalogRead/compose/columns",
  "/agent/overlay/dialect/catalogRead/compose/relations",
  "/agent/overlay/dialect/catalogRead/compose/indexes",
  "/agent/overlay/dialect/catalogRead/compose/statistics",
  "/agent/overlay/dialect/catalogRead/declaredSchema",
  "/agent/overlay/dialect/catalogRead/retry/matches",
  "/agent/overlay/dialect/catalogRead/retry/rewrite",
  "/agent/overlay/dialect/catalogRead/mapRows",
  "/agent/overlay/dialect/profileComposition/shapeTests/email",
  "/agent/overlay/dialect/profileComposition/shapeTests/digitRun",
  "/agent/overlay/dialect/statistics/build",
  "/agent/overlay/dialect/catalogCapture/build",
  "/statementLanguageData/agent/request/reader",
  "/editor/dialect/requestFunctions/table",
  "/editor/dialect/requestFunctions/select",
  "/connection/connectionString/seedCheck",
  "/sqlText/redaction/reader",
  "/statementLanguageData/confirmation/function",
  "/connection/import/importer",
  "/editor/dialect/requestFunctions/rowAction",
  "/statementLanguageData/agent/card/check",
  "/connection/connectionString/paste/reader",
  "/editor/dialect/requestFunctions/count",
  "/sqlStatements/requestFunctions/table",
  "/sqlStatements/requestFunctions/select",
  "/sqlWriting/export/typedLiteral",
  "/sqlWriting/export/declareFromSample",
  "/sqlWriting/inlineEdit/boundEdit",
  "/migrationDdl/columnDef",
  "/migrationDdl/dropIndex",
  "/migrationDdl/dropForeignKey",
  "/migrationDdl/addColumn",
  "/migrationDdl/dropColumn",
  "/migrationDdl/modifyColumn",
  "/sqlWriting/export/createTableKey/clause",
  "/discovery/connection",
  "/statementLanguageData/agent/request/inventoryCheck",
]);

/**
 * The JSON Pointer, relative to the engine, of every slot of the function table at which a name of `stated`, the names
 * an engine states as `readFunctionSlots` answers them, is one Studio binds no function for, in their order; none where
 * every name is at a bound slot.
 */
export function unboundFunctionPointers(stated: readonly StatedFunctionName[]): readonly string[] {
  const bound: readonly string[] = BOUND_FUNCTION_SLOTS;
  return stated.filter(({ slot }) => !bound.includes(slot)).map(({ slot }) => slot);
}
