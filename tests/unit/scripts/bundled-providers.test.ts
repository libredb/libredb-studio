/**
 * The bundled step (scripts/bundled-providers.ts, `bun scripts/bundled-providers.ts --out <directory>`): it reads the
 * distribution list `distribution/bundled-providers.json`, which names provider packages of the repository, each once,
 * packs the listed packages with the pack step into an empty directory outside the repository and locks that directory
 * with the lock command, so the lock a payload ships is written as an operator's is. It carries no grant: a bundled
 * package's grants are its own manifest's (docs/providers/CONTRACT.md, clause M-84).
 *
 * Every planted package lives in a planted root under the system's temporary directory, never under the repository's
 * packages/: the isolation ratchet reads any `packages/provider-<name>/` directory there as an engine package serving
 * the engines its manifest declares. A build is a fixed script the test writes, run by Node.js on PATH. Paths are
 * compared by real path, since macOS reaches the temporary directory through `/var`, a link to `/private/var`. No file
 * mode is asserted.
 */
import { afterAll, describe, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import path from "node:path";
import { MANIFEST_FILE_NAME } from "@/lib/provider-host/provider-artifact";
import { readBundledProvidersLock, readProvidersLock } from "@/lib/provider-host/providers-lock";
import { LOCK_FILE_NAME, serializeProvidersLock } from "@/lib/provider-host/providers-lock-format";
import { packageRow } from "../../helpers/package-catalog";
import { plantedRoot, removePlantedRoot } from "../../helpers/planted-package";
import { removeScratch, scratchDirectory } from "../../helpers/provider-artifacts";
import {
  BUNDLED_LIST,
  buildBundledProviders,
  bundledArguments,
  bundledProviderPackages,
  main,
  type NativeFiles,
} from "../../../scripts/bundled-providers";
import * as pack from "../../../scripts/providers-pack";
import { providerPackageDirectories } from "../../../scripts/workspace-packages.mjs";

const REPOSITORY_ROOT = fs.realpathSync.native(path.resolve(import.meta.dir, "..", "..", ".."));
const PREFIX = "bundled-providers";
const USAGE =
  "Usage: bun scripts/bundled-providers.ts --out <absolute directory> [--native-target <os>-<cpu>[-<libc>] ... | --no-native-files]";

const scratch = fs.realpathSync.native(scratchDirectory("libredb-bundled-providers-test-"));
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

/** A planted root holding `files`, its node_modules a link to the repository's install; its real path. */
function root(files: Readonly<Record<string, string>>): string {
  const planted = fs.realpathSync.native(plantedRoot({ copy: [], workspaces: true, files, linkNodeModules: true }));
  roots.push(planted);
  return planted;
}

/**
 * The files of a provider package `packages/<directory>/` whose `node build.mjs` runs `build`, its engine stating
 * `grants` where `grants` is given.
 */
function plantedPackage(directory: string, name: string, build: string, grants?: unknown): Record<string, string> {
  const id = directory.replace(/[^a-z]/g, "").slice(0, 32);
  return {
    [`packages/${directory}/package.json`]: `${JSON.stringify(
      { name, version: "1.0.0", private: true, type: "module", scripts: { build: "node build.mjs" } },
      null,
      2,
    )}\n`,
    [`packages/${directory}/${MANIFEST_FILE_NAME}`]: `${JSON.stringify(
      { engines: [{ id, ...(grants === undefined ? {} : { grants }) }], runtime: { entry: "dist/index.mjs" } },
      null,
      2,
    )}\n`,
    [`packages/${directory}/build.mjs`]: build,
  };
}

/** A `build.mjs` that writes an entry module that loads nothing into `--outdir`. */
const WRITING_BUILD = [
  'import { mkdirSync, writeFileSync } from "node:fs";',
  'import path from "node:path";',
  'const outdir = process.argv[process.argv.indexOf("--outdir") + 1];',
  'mkdirSync(path.join(outdir, "dist"), { recursive: true });',
  'writeFileSync(path.join(outdir, "dist", "index.mjs"), "export default {};\\n");',
  "",
].join("\n");

/** A `build.mjs` that exits 3 and writes nothing. */
const FAILING_BUILD = "process.exit(3);\n";

/** The list text naming `packages`. */
function list(packages: readonly unknown[]): string {
  return `${JSON.stringify({ packages }, null, 2)}\n`;
}

/** The options the step takes for the planted root `repositoryRoot`, writing into `out`, keeping `nativeFiles`. */
function options(repositoryRoot: string, out: string, nativeFiles: NativeFiles = "all") {
  return { repositoryRoot, out, temporaryRoot: fresh("temporary"), environment: process.env, nativeFiles };
}

/** The addons the native planted package's build writes, each with the target its manifest declares it for. */
const NATIVE_TARGETS = [
  { os: "linux", cpu: "x64", libc: "glibc", file: "dist/native/acme.linux-x64-gnu.node" },
  { os: "linux", cpu: "x64", libc: "musl", file: "dist/native/acme.linux-x64-musl.node" },
  { os: "darwin", cpu: "arm64", file: "dist/native/acme.darwin-arm64.node" },
];

/**
 * A provider package `packages/provider-native/` whose manifest declares `NATIVE_TARGETS` under `runtime.native` and
 * whose build writes each of their files, empty, beside an entry that loads none of them.
 */
function nativePackage(): Record<string, string> {
  return {
    "packages/provider-native/package.json": `${JSON.stringify(
      {
        name: "@acme/provider-native",
        version: "1.0.0",
        private: true,
        type: "module",
        scripts: { build: "node build.mjs" },
      },
      null,
      2,
    )}\n`,
    [`packages/provider-native/${MANIFEST_FILE_NAME}`]: `${JSON.stringify(
      {
        engines: [{ id: "providernative" }],
        runtime: {
          entry: "dist/index.mjs",
          native: [{ package: "acme-native", version: "1.0.0", targets: NATIVE_TARGETS, nodeApi: 8 }],
        },
      },
      null,
      2,
    )}\n`,
    "packages/provider-native/build.mjs": [
      WRITING_BUILD,
      'mkdirSync(path.join(outdir, "dist", "native"), { recursive: true });',
      `for (const file of ${JSON.stringify(NATIVE_TARGETS.map((target) => target.file))}) writeFileSync(path.join(outdir, file), "");`,
      "",
    ].join("\n"),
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

describe("the bundled list", () => {
  test("the bundled list names provider packages of the repository, each once, and is refused by name otherwise", () => {
    const planted = {
      ...plantedPackage("provider-planted", "@acme/provider-planted", WRITING_BUILD),
      ...plantedPackage("provider-other", "@acme/provider-other", WRITING_BUILD),
      "packages/provider-sdk/package.json": `${JSON.stringify({ name: "@acme/provider-sdk", version: "1.0.0" })}\n`,
      "packages/tooling/package.json": `${JSON.stringify({ name: "@acme/tooling", version: "1.0.0" })}\n`,
    };
    const withList = (text: string | null): string => {
      const files: Record<string, string> = { ...planted };
      if (text !== null) files[BUNDLED_LIST] = text;
      return root(files);
    };
    expect(BUNDLED_LIST).toBe("distribution/bundled-providers.json");

    const listed = withList(list(["packages/provider-planted", "packages/provider-other"]));
    expect(bundledProviderPackages(listed)).toEqual({
      ok: true,
      packages: ["packages/provider-planted", "packages/provider-other"],
    });
    expect(bundledProviderPackages(withList(list([])))).toEqual({ ok: true, packages: [] });
    // The shipped list names provider packages of the repository, each once.
    const shippedList = bundledProviderPackages(REPOSITORY_ROOT);
    if (!shippedList.ok) throw new Error(shippedList.refusal);
    expect(shippedList.packages.length).toBeGreaterThan(0);
    expect(
      shippedList.packages.filter((directory) => !providerPackageDirectories(REPOSITORY_ROOT).includes(directory)),
    ).toEqual([]);
    expect(new Set(shippedList.packages).size).toBe(shippedList.packages.length);
    // Two tests pack this whole list under a 150 s timeout, sized for up to 45 packages; past that the bound is re-measured.
    const timeoutSizedFor = 45;
    expect(
      shippedList.packages.length <= timeoutSizedFor
        ? []
        : [
            `the bundled list names ${shippedList.packages.length} packages, over the ${timeoutSizedFor} that the 150 s timeouts of "an empty list writes an empty lock and packs nothing" and "the launcher runs the Next.js CLI this checkout installs" were sized for (2026-12-05 measurement: at 20 packages each of their two files took at most 45.7 s whole on CI, run 47429514601, about 2.3 s per listed package, so about 104 s at 45); backlog PP117 moves the repository-list packing out of the unit tests before then`,
          ],
    ).toEqual([]);

    const cases: [string | null, string][] = [
      [null, "the list is missing"],
      ["{", "the list is not UTF-8 JSON without a byte order mark"],
      ['["packages/provider-planted"]\n', "the list is not a JSON object"],
      ['{ "packages": [], "engines": [] }\n', 'the list has the key "engines", and its only key is "packages"'],
      ["{}\n", 'the list\'s "packages" is not an array'],
      ['{ "packages": "packages/provider-planted" }\n', 'the list\'s "packages" is not an array'],
      [list(["packages/provider-planted", 7]), "the entry packages[1] is not a string"],
      [
        list(["packages/provider-sdk"]),
        'the entry "packages/provider-sdk" is not a provider package of the repository',
      ],
      [list(["packages/tooling"]), 'the entry "packages/tooling" is not a provider package of the repository'],
      [
        list(["packages/provider-missing"]),
        'the entry "packages/provider-missing" is not a provider package of the repository',
      ],
      [
        list(["packages\\provider-planted"]),
        // The entry is named as JSON spells it, so its backslash is escaped.
        'the entry "packages\\\\provider-planted" is not a provider package of the repository',
      ],
      [
        list(["packages/provider-planted", "packages/provider-planted"]),
        'the entry "packages/provider-planted" is listed twice',
      ],
    ];
    for (const [text, why] of cases) {
      const planted = withList(text);
      expect([text, bundledProviderPackages(planted)]).toEqual([
        text,
        { ok: false, refusal: `${PREFIX}: ${path.join(planted, ...BUNDLED_LIST.split("/"))}: ${why}` },
      ]);
    }
  });
});

describe("the bundled step", () => {
  test("the bundled step packs the listed packages and locks them, and the lock reads back with each package verified", () => {
    const planted = root({
      ...plantedPackage("provider-planted", "@acme/provider-planted", WRITING_BUILD),
      ...plantedPackage("provider-unlisted", "@acme/provider-unlisted", WRITING_BUILD),
      [BUNDLED_LIST]: list(["packages/provider-planted"]),
    });
    const out = fresh("out");
    const { answer } = captured(() => buildBundledProviders(options(planted, out)));
    expect(answer).toEqual({ refusals: [] });

    const read = readProvidersLock(out, []);
    if (!read.read) throw new Error(read.refusal.sentence);
    expect(read.packages.map((pkg) => [pkg.name, pkg.version, pkg.verified])).toEqual([
      ["@acme/provider-planted", "1.0.0", true],
    ]);
    expect(fs.readdirSync(out).sort()).toEqual(["@acme", LOCK_FILE_NAME]);
  });

  test("the bundled lock carries no grant", () => {
    const { grants } = packageRow({ name: "@acme/provider-granted", version: "1.0.0", digest: "" }, "providergranted", {
      agentExecution: true,
    });
    const planted = root({
      ...plantedPackage("provider-granted", "@acme/provider-granted", WRITING_BUILD, { grants }),
      ...plantedPackage("provider-plain", "@acme/provider-plain", WRITING_BUILD),
      [BUNDLED_LIST]: list(["packages/provider-granted", "packages/provider-plain"]),
    });
    const out = fresh("out");
    const { answer, errors } = captured(() => buildBundledProviders(options(planted, out)));
    expect([answer, errors]).toEqual([{ refusals: [] }, []]);

    // The lock reads back as a bundled lock, every entry verified with no grant, though a manifest states one.
    const read = readBundledProvidersLock(out);
    if (!read.read) throw new Error(read.refusal.sentence);
    expect(read.packages.map((pkg) => [pkg.name, pkg.verified, pkg.verified && pkg.grants])).toEqual([
      ["@acme/provider-granted", true, []],
      ["@acme/provider-plain", true, []],
    ]);
    expect(fs.readFileSync(path.join(out, LOCK_FILE_NAME), "utf8")).not.toContain('"grants"');
  });

  // main() packs the repository's own list: about 2.3 s per listed package on CI (run 47429514601, 2026-12-05),
  // so 150 s holds the list's 45-package bound with about a third to spare.
  test("an empty list writes an empty lock and packs nothing", () => {
    const planted = root({
      ...plantedPackage("provider-planted", "@acme/provider-planted", WRITING_BUILD),
      [BUNDLED_LIST]: list([]),
    });
    const out = fresh("out");
    const packed = spyOn(pack, "packProviders");
    try {
      const { answer } = captured(() => buildBundledProviders(options(planted, out)));
      expect(answer).toEqual({ refusals: [] });
      expect(packed.mock.calls.length).toBe(0);
    } finally {
      packed.mockRestore();
    }
    expect(fs.readdirSync(out)).toEqual([LOCK_FILE_NAME]);
    expect(fs.readFileSync(path.join(out, LOCK_FILE_NAME), "utf8")).toBe(serializeProvidersLock([]));

    // The command over the repository's own list: a lock with one entry for each package the list names, in its order,
    // at its package.json's name and version, exit 0.
    const shipped = fresh("shipped");
    const run = captured(() => main(["--out", shipped]));
    expect([run.answer, run.errors]).toEqual([0, []]);
    const listed = bundledProviderPackages(REPOSITORY_ROOT);
    if (!listed.ok) throw new Error(listed.refusal);
    const entries = (
      JSON.parse(fs.readFileSync(path.join(shipped, LOCK_FILE_NAME), "utf8")) as {
        entries: { name: string; version: string }[];
      }
    ).entries.map(({ name, version }) => `${name} ${version}`);
    expect(entries).toEqual(
      listed.packages.map((directory) => {
        const { name, version } = JSON.parse(
          fs.readFileSync(path.join(REPOSITORY_ROOT, directory, "package.json"), "utf8"),
        ) as { name: string; version: string };
        return `${name} ${version}`;
      }),
    );
    for (const argv of [
      [],
      ["--out"],
      ["--out", "relative/providers"],
      ["--out", shipped, "extra"],
      ["--dir", shipped],
    ]) {
      const refused = captured(() => main(argv));
      expect([argv, refused.answer, refused.errors]).toEqual([argv, 2, [USAGE]]);
    }
  }, 150_000);

  test("--native-target keeps the stated target's addon and the lock admits the directory", () => {
    const planted = root({
      ...nativePackage(),
      ...plantedPackage("provider-planted", "@acme/provider-planted", WRITING_BUILD),
      [BUNDLED_LIST]: list(["packages/provider-native", "packages/provider-planted"]),
    });
    const kept = (nativeFiles: NativeFiles): string[] => {
      const out = fresh("out");
      const { answer, errors } = captured(() => buildBundledProviders(options(planted, out, nativeFiles)));
      expect([answer, errors]).toEqual([{ refusals: [] }, []]);
      const read = readBundledProvidersLock(out);
      if (!read.read) throw new Error(read.refusal.sentence);
      expect(read.packages.map((pkg) => [pkg.name, pkg.verified])).toEqual([
        ["@acme/provider-native", true],
        ["@acme/provider-planted", true],
      ]);
      const native = read.packages[0];
      if (native === undefined || !native.verified) throw new Error("the native package is not verified");
      return native.files.map((file) => file.path).filter((file) => file.endsWith(".node"));
    };
    const [gnu, musl, darwin] = NATIVE_TARGETS.map((target) => target.file) as [string, string, string];

    expect(kept("all")).toEqual([darwin, gnu, musl]);
    expect(kept({ targets: ["linux-x64-glibc"] })).toEqual([gnu]);
    expect(kept({ targets: ["linux-x64-musl", "darwin-arm64"] })).toEqual([darwin, musl]);
    // A target no package declares keeps nothing of it, and is no error: a package without native code ignores it.
    expect(kept({ targets: ["win32-x64", "linux-x64"] })).toEqual([]);
  });

  test("--no-native-files keeps no addon", () => {
    const planted = root({ ...nativePackage(), [BUNDLED_LIST]: list(["packages/provider-native"]) });
    const out = fresh("out");
    const { answer } = captured(() => buildBundledProviders(options(planted, out, "none")));
    expect(answer).toEqual({ refusals: [] });
    const read = readBundledProvidersLock(out);
    if (!read.read) throw new Error(read.refusal.sentence);
    const [native] = read.packages;
    if (native === undefined || !native.verified) throw new Error("the native package is not verified");
    expect(native.files.map((file) => file.path).sort()).toEqual([
      "dist/index.mjs",
      MANIFEST_FILE_NAME,
      "package.json",
    ]);
  });

  test("a declared native target the step cannot read is refused by name and no lock is written", () => {
    for (const target of [
      { os: "linux", cpu: "x64", file: "../outside.node" },
      { os: "linux", cpu: "x64" },
      { os: "linux", file: "dist/acme.node" },
      "linux-x64",
    ]) {
      const files = nativePackage();
      const manifestPath = `packages/provider-native/${MANIFEST_FILE_NAME}`;
      const manifest = JSON.parse(files[manifestPath] as string);
      manifest.runtime.native[0].targets = [...NATIVE_TARGETS, target];
      files[manifestPath] = `${JSON.stringify(manifest, null, 2)}\n`;
      const planted = root({ ...files, [BUNDLED_LIST]: list(["packages/provider-native"]) });
      const out = fresh("out");
      const { answer } = captured(() => buildBundledProviders(options(planted, out, "none")));
      expect([target, answer]).toEqual([
        target,
        {
          refusals: [
            `${PREFIX}: @acme/provider-native 1.0.0: its manifest's runtime.native is not a list of packages whose targets each state a string os and cpu and a package-relative file`,
          ],
        },
      ]);
      expect(fs.existsSync(path.join(out, LOCK_FILE_NAME))).toBe(false);
    }
  });

  test("the command line states the native targets to keep, or none, or keeps every addon when it states neither", () => {
    const out = fresh("out");
    expect(bundledArguments(["--out", out])).toEqual({ out, nativeFiles: "all" });
    expect(bundledArguments(["--out", out, "--no-native-files"])).toEqual({ out, nativeFiles: "none" });
    expect(
      bundledArguments(["--out", out, "--native-target", "linux-x64-glibc", "--native-target", "win32-x64"]),
    ).toEqual({ out, nativeFiles: { targets: ["linux-x64-glibc", "win32-x64"] } });
    expect(bundledArguments(["--native-target", "darwin-arm64", "--out", out])).toEqual({
      out,
      nativeFiles: { targets: ["darwin-arm64"] },
    });
    for (const argv of [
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
    ]) {
      expect([argv, bundledArguments(argv)]).toEqual([argv, undefined]);
      const refused = captured(() => main(argv));
      expect([argv, refused.answer, refused.errors]).toEqual([argv, 2, [USAGE]]);
    }
  });

  test("a package the pack refuses leaves no lock", () => {
    const planted = root({
      ...plantedPackage("provider-planted", "@acme/provider-planted", WRITING_BUILD),
      ...plantedPackage("provider-broken", "@acme/provider-broken", FAILING_BUILD),
      [BUNDLED_LIST]: list(["packages/provider-planted", "packages/provider-broken"]),
    });
    const out = fresh("out");
    const { answer } = captured(() => buildBundledProviders(options(planted, out)));
    expect(answer.refusals.length).toBeGreaterThan(0);
    expect(answer.refusals.at(-1)).toBe(
      `providers:pack: ${path.join(planted, "packages", "provider-broken")}: wrote nothing for this package`,
    );
    expect(fs.existsSync(path.join(out, LOCK_FILE_NAME))).toBe(false);
  });

  test("the output directory must exist, be an empty directory and lie outside the repository, or nothing is written", () => {
    const planted = root({ [BUNDLED_LIST]: list([]) });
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
      const { answer } = captured(() => buildBundledProviders(options(planted, out)));
      expect([out, answer]).toEqual([out, { refusals: [`${PREFIX}: ${out}: ${why}`] }]);
    }
    expect(fs.readdirSync(inside)).toEqual([]);
    expect(fs.readdirSync(notEmpty)).toEqual(["left.txt"]);

    // A list the step refuses writes nothing either.
    const unlisted = root({});
    const out = fresh("out");
    const { answer } = captured(() => buildBundledProviders(options(unlisted, out)));
    expect(answer).toEqual({
      refusals: [`${PREFIX}: ${path.join(unlisted, ...BUNDLED_LIST.split("/"))}: the list is missing`],
    });
    expect(fs.readdirSync(out)).toEqual([]);
  });
});
