import type { DialectRequests } from "@libredb/provider-sdk/manifest";
import { BUNDLED_QUERY_DIALECTS } from "@/lib/db/engine-catalog/query-editor.generated";
import type { SqlGeneratorsEntry } from "@/lib/db/engine-catalog/projection";
import { boundFunction, type FunctionTable, holdsFunction, slotFunctionTable } from "@/lib/db/function-table";
import { JSON_NAMING } from "@/lib/db/query-generators/json-naming";
import { templateGenerators } from "@/lib/db/query-generators/request-template";
import type { BundledQueryDialect } from "@/lib/db/query-dialects";
import type { ProviderCapabilities } from "@/lib/db/types";
import type { DialectGenerators, GeneratorEngine, LanguageGenerators, SqlEngineGenerators } from "./types";

/**
 * The query generators' registry: every text one engine writes for a tree click, Generate Query, Generate Count Query
 * or a row action is a dialect's request templates its row states, a dialect's or a language's row declared beside its
 * provider, or an SQL engine's own forms composed from the forms its catalog entry states, and
 * `src/lib/query-generators.ts` reads it here, by the engine's catalog entry for a dialect (`dialectGeneratorsOf`) and
 * an SQL engine's own forms (`sqlFormsOf`), by the declaration's query language otherwise, never by a type, and names
 * no engine itself. The one exception is a package engine whose dialect row or SQL statement facts name request
 * functions: its tree click and Generate Query, and each other request they name a function for, are written by its
 * package's own functions, called on Studio's server only (src/lib/provider-host/dialect-requests.ts), and `requestWrittenOnServer`
 * and `requestFunctionNamed` tell a caller so before it asks here.
 *
 * Pure and browser-safe, like every row it collects: the tab manager, the row menus and the server routes all read it.
 */

/**
 * The dialects whose committed row states request templates, read from the literal types of the generated query
 * editor record: their generators are written from the row, so Studio holds no generator functions for them.
 */
type TemplateDialect = {
  [D in BundledQueryDialect]: (typeof BUNDLED_QUERY_DIALECTS)[D]["generators"] extends null ? never : D;
}[BundledQueryDialect];

/**
 * Studio's own generator functions for every dialect whose row states no request templates, each declared beside its
 * provider. Typed over exactly those dialects, so a dialect a bundled declaration adds does not compile until its row
 * states templates or this table holds its functions, and a function row for a dialect whose row states templates does
 * not compile either.
 */
const DIALECT_GENERATOR_FUNCTIONS = Object.freeze(
  {} satisfies Record<Exclude<BundledQueryDialect, TemplateDialect>, DialectGenerators>,
);

/**
 * The generators of each dialect `rows` holds, composed from its row and `functions`: the row's request templates,
 * written by `templateGenerators`, where the row states them, and its function row from `functions` where it states
 * none. Every lookup is of an own key, so a name of `Object.prototype` is a dialect only where it is one's own member.
 * The record is frozen.
 *
 * @throws {Error} Naming the dialect, for a row stating templates that `functions` also holds a row for, for a row
 * stating none that `functions` holds no row for, and for a function row no row names: each is a dialect whose
 * generators would be ambiguous or missing, so the registry is refused rather than composed with one of them.
 */
export function composeDialectGenerators<D extends string>(
  rows: Readonly<Record<D, { readonly generators: DialectRequests }>>,
  functions: Readonly<Partial<Record<D, DialectGenerators>>>,
): Readonly<Record<D, DialectGenerators>> {
  for (const dialect of Object.keys(functions)) {
    if (!Object.hasOwn(rows, dialect)) {
      throw new Error(`The query dialect ${JSON.stringify(dialect)} has generator functions and no row.`);
    }
  }
  const composed = (Object.keys(rows) as D[]).map((dialect): [D, DialectGenerators] => {
    const { generators } = rows[dialect];
    const named = Object.hasOwn(functions, dialect) ? (functions[dialect] as DialectGenerators) : undefined;
    if (generators !== null && named !== undefined) {
      throw new Error(
        `The query dialect ${JSON.stringify(dialect)} states request templates in its row and also has generator functions.`,
      );
    }
    if (generators !== null) return [dialect, templateGenerators(generators)];
    if (named === undefined) {
      throw new Error(
        `The query dialect ${JSON.stringify(dialect)} states no request templates in its row and has no generator functions.`,
      );
    }
    return [dialect, named];
  });
  return Object.freeze(Object.fromEntries(composed) as Record<D, DialectGenerators>);
}

