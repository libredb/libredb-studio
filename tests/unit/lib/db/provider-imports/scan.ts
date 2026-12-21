/**
 * Reads the imports that cross the provider boundary, for the guard in `tests/unit/lib/db/provider-imports.test.ts`
 * (provider plugins program, FND-8).
 *
 * Every function is pure over `{ path, text }` records and a set of listed paths, so a test can plant a tree. A function
 * that reads a file's syntax tree is async, since TypeScript 7 parses through its API process
 * (scripts/typescript-syntax.mts), and parses the files of one call through one such process.
 * Paths are repository-relative and joined with `/`, as `git ls-files` prints them, so every platform compares the
 * same strings.
 *
 * - A source file has a `.ts`, `.tsx`, `.mts`, `.cts`, `.js`, `.jsx`, `.mjs` or `.cjs` extension.
 * - The provider directory is `src/lib/db/providers/`, compared as a whole path segment, so
 *   `src/lib/db/providers-x/` and `src/lib/db/provider-files.ts` lie outside it.
 * - A core file is a source file under `src/`, `bin/`, `scripts/` or `vscode-extension/src/` outside the provider
 *   directory. Tests and e2e are not core.
 *
 * Specifiers come from the file's syntax tree, parsed in the syntax its extension names, as `importedModuleNames` of
 * scripts/typescript-syntax.mts reads them: static imports, `import type` and inline `type` imports, `export ... from`
 * and `export * from`, side-effect imports, `import()`, `require()`, `import x = require()` and `typeof import()`, each
 * with a literal specifier. A path inside a comment, a string or a template literal is never one, and neither is an
 * `import()` or `require()` whose argument is not a literal.
 *
 * A specifier resolves as the compiler resolves it for this repository: `@/x` is `src/x` from every scanned root
 * (`tsconfig.json` and `vscode-extension/tsconfig.json` map it to the same directory), a relative one joins the
 * importer's directory, and anything else is a package or a `node:` builtin. The module is the first listed file of
 * the path itself, the path with `.ts`, `.tsx`, `.js`, `.mjs`, `.cjs`, `.mts` or `.cts`, its `index.ts`,
 * `index.tsx` or `index.js`, and, for a `.js` specifier, the `.ts` file beside it.
 *
 * Inward, only core files whose text contains `providers` are parsed. That skips no import: a specifier that reaches
 * the provider directory from outside it names the directory's own segment, whether it is written with `@/` or as a
 * relative path, since a relative path climbs out of the importer's directory and then descends through
 * `providers/`. An inward specifier no listed file answers is still a finding when its path lies in the provider
 * directory, named by that path.
 *
 * Outward, every provider file is parsed, and every listed file outside the provider directory it imports is a core
 * module. A relative or `@/` specifier in a provider file that resolves to no listed file throws, naming it, because a
 * census that skipped it would be short by a module nobody could see.
 *
 * Between provider units, every provider file is parsed too. A unit is one provider's code: a file two or more levels
 * under the provider directory belongs to the unit `<family>/<directory>`, and a flat file `<family>/<stem>.<ext>` to
 * the unit named by the shortest directory name or flat stem of its family that its stem equals or extends with `-`, so
 * `sql/acme-rows.ts` belongs to `sql/acme` beside `sql/acme.ts` or `sql/acme/`. A shared flat module no other name
 * prefixes is a unit of its own. The rule tells a companion from a unit by the name alone, so a flat `sql/acme-plus.ts`
 * beside `sql/acme.ts` reads as the companion of `sql/acme` even where it is an engine of its own; the tree holds no
 * such pair, and a directory `sql/acme-plus/` is always a unit of its own. A specifier of a provider file that resolves
 * to no listed file throws, naming it, as it does outward.
 *
 * The value-import closure of a module is what loading it loads: its value specifiers, read from the syntax tree, and
 * theirs in turn. An `import type` or `export type` declaration, and one whose every named binding is a `type` binding,
 * is erased by the compiler and loads nothing, so it is not followed; a `typeof import()` type is not either. A package
 * specifier is a leaf, since the package import rule already keeps a package out of core, and so is a listed file that
 * is not source, such as a JSON module. A specifier that resolves to no listed file throws, naming the importer.
 */
import { posix } from "node:path";
import * as ts from "typescript/ast";
import { importedModuleNames, parseSources, withSyntaxParser } from "../../../../../scripts/typescript-syntax.mjs";

export interface SourceText {
  readonly path: string;
  readonly text: string;
}

/** One core file importing one provider module, the module named relative to the provider directory. */
export interface InwardImport {
  readonly file: string;
  readonly module: string;
}

