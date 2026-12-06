import { JSON_NAMING } from "@/lib/db/query-generators/json-naming";
import { templateGenerators } from "@/lib/db/query-generators/request-template";
import type { ProviderCapabilities } from "@/lib/db/types";
import type { DialectGenerators, GeneratorEngine, LanguageGenerators } from "./types";

/**
 * The query generators' registry: every text one engine writes in the browser for a tree click, Generate Query or
 * Generate Count Query is a dialect's request templates its row states, or a language's row declared here, and
 * `src/lib/query-generators.ts` reads it here, by the engine's catalog entry for a dialect (`dialectGeneratorsOf`) and
 * for the SQL generator forms it refuses (`refuseSqlForms`), by the declaration's query language otherwise, never by a
 * type, and names no engine itself. The one exception is a package engine whose dialect row or SQL statement facts name
 * request functions: its tree click and Generate Query, its row actions and each other request they name a function
 * for, are written by its package's own functions, called on Studio's server only
 * (src/lib/provider-host/dialect-requests.ts), and `requestWrittenOnServer` and `requestFunctionNamed` tell a caller so
 * before it asks here.
 *
 * Pure and browser-safe, like every row it collects: the tab manager, the row menus and the server routes all read it.
 */

/** The query languages an engine writes its own text in, every one but SQL. */
type EngineQueryLanguage = Exclude<ProviderCapabilities["queryLanguage"], "sql">;

/**
 * The generators of each such language Studio writes text in itself, read after a declared dialect's and
 * before any SQL form. Partial over those languages: a package engine's text comes from its own dialect row (its
 * request functions), never from a row here, so a language only package engines speak has none, and
 * tests/unit/lib/query-generators-isolation.test.ts holds the rows.
 * A declaration of a language with no row here, or whose row writes no text (states no `table` and `select`), that
 * states no dialect is refused by `languageGeneratorRefusal`, never written as SQL.
 * The `json` row is the language's naming alone (`JSON_NAMING`), read for every JSON-language declaration, a dialect's
 * included: every JSON engine's text is its own dialect row's.
 */
export const LANGUAGE_GENERATORS: Readonly<Partial<Record<EngineQueryLanguage, LanguageGenerators>>> = Object.freeze({
  json: JSON_NAMING,
} satisfies Partial<Record<EngineQueryLanguage, LanguageGenerators>>);

/**
 * The sentence an engine whose catalog entry states SQL generator forms is refused with: each form names a function of
 * its package's (its quoting always does), and Studio runs no package's generator function.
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
 * Why Studio writes no SQL form for `engine`, or null: `SQL_GENERATORS_REFUSED_SENTENCE` where its entry states SQL
 * generator forms, which always name a function Studio does not run (a package's forms name its quoting at least), and
 * null where the entry states no forms (Studio's shared forms). Pure, so it is asked before `refuseSqlForms` and never
 * by catching its error. Where a package's own generator function runs is decided with the first package that fills a
 * slot (docs/providers/CONTRACT.md, clause S-22).
 */
export function sqlGeneratorRefusal(engine: GeneratorEngine): string | null {
  return engine.client.sqlGenerators === null ? null : SQL_GENERATORS_REFUSED_SENTENCE;
}

/**
 * Refuses `engine` where its catalog entry states SQL generator forms, and answers nothing where it states none, so it
 * writes the shared forms. This is the one place an engine's SQL forms are read (docs/providers/CONTRACT.md, clause
 * M-81): a connection's forms follow its engine's entry, never a type or the port its declaration names. A provider
 * package's forms name its own functions, which Studio does not run, so an entry stating forms is refused by name
 * (clauses C-106 and S-22); the browser, the server and the VS Code extension's backend all ask it here, where an SQL
 * form is about to be written.
 *
 * @throws {GeneratorRefusedError} With `sqlGeneratorRefusal`'s sentence, where it answers one.
 */
export function refuseSqlForms(engine: GeneratorEngine): void {
  const refusal = sqlGeneratorRefusal(engine);
  if (refusal !== null) throw new GeneratorRefusedError(refusal);
}

/**
 * The sentence an engine is refused with whose dialect row states no request templates and names no request functions:
 * Studio holds no generators of its own for any dialect.
 */
export const DIALECT_GENERATORS_REFUSED_SENTENCE =
  "Studio writes no statement for this engine's objects: its query dialect states no request templates, and Studio holds no generators of its own for it.";

/**
 * Why Studio writes no dialect text for `engine`, or null: `DIALECT_GENERATORS_REFUSED_SENTENCE` where its catalog
 * entry's dialect row states no request templates and names no request functions, and null for an entry stating no
 * dialect, a row stating templates and a row naming request functions, which its package writes on Studio's server.
 * Pure, and it composes nothing, so it is asked before `dialectGeneratorsOf` and never by catching its error.
 */
export function dialectGeneratorRefusal(engine: GeneratorEngine): string | null {
  const { dialect } = engine.client.editor;
  if (dialect === null || dialect.generators !== null || dialect.requestFunctions !== undefined) return null;
  return DIALECT_GENERATORS_REFUSED_SENTENCE;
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
 * (docs/providers/CONTRACT.md, clause M-50): undefined where the entry states no dialect, and the row's request
 * templates, written by `templateGenerators` and composed once per entry, where its row states them.
 *
 * @throws {GeneratorRefusedError} With `DIALECT_GENERATORS_REFUSED_SENTENCE`, for a row stating neither request
 * templates nor request functions.
 * @throws {Error} Naming the dialect, for a row naming request functions: its text is written on Studio's server, so a
 * caller that reaches here without asking `requestWrittenOnServer` first is a defect, never a refusal the user reads.
 */
export function dialectGeneratorsOf(engine: GeneratorEngine): DialectGenerators | undefined {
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
  throw new GeneratorRefusedError(DIALECT_GENERATORS_REFUSED_SENTENCE);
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