/**
 * Every query dialect's generators, read BEFORE the JSON language's row: each dialect declares `queryLanguage: "json"`
 * too, and without its record a tree click auto-executes a MongoDB `find` its provider refuses (#427, #1088, #1089).
 * Composed when this module loads by `composeDialectGenerators` from each dialect's row in the generated query editor
 * module, `BUNDLED_QUERY_DIALECTS`, and Studio's own generator functions: a dialect's generators are its row's request
 * templates where the row states them (docs/providers/CONTRACT.md, clause M-50), and Studio's functions beside its
 * provider otherwise. A `Record` over the dialects the bundled declarations state, `BundledQueryDialect`; a bundled
 * dialect whose row states no templates does not compile until Studio holds its functions, by the `satisfies` on
 * `DIALECT_GENERATOR_FUNCTIONS`. The generators read it only through `dialectGeneratorsOf`, by the dialect name an
 * engine's catalog entry states, for a row stating no templates: Studio's own functions are held here by dialect name.
 */
export const DIALECT_GENERATORS: Readonly<Record<BundledQueryDialect, DialectGenerators>> =
  composeDialectGenerators<BundledQueryDialect>(BUNDLED_QUERY_DIALECTS, DIALECT_GENERATOR_FUNCTIONS);

/** The query languages an engine writes its own text in, every one but SQL. */
type EngineQueryLanguage = Exclude<ProviderCapabilities["queryLanguage"], "sql">;

/**
 * The generators of each such language a legacy engine writes its own text in, read after a declared dialect's and
 * before any SQL form. Partial over those languages: a package engine's text comes from its own dialect row (its
 * request functions), never from a row here, so a language only package engines speak has none, and
 * tests/unit/lib/query-generators-isolation.test.ts holds the rows to exactly the languages legacy engines write in.
 * A declaration of a language with no row here, or whose row writes no text (states no `table` and `select`), that
 * states no dialect is refused by `languageGeneratorRefusal`, never written as SQL.
 * The `json` row is the language's naming alone (`JSON_NAMING`), read for every JSON-language declaration, a dialect's
 * included: every JSON engine's text is its own dialect row's.
 */
export const LANGUAGE_GENERATORS: Readonly<Partial<Record<EngineQueryLanguage, LanguageGenerators>>> = Object.freeze({
  json: JSON_NAMING,
} satisfies Partial<Record<EngineQueryLanguage, LanguageGenerators>>);

/**
 * Studio's SQL generator function table: for each form a declaration names a function at, the functions Studio's own
 * source holds, per engine and name. A name is bound only at its own kind, so a quoting is never run as a statement.
 */
export interface SqlGeneratorFunctions {
  /** `quote`: a name quoted for the engine. */
  readonly quotes: FunctionTable<SqlEngineGenerators["quote"]>;
  /** `table`: the tree click's statement. */
  readonly tables: FunctionTable<NonNullable<SqlEngineGenerators["table"]>>;
  /** `select`: Generate Query's statement on the columns. */
  readonly selects: FunctionTable<NonNullable<SqlEngineGenerators["select"]>>;
  /** `selectList`: Generate Query's statement on the projected column list. */
  readonly selectLists: FunctionTable<NonNullable<SqlEngineGenerators["selectList"]>>;
}

/**
 * The functions the committed declarations name, each the one Studio's source holds for that engine at that slot, all
 * six an engine's own, from the module beside its provider. Every declaration names each form by its slot's own name
 * (docs/providers/CONTRACT.md, clause M-31), so each kind is built by `slotFunctionTable`, and
 * tests/unit/lib/query-generators-compose.test.ts holds the table to exactly the names the committed declarations give.
 *
 * Studio runs a row's name quoting in the browser and on its server, and its statement forms in the browser, so only
 * Studio's own functions are bound here, under bundled engines' ids: a name this table does not hold under the engine's
 * id, which is every name a package's forms give, is refused by `sqlGeneratorRefusal` before any row is composed. Where
 * a package's own generator function runs is decided with the first package that fills a slot (clause S-22).
 */
export const SQL_GENERATOR_FUNCTIONS: SqlGeneratorFunctions = Object.freeze({
  quotes: slotFunctionTable<SqlEngineGenerators["quote"]>("generatorQuote", {}),
  tables: slotFunctionTable<NonNullable<SqlEngineGenerators["table"]>>("generatorTable", {}),
  selects: slotFunctionTable<NonNullable<SqlEngineGenerators["select"]>>("generatorSelect", {}),
  selectLists: slotFunctionTable<NonNullable<SqlEngineGenerators["selectList"]>>("generatorSelectList", {}),
});

