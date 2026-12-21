/**
 * The browser's import graph and Studio's grant register (issue #2674): every module the browser loads reads an
 * engine's grants from the engine's entry in the page's engine catalog (src/lib/catalog/client-catalog.ts), so no
 * client module reaches the grant register (src/lib/grant-register/) or the grant reader
 * (src/lib/db/claim-grants.ts), but through the crossings `PENDING_GRANT_CROSSINGS` lists, each with the change that
 * removes it. The list is closed and only shrinks: a module of the graph that imports the grant reader and is not
 * listed fails, and so does a listed module the walk no longer reaches or that no longer imports it. The register's
 * only importer in the graph is the grant reader.
 *
 * And the app's own pages and components never reach the published library's catalog, composed when its bundle loads
 * (src/workspace/library-catalog.ts): Studio's pages read the server's catalog.
 *
 * And no client module composes a statement language declared as data (issue #2678): none reaches a language's agent
 * or MCP data, that is a composer of a declared language's facets or registries (src/lib/agent/languages/
 * declared-client.ts, declared-registry.ts, declared-server.ts, declared-mcp.ts), but through the crossings
 * `PENDING_LANGUAGE_CROSSINGS` lists, each with the change that removes it; the list is closed and only shrinks, as
 * the grant crossings' is. A declared language's words reach the browser composed by the server in its engine's
 * catalog entry. The SDK's composer of a language's request form is reached only through the SDK's root entry and
 * `./manifest`, which no client module imports, by the rule below. The statement language row module
 * (src/lib/db/statement-language-row.ts) is allowed: it compiles a confirmation part the catalog entry serves, and
 * holds no language's agent, MCP or request-form data.
 *
 * And no client module reaches the server's plan seam (src/lib/plan/server-plan.ts) or Studio's row drawing
 * (src/lib/plan/row-drawing.ts): the server builds a plan statement, declines one with its sentence and draws the plan,
 * and the browser draws the plan it is handed.
 *
 * And no client module imports a provider package, or an SDK entry outside the browser list
 * (tests/helpers/sdk-browser-entries.ts), and that list names exactly the SDK entries client modules import: an SDK
 * or provider specifier is a leaf, judged by its name, and what an SDK entry reaches is the SDK's own guard's in the
 * plugins repository.
 *
 * And every component the package's components entry (src/exports/components.ts) exports that reaches the page's
 * engine catalog (src/hooks/use-client-catalog.ts) is exported from src/workspace/library-components.tsx, the one
 * module that wraps a published catalog reader, and that module imports the library's catalog itself, to render the
 * readers inside it: the package exports no catalog value, so a host renders the component inside none, and a reader
 * under it with no catalog served throws. tests/components/ConnectionModal.published.test.tsx renders such a component
 * as a host does.
 *
 * The walk reads value imports the way the bundler does:
 * - its entries are every tracked `.ts` and `.tsx` module under src whose directive prologue holds `"use client"`,
 *   read by the TypeScript parser, so a `"use client"` after a statement is no directive and its module no entry;
 * - each module's imports are `Bun.Transpiler.scanImports`: a type-only import or a type-only clause is erased, while a
 *   re-export, a side-effect import, a dynamic `import()` and a `require()` are kept;
 * - an `@/` specifier resolves through tsconfig's `src/*`, a relative one against its module's directory, each as
 *   written, with `.ts`, with `.tsx`, or as a directory's `index.ts` or `index.tsx`, and one no tracked file answers is
 *   refused by name;
 * - a bare specifier is recorded with its importer and not followed: what a package imports is the package's
 *   affair;
 * - a module that is not TypeScript, a JSON module among them, is a leaf.
 *
 * A finding names the importer, the module it reaches and one shortest path from an entry to the importer.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import * as ts from "typescript/ast";
import { trackedFiles } from "../../helpers/repo-text-scope";
import { isSdkSpecifier, nonBrowserSdkSpecifiers, SDK_BROWSER_ENTRIES } from "../../helpers/sdk-browser-entries";
import { withSyntaxParser } from "../../../scripts/typescript-syntax.mjs";

const ROOT = path.resolve(import.meta.dir, "../../..");

/** The grant reader. */
const GRANT_READER = "src/lib/db/claim-grants.ts";
/** The grant register's directory. */
const GRANT_REGISTER = "src/lib/grant-register/";
/** The published library's catalog, composed when its bundle loads. */
const LIBRARY_CATALOG = "src/workspace/library-catalog.ts";
/** The page's engine catalog, which every browser reader of an engine's facts reads through `useEngineCatalog`. */
const ENGINE_CATALOG_HOOK = "src/hooks/use-client-catalog.ts";
/** The package's components entry, whose exports a host renders inside no engine catalog of its own. */
const COMPONENTS_ENTRY = "src/exports/components.ts";
/** The one module that wraps each published component that reads the engine catalog in the library's catalog. */
const LIBRARY_COMPONENTS = "src/workspace/library-components.tsx";
/** The npm scope prefix of the SDK and the provider packages, the plugins repository's packages. */
const PLUGINS_PREFIX = "@libredb/provider-";
/** Studio's one Monaco binding of a completion table an engine states as data. */
const DECLARED_COMPLETIONS = "src/lib/editor/declared-completions.ts";
/** The editor's pre-screen before it asks for a built plan: whether a text leads with SELECT or WITH. */
const SELECT_PREFIX_SCREEN = "src/lib/sql/select-prefix.ts";
/** The server's plan seam, which asks an engine's declared plan functions to build, decline and draw a plan. */
const SERVER_PLAN_SEAM = "src/lib/plan/server-plan.ts";
/** Studio's row drawing, what the server's plan seam draws for an engine whose package names no renderer. */
const ROW_DRAWING = "src/lib/plan/row-drawing.ts";
/** Studio's one entry into a provider package's function table, which calls package code on the server. */
const PACKAGE_FUNCTIONS = "src/lib/provider-host/package-functions.ts";