/** A core file and the provider modules it may import, relative to the provider directory. */
export interface AllowlistEntry {
  readonly file: string;
  readonly modules: readonly string[];
}

export type Resolution =
  | { readonly kind: "package" }
  | { readonly kind: "file"; readonly path: string }
  | { readonly kind: "unresolved"; readonly path: string };

export const PROVIDER_DIRECTORY = "src/lib/db/providers";
export const SCANNED_ROOTS: readonly string[] = ["src", "bin", "scripts", "vscode-extension/src"];

const SOURCE_FILE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
const MODULE_SUFFIXES = [".ts", ".tsx", ".js", ".mjs", ".cjs", ".mts", ".cts", "/index.ts", "/index.tsx", "/index.js"];

export function isSourcePath(path: string): boolean {
  return SOURCE_FILE.test(path);
}

/** Whether `path` is the provider directory or lies inside it, compared by whole segment. */
function inProviderDirectory(path: string): boolean {
  return path === PROVIDER_DIRECTORY || path.startsWith(`${PROVIDER_DIRECTORY}/`);
}

export function isProviderPath(path: string): boolean {
  return isSourcePath(path) && inProviderDirectory(path);
}

export function isCorePath(path: string): boolean {
  return isSourcePath(path) && !inProviderDirectory(path) && SCANNED_ROOTS.some((root) => path.startsWith(`${root}/`));
}

/** A core file that could import a provider module: its text names the directory's segment. */
export function isCandidate(file: SourceText): boolean {
  return isCorePath(file.path) && file.text.includes("providers");
}

/** The specifiers of each of `files`, in their order, each file read in the syntax its extension names. */
export async function moduleSpecifiers(files: readonly SourceText[]): Promise<string[][]> {
  return (await parseSources(files)).map(importedModuleNames);
}

export function resolveSpecifier(importer: string, specifier: string, listed: ReadonlySet<string>): Resolution {
  let base: string;
  if (specifier.startsWith("@/")) base = posix.join("src", specifier.slice(2));
  else if (specifier.startsWith(".")) base = posix.join(posix.dirname(importer), specifier);
  else return { kind: "package" };
  const candidates = [base, ...MODULE_SUFFIXES.map((suffix) => `${base}${suffix}`)];
  if (base.endsWith(".js")) candidates.push(`${base.slice(0, -".js".length)}.ts`);
  const path = candidates.find((candidate) => listed.has(candidate));
  return path === undefined ? { kind: "unresolved", path: base } : { kind: "file", path };
}

/** Code-unit order, the order `Array.prototype.sort` gives strings, so the allowlist's own order matches. */
const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const byFileThenModule = (a: InwardImport, b: InwardImport): number =>
  compareText(a.file, b.file) || compareText(a.module, b.module);

/** Every distinct (core file, provider module) pair, sorted by file and then module. */
export async function inwardImports(
  files: readonly SourceText[],
  listed: ReadonlySet<string>,
): Promise<InwardImport[]> {
  const pairs = new Map<string, InwardImport>();
  const candidates = files.filter(isCandidate);
  const specifiers = await moduleSpecifiers(candidates);
  for (const [at, file] of candidates.entries()) {
    for (const specifier of specifiers[at] as string[]) {
      const resolution = resolveSpecifier(file.path, specifier, listed);
      if (resolution.kind === "package" || !inProviderDirectory(resolution.path)) continue;
      const providerModule = posix.relative(PROVIDER_DIRECTORY, resolution.path);
      pairs.set(`${file.path}\0${providerModule}`, { file: file.path, module: providerModule });
    }
  }
  return [...pairs.values()].sort(byFileThenModule);
}

/** Every core module provider files import, sorted by path, each with its importing provider files, sorted. */
export async function outwardImports(
  files: readonly SourceText[],
  listed: ReadonlySet<string>,
): Promise<ReadonlyMap<string, readonly string[]>> {
  const importers = new Map<string, Set<string>>();
  const providerFiles = files.filter((candidate) => isProviderPath(candidate.path));
  const specifiers = await moduleSpecifiers(providerFiles);
  for (const [at, file] of providerFiles.entries()) {
    for (const specifier of specifiers[at] as string[]) {
      const resolution = resolveSpecifier(file.path, specifier, listed);
      if (resolution.kind === "package") continue;
      if (resolution.kind === "unresolved") {
        throw new Error(`${file.path}: "${specifier}" resolves to no listed file`);
      }
      if (inProviderDirectory(resolution.path)) continue;
      const set = importers.get(resolution.path) ?? new Set<string>();
      set.add(file.path);
      importers.set(resolution.path, set);
    }
  }
  return new Map(
    [...importers.keys()].sort().map((module) => [module, [...(importers.get(module) ?? [])].sort()] as const),
  );
}

