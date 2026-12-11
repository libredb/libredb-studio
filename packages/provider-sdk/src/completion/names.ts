/**
 * The items a completion offers, written from a table's lists and the editor's schema objects: words, names and
 * columns, each name quoted as its list states and offered once.
 */
import { quoteShellWord } from "../console/shell-words";
import { absentReading } from "../manifest/absent-readings";
import type {
  EditorCompletionColumns,
  EditorCompletionDelimiters,
  EditorCompletionItemKind,
  EditorCompletionNameList,
  EditorCompletionQuote,
  EditorCompletionWordList,
} from "../manifest/manifest-types.generated";

import { type ArgumentQuote, insideQuote } from "./arguments";

/** One object of the editor's schema context, as the completion reads it. */
export interface CompletionSchemaObject {
  readonly name: string;
  /** The declared object kind it was listed under; an object with none is in no name list. */
  readonly kind?: string;
  /** Its segments; an object with no path, or an empty one, is written from its name. */
  readonly path?: readonly string[];
  readonly columns?: readonly { readonly name: string; readonly type: string }[];
}

/** One item a completion offers. */
export interface CompletionItem {
  readonly label: string;
  readonly insertText: string;
  readonly kind: EditorCompletionItemKind;
  readonly detail?: string;
  /** The text the editor filters the item on, stated only for a name written between delimiters. */
  readonly filterText?: string;
}

/** Whether `text` holds a lone UTF-16 surrogate. */
function hasLoneSurrogate(text: string): boolean {
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) index += 1;
      else return true;
    } else if (code >= 0xdc00 && code <= 0xdfff) return true;
  }
  return false;
}

/**
 * A segment between the quote's delimiters, each character an escape names written as the escape's text; undefined
 * where the segment holds the close character with no escape of it, which would end the quoting there, or another C0
 * control character or DEL, or a lone surrogate, which have no spelling.
 */
function delimited(segment: string, quote: EditorCompletionDelimiters): string | undefined {
  if (hasLoneSurrogate(segment)) return undefined;
  let written = quote.open;
  for (const char of segment) {
    const escape = quote.escapes.find((candidate) => candidate.of === char);
    if (escape !== undefined) written += escape.as;
    else {
      const code = char.charCodeAt(0);
      if (char === quote.close || code < 0x20 || code === 0x7f) return undefined;
      written += char;
    }
  }
  return written + quote.close;
}

/** A name written: its plain text, with no quoting, and the text inserted; undefined where it has no spelling. */
interface Written {
  readonly plain: string;
  readonly insertText: string;
}

/**
 * The name `segments` write under `quote`, between `prefix` and `suffix` and joined by `join`. Under shell-word the
 * whole plain text is one word, which `quoteShellWord` writes and which has no spelling where it holds a carriage
 * return, a NUL or a lone surrogate.
 */
function written(
  segments: readonly string[],
  quote: EditorCompletionQuote,
  join = "",
  prefix = "",
  suffix = "",
): Written | undefined {
  const plain = `${prefix}${segments.join(join)}${suffix}`;
  if (quote === "shell-word") {
    if (plain.includes("\r") || plain.includes("\u0000") || hasLoneSurrogate(plain)) return undefined;
    return { plain, insertText: quoteShellWord(plain) };
  }
  const parts: string[] = [];
  for (const segment of segments) {
    const part = delimited(segment, quote);
    if (part === undefined) return undefined;
    parts.push(part);
  }
  return { plain, insertText: `${prefix}${parts.join(join)}${suffix}` };
}

/** The item of a name written, labelled as `label` states, with its filter text under a delimited quote. */
function nameItem(
  name: Written,
  quote: EditorCompletionQuote,
  label: "plain" | "inserted",
  kind: EditorCompletionItemKind,
  detail: string | undefined,
  typed: string,
): CompletionItem {
  return {
    label: label === "inserted" ? name.insertText : name.plain,
    insertText: name.insertText,
    kind,
    ...(detail === undefined ? {} : { detail }),
    ...(quote === "shell-word" ? {} : { filterText: typed.startsWith(quote.open) ? name.insertText : name.plain }),
  };
}

/** The objects a name list reads, in the schema's order. */
const objectsOf = (list: EditorCompletionNameList, objects: readonly CompletionSchemaObject[]) =>
  objects.filter((object) => object.kind !== undefined && list.objectKinds.includes(object.kind));

/** An object's segments: its path, or its name where it has none. */
const segmentsOf = (object: CompletionSchemaObject): readonly string[] =>
  object.path !== undefined && object.path.length > 0 ? object.path : [object.name];

/** The segments of `path` a list writing path segments chooses: all of them, the first or the last. */
function chosenSegments(choice: "all" | "first" | "last", path: readonly string[]): readonly string[] {
  return choice === "all" ? path : [(choice === "first" ? path[0] : path.at(-1)) as string];
}

