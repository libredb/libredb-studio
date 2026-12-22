/**
 * The documents show the package's stylesheet only as a CSS `@import` in the host's Tailwind CSS entry.
 *
 * Tailwind CSS reads the stylesheet's `@source` line, its `@theme` mapping and its layer order only in a stylesheet it
 * compiles, so a host that imports `@libredb/studio/styles.css` from JavaScript or TypeScript gets the tokens and none
 * of the utilities the workspace's markup names (tests/unit/packaging-theme-host-compile.test.ts holds what the
 * compile generates). A fenced JavaScript or TypeScript import of it, or one written in prose, is refused here.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..", "..");
const DOCUMENTS = ["docs/EMBEDDING.md", "docs/ui/theming.md"];
const SPECIFIER = "@libredb/studio/styles.css";
const CSS_IMPORT = `@import "${SPECIFIER}";`;
/** A module import of the stylesheet as JavaScript writes one: a static or side-effect import, `import()` or `require()`. */
const SCRIPT_IMPORT =
  /\bimport\s*(?:[\w{}*,\s]+from\s*)?\(?\s*["'`]@libredb\/studio\/styles\.css|\brequire\(\s*["'`]@libredb\/studio\/styles\.css/;

/** Each line naming the stylesheet, `path:line: text`, that is not a CSS `@import` of it inside a `css` fence. */
function wrongMentions(path: string): { readonly cssImports: number; readonly wrong: string[] } {
  let fence: string | null = null;
  let cssImports = 0;
  const wrong: string[] = [];
  readFileSync(join(ROOT, path), "utf8")
    .split("\n")
    .forEach((line, index) => {
      const opener = /^\s*(`{3,}|~{3,})\s*([\w-]*)/.exec(line);
      if (opener !== null) {
        fence = fence === null ? opener[2] : null;
        return;
      }
      if (!line.includes(SPECIFIER)) return;
      const where = `${path}:${index + 1}: ${line.trim()}`;
      if (fence === "css" && line.trim() === CSS_IMPORT) cssImports += 1;
      else if (fence !== null || SCRIPT_IMPORT.test(line)) wrong.push(where);
    });
  return { cssImports, wrong };
}

describe("the documents import the package's stylesheet into the host's Tailwind CSS entry", () => {
  for (const path of DOCUMENTS) {
    test(`${path} shows it as a CSS @import, never as a JavaScript or TypeScript import`, () => {
      const { cssImports, wrong } = wrongMentions(path);
      expect(wrong).toEqual([]);
      expect(cssImports).toBeGreaterThan(0);
    });
  }
});
