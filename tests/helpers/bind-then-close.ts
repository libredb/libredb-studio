/**
 * The matcher of `tests/unit/no-bind-then-close-port.test.ts`: a test that binds a listener on port 0, reads the port
 * the operating system handed it, closes the listener and dials that port later, expecting a refusal.
 *
 * Under the parallel test runner another process's bind on port 0 can be handed the same port between the close and
 * the dial, so the dial reaches a live listener and the test fails for no reason of its own. A test that needs a
 * refused dial dials `REFUSED_LOOPBACK_PORT` from `@libredb/provider-sdk/testing` instead, a port no bind on port 0 is
 * ever handed; its docblock says why on each platform.
 *
 * The matcher parses each file with TypeScript 7's API in the syntax its extension names, the files of one call through
 * one parser, and reads two forms.
 *
 * A port read after a close. A close is a call `R.close(...)` or `R.stop(...)`, where R is any receiver expression,
 * compared by its source text. The close belongs to its owner, the nearest enclosing function, except that a function
 * passed as an argument to `new Promise(...)` or to a call named `listen`, `close`, `bind`, `once`, `on` or `stop` is
 * see-through: `await new Promise((resolve) => server.close(resolve))` and `server.close(() => resolve(port))` belong
 * to the function around them, while `close: () => server.close()`, `closers.push(() => server.close())` and a hook
 * callback such as `afterAll(() => server.close())` own their close. A port read of R is `R.port`, `R.address()` and
 * anything read from either; a name bound from one is a variable declared as `R.port`, `R.address()`, a read from
 * either, a destructuring of R or of `R.address()`, or `await listen(R)` where the callee's name contains `listen` and
 * R is an argument. A finding is a port read of R, or a use of a name bound from one, anywhere inside the owner
 * (nested functions included) that starts after the close starts, unless it sits inside an `expect(...)` chain, which
 * asserts on the port rather than dialing it, or R is assigned again between the close and the read.
 *
 * A bind of the refused port. A call named `listen` or `bind` whose first argument is `REFUSED_LOOPBACK_PORT`, or an
 * object literal whose `port` is, takes the port the constant promises nothing holds.
 *
 * What it does not read: a fixture passed whole to a function after its close (that function reads the port, the
 * matcher cannot follow it), and a session opened on a live fixture that dials it again after the fixture closed (a
 * fixed port cannot stand in there, because the session must first reach a listener). Both forms are reviewed by
 * hand.
 */
import * as ts from "typescript/ast";
import { withSyntaxParser } from "../../scripts/typescript-syntax.mjs";
import { matchesAny } from "./repo-text-scope";

export interface BindThenCloseFinding {
  readonly path: string;
  /** The function the close belongs to: its name, the variable or property it is assigned to, or its test title. */
  readonly owner: string;
  /** The source text of the closed listener, or `REFUSED_LOOPBACK_PORT` for a bind of the refused port. */
  readonly receiver: string;
  /** One-based line of the read or the bind, for the failure message. */
  readonly line: number;
  readonly form: "read after close" | "bind of the refused port";
}

const SCRIPT_KINDS: Readonly<Record<string, ts.ScriptKind>> = {
  ".ts": ts.ScriptKind.TS,
  ".mts": ts.ScriptKind.TS,
  ".cts": ts.ScriptKind.TS,
  ".tsx": ts.ScriptKind.TSX,
  ".js": ts.ScriptKind.JS,
  ".mjs": ts.ScriptKind.JS,
  ".cjs": ts.ScriptKind.JS,
  ".jsx": ts.ScriptKind.JSX,
};

/**
 * The files the guard reads: code under the test directories of the repository and of its extension. The SDK's and the
 * provider packages' tests are the plugins repository's, whose own guard reads them.
 */
const SCOPE_DIRECTORIES = matchesAny(["tests/**", "e2e/**", "vscode-extension/test/**"]);

