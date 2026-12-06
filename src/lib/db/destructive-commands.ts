import type { ClientEngine } from "@/lib/catalog/client-catalog";
import type { DestructiveVocabulary } from "@/lib/db/destructive-vocabulary";
import {
  rowRefusal,
  rowTextByteLimit,
  rowTypedAsk,
  statedConsole,
  statementLanguageRow,
} from "@/lib/db/statement-language-row";
import type { TypedConfirmationAsk } from "@/lib/db/types";

/**
 * The browser's readers of an engine's statement language row, the confirmation gate's vocabulary for an engine whose
 * query text is not SQL.
 *
 * An engine whose declaration states its statement language as data (`statementLanguageData`) has its row compiled
 * from that data: the browser compiles it from the confirmation part the engine's catalog entry carries
 * (`engineStatementLanguageRow`), and the server's records from the declared data. An engine that states none has no
 * row, and the gate reads its statements as SQL or asks about every one. A
 * language whose reader is its package's own (`package-function`) is read on the server only: the browser holds no
 * package code, so the row it compiles cannot tell what any text runs, asks about every statement and states no typed
 * ask and no refusal, and the server's run gate answers the verdict (`confirmationReadByServer` names such an engine,
 * so Studio's editor takes the verdict from the run's own answer). The browser's readers take the engine's catalog
 * entry (`ClientEngine` in src/lib/catalog/client-catalog.ts), never a type, so this module reads no statement language
 * data of its own and names no engine's commands, operations or readers. A row has the shape in
 * `./destructive-vocabulary.ts`.
 *
 * `isDangerousQuery` reads a statement's SQL keywords, and for MongoDB and Redis
 * it had nothing to read: it returned false outright, so a `FLUSHALL`, a `DEL` and a
 * `deleteMany` ran with no confirmation at all while a `DELETE FROM` on any SQL
 * engine asked (S8). The vocabulary lives here rather than in the dialog for the
 * reason every other by-database difference in this repo does: one row per engine,
 * read by one function, so the gate carries no type test of its own.
 *
 * Scope rule: a row names ONLY what its provider can really run. What each command or
 * operation DOES is taken from the engines' own command references; what can REACH the
 * engine is taken from the provider code.
 */

/**
 * The rows the browser compiled from an entry's confirmation part, by entry object: the browser's catalog is fixed for
 * the life of its value (src/hooks/use-client-catalog.ts), so each entry's row is compiled once and no statement
 * recompiles it.
 */
const COMPILED_ROWS = new WeakMap<ClientEngine, DestructiveVocabulary | null>();

/**
 * The statement language row the confirmation gate reads for `engine`, a served engine of the browser's catalog: the
 * row compiled from the confirmation part its entry carries (`client.languageConfirmation`), beside the console its
 * entry states as data (`client.editor.language.consoleData` under `client.editor.tabEditor.monacoId`), by the one
 * resolver (`statementLanguageRow`), compiled once per entry object, else null. The row's loosening claim counts only
 * as the entry's grants grant it (`rowDecidesAlone`).
 *
 * @throws {Error} The resolver's host defects.
 */
export function engineStatementLanguageRow(engine: ClientEngine): DestructiveVocabulary | null {
  const part = engine.client.languageConfirmation;
  if (part === null) return null;
  const compiled = COMPILED_ROWS.get(engine);
  if (compiled !== undefined) return compiled;
  const { tabEditor, language } = engine.client.editor;
  // The browser holds no package code, so a language whose reader is its package's compiles to a row that asks.
  const row = statementLanguageRow(engine.id, part, statedConsole(tabEditor.monacoId, language.consoleData), null);
  COMPILED_ROWS.set(engine, row);
  return row;
}

/**
 * Whether the verdict on `engine`'s statements is read on the server only: true where the confirmation part its catalog
 * entry carries names its package's own reader (`package-function`), which runs on the server and never in the browser,
 * so the row the browser compiles for it asks about every statement and states no typed ask and no refusal. A caller
 * that sends the run to the server's run gate (`confirmation: "ask"`) then takes the verdict from the run's own answer
 * (a 428 that asks, a 400 `STATEMENT_REFUSED`) instead of asking locally first. False for no connection and for every
 * other engine, whose row the browser reads as the server does.
 */
export function confirmationReadByServer(engine?: ClientEngine): boolean {
  return engine?.client.languageConfirmation?.confirmation.reader === "package-function";
}

/** `engine`'s row, or null for no connection. */
function rowOf(engine: ClientEngine | undefined): DestructiveVocabulary | null {
  return engine === undefined ? null : engineStatementLanguageRow(engine);
}

/**
 * What this statement asks the person to type before it runs on `engine`, or undefined where the gate's one click is
 * the whole confirmation (#1089, section 5.5): the ask of its row (`rowTypedAsk`).
 *
 * Undefined for no connection, for every engine with no row, and for every row that declares no `typedConfirmation`.
 * The text reaches the row as it was written.
 *
 * @throws {Error} `engineStatementLanguageRow`'s host defect.
 */
export function vocabularyTypedConfirmation(
  engine: ClientEngine | undefined,
  text: string,
): TypedConfirmationAsk | undefined {
  return rowTypedAsk(rowOf(engine), text);
}

/**
 * Whether the confirmation gate may post `engine`'s statements to the AI safety analysis (#1089, E10).
 *
 * True for no connection, for every engine with no row, and for every row that does not declare
 * `safetyAnalysis: false`, which is what the gate did for every engine before the field existed.
 *
 * @throws {Error} `engineStatementLanguageRow`'s host defect.
 */
export function vocabularySendsToModel(engine?: ClientEngine): boolean {
  return rowOf(engine)?.safetyAnalysis !== false;
}

/**
 * The console text bound `engine` declares, in UTF-8 bytes, or undefined where it declares none: the bound of its row
 * (`rowTextByteLimit`). Undefined for no connection, for every engine with no row, and for every row that declares no
 * bound.
 *
 * @throws {Error} `engineStatementLanguageRow`'s host defect.
 */
export function consoleTextByteLimit(engine?: ClientEngine): number | undefined {
  return rowTextByteLimit(rowOf(engine));
}

/**
 * Why `engine`'s editor refuses this statement, or undefined to send it: the refusal of its row (`rowRefusal`).
 *
 * The bound first, so a row's own verdict never reads an oversize text; then the row's `refuse`. Undefined for no
 * connection, for every engine with no row, and for every row that declares neither field.
 *
 * @throws {Error} `engineStatementLanguageRow`'s host defect.
 */
export function statementRefusal(query: string, engine?: ClientEngine): string | undefined {
  return rowRefusal(rowOf(engine), query);
}
