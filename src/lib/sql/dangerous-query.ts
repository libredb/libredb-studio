// The editor's confirmation gate, out of `QuerySafetyDialog.tsx` so a caller that bundles no component can ask it:
// the VS Code extension's child answers `query/target` with its verdict.
import type { ConfirmationConnection } from "@libredb/provider-sdk/calls";
import type { ClientEngine } from "@/lib/catalog/client-catalog";
import { quoteTypeId } from "@/lib/db/type-id";
import { engineStatementLanguageRow } from "@/lib/db/destructive-commands";
import type { DestructiveVocabulary } from "@/lib/db/destructive-vocabulary";
import type { EngineRecord } from "@/lib/db/server-catalog";
import { type GateGrants, rowDecidesAlone, rowNamesAsked } from "@/lib/db/statement-language-row";
import {
  confirmFormQuery,
  exemptForms,
  formInCode,
  formOperates,
  hasConfirmCodeForm,
  operatingForms,
} from "@/lib/sql/confirm-forms";
import { sqlTextOf } from "@/lib/db/sql-grammar";
import { NO_CONNECTION_SQL_GRAMMAR } from "@/lib/db/sql-grammar/no-connection";
import { type LeadingKeyword, readExecutedStatement, type SqlGrammar } from "@libredb/provider-sdk/sql";
import { hasExecutableComment } from "@/lib/sql/executable-comment";
import { readLeadingKeyword } from "@/lib/sql/leading-keyword";
import {
  type CteListRuns,
  cteListRuns,
  readOperativeKeyword,
  readOperativeKeywordAt,
} from "@/lib/sql/operative-keyword";
import {
  hasLoneCarriageReturnInLineComment,
  hasUnterminatedSpan,
  IDENTIFIER_PART,
  IDENTIFIER_START,
  readSqlSpan,
} from "@/lib/sql/spans";
import { splitStatements } from "@/lib/sql/statement-splitter";
import { type CodeWordIndex, type CodeWordQuery, indexCodeWords, readSqlWord } from "@/lib/sql/words";

/**
 * Statements whose own keyword is enough to want a confirmation: they change or delete rows,
 * remove objects or change who may reach them.
 *
 * The same vocabulary the six anchored patterns here used to spell out, now tested
 * against one reading of the statement instead of re-derived per keyword. `MERGE` joined it
 * later: it updates, deletes or inserts rows on every engine that has it, whichever `WHEN`
 * branches it carries, so it is shared vocabulary rather than a form each grammar row declares.
 */
const DANGEROUS_KEYWORDS = new Set(["DELETE", "DROP", "TRUNCATE", "ALTER", "GRANT", "REVOKE", "UPDATE", "MERGE"]);

/**
 * The words that open a procedural block or a branch of one rather than a statement of
 * their own, in the procedural units, batches and trigger bodies of the SQL dialects. A statement read with one of
 * these as its keyword is the block, and what it does is written after it.
 */
const CONTROL_FLOW_KEYWORDS = new Set([
  "BEGIN",
  "DECLARE",
  "IF",
  "ELSE",
  "ELSIF",
  "THEN",
  "WHILE",
  "LOOP",
  "FOR",
  "EXCEPTION",
  "WHEN",
]);

/**
 * The data-modifying words a CTE body can open with, besides `UPDATE`.
 *
 * The same set `DATA_MODIFYING` names in the SDK's query prefix reader (`select-prefix.ts`)
 * (`INSERT`, `UPDATE`, `DELETE`, `MERGE`), minus `UPDATE`: that one stays the
 * `UPDATE … SET` pair below, because a bare `UPDATE` is a cursor lock as often
 * as it is a write. These three need no following word. Each is non-reserved in
 * at least one shipped dialect, so they count only as the first word of a CTE body.
 */
const CTE_DATA_MODIFYING = new Set(["INSERT", "DELETE", "MERGE"]);

/**
 * The words the legacy `EXPLAIN [ANALYZE | ANALYSE] [VERBOSE]` spelling takes, in either order.
 * `ANALYSE` is the British spelling one shipped dialect accepts for the option that executes.
 */
const EXPLAIN_KEYWORD_OPTIONS = new Set(["ANALYZE", "ANALYSE", "VERBOSE"]);

/** The option names that execute the explained statement when they are enabled. */
const ANALYZE_OPTIONS = new Set(["ANALYZE", "ANALYSE"]);

/**
 * Whether `value` is a boolean false, by the `parse_bool` rule a server reads an EXPLAIN option's value with
 * (`src/backend/utils/adt/bool.c` in that server's source).
 *
 * The whole string must be a spelling of `false`, `off`, `no` or `0`. Unique prefixes count (`f`, `fa`, `of`, `n`),
 * which is that function's rule, and the case does not. A longer word does not: `falsehood` and `note` are not
 * booleans, and neither is a bare `o`, which is not a unique prefix of `on` or `off`.
 */
function settingBooleanIsFalse(value: string): boolean {
  const lower = value.toLowerCase();
  const head = lower[0];
  if (head === "f") return "false".startsWith(lower);
  if (head === "n") return "no".startsWith(lower);
  if (head === "o") return lower === "of" || lower === "off";
  if (head === "0") return lower.length === 1;
  return false;
}

/** A decimal digit run with a single underscore allowed between digits: scanner rule `{decdigit}(_?{decdigit})*`. */
function scanDecInteger(text: string, start: number, limit: number): number {
  if (start >= limit || text[start] < "0" || text[start] > "9") return start;
  let end = start + 1;
  while (end < limit) {
    const ch = text[end];
    if (ch === "_" && end + 1 < limit && text[end + 1] >= "0" && text[end + 1] <= "9") {
      end += 2;
      continue;
    }
    if (ch >= "0" && ch <= "9") {
      end += 1;
      continue;
    }
    break;
  }
  return end;
}

/** Whether every digit in `text[from, to)` is `0`. A digit is required; underscores are separators and ignored. */
function digitsAreZero(text: string, from: number, to: number): boolean {
  let digit = false;
  for (let i = from; i < to; i++) {
    const ch = text[i];
    if (ch === "_") continue;
    if (ch !== "0") return false;
    digit = true;
  }
  return digit;
}

function isHexDigit(ch: string): boolean {
  return (ch >= "0" && ch <= "9") || (ch >= "a" && ch <= "f") || (ch >= "A" && ch <= "F");
}

/**
 * A `0x` / `0o` / `0b` integer, the scanner rule `{prefix}(_?{digit})+`. Returns `start` when the prefix is absent
 * or no digit follows it, so `0x` is not read as the integer 0.
 */