/** Whether the guard reads `path`, a repository-relative path. */
export function inBindThenCloseScope(path: string): boolean {
  return SCOPE_DIRECTORIES(path) && scriptKind(path) !== null;
}

function scriptKind(path: string): ts.ScriptKind | null {
  const match = /\.[a-z]+$/.exec(path);
  return match !== null && Object.hasOwn(SCRIPT_KINDS, match[0]) ? SCRIPT_KINDS[match[0]] : null;
}

const CLOSES = new Set(["close", "stop"]);
const SEE_THROUGH_CALLS = new Set(["listen", "close", "bind", "once", "on", "stop"]);
const BINDS = new Set(["listen", "bind"]);
const REFUSED = "REFUSED_LOOPBACK_PORT";

/** The name a call is made by: the identifier, or the last property of a property access. */
function calleeName(call: ts.CallExpression | ts.NewExpression): string | null {
  const callee = call.expression;
  if (ts.isIdentifier(callee)) return callee.text;
  if (ts.isPropertyAccessExpression(callee)) return callee.name.text;
  return null;
}

/** Strips parentheses, type assertions, non-null assertions and `await`, which do not change what is read. */
function bare(node: ts.Expression): ts.Expression {
  let current = node;
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isTypeAssertion(current) ||
    ts.isNonNullExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isAwaitExpression(current)
  )
    current = current.expression;
  return current;
}

/** A function the matcher looks through: an argument of `new Promise(...)` or of a listener call. */
function isSeeThrough(fn: ts.Node): boolean {
  const parent = fn.parent;
  if (!(ts.isCallExpression(parent) || ts.isNewExpression(parent))) return false;
  if (!parent.arguments?.some((argument) => argument === fn)) return false;
  if (ts.isNewExpression(parent)) return ts.isIdentifier(parent.expression) && parent.expression.text === "Promise";
  const name = calleeName(parent);
  return name !== null && SEE_THROUGH_CALLS.has(name);
}

function ownerOf(node: ts.Node): ts.Node {
  let current = node.parent;
  while (!ts.isSourceFile(current)) {
    if (ts.isFunctionLike(current) && !isSeeThrough(current)) return current;
    current = current.parent;
  }
  return current;
}

function ownerName(owner: ts.Node): string {
  if (ts.isSourceFile(owner)) return "<module>";
  const named = owner as ts.Node & { name?: ts.Node };
  if (named.name !== undefined && (ts.isIdentifier(named.name) || ts.isStringLiteral(named.name)))
    return named.name.text;
  const parent = owner.parent;
  if (ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)) return parent.name.text;
  if (ts.isPropertyAssignment(parent) && (ts.isIdentifier(parent.name) || ts.isStringLiteral(parent.name)))
    return parent.name.text;
  if (ts.isCallExpression(parent)) {
    const first = parent.arguments[0];
    if (first !== undefined && first !== owner && ts.isStringLiteralLikeNode(first)) return first.text;
    return `${ownerName(ownerOf(parent))} > ${calleeName(parent) ?? "call"} callback`;
  }
  return `${ownerName(ownerOf(owner))} > function`;
}

/** The receiver R when the expression is `R.port`, `R.address()` or a read from either, else null. */
function portReadReceiver(node: ts.Expression): ts.Expression | null {
  let current = bare(node);
  while (
    ts.isPropertyAccessExpression(current) ||
    ts.isElementAccessExpression(current) ||
    ts.isCallExpression(current)
  ) {
    const addressOf = addressReceiver(current);
    if (addressOf !== null) return addressOf;
    if (ts.isPropertyAccessExpression(current) && current.name.text === "port") {
      const owner = bare(current.expression);
      return addressReceiver(owner) ?? owner;
    }
    current = bare(current.expression);
  }
  return null;
}

/** R when the expression is the call `R.address()`, else null. */
function addressReceiver(node: ts.Expression): ts.Expression | null {
  if (!ts.isCallExpression(node)) return null;
  const callee = node.expression;
  return ts.isPropertyAccessExpression(callee) && callee.name.text === "address" ? bare(callee.expression) : null;
}

