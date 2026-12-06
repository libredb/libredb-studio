import { declaredLevels } from "@/lib/db/object-kinds";
import {
  dialectGeneratorRefusal,
  dialectGeneratorsOf,
  GeneratorRefusedError,
  languageGeneratorRefusal,
  languageGenerators,
  languageWriters,
  refuseSqlForms,
  sqlGeneratorRefusal,
} from "@/lib/db/query-generators";
import { commentName, objectSegment } from "@/lib/db/query-generators/shared";
import type { GeneratorEngine, GeneratorScope } from "@/lib/db/query-generators/types";
import { offersCountQuery, type PreviewTimeWindow, type ProviderCapabilities } from "@/lib/db/types";
import type { ColumnSchema } from "@/lib/types";

export { escapeGlob, objectSegment } from "@/lib/db/query-generators/shared";
export type { DialectGenerators, GeneratorEngine, GeneratorScope } from "@/lib/db/query-generators/types";

/**
 * The query generators, the engine-agnostic dispatcher: what a tree click runs, what Generate Query and Generate Count
 * Query write, and how a name or an address is quoted. Every text one engine writes in the browser is its dialect row's
 * request templates, a language row of the registry in `src/lib/db/query-generators/index.ts`, or Studio's shared SQL
 * forms, read here from the engine's catalog entry for its query dialect (`dialectGeneratorsOf`) and for the SQL
 * generator forms it refuses (`refuseSqlForms`), and by the declaration's query language otherwise, never by a type and
 * never by a dialect the capabilities name.
 * The seven that can write an SQL form (`quoteIdentifier`, `quoteTypedName`, `quoteObjectPath`,
 * `containerSpellingOf`, `generateTableQuery`, `generateSelectQuery`, `generateCountQuery`) take the engine
 * (`GeneratorEngine`: the browser's served engine, or the server's engine record) and check its SQL generator forms only
 * in their SQL arm, after every dialect, language and declared quoting rule, so a dialect or language engine's forms are
 * never checked; `undefined` is no connection, and nothing is checked for it. Where the engine's entry states SQL
 * generator forms, which name a function Studio does not run and which only a provider package's can, the SQL arm
 * raises `GeneratorRefusedError` with Studio's sentence, and `generatorRefusalFor` answers that sentence beforehand for
 * a surface that offers the statements.
 * A declaration that states a query language other than SQL, read where no dialect and no language row answers, is
 * refused the same way by `languageGeneratorRefusal`'s sentence before the SQL arm, so no SQL is written for a language
 * that is not SQL; a capability set that states no query language is written as SQL.
 * The three that write a dialect's text (`generateTableQuery`, `generateSelectQuery`, `generateCountQuery`) take the
 * dialect from the engine's entry too, and with `undefined` no dialect row is read.
 * An engine whose dialect row names request functions is written by its provider package on Studio's server
 * (src/lib/provider-host/dialect-requests.ts), its row actions and, where its row offers one, its count among them,
 * never here, and so are the tree click and Generate Query of an engine whose SQL statement facts name request
 * functions: a caller asks `requestWrittenOnServer` or `requestFunctionNamed` first, and these
 * raise a plain `Error` for such an engine, a caller's defect, from `dialectGeneratorsOf` or `refuseServerWrittenSql`.
 * `requestAddress` reads only a language row, so it takes no engine.
 * The declared `defaultPort` is never read. Nothing here names an engine;
 * `tests/unit/lib/query-generators-isolation.test.ts` holds that.
 */

/** Backtick-quote an identifier, doubling any backtick it contains. */
function backtickQuote(name: string): string {
  return `\`${name.replaceAll("`", "``")}\``;
}

/**
 * Quote only when the name would not round-trip bare, in the two styles a provider
 * may DECLARE (`ProviderCapabilities.identifierQuoting`), or always, in the other two.
 *
 * One object rather than two functions, and looked up rather than branched on: bun's
 * lcov attributes a freshly added function's declaration line to nothing, so two new
 * `function` declarations here read as uncovered while their bodies run - the phantom
 * this repo's coverage notes describe. A table has one executable line per entry and
 * no declaration line to lose.
 */
