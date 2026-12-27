/**
 * The closed list of the places where work begins: each of them has the stored settings checked (`settingsUpToDate` in
 * src/lib/settings/values.ts) before it reads a setting. A place without the check would go on with values that can be
 * hours old on a process nobody asked anything of, and nothing else would show it.
 *
 * Every method a route file exports is read on its own, since one file can hold a method that checks and one that does
 * not. It passes where the check is certain: called as a statement of its body, awaited or returned, outside every
 * branch, loop, `catch`, callback and right side of `&&`, `||` and `??`, and outside a `try` whose `catch` goes on. The
 * check is `settingsUpToDate` itself or a guard of GUARDS, by the module it is imported from, and a function of the same
 * file is followed. A method that can return or throw before the check stands in ENDS_BEFORE_THE_CHECK, and one without
 * the check in READS_NO_EDITABLE_SETTING, each with its reason.
 *
 * What the scan does not follow, it reports as a method without the check: a re-export, a handler another file or a call
 * makes, a function of another module that is no guard here, a promise that is stored and awaited later.
 *
 * What it cannot see: a setting read before the check in the same method, in a default parameter or when the module
 * loads, a call that throws before the check, an `async function*` that is called and never run, whether a reason below
 * is true, a function declaration that is assigned to again, and what is no route: a page, a server action, a timer. The
 * drive of an agent run, which a timer can start, is held here by name.
 */
import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import * as ts from "typescript/ast";
import { parseSources } from "../../scripts/typescript-syntax.mjs";

const ROOT = path.resolve(import.meta.dir, "../..");

const CHECK = "@/lib/settings/values#settingsUpToDate";

/** The shared guards that check, as `module#function`; each is proven with those before it. */
const GUARDS = [
  "@/lib/api/require-session#guardRoute",
  "@/lib/api/object-route#handleObjectRequest",
  "@/lib/api/agent-run-access#accessAgentRun",
  "@/lib/api/agent-container-lists#answerContainerLists",
  "@/lib/api/agent-container-lists#answerContainerCounts",
] as const;

/** The methods that have no check, each with why it needs none. */
const READS_NO_EDITABLE_SETTING: Readonly<Record<string, string>> = {
  "GET /api/admin/audit":
    "answers the audit ring of this process; its limiter is the anon bucket, set only by variables",
  "POST /api/admin/audit": "records an event in the audit ring of this process; its limiter is the anon bucket",
  "POST /api/auth/logout": "ends a session, from the session and the sign-in mode alone",
  "GET /api/auth/me": "answers who is signed in, from the session alone",
  "GET /api/auth/oidc/login": "starts the sign-in at the identity provider, whose settings are only variables",
  "GET /api/auth/oidc/callback": "ends the sign-in at the identity provider, whose settings are only variables",
  "GET /api/auth/openshift/login": "starts the sign-in at the cluster, whose settings are only variables",
  "GET /api/auth/openshift/callback": "ends the sign-in at the cluster, whose settings are only variables",
  "GET /api/connections/managed": "lists the operator's connections, from the seed sources and the session",
  "GET /api/engines": "answers the catalog of the engines the boot admitted",
  "GET /api/storage/config": "answers the storage mode, which only a variable sets",
  "GET /api/db/health": "answers a fixed body",
  "GET /api/health": "answers a fixed body",
  "GET /api/ready": "answers the state the boot and the control plane left in this process",
  "GET /health": "answers a fixed body",
};

/** The methods that can end before their check, each with what they answer then. */
const ENDS_BEFORE_THE_CHECK: Readonly<Record<string, string>> = {
  "GET /api/agent/config": "401 without a session",
  "GET /api/agent/window": "401 without a session",
  "GET /api/connections/policy": "401 without a session",
  "GET /api/mcp/token": "401 without a session",
  "POST /api/mcp/token": "401 to a signed token that is no session of a person",
};

const METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);

type ReadFunction = ts.FunctionDeclaration | ts.ArrowFunction | ts.FunctionExpression;

/** Whether a function has the check for certain, and whether it can return or throw before it. */
interface Verdict {
  readonly checked: boolean;
  readonly ends: boolean;
}

const UNREAD: Verdict = { checked: false, ends: false };

