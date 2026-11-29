#!/usr/bin/env bun
/**
 * The library's providers steps: the published library `@libredb/studio` ships the provider packages
 * `distribution/bundled-providers.json` lists as a bundled providers directory in its dist, with its lock, and its
 * browser catalog lists their engines as declared data composed at build time (docs/providers/CONTRACT.md, clause
 * C-106). `build:lib` runs `stage` before tsup and `place` after it.
 *
 * `stage` (`stageLibraryProviders`) writes the staging directory `.lib-build/` at the repository's root, which no other
 * step writes and git ignores:
 * 1. removes `.lib-build/` if present and makes it again; it touches no other path of the repository;
 * 2. runs the bundled step (`buildBundledProviders`, scripts/bundled-providers.ts) into a new directory under the
 *    temporary root, since that step writes nothing inside the repository, copies the result to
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
 *    src/workspace/library-package-engines.ts (tsup.config.ts, `library-build-inputs`).
 *
 * `place` (`placeLibraryProviders`) copies `.lib-build/providers` to `dist/providers`, and each of
 * `LIBRARY_COMMONJS_FILES` to its place at the root of `dist/`: the provider loader and the anchor that names the
 * bundled providers directory beside it, which the library's chunks load as external files, so a process holds one
 * loader registry whichever format a host loads. It refuses by name a missing source and a missing `dist/`, copying
 * nothing then; it replaces each destination as a whole, since only this step writes them and tsup's clean, which
 * removes dist's files, leaves their emptied directories behind; and it reads `dist/providers` back with the bundled
 * lock's own read (`readBundledProvidersLock`), refusing a lock that holds a grant and any package the read does not
 * verify.
 *
 * The command answers 0 when nothing was refused and 1 when anything was, every refusal printed on standard error; 2
 * for any command line but `stage` or `place`. It runs under Bun, since the bundled step's pack runs each package's
 * build with Bun.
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
import { readBundledProvidersLock } from "../src/lib/provider-host/providers-lock";
import { gateHoldsGrammar } from "../src/lib/sql/dangerous-query";
import { buildBundledProviders } from "./bundled-providers";

/** The staging directory, relative to the repository's root. */
export const STAGING_DIRECTORY = ".lib-build";

/** The data module the stage step writes into the staging directory. */
export const PACKAGE_ENGINES_MODULE = "library-package-engines.mjs";

/** The providers directory, in the staging directory and in `dist/` alike. */
const PROVIDERS = "providers";

/**
 * The library's CommonJS files the place step copies into `dist/`: each source, relative to the repository's root,
 * and the name it is placed under at the root of `dist/`, the external path the library's chunks load it by.
 */
export const LIBRARY_COMMONJS_FILES: readonly { readonly source: string; readonly placed: string }[] = Object.freeze([
  Object.freeze({ source: "src/lib/provider-loader/index.cjs", placed: "provider-loader.cjs" }),
  Object.freeze({
    source: "src/lib/provider-host/library-providers-directory.cjs",
    placed: "library-providers-directory.cjs",
  }),
]);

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
  /** An existing directory outside the repository, where the bundled step writes and the pack step builds. */
  readonly temporaryRoot: string;
  /** The caller's environment, handed to the pack step. */
  readonly environment: Readonly<Record<string, string | undefined>>;
}

/**
 * The browser's facts of the engines the admitted packages `admitted` serve: the server's composition against
 * `register`, only the records a package serves, in catalog order, each as `clientCatalogOf` composes it under the
 * browser's held-grammar test, with no agent rail words.
 */
export function libraryPackageEnginesOf(
  admitted: readonly AdmittedForCatalog[],
  register: Parameters<typeof composeServerCatalog>[2],
): readonly ClientEngine[] {
  const catalog = composeServerCatalog(admitted, [], register);
  const served = new Map<string, EngineRecord>(
    [...catalog.engines].filter(([, record]) => record.source.package !== null),
  );
  return clientCatalogOf(served, new Map(), gateHoldsGrammar, () => null).engines;
}

/** The text of the data module exporting `engines` as `LIBRARY_PACKAGE_ENGINES`, deep-frozen. */
export function libraryPackageEnginesText(engines: readonly ClientEngine[]): string {
  return [
    "// Written by `bun scripts/library-providers.ts stage` from the packages distribution/bundled-providers.json lists,",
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

/** Stages the listed packages and their composed engines into `.lib-build/`; see the module's docblock. */
export async function stageLibraryProviders(options: StageOptions): Promise<StepResult> {
  const staging = path.join(options.repositoryRoot, STAGING_DIRECTORY);
  fs.rmSync(staging, { recursive: true, force: true });
  fs.mkdirSync(staging);
  const refusals = await stageInto(staging, options);
  if (refusals.length > 0) fs.rmSync(staging, { recursive: true, force: true });
  return { refusals };
}

/** Steps 2 to 6 of the module's docblock, into the made staging directory `staging`. */
async function stageInto(staging: string, options: StageOptions): Promise<readonly string[]> {
  const providers = path.join(staging, PROVIDERS);
  const bundled = fs.mkdtempSync(path.join(options.temporaryRoot, "libredb-library-providers-"));
  try {
    const { refusals } = buildBundledProviders({
      repositoryRoot: options.repositoryRoot,
      out: bundled,
      temporaryRoot: options.temporaryRoot,
      environment: options.environment,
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
  return [];
}

/** Copies the staged providers directory and the library's CommonJS files into `dist/`; see the module's docblock. */
export function placeLibraryProviders(repositoryRoot: string): StepResult {
  const dist = path.join(repositoryRoot, "dist");
  const staged = path.join(repositoryRoot, STAGING_DIRECTORY, PROVIDERS);
  const copies = [
    { source: staged, destination: path.join(dist, PROVIDERS) },
    ...LIBRARY_COMMONJS_FILES.map(({ source, placed }) => ({
      source: path.join(repositoryRoot, ...source.split("/")),
      destination: path.join(dist, placed),
    })),
  ];
  const refusals: string[] = [];
  if (!fs.existsSync(staged)) {
    refusals.push(
      `${PREFIX}: ${staged}: the staged providers directory is missing; run \`bun scripts/library-providers.ts stage\` before the library's build`,
    );
  }
  for (const { source } of copies.slice(1)) {
    if (!fs.existsSync(source)) refusals.push(`${PREFIX}: ${source}: the library's CommonJS file is missing`);
  }
  if (!fs.existsSync(dist)) {
    refusals.push(`${PREFIX}: ${dist}: the library's dist is missing; the place step runs after tsup`);
  }
  if (refusals.length > 0) return { refusals };
  for (const { source, destination } of copies) {
    fs.rmSync(destination, { recursive: true, force: true });
    fs.cpSync(source, destination, { recursive: true });
  }
  const lock = readBundledProvidersLock(path.join(dist, PROVIDERS));
  if (!lock.read) return { refusals: [`${PREFIX}: ${lock.refusal.sentence}`] };
  return {
    refusals: lock.packages.flatMap((pkg) =>
      pkg.verified ? [] : [`${PREFIX}: ${path.join(dist, PROVIDERS)}: ${pkg.refusal.sentence}`],
    ),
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
        })
      : placeLibraryProviders(repositoryRoot);
  for (const refusal of refusals) console.error(refusal);
  return refusals.length > 0 ? 1 : 0;
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
