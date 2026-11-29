/**
 * The library's providers steps (scripts/library-providers.ts): the stage step packs, locks, admits and composes the
 * packages `distribution/bundled-providers.json` lists into the staging directory `.lib-build/` before the library's
 * tsup build, and the place step copies the staged providers directory and the library's two CommonJS files into
 * `dist/` after it.
 *
 * Every planted package lives in a planted root under the system's temporary directory, never under the repository's
 * packages/: the isolation ratchet counts any `packages/provider-<id>/` directory there as an engine. A planted
 * package's build is a fixed script the test writes, run by Node.js on PATH, and its manifest and entry are the session
 * fixture's (tests/helpers/package-session-fixture.ts), so the stage step admits it through Studio's own boot
 * admission. Each package has its own name and engine id, since the loader's registry keeps every package a process
 * admitted. Paths are compared by real path, since macOS reaches the temporary directory through `/var`, a link to
 * `/private/var`. No file mode is asserted, so every step is reached alike on Linux, macOS and Windows.
 */
import { afterAll, describe, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { MANIFEST_FILE_NAME } from "@/lib/provider-host/provider-artifact";
import { readProvidersLock } from "@/lib/provider-host/providers-lock";
import { LOCK_FILE_NAME } from "@/lib/provider-host/providers-lock-format";
import { packageRow } from "../../helpers/package-catalog";
import { type SessionPackage, sessionPackageFiles } from "../../helpers/package-session-fixture";
import { plantedRoot, removePlantedRoot } from "../../helpers/planted-package";
import {
  lockEntryOf,
  removeScratch,
  scratchDirectory,
  writeArtifact,
  writeLock,
} from "../../helpers/provider-artifacts";
import { BUNDLED_LIST, PROVIDER_GRANTS } from "../../../scripts/bundled-providers";
import { packProviders } from "../../../scripts/providers-pack";
import {
  LIBRARY_COMMONJS_FILES,
  PACKAGE_ENGINES_MODULE,
  placeLibraryProviders,
  STAGING_DIRECTORY,
  stageLibraryProviders,
} from "../../../scripts/library-providers";

const scratch = scratchDirectory("libredb-library-providers-test-");
const roots: string[] = [];
let counter = 0;

afterAll(() => {
  removeScratch(scratch);
  for (const root of roots) removePlantedRoot(root);
});

/** A new empty directory under the scratch root, outside every planted root. */
function fresh(label: string): string {
  counter += 1;
  const directory = path.join(scratch, `${label}-${counter}`);
  fs.mkdirSync(directory, { recursive: true });
  return directory;
}

/**
 * A planted root holding `files`, its node_modules a link to the repository's install when `link`; its real path. Its
 * reviewed grants file is an empty list unless `files` holds one.
 */
function root(files: Readonly<Record<string, string>>, link = true): string {
  const planted = fs.realpathSync.native(
    plantedRoot({ copy: [], workspaces: true, files: { [PROVIDER_GRANTS]: "[]\n", ...files }, linkNodeModules: link }),
  );
  roots.push(planted);
  return planted;
}

/** The list text naming `packages`. */
function list(packages: readonly string[]): string {
  return `${JSON.stringify({ packages }, null, 2)}\n`;
}

/**
 * The files of the provider package `packages/<directory>/` named `name`, holding `manifest` as its
 * libredb-provider.json, whose `node build.mjs` writes `entry` as `dist/index.mjs` into `--outdir`.
 */
function plantedPackage(directory: string, name: string, manifest: string, entry: string): Record<string, string> {
  const build = [
    'import { mkdirSync, writeFileSync } from "node:fs";',
    'import path from "node:path";',
    'const outdir = process.argv[process.argv.indexOf("--outdir") + 1];',
    'mkdirSync(path.join(outdir, "dist"), { recursive: true });',
    `writeFileSync(path.join(outdir, "dist", "index.mjs"), ${JSON.stringify(entry)});`,
    "",
  ].join("\n");
  return {
    [`packages/${directory}/package.json`]: `${JSON.stringify(
      { name, version: "1.0.0", private: true, type: "module", scripts: { build: "node build.mjs" } },
      null,
      2,
    )}\n`,
    [`packages/${directory}/${MANIFEST_FILE_NAME}`]: manifest,
    [`packages/${directory}/build.mjs`]: build,
  };
}

/** A planted session package's files as the stage step packs them. */
function sessionPackage(directory: string, pkg: SessionPackage): Record<string, string> {
  const files = sessionPackageFiles(pkg);
  return plantedPackage(directory, pkg.name, files[MANIFEST_FILE_NAME] ?? "", files["dist/index.mjs"] ?? "");
}

/** The options the stage step takes for the planted root `repositoryRoot`. */
function options(repositoryRoot: string) {
  return { repositoryRoot, temporaryRoot: fresh("temporary"), environment: process.env };
}

/** The console's lines while `run` runs, every stream together, and what `run` answered. */
async function captured<T>(run: () => Promise<T> | T): Promise<{ answer: T; lines: string[] }> {
  const lines: string[] = [];
  const spies = (["error", "log", "warn", "info"] as const).map((method) =>
    spyOn(console, method).mockImplementation((...args: unknown[]) => {
      lines.push(args.map(String).join(" "));
    }),
  );
  try {
    return { answer: await run(), lines };
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
}

/** One engine the staged data module exports: its id, its client facts and the grants the browser reads. */
interface StagedEngine {
  readonly id: string;
  readonly client: unknown;
  readonly grants: { readonly agentExecution: boolean };
}

/** The engines the staged data module of `repositoryRoot` exports. */
async function stagedEngines(repositoryRoot: string): Promise<readonly StagedEngine[]> {
  const file = path.join(repositoryRoot, STAGING_DIRECTORY, PACKAGE_ENGINES_MODULE);
  const imported = (await import(pathToFileURL(file).href)) as {
    LIBRARY_PACKAGE_ENGINES: readonly StagedEngine[];
  };
  return imported.LIBRARY_PACKAGE_ENGINES;
}

describe("the library's stage step", () => {
  test("the stage step packs, locks, admits and composes the listed packages into the staging directory", async () => {
    const pkg: SessionPackage = {
      name: "@acme/provider-staged",
      engine: "acmestaged",
      edit: (engine) => {
        (engine as Record<string, unknown>).displayName = "Acme Staged";
      },
    };
    const planted = root({
      ...sessionPackage("provider-staged", pkg),
      [BUNDLED_LIST]: list(["packages/provider-staged"]),
      [`${STAGING_DIRECTORY}/stale.txt`]: "left by an earlier run\n",
    });
    const { answer, lines } = await captured(() => stageLibraryProviders(options(planted)));
    expect({ refusals: answer.refusals, lines: answer.refusals.length > 0 ? lines : [] }).toEqual({
      refusals: [],
      lines: [],
    });
    const staging = path.join(planted, STAGING_DIRECTORY);
    // A stale staging directory from an earlier run is replaced as a whole.
    expect(fs.readdirSync(staging).sort()).toEqual([PACKAGE_ENGINES_MODULE, "providers"]);
    const lock = readProvidersLock(path.join(staging, "providers"), []);
    if (!lock.read) throw new Error(lock.refusal.sentence);
    expect(lock.packages.map((entry) => [entry.name, entry.version, entry.verified, entry.engines])).toEqual([
      ["@acme/provider-staged", "1.0.0", true, ["acmestaged"]],
    ]);
    const engines = await stagedEngines(planted);
    expect(engines.map(({ id }) => id)).toEqual(["acmestaged"]);
    expect(JSON.stringify(engines[0]?.client)).toContain('"Acme Staged"');
    expect(Object.isFrozen(engines)).toBe(true);
    expect(Object.isFrozen(engines[0]?.client)).toBe(true);
    const text = fs.readFileSync(path.join(staging, PACKAGE_ENGINES_MODULE), "utf8");
    expect(text.startsWith("// Written by `bun scripts/library-providers.ts stage`")).toBe(true);

    // An empty list stages an empty lock and no engine.
    const empty = root({ [BUNDLED_LIST]: list([]) });
    const emptyAnswer = await captured(() => stageLibraryProviders(options(empty)));
    expect(emptyAnswer.answer.refusals).toEqual([]);
    const emptyLock = readProvidersLock(path.join(empty, STAGING_DIRECTORY, "providers"), []);
    expect(emptyLock.read && emptyLock.packages).toEqual([]);
    expect(await stagedEngines(empty)).toEqual([]);
  }, 120_000);

  test("the staged engines carry the grants of the bundled lock", async () => {
    const pkg: SessionPackage = { name: "@acme/provider-stagedgrant", engine: "acmestagedgrant" };
    const planted = root({
      ...sessionPackage("provider-stagedgrant", pkg),
      [BUNDLED_LIST]: list(["packages/provider-stagedgrant"]),
    });
    // The reviewed row keys the package's pack, as a reviewer keys it from the key command's answer.
    const packed = packProviders({
      repositoryRoot: planted,
      out: fresh("digest-out"),
      packageDirectories: [path.join(planted, "packages", "provider-stagedgrant")],
      temporaryRoot: fresh("digest-temporary"),
      environment: process.env,
    });
    const [artifact] = packed.packed;
    if (artifact === undefined) throw new Error(packed.refusals.join("\n"));
    const row = packageRow({ name: pkg.name, version: "1.0.0", digest: artifact.digest }, pkg.engine, {
      agentExecution: true,
    });
    fs.writeFileSync(path.join(planted, ...PROVIDER_GRANTS.split("/")), `${JSON.stringify([row], null, 2)}\n`);

    const { answer } = await captured(() => stageLibraryProviders(options(planted)));
    expect(answer.refusals).toEqual([]);
    const engines = await stagedEngines(planted);
    expect(engines.map(({ id, grants }) => [id, grants.agentExecution])).toEqual([[pkg.engine, true]]);
  }, 120_000);

  test("a listed package admission refuses stops the stage step by name and stages nothing", async () => {
    const manifest = `${JSON.stringify({ engines: [{ id: "acmerefused" }], runtime: { entry: "dist/index.mjs" } }, null, 2)}\n`;
    const planted = root({
      ...plantedPackage("provider-refused", "@acme/provider-refused", manifest, "export default {};\n"),
      [BUNDLED_LIST]: list(["packages/provider-refused"]),
    });
    const { answer } = await captured(() => stageLibraryProviders(options(planted)));
    expect(answer.refusals).toHaveLength(1);
    expect(answer.refusals[0]).toContain("@acme/provider-refused 1.0.0");
    expect(answer.refusals[0]).toContain("PROVIDER_SCHEMA_INVALID");
    expect(fs.existsSync(path.join(planted, STAGING_DIRECTORY))).toBe(false);

    // A list the bundled step refuses stops the step the same way.
    const unlisted = root({ [BUNDLED_LIST]: list(["packages/provider-absent"]) }, false);
    const unlistedAnswer = await captured(() => stageLibraryProviders(options(unlisted)));
    expect(unlistedAnswer.answer.refusals).toEqual([
      `bundled-providers: ${path.join(unlisted, ...BUNDLED_LIST.split("/"))}: the entry "packages/provider-absent" is not a provider package of the repository`,
    ]);
    expect(fs.existsSync(path.join(unlisted, STAGING_DIRECTORY))).toBe(false);
  }, 120_000);
});

describe("the library's place step", () => {
  test("the place step copies the staged providers directory and the library's CommonJS files into dist, and refuses a missing stage by name", () => {
    const commonJs = Object.fromEntries(
      LIBRARY_COMMONJS_FILES.map(({ source }) => [source, `// ${source}\nmodule.exports = {};\n`]),
    );
    const planted = root({ ...commonJs, "dist/index.mjs": "export {};\n" }, false);
    const dist = path.join(planted, "dist");

    // Nothing staged: refused by name, nothing placed.
    expect(placeLibraryProviders(planted).refusals).toEqual([
      `library-providers: ${path.join(planted, STAGING_DIRECTORY, "providers")}: the staged providers directory is missing; run \`bun scripts/library-providers.ts stage\` before the library's build`,
    ]);
    expect(fs.readdirSync(dist)).toEqual(["index.mjs"]);

    const staged = path.join(planted, STAGING_DIRECTORY, "providers");
    const fixture = { name: "@acme/provider-placed", version: "1.0.0", engines: ["acmeplaced"] };
    writeArtifact(staged, fixture);
    writeLock(staged, [lockEntryOf(staged, fixture)]);
    expect(placeLibraryProviders(planted).refusals).toEqual([]);
    expect(fs.readdirSync(dist).sort()).toEqual(
      ["index.mjs", "providers", ...LIBRARY_COMMONJS_FILES.map(({ placed }) => placed)].sort(),
    );
    for (const { source, placed } of LIBRARY_COMMONJS_FILES) {
      expect(fs.readFileSync(path.join(dist, placed), "utf8")).toBe(commonJs[source] ?? "");
    }
    const lock = readProvidersLock(path.join(dist, "providers"), []);
    expect(lock.read && lock.packages.map((entry) => [entry.name, entry.verified])).toEqual([
      ["@acme/provider-placed", true],
    ]);
    expect(fs.existsSync(path.join(dist, "providers", LOCK_FILE_NAME))).toBe(true);

    // A second place over the same dist replaces its own destinations as a whole: tsup's clean empties dist's files
    // and leaves their directories, and nothing but this step writes them.
    fs.writeFileSync(path.join(dist, "providers", "stale.txt"), "left by an earlier build\n");
    expect(placeLibraryProviders(planted).refusals).toEqual([]);
    expect(fs.readdirSync(path.join(dist, "providers")).sort()).toEqual(["@acme", LOCK_FILE_NAME]);

    // A placed lock that does not verify is refused by its package.
    const broken = root({ ...commonJs, "dist/index.mjs": "export {};\n" }, false);
    const brokenStaged = path.join(broken, STAGING_DIRECTORY, "providers");
    writeArtifact(brokenStaged, fixture);
    writeLock(brokenStaged, [lockEntryOf(brokenStaged, fixture)]);
    fs.appendFileSync(
      path.join(brokenStaged, "@acme", "provider-placed", "1.0.0", "dist", "index.mjs"),
      "// changed\n",
    );
    const refusals = placeLibraryProviders(broken).refusals;
    expect(refusals).toHaveLength(1);
    expect(refusals[0]).toStartWith(`library-providers: ${path.join(broken, "dist", "providers")}: `);
    expect(refusals[0]).toContain("@acme/provider-placed 1.0.0");
  });
});
