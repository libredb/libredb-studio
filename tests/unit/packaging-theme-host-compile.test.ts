/**
 * An embedding host compiles the package's stylesheet in its own Tailwind CSS entry, and that compile is the only place
 * the utilities the workspace's markup names are generated: the package ships no utility rule. Tailwind's automatic
 * source detection skips `node_modules`, so the host's compile finds those class names only through what the package's
 * stylesheet tells it.
 *
 * This file stages the package the way a host installs it, `dist/styles.css` written by scripts/copy-theme.mjs beside a
 * chunk holding the class strings, and compiles the documented host entry with Tailwind's own PostCSS plugin over it,
 * with the host's folder as the base its automatic detection scans. A second host declares one of the same theme keys
 * itself, before the package's import, and keeps it. The entry it compiles is the one the documents show, line for line.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** The parts of PostCSS's tree this file reads. */
interface Declaration {
  prop: string;
  value: string;
}
interface CssRoot {
  walkDecls(visit: (decl: Declaration & { parent?: { type: string; name?: string } }) => void): void;
  walkRules(visit: (rule: CssRule) => void): void;
}
interface CssNode {
  type: string;
  name?: string;
  params?: string;
  parent?: CssNode;
}
interface CssRule extends CssNode {
  selector: string;
  walkDecls(visit: (decl: Declaration) => void): void;
}
interface PostCss {
  (plugins: unknown[]): { process(css: string, options: { from: string }): Promise<{ css: string }> };
  parse(css: string): CssRoot;
}

const ROOT = join(import.meta.dir, "..", "..");
const require = createRequire(join(ROOT, "package.json"));
const tailwindcss = require("@tailwindcss/postcss") as (options: { base: string; optimize: boolean }) => unknown;
// PostCSS is the plugin's own dependency, so it is resolved from the plugin's location rather than listed here.
const postcss = createRequire(require.resolve("@tailwindcss/postcss"))("postcss") as PostCss;

/** The shadcn/ui colour names Studio's primitives are written in; the package may map them but never set them. */
const SHADCN_NAMES = [
  "background",
  "foreground",
  "card",
  "card-foreground",
  "popover",
  "popover-foreground",
  "primary",
  "primary-foreground",
  "secondary",
  "secondary-foreground",
  "muted",
  "muted-foreground",
  "accent",
  "accent-foreground",
  "destructive",
  "destructive-foreground",
  "border",
  "input",
  "ring",
  "chart-1",
  "chart-2",
  "chart-3",
  "chart-4",
  "chart-5",
];

const PACKAGE_IMPORT = '@import "./node_modules/@libredb/studio/dist/styles.css";';

/** The documents that show the host entry, and the package's stylesheet as they import it. */
const DOCUMENTS = ["docs/EMBEDDING.md", "docs/ui/theming.md"];
const DOCUMENTED_IMPORT = '@import "@libredb/studio/styles.css";';

/** The host entry the documents show, importing the staged package by the path a host's install gives it. */
const HOST_ENTRY = [
  "@layer theme, base, xyflow, components, utilities;",
  '@import "tailwindcss";',
  PACKAGE_IMPORT,
  "@custom-variant dark (&:where(.dark, .dark *));",
  "",
].join("\n");

/** A host that owns the `primary` theme key, declared before the package's import. */
const HOST_OWN_KEY_ENTRY = [
  "@layer theme, base, xyflow, components, utilities;",
  '@import "tailwindcss";',
  "@theme { --color-primary: #ff0000; }",
  PACKAGE_IMPORT,
  "",
].join("\n");

let host: string;
let stylesheet: string;
let compiled: CssRoot;
let compiledOwnKey: CssRoot;

/** Tailwind's PostCSS plugin over `entry`, written as `name` in the host's folder. */
async function compile(name: string, entry: string): Promise<CssRoot> {
  const from = join(host, name);
  writeFileSync(from, entry);
  const result = await postcss([tailwindcss({ base: host, optimize: false })]).process(entry, { from });
  return postcss.parse(result.css);
}

/**
 * The host: its entry, its own `tailwindcss` install, and the package at `node_modules/@libredb/studio`, staged by
 * copy-theme in that folder with a chunk at the root of `dist/` naming the classes and a provider chunk under
 * `dist/providers/` naming one more.
 */
beforeAll(async () => {
  host = mkdtempSync(join(tmpdir(), "theme-host-"));
  const pkg = join(host, "node_modules", "@libredb", "studio");
  mkdirSync(join(pkg, "scripts"), { recursive: true });
  mkdirSync(join(pkg, "src", "styles"), { recursive: true });
  copyFileSync(join(ROOT, "scripts", "copy-theme.mjs"), join(pkg, "scripts", "copy-theme.mjs"));
  copyFileSync(join(ROOT, "src", "styles", "theme.css"), join(pkg, "src", "styles", "theme.css"));
  writeFileSync(join(pkg, "package.json"), '{ "name": "@libredb/studio", "private": true }\n');
  // The package's own dependencies, `@xyflow/react` among them, as its install would carry them. A junction needs no
  // privilege on Windows; on POSIX the type argument is ignored.
  symlinkSync(join(ROOT, "node_modules"), join(pkg, "node_modules"), "junction");
  symlinkSync(join(ROOT, "node_modules", "tailwindcss"), join(host, "node_modules", "tailwindcss"), "junction");

  const run = spawnSync("node", [join(pkg, "scripts", "copy-theme.mjs")], {
    cwd: pkg,
    encoding: "utf8",
    timeout: 30_000,
  });
  if (run.error) throw run.error;
  if (run.status !== 0) throw new Error(`copy-theme exited ${run.status}: ${run.stderr}`);

  writeFileSync(
    join(pkg, "dist", "workspace.mjs"),
    `export const classes = ${JSON.stringify(["text-fg-muted", "bg-canvas", "dark:bg-input/30", ...SHADCN_NAMES.map((name) => `bg-${name}`)])}.join(" ");\n`,
  );
  mkdirSync(join(pkg, "dist", "providers"));
  writeFileSync(join(pkg, "dist", "providers", "index.mjs"), 'export const classes = "bg-sunken";\n');

  stylesheet = readFileSync(join(pkg, "dist", "styles.css"), "utf8");
  compiled = await compile("app.css", HOST_ENTRY);
  compiledOwnKey = await compile("own-key.css", HOST_OWN_KEY_ENTRY);
}, 60_000);

