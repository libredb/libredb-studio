/**
 * Reads every use of a shadcn primitive in src/ outside src/components/ui/ and answers which of the primitive's own
 * `dark:` utilities outrank a class the call site gives it. A primitive's `dark:` utility comes after a call site's
 * class of the same state in the compiled stylesheet, at the same specificity, so it paints in the dark theme unless
 * the call site names the same class under `dark:`, which tailwind-merge keeps in place of the primitive's.
 *
 * The class lists are read from the source with oxc (knip's own parser, resolved from knip's location, so
 * package.json and bun.lock are unchanged) and the conflict groups are tailwind-merge's.
 */
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve, sep } from "node:path";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { twMerge } from "tailwind-merge";

const ROOT = join(import.meta.dir, "..", "..");
const require = createRequire(join(ROOT, "package.json"));
const { parseSync } = createRequire(require.resolve("knip"))("oxc-parser") as {
  parseSync(name: string, source: string): { program: Node; errors: unknown[] };
};
const UI = join(ROOT, "src", "components", "ui");
const ui = (name: string) => require(join(UI, `${name}.tsx`));

/** An ESTree node as oxc returns it. */
interface Node {
  type: string;
  start: number;
  end: number;
  [key: string]: unknown;
}

/** A primitive the scan knows: the file it lives in, its variants (if any), and its own class list. */
interface Primitive {
  file: string;
  variants?: readonly string[];
  classes(variant: string | undefined): string[];
}

function rendered(element: ReactElement, slot?: string): string[] {
  const markup = renderToStaticMarkup(element);
  const tag = (slot ? new RegExp(`<[a-z]+[^>]*data-slot="${slot}"[^>]*>`) : /<[a-z]+[^>]*>/).exec(markup)?.[0];
  const classes = tag === undefined ? undefined : /class="([^"]*)"/.exec(tag)?.[1];
  if (classes === undefined) throw new Error(`no class attribute in ${markup.slice(0, 200)}`);
  return unescape(classes).split(/\s+/);
}
const unescape = (text: string) =>
  text
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&gt;/g, ">")
    .replace(/&lt;/g, "<")
    .replace(/&amp;/g, "&");

/** The classes of the string literals in a ui file that contain `marker`: for a primitive that renders only inside a provider. */
function literalClasses(file: string, marker: string): string[] {
  const literals = [...readFileSync(join(UI, file), "utf8").matchAll(/"([^"\n]*)"/g)]
    .map((match) => match[1])
    .filter((literal) => literal.includes(marker));
  if (literals.length !== 1) throw new Error(`${literals.length} literals with ${marker} in ${file}, expected 1`);
  return literals[0].split(/\s+/);
}

const BUTTON_VARIANTS = ["default", "destructive", "outline", "secondary", "ghost", "link"] as const;
const BADGE_VARIANTS = ["default", "secondary", "destructive", "outline"] as const;

/**
 * Every exported primitive whose class list carries a `dark:` utility, by its export name. `PRIMITIVE_FILES` below is
 * compared with the ui files that contain `dark:`, so a primitive that gains one cannot stay out of this table.
 */
const PRIMITIVES: Record<string, Primitive> = {
  Button: {
    file: "button.tsx",
    variants: BUTTON_VARIANTS,
    classes: (variant) => rendered(createElement(ui("button").Button, { variant })),
  },
  AlertDialogCancel: {
    file: "alert-dialog.tsx",
    classes: () => rendered(createElement(ui("button").Button, { variant: "outline" })),
  },
  AlertDialogAction: {
    file: "alert-dialog.tsx",
    classes: () => rendered(createElement(ui("button").Button, { variant: "default" })),
  },
  Badge: {
    file: "badge.tsx",
    variants: BADGE_VARIANTS,
    classes: (variant) => rendered(createElement(ui("badge").Badge, { variant })),
  },
  Input: { file: "input.tsx", classes: () => rendered(createElement(ui("input").Input)) },
  Textarea: { file: "textarea.tsx", classes: () => rendered(createElement(ui("textarea").Textarea)) },
  Checkbox: { file: "checkbox.tsx", classes: () => rendered(createElement(ui("checkbox").Checkbox)) },
  Switch: { file: "switch.tsx", classes: () => rendered(createElement(ui("switch").Switch)) },
  SelectTrigger: {
    file: "select.tsx",
    classes: () =>
      rendered(createElement(ui("select").Select, null, createElement(ui("select").SelectTrigger)), "select-trigger"),
  },
  TabsTrigger: {
    file: "tabs.tsx",
    classes: () => {
      const { Tabs, TabsList, TabsTrigger } = ui("tabs");
      return rendered(
        createElement(
          Tabs,
          { value: "shown" },
          createElement(TabsList, null, createElement(TabsTrigger, { value: "shown" })),
        ),
        "tabs-trigger",
      );
    },
  },
  InputOTPSlot: { file: "input-otp.tsx", classes: () => literalClasses("input-otp.tsx", "dark:bg-input/30") },
  DropdownMenuItem: {
    file: "dropdown-menu.tsx",
    classes: () => literalClasses("dropdown-menu.tsx", "dark:data-[variant=destructive]:focus:bg-destructive/20"),
  },
  ContextMenuItem: {
    file: "context-menu.tsx",
    classes: () => literalClasses("context-menu.tsx", "dark:data-[variant=destructive]:focus:bg-destructive/20"),
  },
  FieldLabel: {
    file: "field.tsx",
    classes: () => literalClasses("field.tsx", "dark:has-data-[state=checked]:bg-primary/10"),
  },
};

