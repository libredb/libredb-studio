/**
 * The documents show the package's stylesheet only as a CSS `@import` in the host's Tailwind CSS entry.
 *
 * Tailwind CSS reads the stylesheet's `@source` line, its `@theme` mapping and its layer order only in a stylesheet it
 * compiles, so a host that imports `@libredb/studio/styles.css` from JavaScript or TypeScript gets the tokens and none
 * of the utilities the workspace's markup names (tests/unit/packaging-theme-host-compile.test.ts holds what the
 * compile generates). A fenced JavaScript or TypeScript import of it, or one written as code in prose, is refused here.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..", "..");
const DOCUMENTS = ["docs/EMBEDDING.md", "docs/ui/theming.md"];
const SPECIFIER = "@libredb/studio/styles.css";
const CSS_IMPORT = `@import "${SPECIFIER}";`;
/**
 * A module import of the stylesheet as JavaScript writes one: a static or side-effect import, `import()` or `require()`.
 * A CSS `@import` is not one, and a backtick after a bare `import` is prose naming the specifier, not code.
 */
const SCRIPT_IMPORT =
  /(?<!@)\bimport\s*(?:[\w{}*,\s]+from\s*)?["']@libredb\/studio\/styles\.css|(?<!@)\bimport\s*\(\s*["'`]@libredb\/studio\/styles\.css|\brequire\(\s*["'`]@libredb\/studio\/styles\.css/;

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

/**
 * What the pattern refuses and allows, line by line: a CSS `@import` written inline and the verb "import" before the
 * specifier in backticks are prose a document may use; every module import JavaScript writes is refused.
 */
describe("the script import pattern", () => {
  const allowed = [
    'Write `@import "@libredb/studio/styles.css";` after the Tailwind import.',
    "A host must import `@libredb/studio/styles.css` in its Tailwind CSS entry.",
    '@import "@libredb/studio/styles.css";',
  ];
  const refused = [
    'import "@libredb/studio/styles.css";',
    "import '@libredb/studio/styles.css';",
    'import styles from "@libredb/studio/styles.css";',
    'import { classes } from "@libredb/studio/styles.css";',
    'await import("@libredb/studio/styles.css");',
    'require("@libredb/studio/styles.css");',
  ];

  test("allows a CSS @import written inline and the plain verb", () => {
    expect(allowed.filter((line) => SCRIPT_IMPORT.test(line))).toEqual([]);
  });

  test("refuses a static, side-effect, dynamic or CommonJS import", () => {
    expect(refused.filter((line) => !SCRIPT_IMPORT.test(line))).toEqual([]);
  });
});

describe("the documents import the package's stylesheet into the host's Tailwind CSS entry", () => {
  for (const path of DOCUMENTS) {
    test(`${path} shows it as a CSS @import, never as a JavaScript or TypeScript import`, () => {
      const { cssImports, wrong } = wrongMentions(path);
      expect(wrong).toEqual([]);
      expect(cssImports).toBeGreaterThan(0);
    });
  }
});
