import type { ClientEngine } from "@/lib/catalog/client-catalog";
import { rowRefusal, rowTextByteLimit, rowTypedAsk } from "@/lib/db/statement-language-row";
import type { ProviderCapabilities, TypedConfirmationAsk } from "@/lib/db/types";
import type { EditorLanguage } from "@/lib/editor/tab-language";
import { readingOfEngine, type StatementReading, statementAsks, unreadableRun } from "@/lib/sql/dangerous-query";
import type { SqlGrammar } from "@libredb/provider-sdk/sql";
import { type RunTargetRange, runnableTarget } from "@/lib/sql/run-target";
import { isMultiStatement } from "@/lib/sql/statement-splitter";
import type { ConnectionEnvironment } from "@/lib/types";

/**
 * What Run does with the editor's text, decided as the web editor decides it, in parts that hold no component, no React
 * and no Monaco, so that a caller outside the browser reads the same answers.
 *
 * The web editor calls the parts one by one, over the connection's engine as the browser's catalog serves it:
 * `QueryEditor.tsx` picks the target,
 * `use-query-execution.ts` asks the refusal, the confirmation gate, `runsAsScript` and `typedConfirmationFor`, and
 * `QuerySafetyDialog` reads `hasUnreadableRun`. `analyzeStatement` composes the same parts, in the same order,
 * into one answer, over the reading of the connection's engine it is handed (`StatementReading`), which
 * `POST /api/db/statement/analyze` takes from the engine's record and never from the type, with the editor language
 * the route reads from the engine's record and the served catalog.
 */

/** A `[start, end)` pair of UTF-16 code unit offsets into the analysed text. */
export interface OffsetRange {
  start: number;
  end: number;
}

/** The route a run outside a transaction, without bound params and not an explain, takes: `/api/db/<route>`. */
export type StatementRoute = "query" | "multi-query";

/** What the person types before a confirmed statement runs, compared exactly, case and whitespace included. */
export type TypedConfirmation =
  { type: "text"; expected: string } | { type: "connection-name"; expected: string; targets: string[] };

/**
 * What Run does with the text. Every key a variant lists is present, and no other key is.
 *
 * - `nothing`: the target holds no code, so nothing is sent.
 * - `refuse`: the connection type refuses the statement, so nothing is sent and `refusal` is shown as it is. It may
 *   quote a word of the text.
 * - `run`: `statement` is sent without asking.
 * - `confirm`: `statement` is sent once the person confirms, and has typed the expected value where
 *   `typedConfirmation` is not null. `unreadable` says that part of the statement could not be read, which is a reason
 *   the gate asks. It is false wherever the gate does not read the text as SQL (`readsSqlText`), whatever the editor
 *   language: the embedded store's text is read as SQL, so its unclosed literal is unreadable.
 *
 * `statement` is the exact text to send. It is not always the text `range` covers: a one-statement selection on an
 * engine whose `statementTerminator` is `none` is sent without its `;` and the blanks around it.
 */
export type StatementAnalysis =
  | { decision: "nothing" }
  | { decision: "refuse"; statement: string; range: OffsetRange; refusal: string }
  | { decision: "run"; statement: string; range: OffsetRange; route: StatementRoute }
  | {
      decision: "confirm";
      statement: string;
      range: OffsetRange;
      route: StatementRoute;
      unreadable: boolean;
      typedConfirmation: TypedConfirmation | null;
    };

export interface StatementAnalysisInput {
  /** The editor's whole text, as written. */
  text: string;
  /** The selection; `start === end` is no selection. */
  selection: RunTargetRange;
  cursor: number;
  /**
   * The reading of the connection's engine: its statement language row, its grammar, which must not be null, the
   * grants the gate reads and its explain reading. A server caller takes it from the engine's record
   * (`readingOfRecord`), the browser from the engine's catalog entry (`readingOfEngine`).
   */
  reading: StatementReading;
  /** The connection's provider's capabilities: its terminator and its query language. */
  capabilities: ProviderCapabilities;
  /**
   * The connection's editor language, which the run target reads: the analysis route and the VS Code extension's child
   * read it from the engine's record and the served catalog (`servedEditorLanguageOf` in
   * src/lib/catalog/served-editor-language.ts), the web editor's tab from its tab type in the browser's catalog
   * (`editorLanguageOfTabType` in src/lib/catalog/editor-facts.ts), one reader over the same records.
   */
  editorLanguage: EditorLanguage;
  /** The connection's name, which a typed confirmation of the connection asks for. */
  connectionName: string | undefined;
  /**
   * The connection's environment. On `production` every statement the gate asks about is confirmed by typing the
   * connection's name (`escalatedAsk`); absent reads as any other environment.
   */
  connectionEnvironment?: ConnectionEnvironment;
}