const isExported = (node: ts.VariableStatement | ts.FunctionDeclaration): boolean =>
  node.modifiers?.some(({ kind }) => kind === ts.SyntaxKind.ExportKeyword) ?? false;

/** `node` without the parentheses and type assertions around it. */
function bare(node: ts.Expression): ts.Expression {
  const wrapped = ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node);
  return wrapped ? bare(node.expression) : node;
}

/** Whether `node` holds a `return` or a `throw` of the function it stands in. */
function canEnd(node: ts.Node): boolean {
  if (ts.isReturnStatement(node) || ts.isThrowStatement(node)) return true;
  if (ts.isFunctionLike(node) || ts.isClassDeclaration(node) || ts.isClassExpression(node)) return false;
  return node.forEachChild((child) => canEnd(child) || undefined) ?? false;
}

/** Whether nothing after `statement` runs. */
const endsHere = (statement: ts.Statement): boolean =>
  ts.isReturnStatement(statement) || ts.isThrowStatement(statement);

/** One parsed file, with `checks` the imported functions, as `module#function`, that are known to check. */
class ReadFile {
  readonly #functions = new Map<string, ReadFunction>();
  readonly #imports = new Map<string, string>();
  /** The exported methods; undefined for one whose function does not stand in this file. */
  readonly #methods = new Map<string, ReadFunction | undefined>();
  /** The names something inside a function declares again, which are therefore no longer what the file imports. */
  readonly #redeclared = new Set<string>();
  readonly #following = new Set<ReadFunction>();

  constructor(
    source: ts.SourceFile,
    private readonly checks: ReadonlySet<string>,
  ) {
    for (const statement of source.statements) this.#declare(statement);
    for (const statement of source.statements) this.#export(statement);
    source.forEachChild((child) => this.#redeclare(child, false));
  }

  verdict(name: string): Verdict {
    const found = this.#functions.get(name);
    return found === undefined ? UNREAD : this.#read(found);
  }

  /** The verdict of each exported method, `*` for whatever an `export *` adds. */
  methods(): Map<string, Verdict> {
    return new Map([...this.#methods].map(([name, found]) => [name, found === undefined ? UNREAD : this.#read(found)]));
  }

  #declare(statement: ts.Statement): void {
    if (ts.isFunctionDeclaration(statement) && statement.name !== undefined && statement.body !== undefined) {
      this.#functions.set(statement.name.text, statement);
    } else if (ts.isVariableStatement(statement)) {
      // A `let` can hold another function by the time it is called.
      if ((statement.declarationList.flags & ts.NodeFlags.Const) === 0) return;
      for (const { name, initializer } of statement.declarationList.declarations) {
        const value = initializer === undefined ? undefined : bare(initializer);
        const isFunction = value !== undefined && (ts.isArrowFunction(value) || ts.isFunctionExpression(value));
        if (ts.isIdentifier(name) && isFunction) this.#functions.set(name.text, value);
      }
    } else if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
      const bindings = statement.importClause?.namedBindings;
      if (bindings === undefined || !ts.isNamedImports(bindings)) return;
      for (const { name, propertyName } of bindings.elements) {
        this.#imports.set(name.text, `${statement.moduleSpecifier.text}#${(propertyName ?? name).text}`);
      }
    }
  }

  #export(statement: ts.Statement): void {
    const add = (name: string, local: string | undefined) => {
      if (METHODS.has(name) || name === "*") {
        this.#methods.set(name, local === undefined ? undefined : this.#functions.get(local));
      }
    };
    if (ts.isFunctionDeclaration(statement) && isExported(statement)) {
      add(statement.name?.text ?? "", statement.name?.text);
    } else if (ts.isVariableStatement(statement) && isExported(statement)) {
      const named = (name: ts.BindingName | ts.ArrayBindingElement): void => {
        if (ts.isIdentifier(name)) add(name.text, name.text);
        else name.forEachChild((child) => named(child as ts.BindingName));
      };
      for (const { name } of statement.declarationList.declarations) named(name);
    } else if (ts.isExportDeclaration(statement)) {
      const clause = statement.exportClause;
      if (clause === undefined) add("*", undefined);
      else if (ts.isNamedExports(clause)) {
        const elsewhere = statement.moduleSpecifier !== undefined;
        for (const { name, propertyName } of clause.elements) {
          add(name.text, elsewhere ? undefined : (propertyName ?? name).text);
        }
      }
    }
  }

