/**
 * The confirmation gate reads a statement language some engine declares as data through the one engine-neutral check,
 * never through a module of that language: once an engine states its `statementLanguageData`, no module of the gate
 * imports the language's family module or the provider's own `destructive.ts` for it (PLAN M4's exit test).
 *
 * The gate's modules are the entries below; each is walked with tests/helpers/value-import-closure.ts, so a type-only
 * import is left out and a re-export is counted. The declared languages are read from the committed declarations and
 * from every provider package's manifest (tests/helpers/declared-language-census.ts), so a language a package states
 * is held the day the package lands. A language's modules are every file under `src/lib/languages/<name>/` and
 * `src/lib/db/graph/<name>/` (Cypher's family module), and the `destructive.ts` beside the engine's legacy provider or,
 * for a package's engine, every file under the package's directory. That package branch matches a closure member by
 * its path, so it sees a package module the gate reaches by a path; a gate module importing the package by its name is
 * refused by tests/unit/package-imports.test.ts ("core imports no provider package, by name or by path"), and the two
 * tests hold the package case together. The check runs on every declaration, committed or a package's, that states its
 * language as data, a census the test pins; the controls below plant other engines' languages to show it names a gate
 * module of each kind.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { DatabaseType } from "@/lib/types";
import { shippedStatementLanguages } from "../../helpers/declared-language-census";
import { legacyStatementLanguageTable } from "../../helpers/legacy-register";
import { ACME_LANGUAGE_DATA } from "../../helpers/package-catalog";
import { plantedRoot, removePlantedRoot } from "../../helpers/planted-package";
import { providerTriad } from "../../helpers/provider-layout";
import { valueImportClosure, valueImportsOf } from "../../helpers/value-import-closure";
import { shippedEngines } from "../../helpers/shipped-engines";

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
  "src/lib/provider-host/legacy-adapter/records.ts",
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

/** An engine that states its statement language as data, and the language's name. */
interface DeclaredLanguage {
  readonly engine: string;
  readonly name: string;
  readonly packageDirectory?: string;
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
 * Every engine under `root` that states its statement language data, in a committed declaration or in a provider
 * package's manifest (tests/helpers/declared-language-census.ts), with the language's name and, for a package's
 * engine, the package's directory.
 */
function declaredLanguages(root: string = ROOT): DeclaredLanguage[] {
  return shippedStatementLanguages(root).map(({ engine, source, directory, data }) =>
    source === "package" ? { engine, name: data.name, packageDirectory: directory } : { engine, name: data.name },
  );
}

/** The statement languages whose family directory under src/lib/languages/ `closure` reaches, in closure order. */
function familyLanguages(closure: readonly string[]): string[] {
  const names = closure.flatMap((member) => /^src\/lib\/languages\/([^/]+)\//.exec(member)?.[1] ?? []);
  return [...new Set(names)];
}

/** `file` repository-relative, with forward slashes on every platform. */
function repoRelative(file: string): string {
  return path.relative(ROOT, file).split(path.sep).join("/");
}

/**
 * The members of `closure` that are a module of a language in `declared`: a file under the language's family
 * directory, any file under the provider package's directory for a package's engine, or the `destructive.ts` of the
 * engine's legacy provider where its code is a directory.
 *
 * @throws {Error} Naming the engine, where a declared legacy engine's provider code is missing.
 */
function declaredLanguageModules(closure: readonly string[], declared: readonly DeclaredLanguage[]): string[] {
  return closure.filter((member) =>
    declared.some(({ engine, name, packageDirectory }) => {
      if (member.startsWith(`src/lib/languages/${name}/`) || member.startsWith(`src/lib/db/graph/${name}/`)) {
        return true;
      }
      if (packageDirectory !== undefined) return member.startsWith(`${packageDirectory}/`);
      const code = providerTriad(ROOT, engine as DatabaseType).code;
      if (!existsSync(code)) {
        throw new Error(
          `The engine ${engine} declares its statement language ${name} as data, but its provider code ${repoRelative(code)} is missing, so this check cannot tell whether the gate imports that code's destructive.ts.`,
        );
      }
      return statSync(code).isDirectory() && member === repoRelative(path.join(code, "destructive.ts"));
    }),
  );
}

/**
 * The first legacy engine, in id order, granted a statement language and whose provider code is a directory holding a
 * `destructive.ts` that `closure` reaches, with that language's name and the module.
 *
 * @throws {Error} Where no legacy engine's `destructive.ts` is in the closure, so the control has no subject left.
 */
function legacyProviderLanguage(closure: readonly string[]): { engine: string; name: string; destructive: string } {
  const granted = Object.entries(legacyStatementLanguageTable()).sort(([a], [b]) => a.localeCompare(b));
  for (const [engine, name] of granted) {
    if (typeof name !== "string") continue;
    const code = providerTriad(ROOT, engine as DatabaseType).code;
    if (!existsSync(code) || !statSync(code).isDirectory()) continue;
    const destructive = repoRelative(path.join(code, "destructive.ts"));
    if (closure.includes(destructive)) return { engine, name, destructive };
  }
  throw new Error(
    "No legacy engine's provider destructive.ts is in the confirmation gate's closure, so the control of a provider's own module has no subject: plant one",
  );
}

describe("the confirmation gate's imports", () => {
  test("the confirmation gate imports no module of a statement language some engine declares as data", () => {
    const declared = declaredLanguages();
    // Every language a shipped engine's declaration or manifest states as data, the committed declarations' exactly the
    // legacy engines' part of them; the walk below holds that the gate imports no module of any of them.
    expect(declared.length).toBeGreaterThan(0);
    const stating = shippedEngines().filter(({ declaration }) => declaration.statementLanguageData !== null);
    expect(
      declared
        .filter(({ packageDirectory }) => packageDirectory === undefined)
        .map(({ engine }) => engine)
        .sort(),
    ).toEqual(
      stating
        .filter(({ layout }) => layout === "legacy")
        .map(({ id }) => id)
        .sort(),
    );
    const closure = gateClosure();
    expect(declaredLanguageModules(closure, declared)).toEqual([]);

    // Vacuity: the walk reaches the language modules the gate imports today, so an empty answer is not an empty walk.
    expect(familyLanguages(closure).length).toBeGreaterThan(0);
    for (const entry of GATE_MODULES) expect(closure).toContain(entry);
  });

  test("the browser's confirmation gate modules load no statement language data", () => {
    const data = "src/lib/db/engine-catalog/statement-language.generated.ts";
    for (const entry of BROWSER_GATE_MODULES) {
      const closure = valueImportClosure(entry);
      expect([entry, closure.unresolved]).toEqual([entry, []]);
      expect([entry, closure.modules.includes(data)]).toEqual([entry, false]);
    }
    // Vacuity: each React reader's walk reaches the browser's catalog store, which it reads the entry from, and the
    // legacy records, which read the data, do reach it.
    for (const entry of BROWSER_GATE_READERS) {
      expect([entry, valueImportClosure(entry).modules.includes("src/lib/catalog/client-catalog.ts")]).toEqual([
        entry,
        true,
      ]);
    }
    expect(valueImportClosure("src/lib/provider-host/legacy-adapter/records.ts").modules).toContain(data);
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

  test("the check names a gate module of a crafted declared language", () => {
    const closure = gateClosure();
    // The first language family module the gate reaches, crafted as declared by the engine Studio grants it to.
    const [name] = familyLanguages(closure);
    const engine = Object.entries(legacyStatementLanguageTable()).find(([, language]) => language === name)?.[0];
    expect([name, engine]).toEqual([name, expect.any(String)]);
    expect(
      declaredLanguageModules(closure, [{ engine: engine as string, name }]).some((member) =>
        member.startsWith(`src/lib/languages/${name}/`),
      ),
    ).toBe(true);
    // The first legacy engine, in id order, whose provider's own destructive.ts the gate reaches, crafted as declaring
    // the language Studio grants it.
    const legacy = legacyProviderLanguage(closure);
    expect(declaredLanguageModules(closure, [{ engine: legacy.engine, name: legacy.name }])).toContain(
      legacy.destructive,
    );
    expect(declaredLanguageModules(closure, [{ engine: "neo4j", name: "cypher" }])).toContain(
      "src/lib/db/graph/cypher/destructive.ts",
    );
    // A language the gate reaches no module of is not named.
    expect(existsSync(path.join(ROOT, "src", "lib", "languages", "nolanguage"))).toBe(false);
    expect(declaredLanguageModules(closure, [{ engine: "postgres", name: "nolanguage" }])).toEqual([]);
  }, 30_000); // Walks of the module graph, as in the test above.

  test("a statement language a provider package's manifest states is read as a declared language", () => {
    const planted = plantedRoot({
      copy: [],
      workspaces: true,
      linkNodeModules: false,
      files: {
        "src/lib/db/engine-declarations/acme.json": JSON.stringify({ id: "acme", statementLanguageData: null }),
        "packages/provider-sdk/package.json": JSON.stringify({ name: "@libredb/provider-sdk" }),
        "packages/provider-alpha/package.json": JSON.stringify({ name: "@libredb/provider-alpha" }),
        "packages/provider-alpha/libredb-provider.json": JSON.stringify({
          engines: [
            { id: "alpha", statementLanguageData: { ...ACME_LANGUAGE_DATA, name: "alpharead" } },
            { id: "alphatwo", statementLanguageData: null },
          ],
        }),
      },
    });
    try {
      expect(declaredLanguages(planted)).toEqual([
        { engine: "alpha", name: "alpharead", packageDirectory: "packages/provider-alpha" },
      ]);
      // A package language's modules are the gate's closure members under its package's directory.
      expect(
        declaredLanguageModules(gateClosure(), [
          { engine: "alpha", name: "alpharead", packageDirectory: "src/lib/api" },
        ]),
      ).toContain("src/lib/api/run-confirmation.ts");

      rmSync(path.join(planted, "packages/provider-alpha/libredb-provider.json"));
      expect(() => declaredLanguages(planted)).toThrow(
        "The provider package packages/provider-alpha has no libredb-provider.json",
      );
      writeFileSync(
        path.join(planted, "packages/provider-alpha/libredb-provider.json"),
        JSON.stringify({ engines: {} }),
      );
      expect(() => declaredLanguages(planted)).toThrow(
        "packages/provider-alpha/libredb-provider.json has no engines array",
      );
      writeFileSync(
        path.join(planted, "packages/provider-alpha/libredb-provider.json"),
        JSON.stringify({ engines: [{ id: "alpha" }] }),
      );
      expect(() => declaredLanguages(planted)).toThrow(
        "packages/provider-alpha/libredb-provider.json states no statementLanguageData for the engine alpha",
      );
    } finally {
      removePlantedRoot(planted);
    }
  });
});
