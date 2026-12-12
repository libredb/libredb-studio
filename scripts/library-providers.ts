#!/usr/bin/env bun
/**
 * The library's providers steps: the published library `@libredb/studio` carries the provider packages
 * `distribution/bundled/package.json` lists, composed into its build: its providers entry admits them from a module
 * the build wrote (src/lib/provider-host/composed-admission.ts), each package's entry imported by a literal path under
 * its dist's `providers/`, and its browser catalog lists their engines as declared data composed at build time.
 * `build:lib` runs `stage` before tsup and `place` after it.
 *
 * `stage` (`stageLibraryProviders`) writes the staging directory `.lib-build/` at the repository's root, which no other
 * step writes and git ignores:
 * 1. removes `.lib-build/` if present and makes it again; it touches no other path of the repository;
 * 2. runs the bundled step (`buildBundledProviders`, scripts/bundled-providers.ts) into a new directory under the
 *    temporary root, since that step writes nothing inside the repository, with its install fetching the native
 *    packages of the targets `LIBRARY_INSTALL_TARGETS` names and keeping every declared native addon the install
 *    holds, since the published library runs on whatever platform installs it, copies the result to
 *    `.lib-build/providers` and removes the temporary directory;
 * 3. admits `.lib-build/providers` as a bundled providers directory through the server's own boot admission
 *    (`bootAdmission`, src/lib/provider-host/boot.ts), against Studio's grant register with each staged package's
 *    manifest grants and the module languages' MCP statement tools, so the build applies every set rule the server's boot applies;
 *    the library's own admission at run time passes no MCP tools, since the published package holds no agent module;
 * 4. stops on a lock refused as a whole or on any listed package refused, answering one sentence per refusal (the
 *    admission logs each package's own sentence before), and removes `.lib-build/`, so nothing is staged;
 * 5. composes the admitted packages' engines for the browser (`libraryPackageEnginesOf`) with the register the
 *    admission answers: the server's composition, only the records a package serves, in catalog order, through
 *    `clientCatalogOf` with no agent rail words, which the library draws none of;
 * 6. writes them as `.lib-build/library-package-engines.mjs` (`libraryPackageEnginesText`), a module exporting
 *    `LIBRARY_PACKAGE_ENGINES` deep-frozen, which the library's tsup build reads in place of
 *    src/workspace/library-package-engines.ts (tsup.config.ts, `library-build-inputs`);
 * 7. writes `.lib-build/library-bundled-packages.mjs` (`libraryBundledPackagesText`), a module exporting
 *    `LIBRARY_BUNDLED_PACKAGES`: for each package the admission admitted, in the lock's package-name order, a frozen
 *    `ComposedPackage` of its lock entry's name, version, digest and engine ids, the JSON value of its staged
 *    `libredb-provider.json`, deep-frozen, and `load`, a literal `import()` of
 *    `./providers/<name>/<version>/<entry>`, its manifest's `runtime.entry` in the staging directory, which the
 *    library's tsup build reads in place of src/lib/provider-host/library-bundled-packages.ts and keeps external, so
 *    each chunk that holds it imports the entry from the dist's `providers/`, where the place step copies it. The
 *    specifier is composed from the lock's data, never from a package name in Studio's code, and only for a package
 *    the admission admitted.
 *
 * `place` (`placeLibraryProviders`) copies `.lib-build/providers` to `dist/providers`, and nothing else. It refuses by
 * name a missing stage and a missing `dist/`, copying nothing then; it replaces the destination as a whole, since only
 * this step writes it and tsup's clean, which removes dist's files, leaves their emptied directories behind; and it
 * reads `dist/providers` back with the bundled lock's own read (`readBundledProvidersLock`), refusing a lock that holds
 * a grant and any package the read does not verify, so the bytes the stage step admitted are the ones dist holds. The
 * packed tarball's copy is read back the same way by `bun run lib:lock` (scripts/check-lib-lock.ts).
 *
 * The command answers 0 when nothing was refused and 1 when anything was, every refusal printed on standard error; 2
 * for any command line but `stage` or `place`. It runs under Bun, since the bundled step's install is Bun's.
 *
 * Run: bun scripts/library-providers.ts stage|place
 */