afterAll(() => {
  if (host) rmSync(host, { recursive: true, force: true });
});

/** The lines of each `css` fence in the document at `path` that imports the package's stylesheet. */
function documentedEntries(path: string): string[][] {
  const entries: string[][] = [];
  let fence: string[] | null = null;
  for (const line of readFileSync(join(ROOT, path), "utf8").split("\n")) {
    if (fence === null) {
      if (line === "```css") fence = [];
    } else if (line === "```") {
      if (fence.includes(DOCUMENTED_IMPORT)) entries.push(fence);
      fence = null;
    } else {
      fence.push(line);
    }
  }
  return entries;
}

/** The declarations of every rule whose selector is exactly `selector`, as `property: value`. */
function declarationsOf(selector: string, css: CssRoot = compiled): string[] {
  const found: string[] = [];
  css.walkRules((rule) => {
    if (rule.selector === selector) rule.walkDecls((decl) => void found.push(`${decl.prop}: ${decl.value}`));
  });
  return found;
}

describe("the host entry the documents show", () => {
  const documented = HOST_ENTRY.trimEnd()
    .split("\n")
    .map((line) => (line === PACKAGE_IMPORT ? DOCUMENTED_IMPORT : line));
  for (const path of DOCUMENTS) {
    test(`${path} shows the entry this file compiles, with the package's specifier`, () => {
      expect(documentedEntries(path)).toEqual([documented]);
    });
  }
});

describe("a host's Tailwind CSS compile of the package's stylesheet", () => {
  test("generates the studio-token utilities the package's chunks name", () => {
    expect(declarationsOf(".text-fg-muted")).toEqual(["color: var(--studio-fg-muted)"]);
    expect(declarationsOf(".bg-canvas")).toEqual(["background-color: var(--studio-canvas)"]);
  });

  /**
   * The workspace follows a `dark` class on `<html>`, and its `dark:` utilities compile against the host's `dark`
   * variant, which Tailwind ties to the operating system's colour scheme unless the entry declares a class-based one.
   */
  test("compiles a chunk's dark: utility against the documented class-based variant, under no colour-scheme query", () => {
    const rules: { selector: string; within: string[] }[] = [];
    compiled.walkRules((rule) => {
      if (!rule.selector.startsWith(".dark\\:bg-input\\/30")) return;
      const within: string[] = [];
      for (let node = rule.parent; node; node = node.parent) {
        if (node.type === "atrule") within.push(`@${node.name} ${node.params}`);
      }
      rules.push({ selector: rule.selector, within });
    });
    expect(rules.map((rule) => rule.selector)).toEqual([".dark\\:bg-input\\/30:where(.dark, .dark *)"]);
    expect(
      rules.flatMap((rule) => rule.within).filter((condition) => condition.includes("prefers-color-scheme")),
    ).toEqual([]);
  });

  test("keeps the provider packages under dist/providers/ out of the scan", () => {
    expect(declarationsOf(".bg-sunken")).toEqual([]);
  });

  test("maps every shadcn/ui name to the host's variable, falling back to Studio's prefixed value", () => {
    const mapped = SHADCN_NAMES.map((name) => [name, declarationsOf(`.bg-${name}`)]);
    expect(mapped).toEqual(
      SHADCN_NAMES.map((name) => [name, [`background-color: var(--${name}, var(--studio-shadcn-${name}))`]]),
    );
  });

  test("keeps a theme key the host declares before the package's import, and maps the keys it does not", () => {
    expect(declarationsOf(".bg-primary", compiledOwnKey)).toEqual(["background-color: var(--color-primary)"]);
    expect(declarationsOf(".bg-popover", compiledOwnKey)).toEqual([
      "background-color: var(--popover, var(--studio-shadcn-popover))",
    ]);
  });

  test("sets no unprefixed shadcn/ui custom property, only Studio's prefixed ones", () => {
    const set: string[] = [];
    compiled.walkDecls((decl) => {
      if (decl.prop.startsWith("--")) set.push(decl.prop);
    });
    expect(set).toContain("--studio-shadcn-popover");
    expect(set.filter((property) => SHADCN_NAMES.includes(property.slice(2)))).toEqual([]);
  });

  /**
   * Tailwind and xyflow add custom properties of their own to the compiled output, so this reads the package's
   * stylesheet itself: outside its `@theme` blocks, which declare theme keys rather than set properties, every custom
   * property it sets is one of Studio's `--studio-*` names. `--radius` and the shadcn/ui names are set only by the
   * workspace's scoped style, on the workspace's own element.
   */
  test("sets no unprefixed custom property of any name in the stylesheet it ships", () => {
    const unprefixed: string[] = [];
    postcss.parse(stylesheet).walkDecls((decl) => {
      const inTheme = decl.parent?.type === "atrule" && decl.parent.name === "theme";
      if (decl.prop.startsWith("--") && !inTheme && !decl.prop.startsWith("--studio-")) unprefixed.push(decl.prop);
    });
    expect(unprefixed).toEqual([]);
  });
});