/**
 * The name `list` writes for `object`, written by its quote; undefined where it has no spelling. Under segments `name`
 * that is the object's own name as its one segment, never its path, so an engine whose path segments are not the names
 * a statement types (a segment qualified by the object's kind) offers the name; otherwise the segments the list
 * chooses of its path, or of its name where it has none.
 */
function objectName(list: EditorCompletionNameList, object: CompletionSchemaObject): Written | undefined {
  const segments = list.segments === "name" ? [object.name] : chosenSegments(list.segments, segmentsOf(object));
  return written(segments, list.quote, list.join, list.prefix, list.suffix);
}

/**
 * The text a completion inserts for an object of the path `segments` under `list`, written as `nameItems` writes it:
 * the segments the list chooses (all of them joined by its join, the first or the last), each written by its quote,
 * between its prefix and its suffix. Undefined where the list has no spelling of them, which `nameItems` answers by
 * offering no item for the object: a delimited quote's segment holding the close character with no escape of it,
 * another C0 control character or DEL, or a lone surrogate; a shell word holding a carriage return, a NUL or a lone
 * surrogate. `segments` is a path of at least one segment.
 *
 * @throws {Error} Where `list` writes the object's own name (segments `name`): such a list spells no path, and the
 * manifest validator refuses it as an address name list (`address-list-segments`).
 */
export function spelledName(list: EditorCompletionNameList, segments: readonly string[]): string | undefined {
  if (list.segments === "name") {
    throw new Error(`The name list "${list.name}" writes an object's own name, not a path, so it spells no path.`);
  }
  return written(chosenSegments(list.segments, segments), list.quote, list.join, list.prefix, list.suffix)?.insertText;
}

/** A word list's words, each label and insert the word itself. */
export function wordItems(list: EditorCompletionWordList): CompletionItem[] {
  return list.words.map((word) => ({
    label: word,
    insertText: word,
    kind: list.kind,
    ...(list.detail === undefined ? {} : { detail: list.detail }),
  }));
}

/** A name list's names, one item for each written name, in the schema's order; `typed` is the text being replaced. */
export function nameItems(
  list: EditorCompletionNameList,
  objects: readonly CompletionSchemaObject[],
  typed: string,
): CompletionItem[] {
  const seen = new Set<string>();
  const items: CompletionItem[] = [];
  for (const object of objectsOf(list, objects)) {
    const name = objectName(list, object);
    if (name === undefined || seen.has(name.insertText)) continue;
    seen.add(name.insertText);
    items.push(nameItem(name, list.quote, list.label, list.kind, list.detail, typed));
  }
  return items;
}

/**
 * A name list's names inside a string argument opened with `quote`: one item for each name, in the schema's order, its
 * plain text the label and that text escaped for the quote the insert text. The list's own quote is not written, since
 * the string is already open.
 */
export function argumentNameItems(
  list: EditorCompletionNameList,
  objects: readonly CompletionSchemaObject[],
  quote: ArgumentQuote,
): CompletionItem[] {
  const plain = objectsOf(list, objects).map((object) => {
    const segments = list.segments === "name" ? [object.name] : chosenSegments(list.segments, segmentsOf(object));
    return `${list.prefix ?? ""}${segments.join(list.join ?? "")}${list.suffix ?? ""}`;
  });
  return [...new Set(plain)].map((name) => ({
    label: name,
    insertText: insideQuote(name, quote),
    kind: list.kind,
    ...(list.detail === undefined ? {} : { detail: list.detail }),
  }));
}

/**
 * The columns of the objects `list` reads, each column name once, in the schema's order, those of an omitted type
 * left out; `typed` is the text being replaced.
 */
export function columnItems(
  columns: EditorCompletionColumns,
  list: EditorCompletionNameList,
  objects: readonly CompletionSchemaObject[],
  typed: string,
): CompletionItem[] {
  const omitTypes =
    columns.omitTypes ??
    absentReading("engines[].editor.language.completionData.positions[].offers[].columns.omitTypes");
  const typeDetails =
    columns.typeDetails ??
    absentReading("engines[].editor.language.completionData.positions[].offers[].columns.typeDetails");
  const seen = new Set<string>();
  const items: CompletionItem[] = [];
  for (const object of objectsOf(list, objects)) {
    for (const column of object.columns ?? []) {
      if (omitTypes.includes(column.type) || seen.has(column.name)) continue;
      seen.add(column.name);
      const name = written([column.name], columns.quote);
      if (name === undefined) continue;
      const detail = typeDetails.find((entry) => entry.type === column.type)?.detail ?? columns.detail;
      items.push(nameItem(name, columns.quote, columns.label, columns.kind, detail, typed));
    }
  }
  return items;
}