/** A client module that still imports the grant reader: why, which change removes it, and what alone imports it. */
interface PendingCrossing {
  readonly reason: string;
  readonly removedBy: string;
  /** Where the module is the published library's, the one module of the graph that imports it. */
  readonly onlyImporter?: string;
}

/**
 * The closed list of client modules that import the grant reader, each with the change that removes it: empty since the
 * legacy records, the last, were deleted.
 */
const PENDING_GRANT_CROSSINGS: Readonly<Record<string, PendingCrossing>> = {};

/** A language's agent, MCP or request-form data, and the composers of a declared language's facets from it. */
const LANGUAGE_DATA_MODULES: readonly string[] = [
  "src/lib/agent/languages/declared-client.ts",
  "src/lib/agent/languages/declared-registry.ts",
  "src/lib/agent/languages/declared-server.ts",
  "src/lib/agent/languages/declared-mcp.ts",
];

/**
 * The closed list of client modules that import a module of `LANGUAGE_DATA_MODULES`, each with the change removing it:
 * empty since the legacy records, the last, were deleted.
 */
const PENDING_LANGUAGE_CROSSINGS: Readonly<Record<string, PendingCrossing>> = {};

/** A source tree as the walk reads it: each repository-relative path, with forward slashes, and its text. */
type Tree = ReadonlyMap<string, string>;

/**
 * What a walk reached: each module with the module it was first reached from, null for an entry, every edge, and the
 * bare specifiers each module imports, which the walk does not follow.
 */
interface Walk {
  readonly parent: ReadonlyMap<string, string | null>;
  readonly edges: ReadonlyMap<string, ReadonlySet<string>>;
  readonly bare: ReadonlyMap<string, ReadonlySet<string>>;
}

const TYPESCRIPT = /\.tsx?$/;
const transpilers = { ts: new Bun.Transpiler({ loader: "ts" }), tsx: new Bun.Transpiler({ loader: "tsx" }) };

/** Whether the module `source` holds `"use client"` in its directive prologue. */
function isClientEntry(source: ts.SourceFile): boolean {
  for (const statement of source.statements) {
    if (!ts.isExpressionStatement(statement) || !ts.isStringLiteral(statement.expression)) return false;
    if (statement.expression.text === "use client") return true;
  }
  return false;
}

/** How many files one parse holds at once: a tree is dropped once its prologue is read, which bounds the memory. */
const PARSE_CHUNK = 200;

/**
 * Whether each module already read is a client entry, by its path and text, so the tests that each read the whole
 * tree parse a module once.
 */
const clientEntryCache = new Map<string, boolean>();

/** The entries of `tree`: its TypeScript modules under src that are client entries, sorted. */
async function clientEntries(tree: Tree): Promise<string[]> {
  const key = (file: string, text: string) => `${file}\0${text}`;
  const modules = [...tree].filter(([file]) => file.startsWith("src/") && TYPESCRIPT.test(file));
  const unread = modules.filter(([file, text]) => !clientEntryCache.has(key(file, text)));
  await withSyntaxParser(async (parser) => {
    for (let start = 0; start < unread.length; start += PARSE_CHUNK) {
      const chunk = unread.slice(start, start + PARSE_CHUNK);
      // oxlint-disable-next-line no-await-in-loop -- the chunks are parsed in turn to bound the memory
      const trees = await Promise.all(
        chunk.map(([file, text]) =>
          parser.parse(file, text, file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS),
        ),
      );
      chunk.forEach(([file, text], index) =>
        clientEntryCache.set(key(file, text), isClientEntry(trees[index] as ts.SourceFile)),
      );
    }
  });
  return modules
    .filter(([file, text]) => clientEntryCache.get(key(file, text)) === true)
    .map(([file]) => file)
    .sort();
}

