/**
 * The agent rail's own prose, read for the dash guard (`tests/unit/no-dash-in-agent-rail-prose.test.ts`).
 *
 * The files are every `.ts` and `.tsx` file under `src/components/agent`, plus every module under `src/lib/agent`
 * they reach by a value import, followed transitively inside those two directories. An `import type`, and an import
 * whose specifier list names only types, is not followed: it brings no text into the rail. A specifier is resolved as
 * the repository's `@/` alias and relative paths resolve it, to a `.ts`, `.tsx` or `index` file; a package import is
 * not followed.
 *
 * The prose is read with the TypeScript parser (scripts/typescript-syntax.mts), so a comment is never prose: a string
 * literal, a no-substitution template literal, each literal part of a template expression (head, middle and tail) and
 * JSX text. A finding names its file and the innermost declaration around it (a function, a class, a method or a
 * variable), never a line, so an edit above it does not move it.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import * as ts from "typescript/ast";
import { parseSources, type SourceText, withSyntaxParser } from "../../scripts/typescript-syntax.mjs";

/** The em dash and the en dash. */
const DASH = /[\u2013\u2014]/;

/** The rail's directory, and the library directory its modules are followed into. */
const RAIL_DIRECTORY = "src/components/agent";
const LIBRARY_DIRECTORY = "src/lib/agent";

export interface DashFinding {
  /** The repository-relative path, with `/` separators. */
  readonly file: string;
  /** The innermost declaration around the text, or `(module)` at the top level. */
  readonly declaration: string;
  readonly text: string;
}

function declarationName(node: ts.Node): string | null {
  if (
    (ts.isFunctionDeclaration(node) ||
      ts.isClassDeclaration(node) ||
      ts.isMethodDeclaration(node) ||
      ts.isVariableDeclaration(node)) &&
    node.name !== undefined &&
    (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name))
  ) {
    return node.name.text;
  }
  return null;
}

function innermostDeclaration(node: ts.Node): string {
  for (let current = node.parent; current !== undefined; current = current.parent) {
    const name = declarationName(current);
    if (name !== null) return name;
  }
  return "(module)";
}

function isProse(
  node: ts.Node,
): node is ts.StringLiteral | ts.NoSubstitutionTemplateLiteral | ts.TemplateLiteralLikeNode | ts.JsxText {
  return (
    ts.isStringLiteral(node) ||
    ts.isNoSubstitutionTemplateLiteral(node) ||
    ts.isTemplateHead(node) ||
    ts.isTemplateMiddle(node) ||
    ts.isTemplateTail(node) ||
    ts.isJsxText(node)
  );
}

/** Every string, template part and JSX text of the given source files that holds an em or en dash, file by file. */
export async function dashFindings(sources: readonly SourceText[]): Promise<DashFinding[]> {
  const parsed = await parseSources(sources);
  return sources.flatMap((source, index) => fileDashFindings(source.path, parsed[index]));
}

/** Every string, template part and JSX text of one parsed source file that holds an em or en dash. */
function fileDashFindings(file: string, parsed: ts.SourceFile): DashFinding[] {
  const found: DashFinding[] = [];
  const visit = (node: ts.Node): void => {
    if (isProse(node) && DASH.test(node.text)) {
      found.push({ file, declaration: innermostDeclaration(node), text: node.text.replace(/\s+/g, " ").trim() });
    }
    node.forEachChild(visit);
  };
  visit(parsed);
  return found;
}

/** The module specifiers a source file imports or re-exports by value. */
function valueSpecifiers(parsed: ts.SourceFile): string[] {
  const found: string[] = [];
  for (const statement of parsed.statements) {
    if (ts.isImportDeclaration(statement)) {
      const clause = statement.importClause;
      if (clause?.phaseModifier === ts.SyntaxKind.TypeKeyword) continue;
      const named = clause?.namedBindings;
      const typesOnly =
        clause !== undefined &&
        clause.name === undefined &&
        named !== undefined &&
        ts.isNamedImports(named) &&
        named.elements.length > 0 &&
        named.elements.every((element) => element.isTypeOnly);
      if (typesOnly) continue;
      if (ts.isStringLiteral(statement.moduleSpecifier)) found.push(statement.moduleSpecifier.text);
    } else if (
      ts.isExportDeclaration(statement) &&
      !statement.isTypeOnly &&
      statement.moduleSpecifier !== undefined &&
      ts.isStringLiteral(statement.moduleSpecifier)
    ) {
      found.push(statement.moduleSpecifier.text);
    }
  }
  return found;
}

function resolveSpecifier(root: string, from: string, specifier: string): string | null {
  let base: string;
  if (specifier.startsWith("@/")) base = join(root, "src", specifier.slice(2));
  else if (specifier.startsWith(".")) base = resolve(dirname(from), specifier);
  else return null;
  for (const candidate of [`${base}.ts`, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx")]) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function sourceFilesUnder(directory: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(directory)) {
    const path = join(directory, entry);
    if (statSync(path).isDirectory()) found.push(...sourceFilesUnder(path));
    else if (/\.tsx?$/.test(entry)) found.push(path);
  }
  return found;
}

/** The rail's files, as the module docblock describes them, repository-relative and sorted. */
export async function railProseFiles(root: string): Promise<string[]> {
  const inScope = (path: string): boolean => {
    const file = relative(root, path).replaceAll("\\", "/");
    return file.startsWith(`${RAIL_DIRECTORY}/`) || file.startsWith(`${LIBRARY_DIRECTORY}/`);
  };
  const start = sourceFilesUnder(join(root, RAIL_DIRECTORY));
  const seen = new Set(start);
  const queue = [...start];
  await withSyntaxParser(async (parser) => {
    for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
      // oxlint-disable-next-line no-await-in-loop -- the imports of each file name the files parsed after it.
      for (const specifier of valueSpecifiers(await parser.parse(file, readFileSync(file, "utf8")))) {
        const target = resolveSpecifier(root, file, specifier);
        if (target !== null && inScope(target) && !seen.has(target)) {
          seen.add(target);
          queue.push(target);
        }
      }
    }
  });
  return [...seen].map((path) => relative(root, path).replaceAll("\\", "/")).sort();
}
