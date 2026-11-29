/**
 * The bundled step (scripts/bundled-providers.ts, `bun scripts/bundled-providers.ts --out <directory>`): it reads the
 * distribution list `distribution/bundled-providers.json`, which names provider packages of the repository, each once,
 * packs the listed packages with the pack step into an empty directory outside the repository and locks that directory
 * with the lock command, so the lock a payload ships is written as an operator's is, with LibreDB's reviewed grants of
 * `distribution/provider-grants.json` in the entries of the packages they key.
 *
 * Every planted package lives in a planted root under the system's temporary directory, never under the repository's
 * packages/: the isolation ratchet counts any `packages/provider-<id>/` directory there as an engine. A build is a
 * fixed script the test writes, run by Node.js on PATH. Paths are compared by real path, since macOS reaches the
 * temporary directory through `/var`, a link to `/private/var`. No file mode is asserted.
 */
import { afterAll, describe, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import path from "node:path";
import { MANIFEST_FILE_NAME } from "@/lib/provider-host/provider-artifact";
import { readProvidersLock } from "@/lib/provider-host/providers-lock";
import { LOCK_FILE_NAME, serializeProvidersLock } from "@/lib/provider-host/providers-lock-format";
import { generatedDigest, packageRow } from "../../helpers/package-catalog";
import { plantedRoot, removePlantedRoot } from "../../helpers/planted-package";
import { removeScratch, scratchDirectory } from "../../helpers/provider-artifacts";
import {
  BUNDLED_LIST,
  buildBundledProviders,
  bundledProviderPackages,
  main,
  PROVIDER_GRANTS,
} from "../../../scripts/bundled-providers";
import * as pack from "../../../scripts/providers-pack";
import { providerPackageDirectories } from "../../../scripts/workspace-packages.mjs";

const REPOSITORY_ROOT = fs.realpathSync.native(path.resolve(import.meta.dir, "..", "..", ".."));
const PREFIX = "bundled-providers";
const USAGE = "Usage: bun scripts/bundled-providers.ts --out <absolute directory>";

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

/**
 * A planted root holding `files`, its node_modules a link to the repository's install; its real path. Its reviewed
 * grants file is an empty list unless `files` holds one.
 */
function root(files: Readonly<Record<string, string>>): string {
  const planted = fs.realpathSync.native(
    plantedRoot({ copy: [], workspaces: true, files: { [PROVIDER_GRANTS]: "[]\n", ...files }, linkNodeModules: true }),
  );
  roots.push(planted);
  return planted;
}

/** The files of a provider package `packages/<directory>/` whose `node build.mjs` runs `build`. */
function plantedPackage(directory: string, name: string, build: string): Record<string, string> {
  const id = directory.replace(/[^a-z]/g, "").slice(0, 32);
  return {
    [`packages/${directory}/package.json`]: `${JSON.stringify(
      { name, version: "1.0.0", private: true, type: "module", scripts: { build: "node build.mjs" } },
      null,
      2,
    )}\n`,
    [`packages/${directory}/${MANIFEST_FILE_NAME}`]: `${JSON.stringify(
      { engines: [{ id }], runtime: { entry: "dist/index.mjs" } },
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

/** The digest the pack step gives the package `directory` of the planted root `repositoryRoot`, packed on its own. */
function packedDigest(repositoryRoot: string, directory: string): string {
  const result = pack.packProviders({
    repositoryRoot,
    out: fresh("digest-out"),
    packageDirectories: [path.join(repositoryRoot, ...directory.split("/"))],
    temporaryRoot: fresh("digest-temporary"),
    environment: process.env,
  });
  const [packed] = result.packed;
  if (result.refusals.length > 0 || packed === undefined) throw new Error(result.refusals.join("\n"));
  return packed.digest;
}

/** Writes `rows` as the reviewed grants file of the planted root `repositoryRoot`. */
function writeGrants(repositoryRoot: string, rows: readonly unknown[]): void {
  fs.writeFileSync(path.join(repositoryRoot, ...PROVIDER_GRANTS.split("/")), `${JSON.stringify(rows, null, 2)}\n`);
}

/** The options the step takes for the planted root `repositoryRoot`, writing into `out`. */
function options(repositoryRoot: string, out: string) {
  return { repositoryRoot, out, temporaryRoot: fresh("temporary"), environment: process.env };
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

  test("the bundled step writes each listed package's reviewed grants into its lock entry", () => {
    const planted = root({
      ...plantedPackage("provider-granted", "@acme/provider-granted", WRITING_BUILD),
      ...plantedPackage("provider-plain", "@acme/provider-plain", WRITING_BUILD),
      [BUNDLED_LIST]: list(["packages/provider-granted", "packages/provider-plain"]),
    });
    expect(PROVIDER_GRANTS).toBe("distribution/provider-grants.json");
    const key = {
      name: "@acme/provider-granted",
      version: "1.0.0",
      digest: packedDigest(planted, "packages/provider-granted"),
    };
    const row = packageRow(key, "providergranted", { agentExecution: true });
    writeGrants(planted, [row]);
    const out = fresh("out");
    const { answer, errors } = captured(() => buildBundledProviders(options(planted, out)));
    expect([answer, errors]).toEqual([{ refusals: [] }, []]);

    const read = readProvidersLock(out, []);
    if (!read.read) throw new Error(read.refusal.sentence);
    // The reviewed package's entry carries its row's grants; a listed package with no row carries none.
    expect(read.packages.map((pkg) => [pkg.name, pkg.verified, pkg.verified && pkg.grants])).toEqual([
      ["@acme/provider-granted", true, [{ engine: "providergranted", grants: row.grants }]],
      ["@acme/provider-plain", true, []],
    ]);
  });

  test("a reviewed grant for a package the list does not name, or for another digest, fails the step by name and writes no lock", () => {
    const planted = root({
      ...plantedPackage("provider-listed", "@acme/provider-listed", WRITING_BUILD),
      ...plantedPackage("provider-unlisted", "@acme/provider-unlisted", WRITING_BUILD),
      [BUNDLED_LIST]: list(["packages/provider-listed"]),
    });
    const grantsFile = path.join(planted, ...PROVIDER_GRANTS.split("/"));
    const digest = packedDigest(planted, "packages/provider-listed");
    const stale = generatedDigest();
    const cases: [unknown[], string][] = [
      [
        [packageRow({ name: "@acme/provider-unlisted", version: "1.0.0", digest }, "providerunlisted")],
        `providers:lock: ${grantsFile}: row 0 grants providerunlisted of @acme/provider-unlisted 1.0.0, a package the directory does not hold`,
      ],
      [
        [packageRow({ name: "@acme/provider-listed", version: "1.0.0", digest: stale }, "providerlisted")],
        `providers:lock: ${grantsFile}: row 0 grants providerlisted of @acme/provider-listed 1.0.0 under the digest ${stale}, and the directory's @acme/provider-listed 1.0.0 has the digest ${digest}`,
      ],
    ];
    for (const [rows, why] of cases) {
      writeGrants(planted, rows);
      const out = fresh("out");
      const { answer, errors } = captured(() => buildBundledProviders(options(planted, out)));
      expect(errors).toEqual([why, "providers:lock wrote nothing"]);
      expect(answer).toEqual({
        refusals: [
          `${PREFIX}: ${out}: the lock command exited with 1; the reviewed grants of ${grantsFile} are keyed by each package's pack, as \`bun run providers:key -- --dir <its directory under ${out}>\` prints them`,
        ],
      });
      expect(fs.existsSync(path.join(out, LOCK_FILE_NAME))).toBe(false);
    }

    // A missing reviewed grants file fails the step the same way.
    fs.rmSync(grantsFile);
    const out = fresh("out");
    const { answer, errors } = captured(() => buildBundledProviders(options(planted, out)));
    expect(errors).toEqual([
      `providers:lock: ${grantsFile}: the grants file does not exist`,
      "providers:lock wrote nothing",
    ]);
    expect(answer.refusals).toHaveLength(1);
    expect(fs.existsSync(path.join(out, LOCK_FILE_NAME))).toBe(false);
  });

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