/** The ui files the table covers, and the ui files that carry a `dark:` utility or pass on a primitive's that does. */
export const PRIMITIVE_FILES = [...new Set(Object.values(PRIMITIVES).map((primitive) => primitive.file))].sort();
export function uiFilesWithDarkRules(): string[] {
  return readdirSync(UI)
    .filter((file) => /\bdark:|buttonVariants\(/.test(readFileSync(join(UI, file), "utf8")))
    .sort();
}

/** One use of a primitive: where, which primitive and variants, and every class the call site can give it. */
export interface PrimitiveUse {
  file: string;
  line: number;
  primitive: string;
  variants: (string | undefined)[];
  classes: string[];
}

/** A class a call site gives a primitive that the primitive's `dark:` utility outranks. */
export interface Outranked {
  file: string;
  line: number;
  primitive: string;
  variant: string | undefined;
  callSite: string;
  rule: string;
}

/** A class source the scan cannot follow: reported, so a new one fails the test until it is pinned or made readable. */
export interface Unread {
  file: string;
  line: number;
  expression: string;
}

/** Splits a class into its variants and its utility, on colons outside brackets. */
function classParts(name: string): { variants: string[]; utility: string } {
  const variants: string[] = [];
  let depth = 0;
  let current = "";
  for (const char of name) {
    if (char === "[" || char === "(") depth++;
    else if (char === "]" || char === ")") depth--;
    if (char === ":" && depth === 0) {
      variants.push(current);
      current = "";
    } else current += char;
  }
  return { variants, utility: current };
}

/** Whether tailwind-merge drops `earlier` for `later`: the two set the same thing under the same variants. */
const evicts = (earlier: string, later: string) => !twMerge(`${earlier} ${later}`).split(" ").includes(earlier);
const sameVariants = (a: string[], b: string[]) =>
  a.length === b.length && [...a].sort().join("|") === [...b].sort().join("|");

function walk(node: unknown, visit: (node: Node, ancestors: Node[]) => void, ancestors: Node[] = []): void {
  if (Array.isArray(node)) {
    for (const item of node) walk(item, visit, ancestors);
    return;
  }
  if (node === null || typeof node !== "object") return;
  const typed = node as Node;
  const isNode = typeof typed.type === "string";
  if (isNode) visit(typed, ancestors);
  const next = isNode ? [...ancestors, typed] : ancestors;
  for (const key of Object.keys(typed)) {
    if (key !== "type" && key !== "start" && key !== "end") walk(typed[key], visit, next);
  }
}

const name = (node: unknown): string | undefined =>
  node !== null && typeof node === "object" && ["Identifier", "JSXIdentifier"].includes((node as Node).type)
    ? ((node as Node).name as string)
    : undefined;

/** What one source file declares, as the scan needs it. */
interface Module {
  file: string;
  source: string;
  program: Node;
  /** Local name to export name, for the imports from src/components/ui/. */
  primitives: Map<string, string>;
  /** Module-level constants by name. */
  constants: Map<string, Node>;
  /** Every object-literal property value in the file, by property name. */
  properties: Map<string, Node[]>;
}

/** Whether `specifier`, imported from `file`, names a module in src/components/ui/: by the `@/` alias or a relative path. */
function importsPrimitive(file: string, specifier: string): boolean {
  if (specifier.startsWith("@/components/ui/")) return true;
  return specifier.startsWith(".") && resolve(dirname(file), specifier).startsWith(UI + sep);
}

function readModule(file: string, source: string): Module {
  const { program, errors } = parseSync(file, source);
  if (errors.length > 0) throw new Error(`oxc reports ${errors.length} parse errors in ${file}`);
  const primitives = new Map<string, string>();
  const constants = new Map<string, Node>();
  const properties = new Map<string, Node[]>();
  for (const statement of program.body as Node[]) {
    if (statement.type === "ImportDeclaration" && importsPrimitive(file, (statement.source as Node).value as string)) {
      for (const specifier of statement.specifiers as Node[]) {
        if (specifier.type === "ImportSpecifier")
          primitives.set(name(specifier.local) as string, name(specifier.imported) as string);
      }
    }
    const declaration =
      statement.type === "ExportNamedDeclaration" ? (statement.declaration as Node | null) : statement;
    if (declaration?.type !== "VariableDeclaration" || declaration.kind !== "const") continue;
    for (const declarator of declaration.declarations as Node[]) {
      const id = name(declarator.id);
      if (id !== undefined && declarator.init) constants.set(id, declarator.init as Node);
    }
  }
  // Object literals only: a destructuring pattern's properties have the same node type and bind names, not values.
  walk(program, (literal) => {
    if (literal.type !== "ObjectExpression") return;
    for (const node of literal.properties as Node[]) {
      if (node.type !== "Property" || node.computed === true) continue;
      const key =
        name(node.key) ?? ((node.key as Node).type === "Literal" ? String((node.key as Node).value) : undefined);
      if (key !== undefined) properties.set(key, [...(properties.get(key) ?? []), node.value as Node]);
    }
  });
  return { file, source, program, primitives, constants, properties };
}

/** The classes an expression in a value position can produce, the parameters it passes on, and what it cannot read. */
interface Read {
  classes: string[];
  parameters: string[];
  unread: Node[];
}

/**
 * Reads a `className` (or `variant`) expression. A string contributes its classes; `cn(...)`, a conditional, `&&`,
 * `||`, `??`, a template, an array and an object literal contribute what their value positions hold, never their
 * conditions. An identifier is a module-level constant of the same file, or, failing that, every property of that
 * name in the file's object literals (a lookup table's rows, or the rows an identifier was destructured from); a
 * member access `row.x` is every property named `x` likewise, and `TABLE[key]` every value of the constant TABLE.
 * An identifier that is none of these and is a parameter of an enclosing function is passed on: the component
 * forwards it. Anything else is unread.
 */
function read(unit: Module, expression: Node | null | undefined, enclosing: Node[], seen = new Set<Node>()): Read {
  const out: Read = { classes: [], parameters: [], unread: [] };
  const visit = (node: Node | null | undefined): void => {
    if (node === null || node === undefined || seen.has(node)) return;
    seen.add(node);
    switch (node.type) {
      case "Literal":
        if (typeof node.value === "string") out.classes.push(...node.value.split(/\s+/).filter(Boolean));
        return;
      case "TemplateLiteral":
        // In source order: a quasi, then the expression that follows it.
        for (const [index, quasi] of (node.quasis as Node[]).entries()) {
          out.classes.push(...((quasi.value as { cooked: string }).cooked ?? "").split(/\s+/).filter(Boolean));
          visit((node.expressions as Node[])[index]);
        }
        return;
      case "JSXExpressionContainer":
      case "TSAsExpression":
      case "TSSatisfiesExpression":
      case "TSNonNullExpression":
      case "ParenthesizedExpression":
      case "ChainExpression":
        return visit(node.expression as Node);
      case "ConditionalExpression":
        visit(node.consequent as Node);
        return visit(node.alternate as Node);
      case "LogicalExpression":
        if (node.operator !== "&&") visit(node.left as Node);
        return visit(node.right as Node);
      case "ArrayExpression":
        for (const element of node.elements as Node[]) visit(element);
        return;
      case "ObjectExpression":
        for (const property of node.properties as Node[]) {
          if (property.type !== "Property") out.unread.push(property);
          else visit(property.value as Node);
        }
        return;
      case "CallExpression": {
        const callee = name(node.callee);
        if (callee === "cn" || callee === "clsx" || callee === "twMerge") {
          for (const argument of node.arguments as Node[]) {
            // cn({ "class names": condition }): the keys are the classes.
            if (argument.type === "ObjectExpression") {
              for (const property of argument.properties as Node[]) {
                const key = property.type === "Property" ? (property.key as Node) : undefined;
                if (key?.type === "Literal" && typeof key.value === "string")
                  out.classes.push(...key.value.split(/\s+/).filter(Boolean));
                else out.unread.push(property);
              }
            } else visit(argument);
          }
          return;
        }
        out.unread.push(node);
        return;
      }
      case "Identifier": {
        const id = node.name as string;
        if (id === "undefined") return;
        const constant = unit.constants.get(id);
        if (constant !== undefined) return visit(constant);
        const rows = unit.properties.get(id);
        if (rows !== undefined) {
          for (const row of rows) visit(row);
          return;
        }
        if (enclosing.some((scope) => parameterNames(scope).includes(id))) {
          out.parameters.push(id);
          return;
        }
        out.unread.push(node);
        return;
      }
      case "MemberExpression": {
        if (node.computed === true) {
          const table = name(node.object);
          const constant = table === undefined ? undefined : unit.constants.get(table);
          if (constant !== undefined) return visit(constant);
          out.unread.push(node);
          return;
        }
        const rows = unit.properties.get(name(node.property) as string);
        if (rows === undefined) {
          out.unread.push(node);
          return;
        }
        for (const row of rows) visit(row);
        return;
      }
      default:
        out.unread.push(node);
    }
  };
  visit(expression);
  return out;
}

/** The names a function's parameters bind, destructured ones included. */
function parameterNames(scope: Node): string[] {
  if (!["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"].includes(scope.type)) return [];
  const names: string[] = [];
  walk(scope.params, (node, ancestors) => {
    // A default value or a type annotation is not a binding.
    if (ancestors.some((ancestor) => ancestor.type.startsWith("TS"))) return;
    if (node.type === "Identifier") names.push(node.name as string);
  });
  return names;
}

/** The name of the function component that encloses a node: its declaration's, or the constant it is assigned to. */
function componentName(ancestors: Node[]): string | undefined {
  for (let index = ancestors.length - 1; index >= 0; index--) {
    const scope = ancestors[index];
    if (scope.type === "FunctionDeclaration") return name(scope.id);
    if (scope.type === "ArrowFunctionExpression" || scope.type === "FunctionExpression") {
      const parent = ancestors[index - 1];
      if (parent?.type === "VariableDeclarator") return name(parent.id);
    }
  }
  return undefined;
}

/** The text of each .tsx file under src/ outside the primitives, by absolute path. */
function sourceTexts(): Map<string, string> {
  const paths = readdirSync(join(ROOT, "src"), { recursive: true, encoding: "utf8" })
    .filter((path) => path.endsWith(".tsx") && !path.startsWith(join("components", "ui") + sep))
    .sort();
  return new Map(paths.map((path) => [join(ROOT, "src", path), readFileSync(join(ROOT, "src", path), "utf8")]));
}

/** A component outside ui/ that hands one of its own parameters to a primitive's `className`. */
interface Forwarder {
  primitive: string;
  variants: (string | undefined)[];
  classes: string[];
  parameters: string[];
}

/**
 * Every use of a table primitive in `sources` (by default src/ outside ui/), with the classes its call site can give
 * it, and each class source the scan could not read. A component that forwards a parameter to a primitive's
 * `className` counts at each of its own uses, with what that use passes.
 */
export function primitiveUses(sources: Map<string, string> = sourceTexts()): {
  uses: PrimitiveUse[];
  unread: Unread[];
} {
  const modules = [...sources].map(([file, source]) => readModule(file, source));
  const uses: PrimitiveUse[] = [];
  const unread: Unread[] = [];
  const forwarders = new Map<string, Forwarder>();
  const at = (unit: Module, node: Node) => ({
    file: relative(ROOT, unit.file).split(sep).join("/"),
    line: unit.source.slice(0, node.start).split("\n").length,
  });
  const attributes = (unit: Module, element: Node, ancestors: Node[], names: string[]) => {
    const found = new Map<string, Read>();
    for (const attribute of element.attributes as Node[]) {
      if (attribute.type !== "JSXAttribute") continue;
      const attributeName = name(attribute.name) as string;
      if (names.includes(attributeName)) found.set(attributeName, read(unit, attribute.value as Node, ancestors));
    }
    return found;
  };
  const variantsOf = (primitive: Primitive, variant: Read | undefined): (string | undefined)[] => {
    if (primitive.variants === undefined) return [undefined];
    if (variant === undefined) return [primitive.variants[0]];
    const named = variant.classes.filter((value) => primitive.variants?.includes(value));
    // A variant the scan cannot read is every variant.
    return variant.unread.length > 0 || variant.parameters.length > 0 || named.length === 0
      ? [...primitive.variants]
      : named;
  };

  for (const unit of modules) {
    walk(unit.program, (node, ancestors) => {
      if (node.type !== "JSXOpeningElement") return;
      const exported = unit.primitives.get(name(node.name) ?? "");
      const primitive = exported === undefined ? undefined : PRIMITIVES[exported];
      if (exported === undefined || primitive === undefined) return;
      const found = attributes(unit, node, ancestors, ["className", "variant"]);
      const className = found.get("className") ?? { classes: [], parameters: [], unread: [] };
      const variants = variantsOf(primitive, found.get("variant"));
      for (const expression of className.unread) {
        unread.push({ ...at(unit, node), expression: unit.source.slice(expression.start, expression.end) });
      }
      uses.push({ ...at(unit, node), primitive: exported, variants, classes: className.classes });
      const component = componentName(ancestors);
      if (className.parameters.length > 0) {
        if (component === undefined)
          throw new Error(
            `${at(unit, node).file}:${at(unit, node).line} forwards a parameter outside a named component`,
          );
        forwarders.set(component, {
          primitive: exported,
          variants,
          classes: className.classes,
          parameters: className.parameters,
        });
      }
    });
  }
  for (const unit of modules) {
    walk(unit.program, (node, ancestors) => {
      if (node.type !== "JSXOpeningElement") return;
      const forwarder = forwarders.get(name(node.name) ?? "");
      if (forwarder === undefined) return;
      const found = attributes(unit, node, ancestors, forwarder.parameters);
      const classes = [...forwarder.classes];
      for (const passed of found.values()) {
        classes.push(...passed.classes);
        for (const expression of [...passed.unread]) {
          unread.push({ ...at(unit, node), expression: unit.source.slice(expression.start, expression.end) });
        }
        if (passed.parameters.length > 0) {
          unread.push({ ...at(unit, node), expression: `${passed.parameters.join(", ")} (forwarded twice)` });
        }
      }
      uses.push({ ...at(unit, node), primitive: forwarder.primitive, variants: forwarder.variants, classes });
    });
  }
  return { uses, unread };
}

const baseCache = new Map<string, string[]>();
function baseClasses(primitive: string, variant: string | undefined): string[] {
  const key = `${primitive}:${variant ?? ""}`;
  let classes = baseCache.get(key);
  if (classes === undefined) {
    classes = PRIMITIVES[primitive].classes(variant);
    baseCache.set(key, classes);
  }
  return classes;
}

/**
 * The call-site classes of `use` that one of the primitive's `dark:` utilities outranks: a class with the same
 * variants as the rule has besides `dark`, in the rule's conflict group, whose `dark:` twin the call site does not
 * also give. A rule of another state is the primitive's own answer for that state and is not a finding: a call site
 * that names only a resting ground leaves the hover to the primitive, in both themes.
 */
export function outranked(use: PrimitiveUse): Outranked[] {
  const found: Outranked[] = [];
  for (const variant of use.variants) {
    for (const rule of baseClasses(use.primitive, variant)) {
      const { variants, utility } = classParts(rule);
      if (!variants.includes("dark")) continue;
      const state = variants.filter((part) => part !== "dark");
      const light = [...state, utility].join(":");
      for (const callSite of new Set(use.classes)) {
        const parts = classParts(callSite);
        if (parts.variants.includes("dark") || !sameVariants(parts.variants, state) || !evicts(light, callSite))
          continue;
        if (use.classes.includes(`dark:${callSite}`)) continue;
        found.push({ file: use.file, line: use.line, primitive: use.primitive, variant, callSite, rule });
      }
    }
  }
  return found;
}

/** The class list the primitive renders for `use` in `variant`, as `cn` merges it. */
export function mergedClasses(use: PrimitiveUse, variant: string | undefined, classes = use.classes): string[] {
  return twMerge([...baseClasses(use.primitive, variant), ...classes].join(" ")).split(" ");
}

/**
 * The call-site classes of `use` that contest `rule`, one of the primitive's `dark:` utilities: those with the
 * rule's variants besides `dark`, in its conflict group, whether or not the call site also gives their `dark:` twin.
 */
export function contested(use: PrimitiveUse, variant: string | undefined, rule: string): string[] {
  if (!baseClasses(use.primitive, variant).includes(rule)) return [];
  const { variants, utility } = classParts(rule);
  const state = variants.filter((part) => part !== "dark");
  const light = [...state, utility].join(":");
  return [...new Set(use.classes)].filter((callSite) => {
    const parts = classParts(callSite);
    return !parts.variants.includes("dark") && sameVariants(parts.variants, state) && evicts(light, callSite);
  });
}
