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
import { basename, dirname, join, relative, resolve, sep } from "node:path";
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

export const PRIMITIVE_NAMES = Object.keys(PRIMITIVES);
/** The ui files the table covers, and the ui files that carry a `dark:` utility or pass on a primitive's that does. */
export const PRIMITIVE_FILES = [...new Set(Object.values(PRIMITIVES).map((primitive) => primitive.file))].sort();
export function uiFilesWithDarkRules(): string[] {
  return readdirSync(UI)
    .filter((file) => /\bdark:|buttonVariants\(/.test(readFileSync(join(UI, file), "utf8")))
    .sort();
}

/**
 * One use of a primitive: where, which primitive and variants, and every class list the call site can give it, one per
 * combination of the arms its expression chooses between.
 */
export interface PrimitiveUse {
  file: string;
  line: number;
  primitive: string;
  variants: (string | undefined)[];
  classLists: string[][];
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
  /** Local name to where it comes from, for the named and default imports. */
  imports: Map<string, Origin>;
  /** The names of the module-level functions, classes and variables. */
  declarations: Set<string>;
  /** Exported name to a local name, or to where a re-export comes from. */
  exports: Map<string, string | Origin>;
}

/** An export of another module: the specifier it is imported by, and its export name there. */
interface Origin {
  specifier: string;
  exported: string;
}

/** Whether `specifier`, imported from `file`, names a module in src/components/ui/: by the `@/` alias or a relative path. */
function importsPrimitive(file: string, specifier: string): boolean {
  if (specifier.startsWith("@/components/ui/")) return true;
  return specifier.startsWith(".") && resolve(dirname(file), specifier).startsWith(UI + sep);
}

/** Fills `unit` with the names a module-level statement imports, declares and exports. */
function readNames(unit: Module, statement: Node): void {
  const specifier = (statement.source as Node | null | undefined)?.value as string | undefined;
  if (statement.type === "ImportDeclaration") {
    for (const imported of statement.specifiers as Node[]) {
      if (imported.type === "ImportNamespaceSpecifier") continue;
      const exported = imported.type === "ImportSpecifier" ? (name(imported.imported) as string) : "default";
      unit.imports.set(name(imported.local) as string, { specifier: specifier as string, exported });
    }
    return;
  }
  if (statement.type === "ExportNamedDeclaration") {
    for (const exported of statement.specifiers as Node[]) {
      const local = name(exported.local) as string;
      unit.exports.set(
        name(exported.exported) as string,
        specifier === undefined ? local : { specifier, exported: local },
      );
    }
  }
  const exporting = statement.type === "ExportNamedDeclaration" || statement.type === "ExportDefaultDeclaration";
  const declaration = exporting ? (statement.declaration as Node | null) : statement;
  if (declaration === null) return;
  const names =
    declaration.type === "VariableDeclaration"
      ? (declaration.declarations as Node[]).map((declarator) => name(declarator.id))
      : ["FunctionDeclaration", "ClassDeclaration"].includes(declaration.type)
        ? [name(declaration.id)]
        : [];
  for (const declared of names) {
    if (declared === undefined) continue;
    unit.declarations.add(declared);
    if (statement.type === "ExportNamedDeclaration") unit.exports.set(declared, declared);
  }
  if (statement.type === "ExportDefaultDeclaration") {
    const local = name(declaration) ?? names[0];
    if (local !== undefined) unit.exports.set("default", local);
  }
}

/** The module `specifier` names when `unit` imports it, or undefined for one outside `modules`. */
function importedModule(modules: Map<string, Module>, unit: Module, specifier: string): Module | undefined {
  const base = specifier.startsWith("@/")
    ? join(ROOT, "src", specifier.slice(2))
    : specifier.startsWith(".")
      ? resolve(dirname(unit.file), specifier)
      : undefined;
  if (base === undefined) return undefined;
  const file = [base, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx")].find((path) => modules.has(path));
  return file === undefined ? undefined : modules.get(file);
}

/** The file and name of the module-level component `local` names in `unit`, through its imports and any re-export. */
function declarationOf(modules: Map<string, Module>, unit: Module, local: string): string | undefined {
  if (unit.declarations.has(local)) return componentKey(unit, local);
  let origin = unit.imports.get(local);
  let importer = unit;
  const passed = new Set<Module>();
  while (origin !== undefined) {
    const from = importedModule(modules, importer, origin.specifier);
    if (from === undefined || passed.has(from)) return undefined;
    passed.add(from);
    const exported = from.exports.get(origin.exported);
    if (exported === undefined) return undefined;
    if (typeof exported === "string") {
      if (from.declarations.has(exported)) return componentKey(from, exported);
      origin = from.imports.get(exported);
    } else origin = exported;
    importer = from;
  }
  return undefined;
}
const componentKey = (unit: Module, component: string) => `${unit.file}#${component}`;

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
  const unit: Module = {
    file,
    source,
    program,
    primitives,
    constants,
    properties,
    imports: new Map(),
    declarations: new Set(),
    exports: new Map(),
  };
  for (const statement of program.body as Node[]) readNames(unit, statement);
  return unit;
}

/** One class list an expression can produce, and the arm of each choice that gives it. */
interface Alternative {
  arms: Map<string, string>;
  classes: string[];
}

/** Every class list an expression in a value position can produce, the parameters it passes on, and what it cannot read. */
interface Read {
  alternatives: Alternative[];
  parameters: string[];
  unread: Node[];
}

const NOTHING: Alternative[] = [{ arms: new Map(), classes: [] }];
const EMPTY: Read = { alternatives: NOTHING, parameters: [], unread: [] };
/** More class lists than this at one use is an expression to split, not one to enumerate. */
const MOST_ALTERNATIVES = 1024;

/** The two joined, or undefined when they need different arms of one choice. */
function joined(first: Alternative, second: Alternative): Alternative | undefined {
  const arms = new Map(first.arms);
  for (const [choice, arm] of second.arms) {
    if ((arms.get(choice) ?? arm) !== arm) return undefined;
    arms.set(choice, arm);
  }
  return { arms, classes: [...first.classes, ...second.classes] };
}

/** Every class list of parts that are all given, in order. */
function together(parts: Alternative[][]): Alternative[] {
  return parts.reduce((before, part) => {
    const next = before
      .flatMap((first) => part.map((second) => joined(first, second)))
      .filter((alternative) => alternative !== undefined);
    if (next.length > MOST_ALTERNATIVES)
      throw new Error(`a class expression has over ${MOST_ALTERNATIVES} class lists`);
    return next;
  }, NOTHING);
}

/** Every class list of parts of which one is given: `choice` names what decides, and each part its arm. */
function oneOf(choice: string, parts: [arm: string, part: Alternative[]][]): Alternative[] {
  return parts.flatMap(([arm, part]) => together([[{ arms: new Map([[choice, arm]]), classes: [] }], part]));
}

/** What an expression is read with: its file, the nodes around it, and what a use passes for the component's parameters. */
interface Scope {
  unit: Module;
  enclosing: Node[];
  /** The class lists passed for each parameter; undefined while the component is read on its own. */
  passed?: Map<string, Alternative[]>;
}

/**
 * Reads a `className` (or `variant`) expression. A string contributes its classes; `cn(...)`, a template and an array
 * contribute what all their value positions hold; a conditional, `&&`, `||`, `??` and a `cn` object key contribute one
 * arm at a time, never their conditions. Two choices on the same condition text take the same arm, and choices on
 * different texts are independent of each other. An identifier is a module-level constant of the same file, or, failing
 * that, any one property of that name in the file's object literals (a lookup table's rows, or the rows an identifier
 * was destructured from); a member access `row.x` is any one property named `x` likewise, and `TABLE[key]` any one value
 * of the constant TABLE. An identifier that is none of these and is a parameter of an enclosing function is passed on:
 * the component forwards it. Anything else is unread.
 */
function read({ unit, enclosing, passed }: Scope, expression: Node | null | undefined): Read {
  const parameters: string[] = [];
  const unread: Node[] = [];
  const open = new Set<Node>();
  const text = (node: Node) => unit.source.slice(node.start, node.end);
  // Choices are named by component, so a forwarder's condition and its use's never pass for one.
  const component = enclosing.find((node) => FUNCTIONS.includes(node.type));
  const choice = (label: string) => `${unit.file}:${component?.start} ${label}`;
  const words = (value: string): Alternative[] => [{ arms: new Map(), classes: value.split(/\s+/).filter(Boolean) }];
  const skip = (node: Node): Alternative[] => {
    unread.push(node);
    return NOTHING;
  };
  /** `whenTrue` where `test` holds and `whenFalse` where it does not; `!test` is the other arm of `test`. */
  const decided = (test: Node, whenTrue: Alternative[], whenFalse: Alternative[]): Alternative[] =>
    test.type === "UnaryExpression" && test.operator === "!"
      ? decided(test.argument as Node, whenFalse, whenTrue)
      : oneOf(choice(text(test)), [
          ["true", whenTrue],
          ["false", whenFalse],
        ]);
  /** Any one of `rows`, by the text that looks them up. */
  const row = (lookup: Node, rows: Node[]) =>
    rows.length === 0
      ? NOTHING
      : oneOf(
          choice(text(lookup)),
          rows.map((node) => [String(node.start), visit(node)]),
        );
  const propertyValues = (object: Node): Node[] =>
    (object.properties as Node[]).flatMap((property) => {
      if (property.type === "Property") return [property.value as Node];
      unread.push(property);
      return [];
    });
  /** A lookup table's values: any one of them is read. */
  const tableRows = (table: Node): Node[] | undefined => {
    if (table.type === "TSAsExpression" || table.type === "TSSatisfiesExpression")
      return tableRows(table.expression as Node);
    if (table.type === "ObjectExpression") return propertyValues(table);
    return table.type === "ArrayExpression" ? (table.elements as Node[]) : undefined;
  };
  const visit = (node: Node | null | undefined): Alternative[] => {
    // A node met again inside itself is a constant that names itself.
    if (node === null || node === undefined || open.has(node)) return NOTHING;
    open.add(node);
    const alternatives = visitOpen(node);
    open.delete(node);
    return alternatives;
  };
  const visitOpen = (node: Node): Alternative[] => {
    switch (node.type) {
      case "Literal":
        return typeof node.value === "string" ? words(node.value) : NOTHING;
      case "TemplateLiteral":
        // In source order: a quasi, then the expression that follows it.
        return together(
          (node.quasis as Node[]).flatMap((quasi, index) => [
            words((quasi.value as { cooked: string }).cooked ?? ""),
            visit((node.expressions as Node[])[index]),
          ]),
        );
      case "JSXExpressionContainer":
      case "TSAsExpression":
      case "TSSatisfiesExpression":
      case "TSNonNullExpression":
      case "ParenthesizedExpression":
      case "ChainExpression":
        return visit(node.expression as Node);
      case "ConditionalExpression":
        return decided(node.test as Node, visit(node.consequent as Node), visit(node.alternate as Node));
      case "LogicalExpression": {
        const left = node.left as Node;
        const right = visit(node.right as Node);
        if (node.operator === "&&") return decided(left, right, NOTHING);
        if (node.operator === "||") return decided(left, visit(left), right);
        return oneOf(choice(`${text(left)} ??`), [
          ["left", visit(left)],
          ["right", right],
        ]);
      }
      case "ArrayExpression":
        return together((node.elements as Node[]).map(visit));
      case "ObjectExpression":
        return row(node, propertyValues(node));
      case "CallExpression": {
        const callee = name(node.callee);
        if (callee !== "cn" && callee !== "clsx" && callee !== "twMerge") return skip(node);
        return together(
          (node.arguments as Node[]).flatMap((argument) => {
            if (argument.type !== "ObjectExpression") return [visit(argument)];
            // cn({ "class names": condition }): the keys are the classes.
            return (argument.properties as Node[]).map((property) => {
              const key = property.type === "Property" ? (property.key as Node) : undefined;
              if (key?.type !== "Literal" || typeof key.value !== "string") return skip(property);
              return decided(property.value as Node, words(key.value), NOTHING);
            });
          }),
        );
      }
      case "Identifier": {
        const id = node.name as string;
        if (id === "undefined") return NOTHING;
        const constant = unit.constants.get(id);
        if (constant !== undefined) return visit(constant);
        const rows = unit.properties.get(id);
        if (rows !== undefined) return row(node, rows);
        if (!enclosing.some((scope) => parameterNames(scope).includes(id))) return skip(node);
        parameters.push(id);
        return passed?.get(id) ?? NOTHING;
      }
      case "MemberExpression": {
        if (node.computed === true) {
          const table = name(node.object);
          const constant = table === undefined ? undefined : unit.constants.get(table);
          if (constant === undefined) return skip(node);
          const rows = tableRows(constant);
          return rows === undefined ? visit(constant) : row(node, rows);
        }
        const rows = unit.properties.get(name(node.property) as string);
        return rows === undefined ? skip(node) : row(node, rows);
      }
      default:
        return skip(node);
    }
  };
  const alternatives = visit(expression);
  // An expression read in both arms of a choice is one source.
  return { alternatives, parameters: [...new Set(parameters)], unread: [...new Set(unread)] };
}

/** The class lists of `alternatives`, each once. */
function classLists(alternatives: Alternative[]): string[][] {
  return [...new Map(alternatives.map(({ classes }) => [classes.join(" "), classes])).values()];
}

const FUNCTIONS = ["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"];

/** The names a function's parameters bind, destructured ones included. */
function parameterNames(scope: Node): string[] {
  if (!FUNCTIONS.includes(scope.type)) return [];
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

/** The text of each .tsx file under src/ outside the primitives and of each index.ts, by absolute path. */
function sourceTexts(): Map<string, string> {
  const paths = readdirSync(join(ROOT, "src"), { recursive: true, encoding: "utf8" })
    .filter(
      (path) =>
        (path.endsWith(".tsx") || basename(path) === "index.ts") && !path.startsWith(join("components", "ui") + sep),
    )
    .sort();
  return new Map(paths.map((path) => [join(ROOT, "src", path), readFileSync(join(ROOT, "src", path), "utf8")]));
}

/** One place where a component outside ui/ hands parameters of its own to a primitive's `className`. */
interface Forwarder {
  primitive: string;
  variants: (string | undefined)[];
  className: Node;
  scope: Scope;
  parameters: string[];
}

/**
 * Every use of a table primitive in `sources` (by default src/ outside ui/), with the class lists its call site can
 * give it, and each class source the scan could not read. A component that forwards a parameter to a primitive's
 * `className` counts at each of its own uses, with what that use passes. A use is matched to the component its own file
 * declares or imports by that name, never to one of the same name in another file.
 */
export function primitiveUses(sources: Map<string, string> = sourceTexts()): {
  uses: PrimitiveUse[];
  unread: Unread[];
} {
  const modules = new Map([...sources].map(([file, source]) => [file, readModule(file, source)]));
  const uses: PrimitiveUse[] = [];
  const unread: Unread[] = [];
  /** By the component's file and name: see {@link componentKey}. */
  const forwarders = new Map<string, Forwarder[]>();
  const at = (unit: Module, node: Node) => ({
    file: relative(ROOT, unit.file).split(sep).join("/"),
    line: unit.source.slice(0, node.start).split("\n").length,
  });
  const attribute = (element: Node, wanted: string): Node | undefined =>
    (element.attributes as Node[]).find((node) => node.type === "JSXAttribute" && name(node.name) === wanted)?.value as
      Node | undefined;
  const variantsOf = (primitive: Primitive, variant: Read | undefined): (string | undefined)[] => {
    if (primitive.variants === undefined) return [undefined];
    if (variant === undefined) return [primitive.variants[0]];
    const given = new Set(variant.alternatives.flatMap(({ classes }) => classes));
    const named = [...given].filter((value) => primitive.variants?.includes(value));
    // A variant the scan cannot read is every variant.
    return variant.unread.length > 0 || variant.parameters.length > 0 || named.length === 0
      ? [...primitive.variants]
      : named;
  };

  for (const unit of modules.values()) {
    walk(unit.program, (node, ancestors) => {
      if (node.type !== "JSXOpeningElement") return;
      const exported = unit.primitives.get(name(node.name) ?? "");
      const primitive = exported === undefined ? undefined : PRIMITIVES[exported];
      if (exported === undefined || primitive === undefined) return;
      const scope: Scope = { unit, enclosing: ancestors };
      const classNode = attribute(node, "className");
      const className = classNode === undefined ? EMPTY : read(scope, classNode);
      const variantNode = attribute(node, "variant");
      const variants = variantsOf(primitive, variantNode === undefined ? undefined : read(scope, variantNode));
      for (const expression of className.unread) {
        unread.push({ ...at(unit, node), expression: unit.source.slice(expression.start, expression.end) });
      }
      uses.push({ ...at(unit, node), primitive: exported, variants, classLists: classLists(className.alternatives) });
      if (classNode !== undefined && className.parameters.length > 0) {
        const component = componentName(ancestors);
        if (component === undefined)
          throw new Error(
            `${at(unit, node).file}:${at(unit, node).line} forwards a parameter outside a named component`,
          );
        const key = componentKey(unit, component);
        const { parameters } = className;
        forwarders.set(key, [
          ...(forwarders.get(key) ?? []),
          { primitive: exported, variants, className: classNode, scope, parameters },
        ]);
      }
    });
  }
  for (const unit of modules.values()) {
    walk(unit.program, (node, ancestors) => {
      if (node.type !== "JSXOpeningElement") return;
      const local = name(node.name);
      const key = local === undefined ? undefined : declarationOf(modules, unit, local);
      for (const forwarder of (key === undefined ? undefined : forwarders.get(key)) ?? []) {
        const passed = new Map<string, Alternative[]>();
        for (const parameter of forwarder.parameters) {
          const value = attribute(node, parameter);
          if (value === undefined) continue;
          const given = read({ unit, enclosing: ancestors }, value);
          passed.set(parameter, given.alternatives);
          for (const expression of given.unread) {
            unread.push({ ...at(unit, node), expression: unit.source.slice(expression.start, expression.end) });
          }
          if (given.parameters.length > 0) {
            unread.push({ ...at(unit, node), expression: `${given.parameters.join(", ")} (forwarded twice)` });
          }
        }
        const { alternatives } = read({ ...forwarder.scope, passed }, forwarder.className);
        const { primitive, variants } = forwarder;
        uses.push({ ...at(unit, node), primitive, variants, classLists: classLists(alternatives) });
      }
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
 * variants as the rule has besides `dark`, in the rule's conflict group, whose `dark:` twin is missing from a class
 * list that holds it. A rule of another state is the primitive's own answer for that state and is not a finding: a
 * call site that names only a resting ground leaves the hover to the primitive, in both themes.
 */
export function outranked(use: PrimitiveUse): Outranked[] {
  const found: Outranked[] = [];
  for (const variant of use.variants) {
    for (const rule of baseClasses(use.primitive, variant)) {
      const losing = use.classLists.flatMap((classes) =>
        contested(use, variant, rule, classes).filter((callSite) => !classes.includes(`dark:${callSite}`)),
      );
      for (const callSite of new Set(losing)) {
        found.push({ file: use.file, line: use.line, primitive: use.primitive, variant, callSite, rule });
      }
    }
  }
  return found;
}

/** The class list the primitive renders for `use` in `variant` when it is given `classes`, as `cn` merges it. */
export function mergedClasses(use: PrimitiveUse, variant: string | undefined, classes: string[]): string[] {
  return twMerge([...baseClasses(use.primitive, variant), ...classes].join(" ")).split(" ");
}

/**
 * The classes of `classes`, one of the class lists of `use`, that contest `rule`, one of the primitive's `dark:`
 * utilities: those with the rule's variants besides `dark`, in its conflict group, whether or not their `dark:` twin is
 * also given. A rule without `dark:` is contested by none.
 */
export function contested(use: PrimitiveUse, variant: string | undefined, rule: string, classes: string[]): string[] {
  if (!baseClasses(use.primitive, variant).includes(rule)) return [];
  const { variants, utility } = classParts(rule);
  if (!variants.includes("dark")) return [];
  const state = variants.filter((part) => part !== "dark");
  const light = [...state, utility].join(":");
  return [...new Set(classes)].filter((callSite) => {
    const parts = classParts(callSite);
    return !parts.variants.includes("dark") && sameVariants(parts.variants, state) && evicts(light, callSite);
  });
}
