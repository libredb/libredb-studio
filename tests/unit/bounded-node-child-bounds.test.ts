/**
 * The bound each test that runs a bounded Node child (tests/helpers/bounded-node-child.ts) gives `test()`: above the
 * child's spawn timeout, the start allowance plus the child's case budget, so a child that hangs fails on its own
 * timeout with its exit named, never first on bun's per-test timeout, which names no child.
 *
 * The callers are read from the TypeScript syntax tree of every tracked test file that names the helper, rather than
 * listed here, so a new one is held to the rule as soon as it lands, and raising the allowance fails here for every
 * bound it passes. A child is a variable whose initializer calls `boundedChild`, directly or through a function of the
 * same file whose body calls it, and its case budget is the `caseBudgetMs` of that call. A bound or a budget is read
 * when it is a number literal, a `const` of the file, `CHILD_START_ALLOWANCE_MS`, or those joined by `+` or `*`.
 *
 * Names are read by their text and not by their scope, so a child, a function that makes one, a budget or a bound whose
 * name the file declares more than once is a finding. So is every use of a child but `build`, `remove` and a call of
 * `run`, every use of `boundedChild` or of a function that makes a child but the call that initializes one, and a
 * budget or a bound written any other way: a caller this check cannot read fails here rather than passing unchecked.
 *
 * Each `run` is held to its own child's timeout: a test that runs a child after other work needs a bound above that
 * work too, which no reading of the text can measure.
 *
 * Every other spawn under tests/ that states a `timeout` is held to the same rule, on Linux and on Windows: bun stops a
 * test at its bound and kills the child it waits for, so a timeout at or above that bound never applies (#3809). Such a
 * spawn is followed out of the functions around it, by scope and through imports, to every test and hook that runs it.
 * The bound is the test's or hook's own, or else the file's `setDefaultTimeout`, or else the default. A timeout that is
 * a parameter is read from each call.
 *
 * A spawn is a call of a function of node:child_process or of Bun by its own name. Its options are an object literal of
 * plain `key: value` pairs, or a `const` of one that only spawns take. Any other options, any other use of such a
 * function or of `Bun`, and any other load of its module or of a file that holds such a spawn than a named import are
 * findings, and so is a timeout, a bound or a `setDefaultTimeout` this check cannot read or follow. A spawn that runs as
 * its file loads has no such bound. Not seen here are a module loaded by a computed path, and a spawn that a script
 * outside tests/ makes for a test, also with a timeout the test hands it: that test states its own bound.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import * as ts from "typescript/ast";
import { parseSources } from "../../scripts/typescript-syntax.mjs";
import { CHILD_START_ALLOWANCE_MS } from "../helpers/bounded-node-child";
import { platformTimeoutMs } from "../helpers/platform-timeout";
import { trackedFiles } from "../helpers/repo-text-scope";
import { WINDOWS_PER_TEST_TIMEOUT_MS } from "../runner/options";

const REPOSITORY_ROOT = path.resolve(import.meta.dir, "../..");

/** The helper and this file: neither runs a child of its own. */
const NOT_A_CALLER = new Set(["tests/helpers/bounded-node-child.ts", "tests/unit/bounded-node-child-bounds.test.ts"]);

/** A file that names the helper or its module, and so may hold a child. */
const NAMES_THE_HELPER = /\bboundedChild\b|bounded-node-child/;

/** The functions bun:test runs a test through, by the name the callee's chain starts at. */
const TEST_FUNCTIONS: ReadonlySet<string> = new Set(["test", "it"]);

/** What reading one file found: each finding, naming the file and a line, and whether a run was checked. */
interface FileRead {
  readonly findings: readonly string[];
  readonly ran: boolean;
}

/** The names one file declares: the lines each is declared on, and the initializer of each `const`. */
interface Names {
  readonly lines: ReadonlyMap<string, readonly number[]>;
  readonly constants: ReadonlyMap<string, ts.Expression>;
  /** The names each name this file imports is declared among, when the check read the file it comes from. */
  readonly imported: Map<string, Names>;
}

/** `node` with every parenthesis, `as`, `satisfies` and `!` around it stepped over. */
function inner(node: ts.Expression): ts.Expression {
  let at = node;
  while (
    ts.isParenthesizedExpression(at) ||
    ts.isNonNullExpression(at) ||
    ts.isAsExpression(at) ||
    ts.isSatisfiesExpression(at)
  ) {
    at = at.expression;
  }
  return at;
}

/** Every node under `root`, `root` included, in source order. */
function nodesUnder(root: ts.Node): ts.Node[] {
  const found: ts.Node[] = [];
  const visit = (node: ts.Node): void => {
    found.push(node);
    node.forEachChild(visit);
  };
  visit(root);
  return found;
}

/** The line `node` starts on, counted from 1. */
function lineOf(node: ts.Node, tree: ts.SourceFile): number {
  return tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1;
}

/** Whether the identifier `node` is the name its parent gives a variable, a function, a class or an import. */
function isDeclared(node: ts.Identifier): boolean {
  const parent = node.parent;
  return (
    (ts.isVariableDeclaration(parent) ||
      ts.isBindingElement(parent) ||
      ts.isParameterDeclaration(parent) ||
      ts.isFunctionDeclaration(parent) ||
      ts.isFunctionExpression(parent) ||
      ts.isClassDeclaration(parent) ||
      ts.isImportSpecifier(parent) ||
      ts.isImportClause(parent) ||
      ts.isNamespaceImport(parent)) &&
    parent.name === node
  );
}

/** Whether the identifier `node` reads a variable, rather than declaring one or naming a member. */
function isRead(node: ts.Identifier): boolean {
  const parent = node.parent;
  if (ts.isShorthandPropertyAssignment(parent) || ts.isExportSpecifier(parent)) return true;
  return (parent as { readonly name?: ts.Node }).name !== node;
}

/** The names declared in a file of `nodes`. */
function namesOf(nodes: readonly ts.Node[], tree: ts.SourceFile): Names {
  const lines = new Map<string, number[]>();
  const constants = new Map<string, ts.Expression>();
  for (const node of nodes) {
    if (ts.isIdentifier(node) && isDeclared(node)) {
      lines.set(node.text, [...(lines.get(node.text) ?? []), lineOf(node, tree)]);
    }
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer !== undefined &&
      (node.parent.flags & ts.NodeFlags.Const) !== 0
    ) {
      constants.set(node.name.text, node.initializer);
    }
  }
  return { lines, constants, imported: new Map() };
}

/** Why `name` cannot be read by its text alone, or undefined when the file declares it at most once. */
function ambiguity(name: string, names: Names): string | undefined {
  const lines = names.lines.get(name) ?? [];
  return lines.length > 1 ? `${name} is declared more than once, on lines ${lines.join(", ")}` : undefined;
}

/** The identifier a callee's chain of property reads starts at, as `test` for `test.skip`, or undefined. */
function chainRoot(callee: ts.Expression): string | undefined {
  let at = inner(callee);
  while (ts.isPropertyAccessExpression(at)) at = inner(at.expression);
  return ts.isIdentifier(at) ? at.text : undefined;
}

/**
 * The value of a bound or a budget, or the text that says what of it this file cannot read. A call of
 * `platformTimeoutMs` is read only for a `platform`, as its value there.
 */