/**
 * The refusal of a statement that is confirmed by typing the connection's name, on a connection with no name: an
 * empty expected value would let an empty field confirm it.
 */
export const TYPED_NAME_MISSING_REFUSAL =
  "This statement is confirmed by typing the connection's name, and this connection has no name, so it cannot run.";

/**
 * Whether Run sends this statement to `POST /api/db/multi-query`, the route that cuts a script into its statements and
 * runs them one by one, rather than to `POST /api/db/query`.
 *
 * Only the statement's own question: a run inside a transaction, with bound params or of an explain never takes the
 * script route, and those conditions stay with the caller, which knows them.
 *
 * Only SQL text is a script. The splitter is a SQL splitter: it cuts on `;` outside quotes. A dialect that is not SQL
 * has no such separator, so every cut it makes there is an invented fragment. Measured on a command language (#427):
 * the generated cheatsheet carried a `;` inside a `#` comment, so the buffer was split, and the first "statement" was
 * comments only - the run failed with "No command to run" and the panel reported a successful empty result. JSON, and
 * a metrics query language since #1085, whose single expression the splitter would cut at a `;` inside a `#` comment
 * exactly as it cut the command language's, are declared not to be SQL by `queryLanguage`. A type whose vocabulary
 * row declares a console text bound is never SQL either, and that declaration is static, so it holds even where
 * `queryLanguage` is a caller's default: the web editor passes `"sql"` while the provider's metadata is still
 * loading, the window in which that default would send one console text to the splitter.
 *
 * Read under the connection's own dialect, the same record the confirmation gate reads the statement with: whether a
 * `;` is code depends on the engine's comment, quoting and bracket rules, and a fragment this disagrees about is a
 * fragment the route RUNS (S1). The same record says where a procedural body holds its `;` and which line is a script
 * separator (#1312), so a procedural unit alone stays on the single-statement route, and one followed by `/` goes to
 * the route that strips the `/`.
 *
 * Read from the reading of the engine's catalog entry (`readingOfEngine`), as the web editor reads it;
 * `analyzeStatement` reads the same rule from the reading it is handed. An engine whose entry serves no grammar, its
 * grammar reviewed by no register row, is never cut into a script in the browser: its whole text goes to
 * `POST /api/db/query`.
 *
 * @throws {Error} `engineStatementLanguageRow`'s host defect.
 */
export function runsAsScript(
  statement: string,
  engine: ClientEngine,
  queryLanguage: ProviderCapabilities["queryLanguage"],
): boolean {
  const reading = readingOfEngine(engine);
  return scriptRule(statement, rowTextByteLimit(reading.row), reading.grammar, queryLanguage);
}

/**
 * The rule `runsAsScript` states, over an engine's console text bound and grammar however they were read: no bound,
 * SQL text, a grammar to cut it under, and more than one statement under that grammar.
 */
function scriptRule(
  statement: string,
  textBound: number | undefined,
  grammar: SqlGrammar | null,
  queryLanguage: ProviderCapabilities["queryLanguage"],
): boolean {
  return textBound === undefined && queryLanguage === "sql" && grammar !== null && isMultiStatement(statement, grammar);
}

/**
 * The host defect `analyzeStatement` raises for a reading of engine `id` that holds no grammar: the analysis serves an
 * engine whose declaration states SQL text, whose record always holds one. The VS Code backend's query/target refuses
 * such a reading the same way.
 */
export function noGrammarDefect(id: string): string {
  return `The engine ${JSON.stringify(id)}'s reading holds no SQL grammar, so its statement cannot be analysed: a host defect, since only an engine whose declaration states SQL text is analysed.`;
}

/**
 * The text a typed confirmation is compared with (#1089, section 5.5): the ask's own text, or the connection's name, or
 * undefined where the ask is the name and there is none to type.
 *
 * An empty name is no name: an exact comparison would let an empty field confirm it. `analyzeStatement` answers
 * undefined with TYPED_NAME_MISSING_REFUSAL.
 */
export function typedConfirmationExpected(
  ask: TypedConfirmationAsk,
  connectionName: string | undefined,
): string | undefined {
  if (ask.type === "text") return ask.text;
  return connectionName === "" ? undefined : connectionName;
}

