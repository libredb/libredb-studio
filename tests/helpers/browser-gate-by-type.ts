/**
 * The browser's confirmation gate readers, called by a connection type for the tests that pin a bundled engine's
 * answers.
 *
 * The readers take the engine's catalog entry (src/lib/db/destructive-commands.ts, src/lib/sql/dangerous-query.ts,
 * src/lib/editor/statement-analysis.ts), as the browser holds it. The tests that pin a bundled engine's statements by
 * its type predate that, and hundreds of call sites name a type; so each function here takes a type, or none for no
 * connection, and calls the real reader with that type's entry in the published catalog (`servedEngine`): the bundled
 * engines and each provider package the distribution lists, as GET /api/engines answers once boot admits them, with
 * the tests' stand-in engine planted after them (`standInCatalog` in ./stand-in-vocabulary.ts), the browser's copy
 * parsed once per process, so an engine served from its package, such as PostgreSQL since #3177, is read as the
 * browser reads it, and the stand-in's row as the browser reads a row it holds no package code for. A test file
 * imports a reader from here under its own name, one import line, and each call site keeps its text.
 *
 * A value that is not a type the published catalog serves is refused by `servedEngine` with `UnknownProviderError` and
 * the FND-1 sentence, as the readers refused it by type, so the tables that compare a refusal with `refusalOf` hold.
 *
 * The catalog is parsed on the first call, never when this module loads, so a test that mocks a module the legacy
 * records are composed from before it imports this one reads the mocked records.
 */
import type { DestructiveVocabulary } from "@/lib/db/destructive-vocabulary";
import { type ClientCatalog, type ClientEngine, servedEngine } from "@/lib/catalog/client-catalog";
import * as rows from "@/lib/db/destructive-commands";
import type { ProviderCapabilities, TypedConfirmationAsk } from "@/lib/db/types";
import * as analysis from "@/lib/editor/statement-analysis";
import * as gate from "@/lib/sql/dangerous-query";
import type { ConnectionEnvironment } from "@/lib/types";
import { standInCatalog } from "./stand-in-vocabulary";

let published: ClientCatalog | undefined;

/** The entry of `type` in the published catalog with the stand-in; undefined is refused as an absent type. */
function servedEntryOf(type: unknown): ClientEngine {
  published ??= standInCatalog().client;
  return servedEngine(published, type);
}

/** The entry of `type` in the published catalog, or undefined for no type. */
function entryOf(type: unknown): ClientEngine | undefined {
  return type === undefined ? undefined : servedEntryOf(type);
}

/** `engineStatementLanguageRow` of `type`'s entry, null for no type. */
export function typeStatementLanguageRow(type?: unknown): DestructiveVocabulary | null {
  const engine = entryOf(type);
  return engine === undefined ? null : rows.engineStatementLanguageRow(engine);
}

/** `readingOfEngine` of `type`'s entry. */
export function readingOfType(type?: unknown): gate.StatementReading {
  return gate.readingOfEngine(entryOf(type));
}

/** `isDangerousQuery` on `type`'s entry. */
export function isDangerousQuery(query: string, type?: unknown): boolean {
  return gate.isDangerousQuery(query, entryOf(type));
}

/** `hasUnreadableRun` on `type`'s entry. */
export function hasUnreadableRun(text: string, type?: unknown): boolean {
  return gate.hasUnreadableRun(text, entryOf(type));
}

/** `statementRefusal` on `type`'s entry. */
export function statementRefusal(query: string, type?: unknown): string | undefined {
  return rows.statementRefusal(query, entryOf(type));
}

/** `vocabularyTypedConfirmation` on `type`'s entry. */
export function vocabularyTypedConfirmation(type: unknown, text: string): TypedConfirmationAsk | undefined {
  return rows.vocabularyTypedConfirmation(entryOf(type), text);
}

/** `vocabularySendsToModel` on `type`'s entry. */
export function vocabularySendsToModel(type?: unknown): boolean {
  return rows.vocabularySendsToModel(entryOf(type));
}

/** `consoleTextByteLimit` on `type`'s entry. */
export function consoleTextByteLimit(type?: unknown): number | undefined {
  return rows.consoleTextByteLimit(entryOf(type));
}

/** `typedConfirmationFor` on `type`'s entry. */
export function typedConfirmationFor(
  statement: string,
  type: unknown,
  connectionName: string | undefined,
  connectionEnvironment: ConnectionEnvironment | undefined,
): analysis.TypedConfirmation | null | undefined {
  return analysis.typedConfirmationFor(statement, servedEntryOf(type), connectionName, connectionEnvironment);
}

/** `runsAsScript` on `type`'s entry. */
export function runsAsScript(
  statement: string,
  type: unknown,
  queryLanguage: ProviderCapabilities["queryLanguage"],
): boolean {
  return analysis.runsAsScript(statement, servedEntryOf(type), queryLanguage);
}