  #redeclare(node: ts.Node, inside: boolean): void {
    const declares =
      ts.isParameterDeclaration(node) ||
      ts.isVariableDeclaration(node) ||
      ts.isBindingElement(node) ||
      ts.isFunctionDeclaration(node);
    if (inside && declares && node.name !== undefined && ts.isIdentifier(node.name)) {
      this.#redeclared.add(node.name.text);
    }
    const within = inside || ts.isFunctionLike(node);
    node.forEachChild((child) => this.#redeclare(child, within));
  }

  #read(found: ReadFunction): Verdict {
    // A function that calls itself before it checked has not checked.
    if (this.#following.has(found) || found.body === undefined) return UNREAD;
    this.#following.add(found);
    try {
      return ts.isBlock(found.body) ? this.#block(found.body) : this.#answered(found.body);
    } finally {
      this.#following.delete(found);
    }
  }

  #block(block: ts.Block): Verdict {
    let ends = false;
    for (const statement of block.statements) {
      const found = this.#statement(statement);
      ends ||= found.ends;
      if (found.checked) return { checked: true, ends };
      if (endsHere(statement)) break;
    }
    return { checked: false, ends };
  }

  #statement(statement: ts.Statement): Verdict {
    if (ts.isBlock(statement)) return this.#block(statement);
    if (ts.isTryStatement(statement)) {
      const tried = this.#block(statement.tryBlock);
      // What throws before the check reaches the catch, and a method that goes on from there has not checked.
      const last = statement.catchClause?.block.statements.at(-1);
      const goesOn = statement.catchClause !== undefined && (last === undefined || !endsHere(last));
      return tried.checked && !goesOn ? tried : { checked: false, ends: canEnd(statement) };
    }
    let found = UNREAD;
    if (ts.isReturnStatement(statement) && statement.expression !== undefined) {
      found = this.#answered(statement.expression);
    } else if (ts.isExpressionStatement(statement) || ts.isIfStatement(statement) || ts.isThrowStatement(statement)) {
      found = this.#evaluated(statement.expression);
    } else if (ts.isVariableStatement(statement)) {
      found = this.#evaluated(statement.declarationList);
    }
    return found.checked ? found : { checked: false, ends: found.ends || canEnd(statement) };
  }

  /** An expression a function answers with: a promise it answers is awaited by its caller. */
  #answered(expression: ts.Expression): Verdict {
    const call = bare(expression);
    const found = ts.isCallExpression(call) ? this.#called(call) : UNREAD;
    return found.checked ? found : this.#evaluated(expression);
  }

  /** What is certain once `node` was evaluated: a call that is awaited, and that no operator can leave out. */
  #evaluated(node: ts.Node): Verdict {
    if (ts.isFunctionLike(node) || ts.isClassDeclaration(node) || ts.isClassExpression(node)) return UNREAD;
    if (ts.isAwaitExpression(node)) return this.#answered(node.expression);
    if (ts.isConditionalExpression(node)) return this.#evaluated(node.condition);
    if (ts.isBinaryExpression(node) && SHORT_CIRCUITS.has(node.operatorToken.kind)) return this.#evaluated(node.left);
    if ((node.flags & ts.NodeFlags.OptionalChain) !== 0) {
      return this.#evaluated((node as ts.CallExpression | ts.PropertyAccessExpression).expression);
    }
    let found = UNREAD;
    node.forEachChild((child) => {
      if (!found.checked) found = this.#evaluated(child);
    });
    return found;
  }

  #called({ expression }: ts.CallExpression): Verdict {
    if (!ts.isIdentifier(expression) || this.#redeclared.has(expression.text)) return UNREAD;
    const followed = this.#functions.get(expression.text);
    if (followed !== undefined) return this.#read(followed);
    return { checked: this.checks.has(this.#imports.get(expression.text) ?? ""), ends: false };
  }
}

const SHORT_CIRCUITS: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.AmpersandAmpersandToken,
  ts.SyntaxKind.BarBarToken,
  ts.SyntaxKind.QuestionQuestionToken,
  ts.SyntaxKind.AmpersandAmpersandEqualsToken,
  ts.SyntaxKind.BarBarEqualsToken,
  ts.SyntaxKind.QuestionQuestionEqualsToken,
]);