/** One provider unit importing one module of another unit, the module named relative to the provider directory. */
export interface CrossUnitImport {
  readonly unit: string;
  readonly module: string;
}

/** The stem of a file name: the name without its last extension. */
function stemOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot <= 0 ? name : name.slice(0, dot);
}

/**
 * The unit a provider file belongs to, `<family>/<name>`, read against the listed paths that name the family's other
 * units (the docblock above states the rule).
 *
 * @throws {Error} For a path outside the provider directory, or a file directly in it, which belongs to no family.
 */
export function providerUnit(path: string, listed: ReadonlySet<string>): string {
  if (!inProviderDirectory(path)) throw new Error(`${path} is not in ${PROVIDER_DIRECTORY}`);
  const segments = path.slice(PROVIDER_DIRECTORY.length + 1).split("/");
  if (segments.length < 2) throw new Error(`${path} is not under a family directory of ${PROVIDER_DIRECTORY}`);
  const [family, name] = segments as [string, string];
  if (segments.length > 2) return `${family}/${name}`;
  const stem = stemOf(name);
  const familyPrefix = `${PROVIDER_DIRECTORY}/${family}/`;
  let owner = stem;
  for (const candidate of listed) {
    if (!candidate.startsWith(familyPrefix)) continue;
    const rest = candidate.slice(familyPrefix.length).split("/");
    if (rest.length === 1 && !isSourcePath(candidate)) continue;
    const unitName = rest.length > 1 ? (rest[0] as string) : stemOf(rest[0] as string);
    if ((stem === unitName || stem.startsWith(`${unitName}-`)) && unitName.length < owner.length) owner = unitName;
  }
  return `${family}/${owner}`;
}

const byUnitThenModule = (a: CrossUnitImport, b: CrossUnitImport): number =>
  compareText(a.unit, b.unit) || compareText(a.module, b.module);

/** Every distinct (unit, module) pair where a provider file of the unit imports a provider module of another unit. */
export async function crossUnitImports(
  files: readonly SourceText[],
  listed: ReadonlySet<string>,
): Promise<CrossUnitImport[]> {
  const pairs = new Map<string, CrossUnitImport>();
  // providerUnit reads only the provider directory's paths, so it is handed those alone, and each path is read once.
  const providerListed = new Set([...listed].filter(inProviderDirectory));
  const units = new Map<string, string>();
  const unitOf = (path: string): string => {
    const known = units.get(path);
    if (known !== undefined) return known;
    const unit = providerUnit(path, providerListed);
    units.set(path, unit);
    return unit;
  };
  const providerFiles = files.filter((candidate) => isProviderPath(candidate.path));
  const specifiers = await moduleSpecifiers(providerFiles);
  for (const [at, file] of providerFiles.entries()) {
    const unit = unitOf(file.path);
    for (const specifier of specifiers[at] as string[]) {
      const resolution = resolveSpecifier(file.path, specifier, listed);
      if (resolution.kind === "package") continue;
      if (resolution.kind === "unresolved") {
        throw new Error(`${file.path}: "${specifier}" resolves to no listed file`);
      }
      if (!inProviderDirectory(resolution.path) || unitOf(resolution.path) === unit) continue;
      const providerModule = posix.relative(PROVIDER_DIRECTORY, resolution.path);
      pairs.set(`${unit}\0${providerModule}`, { unit, module: providerModule });
    }
  }
  return [...pairs.values()].sort(byUnitThenModule);
}

/** The found pairs the allowlist does not list, and the listed pairs nothing found matches, each sorted. */
export function compareToAllowlist(
  found: readonly InwardImport[],
  allowlist: readonly AllowlistEntry[],
): { added: InwardImport[]; stale: InwardImport[] } {
  const key = ({ file, module }: InwardImport): string => `${file}\0${module}`;
  const listed = allowlist.flatMap(({ file, modules }) => modules.map((module) => ({ file, module })));
  const foundKeys = new Set(found.map(key));
  const listedKeys = new Set(listed.map(key));
  return {
    added: found.filter((pair) => !listedKeys.has(key(pair))).sort(byFileThenModule),
    stale: listed.filter((pair) => !foundKeys.has(key(pair))).sort(byFileThenModule),
  };
}

/** Whether an import or export clause's named bindings are all `type` bindings, so the compiler erases it. */
function onlyTypeBindings(elements: readonly (ts.ImportSpecifier | ts.ExportSpecifier)[]): boolean {
  return elements.length > 0 && elements.every((element) => element.isTypeOnly);
}

/** A file's text read as TypeScript, whatever its extension, as the value-import closure reads every file. */
const asTypeScript = (path: string, text: string) => ({ path, text, kind: ts.ScriptKind.TS });

