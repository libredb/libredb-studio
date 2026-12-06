/**
 * A difference list of an editor grammar stated as data (tests/fixtures/editor-grammars/): every run of code units the
 * grammar draws differently from the package's lexer over a corpus, each with the class that explains it. The pure
 * half of Studio's own difference helpers (its grammar-differences and Monaco oracle test helpers at 806261bb6), which
 * compare through the editor; here the two sides are the code units `lexer-tokens.ts` names. Oxia's helper of the same
 * name, with one more `removedBy`, `more rules`.
 *
 * - `differenceListRefusals(list, tokenNames)` names every way the list's classes and rows are malformed: a class
 *   repeated, a class with an empty lexer, grammar or why, a `removedBy` outside `REMOVED_BY`, a class no row uses, a
 *   row of a class not declared, a row whose tokens are no token names.
 * - `tokenDifferences(texts, legacy, declared)` writes every run two drawings differ on, in a list's row shape.
 * - `listedRows(list)` writes a list's rows in that shape, their classes left out.
 */

/**
 * What the first tokenizer contract lacks that would remove a class: a pattern that reads past its own match
 * (`lookahead`), more states than the schema's bound (`more states`), more rules in one state than the schema's bound
 * (`more rules`), a state that holds a word's text across lines (`word text across lines`), or nothing, the class being
 * the legacy lexer's own limit (`none`).
 */
export const REMOVED_BY = ["lookahead", "more states", "more rules", "word text across lines", "none"] as const;

/** One class of differences: what the lexer draws, what the grammar draws, why, and what would remove it. */
export interface DifferenceClass {
  readonly id: string;
  readonly lexer: string;
  readonly grammar: string;
  readonly why: string;
  readonly removedBy: (typeof REMOVED_BY)[number];
}

/** A run of code units of `text`'s line `line` drawn `legacy` by the lexer and `declared` by the grammar. */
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

/** `list`'s rows without the class each names, in the shape `tokenDifferences` writes. */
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
