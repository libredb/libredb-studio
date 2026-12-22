/**
 * An embedding host compiles the package's stylesheet in its own Tailwind CSS entry, and that compile is the only place
 * the utilities the workspace's markup names are generated: the package ships no utility rule. Tailwind's automatic
 * source detection skips `node_modules`, so the host's compile finds those class names only through what the package's
 * stylesheet tells it.
 *
 * This file stages the package the way a host installs it, `dist/styles.css` written by scripts/copy-theme.mjs beside a
 * chunk holding the class strings, and compiles the documented host entry with Tailwind's own PostCSS plugin over it,
 * with the host's folder as the base its automatic detection scans.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** The parts of PostCSS's tree this file reads. */
interface Declaration {
  prop: string;
  value: string;
}
interface CssRoot {
  walkDecls(visit: (decl: Declaration) => void): void;
  walkRules(visit: (rule: { selector: string; walkDecls(visit: (decl: Declaration) => void): void }) => void): void;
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
const SHADCN_NAMES =
  /^--(background|foreground|card|card-foreground|popover|popover-foreground|primary|primary-foreground|secondary|secondary-foreground|muted|muted-foreground|accent|accent-foreground|destructive|destructive-foreground|border|input|ring|chart-[1-5])$/;

/** The host entry docs/EMBEDDING.md shows, importing the staged package by the path a host's install gives it. */
const HOST_ENTRY = [
  "@layer theme, base, xyflow, components, utilities;",
  '@import "tailwindcss";',
  '@import "./node_modules/@libredb/studio/dist/styles.css";',
  "",
].join("\n");

let host: string;
let compiled: CssRoot;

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
    'export const classes = ["text-fg-muted", "bg-canvas", "bg-popover"].join(" ");\n',
  );
  mkdirSync(join(pkg, "dist", "providers"));
  writeFileSync(join(pkg, "dist", "providers", "index.mjs"), 'export const classes = "bg-sunken";\n');

  const from = join(host, "app.css");
  writeFileSync(from, HOST_ENTRY);
  const result = await postcss([tailwindcss({ base: host, optimize: false })]).process(HOST_ENTRY, { from });
  compiled = postcss.parse(result.css);
});

afterAll(() => {
  if (host) rmSync(host, { recursive: true, force: true });
});

/** The declarations of every rule whose selector is exactly `selector`, as `property: value`. */
function declarationsOf(selector: string): string[] {
  const found: string[] = [];
  compiled.walkRules((rule) => {
    if (rule.selector === selector) rule.walkDecls((decl) => void found.push(`${decl.prop}: ${decl.value}`));
  });
  return found;
}

describe("a host's Tailwind CSS compile of the package's stylesheet", () => {
  test("generates the studio-token utilities the package's chunks name", () => {
    expect(declarationsOf(".text-fg-muted")).toEqual(["color: var(--studio-fg-muted)"]);
    expect(declarationsOf(".bg-canvas")).toEqual(["background-color: var(--studio-canvas)"]);
  });

  test("keeps the provider packages under dist/providers/ out of the scan", () => {
    expect(declarationsOf(".bg-sunken")).toEqual([]);
  });

  test("maps a shadcn/ui name to the host's variable, falling back to Studio's prefixed value", () => {
    expect(declarationsOf(".bg-popover")).toEqual(["background-color: var(--popover, var(--studio-shadcn-popover))"]);
  });

  test("sets no unprefixed shadcn/ui custom property, only Studio's prefixed ones", () => {
    const set: string[] = [];
    compiled.walkDecls((decl) => {
      if (decl.prop.startsWith("--")) set.push(decl.prop);
    });
    expect(set).toContain("--studio-shadcn-popover");
    expect(set.filter((property) => SHADCN_NAMES.test(property))).toEqual([]);
  });
});
