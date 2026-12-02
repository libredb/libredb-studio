import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { LEGACY_ENGINES } from "@/lib/provider-host/legacy-adapter/records";
import { valueImportClosure, valueImportsOf } from "../../../helpers/value-import-closure";

// Core owns the egress decision (FND-2, the provider plugins design section 0.1): one module reads
// DB_HTTP_BLOCK_PRIVATE_HOSTS, the legacy adapter's open hands its decision to every provider that takes a context, and
// the guard takes it as an argument, so no provider reads the setting or imports the module that does. Parsed, not
// grepped, as the sign-in mode's scan (`tests/unit/lib/config/auth-provider-single-reader.test.ts`) is: comments and
// sentences that name the variable are not reads. Imports are walked with the repository's own walker, so a type-only
// import is erased and a dynamic import() counts.
const VARIABLE = "DB_HTTP_BLOCK_PRIVATE_HOSTS";
const READER = "src/lib/db/egress-decision.ts";
const PROVIDERS = "src/lib/db/providers/";
const FACTORY = "src/lib/db/factory.ts";
// The legacy adapter's open hands each legacy provider build core's egress decision and trust material, loading each
// build through the generated legacy provider index, which imports every legacy provider entry module on demand; the
// provider factory takes the egress decision before it caches, dials or builds anything.
const LEGACY_OPEN = "src/lib/provider-host/legacy-adapter/open.ts";
const LEGACY_PROVIDERS_INDEX = "src/lib/db/engine-catalog/legacy-providers.generated.ts";
const BOOT_PREFLIGHT = "src/lib/config/egress-preflight.ts";
// The one ordered open check is core and runs before every session of every engine opens:
// `src/lib/db/open-check.ts` takes the egress decision among its checks, so an invalid setting is refused before
// anything is opened, and `src/lib/provider-host/open-context.ts` hands the decision to the package's `open` in its open
// context, with the socket egress service built from it (docs/providers/CONTRACT.md, clause C-109).
const OPEN_CHECK = "src/lib/db/open-check.ts";
const PACKAGE_OPEN_CONTEXT = "src/lib/provider-host/open-context.ts";
// Core's binding of the SDK's gRPC channel for the legacy gRPC engines reads the decision at each open and gives the
// channel core's socket rule as its lookup source, so no engine threads the decision. It exports no reader, and it is
// the one route by which a provider module reaches the reader; both leave with the last legacy gRPC engine.
const GRPC_BINDING = "src/lib/db/grpc/channel.ts";
const PACKAGES = "packages/";

function readsTheSetting(source: string, fileName = "probe.ts", variable = VARIABLE): boolean {
  // The script kind follows the extension: parsed as TSX, a generic arrow or an angle-bracket assertion in a .ts file
  // opens a JSX element, and a read after it would never be visited.
  const kind = fileName.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, false, kind);
  let found = false;
  const visit = (node: ts.Node): void => {
    if (found) return;
    if (ts.isPropertyAccessExpression(node) && node.name.text === variable) found = true;
    else if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) && node.text === variable)
      found = true;
    else if (ts.isBindingElement(node) && (node.propertyName ?? node.name).getText(file) === variable) found = true;
    else ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

function trackedSources(...roots: string[]): string[] {
  const listed = execFileSync("git", ["ls-files", ...roots], { cwd: process.cwd(), encoding: "utf8" });
  return listed.split("\n").filter((name) => /\.(ts|tsx|mts|cts)$/.test(name));
}

/**
 * The provider modules the reach tests below scan: every tracked module under `src/lib/db/providers/`. The population
 * tests hold that it is not empty and that every provider module the legacy provider index loads a build from lies
 * inside it, so a provider module that leaves the directory fails here instead of leaving the scan.
 */
function providerModules(): string[] {
  return trackedSources(PROVIDERS).filter((name) => /\.tsx?$/.test(name));
}

