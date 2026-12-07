/**
 * A name list's spelled name of a path (`spelledName`, `@libredb/provider-sdk/completion`): the text the completion
 * inserts for an object of that path under the list, read from the items the entry offers at a cursor, so the editor
 * and every other reader of a list's spelling write one name; and no spelled name where the list has none.
 *
 * The lists are the planted statement table's `shelves` (tests/helpers/planted-completions.ts) and a planted list of
 * its own under shell-word with a prefix and a suffix. Object names are generated at run time. Text only, so every
 * platform reaches the same step.
 */
import { describe, expect, test } from "bun:test";
import {
  type CompletionSchemaObject,
  compileCompletions,
  completionItemsAt,
  spelledName,
} from "@libredb/provider-sdk/completion";
import type { EditorCompletionNameList } from "@libredb/provider-sdk/manifest";
import { generatedName, statementCompletion, statementTokenizer } from "../helpers/planted-completions";

const SHELVES = statementCompletion().nameLists?.[0] as EditorCompletionNameList;

/** The planted list with a delimited quote that escapes its close character, a backslash and a line feed. */
const ESCAPING: EditorCompletionNameList = {
  ...SHELVES,
  quote: {
    open: '"',
    close: '"',
    escapes: [
      { of: "\\", as: "\\\\" },
      { of: '"', as: '\\"' },
      { of: "\n", as: "\\n" },
    ],
  },
  join: "..",
};

/** A planted shell-word list writing every segment between a prefix and a suffix. */
const WORDS: EditorCompletionNameList = {
  name: "paths",
  objectKinds: ["shelf"],
  segments: "all",
  join: "/",
  prefix: "box://",
  suffix: "/",
  quote: "shell-word",
  label: "plain",
  kind: "folder",
};

/**
 * The insert text of every name `list` offers after the source keyword of the planted statement language, the list
 * standing in the table under the name its positions read.
 */
function offered(list: EditorCompletionNameList, objects: readonly CompletionSchemaObject[]): string[] {
  const table = { ...statementCompletion(), nameLists: [{ ...list, name: SHELVES.name }] };
  const text = "TAKE x OF ";
  return completionItemsAt(compileCompletions(table, statementTokenizer()), text, text.length, objects).items.map(
    ({ insertText }) => insertText,
  );
}

describe("a name list's spelled name", () => {
  test("a name list's spelled name of a path is the insert text its offered name carries", () => {
    const db = generatedName("db");
    const paths = [
      [db, generatedName("s")],
      [db, `${generatedName("s")}]x`],
      [db, `${generatedName("s")} "q" \\ \n`],
      [generatedName("one")],
    ];
    const objects = paths.map((path): CompletionSchemaObject => ({ name: path.at(-1) as string, kind: "shelf", path }));
    // The bracket list has no spelling of the line feed, which the other two write.
    for (const [list, count] of [
      [SHELVES, 3],
      [ESCAPING, 4],
      [WORDS, 4],
    ] as const) {
      const spelled = paths.flatMap((path) => spelledName(list, path) ?? []);
      expect(spelled).toHaveLength(count);
      expect(spelled).toEqual(offered(list, objects));
    }
    const closing = `${generatedName("s")}]x`;
    expect(spelledName(SHELVES, [db, closing])).toBe(`[${db}]::[${closing.replace("]", "]]")}]`);
    expect(spelledName(ESCAPING, ["a", 'b"\\\nc'])).toBe('"a".."b\\"\\\\\\nc"');
    expect(spelledName(WORDS, ["a", "b c"])).toBe("'box://a/b c/'");
    // A list writing one segment spells the one it chooses.
    const { join: _join, ...oneSegment } = SHELVES;
    expect(spelledName({ ...oneSegment, segments: "last" }, ["a", "b"])).toBe("[b]");
    expect(spelledName({ ...oneSegment, segments: "first" }, ["a", "b"])).toBe("[a]");
  });

  test("a name list of segments name writes the object's name, not its path", () => {
    const { name, objectKinds, quote, label: itemLabel, kind } = SHELVES;
    const byName: EditorCompletionNameList = { name, objectKinds, segments: "name", quote, label: itemLabel, kind };
    const [first, second] = [generatedName("db"), generatedName("db")];
    const label = generatedName("label");
    const closing = `${generatedName("label")}]x`;
    const lone = generatedName("lone");
    const objects: CompletionSchemaObject[] = [
      // A path whose last segment is not the name: the name is written, never a segment.
      { name: label, kind: "shelf", path: [first, `(:${label})`] },
      // The same name in another container is offered once.
      { name: label, kind: "shelf", path: [second, `(:${label})`] },
      { name: closing, kind: "shelf", path: [first, `(:${closing})`] },
      // An object with no path is written from its name too.
      { name: lone, kind: "shelf" },
    ];
    expect(offered(byName, objects)).toEqual([`[${label}]`, `[${closing.replace("]", "]]")}]`, `[${lone}]`]);
  });

  test("a path a name list cannot spell has no spelled name", () => {
    const db = generatedName("db");
    const unescaped: EditorCompletionNameList = { ...SHELVES, quote: { open: "[", close: "]", escapes: [] } };
    const cases: [string, EditorCompletionNameList, string[]][] = [
      ["a tab", SHELVES, [db, `${generatedName("s")}\t`]],
      ["a DEL", SHELVES, [db, `${generatedName("s")}\u007f`]],
      ["a NUL", ESCAPING, [db, `${generatedName("s")}\u0000`]],
      ["the close character with no escape of it", unescaped, [db, `${generatedName("s")}]`]],
      ["a lone surrogate", SHELVES, [db, `${generatedName("s")}\ud800`]],
      ["a lone surrogate in a shell word", WORDS, [db, `${generatedName("s")}\udc00`]],
      ["a carriage return in a shell word", WORDS, [db, `${generatedName("s")}\r`]],
    ];
    expect(cases.map(([name, list, path]) => [name, spelledName(list, path)])).toEqual(
      cases.map(([name]) => [name, undefined]),
    );
    // And the completion offers no name for any of them either.
    for (const [, list, path] of cases) {
      expect(offered(list, [{ name: path.at(-1) as string, kind: "shelf", path }])).toEqual([]);
    }
  });
});
