import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join, sep } from "node:path";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  contested,
  mergedClasses,
  outranked,
  PRIMITIVE_FILES,
  PRIMITIVE_NAMES,
  primitiveUses,
  uiFilesWithDarkRules,
} from "../helpers/primitive-uses";

/** The part of `@tailwindcss/node` this file calls. */
interface Compiler {
  build(candidates: string[]): string;
}

const ROOT = join(import.meta.dir, "..", "..");
const require = createRequire(join(ROOT, "package.json"));
// Tailwind's compiler is the PostCSS plugin's own dependency, so it is resolved from the plugin's location.
const { compile } = createRequire(require.resolve("@tailwindcss/postcss"))("@tailwindcss/node") as {
  compile(css: string, options: { base: string; onDependency: (path: string) => void }): Promise<Compiler>;
};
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

/** Each string literal in `file` (under src/) that contains `needle`: the class a call site gives a primitive. */
function callSiteClasses(file: string, needle: string): string[] {
  const source = readFileSync(join(ROOT, "src", file), "utf8");
  return [...source.matchAll(/"([^"\n]*)"/g)].map((match) => match[1]).filter((literal) => literal.includes(needle));
}

/** The source files under src/components outside the primitives in ui/, as paths under src/. */
function componentFiles(): string[] {
  return readdirSync(join(ROOT, "src", "components"), { recursive: true, encoding: "utf8" })
    .filter((path) => /\.tsx?$/.test(path) && !path.startsWith(`ui${sep}`))
    .map((path) => join("components", path));
}

/** The class list `element` renders. */
function renderedClasses(element: ReactElement): string[] {
  const markup = renderToStaticMarkup(element);
  return /class="([^"]*)"/.exec(markup)?.[1]?.split(" ") ?? [];
}

/** A tab trigger with `className`, rendered active, or inactive. */
function tabTrigger(className: string, active: boolean): string[] {
  const markup = renderToStaticMarkup(
    createElement(
      Tabs,
      { value: active ? "shown" : "other" },
      createElement(TabsList, null, createElement(TabsTrigger, { value: "shown", className })),
    ),
  );
  const trigger = /<button[^>]*class="([^"]*)"/.exec(markup)?.[1];
  if (trigger === undefined) throw new Error(`no trigger in ${markup}`);
  return trigger.split(" ");
}

/** The classes Create Table gives its key, nullable and unique checkboxes, read from src/components/CreateTableModal.tsx. */
const COLUMN_CHECKBOXES = callSiteClasses("components/CreateTableModal.tsx", "data-[state=checked]:bg-hue-");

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

const DARK_CONDITION = ":where(.dark, .dark *)";

/**
 * The value of `property` that wins, among the utilities layer's rules in `css`, on an element that carries every class
 * `css` was built from, with the `dark` class on an ancestor or not, and in the states `state` names (selector parts such
 * as `:hover` or `[data-state="active"]`). A rule applies when each attribute and pseudo-class its selector adds to its
 * class is in `state` and each at-rule around or inside it is `@supports` or `@media (hover: hover)`; the winner has the highest
 * specificity, then comes last. The colour-scheme media query never applies, so a `dark:` rule counts only through the
 * class. The rules globals.css compiles for no class ({@link OWN_SELECTORS}) are passed over: the element carries none of
 * their classes.
 */
function paint(css: string, property: string, dark: boolean, state: string[] = []): string | undefined {
  const source = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const open: string[] = [];
  let start = 0;
  let winner: { specificity: number; value: string } | undefined;
  for (let index = 0; index < source.length; index++) {
    const char = source[index];
    if (char === "{") {
      open.push(source.slice(start, index).trim());
      start = index + 1;
    } else if (char === "}") {
      open.pop();
      start = index + 1;
    } else if (char === ";") {
      const declaration = source.slice(start, index).trim();
      start = index + 1;
      if (open[0] !== "@layer utilities" || !declaration.startsWith(`${property}:`)) continue;
      const atRules = open.slice(1).filter((header) => header.startsWith("@"));
      if (!atRules.every((header) => header.startsWith("@supports") || header === "@media (hover: hover)")) continue;
      const selector = open.findLast((header) => !header.startsWith("@")) ?? "";
      if (OWN_SELECTORS.has(selector)) continue;
      if (selector.includes(DARK_CONDITION) && !dark) continue;
      const parts = classSelectorParts(selector.replace(DARK_CONDITION, ""));
      if (!parts.every((part) => state.includes(part))) continue;
      const specificity = 1 + parts.length;
      if (winner === undefined || specificity >= winner.specificity) {
        winner = { specificity, value: declaration.slice(property.length + 1).trim() };
      }
    }
  }
  return winner?.value;
}

