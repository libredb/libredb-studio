/**
 * The author-time check that an editor completion table stated as data (`editor.language.completionData`) answers
 * what the legacy completion function it replaces answers, item by item, over a corpus of cursor positions: the oracle
 * a port runs before the legacy function is deleted, so a user sees the same items before and after.
 *
 * `completionCorpus` builds the corpus: every cursor offset of each seed text, its end included. The check compiles the
 * table with the completion entry (`@libredb/provider-sdk/completion`), which is the interpreter Studio's browser runs,
 * and at each cursor reads both answers. Where either answer offers an item, the two must agree on `start`, the offset
 * the replaced text starts at, and on every item's label, insert text, kind, detail and filter text, in order. The
 * first difference at a cursor is one finding naming the text, the offset, the item's index (null for `start`) and
 * the field, with both values; an item one answer has and the other lacks is a finding of the field `item`, with each
 * side's label.
 *
 * The legacy function is the package author's own and runs in the author's test process, as it ran in the browser: a
 * function written to answer a cursor with a bounded walk of the text before it. The table side is bounded by the
 * completion entry's own bounds, so the check needs no child process.
 */
import {
  type CompletionAnswer,
  type CompletionItem,
  type CompletionSchemaObject,
  compileCompletions,
  completionItemsAt,
} from "../completion/index";
import type { EditorCompletion, EditorTokenizer } from "../manifest/manifest-types.generated";

/** One cursor of the corpus: a text and an offset into it. */
export interface CompletionCorpusEntry {
  readonly text: string;
  readonly offset: number;
}

/** A field a finding names: the answer's start, an item one side lacks, or a field of an item. */
export type CompletionFindingField = "start" | "item" | "label" | "insertText" | "kind" | "detail" | "filterText";

/** The first difference between the table's answer and the legacy answer at one cursor. */
export interface CompletionFinding {
  readonly text: string;
  readonly offset: number;
  /** The item's index, or null for the answer's start. */
  readonly index: number | null;
  readonly field: CompletionFindingField;
  /** The table's value of the field; for `item`, the label of the table's item, undefined where it has none. */
  readonly declared: unknown;
  /** The legacy function's value of the field; for `item`, the label of its item, undefined where it has none. */
  readonly legacy: unknown;
}

/** What the check reads. */
export interface DeclaredCompletionsCheckOptions {
  readonly completionData: EditorCompletion;
  readonly tokenizerData: EditorTokenizer;
  readonly corpus: readonly CompletionCorpusEntry[];
  /** The schema objects the editor holds, handed to the table; the legacy function reads its own. */
  readonly objects: readonly CompletionSchemaObject[];
  /** The legacy completion: what it offers at `offset` of `text`, in the completion entry's vocabulary of kinds. */
  readonly legacy: (text: string, offset: number) => CompletionAnswer;
}

/** Every cursor offset of each seed, from 0 to its length, in the seeds' order. */
export function completionCorpus(seeds: readonly string[]): CompletionCorpusEntry[] {
  return seeds.flatMap((text) => Array.from({ length: text.length + 1 }, (_, offset) => ({ text, offset })));
}

const ITEM_FIELDS = ["label", "insertText", "kind", "detail", "filterText"] as const;

/** The first difference between two answers at one cursor, or undefined where they agree. */
function difference(
  entry: CompletionCorpusEntry,
  declared: CompletionAnswer,
  legacy: CompletionAnswer,
): CompletionFinding | undefined {
  if (declared.items.length === 0 && legacy.items.length === 0) return undefined;
  const finding = (index: number | null, field: CompletionFindingField, mine: unknown, theirs: unknown) => ({
    text: entry.text,
    offset: entry.offset,
    index,
    field,
    declared: mine,
    legacy: theirs,
  });
  if (declared.start !== legacy.start) return finding(null, "start", declared.start, legacy.start);
  const count = Math.max(declared.items.length, legacy.items.length);
  for (let index = 0; index < count; index++) {
    const mine: CompletionItem | undefined = declared.items[index];
    const theirs: CompletionItem | undefined = legacy.items[index];
    if (mine === undefined || theirs === undefined) return finding(index, "item", mine?.label, theirs?.label);
    for (const field of ITEM_FIELDS) {
      if (mine[field] !== theirs[field]) return finding(index, field, mine[field], theirs[field]);
    }
  }
  return undefined;
}

/**
 * Every cursor of the corpus where the table's answer differs from the legacy function's, the first difference at
 * each, in the corpus's order; empty where the table answers every cursor as the legacy function does.
 *
 * @throws {TokenizerDataError | CompletionDataError} Where the tokenizer or the table is refused.
 */
export function checkDeclaredCompletions(options: DeclaredCompletionsCheckOptions): CompletionFinding[] {
  const compiled = compileCompletions(options.completionData, options.tokenizerData);
  const findings: CompletionFinding[] = [];
  for (const entry of options.corpus) {
    const declared = completionItemsAt(compiled, entry.text, entry.offset, options.objects);
    const found = difference(entry, declared, options.legacy(entry.text, entry.offset));
    if (found !== undefined) findings.push(found);
  }
  return findings;
}