/**
 * Engine `id`'s SQL generator row, composed from `entry`, the generator forms its declaration states, and `functions`:
 * its name quoting bound, each statement form bound or left out where the declaration states it as null, and its count
 * expression as declared. The row is frozen.
 *
 * @throws {Error} Naming the engine and the name, for a function name `functions` holds none for at its slot, a name it
 * holds only at another slot included.
 */
export function composeSqlEngineGenerators(
  id: string,
  entry: NonNullable<SqlGeneratorsEntry>,
  functions: SqlGeneratorFunctions,
): SqlEngineGenerators {
  const { table, select, selectList } = entry;
  return Object.freeze({
    quote: boundFunction(id, functions.quotes, entry.quote),
    ...(table === null ? {} : { table: boundFunction(id, functions.tables, table) }),
    ...(select === null ? {} : { select: boundFunction(id, functions.selects, select) }),
    ...(selectList === null ? {} : { selectList: boundFunction(id, functions.selectLists, selectList) }),
    countExpression: entry.countExpression,
  });
}

/** Each form a declaration may name a function at, with the kind of Studio's table that binds it. */
const SQL_FORM_KINDS = [
  ["quote", "quotes"],
  ["table", "tables"],
  ["select", "selects"],
  ["selectList", "selectLists"],
] as const satisfies readonly (readonly [keyof NonNullable<SqlGeneratorsEntry>, keyof SqlGeneratorFunctions])[];

/**
 * The sentence an engine whose SQL generator forms name a function Studio does not run is refused with. Only a provider
 * package's forms can: Studio's table holds Studio's own functions, under bundled engines' ids alone.
 */
export const SQL_GENERATORS_REFUSED_SENTENCE =
  "Studio writes no statement for this engine's objects: its provider names SQL generator functions of its own, which Studio does not run.";

/**
 * A statement Studio writes no form for: an engine whose SQL generator forms name a function Studio does not run, whose
 * dialect row Studio holds no generators for, or whose query language is not SQL and is written by no dialect or row.
 */
export class GeneratorRefusedError extends Error {
  constructor(sentence: string) {
    super(sentence);
    this.name = "GeneratorRefusedError";
  }
}

/**
 * Why Studio writes no SQL form for `engine`, or null: `SQL_GENERATORS_REFUSED_SENTENCE` where a form its entry states
 * names a function `SQL_GENERATOR_FUNCTIONS` holds none for under the engine's id at that form's kind, and null where
 * every named function is held or the entry states no forms (Studio's shared forms). Pure, and it binds nothing, so it
 * is asked before `sqlFormsOf` composes a row and never by catching a composition's error.
 */
export function sqlGeneratorRefusal(engine: GeneratorEngine): string | null {
  const forms = engine.client.sqlGenerators;
  if (forms === null) return null;
  const unheld = SQL_FORM_KINDS.some(([form, kind]) => {
    const name = forms[form];
    return name !== null && !holdsFunction(SQL_GENERATOR_FUNCTIONS[kind], engine.id, name);
  });
  return unheld ? SQL_GENERATORS_REFUSED_SENTENCE : null;
}

/**
 * Each entry's composed SQL forms, keyed by the frozen forms object its catalog entry holds and then by the engine's
 * id, so an engine's row is composed once per entry, and a later catalog holding other forms for the same id never
 * reads a row composed from earlier ones.
 */
const COMPOSED_FORMS = new WeakMap<object, Map<string, SqlEngineGenerators>>();

/**
 * `engine`'s own SQL forms: undefined where its catalog entry states none, so it writes the shared forms, and otherwise
 * its row, composed by `composeSqlEngineGenerators` from the forms its entry states and Studio's SQL generator function
 * table under the engine's id, once per entry. This is the one reader of an engine's SQL forms (docs/providers/CONTRACT.md,
 * clause M-81): a connection's forms follow its engine's entry, never a type or the port its declaration names. Studio's
 * table holds only Studio's own functions, so a provider package's forms naming any are refused by name (clauses C-106
 * and S-22); the browser, the server and the VS Code extension's backend all read them here.
 *
 * @throws {GeneratorRefusedError} With `sqlGeneratorRefusal`'s sentence, where it answers one.
 */
