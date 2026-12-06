/**
 * The package's build, `node build.mjs`: one ES module holding the package and the SDK and nothing from under
 * `node_modules`, the valve and the guarded socket facade always among its inputs, which the pack step, the lock and
 * admission take with no exception to the rule that an artifact reads no file at run time and loads nothing it does
 * not hold.
 *
 * The bundle is built once, into a temporary directory, by the same function the CLI runs; the checks the build runs
 * over esbuild's metafile are also called on planted metafiles, and the CLI's argument refusals run `node build.mjs`
 * itself in a child, since they end its process. The real build takes a second or two, so each test that waits on it
 * carries an explicit bound.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildPackage, refuseDependencies, requireReadOnlyModules, USAGE } from "../../build-steps.mjs";
import { renderNotices } from "../../notices.mjs";
import { allNotices } from "../../src/mib";

const PACKAGE = path.resolve(import.meta.dir, "../..");
const BUILTINS = new Set(builtinModules);
const BUILD_BOUND_MS = 120_000;

let scratch = "";
let bundle = "";
let inputs: string[] = [];
/** The bundle's static imports, as esbuild recorded them: a minified bundle puts no import on a line of its own. */
let imported: string[] = [];
let builtNotices = "";

beforeAll(async () => {
  scratch = mkdtempSync(path.join(tmpdir(), "snmp-build-"));
  const metafile = path.join(scratch, "meta.json");
  await buildPackage({ outdir: path.join(scratch, "out"), metafile });
  bundle = readFileSync(path.join(scratch, "out", "dist", "index.mjs"), "utf8");
  const written = JSON.parse(readFileSync(metafile, "utf8")) as {
    inputs: Record<string, unknown>;
    outputs: Record<string, { imports: { path: string; kind: string; external?: boolean }[] }>;
  };
  inputs = Object.keys(written.inputs);
  imported = Object.values(written.outputs).flatMap((output) =>
    output.imports
      .filter((edge) => edge.external === true && edge.kind === "import-statement")
      .map((edge) => edge.path),
  );
  builtNotices = readFileSync(path.join(scratch, "out", "THIRD_PARTY_NOTICES.txt"), "utf8");
}, BUILD_BOUND_MS);

afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