function numberOf(
  node: ts.Expression,
  names: Names,
  seen: readonly string[] = [],
  platform?: NodeJS.Platform,
): number | string {
  const at = inner(node);
  const unread = `\`${at.getText()}\` is not a value this check reads`;
  if (ts.isNumericLiteral(at)) return Number(at.text);
  if (platform !== undefined && ts.isCallExpression(at) && chainRoot(at.expression) === "platformTimeoutMs") {
    const base = numberOf(at.arguments[0], names, seen, platform);
    return typeof base === "string" ? base : platformTimeoutMs(base, platform);
  }
  if (ts.isIdentifier(at)) {
    const ambiguous = ambiguity(at.text, names);
    if (ambiguous !== undefined) return ambiguous;
    const initializer = names.constants.get(at.text);
    if (initializer === undefined) {
      const from = names.imported.get(at.text);
      if (from?.constants.has(at.text)) return numberOf(at, from, [], platform);
      return at.text === "CHILD_START_ALLOWANCE_MS" ? CHILD_START_ALLOWANCE_MS : unread;
    }
    return seen.includes(at.text) ? unread : numberOf(initializer, names, [...seen, at.text], platform);
  }
  if (ts.isBinaryExpression(at)) {
    const left = numberOf(at.left, names, seen, platform);
    const right = numberOf(at.right, names, seen, platform);
    if (typeof left === "string") return left;
    if (typeof right === "string") return right;
    if (at.operatorToken.kind === ts.SyntaxKind.PlusToken) return left + right;
    if (at.operatorToken.kind === ts.SyntaxKind.AsteriskToken) return left * right;
  }
  return unread;
}

/** The `caseBudgetMs` a `boundedChild` call states, or the text that says why this file cannot read it. */
function caseBudgetOf(call: ts.CallExpression, names: Names): number | string {
  const unread = "its spec is not an object literal that states caseBudgetMs";
  const spec = call.arguments[0] === undefined ? undefined : inner(call.arguments[0]);
  // A spread may state a budget of its own over the one written beside it.
  if (spec === undefined || !ts.isObjectLiteralExpression(spec) || spec.properties.some(ts.isSpreadAssignment)) {
    return unread;
  }
  for (const property of spec.properties) {
    if (ts.isPropertyAssignment(property) && ts.isIdentifier(property.name) && property.name.text === "caseBudgetMs") {
      return numberOf(property.initializer, names);
    }
  }
  return unread;
}

/** The test a finding names: its title when it states one as a literal, and its line. */
function testNamed(call: ts.CallExpression, tree: ts.SourceFile): string {
  const title = call.arguments[0];
  const literal = ts.isStringLiteral(title) || ts.isNoSubstitutionTemplateLiteral(title) ? ` "${title.text}"` : "";
  return `test${literal} (line ${lineOf(call, tree)})`;
}

/** The innermost `test()` or `it()` call whose callback holds `node`, or undefined. */
function testAround(node: ts.Node): ts.CallExpression | undefined {
  for (let at = node; at.parent !== undefined; at = at.parent) {
    const call = at.parent;
    if (ts.isCallExpression(call) && call.arguments[1] === at && TEST_FUNCTIONS.has(chainRoot(call.expression) ?? "")) {
      return call;
    }
  }
  return undefined;
}

/** The name of the variable whose initializer is `node`, whatever parentheses or type assertions stand between. */
function variableNameOf(node: ts.Expression): ts.Identifier | undefined {
  let at: ts.Node = node.parent;
  while (ts.isExpression(at) && inner(at) === node) at = at.parent;
  return ts.isVariableDeclaration(at) && ts.isIdentifier(at.name) ? at.name : undefined;
}

/** The text of that name, or undefined. */
function variableOf(node: ts.Expression): string | undefined {
  return variableNameOf(node)?.text;
}

/** The names of the file's functions whose text holds `node`. */
function functionsAround(node: ts.Node): string[] {
  const found: string[] = [];
  for (let at = node.parent; at !== undefined; at = at.parent) {
    let name: string | undefined;
    if (ts.isFunctionDeclaration(at)) name = at.name?.text;
    if (ts.isArrowFunction(at) || ts.isFunctionExpression(at)) name = variableOf(at);
    if (name !== undefined) found.push(name);
  }
  return found;
}

/** What the tree of `file` holds. */
function readFile(file: string, tree: ts.SourceFile): FileRead {
  const findings: string[] = [];
  let ran = false;
  const nodes = nodesUnder(tree);
  const names = namesOf(nodes, tree);
  const identifiers = nodes.filter(ts.isIdentifier);
  const finding = (node: ts.Node, text: string): void => {
    findings.push(`${file}: line ${lineOf(node, tree)}: ${text}`);
  };
  /** The call whose callee is the bare identifier `node`, or undefined. */
  const callOf = (node: ts.Identifier): ts.CallExpression | undefined =>
    ts.isCallExpression(node.parent) && node.parent.expression === node ? node.parent : undefined;

  // The boundedChild call behind each name that makes a child: boundedChild itself, for which each use is its own call,
  // and each function of the file that holds such a call.
  const factories = new Map<string, ts.CallExpression>();
  const uses: { readonly node: ts.Identifier; readonly call: ts.CallExpression }[] = [];
  for (const node of identifiers) {
    if (node.text !== "boundedChild") continue;
    if (ts.isImportSpecifier(node.parent) && node.parent.propertyName === undefined) continue;
    const call = callOf(node);
    if (call === undefined) {
      finding(node, "boundedChild is used other than by calling it, so what it makes is not read");
      continue;
    }
    const around = functionsAround(call);
    if (around.length === 0) uses.push({ node, call });
    for (const name of around) {
      if (factories.has(name) && ambiguity(name, names) === undefined) {
        finding(call, `${name} calls boundedChild more than once, so its budget is not read`);
      }
      factories.set(name, call);
    }
  }
  for (const node of identifiers) {
    const call = factories.get(node.text);
    if (call !== undefined && isRead(node)) uses.push({ node, call });
  }

  // The children and their budgets: each use of those names has to initialize a variable.
  const budgets = new Map<string, number>();
  for (const { node, call } of uses) {
    const made = callOf(node);
    const child = made === undefined ? undefined : variableOf(made);
    if (child === undefined) {
      finding(node, `the use of ${node.text} does not initialize a variable, so the child it makes is not read`);
      continue;
    }
    const budget = ambiguity(node.text, names) ?? ambiguity(child, names) ?? caseBudgetOf(call, names);
    if (typeof budget === "string") finding(node, `the timeout of ${child} is not read: ${budget}`);
    else budgets.set(child, budget);
  }

  // Every use of a child: a run is held to the bound of the test it runs in.
  for (const node of identifiers) {
    const budget = budgets.get(node.text);
    if (budget === undefined || !isRead(node)) continue;
    const child = node.text;
    const access = node.parent;
    const member = ts.isPropertyAccessExpression(access) ? access.name.text : undefined;
    if (member === "build" || member === "remove") continue;
    if (member !== "run" || !ts.isCallExpression(access.parent) || access.parent.expression !== access) {
      finding(node, `${child} is used other than by build, remove or a call of run, so its runs are not read`);
      continue;
    }
    const around = testAround(node);
    if (around === undefined) {
      finding(node, `the run of ${child} is not in the callback of a test() this check reads`);
      continue;
    }
    ran = true;
    const timeout = CHILD_START_ALLOWANCE_MS + budget;
    const where = `${file}: ${testNamed(around, tree)} runs ${child}, whose spawn timeout is ${timeout} ms`;
    const bound = around.arguments[2] === undefined ? undefined : numberOf(around.arguments[2], names);
    if (bound === undefined) findings.push(`${where}, with no bound of its own`);
    else if (typeof bound === "string") findings.push(`${where}, with a bound that is not read: ${bound}`);
    else if (bound <= timeout) findings.push(`${where}, with a bound of ${bound} ms`);
  }
  return { findings, ran };
}

/** The calls that start a child, by the last name of the callee's chain: node:child_process's and Bun's. */
const SPAWNS = /^(?:spawn|spawnSync|exec|execSync|execFile|execFileSync|fork)$/;

/** The modules that export those functions. */
const SPAWN_MODULES = /^(?:(?:node:)?child_process|bun)$/;

/** The functions whose callback bun:test bounds: a test's, testIf of tests/helpers/posix-tools.ts included, or a hook's. */
const BOUNDED = /^(?:test|it|testIf|beforeAll|beforeEach|afterEach|afterAll)$/;

