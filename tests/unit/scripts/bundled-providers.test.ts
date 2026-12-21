/**
 * The bundled step (scripts/bundled-providers.ts, `bun scripts/bundled-providers.ts --out <directory>`): it reads the
 * bundled list `distribution/bundled/package.json`, which names provider packages by npm name at exact versions, and
 * the variants file, installs the list's lockfile into a directory of its own, checks the installed tree, places each
 * listed package and its native files into an empty directory outside the repository, keeps and requires the native
 * files of the targets its command line states, locks that directory with the lock command, so the lock a payload
 * ships is written as an operator's is, and admits it with the server's own boot admission. It carries no grant: a
 * bundled package's grants are its own manifest's.
 *
 * Every root is planted under the system's temporary directory, holding the list's files alone: no workspace and no
 * build. The install a case hands the step writes a planted installed tree, `node_modules/<name>/` per package, into
 * the step's install directory, since a unit test reaches no registry; the real install of the committed lockfile is
 * tests/integration/bundled-install.test.ts, and `bunInstall` is run here only where it needs no network. A planted
 * provider package's manifest and entry are the session fixture's (tests/helpers/package-session-fixture.ts), so the
 * step's admission, which runs in a process of its own per step, admits it. Paths are compared by real path, since
 * macOS reaches the temporary directory through `/var`, a link to `/private/var`. No file mode is asserted.
 */