/**
 * True when the node is an expected value of an `expect(...)` chain: an argument of a matcher such as `.toBe(port)`
 * or `.toContain(String(port))`, which asserts on the port. The value under test, the argument of `expect(...)`
 * itself, is not: `expect(await dial(port))` still dials the port.
 */
function insideExpect(node: ts.Node, stop: ts.Node): boolean {
  let child = node;
  for (let current = node.parent; current !== stop && !ts.isSourceFile(current); current = current.parent) {
    if (ts.isCallExpression(current) && current.arguments.some((argument) => argument === child)) {
      if (ts.isIdentifier(current.expression) && current.expression.text === "expect") return false;
      let root: ts.Expression = current.expression;
      while (ts.isCallExpression(root) || ts.isPropertyAccessExpression(root)) root = root.expression;
      if (ts.isIdentifier(root) && root.text === "expect") return true;
    }
    child = current;
  }
  return false;
}

function bindingNames(name: ts.BindingName): string[] {
  if (ts.isIdentifier(name)) return [name.text];
  return name.elements.flatMap((element) => {
    if (ts.isOmittedExpression(element)) return [];
    // TypeScript 7 types a binding element's name as optional; the parser gives every element in a pattern one.
    if (element.name === undefined) throw new Error(`the binding element at ${element.pos} has no name`);
    return bindingNames(element.name);
  });
}

/** The names a declaration binds from a port read of `receiver`, when it does. */
function namesBoundFrom(declaration: ts.VariableDeclaration, receiver: string, file: ts.SourceFile): string[] {
  if (declaration.initializer === undefined) return [];
  const initializer = bare(declaration.initializer);
  const read = portReadReceiver(initializer);
  if (read !== null && read.getText(file) === receiver) return bindingNames(declaration.name);
  if (ts.isObjectBindingPattern(declaration.name) && initializer.getText(file) === receiver)
    return bindingNames(declaration.name);
  if (ts.isCallExpression(initializer)) {
    const name = calleeName(initializer);
    if (
      name !== null &&
      name.toLowerCase().includes("listen") &&
      initializer.arguments.some((argument) => bare(argument).getText(file) === receiver)
    )
      return bindingNames(declaration.name);
  }
  return [];
}

/** An identifier that reads a variable: not a declared name, a property name or an object key. */
function isVariableUse(node: ts.Identifier): boolean {
  const parent = node.parent;
  if (ts.isPropertyAccessExpression(parent) && parent.name === node) return false;
  if (ts.isPropertyAssignment(parent) && parent.name === node) return false;
  if (ts.isBindingElement(parent) && (parent.name === node || parent.propertyName === node)) return false;
  if (ts.isVariableDeclaration(parent) && parent.name === node) return false;
  if (ts.isParameterDeclaration(parent) && parent.name === node) return false;
  if (ts.isFunctionDeclaration(parent) || ts.isPropertySignatureDeclaration(parent) || ts.isMethodDeclaration(parent))
    return false;
  return true;
}

function descendants(root: ts.Node): ts.Node[] {
  const nodes: ts.Node[] = [];
  const visit = (node: ts.Node): void => {
    nodes.push(node);
    node.forEachChild(visit);
  };
  root.forEachChild(visit);
  return nodes;
}

function isRefusedPort(node: ts.Expression): boolean {
  const value = bare(node);
  if (ts.isIdentifier(value)) return value.text === REFUSED;
  if (ts.isObjectLiteralExpression(value))
    return value.properties.some(
      (property) =>
        ts.isPropertyAssignment(property) &&
        ts.isIdentifier(property.name) &&
        property.name.text === "port" &&
        isRefusedPort(property.initializer),
    );
  return false;
}

/** Every bind-then-close read and every bind of the refused port in one file. */
export function bindThenCloseFindings(file: {
  readonly path: string;
  readonly text: string;
}): Promise<BindThenCloseFinding[]> {
  return bindThenCloseFindingsIn([file]);
}