function scanRadixInteger(
  text: string,
  start: number,
  limit: number,
  mark: string,
  digit: (ch: string) => boolean,
): number {
  if (start + 1 >= limit || text[start] !== "0" || text[start + 1].toLowerCase() !== mark) return start;
  let end = start + 2;
  let any = false;
  while (end < limit) {
    if (text[end] === "_" && end + 1 < limit && digit(text[end + 1])) {
      end += 2;
      any = true;
      continue;
    }
    if (digit(text[end])) {
      end += 1;
      any = true;
      continue;
    }
    break;
  }
  return any ? end : start;
}

/** A fractional literal, `{decinteger}.{decinteger}?`. `1..` is not one: the scanner gives the `..` back. */
function scanNumericLiteral(text: string, start: number, limit: number): number {
  const dec = scanDecInteger(text, start, limit);
  if (dec === start || dec >= limit || text[dec] !== ".") return start;
  if (dec + 1 < limit && text[dec + 1] === ".") return start;
  return scanDecInteger(text, dec + 1, limit);
}

/** The end of a real literal `(decinteger|numeric)[Ee][-+]?{decinteger}`, or `start` when the exponent has no digits. */
function scanRealLiteral(text: string, start: number, limit: number): number {
  let end = scanNumericLiteral(text, start, limit);
  if (end === start) end = scanDecInteger(text, start, limit);
  if (end === start || end >= limit || (text[end] !== "e" && text[end] !== "E")) return start;
  let exp = end + 1;
  if (exp < limit && (text[exp] === "+" || text[exp] === "-")) exp += 1;
  const expEnd = scanDecInteger(text, exp, limit);
  return expEnd === exp ? start : expEnd;
}

/**
 * The token the scanner rejects as trailing junk after an exponent sign (`0e+`, `1e-`), consumed whole so the leading
 * digits are not left behind as the integer 0.
 */
function scanRealFail(text: string, start: number, limit: number): number {
  let end = scanNumericLiteral(text, start, limit);
  if (end === start) end = scanDecInteger(text, start, limit);
  if (end === start || end >= limit || (text[end] !== "e" && text[end] !== "E")) return start;
  let exp = end + 1;
  if (exp < limit && (text[exp] === "+" || text[exp] === "-")) exp += 1;
  if (scanDecInteger(text, exp, limit) !== exp) return start;
  return exp;
}

/** Where an identifier glued to a literal ends, or `from` when none starts there. `$` continues one, as a word does. */
function identifierEnd(text: string, from: number, limit: number): number {
  if (from >= limit || !IDENTIFIER_START.test(text[from])) return from;
  let end = from + 1;
  while (end < limit && (IDENTIFIER_PART.test(text[end]) || text[end] === "$")) end += 1;
  return end;
}

/**
 * The numeric literal at `start`, and whether it is an integer whose value is 0.
 *
 * The scanner these rules come from takes the longest of the integer, hex, octal, binary, numeric and real forms,
 * and an identifier glued on is trailing junk rather than a second token (`scan.l`). Ties keep the earlier form, so
 * `0x1` is the integer 1 and not the decimal 0 followed by a name. Only an integer of value 0 is off: `0`, `00`,
 * `0x0`, `0b0`, `0o0` and `0_0`. `0x1`, `0b1`, `0o1` and `0_1` are 1. A float, an exponent and a rejected literal are
 * not the integer 0, so they are not off.
 */
function readNumericLiteral(text: string, start: number, limit: number): { end: number; zero: boolean } {
  let bestEnd = start;
  let bestRank = Number.POSITIVE_INFINITY;
  let bestZero = false;
  const consider = (end: number, rank: number, zero: boolean): void => {
    if (end <= start) return;
    if (end > bestEnd || (end === bestEnd && rank < bestRank)) {
      bestEnd = end;
      bestRank = rank;
      bestZero = zero;
    }
  };

  const decEnd = scanDecInteger(text, start, limit);
  consider(decEnd, 0, digitsAreZero(text, start, decEnd));

  const hexEnd = scanRadixInteger(text, start, limit, "x", isHexDigit);
  consider(hexEnd, 1, digitsAreZero(text, start + 2, hexEnd));
  const octEnd = scanRadixInteger(text, start, limit, "o", (ch) => ch >= "0" && ch <= "7");
  consider(octEnd, 2, digitsAreZero(text, start + 2, octEnd));
  const binEnd = scanRadixInteger(text, start, limit, "b", (ch) => ch === "0" || ch === "1");
  consider(binEnd, 3, digitsAreZero(text, start + 2, binEnd));

  const numericEnd = scanNumericLiteral(text, start, limit);
  consider(numericEnd, 4, false);
  const realEnd = scanRealLiteral(text, start, limit);
  consider(realEnd, 5, false);
  consider(scanRealFail(text, start, limit), 6, false);

  if (decEnd > start) consider(identifierEnd(text, decEnd, limit), 7, false);
  if (numericEnd > start) consider(identifierEnd(text, numericEnd, limit), 8, false);
  if (realEnd > start) consider(identifierEnd(text, realEnd, limit), 9, false);

  return { end: bestEnd, zero: bestZero };
}

/** Whether a `confirmExemptForms` form led by `keyword` starts at the keyword that ends at `end`. */
function exemptFormAt(text: string, keyword: string, end: number, grammar: SqlGrammar): boolean {
  return formOperates(exemptForms(grammar), keyword, text, end, grammar);
}

/**
 * Whether the statement an executing keyword of `grammar` runs asks, where `reading` is the operative keyword of
 * `text`: `ANALYZE DELETE FROM t` on a dialect whose `ANALYZE` takes a statement deletes the rows
 * (`executingKeywords`, read by `readExecutedStatement`, settings such as `FORMAT=JSON` passed).
 *
 * The executed statement asks where its keyword is a data-modifying word (`CTE_DATA_MODIFYING`), for the reason a
 * data-modifying CTE body asks: the statement does not lead with the write it runs, so `INSERT` asks here although a
 * plain `INSERT` does not; where it is a shared dangerous keyword that no granted exempt form covers there; and where a
 * form of the grammar operates it, as at the head of a statement. Any other keyword, `SELECT` or `TABLE` among them,
 * does not ask. Where the grammar states no executing keyword, or `reading` is none of them, it answers false.
 */
function executedStatementAsks(text: string, reading: LeadingKeyword, grammar: SqlGrammar): boolean {
  const executed = readExecutedStatement(text, grammar, reading);
  if (executed === null) return false;
  if (CTE_DATA_MODIFYING.has(executed.keyword)) return true;
  if (DANGEROUS_KEYWORDS.has(executed.keyword) && !exemptFormAt(text, executed.keyword, executed.end, grammar)) {
    return true;
  }
  return formOperates(operatingForms(grammar), executed.keyword, text, executed.end, grammar);
}

/**
 * The words the gate looks for in a statement's code besides its dialect's forms: the shared vocabulary, the dynamic
 * SQL a block can run, `AS` before a CTE body, and the `UPDATE … SET` pair.
 */
const GATE_WORDS = [...DANGEROUS_KEYWORDS, "EXECUTE", "IMMEDIATE", "DBMS_SQL", "AS", "UPDATE", "SET"];

