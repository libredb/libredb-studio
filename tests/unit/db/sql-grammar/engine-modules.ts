/**
 * The SQL grammar registry's directory and the imports of a source file, read from the TypeScript AST, for the seam test.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as ts from "typescript/ast";
import { parseSources } from "../../../../scripts/typescript-syntax.mjs";

export const ROOT = join(import.meta.dir, "..", "..", "..", "..");
export const REGISTRY_DIR = join(ROOT, "src", "lib", "db", "sql-grammar");

/** One import, export-from, `import()` or `require()` of a source file. */
export interface ModuleImport {
  readonly specifier: string;
  readonly typeOnly: boolean;
}

/** Every import of a file, including re-exports and calls, so none can reach past the seam unread. */
export async function importsOf(path: string): Promise<ModuleImport[]> {
  const [source] = await parseSources([{ path, text: readFileSync(path, "utf8") }]);
  return importsIn(source);
}

/** Every import of one parsed file. */
function importsIn(source: ts.SourceFile): ModuleImport[] {
  const found: ModuleImport[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.importClause;
      let typeOnly = clause?.phaseModifier === ts.SyntaxKind.TypeKeyword;
      const bindings = clause?.namedBindings;
      if (
        !typeOnly &&
        clause?.name === undefined &&
        bindings &&
        ts.isNamedImports(bindings) &&
        bindings.elements.length > 0
      ) {
        typeOnly = bindings.elements.every((element) => element.isTypeOnly);
      }
      found.push({ specifier: node.moduleSpecifier.text, typeOnly: clause !== undefined && typeOnly });
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.exportClause;
      const typeOnly =
        node.isTypeOnly ||
        (clause !== undefined &&
          ts.isNamedExports(clause) &&
          clause.elements.length > 0 &&
          clause.elements.every((e) => e.isTypeOnly));
      found.push({ specifier: node.moduleSpecifier.text, typeOnly });
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === "require"))
    ) {
      const [argument] = node.arguments;
      const specifier = argument && ts.isStringLiteralLikeNode(argument) ? argument.text : "<computed>";
      found.push({ specifier, typeOnly: false });
    }
    node.forEachChild(visit);
  };
  visit(source);
  return found;
}
