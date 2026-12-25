import type { ConfirmationConnection } from "@libredb/provider-sdk/calls";
import type { TypedConfirmationAsk } from "@/lib/db/types";

/**
 * The shape of one row of the confirmation gate's vocabulary, for an engine whose query text is NOT SQL.
 *
 * Each row is compiled from the statement language data its engine's declaration states (`statementLanguageRow` in
 * `./statement-language-row.ts`). This module is a leaf: it imports nothing but a type, so the compiler and the gate
 * can both import it in the browser.
 */

/**
 * The names a query would run, or `undefined` when the text cannot be read as one.
 *
 * `undefined` is not "nothing to run": it means the reader could not tell WHAT would
 * run, and the gate turns it into a prompt.
 */
export type OperationReader = (query: string, connection?: ConfirmationConnection) => readonly string[] | undefined;

export interface DestructiveVocabulary {
  /** The names that ask for a confirmation. */
  readonly operations: ReadonlySet<string>;
  /** How this engine's query text names the operations it would run. */
  readonly read: OperationReader;
  /**
   * Whether this row is the gate's whole answer, so the gate's SQL keyword test never
   * reads the text.
   *
   * False keeps that test in front of the row as a backstop: a SQL write keyword in a
   * document or key-value engine's buffer asks, although the provider would refuse the text. The
   * backstop is not free on a key-value engine, where a read whose arguments are `update` and then
   * `set` (`MGET update set`) meets its `UPDATE ... SET` probe and asks.
   *
   * True where reading the text as SQL is wrong rather than cautious. A metrics query
   * expression can start with a metric name the server's data chooses, `update`,
   * `delete` and `drop` are legal names, and read as SQL the tree's own selector for
   * such a metric is a write. A streaming engine's read request names its topic, which can carry
   * any of those names too, in text that can only ever read that topic. A key-value command
   * names its keys, which can be spelled like any SQL keyword, and `guard.ts` reads it with
   * the parser the provider runs, so what asks and what runs are one parse (#1089).
   *
   * True is a claim that loosens the gate, so the gate counts it only where Studio grants it from the engine's register
   * row for the grammar that row reviewed, or, for an engine that states no SQL text, for the statement language data
   * that row reviewed (`decidesAlone` of `EngineGrants` in `./claim-grants.ts`). An ungranted `true` is read as
   * if the row had not declared it: the SQL keyword test stays in front, and this row is read beside it.
   */
  readonly decidesAlone: boolean;
  /**
   * What a statement this row asks about makes the person type before it runs, or undefined where the one-click
   * dialog is the whole confirmation (#1089, section 5.5).
   *
   * Absent means one click for every statement the row asks about. Only a package's own confirmation reader states
   * one, on the server (`rowTypedAsk`), whose verdict the safety dialog draws as the shared typed field: the text
   * itself, or the connection's name with every target listed.
   */
  readonly typedConfirmation?: (text: string, connection?: ConfirmationConnection) => TypedConfirmationAsk | undefined;
  /**
   * False keeps this row's statements from the AI safety analysis: the confirmation gate then posts nothing to
   * `/api/ai/query-safety` and calls no adapter in its place (#1089, E10).
   *
   * Absent means the gate sends the statement, as it does for every engine today. A row declares `false` where the
   * text carries what a write stores, as a key-value `put` carries its value, which must not leave the deployment
   * through the gate.
   */
  readonly safetyAnalysis?: false;
  /**
   * The sentence this connection type's editor refuses a statement with, or undefined to send it.
   *
   * Absent means the editor sends every statement, as it does for every engine today. A row declares it where the
   * dialect has a browser-safe verdict of its own, and a statement it refuses is never sent to any route or host
   * callback and never written to query history, on every path either shell can take (`statementRefusal`). A row read
   * on the server only (`refusesOnServer`) has no verdict in the browser: there the statement reaches Studio's server,
   * which refuses it before anything is sent to the engine, and Studio's editor shows that refusal as its own and
   * writes no history entry for it (`confirmationReadByServer`). In the published library's embedded workspace the
   * host's verdict carries it (`onStatementVerdict`, answered by `readStatementVerdict` from the same row), and the
   * workspace refuses the statement before any dialog and before the host's run.
   */
  readonly refuse?: (text: string, connection?: ConfirmationConnection) => string | undefined;
  /**
   * True where this row's `refuse` is read by the server's confirmation gate on every run path, in every mode and
   * before anything else (`gateRun` in src/lib/api/run-confirmation.ts): a row compiled on the server with a package's
   * confirmation reader, whose refusal the browser cannot read, since the reader runs on the server only. The published
   * `readStatementVerdict` (src/lib/provider-host/library-admission.ts) reads the same refusal first for an embedding
   * host's verdict.
   *
   * Absent means the gate reads no refusal of the row: a refusal the browser reads is the editor's and the provider's.
   */
  readonly refusesOnServer?: true;
  /**
   * The bound on a statement's text in UTF-8 bytes, the same constant the provider's own dialect declares.
   *
   * Absent means no bound of this kind. A row that declares it is refused past it in the browser, answered 413 by
   * `POST /api/db/query`, and refused by `POST /api/db/multi-query` outright, whose SQL splitter would turn one
   * console text into several requests.
   */
  readonly maxTextBytes?: number;
}