/** How many files one parse holds at once: a tree is dropped once its findings are read, which bounds the memory. */
const PARSE_CHUNK = 200;

/** Every bind-then-close read and every bind of the refused port in each of `files`, in their order, from one parser. */
export async function bindThenCloseFindingsIn(
  files: readonly { readonly path: string; readonly text: string }[],
): Promise<BindThenCloseFinding[]> {
  const kinds = files.map((file) => {
    const kind = scriptKind(file.path);
    if (kind === null) throw new Error(`${file.path} is not a file the bind-then-close matcher parses`);
    return kind;
  });
  return withSyntaxParser(async (parser) => {
    const findings: BindThenCloseFinding[] = [];
    for (let start = 0; start < files.length; start += PARSE_CHUNK) {
      const chunk = files.slice(start, start + PARSE_CHUNK);
      // One chunk at a time, so the trees of every file are never held together.
      // oxlint-disable-next-line no-await-in-loop -- the chunks are parsed in turn to bound the memory
      const sources = await Promise.all(chunk.map((file, at) => parser.parse(file.path, file.text, kinds[start + at])));
      chunk.forEach((file, at) => findings.push(...findingsIn(file.path, sources[at] as ts.SourceFile)));
    }
    return findings;
  });
}

/** The findings of one parsed file. */
function findingsIn(path: string, source: ts.SourceFile): BindThenCloseFinding[] {
  const lineOf = (node: ts.Node): number => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
  const findings: BindThenCloseFinding[] = [];
  const seen = new Set<string>();
  const add = (finding: BindThenCloseFinding): void => {
    const key = `${finding.owner}\0${finding.receiver}\0${finding.form}`;
    if (seen.has(key)) return;
    seen.add(key);
    findings.push(finding);
  };

  for (const node of descendants(source)) {
    if (!ts.isCallExpression(node)) continue;
    const name = calleeName(node);
    if (name !== null && BINDS.has(name) && node.arguments[0] !== undefined && isRefusedPort(node.arguments[0]))
      add({
        path,
        owner: ownerName(ownerOf(node)),
        receiver: REFUSED,
        line: lineOf(node),
        form: "bind of the refused port",
      });
    if (name === null || !CLOSES.has(name) || !ts.isPropertyAccessExpression(node.expression)) continue;

    const receiver = bare(node.expression.expression).getText(source);
    const owner = ownerOf(node);
    const closeStart = node.getStart(source);
    const inOwner = descendants(owner);
    const names = new Set(
      inOwner.filter(ts.isVariableDeclaration).flatMap((declaration) => namesBoundFrom(declaration, receiver, source)),
    );
    const reassignments = inOwner
      .filter(
        (candidate): candidate is ts.BinaryExpression =>
          ts.isBinaryExpression(candidate) &&
          candidate.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
          bare(candidate.left).getText(source) === receiver,
      )
      .map((assignment) => assignment.getStart(source))
      .filter((start) => start > closeStart);

    for (const candidate of inOwner) {
      const start = candidate.getStart(source);
      if (start <= closeStart) continue;
      const read =
        (ts.isPropertyAccessExpression(candidate) &&
          candidate.name.text === "port" &&
          bare(candidate.expression).getText(source) === receiver) ||
        (ts.isCallExpression(candidate) &&
          ts.isPropertyAccessExpression(candidate.expression) &&
          candidate.expression.name.text === "address" &&
          bare(candidate.expression.expression).getText(source) === receiver) ||
        (ts.isIdentifier(candidate) && names.has(candidate.text) && isVariableUse(candidate));
      if (!read) continue;
      if (insideExpect(candidate, owner)) continue;
      if (reassignments.some((assigned) => assigned < start)) continue;
      add({
        path,
        owner: ownerName(owner),
        receiver,
        line: lineOf(candidate),
        form: "read after close",
      });
    }
  }
  return findings;
}