/** The functions that only group tests, so what their callback calls outside a test runs as the file loads. */
const GROUPS = /^(?:describe|describeIf|describeIfPosixShell)$/;

/**
 * The platforms a bound is held on, each with the bound of a test or a hook that states none: Bun's own default, which
 * the runner raises on Windows.
 */
const DEFAULT_BOUNDS = [
  ["linux", 5_000],
  ["win32", WINDOWS_PER_TEST_TIMEOUT_MS],
] as const;

type FunctionNode = ts.FunctionDeclaration | ts.FunctionExpression | ts.ArrowFunction;

/** One parsed file. */
interface Module {
  readonly path: string;
  readonly tree: ts.SourceFile;
  readonly names: Names;
  readonly identifiers: readonly ts.Identifier[];
  /** The `setDefaultTimeout` calls of the file that count for every test below them. */
  readonly defaults: readonly ts.CallExpression[];
  /** Each literal the file loads a module by, and whether a static import of nothing but names holds it. */
  readonly loads: readonly { readonly from: ts.StringLiteral; readonly named: boolean }[];
}

/**
 * A spawn's timeout: the expression that states it and the names it is read among, the text that says why it is not
 * read, or the parameter that holds it, itself or in its `member`, whose value each call of the function states.
 */
type Timeout =
  | string
  | { readonly stated: ts.Expression; readonly names: Names }
  | { readonly parameter: ts.ParameterDeclaration; readonly member?: string };

function isFunction(node: ts.Node): node is FunctionNode {
  return ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node);
}

/** The name the callee's chain starts at, its calls stepped over too, as `test` for `test.skipIf(x).each(y)`. */
function runnerName(callee: ts.Expression): string {
  let at = inner(callee);
  while (ts.isPropertyAccessExpression(at) || ts.isCallExpression(at)) at = inner(at.expression);
  return ts.isIdentifier(at) ? at.text : "";
}

/** The value the object literal `object` states for `name`, undefined when it states none, or why that is not read. */
function memberOf(object: ts.ObjectLiteralExpression, name: string): ts.Expression | string | undefined {
  let stated: ts.Expression | undefined;
  for (const property of object.properties) {
    if (ts.isSpreadAssignment(property)) return "the object holds a spread";
    if (!ts.isIdentifier(property.name)) return `the key ${property.name.getText()} is not a plain name`;
    if (property.name.text !== name) continue;
    if (!ts.isPropertyAssignment(property)) return `${name} is not stated as \`${name}: value\``;
    stated = property.initializer;
  }
  return stated;
}

/** The timeout the expression `value` gives a spawn. */
function timeoutOf(value: ts.Expression, names: Names): Timeout {
  const at = inner(value);
  const root = ts.isPropertyAccessExpression(at) ? inner(at.expression) : at;
  if (ts.isIdentifier(root)) {
    const member = ts.isPropertyAccessExpression(at) ? at.name.text : undefined;
    for (let around: ts.Node = root; around !== undefined; around = around.parent) {
      const parameter = isFunction(around)
        ? around.parameters.find(({ name }) => ts.isIdentifier(name) && name.text === root.text)
        : undefined;
      if (parameter !== undefined) return { parameter, member };
    }
  }
  return { stated: value, names };
}

/** The value `timeout` takes from `call`, a call in `caller` of the function `made` holds, or `timeout` itself. */
function timeoutAt(
  timeout: Timeout,
  called: FunctionNode,
  call: ts.CallExpression | undefined,
  caller: Names,
  made: Names,
): Timeout {
  if (typeof timeout === "string" || !("parameter" in timeout) || timeout.parameter.parent !== called) return timeout;
  const { parameter, member } = timeout;
  const unread = `the call does not state ${member ?? parameter.name.getText()} in a way this check reads`;
  if (call === undefined || call.arguments.some(ts.isSpreadElement)) return unread;
  const argument = call.arguments[called.parameters.indexOf(parameter)];
  if (argument === undefined) {
    return parameter.initializer === undefined || member !== undefined
      ? unread
      : timeoutOf(parameter.initializer, made);
  }
  if (member === undefined) return timeoutOf(argument, caller);
  const object = inner(argument);
  if (ts.isObjectLiteralExpression(object)) {
    const stated = memberOf(object, member);
    return stated === undefined || typeof stated === "string" ? unread : timeoutOf(stated, caller);
  }
  const passed = timeoutOf(argument, caller);
  return typeof passed === "object" && "parameter" in passed && passed.member === undefined
    ? { ...passed, member }
    : unread;
}

/** The scope that holds what the identifier `name` declares: the nearest block, function or file around it. */
function scopeOf(name: ts.Identifier): ts.Node {
  let at: ts.Node = ts.isFunctionDeclaration(name.parent) ? name.parent.parent : name.parent;
  while (!ts.isBlock(at) && !ts.isSourceFile(at) && !ts.isFunctionLike(at)) at = at.parent;
  return at;
}

/** The scope `use` finds its name in, among the `declared` identifiers of that name, or undefined. */
function scopeRead(use: ts.Identifier, declared: readonly ts.Identifier[]): ts.Node | undefined {
  const scopes = new Set(declared.map(scopeOf));
  let at: ts.Node | undefined = use;
  while (at !== undefined && !scopes.has(at)) at = at.parent;
  return at;
}

/** The literals `nodes` load a module by. */
function loadsOf(nodes: readonly ts.Node[]): Module["loads"] {
  return nodes.filter(ts.isStringLiteral).flatMap((from) => {
    const { parent } = from;
    if (ts.isImportDeclaration(parent)) {
      const clause = parent.importClause;
      if (clause === undefined) return [];
      const bindings = clause.namedBindings;
      return [{ from, named: clause.name === undefined && bindings !== undefined && ts.isNamedImports(bindings) }];
    }
    const loader = ts.isCallExpression(parent) ? parent.expression : undefined;
    const loads =
      ts.isExportDeclaration(parent) ||
      loader?.kind === ts.SyntaxKind.ImportKeyword ||
      (loader !== undefined && ts.isIdentifier(loader) && loader.text === "require");
    return loads ? [{ from, named: false }] : [];
  });
}

/** Whether `node` is `Bun`, or `Bun` as a member of the global object. */
function isBun(node: ts.Expression): boolean {
  const at = inner(node);
  return (ts.isPropertyAccessExpression(at) ? at.name : at).getText() === "Bun";
}

/** The spawns of `module`, and each use of a spawning function that is not a call of it. */
function spawnsOf(module: Module): { calls: Map<ts.CallExpression, string>; others: ts.Identifier[] } {
  const calls = new Map<ts.CallExpression, string>();
  const others: ts.Identifier[] = [];
  for (const node of module.identifiers) {
    const { parent } = node;
    if (!SPAWNS.test(node.text) || ts.isQualifiedName(parent)) continue;
    const member = ts.isPropertyAccessExpression(parent) && parent.name === node ? parent : undefined;
    if (member === undefined ? !isRead(node) : !isBun(member.expression)) continue;
    // A name the file declares other than by importing it is its own.
    const own = module.identifiers.filter(
      (other) => other.text === node.text && isDeclared(other) && !ts.isImportSpecifier(other.parent),
    );
    if (member === undefined && !ts.isBindingElement(parent) && scopeRead(node, own) !== undefined) continue;
    const callee = member ?? node;
    if (ts.isCallExpression(callee.parent) && callee.parent.expression === callee) calls.set(callee.parent, node.text);
    else others.push(node);
  }
  return { calls, others };
}

