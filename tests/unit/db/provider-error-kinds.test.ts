/**
 * The kinds a provider may raise, from Studio's side.
 *
 * `PROVIDER_ERROR_KINDS` and `CORE_ERROR_KINDS` in `@libredb/provider-sdk/errors` partition the record's kinds. Every
 * error class `src/lib/db/errors.ts` exports takes a kind of one of them, so a class of a core kind is one only core
 * constructs. Studio's own workspace packages (every workspace package but a copy of the plugins repository's, named
 * `@libredb/provider-<name>`) construct and extend none of those classes, through an import alias or a namespace import
 * included. One core kind reaches a caller through a provider, `read-allowance-exceeded`, raised by the read allowance
 * core hands a provider package.
 *
 * What a provider package's code constructs, where it charges the read allowance and that it assigns no `outcome` are
 * the plugins repository's to hold: a package cannot import Studio's error classes at all, by its package import rule.
 *
 * The scan reads the TypeScript syntax tree, so a comment naming a class is never a finding, and a finding names its
 * file and innermost named declaration, never a line. Only the files whose text names what the scan looks for are
 * parsed.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { CORE_ERROR_KINDS, type ErrorKind, PROVIDER_ERROR_KINDS } from "@libredb/provider-sdk/errors";
import { errorKind } from "@/lib/db/error-record";
import * as errorClasses from "@/lib/db/errors";
import { workspacePackageManifests } from "../../../scripts/workspace-packages.mjs";

const ROOT = path.resolve(import.meta.dir, "../../..");

interface SourceText {
  readonly path: string;
  readonly text: string;
}

interface Finding {
  readonly file: string;
  readonly declaration: string;
  readonly what: string;
}

/** Every class `src/lib/db/errors.ts` exports, by name, with the kind an instance of it takes. */
function declaredClasses(): { readonly name: string; readonly kind: ErrorKind }[] {
  const exported: Record<string, unknown> = errorClasses;
  return Object.entries(exported).flatMap(([name, value]) =>
    typeof value === "function" && value.prototype instanceof Error
      ? [{ name, kind: errorKind(Object.create(value.prototype as object)) }]
      : [],
  );
}

