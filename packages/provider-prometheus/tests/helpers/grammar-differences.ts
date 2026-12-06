/**
 * PromQL's editor grammar against the legacy grammar's frozen drawing, code unit by code unit, as pure data: the pure
 * half of Studio's own difference helpers (its grammar-differences and Monaco oracle test helpers at 7bb89f0f0), which
 * compare through the editor. Here the legacy side is tests/fixtures/editor-grammars/promql-legacy-tokens.json, what the
 * real Monaco editor drew in the legacy language for each corpus text, and the declared side is the SDK's tokenizer over
 * the manifest's data.
 *
 * - `legacyLineTokens(runs, text)` expands one text's recorded runs to one token name per code unit of each line.
 * - `grammarLineTokens(grammar, text)` and `exhaustedLines(grammar, texts)` read a text through the SDK's tokenizer.
 * - `tokenDifferences(texts, legacy, declared)` writes every run two drawings differ on.
 * - `differenceClassRefusals(list, tokenNames)` names every way a list of difference classes is malformed.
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

/** Every line break the editor's model splits at. */
const LINE_BREAK = /\r\n|\r|\n/;

/**
 * What the first tokenizer contract lacks that would remove a class: a token name its closed vocabulary does not hold
 * (`token vocabulary`).
 */
export const REMOVED_BY = ["token vocabulary"] as const;

/** One class of differences: the token legacy drew, the token the data draws, on which characters, why, and how often. */
export interface DifferenceClass {
  readonly id: string;
  readonly legacy: string;
  readonly declared: string;
  readonly characters: string;
  readonly why: string;
  readonly removedBy: (typeof REMOVED_BY)[number];
  readonly runs: number;
}

/** A difference list: its classes, each counted rather than listed run by run. */
export interface GrammarDifferences {
  readonly classes: readonly DifferenceClass[];
}

/** A run of code units of `text`'s line `line` drawn `legacy` by the legacy grammar and `declared` by the data. */
export interface DifferenceRow {
  readonly text: string;
  readonly line: number;
  readonly offset: number;
  readonly length: number;
  readonly legacy: string;
  readonly declared: string;
}

/** One line's recorded runs: each run's first code unit and its token name, in order. */
export type RecordedLine = readonly (readonly [number, string])[];

/** Token starts expanded to one name per code unit of a line `length` long. */
function expanded(starts: readonly (readonly [number, string])[], length: number): string[] {
  const names: string[] = [];
  starts.forEach(([start, name], index) => {
    const end = starts[index + 1]?.[0] ?? length;
    for (let offset = start; offset < end; offset++) names.push(name);
  });
  return names;
}

/** The token of each code unit of each line of `text`, as the legacy grammar drew it in the recorded `runs`. */
export function legacyLineTokens(runs: readonly RecordedLine[], text: string): string[][] {
  const lines = text.split(LINE_BREAK);
  if (lines.length !== runs.length) {
    throw new Error(`The recorded drawing has ${runs.length} lines where the text has ${lines.length}.`);
  }
  return lines.map((line, index) => expanded(runs[index] as RecordedLine, line.length));
}

/** The token of each code unit of each line of `text`, as the SDK's tokenizer draws it over `grammar`. */
export function grammarLineTokens(grammar: EditorTokenizer, text: string): string[][] {
  const compiled = compileTokenizer(grammar);
  let state: TokenizerLineState = INITIAL_TOKENIZER_STATE;
  return text.split(LINE_BREAK).map((line) => {
    const read = tokenizeEditorLine(compiled, line, state);
    state = read.state;
    return expanded(
      read.tokens.map((token) => [token.start, token.token] as const),
      line.length,
    );
  });
}

/** The lines of `texts` whose step budget the SDK's tokenizer runs out of, each text read from its first line on. */
export function exhaustedLines(grammar: EditorTokenizer, texts: readonly string[]): string[] {
  const compiled = compileTokenizer(grammar);
  return texts.flatMap((text) => {
    let state: TokenizerLineState = INITIAL_TOKENIZER_STATE;
    return text.split(LINE_BREAK).flatMap((line) => {
      const read = tokenizeEditorLine(compiled, line, state);
      state = read.state;
      return read.exhausted ? [line] : [];
    });
  });
}

/**
 * Every run of consecutive code units of `texts` that `legacy` and `declared` draw differently, one row per run of one
 * pair of token names, in text, line and offset order. Each drawing answers a text's tokens per line and code unit.
 */
export function tokenDifferences(
  texts: readonly string[],
  legacy: (text: string, index: number) => readonly (readonly string[])[],
  declared: (text: string) => readonly (readonly string[])[],
): DifferenceRow[] {
  const rows: DifferenceRow[] = [];
  texts.forEach((text, index) => {
    const right = declared(text);
    legacy(text, index).forEach((names, line) => {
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
  });
  return rows;
}

/** Every way `list` is malformed, one sentence each, in class order; empty when it is well formed. */
export function differenceClassRefusals(list: GrammarDifferences, tokenNames: readonly string[]): string[] {
  const refusals: string[] = [];
  const declared = new Set<string>();
  for (const entry of list.classes) {
    if (declared.has(entry.id)) refusals.push(`class ${entry.id} is declared twice`);
    declared.add(entry.id);
    for (const member of ["legacy", "characters", "why"] as const) {
      if (typeof entry[member] !== "string" || entry[member].trim() === "") {
        refusals.push(`class ${entry.id} has no ${member}`);
      }
    }
    if (!tokenNames.includes(entry.declared)) refusals.push(`class ${entry.id}'s ${entry.declared} is no token name`);
    if (!(REMOVED_BY as readonly string[]).includes(entry.removedBy)) {
      refusals.push(`class ${entry.id} is removed by ${JSON.stringify(entry.removedBy)}, not one of ${REMOVED_BY}`);
    }
    if (!Number.isInteger(entry.runs) || entry.runs < 1) refusals.push(`class ${entry.id} is used by no run`);
  }
  return refusals;
}
