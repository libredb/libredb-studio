import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { compile } from "@tailwindcss/node";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Checkbox } from "@/components/ui/checkbox";

const ROOT = join(import.meta.dir, "..", "..");
const GLOBALS = join(ROOT, "src", "app", "globals.css");
/** A `dark:` utility the shadcn primitives carry: inputs, selects, outline buttons and checkboxes. */
const CANDIDATE = "dark:bg-input/30";
const SELECTOR = ".dark\\:bg-input\\/30";

/** The headers of the blocks that enclose each rule whose selector starts with `selector`, outermost first. */
function enclosingBlocks(css: string, selector: string): string[][] {
  const source = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const found: string[][] = [];
  const open: string[] = [];
  let start = 0;
  for (let index = 0; index < source.length; index++) {
    const char = source[index];
    if (char === "{") {
      const header = source.slice(start, index).trim();
      if (header.startsWith(selector)) found.push([...open, header]);
      open.push(header);
      start = index + 1;
    } else if (char === "}") {
      open.pop();
      start = index + 1;
    } else if (char === ";") {
      start = index + 1;
    }
  }
  return found;
}

/** The class Create Table gives its primary-key checkbox (src/components/CreateTableModal.tsx). */
const PRIMARY_KEY_CHECKBOX =
  "border-edge data-[state=checked]:bg-hue-yellow-tint data-[state=checked]:border-hue-yellow-tint";
const PRIMARY_KEY_FILL = '.data-\\[state\\=checked\\]\\:bg-hue-yellow-tint[data-state="checked"]';

/**
 * The selector of each rule in the utilities layer that sets `background-color` itself, in source order, whether or not a
 * media query encloses it.
 */
function backgroundRules(css: string): string[] {
  const source = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const found: string[] = [];
  const open: { header: string; background: boolean }[] = [];
  let start = 0;
  for (let index = 0; index < source.length; index++) {
    const char = source[index];
    if (char === "{") {
      open.push({ header: source.slice(start, index).trim(), background: false });
      start = index + 1;
    } else if (char === "}") {
      const block = open.pop();
      if (block?.background && open[0]?.header === "@layer utilities") found.push(block.header);
      start = index + 1;
    } else if (char === ";") {
      const declaration = source.slice(start, index).trim();
      const block = open.at(-1);
      if (block && declaration.startsWith("background-color:")) block.background = true;
      start = index + 1;
    }
  }
  return found;
}

/**
 * Standalone Studio switches themes with a `dark` class that next-themes writes on `<html>`, and Tailwind CSS 4's
 * default `dark` variant is the `prefers-color-scheme` media query. Without a class-based variant in globals.css every
 * `dark:` utility follows the operating system's colour scheme instead of the theme toggle, so the dark theme on a light
 * system draws the light inputs, selects and checkboxes, and the light theme on a dark system the dark ones.
 */
describe("standalone Studio's dark: utilities follow the theme class", () => {
  test("globals.css compiles a dark: utility under the dark class, with no colour-scheme media query", async () => {
    const compiler = await compile(readFileSync(GLOBALS, "utf8"), { base: dirname(GLOBALS), onDependency: () => {} });

    const blocks = enclosingBlocks(compiler.build([CANDIDATE]), SELECTOR);

    expect(blocks.length).toBeGreaterThan(0);
    for (const headers of blocks) {
      expect(headers.at(-1)).toBe(`${SELECTOR}:where(.dark, .dark *)`);
      expect(headers.filter((header) => header.includes("prefers-color-scheme"))).toEqual([]);
    }
  });

  /**
   * With the class-based variant a `dark:` utility applies to every dark-theme user, and one that sets the checked fill
   * comes after an instance's own `data-[state=checked]:` fill in the cascade at the same specificity (one class, one
   * attribute), so it wins: Create Table's key, nullable and unique checkboxes would paint the primary colour instead
   * of their hue.
   */
  test("a checkbox's own checked fill is the last checked background under the dark class", async () => {
    const markup = renderToStaticMarkup(createElement(Checkbox, { checked: true, className: PRIMARY_KEY_CHECKBOX }));
    const classes = /class="([^"]*)"/.exec(markup)?.[1]?.split(" ") ?? [];
    const compiler = await compile(readFileSync(GLOBALS, "utf8"), { base: dirname(GLOBALS), onDependency: () => {} });

    const checked = backgroundRules(compiler.build(classes)).filter((selector) =>
      selector.includes('[data-state="checked"]'),
    );

    expect(checked).toContain(PRIMARY_KEY_FILL);
    expect(checked.slice(checked.indexOf(PRIMARY_KEY_FILL) + 1)).toEqual([]);
  });
});