const DECLARED_QUOTING: Record<
  NonNullable<ProviderCapabilities["identifierQuoting"]>,
  (name: string, always: boolean) => string
> = {
  backtick: (name, always) => (!always && /^[A-Za-z_][\w$]*$/.test(name) ? name : backtickQuote(name)),
  double: (name, always) => (!always && /^[a-z_][a-z0-9_$]*$/.test(name) ? name : `"${name.replaceAll('"', '""')}"`),
  "double-always": (name) => `"${name.replaceAll('"', '""')}"`,
  "backtick-always": (name) => backtickQuote(name),
};

/** The check of an engine's SQL generator forms, called only in an SQL arm. */
type SqlFormsCheck = () => void;

/**
 * The check of `engine`'s SQL generator forms (`refuseSqlForms`), or of none for no connection. A generator hands the
 * check down and calls it only where an SQL form is about to be written, so an engine whose rule answers first is never
 * checked, and an engine whose forms Studio does not run is refused only there.
 */
function sqlFormsCheck(engine: GeneratorEngine | undefined): SqlFormsCheck {
  return () => {
    if (engine !== undefined) refuseSqlForms(engine);
  };
}

/**
 * Why Studio offers no generated statement for `engine`'s objects, or null where it writes them: null with no engine or
 * no capabilities (no connection, or a declaration not yet answered, where no generator reads a row); where the engine's
 * entry states a dialect, `dialectGeneratorRefusal`'s answer for it; null for a language whose row of Studio's writes
 * text (`languageWriters`), whose generators never read an SQL form; `languageGeneratorRefusal`'s sentence for a stated
 * language other than SQL whose text no row of Studio's writes, never the SQL forms; otherwise `sqlGeneratorRefusal`'s answer for the engine's entry. Pure:
 * the row menus draw Generate Query and Generate Count Query disabled with the sentence, and a generator call it
 * answers a sentence for raises `GeneratorRefusedError`.
 */
export function generatorRefusalFor(
  engine: GeneratorEngine | null,
  capabilities: ProviderCapabilities | undefined,
): string | null {
  if (engine === null || capabilities === undefined) return null;
  if (engine.client.editor.dialect !== null) return dialectGeneratorRefusal(engine);
  if (languageWriters(capabilities) !== undefined) return null;
  return languageGeneratorRefusal(capabilities) ?? sqlGeneratorRefusal(engine);
}

/**
 * Raises a plain `Error`, a caller's defect, where `engine`'s SQL statement facts name its package's request functions:
 * its tree click and Generate Query are written on Studio's server (src/lib/provider-host/dialect-requests.ts), so a
 * caller asks `requestWrittenOnServer` first and never reaches an SQL form for them. Called before any form is written.
 */
function refuseServerWrittenSql(engine: GeneratorEngine | undefined): void {
  if (engine === undefined || engine.client.sqlRequestFunctions === null) return;
  throw new Error(
    `The SQL engine ${engine.id} has this request written by its provider package on Studio's server: ask requestWrittenOnServer first.`,
  );
}

/**
 * Raises `GeneratorRefusedError` with `languageGeneratorRefusal`'s sentence where it answers one, so a language other
 * than SQL that no dialect or row of Studio's writes never reaches the SQL arm: called after both, before any SQL form.
 */
function refuseUnwrittenLanguage(capabilities: ProviderCapabilities): void {
  const refusal = languageGeneratorRefusal(capabilities);
  if (refusal !== null) throw new GeneratorRefusedError(refusal);
}

/**
 * Quote a SQL identifier (table/column) for the target dialect, but ONLY when
 * needed. Plain identifiers that round-trip unquoted are left as-is so generated
 * SQL stays readable and existing behavior is preserved; mixed-case / special /
 * fold-sensitive names get the dialect's quoting.
 *
 * The rule is read in order: a language that spells names its own way quotes with its row in `LANGUAGE_GENERATORS`;
 * a declared `identifierQuoting` comes next; then an engine whose catalog entry states SQL generator forms is refused
 * (`refuseSqlForms`); and every other engine, or no engine at all, gets the default below, where an unquoted name folds
 * to lowercase, so a name is quoted unless it is plain lower case.
 *
 * An engine that never folds case and quotes with the double quote needs no row of its own: the default is already
 * exactly right for it, as both `SELECT "id" FROM "probe"` and the bare form parse (issue #264).
 *
 * `always` quotes a name that would round-trip bare as well. The bare test is about case and
 * characters only, so a lowercase reserved word passes it: `when`, `order`, `user` and `group`
 * come back bare and the engine reads them as keywords (#1396). Quoting such a name never
 * changes which object it means, because a name passes the bare test only in the case the
 * engine folds a bare name to. A statement that names columns it is about to create, as an
 * import into a new table does, asks for this.
 */

