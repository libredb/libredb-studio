/**
 * The confirmation gate reads a statement language some engine declares as data through the one engine-neutral check,
 * never through a module of that language: once an engine states its `statementLanguageData`, no module of the gate
 * imports the language's family module or the provider's own `destructive.ts` for it (PLAN M4's exit test).
 *
 * The gate's modules are the entries below; each is walked with tests/helpers/value-import-closure.ts, so a type-only
 * import is left out and a re-export is counted. The declared languages are read from every provider package's manifest
 * (tests/helpers/declared-language-census.ts), so a language a package states is held the day the package lands. A
 * language's modules are every file under `src/lib/languages/<name>/` and every file under the package's directory.
 * That package branch matches a closure member by its path, so it sees a package module the gate reaches by a path; a
 * gate module importing the package by its name is refused by tests/unit/package-imports.test.ts ("core imports no
 * provider package, by name or by path"), and the two tests hold the package case together. The check runs on every
 * package declaration that states its language as data.
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { shippedStatementLanguages } from "../../helpers/declared-language-census";
import { nonBrowserSdkSpecifiers } from "../../helpers/sdk-browser-entries";
import { nonEmptySubjects } from "../../helpers/served-subjects";
import { valueImportClosure, valueImportsOf } from "../../helpers/value-import-closure";

const ROOT = path.join(import.meta.dir, "..", "..", "..");

/**
 * The modules that classify a statement for the confirmation gate, on the server and in the browser, and the modules
 * that compose or read an engine's statement language row: the two composers of the server's engine records and the
 * editor query's text bound.
 */
const GATE_MODULES = [
  "src/lib/api/run-confirmation.ts",
  "src/lib/editor/statement-analysis.ts",
  "src/lib/sql/dangerous-query.ts",
  "src/lib/db/destructive-commands.ts",
  "src/lib/db/statement-language-row.ts",
  "src/lib/db/server-catalog-compose.ts",
  "src/lib/api/editor-query.ts",
] as const;

/** The React readers of the browser's confirmation gate, each of which reads the engine's catalog entry. */
const BROWSER_GATE_READERS = [
  "src/components/QuerySafetyDialog.tsx",
  "src/hooks/use-query-execution.ts",
  "src/workspace/hooks/use-query-adapter.ts",
] as const;

/** The modules of the browser's confirmation gate: its readers by entry, the row module, and the React readers. */
const BROWSER_GATE_MODULES = [
  "src/lib/db/destructive-commands.ts",
  "src/lib/sql/dangerous-query.ts",
  "src/lib/editor/statement-analysis.ts",
  "src/lib/db/statement-language-row.ts",
  ...BROWSER_GATE_READERS,
] as const;

/**
 * A declared language's agent or MCP data, Studio's composers of its facets and registries from it. The SDK's composer
 * of a language's request form is reached only through the SDK's root entry and `./manifest`, which are no browser
 * entry (tests/helpers/sdk-browser-entries.ts), so a browser gate module's import of either is refused by its specifier.
 */
const LANGUAGE_DATA_MODULES: readonly string[] = [
  "src/lib/agent/languages/declared-client.ts",
  "src/lib/agent/languages/declared-registry.ts",
  "src/lib/agent/languages/declared-server.ts",
  "src/lib/agent/languages/declared-mcp.ts",
];

/** An engine that states its statement language as data, the language's name and the engine's package directory. */
interface DeclaredLanguage {
  readonly engine: string;
  readonly name: string;
  readonly packageDirectory: string;
}

/**
 * What the browser gate module `entry` reaches of a declared language's data, by its value import closure: each module
 * of `LANGUAGE_DATA_MODULES` it reaches, then each SDK specifier it imports that is no browser entry, the SDK's root
 * entry and `./manifest` among them. The closure records an SDK specifier and does not follow it, so the SDK's entry is
 * judged by its name; what the entry reaches is the SDK's own guard's.
 */
function languageDataReach(entry: string): string[] {
  const closure = valueImportClosure(entry);
  expect([entry, closure.unresolved]).toEqual([entry, []]);
  return [
    ...closure.modules.filter((member) => LANGUAGE_DATA_MODULES.includes(member)),
    ...nonBrowserSdkSpecifiers(closure.packages),
  ];
}

/** Every module the gate's entries reach by value, repository-relative and sorted. */
function gateClosure(): string[] {
  const modules = new Set<string>();
  for (const entry of GATE_MODULES) {
    const closure = valueImportClosure(entry);
    expect([entry, closure.unresolved]).toEqual([entry, []]);
    for (const reached of closure.modules) modules.add(reached);
  }
  return [...modules].sort();
}

/**
 * Every engine under `root` that states its statement language data in its provider package's manifest
 * (tests/helpers/declared-language-census.ts), with the language's name and the package's directory.
 */
function declaredLanguages(root: string = ROOT): DeclaredLanguage[] {
  return shippedStatementLanguages(root).map(({ engine, directory, data }) => ({
    engine,
    name: data.name,
    packageDirectory: directory,
  }));
}

/**
 * The members of `closure` that are a module of a language in `declared`: a file under the language's family
 * directory, or any file under the provider package's directory.
 */
