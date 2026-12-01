/**
 * The package opens the file Studio admitted and nothing else: a source guard over every module under src/.
 *
 * Studio reads a connection's file from its connection string or its `database` field, resolves it, refuses a reserved
 * path, a NUL byte and a path its check cannot read, and hands the result to the open as `ctx.admittedFile`. The
 * behaviour cases (tests/integration/sqlite-provider.test.ts, "open and close") hold that an open handed no admitted
 * file is refused and that the admitted file, not the `database` field, is the one opened. This guard holds the shape
 * that keeps it so as the package grows: the admitted file is read in one place, the open (`openSession` in
 * src/provider.ts), and no module reads the connection's own members (`connection`, `database`, `connectionString`) at
 * all, so no later edit can open a path Studio never admitted.
 *
 * The guard is syntactic: it reads every property access, element access with a literal name, and destructuring
 * binding by those names. Both directions are held: it finds the open's one read in the real sources, and it fires on a
 * sample that breaks each rule.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";

const SRC = join(import.meta.dir, "..", "..", "src");

/** The one function that may read the admitted file, by module and function name. */
const OPEN = { file: "provider.ts", fn: "openSession" } as const;

/** The members of the connection the package never reads: Studio admitted the file from them already. */
const CONNECTION_MEMBERS: ReadonlySet<string> = new Set(["connection", "database", "connectionString"]);

/** One read the guard found: the member, the module, and the function it sits in (null at module level). */
interface Read {
  readonly member: string;
  readonly file: string;
  readonly fn: string | null;
}

/** The name of the function, method or variable-held function `node` sits in, or null at module level. */
function enclosingFunction(node: ts.Node): string | null {
  for (let current: ts.Node | undefined = node.parent; current !== undefined; current = current.parent) {
    if ((ts.isFunctionDeclaration(current) || ts.isMethodDeclaration(current)) && current.name !== undefined) {
      return current.name.getText();
    }
    if (
      (ts.isArrowFunction(current) || ts.isFunctionExpression(current)) &&
      ts.isVariableDeclaration(current.parent) &&
      ts.isIdentifier(current.parent.name)
    ) {
      return current.parent.name.text;
    }
  }
  return null;
}

/** The member name a node reads, when it reads one by a name the guard knows. */
function memberRead(node: ts.Node): string | null {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) {
    return node.argumentExpression.text;
  }
  if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
    const name = node.propertyName ?? node.name;
    if (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) return name.text;
  }
  return null;
}

/** Every read of the admitted file or of a connection member in one module's text. */
function readsIn(file: string, text: string): Read[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const reads: Read[] = [];
  const visit = (node: ts.Node): void => {
    const member = memberRead(node);
    if (member !== null && (member === "admittedFile" || CONNECTION_MEMBERS.has(member))) {
      reads.push({ member, file, fn: enclosingFunction(node) });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return reads;
}

/** The reads that break a rule: the admitted file read outside the open, or any connection member read. */
function violations(reads: readonly Read[]): Read[] {
  return reads.filter((read) => CONNECTION_MEMBERS.has(read.member) || read.file !== OPEN.file || read.fn !== OPEN.fn);
}

/** Every TypeScript module under src/, by its path relative to src/, with its text. */
function sources(): Array<readonly [string, string]> {
  return (readdirSync(SRC, { recursive: true }) as string[])
    .filter((entry) => entry.endsWith(".ts"))
    .map((entry) => [relative(SRC, join(SRC, entry)).split("\\").join("/"), readFileSync(join(SRC, entry), "utf8")]);
}

describe("the package opens only the file Studio admitted", () => {
  test("the open reads the admitted file, and it is the only read in the package's sources", () => {
    const reads = sources().flatMap(([file, text]) => readsIn(file, text));
    expect(reads).toEqual([{ member: "admittedFile", file: OPEN.file, fn: OPEN.fn }]);
    expect(violations(reads)).toEqual([]);
  });

  test.each([
    [
      "the open reading the connection's database field",
      "provider.ts",
      "async function openSession(ctx) { return ctx.connection.database; }",
      [
        { member: "database", file: "provider.ts", fn: "openSession" },
        { member: "connection", file: "provider.ts", fn: "openSession" },
      ],
    ],
    [
      "another module reading the admitted file",
      "objects.ts",
      "export function listObjects(ctx) { return ctx.admittedFile; }",
      [{ member: "admittedFile", file: "objects.ts", fn: "listObjects" }],
    ],
    [
      "another function of the provider destructuring it",
      "provider.ts",
      "const health = ({ admittedFile }) => admittedFile;",
      [{ member: "admittedFile", file: "provider.ts", fn: "health" }],
    ],
    [
      "a literal element access to the connection string",
      "worker.ts",
      'function start(ctx) { return ctx["connection"]["connectionString"]; }',
      [
        { member: "connectionString", file: "worker.ts", fn: "start" },
        { member: "connection", file: "worker.ts", fn: "start" },
      ],
    ],
  ] as const)("the guard fires on %s", (_label, file, text, expected) => {
    expect(violations(readsIn(file, text))).toEqual([...expected]);
  });
});