/** The specifiers of the legacy provider index's dynamic `import()` calls, one for each module it loads a build from. */
function legacyIndexDynamicImports(): string[] {
  return new Bun.Transpiler({ loader: "ts" })
    .scanImports(readFileSync(join(process.cwd(), LEGACY_PROVIDERS_INDEX), "utf8"))
    .filter((entry) => entry.kind === "dynamic-import")
    .map((entry) => entry.path);
}

/** The tracked TypeScript modules under `packages/` that value-import `module`. */
function packageImportersOf(module: string): string[] {
  return trackedSources(PACKAGES).filter((name) => valueImportsOf(name).includes(module));
}

function importersOfTheReader(): string[] {
  return trackedSources("src")
    .filter((name) => /\.tsx?$/.test(name) && valueImportsOf(name).includes(READER))
    .sort();
}

describe("a setting core owns has one reader, and no provider imports it (FND-2 slice 2b)", () => {
  test("the read detector finds a property, an element, a destructuring and the name as a string literal, and ignores comments and sentences", () => {
    expect(readsTheSetting("const a = process.env.DB_HTTP_BLOCK_PRIVATE_HOSTS;")).toBe(true);
    expect(readsTheSetting('const a = process.env["DB_HTTP_BLOCK_PRIVATE_HOSTS"];')).toBe(true);
    expect(readsTheSetting("const a = process.env['DB_HTTP_BLOCK_PRIVATE_HOSTS'];")).toBe(true);
    expect(readsTheSetting("const a = process.env[`DB_HTTP_BLOCK_PRIVATE_HOSTS`];")).toBe(true);
    expect(readsTheSetting("const { DB_HTTP_BLOCK_PRIVATE_HOSTS } = process.env;")).toBe(true);
    expect(readsTheSetting("const { DB_HTTP_BLOCK_PRIVATE_HOSTS: flag = 'false' } = process.env;")).toBe(true);
    expect(readsTheSetting('const KEY = "DB_HTTP_BLOCK_PRIVATE_HOSTS";')).toBe(true);
    expect(readsTheSetting('const flag = readSetting("DB_HTTP_BLOCK_PRIVATE_HOSTS");')).toBe(true);
    expect(readsTheSetting("// process.env.DB_HTTP_BLOCK_PRIVATE_HOSTS\n/* env.DB_HTTP_BLOCK_PRIVATE_HOSTS */")).toBe(
      false,
    );
    expect(readsTheSetting('const BLOCKED = "Invalid host: blocked by DB_HTTP_BLOCK_PRIVATE_HOSTS";')).toBe(false);
  });

  test("the read detector parses a .ts file as TypeScript, so a generic arrow or an angle-bracket assertion before the read hides nothing", () => {
    // Parsed as TSX, `<T,>(` and `<string>` open a JSX element and the rest of the file becomes JSX text.
    expect(
      readsTheSetting(
        "export const first = <T,>(items: T[]): T | undefined => items[0];\nexport const a = process.env.DB_HTTP_BLOCK_PRIVATE_HOSTS;",
        "probe.ts",
      ),
    ).toBe(true);
    expect(readsTheSetting("const flag = <string>process.env.DB_HTTP_BLOCK_PRIVATE_HOSTS;", "probe.ts")).toBe(true);
  });

  test("the read detector parses a .tsx file as TSX, so JSX text that looks like a comment opener hides no read", () => {
    // Parsed as TS, the `/*` in the JSX text opens a block comment that swallows the read below it.
    expect(
      readsTheSetting(
        "export const Hint = () => <p>matches src/*.ts</p>;\nexport const a = process.env.DB_HTTP_BLOCK_PRIVATE_HOSTS;",
        "probe.tsx",
      ),
    ).toBe(true);
  });

  test("no source file under src/ or vscode-extension/src/ other than src/lib/db/egress-decision.ts reads DB_HTTP_BLOCK_PRIVATE_HOSTS", () => {
    // Each read shape spells the name, so only a file whose text names the variable is parsed.
    const offenders = trackedSources("src", "vscode-extension/src").filter((name) => {
      if (name === READER) return false;
      const source = readFileSync(join(process.cwd(), name), "utf8");
      return source.includes(VARIABLE) && readsTheSetting(source, name);
    });
    expect(offenders).toEqual([]);
  });

  test("src/lib/db/egress-decision.ts reads it", () => {
    expect(readsTheSetting(readFileSync(join(process.cwd(), READER), "utf8"), READER)).toBe(true);
  });

  test("the provider population the reach tests scan is not empty and holds every provider module the legacy provider index loads a build from", () => {
    const population = providerModules();
    expect(population).not.toEqual([]);
    const dynamic = legacyIndexDynamicImports();
    expect(dynamic).not.toEqual([]);
    expect(dynamic.filter((specifier) => !specifier.startsWith("@/lib/db/providers/"))).toEqual([]);
    const built = valueImportsOf(LEGACY_PROVIDERS_INDEX).filter((name) => name.startsWith(PROVIDERS));
    expect(built).not.toEqual([]);
    expect(built.filter((name) => !population.includes(name))).toEqual([]);
  });

  test("no module under src/lib/db/providers/ imports src/lib/db/egress-decision.ts", () => {
    expect(importersOfTheReader().filter((name) => name.startsWith(PROVIDERS))).toEqual([]);
  });

  test("no module under packages/ imports src/lib/db/egress-decision.ts", () => {
    expect(trackedSources(PACKAGES)).not.toEqual([]);
    expect(packageImportersOf(READER)).toEqual([]);
  });

  test("the modules that import src/lib/db/egress-decision.ts are the boot preflight, the provider factory, the open check, the legacy adapter's open, the package open context and core's gRPC binding", () => {
    expect(importersOfTheReader()).toEqual(
      [BOOT_PREFLIGHT, FACTORY, OPEN_CHECK, LEGACY_OPEN, PACKAGE_OPEN_CONTEXT, GRPC_BINDING].sort(),
    );
  });

  test("no module under src/lib/db/providers/ reaches src/lib/db/egress-decision.ts through its imports, but through core's gRPC binding", () => {
    // For each provider module whose closure holds the reader, the modules of that closure that import the reader:
    // only the binding may, which hands a channel the rule and no provider the decision.
    const reaching = providerModules().flatMap((name) => {
      const { modules } = valueImportClosure(name);
      if (!modules.includes(READER)) return [];
      const importers = modules.filter((module) => /\.tsx?$/.test(module) && valueImportsOf(module).includes(READER));
      return importers.filter((module) => module !== GRPC_BINDING).map((module) => `${name} through ${module}`);
    });
    expect(reaching).toEqual([]);
  });

  test("core's gRPC binding exports no reader of the decision, so the route through it hands no provider the decision", () => {
    const binding = ts.createSourceFile(
      GRPC_BINDING,
      readFileSync(join(process.cwd(), GRPC_BINDING), "utf8"),
      ts.ScriptTarget.Latest,
      true,
    );
    const exportedNames = binding.statements.flatMap((statement) => {
      if (ts.isExportDeclaration(statement) && statement.exportClause && ts.isNamedExports(statement.exportClause)) {
        return statement.exportClause.elements.map((element) => element.name.text);
      }
      const modifiers = ts.canHaveModifiers(statement) ? (ts.getModifiers(statement) ?? []) : [];
      if (!modifiers.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)) return [];
      return (ts.isFunctionDeclaration(statement) || ts.isTypeAliasDeclaration(statement)) && statement.name
        ? [statement.name.text]
        : ["an exported statement this test does not read"];
    });
    expect(exportedNames.filter((name) => /egress|decision/i.test(name))).toEqual([]);
    expect(exportedNames).toContain("openGrpcChannel");
  });

  test("no module under src/lib/db/providers/ reaches the provider factory or the boot preflight through its imports", () => {
    const reaching = providerModules().filter((name) => {
      const { modules } = valueImportClosure(name);
      return modules.includes(FACTORY) || modules.includes(BOOT_PREFLIGHT);
    });
    expect(reaching).toEqual([]);
  });
});

