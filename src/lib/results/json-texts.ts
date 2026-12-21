import type { QueryResult } from "@/lib/types";

/**
 * The engine's own text of a result's JSON documents, in the browser.
 *
 * A document crosses HTTP parsed, and a parse cannot hold every number an engine can: an integer past 2^53 arrives as
 * its digits in a string, and a number of more digits than a double keeps arrives rounded. Studio's server answers the
 * engine's text of each such document beside the rows (`QueryResult.jsonTexts`), and here it is kept by the document
 * itself. So it goes where the document goes, through a sort, a filter or a page appended, and no further: a masked or
 * an edited cell is another value, which has none.
 *
 * The module imports nothing but types, so the VS Code extension's results webview can bundle it.
 */
const texts = new WeakMap<object, string>();

/**
 * A number's source text in `JSON`, typed as the read below uses it: TypeScript's ES2026 library types a reviver's
 * `source` as optional, though every number this reviver is called with has one, and the VS Code extension type-checks
 * this module against ES2024, which declares neither that `source` nor `JSON.rawJSON`.
 */
const json = JSON as unknown as {
  parse(text: string, reviver: (key: string, value: unknown, context: { readonly source: string }) => unknown): unknown;
  rawJSON(text: string): unknown;
};

/** `result` as a tab holds it: each of its texts kept by the document it is of, and the list taken off. */
export function keepJsonTexts(result: QueryResult): QueryResult {
  const { jsonTexts = [], ...rest } = result;
  for (const { row, column, text } of jsonTexts) {
    const cell = result.rows[row]?.[result.fields[column]];
    if (typeof cell === "object" && cell !== null) texts.set(cell, text);
  }
  return rest;
}

/** The text the engine sent `value` as, where it is a document one was kept for. */
export function engineText(value: unknown): string | undefined {
  return texts.get(value as object);
}

/**
 * The document `value` written from the engine's text, its numbers as the engine wrote them, or undefined where no text
 * was kept for it.
 *
 * On one line, as the grid draws and a file holds every document, it is the text without the spaces between its tokens,
 * so the keys stay in the engine's order and a key the text repeats stays, where `JSON.stringify` of the parse puts a
 * key such as `"10"` first and keeps the last of a repeated key. A print made that way took 0.7 to 1.4 times as long as
 * `JSON.stringify` of the document, and the read below 1.7 to 9 times as long (Node 24, 2026-12-17). Only the indented
 * print and a text in which a backslash comes before a `u` or a `/`, a test that catches every escape `JSON.stringify`
 * would not write, take that read, and print as `JSON.stringify` does.
 *
 * Where either fails, the engine's text is answered as it is: the read in a browser that has no `JSON.rawJSON` (Chrome
 * before 114, Firefox before 135, Safari before 18.4), the print of a string of millions of escapes, for which V8, the
 * engine of Chrome and Node, runs out of stack for the regular expression, or a text that is no JSON, a package's
 * defect. Each is the same document in the engine's spacing.
 */
export function exactJson(value: unknown, indent = 0): string | undefined {
  const text = engineText(value);
  if (text === undefined) return undefined;
  try {
    if (indent === 0 && !/\\[u/]/.test(text)) return text.replace(/("[^"\\]*(?:\\.[^"\\]*)*")|\s+/g, "$1");
    const exact = json.parse(text, (_key, part, { source }) =>
      typeof part === "number" ? json.rawJSON(source) : part,
    );
    return JSON.stringify(exact, null, indent);
  } catch {
    return text;
  }
}
