/**
 * Where the cursor stands in a call's arguments, read from the text before it, as the completion entry's docblock
 * states for a table's `arguments`: one left-to-right read of strings, comments and brackets, the same for every
 * language that states the member, since a string inside a call is one nested tokenizer state that names neither the
 * call nor the argument it is in.
 */

/** A quote a string argument opens with. */
export type ArgumentQuote = '"' | "'" | "`";

/** What the text before the cursor leaves open at its end. */
export type ArgumentReading =
  /** Outside every string and comment, so the table's positions are read. */
  | { readonly kind: "code" }
  | { readonly kind: "comment" }
  /**
   * In a string: the quote it opened with, the offset after it, and the innermost call it is written in, the empty
   * text where it is in no call's parentheses, with the argument's place from 0.
   */
  | {
      readonly kind: "string";
      readonly quote: ArgumentQuote;
      readonly start: number;
      readonly call: string;
      readonly argument: number;
    };

const WORD = /[A-Za-z_][A-Za-z0-9_]*/y;

/** Reads `before`, the text before the cursor. */
export function readArgument(before: string): ArgumentReading {
  const open: { readonly call: string; argument: number }[] = [];
  let word = "";
  let index = 0;
  while (index < before.length) {
    const char = before.charAt(index);
    if (before.startsWith("//", index) || before.startsWith("/*", index)) {
      const line = before.startsWith("//", index);
      const end = before.indexOf(line ? "\n" : "*/", index + 2);
      if (end < 0) return { kind: "comment" };
      index = line ? end : end + 2;
      continue;
    }
    if (char === '"' || char === "'" || char === "`") {
      const start = index + 1;
      index = start;
      while (index < before.length && before.charAt(index) !== char) index += before.charAt(index) === "\\" ? 2 : 1;
      if (index >= before.length) {
        const { call, argument } = open.at(-1) ?? { call: "", argument: 0 };
        return { kind: "string", quote: char, start, call, argument };
      }
      word = "";
      index += 1;
      continue;
    }
    WORD.lastIndex = index;
    const read = WORD.exec(before)?.[0];
    if (read !== undefined) {
      word = read;
      index += read.length;
      continue;
    }
    if (char === "(" || char === "[" || char === "{") open.push({ call: char === "(" ? word : "", argument: 0 });
    else if (char === ")" || char === "]" || char === "}") open.pop();
    else if (char === ",") {
      const innermost = open.at(-1);
      if (innermost !== undefined) innermost.argument += 1;
    }
    if (!/\s/.test(char)) word = "";
    index += 1;
  }
  return { kind: "code" };
}

/**
 * `text` as the inside of a string in `quote`, so it reads back as the same text: a backslash, the quote, a line feed
 * and a carriage return escaped, and between backticks a dollar sign too, which would open a substitution there.
 */
export function insideQuote(text: string, quote: ArgumentQuote): string {
  return text.replace(/[\\"'`$\n\r]/g, (char) => {
    if (char === "\n") return "\\n";
    if (char === "\r") return "\\r";
    return char === "\\" || char === quote || (char === "$" && quote === "`") ? `\\${char}` : char;
  });
}
