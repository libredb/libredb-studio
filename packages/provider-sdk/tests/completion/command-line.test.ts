/**
 * The completion entry's command line, read through the SDK's shell word reader: the planted command line's starts,
 * path words, flags not yet given, closed values and names, in the order the completion entry states
 * (tests/helpers/planted-completions.ts).
 *
 * Box names are generated at run time. Text only, so every platform reaches the same step.
 */
import { describe, expect, test } from "bun:test";
import {
  type CompletionAnswer,
  type CompletionItem,
  type CompletionSchemaObject,
  compileCompletions,
  completionItemsAt,
} from "@libredb/provider-sdk/completion";
import { commandCompletion, commandTokenizer, generatedName } from "../helpers/planted-completions";

const compiled = compileCompletions(commandCompletion(), commandTokenizer());

const box = generatedName("b");
const spaced = `${generatedName("b")} two`;
const OBJECTS: readonly CompletionSchemaObject[] = [
  { name: generatedName("n"), kind: "box", path: [box, "inner"] },
  { name: spaced, kind: "box" },
  { name: generatedName("o"), kind: "other" },
];

const at = (text: string) => completionItemsAt(compiled, text, text.length, OBJECTS);
const words = (kind: CompletionItem["kind"], labels: readonly string[]): CompletionItem[] =>
  labels.map((label) => ({ label, insertText: label, kind }));
const nothing = (text: string): CompletionAnswer => ({ start: text.length, items: [] });

describe("a command line's completion", () => {
  test("after a prompt and the lead word, the starts replace from the lead word", () => {
    const starts = words("keyword", ["acme box ls", "acme boxctl", "peek"]);
    expect(at("% acme ")).toEqual({ start: 2, items: starts });
    expect(at("% acme b")).toEqual({ start: 2, items: starts });
    expect(at("")).toEqual({ start: 0, items: starts });
    expect(at("pe")).toEqual({ start: 0, items: starts });
    // A quoted lead word is no lead word: it names no command, so nothing is offered after it.
    expect(at("'acme' ")).toEqual(nothing("'acme' "));
    expect(at("% acme -")).toEqual(nothing("% acme -"));
  });

  test("after the first path word, the next path words", () => {
    expect(at("acme boxctl ")).toEqual({ start: 12, items: words("keyword", ["list-items", "head-item"]) });
    expect(at("acme box l")).toEqual({ start: 9, items: words("keyword", ["ls"]) });
    expect(at("acme boxctl -")).toEqual(nothing("acme boxctl -"));
    expect(at("acme crate ")).toEqual(nothing("acme crate "));
  });

  test("a typed - offers the command's flags without the ones given, then the offered global flags", () => {
    const text = "acme boxctl list-items --order=asc --trace -";
    expect(at(text)).toEqual({
      start: text.length - 1,
      items: words("property", ["--box", "--max", "--format", "--zone"]),
    });
    // A quoted option is a value, never a given flag.
    const quoted = "acme peek '--lines' --";
    expect(at(quoted)).toEqual({
      start: quoted.length - 2,
      items: words("property", ["--lines", "--format", "--zone", "--trace"]),
    });
  });

  test("after a value flag with a closed set, its values", () => {
    expect(at("acme boxctl list-items --order ")).toEqual({ start: 31, items: words("value", ["asc", "desc"]) });
    expect(at("acme box ls --format j")).toEqual({ start: 21, items: words("value", ["json", "text"]) });
    // Written with =, the flag takes its value in the same word, so the next word is no value.
    expect(at("acme boxctl list-items --order=asc ")).toEqual(nothing("acme boxctl list-items --order=asc "));
    // A value flag with neither values nor names offers nothing.
    expect(at("acme boxctl list-items --max ")).toEqual(nothing("acme boxctl list-items --max "));
  });

  test("after a value flag with names, the names through quoteShellWord", () => {
    expect(at("acme boxctl head-item --box ")).toEqual({
      start: 28,
      items: [
        { label: box, insertText: box, kind: "folder" },
        { label: spaced, insertText: `'${spaced}'`, kind: "folder" },
      ],
    });
  });

  test("a typed word opening with the positional prefix offers the positional names, and nothing once a suffix follows", () => {
    const paths: CompletionItem[] = [
      { label: `box://${box}/`, insertText: `box://${box}/`, kind: "folder" },
      { label: `box://${spaced}/`, insertText: `'box://${spaced}/'`, kind: "folder" },
    ];
    expect(at("acme box ls box://")).toEqual({ start: 12, items: paths });
    expect(at("acme box ls ")).toEqual({ start: 12, items: paths });
    expect(at("peek box://b")).toEqual({ start: 5, items: paths });
    expect(at(`acme box ls box://${box}/`)).toEqual(nothing(`acme box ls box://${box}/`));
    expect(at("acme boxctl list-items box://")).toEqual(nothing("acme boxctl list-items box://"));
    expect(at("acme peek --lines box://")).toEqual(nothing("acme peek --lines box://"));
  });

  test("a typed word holding a quote offers nothing", () => {
    for (const text of ["acme box ls 'box", 'acme box ls "b', "acme box ls b\\"]) {
      expect({ text, answer: at(text) }).toEqual({ text, answer: nothing(text) });
    }
  });

  test("an unterminated quote in the head offers nothing", () => {
    expect(at("acme box ls 'x y ")).toEqual(nothing("acme box ls 'x y "));
    expect(at("acme box ls $(x) ")).toEqual(nothing("acme box ls $(x) "));
  });

  test("a value-taking global flag before the command does not name the command", () => {
    expect(at("acme --zone box box ")).toEqual({ start: 20, items: words("keyword", ["ls"]) });
    expect(at("acme --zone box ")).toEqual({
      start: 0,
      items: words("keyword", ["acme box ls", "acme boxctl", "peek"]),
    });
    expect(at("acme --zone ")).toEqual(nothing("acme --zone "));
  });

  test("a lead that leaves its prompts out strips no prompt word, and a global flag that leaves offered out is not offered", () => {
    // A lead with no prompt word and a global flag not offered among a command's flags leave the member out, its only
    // spelling of none (#3252).
    const table = commandCompletion();
    const line = table.commandLine;
    if (line?.lead === undefined) throw new Error("the planted command line states no lead");
    const { prompts: _prompts, ...lead } = line.lead;
    const globalFlags = line.globalFlags.map(({ offered: _offered, ...flag }) => flag);
    const bare = compileCompletions({ ...table, commandLine: { ...line, lead, globalFlags } }, commandTokenizer());
    const read = (text: string) => completionItemsAt(bare, text, text.length, OBJECTS);
    const starts = words("keyword", ["acme box ls", "acme boxctl", "peek"]);
    expect(read("acme ")).toEqual({ start: 0, items: starts });
    // With no prompt word, a leading % is a plain word that names no command.
    expect(read("% acme ")).toEqual(nothing("% acme "));
    expect(read("acme boxctl list-items -")).toEqual({
      start: 23,
      items: words("property", ["--box", "--order", "--max"]),
    });
  });

  test("a replaced text that would span a line offers nothing", () => {
    expect(at("acme \\\nb")).toEqual(nothing("acme \\\nb"));
    expect(at("acme box \\\nl")).toEqual({ start: 11, items: words("keyword", ["ls"]) });
  });
});