// The operator's CA bundle is core's to read too (FND-2 slice 4, the provider plugins design section 0.1):
// `src/lib/db/trust-material.ts` reads the file NODE_EXTRA_CA_CERTS names once per process, and the legacy adapter's
// open hands its certificates to the providers whose TLS library does not read Node's store, so no provider reads the
// variable or reaches a module that does. Sign-in's token trust (`src/lib/openshift-auth/http.ts`) reads it on every
// token call by design; it is core code, not a provider, and no provider reaches it either.
const CA_VARIABLE = "NODE_EXTRA_CA_CERTS";
const TRUST_READER = "src/lib/db/trust-material.ts";
const TOKEN_TRUST_READER = "src/lib/openshift-auth/http.ts";
const CA_PREFLIGHT = "src/lib/config/ca-bundle-preflight.ts";
// The package open context hands the material to a package's `open` when the engine's declaration reads it
// (docs/providers/CONTRACT.md, clause C-109), as the legacy adapter's open hands it to a bundled engine, so it imports
// the reader.

describe("the operator's CA bundle is read by core alone, and no provider reaches a module that reads it (FND-2 slice 4)", () => {
  test("the read detector finds NODE_EXTRA_CA_CERTS in a property, an element, a destructuring and the name as a string literal, and ignores a sentence that names it", () => {
    expect(readsTheSetting("const a = process.env.NODE_EXTRA_CA_CERTS;", "probe.ts", CA_VARIABLE)).toBe(true);
    expect(readsTheSetting('const a = process.env["NODE_EXTRA_CA_CERTS"];', "probe.ts", CA_VARIABLE)).toBe(true);
    expect(readsTheSetting("const a = process.env['NODE_EXTRA_CA_CERTS'];", "probe.ts", CA_VARIABLE)).toBe(true);
    expect(readsTheSetting("const a = process.env[`NODE_EXTRA_CA_CERTS`];", "probe.ts", CA_VARIABLE)).toBe(true);
    expect(readsTheSetting("const { NODE_EXTRA_CA_CERTS } = process.env;", "probe.ts", CA_VARIABLE)).toBe(true);
    expect(readsTheSetting("const { NODE_EXTRA_CA_CERTS: bundle = '' } = process.env;", "probe.ts", CA_VARIABLE)).toBe(
      true,
    );
    expect(readsTheSetting('const KEY = "NODE_EXTRA_CA_CERTS";', "probe.ts", CA_VARIABLE)).toBe(true);
    expect(readsTheSetting("// process.env.NODE_EXTRA_CA_CERTS", "probe.ts", CA_VARIABLE)).toBe(false);
    expect(
      readsTheSetting('const SENTENCE = "Point NODE_EXTRA_CA_CERTS at a PEM file";', "probe.ts", CA_VARIABLE),
    ).toBe(false);
    // The default variable is the egress one, so a read of another is not a read of it.
    expect(readsTheSetting("const a = process.env.NODE_EXTRA_CA_CERTS;")).toBe(false);
  });

  test("the modules under src/ and vscode-extension/src/ that read NODE_EXTRA_CA_CERTS are src/lib/db/trust-material.ts and src/lib/openshift-auth/http.ts", () => {
    // Each read shape spells the name, so only a file whose text names the variable is parsed.
    const readers = trackedSources("src", "vscode-extension/src").filter((name) => {
      const source = readFileSync(join(process.cwd(), name), "utf8");
      return source.includes(CA_VARIABLE) && readsTheSetting(source, name, CA_VARIABLE);
    });
    expect(readers.sort()).toEqual([TRUST_READER, TOKEN_TRUST_READER].sort());
  });

  test("src/lib/db/trust-material.ts reads it", () => {
    const source = readFileSync(join(process.cwd(), TRUST_READER), "utf8");
    expect(readsTheSetting(source, TRUST_READER, CA_VARIABLE)).toBe(true);
  });

  const importersOfTheTrustReader = (): string[] =>
    trackedSources("src")
      .filter((name) => /\.tsx?$/.test(name) && valueImportsOf(name).includes(TRUST_READER))
      .sort();

  test("no module under src/lib/db/providers/ imports src/lib/db/trust-material.ts", () => {
    expect(importersOfTheTrustReader().filter((name) => name.startsWith(PROVIDERS))).toEqual([]);
  });

  test("no module under packages/ imports src/lib/db/trust-material.ts", () => {
    expect(trackedSources(PACKAGES)).not.toEqual([]);
    expect(packageImportersOf(TRUST_READER)).toEqual([]);
  });

  test("the modules that import src/lib/db/trust-material.ts are the CA bundle preflight, the legacy adapter's open and the package open context", () => {
    expect(importersOfTheTrustReader()).toEqual([CA_PREFLIGHT, LEGACY_OPEN, PACKAGE_OPEN_CONTEXT].sort());
  });

  test("no module under src/lib/db/providers/ reaches a module that reads NODE_EXTRA_CA_CERTS, or the CA bundle preflight, through its imports", () => {
    const reaching = providerModules().filter((name) => {
      const { modules } = valueImportClosure(name);
      return [TRUST_READER, TOKEN_TRUST_READER, CA_PREFLIGHT].some((module) => modules.includes(module));
    });
    expect(reaching).toEqual([]);
  });
});