import * as fs from "node:fs";
import * as os from "node:os";
import path from "node:path";
import type { ClientEngine } from "../src/lib/catalog/client-catalog";
import { clientCatalogOf } from "../src/lib/catalog/client-catalog-of";
import { MODULE_MCP_TOOLS } from "../src/lib/agent/languages/mcp";
import { STUDIO_GRANT_REGISTER } from "../src/lib/db/claim-grants";
import type { EngineRecord } from "../src/lib/db/server-catalog";
import { type AdmittedForCatalog, composeServerCatalog } from "../src/lib/db/server-catalog-compose";
import { bootAdmission, PROVIDER_IMPORT_DEADLINE_MS } from "../src/lib/provider-host/boot";
import { MANIFEST_FILE_NAME } from "../src/lib/provider-host/provider-artifact";
import { readBundledProvidersLock } from "../src/lib/provider-host/providers-lock";
import { type BundledInstall, buildBundledProviders, bunInstall } from "./bundled-providers";

/** The staging directory, relative to the repository's root. */
export const STAGING_DIRECTORY = ".lib-build";

/** The engines module the stage step writes into the staging directory. */
export const PACKAGE_ENGINES_MODULE = "library-package-engines.mjs";

/** The module listing the packages the stage step admitted, which the stage step writes into the staging directory. */
export const BUNDLED_PACKAGES_MODULE = "library-bundled-packages.mjs";

/**
 * The native targets whose native packages the library's bundled install fetches, whatever platform builds it: the
 * Linux x64 glibc and musl targets, the ones a library built on a Linux x64 host shipped while the bundled step packed
 * the workspace's packages, whose install held that host's native packages. A package whose one native package carries
 * every platform ships every target with them.
 */
export const LIBRARY_INSTALL_TARGETS: readonly string[] = ["linux-x64-glibc", "linux-x64-musl"];

/** The providers directory, in the staging directory and in `dist/` alike. */
const PROVIDERS = "providers";

const USAGE = "Usage: bun scripts/library-providers.ts stage|place";
const PREFIX = "library-providers";

/** An answer of either step: its refusals, each one sentence; none when it did its work. */
export interface StepResult {
  readonly refusals: readonly string[];
}

/** What the stage step needs. */
export interface StageOptions {
  /** The repository's real path: its list names the packages, and the staging directory is made at its root. */
  readonly repositoryRoot: string;
  /** An existing directory outside the repository, where the bundled step writes and installs. */
  readonly temporaryRoot: string;
  /** The caller's environment, handed to the bundled step. */
  readonly environment: Readonly<Record<string, string | undefined>>;
  /** The bundled step's install; `bunInstall` but in a test. */
  readonly install: BundledInstall;
}

/**
 * The browser's facts of the engines the admitted packages `admitted` serve: the server's composition against
 * `register`, only the records a package serves, in catalog order, each as `clientCatalogOf` composes it, with no
 * agent rail words.
 */
export function libraryPackageEnginesOf(
  admitted: readonly AdmittedForCatalog[],
  register: Parameters<typeof composeServerCatalog>[2],
): readonly ClientEngine[] {
  const catalog = composeServerCatalog(admitted, [], register);
  const served = new Map<string, EngineRecord>(
    [...catalog.engines].filter(([, record]) => record.source.package !== null),
  );
  return clientCatalogOf(served, new Map(), () => null).engines;
}

