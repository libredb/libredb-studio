/**
 * The bundled step (scripts/bundled-providers.ts, `bun scripts/bundled-providers.ts --out <directory>`): it reads the
 * distribution list `distribution/bundled-providers.json`, which names provider packages of the repository, each once,
 * packs the listed packages with the pack step into an empty directory outside the repository, keeps and requires the
 * native files of the targets its command line states, and locks that directory with the lock command, so the lock a
 * payload ships is written as an operator's is. It carries no grant: a bundled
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
  "Usage: bun scripts/bundled-providers.ts --out <absolute directory> [--native-target <os>-<cpu>[-<libc>] ... | --no-native-files] [--without-native <package name> ...] [--variant <name>]";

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

/** The list text naming `packages`, and stating `variants` where it is given. */
function list(packages: readonly unknown[], variants?: unknown): string {
  return `${JSON.stringify(variants === undefined ? { packages } : { packages, variants }, null, 2)}\n`;
}

/**
 * The options the step takes for the planted root `repositoryRoot`, writing into `out`, keeping `nativeFiles` but every
 * native file of the packages `withoutNative` names and of those the list's variant `variant` names.
 */
function options(
  repositoryRoot: string,
  out: string,
  nativeFiles: NativeFiles = "all",
  withoutNative: readonly string[] = [],
  variant: string | undefined = undefined,
) {
  return {
    repositoryRoot,
    out,
    temporaryRoot: fresh("temporary"),
    environment: process.env,
    nativeFiles,
    withoutNative,
    variant,
  };
}

/** The addons the native planted package's build writes, each with the target its manifest declares it for. */
const NATIVE_TARGETS = [
  { os: "linux", cpu: "x64", libc: "glibc", file: "dist/native/acme.linux-x64-gnu.node" },
  { os: "linux", cpu: "x64", libc: "musl", file: "dist/native/acme.linux-x64-musl.node" },
  { os: "darwin", cpu: "arm64", file: "dist/native/acme.darwin-arm64.node" },
];

/** Two targets whose addons each load shared libraries from beside them, as DuckDB's do. */
const LIBRARY_TARGETS = [
  {
    os: "linux",
    cpu: "x64",
    libc: "glibc",
    file: "dist/linked/linux-x64/acme.node",
    libraries: ["dist/linked/linux-x64/libacme.so"],
  },
  {
    os: "linux",
    cpu: "x64",
    libc: "musl",
    file: "dist/linked/linux-x64-musl/acme.node",
    libraries: ["dist/linked/linux-x64-musl/libacme.so", "dist/linked/linux-x64-musl/libacme-extra.so"],
  },
];

/** A declared native target as the planted manifests state it. */
interface PlantedTarget {
  readonly os: string;
  readonly cpu: string;
  readonly libc?: string;
  readonly file: string;
  readonly libraries?: readonly string[];
}

/**
 * A provider package `packages/<directory>/` named `name` whose manifest declares `targets` under `runtime.native` and
 * whose build writes, empty, each of their files and libraries but those `unwritten` names, beside an entry that loads
 * none of them.
 */
