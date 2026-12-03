/**
 * A difference list of an editor grammar stated as data (tests/fixtures/editor-grammars/): every run of code units the
 * grammar draws differently from a legacy language over a corpus, each with the class that explains it.
 *
 * - `readGrammarDifferences(file)` reads a list.
 * - `differenceListRefusals(list, tokenNames)` names every way the list's classes and rows are malformed: a class
 *   repeated, a class with an empty lexer, grammar or why, a `removedBy` outside `REMOVED_BY`, a class no row uses, a
 *   row of a class not declared, a row whose tokens are no token names.
 * - `differenceRows(texts, differences)` writes `tokenDifferences` rows (tests/helpers/monaco-oracle.ts) in a list's
 *   row shape, the text itself in place of its index, so a test compares a list's rows with what the editor draws.
 * - `listedRows(list)` writes a list's rows in that shape, their classes left out.
 */
import { readFileSync } from "node:fs";
import type { TokenDifference } from "./monaco-oracle";

/**
 * What the first tokenizer contract lacks that would remove a class: a pattern that reads past its own match
 * (`lookahead`), more states than the schema's bound (`more states`), a state that holds a word's text across lines
 * (`word text across lines`), or nothing, the class being the legacy lexer's own limit (`none`).
 */
export const REMOVED_BY = ["lookahead", "more states", "word text across lines", "none"] as const;

/** One class of differences: what the legacy lexer draws, what the grammar draws, why, and what would remove it. */
export interface DifferenceClass {
  readonly id: string;
  readonly lexer: string;
  readonly grammar: string;
  readonly why: string;
  readonly removedBy: (typeof REMOVED_BY)[number];
}

/** A run of code units of `text`'s line `line` drawn `legacy` by the legacy language and `declared` by the grammar. */
export interface DifferenceRow {
  readonly text: string;
  readonly line: number;
  readonly offset: number;
  readonly length: number;
  readonly legacy: string;
  readonly declared: string;
}

/** A difference list: its classes, and its rows in corpus order, each naming its class. */
export interface GrammarDifferences {
  readonly classes: readonly DifferenceClass[];
  readonly rows: readonly (DifferenceRow & { readonly class: string })[];
}

/** The difference list in `file`, read as JSON. */
export function readGrammarDifferences(file: string): GrammarDifferences {
  return JSON.parse(readFileSync(file, "utf8")) as GrammarDifferences;
}

/** Every way `list` is malformed, one sentence each, in class then row order; empty when it is well formed. */
export function differenceListRefusals(list: GrammarDifferences, tokenNames: readonly string[]): string[] {
  const refusals: string[] = [];
  const declared = new Set<string>();
  for (const entry of list.classes) {
    if (declared.has(entry.id)) refusals.push(`class ${entry.id} is declared twice`);
    declared.add(entry.id);
    for (const member of ["lexer", "grammar", "why"] as const) {
      if (typeof entry[member] !== "string" || entry[member].trim() === "") {
        refusals.push(`class ${entry.id} has no ${member}`);
      }
    }
    if (!(REMOVED_BY as readonly string[]).includes(entry.removedBy)) {
      refusals.push(`class ${entry.id} is removed by ${JSON.stringify(entry.removedBy)}, not one of ${REMOVED_BY}`);
    }
    if (!list.rows.some((row) => row.class === entry.id)) refusals.push(`class ${entry.id} is used by no row`);
  }
  list.rows.forEach((row, index) => {
    if (!declared.has(row.class)) refusals.push(`row ${index} names class ${row.class}, which is not declared`);
    for (const side of ["legacy", "declared"] as const) {
      if (!tokenNames.includes(row[side])) refusals.push(`row ${index}'s ${side} token ${row[side]} is no token name`);
    }
  });
  return refusals;
}

/** `differences` over `texts` as a list's rows, each naming its text by the text itself. */
export function differenceRows(texts: readonly string[], differences: readonly TokenDifference[]): DifferenceRow[] {
  return differences.map(({ text, ...row }) => {
    const source = texts[text];
    if (source === undefined) throw new Error(`a difference names text ${text}, past the ${texts.length} compared`);
    return { text: source, ...row };
  });
}

/** `list`'s rows without the class each names, in the shape `differenceRows` writes. */
export function listedRows(list: GrammarDifferences): DifferenceRow[] {
  return list.rows.map((row) => ({
    text: row.text,
    line: row.line,
    offset: row.offset,
    length: row.length,
    legacy: row.legacy,
    declared: row.declared,
  }));
}