// Core owns Studio's storage location and the state directory an engine declares the same way (FND-2 slice 3, the
// provider plugins design section 0.1): `src/lib/data-dir.ts` reads STORAGE_SQLITE_PATH, `src/lib/db/provider-files.ts`
// reads a declared state directory's variable by the declaration alone, never by a name of its own, and the legacy
// adapter's open hands a provider the file it admitted, and every build the root of the state directory its record
// declares, so no provider reads Studio's storage setting or reaches the module that keeps Studio's own files. The one
// place a legacy engine names its variable is its engine facets row, beside its provider.
const STORAGE_VARIABLE = "STORAGE_SQLITE_PATH";
const STORAGE_READER = "src/lib/data-dir.ts";
const STATE_READER = "src/lib/db/provider-files.ts";
/** A planted variable name, for the detector's own probes. */
const PLANTED_VARIABLE = "ACME_STATE_ROOT";
/** The member of an engine record, and of a legacy build's host, that holds a state directory. */
const STATE_MEMBER = "stateDirectory";
/**
 * The modules under src/ and vscode-extension/src/ outside the provider modules that read `stateDirectory`, each with
 * its reason. A new reader is refused by name.
 */
const STATE_MEMBER_READERS: Readonly<Record<string, string>> = {
  "src/lib/db/provider-files.ts": "the database file admission reserves each served record's declared directory",
  "src/lib/db/server-catalog-compose.ts":
    "a package record holds its shipped manifest's declaration, and the set rule reads every declaration",
  "src/lib/provider-host/legacy-adapter/records.ts": "a legacy record copies its engine facets row's declaration",
  "src/lib/provider-host/legacy-adapter/open.ts": "the legacy open resolves the record's root for the build's host",
};

