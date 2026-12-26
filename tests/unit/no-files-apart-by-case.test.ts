/**
 * No two tracked files are told apart by letter case alone, because the file systems of Windows and macOS do not tell
 * them apart.
 *
 * An import leaves a module's extension out and `.ts` is tried before `.tsx`, so with `Turn.tsx` beside `turn.ts` an
 * import of `./Turn` opens `turn.ts` there. The pull request checks build on Linux, where the two are different files,
 * so this is the check that sees it before the release's Windows and macOS builds do.
 */
import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { trackedFiles } from "../helpers/repo-text-scope";

const ROOT = resolve(import.meta.dir, "../..");
const MODULE_EXTENSION = /(?:\.d)?\.[cm]?[jt]sx?$/;

/** The files of each name that is spelled in more than one way, a module's name being its path without the extension. */
function apartByCaseAlone(files: readonly string[]): string[][] {
  const nameOf = (file: string) => file.replace(MODULE_EXTENSION, "");
  const byName = Map.groupBy(files, (file) => nameOf(file).toLowerCase());
  return [...byName.values()].filter((group) => new Set(group.map(nameOf)).size > 1);
}

describe("file names where letter case is ignored", () => {
  test("no two tracked files differ by letter case alone", () => {
    expect(apartByCaseAlone(trackedFiles(ROOT)), "give one of the two another name").toEqual([]);
  });

  test("the scan reads a module by the name an import gives it, and every other file by its path", () => {
    const apart = [
      ["src/agent/Turn.tsx", "src/agent/turn.ts"],
      ["src/agent/Copy.ts", "src/agent/copy.ts"],
      ["assets/Logo.svg", "assets/logo.svg"],
    ];
    const fine = [
      "src/agent/fold.ts",
      "src/agent/fold.css",
      "src/view/turn-types.ts",
      "src/other/Turn.tsx",
      "assets/copy.svg",
    ];
    expect(apartByCaseAlone([...fine, ...apart.flat()])).toEqual(apart);
  });
});