/** The object literal that holds the options of `call`, undefined when it states none, or why they are not read. */
function optionsOf(
  call: ts.CallExpression,
  module: Module,
  spawns: ReadonlyMap<ts.CallExpression, string>,
): ts.ObjectLiteralExpression | string | undefined {
  const last = call.arguments.at(-1);
  if (last === undefined) return undefined;
  let at = inner(last);
  if (ts.isIdentifier(at)) {
    const { text } = at;
    const named = module.identifiers.filter((other) => other.text === text);
    const declared = named.filter(isDeclared);
    const scope = scopeRead(at, declared);
    const variable = declared.find((other) => scopeOf(other) === scope)?.parent;
    const taken = named
      .filter((use) => isRead(use) && scopeRead(use, declared) === scope)
      .every(({ parent }) => ts.isCallExpression(parent) && spawns.has(parent));
    if (
      taken &&
      variable !== undefined &&
      ts.isVariableDeclaration(variable) &&
      variable.initializer !== undefined &&
      (variable.parent.flags & ts.NodeFlags.Const) !== 0
    ) {
      at = inner(variable.initializer);
    }
  }
  if (ts.isObjectLiteralExpression(at)) return at;
  // The command or its arguments: no options follow them.
  if (ts.isArrayLiteralExpression(at) || ts.isStringLiteral(at)) return undefined;
  return `\`${last.getText()}\` is not an object literal, nor a const of one that only spawns take`;
}

/**
 * The findings of every spawn of `sources` that states a timeout, followed to each test or hook that runs it. `held`
 * takes each file that has such a test or hook with the spawn it runs, less the spawn's line.
 */
function spawnFindings(
  sources: readonly { path: string }[],
  trees: readonly ts.SourceFile[],
  held = new Set<string>(),
): string[] {
  const modules = trees.map((tree, index): Module => {
    const nodes = nodesUnder(tree);
    const calls = nodes.filter(ts.isCallExpression);
    const first = calls.find(({ expression }) =>
      [BOUNDED, GROUPS].some((runners) => runners.test(runnerName(expression))),
    );
    return {
      path: sources[index].path,
      tree,
      names: namesOf(nodes, tree),
      identifiers: nodes.filter(ts.isIdentifier),
      defaults: calls.filter(
        (call) =>
          runnerName(call.expression) === "setDefaultTimeout" &&
          ts.isExpressionStatement(call.parent) &&
          call.parent.parent === tree &&
          (first === undefined || call.pos < first.pos),
      ),
      loads: loadsOf(nodes),
    };
  });
  // Each load of a file read here: a name a static import takes under its own name, or else what is loaded unfollowed,
  // which is one name when an import renames it.
  const stem = (file: string): string => file.replace(/\.[cm]?[jt]sx?$/, "").replace(/\/index$/, "");
  const byStem = new Map(modules.map((module) => [stem(module.path), module]));
  const imports: { module: Module; name: string; source: Module }[] = [];
  const unfollowed: { module: Module; node: ts.Node; name?: string; source: Module }[] = [];
  for (const user of modules) {
    for (const { from, named } of user.loads) {
      const source = byStem.get(stem(path.posix.join(path.posix.dirname(user.path), from.text)));
      if (source === undefined || !from.text.startsWith(".")) continue;
      if (!named) unfollowed.push({ module: user, node: from, source });
      for (const specifier of named ? nodesUnder(from.parent).filter(ts.isImportSpecifier) : []) {
        const name = specifier.name.text;
        if (specifier.propertyName !== undefined) {
          unfollowed.push({ module: user, node: from, name: specifier.propertyName.text, source });
          continue;
        }
        imports.push({ module: user, name, source });
        user.names.imported.set(name, source.names);
      }
    }
  }

  const findings = new Set<string>();
  const finding = (module: Module, node: ts.Node, text: string): void => {
    findings.add(`${module.path}: line ${lineOf(node, module.tree)}: ${text}`);
  };

  /** Holds `timeout` to the bound of the test or hook whose callback is `callback`, an argument of `call`. */
  const hold = (module: Module, call: ts.CallExpression, callback: ts.Node, spawn: string, timeout: Timeout): void => {
    const own = call.arguments[call.arguments.findIndex((argument) => argument === callback) + 1];
    const stated = own ?? module.defaults.filter((set) => set.pos < call.pos).at(-1)?.arguments[0];
    const runs = `${runnerName(call.expression)} runs ${spawn}`;
    held.add(`${module.path} runs ${spawn.replace(/ line \d+$/, "")}`);
    if (typeof timeout === "string") return finding(module, call, `${runs}, whose timeout is not read: ${timeout}`);
    if ("parameter" in timeout) return finding(module, call, `${runs}, whose timeout a parameter no call states holds`);
    for (const [platform, byDefault] of DEFAULT_BOUNDS) {
      const limit = numberOf(timeout.stated, timeout.names, [], platform);
      const bound = stated === undefined ? byDefault : numberOf(stated, module.names, [], platform);
      if (typeof limit === "string") return finding(module, call, `${runs}, whose timeout is not read: ${limit}`);
      if (typeof bound === "string") return finding(module, call, `${runs}, with a bound that is not read: ${bound}`);
      if (bound > limit) continue;
      const states = own === undefined ? "the default bound" : "a bound";
      return finding(
        module,
        call,
        `${runs}, whose timeout is ${limit} ms, with ${states} of ${bound} ms on ${platform}`,
      );
    }
  };

  /**
   * Follows what runs at `node` out to the test, the hook or the named function around it, and on to each use of that
   * function. What a test, a hook or a function does with a function it does not call counts as a run of it there;
   * `deferred` says that nothing up to `node` has called it.
   */
  const follow = (
    module: Module,
    node: ts.Node,
    spawn: string,
    timeout: Timeout,
    deferred: boolean,
    through: readonly ts.Node[],
  ): void => {
    let later = deferred;
    for (let at = node; at.parent !== undefined; at = at.parent) {
      if (!isFunction(at)) {
        later ||= ts.isFunctionLike(at);
        continue;
      }
      if (ts.isCallExpression(at.parent) && at.parent.expression !== at) {
        const runner = runnerName(at.parent.expression);
        if (BOUNDED.test(runner)) return hold(module, at.parent, at, spawn, timeout);
        if (GROUPS.test(runner)) continue;
      }
      const name = ts.isFunctionDeclaration(at) ? at.name : variableNameOf(at);
      if (name === undefined) {
        later = true;
        continue;
      }
      if (through.includes(at)) return;
      const atTop = scopeOf(name) === module.tree;
      for (const load of atTop ? unfollowed : []) {
        if (load.source !== module || (load.name !== undefined && load.name !== name.text)) continue;
        const text = `${module.path} is loaded in a way this check does not follow, and ${spawn} runs in it`;
        finding(load.module, load.node, text);
      }
      const users = [module];
      for (const entry of imports)
        if (atTop && entry.source === module && entry.name === name.text) users.push(entry.module);
      const uses = users.flatMap((user) => {
        const named = user.identifiers.filter((other) => other.text === name.text);
        const declared = named.filter(isDeclared);
        const scope = user === module ? scopeOf(name) : user.tree;
        return named.filter((use) => isRead(use) && scopeRead(use, declared) === scope).map((use) => ({ user, use }));
      });
      if (uses.length === 0) finding(module, name, `nothing this check reads runs ${name.text}, which runs ${spawn}`);
      for (const { user, use } of uses) {
        const call = ts.isCallExpression(use.parent) && use.parent.expression === use ? use.parent : undefined;
        const passed = timeoutAt(timeout, at, call, user.names, module.names);
        follow(user, use, spawn, passed, call === undefined, [...through, at]);
      }
      return;
    }
    if (later) finding(module, node, `the run of ${spawn} is not in a test or a hook this check reads`);
  };

  for (const file of modules) {
    const { calls, others } = spawnsOf(file);
    for (const node of others) {
      finding(file, node, `${node.text} is used other than by calling it, so what it starts is not read`);
    }
    for (const node of file.identifiers) {
      if (node.text === "Bun" && isRead(node) && !ts.isQualifiedName(node.parent)) {
        const member = ts.isPropertyAccessExpression(node.parent) && node.parent.expression === node;
        if (!member) finding(file, node, "Bun is used other than by naming a member, so its spawns are not read");
      }
      if (node.text === "setDefaultTimeout" && (isRead(node) || ts.isPropertyAccessExpression(node.parent))) {
        if (file.defaults.some((call) => call.expression === node)) continue;
        const why = "is not a statement at the top of the file above every test, so what it bounds is not read";
        finding(file, node, `setDefaultTimeout ${why}`);
      }
    }
    for (const { from, named } of file.loads) {
      if (named || !SPAWN_MODULES.test(from.text)) continue;
      finding(file, from, `${from.text} is loaded other than by a named import, so its spawns are not read`);
    }
    for (const [call, name] of calls) {
      const options = optionsOf(call, file, calls);
      const timeout = typeof options === "object" ? memberOf(options, "timeout") : options;
      if (typeof timeout === "string") finding(file, call, `the options of the ${name} are not read: ${timeout}`);
      else if (timeout !== undefined) {
        const spawn = `the ${name} of ${file.path} line ${lineOf(call, file.tree)}`;
        follow(file, call, spawn, timeoutOf(timeout, file.names), false, []);
      }
    }
  }
  return [...findings];
}

