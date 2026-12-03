import type { ClientEngine } from "@/lib/catalog/client-catalog";
import type { DestructiveVocabulary } from "@/lib/db/destructive-vocabulary";
import { NEO4J_DESTRUCTIVE_VOCABULARY } from "@/lib/db/graph/cypher/destructive";
import { FIRESTORE_DESTRUCTIVE_VOCABULARY } from "@/lib/db/providers/document/firestore/destructive";
import { ETCD_DESTRUCTIVE_VOCABULARY } from "@/lib/db/providers/keyvalue/etcd/destructive";
import { OXIA_DESTRUCTIVE_VOCABULARY } from "@/lib/languages/oxiacli/destructive";
import { S3_DESTRUCTIVE_VOCABULARY } from "@/lib/db/providers/objectstore/s3/destructive";
import { KUBERNETES_DESTRUCTIVE_VOCABULARY } from "@/lib/languages/kubectl/destructive";
import { INFLUXDB_DESTRUCTIVE_VOCABULARY } from "@/lib/languages/influxql/destructive";
import {
  rowRefusal,
  rowTextByteLimit,
  rowTypedAsk,
  statedConsole,
  statementLanguageRow,
} from "@/lib/db/statement-language-row";
import { typeIdRow } from "@/lib/db/type-id";
import type { TypedConfirmationAsk } from "@/lib/db/types";
import { MONGODB_DESTRUCTIVE_VOCABULARY } from "@/lib/languages/mongo/destructive";
import { NETCONF_DESTRUCTIVE_VOCABULARY } from "@/lib/languages/netconfrpc/destructive";
import { OPCUA_DESTRUCTIVE_VOCABULARY } from "@/lib/languages/opcuaread/destructive";
import { PROMETHEUS_DESTRUCTIVE_VOCABULARY } from "@/lib/languages/promql/destructive";
import { REDIS_DESTRUCTIVE_VOCABULARY } from "@/lib/languages/rediscli/destructive";
import { SNMP_DESTRUCTIVE_VOCABULARY } from "@/lib/languages/snmpget/destructive";
import type { DatabaseType } from "@/lib/types";

/**
 * The confirmation gate's vocabulary for the engines whose query text is NOT SQL, and the browser's readers of an
 * engine's statement language row.
 *
 * An engine whose declaration states its statement language as data (`statementLanguageData`) has its row compiled
 * from that data instead, and no row in the table below: the browser compiles it from the confirmation part the
 * engine's catalog entry carries (`engineStatementLanguageRow`), and the server's records from the declared data. A
 * language whose reader is its package's own (`package-function`) is read on the server only: the browser holds no
 * package code, so the row it compiles cannot tell what any text runs, asks about every statement and states no typed
 * ask and no refusal, and the server's run gate answers the verdict (`confirmationReadByServer` names such an engine,
 * so Studio's editor takes the verdict from the run's own answer). The browser's readers take the engine's catalog
 * entry (`ClientEngine` in src/lib/catalog/client-catalog.ts), never a type, so this module reads no statement language
 * data of its own.
 *
 * Each engine's row is declared in its statement language's core family module, `destructive.ts` under
 * `src/lib/languages/<language>/`, or under `src/lib/db/graph/cypher/` for Cypher, or, until the provider plugin
 * program's slice for that language moves it, beside its provider in its `destructive.ts` module
 * (docs/PROVIDER_IMPORTS.md), with the shape in `./destructive-vocabulary.ts`; this module only collects the rows and
 * answers the gate from them, so it names no engine's commands, operations or readers of its own.
 *
 * `isDangerousQuery` reads a statement's SQL keywords, and for `mongodb` and `redis`
 * it had nothing to read: it returned false outright, so a `FLUSHALL`, a `DEL` and a
 * `deleteMany` ran with no confirmation at all while a `DELETE FROM` on any SQL
 * engine asked (S8). The vocabulary lives here rather than in the dialog for the
 * reason every other by-database difference in this repo does: one type-to-facts
 * table, read by one function, so the gate carries no type test of its own.
 *
 * Scope rule: a row names ONLY what its provider can really run. What each command or
 * operation DOES is taken from the engines' own command references; what can REACH the
 * engine is taken from the provider code.
 */