/** Every `.ts` file under `directory`, as repository-relative POSIX paths, sorted; none when it is absent. */
function tsFiles(directory: string): string[] {
  if (!existsSync(path.join(ROOT, directory))) return [];
  return readdirSync(path.join(ROOT, directory), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.tsx?$/.test(entry.name) && !entry.name.endsWith(".d.ts"))
    .map((entry) => path.relative(ROOT, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"))
    .sort();
}

/** The npm scope prefix of the SDK and the provider packages, the plugins repository's packages. */
const PLUGINS_PREFIX = "@libredb/provider-";

/** The source of Studio's own workspace packages, every one but a copy of the plugins repository's, in name order. */
function studioPackageFiles(): string[] {
  return workspacePackageManifests(ROOT)
    .filter(({ manifest }) => typeof manifest.name === "string" && !manifest.name.startsWith(PLUGINS_PREFIX))
    .map(({ directory }) => `${directory}/src`)
    .sort()
    .flatMap(tsFiles);
}

/** The files of Studio's own workspace packages whose text holds any of `words`, read once each. */
function studioPackageSources(words: readonly string[]): SourceText[] {
  return studioPackageFiles()
    .map((file) => ({ path: file, text: readFileSync(path.join(ROOT, file), "utf8") }))
    .filter((file) => words.some((word) => file.text.includes(word)));
}

/** The name of the innermost named declaration around `node`, or `<module>`. */
function enclosingDeclaration(node: ts.Node): string {
  for (let current = node.parent; current !== undefined; current = current.parent) {
    if (
      (ts.isFunctionDeclaration(current) ||
        ts.isMethodDeclaration(current) ||
        ts.isClassDeclaration(current) ||
        ts.isVariableDeclaration(current) ||
        ts.isPropertyDeclaration(current)) &&
      current.name !== undefined
    ) {
      return current.name.getText();
    }
    if (ts.isConstructorDeclaration(current)) return "constructor";
  }
  return "<module>";
}

function parse(file: SourceText): ts.SourceFile {
  // The script kind the extension names, so a `.ts` file's `<T>` reads as a type and never as a JSX tag.
  const kind = file.path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  return ts.createSourceFile(file.path, file.text, ts.ScriptTarget.Latest, true, kind);
}

/**
 * Every `new C(...)` and `extends C` in `files` whose `C` is one of `classes`: by its own name, by a local name an
 * import gives it (`import { C as D }`), or as a member of a namespace import (`errors.C`).
 */
function constructionsOf(files: readonly SourceText[], classes: readonly string[]): Finding[] {
  const found: Finding[] = [];
  for (const file of files) {
    const source = parse(file);
    const local = new Map<string, string>(classes.map((name) => [name, name]));
    for (const statement of source.statements) {
      const bindings = ts.isImportDeclaration(statement) ? statement.importClause?.namedBindings : undefined;
      if (bindings === undefined || !ts.isNamedImports(bindings)) continue;
      for (const element of bindings.elements) {
        const imported = (element.propertyName ?? element.name).text;
        if (classes.includes(imported)) local.set(element.name.text, imported);
      }
    }
    const named = (expression: ts.Expression): string | undefined => {
      if (ts.isIdentifier(expression)) return local.get(expression.text);
      if (ts.isPropertyAccessExpression(expression) && classes.includes(expression.name.text)) {
        return expression.name.text;
      }
      return undefined;
    };
    const visit = (node: ts.Node): void => {
      if (ts.isNewExpression(node)) {
        const name = named(node.expression);
        if (name !== undefined)
          found.push({ file: file.path, declaration: enclosingDeclaration(node), what: `new ${name}` });
      }
      if (ts.isHeritageClause(node) && node.token === ts.SyntaxKind.ExtendsKeyword) {
        for (const type of node.types) {
          const name = named(type.expression);
          if (name !== undefined) {
            found.push({ file: file.path, declaration: enclosingDeclaration(node), what: `extends ${name}` });
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return found;
}

describe("the kinds a provider may raise", () => {
  const classes = declaredClasses();
  const coreKinds: readonly string[] = CORE_ERROR_KINDS;
  const providerKinds: readonly string[] = PROVIDER_ERROR_KINDS;
  const coreClasses = classes.filter((item) => coreKinds.includes(item.kind)).map((item) => item.name);

  test("every error class Studio declares has a kind the contract places", () => {
    expect(classes.length).toBeGreaterThan(0);
    expect(classes.filter((item) => !providerKinds.includes(item.kind) && !coreKinds.includes(item.kind))).toEqual([]);
    expect(classes.filter((item) => item.kind === "internal")).toEqual([]);
    const classKinds = new Set(classes.map((item) => item.kind));
    expect(PROVIDER_ERROR_KINDS.filter((kind) => !classKinds.has(kind))).toEqual([]);
  });

  test("Studio's own workspace packages construct and extend no class of a core kind", () => {
    expect(coreClasses).toContain("StudioTimeoutRefusal");
    expect(constructionsOf(studioPackageSources(coreClasses), coreClasses)).toEqual([]);
    // The scan reads files: the grant register's source is among them.
    expect(studioPackageFiles()).toContain("packages/grant-register/src/index.ts");
  });

  test("the scan finds a construction and a subclass through an alias, and not a comment naming one", () => {
    const planted: SourceText[] = [
      {
        path: "src/lib/db/providers/sql/planted.ts",
        text: [
          'import { StudioTimeoutRefusal as Late, QueryError } from "@/lib/db/errors";',
          'import * as errors from "@/lib/db/errors";',
          "// new StudioTimeoutRefusal() is named here only in a comment, as is extends FacetNotOfferedError.",
          "export function read(): never {",
          '  throw new Late("slow", "postgres");',
          "}",
          "export class NotHere extends FacetNotOfferedError {}",
          "export class Shaped extends errors.UnknownProviderError {}",
          'export const fine = new QueryError("bad", "postgres");',
        ].join("\n"),
      },
    ];

    expect(constructionsOf(planted, coreClasses)).toEqual([
      { file: "src/lib/db/providers/sql/planted.ts", declaration: "read", what: "new StudioTimeoutRefusal" },
      { file: "src/lib/db/providers/sql/planted.ts", declaration: "NotHere", what: "extends FacetNotOfferedError" },
      { file: "src/lib/db/providers/sql/planted.ts", declaration: "Shaped", what: "extends UnknownProviderError" },
    ]);
  });
});

describe("the one core kind a provider passes on", () => {
  test("the read allowance's refusal is a class of a core kind, the one core kind a provider passes on", () => {
    const core: readonly string[] = CORE_ERROR_KINDS;
    expect(core).toContain("read-allowance-exceeded");
    expect(errorKind(new errorClasses.ReadAllowanceExceededError("spent", "postgres"))).toBe("read-allowance-exceeded");
  });
});
