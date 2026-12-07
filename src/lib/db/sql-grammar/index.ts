/**
 * The SQL grammar row of an engine a catalog entry serves (docs/providers/CONTRACT.md, clause M-78), composed from the
 * SQL text the engine's catalog entry serves, `sqlText.readsSqlText`, `grammar`, `updateTarget` and `completion`, from
 * its package's manifest. Studio binds no function to a grammar slot: an engine's completion quoting is stated as data,
 * and a completion reader named as text is refused by its slot, since admission refuses one a package's engine names.
 *
 * A row holds no redaction: the redaction reaches the query event log only as the engine record's grant of it, from the
 * engine's register row, composed per event by ./statement-redaction.ts. That module stays out of this one because the
 * browser bundles this module, and the grant reader's closure stays on the server.
 *
 * The grammar is the entry's facts in its member order, each fact an entry states at the reading its absence has left
 * out (clause S-4), so a reader that reads an absent fact through `=== undefined` reads it as it always has, and each
 * trailing limit clause is compiled once, by the SDK's grammar compiler, `grammarFromFacts`, when this module composes
 * the row. Studio holds no row by type id: the browser reads an engine's row from its catalog entry with `sqlTextOf`,
 * and `sqlGrammarFor` answers only the no-connection row.
 */
import { absentReading } from "@libredb/provider-sdk/absent-readings";
import { grammarFromFacts } from "@libredb/provider-sdk/sql";
import type { SqlTextEntry } from "@/lib/db/engine-catalog/projection";
import { NO_CONNECTION_SQL_GRAMMAR } from "./no-connection";
import type { QuotedQualifierReader, SegmentFormatter, SqlGrammarSpec } from "./types";

/**
 * The grammar `facts` declare, compiled by the SDK's grammar compiler (packages/provider-sdk/src/sql/grammar-facts.ts):
 * each fact at the reading its absence has left out, the script's empty terminated statements left out, and each
 * trailing limit clause compiled once. It reads no row keyed by an engine, so the server catalog composes an admitted
 * package's engine's grammar with it too (src/lib/db/server-catalog-compose.ts), and a provider package compiles its
 * own manifest's facts with the same function.
 */
export { grammarFromFacts };

type CompletionEntry = SqlTextEntry["completion"];

/**
 * The refusal of a completion reader named as text: engine `id` names `name` at completion slot `slot`, which Studio
 * never binds. A completion reader runs in the browser, so no package function can stand there, and the SDK's manifest
 * validator, which admission runs, refuses a completion reader a package's engine names
 * (packages/provider-sdk/src/manifest/validate.ts): only an entry that reached the composition past admission names
 * one, a host defect.
 */
function namedCompletionReader(id: string, name: string, slot: keyof CompletionEntry): Error {
  return new Error(
    `${id} names the function ${JSON.stringify(name)} at sqlText.completion.${slot}, which Studio never binds: admission refuses a completion function a package's engine names.`,
  );
}

/** `name` wrapped in `quote`, each `quote` in it doubled: the delimited name a completion quoting stated as data writes. */
function delimited(name: string, quote: string): string {
  return `${quote}${name.replaceAll(quote, quote + quote)}${quote}`;
}

/**
 * The segment formatter `declared` states: for an engine's completion quoting stated as data (`completionQuoting`), a
 * formatter that writes a segment bare exactly where the bare name pattern, compiled once here with no flag, matches it
 * whole and the quoted words do not list it, and otherwise delimited in the quote; null where it states none.
 *
 * @throws {Error} `namedCompletionReader`'s sentence, for a formatter named as text.
 */
function segmentFormatterOf(id: string, declared: CompletionEntry["formatSegment"]): SegmentFormatter | null {
  if (declared === null) return null;
  if (typeof declared === "string") throw namedCompletionReader(id, declared, "formatSegment");
  const bare = new RegExp(declared.bareName);
  const quoted: ReadonlySet<string> = new Set(declared.quotedWords);
  const { quote } = declared;
  return (segment) => (bare.test(segment) && !quoted.has(segment) ? segment : delimited(segment, quote));
}

