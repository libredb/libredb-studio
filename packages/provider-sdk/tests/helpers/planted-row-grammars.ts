/**
 * Planted SQL grammars for the statement splitter and the leading and operative keyword readers' tests.
 *
 * `PLANTED_ROWS` states, for each of six Studio grammar rows the tests read, the facts those readers read of a grammar
 * where that row differs from the compatibility default: the span facts (`SPAN_GRAMMAR_FACTS`, read through
 * `readSqlSpan`), `hash` among them, and `script`. Each was measured from Studio's row on main at 177f9e83a; a fact the
 * readers never read (a trailing limit clause, a confirmation form) is left out. Studio's rows themselves stay pinned
 * with the real readers by Studio's own grammar and script tests.
 *
 * `plantedGrammar` is the grammar a planted package engine declares: the grammar facts of the SDK's minimal manifest,
 * changed by `edit`, admitted by the manifest validator and composed with `grammarFromFacts`, as a package engine's
 * grammar is.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { compileManifestValidator, type GrammarFacts } from "@libredb/provider-sdk/manifest";
import { DEFAULT_SQL_GRAMMAR, grammarFromFacts, type ScriptGrammar, type SqlGrammar } from "@libredb/provider-sdk/sql";

/** The six rows' facts the readers read, over the compatibility default. */
export const PLANTED_ROWS: Readonly<
  Record<"postgres" | "mysql" | "mssql" | "oracle" | "cassandra" | "snowflake", SqlGrammar>
> = Object.freeze({
  postgres: Object.freeze({ ...DEFAULT_SQL_GRAMMAR, hash: "code", bracket: "subscript", blockComment: "nesting" }),
  mysql: Object.freeze({ ...DEFAULT_SQL_GRAMMAR, hash: "comment" }),
  mssql: Object.freeze({
    ...DEFAULT_SQL_GRAMMAR,
    hash: "code",
    blockComment: "nesting",
    script: Object.freeze({ blocks: "none", separatorLine: "GO", unit: "batch", terminatedStatements: ["MERGE"] }),
  }),
  oracle: Object.freeze({
    ...DEFAULT_SQL_GRAMMAR,
    hash: "code",
    alternateQuoting: true,
    script: Object.freeze({ blocks: "pl-sql", separatorLine: "/", unit: "statement" }),
  }),
  cassandra: Object.freeze({
    ...DEFAULT_SQL_GRAMMAR,
    hash: "code",
    bracket: "subscript",
    doubleSlashComment: true,
    lineCommentEndsAtCarriageReturn: true,
  }),
  snowflake: Object.freeze({
    ...DEFAULT_SQL_GRAMMAR,
    hash: "code",
    bracket: "subscript",
    doubleSlashComment: true,
    backslashAlwaysEscapes: true,
    dollarTags: false,
    doubleQuoteBackslashEscapes: false,
  }),
});

/** A script whose `CREATE TRIGGER ... BEGIN ... END` body is one statement, its inner `;` the body's own. */
export const TRIGGER_BODY_SCRIPT: ScriptGrammar = Object.freeze({
  blocks: "trigger-body",
  separatorLine: null,
  unit: "statement",
  terminatedStatements: [],
});

const MINIMAL_MANIFEST = path.join(import.meta.dir, "../fixtures/minimal-manifest.json");
const SCHEMA_BYTES = readFileSync(path.join(import.meta.dir, "../../src/manifest/manifest.schema.json"));

/** The planted grammar: the minimal manifest's grammar facts, changed by `edit`, admitted and composed. */
export function plantedGrammar(edit: (facts: Record<string, unknown>) => void = () => undefined): SqlGrammar {
  const draft = JSON.parse(readFileSync(MINIMAL_MANIFEST, "utf8"));
  edit(draft.engines[0].sqlText.grammar as Record<string, unknown>);
  const result = compileManifestValidator(SCHEMA_BYTES).validate(draft);
  if (!result.admitted) throw new Error(`the planted manifest was refused: ${JSON.stringify(result.refusals)}`);
  const facts = (result.manifest.engines[0] as unknown as { sqlText: { grammar: GrammarFacts } }).sqlText.grammar;
  return grammarFromFacts(facts);
}