const EVERY_CHECK: ReadonlySet<string> = new Set([CHECK, ...GUARDS]);

/** The file a `module#function` names, and the function. */
function placeOf(guard: string): { file: string; name: string } {
  const [module, name] = guard.split("#") as [string, string];
  return { file: `${module.replace("@/", "src/")}.ts`, name };
}

const textOf = (file: string): string => readFileSync(path.join(ROOT, file), "utf8");

const ROUTES = execFileSync("git", ["ls-files", "-z", "--", "src/app"], { cwd: ROOT, encoding: "utf8" })
  .split("\0")
  .filter((file) => /(^|\/)route\.[cm]?[jt]sx?$/.test(file));

/** `POST /api/db/query` for the `POST` of src/app/api/db/query/route.ts. */
const methodName = (method: string, file: string): string =>
  `${method} /${path.posix.relative("src/app", path.posix.dirname(file))}`;

/** The verdict of each method of every route file. */
async function routeVerdicts(): Promise<Map<string, Verdict>> {
  const sources = await parseSources(ROUTES.map((file) => ({ path: file, text: textOf(file) })));
  return new Map(
    sources.flatMap((source, index) =>
      [...new ReadFile(source, EVERY_CHECK).methods()].map(([method, verdict]): [string, Verdict] => [
        methodName(method, ROUTES[index] as string),
        verdict,
      ]),
    ),
  );
}

const verdicts = await routeVerdicts();

/** The names of the methods `test` picks, sorted. */
const methodsWhere = (picks: (verdict: Verdict) => boolean): string[] =>
  [...verdicts].flatMap(([name, verdict]) => (picks(verdict) ? [name] : [])).sort();

describe("where work begins", () => {
  test("every route file exports a method the scan reads", () => {
    expect(ROUTES.length).toBeGreaterThan(70);
    const read = new Set([...verdicts.keys()].map((name) => name.slice(name.indexOf(" ") + 1)));
    expect(ROUTES.map((file) => methodName("", file).trim()).filter((route) => !read.has(route))).toEqual([]);
  });

  test("every method has the stored settings checked, or stands in the list of those that read none", () => {
    expect(methodsWhere(({ checked }) => !checked)).toEqual(Object.keys(READS_NO_EDITABLE_SETTING).sort());
  });

  test("the methods that can end before their check are listed with what they answer then", () => {
    expect(methodsWhere(({ checked, ends }) => checked && ends)).toEqual(Object.keys(ENDS_BEFORE_THE_CHECK).sort());
  });

  test("every reason says something", () => {
    for (const reason of Object.values({ ...READS_NO_EDITABLE_SETTING, ...ENDS_BEFORE_THE_CHECK })) {
      expect(reason.length).toBeGreaterThan(15);
    }
  });

  test.each(GUARDS.map((guard, index) => [guard, index] as const))("%s checks", async (guard, index) => {
    const { file, name } = placeOf(guard);
    const [source] = await parseSources([{ path: file, text: textOf(file) }]);
    const known = new Set([CHECK, ...GUARDS.slice(0, index)]);
    // guardRoute answers a caller without a session before it checks; the others end nowhere before their guard.
    expect(new ReadFile(source as ts.SourceFile, known).verdict(name)).toEqual({ checked: true, ends: index === 0 });
  });

  test("the drive of an agent run checks before anything else", async () => {
    const file = "src/lib/agent/runtime.ts";
    const [source] = await parseSources([{ path: file, text: textOf(file) }]);
    const read = new ReadFile(source as ts.SourceFile, new Set([CHECK]));
    expect(read.verdict("driveAgentRunOutcome")).toEqual({ checked: true, ends: false });
  });
});

const IMPORTS = `
import { settingsUpToDate } from "@/lib/settings/values";
import { guardRoute as guard } from "@/lib/api/require-session";
import { other } from "@/lib/other";
`;

/** The verdicts of the methods of a route file that holds `text`. */
async function scanned(text: string): Promise<Record<string, Verdict>> {
  const [source] = await parseSources([{ path: "src/app/api/planted/route.ts", text: `${IMPORTS}${text}` }]);
  return Object.fromEntries(new ReadFile(source as ts.SourceFile, EVERY_CHECK).methods());
}

const CHECKED: Verdict = { checked: true, ends: false };

