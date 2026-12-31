/**
 * Unit tests for the Homebrew direct-run wrapper's data/state directory
 * default (issue #135), and for the agent's run history beside it. Exercises
 * the real packaged wrapper script (the `bin/"libredb-studio"` heredoc in the
 * .rb.tmpl) as a subprocess against a stub "node" that only echoes the
 * variables - no real server starts.
 */
import { afterEach, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MISSING_POSIX_FILE_MODES, describeIf, missingPosixShell, posixShell, testIf } from "../helpers/posix-tools";
import { type Caller, NO_TERMINAL, runFrom, SERVICES, TERMINAL } from "../helpers/systemd-environment";

/*
  A Homebrew formula's wrapper, run against a stub `node` that is a `#!/bin/sh` script made runnable
  with chmod 0755. Homebrew has no Windows edition, and Windows has neither the shell on a
  PowerShell PATH (`Bun.spawnSync(["bash", ...])` THROWS "Executable not found in $PATH", measured
  in this worktree) nor a mode bit for the stub, so the skip names the artifact instead of leaving a
  Windows contributor to read a spawn error as a defect in the formula.
*/
const BASH = posixShell("bash");
const CANNOT_RUN = missingPosixShell("bash") ?? MISSING_POSIX_FILE_MODES;

const STUB_NODE_SCRIPT =
  '#!/bin/sh\necho "STORAGE_SQLITE_PATH=$STORAGE_SQLITE_PATH"\n' +
  'echo "WORKFLOW_LOCAL_DATA_DIR=$WORKFLOW_LOCAL_DATA_DIR"\necho "STORAGE_PROVIDER=$STORAGE_PROVIDER"\necho "LIBREDB_ADMIN_FILE_ACCESS=$LIBREDB_ADMIN_FILE_ACCESS"\n';

function writeStubNode(binDir: string): string {
  mkdirSync(binDir, { recursive: true });
  const nodePath = join(binDir, "node");
  writeFileSync(nodePath, STUB_NODE_SCRIPT);
  chmodSync(nodePath, 0o755);
  return nodePath;
}

