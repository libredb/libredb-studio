/**
 * Thick mode, as the built package loads it (#3146, the oracle/thickMode row): with ORACLE_CLIENT_LIB_DIR unset the
 * package connects in node-oracledb's Thin mode, and with it naming a directory the package calls
 * `initOracleClient({ libDir })` before its first connection, through the driver's Thick mode addon the build copied
 * beside the bundle from the manifest's `runtime.native` (build-steps.mjs).
 *
 * node-oracledb's mode is process-wide and cannot be undone once chosen, so each case runs the built package in a
 * Node.js child of its own, bounded in memory and time, and no addon is ever loaded into this test process. The package
 * is built once, into a temporary directory, by the same function the CLI runs; the build takes seconds, so each test
 * that waits on it carries an explicit bound. No Oracle server is reached: the connection names port 1 on the loopback
 * address, which refuses at once, and a directory with no Oracle Client in it, which the addon refuses with DPI-1047.
 * Thick mode against a real server is a live leg, not run here.
 *
 * Platforms: the addon loads where the manifest declares a target for the host (darwin arm64, linux arm64 and x64 on
 * glibc, win32 x64), so CI's ubuntu, macos-latest (arm64) and windows-latest runners all reach DPI-1047; on a host with
 * no declared target the loader refuses and the driver answers NJS-045, which the case reads instead.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildPackage } from "../../build-steps.mjs";
import manifest from "../../libredb-provider.json" with { type: "json" };

const BUILD_BOUND_MS = 120_000;
const TARGETS = manifest.runtime.native.flatMap((entry) => entry.targets);

let scratch = "";
let out = "";
/** A directory that exists and holds no Oracle Client. */
let emptyClientDirectory = "";

beforeAll(async () => {
  scratch = mkdtempSync(path.join(tmpdir(), "oracle-thick-mode-"));
  out = path.join(scratch, "out");
  emptyClientDirectory = path.join(scratch, "no-client");
  mkdirSync(emptyClientDirectory);
  await buildPackage({ outdir: out });
}, BUILD_BOUND_MS);

afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

/** Whether the manifest declares a target for this host, by the loader's own reading of its libc. */
function hostHasTarget(): boolean {
  const glibc = (process.report?.getReport() as { header?: { glibcVersionRuntime?: string } } | undefined)?.header
    ?.glibcVersionRuntime;
  const libc = process.platform === "linux" ? (glibc ? "glibc" : "musl") : undefined;
  return TARGETS.some(
    (target) =>
      target.os === process.platform &&
      target.cpu === process.arch &&
      ("libc" in target ? target.libc : undefined) === libc,
  );
}

/**
 * A probe that opens the built package's session once per entry of `libDirs`, each with ORACLE_CLIENT_LIB_DIR read as
 * that entry (null for unset), and prints the message each open was refused with, as a JSON array.
 */
function opensProbe(libDirs: readonly (string | null)[]): string {
  return [
    'import { randomUUID } from "node:crypto";',
    'const record = (await import("./dist/index.mjs")).default;',
    "const messages = [];",
    `for (const libDir of ${JSON.stringify(libDirs)}) {`,
    "  const ctx = {",
    "    deadline: Date.now() + 30000,",
    "    signal: AbortSignal.timeout(30000),",
    '    env: { get: (name) => (name === "ORACLE_CLIENT_LIB_DIR" && libDir !== null ? libDir : undefined) },',
    '    engine: "oracle",',
    '    connectionId: "oracle-thick-mode",',
    '    connection: { host: "127.0.0.1", port: 1, user: "probe", password: randomUUID(), serviceName: "FREEPDB1" },',
    '    egress: { blocksPrivateHosts: false, source: "default" },',
    "    trust: { certificates: [] },",
    "    policy: { readOnly: false, sendsStatements: true, allowExternalFileAccess: false, refuseWrites: false, managed: false, literalSeedFile: false },",
    "  };",
    "  try {",
    "    await record.impl.open(ctx);",
    '    messages.push("opened");',
    "  } catch (error) {",
    "    messages.push(error.message);",
    "  }",
    "}",
    "console.log(JSON.stringify(messages));",
    "process.exit(0);",
  ].join("\n");
}