describe("the scan", () => {
  test("sees methods and not files", async () => {
    const text = `
      export async function POST(request) { const guarded = await guard({ request }); return guarded; }
      export async function GET() { return Response.json({}); }`;
    expect(await scanned(text)).toEqual({ POST: CHECKED, GET: { checked: false, ends: true } });
  });

  test.each([
    ["awaited", "export async function GET() { await settingsUpToDate(); return 1; }"],
    ["in a try", "export async function GET() { try { await settingsUpToDate(); } catch { return 1; } }"],
    ["returned", "export function GET(request) { return guard(request); }"],
    ["an arrow function", "export const GET = async (request) => await guard(request);"],
    ["an arrow function that returns it", "export const GET = (request) => guard(request);"],
    ["a function expression", "export const GET = async function () { await settingsUpToDate(); };"],
    ["exported by name", "const handler = async () => { await settingsUpToDate(); }; export { handler as GET };"],
    ["inside a larger expression", 'export async function GET(r) { if ("response" in (await guard(r))) return 1; }'],
    [
      "through functions of the file",
      "async function admit() { await settingsUpToDate(); } const answer = async () => { await admit(); }; export async function GET() { return answer(); }",
    ],
  ])("takes a check that is certain: %s", async (_what, text) => {
    expect(await scanned(text)).toEqual({ GET: CHECKED });
  });

  test.each([
    ["not awaited", "export async function GET() { settingsUpToDate(); }"],
    ["awaited later", "export async function GET() { const check = settingsUpToDate(); await check; }"],
    ["in a branch", "export async function GET(r) { if (r.url) { await settingsUpToDate(); } }"],
    ["in a loop", "export async function GET(r) { for (const a of r.all) { await settingsUpToDate(); } }"],
    ["in a catch", "export async function GET() { try { other(); } catch { await settingsUpToDate(); } }"],
    [
      "in a try whose catch goes on",
      "export async function GET() { try { other(); await settingsUpToDate(); } catch {} }",
    ],
    ["in a callback", "export async function GET() { await other(async () => { await settingsUpToDate(); }); }"],
    ["right of an operator", "export async function GET(r) { r.url && (await settingsUpToDate()); }"],
    ["in one arm of a condition", "export async function GET(r) { r.url ? await settingsUpToDate() : null; }"],
    ["in an optional call", "export async function GET(r) { r.log?.(await settingsUpToDate()); }"],
    ["in a comment", "export async function GET() { /* await settingsUpToDate(); */ }"],
    ["a function of another module", "export async function GET(r) { await other(r); }"],
    ["made by a call", "export const GET = other(async () => { await settingsUpToDate(); });"],
    ["a variable that can change", "export let GET = async () => { await settingsUpToDate(); };"],
    ["taken from an object", "export const { GET } = other();"],
    ["re-exported", 'export { GET } from "@/app/api/other/route";'],
    ["imported and exported", "export { other as GET };"],
    ["a function of the file that calls itself", "async function a() { await a(); } export const GET = () => a();"],
    ["a parameter of the same name", "export async function GET(settingsUpToDate) { await settingsUpToDate(); }"],
    [
      "a function of the same name",
      "export async function GET() { const { guard } = other; await guard(); } export const dynamic = 1;",
    ],
  ])("reports one that is not: %s", async (_what, text) => {
    expect(await scanned(text)).toEqual({ GET: UNREAD });
  });

  test("reports what an export of everything adds", async () => {
    expect(await scanned('export * from "@/app/api/other/route";')).toEqual({ "*": UNREAD });
  });

  test("reports a check after the end of the method, and tells one that can end before it", async () => {
    const text = `
      export async function GET() { return 1; await settingsUpToDate(); }
      export async function POST(r) { if (r.url) return 1; await settingsUpToDate(); }
      export async function PUT(r) { if (r.url) throw new Error(); return guard(r); }
      async function admit(r) { if (r.url) return 1; await settingsUpToDate(); }
      export async function DELETE(r) { return await admit(r); }
      export async function PATCH(r) { const f = () => { return 1; }; await settingsUpToDate(); return f(); }`;
    const ends: Verdict = { checked: true, ends: true };
    expect(await scanned(text)).toEqual({
      GET: { checked: false, ends: true },
      POST: ends,
      PUT: ends,
      DELETE: ends,
      PATCH: CHECKED,
    });
  });
});
