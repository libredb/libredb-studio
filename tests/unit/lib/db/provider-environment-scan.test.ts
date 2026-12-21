import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as ts from "typescript/ast";
import { parseSources } from "../../../../scripts/typescript-syntax.mjs";
import { valueImportClosure, valueImportsOf } from "../../../helpers/value-import-closure";

// Core owns the egress decision (FND-2, the provider plugins design section 0.1): one module reads
// DB_HTTP_BLOCK_PRIVATE_HOSTS, the package open context hands its decision to every package's open, and
// the guard takes it as an argument, so no provider reads the setting or imports the module that does. Parsed, not
// grepped, as the sign-in mode's scan (`tests/unit/lib/config/auth-provider-single-reader.test.ts`) is: comments and
// sentences that name the variable are not reads. Imports are walked with the repository's own walker, so a type-only
// import is erased and a dynamic import() counts.
const VARIABLE = "DB_HTTP_BLOCK_PRIVATE_HOSTS";
const READER = "src/lib/db/egress-decision.ts";
const PROVIDERS = "src/lib/db/providers/";
const FACTORY = "src/lib/db/factory.ts";
// The provider factory takes the egress decision before it caches, dials or opens anything. The legacy adapter's open,
// which handed each legacy provider build the decision and the trust material, went in M18a (#3204).
const BOOT_PREFLIGHT = "src/lib/config/egress-preflight.ts";
// The one ordered open check is core and runs before every session of every engine opens:
// `src/lib/db/open-check.ts` takes the egress decision among its checks, so an invalid setting is refused before
// anything is opened, and `src/lib/provider-host/open-context.ts` hands the decision to the package's `open` in its open
// context, with the socket egress service built from it.
const OPEN_CHECK = "src/lib/db/open-check.ts";
const PACKAGE_OPEN_CONTEXT = "src/lib/provider-host/open-context.ts";

async function readsTheSetting(source: string, fileName = "probe.ts", variable = VARIABLE): Promise<boolean> {
  const [found] = await settingReads([{ source, fileName }], variable);
  return found;
}

/** For each of the sources, whether it reads `variable`. */
async function settingReads(
  sources: readonly { source: string; fileName: string }[],
  variable = VARIABLE,
): Promise<boolean[]> {
  // The script kind follows the extension: parsed as TSX, a generic arrow or an angle-bracket assertion in a .ts file
  // opens a JSX element, and a read after it would never be visited.
  const files = await parseSources(
    sources.map(({ source, fileName }) => ({
      path: fileName,
      text: source,
      kind: fileName.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    })),
  );
  return files.map((file) => fileReadsTheSetting(file, variable));
}

/**
 * The tracked sources among `names`, in their order, that read `variable`. Each read shape spells the name, so only a
 * file whose text names the variable is parsed.
 */
async function namesReading(names: readonly string[], variable: string): Promise<string[]> {
  const naming = names
    .map((name) => ({ source: readFileSync(join(process.cwd(), name), "utf8"), fileName: name }))
    .filter(({ source }) => source.includes(variable));
  const reads = await settingReads(naming, variable);
  return naming.filter((_, index) => reads[index]).map(({ fileName }) => fileName);
}

function fileReadsTheSetting(file: ts.SourceFile, variable: string): boolean {
  let found = false;
  const visit = (node: ts.Node): void => {
    if (found) return;
    if (ts.isPropertyAccessExpression(node) && node.name.text === variable) found = true;
    else if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) && node.text === variable)
      found = true;
    else if (
      ts.isBindingElement(node) &&
      node.name !== undefined &&
      (node.propertyName ?? node.name).getText(file) === variable
    )
      found = true;
    else node.forEachChild(visit);
  };
  visit(file);
  return found;
}

function trackedSources(...roots: string[]): string[] {
  const listed = execFileSync("git", ["ls-files", ...roots], { cwd: process.cwd(), encoding: "utf8" });
  return listed.split("\n").filter((name) => /\.(ts|tsx|mts|cts)$/.test(name));
}