/**
 * The specifiers of `text`, read as TypeScript, that load a module at run time: static imports and re-exports that
 * are not type-only, side-effect imports, `import x = require()`, and `import()` and `require()` calls with a literal
 * argument.
 */
export async function valueSpecifiers(text: string): Promise<string[]> {
  const [source] = await parseSources([asTypeScript("module.ts", text)]);
  return valueSpecifiersOf(source as ts.SourceFile);
}

/** The specifiers of a tree that load a module at run time, as `valueSpecifiers` names them. */
function valueSpecifiersOf(source: ts.SourceFile): string[] {
  const specifiers: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.importClause;
      const bindings = clause?.namedBindings;
      const erased =
        clause !== undefined &&
        (clause.phaseModifier === ts.SyntaxKind.TypeKeyword ||
          (clause.name === undefined &&
            bindings !== undefined &&
            ts.isNamedImports(bindings) &&
            onlyTypeBindings(bindings.elements)));
      if (!erased) specifiers.push(node.moduleSpecifier.text);
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.exportClause;
      const erased =
        node.isTypeOnly || (clause !== undefined && ts.isNamedExports(clause) && onlyTypeBindings(clause.elements));
      if (!erased) specifiers.push(node.moduleSpecifier.text);
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      !node.isTypeOnly &&
      ts.isExternalModuleReference(node.moduleReference) &&
      ts.isStringLiteral(node.moduleReference.expression)
    ) {
      specifiers.push(node.moduleReference.expression.text);
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === "require")) &&
      node.arguments.length > 0 &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      specifiers.push(node.arguments[0].text);
    }
    node.forEachChild(visit);
  };
  visit(source);
  return specifiers;
}

/** The value specifiers of each file already read, by path, with the text they were read from. */
const valueSpecifierCache = new Map<string, { readonly text: string; readonly specifiers: readonly string[] }>();

/**
 * Every module the value-import closure of `start` reaches, `start` included, each with the import path that first
 * reached it (a breadth-first walk, so the path is a shortest one), from `start` to the module. The walk goes one
 * distance from `start` at a time, parsing that distance's files together, and keeps the specifiers of a file it read
 * before from the same text, so a second closure over the same tree parses only what the first did not reach.
 */
export function valueImportPaths(
  start: string,
  files: readonly SourceText[],
  listed: ReadonlySet<string>,
): Promise<ReadonlyMap<string, readonly string[]>> {
  const texts = new Map(files.map((file) => [file.path, file.text]));
  const paths = new Map<string, readonly string[]>([[start, [start]]]);
  return withSyntaxParser(async (parser) => {
    for (let level = [start]; level.length > 0; ) {
      const unread = level.flatMap((importer) => {
        const text = texts.get(importer);
        return isSourcePath(importer) && text !== undefined && valueSpecifierCache.get(importer)?.text !== text
          ? [asTypeScript(importer, text)]
          : [];
      });
      // Which files come next depends on what this distance imports, so each distance waits for the one before it.
      // oxlint-disable-next-line no-await-in-loop -- the next distance is read from this distance's trees
      const trees = await Promise.all(unread.map((file) => parser.parse(file.path, file.text, file.kind)));
      unread.forEach((file, at) => {
        valueSpecifierCache.set(file.path, {
          text: file.text,
          specifiers: valueSpecifiersOf(trees[at] as ts.SourceFile),
        });
      });
      const next: string[] = [];
      for (const importer of level) {
        if (!isSourcePath(importer)) continue;
        const text = texts.get(importer);
        if (text === undefined) throw new Error(`${importer} is reached but its text was not read`);
        for (const specifier of valueSpecifierCache.get(importer)?.specifiers ?? []) {
          const resolution = resolveSpecifier(importer, specifier, listed);
          if (resolution.kind === "package") continue;
          if (resolution.kind === "unresolved") {
            throw new Error(`${importer}: "${specifier}" resolves to no listed file`);
          }
          if (paths.has(resolution.path)) continue;
          paths.set(resolution.path, [...(paths.get(importer) ?? []), resolution.path]);
          next.push(resolution.path);
        }
      }
      level = next;
    }
    return paths;
  });
}

/** The import path to each provider module the value-import closure of `start` reaches, sorted by module. */
export async function providerReach(
  start: string,
  files: readonly SourceText[],
  listed: ReadonlySet<string>,
): Promise<(readonly string[])[]> {
  const paths = await valueImportPaths(start, files, listed);
  return [...paths.keys()]
    .filter(isProviderPath)
    .sort(compareText)
    .map((module) => paths.get(module) ?? []);
}