import { afterAll, describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import path from "node:path";
import { MANIFEST_FILE_NAME } from "@/lib/provider-host/provider-artifact";
import { readBundledProvidersLock, readProvidersLock } from "@/lib/provider-host/providers-lock";
import { LOCK_FILE_NAME, serializeProvidersLock } from "@/lib/provider-host/providers-lock-format";
import { manifestGrants, packageRow } from "../../helpers/package-catalog";
import { plantedBundledList } from "../../helpers/planted-bundled-list";
import {
  installedNative,
  installedProvider,
  installedTree,
  type PlantedNative,
  type PlantedProvider,
  type PlantedTarget,
  plantedInstall,
  writeTree,
} from "../../helpers/planted-install";
import { FIXTURE_ENTRY, removeScratch, scratchDirectory } from "../../helpers/provider-artifacts";
import {
  BUNDLED_LIST,
  type BundledInstall,
  buildBundledProviders,
  bundledArguments,
  bundledProviderPackages,
  bunInstall,
  installFlags,
  main,
  type NativeFiles,
} from "../../../scripts/bundled-providers";
import { BUNDLED_LOCKFILE } from "../../../scripts/bundled-set.mjs";

const REPOSITORY_ROOT = fs.realpathSync.native(path.resolve(import.meta.dir, "..", "..", ".."));
const PREFIX = "bundled-providers";
const USAGE =
  "Usage: bun scripts/bundled-providers.ts --out <absolute directory> [--native-target <os>-<cpu>[-<libc>] ... | --no-native-files] [--without-native <package name> ...] [--variant <name>]";

const scratch = fs.realpathSync.native(scratchDirectory("libredb-bundled-providers-test-"));
let counter = 0;

afterAll(() => {
  removeScratch(scratch);
});

/** A new empty directory under the scratch root. */
function fresh(label: string): string {
  counter += 1;
  const directory = path.join(scratch, `${label}-${counter}`);
  fs.mkdirSync(directory, { recursive: true });
  return directory;
}

/** A planted root holding `files`, the list's among them; its real path. */
function root(files: Readonly<Record<string, string>>): string {
  const planted = fresh("root");
  writeTree(planted, files);
  return planted;
}

/** One native package carrying three targets' addons, each of its own base name, as db2-node and oracledb do. */
const NATIVE: PlantedNative = {
  package: "acme-native",
  version: "1.0.0",
  targets: [
    { os: "linux", cpu: "x64", libc: "glibc", file: "dist/native/acme.linux-x64-gnu.node" },
    { os: "linux", cpu: "x64", libc: "musl", file: "dist/native/acme.linux-x64-musl.node" },
    { os: "darwin", cpu: "arm64", file: "dist/native/acme.darwin-arm64.node" },
  ],
};
const NATIVE_TARGETS = NATIVE.targets;

/** Two native packages of one target each, whose addons load shared libraries from beside them, as DuckDB's do. */
const LINKED: readonly PlantedNative[] = [
  {
    package: "@acme/linked-linux-x64",
    version: "2.0.0",
    targets: [
      {
        os: "linux",
        cpu: "x64",
        libc: "glibc",
        file: "dist/linked/linux-x64/acme.node",
        libraries: ["dist/linked/linux-x64/libacme.so"],
      },
    ],
  },
  {
    package: "@acme/linked-linux-x64-musl",
    version: "2.0.0",
    targets: [
      {
        os: "linux",
        cpu: "x64",
        libc: "musl",
        file: "dist/linked/linux-x64-musl/acme.node",
        libraries: ["dist/linked/linux-x64-musl/libacme.so", "dist/linked/linux-x64-musl/libacme-extra.so"],
      },
    ],
  },
];
const LIBRARY_TARGETS = LINKED.flatMap((native) => native.targets) as [PlantedTarget, PlantedTarget];

/** The planted provider without native code. */
const PLANTED: PlantedProvider = { name: "@libredb/provider-planted", engine: "acmeplanted" };
/** The planted provider whose one native package carries three targets. */
const NATIVE_PROVIDER: PlantedProvider = { name: "@libredb/provider-native", engine: "acmenative", natives: [NATIVE] };
/** The planted provider whose two native packages each carry one target and its libraries. */
const LINKED_PROVIDER: PlantedProvider = { name: "@libredb/provider-linked", engine: "acmelinked", natives: LINKED };

/** The list files naming `providers` at their versions, with the variants `variants`. */
function listOf(
  providers: readonly PlantedProvider[],
  variants: Readonly<Record<string, readonly string[]>> = {},
): Record<string, string> {
  return plantedBundledList(
    providers.map(({ name, version }) => ({ name, version: version ?? "1.0.0" })),
    variants,
  );
}

/** What a case states of a step's run beyond its root and its output directory. */
interface RunOptions {
  readonly nativeFiles?: NativeFiles;
  readonly withoutNative?: readonly string[];
  readonly variant?: string;
  readonly installTargets?: readonly string[];
}

/** The options the step takes for the planted root `repositoryRoot`, writing into `out`, installing with `install`. */
function options(repositoryRoot: string, out: string, install: BundledInstall, run: RunOptions = {}) {
  return {
    repositoryRoot,
    out,
    temporaryRoot: fresh("temporary"),
    environment: process.env,
    install,
    installTargets: run.installTargets ?? [],
    nativeFiles: run.nativeFiles ?? "all",
    withoutNative: run.withoutNative ?? [],
    variant: run.variant,
  };
}

/** The console's lines while `run` runs, standard error and standard output apart, and what `run` answered. */
function captured<T>(run: () => T): { answer: T; errors: string[]; output: string[] } {
  const errors: string[] = [];
  const output: string[] = [];
  const error = spyOn(console, "error").mockImplementation((line: unknown) => {
    errors.push(String(line));
  });
  const log = spyOn(console, "log").mockImplementation((line: unknown) => {
    output.push(String(line));
  });
  try {
    return { answer: run(), errors, output };
  } finally {
    error.mockRestore();
    log.mockRestore();
  }
}

/** Runs the step over `providers`, installed whole, into a new output directory; answers it with the run's lines. */
/**
 * Every bundled step a test runs ends with the admission in a child process. On CI's runner a test that runs the step
 * five times went past bun's 5 s default, and four copies of this file on one core time out three tests, so the file
 * states its own bound.
 */
setDefaultTimeout(30_000);

function built(providers: readonly PlantedProvider[], run: RunOptions = {}, tree = installedTree(...providers)) {
  const planted = root(listOf(providers));
  const out = fresh("out");
  return { out, ...captured(() => buildBundledProviders(options(planted, out, plantedInstall(tree), run))) };
}

/** The package-relative paths of the native files the lock of `out` records for the package `name`. */
function lockedNative(out: string, name: string): string[] {
  const read = readBundledProvidersLock(out);
  if (!read.read) throw new Error(read.refusal.sentence);
  const pkg = read.packages.find((candidate) => candidate.name === name);
  if (pkg === undefined || !pkg.verified) throw new Error(`${name} is not verified`);
  return pkg.files.map((file) => file.path).filter((file) => /^dist\/(?:linked|native)\//.test(file));
}

describe("the bundled list", () => {
  test("the shipped list names every package of the bundled install's provider scope at the exact version installed, and its variants listed ones", () => {
    const shipped = bundledProviderPackages(REPOSITORY_ROOT);
    if (!shipped.ok) throw new Error(shipped.refusal);
    expect(BUNDLED_LIST).toBe("distribution/bundled/package.json");
    const installed = fs.readdirSync(path.join(REPOSITORY_ROOT, "distribution", "bundled", "node_modules", "@libredb"));
    expect(shipped.packages.map(({ name }) => name).sort()).toEqual(installed.map((name) => `@libredb/${name}`).sort());
    // Each package is released at its own version, so the list pins each one exactly, at the version the install holds.
    for (const { name, version } of shipped.packages) {
      const installedVersion = (
        JSON.parse(
          fs.readFileSync(
            path.join(REPOSITORY_ROOT, "distribution", "bundled", "node_modules", name, "package.json"),
            "utf8",
          ),
        ) as { version: string }
      ).version;
      expect([name, version]).toEqual([name, installedVersion]);
      expect([name, /^\d+\.\d+\.\d+$/.test(version)]).toEqual([name, true]);
    }
    const names = shipped.packages.map((pkg) => pkg.name);
    for (const [variant, listed] of shipped.variants) {
      expect([variant, listed.filter((name) => !names.includes(name))]).toEqual([variant, []]);
    }
  });
});

describe("the install flags", () => {
  test("the stated targets give the install the one os, cpu and libc they share, or a wildcard, and no target gives none", () => {
    expect(installFlags([])).toEqual([]);
    expect(installFlags(["linux-x64-glibc"])).toEqual(["--os=linux", "--cpu=x64", "--libc=glibc"]);
    expect(installFlags(["linux-x64-glibc", "linux-x64-musl"])).toEqual(["--os=linux", "--cpu=x64", "--libc=*"]);
    expect(installFlags(["linux-arm64-musl"])).toEqual(["--os=linux", "--cpu=arm64", "--libc=musl"]);
    // A target without a libc makes the libc a wildcard.
    expect(installFlags(["linux-x64"])).toEqual(["--os=linux", "--cpu=x64", "--libc=*"]);
    expect(installFlags(["win32-x64"])).toEqual(["--os=win32", "--cpu=x64", "--libc=*"]);
    expect(installFlags(["linux-x64-glibc", "linux-arm64-glibc"])).toEqual(["--os=linux", "--cpu=*", "--libc=glibc"]);
    expect(installFlags(["darwin-arm64", "linux-x64-glibc", "win32-x64"])).toEqual(["--os=*", "--cpu=*", "--libc=*"]);
  });

  test("the command installs for the targets it states, and with none stated or under --no-native-files runs the plain install", () => {
    // The checkout's install runs no network here: an unknown variant is refused after the command line is read, so
    // each line is read and stated, and no install runs.
    for (const argv of [["--out", fresh("out"), "--variant", "absent"]]) {
      const run = captured(() => main(argv));
      expect([run.answer, run.errors]).toEqual([
        1,
        [`${PREFIX}: --variant absent: the variants file holds no variant of that name`],
      ]);
    }
    const flagsOf = (run: RunOptions): (readonly string[])[] => {
      const calls: (readonly string[])[] = [];
      const planted = root(listOf([PLANTED]));
      const answer = captured(() =>
        buildBundledProviders(options(planted, fresh("out"), plantedInstall(installedTree(PLANTED), calls), run)),
      ).answer;
      expect(answer).toEqual({ refusals: [] });
      return calls;
    };
    expect(flagsOf({ installTargets: ["linux-x64-glibc", "linux-x64-musl"] })).toEqual([
      ["--os=linux", "--cpu=x64", "--libc=*"],
    ]);
    expect(flagsOf({})).toEqual([[]]);
  });
});

describe("the bundled step", () => {
  test("the bundled step installs the list, places and locks the listed packages, and the lock reads back verified", () => {
    const planted = root(listOf([PLANTED]));
    const out = fresh("out");
    const temporaryRoot = fresh("temporary");
    const seen: [string, string][] = [];
    const install: BundledInstall = (directory, flags, environment) => {
      // The install runs in a directory of its own, holding the list and its lockfile, with the caller's environment.
      seen.push([
        fs.readFileSync(path.join(directory, "package.json"), "utf8"),
        fs.readFileSync(path.join(directory, "bun.lock"), "utf8"),
      ]);
      expect([path.dirname(directory), flags, environment]).toEqual([temporaryRoot, [], process.env]);
      return plantedInstall(installedTree(PLANTED))(directory, flags, environment);
    };
    const { answer, errors } = captured(() =>
      buildBundledProviders({ ...options(planted, out, install), temporaryRoot }),
    );
    expect([answer, errors]).toEqual([{ refusals: [] }, []]);
    expect(seen).toEqual([
      [
        fs.readFileSync(path.join(planted, ...BUNDLED_LIST.split("/")), "utf8"),
        fs.readFileSync(path.join(planted, ...BUNDLED_LOCKFILE.split("/")), "utf8"),
      ],
    ]);
    // The install directory is removed when the step ends.
    expect(fs.readdirSync(temporaryRoot)).toEqual([]);

    const read = readProvidersLock(out, []);
    if (!read.read) throw new Error(read.refusal.sentence);
    expect(read.packages.map((pkg) => [pkg.name, pkg.version, pkg.verified])).toEqual([
      ["@libredb/provider-planted", "1.0.0", true],
    ]);
    expect(fs.readdirSync(out).sort()).toEqual(["@libredb", LOCK_FILE_NAME]);
    // The placed package is the installed one, file for file.
    const installed = installedProvider(PLANTED);
    for (const [file, text] of Object.entries(installed)) {
      const placed = file.replace("node_modules/@libredb/provider-planted/", "@libredb/provider-planted/1.0.0/");
      expect([file, fs.readFileSync(path.join(out, ...placed.split("/")), "utf8")]).toEqual([file, text]);
    }
  });

  test("the bundled lock carries no grant", () => {
    const { grants } = packageRow({ name: "@libredb/provider-granted", version: "1.0.0", digest: "" }, "acmegranted", {
      agentExecution: true,
    });
    const granted: PlantedProvider = {
      name: "@libredb/provider-granted",
      engine: "acmegranted",
      edit: (engine) => {
        (engine as Record<string, unknown>).grants = { grants: manifestGrants(grants) };
      },
    };
    const { out, answer, errors } = built([granted, PLANTED]);
    expect([answer, errors]).toEqual([{ refusals: [] }, []]);

    // The lock reads back as a bundled lock, every entry verified with no grant, though a manifest states one.
    const read = readBundledProvidersLock(out);
    if (!read.read) throw new Error(read.refusal.sentence);
    expect(read.packages.map((pkg) => [pkg.name, pkg.verified, pkg.verified && pkg.grants])).toEqual([
      ["@libredb/provider-granted", true, []],
      ["@libredb/provider-planted", true, []],
    ]);
    expect(fs.readFileSync(path.join(out, LOCK_FILE_NAME), "utf8")).not.toContain('"grants"');
  });

  test("an empty list writes an empty lock", () => {
    const { out, answer } = built([]);
    expect(answer).toEqual({ refusals: [] });
    expect(fs.readdirSync(out)).toEqual([LOCK_FILE_NAME]);
    expect(fs.readFileSync(path.join(out, LOCK_FILE_NAME), "utf8")).toBe(serializeProvidersLock([]));
  });

  test("a native package's files are placed at the paths its target declares, by base name, and --native-target keeps the stated target's", () => {
    const kept = (nativeFiles: NativeFiles): string[] => {
      const { out, answer, errors } = built([NATIVE_PROVIDER, PLANTED], { nativeFiles });
      expect([answer, errors]).toEqual([{ refusals: [] }, []]);
      return lockedNative(out, NATIVE_PROVIDER.name);
    };
    const [gnu, musl, darwin] = NATIVE_TARGETS.map((target) => target.file) as [string, string, string];

    expect(kept("all")).toEqual([darwin, gnu, musl]);
    expect(kept({ targets: ["linux-x64-glibc"] })).toEqual([gnu]);
    expect(kept({ targets: ["linux-x64-musl", "darwin-arm64"] })).toEqual([darwin, musl]);
    // A target no package declares keeps nothing of it, and is no error: a package without native code ignores it.
    expect(kept({ targets: ["win32-x64", "linux-x64"] })).toEqual([]);

    // Each placed file is the native package's file of its base name, the one under prebuilds/ included.
    const { out } = built([NATIVE_PROVIDER]);
    for (const file of [gnu, musl, darwin]) {
      expect(fs.readFileSync(path.join(out, "@libredb", "provider-native", "1.0.0", ...file.split("/")), "utf8")).toBe(
        `acme-native ${file}\n`,
      );
    }
  });

  test("--no-native-files keeps no addon", () => {
    const { out, answer } = built([NATIVE_PROVIDER], { nativeFiles: "none" });
    expect(answer).toEqual({ refusals: [] });
    const read = readBundledProvidersLock(out);
    if (!read.read) throw new Error(read.refusal.sentence);
    const [native] = read.packages;
    if (native === undefined || !native.verified) throw new Error("the native package is not verified");
    expect(native.files.map((file) => file.path).sort()).toEqual([FIXTURE_ENTRY, MANIFEST_FILE_NAME, "package.json"]);
  });

  test("a target's libraries are placed, kept and removed with its addon", () => {
    const kept = (nativeFiles: NativeFiles): string[] => {
      const { out, answer, errors } = built([LINKED_PROVIDER], { nativeFiles });
      expect([answer, errors]).toEqual([{ refusals: [] }, []]);
      return lockedNative(out, LINKED_PROVIDER.name);
    };
    const [glibc, musl] = LIBRARY_TARGETS.map((target) => [target.file, ...(target.libraries ?? [])]) as [
      string[],
      string[],
    ];

    expect(kept("all")).toEqual([...glibc, ...musl].sort());
    expect(kept({ targets: ["linux-x64-glibc"] })).toEqual([...glibc].sort());
    expect(kept({ targets: ["linux-x64-musl"] })).toEqual([...musl].sort());
    expect(kept("none")).toEqual([]);
  });

  test("a native package the install does not hold leaves its targets absent", () => {
    const [glibcNative] = LINKED as [PlantedNative, PlantedNative];
    const tree = { ...installedProvider(LINKED_PROVIDER), ...installedNative(glibcNative) };
    const { out, answer, errors } = built([LINKED_PROVIDER], {}, tree);
    expect([answer, errors]).toEqual([{ refusals: [] }, []]);
    expect(lockedNative(out, LINKED_PROVIDER.name)).toEqual(
      [LIBRARY_TARGETS[0].file, ...(LIBRARY_TARGETS[0].libraries ?? [])].sort(),
    );
  });

  test("--without-native removes one package's native files", () => {
    const providers = [LINKED_PROVIDER, NATIVE_PROVIDER, PLANTED];
    const nativeOf = (out: string): [string, string[]][] =>
      providers.map(({ name }) => [name, lockedNative(out, name)]);

    // The named package keeps none of its files whatever targets are stated; another package keeps its stated target.
    const named = built(providers, {
      nativeFiles: { targets: ["linux-x64-glibc"] },
      withoutNative: ["@libredb/provider-linked"],
    });
    expect([named.answer, named.errors]).toEqual([{ refusals: [] }, []]);
    expect(nativeOf(named.out)).toEqual([
      ["@libredb/provider-linked", []],
      ["@libredb/provider-native", ["dist/native/acme.linux-x64-gnu.node"]],
      ["@libredb/provider-planted", []],
    ]);
    const every = built(providers, { withoutNative: ["@libredb/provider-native"] });
    expect(every.answer).toEqual({ refusals: [] });
    expect(nativeOf(every.out)).toEqual([
      [
        "@libredb/provider-linked",
        LIBRARY_TARGETS.flatMap((target) => [target.file, ...(target.libraries ?? [])]).sort(),
      ],
      ["@libredb/provider-native", []],
      ["@libredb/provider-planted", []],
    ]);

    // A name the list does not name, or a package that declares no runtime.native, is refused by name, and no lock.
    for (const [name, why] of [
      ["@libredb/provider-missing", "the bundled list names no package of that name"],
      ["@libredb/provider-planted", "the package @libredb/provider-planted 1.0.0 declares no runtime.native"],
    ] as const) {
      const refused = built(providers, { withoutNative: ["@libredb/provider-native", name] });
      expect([name, refused.answer]).toEqual([name, { refusals: [`${PREFIX}: --without-native ${name}: ${why}`] }]);
      expect(fs.existsSync(path.join(refused.out, LOCK_FILE_NAME))).toBe(false);
    }
    // An empty list places nothing, so any name it is handed is one it does not name.
    const empty = built([], { withoutNative: ["@libredb/provider-native"] });
    expect(empty.answer).toEqual({
      refusals: [
        `${PREFIX}: --without-native @libredb/provider-native: the bundled list names no package of that name`,
      ],
    });
    expect(fs.existsSync(path.join(empty.out, LOCK_FILE_NAME))).toBe(false);
  });

  test("--variant leaves out the native files of the packages its variant lists, as --without-native does for the same package, tree and lock equal", () => {
    const providers = [LINKED_PROVIDER, NATIVE_PROVIDER, PLANTED];
    const planted = root(listOf(providers, { slim: ["@libredb/provider-linked"] }));
    /** Every file under `directory`, by its POSIX relative path, with its bytes in hexadecimal. */
    const tree = (directory: string): [string, string][] =>
      (fs.readdirSync(directory, { recursive: true }) as string[])
        .map((entry) => entry.split(path.sep).join("/"))
        .filter((entry) => fs.statSync(path.join(directory, ...entry.split("/"))).isFile())
        .sort()
        .map((entry) => [entry, fs.readFileSync(path.join(directory, ...entry.split("/"))).toString("hex")]);
    const nativeFiles: NativeFiles = { targets: ["linux-x64-glibc", "linux-x64-musl"] };
    const run = (out: string, stated: RunOptions) =>
      captured(() => buildBundledProviders(options(planted, out, plantedInstall(installedTree(...providers)), stated)));

    const byVariant = fresh("out");
    const variant = run(byVariant, { nativeFiles, variant: "slim" });
    const byName = fresh("out");
    const named = run(byName, { nativeFiles, withoutNative: ["@libredb/provider-linked"] });
    expect([variant.answer, variant.errors]).toEqual([{ refusals: [] }, []]);
    expect([named.answer, named.errors]).toEqual([{ refusals: [] }, []]);
    // The same tree, lock included, and the same native lines: the variant's package keeps none of its files.
    expect(tree(byVariant)).toEqual(tree(byName));
    expect(tree(byVariant).filter(([file]) => file.startsWith("@libredb/provider-linked/1.0.0/dist/linked/"))).toEqual(
      [],
    );
    // The lock command's lines name the directory it wrote, so each run's directory is set aside.
    expect(variant.output.map((line) => line.replace(byVariant, "<out>"))).toEqual(
      named.output.map((line) => line.replace(byName, "<out>")),
    );
    expect(variant.output.filter((line) => line.startsWith("native "))).toEqual([
      `native @libredb/provider-native 1.0.0 linux-x64-glibc ${(NATIVE_TARGETS[0] as PlantedTarget).file}`,
      `native @libredb/provider-native 1.0.0 linux-x64-musl ${(NATIVE_TARGETS[1] as PlantedTarget).file}`,
    ]);
    // Beside --without-native naming the same package, or another, the variant's packages join the named ones.
    const both = fresh("out");
    expect(
      run(both, {
        nativeFiles,
        withoutNative: ["@libredb/provider-linked", "@libredb/provider-native"],
        variant: "slim",
      }).answer,
    ).toEqual({ refusals: [] });
    expect(tree(both).filter(([file]) => /\/dist\/(?:linked|native)\//.test(file))).toEqual([]);
  });

  test("a variant the variants file does not hold is refused before anything is installed", () => {
    const providers = [NATIVE_PROVIDER, PLANTED];
    const planted = root(
      listOf(providers, { slim: ["@libredb/provider-native"], plain: ["@libredb/provider-planted"] }),
    );
    const calls: (readonly string[])[] = [];
    const out = fresh("out");
    expect(
      captured(() =>
        buildBundledProviders(
          options(planted, out, plantedInstall(installedTree(...providers), calls), { variant: "absent" }),
        ),
      ).answer,
    ).toEqual({ refusals: [`${PREFIX}: --variant absent: the variants file holds no variant of that name`] });
    expect([calls, fs.readdirSync(out)]).toEqual([[], []]);
    // A variant naming a package that declares no runtime.native is refused as --without-native is, and no lock.
    const plain = fresh("out");
    expect(
      captured(() =>
        buildBundledProviders(
          options(planted, plain, plantedInstall(installedTree(...providers)), { variant: "plain" }),
        ),
      ).answer,
    ).toEqual({
      refusals: [`${PREFIX}: --variant plain: the package @libredb/provider-planted 1.0.0 declares no runtime.native`],
    });
    expect(fs.existsSync(path.join(plain, LOCK_FILE_NAME))).toBe(false);
  });

  test("a stated target whose native package the install does not hold is refused by name for each file, and writes no lock", () => {
    const [glibcNative] = LINKED as [PlantedNative, PlantedNative];
    const tree = {
      ...installedProvider(LINKED_PROVIDER),
      ...installedNative(glibcNative),
      ...installedProvider(NATIVE_PROVIDER),
      ...installedNative(NATIVE),
    };
    const refusal = (label: string, file: string, target: string): string =>
      `${PREFIX}: ${label}: it holds no ${file}, which its manifest declares for the target ${target}; the install held no native package for that target`;
    const musl = LIBRARY_TARGETS[1];

    const { out, answer, output } = built(
      [LINKED_PROVIDER, NATIVE_PROVIDER],
      { nativeFiles: { targets: ["linux-x64-glibc", "linux-x64-musl"] } },
      tree,
    );
    expect(answer).toEqual({
      refusals: [musl.file, ...(musl.libraries ?? [])].map((file) =>
        refusal("@libredb/provider-linked 1.0.0", file, "linux-x64-musl"),
      ),
    });
    expect(output.filter((line) => line.startsWith("native "))).toEqual([]);
    expect(fs.existsSync(path.join(out, LOCK_FILE_NAME))).toBe(false);

    // The same target stated for a package named by --without-native requires nothing of it.
    const linux = built(
      [LINKED_PROVIDER, NATIVE_PROVIDER],
      { nativeFiles: { targets: ["linux-x64-musl"] }, withoutNative: ["@libredb/provider-linked"] },
      tree,
    );
    expect(linux.answer).toEqual({ refusals: [] });
  });

  test("a declared file the installed native package does not hold once by its base name is refused by name, and writes no lock", () => {
    const [glibc, muslExtra] = [LIBRARY_TARGETS[0].file, (LIBRARY_TARGETS[1].libraries ?? [])[1] as string];
    const [glibcNative, muslNative] = LINKED as [PlantedNative, PlantedNative];
    const missing = {
      ...installedProvider(LINKED_PROVIDER),
      ...installedNative(glibcNative, glibcNative.version, [glibc]),
      ...installedNative(muslNative, muslNative.version, [muslExtra]),
    };
    const absent = built([LINKED_PROVIDER], {}, missing);
    expect(absent.answer).toEqual({
      refusals: [
        `${PREFIX}: @libredb/provider-linked 1.0.0: the native package @acme/linked-linux-x64 2.0.0 holds no file named acme.node, which the manifest declares as ${glibc} for the target linux-x64-glibc`,
        `${PREFIX}: @libredb/provider-linked 1.0.0: the native package @acme/linked-linux-x64-musl 2.0.0 holds no file named libacme-extra.so, which the manifest declares as ${muslExtra} for the target linux-x64-musl`,
      ],
    });
    expect(fs.existsSync(path.join(absent.out, LOCK_FILE_NAME))).toBe(false);

    const twice = {
      ...installedTree(NATIVE_PROVIDER),
      "node_modules/acme-native/build/acme.linux-x64-gnu.node": "a second file of the same base name\n",
    };
    const doubled = built([NATIVE_PROVIDER], {}, twice);
    expect(doubled.answer).toEqual({
      refusals: [
        `${PREFIX}: @libredb/provider-native 1.0.0: the native package acme-native 1.0.0 holds 2 files named acme.linux-x64-gnu.node (acme.linux-x64-gnu.node, build/acme.linux-x64-gnu.node), so none is the one which the manifest declares as dist/native/acme.linux-x64-gnu.node for the target linux-x64-glibc`,
      ],
    });
    expect(fs.existsSync(path.join(doubled.out, LOCK_FILE_NAME))).toBe(false);
  });

  test("the installed tree holds every listed package at its version, its declared native packages at theirs, and nothing else, or each is refused by name", () => {
    const providers = [NATIVE_PROVIDER, PLANTED];
    const whole = installedTree(...providers);
    const without = (prefix: string): Record<string, string> =>
      Object.fromEntries(Object.entries(whole).filter(([file]) => !file.startsWith(prefix)));
    const cases: [string, Record<string, string>, string[]][] = [
      [
        "a listed package missing",
        without("node_modules/@libredb/provider-planted/"),
        [`${PREFIX}: @libredb/provider-planted 1.0.0: the install holds no package of that name`],
      ],
      [
        "a listed package at another version",
        { ...whole, ...installedProvider({ ...PLANTED, version: "1.0.1" }) },
        [`${PREFIX}: @libredb/provider-planted 1.0.0: the install holds it at 1.0.1, and the list states 1.0.0`],
      ],
      [
        "an unlisted provider package",
        { ...whole, ...installedProvider({ name: "@libredb/provider-unlisted", engine: "acmeunlisted" }) },
        [
          `${PREFIX}: @libredb/provider-unlisted: the install holds this provider package, which the list does not name`,
        ],
      ],
      [
        "a stray package",
        { ...whole, "node_modules/left-pad/package.json": '{ "name": "left-pad", "version": "1.3.0" }\n' },
        [
          `${PREFIX}: left-pad: the install holds this package, which no listed package's manifest declares as a native package`,
        ],
      ],
      [
        "a native package at another version",
        { ...whole, ...installedNative(NATIVE, "1.0.1") },
        [`${PREFIX}: acme-native: the install holds it at 1.0.1, and a listed package's manifest declares it at 1.0.0`],
      ],
    ];
    for (const [label, tree, refusals] of cases) {
      const { out, answer } = built(providers, {}, tree);
      expect([label, answer]).toEqual([label, { refusals }]);
      // Nothing is placed from a tree the step refuses.
      expect([label, fs.readdirSync(out)]).toEqual([label, []]);
    }
  });

  test("a package the server's admission refuses is refused by name, and the lock is removed", () => {
    const typed: PlantedProvider = { ...PLANTED, extra: { "dist/types.d.ts": "export {};\n" } };
    const { out, answer } = built([typed, NATIVE_PROVIDER]);
    expect(answer).toEqual({
      refusals: [
        `${PREFIX}: the listed package @libredb/provider-planted 1.0.0 is refused by the server's admission with PROVIDER_MODULE_FORMAT, as logged above`,
      ],
    });
    expect(fs.existsSync(path.join(out, LOCK_FILE_NAME))).toBe(false);
  });

  test("an install that fails, and a list without its lockfile, are refused, and nothing is placed", () => {
    const planted = root(listOf([PLANTED]));
    const out = fresh("out");
    const temporaryRoot = fresh("temporary");
    const failed = captured(() =>
      buildBundledProviders({
        ...options(planted, out, plantedInstall(installedTree(PLANTED), [], 1)),
        temporaryRoot,
      }),
    ).answer;
    expect(failed.refusals).toHaveLength(1);
    expect(failed.refusals[0]).toStartWith(`${PREFIX}: ${temporaryRoot}${path.sep}libredb-bundled-install-`);
    expect(failed.refusals[0]).toEndWith(
      `: the frozen install of ${BUNDLED_LOCKFILE} exited with 1, its reason printed above`,
    );
    expect([fs.readdirSync(out), fs.readdirSync(temporaryRoot)]).toEqual([[], []]);

    const unlocked = root(listOf([PLANTED]));
    fs.rmSync(path.join(unlocked, ...BUNDLED_LOCKFILE.split("/")));
    const calls: (readonly string[])[] = [];
    expect(
      captured(() =>
        buildBundledProviders(options(unlocked, fresh("out"), plantedInstall(installedTree(PLANTED), calls))),
      ).answer,
    ).toEqual({
      refusals: [`${PREFIX}: ${path.join(unlocked, ...BUNDLED_LOCKFILE.split("/"))}: the list's lockfile is missing`],
    });
    expect(calls).toEqual([]);
  });

  test("the bundled install is Bun's frozen install, which refuses a lockfile the list disagrees with", () => {
    // Neither directory needs the network: one lists nothing, and the other's lockfile disagrees with its list.
    const empty = fresh("install");
    writeTree(empty, { "package.json": '{ "private": true, "dependencies": {} }\n' });
    expect(bunInstall(empty, ["--os=linux", "--cpu=x64", "--libc=*"], process.env)).toBe(0);
    const disagreeing = fresh("install");
    writeTree(disagreeing, {
      "package.json": '{ "private": true, "dependencies": { "@libredb/provider-planted": "1.0.0" } }\n',
      "bun.lock": '{\n  "lockfileVersion": 1,\n  "workspaces": {\n    "": {},\n  },\n  "packages": {},\n}\n',
    });
    expect(bunInstall(disagreeing, [], process.env)).toBe(1);
    expect(fs.existsSync(path.join(disagreeing, "node_modules", "@libredb"))).toBe(false);
  });

  test("the step prints one native line per kept file, in order", () => {
    const { out, answer, errors, output } = built([NATIVE_PROVIDER, PLANTED, LINKED_PROVIDER], {
      nativeFiles: { targets: ["linux-x64-musl", "linux-x64-glibc"] },
    });
    expect([answer, errors]).toEqual([{ refusals: [] }, []]);
    // Code unit order over the whole line, whatever the list's, the manifests' or the command line's order.
    expect(output.filter((line) => line.startsWith("native "))).toEqual([
      "native @libredb/provider-linked 1.0.0 linux-x64-glibc dist/linked/linux-x64/acme.node",
      "native @libredb/provider-linked 1.0.0 linux-x64-glibc dist/linked/linux-x64/libacme.so",
      "native @libredb/provider-linked 1.0.0 linux-x64-musl dist/linked/linux-x64-musl/acme.node",
      "native @libredb/provider-linked 1.0.0 linux-x64-musl dist/linked/linux-x64-musl/libacme-extra.so",
      "native @libredb/provider-linked 1.0.0 linux-x64-musl dist/linked/linux-x64-musl/libacme.so",
      "native @libredb/provider-native 1.0.0 linux-x64-glibc dist/native/acme.linux-x64-gnu.node",
      "native @libredb/provider-native 1.0.0 linux-x64-musl dist/native/acme.linux-x64-musl.node",
    ]);
    // The lines are the files the lock records, each a kept file.
    const read = readBundledProvidersLock(out);
    if (!read.read) throw new Error(read.refusal.sentence);
    const locked = read.packages.flatMap((pkg) => {
      if (!pkg.verified) throw new Error(`${pkg.name} is not verified`);
      return pkg.files.map((file) => `${pkg.name} ${file.path}`).filter((file) => /\.(?:node|so)$/.test(file));
    });
    expect(locked.sort()).toEqual(
      output
        .filter((line) => line.startsWith("native "))
        .map((line) => line.split(" "))
        .map(([, name, , , file]) => `${name} ${file}`)
        .sort(),
    );
  });

  test("a declared native package or target the step cannot read is refused by name and nothing is placed", () => {
    for (const native of [
      { ...NATIVE, targets: [...NATIVE.targets, { os: "linux", cpu: "x64", file: "../outside.node" }] },
      { ...NATIVE, targets: [...NATIVE.targets, { os: "linux", cpu: "x64" }] },
      { ...NATIVE, targets: [...NATIVE.targets, { os: "linux", file: "dist/acme.node" }] },
      { ...NATIVE, targets: [...NATIVE.targets, "linux-x64"] },
      {
        ...NATIVE,
        targets: [...NATIVE.targets, { os: "linux", cpu: "x64", file: "dist/acme.node", libraries: ["../outside.so"] }],
      },
      {
        ...NATIVE,
        targets: [
          ...NATIVE.targets,
          { os: "linux", cpu: "x64", file: "dist/acme.node", libraries: ["dist/./libacme.so"] },
        ],
      },
      {
        ...NATIVE,
        targets: [...NATIVE.targets, { os: "linux", cpu: "x64", file: "dist/acme.node", libraries: "dist/libacme.so" }],
      },
      { ...NATIVE, version: 1 },
      { targets: NATIVE.targets, version: "1.0.0" },
    ]) {
      const provider: PlantedProvider = { ...NATIVE_PROVIDER, natives: [native as unknown as PlantedNative] };
      const refused = built([provider], { nativeFiles: "none" }, installedProvider(provider));
      expect([native, refused.answer]).toEqual([
        native,
        {
          refusals: [
            `${PREFIX}: @libredb/provider-native 1.0.0: its manifest's runtime.native is not a list of packages, each stating a string package and version, whose targets each state a string os and cpu, a package-relative file and, where they state libraries, a list of package-relative libraries`,
          ],
        },
      ]);
      expect(fs.readdirSync(refused.out)).toEqual([]);
    }
  });

  test("the command line states the native targets to keep, or none, or keeps every addon when it states neither", () => {
    const out = fresh("out");
    expect(bundledArguments(["--out", out])).toStrictEqual({
      out,
      nativeFiles: "all",
      withoutNative: [],
      variant: undefined,
    });
    expect(bundledArguments(["--out", out, "--no-native-files"])).toStrictEqual({
      out,
      nativeFiles: "none",
      withoutNative: [],
      variant: undefined,
    });
    expect(
      bundledArguments(["--out", out, "--native-target", "linux-x64-glibc", "--native-target", "win32-x64"]),
    ).toStrictEqual({
      out,
      nativeFiles: { targets: ["linux-x64-glibc", "win32-x64"] },
      withoutNative: [],
      variant: undefined,
    });
    expect(bundledArguments(["--native-target", "darwin-arm64", "--out", out])).toStrictEqual({
      out,
      nativeFiles: { targets: ["darwin-arm64"] },
      withoutNative: [],
      variant: undefined,
    });
    expect(
      bundledArguments([
        "--without-native",
        "@acme/provider-native",
        "--out",
        out,
        "--native-target",
        "linux-x64-musl",
        "--without-native",
        "@acme/provider-other",
      ]),
    ).toStrictEqual({
      out,
      nativeFiles: { targets: ["linux-x64-musl"] },
      withoutNative: ["@acme/provider-native", "@acme/provider-other"],
      variant: undefined,
    });
    expect(bundledArguments(["--out", out, "--without-native", "@acme/provider-native"])).toStrictEqual({
      out,
      nativeFiles: "all",
      withoutNative: ["@acme/provider-native"],
      variant: undefined,
    });
    for (const argv of [
      [],
      ["--out"],
      ["--out", "relative/providers"],
      ["--out", out, "extra"],
      ["--dir", out],
      ["--out", out, "--native-target"],
      ["--out", out, "--native-target", "linux"],
      ["--out", out, "--native-target", "linux-x64-gnu"],
      ["--out", out, "--native-target", "plan9-x64"],
      ["--out", out, "--native-target", "linux-sparc"],
      ["--out", out, "--native-target", "linux-x64-glibc-extra"],
      ["--out", out, "--native-target", "linux-x64", "--native-target", "linux-x64"],
      ["--out", out, "--native-target", "linux-x64", "--no-native-files"],
      ["--out", out, "--no-native-files", "--no-native-files"],
      ["--out", out, "--out", out],
      ["--out", out, "--without-native"],
      ["--out", out, "--without-native", ""],
      ["--out", out, "--without-native", "@acme/provider-native", "--without-native", "@acme/provider-native"],
      ["--out", out, "--without-native", "@acme/provider-native", "--no-native-files"],
      ["--out", out, "--variant"],
      ["--out", out, "--variant", ""],
      ["--out", out, "--variant", "Slim"],
      ["--out", out, "--variant", "alpine-slim", "--variant", "alpine-slim"],
      ["--out", out, "--variant", "alpine-slim", "--variant", "other"],
      ["--out", out, "--variant", "alpine-slim", "--no-native-files"],
    ]) {
      expect([argv, bundledArguments(argv)]).toEqual([argv, undefined]);
      const refused = captured(() => main(argv));
      expect([argv, refused.answer, refused.errors]).toEqual([argv, 2, [USAGE]]);
    }
  });

  test("the command line states one variant at most", () => {
    const out = fresh("out");
    expect(bundledArguments(["--out", out, "--variant", "alpine-slim"])).toEqual({
      out,
      nativeFiles: "all",
      withoutNative: [],
      variant: "alpine-slim",
    });
    expect(
      bundledArguments([
        "--variant",
        "slim-2",
        "--out",
        out,
        "--native-target",
        "linux-arm64-musl",
        "--without-native",
        "@acme/provider-native",
      ]),
    ).toEqual({
      out,
      nativeFiles: { targets: ["linux-arm64-musl"] },
      withoutNative: ["@acme/provider-native"],
      variant: "slim-2",
    });
  });

  test("the output directory must exist, be an empty directory and lie outside the repository, or nothing is written", () => {
    const planted = root(listOf([]));
    const calls: (readonly string[])[] = [];
    const install = plantedInstall({}, calls);
    const missing = path.join(scratch, "never-made");
    const notEmpty = fresh("not-empty");
    fs.writeFileSync(path.join(notEmpty, "left.txt"), "left\n");
    const file = path.join(fresh("file"), "a-file");
    fs.writeFileSync(file, "file\n");
    const inside = path.join(planted, "inside");
    fs.mkdirSync(inside);
    const cases: [string, string][] = [
      [missing, "the output directory does not exist"],
      [file, "the output directory is not a directory"],
      [notEmpty, "the output directory is not empty"],
      [inside, `the output directory lies inside the repository ${planted}`],
    ];
    for (const [out, why] of cases) {
      const { answer } = captured(() => buildBundledProviders(options(planted, out, install)));
      expect([out, answer]).toEqual([out, { refusals: [`${PREFIX}: ${out}: ${why}`] }]);
    }
    expect(fs.readdirSync(inside)).toEqual([]);
    expect(fs.readdirSync(notEmpty)).toEqual(["left.txt"]);

    // A list the step refuses writes nothing either.
    const unlisted = root({});
    const out = fresh("out");
    const { answer } = captured(() => buildBundledProviders(options(unlisted, out, install)));
    expect(answer).toEqual({
      refusals: [`${PREFIX}: ${path.join(unlisted, ...BUNDLED_LIST.split("/"))}: the list is missing`],
    });
    expect([fs.readdirSync(out), calls]).toEqual([[], []]);
  });

  test("an output directory inside the repository's node_modules/.cache, where bun dev and bun start keep it, is written", () => {
    const planted = root(listOf([PLANTED]));
    const out = path.join(planted, "node_modules", ".cache", "libredb-studio", "bundled-providers", "staged");
    fs.mkdirSync(out, { recursive: true });
    const install = plantedInstall(installedTree(PLANTED));
    const { answer } = captured(() => buildBundledProviders(options(planted, out, install)));
    expect(answer).toEqual({ refusals: [] });
    expect(fs.existsSync(path.join(out, LOCK_FILE_NAME))).toBe(true);

    // Anywhere else in node_modules is still inside the repository.
    const beside = path.join(planted, "node_modules", "beside");
    fs.mkdirSync(beside, { recursive: true });
    const refused = captured(() => buildBundledProviders(options(planted, beside, install)));
    expect(refused.answer).toEqual({
      refusals: [`${PREFIX}: ${beside}: the output directory lies inside the repository ${planted}`],
    });
  });
});
