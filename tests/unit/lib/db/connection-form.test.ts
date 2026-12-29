/**
 * The connection dialog's form data, declared in src/lib/db/connection-form.ts: a module with no React, icon or
 * component in its run-time graph, so a bundle without React (the VS Code extension's child, which serves
 * `engines/list`) can load it.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import * as ts from "typescript/ast";
import * as uiConfig from "@/lib/db-ui-config";
import * as form from "@/lib/db/connection-form";
import * as fieldRules from "@/lib/db/connection-field-rules";
import { withSyntaxParser } from "../../../../scripts/typescript-syntax.mjs";

const ROOT = join(import.meta.dir, "..", "..", "..", "..");
const MODULE = join(ROOT, "src/lib/db/connection-form.ts");
const MOVED_READERS = [
  "sslPanelOffered",
  "connectionFieldLabel",
  "connectionFieldPlaceholder",
  "connectionFieldHint",
] as const;
/** The dialog's two field rule evaluators, which db-ui-config re-exports from the shared rule module. */
const RULE_READERS = ["connectionFieldShown", "connectionFieldRefusal"] as const;

/**
 * Every specifier a file loads at run time: value imports and re-exports, never a type-only one, and every
 * `import("<literal>")` call anywhere in it, because a bundler bundles a dynamic import as well.
 * With `withTypes`, the type-only imports and every `import("<literal>")` type are kept too: the files a
 * typecheck of the module has to read.
 */
function runTimeSpecifiers(file: ts.SourceFile, withTypes = false): string[] {
  const found: string[] = [];
  for (const statement of file.statements) {
    if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) continue;
    const specifier = statement.moduleSpecifier;
    if (specifier === undefined || !ts.isStringLiteral(specifier)) continue;
    if (withTypes) {
      found.push(specifier.text);
      continue;
    }
    if (ts.isImportDeclaration(statement)) {
      const clause = statement.importClause;
      if (clause?.phaseModifier === ts.SyntaxKind.TypeKeyword) continue;
      const bindings = clause?.namedBindings;
      const onlyTypes =
        clause !== undefined &&
        clause.name === undefined &&
        bindings !== undefined &&
        ts.isNamedImports(bindings) &&
        bindings.elements.every((element) => element.isTypeOnly);
      if (onlyTypes) continue;
    } else if (statement.isTypeOnly) continue;
    found.push(specifier.text);
  }
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const [argument] = node.arguments;
      if (argument !== undefined && ts.isStringLiteral(argument)) found.push(argument.text);
    }
    if (withTypes && ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      const literal = node.argument.literal;
      if (ts.isStringLiteral(literal)) found.push(literal.text);
    }
    node.forEachChild(visit);
  };
  visit(file);
  return found;
}

/** The repository file a specifier names, or null for a package. */
function resolveLocal(from: string, specifier: string): string | null {
  const base = specifier.startsWith("@/")
    ? join(ROOT, "src", specifier.slice(2))
    : specifier.startsWith(".")
      ? join(dirname(from), specifier)
      : null;
  if (base === null) return null;
  for (const candidate of [`${base}.ts`, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx")]) {
    if (existsSync(candidate)) return candidate;
  }
  throw new Error(`${specifier}, imported by ${from}, resolves to no file`);
}

/**
 * Every specifier and repository file the module's run-time import graph reaches, dynamic imports included, or with
 * `withTypes` its whole type-level graph.
 */
async function reached(entry: string, withTypes = false): Promise<{ specifiers: string[]; files: string[] }> {
  const seen = new Set<string>();
  const specifiers = new Set<string>();
  const queue = [entry];
  await withSyntaxParser(async (parser) => {
    while (queue.length > 0) {
      const path = queue.pop() as string;
      if (seen.has(path)) continue;
      seen.add(path);
      // oxlint-disable-next-line no-await-in-loop -- the imports of each file name the files parsed after it.
      const file = await parser.parse(path, readFileSync(path, "utf8"));
      for (const specifier of runTimeSpecifiers(file, withTypes)) {
        specifiers.add(specifier);
        const local = resolveLocal(path, specifier);
        if (local !== null) queue.push(local);
      }
    }
  });
  return { specifiers: [...specifiers], files: [...seen] };
}

describe("src/lib/db/connection-form.ts", () => {
  test("its run-time graph reaches no React, icon, component or dialog-table module", async () => {
    const { specifiers, files } = await reached(MODULE);
    expect(
      specifiers.filter(
        (s) =>
          s === "react" ||
          s.startsWith("react/") ||
          s === "react-dom" ||
          s.startsWith("react-dom/") ||
          s === "lucide-react" ||
          s.startsWith("lucide-react/") ||
          s.startsWith("@/components/") ||
          s === "@/lib/db-ui-config",
      ),
    ).toEqual([]);
    expect(files.filter((f) => f.startsWith(join(ROOT, "src/components")))).toEqual([]);
    expect(specifiers).toContain("@/lib/db/connection-fields");
  });

  test("its type graph reaches no React, icon, component or dialog-table module either", async () => {
    // The extension typechecks its child with jsx on, so a type-only import of the dialog table would make that
    // typecheck read every icon component to check one import of CONNECTION_FORM.
    const { specifiers, files } = await reached(MODULE, true);
    expect(
      specifiers.filter(
        (s) =>
          s === "react" ||
          s.startsWith("react/") ||
          s === "lucide-react" ||
          s.startsWith("lucide-react/") ||
          s.startsWith("@/components/") ||
          s === "@/lib/db-ui-config",
      ),
    ).toEqual([]);
    expect(files.filter((f) => f.startsWith(join(ROOT, "src/components")))).toEqual([]);
    expect(specifiers).toContain("@/lib/connection-import");
  });

  test("a fresh process loads it on its own", () => {
    const run = Bun.spawnSync(["bun", "-e", `await import(${JSON.stringify(MODULE)})`], { cwd: ROOT });
    expect(run.stderr.toString()).toBe("");
    expect(run.exitCode).toBe(0);
  });

  test("db-ui-config re-exports the moved readers rather than copies", () => {
    const uiExports: Record<string, unknown> = { ...uiConfig };
    const formExports: Record<string, unknown> = { ...form };
    for (const name of MOVED_READERS) {
      expect({ name, same: typeof formExports[name] === "function" && uiExports[name] === formExports[name] }).toEqual({
        name,
        same: true,
      });
    }
    // The two field rule evaluators are the shared rule module's own, which the test-connection path reads too, and
    // the form table no longer holds them.
    const ruleExports: Record<string, unknown> = { ...fieldRules };
    for (const name of RULE_READERS) {
      expect({
        name,
        same: typeof ruleExports[name] === "function" && uiExports[name] === ruleExports[name],
        inForm: name in formExports,
      }).toEqual({ name, same: true, inForm: false });
    }
    // The read-only control's two sentences are re-exported the same way: one string, never a copy.
    expect([uiConfig.READ_ONLY_TOGGLE_HINT, uiConfig.READ_ONLY_FIXED_HINT]).toEqual([
      form.READ_ONLY_TOGGLE_HINT,
      form.READ_ONLY_FIXED_HINT,
    ]);
  });
});