/** What each of `sources` holds, in their order. */
async function boundsIn(sources: readonly { path: string; text: string }[]): Promise<FileRead[]> {
  const trees = await parseSources(sources);
  return sources.map((source, index) => readFile(source.path, trees[index]));
}

const PLANTED = "tests/unit/planted.test.ts";

/** A planted file's lines, from line 2 on: line 1 imports the helper. */
type PlantedLines = readonly string[];

/** Holds each planted file to its findings, less their path; one parser reads them all. */
async function expectFindings(cases: readonly (readonly [PlantedLines, readonly string[]])[]): Promise<void> {
  const sources = cases.map(([lines]) => ({
    path: PLANTED,
    text: ['import { boundedChild } from "../helpers/bounded-node-child";', ...lines, ""].join("\n"),
  }));
  const read = await boundsIn(sources);
  expect(
    read.map(({ findings }, index) => [cases[index][0], findings.map((text) => text.replace(`${PLANTED}: `, ""))]),
  ).toEqual(cases.map(([lines, findings]) => [lines, findings]));
}

/** A boundedChild call of `budget`, as written. */
const childOf = (budget: string): string =>
  `boundedChild({ label: "planted", imports: [], runCase: () => 1, heapLimitMiB: 64, caseBudgetMs: ${budget} })`;

const CHILD = `const child = ${childOf("5_000")};`;
const LOW_RUN = 'test("t", () => child.run("x"), 12_000);';

/** The finding for the run of a child of `budgetMs` in the test on `line`, up to what its bound is. */
const runOn = (line: number, budgetMs = 5_000, title = ' "t"'): string =>
  `test${title} (line ${line}) runs child, whose spawn timeout is ${CHILD_START_ALLOWANCE_MS + budgetMs} ms`;

/** A file with BUDGET_MS, a child of `budget` on line 3 and, on line 4, a test of the bound `bound` that runs it. */
const caller = (budget: string, bound: string | null): PlantedLines => [
  "const BUDGET_MS = 5_000;",
  `const child = ${childOf(budget)};`,
  `test("t", async () => { await child.run("x"); }${bound === null ? "" : `, ${bound}`});`,
];

