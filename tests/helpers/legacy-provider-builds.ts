/**
 * The legacy provider index as the legacy adapter's open runs it: the committed generated module
 * `src/lib/db/engine-catalog/legacy-providers.generated.ts`, read with the TypeScript parser into one row per legacy
 * engine (its id, its entry module's specifier and file, and the build export the row loads), and each row's build as
 * its entry module declares it: the class it constructs and its arguments' source texts.
 *
 * A build is `export const <ID>_LEGACY_PROVIDER: LegacyProviderBuild = (...) => new <Class>(...)` in the module the
 * index names; anything else is refused by name, so a reader never measures a build it cannot see. The files are read,
 * never loaded, so no driver loads and no module mock is reached. The placement rule's independent oracle is
 * tests/helpers/provider-layout.ts, not this file: this one reads what the open runs.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

const ROOT = path.resolve(import.meta.dir, "..", "..");

/** The generated legacy provider index module, repository-relative. */
export const LEGACY_PROVIDERS_INDEX = "src/lib/db/engine-catalog/legacy-providers.generated.ts";

/** One row of the index: the engine, its entry module's `@/` specifier and repository-relative file, and its export. */
export interface LegacyProviderRow {
  readonly id: string;
  readonly specifier: string;
  readonly path: string;
  readonly exportName: string;
}

/** A row's build as its entry module declares it: the class it constructs and each argument's source text. */
export interface LegacyProviderBuildSource {
  readonly className: string;
  readonly args: readonly string[];
}

function parse(file: string): ts.SourceFile {
  return ts.createSourceFile(file, readFileSync(path.join(ROOT, file), "utf8"), ts.ScriptTarget.Latest, true);
}

/** The file a `@/` specifier names, repository-relative: the module whose path is the specifier with `.ts` added. */
function fileOf(specifier: string): string {
  if (!specifier.startsWith("@/")) throw new Error(`${specifier} is not a @/ specifier`);
  return `src/${specifier.slice("@/".length)}.ts`;
}

/**
 * The rows of the committed index, in its order.
 *
 * @throws {Error} Naming the row, for a row that is not `id: () => import("<literal>").then((loaded) => loaded.<NAME>)`.
 */
export function legacyProviderRows(): LegacyProviderRow[] {
  const source = parse(LEGACY_PROVIDERS_INDEX);
  const rows: LegacyProviderRow[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAssignment(node) && ts.isArrowFunction(node.initializer)) {
      const id = node.name.getText(source);
      const call = node.initializer.body;
      const then = ts.isCallExpression(call) && ts.isPropertyAccessExpression(call.expression) ? call.expression : null;
      const loader = then !== null && ts.isCallExpression(then.expression) ? then.expression : null;
      const [literal] = loader?.arguments ?? [];
      const [callback] = ts.isCallExpression(call) ? call.arguments : [];
      const read =
        callback !== undefined && ts.isArrowFunction(callback) && ts.isPropertyAccessExpression(callback.body)
          ? callback.body
          : null;
      if (
        then === null ||
        then.name.text !== "then" ||
        loader === null ||
        loader.expression.kind !== ts.SyntaxKind.ImportKeyword ||
        literal === undefined ||
        !ts.isStringLiteral(literal) ||
        read === null
      ) {
        throw new Error(`${LEGACY_PROVIDERS_INDEX}: the row of ${id} is not a thunk importing one literal specifier`);
      }
      rows.push({ id, specifier: literal.text, path: fileOf(literal.text), exportName: read.name.text });
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  if (rows.length === 0) throw new Error(`${LEGACY_PROVIDERS_INDEX} holds no row`);
  return rows;
}

/**
 * Every name `file` exports: its exported declarations and its `export { ... }` lists, re-exports included.
 */
export function exportedNames(file: string): Set<string> {
  const names = new Set<string>();
  for (const statement of parse(file).statements) {
    const exported = ts.canHaveModifiers(statement)
      ? (ts.getModifiers(statement) ?? []).some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)
      : false;
    if (ts.isExportDeclaration(statement) && statement.exportClause !== undefined) {
      if (ts.isNamedExports(statement.exportClause)) {
        for (const element of statement.exportClause.elements) names.add(element.name.text);
      }
    } else if (exported && (ts.isClassDeclaration(statement) || ts.isFunctionDeclaration(statement))) {
      if (statement.name !== undefined) names.add(statement.name.text);
    } else if (exported && ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name)) names.add(declaration.name.text);
      }
    }
  }
  return names;
}

/**
 * `row`'s build as its entry module declares it.
 *
 * @throws {Error} Naming the module and the export, when the module declares no such exported constant, or when its
 *   value is not an arrow function whose body is one `new` expression of a named class.
 */
export function legacyProviderBuild(row: LegacyProviderRow): LegacyProviderBuildSource {
  const source = parse(row.path);
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    const exported = (ts.getModifiers(statement) ?? []).some(
      (modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword,
    );
    for (const declaration of statement.declarationList.declarations) {
      if (!ts.isIdentifier(declaration.name) || declaration.name.text !== row.exportName) continue;
      const value = declaration.initializer;
      if (
        !exported ||
        value === undefined ||
        !ts.isArrowFunction(value) ||
        !ts.isNewExpression(value.body) ||
        !ts.isIdentifier(value.body.expression)
      ) {
        throw new Error(`${row.path}: ${row.exportName} is not an exported build of one new expression`);
      }
      return {
        className: value.body.expression.text,
        args: (value.body.arguments ?? []).map((argument) => argument.getText(source)),
      };
    }
  }
  throw new Error(`${row.path} declares no ${row.exportName}`);
}
