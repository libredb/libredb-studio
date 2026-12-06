/**
 * The items a compiled completion table offers at a cursor: the one reader the browser and a package's own tests run.
 */
import type { CompiledCompletions } from "./compile";
import { commandLineItems } from "./command-line";
import { type CompletionItem, type CompletionSchemaObject, columnItems, nameItems, wordItems } from "./names";
import { readPosition } from "./positions";

/** The longest text before the cursor, in UTF-16 code units, a completion reads; past it nothing is offered. */
export const COMPLETION_MAX_TEXT = 262_144;

/**
 * What a completion answers at a cursor: the items, and `start`, the offset in the text from which the text up to the
 * cursor is replaced by an item's insert text. Where nothing is read at the cursor (no position or command matches, or
 * the cursor is past COMPLETION_MAX_TEXT) the items are empty and `start` is the cursor; a match whose offers yield no
 * item answers its own `start` with no items.
 */
export interface CompletionAnswer {
  readonly start: number;
  readonly items: readonly CompletionItem[];
}

/**
 * The items `compiled` offers at `offset` of `text`, with the editor's schema `objects`, as the completion entry's
 * docblock states. Only the text before the cursor is read.
 *
 * @throws {RangeError} Where `offset` is not an integer from 0 to the text's length.
 */
export function completionItemsAt(
  compiled: CompiledCompletions,
  text: string,
  offset: number,
  objects: readonly CompletionSchemaObject[],
): CompletionAnswer {
  if (!Number.isInteger(offset) || offset < 0 || offset > text.length) {
    throw new RangeError("The cursor offset is not an offset of the text.");
  }
  const nothing: CompletionAnswer = { start: offset, items: [] };
  if (offset > COMPLETION_MAX_TEXT) return nothing;
  const before = text.slice(0, offset);
  const { reader } = compiled;
  if (reader.kind === "command-line") {
    return commandLineItems(reader.commandLine, reader.wordLists, reader.nameLists, before, objects) ?? nothing;
  }
  const reading = readPosition(reader.tokenizer, reader.positions, before);
  if (reading === null) return nothing;
  const typed = before.slice(reading.start);
  const items = reading.position.offers.flatMap((offer) => {
    switch (offer.kind) {
      case "words":
        return wordItems(offer.list);
      case "names":
        return nameItems(offer.list, objects, typed);
      case "columns":
        return columnItems(offer.columns, offer.list, objects, typed);
    }
  });
  return { start: reading.start, items };
}