const GATE_QUERIES = new WeakMap<SqlGrammar, CodeWordQuery>();

/** What the gate reads a statement's code words for, under `grammar`: built once per grammar record. */
function gateQuery(grammar: SqlGrammar): CodeWordQuery {
  let query = GATE_QUERIES.get(grammar);
  if (query === undefined) {
    const forms = confirmFormQuery(grammar);
    query = { ...forms, words: new Set([...forms.words, ...GATE_WORDS]) };
    GATE_QUERIES.set(grammar, query);
  }
  return query;
}

/** One character of white space, as the `\s` of a pattern reads it. */
const WHITE_SPACE = /\s/;

/** A cursor's lock clause right before an `UPDATE`: the word `FOR` and white space. */
const FOR_LOCK_CLAUSE = /\bFOR\s+$/i;

/**
 * Where the text before `start` has to be read from for `FOR_LOCK_CLAUSE` to answer what it answers for all of it: the
 * white space right before `start`, and the four characters before that, which hold the word `FOR` and the one that
 * bounds it. Testing the pattern against the whole text before every `UPDATE` cost a block of lock clauses the square
 * of its length.
 */
function lockClauseFrom(text: string, start: number): number {
  let i = start;
  while (i > 0 && WHITE_SPACE.test(text[i - 1])) i--;
  return Math.max(0, i - 4);
}

/**
 * Whether a procedural block's code writes, as far as its words can say.
 *
 * Any dangerous keyword in the block's code counts, except two shapes that only look like
 * one: an `@` variable (`@alter`, `@delete`) and a cursor's `FOR UPDATE` lock clause.
 * Dynamic SQL counts whatever its text says, because the text is a literal the reader
 * cannot see into: `EXECUTE IMMEDIATE 'DROP TABLE t PURGE'` drops a table, and the engine
 * used to refuse the block it sits in when the runner cut it at its first `;` (#1312).
 * A dialect's own `confirmForms` count the same way, anywhere in the block's code.
 */
function blockWrites(text: string, grammar: SqlGrammar, code: CodeWordIndex): boolean {
  if (formInCode(operatingForms(grammar), text, grammar, code)) return true;

  const execute = code.find("EXECUTE");
  if (execute !== null && code.find("IMMEDIATE", execute.end) !== null) return true;
  if (code.find("DBMS_SQL") !== null) return true;

  for (const word of DANGEROUS_KEYWORDS) {
    for (const found of code.occurrences(word)) {
      const variable = text[found.start - 1] === "@";
      const lockClause =
        word === "UPDATE" && FOR_LOCK_CLAUSE.test(text.slice(lockClauseFrom(text, found.start), found.start));
      if (!variable && !lockClause && !exemptFormAt(text, word, found.end, grammar)) return true;
    }
  }
  return false;
}

/**
 * The first index at or after `from` past white space and comments, the text the lexer of a dialect that names session
 * keys hides from its parser. White space is every character JavaScript's `\s` matches, which holds every one that
 * lexer counts (U+00A0 and U+3000 among them), and every character at or below U+0020, which that engine's
 * `String.trim` of an unquoted key removes.
 */
function pastHiddenText(text: string, from: number, grammar: SqlGrammar): number {
  let i = from;
  while (i < text.length) {
    const span = readSqlSpan(text, i, grammar);
    if (
      span !== null &&
      (span.kind === "whitespace" || span.kind === "line-comment" || span.kind === "block-comment")
    ) {
      i = span.end;
    } else if (text[i] <= " " || /\s/.test(text[i])) {
      i++;
    } else {
      break;
    }
  }
  return i;
}

/**
 * The session key a SET or RESET names, read past white space and comments (`pastHiddenText`), and the index after
 * it; the key is `""` where none follows. A key in backticks, or in double quotes where the engine reads double quotes
 * as identifier quotes (under two of its ANSI settings), is one token, as the engine's `configKey` rule reads it: the
 * inner text of the closed run, a doubled quote collapsed to one, and nothing after the closing quote. Studio reads
 * double quotes that way under every setting, so such a key asks whether or not the session reads it as a key. Any
 * other key is the code text up to `=`, white space, `;` or the end: the engine reads it
 * as the raw text up to `=`, trimmed by `String.trim`, which removes every character at or below U+0020, so each of
 * those ends the key here.
 */
function configKeyAfter(text: string, from: number, grammar: SqlGrammar): { key: string; end: number } {
  const start = pastHiddenText(text, from, grammar);
  const quote = text[start];
  const span = readSqlSpan(text, start, grammar);
  if (span?.kind === "quoted-identifier" && span.terminated && (quote === "`" || quote === '"')) {
    return { key: text.slice(start + 1, span.end - 1).replaceAll(quote + quote, quote), end: span.end };
  }
  let end = start;
  while (end < text.length && text[end] > " " && !/[=\s;]/.test(text[end])) end++;
  return { key: text.slice(start, end), end };
}

/**
 * Whether a SET or RESET names a key of `grammar.confirmConfigKeys`, or is a RESET of every key. A SET asks only when
 * `=` follows the key, past white space and comments: without it, the SET only shows the key's value.
 */
function configKeyAsks(
  text: string,
  reading: NonNullable<ReturnType<typeof readOperativeKeyword>>,
  grammar: SqlGrammar,
): boolean {
  const keys = grammar.confirmConfigKeys;
  if (keys === undefined || (reading.keyword !== "SET" && reading.keyword !== "RESET")) return false;
  const { key: named, end } = configKeyAfter(text, reading.end, grammar);
  if (named === "") return reading.keyword === "RESET";
  if (reading.keyword === "SET" && text[pastHiddenText(text, end, grammar)] !== "=") return false;
  const key = named.toLowerCase();
  return keys.some((entry) => {
    const wanted = entry.toLowerCase();
    return wanted.endsWith(".") ? key.startsWith(wanted) : key === wanted;
  });
}

/** One token of a parenthesised EXPLAIN option list. */
interface ExplainOptionToken {
  /** A word is upper-cased; a string is its contents; a number is the whole literal. */
  text: string;
  end: number;
  kind: "word" | "number" | "comma" | "string" | "other";
  /** For a number: the literal is an integer whose value is 0. A float, junk and a nonzero integer are not. */
  zero?: boolean;
}

/**
 * The next option-list token at or after `from` and before `limit`, or null at the closing paren.
 *
 * Strings and comments are spans, so a word written inside one is not an option: `EXPLAIN ('ANALYZE')` does not
 * execute, and `ANALYZE 'false'` is the off value rather than the word `false` somewhere later.
 */