export function quoteIdentifier(
  name: string,
  engine: GeneratorEngine | undefined,
  capabilities: ProviderCapabilities,
  { always = false }: { always?: boolean } = {},
): string {
  return quoteName(name, sqlFormsCheck(engine), capabilities, always);
}

/** `quoteIdentifier` with the check of the engine's forms, called only where no rule ahead of them answers. */
function quoteName(
  name: string,
  checkForms: SqlFormsCheck,
  capabilities: ProviderCapabilities,
  always: boolean,
): string {
  // A language that spells names its own way quotes them with its own rule, the JSON language's engines included:
  // they don't use SQL identifier quoting (#1088, #1089).
  const language = languageGenerators(capabilities);
  if (language?.quote !== undefined) return language.quote(name);

  // An explicit declaration wins over the engine's row: two search engines share one provider and disagree about the
  // quote character, and where a double-quoted identifier is a STRING LITERAL the generated query answers 200 with
  // zero rows instead of failing, so the default would produce silently wrong results there, not an error.
  // See `ProviderCapabilities.identifierQuoting`.
  const declared = capabilities.identifierQuoting;
  if (declared !== undefined) return DECLARED_QUOTING[declared](name, always);

  checkForms();
  // The default: an unquoted name folds to lowercase.
  return !always && /^[a-z_][a-z0-9_$]*$/.test(name) ? name : `"${name.replaceAll('"', '""')}"`;
}