/** Runs `probe`, an ES module text, under Node.js in `cwd`, the build's output directory unless named, bounded in memory and time. */
function runNode(probe: string, cwd = out): { exitCode: number | null; messages: string[]; stderr: string } {
  const node = Bun.which("node");
  if (node === null) throw new Error("node is not on PATH: the package's build runs under Node.js");
  const run = Bun.spawnSync([node, "--max-old-space-size=256", "--input-type=module", "-e", probe], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
    timeout: 60_000,
  });
  const stdout = run.stdout.toString().trim();
  return { exitCode: run.exitCode, messages: stdout === "" ? [] : JSON.parse(stdout), stderr: run.stderr.toString() };
}

describe("Thick mode", () => {
  test(
    "ORACLE_CLIENT_LIB_DIR naming a directory with no Oracle Client is refused with the client load sentence, which proves the addon loaded",
    () => {
      const run = runNode(opensProbe([emptyClientDirectory]));
      expect([run.exitCode, run.stderr]).toEqual([0, ""]);
      const [message] = run.messages;
      if (!hostHasTarget()) {
        // The loader carries no addon for this host, which the driver reports as its missing binary.
        expect(message).toContain("NJS-045");
        expect(message).toContain("packaging defect");
        return;
      }
      // DPI-1047 is raised by the addon's own client load (ODPI-C), so the addon was loaded and run.
      expect(message).toStartWith(
        `The Oracle Client libraries in ORACLE_CLIENT_LIB_DIR=${emptyClientDirectory} could not be loaded: `,
      );
      expect(message).toContain("DPI-1047");
    },
    BUILD_BOUND_MS,
  );

  test(
    "unset, the package stays in Thin mode",
    () => {
      // The first open runs with the variable unset and is refused by the closed port, never by a client load; the
      // second, in the same process with the variable set, is refused because a Thin mode connection exists already.
      const run = runNode(opensProbe([null, emptyClientDirectory]));
      expect([run.exitCode, run.stderr]).toEqual([0, ""]);
      const [thin, thick] = run.messages;
      expect(thin).not.toContain("ORACLE_CLIENT_LIB_DIR");
      expect(thin).not.toContain("Thick mode");
      expect(thick).toContain(`ORACLE_CLIENT_LIB_DIR=${emptyClientDirectory}`);
      expect(thick).toContain("NJS-118");
    },
    BUILD_BOUND_MS,
  );

  test(
    "a build that left every addon out is refused as the driver's missing binary, a packaging defect, not a bad path",
    () => {
      // A channel that ships no addon for its platform (the VS Code extension, a musl image) keeps the bundle and the
      // loader without the addon files.
      const pruned = path.join(scratch, "pruned");
      mkdirSync(path.join(pruned, "dist", "oracledb"), { recursive: true });
      for (const file of ["dist/index.mjs", "dist/oracledb/thick-addon.cjs"]) {
        copyFileSync(path.join(out, ...file.split("/")), path.join(pruned, ...file.split("/")));
      }
      const run = runNode(opensProbe([emptyClientDirectory]), pruned);
      expect([run.exitCode, run.stderr]).toEqual([0, ""]);
      const [message] = run.messages;
      expect(message).toStartWith(
        `This build has no node-oracledb Thick mode binary for ${process.platform}-${process.arch}, so ORACLE_CLIENT_LIB_DIR=${emptyClientDirectory} could not be used: `,
      );
      expect(message).toContain("NJS-045");
      expect(message).toContain(hostHasTarget() ? "Cannot find module" : "carries no Thick mode addon");
    },
    BUILD_BOUND_MS,
  );
});