describeIf(CANNOT_RUN, "packaging/homebrew/libredb-studio.rb.tmpl data dir (#135)", () => {
  const template = readFileSync(join(import.meta.dir, "../../packaging/homebrew/libredb-studio.rb.tmpl"), "utf8");
  const heredocMatch = /\(bin\/"libredb-studio"\)\.write <<~SCRIPT\n([\s\S]*?)\n\s*SCRIPT\b/.exec(template);
  if (!heredocMatch) throw new Error('could not locate the bin/"libredb-studio" heredoc in the Homebrew template');
  const rawScript = heredocMatch[1];

  const fixtureRoots: string[] = [];

  afterEach(() => {
    for (const root of fixtureRoots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  function runWrapper(env: Record<string, string> = {}, caller?: Caller) {
    const dir = mkdtempSync(join(tmpdir(), "libredb-brew-datadir-"));
    fixtureRoots.push(dir);
    const nodePath = writeStubNode(join(dir, "keg-libexec"));
    const serverPath = join(dir, "keg-libexec", "server.js");
    writeFileSync(serverPath, "");
    // Simulates $(brew --prefix)/var - a sibling of the versioned Cellar keg,
    // not a path under it.
    const brewVar = join(dir, "brew-var");
    const script = rawScript
      .replaceAll('#{Formula["node@24"].opt_bin}/node', nodePath)
      .replaceAll("#{libexec}/server.js", serverPath)
      .replaceAll("#{var}/libredb-studio/libredb-storage.db", join(brewVar, "libredb-studio/libredb-storage.db"));
    const command = [BASH!, "-c", script];
    const wrapperEnv = {
      ...process.env,
      HOME: dir,
      HOSTNAME: "",
      LIBREDB_BIND: "",
      STORAGE_PROVIDER: "",
      LIBREDB_ADMIN_FILE_ACCESS: "",
      INVOCATION_ID: "",
      STORAGE_SQLITE_PATH: "",
      WORKFLOW_LOCAL_DATA_DIR: "",
      ...env,
    };
    const result = caller
      ? runFrom(caller, command, wrapperEnv)
      : Bun.spawnSync(command, { env: wrapperEnv, stdout: "pipe", stderr: "pipe" });
    return { result, brewVar };
  }

  test("defaults STORAGE_SQLITE_PATH outside the versioned Cellar keg", () => {
    const { result, brewVar } = runWrapper();
    const output = result.stdout.toString();
    expect(output).toContain(`STORAGE_SQLITE_PATH=${join(brewVar, "libredb-studio/libredb-storage.db")}`);
    expect(output).not.toContain("keg-libexec");
  });

  test("a direct run gives an administrator full file access unless the operator chose, and the service does not", () => {
    expect(runWrapper().result.stdout.toString()).toContain("LIBREDB_ADMIN_FILE_ACCESS=full\n");
    const { result } = runWrapper({ LIBREDB_ADMIN_FILE_ACCESS: "database" });
    expect(result.stdout.toString()).toContain("LIBREDB_ADMIN_FILE_ACCESS=database\n");
    const service = runWrapper({}, "a service");
    expect(service.result.stdout.toString()).toContain("LIBREDB_ADMIN_FILE_ACCESS=\n");
    const formula = readFileSync(join(import.meta.dir, "../../packaging/homebrew/libredb-studio.rb.tmpl"), "utf8");
    expect(formula.slice(formula.indexOf("service do"))).toContain('LIBREDB_ADMIN_FILE_ACCESS: "database"');
  });

  testIf(NO_TERMINAL, "gives a person full file access in a terminal of a desktop session, and a service none", () => {
    const from = (caller: Caller) => runWrapper({}, caller).result.stdout.toString();
    expect(from(TERMINAL)).toContain("LIBREDB_ADMIN_FILE_ACCESS=full\n");
    for (const service of SERVICES) expect(from(service), service).toContain("LIBREDB_ADMIN_FILE_ACCESS=\n");
  });

  test("keeps its data in SQLite, as the service does, unless the operator chose a storage", () => {
    expect(runWrapper().result.stdout.toString()).toContain("STORAGE_PROVIDER=sqlite\n");
    for (const provider of ["local", "postgres"]) {
      const { result } = runWrapper({ STORAGE_PROVIDER: provider });
      expect(result.stdout.toString()).toContain(`STORAGE_PROVIDER=${provider}\n`);
    }
  });

  test("honors an explicitly set STORAGE_SQLITE_PATH", () => {
    const { result } = runWrapper({ STORAGE_SQLITE_PATH: "/custom/path/db.sqlite" });
    expect(result.stdout.toString()).toContain("STORAGE_SQLITE_PATH=/custom/path/db.sqlite");
  });

  test("keeps the agent's run history beside the storage database, so an upgrade keeps it too", () => {
    const { result, brewVar } = runWrapper();
    expect(result.stdout.toString()).toContain(
      `WORKFLOW_LOCAL_DATA_DIR=${join(brewVar, "libredb-studio/workflow-data")}\n`,
    );
    const custom = runWrapper({ STORAGE_SQLITE_PATH: "/custom/path/db.sqlite" }).result;
    expect(custom.stdout.toString()).toContain("WORKFLOW_LOCAL_DATA_DIR=/custom/path/workflow-data\n");
  });

  test("honors an explicitly set WORKFLOW_LOCAL_DATA_DIR", () => {
    const { result } = runWrapper({ WORKFLOW_LOCAL_DATA_DIR: "/custom/agent-runs" });
    expect(result.stdout.toString()).toContain("WORKFLOW_LOCAL_DATA_DIR=/custom/agent-runs\n");
  });
});
