import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, sep } from "node:path";

/** The part of `@tailwindcss/node` this file calls. */
interface Compiler {
  root: "none" | { base: string; pattern: string } | null;
  sources: { base: string; pattern: string; negated: boolean }[];
  build(candidates: string[]): string;
}

/** The part of `@tailwindcss/oxide` this file calls. */
interface Scanner {
  files: string[];
  scan(): string[];
}

const ROOT = join(import.meta.dir, "..", "..");
const require = createRequire(join(ROOT, "package.json"));
// Tailwind's compiler and scanner are the PostCSS plugin's own dependencies, so they are resolved from the plugin's location.
const pluginRequire = createRequire(require.resolve("@tailwindcss/postcss"));
const { compile } = pluginRequire("@tailwindcss/node") as {
  compile(css: string, options: { base: string; onDependency: (path: string) => void }): Promise<Compiler>;
};
const { Scanner } = pluginRequire("@tailwindcss/oxide") as {
  Scanner: new (options: { sources: { base: string; pattern: string; negated: boolean }[] }) => Scanner;
};
const GLOBALS = join(ROOT, "src", "app", "globals.css");

/**
 * A utility (`tab-size: 913`) whose class name is written only in this file, so automatic source detection finds it
 * here or nowhere.
 */
const TEST_ONLY_CLASS = "tab-913";
const TEST_ONLY_SELECTOR = ".tab-913";

/**
 * The folders that hold no markup of standalone Studio and whose class-like words each added rules to its stylesheet:
 * the tests, the end-to-end specs, the documents, the research papers, the database seeds and the VS Code extension,
 * whose webview compiles its own stylesheet.
 */
const EXCLUDED = ["tests", "e2e", "docs", "research", "docker", "vscode-extension"];

/**
 * Compiles globals.css the way `@tailwindcss/postcss` does in the build, whose base is the repository root (the working
 * directory of `next build`): with no `source()` on the Tailwind import the scanner reads every file under the base
 * that git does not ignore, less the `@source not` folders.
 */
async function compileGlobals(): Promise<{ css: string; files: string[]; compiler: Compiler }> {
  const compiler = await compile(readFileSync(GLOBALS, "utf8"), { base: dirname(GLOBALS), onDependency: () => {} });
  const root =
    compiler.root === "none"
      ? []
      : compiler.root === null
        ? [{ base: ROOT, pattern: "**/*", negated: false }]
        : [{ ...compiler.root, negated: false }];
  const scanner = new Scanner({ sources: [...root, ...compiler.sources] });
  const css = compiler.build(scanner.scan());
  return { css, files: scanner.files, compiler };
}

/**
 * Automatic source detection scans the whole repository, so a class-like word in a test, a document or a seed file
 * added a rule to the stylesheet standalone Studio ships, and a test that lists a class name changed that stylesheet.
 */
describe("standalone Studio's stylesheet compiles only from shipped markup", () => {
  test("a class name written only in a test file is not emitted", async () => {
    const { css, compiler } = await compileGlobals();

    expect(compiler.build([TEST_ONLY_CLASS])).toContain(`${TEST_ONLY_SELECTOR} {`);
    expect(css.includes(`${TEST_ONLY_SELECTOR} {`)).toBe(false);
  });

  test("no file under the excluded folders is a source", async () => {
    const { files } = await compileGlobals();
    const sources = new Set(files.map((file) => relative(ROOT, file).split(sep)[0]));

    expect(sources.has("src")).toBe(true);
    expect([...sources].filter((folder) => EXCLUDED.includes(folder))).toEqual([]);
  });
});