/**
 * The single type-to-facts table of Studio's code rows. It has a row for exactly the types that
 * `readsSqlText` in `@/lib/sql/grammar` reports as not SQL whose language is still a module of
 * Studio's; an engine whose declaration states its language as data has its row compiled from
 * it, and a test holds the two tables to that. A type with no row here and no declared data is
 * one whose statements the SQL half of the gate reads; a row would be a second, weaker opinion
 * about the same text.
 */
export const NON_SQL_DESTRUCTIVE_VOCABULARY: Readonly<Partial<Record<DatabaseType, DestructiveVocabulary>>> = {
  etcd: ETCD_DESTRUCTIVE_VOCABULARY,
  firestore: FIRESTORE_DESTRUCTIVE_VOCABULARY,
  influxdb: INFLUXDB_DESTRUCTIVE_VOCABULARY,
  kubernetes: KUBERNETES_DESTRUCTIVE_VOCABULARY,
  mongodb: MONGODB_DESTRUCTIVE_VOCABULARY,
  neo4j: NEO4J_DESTRUCTIVE_VOCABULARY,
  netconf: NETCONF_DESTRUCTIVE_VOCABULARY,
  opcua: OPCUA_DESTRUCTIVE_VOCABULARY,
  oxia: OXIA_DESTRUCTIVE_VOCABULARY,
  prometheus: PROMETHEUS_DESTRUCTIVE_VOCABULARY,
  redis: REDIS_DESTRUCTIVE_VOCABULARY,
  s3: S3_DESTRUCTIVE_VOCABULARY,
  snmp: SNMP_DESTRUCTIVE_VOCABULARY,
};

/**
 * Studio's code row of `databaseType`, the statement language row of a legacy engine whose language is still a module
 * of Studio's, as the legacy adapter composes its record with it (src/lib/provider-host/legacy-adapter/records.ts),
 * read from the table on each call; null for no type at all and for every type with no row, whose statements the SQL
 * half of the gate reads. Any other value that is not a type id is refused by name (`typeIdRow`, FND-1).
 *
 * @throws {UnknownProviderError} When `databaseType` is defined and is not a type id.
 */
export function codeStatementLanguageRow(databaseType?: DatabaseType): DestructiveVocabulary | null {
  if (databaseType === undefined) return null;
  return typeIdRow(NON_SQL_DESTRUCTIVE_VOCABULARY, databaseType) ?? null;
}

/**
 * The rows the browser compiled from an entry's confirmation part, by entry object: the browser's catalog is fixed for
 * the life of its value (src/hooks/use-client-catalog.ts), so each entry's row is compiled once and no statement
 * recompiles it.
 */
const COMPILED_ROWS = new WeakMap<ClientEngine, DestructiveVocabulary | null>();

/** Studio's code row under `id`, read from the table on each call by an own key, or null: a package's id has none. */
function codeRowOf(id: string): DestructiveVocabulary | null {
  const table: Readonly<Record<string, DestructiveVocabulary | undefined>> = NON_SQL_DESTRUCTIVE_VOCABULARY;
  return Object.hasOwn(table, id) ? (table[id] ?? null) : null;
}

/**
 * The statement language row the confirmation gate reads for `engine`, a served engine of the browser's catalog: the
 * row compiled from the confirmation part its entry carries (`client.languageConfirmation`), beside the console its
 * entry states as data (`client.editor.language.consoleData` under `client.editor.tabEditor.monacoId`), by the one
 * resolver (`statementLanguageRow`), compiled once per entry object, else Studio's code row of a module language under its id,
 * read from the table on each call, else null. A package's id never names a bundled engine (docs/providers/CONTRACT.md,
 * C-106), so a code row is always Studio's own engine's. The row's loosening claim counts only as the entry's grants
 * grant it (`rowDecidesAlone`).
 *
 * @throws {Error} The resolver's host defect, naming the engine, where an entry carries a confirmation part and Studio
 * holds a code row under its id.
 */
export function engineStatementLanguageRow(engine: ClientEngine): DestructiveVocabulary | null {
  const codeRow = codeRowOf(engine.id);
  const part = engine.client.languageConfirmation;
  if (part === null) return codeRow;
  const compiled = COMPILED_ROWS.get(engine);
  if (compiled !== undefined && codeRow === null) return compiled;
  const { tabEditor, language } = engine.client.editor;
  // The browser holds no package code, so a language whose reader is its package's compiles to a row that asks.
  const row = statementLanguageRow(
    engine.id,
    part,
    statedConsole(tabEditor.monacoId, language.consoleData),
    codeRow,
    null,
  );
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