/** The text of the data module exporting `engines` as `LIBRARY_PACKAGE_ENGINES`, deep-frozen. */
export function libraryPackageEnginesText(engines: readonly ClientEngine[]): string {
  return [
    "// Written by `bun scripts/library-providers.ts stage` from the packages distribution/bundled/package.json lists,",
    "// composed by `libraryPackageEnginesOf`; the library's tsup build reads it (tsup.config.ts, `library-build-inputs`).",
    "// Never edit it: run the stage step.",
    "const deepFrozen = (value) => {",
    '  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {',
    "    for (const member of Object.values(value)) deepFrozen(member);",
    "    Object.freeze(value);",
    "  }",
    "  return value;",
    "};",
    `export const LIBRARY_PACKAGE_ENGINES = deepFrozen(${JSON.stringify(engines, null, 2)});`,
    "",
  ].join("\n");
}

/** A package the stage step admitted, as the composed module lists it: what its lock entry and its staged files give. */
export interface StagedPackage {
  readonly name: string;
  readonly version: string;
  readonly digest: string;
  readonly engines: readonly string[];
  /** The JSON value of its staged `libredb-provider.json`. */
  readonly manifest: unknown;
  /** Its entry, a POSIX path relative to its directory, its manifest's `runtime.entry`. */
  readonly entry: string;
}

/**
 * The text of the module exporting `packages` as `LIBRARY_BUNDLED_PACKAGES`, each a frozen row whose data is
 * deep-frozen and whose `load` is a literal `import()` of its entry under `./providers/`, every value written with
 * `JSON.stringify`.
 */
export function libraryBundledPackagesText(packages: readonly StagedPackage[]): string {
  const rows = packages.map(({ name, version, digest, engines, manifest, entry }) =>
    [
      "  Object.freeze({",
      `    name: ${JSON.stringify(name)},`,
      `    version: ${JSON.stringify(version)},`,
      `    digest: ${JSON.stringify(digest)},`,
      `    engines: deepFrozen(${JSON.stringify(engines)}),`,
      `    manifest: deepFrozen(${JSON.stringify(manifest)}),`,
      `    load: () => import(${JSON.stringify(`./${PROVIDERS}/${name}/${version}/${entry}`)}),`,
      "  }),",
    ].join("\n"),
  );
  return [
    "// Written by `bun scripts/library-providers.ts stage` from the packages its admission admitted; the library's tsup",
    "// build reads it (tsup.config.ts, `library-build-inputs`) and keeps each `./providers/` import external.",
    "// Never edit it: run the stage step.",
    "const deepFrozen = (value) => {",
    '  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {',
    "    for (const member of Object.values(value)) deepFrozen(member);",
    "    Object.freeze(value);",
    "  }",
    "  return value;",
    "};",
    `export const LIBRARY_BUNDLED_PACKAGES = Object.freeze([${rows.length === 0 ? "" : `\n${rows.join("\n")}\n`}]);`,
    "",
  ].join("\n");
}

/** Stages the listed packages and their composed engines into `.lib-build/`; see the module's docblock. */
export async function stageLibraryProviders(options: StageOptions): Promise<StepResult> {
  const staging = path.join(options.repositoryRoot, STAGING_DIRECTORY);
  fs.rmSync(staging, { recursive: true, force: true });
  fs.mkdirSync(staging);
  const refusals = await stageInto(staging, options);
  if (refusals.length > 0) fs.rmSync(staging, { recursive: true, force: true });
  return { refusals };
}

/** Steps 2 to 7 of the module's docblock, into the made staging directory `staging`. */
async function stageInto(staging: string, options: StageOptions): Promise<readonly string[]> {
  const providers = path.join(staging, PROVIDERS);
  const bundled = fs.mkdtempSync(path.join(options.temporaryRoot, "libredb-library-providers-"));
  try {
    const { refusals } = buildBundledProviders({
      repositoryRoot: options.repositoryRoot,
      out: bundled,
      temporaryRoot: options.temporaryRoot,
      environment: options.environment,
      install: options.install,
      installTargets: LIBRARY_INSTALL_TARGETS,
      nativeFiles: "all",
      withoutNative: [],
      variant: undefined,
    });
    if (refusals.length > 0) return refusals;
    fs.cpSync(bundled, providers, { recursive: true });
  } finally {
    fs.rmSync(bundled, { recursive: true, force: true });
  }
  const answer = await bootAdmission(
    { bundled: providers, operator: null },
    PROVIDER_IMPORT_DEADLINE_MS,
    STUDIO_GRANT_REGISTER,
    MODULE_MCP_TOOLS,
  );
  if (!answer.read) return [`${PREFIX}: ${answer.refusal.sentence}`];
  if (answer.refused.length > 0) {
    return answer.refused.map(
      (pkg) =>
        `${PREFIX}: the listed package ${pkg.name} ${pkg.version} is refused with ${pkg.code}, as logged above, so the library's build stages nothing`,
    );
  }
  const engines = libraryPackageEnginesOf(answer.admitted, answer.register);
  fs.writeFileSync(path.join(staging, PACKAGE_ENGINES_MODULE), libraryPackageEnginesText(engines));
  fs.writeFileSync(path.join(staging, BUNDLED_PACKAGES_MODULE), libraryBundledPackagesText(stagedPackages(providers)));
  return [];
}