/**
 * What Run does with this text, its selection and its caret on this connection, decided in the web editor's order:
 *
 * 1. The target, by `runnableTarget` under the connection's editor language, terminator and grammar: a non-blank
 *    selection, then the caret's statement, then the whole text, which the range then covers.
 * 2. A target that holds no code is nothing to run. The web editor sends such a target, after asking first where it is
 *    an unclosed comment, which is the one place the two differ in what reaches the engine (backlog U200).
 * 3. The reading's row refusal, before anything else is asked of the statement.
 * 4. The route, and whether the confirmation gate asks; a statement it does not ask about runs.
 * 5. What the person types, and whether part of the statement could not be read. A name to type on a connection with
 *    no name is refused here; the web editor's safety dialog draws no typed field for it.
 *
 * The gate reads the statement that is sent, not the whole text, as the web gate reads the query it is about to run.
 * Nothing here opens a connection or depends on anything but its input. What the web editor also decides from its own
 * state is the caller's: Proceed, an explain run, a later page and playground mode skip the gate there, and a
 * transaction takes every statement whatever the route says.
 *
 * Throws the run target's `RunTargetRangeError` on offsets it cannot honour.
 *
 * @throws {Error} Naming the engine, a host defect, where the reading holds no grammar, before anything is read.
 */
export function analyzeStatement(input: StatementAnalysisInput): StatementAnalysis {
  const { text, selection, cursor, reading, capabilities, editorLanguage, connectionName, connectionEnvironment } =
    input;
  const { grammar, row } = reading;
  if (grammar === null) throw new Error(noGrammarDefect(reading.engine));
  const target = runnableTarget({
    text,
    selection,
    cursor,
    editorLanguage,
    statementTerminator: capabilities.statementTerminator,
    grammar,
  });
  const { statement } = target;
  if (statement.trim() === "") return { decision: "nothing" };
  const range: OffsetRange = target.range ?? { start: 0, end: text.length };

  const verdict = statementVerdict(statement, reading, connectionName, connectionEnvironment);
  if (verdict.decision === "refuse") return { decision: "refuse", statement, range, refusal: verdict.refusal };

  const route: StatementRoute = scriptRule(statement, rowTextByteLimit(row), grammar, capabilities.queryLanguage)
    ? "multi-query"
    : "query";
  if (verdict.decision === "run") return { decision: "run", statement, range, route };
  return {
    decision: "confirm",
    statement,
    range,
    route,
    unreadable: verdict.unreadable,
    typedConfirmation: verdict.typedConfirmation,
  };
}

/**
 * Whether the confirmation gate asks about this statement before it runs, and what it asks: steps 4 and 5 of
 * `analyzeStatement`, apart from the target, the route and the row refusal.
 *
 * - `run`: the gate does not ask.
 * - `confirm`: the statement runs once it is confirmed, by typing the expected value where `typedConfirmation` is not
 *   null; `unreadable` says part of it could not be read, which is a reason the gate asks.
 * - `refuse`: the statement is confirmed by typing the connection's name, and the connection has none
 *   (`TYPED_NAME_MISSING_REFUSAL`).
 *
 * The connection's environment changes only what is typed, never whether the gate asks: on `production` every
 * statement the gate asks about is confirmed by typing the connection's name (`escalatedAsk`), and a read still
 * runs.
 *
 * One implementation for every reader and every engine: `statementVerdict` composes it after the row refusal, and
 * `analyzeStatement` composes that over the reading it is handed, the reading of the engine's record on
 * `POST /api/db/statement/analyze`, the web editor reads it over the reading of the engine's catalog entry
 * (`readingOfEngine`), and the run routes classify a submitted statement with it over the reading of the engine's
 * record (`src/lib/api/run-confirmation.ts`). It reads the text only through the reading it is handed, never a type:
 * `statementAsks` for whether the gate asks, the reading's row for what is typed (`rowTypedAsk`), and `unreadableRun`,
 * and throws whatever they throw, the host defect `grantsWithoutGrammarDefect` included.
 */
export type ConfirmationVerdict =
  | { decision: "run" }
  | { decision: "confirm"; unreadable: boolean; typedConfirmation: TypedConfirmation | null }
  | { decision: "refuse"; refusal: string };