function readExplainOptionToken(
  text: string,
  from: number,
  limit: number,
  grammar: SqlGrammar,
): ExplainOptionToken | null {
  const i = pastHiddenText(text, from, grammar);
  if (i >= limit) return null;
  if (text[i] === ",") return { text: ",", end: i + 1, kind: "comma" };
  const word = readSqlWord(text, i);
  if (word !== null) return { text: word.text, end: word.end, kind: "word" };
  if (text[i] >= "0" && text[i] <= "9") {
    const literal = readNumericLiteral(text, i, limit);
    // A digit always starts a decimal literal, so the scan advances. The max keeps a failed scan from looping.
    const end = Math.max(literal.end, i + 1);
    return { text: text.slice(i, end), end, kind: "number", zero: literal.end > i && literal.zero };
  }
  const span = readSqlSpan(text, i, grammar);
  if (span?.kind === "string") return { text: text.slice(i + 1, span.end - 1), end: span.end, kind: "string" };
  const end = span === null ? i + 1 : span.end;
  return { text: text.slice(i, end), end, kind: "other" };
}

/**
 * The index past the `)` that closes the paren at `open`, or `-1` when it never closes.
 *
 * Literals and comments are skipped whole, so a `)` inside `EXPLAIN (ANALYZE ')')` cannot end the option list.
 */
function endOfParenthesised(text: string, open: number, grammar: SqlGrammar): number {
  let depth = 0;
  let i = open;
  while (i < text.length) {
    const span = readSqlSpan(text, i, grammar);
    if (span !== null) {
      i = span.end;
      continue;
    }
    if (text[i] === "(") depth++;
    else if (text[i] === ")") {
      depth--;
      if (depth === 0) return i + 1;
    }
    i++;
  }
  return -1;
}

/**
 * Whether one option value turns ANALYZE off.
 *
 * Off is only a boolean false (`false`, `off`, `no`, `0` and their accepted prefixes) or an integer literal of
 * value 0, including the signed forms `+0` and `-0`. No value is on, and so is anything else: a nonzero literal
 * (`0x1`, `0b1`, `0o1`, `0_1`), a float, a word that only starts like a boolean, and a literal the scanner rejects.
 * Reading the leading `0` of `0x1` as the whole value is how that `DELETE` used to run with no dialog (#1863).
 */
function analyzeValueIsOff(text: string, value: ExplainOptionToken, limit: number, grammar: SqlGrammar): boolean {
  if (value.kind === "word" || value.kind === "string") return settingBooleanIsFalse(value.text);
  if (value.kind === "number") return value.zero === true;
  if (value.text !== "+" && value.text !== "-") return false;
  const number = readExplainOptionToken(text, value.end, limit, grammar);
  return number !== null && number.kind === "number" && number.zero === true;
}

/**
 * Whether a parenthesised option list enables ANALYZE.
 *
 * An option with no value is on. Any enabled `ANALYZE` executes, even when another is off, which asks rather than
 * missing a `DELETE`.
 */
function explainOptionsExecute(text: string, open: number, close: number, grammar: SqlGrammar): boolean {
  const limit = close - 1;
  let execute = false;
  let i = open + 1;
  while (i < limit) {
    const name = readExplainOptionToken(text, i, limit, grammar);
    if (name === null) break;
    i = name.end;
    if (name.kind !== "word") continue;
    const value = readExplainOptionToken(text, i, limit, grammar);
    if (value !== null && value.kind !== "comma") i = value.end;
    if (!ANALYZE_OPTIONS.has(name.text)) continue;
    if (value === null || value.kind === "comma" || !analyzeValueIsOff(text, value, limit, grammar)) execute = true;
  }
  return execute;
}

/**
 * The statement after `EXPLAIN`'s options when ANALYZE will execute it, or null when ANALYZE is absent or off.
 *
 * The legacy spelling is a run of `ANALYZE`/`ANALYSE`/`VERBOSE`. The parenthesised spelling is `EXPLAIN ( … )`.
 * Anything else — a plain `EXPLAIN`, `EXPLAIN VERBOSE`, `ANALYZE false` — only plans, and null is what tells the
 * caller not to ask.
 */
function stripExplainOptions(text: string, from: number, grammar: SqlGrammar): string | null {
  const start = pastHiddenText(text, from, grammar);
  if (text[start] === "(") {
    const close = endOfParenthesised(text, start, grammar);
    if (close < 0) return null;
    return explainOptionsExecute(text, start, close, grammar) ? text.slice(close) : null;
  }

  let at = start;
  let analyze = false;
  for (;;) {
    const wordAt = pastHiddenText(text, at, grammar);
    const word = readSqlWord(text, wordAt);
    if (word === null || !EXPLAIN_KEYWORD_OPTIONS.has(word.text)) break;
    if (ANALYZE_OPTIONS.has(word.text)) analyze = true;
    at = word.end;
  }
  return analyze ? text.slice(at) : null;
}

/**
 * Index of the first word of a CTE body after `AS [NOT] MATERIALIZED (`, or null when `afterAs` is not that shape.
 * Whitespace and comments between the words are not part of the shape; a string or any other token ends it.
 */
function cteBodyAt(text: string, afterAs: number, grammar: SqlGrammar): number | null {
  let at = pastHiddenText(text, afterAs, grammar);
  const hint = readSqlWord(text, at);
  if (hint?.text === "NOT") {
    at = pastHiddenText(text, hint.end, grammar);
    const materialized = readSqlWord(text, at);
    if (materialized?.text !== "MATERIALIZED") return null;
    at = materialized.end;
  } else if (hint?.text === "MATERIALIZED") {
    at = hint.end;
  }
  at = pastHiddenText(text, at, grammar);
  if (text[at] !== "(") return null;
  return pastHiddenText(text, at + 1, grammar);
}

/**
 * Whether `INSERT`, `DELETE` or `MERGE` opens a CTE body, or operates one that itself opens with `WITH`, read after
 * each code `AS` of `code`. The CTE lists read for bodies that open with `WITH` share where the runs of `text` close, so
 * lists nested in each other cross each run once between them.
 */
function cteBodyWrites(text: string, grammar: SqlGrammar, code: CodeWordIndex): boolean {
  const occurrences = code.occurrences("AS");
  if (occurrences.length === 0) return false;
  const runs = cteListRuns(text, grammar);
  return occurrences.some((as) => cteBodyOpensWithWrite(text, as.end, grammar, runs));
}

function cteBodyOpensWithWrite(text: string, afterAs: number, grammar: SqlGrammar, runs: CteListRuns): boolean {
  const bodyAt = cteBodyAt(text, afterAs, grammar);
  if (bodyAt === null) return false;
  const body = readSqlWord(text, bodyAt);
  if (body !== null && CTE_DATA_MODIFYING.has(body.text)) return true;
  // `WITH x AS (WITH y AS (…) DELETE …)` : the body is a statement, and the write is the
  // keyword that operates it, not the first word.
  if (body?.text !== "WITH") return false;
  const operative = readOperativeKeywordAt(text, bodyAt, grammar, runs);
  return operative !== null && CTE_DATA_MODIFYING.has(operative);
}