function nativePackage(
  directory = "provider-native",
  name = "@acme/provider-native",
  targets: readonly PlantedTarget[] = NATIVE_TARGETS,
  unwritten: readonly string[] = [],
): Record<string, string> {
  const written = targets
    .flatMap((target) => [target.file, ...(target.libraries ?? [])])
    .filter((file) => !unwritten.includes(file));
  return {
    [`packages/${directory}/package.json`]: `${JSON.stringify(
      {
        name,
        version: "1.0.0",
        private: true,
        type: "module",
        scripts: { build: "node build.mjs" },
      },
      null,
      2,
    )}\n`,
    [`packages/${directory}/${MANIFEST_FILE_NAME}`]: `${JSON.stringify(
      {
        engines: [{ id: directory.replace(/[^a-z]/g, "") }],
        runtime: {
          entry: "dist/index.mjs",
          native: [{ package: "acme-native", version: "1.0.0", targets, nodeApi: 8 }],
        },
      },
      null,
      2,
    )}\n`,
    [`packages/${directory}/build.mjs`]: [
      WRITING_BUILD,
      `for (const file of ${JSON.stringify(written)}) {`,
      "  mkdirSync(path.dirname(path.join(outdir, file)), { recursive: true });",
      '  writeFileSync(path.join(outdir, file), "");',
      "}",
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
      variants: new Map(),
    });
    expect(bundledProviderPackages(withList(list([])))).toEqual({ ok: true, packages: [], variants: new Map() });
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
      [
        '{ "packages": [], "engines": [] }\n',
        'the list has the key "engines", and its keys are "packages" and "variants"',
      ],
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

  test("the list's variants name listed packages, each once, and are refused by name otherwise", () => {
    const planted = {
      ...plantedPackage("provider-planted", "@acme/provider-planted", WRITING_BUILD),
      ...plantedPackage("provider-other", "@acme/provider-other", WRITING_BUILD),
      ...plantedPackage("provider-unlisted", "@acme/provider-unlisted", WRITING_BUILD),
    };
    const packages = ["packages/provider-planted", "packages/provider-other"];
    const withVariants = (variants: unknown): string => root({ ...planted, [BUNDLED_LIST]: list(packages, variants) });

    expect(
      bundledProviderPackages(
        withVariants({
          slim: { withoutNative: ["packages/provider-other", "packages/provider-planted"] },
          "tiny-2": { withoutNative: ["packages/provider-planted"] },
        }),
      ),
    ).toEqual({
      ok: true,
      packages,
      variants: new Map([
        ["slim", ["packages/provider-other", "packages/provider-planted"]],
        ["tiny-2", ["packages/provider-planted"]],
      ]),
    });
    expect(bundledProviderPackages(withVariants({}))).toEqual({ ok: true, packages, variants: new Map() });
    // The shipped list's variants each name packages it lists, each once.
    const shippedList = bundledProviderPackages(REPOSITORY_ROOT);
    if (!shippedList.ok) throw new Error(shippedList.refusal);
    for (const [name, directories] of shippedList.variants) {
      expect([name, directories.filter((directory) => !shippedList.packages.includes(directory))]).toEqual([name, []]);
      expect([name, new Set(directories).size]).toEqual([name, directories.length]);
    }

    const cases: [unknown, string][] = [
      [[], 'the list\'s "variants" is not an object'],
      ["slim", 'the list\'s "variants" is not an object'],
      [
        { Slim: { withoutNative: packages } },
        'the variant name "Slim" is not lower-case letters, digits and hyphens, starting with a letter',
      ],
      [
        { "-slim": { withoutNative: packages } },
        'the variant name "-slim" is not lower-case letters, digits and hyphens, starting with a letter',
      ],
      [
        { "": { withoutNative: packages } },
        'the variant name "" is not lower-case letters, digits and hyphens, starting with a letter',
      ],
      [{ slim: [] }, 'the variant "slim" is not an object whose one key is "withoutNative"'],
      [{ slim: {} }, 'the variant "slim" is not an object whose one key is "withoutNative"'],
      [
        { slim: { withoutNative: packages, packages } },
        'the variant "slim" is not an object whose one key is "withoutNative"',
      ],
      [
        { slim: { withoutNative: "packages/provider-planted" } },
        'the variant "slim"\'s "withoutNative" is not an array of one entry or more',
      ],
      [{ slim: { withoutNative: [] } }, 'the variant "slim"\'s "withoutNative" is not an array of one entry or more'],
      [
        { slim: { withoutNative: ["packages/provider-planted", 7] } },
        "the entry variants.slim.withoutNative[1] is not a string",
      ],
      [
        { slim: { withoutNative: ["packages/provider-unlisted"] } },
        'the entry "packages/provider-unlisted" of the variant "slim" is not a package the list names',
      ],
      [
        { slim: { withoutNative: ["packages/provider-planted", "packages/provider-planted"] } },
        'the entry "packages/provider-planted" of the variant "slim" is listed twice',
      ],
    ];
    for (const [variants, why] of cases) {
      const refused = withVariants(variants);
      expect([variants, bundledProviderPackages(refused)]).toEqual([
        variants,
        { ok: false, refusal: `${PREFIX}: ${path.join(refused, ...BUNDLED_LIST.split("/"))}: ${why}` },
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

  test("a target's libraries are kept and removed with its addon", () => {
    const planted = root({
      ...nativePackage("provider-linked", "@acme/provider-linked", LIBRARY_TARGETS),
      [BUNDLED_LIST]: list(["packages/provider-linked"]),
    });
    const kept = (nativeFiles: NativeFiles): string[] => {
      const out = fresh("out");
      const { answer, errors } = captured(() => buildBundledProviders(options(planted, out, nativeFiles)));
      expect([answer, errors]).toEqual([{ refusals: [] }, []]);
      const read = readBundledProvidersLock(out);
      if (!read.read) throw new Error(read.refusal.sentence);
      const [linked] = read.packages;
      if (linked === undefined || !linked.verified) throw new Error("the linked package is not verified");
      return linked.files.map((file) => file.path).filter((file) => file.startsWith("dist/linked/"));
    };
    const [glibc, musl] = LIBRARY_TARGETS.map((target) => [target.file].concat(target.libraries)) as [
      string[],
      string[],
    ];

    expect(kept("all")).toEqual([...glibc, ...musl].sort());
    expect(kept({ targets: ["linux-x64-glibc"] })).toEqual([...glibc].sort());
    expect(kept({ targets: ["linux-x64-musl"] })).toEqual([...musl].sort());
    expect(kept("none")).toEqual([]);
  });

  test("--without-native removes one package's native files", () => {
    const planted = root({
      ...nativePackage("provider-linked", "@acme/provider-linked", LIBRARY_TARGETS),
      ...nativePackage(),
      ...plantedPackage("provider-planted", "@acme/provider-planted", WRITING_BUILD),
      [BUNDLED_LIST]: list(["packages/provider-linked", "packages/provider-native", "packages/provider-planted"]),
    });
    const nativeOf = (out: string): [string, string[]][] => {
      const read = readBundledProvidersLock(out);
      if (!read.read) throw new Error(read.refusal.sentence);
      return read.packages.map((pkg) => {
        if (!pkg.verified) throw new Error(`${pkg.name} is not verified`);
        return [pkg.name, pkg.files.map((file) => file.path).filter((file) => /^dist\/(?:linked|native)\//.test(file))];
      });
    };

    // The named package keeps none of its files whatever targets are stated; another package keeps its stated target.
    const out = fresh("out");
    const { answer, errors } = captured(() =>
      buildBundledProviders(options(planted, out, { targets: ["linux-x64-glibc"] }, ["@acme/provider-linked"])),
    );
    expect([answer, errors]).toEqual([{ refusals: [] }, []]);
    expect(nativeOf(out)).toEqual([
      ["@acme/provider-linked", []],
      ["@acme/provider-native", ["dist/native/acme.linux-x64-gnu.node"]],
      ["@acme/provider-planted", []],
    ]);
    const every = fresh("out");
    expect(
      captured(() => buildBundledProviders(options(planted, every, "all", ["@acme/provider-native"]))).answer,
    ).toEqual({ refusals: [] });
    expect(nativeOf(every)).toEqual([
      ["@acme/provider-linked", LIBRARY_TARGETS.flatMap((target) => [target.file].concat(target.libraries)).sort()],
      ["@acme/provider-native", []],
      ["@acme/provider-planted", []],
    ]);

    // A name the list does not pack, or a package that declares no runtime.native, is refused by name, and no lock.
    for (const [name, why] of [
      ["@acme/provider-missing", "the bundled list packs no package of that name"],
      ["@acme/provider-planted", "the package @acme/provider-planted 1.0.0 declares no runtime.native"],
    ] as const) {
      const refused = fresh("out");
      const run = captured(() =>
        buildBundledProviders(options(planted, refused, "all", ["@acme/provider-native", name])),
      );
      expect([name, run.answer]).toEqual([name, { refusals: [`${PREFIX}: --without-native ${name}: ${why}`] }]);
      expect(fs.existsSync(path.join(refused, LOCK_FILE_NAME))).toBe(false);
    }
    // An empty list packs nothing, so any name it is handed is one it does not pack.
    const empty = root({ [BUNDLED_LIST]: list([]) });
    const emptyOut = fresh("out");
    expect(
      captured(() => buildBundledProviders(options(empty, emptyOut, "all", ["@acme/provider-native"]))).answer,
    ).toEqual({
      refusals: [`${PREFIX}: --without-native @acme/provider-native: the bundled list packs no package of that name`],
    });
    expect(fs.existsSync(path.join(emptyOut, LOCK_FILE_NAME))).toBe(false);
  });

  test("--variant leaves out the native files of the packages its variant lists, as --without-native does for the same package, tree and lock equal", () => {
    const planted = root({
      ...nativePackage("provider-linked", "@acme/provider-linked", LIBRARY_TARGETS),
      ...nativePackage(),
      ...plantedPackage("provider-planted", "@acme/provider-planted", WRITING_BUILD),
      [BUNDLED_LIST]: list(["packages/provider-linked", "packages/provider-native", "packages/provider-planted"], {
        slim: { withoutNative: ["packages/provider-linked"] },
      }),
    });
    /** Every file under `directory`, by its POSIX relative path, with its bytes in hexadecimal. */
    const tree = (directory: string): [string, string][] =>
      (fs.readdirSync(directory, { recursive: true }) as string[])
        .map((entry) => entry.split(path.sep).join("/"))
        .filter((entry) => fs.statSync(path.join(directory, ...entry.split("/"))).isFile())
        .sort()
        .map((entry) => [entry, fs.readFileSync(path.join(directory, ...entry.split("/"))).toString("hex")]);
    const targets: NativeFiles = { targets: ["linux-x64-glibc", "linux-x64-musl"] };

    const byVariant = fresh("out");
    const variant = captured(() => buildBundledProviders(options(planted, byVariant, targets, [], "slim")));
    const byName = fresh("out");
    const named = captured(() => buildBundledProviders(options(planted, byName, targets, ["@acme/provider-linked"])));
    expect([variant.answer, variant.errors]).toEqual([{ refusals: [] }, []]);
    expect([named.answer, named.errors]).toEqual([{ refusals: [] }, []]);
    // The same tree, lock included, and the same native lines: the variant's package keeps none of its files.
    expect(tree(byVariant)).toEqual(tree(byName));
    expect(tree(byVariant).filter(([file]) => file.startsWith("@acme/provider-linked/1.0.0/dist/linked/"))).toEqual([]);
    // The lock command's lines name the directory it wrote, so each run's directory is set aside.
    expect(variant.output.map((line) => line.replace(byVariant, "<out>"))).toEqual(
      named.output.map((line) => line.replace(byName, "<out>")),
    );
    expect(variant.output.filter((line) => line.startsWith("native "))).toEqual([
      `native @acme/provider-native 1.0.0 linux-x64-glibc ${(NATIVE_TARGETS[0] as PlantedTarget).file}`,
      `native @acme/provider-native 1.0.0 linux-x64-musl ${(NATIVE_TARGETS[1] as PlantedTarget).file}`,
    ]);
    // Beside --without-native naming the same package, or another, the variant's packages join the named ones.
    const both = fresh("out");
    expect(
      captured(() =>
        buildBundledProviders(
          options(planted, both, targets, ["@acme/provider-linked", "@acme/provider-native"], "slim"),
        ),
      ).answer,
    ).toEqual({ refusals: [] });
    expect(tree(both).filter(([file]) => /\/dist\/(?:linked|native)\//.test(file))).toEqual([]);
  });

  test("a variant the list does not hold is refused", () => {
    const planted = root({
      ...nativePackage(),
      ...plantedPackage("provider-planted", "@acme/provider-planted", WRITING_BUILD),
      [BUNDLED_LIST]: list(["packages/provider-native", "packages/provider-planted"], {
        slim: { withoutNative: ["packages/provider-native"] },
        plain: { withoutNative: ["packages/provider-planted"] },
      }),
    });
    // A name the list does not hold is refused before anything is packed, and no lock is written.
    const out = fresh("out");
    const packed = spyOn(pack, "packProviders");
    try {
      expect(captured(() => buildBundledProviders(options(planted, out, "all", [], "absent"))).answer).toEqual({
        refusals: [`${PREFIX}: --variant absent: the bundled list holds no variant of that name`],
      });
      expect(packed.mock.calls.length).toBe(0);
    } finally {
      packed.mockRestore();
    }
    expect(fs.readdirSync(out)).toEqual([]);
    // A variant naming a package that declares no runtime.native is refused as --without-native is, and no lock.
    const plain = fresh("out");
    expect(captured(() => buildBundledProviders(options(planted, plain, "all", [], "plain"))).answer).toEqual({
      refusals: [`${PREFIX}: --variant plain: the package @acme/provider-planted 1.0.0 declares no runtime.native`],
    });
    expect(fs.existsSync(path.join(plain, LOCK_FILE_NAME))).toBe(false);
    // The command refuses an unknown variant with exit 1, the sentence on standard error.
    const run = captured(() => main(["--out", fresh("out"), "--variant", "absent"]));
    expect([run.answer, run.errors]).toEqual([
      1,
      [`${PREFIX}: --variant absent: the bundled list holds no variant of that name`],
    ]);
  });

  test("a stated target a package declares must hold its addon and each library after the build, or the step is refused by name and writes no lock", () => {
    const [glibc, musl] = LIBRARY_TARGETS as readonly PlantedTarget[] as [PlantedTarget, PlantedTarget];
    const [, muslExtra] = musl.libraries as [string, string];
    const planted = root({
      ...nativePackage("provider-linked", "@acme/provider-linked", LIBRARY_TARGETS, [glibc.file, muslExtra]),
      ...nativePackage("provider-native", "@acme/provider-native", NATIVE_TARGETS, [
        (NATIVE_TARGETS[2] as PlantedTarget).file,
      ]),
      [BUNDLED_LIST]: list(["packages/provider-linked", "packages/provider-native"]),
    });
    const refusal = (label: string, file: string, target: string): string =>
      `${PREFIX}: ${label}: its build wrote no ${file}, which its manifest declares for the target ${target}; the install holds no native package for that target, so reinstall with bun install --frozen-lockfile`;

    // Every missing addon and library of a stated target is named, the package's other files notwithstanding.
    const out = fresh("out");
    const { answer, output } = captured(() =>
      buildBundledProviders(options(planted, out, { targets: ["linux-x64-glibc", "linux-x64-musl", "darwin-arm64"] })),
    );
    expect(answer).toEqual({
      refusals: [
        refusal("@acme/provider-linked 1.0.0", glibc.file, "linux-x64-glibc"),
        refusal("@acme/provider-linked 1.0.0", muslExtra, "linux-x64-musl"),
        refusal("@acme/provider-native 1.0.0", (NATIVE_TARGETS[2] as PlantedTarget).file, "darwin-arm64"),
      ],
    });
    expect(output.filter((line) => line.startsWith("native "))).toEqual([]);
    expect(fs.existsSync(path.join(out, LOCK_FILE_NAME))).toBe(false);

    // A missing file of a target that is not stated is removed with its target and required by no one.
    const musls = fresh("out");
    expect(
      captured(() => buildBundledProviders(options(planted, musls, { targets: ["linux-x64-musl"] }))).answer,
    ).toEqual({ refusals: [refusal("@acme/provider-linked 1.0.0", muslExtra, "linux-x64-musl")] });
    const linux = fresh("out");
    expect(
      captured(() =>
        buildBundledProviders(options(planted, linux, { targets: ["linux-x64-glibc"] }, ["@acme/provider-linked"])),
      ).answer,
    ).toEqual({ refusals: [] });
  });

  test("under no stated target and under --no-native-files nothing is required", () => {
    const declared = NATIVE_TARGETS.map((target) => target.file);
    const planted = root({
      ...nativePackage("provider-native", "@acme/provider-native", NATIVE_TARGETS, declared),
      [BUNDLED_LIST]: list(["packages/provider-native"]),
    });
    for (const nativeFiles of ["all", "none", { targets: ["win32-x64"] }] as NativeFiles[]) {
      const out = fresh("out");
      const { answer, errors, output } = captured(() => buildBundledProviders(options(planted, out, nativeFiles)));
      expect([nativeFiles, answer, errors]).toEqual([nativeFiles, { refusals: [] }, []]);
      expect([nativeFiles, output.filter((line) => line.startsWith("native "))]).toEqual([nativeFiles, []]);
      expect(fs.existsSync(path.join(out, LOCK_FILE_NAME))).toBe(true);
    }
  });

  test("a package named by --without-native is required to hold nothing", () => {
    const planted = root({
      ...nativePackage(
        "provider-linked",
        "@acme/provider-linked",
        LIBRARY_TARGETS,
        LIBRARY_TARGETS.flatMap((target) => [target.file, ...target.libraries]),
      ),
      ...nativePackage(),
      [BUNDLED_LIST]: list(["packages/provider-linked", "packages/provider-native"]),
    });
    const out = fresh("out");
    const { answer, errors, output } = captured(() =>
      buildBundledProviders(
        options(planted, out, { targets: ["linux-x64-glibc", "linux-x64-musl"] }, ["@acme/provider-linked"]),
      ),
    );
    expect([answer, errors]).toEqual([{ refusals: [] }, []]);
    expect(output.filter((line) => line.startsWith("native "))).toEqual([
      `native @acme/provider-native 1.0.0 linux-x64-glibc ${(NATIVE_TARGETS[0] as PlantedTarget).file}`,
      `native @acme/provider-native 1.0.0 linux-x64-musl ${(NATIVE_TARGETS[1] as PlantedTarget).file}`,
    ]);
  });

  test("the step prints one native line per kept file, in order", () => {
    const planted = root({
      ...nativePackage(),
      ...nativePackage("provider-linked", "@acme/provider-linked", LIBRARY_TARGETS),
      ...plantedPackage("provider-planted", "@acme/provider-planted", WRITING_BUILD),
      [BUNDLED_LIST]: list(["packages/provider-native", "packages/provider-planted", "packages/provider-linked"]),
    });
    const out = fresh("out");
    const { answer, errors, output } = captured(() =>
      buildBundledProviders(options(planted, out, { targets: ["linux-x64-musl", "linux-x64-glibc"] })),
    );
    expect([answer, errors]).toEqual([{ refusals: [] }, []]);
    // Code unit order over the whole line, whatever the list's, the manifests' or the command line's order.
    expect(output.filter((line) => line.startsWith("native "))).toEqual([
      "native @acme/provider-linked 1.0.0 linux-x64-glibc dist/linked/linux-x64/acme.node",
      "native @acme/provider-linked 1.0.0 linux-x64-glibc dist/linked/linux-x64/libacme.so",
      "native @acme/provider-linked 1.0.0 linux-x64-musl dist/linked/linux-x64-musl/acme.node",
      "native @acme/provider-linked 1.0.0 linux-x64-musl dist/linked/linux-x64-musl/libacme-extra.so",
      "native @acme/provider-linked 1.0.0 linux-x64-musl dist/linked/linux-x64-musl/libacme.so",
      "native @acme/provider-native 1.0.0 linux-x64-glibc dist/native/acme.linux-x64-gnu.node",
      "native @acme/provider-native 1.0.0 linux-x64-musl dist/native/acme.linux-x64-musl.node",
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

  test("a declared native target the step cannot read is refused by name and no lock is written", () => {
    for (const target of [
      { os: "linux", cpu: "x64", file: "../outside.node" },
      { os: "linux", cpu: "x64" },
      { os: "linux", file: "dist/acme.node" },
      "linux-x64",
      { os: "linux", cpu: "x64", file: "dist/acme.node", libraries: ["../outside.so"] },
      { os: "linux", cpu: "x64", file: "dist/acme.node", libraries: ["dist/./libacme.so"] },
      { os: "linux", cpu: "x64", file: "dist/acme.node", libraries: "dist/libacme.so" },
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
            `${PREFIX}: @acme/provider-native 1.0.0: its manifest's runtime.native is not a list of packages whose targets each state a string os and cpu, a package-relative file and, where they state libraries, a list of package-relative libraries`,
          ],
        },
      ]);
      expect(fs.existsSync(path.join(out, LOCK_FILE_NAME))).toBe(false);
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
    for (const argv of [
      ["--out", out, "--variant", "alpine-slim", "--variant", "alpine-slim"],
      ["--out", out, "--variant", "alpine-slim", "--variant", "other"],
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
