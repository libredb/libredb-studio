/**
 * What a command line offers at the cursor, read through the SDK's shell word reader, as the completion entry's
 * docblock states: the word being typed, the command the plain words before it name, and the items in the stated
 * order.
 */
import { readShellCommand, type ShellWord } from "../console/shell-words";
import type {
  EditorCompletionCommand,
  EditorCompletionFlag,
  EditorCompletionNameList,
  EditorCompletionWordList,
} from "../manifest/manifest-types.generated";
import type { ComposedCompletionCommandLine } from "./compose";
import { type CompletionItem, type CompletionSchemaObject, nameItems, wordItems } from "./names";

const LINE_BREAK = /\r\n|\r|\n/;

/** A global flag of a composed command line. */
type GlobalFlag = ComposedCompletionCommandLine["globalFlags"][number];

/** What a command line answers: the offset its items replace from, and the items. */
interface CommandLineAnswer {
  readonly start: number;
  readonly items: readonly CompletionItem[];
}

/**
 * An option word: it begins with `-`, is longer than `-` alone, and the source characters that spell its name, up to
 * and including its first `=`, stand in `head` unquoted and unescaped, so `'--x'` and `\--x` are values.
 */
function isOption(word: ShellWord, head: string): boolean {
  if (word.text.length < 2 || !word.text.startsWith("-")) return false;
  const line = head.split(LINE_BREAK)[word.line - 1] ?? "";
  const equals = word.text.indexOf("=");
  const length = equals < 0 ? word.text.length : equals + 1;
  return line.slice(word.column, word.column + length) === word.text.slice(0, length);
}

/** The offset in `text` of a word's 1-based line and 0-based column. */
function offsetOf(text: string, word: ShellWord): number {
  let offset = 0;
  for (let line = 1; line < word.line; line++) {
    const rest = text.slice(offset);
    const found = LINE_BREAK.exec(rest);
    offset = found === null ? text.length : offset + found.index + found[0].length;
  }
  return offset + word.column;
}

const plainItems = (labels: readonly string[], kind: CompletionItem["kind"]): CompletionItem[] =>
  labels.map((label) => ({ label, insertText: label, kind }));

/**
 * The items `line`, a command line composed (`composeCompletionData`), offers at the end of `before`, the text before
 * the cursor; null where it offers nothing. `wordLists` and `nameLists` are the table's lists by name.
 */
export function commandLineItems(
  line: ComposedCompletionCommandLine,
  wordLists: ReadonlyMap<string, EditorCompletionWordList>,
  nameLists: ReadonlyMap<string, EditorCompletionNameList>,
  before: string,
  objects: readonly CompletionSchemaObject[],
): CommandLineAnswer | null {
  const typed = /[^ \t\r\n]*$/.exec(before)?.[0] ?? "";
  let start = before.length - typed.length;
  // A word being typed inside quotes or after an escape is the user's own spelling.
  if (/['"\\]/.test(typed)) return null;
  const head = before.slice(0, start);
  const reading = readShellCommand(head);
  if (!reading.ok) return null;
  let words = reading.words;
  const leading = words[0];
  if (leading !== undefined && !leading.quoted && line.lead?.prompts.includes(leading.text)) words = words.slice(1);
  const leadWord = words[0] !== undefined && !words[0].quoted && words[0].text === line.lead?.word ? words[0] : null;
  if (leadWord !== null) words = words.slice(1);

  const globalOf = (name: string): GlobalFlag | undefined => line.globalFlags.find((flag) => flag.name === name);
  const plain: string[] = [];
  for (let index = 0; index < words.length; index++) {
    const word = words[index] as ShellWord;
    if (!isOption(word, head)) plain.push(word.text);
    else if (globalOf(word.text)?.takesValue === true) index += 1;
  }
  const command: EditorCompletionCommand | undefined = line.commands.find(({ path }) =>
    path.every((word, index) => plain[index] === word),
  );
  const previous = words.at(-1);
  const flagOf = (name: string): EditorCompletionFlag | GlobalFlag | undefined =>
    globalOf(name) ?? command?.flags.find((flag) => flag.name === name);
  const named =
    previous !== undefined && isOption(previous, head) && !previous.text.includes("=")
      ? flagOf(previous.text)
      : undefined;
  const valueFlag = named?.takesValue === true ? named : undefined;

  let items: CompletionItem[];
  const positionalPrefix = line.commands
    .flatMap((entry) => (entry.positional === undefined ? [] : [nameLists.get(entry.positional)]))
    .find((list) => list?.prefix !== undefined && typed.startsWith(list.prefix));
  if (positionalPrefix !== undefined) {
    // A word opening with a positional list's prefix is that positional, offered only where the command takes it.
    const prefix = positionalPrefix.prefix as string;
    const suffix = positionalPrefix.suffix;
    const own = command?.positional === undefined ? undefined : nameLists.get(command.positional);
    const suffixTyped = suffix !== undefined && typed.slice(prefix.length).includes(suffix);
    items = valueFlag === undefined && own?.prefix === prefix && !suffixTyped ? nameItems(own, objects, typed) : [];
  } else if (valueFlag !== undefined) {
    if (valueFlag.values !== undefined) items = plainItems(valueFlag.values, "value");
    else if (valueFlag.names !== undefined)
      items = nameItems(nameLists.get(valueFlag.names) as EditorCompletionNameList, objects, typed);
    else items = [];
  } else if (plain.length === 0) {
    if (typed.startsWith("-")) items = [];
    else {
      if (leadWord !== null) start = offsetOf(head, leadWord);
      items = wordItems(wordLists.get(line.starts) as EditorCompletionWordList);
    }
  } else if (command === undefined) {
    const next = line.commands
      .filter((entry) => entry.path.length > plain.length && plain.every((word, index) => entry.path[index] === word))
      .map((entry) => entry.path[plain.length] as string);
    items = typed.startsWith("-") ? [] : plainItems([...new Set(next)], "keyword");
  } else if (typed.startsWith("-")) {
    const given = new Set(words.filter((word) => isOption(word, head)).map((word) => word.text.split("=")[0]));
    const offered = [
      ...command.flags.map((flag) => flag.name),
      ...line.globalFlags.filter((flag) => flag.offered).map((flag) => flag.name),
    ];
    items = plainItems(
      offered.filter((name) => !given.has(name)),
      "property",
    );
  } else if (command.positional !== undefined) {
    items = nameItems(nameLists.get(command.positional) as EditorCompletionNameList, objects, typed);
  } else items = [];
  // The replaced text is one line: a lead word a backslash-newline split from the cursor is left as it is.
  if (items.length === 0 || LINE_BREAK.test(before.slice(start))) return null;
  return { start, items };
}