/**
 * The provider modules the reach tests below scan: every tracked module under `src/lib/db/providers/`, none since that
 * directory's last files went in M18a (#3204).
 */
function providerModules(): string[] {
  return trackedSources(PROVIDERS).filter((name) => /\.tsx?$/.test(name));
}

function importersOfTheReader(): string[] {
  return trackedSources("src")
    .filter((name) => /\.tsx?$/.test(name) && valueImportsOf(name).includes(READER))
    .sort();
}

describe("control 0.6: a setting core owns has one reader, and no provider imports it (FND-2 slice 2b)", () => {
  test("the read detector finds a property, an element, a destructuring and the name as a string literal, and ignores comments and sentences", async () => {
    expect(await readsTheSetting("const a = process.env.DB_HTTP_BLOCK_PRIVATE_HOSTS;")).toBe(true);
    expect(await readsTheSetting('const a = process.env["DB_HTTP_BLOCK_PRIVATE_HOSTS"];')).toBe(true);
    expect(await readsTheSetting("const a = process.env['DB_HTTP_BLOCK_PRIVATE_HOSTS'];")).toBe(true);
    expect(await readsTheSetting("const a = process.env[`DB_HTTP_BLOCK_PRIVATE_HOSTS`];")).toBe(true);
    expect(await readsTheSetting("const { DB_HTTP_BLOCK_PRIVATE_HOSTS } = process.env;")).toBe(true);
    expect(await readsTheSetting("const { DB_HTTP_BLOCK_PRIVATE_HOSTS: flag = 'false' } = process.env;")).toBe(true);
    expect(await readsTheSetting('const KEY = "DB_HTTP_BLOCK_PRIVATE_HOSTS";')).toBe(true);
    expect(await readsTheSetting('const flag = readSetting("DB_HTTP_BLOCK_PRIVATE_HOSTS");')).toBe(true);
    expect(
      await readsTheSetting("// process.env.DB_HTTP_BLOCK_PRIVATE_HOSTS\n/* env.DB_HTTP_BLOCK_PRIVATE_HOSTS */"),
    ).toBe(false);
    expect(await readsTheSetting('const BLOCKED = "Invalid host: blocked by DB_HTTP_BLOCK_PRIVATE_HOSTS";')).toBe(
      false,
    );
  });

  test("the read detector parses a .ts file as TypeScript, so a generic arrow or an angle-bracket assertion before the read hides nothing", async () => {
    // Parsed as TSX, `<T,>(` and `<string>` open a JSX element and the rest of the file becomes JSX text.
    expect(
      await readsTheSetting(
        "export const first = <T,>(items: T[]): T | undefined => items[0];\nexport const a = process.env.DB_HTTP_BLOCK_PRIVATE_HOSTS;",
        "probe.ts",
      ),
    ).toBe(true);
    expect(await readsTheSetting("const flag = <string>process.env.DB_HTTP_BLOCK_PRIVATE_HOSTS;", "probe.ts")).toBe(
      true,
    );
  });

  test("the read detector parses a .tsx file as TSX, so JSX text that looks like a comment opener hides no read", async () => {
    // Parsed as TS, the `/*` in the JSX text opens a block comment that swallows the read below it.
    expect(
      await readsTheSetting(
        "export const Hint = () => <p>matches src/*.ts</p>;\nexport const a = process.env.DB_HTTP_BLOCK_PRIVATE_HOSTS;",
        "probe.tsx",
      ),
    ).toBe(true);
  });

  test("no source file under src/ or vscode-extension/src/ other than src/lib/db/egress-decision.ts reads DB_HTTP_BLOCK_PRIVATE_HOSTS", async () => {
    // Each read shape spells the name, so only a file whose text names the variable is parsed.
    const offenders = await namesReading(
      trackedSources("src", "vscode-extension/src").filter((name) => name !== READER),
      VARIABLE,
    );
    expect(offenders).toEqual([]);
  });

  test("src/lib/db/egress-decision.ts reads it", async () => {
    expect(await readsTheSetting(readFileSync(join(process.cwd(), READER), "utf8"), READER)).toBe(true);
  });

  test("no module under src/lib/db/providers/ imports src/lib/db/egress-decision.ts", () => {
    expect(importersOfTheReader().filter((name) => name.startsWith(PROVIDERS))).toEqual([]);
  });

  test("the modules that import src/lib/db/egress-decision.ts are the boot preflight, the provider factory, the open check and the package open context", () => {
    expect(importersOfTheReader()).toEqual([BOOT_PREFLIGHT, FACTORY, OPEN_CHECK, PACKAGE_OPEN_CONTEXT].sort());
  });

  test("no module under src/lib/db/providers/ reaches src/lib/db/egress-decision.ts through its imports", () => {
    // For each provider module whose closure holds the reader, the modules of that closure that import the reader.
    const reaching = providerModules().flatMap((name) => {
      const { modules } = valueImportClosure(name);
      if (!modules.includes(READER)) return [];
      const importers = modules.filter((module) => /\.tsx?$/.test(module) && valueImportsOf(module).includes(READER));
      return importers.map((module) => `${name} through ${module}`);
    });
    expect(reaching).toEqual([]);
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
/**
 * The boot install's child runner, which hands NODE_EXTRA_CA_CERTS on to the installer it starts, whose Node.js reads
 * the file; it reads no certificate itself.
 */
const INSTALLER_CHILD = "src/lib/provider-install/installer-child.ts";
const CA_PREFLIGHT = "src/lib/config/ca-bundle-preflight.ts";
/** The TLS setting of Studio's own store connections, which reads the certificate files their URLs name with the reader. */
const STORE_TLS = "src/lib/pg-ssl.ts";
// The package open context hands the material to a package's `open` when the engine's declaration reads it,
// as the legacy adapter's open hands it to a bundled engine, so it imports the reader.

describe("control 3.44: the operator's CA bundle is read by core alone, and no provider reaches a module that reads it (FND-2 slice 4)", () => {
  test("the read detector finds NODE_EXTRA_CA_CERTS in a property, an element, a destructuring and the name as a string literal, and ignores a sentence that names it", async () => {
    expect(await readsTheSetting("const a = process.env.NODE_EXTRA_CA_CERTS;", "probe.ts", CA_VARIABLE)).toBe(true);
    expect(await readsTheSetting('const a = process.env["NODE_EXTRA_CA_CERTS"];', "probe.ts", CA_VARIABLE)).toBe(true);
    expect(await readsTheSetting("const a = process.env['NODE_EXTRA_CA_CERTS'];", "probe.ts", CA_VARIABLE)).toBe(true);
    expect(await readsTheSetting("const a = process.env[`NODE_EXTRA_CA_CERTS`];", "probe.ts", CA_VARIABLE)).toBe(true);
    expect(await readsTheSetting("const { NODE_EXTRA_CA_CERTS } = process.env;", "probe.ts", CA_VARIABLE)).toBe(true);
    expect(
      await readsTheSetting("const { NODE_EXTRA_CA_CERTS: bundle = '' } = process.env;", "probe.ts", CA_VARIABLE),
    ).toBe(true);
    expect(await readsTheSetting('const KEY = "NODE_EXTRA_CA_CERTS";', "probe.ts", CA_VARIABLE)).toBe(true);
    expect(await readsTheSetting("// process.env.NODE_EXTRA_CA_CERTS", "probe.ts", CA_VARIABLE)).toBe(false);
    expect(
      await readsTheSetting('const SENTENCE = "Point NODE_EXTRA_CA_CERTS at a PEM file";', "probe.ts", CA_VARIABLE),
    ).toBe(false);
    // The default variable is the egress one, so a read of another is not a read of it.
    expect(await readsTheSetting("const a = process.env.NODE_EXTRA_CA_CERTS;")).toBe(false);
  });

  test("the modules under src/ and vscode-extension/src/ that read NODE_EXTRA_CA_CERTS are src/lib/db/trust-material.ts and src/lib/openshift-auth/http.ts, and the installer child runner, which hands it on", async () => {
    // Each read shape spells the name, so only a file whose text names the variable is parsed.
    const readers = await namesReading(trackedSources("src", "vscode-extension/src"), CA_VARIABLE);
    expect(readers.sort()).toEqual([TRUST_READER, TOKEN_TRUST_READER, INSTALLER_CHILD].sort());
  });

  test("src/lib/db/trust-material.ts reads it", async () => {
    const source = readFileSync(join(process.cwd(), TRUST_READER), "utf8");
    expect(await readsTheSetting(source, TRUST_READER, CA_VARIABLE)).toBe(true);
  });

  const importersOfTheTrustReader = (): string[] =>
    trackedSources("src")
      .filter((name) => /\.tsx?$/.test(name) && valueImportsOf(name).includes(TRUST_READER))
      .sort();

  test("no module under src/lib/db/providers/ imports src/lib/db/trust-material.ts", () => {
    expect(importersOfTheTrustReader().filter((name) => name.startsWith(PROVIDERS))).toEqual([]);
  });

  test("the modules that import src/lib/db/trust-material.ts are the CA bundle preflight, the package open context and the store TLS setting", () => {
    expect(importersOfTheTrustReader()).toEqual([CA_PREFLIGHT, PACKAGE_OPEN_CONTEXT, STORE_TLS].sort());
  });

  test("no module under src/lib/db/providers/ reaches a module that reads NODE_EXTRA_CA_CERTS, or the CA bundle preflight, through its imports", async () => {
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
/** The VS Code host's fork options, which name the backend's storage file, and so its data directory. */
const STORAGE_LAUNCHER = "vscode-extension/src/host/fork-options.ts";
/** A planted variable name, for the detector's own probes. */
const PLANTED_VARIABLE = "ACME_STATE_ROOT";
/** The member of an engine record, and of a legacy build's host, that holds a state directory. */
const STATE_MEMBER = "stateDirectory";
/**
 * The modules under src/ and vscode-extension/src/ outside the provider modules that read `stateDirectory`, each with
 * its reason. A new reader is refused by name.
 */
const STATE_MEMBER_READERS: Readonly<Record<string, string>> = {
  "src/components/admin/providers/ProviderCatalogTable.tsx":
    "the install screen shows the catalog row's boolean the screen route answers, never a directory",
  "src/lib/db/provider-files.ts": "the database file admission reserves each served record's declared directory",
  "src/lib/db/server-catalog-compose.ts":
    "a package record holds its shipped manifest's declaration, and the set rule reads every declaration",
  "src/lib/provider-install/catalog.ts":
    "a provider catalog row states, as a boolean, whether the version declares one, so the installer can refuse it",
  "src/lib/provider-install/package-rules.ts":
    "the installer refuses a package whose manifest or catalog row states one, since it cannot be given one",
  "src/lib/provider-install/screen.ts":
    "the install screen answers a verified catalog row's boolean, so the admin sees why the installer refuses it",
};

/** The tracked sources under `src/` and `vscode-extension/src/`, other than `reader`, that read `variable`. */
function readersOtherThan(reader: string, variable: string): Promise<string[]> {
  // Each read shape spells the name, so only a file whose text names the variable is parsed.
  return namesReading(
    trackedSources("src", "vscode-extension/src").filter((name) => name !== reader),
    variable,
  );
}

/**
 * Whether `source` reads a member named `member`: a property access, optional or not, a string element access, or an
 * object binding pattern's key.
 */
async function readsMember(source: string, fileName: string, member: string): Promise<boolean> {
  const [found] = await memberReads([{ source, fileName }], member);
  return found;
}

/** For each of the sources, whether it reads a member named `member`, as `readsMember` describes. */
async function memberReads(
  sources: readonly { source: string; fileName: string }[],
  member: string,
): Promise<boolean[]> {
  const naming = sources.filter(({ source }) => source.includes(member));
  const files = await parseSources(
    naming.map(({ source, fileName }) => ({
      path: fileName,
      text: source,
      kind: fileName.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    })),
  );
  const reads = new Map(naming.map((source, index) => [source, fileReadsMember(files[index], member)]));
  return sources.map((source) => reads.get(source) ?? false);
}

function fileReadsMember(file: ts.SourceFile, member: string): boolean {
  let found = false;
  const visit = (node: ts.Node): void => {
    if (found) return;
    if (ts.isPropertyAccessExpression(node) && node.name.text === member) found = true;
    else if (
      ts.isElementAccessExpression(node) &&
      ts.isStringLiteralLikeNode(node.argumentExpression) &&
      node.argumentExpression.text === member
    )
      found = true;
    else if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
      const key = node.propertyName ?? node.name;
      if (key !== undefined && (ts.isIdentifier(key) || ts.isStringLiteral(key)) && key.text === member) found = true;
    } else node.forEachChild(visit);
  };
  visit(file);
  return found;
}

/** Whether `source` reads `process.env` at a computed key that is a declaration's `environment` member. */
async function readsEnvironmentByDeclaration(source: string, fileName: string): Promise<boolean> {
  const [file] = await parseSources([{ path: fileName, text: source, kind: ts.ScriptKind.TS }]);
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
    else node.forEachChild(visit);
  };
  visit(file);
  return found;
}

describe("control 3.45: Studio's storage location and a declared state directory's variable are read by core alone, and no provider reaches the module that reads them (FND-2 slice 3)", () => {
  test("the read detector finds STORAGE_SQLITE_PATH and a planted variable in a property, an element, a destructuring and the name as a string literal, and ignores a sentence that names them", async () => {
    await Promise.all(
      [STORAGE_VARIABLE, PLANTED_VARIABLE].map(async (variable) => {
        expect(await readsTheSetting(`const a = process.env.${variable};`, "probe.ts", variable)).toBe(true);
        expect(await readsTheSetting(`const a = process.env["${variable}"];`, "probe.ts", variable)).toBe(true);
        expect(await readsTheSetting(`const { ${variable} } = process.env;`, "probe.ts", variable)).toBe(true);
        expect(await readsTheSetting(`const { ${variable}: value = "x" } = process.env;`, "probe.ts", variable)).toBe(
          true,
        );
        expect(await readsTheSetting(`const KEY = "${variable}";`, "probe.ts", variable)).toBe(true);
        expect(await readsTheSetting(`// process.env.${variable}`, "probe.ts", variable)).toBe(false);
        expect(
          await readsTheSetting(`const SENTENCE = "Point ${variable} at a directory";`, "probe.ts", variable),
        ).toBe(false);
        // The default variable is the egress one, so a read of another is not a read of it.
        expect(await readsTheSetting(`const a = process.env.${variable};`)).toBe(false);
      }),
    );
  });

  test("no source file under src/ or vscode-extension/src/ other than src/lib/data-dir.ts and the VS Code channel's launcher reads STORAGE_SQLITE_PATH", async () => {
    // The VS Code channel's launcher, which sets it for its child to a file in the extension's global storage and drops
    // an inherited one, as the desktop app sets it for its sidecar; it reads no location from it.
    expect(await readersOtherThan(STORAGE_READER, STORAGE_VARIABLE)).toEqual([STORAGE_LAUNCHER]);
  });

  test("src/lib/data-dir.ts reads STORAGE_SQLITE_PATH", async () => {
    const source = readFileSync(join(process.cwd(), STORAGE_READER), "utf8");
    expect(await readsTheSetting(source, STORAGE_READER, STORAGE_VARIABLE)).toBe(true);
  });

  test("src/lib/db/provider-files.ts reads process.env by the declaration's environment member", async () => {
    const source = readFileSync(join(process.cwd(), STATE_READER), "utf8");
    expect(await readsEnvironmentByDeclaration(source, STATE_READER)).toBe(true);
    expect(await readsEnvironmentByDeclaration('const a = process.env["ACME_STATE_ROOT"];', "probe.ts")).toBe(false);
    expect(await readsEnvironmentByDeclaration("const a = process.env[declared.environment];", "probe.ts")).toBe(true);
  });

  test("the modules under src/ and vscode-extension/src/ that read a member named stateDirectory are the listed core readers and provider modules", async () => {
    // The detector finds each read shape, and a declaration or an assignment of the member is no read.
    expect(await readsMember("const a = engine.stateDirectory;", "probe.ts", STATE_MEMBER)).toBe(true);
    expect(await readsMember("const a = engine?.stateDirectory;", "probe.ts", STATE_MEMBER)).toBe(true);
    expect(await readsMember('const a = engine["stateDirectory"];', "probe.ts", STATE_MEMBER)).toBe(true);
    expect(await readsMember("const { stateDirectory } = engine;", "probe.ts", STATE_MEMBER)).toBe(true);
    expect(await readsMember("const r = { stateDirectory: null };", "probe.ts", STATE_MEMBER)).toBe(false);
    expect(await readsMember("interface R { readonly stateDirectory: string }", "probe.ts", STATE_MEMBER)).toBe(false);

    const scanned = trackedSources("src", "vscode-extension/src").filter((name) => !name.startsWith(PROVIDERS));
    const reads = await memberReads(
      scanned.map((name) => ({ source: readFileSync(join(process.cwd(), name), "utf8"), fileName: name })),
      STATE_MEMBER,
    );
    const readers = scanned.filter((_, index) => reads[index]);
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
  test("no source file under src/ or vscode-extension/src/ other than src/lib/provider-host/providers-dir.ts reads LIBREDB_PROVIDERS_DIR", async () => {
    expect(await readsTheSetting(`const a = process.env.${PROVIDERS_VARIABLE};`, "probe.ts", PROVIDERS_VARIABLE)).toBe(
      true,
    );
    expect(await readersOtherThan(PROVIDERS_READER, PROVIDERS_VARIABLE)).toEqual([]);
  });

  test("src/lib/provider-host/providers-dir.ts reads LIBREDB_PROVIDERS_DIR", async () => {
    const source = readFileSync(join(process.cwd(), PROVIDERS_READER), "utf8");
    expect(await readsTheSetting(source, PROVIDERS_READER, PROVIDERS_VARIABLE)).toBe(true);
  });

  test("no source file under src/ or vscode-extension/src/ other than src/lib/provider-host/providers-dir.ts, the installer child runner and the VS Code channel's launcher reads LIBREDB_BUNDLED_PROVIDERS_DIR", async () => {
    // The VS Code channel's launcher, which sets it for its child and refuses an inherited one, and the boot install's
    // child runner, which sets it for the installer to the directory providers-dir.ts read; neither reads a directory
    // from it.
    expect(await readersOtherThan(PROVIDERS_READER, BUNDLED_PROVIDERS_VARIABLE)).toEqual([
      INSTALLER_CHILD,
      BUNDLED_LAUNCHER,
    ]);
  });

  test("src/lib/provider-host/providers-dir.ts reads LIBREDB_BUNDLED_PROVIDERS_DIR", async () => {
    const source = readFileSync(join(process.cwd(), PROVIDERS_READER), "utf8");
    expect(await readsTheSetting(source, PROVIDERS_READER, BUNDLED_PROVIDERS_VARIABLE)).toBe(true);
  });

  test("no module under src/lib/db/providers/ reaches src/lib/provider-host/providers-dir.ts through its imports", () => {
    const reaching = providerModules().filter((name) => valueImportClosure(name).modules.includes(PROVIDERS_READER));
    expect(reaching).toEqual([]);
  });
});

// The provider install switch has one reader (#3539): src/lib/provider-install/install-mode.ts reads
// LIBREDB_PROVIDER_INSTALL and the three variables read with it, so the boot preflight decides each once.
const INSTALL_VARIABLES = [
  "LIBREDB_PROVIDER_INSTALL",
  "LIBREDB_PROVIDER_INSTALL_DIR",
  "LIBREDB_PROVIDER_GRANTS_FILE",
  "LIBREDB_PROVIDER_INSTALLER",
];
const INSTALL_READER = "src/lib/provider-install/install-mode.ts";

describe("the provider install switch is read by one module (#3539)", () => {
  test("src/lib/provider-install/install-mode.ts reads each of its variables, and no other source file under src/ or vscode-extension/src/ does", async () => {
    const source = readFileSync(join(process.cwd(), INSTALL_READER), "utf8");
    const answers = await Promise.all(
      INSTALL_VARIABLES.map(async (variable) => ({
        variable,
        reads: await readsTheSetting(source, INSTALL_READER, variable),
        others: await readersOtherThan(INSTALL_READER, variable),
      })),
    );
    for (const { variable, reads, others } of answers) {
      expect([variable, reads]).toEqual([variable, true]);
      expect([variable, others]).toEqual([variable, []]);
    }
  });
});

// The SSH tunnel is core's (FND-2 slice 5b, docs/SECURITY_CONTROLS.md control 3.41): core decides and opens it, and builds every
// provider from a copy of the connection without `sshTunnel`, the tunnel's local endpoint in `host` and `port`, its far
// end under `TUNNEL_FAR_END`. So no provider module, and no shared module a provider
// is built on, reads `sshTunnel`, with no exception. The scan is of direct reads and does not follow imports: core
// modules a provider imports (`src/lib/db/connection-fingerprint.ts`, which frames a record's tunnel on the record side
// of the edit-plan seal) read the field by design.
const TUNNEL_FIELD = "sshTunnel";
// The legacy provider modules under src/lib/db/providers/ went in M18a (#3204), so the roots are the shared modules.
const TUNNEL_SCAN_ROOTS = ["src/lib/db/http/", "src/lib/db/graph/", "src/lib/db/utils/", "src/lib/db/vector/"];

/** Every tracked module under the roots the tunnel scan names. */
function tunnelScanPopulation(): string[] {
  return trackedSources(...TUNNEL_SCAN_ROOTS).filter((name) => /\.tsx?$/.test(name));
}

describe("control 3.41: no provider module reads sshTunnel: core hands the tunnel's outcome under its markers (FND-2 slice 5b)", () => {
  test("the read detector finds sshTunnel in a property, an optional chain, an element, a destructuring and the name as a string literal, and ignores a comment and a sentence that names it", async () => {
    const reads = (source: string): Promise<boolean> => readsTheSetting(source, "probe.ts", TUNNEL_FIELD);
    expect(await reads("const tunnel = config.sshTunnel;")).toBe(true);
    expect(await reads("const enabled = config?.sshTunnel?.enabled;")).toBe(true);
    expect(await reads('const tunnel = config["sshTunnel"];')).toBe(true);
    expect(await reads("const tunnel = config[`sshTunnel`];")).toBe(true);
    expect(await reads("const { sshTunnel } = config;")).toBe(true);
    expect(await reads("const { sshTunnel: tunnel } = config;")).toBe(true);
    expect(await reads('const present = Object.hasOwn(config, "sshTunnel");')).toBe(true);
    expect(await reads("// config.sshTunnel\n/* const { sshTunnel } = config; */")).toBe(false);
    expect(await reads('const SENTENCE = "Studio reads the sshTunnel before it builds a provider";')).toBe(false);
    // The default variable is the egress one, so a read of the tunnel is not a read of it.
    expect(await readsTheSetting("const tunnel = config.sshTunnel;")).toBe(false);
  });

  test("no provider module, and no shared provider module, reads sshTunnel", async () => {
    // Each read shape spells the name, so only a file whose text names the field is parsed.
    const readers = await namesReading(tunnelScanPopulation(), TUNNEL_FIELD);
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