/**
 * The packages of the staged providers directory `providers`, every one of which the admission admitted, in its lock's
 * order: each lock entry's name, version, digest and engines, and its staged manifest's JSON value and entry.
 *
 * @throws {Error} For a lock the admission read and this read refuses, or a package it does not verify: the staging
 * directory changed under the step.
 */
function stagedPackages(providers: string): StagedPackage[] {
  const lock = readBundledProvidersLock(providers);
  if (!lock.read) throw new Error(`${PREFIX}: ${lock.refusal.sentence}`);
  return lock.packages.map((pkg) => {
    if (!pkg.verified) throw new Error(`${PREFIX}: ${providers}: ${pkg.refusal.sentence}`);
    const manifest = JSON.parse(fs.readFileSync(path.join(pkg.directory, MANIFEST_FILE_NAME), "utf8")) as {
      readonly runtime: { readonly entry: string };
    };
    return {
      name: pkg.name,
      version: pkg.version,
      digest: pkg.digest,
      engines: pkg.engines,
      manifest,
      entry: manifest.runtime.entry,
    };
  });
}

/** Copies the staged providers directory into `dist/`; see the module's docblock. */
export function placeLibraryProviders(repositoryRoot: string): StepResult {
  const dist = path.join(repositoryRoot, "dist");
  const staged = path.join(repositoryRoot, STAGING_DIRECTORY, PROVIDERS);
  const placed = path.join(dist, PROVIDERS);
  const refusals: string[] = [];
  if (!fs.existsSync(staged)) {
    refusals.push(
      `${PREFIX}: ${staged}: the staged providers directory is missing; run \`bun scripts/library-providers.ts stage\` before the library's build`,
    );
  }
  if (!fs.existsSync(dist)) {
    refusals.push(`${PREFIX}: ${dist}: the library's dist is missing; the place step runs after tsup`);
  }
  if (refusals.length > 0) return { refusals };
  fs.rmSync(placed, { recursive: true, force: true });
  fs.cpSync(staged, placed, { recursive: true });
  const lock = readBundledProvidersLock(placed);
  if (!lock.read) return { refusals: [`${PREFIX}: ${lock.refusal.sentence}`] };
  return {
    refusals: lock.packages.flatMap((pkg) => (pkg.verified ? [] : [`${PREFIX}: ${placed}: ${pkg.refusal.sentence}`])),
  };
}

export async function main(argv: readonly string[]): Promise<number> {
  const [step, ...rest] = argv;
  if (rest.length > 0 || (step !== "stage" && step !== "place")) {
    console.error(USAGE);
    return 2;
  }
  const repositoryRoot = fs.realpathSync.native(path.resolve(import.meta.dir, ".."));
  const { refusals } =
    step === "stage"
      ? await stageLibraryProviders({
          repositoryRoot,
          temporaryRoot: fs.realpathSync.native(os.tmpdir()),
          environment: process.env,
          install: bunInstall,
        })
      : placeLibraryProviders(repositoryRoot);
  for (const refusal of refusals) console.error(refusal);
  return refusals.length > 0 ? 1 : 0;
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