describe("the bound of a test that runs a bounded child", () => {
  test("a bound at or below its child's spawn timeout is a finding that names the file, the line and both values", async () => {
    const [read] = await boundsIn([{ path: PLANTED, text: `${CHILD}\n${LOW_RUN}\n` }]);
    expect(read).toEqual({ findings: [`${PLANTED}: ${runOn(2)}, with a bound of 12000 ms`], ran: true });
    const timeout = CHILD_START_ALLOWANCE_MS + 5_000;
    await expectFindings([
      [caller("5_000", String(timeout)), [`${runOn(4)}, with a bound of ${timeout} ms`]],
      [caller("5_000", String(timeout + 1)), []],
    ]);
  });

  test("a bound or a budget is read as a literal, a const, the allowance, or their sum or product", async () => {
    const low = (budget: string, budgetMs: number, bound: string, boundMs: number) =>
      [caller(budget, bound), [`${runOn(4, budgetMs)}, with a bound of ${boundMs} ms`]] as const;
    await expectFindings([
      low("BUDGET_MS", 5_000, "6_000 + 2_000", 8_000),
      low("BUDGET_MS + 6_000", 11_000, "3 * 1_000", 3_000),
      low("(2 * BUDGET_MS)", 10_000, "(6_000 + 1)", 6_001),
      low("BUDGET_MS as number", 5_000, "(BUDGET_MS satisfies number)!", 5_000),
      low("5_000", 5_000, "CHILD_START_ALLOWANCE_MS + 1", CHILD_START_ALLOWANCE_MS + 1),
      [caller("BUDGET_MS", "CHILD_START_ALLOWANCE_MS + BUDGET_MS + 1"), []],
    ]);
  });

  test("a run under bun's default bound, or a budget or bound this check cannot read, is a finding", async () => {
    const unread = (text: string) => `\`${text}\` is not a value this check reads`;
    const noSpec = "its spec is not an object literal that states caseBudgetMs";
    await expectFindings([
      [caller("5_000", null), [`${runOn(4)}, with no bound of its own`]],
      ...["boundOf()", "{ timeout: 90_000 }", "90_000 - 1", "unknown"].flatMap(
        (value) =>
          [
            [caller("5_000", value), [`${runOn(4)}, with a bound that is not read: ${unread(value)}`]],
            [caller(value, "90_000"), [`line 3: the timeout of child is not read: ${unread(value)}`]],
          ] as const,
      ),
      ...["", "spec", "{ caseBudgetMs: 1, ...spec }", "{ caseBudgetMs }"].map(
        (spec) =>
          [[`const child = boundedChild(${spec});`], [`line 2: the timeout of child is not read: ${noSpec}`]] as const,
      ),
      [
        ["let budget = 1;", "budget = 90_000;", `const child = ${childOf("budget")};`],
        [`line 4: the timeout of child is not read: ${unread("budget")}`],
      ],
      [
        ["const a = b;", "const b = a;", `const child = ${childOf("a")};`],
        [`line 4: the timeout of child is not read: ${unread("a")}`],
      ],
    ]);
  });

  test("a child, its maker, a budget or a bound whose name is declared more than once is a finding", async () => {
    const twice = (child: string, name: string, lines: string) =>
      `the timeout of ${child} is not read: ${name} is declared more than once, on lines ${lines}`;
    await expectFindings([
      [
        [
          `describe("a", () => { const child = ${childOf("50_000")}; ${LOW_RUN} });`,
          `describe("b", () => { const child = ${childOf("1_000")}; ${LOW_RUN} });`,
        ],
        [`line 2: ${twice("child", "child", "2, 3")}`, `line 3: ${twice("child", "child", "2, 3")}`],
      ],
      [
        [
          `describe("a", () => { const BUDGET = 50_000; const child = ${childOf("BUDGET")}; ${LOW_RUN} });`,
          `describe("b", () => { const BUDGET = 1_000; const other = ${childOf("BUDGET")}; });`,
        ],
        [`line 2: ${twice("child", "BUDGET", "2, 3")}`, `line 3: ${twice("other", "BUDGET", "2, 3")}`],
      ],
      [
        [
          "const B2 = 5_000;",
          `const child = ${childOf("B2")};`,
          'test("t", async () => { const B2 = 0; await child.run("x"); }, 12_000);',
        ],
        [`line 3: ${twice("child", "B2", "2, 4")}`],
      ],
      [
        [
          "const BOUND = 90_000;",
          CHILD,
          'describe("b", () => { const BOUND = 1; test("t", () => child.run("x"), BOUND); });',
        ],
        [`${runOn(4)}, with a bound that is not read: BOUND is declared more than once, on lines 2, 4`],
      ],
      [
        [
          `describe("a", () => { const make = () => ${childOf("50_000")}; const child = make(); ${LOW_RUN} });`,
          'describe("b", () => { const make = () => 1; });',
        ],
        [`line 2: ${twice("child", "make", "2, 3")}`],
      ],
      [
        [
          `describe("a", () => { const make = () => ${childOf("50_000")}; const child = make(); });`,
          `describe("b", () => { const make = () => ${childOf("1_000")}; });`,
        ],
        [`line 2: ${twice("child", "make", "2, 3")}`],
      ],
      ...[
        "{ let child = 1; }",
        "{ const { child } = other; }",
        "{ const [child] = other; }",
        "const f = (child) => 1;",
        "{ function child() {} }",
        "const f = function child() {};",
        "{ class child {} }",
        'import { child } from "./other";',
        'import child from "./other";',
        'import * as child from "./other";',
      ].map((declaration) => [[CHILD, declaration], [`line 2: ${twice("child", "child", "2, 3")}`]] as const),
    ]);
  });

  test("a child reached any other way than build, remove or a call of run is a finding", async () => {
    const reached = "line 4: child is used other than by build, remove or a call of run, so its runs are not read";
    const good = 'test("t", () => child.run("x"), 90_000);';
    await expectFindings([
      ...[
        "const r = child.run;",
        "const r = child.run.bind(other);",
        "call(child.run);",
        "const { run } = child;",
        'const r = child["run"]("x");',
        "const alias = child;",
        "const held = { child };",
        "export { child };",
        "child = other;",
        '(child).run("x");',
      ].map((use) => [[CHILD, good, use], [reached]] as const),
      [
        [
          CHILD,
          "beforeAll(() => child.build());",
          "afterAll(() => child.remove());",
          "const members = { child: other.child };",
        ],
        [],
      ],
    ]);
  });

  test("a child is a variable of a call, or of a function that makes one, and any other maker is a finding", async () => {
    const loose = (maker: string) =>
      `the use of ${maker} does not initialize a variable, so the child it makes is not read`;
    const makers = [
      `function make() { return ${childOf("5_000")}; }`,
      `const make = () => ${childOf("5_000")};`,
      `const make = (function () { return ${childOf("5_000")}; }) as Maker;`,
    ];
    await expectFindings([
      ...makers.map(
        (maker) =>
          [[maker, "const child = (make() as Child);", LOW_RUN], [`${runOn(4)}, with a bound of 12000 ms`]] as const,
      ),
      ...["make().run('x');", "const alias = make;", "const children = [make()];"].flatMap((use) =>
        makers.map((maker) => [[maker, use], [`line 3: ${loose("make")}`]] as const),
      ),
      [[`const children = [${childOf("5_000")}];`], [`line 2: ${loose("boundedChild")}`]],
      [
        ["function make(small) {", `  if (small) return ${childOf("1_000")};`, `  return ${childOf("50_000")};`, "}"],
        ["line 4: make calls boundedChild more than once, so its budget is not read"],
      ],
      ...[
        "const make = boundedChild;",
        'import { boundedChild as make } from "../helpers/bounded-node-child";',
        "const child = helper.boundedChild({ caseBudgetMs: 1 });",
        'const { boundedChild } = await import("../helpers/bounded-node-child");',
      ].map(
        (use) =>
          [[use], ["line 2: boundedChild is used other than by calling it, so what it makes is not read"]] as const,
      ),
    ]);
  });

  test("a run is held to the innermost test() or it() around it, and a run in no test is a finding", async () => {
    await expectFindings([
      ...["test", "it", "test.skip", "it.concurrent.only"].map(
        (callee) =>
          [
            [CHILD, `${callee}("t", () => child.run("x"), 12_000);`],
            [`${runOn(3)}, with a bound of 12000 ms`],
          ] as const,
      ),
      [[CHILD, 'test(`t`, () => child.run("x"), 12_000);'], [`${runOn(3)}, with a bound of 12000 ms`]],
      [
        [CHILD, "// A comment above it.", 'test(title, () => child.run("x"), 12_000);'],
        [`${runOn(4, 5_000, "")}, with a bound of 12000 ms`],
      ],
      [
        [CHILD, 'test("o", () => { test("t", () => child.run("x"), 12_000); }, 90_000);'],
        [`${runOn(3)}, with a bound of 12000 ms`],
      ],
      ...[
        'await child.run("x");',
        'beforeAll(() => child.run("x"), 90_000);',
        'const go = () => child.run("x");',
        'test.each([1])("t", () => child.run("x"), 90_000);',
        'test("t", { timeout: 90_000 }, () => child.run("x"));',
      ].map(
        (outside) =>
          [[CHILD, outside], ["line 3: the run of child is not in the callback of a test() this check reads"]] as const,
      ),
    ]);
  });

  test("every tracked test that runs a bounded child gives test() a bound above that child's spawn timeout", async () => {
    const tracked = trackedFiles(REPOSITORY_ROOT).filter((file) => !NOT_A_CALLER.has(file));
    const textOf = (file: string) => readFileSync(path.join(REPOSITORY_ROOT, file), "utf8");
    const named = tracked
      .filter((file) => /^tests\/.*\.(ts|tsx|mts|cts)$/.test(file))
      .map((file) => ({ path: file, text: textOf(file) }))
      .filter((source) => NAMES_THE_HELPER.test(source.text));
    const read = await boundsIn(named);
    expect(read.flatMap(({ findings }) => findings)).toEqual([]);
    // Every file that makes a child, found apart from the selection above, has a run checked: without this, a file the
    // selection or the reader missed would pass over nothing.
    const makers = tracked.filter((file) => file.startsWith("tests/") && textOf(file).includes("boundedChild("));
    expect(makers.length).toBeGreaterThan(0);
    expect(named.filter((_, index) => read[index].ran).map((file) => file.path)).toEqual(makers);
  });
});

/** A planted helper module, which holds a spawn whose timeout is a parameter, a member of one, or a constant. */
const HELPER = {
  path: "tests/helpers/planted.ts",
  text: [
    "export const LONG_MS = 20_000;",
    "export function byDefault(limitMs = LONG_MS) { return Bun.spawnSync([], { timeout: limitMs }); }",
    "function inner(options) { return Bun.spawnSync([], { timeout: options.timeoutMs }); }",
    "export const byOption = (options) => inner(options);",
    "test('uses', () => { byDefault(1); byOption({ timeoutMs: 1 }); });",
  ].join("\n"),
};

/** Holds each planted file, read with the planted helper, to its findings, less its path; one parser reads them all. */
async function expectSpawns(cases: readonly (readonly [readonly string[], readonly string[]])[]): Promise<void> {
  const planted = cases.map(([lines]) => ({ path: PLANTED, text: lines.join("\n") }));
  const [helper, ...trees] = await parseSources([HELPER, ...planted]);
  const found = trees.map((tree) => spawnFindings([HELPER, { path: PLANTED }], [helper, tree]));
  expect(
    found.map((findings, index) => [
      cases[index][0],
      findings.map((text) => text.replace(`${PLANTED}: `, "").replaceAll(PLANTED, "the file")),
    ]),
  ).toEqual(cases.map(([lines, findings]) => [lines, findings]));
}

/** A spawn with a timeout of 9 s, as written. */
const SPAWN = "spawnSync('x', [], { timeout: 9_000 })";

/** The finding for a `setDefaultTimeout` on line 2 that this check cannot apply to the tests it bounds. */
const DEFAULT_MISPLACED =
  "line 2: setDefaultTimeout is not a statement at the top of the file above every test, so what it bounds is not read";

/** The finding for `runner` on `line`, which runs the spawn on `spawnLine`, with the bound `bound` states. */
const low = (line: number, spawnLine: number, bound = "the default bound of 5000 ms", runner = "test"): string =>
  `line ${line}: ${runner} runs the spawnSync of the file line ${spawnLine}, whose timeout is 9000 ms, with ${bound} on linux`;

