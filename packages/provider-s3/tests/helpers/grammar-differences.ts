/**
 * The S3 command line's editor grammar against the legacy drawing, code unit by code unit, as pure data (InfluxDB's,
 * Prometheus's and etcd's difference helpers, the classes counted rather than listed run by run): the legacy side is
 * the package's lexer as the legacy tokens provider drew it, the declared side the SDK's tokenizer over the manifest's
 * data (tests/helpers/lexer-tokens.ts).
 *
 * - `tokenDifferences(texts, legacy, declared)` writes every run two drawings differ on.
 * - `differenceClassRefusals(classes, tokenNames)` names every way a list of difference classes is malformed.
 * - `lineStarts(grammar, text)` answers, per line of a text, the lexer's state and the tokenizer's state it starts in,
 *   and the lexer's tokens of the line, which a class's rule reads to say whether a run is its own.
 *
 * Each text is read line by line from the initial state, each line from the state the one before it left, its lines
 * ending at CRLF, CR or LF as the editor's model ends them.
 */
import type { EditorTokenizer } from "@libredb/provider-sdk/manifest";
import {
  compileTokenizer,
  INITIAL_TOKENIZER_STATE,
  type TokenizerLineState,
  tokenizeEditorLine,
} from "@libredb/provider-sdk/tokenizer";
import type { ShellLineState } from "@libredb/provider-sdk/console";
import { INITIAL_S3_LEX_STATE, type S3Token, tokenizeS3Line } from "../../src/console/lexer";

/** Every line break the editor's model splits at. */
const LINE_BREAK = /\r\n|\r|\n/;

/**
 * What would remove a class: a rule that reads the character after its match without taking it (`lookahead`), which
 * the tokenizer's pattern subset refuses; more rules than a state may hold (`rules per state`); more states than a
 * tokenizer may hold (`states`); or nothing the tokenizer lacks, where the lexer's own word count cap is the reading
 * that differs from the parser's (`the lexer's word cap`).
 */
export const REMOVED_BY = ["lookahead", "rules per state", "states", "the lexer's word cap"] as const;

/** One class of differences: the tokens legacy and the data draw, why, what would remove it, and how many runs. */
export interface DifferenceClass {
  readonly id: string;
  /** The token the legacy drawing gives the class's runs, or `any`. */
  readonly legacy: string;
  /** The token the data gives them, or `any`. */
  readonly declared: string;
  readonly why: string;
  readonly removedBy: (typeof REMOVED_BY)[number];
  readonly runs: number;
}

/** A run of code units of `text`'s line `line` drawn `legacy` by the legacy drawing and `declared` by the data. */
export interface DifferenceRow {
  readonly text: string;
  readonly line: number;
  readonly offset: number;
  readonly length: number;
  readonly legacy: string;
  readonly declared: string;
}

/**
 * Every run of consecutive code units of `texts` that `legacy` and `declared` draw differently, one row per run of one
 * pair of token names, in text, line and offset order. Each drawing answers a text's tokens per line and code unit.
 */
export function tokenDifferences(
  texts: readonly string[],
  legacy: (text: string) => readonly (readonly string[])[],
  declared: (text: string) => readonly (readonly string[])[],
): DifferenceRow[] {
  const rows: DifferenceRow[] = [];
  for (const text of texts) {
    const right = declared(text);
    legacy(text).forEach((names, line) => {
      const other = right[line] ?? [];
      let open: { offset: number; legacy: string; declared: string } | null = null;
      const close = (end: number) => {
        if (open !== null) rows.push({ text, line, length: end - open.offset, ...open });
        open = null;
      };
      for (let offset = 0; offset < names.length; offset++) {
        const left = names[offset] as string;
        const drawn = other[offset] ?? "missing";
        if (left === drawn) {
          close(offset);
          continue;
        }
        if (open !== null && (open.legacy !== left || open.declared !== drawn)) close(offset);
        open ??= { offset, legacy: left, declared: drawn };
      }
      close(names.length);
    });
  }
  return rows;
}

/** Every way `classes` is malformed, one sentence each, in class order; empty when it is well formed. */
export function differenceClassRefusals(classes: readonly DifferenceClass[], tokenNames: readonly string[]): string[] {
  const refusals: string[] = [];
  const declared = new Set<string>();
  for (const entry of classes) {
    if (declared.has(entry.id)) refusals.push(`class ${entry.id} is declared twice`);
    declared.add(entry.id);
    if (entry.why.trim() === "") refusals.push(`class ${entry.id} has no why`);
    if (entry.declared !== "any" && !tokenNames.includes(entry.declared)) {
      refusals.push(`class ${entry.id}'s ${entry.declared} is no token name`);
    }
    if (!(REMOVED_BY as readonly string[]).includes(entry.removedBy)) {
      refusals.push(`class ${entry.id} is removed by ${JSON.stringify(entry.removedBy)}, not one of ${REMOVED_BY}`);
    }
    if (!Number.isInteger(entry.runs) || entry.runs < 1) refusals.push(`class ${entry.id} is used by no run`);
  }
  return refusals;
}

/** Where one line of a text starts for each reader, and the lexer's tokens of it. */
export interface LineStart {
  readonly line: string;
  readonly lexer: ShellLineState;
  readonly tokens: readonly S3Token[];
  /** The tokenizer's state at the line's start, its main and nested state named. */
  readonly grammar: { readonly main: string; readonly nested: string | null };
}

/** Each line of `text` with the state each reader starts it in and the lexer's tokens of it. */
export function lineStarts(grammar: EditorTokenizer, text: string): LineStart[] {
  const compiled = compileTokenizer(grammar);
  const name = (index: number | null) => (index === null ? null : (grammar.states[index]?.name as string));
  let lexer = INITIAL_S3_LEX_STATE;
  let state: TokenizerLineState = INITIAL_TOKENIZER_STATE;
  return text.split(LINE_BREAK).map((line) => {
    const read = tokenizeS3Line(line, lexer);
    const start: LineStart = {
      line,
      lexer,
      tokens: read.tokens,
      grammar: { main: name(state.main) as string, nested: name(state.nested) },
    };
    lexer = read.state;
    state = tokenizeEditorLine(compiled, line, state).state;
    return start;
  });
}