/**
 * Whether ONE statement's own code asks for a confirmation, read under `grammar`.
 *
 * Its own function because the caller below asks the question twice over different
 * text: the whole editor buffer, and then each fragment the multi-statement route
 * will run. Re-deriving the two keyword tests per call site is how the gate and the
 * runner drifted apart in the first place.
 *
 * Exported for the grammar-level tests in `tests/components/QuerySafetyDialog.test.tsx`, which read a row's forms
 * before any shipped row declares them; `isDangerousQuery` is the gate. It reads every form of the grammar it is
 * handed: only the gate resolves a grammar from a connection type, and the gate hands it one whose exempt forms are
 * the ones the engine's register row grants (`gateGrammar`).
 */
export function writesUnderGrammar(statement: string, grammar: SqlGrammar): boolean {
  return writesUnderExplainReading(statement, grammar, "declared");
}

/**
 * `writesUnderGrammar` with the grammar's `explainExecutesWithAnalyze` read as `explainReading` says
 * (`StatementReading`). Only the EXPLAIN chain below reads that value, so a statement whose operative keyword is not
 * EXPLAIN reads the same under both values: under `"either"` it is read once, as the declared reading reads it, and
 * only a statement whose operative keyword is EXPLAIN is read under each value, asking where either asks.
 */
function writesUnderExplainReading(
  statement: string,
  grammar: SqlGrammar,
  explainReading: StatementReading["explainReading"],
): boolean {
  let text = statement;
  let reading = readOperativeKeyword(text, grammar);
  if (explainReading === "either" && reading?.keyword === "EXPLAIN") {
    return [false, true].some((explainExecutesWithAnalyze) =>
      writesUnderGrammar(statement, { ...grammar, explainExecutesWithAnalyze }),
    );
  }

  // Under a grammar that declares `explainExecutesWithAnalyze`, EXPLAIN executes the explained statement only when
  // ANALYZE is on (`EXPLAIN ANALYZE DELETE`, `EXPLAIN (ANALYZE, BUFFERS) UPDATE`). The operative
  // keyword is EXPLAIN, which is not itself dangerous, so without this the DELETE
  // runs unconfirmed (#1863). A plain EXPLAIN, or ANALYZE set to a boolean false
  // or the integer 0, only plans: returning here, instead of falling through, is what keeps an
  // `UPDATE … SET` inside a plan from asking. The remaining text is read as its own
  // statement, so a data-modifying CTE under the EXPLAIN asks too. A wire-compatible
  // server shares this grammar. An explained statement can be an EXPLAIN in turn, so the chain is
  // followed in a loop: read one call deeper per EXPLAIN, a chain as long as the analyze
  // route accepts ran Node out of stack.
  while (reading !== null && reading.keyword === "EXPLAIN" && grammar.explainExecutesWithAnalyze === true) {
    const inner = stripExplainOptions(text, reading.end, grammar);
    if (inner === null) return false;
    text = inner;
    reading = readOperativeKeyword(text, grammar);
  }
  const keyword = reading?.keyword;

  if (
    reading !== null &&
    DANGEROUS_KEYWORDS.has(reading.keyword) &&
    !exemptFormAt(text, reading.keyword, reading.end, grammar)
  ) {
    return true;
  }

  // A keyword the dialect states executes the statement written after it (`ANALYZE DELETE FROM t`), so the write that
  // statement runs asks as it would at the head of the text. Read one level deep and only to ask: a chain of such
  // keywords is not followed, and a statement this reading leaves silent is read on by the checks below.
  if (reading !== null && executedStatementAsks(text, reading, grammar)) return true;

  // The dialect's own forms: a keyword sequence that operates the statement (`confirmForms`, and `confirmFormsWhen`
  // with its word after it), and a form found anywhere in its code. All are absent on every row that does not declare
  // them, so no other dialect's verdict moves.
  if (reading !== null && formOperates(operatingForms(grammar), reading.keyword, text, reading.end, grammar)) {
    return true;
  }
  // A session key the dialect names: SET or RESET of it changes how every later statement of the session reads.
  if (reading !== null && configKeyAsks(text, reading, grammar)) return true;
  // Every question left is about words anywhere in the code, so its code words are read once for all of them.
  const code = indexCodeWords(text, gateQuery(grammar), grammar);
  if (hasConfirmCodeForm(text, grammar, code)) return true;

  // A statement led by a control-flow word, or by a `<<label>>` no keyword reading
  // passes, does what the words AFTER it say: `BEGIN DELETE FROM emp; END;` is a procedural
  // block that deletes, and `IF @@ROWCOUNT > 0 DELETE FROM t` a batch statement that
  // does. Its own keyword is `BEGIN` or `IF`, so for these the dangerous words are looked
  // for anywhere in the statement's CODE (#1312). Before procedural bodies were a grammar
  // fact the runner cut such a block at its first `;` and the engine refused the fragment, so
  // nothing ran unasked; now the whole block runs, and the gate has to read into it.
  const labelled = keyword === undefined && text.trimStart().startsWith("<<");
  if ((labelled || (keyword !== undefined && CONTROL_FLOW_KEYWORDS.has(keyword))) && blockWrites(text, grammar, code)) {
    return true;
  }

  // A data-modifying CTE is operated by the statement after its list, so the keyword
  // test above answers for the SELECT. INSERT, DELETE and MERGE are non-reserved in
  // at least one shipped dialect, so they count only as the first word of a CTE body - right after
  // `AS (` or `AS [NOT] MATERIALIZED (` — or as the keyword that operates a body
  // which itself opens with WITH. A column or CTE of those names does not ask, nor
  // does a word in a string or a comment. The statement need not lead with WITH:
  // a parenthesised query and `CREATE TABLE … AS WITH …` carry the same body.
  // An unclosed list that leads with WITH (`WITH t AS (DELETE FROM x`) stays silent.
  // UPDATE stays the pair below. A wire-compatible server connects through the same type id
  // and shares this grammar (#1862). Whether it leads with WITH matters only where no keyword operates it.
  const unclosedWith = reading === null && readLeadingKeyword(text, grammar)?.keyword === "WITH";
  if (!unclosedWith && cteBodyWrites(text, grammar, code)) {
    return true;
  }
  const update = code.find("UPDATE");
  return update !== null && code.find("SET", update.end) !== null;
}