/** The tracked sources under `src/` and `vscode-extension/src/`, other than `reader`, that read `variable`. */
function readersOtherThan(reader: string, variable: string): string[] {
  // Each read shape spells the name, so only a file whose text names the variable is parsed.
  return trackedSources("src", "vscode-extension/src").filter((name) => {
    if (name === reader) return false;
    const source = readFileSync(join(process.cwd(), name), "utf8");
    return source.includes(variable) && readsTheSetting(source, name, variable);
  });
}

/** The variables the legacy records' state directories declare. */
function declaredVariables(): string[] {
  return [...LEGACY_ENGINES.values()].flatMap((engine) =>
    engine.stateDirectory === null ? [] : [engine.stateDirectory.environment],
  );
}

/**
 * Whether `source` reads a member named `member`: a property access, optional or not, a string element access, or an
 * object binding pattern's key.
 */
function readsMember(source: string, fileName: string, member: string): boolean {
  if (!source.includes(member)) return false;
  const kind = fileName.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, kind);
  let found = false;
  const visit = (node: ts.Node): void => {
    if (found) return;
    if (ts.isPropertyAccessExpression(node) && node.name.text === member) found = true;
    else if (
      ts.isElementAccessExpression(node) &&
      ts.isStringLiteralLike(node.argumentExpression) &&
      node.argumentExpression.text === member
    )
      found = true;
    else if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
      const key = node.propertyName ?? node.name;
      if ((ts.isIdentifier(key) || ts.isStringLiteral(key)) && key.text === member) found = true;
    } else ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

