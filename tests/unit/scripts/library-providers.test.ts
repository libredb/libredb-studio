/**
 * The library's providers steps (scripts/library-providers.ts): the stage step installs, places, locks, admits and
 * composes the packages `distribution/bundled/package.json` lists into the staging directory `.lib-build/` before the
 * library's tsup build, with the module listing each package it admitted as a literal import of its staged entry, and
 * the place step copies the staged providers directory alone into `dist/` after it.
 *
 * Every planted root lives under the system's temporary directory and holds the list's files alone; the bundled step's
 * install writes a planted installed set (tests/helpers/planted-install.ts), whose manifests and entries are the
 * session fixture's (tests/helpers/package-session-fixture.ts), so the stage step admits it through Studio's own boot
 * admission. Each package has its own name and engine id, since the loader's
 * registry keeps every package a process admitted. Paths are compared by real path, since macOS reaches the temporary
 * directory through `/var`, a link to `/private/var`. No file mode is asserted, so every step is reached alike on
 * Linux, macOS and Windows.
 */
import { afterAll, describe, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { ComposedPackage } from "@/lib/provider-host/composed-admission";
import { MANIFEST_FILE_NAME } from "@/lib/provider-host/provider-artifact";
import { readProvidersLock } from "@/lib/provider-host/providers-lock";
import { LOCK_FILE_NAME } from "@/lib/provider-host/providers-lock-format";
import { manifestGrants, packageRow } from "../../helpers/package-catalog";
import type { SessionPackage } from "../../helpers/package-session-fixture";
import { plantedBundledList } from "../../helpers/planted-bundled-list";
import {
  installedTree,
  type PlantedNative,
  type PlantedProvider,
  plantedInstall,
  writeTree,
} from "../../helpers/planted-install";
import {
  lockEntryOf,
  removeScratch,
  scratchDirectory,
  writeArtifact,
  writeLock,
} from "../../helpers/provider-artifacts";
import { installFlags } from "../../../scripts/bundled-providers";
import { BUNDLED_LIST } from "../../../scripts/bundled-set.mjs";
import { moduleSpecifiers } from "../../../scripts/check-lib-load.mjs";
import {
  BUNDLED_PACKAGES_MODULE,
  LIBRARY_INSTALL_TARGETS,
  PACKAGE_ENGINES_MODULE,
  placeLibraryProviders,
  STAGING_DIRECTORY,
  stageLibraryProviders,
} from "../../../scripts/library-providers";

const scratch = scratchDirectory("libredb-library-providers-test-");
let counter = 0;

afterAll(() => {
  removeScratch(scratch);
});

/** A new empty directory under the scratch root, outside every planted root. */
function fresh(label: string): string {
  counter += 1;
  const directory = path.join(scratch, `${label}-${counter}`);
  fs.mkdirSync(directory, { recursive: true });
  return directory;
}

/** A planted root holding `files`; its real path. */
function root(files: Readonly<Record<string, string>>): string {
  const planted = fs.realpathSync.native(fresh("root"));
  writeTree(planted, files);
  return planted;
}

/** The planted root listing `packages`, with `files` beside the list. */
function listed(packages: readonly PlantedProvider[], files: Readonly<Record<string, string>> = {}): string {
  return root({ ...plantedBundledList(packages.map(({ name }) => name)), ...files });
}

/** The options the stage step takes for the planted root `repositoryRoot`, its install writing `tree`. */
function options(repositoryRoot: string, tree: Readonly<Record<string, string>>, calls: (readonly string[])[] = []) {
  return {
    repositoryRoot,
    temporaryRoot: fresh("temporary"),
    environment: process.env,
    install: plantedInstall(tree, calls),
  };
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

/** The packages the staged composed module of `repositoryRoot` exports. */
async function stagedPackages(repositoryRoot: string): Promise<readonly ComposedPackage[]> {
  const file = path.join(repositoryRoot, STAGING_DIRECTORY, BUNDLED_PACKAGES_MODULE);
  const imported = (await import(pathToFileURL(file).href)) as {
    LIBRARY_BUNDLED_PACKAGES: readonly ComposedPackage[];
  };
  return imported.LIBRARY_BUNDLED_PACKAGES;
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
      name: "@libredb/provider-staged",
      engine: "acmestaged",
      edit: (engine) => {
        (engine as Record<string, unknown>).displayName = "Acme Staged";
      },
    };
    const planted = listed([pkg], { [`${STAGING_DIRECTORY}/stale.txt`]: "left by an earlier run\n" });
    const { answer, lines } = await captured(() => stageLibraryProviders(options(planted, installedTree(pkg))));
    expect({ refusals: answer.refusals, lines: answer.refusals.length > 0 ? lines : [] }).toEqual({
      refusals: [],
      lines: [],
    });
    const staging = path.join(planted, STAGING_DIRECTORY);
    // A stale staging directory from an earlier run is replaced as a whole.
    expect(fs.readdirSync(staging).sort()).toEqual([BUNDLED_PACKAGES_MODULE, PACKAGE_ENGINES_MODULE, "providers"]);
    const lock = readProvidersLock(path.join(staging, "providers"), []);
    if (!lock.read) throw new Error(lock.refusal.sentence);
    expect(lock.packages.map((entry) => [entry.name, entry.version, entry.verified, entry.engines])).toEqual([
      ["@libredb/provider-staged", "1.0.0", true, ["acmestaged"]],
    ]);
    const engines = await stagedEngines(planted);
    expect(engines.map(({ id }) => id)).toEqual(["acmestaged"]);
    expect(JSON.stringify(engines[0]?.client)).toContain('"Acme Staged"');
    expect(Object.isFrozen(engines)).toBe(true);
    expect(Object.isFrozen(engines[0]?.client)).toBe(true);
    const text = fs.readFileSync(path.join(staging, PACKAGE_ENGINES_MODULE), "utf8");
    expect(text.startsWith("// Written by `bun scripts/library-providers.ts stage`")).toBe(true);

    // An empty list stages an empty lock and no engine.
    const empty = listed([]);
    const emptyAnswer = await captured(() => stageLibraryProviders(options(empty, {})));
    expect(emptyAnswer.answer.refusals).toEqual([]);
    const emptyLock = readProvidersLock(path.join(empty, STAGING_DIRECTORY, "providers"), []);
    expect(emptyLock.read && emptyLock.packages).toEqual([]);
    expect(await stagedEngines(empty)).toEqual([]);
  }, 120_000);

  test("the stage step writes each admitted package's name, version, digest, engines and manifest and a literal import of its staged entry", async () => {
    const pkg: SessionPackage = { name: "@libredb/provider-composed", engine: "acmecomposed" };
    const planted = listed([pkg]);
    const { answer, lines } = await captured(() => stageLibraryProviders(options(planted, installedTree(pkg))));
    expect({ refusals: answer.refusals, lines: answer.refusals.length > 0 ? lines : [] }).toEqual({
      refusals: [],
      lines: [],
    });
    const providers = path.join(planted, STAGING_DIRECTORY, "providers");
    const lock = readProvidersLock(providers, []);
    if (!lock.read) throw new Error(lock.refusal.sentence);
    const staged = path.join(providers, "@libredb", "provider-composed", "1.0.0");
    const manifest = JSON.parse(fs.readFileSync(path.join(staged, MANIFEST_FILE_NAME), "utf8"));
    const packages = await stagedPackages(planted);
    expect(
      packages.map(({ name, version, digest, engines, manifest: composed }) => ({
        name,
        version,
        digest,
        engines,
        manifest: composed,
      })),
    ).toEqual(
      lock.packages.map((pkg) => {
        if (!pkg.verified) throw new Error(pkg.refusal.sentence);
        return { name: pkg.name, version: pkg.version, digest: pkg.digest, engines: pkg.engines, manifest };
      }),
    );
    expect(Object.isFrozen(packages)).toBe(true);
    expect(Object.isFrozen(packages[0]?.manifest)).toBe(true);
    // Its load imports the staged entry: the namespace answers the record the staged entry exports.
    const namespace = (await packages[0]?.load()) as { default: { manifest: unknown } };
    expect(namespace.default.manifest).toEqual(manifest);
    const staging = path.join(planted, STAGING_DIRECTORY);
    expect(fs.readFileSync(path.join(staging, BUNDLED_PACKAGES_MODULE), "utf8")).toStartWith(
      "// Written by `bun scripts/library-providers.ts stage`",
    );

    // An empty list writes an empty list.
    const empty = listed([]);
    expect((await captured(() => stageLibraryProviders(options(empty, {})))).answer.refusals).toEqual([]);
    expect(await stagedPackages(empty)).toEqual([]);
  }, 120_000);

  test("every import the composed module holds is a staged providers path of an admitted package", async () => {
    const first: SessionPackage = { name: "@libredb/provider-imported", engine: "acmeimported" };
    const second: SessionPackage = { name: "@libredb/provider-imported-plain", engine: "acmeimportedplain" };
    const planted = listed([first, second]);
    const { answer } = await captured(() => stageLibraryProviders(options(planted, installedTree(first, second))));
    expect(answer.refusals).toEqual([]);
    const text = fs.readFileSync(path.join(planted, STAGING_DIRECTORY, BUNDLED_PACKAGES_MODULE), "utf8");
    expect(await moduleSpecifiers(text, BUNDLED_PACKAGES_MODULE)).toEqual({
      specifiers: [
        "./providers/@libredb/provider-imported/1.0.0/dist/index.mjs",
        "./providers/@libredb/provider-imported-plain/1.0.0/dist/index.mjs",
      ],
      computed: [],
    });
  }, 120_000);

  test("the staged engines carry the grants of each bundled package's manifest", async () => {
    const pkg: SessionPackage = {
      name: "@libredb/provider-stagedgrant",
      engine: "acmestagedgrant",
      edit: (engine) => {
        const key = { name: "@libredb/provider-stagedgrant", version: "1.0.0", digest: "" };
        const { grants } = packageRow(key, "acmestagedgrant", { agentExecution: true });
        (engine as Record<string, unknown>).grants = { grants: manifestGrants(grants) };
      },
    };
    // The planted root holds no grants file: the grant is the manifest's, keyed by nothing committed.
    const planted = listed([pkg]);

    const { answer } = await captured(() => stageLibraryProviders(options(planted, installedTree(pkg))));
    expect(answer.refusals).toEqual([]);
    const engines = await stagedEngines(planted);
    expect(engines.map(({ id, grants }) => [id, grants.agentExecution])).toEqual([[pkg.engine, true]]);
  }, 120_000);

  test("a listed package admission refuses stops the stage step by name and stages nothing", async () => {
    const pkg: PlantedProvider = {
      name: "@libredb/provider-refused",
      engine: "acmerefused",
      extra: { "dist/types.d.ts": "export {};\n" },
    };
    const planted = listed([pkg]);
    const { answer } = await captured(() => stageLibraryProviders(options(planted, installedTree(pkg))));
    expect(answer.refusals).toEqual([
      "bundled-providers: the listed package @libredb/provider-refused 1.0.0 is refused by the server's admission with PROVIDER_MODULE_FORMAT, as logged above",
    ]);
    expect(fs.existsSync(path.join(planted, STAGING_DIRECTORY))).toBe(false);

    // A list the bundled step refuses stops the step the same way.
    const unlisted = root({ ...plantedBundledList(["@libredb/provider-absent"]) });
    const unlistedAnswer = await captured(() => stageLibraryProviders(options(unlisted, {})));
    expect(unlistedAnswer.answer.refusals).toEqual([
      "bundled-providers: @libredb/provider-absent 1.0.0: the install holds no package of that name",
    ]);
    expect(fs.existsSync(path.join(unlisted, STAGING_DIRECTORY))).toBe(false);
    expect(BUNDLED_LIST).toBe("distribution/bundled/package.json");
  }, 120_000);

  test("the library's install fetches the Linux x64 glibc and musl native packages, and the stage keeps every addon it installed", async () => {
    // The targets a library built on a Linux x64 host shipped while the step packed the workspace: DuckDB's glibc and
    // musl bindings, each its own native package, measured on main 13f98e4b7 (2026-12-12).
    expect(LIBRARY_INSTALL_TARGETS).toEqual(["linux-x64-glibc", "linux-x64-musl"]);
    const bindings: PlantedNative[] = ["glibc", "musl"].map((libc) => ({
      package: `@acme/bindings-linux-x64-${libc}`,
      version: "1.0.0",
      targets: [
        {
          os: "linux",
          cpu: "x64",
          libc,
          file: `dist/acme/linux-x64-${libc}/acme.node`,
          libraries: [`dist/acme/linux-x64-${libc}/libacme.so`],
        },
      ],
    }));
    const everyPlatform: PlantedNative = {
      package: "acme-every-platform",
      version: "1.0.0",
      targets: [
        { os: "darwin", cpu: "arm64", file: "dist/every/acme.darwin-arm64.node" },
        { os: "win32", cpu: "x64", file: "dist/every/acme.win32-x64.node" },
      ],
    };
    const pkg: PlantedProvider = {
      name: "@libredb/provider-bound",
      engine: "acmebound",
      natives: [...bindings, everyPlatform],
    };
    const planted = listed([pkg]);
    const calls: (readonly string[])[] = [];
    const { answer } = await captured(() => stageLibraryProviders(options(planted, installedTree(pkg), calls)));
    expect(answer.refusals).toEqual([]);
    expect(calls).toEqual([installFlags(LIBRARY_INSTALL_TARGETS)]);
    expect(calls[0]).toEqual(["--os=linux", "--cpu=x64", "--libc=*"]);
    const lock = readProvidersLock(path.join(planted, STAGING_DIRECTORY, "providers"), []);
    if (!lock.read) throw new Error(lock.refusal.sentence);
    const [bound] = lock.packages;
    if (bound === undefined || !bound.verified) throw new Error("the bound package is not verified");
    expect(
      bound.files
        .map((file) => file.path)
        .filter((file) => file.startsWith("dist/acme/") || file.startsWith("dist/every/")),
    ).toEqual([
      "dist/acme/linux-x64-glibc/acme.node",
      "dist/acme/linux-x64-glibc/libacme.so",
      "dist/acme/linux-x64-musl/acme.node",
      "dist/acme/linux-x64-musl/libacme.so",
      "dist/every/acme.darwin-arm64.node",
      "dist/every/acme.win32-x64.node",
    ]);
  }, 120_000);
});

describe("the library's place step", () => {
  test("the place step copies the staged providers directory and nothing else, and refuses a missing stage by name", () => {
    const planted = root({ "dist/index.mjs": "export {};\n" });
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
    expect(fs.readdirSync(dist).sort()).toEqual(["index.mjs", "providers"]);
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
    const broken = root({ "dist/index.mjs": "export {};\n" });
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