/**
 * What the confirmation gate reads one engine's statements with, handed to it whole, so that it never reads a type. A
 * server reader takes it from the engine's record (`readingOfRecord`), and the browser from the engine's catalog entry
 * (`readingOfEngine`):
 *
 * - `engine`: the engine's id, named only by the host defects `grantsWithoutGrammarDefect` and `analyzeStatement`'s
 *   for a reading with no grammar. The reading of no connection names none (the empty string), and it always holds a
 *   grammar, so it never raises either defect.
 * - `row`: the engine's statement language row, or null where its statements are SQL or it states no SQL text, read
 *   only through the row readers of `@/lib/db/statement-language-row`.
 * - `grammar`: the SQL grammar the engine's declaration states, or null where it states no SQL text.
 * - `grants`: the grants of the engine's record the gate reads, `GateGrants`.
 * - `explainReading`: how the grammar's `explainExecutesWithAnalyze` is read. `"declared"` reads the value the grammar
 *   declares, as the gate reads the reading of no connection and an engine whose register row reviewed a grammar
 *   declaring true. `"either"` reads an EXPLAIN under both values and asks where either asks, the only statement whose
 *   reading the value moves (`writesUnderExplainReading`), as it reads every other engine: neither value is the
 *   restrictive one,
 *   since each asks about a statement the other runs. True asks about `EXPLAIN ANALYZE DELETE`, which false reads as a
 *   plan, and false asks about `EXPLAIN UPDATE t SET x = 1`, which true reads as a plan.
 */
export interface StatementReading {
  readonly engine: string;
  readonly row: DestructiveVocabulary | null;
  readonly grammar: SqlGrammar | null;
  readonly grants: GateGrants;
  readonly explainReading: "declared" | "either";
  /** Optional sanitized connection context handed to a package confirmation reader on the server. */
  readonly connection?: ConfirmationConnection;
}

/**
 * The grants of the reading of no connection: its grammar is Studio's own no-connection grammar, not an engine's. A
 * register row reviews what an engine declares, and with no connection there is no engine and nothing declared for a
 * row to review, so this grammar is read as reviewed: Studio wrote it, as it writes the gate. It declares no exempt
 * form, so the text is read as SQL and no claim loosens the gate.
 */
const NO_CONNECTION_GRANTS: GateGrants = Object.freeze({
  reviewedGrammar: true,
  readsSqlText: true,
  confirmExemptForms: Object.freeze([]),
  decidesAlone: false,
});

/** The reading of no connection: Studio's no-connection grammar, with no row and no claim that loosens the gate. */
const NO_CONNECTION_READING: StatementReading = Object.freeze({
  engine: "",
  row: null,
  grammar: NO_CONNECTION_SQL_GRAMMAR.grammar,
  grants: NO_CONNECTION_GRANTS,
  explainReading: "declared",
});

/**
 * The reading the browser's confirmation gate reads `engine`'s statements with, `engine` a served engine of the
 * browser's catalog, or the reading of no connection for undefined, each member the entry's own, as the server's
 * reading of the record (`readingOfRecord`) takes each from the record:
 * - `row`: `engineStatementLanguageRow(engine)`, compiled from the entry's confirmation part or Studio's code row, a
 *   row that asks about every statement where the part names its package's own reader, which runs on the server only;
 * - `grammar`: the grammar of the row the entry's served SQL text composes (`sqlTextOf`), which it serves only where a
 *   register row reviewed the grammar its engine declares, and null where it
 *   serves none;
 * - `grants`: the entry's four gate grants as served, Studio's grants from the engine's register row, the exempt forms
 *   among them empty wherever no row reviewed the grammar;
 * - `explainReading`: the one the entry serves with its SQL text, and `either` where it serves none.
 * Where no grammar is served, no statement is read under a grammar: the gate asks about every statement unless the
 * entry's grants grant both that its text is not SQL and that its row decides alone, which is where the server asks
 * too, since the server reads no grammar a row did not review. An entry whose grants say a row reviewed its grammar
 * while it serves none is refused by `grantsWithoutGrammarDefect` when a statement is read.
 *
 * @throws {Error} `engineStatementLanguageRow`'s host defect.
 */
export function readingOfEngine(engine?: ClientEngine): StatementReading {
  if (engine === undefined) return NO_CONNECTION_READING;
  const { grants } = engine;
  return {
    engine: engine.id,
    row: engineStatementLanguageRow(engine),
    grammar: sqlTextOf(engine)?.grammar ?? null,
    grants: {
      reviewedGrammar: grants.reviewedGrammar,
      readsSqlText: grants.readsSqlText,
      confirmExemptForms: grants.confirmExemptForms,
      decidesAlone: grants.decidesAlone,
    },
    explainReading: engine.sqlText?.explainReading ?? "either",
  };
}

/**
 * The reading of `engine`, a record of the server's engine catalog, as every server reader of the confirmation gate
 * reads a statement: the record's statement language row, statement grammar, grants and explain reading, each the
 * record's own, so no type is read. Only the members the reading needs are taken, so this module imports nothing of
 * the catalog.
 */
export function readingOfRecord(
  engine: Pick<EngineRecord, "id" | "statementLanguageRow" | "statementGrammar" | "grants" | "explainReading">,
  connection?: ConfirmationConnection,
): StatementReading {
  return {
    engine: engine.id,
    row: engine.statementLanguageRow,
    grammar: engine.statementGrammar,
    grants: engine.grants,
    explainReading: engine.explainReading,
    ...(connection === undefined ? {} : { connection }),
  };
}

/**
 * The host defect a reader of engine `id`'s record raises where the record's grants say a register row reviewed its
 * grammar while it holds none: an engine that states no SQL text requests no grammar digest, so no row can review one
 * for it, and such a record cannot be composed. The confirmation gate, the
 * query event builder and the redactor each raise it.
 */
export function grantsWithoutGrammarDefect(id: string): string {
  return `The engine ${quoteTypeId(id)}'s record grants a grammar its register row reviewed but holds no grammar: a host defect, since an engine that states no SQL text requests no grammar digest for a row to review.`;
}

/**
 * The grammar of `reading`, read only where its grants say a register row reviewed it.
 *
 * @throws {Error} `grantsWithoutGrammarDefect(reading.engine)`, a host defect, where the reading holds no grammar.
 */
function reviewedGrammarOf(reading: StatementReading): SqlGrammar {
  if (reading.grammar === null) throw new Error(grantsWithoutGrammarDefect(reading.engine));
  return reading.grammar;
}

/**
 * The grammar the gate reads a statement under: the reading's reviewed grammar, with only the exempt forms its grants
 * grant. A form the grants leave out is read as if the declaration had not stated it, so its shared keyword asks.
 *
 * The granted forms are a deduplicated subset of the declared ones (`grantSqlText` in `@/lib/db/claim-grants`), so
 * grants as long as the declaration are the same forms, and the grammar is returned as it is, which keeps the shipped
 * grammars on their own objects and on the caches keyed by them; otherwise the gate reads a copy, made per call, which
 * is a new key for those caches. The shortcut holds for a package engine's reading too: `grantSqlText` grants a
 * deduplicated subset of the forms of the same declaration that `grammarFromFacts` (`@/lib/db/sql-grammar`) copies
 * into the record's statement grammar, so there as well grants as long as the grammar's forms are every one of them.
 * Resolution itself is left alone, because every other reader of a grammar reads it as declared.
 *
 * @throws {Error} `grantsWithoutGrammarDefect(reading.engine)`, a host defect, where the reading holds no grammar.
 */