/** Whether `source` reads `process.env` at a computed key that is a declaration's `environment` member. */
function readsEnvironmentByDeclaration(source: string, fileName: string): boolean {
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  let found = false;
  const visit = (node: ts.Node): void => {
    if (found) return;
    if (
      ts.isElementAccessExpression(node) &&
      node.expression.getText(file) === "process.env" &&
      ts.isPropertyAccessExpression(node.argumentExpression) &&
      node.argumentExpression.name.text === "environment"
    )
      found = true;
    else ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

describe("Studio's storage location and a declared state directory's variable are read by core alone, and no provider reaches the module that reads them (FND-2 slice 3)", () => {
  test("the read detector finds STORAGE_SQLITE_PATH and a planted variable in a property, an element, a destructuring and the name as a string literal, and ignores a sentence that names them", () => {
    for (const variable of [STORAGE_VARIABLE, PLANTED_VARIABLE]) {
      expect(readsTheSetting(`const a = process.env.${variable};`, "probe.ts", variable)).toBe(true);
      expect(readsTheSetting(`const a = process.env["${variable}"];`, "probe.ts", variable)).toBe(true);
      expect(readsTheSetting(`const { ${variable} } = process.env;`, "probe.ts", variable)).toBe(true);
      expect(readsTheSetting(`const { ${variable}: value = "x" } = process.env;`, "probe.ts", variable)).toBe(true);
      expect(readsTheSetting(`const KEY = "${variable}";`, "probe.ts", variable)).toBe(true);
      expect(readsTheSetting(`// process.env.${variable}`, "probe.ts", variable)).toBe(false);
      expect(readsTheSetting(`const SENTENCE = "Point ${variable} at a directory";`, "probe.ts", variable)).toBe(false);
      // The default variable is the egress one, so a read of another is not a read of it.
      expect(readsTheSetting(`const a = process.env.${variable};`)).toBe(false);
    }
  });

  test("no source file under src/ or vscode-extension/src/ other than src/lib/data-dir.ts reads STORAGE_SQLITE_PATH", () => {
    expect(readersOtherThan(STORAGE_READER, STORAGE_VARIABLE)).toEqual([]);
  });

  test("src/lib/data-dir.ts reads STORAGE_SQLITE_PATH", () => {
    const source = readFileSync(join(process.cwd(), STORAGE_READER), "utf8");
    expect(readsTheSetting(source, STORAGE_READER, STORAGE_VARIABLE)).toBe(true);
  });

  test("the variable a legacy engine's state directory declares is named only by the provider modules under src/lib/db/providers/", () => {
    const variables = declaredVariables();
    expect(variables).not.toEqual([]);
    for (const variable of variables) {
      const readers = readersOtherThan("", variable);
      expect([variable, readers.filter((name) => !name.startsWith(PROVIDERS))]).toEqual([variable, []]);
    }
  });

  test("src/lib/db/provider-files.ts names no declared variable, and reads process.env by the declaration's environment member", () => {
    const source = readFileSync(join(process.cwd(), STATE_READER), "utf8");
    for (const variable of declaredVariables()) {
      expect([variable, readsTheSetting(source, STATE_READER, variable)]).toEqual([variable, false]);
    }
    expect(readsEnvironmentByDeclaration(source, STATE_READER)).toBe(true);
    expect(readsEnvironmentByDeclaration('const a = process.env["ACME_STATE_ROOT"];', "probe.ts")).toBe(false);
    expect(readsEnvironmentByDeclaration("const a = process.env[declared.environment];", "probe.ts")).toBe(true);
  });

  test("the modules under src/ and vscode-extension/src/ that read a member named stateDirectory are the listed core readers and provider modules", () => {
    // The detector finds each read shape, and a declaration or an assignment of the member is no read.
    expect(readsMember("const a = engine.stateDirectory;", "probe.ts", STATE_MEMBER)).toBe(true);
    expect(readsMember("const a = engine?.stateDirectory;", "probe.ts", STATE_MEMBER)).toBe(true);
    expect(readsMember('const a = engine["stateDirectory"];', "probe.ts", STATE_MEMBER)).toBe(true);
    expect(readsMember("const { stateDirectory } = engine;", "probe.ts", STATE_MEMBER)).toBe(true);
    expect(readsMember("const r = { stateDirectory: null };", "probe.ts", STATE_MEMBER)).toBe(false);
    expect(readsMember("interface R { readonly stateDirectory: string }", "probe.ts", STATE_MEMBER)).toBe(false);

    const readers = trackedSources("src", "vscode-extension/src").filter((name) => {
      if (name.startsWith(PROVIDERS)) return false;
      return readsMember(readFileSync(join(process.cwd(), name), "utf8"), name, STATE_MEMBER);
    });
    expect(readers.sort()).toEqual(Object.keys(STATE_MEMBER_READERS).sort());
  });

  test("no module under src/lib/db/providers/ reaches src/lib/data-dir.ts through its imports", () => {
    const reaching = providerModules().filter((name) => valueImportClosure(name).modules.includes(STORAGE_READER));
    expect(reaching).toEqual([]);
  });
});

// Core owns the providers directory the same way (M1-04): `src/lib/provider-host/providers-dir.ts` reads
// LIBREDB_PROVIDERS_DIR and LIBREDB_BUNDLED_PROVIDERS_DIR once per process, the reservation of a connection's paths
// reads that module, and no provider reads either setting or reaches the module.
const PROVIDERS_VARIABLE = "LIBREDB_PROVIDERS_DIR";
const BUNDLED_PROVIDERS_VARIABLE = "LIBREDB_BUNDLED_PROVIDERS_DIR";
const PROVIDERS_READER = "src/lib/provider-host/providers-dir.ts";
/** The VS Code host's fork options, which name the bundled directory for the backend it forks. */
const BUNDLED_LAUNCHER = "vscode-extension/src/host/fork-options.ts";

describe("the providers directory is read by core alone, and no provider reaches the module that reads it (M1-04)", () => {
  test("no source file under src/ or vscode-extension/src/ other than src/lib/provider-host/providers-dir.ts reads LIBREDB_PROVIDERS_DIR", () => {
    expect(readsTheSetting(`const a = process.env.${PROVIDERS_VARIABLE};`, "probe.ts", PROVIDERS_VARIABLE)).toBe(true);
    expect(readersOtherThan(PROVIDERS_READER, PROVIDERS_VARIABLE)).toEqual([]);
  });

  test("src/lib/provider-host/providers-dir.ts reads LIBREDB_PROVIDERS_DIR", () => {
    const source = readFileSync(join(process.cwd(), PROVIDERS_READER), "utf8");
    expect(readsTheSetting(source, PROVIDERS_READER, PROVIDERS_VARIABLE)).toBe(true);
  });

  test("no source file under src/ or vscode-extension/src/ other than src/lib/provider-host/providers-dir.ts and the VS Code channel's launcher reads LIBREDB_BUNDLED_PROVIDERS_DIR", () => {
    // The VS Code channel's launcher, which sets it for its child and refuses an inherited one; it reads no directory
    // from it.
    expect(readersOtherThan(PROVIDERS_READER, BUNDLED_PROVIDERS_VARIABLE)).toEqual([BUNDLED_LAUNCHER]);
  });

  test("src/lib/provider-host/providers-dir.ts reads LIBREDB_BUNDLED_PROVIDERS_DIR", () => {
    const source = readFileSync(join(process.cwd(), PROVIDERS_READER), "utf8");
    expect(readsTheSetting(source, PROVIDERS_READER, BUNDLED_PROVIDERS_VARIABLE)).toBe(true);
  });

  test("no module under src/lib/db/providers/ reaches src/lib/provider-host/providers-dir.ts through its imports", () => {
    const reaching = providerModules().filter((name) => valueImportClosure(name).modules.includes(PROVIDERS_READER));
    expect(reaching).toEqual([]);
  });
});

// The SSH tunnel is core's (FND-2 slice 5b, docs/SECURITY.md control 3.41): core decides and opens it, and builds every
// provider from a copy of the connection without `sshTunnel`, the tunnel's local endpoint in `host` and `port`, its far
// end under `TUNNEL_FAR_END` and its route under `TUNNEL_ROUTE`. So no provider module, and no shared module a provider
// is built on, reads `sshTunnel`, with no exception. The scan is of direct reads and does not follow imports: core
// modules a provider imports (`src/lib/db/connection-fingerprint.ts`, which frames a record's tunnel on the record side
// of the edit-plan seal) read the field by design.
const TUNNEL_FIELD = "sshTunnel";
const TUNNEL_SCAN_ROOTS = [
  PROVIDERS,
  "src/lib/db/http/",
  "src/lib/db/grpc/",
  "src/lib/db/graph/",
  "src/lib/db/utils/",
  "src/lib/db/auth/",
  "src/lib/db/vector/",
  "src/lib/db/base-provider.ts",
];

/** Every tracked module under the roots the tunnel scan names. */
function tunnelScanPopulation(): string[] {
  return trackedSources(...TUNNEL_SCAN_ROOTS).filter((name) => /\.tsx?$/.test(name));
}

describe("no provider module reads sshTunnel: core hands the tunnel's outcome under its markers (FND-2 slice 5b)", () => {
  test("the read detector finds sshTunnel in a property, an optional chain, an element, a destructuring and the name as a string literal, and ignores a comment and a sentence that names it", () => {
    const reads = (source: string): boolean => readsTheSetting(source, "probe.ts", TUNNEL_FIELD);
    expect(reads("const tunnel = config.sshTunnel;")).toBe(true);
    expect(reads("const enabled = config?.sshTunnel?.enabled;")).toBe(true);
    expect(reads('const tunnel = config["sshTunnel"];')).toBe(true);
    expect(reads("const tunnel = config[`sshTunnel`];")).toBe(true);
    expect(reads("const { sshTunnel } = config;")).toBe(true);
    expect(reads("const { sshTunnel: tunnel } = config;")).toBe(true);
    expect(reads('const present = Object.hasOwn(config, "sshTunnel");')).toBe(true);
    expect(reads("// config.sshTunnel\n/* const { sshTunnel } = config; */")).toBe(false);
    expect(reads('const SENTENCE = "Studio reads the sshTunnel before it builds a provider";')).toBe(false);
    // The default variable is the egress one, so a read of the tunnel is not a read of it.
    expect(readsTheSetting("const tunnel = config.sshTunnel;")).toBe(false);
  });

  test("no provider module, and no shared provider module, reads sshTunnel", () => {
    // Each read shape spells the name, so only a file whose text names the field is parsed.
    const readers = tunnelScanPopulation().filter((name) => {
      const source = readFileSync(join(process.cwd(), name), "utf8");
      return source.includes(TUNNEL_FIELD) && readsTheSetting(source, name, TUNNEL_FIELD);
    });
    expect(readers).toEqual([]);
  });

  test("the scanned population holds a tracked module under each directory it names", () => {
    const population = tunnelScanPopulation();
    for (const root of TUNNEL_SCAN_ROOTS) {
      expect(
        population.some((name) => name.startsWith(root)),
        root,
      ).toBe(true);
    }
  });
});