describe("the bound of a test that runs a spawn with a timeout", () => {
  test("a test, an it or a hook whose bound is not above the spawn's timeout is a finding by file and line", async () => {
    const planted = [{ path: PLANTED, text: `test("t", () => ${SPAWN});` }];
    expect(spawnFindings(planted, await parseSources(planted))).toEqual([
      `${PLANTED}: line 1: test runs the spawnSync of ${PLANTED} line 1, whose timeout is 9000 ms, with the default bound of 5000 ms on linux`,
    ]);
    await expectSpawns([
      [[`test("t", () => ${SPAWN}, 9_000);`], [low(1, 1, "a bound of 9000 ms")]],
      [[`test("t", () => ${SPAWN}, 9_001);`], []],
      [[`test("t", () => spawnSync("x", [], { timeout: 4_999 }));`], []],
      [[`test("t", () => spawnSync("x", []));`], []],
      [[`test("t", () => spawnSync("x", [], { cwd }));`], []],
      ...["it", "test.skipIf(a)", "test.each([1])", "testIf"].map(
        (runner) => [[`${runner}("t", () => ${SPAWN});`], [low(1, 1, undefined, runner.split(".")[0])]] as const,
      ),
      [[`test.each([1])("t", () => ${SPAWN}, 10_000);`], []],
      [[`beforeAll(() => { ${SPAWN}; });`], [low(1, 1, undefined, "beforeAll")]],
      [[`beforeAll(() => { ${SPAWN}; }, 10_000);`], []],
    ]);
  });

  test("the file's default bound counts when it stands above every test, and a bound of its own before it", async () => {
    await expectSpawns([
      [["setDefaultTimeout(10_000);", `test("t", () => ${SPAWN});`], []],
      [["setDefaultTimeout(8_000);", `test("t", () => ${SPAWN});`], [low(2, 2, "the default bound of 8000 ms")]],
      [["setDefaultTimeout(10_000);", `test("t", () => ${SPAWN}, 7_000);`], [low(2, 2, "a bound of 7000 ms")]],
      // Bun applies a call below a describe to that describe's tests, and one inside it to no later test at the top.
      ...[
        ['describe("d", () => {});', "setDefaultTimeout(10_000);"],
        ['test("a", () => {});', "setDefaultTimeout(10_000);"],
        ["const x = 1;", 'describe("d", () => { setDefaultTimeout(10_000); });'],
        ["const x = 1;", "if (x) setDefaultTimeout(10_000);"],
        ["const x = 1;", "const set = setDefaultTimeout;"],
        ["const x = 1;", 'import { setDefaultTimeout as set } from "bun:test";'],
      ].map((lines) => [lines, [DEFAULT_MISPLACED]] as const),
    ]);
  });

  test("each platform is held to its own values, so a timeout raised on Windows needs a bound raised there", async () => {
    const raised = 'test("t", () => spawnSync("x", [], { timeout: platformTimeoutMs(40_000) }), ';
    await expectSpawns([
      [[`${raised}platformTimeoutMs(50_000));`], []],
      [
        [`${raised}50_000);`],
        [
          "line 1: test runs the spawnSync of the file line 1, whose timeout is 80000 ms, with a bound of 50000 ms on win32",
        ],
      ],
    ]);
  });

  test("every function that starts a child is read, by its own name or as a member", async () => {
    const calls = [
      ["spawn", "Bun.spawn(['x'], "],
      ["spawnSync", "Bun.spawnSync(['x'], "],
      ["spawnSync", "Bun.spawnSync("],
      ["spawn", "spawn('x', "],
      ["spawnSync", "globalThis.Bun.spawnSync(['x'], "],
      ["execSync", "execSync('x', "],
      ["execFileSync", "execFileSync('x', [], "],
    ];
    await expectSpawns(
      calls.map(([name, call]) => [
        [`test("t", () => ${call}{ timeout: 9_000 }));`],
        [low(1, 1).replace("spawnSync", name)],
      ]),
    );
  });

  test("a spawn in a function is held to each test that runs the function, through other functions and closures", async () => {
    await expectSpawns([
      [
        [`function run() { return ${SPAWN}; }`, 'test("a", () => run());', 'test("b", () => run(), 10_000);'],
        [low(2, 1)],
      ],
      [
        [`const run = () => ${SPAWN};`, "const twice = () => [run(), run()];", 'test("a", () => twice());'],
        [low(3, 1)],
      ],
      [[`const make = () => ({ run: () => ${SPAWN} });`, 'test("a", () => make().run());'], [low(2, 1)]],
      [[`const run = () => ${SPAWN};`, 'test("a", () => [1].map(run));'], [low(2, 1)]],
      [[`const run = () => ${SPAWN};`, 'describe("d", () => { test("a", () => run()); });'], [low(2, 1)]],
      [[`function run(n) { if (n) run(n - 1); return ${SPAWN}; }`, 'test("a", () => run(2));'], [low(2, 1)]],
    ]);
  });

  test("a function is found by scope, so another function of its name is not taken for it", async () => {
    await expectSpawns([
      [
        [
          `describe("a", () => { const run = () => ${SPAWN}; test("a", () => run(), 10_000); });`,
          'describe("b", () => { function run() {} test("b", () => run()); });',
          "const f = (run) => run();",
        ],
        [],
      ],
      [
        [
          `function run() { return ${SPAWN}; }`,
          'test("a", () => { const run = 1; use(run); });',
          'test("b", () => run());',
        ],
        [low(3, 1)],
      ],
    ]);
  });

  test("a timeout a caller states is read from each call, in this file and in one that imports the helper", async () => {
    const from = 'import { byDefault, byOption, LONG_MS } from "../helpers/planted";';
    const over = (helperLine: number, ms: number) => [
      `line 2: test runs the spawnSync of ${HELPER.path} line ${helperLine}, whose timeout is ${ms} ms, with the default bound of 5000 ms on linux`,
    ];
    await expectSpawns([
      [[from, 'test("t", () => byDefault());'], over(2, 20_000)],
      [[from, 'test("t", () => byDefault(), LONG_MS + 1);'], []],
      [[from, 'test("t", () => byDefault(6_000));'], over(2, 6_000)],
      [[from, 'test("t", () => byDefault(4_000));'], []],
      [[from, 'test("t", () => byOption({ timeoutMs: 7_000 }));'], over(3, 7_000)],
      [[from, 'test("t", () => byOption({ timeoutMs: 4_000 }));'], []],
      [[from.replace('planted"', 'planted.ts"'), 'test("t", () => byDefault());'], over(2, 20_000)],
    ]);
  });

  test("a spawn, a timeout or a bound this check cannot read is a finding", async () => {
    const unread = (why: string) =>
      `line 2: test runs the spawnSync of the file line 1, whose timeout is not read: ${why}`;
    const byParameter = "function run(ms) { return spawnSync('x', [], { timeout: ms }); }";
    const noCall = "the call does not state ms in a way this check reads";
    const loose = (line: number) =>
      `line ${line}: the run of the spawnSync of the file line 1 is not in a test or a hook this check reads`;
    await expectSpawns([
      [
        ["const x = 1;", 'test("t", () => spawnSync("x", [], { timeout: limit() }));'],
        [
          "line 2: test runs the spawnSync of the file line 2, whose timeout is not read: `limit()` is not a value this check reads",
        ],
      ],
      [
        [`test("t", () => ${SPAWN}, bound());`],
        [
          "line 1: test runs the spawnSync of the file line 1, with a bound that is not read: `bound()` is not a value this check reads",
        ],
      ],
      ...["run()", "run(...all)", "[1].map(run)"].map(
        (call) => [[byParameter, `test("t", () => ${call});`], [unread(noCall)]] as const,
      ),
      [
        ['test("t", () => spawnSync("x", [], { ...options }));'],
        ["line 1: the options of the spawnSync are not read: the object holds a spread"],
      ],
      [
        [`const run = () => ${SPAWN};`],
        ["line 1: nothing this check reads runs run, which runs the spawnSync of the file line 1"],
      ],
      [[`const run = () => ${SPAWN};`, "const cases = [{ run }];"], [loose(2)]],
      [[`const run = () => ${SPAWN};`, "const other = run;"], [loose(2)]],
      [[`const cases = [() => ${SPAWN}];`], [loose(1)]],
      [[`const held = { run() { return ${SPAWN}; } };`], [loose(1)]],
      [[`custom("t", () => ${SPAWN});`], [loose(1)]],
      // Run as the file loads, where no bound of a test applies.
      [[`const probe = ${SPAWN};`, `describe("d", () => { ${SPAWN}; });`], []],
    ]);
  });

  test("a spawn whose options or whose timeout key this check cannot read is a finding", async () => {
    const line = (at: number, why: string) => `line ${at}: the options of the spawnSync are not read: ${why}`;
    const inTest = (call: string) => `test("t", () => ${call});`;
    const held = 'const options = { cwd: "x", timeout: 9_000 };';
    const use = inTest('spawnSync("x", [], options)');
    const unknown = "`options` is not an object literal, nor a const of one that only spawns take";
    await expectSpawns([
      [[held, use], [low(2, 2)]],
      [["const options = { cwd: 'x' } as const;", use], []],
      [["const args = ['x'];", inTest('spawnSync("x", args)')], []],
      [["function other(options) {}", held, 'test("t", () => spawnSync("x", [], options), 10_000);'], []],
      ...[
        "let options = { timeout: 9_000 };",
        "const options = optionsOf();",
        "const options = a ? { timeout: 9_000 } : {};",
        "const { options } = other;",
        'import { options } from "./other";',
        `${held} options.timeout = 90_000;`,
        `${held} Object.assign(options, other);`,
        `${held} export { options };`,
      ].map((declared) => [[declared, use], [line(2, unknown)]] as const),
      [["const x = 1;", 'const run = (options) => spawnSync("x", [], options);'], [line(2, unknown)]],
      ...["optionsOf()", "Object.assign({}, other)", "a ? { timeout: 9_000 } : {}", "...all"].map(
        (options) =>
          [
            [inTest(`spawnSync("x", [], ${options})`)],
            [line(1, `\`${options}\` is not an object literal, nor a const of one that only spawns take`)],
          ] as const,
      ),
      ...['"timeout": 9_000', '["timeout"]: 9_000', "[key]: 9_000"].map(
        (key) =>
          [
            [inTest(`spawnSync("x", [], { ${key} })`)],
            [line(1, `the key ${key.split(":")[0]} is not a plain name`)],
          ] as const,
      ),
      ...["timeout", "get timeout() { return 9_000; }", "timeout() {}"].map(
        (stated) =>
          [
            [inTest(`spawnSync("x", [], { ${stated} })`)],
            [line(1, "timeout is not stated as `timeout: value`")],
          ] as const,
      ),
      [[inTest('spawnSync("x", [], { timeout: 1, ...options })')], [line(1, "the object holds a spread")]],
    ]);
  });

  test("a spawn reached by any other way than a call by its own name is a finding", async () => {
    const other = (name: string) => `line 2: ${name} is used other than by calling it, so what it starts is not read`;
    const loaded = (from: string) =>
      `line 2: ${from} is loaded other than by a named import, so its spawns are not read`;
    const bun = "line 2: Bun is used other than by naming a member, so its spawns are not read";
    await expectSpawns([
      ...[
        ['import { spawnSync as run } from "node:child_process";', other("spawnSync")],
        ["const run = spawnSync;", other("spawnSync")],
        ["const run = Bun.spawnSync;", other("spawnSync")],
        ["const run = promisify(execFile);", other("execFile")],
        ["const run = Bun.spawn.bind(Bun);", other("spawn"), bun],
        ["const helpers = { spawn };", other("spawn")],
        ["start(execSync);", other("execSync")],
        ["const { spawn: run } = other;", other("spawn")],
        ["const { spawn } = Bun;", bun],
        ['const run = Bun["spawn"];', bun],
        ["const runtime = Bun;", bun],
        ['import * as cp from "node:child_process";', loaded("node:child_process")],
        ['import cp from "child_process";', loaded("child_process")],
        ['export { spawn } from "node:child_process";', other("spawn"), loaded("node:child_process")],
        ['const { spawn } = await import("node:child_process");', loaded("node:child_process")],
        ['const { spawn } = require("node:child_process");', loaded("node:child_process")],
        ['const { spawn } = await import("bun");', loaded("bun")],
      ].map(([line, ...found]) => [["const x = 1;", line], found] as const),
      [
        [
          'import { spawnSync } from "node:child_process";',
          "const fork = 1;",
          "const seen = { exec: fork, held: entry.fork };",
          "function local(spawn: typeof Bun.spawnSync) { spawn(seen); }",
        ],
        [],
      ],
    ]);
  });

  test("a helper that runs a spawn and is loaded other than by a named import is a finding", async () => {
    const loose = [2, 3].map(
      (line) =>
        `line 1: ${HELPER.path} is loaded in a way this check does not follow, and the spawnSync of ${HELPER.path} line ${line} runs in it`,
    );
    await expectSpawns([
      ...[
        'import * as helper from "../helpers/planted";',
        'import helper from "../helpers/planted";',
        'const helper = await import("../helpers/planted");',
        'const helper = await import("../helpers/planted.ts");',
        'const helper = require("../helpers/planted");',
        'export * from "../helpers/planted";',
        'export { byDefault } from "../helpers/planted";',
      ].map((line) => [[line], loose] as const),
      [['import { byDefault as run } from "../helpers/planted";'], loose.slice(0, 1)],
      [['import { LONG_MS as LIMIT } from "../helpers/planted";', 'import "../helpers/planted";'], []],
    ]);
  });

  test("every spawn with a timeout under tests/ has one below the bound of each test and hook that runs it", async () => {
    const texts = trackedFiles(REPOSITORY_ROOT)
      .filter((file) => /^tests\/.*\.(ts|tsx|mts|cts)$/.test(file) && !NOT_A_CALLER.has(file))
      .map((file) => ({ path: file, text: readFileSync(path.join(REPOSITORY_ROOT, file), "utf8") }));
    // Every file that names a spawning function, and each file that names the module of a helper that may state a
    // timeout, or of a file chosen so.
    const spawns = texts.filter(({ text }) => /\b(?:(?:spawn|exec|execFile)(?:Sync)?|fork|child_process)\b/.test(text));
    const chosen = new Set(spawns.filter(({ text }) => /\btimeout\b/.test(text)));
    for (const { path: file } of chosen) {
      if (/\.test\.[cm]?tsx?$/.test(file)) continue;
      const stem = path.posix.basename(file.replace(/(?:\/index)?\.[cm]?tsx?$/, "")).replaceAll(".", "\\.");
      const loads = new RegExp(`/${stem}(?:/index)?(?:\\.[cm]?[jt]sx?)?"`);
      for (const source of texts) if (loads.test(source.text)) chosen.add(source);
    }
    for (const source of spawns) chosen.add(source);
    const sources = [...chosen];
    const held = new Set<string>();
    expect(spawnFindings(sources, await parseSources(sources), held)).toEqual([]);
    // Without this, a file the selection or the reader missed would pass over nothing: one of node:child_process, one
    // of Bun, and one of each helper that reaches a test selected only by the import it names.
    expect([...held]).toEqual(
      expect.arrayContaining([
        "tests/unit/check-lib-load.test.ts runs the spawnSync of tests/unit/check-lib-load.test.ts",
        "tests/unit/schema-diff/migration-order.test.ts runs the spawnSync of tests/unit/schema-diff/migration-order.test.ts",
        "tests/unit/scripts/check-bun-version.test.ts runs the spawnSync of tests/helpers/planted-package.ts",
        "tests/unit/special-files.test.ts runs the spawn of tests/helpers/special-files.ts",
      ]),
    );
  }, 60_000);
});