/** The attribute selectors and pseudo-classes a one-class selector adds after its (escaped) class name. */
function classSelectorParts(selector: string): string[] {
  let index = 1;
  while (index < selector.length && !":[".includes(selector[index])) index += selector[index] === "\\" ? 2 : 1;
  return selector.slice(index).match(/\[[^\]]*\]|::?[a-z-]+(?:\([^)]*\))?/g) ?? [];
}

/**
 * The stylesheet globals.css compiles for `classes` alone. Each call starts a new compiler: one compiler's `build` adds
 * to the candidates of its earlier calls.
 */
async function buildGlobals(classes: string[]): Promise<string> {
  const compiler = await compile(readFileSync(GLOBALS, "utf8"), { base: dirname(GLOBALS), onDependency: () => {} });
  return compiler.build(classes);
}

/** The selector of each rule in the utilities layer of `css`. */
function utilitySelectors(css: string): string[] {
  const source = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const found: string[] = [];
  const open: string[] = [];
  let start = 0;
  for (let index = 0; index < source.length; index++) {
    const char = source[index];
    if (char === "{") {
      const header = source.slice(start, index).trim();
      if (open[0] === "@layer utilities" && !header.startsWith("@")) found.push(header);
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

/**
 * The selectors of the utility rules globals.css compiles for no class at all: its own `@source inline` set, the
 * statement accents a provider manifest may state. Every stylesheet {@link buildGlobals} builds holds them.
 */
const OWN_SELECTORS = new Set(utilitySelectors(await buildGlobals([])));

/**
 * Standalone Studio switches themes with a `dark` class that next-themes writes on `<html>`, and Tailwind CSS 4's
 * default `dark` variant is the `prefers-color-scheme` media query. Without a class-based variant in globals.css every
 * `dark:` utility follows the operating system's colour scheme instead of the theme toggle, so the dark theme on a light
 * system draws the light inputs, selects and checkboxes, and the light theme on a dark system the dark ones.
 */
describe("standalone Studio's dark: utilities follow the theme class", () => {
  test("globals.css compiles a dark: utility under the dark class, with no colour-scheme media query", async () => {
    const blocks = enclosingBlocks(await buildGlobals([CANDIDATE]), SELECTOR);

    expect(blocks.length).toBeGreaterThan(0);
    for (const headers of blocks) {
      expect(headers.at(-1)).toBe(`${SELECTOR}:where(.dark, .dark *)`);
      expect(headers.filter((header) => header.includes("prefers-color-scheme"))).toEqual([]);
    }
  });

  /**
   * The variant is Studio's own: the stylesheet the package ships (src/styles/theme.css, copied as `dist/styles.css`)
   * is compiled inside an embedding app's Tailwind entry, where a variant would change that app's own `dark:` utilities.
   */
  test("the packaged theme declares no dark variant", () => {
    expect(readFileSync(join(ROOT, "src", "styles", "theme.css"), "utf8")).not.toContain("@custom-variant");
  });

  /**
   * With the class-based variant a `dark:` utility applies to every dark-theme user, and one that sets the checked fill
   * comes after an instance's own `data-[state=checked]:` fill in the cascade at the same specificity (one class, one
   * attribute), so it wins: Create Table's key, nullable and unique checkboxes would paint the primary colour instead
   * of their hue.
   */
  test("a checkbox's own checked fill is the last checked background under the dark class", async () => {
    const sheets = await Promise.all(
      COLUMN_CHECKBOXES.map((className) =>
        buildGlobals(renderedClasses(createElement(Checkbox, { checked: true, className }))),
      ),
    );

    expect(COLUMN_CHECKBOXES).toHaveLength(3);
    for (const [index, className] of COLUMN_CHECKBOXES.entries()) {
      const hue = /data-\[state=checked\]:bg-(hue-[a-z]+-tint)/.exec(className)?.[1];
      const fill = `.data-\\[state\\=checked\\]\\:bg-${hue}[data-state="checked"]`;
      const checked = backgroundRules(sheets[index]).filter((selector) => selector.includes('[data-state="checked"]'));

      expect(checked).toContain(fill);
      expect(checked.slice(checked.indexOf(fill) + 1)).toEqual([]);
    }
  });

  /**
   * A primitive's `dark:` rule sorts after a call site's class of the same specificity, so a call site whose colour
   * carries meaning gives it a `dark:` counterpart, which tailwind-merge keeps in place of the primitive's (#1199). Each
   * case reads the call site's class from its source file and checks that the dark theme paints the colour the light
   * theme paints from it.
   */
  test("the admin Security and Audit sub-tabs keep their brand colours under the dark class", async () => {
    const triggers = [
      ...callSiteClasses("components/admin/tabs/SecurityTab.tsx", "data-[state=active]:text-brand"),
      ...callSiteClasses("components/admin/tabs/AuditTab.tsx", "data-[state=active]:text-brand"),
    ];

    const sheets = await Promise.all(
      triggers.map(async (className) => ({
        active: await buildGlobals(tabTrigger(className, true)),
        inactive: await buildGlobals(tabTrigger(className, false)),
      })),
    );

    expect(triggers).toHaveLength(6);
    for (const { active, inactive } of sheets) {
      const activeState = ['[data-state="active"]'];
      const inactiveState = ['[data-state="inactive"]'];

      expect(paint(active, "color", false, activeState)).toBe("var(--studio-brand)");
      expect(paint(active, "color", true, activeState)).toBe("var(--studio-brand)");
      expect(paint(active, "border-color", true, activeState)).toBe("var(--studio-brand)");
      expect(paint(active, "background-color", true, activeState)).toBe(
        paint(active, "background-color", false, activeState),
      );
      expect(paint(inactive, "color", true, inactiveState)).toBe("var(--studio-fg-muted)");
    }
  });

  test("the monitoring tab keeps its primary underline and no fill under the dark class", async () => {
    const [className] = callSiteClasses(
      "components/monitoring/MonitoringDashboard.tsx",
      "data-[state=active]:border-primary",
    );
    const active = await buildGlobals(tabTrigger(className, true));
    const state = ['[data-state="active"]'];

    expect(paint(active, "border-color", false, state)).toBe("var(--primary)");
    expect(paint(active, "border-color", true, state)).toBe("var(--primary)");
    expect(paint(active, "background-color", true, state)).toBe(paint(active, "background-color", false, state));
  });

  test("a danger outline button keeps its danger border and hover fill under the dark class", async () => {
    const buttons = [
      ...callSiteClasses("components/admin/AdminDashboard.tsx", "border-danger-tint/20"),
      ...callSiteClasses("components/admin/storage-owners/OwnerKeyCard.tsx", "border-danger-tint/20"),
    ];

    const sheets = await Promise.all(
      buttons.map((className) =>
        buildGlobals(renderedClasses(createElement(Button, { variant: "outline", className }))),
      ),
    );

    expect(buttons).toHaveLength(2);
    for (const css of sheets) {
      expect(paint(css, "border-color", false)).toContain("var(--studio-danger-tint) 20%");
      expect(paint(css, "border-color", true)).toBe(paint(css, "border-color", false));
      expect(paint(css, "background-color", false, [":hover"])).toContain("var(--studio-danger-tint) 10%");
      expect(paint(css, "background-color", true, [":hover"])).toBe(paint(css, "background-color", false, [":hover"]));
    }
  });

  /**
   * Every call site that names a dark hover fill: the Button primitive's ghost and outline variants both carry a
   * `dark:hover:` fill of their own (`accent/50`, `input/50`), so each literal is checked on both.
   */
  test("every call site's dark hover fill paints its light hover fill on a ghost and an outline button", async () => {
    const classNames = componentFiles().flatMap((file) => callSiteClasses(file, "dark:hover:bg-"));
    const uses = classNames.flatMap((className) =>
      (["ghost", "outline"] as const).map((variant) => ({ variant, className })),
    );

    const painted = await Promise.all(
      uses.map(async ({ variant, className }) => {
        const css = await buildGlobals(renderedClasses(createElement(Button, { variant, className })));
        return {
          variant,
          className,
          light: paint(css, "background-color", false, [":hover"]),
          dark: paint(css, "background-color", true, [":hover"]),
        };
      }),
    );

    expect(classNames).toHaveLength(35);
    expect(
      painted.filter(
        ({ light, dark }) =>
          light === undefined || light.includes("var(--accent)") || light.includes("var(--input)") || dark !== light,
      ),
    ).toEqual([]);
  });
});

/**
 * Studio's dark theme paints a primitive with the token its call site names (#3760): the primitive's own `dark:`
 * shade is for a use that names none. The scan in tests/helpers/primitive-uses.ts reads every use from the source.
 */
describe("a call site's class is not outranked by its primitive's dark: rule", () => {
  const { uses, unread } = primitiveUses();

  /** The class lists whose call site contests `rule`, one per use, variant and list. */
  function contesting(rule: string, primitives: string[]) {
    return uses
      .filter((use) => primitives.includes(use.primitive))
      .flatMap((use) => use.variants.flatMap((variant) => use.classLists.map((classes) => ({ use, variant, classes }))))
      .filter(({ use, variant, classes }) => contested(use, variant, rule, classes).length > 0);
  }

  /** What the two themes paint for `property` in `state`, for each use that contests `rule`. */
  async function painted(rule: string, primitives: string[], property: string, state: string[] = []) {
    const found = contesting(rule, primitives);
    const sheets = new Map<string, Promise<string>>();
    for (const { use, variant, classes } of found) {
      const merged = mergedClasses(use, variant, classes);
      if (!sheets.has(merged.join(" "))) sheets.set(merged.join(" "), buildGlobals(merged));
    }
    return Promise.all(
      found.map(async ({ use, variant, classes }) => {
        const css = await (sheets.get(mergedClasses(use, variant, classes).join(" ")) as Promise<string>);
        return {
          at: `${use.file}:${use.line}`,
          light: paint(css, property, false, state),
          dark: paint(css, property, true, state),
        };
      }),
    );
  }

  test("the scan's table names every ui file that carries a dark: utility", () => {
    expect(PRIMITIVE_FILES).toEqual(uiFilesWithDarkRules());
  });

  test("the scan reads a class through a constant, a template, a lookup table and a forwarding component", () => {
    const sources = new Map([
      [
        join(ROOT, "src", "components", "probe-control.tsx"),
        `import { Input } from "@/components/ui/input";
         import { SelectTrigger } from "./ui/select";
         import { Button } from "@/components/ui/button";
         const CONTROL = "h-9 bg-panel";
         const ACTIONS = [{ label: "Drop", hover: "hover:bg-fill" }];
         export function Probe({ wide, className }: { wide: boolean; className?: string }) {
           return (
             <>
               <Input className={cn(\`\${CONTROL} pl-9\`, wide && "w-full", wide ? "bg-fill" : "bg-raised")} />
               <SelectTrigger className={cn("h-7", className)} />
               {ACTIONS.map(({ label, hover }) => (
                 <Button key={label} variant={wide ? "ghost" : "outline"} className={\`w-7 \${hover}\`} />
               ))}
               <Button className={unknownClasses()} />
             </>
           );
         }`,
      ],
      [
        join(ROOT, "src", "components", "probe-page.tsx"),
        `import { Probe } from "./probe-control";
         export const Page = () => <Probe wide className="bg-surface dark:bg-surface" />;`,
      ],
    ]);

    const read = primitiveUses(sources);

    expect(
      read.uses.map(({ line, primitive, variants, classLists }) => ({ line, primitive, variants, classLists })),
    ).toEqual([
      {
        line: 9,
        primitive: "Input",
        variants: [undefined],
        classLists: [
          ["h-9", "bg-panel", "pl-9", "w-full", "bg-fill"],
          ["h-9", "bg-panel", "pl-9", "bg-raised"],
        ],
      },
      { line: 10, primitive: "SelectTrigger", variants: [undefined], classLists: [["h-7"]] },
      { line: 12, primitive: "Button", variants: ["ghost", "outline"], classLists: [["w-7", "hover:bg-fill"]] },
      { line: 14, primitive: "Button", variants: ["default"], classLists: [[]] },
      {
        line: 2,
        primitive: "SelectTrigger",
        variants: [undefined],
        classLists: [["h-7", "bg-surface", "dark:bg-surface"]],
      },
    ]);
    expect(read.unread).toEqual([
      { file: "src/components/probe-control.tsx", line: 14, expression: "unknownClasses()" },
    ]);
    expect(
      read.uses.flatMap(outranked).map(({ line, variant, callSite, rule }) => ({ line, variant, callSite, rule })),
    ).toEqual([
      { line: 9, variant: undefined, callSite: "bg-panel", rule: "dark:bg-input/30" },
      { line: 9, variant: undefined, callSite: "bg-fill", rule: "dark:bg-input/30" },
      { line: 9, variant: undefined, callSite: "bg-raised", rule: "dark:bg-input/30" },
      { line: 12, variant: "ghost", callSite: "hover:bg-fill", rule: "dark:hover:bg-accent/50" },
      { line: 12, variant: "outline", callSite: "hover:bg-fill", rule: "dark:hover:bg-input/50" },
    ]);
  });

  /** The outranked classes of planted components, by file name under src/components/. */
  function plantedFindings(files: Record<string, string>): string[] {
    const sources = new Map(
      Object.entries(files).map(([file, source]) => [join(ROOT, "src", "components", file), source]),
    );
    return primitiveUses(sources)
      .uses.flatMap(outranked)
      .map(({ file, line, primitive, callSite }) => `${basename(file)}:${line} ${primitive} ${callSite}`);
  }

  test.each<[string, string, string[]]>([
    ["no twin", `"bg-red-500"`, ["bg-red-500"]],
    ["the twin in the other arm", `{x ? "bg-red-500" : "bg-red-500 dark:bg-red-500"}`, ["bg-red-500"]],
    ["the twin in each arm", `{x ? "bg-red-500 dark:bg-red-500" : "bg-fill dark:bg-fill"}`, []],
    ["the twin beside the conditional", `{cn("dark:bg-red-500", x ? "bg-red-500" : "h-7")}`, []],
    ["the twin behind &&", `{cn("bg-red-500", x && "dark:bg-red-500")}`, ["bg-red-500"]],
    ["the twin behind an object key's condition", `{cn("bg-red-500", { "dark:bg-red-500": x })}`, ["bg-red-500"]],
    ["the twin behind the same condition", `{cn(x && "bg-red-500", x ? "dark:bg-red-500" : "h-7")}`, []],
    ["the twin behind the opposite condition", `{cn(x && "bg-red-500", !x && "dark:bg-red-500")}`, ["bg-red-500"]],
    ["the twin in the other side of ??", `{y ?? "bg-red-500"}`, ["bg-red-500"]],
    ["a class beside a lookup in an empty table", `{cn("bg-red-500", NONE[x])}`, ["bg-red-500"]],
    ["the twin in the first row of a table", `{TABLE[x]}`, ["bg-red-500"]],
    ["a constant used in both arms", `{x ? cn(RED, "dark:bg-red-500") : RED}`, ["bg-red-500"]],
    ["the right side of ||", `{x || "bg-red-500"}`, ["bg-red-500"]],
    ["the left side of ||", `{RED || "h-7"}`, ["bg-red-500"]],
    ["!x as the other arm of x", `{cn(x ? "bg-red-500" : "h-7", !x ? "h-8" : "dark:bg-red-500")}`, []],
    ["two lookups in one expression", `{cn("bg-red-500", TABLE[x], NAMES[x])}`, ["bg-red-500"]],
    ["a list used as a table", `{LIST[x]}`, ["bg-red-500"]],
    ["the twin beside it in an array", `{cn(["bg-red-500", "dark:bg-red-500"])}`, []],
    ["the right side of ?? beside a condition on its left", `{cn(x ?? "bg-red-500", x && "h-7")}`, ["bg-red-500"]],
    ["a lookup that is its own condition in ||", `{TABLE[x] || "h-7"}`, ["bg-red-500"]],
    ["a lookup that is its own condition in &&", `{TABLE[x] && TABLE[x]}`, ["bg-red-500"]],
    ["a lookup that is its own condition in ?:", `{TABLE[x] ? TABLE[x] : "h-7"}`, ["bg-red-500"]],
    ["a class beside a property and a condition on it", `{cn(RED, x.tone, x.tone && "w-7")}`, ["bg-red-500"]],
  ])("a class is judged with the classes of its own arm: %s", (_case, className, classes) => {
    const source = [
      `import { Input } from "@/components/ui/input";`,
      `const RED = "bg-red-500"; const y = "dark:bg-red-500";`,
      `const TABLE = { on: "bg-red-500 dark:bg-red-500", off: "bg-red-500" }; const NONE = {};`,
      `const NAMES = { on: "h-7", off: "h-8" }; const ROWS = [{ tone: "h-7" }, { tone: "h-8" }];`,
      `const LIST = ["bg-red-500", "dark:bg-red-500"] as const;`,
      `export const Page = ({ x }) => <Input className=${className} />;`,
    ].join("\n");

    expect(plantedFindings({ "page.tsx": source })).toEqual(classes.map((name) => `page.tsx:6 Input ${name}`));
  });

  /** A page whose one Input, on its third line, has `className`; `before` is the line above the component. */
  const inputPage = (className: string, before = "") => ({
    "page.tsx": [
      `import { Input } from "@/components/ui/input";`,
      before,
      `export const Page = ({ a, tone, act }) => <Input className={${className}} />;`,
    ].join("\n"),
  });
  const conditions = (count: number) =>
    `cn(${Array.from({ length: count }, (_, index) => `a[${index}] && "c-${index}"`).join(", ")}, "bg-red-500")`;

  test("a variant read from a property with a fallback is each of its values and the fallback", () => {
    const source = `import { Button } from "@/components/ui/button";
      const ACTIONS = [{ variant: "outline" }, { variant: "ghost" }];
      export const Page = ({ action }) => <Button variant={action.variant || "secondary"} />;`;

    expect(primitiveUses(new Map([[join(ROOT, "src", "page.tsx"), source]])).uses[0].variants).toEqual([
      "outline",
      "ghost",
      "secondary",
    ]);
  });

  test("an expression of ten conditions is read, and one of eleven is refused with its file and line", () => {
    expect(plantedFindings(inputPage(conditions(10)))).toEqual(["page.tsx:3 Input bg-red-500"]);
    expect(() => plantedFindings(inputPage(conditions(11)))).toThrow(/^src\/components\/page\.tsx:3: .*4096 joins/);
  });

  test("an expression that gives few class lists after much work is refused too", () => {
    const doubled = Array.from({ length: 12 }, (_, index) => `const C${index + 1} = cn(C${index}, C${index});`);

    expect(() => plantedFindings(inputPage("C12", `const C0 = "h-7"; ${doubled.join(" ")}`))).toThrow(
      /^src\/components\/page\.tsx:3: .*4096 joins/,
    );
  });

  test("properties that pass a value on under its own name are each read once", () => {
    const calls = Array.from({ length: 8 }, (_, index) => `act({ id: ${index}, tone });`).join(" ");

    expect(plantedFindings(inputPage(`cn("bg-red-500", tone)`, `const run = (act, tone) => { ${calls} };`))).toEqual([
      "page.tsx:3 Input bg-red-500",
    ]);
  });

  test("a class a use passes to a forwarding component is judged with the arm that forwards it", () => {
    expect(
      plantedFindings({
        "field.tsx": `import { Input } from "@/components/ui/input";
          export const Field = ({ x, className }) => <Input className={x ? "bg-red-500" : className} />;`,
        "page.tsx": `import { Field } from "./field";
          export const Page = () => <Field className="dark:bg-red-500" />;`,
      }),
    ).toEqual(["field.tsx:2 Input bg-red-500", "page.tsx:2 Input bg-red-500"]);
  });

  test("a forwarding component's condition and its use's are two, whatever their text", () => {
    expect(
      plantedFindings({
        "field.tsx": `import { Input } from "@/components/ui/input";
          const Field = ({ x, className }) => <Input className={cn(x && "dark:bg-red-500", className)} />;
          export const Page = ({ x }) => <Field className={x && "bg-red-500"} />;`,
      }),
    ).toEqual(["field.tsx:3 Input bg-red-500"]);
  });

  test("a component that uses itself is two components, whatever its conditions", () => {
    expect(
      plantedFindings({
        "field.tsx": `import { Input } from "@/components/ui/input";
          export const Field = ({ x, className }) => <><Input className={x ? "h-7" : className} />
            <Field className={x ? "bg-red-500" : "w-7"} /></>;`,
      }),
    ).toEqual(["field.tsx:3 Input bg-red-500"]);
  });

  /** `Field` in a.tsx forwards to an Input that names a ground; `Field` in b.tsx forwards to a Button that names none. */
  const TWO_FIELDS = {
    "a.tsx": `import { Input } from "@/components/ui/input";
      export const Field = ({ className }) => <Input className={cn("h-7", className)} />;
      export const Own = () => <Field className="bg-red-500" />;`,
    "b.tsx": `import { Button } from "@/components/ui/button";
      export function Field({ className }) { return <Button className={className} />; }`,
  };

  test("a use of a forwarding component is read as the component its own file declares", () => {
    expect(plantedFindings(TWO_FIELDS)).toEqual(["a.tsx:3 Input bg-red-500"]);
  });

  test.each<[string, Record<string, string>, string[]]>([
    ["a relative import", { "c.tsx": `import { Field } from "./a";` }, ["c.tsx:2 Input bg-red-500"]],
    ["an aliased path", { "c.tsx": `import { Field } from "@/components/a";` }, ["c.tsx:2 Input bg-red-500"]],
    ["the other file", { "c.tsx": `import { Field } from "./b";` }, []],
    [
      "another component under the same name",
      { "c.tsx": `import { Other as Field } from "./b"; import { Field as F } from "./a";` },
      [],
    ],
    [
      "a default import",
      {
        "c.tsx": `import Field from "./d";`,
        "d.tsx": `import { Input } from "@/components/ui/input";
          export default function Row({ className }) { return <Input className={className} />; }`,
      },
      ["c.tsx:2 Input bg-red-500"],
    ],
    [
      "an index file's re-export",
      { "c.tsx": `import { Field } from "./group";`, "group/index.ts": `export { Field } from "../a";` },
      ["c.tsx:2 Input bg-red-500"],
    ],
    [
      "a renamed import",
      {
        "c.tsx": `import { Row as Field } from "./d";`,
        "d.tsx": `import { Input } from "@/components/ui/input";
          export const Row = ({ className }) => <Input className={className} />;`,
      },
      ["c.tsx:2 Input bg-red-500"],
    ],
    [
      "an index file's re-export under another name",
      { "c.tsx": `import { Row as Field } from "./group";`, "group/index.ts": `export { Field as Row } from "../a";` },
      ["c.tsx:2 Input bg-red-500"],
    ],
    [
      "a constant exported as the default",
      {
        "c.tsx": `import Field from "./d";`,
        "d.tsx": `import { Input } from "@/components/ui/input";
          const Row = ({ className }) => <Input className={className} />;
          export default Row;`,
      },
      ["c.tsx:2 Input bg-red-500"],
    ],
    [
      "an index file that imports, then exports under another name",
      {
        "c.tsx": `import { Row as Field } from "@/components/group";`,
        "group/index.ts": `import { Field as Inner } from "../a"; export { Inner as Row };`,
      },
      ["c.tsx:2 Input bg-red-500"],
    ],
    ["a package", { "c.tsx": `import { Field } from "some-package";` }, []],
    ["neither an import nor a declaration", { "c.tsx": "" }, []],
  ])("a use of a forwarding component is resolved through its file's imports: %s", (_case, files, findings) => {
    const page = `${files["c.tsx"]}\nexport const Page = () => <Field className="bg-red-500" />;`;

    expect(plantedFindings({ ...TWO_FIELDS, ...files, "c.tsx": page })).toEqual([
      "a.tsx:3 Input bg-red-500",
      ...findings,
    ]);
  });

  /** The unread entries of planted components, as `file:line expression`. */
  const plantedUnread = (files: Record<string, string>) =>
    primitiveUses(
      new Map(Object.entries(files).map(([file, source]) => [join(ROOT, "src", "components", file), source])),
    ).unread.map(({ file, line, expression }) => `${basename(file)}:${line} ${expression}`);

  test.each<[string, string, string, Record<string, string>]>([
    [
      "export * in an index file",
      "Field",
      `import { Field } from "./group";`,
      { "group/index.ts": `export * from "../a";` },
    ],
    ["a file the scan does not read", "Field", `import { Field } from "./fields";`, {}],
    ["a .js extension", "Field", `import { Field } from "./a.js";`, {}],
    ["another name", "Row", `import { Field as Row } from "./fields";`, {}],
    ["React.lazy", "Row", `const Row = lazy(() => import("./a").then((m) => ({ default: m.Field })));`, {}],
    ["memo", "Row", `import { Field } from "./a"; const Row = memo(Field);`, {}],
    ["a default export through memo", "Row", `import Row from "./d";`, { "d.tsx": `export default memo(Field);` }],
    ["a namespace", "All.Field", `import * as All from "./a";`, {}],
    ["a member of an object", "Form.Field", `import { Field } from "./a"; const Form = { Field };`, {}],
    ["a member of a component", "Own.Field", `import { Own } from "./a";`, {}],
  ])("a use whose component cannot be told is reported, beside one that can: %s", (_case, tag, head, files) => {
    const page = `${head}\nexport const Page = () => <${tag} className="bg-red-500" />;`;

    expect(plantedUnread({ "a.tsx": TWO_FIELDS["a.tsx"], ...files, "c.tsx": page })).toEqual([
      `c.tsx:2 ${tag} (component not resolved)`,
    ]);
  });

  test("a tag of a package, of ui/, of HTML or of a parameter is not reported", () => {
    const uses = `export const Page = () => <Field className="bg-red-500" />;`;

    expect(
      plantedUnread({
        "a.tsx": TWO_FIELDS["a.tsx"],
        "c.tsx": `import { Field } from "some-package"; ${uses}`,
        "d.tsx": `import { Field } from "@/components/ui/field"; ${uses}`,
        "e.tsx": `import * as Kit from "some-package"; export const Page = () => <Kit.Field className="bg-red-500" />;`,
        "f.tsx": `const label = "x"; export const Page = () => <label className="bg-red-500">{label}</label>;`,
        "g.tsx": `export const Page = ({ Icon, row }) => <><Icon className="h-7" /><row.icon className="h-7" /></>;`,
      }),
    ).toEqual([]);
  });

  test.each<[string, string]>([
    [
      "as a value",
      `const Field = ({ className }) => <Input className={className} />;
      export const Page = () => render(Field, "bg-red-500");`,
    ],
    [
      "inside another component",
      `export function Page() {
      const Field = ({ className }) => <Input className={className} />; return render(Field, "bg-red-500"); }`,
    ],
  ])("a forwarding component that no use resolves to is reported: %s", (_case, source) => {
    expect(plantedUnread({ "page.tsx": `import { Input } from "@/components/ui/input"; ${source}` })).toEqual([
      expect.stringMatching(/^page\.tsx:[12] Field \(no use resolved\)$/),
    ]);
  });

  test("a component that forwards to two primitives counts as both", () => {
    expect(
      plantedFindings({
        "field.tsx": `import { Input } from "@/components/ui/input"; import { Textarea } from "@/components/ui/textarea";
          export const Field = ({ long, className }) =>
            long ? <Textarea className={className} /> : <Input className={className} />;
          export const Page = () => <Field className="bg-red-500" />;`,
      }),
    ).toEqual(["field.tsx:4 Textarea bg-red-500", "field.tsx:4 Input bg-red-500"]);
  });

  test("the scan reads every file that opens a primitive's tag", () => {
    const tag = new RegExp(`<(?:${PRIMITIVE_NAMES.join("|")})[\\s/>]`);
    const opening = componentFiles().filter((file) => tag.test(readFileSync(join(ROOT, "src", file), "utf8")));
    const read = new Set(uses.map(({ file }) => file));

    expect(opening.length).toBeGreaterThan(0);
    expect(opening.map((file) => `src/${file.split(sep).join("/")}`).filter((file) => !read.has(file))).toEqual([]);
  });

  test("every use names the dark: twin of a class its primitive's dark: rule would outrank", () => {
    expect(
      uses.flatMap(outranked).map(({ file, line, callSite, rule }) => `${file}:${line} ${callSite} loses to ${rule}`),
    ).toEqual([]);
  });

  /**
   * A class list the scan cannot follow is checked by hand and listed here: these three badges take theirs from the
   * tables in owner-texts.ts, in another file. A new entry is made readable (a constant or a table in the same
   * file) or checked and added.
   */
  test("the class sources the scan cannot read are the listed ones", () => {
    expect(unread.map(({ file, expression }) => `${file} ${expression}`)).toEqual([
      "src/components/admin/storage-owners/OwnerKeyCard.tsx CLAIM_STATES[state].className",
      "src/components/admin/storage-owners/OwnerKeyCard.tsx evidence.className",
      "src/components/admin/storage-owners/OwnerKeyCard.tsx className",
    ]);
  });

  test("an input, a select, a textarea and an outline button paint their call site's ground under the dark class", async () => {
    const grounds = await painted(
      "dark:bg-input/30",
      ["Input", "SelectTrigger", "Textarea", "Button"],
      "background-color",
    );

    expect(grounds.length).toBeGreaterThan(0);
    expect(grounds.filter(({ light, dark }) => light === undefined || dark !== light)).toEqual([]);
  });

  test("an outline button and a confirmation's Cancel paint their call site's border under the dark class", async () => {
    const borders = await painted("dark:border-input", ["Button", "AlertDialogCancel"], "border-color");

    expect(borders.length).toBeGreaterThan(0);
    expect(borders.filter(({ light, dark }) => light === undefined || dark !== light)).toEqual([]);
  });

  test("an outline button paints its call site's hover fill under the dark class", async () => {
    const hovers = await painted("dark:hover:bg-input/50", ["Button", "AlertDialogCancel"], "background-color", [
      ":hover",
    ]);

    expect(hovers.length).toBeGreaterThan(0);
    expect(hovers.filter(({ light, dark }) => light === undefined || dark !== light)).toEqual([]);
  });

  test("a ghost button paints its call site's hover fill under the dark class", async () => {
    const hovers = await painted("dark:hover:bg-accent/50", ["Button"], "background-color", [":hover"]);

    expect(hovers.length).toBeGreaterThan(0);
    expect(hovers.filter(({ light, dark }) => light === undefined || dark !== light)).toEqual([]);
  });

  /**
   * A select's call site that names a resting ground names no hover fill, and the primitive has one only under
   * `dark:`. That hover is the primitive's own answer, as an outline button's is in both themes, so it stays.
   */
  test("a select with a call-site ground keeps the primitive's hover fill under the dark class", async () => {
    const hovers = await painted("dark:bg-input/30", ["SelectTrigger"], "background-color", [":hover"]);
    const resting = await painted("dark:bg-input/30", ["SelectTrigger"], "background-color");

    expect(hovers.length).toBeGreaterThan(0);
    expect(hovers.map(({ dark }) => dark)).toEqual(
      hovers.map(() => "color-mix(in oklab, var(--input) 50%, transparent)"),
    );
    expect(hovers.map(({ light }) => light)).toEqual(resting.map(({ light }) => light));
  });
});