/** A regular identifier in the subset every SQL dialect reads bare: ASCII letters, digits and `_`, no leading digit. */
const PORTABLE_BARE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Write a name the USER TYPED, as opposed to a catalog name read back from the engine, the way
 * the SQL editor would read the same text (#1435).
 *
 * A name in the portable bare subset is written bare, so the engine folds it exactly as it
 * folds that text typed in the editor: on Oracle `orders` becomes `ORDERS`, and a later
 * `SELECT * FROM orders` finds it. `quoteIdentifier` would quote it there, because it keeps a
 * catalog name exact, and the result would be a lowercase table that query cannot see. Any
 * other name, `Ürün Tablo` or `a-b`, has no bare spelling at all, so it is quoted in the
 * connection's own dialect and kept exactly as typed.
 *
 * A reserved word passes the bare test and reaches the engine bare, where it is refused with
 * the engine's own error, as it would be from the editor. There is no per-engine reserved-word
 * list to consult: the one reserved-word list Studio held was PostgreSQL's completion quoting, which left core with
 * that engine's move into its provider package (src/lib/db/providers/sql/postgres-sql-grammar.ts at 704cd08d5); the
 * completion quoting a package states as data (`sqlText.completion`) is read by the editor's completions alone.
 */
export function quoteTypedName(
  name: string,
  engine: GeneratorEngine | undefined,
  capabilities: ProviderCapabilities,
): string {
  return PORTABLE_BARE_NAME.test(name) ? name : quoteName(name, sqlFormsCheck(engine), capabilities, true);
}

/** The quote character of each declared quoting, which an engine-spelled segment is read with. */
const DECLARED_QUOTE_CHARACTER: Record<NonNullable<ProviderCapabilities["identifierQuoting"]>, '"' | "`"> = {
  double: '"',
  "double-always": '"',
  backtick: "`",
  "backtick-always": "`",
};

const BARE_SPELLED_PART = /^[A-Za-z_][A-Za-z0-9_]*/;

/**
 * The parts of an engine-spelled name: bare parts and parts quoted with `quote` (that character doubled inside), joined
 * by dots; `undefined` when the text does not read completely as such a spelling, so the caller quotes it as one name.
 */
function readSpelledParts(text: string, quote: string): string[] | undefined {
  const parts: string[] = [];
  let i = 0;
  for (;;) {
    if (text[i] === quote) {
      let part = "";
      let j = i + 1;
      while (j < text.length && !(text[j] === quote && text[j + 1] !== quote)) {
        part += text[j];
        j += text[j] === quote ? 2 : 1;
      }
      if (j >= text.length || part === "") return undefined;
      parts.push(part);
      i = j + 1;
    } else {
      const bare = BARE_SPELLED_PART.exec(text.slice(i));
      if (bare === null) return undefined;
      parts.push(bare[0]);
      i += bare[0].length;
    }
    if (i === text.length) return parts;
    if (text[i] !== ".") return undefined;
    i++;
  }
}

/** The index of the segment `containerNameSpelling: "engine"` covers: the schema level's, when a segment follows it. */
function spelledSegmentIndex(path: readonly string[], capabilities: ProviderCapabilities): number {
  if (capabilities.containerNameSpelling !== "engine") return -1;
  const index = declaredLevels(capabilities).findIndex((level) => level.id === "schema");
  return index !== -1 && index < path.length - 1 ? index : -1;
}

/** The character an engine-spelled segment is read with: the declared quoting's, which the declaration needs beside it. */
function spelledQuote(capabilities: ProviderCapabilities): '"' | "`" {
  const declared = capabilities.identifierQuoting;
  if (declared === undefined) {
    throw new RangeError('containerNameSpelling "engine" needs a declared identifierQuoting to read the spelling with');
  }
  return DECLARED_QUOTE_CHARACTER[declared];
}

/** Quote an engine-spelled segment part by part, or as one name where it does not read as a spelling. */
function quoteSpelledSegment(
  segment: string,
  checkForms: SqlFormsCheck,
  capabilities: ProviderCapabilities,
  always: boolean,
): string {
  const parts = readSpelledParts(segment, spelledQuote(capabilities));
  if (parts === undefined) return quoteName(segment, checkForms, capabilities, always);
  return parts.map((part) => quoteName(part, checkForms, capabilities, always)).join(".");
}

/**
 * Quote an object ADDRESS: one segment per container level, then the object's own
 * segment, each quoted independently and joined with `.`.
 *
 * Segments in and never a string to split, which is the whole of the rule. A name is
 * what LABELS an object and a path is what ADDRESSES it (#789), and the string form
 * below could only guess where one segment ends: a ClickHouse table really named
 * `.inner_id.fake` in `demo` generated `SELECT * FROM "".inner_id.fake`, which the
 * server answers with a syntax error at position 15, because the dots in its NAME were
 * read as qualifiers. Reproduced in the browser on ClickHouse 25.8 before this changed.
 *
 * Quoting stays per segment and stays conditional, so `["employees", "department"]` is
 * still `employees.department` and `["public", "Order"]` is still `public."Order"`.
 *
 * Where the engine declares `containerNameSpelling: "engine"`, the schema-level segment is
 * its own spelling of a multi-part name and is quoted part by part; a segment that does not
 * read as such a spelling is quoted as one name. That reading applies only when a segment
 * follows the schema level, so the last segment is always the object's own name, and a
 * container path passed here alone keeps its schema segment as one name: Spark's
 * `["lake", "a.b"]` is `` `lake`.`a.b` ``, and a name appended to that text does not address
 * the namespace `a`.`b`.
 *
 * Full qualification is emitted unconditionally, including inside the session default
 * container. `demo.orders`, `[libredb_objects].[app].[customers]` and `APP.APP_CUSTOMERS`
 * are all valid wherever the bare name is, so nothing here has to know which container a
 * connection defaults to - and no capability declares that, which is why the flat spelling
 * could not be qualified at the call site.
 *
 * `options.always` is `quoteIdentifier`'s, applied to every segment.
 */

export function quoteObjectPath(
  path: readonly string[],
  engine: GeneratorEngine | undefined,
  capabilities: ProviderCapabilities,
  { always = false }: { always?: boolean } = {},
): string {
  return quotePath(path, sqlFormsCheck(engine), capabilities, always);
}

/** `quoteObjectPath` with the check of the engine's forms. */
function quotePath(
  path: readonly string[],
  checkForms: SqlFormsCheck,
  capabilities: ProviderCapabilities,
  always: boolean,
): string {
  // A language that addresses an object its own way writes the address with its own rule.
  const language = languageGenerators(capabilities);
  if (language?.quotePath !== undefined) return language.quotePath(path);
  const spelled = spelledSegmentIndex(path, capabilities);
  return path
    .map((segment, index) =>
      index === spelled
        ? quoteSpelledSegment(segment, checkForms, capabilities, always)
        : quoteName(segment, checkForms, capabilities, always),
    )
    .join(".");
}

/**
 * How editor completion writes and reads a qualified name on an engine that declares
 * `containerNameSpelling: "engine"`: there not every dot separates two segments, because the
 * spelled segment holds one name or several. Spark's namespace `a.b` is the names `a` and `b`,
 * and its namespace `` `x.y` `` the one name `x.y`.
 */
export interface ContainerSpelling {
  /** The character a part is quoted with, doubled inside: the declared quoting's. */
  quote: '"' | "`";
  /** An object's address as the engine writes it: `quoteObjectPath`. */
  quotePath: (path: readonly string[]) => string;
  /** The names each segment of an object's address holds: one, or the parts `quoteObjectPath` quotes it by. */
  pathNames: (path: readonly string[]) => string[][];
}

/** The engine's `ContainerSpelling`, or `undefined` where it does not declare `containerNameSpelling`. */
export function containerSpellingOf(
  engine: GeneratorEngine | undefined,
  capabilities: ProviderCapabilities,
): ContainerSpelling | undefined {
  if (capabilities.containerNameSpelling !== "engine") return undefined;
  const quote = spelledQuote(capabilities);
  const checkForms = sqlFormsCheck(engine);
  return {
    quote,
    quotePath: (path) => quotePath(path, checkForms, capabilities, false),
    pathNames: (path) => {
      const spelled = spelledSegmentIndex(path, capabilities);
      return path.map((segment, index) =>
        index === spelled ? (readSpelledParts(segment, quote) ?? [segment]) : [segment],
      );
    },
  };
}

/**
 * The terminator a generated statement ends with: `;` everywhere, and nothing on a
 * product whose grammar has none.
 *
 * Only the two shapes a user reaches by CLICKING are bounded here - the schema tree's
 * "Select Top N" and "Generate Query" - because those are the statements this file
 * writes on the user's behalf.
 *
 * The shared SQL forms below ask this.
 *
 * Oracle is the measurement that moved: `SELECT * FROM app_customers FETCH FIRST 50
 * ROWS ONLY;` answers ORA-00933, so clicking a table on Oracle had never once worked.
 * See `ProviderCapabilities.statementTerminator` for both measurements.
 */
function terminator(capabilities: ProviderCapabilities): string {
  return capabilities.statementTerminator === "none" ? "" : ";";
}

/**
 * The statement behind "Select Top 50", the one a CLICK on a tree row runs (#789).
 *
 * It takes the object's PATH, because that is what addresses an object; `name` is what
 * labels it (standing ruling 2). Every row that addresses by qualification reads the whole
 * path, and each that addresses a single key, collection, topic or metric reads the object's
 * own segment.
 *
 * NO SQL RETURN HERE CARRIES A ROW BOUND (#816). It used to: `LIMIT 50`, `FETCH FIRST 50
 * ROWS ONLY`, `SELECT TOP 50`. Nothing downstream could then tell that preview cap from a
 * bound the user typed, because both are text in the same string — and the limiter
 * returns a self-bounded statement UNTOUCHED, discarding the offset with it, so the page
 * after the first was the first again. The cap travels as the `limit` EXECUTION OPTION
 * instead (`PREVIEW_PAGE_SIZE` in `use-tab-manager.ts`), which leaves a user-written
 * `LIMIT n` with exactly one meaning: a hard bound we do not page past.
 *
 * A dialect's or a language's row decides its own bound, and that is not an exception to the
 * rule: where an engine cannot be asked for page two at all (`supportsResultPagination: false`),
 * the bound its row writes is the only one there is, and where its language has no bound to
 * write, its row writes none. Each row's docblock says which, and why.
 *
 * `scope` is handed to the dialect rows only; each reads what of it the row needs.
 */

export function generateTableQuery(
  path: readonly string[],
  engine: GeneratorEngine | undefined,
  capabilities: ProviderCapabilities,
  columns?: readonly ColumnSchema[],
  scope?: GeneratorScope,
): string {
  // Refuses an empty address before any row spells it.
  objectSegment(path);
  refuseServerWrittenSql(engine);
  // The engine's query dialect, from its catalog entry, BEFORE its language's row below.
  const dialect = engine === undefined ? undefined : dialectGeneratorsOf(engine);
  if (dialect !== undefined) return dialect.table(path, columns, scope);
  // A language an engine writes its own text in, from its `LANGUAGE_GENERATORS` record.
  const language = languageWriters(capabilities);
  if (language !== undefined) return language.table(path, columns, capabilities);
  refuseUnwrittenLanguage(capabilities);
  const checkForms = sqlFormsCheck(engine);
  const table = quotePath(path, checkForms, capabilities, false);
  // An engine whose entry states SQL generator forms is refused here, before any shared form is written.
  checkForms();
  // An engine whose driver misreads some column types declares how its preview reads each one
  // (#786), so the preview names its columns rather than asking for `*`.
  const projection = capabilities.previewProjection;
  if (projection !== undefined) {
    return projectedPreview(table, projection, columns ?? [], checkForms, capabilities);
  }
  // An engine whose preview reads a recent window, newest first (InfluxDB spec 6.6, I20).
  const window = capabilities.previewTimeWindow;
  if (window !== undefined) return windowedPreview(table, window, checkForms, capabilities);
  // Every other SQL dialect. Some once had branches of their own only to spell their row bound, and with no bound to
  // spell, one statement serves all of them. Issue #264's rule, that a bound must sit after any `FORMAT` or
  // `SETTINGS` clause, is moot for the same reason: there is no generated bound to misplace.
  return `SELECT * FROM ${table}${terminator(capabilities)}`;
}

/**
 * The preview of an engine that declares `previewTimeWindow` (InfluxDB spec 6.6, I20): the newest rows of the
 * window under the declaration's note, with no `LIMIT` in the text, so the limiter appends the preview cap after
 * `ORDER BY ... DESC` and Load More pages (finding F5).
 */
function windowedPreview(
  table: string,
  window: PreviewTimeWindow,
  checkForms: SqlFormsCheck,
  capabilities: ProviderCapabilities,
): string {
  const column = quoteName(window.column, checkForms, capabilities, false);
  return `-- ${window.note}\nSELECT * FROM ${table} WHERE ${column} >= ${window.since} ORDER BY ${column} DESC${terminator(capabilities)}`;
}

/**
 * The declaration's example lines as comments, `{table}` and `{column}` filled: the first `float` or `integer`
 * column, else `"value"`, each quoted. Filled through a function, so a `$&` in a name is the name; a line break in a
 * name becomes a space, so no name can end a comment line and turn its rest into a statement.
 */
function windowExamples(
  table: string,
  window: PreviewTimeWindow,
  columns: readonly ColumnSchema[],
  checkForms: SqlFormsCheck,
  capabilities: ProviderCapabilities,
): string[] {
  const numeric = columns.find((c) => c.type === "float" || c.type === "integer");
  const column = quoteName(numeric?.name ?? "value", checkForms, capabilities, false);
  return window.examples.map(
    (example) =>
      `-- ${example
        .replaceAll("{table}", () => table)
        .replaceAll("{column}", () => column)
        .replace(/[\r\n]/g, " ")}`,
  );
}

/**
 * A preview that names its columns and reads each through the declared projection (#786).
 *
 * The first rule whose `type` matches a column's declared type decides how it is read: through
 * its expression, aliased back to the column's own name so the grid's header does not change, or
 * not at all, in which case the column is named in a comment above the statement. Names in the
 * comment are JSON-quoted, as `commentName` quotes them, so no name can end the comment.
 *
 * With no column list loaded, the preview reads `*` under the declaration's own note: there is
 * no list to project, and saying so beats a statement that pretends to have one. With a list
 * whose every column is left out, the comment naming them is the whole preview: `*` would read
 * exactly the columns the declaration says cannot be read.
 */
function projectedPreview(
  table: string,
  projection: NonNullable<ProviderCapabilities["previewProjection"]>,
  columns: readonly ColumnSchema[],
  checkForms: SqlFormsCheck,
  capabilities: ProviderCapabilities,
): string {
  const rules = projection.rules.map((rule) => ({ pattern: new RegExp(rule.type), expression: rule.expression }));
  const read: string[] = [];
  const omitted: string[] = [];
  for (const column of columns) {
    const rule = rules.find((candidate) => candidate.pattern.test(column.type));
    const quoted = quoteName(column.name, checkForms, capabilities, false);
    if (rule === undefined) {
      read.push(quoted);
    } else if (rule.expression === null) {
      omitted.push(`${commentName(column.name)} ${column.type.replace(/[\r\n]/g, " ")}`);
    } else {
      read.push(`${rule.expression.replaceAll("{column}", quoted)} AS ${quoted}`);
    }
  }
  if (columns.length === 0) {
    return `-- ${projection.unprojectedNote}\nSELECT * FROM ${table}${terminator(capabilities)}`;
  }
  const comment = `-- Not read by this preview: ${omitted.join(", ")}. ${projection.omittedNote}`;
  if (read.length === 0) return comment;
  const statement = `SELECT ${read.join(", ")} FROM ${table}${terminator(capabilities)}`;
  if (omitted.length === 0) return statement;
  return `${comment}\n${statement}`;
}

/**
 * The statement behind "Generate Query", which is written into a tab and NOT run.
 *
 * Takes the object's PATH for the same reason `generateTableQuery` does, and the two stay
 * in step: a user who clicks a row and a user who asks for the statement must be handed
 * the same address.
 *
 * IT KEEPS ITS `LIMIT 100`, and #816 left it there deliberately. The bound left
 * `generateTableQuery` because that statement is RUN on the user's behalf, so its cap was
 * the product's own and had to be distinguishable from one the user typed. This one is
 * written into the editor and run only if the user presses Run, at which point it is a
 * statement they chose to execute and its bound is theirs: a hard bound, honoured, and not
 * paged past. Removing it would instead hand them an unbounded scan they never asked for.
 * An engine whose SQL statement facts state a row bound of `top` (`ProviderCapabilities.selectRowBound`) is bounded
 * at the head instead, as `SELECT TOP 100`, with no `LIMIT`; one whose facts state `fetch-first` is bounded after the
 * WHERE in the standard's words, as `FETCH FIRST 100 ROWS ONLY`, with no `LIMIT`.
 *
 * A dialect's or a language's row writes its own text and decides its own bound, for the same
 * reasons and in the same row as its tree click; `scope` is handed to the dialect rows only.
 */

export function generateSelectQuery(
  path: readonly string[],
  columns: readonly ColumnSchema[],
  engine: GeneratorEngine | undefined,
  capabilities: ProviderCapabilities,
  scope?: GeneratorScope,
): string {
  // Refuses an empty address before any row spells it.
  objectSegment(path);
  refuseServerWrittenSql(engine);
  // The engine's query dialect, from its catalog entry, BEFORE its language's row below.
  const dialect = engine === undefined ? undefined : dialectGeneratorsOf(engine);
  if (dialect !== undefined) return dialect.select(path, columns, scope);
  // A language an engine writes its own text in, from its `LANGUAGE_GENERATORS` record.
  const language = languageWriters(capabilities);
  if (language !== undefined) return language.select(path, columns, capabilities);
  refuseUnwrittenLanguage(capabilities);
  const checkForms = sqlFormsCheck(engine);
  const table = quotePath(path, checkForms, capabilities, false);
  // An engine whose entry states SQL generator forms is refused here, before any shared form is written.
  checkForms();
  // The windowed preview with its example lines below it (InfluxDB spec 6.6, I20).
  const window = capabilities.previewTimeWindow;
  if (window !== undefined) {
    return [
      windowedPreview(table, window, checkForms, capabilities),
      ...windowExamples(table, window, columns, checkForms, capabilities),
    ].join("\n");
  }
  // Columns the engine refuses to project in a SELECT list (e.g. search mapped types like `flattened`, #1459)
  // are omitted so the starter query runs; an index holding only unprojectable columns falls back to `*`.
  const projectable = columns.filter((c) => c.projectable !== false);
  const cols = projectable.map((c) => `  ${quoteName(c.name, checkForms, capabilities, false)}`).join(",\n") || "  *";
  // A grammar with no constant predicate (CQL, #1410) gets no WHERE clause rather than one it refuses.
  const where = capabilities.supportsConstantPredicate === false ? "" : "\nWHERE 1=1";
  // A grammar with no LIMIT clause bounds the rows at the head, as its SQL statement facts state.
  if (capabilities.selectRowBound === "top") {
    return `SELECT TOP 100\n${cols}\nFROM ${table}${where}${terminator(capabilities)}`;
  }
  // A grammar with neither LIMIT nor TOP bounds the rows after the WHERE in the standard's words.
  if (capabilities.selectRowBound === "fetch-first") {
    return `SELECT\n${cols}\nFROM ${table}${where}\nFETCH FIRST 100 ROWS ONLY${terminator(capabilities)}`;
  }
  return `SELECT\n${cols}\nFROM ${table}${where}\nLIMIT 100${terminator(capabilities)}`;
}

/**
 * Prepare an editable count statement, without a row limit or any execution (#702). Whether a count is offered is the
 * engine's dialect row as its catalog entry states it (`offersCountQuery`); with no engine (no connection) the
 * language alone decides. The count of the dialect the engine's entry states (`dialectGeneratorsOf`) comes before its
 * language's, as the other two generators' do, and a language other than SQL that writes no count is refused with
 * `languageGeneratorRefusal`'s sentence where it answers one, never written as SQL.
 */
export function generateCountQuery(
  path: readonly string[],
  engine: GeneratorEngine | undefined,
  capabilities: ProviderCapabilities,
): string | null {
  if (!offersCountQuery(capabilities, engine === undefined ? null : engine.client.editor.dialect)) return null;
  // Refuses an empty address before any dialect or language spells it.
  objectSegment(path);
  const dialect = engine === undefined ? undefined : dialectGeneratorsOf(engine);
  if (dialect !== undefined) {
    const count = dialect.count;
    if (count === undefined) {
      throw new Error(
        `the ${engine?.client.editor.queryDialect} dialect offers Generate Count Query and writes no count statement`,
      );
    }
    return count(path);
  }
  // A language that writes its own count, from its `LANGUAGE_GENERATORS` record.
  const languageCount = languageWriters(capabilities)?.count;
  if (languageCount !== undefined) return languageCount(path, capabilities);
  refuseUnwrittenLanguage(capabilities);
  // An engine whose entry states SQL generator forms is refused here; an SQL engine whose count is not `COUNT(*)` states
  // it in its statement facts.
  const checkForms = sqlFormsCheck(engine);
  checkForms();
  const countExpression = capabilities.countExpression ?? "COUNT(*)";
  return `SELECT ${countExpression} AS row_count\nFROM ${quotePath(path, checkForms, capabilities, false)}${terminator(capabilities)}`;
}

/**
 * The address a request carries for the object at `path`, from the row of the language the declaration names: what a
 * request written outside the generators, such as Generate Test Data's document insert, puts beside its operation.
 * Raises for a language whose requests carry no address of their own, rather than writing a request to nowhere.
 */
export function requestAddress(
  path: readonly string[],
  capabilities: ProviderCapabilities,
): Readonly<Record<string, unknown>> {
  const address = languageGenerators(capabilities)?.address;
  if (address === undefined) {
    throw new Error(`the ${capabilities.queryLanguage} language writes no request address`);
  }
  return address(path, capabilities);
}

export function shouldRefreshSchema(query: string, schemaRefreshPattern: string): boolean {
  return new RegExp(schemaRefreshPattern, "i").test(query);
}
