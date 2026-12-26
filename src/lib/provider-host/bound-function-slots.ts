/**
 * The function table slots Studio calls a package's function for:
 * every one of the forty-four slots the SDK's function table serves (`FUNCTION_TABLE_SLOTS`), the fifteen of an
 * engine's agent overlay, its statement language's request reader, the five request functions of its editor's dialect
 * row, the two of its SQL statement facts, its connection string's seed check, its SQL text's command redaction
 * reader, its statement language's confirmation reader, its connection import's reader, its statement language's
 * recommendation card check, its connection string's paste reader, the four SQL writing and six migration DDL
 * functions of its own a package's engine may name, its container discovery's function, its statement language's
 * inventory check, its resource discovery's function, and its plan's statement function and renderer, each of which
 * ./package-functions binds: the fourteen `callPackageFunction` calls for the agent overlay's dialect, the four catalog
 * composers, the schema fold, the catalog read retry's match and
 * rewrite, the row mapper, the two profile shape tests, the statistics builder, the capture builder and the
 * composer and builder of the column values; the request
 * reader `readPackageRequest` calls; the five request functions of the editor's dialect row, the tree click's, Generate
 * Query's, a row action's, Generate Count Query's and Generate Test Data's, and the two of the SQL statement facts, the tree click's and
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
 * (src/lib/agent/languages/declared-inventory-check.ts); and the resource discovery's function
 * `readPackageResourceConnection` calls for one row of an operator resource the cluster's discovery export lists; the
 * plan's statement function `callPackageFunction` calls, the plan's renderer `readPackagePlan` calls and the agent
 * overlay's plan summary `readPackagePlanSummary` calls for the server's plan seam (src/lib/plan/server-plan.ts) and
 * the agent's reading of a plan; each a slot whose answer form the SDK states (`FUNCTION_ANSWER_FORMS`).
 *
 * A package states a name only at a slot of the manifest schema of the SDK Studio is built with, so a slot Studio binds
 * no function for can arise only from an SDK that adds one: tests/unit/lib/provider-host/bound-function-slots.test.ts
 * holds this list equal to the SDK's, so such an SDK fails there until Studio binds the new slot here.
 *
 * Pure and engine-neutral: it names no engine and reads no table of Studio's keyed by engine id.
 */
import type { AnsweredFunctionSlot } from "@libredb/provider-sdk/calls";

/** The slots Studio binds, in the order of the SDK's slots; each is checked to be one whose answer form the SDK states. */
export const BOUND_FUNCTION_SLOTS = Object.freeze([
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
  "/resourceDiscovery/connection",
  "/editor/plan/statement",
  "/editor/plan/render",
  "/agent/overlay/dialect/planReading/summarise",
  "/editor/dialect/requestFunctions/insert",
  "/agent/overlay/dialect/columnValues/compose",
  "/agent/overlay/dialect/columnValues/build",
] as const satisfies readonly AnsweredFunctionSlot[]);

/** A slot Studio binds a function at (`BOUND_FUNCTION_SLOTS`). */
export type BoundFunctionSlot = (typeof BOUND_FUNCTION_SLOTS)[number];