export function confirmationVerdict(
  statement: string,
  reading: StatementReading,
  connectionName: string | undefined,
  connectionEnvironment?: ConnectionEnvironment,
): ConfirmationVerdict {
  if (!statementAsks(statement, reading)) return { decision: "run" };

  const ask = escalatedAsk(rowTypedAsk(reading.row, statement, reading.connection), connectionEnvironment);
  const typedConfirmation = resolvedTypedConfirmation(ask, connectionName);
  if (typedConfirmation === undefined) return { decision: "refuse", refusal: TYPED_NAME_MISSING_REFUSAL };
  return { decision: "confirm", unreadable: unreadableRun(statement, reading), typedConfirmation };
}

/**
 * The verdict on a statement that is sent, apart from its target and its route: steps 3 to 5 of `analyzeStatement`, in
 * its order. A `ConfirmationVerdict` in form.
 *
 * - `run`: the statement runs unasked.
 * - `confirm`: it runs once the person confirms, by typing `typedConfirmation`'s expected value where it is not null;
 *   `unreadable` says part of it could not be read.
 * - `refuse`: it is not sent. The refusal is the row's, its declared text bound first and then its reader's sentence,
 *   or, for a statement confirmed by typing the connection's name on a connection with none,
 *   `TYPED_NAME_MISSING_REFUSAL`.
 */
export type StatementVerdict = ConfirmationVerdict;

/**
 * The verdict on `statement` over the reading it is handed: the reading's row refusal (`rowRefusal`, the row's text
 * bound before its own sentence, so a reader is never handed a text over the bound), then `confirmationVerdict`.
 *
 * The one place that order is written: `analyzeStatement` composes it between the target and the route. It reads the
 * text only through the reading, never a type, and throws whatever `rowRefusal` and `confirmationVerdict` throw.
 */
export function statementVerdict(
  statement: string,
  reading: StatementReading,
  connectionName: string | undefined,
  connectionEnvironment?: ConnectionEnvironment,
): StatementVerdict {
  const refusal = rowRefusal(reading.row, statement, reading.connection);
  if (refusal !== undefined) return { decision: "refuse", refusal };
  return confirmationVerdict(statement, reading, connectionName, connectionEnvironment);
}

/**
 * What the person types before a statement the gate asks about runs on a connection in this environment (backlog U217,
 * FND-5 slice 6c).
 *
 * On a `production` connection every such statement is confirmed by typing the connection's name: a row's name ask
 * keeps its targets, a row's text ask (the prefix, start key or lease id the statement reaches) becomes the one target
 * of the name ask, and a statement the row asks nothing about asks the name with no target. On any other environment,
 * or none, the row's own ask is answered unchanged, `undefined` where the row asks nothing.
 *
 * It reads no statement: the caller hands it the row's ask, or `undefined` where there is none or the reader threw.
 */
export function escalatedAsk(
  ask: TypedConfirmationAsk | undefined,
  connectionEnvironment: ConnectionEnvironment | undefined,
): TypedConfirmationAsk | undefined {
  if (connectionEnvironment !== "production") return ask;
  if (ask === undefined) return { type: "connection-name", targets: [] };
  if (ask.type === "text") return { type: "connection-name", targets: [ask.text] };
  return ask;
}

/**
 * An ask resolved against the connection's name: null where there is no ask, undefined where the ask is the name and
 * the connection has none (`TYPED_NAME_MISSING_REFUSAL`).
 */
export function resolvedTypedConfirmation(
  ask: TypedConfirmationAsk | undefined,
  connectionName: string | undefined,
): TypedConfirmation | null | undefined {
  if (ask === undefined) return null;
  const expected = typedConfirmationExpected(ask, connectionName);
  if (expected === undefined) return undefined;
  return ask.type === "text"
    ? { type: "text", expected }
    : { type: "connection-name", expected, targets: [...ask.targets] };
}

/**
 * The typed confirmation of a statement the gate asks about on a connection in the browser: the connection's
 * environment's ask (`escalatedAsk` of no row ask, since the browser's row of an engine states none: only a package's
 * own confirmation reader states one, on the server) resolved against its name, as `confirmationVerdict` resolves it.
 * Null where nothing is typed, and undefined where the name is asked and the connection has none, which
 * `confirmationVerdict` refuses.
 *
 * The web editor's local gate reads it for the statement its dialog asks about, so the dialog asks what the server's
 * verdict asks.
 */
export function typedConfirmationFor(
  connectionName: string | undefined,
  connectionEnvironment: ConnectionEnvironment | undefined,
): TypedConfirmation | null | undefined {
  return resolvedTypedConfirmation(escalatedAsk(undefined, connectionEnvironment), connectionName);
}