/** The tracked module at `base`: as written, as a TypeScript module, or as a directory's index. */
function moduleAt(tree: Tree, base: string): string | undefined {
  return [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`].find((file) => tree.has(file));
}

/**
 * The module of `tree` that `specifier`, imported by `importer`, names, or null for a bare specifier the walk does not
 * follow.
 *
 * @throws {Error} Naming the importer and the specifier, for an `@/` or relative specifier no tracked file answers.
 */
function resolve(tree: Tree, importer: string, specifier: string): string | null {
  const unresolved = (why: string) => new Error(`${importer} imports ${JSON.stringify(specifier)}, ${why}`);
  if (specifier.startsWith("@/") || specifier.startsWith(".")) {
    const base = specifier.startsWith("@/")
      ? `src/${specifier.slice(2)}`
      : path.posix.normalize(path.posix.join(path.posix.dirname(importer), specifier));
    const found = moduleAt(tree, base);
    if (found === undefined) throw unresolved("which no tracked file answers");
    return found;
  }
  return null;
}

/** The value import specifiers of the TypeScript module `file`, as the bundler keeps them. */
function valueSpecifiers(file: string, text: string): string[] {
  const transpiler = file.endsWith(".tsx") ? transpilers.tsx : transpilers.ts;
  return transpiler.scanImports(text).map(({ path: specifier }) => specifier);
}

/** The walk of `tree`'s value imports from `entries`, breadth first, so each module's parent is on a shortest path. */
function walk(tree: Tree, entries: readonly string[]): Walk {
  const parent = new Map<string, string | null>(entries.map((entry) => [entry, null]));
  const edges = new Map<string, Set<string>>();
  const bare = new Map<string, Set<string>>();
  const queue = [...entries];
  for (let at = 0; at < queue.length; at++) {
    const file = queue[at] as string;
    if (!TYPESCRIPT.test(file)) continue;
    const targets = new Set<string>();
    const unfollowed = new Set<string>();
    for (const specifier of valueSpecifiers(file, tree.get(file) as string)) {
      const target = resolve(tree, file, specifier);
      if (target === null) {
        unfollowed.add(specifier);
        continue;
      }
      targets.add(target);
      if (!parent.has(target)) {
        parent.set(target, file);
        queue.push(target);
      }
    }
    edges.set(file, targets);
    bare.set(file, unfollowed);
  }
  return { parent, edges, bare };
}

/** One shortest path from an entry to `file`, which the walk reached. */
function pathTo(reached: Walk, file: string): string {
  const chain = [file];
  for (let at = reached.parent.get(file); at !== null && at !== undefined; at = reached.parent.get(at)) chain.push(at);
  return chain.reverse().join(" -> ");
}

/** The modules of the walk that import `target`, sorted. */
function importersOf(reached: Walk, target: (file: string) => boolean): string[] {
  return [...reached.edges]
    .filter(([importer, targets]) => [...targets].some(target) && !target(importer))
    .map(([importer]) => importer)
    .sort();
}

/**
 * Every crossing of the walk from `tree`'s client entries that `pending` does not allow, sorted: an unlisted importer
 * of the grant reader, an importer of the register other than the grant reader, a listed importer the walk does not
 * reach or that does not import the grant reader, and a listed library module imported by any module but its one.
 */
async function grantCrossings(tree: Tree, pending: Readonly<Record<string, PendingCrossing>>): Promise<string[]> {
  const reached = walk(tree, await clientEntries(tree));
  const findings: string[] = [];
  const readers = importersOf(reached, (file) => file === GRANT_READER);
  for (const importer of readers.filter((file) => !Object.hasOwn(pending, file))) {
    findings.push(`${importer} imports ${GRANT_READER}, reached by ${pathTo(reached, importer)}`);
  }
  for (const importer of importersOf(reached, (file) => file.startsWith(GRANT_REGISTER))) {
    if (importer !== GRANT_READER) {
      findings.push(`${importer} imports the grant register, reached by ${pathTo(reached, importer)}`);
    }
  }
  for (const [listed, crossing] of Object.entries(pending)) {
    if (!readers.includes(listed)) {
      findings.push(`${listed} is a pending crossing the walk does not find: delete its entry`);
      continue;
    }
    if (crossing.onlyImporter === undefined) continue;
    const importers = importersOf(reached, (file) => file === listed);
    if (importers.join() !== crossing.onlyImporter) {
      findings.push(`${listed} is imported by ${importers.join(", ")}, not by ${crossing.onlyImporter} alone`);
    }
  }
  return findings.sort();
}

/**
 * Every crossing of the walk from `entries` that `pending` does not allow, sorted: an unlisted importer of a module of
 * `targets`, a listed importer the walk does not reach or that imports none of them, and a listed module with an only
 * importer imported by any module but its one.
 */
function languageCrossings(
  tree: Tree,
  entries: readonly string[],
  targets: readonly string[],
  pending: Readonly<Record<string, PendingCrossing>>,
): string[] {
  const reached = walk(tree, entries);
  const findings: string[] = [];
  for (const target of targets) {
    for (const importer of importersOf(reached, (file) => file === target)) {
      if (Object.hasOwn(pending, importer)) continue;
      findings.push(`${importer} imports ${target}, reached by ${pathTo(reached, importer)}`);
    }
  }
  const crossing = importersOf(reached, (file) => targets.includes(file));
  for (const [listed, entry] of Object.entries(pending)) {
    if (!crossing.includes(listed)) {
      findings.push(`${listed} is a pending crossing the walk does not find: delete its entry`);
      continue;
    }
    if (entry.onlyImporter === undefined) continue;
    const importers = importersOf(reached, (file) => file === listed);
    if (importers.join() !== entry.onlyImporter) {
      findings.push(`${listed} is imported by ${importers.join(", ")}, not by ${entry.onlyImporter} alone`);
    }
  }
  return findings.sort();
}

/**
 * Every client module of `tree` that imports, by value, an SDK entry outside the browser list or a provider package,
 * each by its specifier with one shortest path to the importer, sorted.
 */
async function packageImportFindings(tree: Tree): Promise<string[]> {
  const reached = walk(tree, await clientEntries(tree));
  const findings: string[] = [];
  for (const [importer, specifiers] of reached.bare) {
    const via = `reached by ${pathTo(reached, importer)}`;
    for (const specifier of nonBrowserSdkSpecifiers(specifiers)) {
      findings.push(`${importer} imports ${specifier}, an SDK entry no browser module may import, ${via}`);
    }
    for (const specifier of specifiers) {
      if (specifier.startsWith(PLUGINS_PREFIX) && !isSdkSpecifier(specifier)) {
        findings.push(`${importer} imports ${specifier}, a provider package, ${via}`);
      }
    }
  }
  return findings.sort();
}

/** Every module under src/app and src/components that reaches the library's catalog, with its path, sorted. */
async function libraryCatalogReaches(tree: Tree): Promise<string[]> {
  const entries = (await clientEntries(tree)).filter(
    (file) => file.startsWith("src/app/") || file.startsWith("src/components/"),
  );
  const reached = walk(tree, entries);
  return reached.parent.has(LIBRARY_CATALOG) ? [`reached by ${pathTo(reached, LIBRARY_CATALOG)}`] : [];
}

/**
 * Every module the components entry exports from that reaches the page's engine catalog but is not
 * `LIBRARY_COMPONENTS`, or is and does not itself import the library's catalog, with its path, sorted.
 */
function unservedComponentReaders(tree: Tree): string[] {
  const findings: string[] = [];
  const exported = valueSpecifiers(COMPONENTS_ENTRY, tree.get(COMPONENTS_ENTRY) as string).map((specifier) =>
    resolve(tree, COMPONENTS_ENTRY, specifier),
  );
  for (const exportedModule of new Set(exported)) {
    if (exportedModule === null) continue;
    const reached = walk(tree, [exportedModule]);
    if (!reached.parent.has(ENGINE_CATALOG_HOOK)) continue;
    const path_ = pathTo(reached, ENGINE_CATALOG_HOOK);
    if (exportedModule !== LIBRARY_COMPONENTS) {
      findings.push(`${exportedModule} reads the engine catalog outside ${LIBRARY_COMPONENTS}, reached by ${path_}`);
      continue;
    }
    if (reached.edges.get(exportedModule)?.has(LIBRARY_CATALOG)) continue;
    findings.push(`${exportedModule} reads the engine catalog with none served, reached by ${path_}`);
  }
  return findings.sort();
}

/**
 * The tracked TypeScript and JSON modules under src and at the repository's root (its package.json, which the legacy
 * adapter reads its version from), with their text.
 */
function repositoryTree(): Tree {
  return new Map(
    trackedFiles(ROOT)
      .filter((file) => (file.startsWith("src/") || !file.includes("/")) && /\.(tsx?|json)$/.test(file))
      .map((file) => [file, readFileSync(path.join(ROOT, file), "utf8")]),
  );
}

describe("the browser's import graph", () => {
  // The walk parses every module under src, which takes seconds on a slow runner and can outrun bun's five-second test
  // timeout on CI, so it takes the timeout of the other whole-tree scans, as the language boundary's walk and the
  // scan of #2661 do.
  test("no client module reaches the grant register or the grant reader", async () => {
    const tree = repositoryTree();
    expect(await grantCrossings(tree, PENDING_GRANT_CROSSINGS)).toEqual([]);
    // Vacuity: the walk starts from many entries, records the SDK entries it does not follow, reads a tree that holds
    // the grant register, and finds each listed crossing.
    const entries = await clientEntries(tree);
    expect(entries.length).toBeGreaterThan(100);
    const reached = walk(tree, entries);
    expect([...reached.bare.values()].some((specifiers) => specifiers.has("@libredb/provider-sdk/sql"))).toBe(true);
    expect(tree.has(`${GRANT_REGISTER}index.ts`)).toBe(true);
    expect(importersOf(reached, (file) => file === GRANT_READER)).toEqual(Object.keys(PENDING_GRANT_CROSSINGS).sort());
  }, 60_000);

  test("src/app and src/components reach no module of the library's composition", async () => {
    const tree = repositoryTree();
    expect(await libraryCatalogReaches(tree)).toEqual([]);
    expect(tree.has(LIBRARY_CATALOG)).toBe(true);
  }, 60_000);

  test("no client module reaches a language's agent, MCP or request-form data", async () => {
    const tree = repositoryTree();
    const entries = await clientEntries(tree);
    expect(languageCrossings(tree, entries, LANGUAGE_DATA_MODULES, PENDING_LANGUAGE_CROSSINGS)).toEqual([]);
    // Vacuity: every target is a tracked module.
    for (const target of LANGUAGE_DATA_MODULES) expect([target, tree.has(target)]).toEqual([target, true]);
    // With the library's entries set apart, the app's pages reach none of the targets: they compose no declared
    // language. The statement language row module is allowed, and the app reaches it.
    const app = walk(
      tree,
      entries.filter((entry) => !entry.startsWith("src/workspace/")),
    );
    expect(LANGUAGE_DATA_MODULES.filter((target) => app.parent.has(target))).toEqual([]);
    expect(app.parent.has("src/lib/db/statement-language-row.ts")).toBe(true);
  }, 60_000);

  test("no client module imports a provider package, or an SDK entry outside the browser list", async () => {
    const tree = repositoryTree();
    expect(await packageImportFindings(tree)).toEqual([]);
    // The binding of a completion table stated as data is reached, reaches no module outside src/, and imports the
    // SDK's completion entry by its specifier.
    const reached = walk(tree, await clientEntries(tree));
    expect(reached.parent.has(DECLARED_COMPLETIONS)).toBe(true);
    expect([...(reached.edges.get(DECLARED_COMPLETIONS) ?? [])].filter((file) => !file.startsWith("src/"))).toEqual([]);
    expect(reached.bare.get(DECLARED_COMPLETIONS)?.has("@libredb/provider-sdk/completion")).toBe(true);
  }, 60_000);

  // The browser list is exact: an SDK entry a client module imports and the list does not name is unlisted, and an
  // entry the list names that no client module imports is stale, each by its specifier.
  test("the browser list names exactly the SDK entries client modules import", async () => {
    const tree = repositoryTree();
    const reached = walk(tree, await clientEntries(tree));
    const imported = new Set(
      [...reached.bare.values()].flatMap((specifiers) => [...specifiers].filter(isSdkSpecifier)),
    );
    expect({
      unlisted: [...imported].filter((specifier) => !SDK_BROWSER_ENTRIES.includes(specifier)).sort(),
      stale: SDK_BROWSER_ENTRIES.filter((specifier) => !imported.has(specifier)),
    }).toEqual({ unlisted: [], stale: [] });
  }, 60_000);

  // The server builds a plan statement, declines one with its sentence and draws the plan from the rows, so the browser
  // asks and draws what it is handed: no client module carries a format's builder or reader, nor Studio's row drawing.
  test("no client module reaches the server's plan seam or Studio's row drawing", async () => {
    const tree = repositoryTree();
    const reached = walk(tree, await clientEntries(tree));
    const isPlanReader = (file: string) => file === SERVER_PLAN_SEAM || file === ROW_DRAWING;
    expect(
      importersOf(reached, isPlanReader).map((importer) => `${importer}, reached by ${pathTo(reached, importer)}`),
    ).toEqual([]);
    // Vacuity: the seam and the row drawing are tracked, and the editor reaches its pre-screen.
    for (const file of [SERVER_PLAN_SEAM, ROW_DRAWING]) expect([file, tree.has(file)]).toEqual([file, true]);
    expect(reached.parent.has(SELECT_PREFIX_SCREEN)).toBe(true);
  }, 60_000);

  // A package's function runs on Studio's server only: a plan's statement function, its renderer and its summary are
  // called there, and the browser receives the statement's outcome and the drawn plan.
  test("no client module reaches Studio's entry into a package's function table", async () => {
    const tree = repositoryTree();
    const reached = walk(tree, await clientEntries(tree));
    expect(
      importersOf(reached, (file) => file === PACKAGE_FUNCTIONS).map(
        (importer) => `${importer}, reached by ${pathTo(reached, importer)}`,
      ),
    ).toEqual([]);
    // Vacuity: the entry is a tracked module.
    expect(tree.has(PACKAGE_FUNCTIONS)).toBe(true);
  }, 60_000);

  test("every component the components entry exports that reads the engine catalog serves the library's catalog", () => {
    const tree = repositoryTree();
    expect(unservedComponentReaders(tree)).toEqual([]);
    // Vacuity: the entry exports a component that reaches the engine catalog.
    const exported = valueSpecifiers(COMPONENTS_ENTRY, tree.get(COMPONENTS_ENTRY) as string).map((specifier) =>
      resolve(tree, COMPONENTS_ENTRY, specifier),
    );
    expect(exported.some((file) => file !== null && walk(tree, [file]).parent.has(ENGINE_CATALOG_HOOK))).toBe(true);
  }, 60_000);
});

describe("the walk reads value imports the way the build does", () => {
  /** A planted tree: the grant reader, the register's entry, and `modules` beside them. */
  const planted = (modules: Record<string, string>): Tree =>
    new Map(
      Object.entries({
        [GRANT_READER]: 'import { readGrantRegister } from "@/lib/grant-register";\nexport const grants = 1;',
        "src/lib/grant-register/index.ts": 'import "./register.schema.json";\nexport const readGrantRegister = 1;',
        "src/lib/grant-register/register.schema.json": "{}",
        ...modules,
      }),
    );
  const crossings = (modules: Record<string, string>, pending: Readonly<Record<string, PendingCrossing>> = {}) =>
    grantCrossings(planted(modules), pending);

  test("a client module that imports the grant reader or the register, by any value form, is a crossing by name", async () => {
    expect(
      await crossings({ "src/components/a.tsx": '"use client";\nimport { grants } from "@/lib/db/claim-grants";' }),
    ).toEqual([`src/components/a.tsx imports ${GRANT_READER}, reached by src/components/a.tsx`]);
    // Through a module the entry imports, named by its shortest path, and by a relative specifier.
    expect(
      await crossings({
        "src/components/a.tsx": '"use client";\nimport { b } from "../lib/b";',
        "src/lib/b.ts": 'export { grants as b } from "./db/claim-grants";',
      }),
    ).toEqual([`src/lib/b.ts imports ${GRANT_READER}, reached by src/components/a.tsx -> src/lib/b.ts`]);
    // The register by its path, and a dynamic import(), as next/dynamic writes one.
    expect(
      await crossings({ "src/components/a.tsx": '"use client";\nconst m = import("@/lib/grant-register");' }),
    ).toEqual(["src/components/a.tsx imports the grant register, reached by src/components/a.tsx"]);
    expect(await crossings({ "src/components/a.tsx": '"use client";\nrequire("@/lib/db/claim-grants");' })).toEqual([
      `src/components/a.tsx imports ${GRANT_READER}, reached by src/components/a.tsx`,
    ]);
  });

  test("a type-only import is erased, a directive after a statement makes no entry, and a server module is no entry", async () => {
    expect(
      await crossings({
        "src/components/a.tsx": '"use client";\nimport type { grants } from "@/lib/db/claim-grants";',
        "src/components/b.tsx": '"use client";\nimport { type grants } from "@/lib/db/claim-grants";',
        "src/components/c.tsx": 'const x = 1;\n"use client";\nimport { grants } from "@/lib/db/claim-grants";',
        "src/lib/d.ts": 'import { grants } from "@/lib/db/claim-grants";',
      }),
    ).toEqual([]);
    expect(await clientEntries(planted({ "src/components/c.tsx": 'const x = 1;\n"use client";' }))).toEqual([]);
    expect(await clientEntries(planted({ "src/components/e.tsx": '"use strict";\n"use client";' }))).toEqual([
      "src/components/e.tsx",
    ]);
  });

  test("a listed crossing passes, and one the walk does not find or that a second module imports fails as stale", async () => {
    const entry = { "src/components/a.tsx": '"use client";\nimport { grants } from "@/lib/db/claim-grants";' };
    const listed = { "src/components/a.tsx": { reason: "planted", removedBy: "planted" } };
    expect(await crossings(entry, listed)).toEqual([]);
    expect(await crossings({ "src/components/a.tsx": '"use client";' }, listed)).toEqual([
      "src/components/a.tsx is a pending crossing the walk does not find: delete its entry",
    ]);
    const library = {
      "src/components/a.tsx": '"use client";\nimport "./b";\nimport "./c";',
      "src/components/b.ts": 'import "./r";',
      "src/components/c.ts": 'import "./r";',
      "src/components/r.ts": 'import "@/lib/db/claim-grants";',
    };
    const only = {
      "src/components/r.ts": { reason: "planted", removedBy: "planted", onlyImporter: "src/components/b.ts" },
    };
    expect(await crossings(library, only)).toEqual([
      "src/components/r.ts is imported by src/components/b.ts, src/components/c.ts, not by src/components/b.ts alone",
    ]);
    expect(await crossings({ ...library, "src/components/c.ts": "export {};" }, only)).toEqual([]);
  });

  test("a client module that reaches a language's data by value is a crossing by name; a type import, the row module and a listed crossing are none", async () => {
    const DATA = "src/lib/db/engine-catalog/statement-language.generated.ts";
    const COMPOSER = "src/lib/agent/languages/declared-client.ts";
    const ROW = "src/lib/db/statement-language-row.ts";
    const base = {
      [DATA]: "export const BUNDLED_STATEMENT_LANGUAGE_DATA = {};",
      [COMPOSER]: "export const clientPacksOf = 1;",
      [ROW]: "export const statementLanguageRow = 1;",
    };
    const language = async (
      modules: Record<string, string>,
      pending: Readonly<Record<string, PendingCrossing>> = {},
    ) => {
      const tree = planted({ ...base, ...modules });
      return languageCrossings(tree, await clientEntries(tree), [DATA, COMPOSER], pending);
    };
    // A client module that imports the data or a composer by value, directly or through a module, is a finding.
    expect(
      await language({
        "src/components/a.tsx": '"use client";\nimport { b } from "../lib/b";',
        "src/lib/b.ts":
          'export { BUNDLED_STATEMENT_LANGUAGE_DATA as b } from "./db/engine-catalog/statement-language.generated";',
        "src/components/c.tsx":
          '"use client";\nimport { declaredAgentLanguages } from "@/lib/agent/languages/declared-client";',
      }),
    ).toEqual([
      `src/components/c.tsx imports ${COMPOSER}, reached by src/components/c.tsx`,
      `src/lib/b.ts imports ${DATA}, reached by src/components/a.tsx -> src/lib/b.ts`,
    ]);
    // A type-only import is erased, and the row module is no target.
    expect(
      await language({
        "src/components/a.tsx": '"use client";\nimport type { X } from "@/lib/agent/languages/declared-client";',
        "src/components/b.tsx":
          '"use client";\nimport { statementLanguageRow } from "@/lib/db/statement-language-row";',
      }),
    ).toEqual([]);
    // A listed crossing passes; a listed one the walk does not find is stale.
    const entry = { "src/components/a.tsx": '"use client";\nimport "@/lib/agent/languages/declared-client";' };
    const listed = { "src/components/a.tsx": { reason: "planted", removedBy: "planted" } };
    expect(await language(entry, listed)).toEqual([]);
    expect(await language({ "src/components/a.tsx": '"use client";' }, listed)).toEqual([
      "src/components/a.tsx is a pending crossing the walk does not find: delete its entry",
    ]);
    // A listed crossing with an only importer imported by a second module fails.
    const only = {
      "src/components/r.ts": { reason: "planted", removedBy: "planted", onlyImporter: "src/components/b.ts" },
    };
    expect(
      await language(
        {
          "src/components/a.tsx": '"use client";\nimport "./b";\nimport "./c";',
          "src/components/b.ts": 'import "./r";',
          "src/components/c.ts": 'import "./r";',
          "src/components/r.ts": 'import "@/lib/db/engine-catalog/statement-language.generated";',
        },
        only,
      ),
    ).toEqual([
      "src/components/r.ts is imported by src/components/b.ts, src/components/c.ts, not by src/components/b.ts alone",
    ]);
  });

  test("a planted client module importing an SDK entry outside the browser list is refused by its specifier", async () => {
    const tree = planted({
      "src/components/a.tsx": '"use client";\nimport { b } from "./b";',
      "src/components/b.ts": 'export { composeRequestForm as b } from "@libredb/provider-sdk/manifest";',
      "src/components/c.tsx": '"use client";\nimport { splitStatements } from "@libredb/provider-sdk/sql";',
      "src/components/d.tsx": '"use client";\nimport type { Manifest } from "@libredb/provider-sdk";',
      "src/components/e.tsx": '"use client";\nconst m = import("@libredb/provider-sdk");',
      "src/components/f.tsx": '"use client";\nimport { open } from "@libredb/provider-acme";',
    });
    expect(await packageImportFindings(tree)).toEqual([
      "src/components/b.ts imports @libredb/provider-sdk/manifest, an SDK entry no browser module may import, reached by src/components/a.tsx -> src/components/b.ts",
      "src/components/e.tsx imports @libredb/provider-sdk, an SDK entry no browser module may import, reached by src/components/e.tsx",
      "src/components/f.tsx imports @libredb/provider-acme, a provider package, reached by src/components/f.tsx",
    ]);
  });

  test("the grant reader's import of the register and the register's own imports are no crossing", async () => {
    // A listed importer of the grant reader reaches the register through it, and the register's entry imports its
    // schema: neither is a finding, and the walk reaches both.
    const tree = planted({ "src/components/a.tsx": '"use client";\nimport "@/lib/db/claim-grants";' });
    expect(await grantCrossings(tree, { "src/components/a.tsx": { reason: "planted", removedBy: "planted" } })).toEqual(
      [],
    );
    expect([...walk(tree, await clientEntries(tree)).parent.keys()].sort()).toEqual([
      "src/components/a.tsx",
      GRANT_READER,
      "src/lib/grant-register/index.ts",
      "src/lib/grant-register/register.schema.json",
    ]);
  });

  test("an unresolvable specifier is refused by name, and a bare package is not followed", async () => {
    await expect(crossings({ "src/components/a.tsx": '"use client";\nimport "@/lib/absent";' })).rejects.toThrow(
      'src/components/a.tsx imports "@/lib/absent", which no tracked file answers',
    );
    await expect(
      crossings({ "src/components/a.tsx": '"use client";\nimport "@/lib/grant-register/absent";' }),
    ).rejects.toThrow('src/components/a.tsx imports "@/lib/grant-register/absent", which no tracked file answers');
    expect(
      await crossings({
        "src/components/a.tsx": '"use client";\nimport React from "react";\nimport "lucide-react/icons";',
      }),
    ).toEqual([]);
  });

  test("a component that imports the library's catalog is found by its path", async () => {
    const tree = planted({
      "src/components/a.tsx": '"use client";\nimport { b } from "./b";',
      "src/components/b.ts": 'export { LIBRARY_CATALOG as b } from "@/workspace/library-catalog";',
      [LIBRARY_CATALOG]: "export const LIBRARY_CATALOG = 1;",
      "src/workspace/StudioWorkspace.tsx": '"use client";\nimport "./library-catalog";',
    });
    expect(await libraryCatalogReaches(tree)).toEqual([
      `reached by src/components/a.tsx -> src/components/b.ts -> ${LIBRARY_CATALOG}`,
    ]);
    // The library's own entry reaches it, which the rule leaves to the library.
    expect(
      await libraryCatalogReaches(new Map([...tree].filter(([file]) => !file.startsWith("src/components/")))),
    ).toEqual([]);
  });

  test("an exported component that reads the engine catalog outside the library's wrappers, or with none served, is found by its path", () => {
    const tree = planted({
      [COMPONENTS_ENTRY]: [
        'export { A } from "../components/a";',
        'export { S } from "./s";',
        'export { W } from "../workspace/library-components";',
        'export { P } from "../components/p";',
      ].join("\n"),
      "src/components/a.tsx": '"use client";\nimport { b } from "./b";',
      "src/components/b.ts": 'export { useEngineCatalog as b } from "@/hooks/use-client-catalog";',
      [ENGINE_CATALOG_HOOK]: "export const useEngineCatalog = 1;",
      "src/exports/s.tsx": 'import "../components/a";\nimport "@/workspace/library-catalog";',
      [LIBRARY_COMPONENTS]: 'import "../components/a";',
      [LIBRARY_CATALOG]: "export const LIBRARY_CATALOG = 1;",
      "src/components/p.tsx": "export const P = 1;",
    });
    const viaA = `src/components/a.tsx -> src/components/b.ts -> ${ENGINE_CATALOG_HOOK}`;
    expect(unservedComponentReaders(tree)).toEqual([
      `src/components/a.tsx reads the engine catalog outside ${LIBRARY_COMPONENTS}, reached by ${viaA}`,
      `src/exports/s.tsx reads the engine catalog outside ${LIBRARY_COMPONENTS}, reached by src/exports/s.tsx -> ${viaA}`,
      `${LIBRARY_COMPONENTS} reads the engine catalog with none served, reached by ${LIBRARY_COMPONENTS} -> ${viaA}`,
    ]);
    // Exported through the library's wrappers, which serve the library's catalog, the same component is no finding.
    expect(
      unservedComponentReaders(
        new Map([
          ...tree,
          [
            COMPONENTS_ENTRY,
            'export { W } from "../workspace/library-components";\nexport { P } from "../components/p";',
          ],
          [LIBRARY_COMPONENTS, 'import "../components/a";\nimport "./library-catalog";'],
        ]),
      ),
    ).toEqual([]);
  });
});
