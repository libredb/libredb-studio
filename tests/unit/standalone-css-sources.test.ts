import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, sep } from "node:path";
import { bundledPackages } from "../../scripts/bundled-set.mjs";
import { platformTimeoutMs } from "../helpers/platform-timeout";
import { sdkSchemaFile } from "../helpers/sdk-files";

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
const THEME = join(ROOT, "src", "styles", "theme.css");
const SRC = join(ROOT, "src");
const RESULTS_GRID = join(SRC, "components", "results-grid", "ResultsGridView.tsx");

/**
 * A utility (`tab-size: 913`) whose class name is written only in this file, so source detection finds it here or
 * nowhere.
 */
const TEST_ONLY_CLASS = "tab-913";
const TEST_ONLY_SELECTOR = ".tab-913";

/** The bound of each test: the compile below scans every file under src/, which the slow CI legs take seconds over. */
const COMPILE_BOUND = platformTimeoutMs(40_000);

/**
 * Compiles globals.css the way `@tailwindcss/postcss` does in the build, whose base is the repository root (the working
 * directory of `next build`): the scanner reads the files under the import's `source()` base, or under the repository
 * root when the import names none, that git does not ignore, plus the `@source` entries.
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

/** The one compile and scan the tests share. */
const compiled = compileGlobals();

/** The selector of the border utility `border-hue-<hue>/40`, as Tailwind escapes it. */
function accentSelector(accent: string): string {
  return `.${accent.replace("/", "\\/")} {`;
}

/** The hues whose `border-hue-<hue>/40` rule a compiled stylesheet holds. */
function accentHues(css: string): string[] {
  return [...css.matchAll(/^\s*\.border-hue-([a-z-]+)\\\/40 \{/gm)].map((match) => match[1]).sort();
}

/** Every `editor.language.accent` a bundled provider package's manifest states, each once. */
function bundledAccents(): string[] {
  const accents = bundledPackages(ROOT).flatMap(({ manifestFile }) => {
    const { engines } = JSON.parse(readFileSync(manifestFile, "utf8")) as {
      engines: { editor?: { language?: { accent?: string } } }[];
    };
    return engines.flatMap(({ editor }) => (editor?.language?.accent === undefined ? [] : [editor.language.accent]));
  });
  return [...new Set(accents)].sort();
}

/** The hues of the theme's `--color-hue-*` tokens whose `border-hue-<hue>/40` the SDK's manifest schema admits. */
function admittedHues(): string[] {
  const schema = JSON.parse(readFileSync(sdkSchemaFile(ROOT), "utf8")) as {
    $defs: { editorAccent: { pattern: string; maxLength: number } };
  };
  const { pattern, maxLength } = schema.$defs.editorAccent;
  const admits = new RegExp(pattern);
  const hues = [...readFileSync(THEME, "utf8").matchAll(/^\s*--color-hue-([a-z-]+):/gm)].map((match) => match[1]);
  return [...new Set(hues)]
    .filter((hue) => {
      const accent = `border-hue-${hue}/40`;
      return accent.length <= maxLength && admits.test(accent);
    })
    .sort();
}

/**
 * Source detection scanned the whole repository, so a class-like word in a test, a document or a seed file added a
 * rule to the stylesheet standalone Studio ships, and a test that listed a class name changed that stylesheet.
 */
describe("standalone Studio's stylesheet compiles only from what it ships", () => {
  test(
    "a class name written only in a test file is not emitted",
    async () => {
      const { css, compiler } = await compiled;

      expect(compiler.build([TEST_ONLY_CLASS])).toContain(`${TEST_ONLY_SELECTOR} {`);
      expect(css.includes(`${TEST_ONLY_SELECTOR} {`)).toBe(false);
    },
    COMPILE_BOUND,
  );

  test(
    "every file it scans lies under src/",
    async () => {
      const { files } = await compiled;
      const outside = files.filter((file) => relative(SRC, file).startsWith(`..${sep}`));

      expect(files.length).toBeGreaterThan(0);
      expect(outside.map((file) => relative(ROOT, file))).toEqual([]);
    },
    COMPILE_BOUND,
  );
});

/**
 * An agent answer's statement block takes its border class from the served engine's manifest
 * (`editor.language.accent`), a string no file of Studio spells, so the stylesheet names every class the SDK's schema
 * admits over the theme's hues itself.
 */
describe("the statement accents a provider manifest may state", () => {
  test(
    "every accent a bundled provider package states has a rule",
    async () => {
      const { css } = await compiled;
      const accents = bundledAccents();

      expect(accents.length).toBeGreaterThan(0);
      expect(accents.filter((accent) => !css.includes(accentSelector(accent)))).toEqual([]);
    },
    COMPILE_BOUND,
  );

  test(
    "the stylesheet names the accent of every theme hue the SDK's schema admits, and no other",
    async () => {
      // A compiler of its own, built from no scanned candidate (a build keeps every candidate an earlier build of the
      // same compiler was given), so the rules come from the stylesheet's own `@source inline`.
      const compiler = await compile(readFileSync(GLOBALS, "utf8"), { base: dirname(GLOBALS), onDependency: () => {} });
      const hues = admittedHues();

      expect(hues.length).toBeGreaterThan(0);
      expect(accentHues(compiler.build([]))).toEqual(hues);
    },
    COMPILE_BOUND,
  );
});

/** `text-text-muted` was on both icons and names no theme colour, so they silently took the colour around them (#3824). */
describe("the results grid's masking exemption icons", () => {
  test(
    "every text class they carry has a rule",
    async () => {
      const { css } = await compiled;
      const icons = [...readFileSync(RESULTS_GRID, "utf8").matchAll(/<LockOpen\b[^>]*\bclassName="([^"]*)"/g)];
      const textClasses = icons.map(([, className]) => className.split(" ").filter((name) => name.startsWith("text-")));

      // One in the desktop header and one in the narrow-screen table's, each with its colour.
      expect(textClasses.map((classes) => classes.length)).toEqual([1, 1]);
      expect(textClasses.flat().filter((name) => !css.includes(`.${name} {`))).toEqual([]);
    },
    COMPILE_BOUND,
  );
});