/** Every file under `directory`, as POSIX paths relative to it. */
function filesUnder(directory: string): string[] {
  return readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(directory, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"))
    .sort();
}

describe("the build", () => {
  test(
    "the build writes the entry and the notices and nothing else",
    () => {
      expect(filesUnder(path.join(scratch, "out"))).toEqual(["THIRD_PARTY_NOTICES.txt", "dist/index.mjs"]);
      expect(bundle).not.toContain("createRequire");
      expect(bundle).not.toContain("import.meta.url");
      expect(bundle).not.toContain("typeof require");
      // No module name computed at run time: every require() and import() the bundle calls names a string.
      expect(bundle.match(/\brequire\(\s*[^"'`\s)]/g)).toBeNull();
      expect(bundle.match(/\bimport\(\s*[^"'`\s)]/g)).toBeNull();
      // Every import is one of Node's built-ins: the package sends datagrams through node:dgram and computes USM with
      // node:crypto, and resolves no name of its own (no node:dns).
      expect(imported.filter((name) => !BUILTINS.has(name.replace(/^node:/, "")))).toEqual([]);
      expect(imported).toContain("node:dgram");
      expect(imported).toContain("node:crypto");
      expect(imported).not.toContain("node:dns");
      // The real bundle carries the valve and the guarded socket, which is what the build checked before it wrote.
      expect(inputs).toContain("src/valve.ts");
      expect(inputs).toContain("src/transport.ts");
      // And the built notices name the bundled MIB modules, since the bundle carries their catalog.
      expect(inputs).toContain("src/mib-objects.ts");
      for (const line of allNotices()) expect(builtNotices).toContain(`\n${line}\n`);
    },
    BUILD_BOUND_MS,
  );

  test("a dependency in the metafile fails the build, naming it", () => {
    expect(() =>
      refuseDependencies({
        inputs: { "src/index.ts": {}, "../../node_modules/left-pad/index.js": {} },
      }),
    ).toThrow(
      "The bundle would carry a dependency, which this package has none of: ../../node_modules/left-pad/index.js.",
    );
    // The SDK is LibreDB's own code in either form, so a bundle of it passes.
    expect(() =>
      refuseDependencies({
        inputs: { "src/index.ts": {}, "../../node_modules/@libredb/provider-sdk/src/calls/index.ts": {} },
      }),
    ).not.toThrow();
  });

  test("a bundle without the valve or the guarded socket fails the build, naming the module", () => {
    expect(() =>
      requireReadOnlyModules({ inputs: { "src/index.ts": {}, "src/valve.ts": {}, "src/transport.ts": {} } }),
    ).not.toThrow();
    expect(() => requireReadOnlyModules({ inputs: { "src/index.ts": {}, "src/valve.ts": {} } })).toThrow(
      "The bundle would not carry src/transport.ts, the valve and the guarded socket that keep every datagram a read: the entry must reach both.",
    );
    expect(() => requireReadOnlyModules({ inputs: { "src/index.ts": {}, "src/transport.ts": {} } })).toThrow(
      "The bundle would not carry src/valve.ts,",
    );
    expect(() => requireReadOnlyModules({ inputs: { "src/index.ts": {} } })).toThrow(
      "The bundle would not carry src/valve.ts and src/transport.ts,",
    );
  });

  test("the notices name the bundled MIB modules as the provider states them", () => {
    // The workspace's SDK is read from its own directory, outside any `node_modules`, as a real build's metafile in
    // the repository names it.
    const inputs = { "src/index.ts": {}, "src/valve.ts": {}, "../provider-sdk/src/calls/index.ts": {} };
    const owner = { name: "@libredb/provider-snmp", license: "MIT" };
    const notices = renderNotices({ inputs: { ...inputs, "src/mib-objects.ts": {} } }, PACKAGE, owner);
    expect(notices).toStartWith("Third-party notices for @libredb/provider-snmp\n");
    expect(notices).toContain("@libredb/provider-sdk");
    // No third-party package: no entry is drawn.
    expect(notices).not.toContain("-".repeat(80));
    // The catalog is derived from the bundled modules, so each module's line is the one the provider shows.
    expect(allNotices().length).toBe(10);
    for (const line of allNotices()) expect(notices).toContain(`\n${line}\n`);
    // A bundle that carries no catalog names no module.
    const without = renderNotices({ inputs }, PACKAGE, owner);
    for (const line of allNotices()) expect(without).not.toContain(line);
  });

  test("the notices read each module's line from the module list, and write no line of their own", () => {
    // A planted package directory whose module list states a line no template would write: the notices carry it.
    const planted = mkdtempSync(path.join(tmpdir(), "snmp-notices-"));
    try {
      mkdirSync(path.join(planted, "src"));
      const line = `SNMPv2-MIB: a line the module list states, ${crypto.randomUUID()}.`;
      writeFileSync(
        path.join(planted, "src", "mib-modules.json"),
        JSON.stringify([
          { name: "SNMPv2-MIB", rfc: 3418, terms: "IETF Trust", describes: "the system group", notice: line },
        ]),
      );
      const owner = { name: "@libredb/provider-snmp", license: "MIT" };
      const notices = renderNotices({ inputs: { "src/index.ts": {}, "src/mib-objects.ts": {} } }, planted, owner);
      expect(notices).toContain(`\n${line}\n`);
      expect(notices).not.toContain("published in RFC 3418");
    } finally {
      rmSync(planted, { recursive: true, force: true });
    }
  });

  test.each([
    ["no argument", []],
    ["a relative --outdir", ["--outdir", "out"]],
    ["a relative --metafile", ["--outdir", path.join(tmpdir(), "snmp-build-unused"), "--metafile", "meta.json"]],
    ["an argument outside --outdir and --metafile", ["--outdir", path.join(tmpdir(), "snmp-build-unused"), "--minify"]],
  ])(
    "a relative output directory prints the usage and exits 2: %s",
    (_label, args) => {
      const node = Bun.which("node");
      if (node === null) throw new Error("node is not on PATH: the package's build runs under Node.js");
      const run = Bun.spawnSync([node, "build.mjs", ...args], { cwd: PACKAGE, stdout: "pipe", stderr: "pipe" });
      expect(run.exitCode).toBe(2);
      expect(run.stderr.toString().trim()).toBe(USAGE);
      expect(run.stdout.toString()).toBe("");
    },
    30_000,
  );
});