export function sqlFormsOf(engine: GeneratorEngine): SqlEngineGenerators | undefined {
  const forms = engine.client.sqlGenerators;
  if (forms === null) return undefined;
  const composed = COMPOSED_FORMS.get(forms) ?? new Map<string, SqlEngineGenerators>();
  const known = composed.get(engine.id);
  if (known !== undefined) return known;
  const refusal = sqlGeneratorRefusal(engine);
  if (refusal !== null) throw new GeneratorRefusedError(refusal);
  const row = composeSqlEngineGenerators(engine.id, forms, SQL_GENERATOR_FUNCTIONS);
  composed.set(engine.id, row);
  COMPOSED_FORMS.set(forms, composed);
  return row;
}

/**
 * The sentence an engine is refused with whose dialect row states no request templates under a dialect name Studio holds
 * no generators for. Only a provider package's own dialect can be one: every bundled row states templates or names a
 * dialect Studio's functions serve.
 */
export const DIALECT_GENERATORS_REFUSED_SENTENCE =
  "Studio writes no statement for this engine's objects: its query dialect states no request templates, and Studio holds no generators of its own for it.";

/**
 * Why Studio writes no dialect text for `engine`, or null: `DIALECT_GENERATORS_REFUSED_SENTENCE` where its catalog
 * entry's dialect row states no request templates and names no request functions and `DIALECT_GENERATORS` holds no row
 * under the dialect name the entry states, and null for an entry stating no dialect, a row stating templates, a row
 * naming request functions, which its package writes on Studio's server, and a name Studio holds generators for.
 * Pure, and it composes nothing, so it is asked before `dialectGeneratorsOf` and never by catching its error.
 */
export function dialectGeneratorRefusal(engine: GeneratorEngine): string | null {
  const { queryDialect: name, dialect } = engine.client.editor;
  if (dialect === null || dialect.generators !== null || dialect.requestFunctions !== undefined) return null;
  return name !== null && Object.hasOwn(DIALECT_GENERATORS, name) ? null : DIALECT_GENERATORS_REFUSED_SENTENCE;
}

/**
 * Whether `engine`'s tree click and Generate Query are written on Studio's server by its provider package's own
 * functions, and with them, for a dialect row, its row actions and, where the row offers one, its count
 * (`requestFunctionNamed` answers per form): true exactly where its catalog entry's dialect row names request functions or its SQL statement
 * facts name them (`client.sqlRequestFunctions`), false for every other engine and for no engine. Pure and
 * browser-safe: a caller asks it before `dialectGeneratorsOf` or an SQL form, and fetches the text where it answers true
 * (src/lib/provider-host/dialect-requests.ts writes it). A row that names request functions names its row action
 * function too wherever the engine declares row actions, which admission holds (`row-actions-unwritten`); an SQL
 * engine's package declares none.
 */
export function requestWrittenOnServer(engine: GeneratorEngine | undefined): boolean {
  if (engine === undefined) return false;
  const dialect = engine.client.editor.dialect;
  return (dialect !== null && dialect.requestFunctions !== undefined) || engine.client.sqlRequestFunctions !== null;
}

/** A request a package engine's own function may write on Studio's server: a tree click's, Generate Query's or Generate Count Query's. */
export type ServerRequestForm = "table" | "select" | "count";

/**
 * Whether `engine`'s request of `form` is written on Studio's server by a function its provider package names. For a
 * dialect row naming request functions: the tree click's and Generate Query's, since such a row names both, and Generate
 * Count Query's only where the row names a count function too, which it does exactly where it offers the count
 * (admission's `dialect-request-count`). For SQL statement facts naming request functions: the tree click's and
 * Generate Query's, which they name together, and never the count, which Studio writes from the count expression.
 * False for every form of every other engine and of no engine. Pure and browser-safe: Generate Count Query asks it before it fetches the text, and the object request route
 * before it calls a function, so a form the package names no function for is refused without a call.
 */
export function requestFunctionNamed(engine: GeneratorEngine | undefined, form: ServerRequestForm): boolean {
  if (engine === undefined) return false;
  const dialectFunctions = engine.client.editor.dialect?.requestFunctions;
  if (dialectFunctions !== undefined) return form !== "count" || dialectFunctions.count !== undefined;
  return engine.client.sqlRequestFunctions !== null && form !== "count";
}

/**
 * Each row's request templates composed into generators, keyed by the generators object its catalog entry holds, so a
 * row's generators are composed once per entry.
 */
const COMPOSED_TEMPLATES = new WeakMap<object, DialectGenerators>();