/** `text` as a RegExp source that matches it literally. */
function literalSource(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * The quoted qualifier reader `declared` states: for a reading stated as data (`quotedQualifierReading`), a reader of
 * the qualifier the text up to a dot ends in when it is written inside the quote, a doubled quote in it read as one,
 * and none otherwise; null where it states none.
 *
 * @throws {Error} `namedCompletionReader`'s sentence, for a reader named as text.
 */
function quotedQualifierReaderOf(
  id: string,
  declared: CompletionEntry["readQuotedQualifier"],
): QuotedQualifierReader | null {
  if (declared === null) return null;
  if (typeof declared === "string") throw namedCompletionReader(id, declared, "readQuotedQualifier");
  const quote = literalSource(declared.quote);
  const qualifier = new RegExp(`${quote}((?:[^${quote}]|${quote}${quote})+)${quote}\\.$`);
  const doubled = declared.quote + declared.quote;
  return (textToDot) => textToDot.match(qualifier)?.[1]?.replaceAll(doubled, declared.quote);
}

/**
 * Engine `id`'s grammar row, composed from `entry`, its projected SQL text: the grammar by `grammarFromFacts`;
 * `readsSqlText` as declared; the update target's flag, its two word lists and its select list heads as sets in the
 * declared order, the heads a declaration leaves out composed as an empty set (`absentReading`); and each completion reader written from
 * its data, or null. The row holds no redaction. The row and every record in it are frozen, a trailing limit clause
 * apart, whose `lastIndex` is the engine's to write.
 *
 * @throws {Error} Naming the engine, the name and the slot, for a completion reader named as text at either slot.
 */
export function composeSqlGrammar(id: string, entry: SqlTextEntry): SqlGrammarSpec {
  const { updateTarget, completion } = entry;
  return Object.freeze({
    grammar: grammarFromFacts(entry.grammar),
    readsSqlText: entry.readsSqlText,
    updateTarget: Object.freeze({
      dashCommentNeedsSeparator: updateTarget.dashCommentNeedsSeparator,
      extraQueryOpeners: Object.freeze(new Set(updateTarget.extraQueryOpeners)),
      extraSetOperators: Object.freeze(new Set(updateTarget.extraSetOperators)),
      selectListHeads: Object.freeze(
        new Set(updateTarget.selectListHeads ?? absentReading("engines[].sqlText.updateTarget.selectListHeads")),
      ),
    }),
    completion: Object.freeze({
      formatSegment: segmentFormatterOf(id, completion.formatSegment),
      readQuotedQualifier: quotedQualifierReaderOf(id, completion.readQuotedQualifier),
    }),
  });
}

/** Ascending UTF-16 code-unit order, stated rather than left to the default sort. */
export function byCodeUnit(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/**
 * The grammar facts of a call that names no engine, `NO_CONNECTION_SQL_GRAMMAR`. Studio holds no grammar row by type
 * id: a reader holding an engine reads its row from the engine's catalog entry with `sqlTextOf`.
 */
export function sqlGrammarFor(): SqlGrammarSpec {
  return NO_CONNECTION_SQL_GRAMMAR;
}

/**
 * What `sqlTextOf` reads of an engine: its id and the declared SQL text its catalog entry serves, null where it serves
 * none. A served engine of the browser's catalog (`ClientEngine`, src/lib/catalog/client-catalog.ts) is one. Declared
 * here rather than read from that module, so this module loads no catalog store.
 */
export interface SqlTextEngine {
  readonly id: string;
  readonly sqlText: { readonly declared: SqlTextEntry } | null;
}

/**
 * Each entry's composed grammar row, keyed by the frozen declared SQL text object its catalog entry serves and then by
 * the engine's id, so an engine's row is composed once per entry, and a later catalog serving other facts for the same
 * id never reads a row composed from earlier facts.
 */
const COMPOSED_SQL_TEXT = new WeakMap<object, Map<string, SqlGrammarSpec>>();

/**
 * `engine`'s grammar row, the one every browser reader of its statement text reads: Studio's no-connection row for
 * undefined; null where its catalog entry serves no SQL text, which is every engine whose register row reviewed no
 * grammar and every engine that states none (docs/providers/CONTRACT.md, clause C-116); and otherwise the row
 * `composeSqlGrammar` composes from the entry's declared SQL text under its id, once per entry. A browser reader
 * handed null reads the text with no grammar: it declines what it would read the text for, by name where the reader
 * has a surface to say so on, and never reads the text under another grammar.
 *
 * @throws {Error} `composeSqlGrammar`'s sentence naming the engine, the name and the slot, for a completion reader the
 * entry names as text: a host defect, since admission refuses a package's engine that names one.
 */
export function sqlTextOf(engine: SqlTextEngine | undefined): SqlGrammarSpec | null {
  if (engine === undefined) return NO_CONNECTION_SQL_GRAMMAR;
  if (engine.sqlText === null) return null;
  const entry = engine.sqlText.declared;
  const composed = COMPOSED_SQL_TEXT.get(entry) ?? new Map<string, SqlGrammarSpec>();
  const known = composed.get(engine.id);
  if (known !== undefined) return known;
  const row = composeSqlGrammar(engine.id, entry);
  composed.set(engine.id, row);
  COMPOSED_SQL_TEXT.set(entry, composed);
  return row;
}