function gateGrammar(reading: StatementReading): SqlGrammar {
  const grammar = reviewedGrammarOf(reading);
  const declared = grammar.confirmExemptForms;
  if (declared === undefined) return grammar;
  const granted = reading.grants.confirmExemptForms;
  if (granted.length === declared.length) return grammar;
  return { ...grammar, confirmExemptForms: granted };
}

/**
 * Whether part of `text` could not be read under `reading`: a run that never closes, or a line comment that holds a
 * lone carriage return (#297).
 *
 * Either one hides what the server runs. A run that never closes hides whatever is written inside it, and engines that
 * share a connection type end such a line comment in different places, so either reading of the code after it may be
 * wrong. So the gate asks about this text before it reads a keyword (`statementAsks`), and the safety dialog says that
 * is why it is asking, both through this one predicate so that the two cannot disagree.
 *
 * Only where the text IS SQL. The gate is handed whatever is in the editor, so this is handed documents, commands and
 * expressions of languages that are not SQL as well, and an escaped quote that a SQL span reader cannot resolve closes
 * perfectly in the grammar those are written in: a SQL span reader's verdict about text that is not SQL is not
 * evidence of anything, and saying "could not be read" about a document that reads fine is the false alarm the
 * dialog's notice exists to avoid. So it is false where the reading's grants grant the claim that the text is not SQL;
 * a claim they leave out is read as SQL.
 *
 * False where no register row reviewed the reading's grammar: the gate reads none of the text there, asking about
 * every statement or, where the grants grant it, answering by the row alone (`statementAsks`, step 1), so nothing is
 * reported as unreadable, as for an engine that states no SQL text, whose grammar is null.
 *
 * @throws {Error} `grantsWithoutGrammarDefect(reading.engine)`, where the grants say a row reviewed a grammar and the
 * reading holds none.
 */
export function unreadableRun(text: string, reading: StatementReading): boolean {
  if (!reading.grants.reviewedGrammar) return false;
  const grammar = reviewedGrammarOf(reading);
  if (!reading.grants.readsSqlText) return false;
  return hasUnterminatedSpan(text, grammar) || hasLoneCarriageReturnInLineComment(text, grammar);
}

/**
 * Whether part of this text could not be read on `engine`, a served engine of the browser's catalog: `unreadableRun`
 * over its reading (`readingOfEngine`), which the web editor's safety dialog reads. No connection reads as SQL.
 *
 * @throws {Error} `engineStatementLanguageRow`'s host defect.
 */
export function hasUnreadableRun(text: string, engine?: ClientEngine): boolean {
  return unreadableRun(text, readingOfEngine(engine));
}

/**
 * Detect if a query is potentially dangerous and should trigger safety analysis.
 *
 * This gates the confirmation dialog on BOTH execution paths - `use-query-execution`
 * standalone and the embedded `use-query-adapter` - so it is the last check before a
 * destructive statement runs.
 *
 * It used to re-derive the leading-keyword test with its own anchored patterns
 * (`/^\s*DROP\b/i`, …), which tolerate whitespace but not a comment, so
 * `-- cleanup\nDROP TABLE users` executed with no confirmation at all (#294) - the
 * same blindness this project has now removed from the query limiter (#275) and the
 * multi-statement route (#281). Reading the shared primitive instead means the
 * dialog and the limiter agree about where a statement starts, and a `WITH` whose CTE
 * list only precedes a write (`WITH x AS (…) DELETE FROM …`) is now recognised too.
 *
 * Text the reading cannot resolve ASKS (#297). A run that never closes hides
 * whatever is written inside it - `SELECT '\';` followed by a write is the case,
 * because the two dialect readings of `'\'` end the string in different places and
 * `spans.ts` declines to guess - so reading the code words finds nothing after it
 * and every keyword test above answers false. Every other reader in `src/lib/sql/`
 * errs toward not ACTING on such text, which is the safe direction for them (their
 * mistake is a row bound appended to a write). Here the costs are reversed: a false
 * prompt costs one click, silence costs an unconfirmed destructive statement. So
 * this predicate treats an unresolvable run as a reason to ask, and the dialog says
 * that is why it is asking rather than describing a risk it could not assess.
 *
 * The accepted cost, pinned by tests rather than left to be discovered: `spans.ts`
 * reports an undeterminable literal for any closing quote behind an ODD backslash
 * run, so a legitimate standard-conforming literal ending in a backslash prompts every time.
 * A statement whose runs all resolve does NOT prompt merely for carrying a
 * backslash. Naming the dialect narrows this further where a dialect resolves the
 * text (#292, #295): an alternative-quote literal `q'{it's}'` and an array literal `[[1,2],[3,4]]` are
 * closed runs under their own grammars and unresolvable under a reader without them.
 *
 * For a document engine and a key-value engine, whose text is not SQL, there is nothing here to read, and
 * this predicate answered false for them outright - so a key-value `FLUSHALL` or `DEL`
 * and a document `deleteMany` ran with no confirmation at all, on both execution
 * paths, while the same intent on every SQL engine asked (S8). Their vocabulary now
 * comes from `@/lib/db/destructive-commands`, one table per type read by one
 * function, and it names only what each provider can actually dispatch. The confirmations of a metrics query language
 * and of a stream read language, each stated by its provider package's language data, name nothing
 * and are the whole answer: neither has a write path (#1085 and #1088, section 2), and read
 * as SQL a metric named `update` or `delete` was a write.
 *
 * `engine` is the served engine of the connection the statement is about to run on,
 * and both call sites hold one (#292). It decides the characters the engines read
 * differently: a write written after a `#` is commented out in one dialect and the
 * statement's own code in another, and a `#` comment inside a CTE list used to
 * hide the `)` that closes it - so a `DELETE` after the list ran with no
 * confirmation at all. Omitting it reads the statement as no connection does, under
 * Studio's no-connection grammar.
 *
 * A row's claim that would spare a statement, that its vocabulary is the whole answer or that a form led by a shared
 * keyword does not ask, or that its text is not SQL, counts only where Studio grants it from the engine's register row
 * for the grammar that row reviewed, read from the grants of the engine's catalog entry. Any other such claim is read
 * as if the row had not made it: the statement is read as SQL, and the row's own vocabulary is read beside that
 * reading, so the gate asks wherever either asks. Where the engine's register row reviewed no grammar, every statement
 * asks, a read and an empty text included, unless the engine states no SQL text and its row grants its language's
 * claims (`statementAsks`, step 1).
 *
 * It is `statementAsks` over the reading of the engine's catalog entry (`readingOfEngine`): the one check the server's
 * verdict reads too, so the two cannot disagree.
 *
 * @throws {Error} `engineStatementLanguageRow`'s host defect.
 */
export function isDangerousQuery(query: string, engine?: ClientEngine): boolean {
  return statementAsks(query, readingOfEngine(engine));
}