function declaredLanguageModules(closure: readonly string[], declared: readonly DeclaredLanguage[]): string[] {
  return closure.filter((member) =>
    declared.some(
      ({ name, packageDirectory }) =>
        member.startsWith(`src/lib/languages/${name}/`) || member.startsWith(`${packageDirectory}/`),
    ),
  );
}

describe("the confirmation gate's imports", () => {
  test("the confirmation gate imports no module of a statement language some engine declares as data", () => {
    // Every language a shipped package's manifest states as data; the walk below holds that the gate imports no module
    // of any of them.
    const declared = nonEmptySubjects("the shipped packages' declared statement languages", declaredLanguages());
    const closure = gateClosure();
    expect(declaredLanguageModules(closure, declared)).toEqual([]);

    // The gate reaches no language family module since MongoDB's move took the last (backlog PP380 plants one).
    for (const entry of GATE_MODULES) expect(closure).toContain(entry);
  });

  test("the browser's confirmation gate modules load no statement language data", () => {
    for (const entry of BROWSER_GATE_MODULES) expect([entry, languageDataReach(entry)]).toEqual([entry, []]);
    // Vacuity: each React reader's walk reaches the browser's catalog store, which it reads the entry from.
    for (const entry of BROWSER_GATE_READERS) {
      expect([entry, valueImportClosure(entry).modules.includes("src/lib/catalog/client-catalog.ts")]).toEqual([
        entry,
        true,
      ]);
    }
  }, 30_000); // Eleven walks of the browser's module graph, each a few hundred modules read and scanned.

  test("the console-route reader is the one confirmation gate module that reads a console stated as data", () => {
    const modules = new Set(gateClosure());
    for (const entry of BROWSER_GATE_MODULES) {
      const closure = valueImportClosure(entry);
      expect([entry, closure.unresolved]).toEqual([entry, []]);
      for (const reached of closure.modules) modules.add(reached);
    }
    const closure = [...modules].sort();
    // A console an engine states as data is registered by the editor's console language from
    // src/lib/db/editor-language/; no gate module reaches either.
    expect(
      closure.filter(
        (member) => member.startsWith("src/lib/db/editor-language/") || member === "src/lib/editor/console-language.ts",
      ),
    ).toEqual([]);
    // The gate reads a console stated as data only through the console-route reader, which builds its table with the
    // editor's own builder from the engine's own admitted data, handed by the row's composers; a module added here is
    // a second reader of stated route classes, which reach confirmation only under a language's grant and the digest
    // that covers its console (src/lib/db/language-digest.ts).
    const table = "src/lib/db/declared-console-table.ts";
    expect(closure).toContain(table);
    expect(closure.filter((member) => /\.tsx?$/.test(member) && valueImportsOf(member).includes(table))).toEqual([
      "src/lib/db/console-route-reader.ts",
    ]);
    // No gate module parses or classifies a console text over a route table its own code holds: the last two, a legacy
    // provider's guard and request reader, left with its provider, and the shared console guard, which only they
    // reached, left the gate's closure with them. A module added here is read for where its table comes from: a route
    // class stated as data reaches confirmation only through the console-route reader above.
    const consoleReaders = closure.filter(
      (member) =>
        /\.tsx?$/.test(member) &&
        valueImportsOf(member).some(
          (imported) => imported === "src/lib/db/console/guard.ts" || imported === "src/lib/db/console/parser.ts",
        ),
    );
    expect(consoleReaders).toEqual([]);
    // Vacuity: the editor, which is no gate module, reaches the reader of a console stated as data.
    expect(valueImportClosure("src/components/QueryEditor.tsx").modules).toContain(
      "src/lib/db/editor-language/declared-console.ts",
    );
  }, 30_000); // Twelve walks of the module graph, each a few hundred modules read and scanned.

  test("a planted browser gate module importing @libredb/provider-sdk/manifest or a language data module is refused", () => {
    const directory = mkdtempSync(path.join(tmpdir(), "confirmation-gate-"));
    try {
      const planted = path.join(directory, "planted-gate.ts");
      writeFileSync(
        planted,
        'import { composeRequestForm } from "@libredb/provider-sdk/manifest";\nexport const x = composeRequestForm;\n',
      );
      expect(languageDataReach(planted)).toEqual(["@libredb/provider-sdk/manifest"]);
      writeFileSync(
        planted,
        'import { SQL } from "@libredb/provider-sdk/sql";\nimport type { M } from "@libredb/provider-sdk";\nexport const x = SQL;\n',
      );
      expect(languageDataReach(planted)).toEqual([]);
      writeFileSync(planted, 'export const x = () => import("@libredb/provider-sdk");\n');
      expect(languageDataReach(planted)).toEqual(["@libredb/provider-sdk"]);
      // A module of a declared language's data, reached by path rather than through an SDK entry.
      writeFileSync(
        planted,
        'import { declaredAgentLanguages } from "@/lib/agent/languages/declared-client";\nexport const x = declaredAgentLanguages;\n',
      );
      expect(languageDataReach(planted)).toEqual(["src/lib/agent/languages/declared-client.ts"]);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  // The check naming a gate module of a crafted declared language left: the gate reaches no family module since
  // MongoDB's move (backlog PP380).
});