/**
 * `engine`'s dialect generators, read from its catalog entry and never from a dialect the capabilities name
 * (docs/providers/CONTRACT.md, clause M-50): undefined where the entry states no dialect; the row's request templates,
 * written by `templateGenerators` and composed once per entry, where its row states them; and otherwise `registry`'s
 * row under the dialect name the entry states, read as an own key. `registry` is `DIALECT_GENERATORS` but in a test that
 * passes its own, to reach a row action no shipped row writes.
 *
 * @throws {GeneratorRefusedError} With `DIALECT_GENERATORS_REFUSED_SENTENCE`, for a row stating no templates under a
 * name `registry` holds no row for.
 * @throws {Error} Naming the dialect, for a row naming request functions: its text is written on Studio's server, so a
 * caller that reaches here without asking `requestWrittenOnServer` first is a defect, never a refusal the user reads.
 */
export function dialectGeneratorsOf(
  engine: GeneratorEngine,
  registry: Readonly<Partial<Record<string, DialectGenerators>>> = DIALECT_GENERATORS,
): DialectGenerators | undefined {
  const { queryDialect: name, dialect } = engine.client.editor;
  if (dialect === null) return undefined;
  if (dialect.requestFunctions !== undefined) {
    throw new Error(
      `The query dialect ${JSON.stringify(name)} is written by its provider package on Studio's server: ask requestWrittenOnServer first.`,
    );
  }
  const requests = dialect.generators;
  if (requests !== null) {
    const known = COMPOSED_TEMPLATES.get(requests);
    if (known !== undefined) return known;
    const written = templateGenerators(requests);
    COMPOSED_TEMPLATES.set(requests, written);
    return written;
  }
  const held = name !== null && Object.hasOwn(registry, name) ? registry[name] : undefined;
  if (held === undefined) throw new GeneratorRefusedError(DIALECT_GENERATORS_REFUSED_SENTENCE);
  return held;
}

/**
 * The sentence a declaration is refused with whose query language is not SQL, for which `LANGUAGE_GENERATORS` holds no
 * row, read where its engine's entry states no dialect: Studio holds no text of that language to write, and writing SQL
 * into a tab of another language would hand the user a statement the engine cannot read.
 */
export const LANGUAGE_GENERATORS_REFUSED_SENTENCE =
  "Studio writes no statement for this engine's objects: its query language is not SQL, and neither its query dialect nor Studio writes text in it.";

/**
 * Why Studio writes no text in the language `capabilities` names, or null: `LANGUAGE_GENERATORS_REFUSED_SENTENCE` for a
 * stated language other than SQL whose row in `LANGUAGE_GENERATORS` writes no text (`languageWriters`: no row, or a
 * naming row alone), and null for SQL, for a language whose row writes text and for a capability set that states no
 * query language, which every caller has always been written SQL for. Asked
 * only after an engine's dialect row, which writes a dialect engine's text whatever its language, so a language only
 * package engines speak is written by its package's dialect row and refused only where a declaration states no dialect.
 * Pure: `generatorRefusalFor` answers it for the row menus, and the tree click and Generate Query raise
 * `GeneratorRefusedError` with it.
 */
export function languageGeneratorRefusal(capabilities: Pick<ProviderCapabilities, "queryLanguage">): string | null {
  if (capabilities.queryLanguage === "sql" || capabilities.queryLanguage === undefined) return null;
  return languageWriters(capabilities) === undefined ? LANGUAGE_GENERATORS_REFUSED_SENTENCE : null;
}

/** What a language row writes: its tree click, its Generate Query and, where it writes one, its count. */
export interface LanguageWriters {
  readonly table: NonNullable<LanguageGenerators["table"]>;
  readonly select: NonNullable<LanguageGenerators["select"]>;
  readonly count: LanguageGenerators["count"];
}

/**
 * The text the row of the language a declaration names writes, or undefined: undefined for SQL, for a language with no
 * row and for a row that states no `table` or no `select`, as the `json` row's naming alone does, so a language row
 * writes its tree click and its Generate Query together or neither.
 */
export function languageWriters(
  capabilities: Pick<ProviderCapabilities, "queryLanguage">,
): LanguageWriters | undefined {
  const row = languageGenerators(capabilities);
  if (row?.table === undefined || row.select === undefined) return undefined;
  return { table: row.table, select: row.select, count: row.count };
}

/**
 * The generators of the language a declaration names, looked up as an own key; undefined for SQL and for a language
 * with no row.
 */
export function languageGenerators(
  capabilities: Pick<ProviderCapabilities, "queryLanguage">,
): LanguageGenerators | undefined {
  const language: string = capabilities.queryLanguage;
  return Object.hasOwn(LANGUAGE_GENERATORS, language)
    ? LANGUAGE_GENERATORS[language as EngineQueryLanguage]
    : undefined;
}