/**
 * Whether the confirmation gate asks about `statement` under `reading`, the one check for every engine, whatever
 * serves it: `isDangerousQuery` composes it over an entry's reading, and the run routes' verdict over the reading of
 * the engine's record (`confirmationVerdict` in `@/lib/editor/statement-analysis`). In order:
 *
 * 1. Where no register row reviewed the reading's grammar, every statement asks, a read and an empty text included,
 *    before anything is read, as for an engine that states no SQL text, which requests no grammar digest for a row to
 *    review; except where the grants grant `readsSqlText: false` and the row decides alone (`rowDecidesAlone`), which
 *    the grant reader grants only to such an engine, under the statement language data its row reviewed: the row's
 *    answer is then the whole answer (`rowNamesAsked`), and no later step is reached.
 * 2. The statement is read under the gate grammar, the reading's grammar with only the exempt forms its grants grant.
 * 3. Part of the text that could not be read asks (`unreadableRun`).
 * 4. Where the text is read as SQL, an executable comment asks (`hasExecutableComment`).
 * 5. Where the row decides alone as the grants grant it (`rowDecidesAlone`), the row's answer is the whole answer.
 * 6. A write under the gate grammar asks, under the explain value the reading says.
 * 7. An operation the row names asks (`rowNamesAsked`).
 * 8. Where the grants grant the claim that the text is not SQL, it runs.
 * 9. A write in a later statement of the split asks, under the same explain reading.
 *
 * Each claim that would loosen the gate counts only as the grants grant it, and every other claim is read at its
 * restrictive value.
 *
 * @throws {Error} `grantsWithoutGrammarDefect(reading.engine)`, a host defect, where the grants say a register row
 * reviewed a grammar and the reading holds none; the run gate reads a throw as the gate asking.
 */
export function statementAsks(statement: string, reading: StatementReading): boolean {
  const { row, grants } = reading;
  if (!grants.reviewedGrammar) {
    // No grammar is read. Only an engine that states no SQL text and whose row granted, under the language data it
    // reviewed, both that its text is not SQL and that its row decides alone is answered, by its row alone.
    if (!grants.readsSqlText && rowDecidesAlone(row, grants)) return rowNamesAsked(row, statement, reading.connection);
    return true;
  }
  const grammar = gateGrammar(reading);

  // Asked FIRST because it is the only question here whose answer does not depend
  // on reading the statement: where a run never closes, every keyword test below
  // is reading text that stops early, so their `false` is "not found" rather than
  // "not there". The same holds for a line comment with a lone carriage return.
  //
  // Only where the text IS SQL, though (see `unreadableRun`). For a document or a
  // command language the keyword tests below still run: narrowing this rule is not switching the
  // gate off.
  if (unreadableRun(statement, reading)) return true;

  // An executable comment is code to the server that runs it and a comment to every keyword test below, so what it
  // holds, a write or a second statement, is read by none of them. Every dialect, as the module says. Only where the
  // text IS SQL, as for the step above: a `/*!` in a document is not a comment of any kind.
  if (grants.readsSqlText && hasExecutableComment(statement, grammar)) return true;

  // A row that is the whole answer is not read as SQL at all, and
  // the metrics query, stream read and key-value command languages' are those rows. A metrics expression can start
  // with a metric name the server's data chooses, `update`, `delete` and `drop` are legal names, and the keyword
  // test below read the tree's own selector for such a metric as a write, about text that
  // only ever reaches a query endpoint that cannot write (#1085, section 2); a stream read
  // request names a topic, which can carry those names too, and can only read it (#1088,
  // section 2); a key-value command names keys, which can be spelled like any SQL keyword, and is
  // read by its package's confirmation reader with the parser its console runs (#1089, section 5.5).
  // Which rows decide alone is a fact of the row, not a type test here, and the row decides
  // alone only where the engine's register row grants that claim.
  if (rowDecidesAlone(row, grants)) return rowNamesAsked(row, statement, reading.connection);

  if (writesUnderExplainReading(statement, grammar, reading.explainReading)) return true;

  // A row that does not decide alone is read beside the SQL reading: a document or command language's row,
  // and a row whose decides-alone claim the register row does not grant. False for no row, so
  // for every SQL engine this reads nothing.
  if (rowNamesAsked(row, statement, reading.connection)) return true;

  /*
    The editor text is not always what runs. A buffer holding more than one
    statement takes `/api/db/multi-query`, which SPLITS it and runs the fragments
    one by one, and this predicate read only the whole text - so a write in any
    fragment but the first was invisible to it: the operative keyword of
    `SELECT 1; DROP TABLE users` is SELECT.

    Measured on one shipped engine, where the entry's shape is not even hypothetical:
    `/* a /* b *\/ ; DROP TABLE s1.users; -- *\/ SELECT 1` really does drop the
    table there (that engine reads block comments flat), and the whole-text reading found
    no operative keyword at all because the first code character is the `;`.

    So the gate asks about exactly what the runner will run: the same splitter,
    under the same grammar. Only for SQL text - the multi-statement route is a SQL
    route and a `;` in a document or a key-value command separates nothing, so
    splitting there could only invent fragments to prompt about (#427).
  */
  // Where the text is not SQL, its own vocabulary decides. This used to be a bare
  // `return false`, which is why a key-value `FLUSHALL` and a document `deleteMany` ran with
  // no confirmation at all while a `DELETE FROM` on every SQL engine asked (S8). The
  // facts are the reading's row, not a type test written here: this file already
  // learned that lesson for the span rule above, and the row was read just above. A
  // text-not-SQL claim the register row does not grant is read as SQL, so its
  // statements are split and read below.
  if (!grants.readsSqlText) return false;
  return writesInLaterStatements(statement, grammar, reading.explainReading);
}

/**
 * Whether a statement of `query` other than the whole text writes under `grammar` and `explainReading`, as the
 * splitter the multi-statement route runs reads it: the last step of `statementAsks`. The text is split once, since
 * the splitter does not read the explain value.
 */
function writesInLaterStatements(
  query: string,
  grammar: SqlGrammar,
  explainReading: StatementReading["explainReading"],
): boolean {
  // One exception to "exactly what the runner will run": a procedural body is ONE
  // statement to the runner (#1312), and its operative keyword is `BEGIN`, `DECLARE` or
  // `CREATE`, none of which asks. The writes inside it are still writes, so the gate keeps
  // reading the body's own `;`-separated statements, which is what it read before bodies
  // were a fact at all. The spans and the separator lines stay the dialect's.
  const statementsInsideBodies = { ...grammar, script: { ...grammar.script, blocks: "none" as const } };
  // A statement that is the whole text, as a statement under the caret is, was read above.
  return splitStatements(query, statementsInsideBodies).some(
    (statement) => statement.sql !== query && writesUnderExplainReading(statement.sql, grammar, explainReading),
  );
}
