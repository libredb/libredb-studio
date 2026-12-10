/**
 * The console entry, `@libredb/provider-sdk/console`: the JSON values a console body is read into, each number kept
 * as the text it was typed as, the console grammar and the shell word reader, each also exported by the package root.
 */
import { describe, expect, test } from "bun:test";
import * as packageRoot from "@libredb/provider-sdk";
import * as consoleEntry from "@libredb/provider-sdk/console";

describe("the console entry", () => {
  test("the console entry exports exactly its tagged JSON values, its grammar and its shell word reader, and the package root exports each by identity", () => {
    const names = Object.keys(consoleEntry).sort();
    expect(names).toEqual([
      "ConsoleRefusal",
      "INITIAL_CONSOLE_STATE",
      "INITIAL_SHELL_LINE_STATE",
      "RequestRefusal",
      "checkIntRange",
      "consoleLineStatesEqual",
      "consoleTokens",
      "exceedsUtf8Bytes",
      "hasValue",
      "isTaggedFloat",
      "isTaggedInt",
      "isTaggedObject",
      "kindOf",
      "parseConsole",
      "quoteShellWord",
      "readConsoleBody",
      "readShellCommand",
      "refusedRouteSentenceFor",
      "routePatternMatches",
      "shellLineStatesEqual",
      "shownText",
      "taggedNumber",
      "taggedReaders",
      "toJsonText",
      "tokenizeLine",
      "tokenizeShellLine",
      "utf8ByteLength",
    ]);
    for (const name of names) {
      expect({
        name,
        same: (packageRoot as Record<string, unknown>)[name] === (consoleEntry as Record<string, unknown>)[name],
      }).toEqual({ name, same: true });
    }
  });

  test("a number keeps the text it was typed as, and only taggedNumber builds a tag", () => {
    const big = consoleEntry.taggedNumber("9223372036854775807");
    const float = consoleEntry.taggedNumber("1.50e3");
    expect([consoleEntry.isTaggedInt(big), consoleEntry.isTaggedFloat(float)]).toEqual([true, true]);
    expect([consoleEntry.toJsonText(big), consoleEntry.toJsonText(float), consoleEntry.toJsonText(2)]).toEqual([
      "9223372036854775807",
      "1.50e3",
      "2.0",
    ]);
    expect(consoleEntry.isTaggedInt({ kind: "int", digits: "42" } as never)).toBe(false);
    expect([
      consoleEntry.checkIntRange(big as never, "int64"),
      consoleEntry.checkIntRange(big as never, "safe"),
    ]).toEqual([true, false]);
    expect(() => consoleEntry.taggedNumber("0x10")).toThrow("Not a JSON number literal: 0x10");
  });
});
