/**
 * Unit tests for where the .deb/.rpm/AUR wrapper keeps Studio's state: the storage database, and the agent's run
 * history beside it. The server's own default for the history, `.workflow-data`, would resolve inside the payload,
 * which the packages install read-only, and the agent would stay off. Exercises the real wrapper as a subprocess
 * against a stub "node" that only echoes the variables - no real server starts.
 */
import { afterEach, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MISSING_POSIX_FILE_MODES, describeIf, missingPosixShell, posixShell, testIf } from "../helpers/posix-tools";
import { type Caller, NO_TERMINAL, runFrom, SERVICES, TERMINAL } from "../helpers/systemd-environment";

// The wrapper is a shell file of Linux packages, run here against a `#!/bin/sh` stub (packaging-bind-address.test.ts).
const SH = posixShell("sh");
const CANNOT_RUN = missingPosixShell("sh") ?? MISSING_POSIX_FILE_MODES;

const REPO_ROOT = join(import.meta.dir, "../..");
const STUB_NODE_SCRIPT =
  '#!/bin/sh\necho "STORAGE_SQLITE_PATH=$STORAGE_SQLITE_PATH"\n' +
  'echo "WORKFLOW_LOCAL_DATA_DIR=$WORKFLOW_LOCAL_DATA_DIR"\necho "STORAGE_PROVIDER=$STORAGE_PROVIDER"\necho "LIBREDB_ADMIN_FILE_ACCESS=$LIBREDB_ADMIN_FILE_ACCESS"\n';

describeIf(CANNOT_RUN, "packaging/linux/libredb-studio data dir", () => {
  const fixtureRoots: string[] = [];

  afterEach(() => {
    for (const root of fixtureRoots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  function runWrapper(env: Record<string, string> = {}, caller?: Caller): { output: string; home: string } {
    const home = mkdtempSync(join(tmpdir(), "libredb-deb-datadir-"));
    fixtureRoots.push(home);
    mkdirSync(join(home, "payload/node/bin"), { recursive: true });
    const stubNode = join(home, "payload/node/bin/node");
    writeFileSync(stubNode, STUB_NODE_SCRIPT);
    chmodSync(stubNode, 0o755);
    const command = [SH!, join(REPO_ROOT, "packaging/linux/libredb-studio")];
    const wrapperEnv = {
      ...process.env,
      LIBREDB_STUDIO_HOME: join(home, "payload"),
      HOME: home,
      XDG_STATE_HOME: "",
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
    expect(result.exitCode, `wrapper stderr: ${result.stderr.toString()}`).toBe(0);
    return { output: result.stdout.toString(), home };
  }

  test("keeps the storage database and the run history in the user's state directory on a direct run", () => {
    const { output, home } = runWrapper();
    const state = join(home, ".local/state/libredb-studio");
    expect(output).toBe(
      `STORAGE_SQLITE_PATH=${join(state, "libredb-storage.db")}\nWORKFLOW_LOCAL_DATA_DIR=${join(state, "workflow-data")}\nSTORAGE_PROVIDER=sqlite\nLIBREDB_ADMIN_FILE_ACCESS=full\n`,
    );
  });

  test("keeps the storage the operator chose", () => {
    for (const provider of ["local", "postgres"]) {
      expect(runWrapper({ STORAGE_PROVIDER: provider }).output).toContain(`STORAGE_PROVIDER=${provider}\n`);
    }
  });

  test("keeps the file access the operator or the systemd unit chose, and the unit chooses the server's default", () => {
    const unit = readFileSync(join(REPO_ROOT, "packaging/linux/libredb-studio.service"), "utf8");
    expect(unit).toMatch(/^Environment=LIBREDB_ADMIN_FILE_ACCESS=database$/m);
    // The operator's file is read after it, so a value there wins.
    expect(unit.indexOf("LIBREDB_ADMIN_FILE_ACCESS")).toBeLessThan(unit.indexOf("\nEnvironmentFile="));
    expect(runWrapper({ LIBREDB_ADMIN_FILE_ACCESS: "database" }).output).toContain(
      "LIBREDB_ADMIN_FILE_ACCESS=database\n",
    );
  });

  test("adds no file access under systemd, where an unset or empty value is the server's default", () => {
    expect(runWrapper({}, "a service").output).toEndWith("LIBREDB_ADMIN_FILE_ACCESS=\n");
    expect(runWrapper({ LIBREDB_ADMIN_FILE_ACCESS: "full" }, "a service").output).toEndWith(
      "LIBREDB_ADMIN_FILE_ACCESS=full\n",
    );
  });

  testIf(NO_TERMINAL, "gives a person full file access in a terminal of a desktop session, and a service none", () => {
    expect(runWrapper({}, TERMINAL).output).toEndWith("LIBREDB_ADMIN_FILE_ACCESS=full\n");
    for (const service of SERVICES) {
      expect(runWrapper({}, service).output, service).toEndWith("LIBREDB_ADMIN_FILE_ACCESS=\n");
    }
  });

  test("keeps the run history in the one directory the systemd unit may write", () => {
    const unit = readFileSync(join(REPO_ROOT, "packaging/linux/libredb-studio.service"), "utf8");
    const storage = /^Environment=STORAGE_SQLITE_PATH=(.+)$/m.exec(unit)?.[1];
    const writable = /^ReadWritePaths=(.+)$/m.exec(unit)?.[1];
    expect(storage).toBeDefined();
    expect(runWrapper({ STORAGE_SQLITE_PATH: storage! }).output).toContain(
      `WORKFLOW_LOCAL_DATA_DIR=${writable}/workflow-data\n`,
    );
  });

  test("keeps the operator's own directory for the run history", () => {
    expect(runWrapper({ WORKFLOW_LOCAL_DATA_DIR: "/srv/agent-runs" }).output).toContain(
      "WORKFLOW_LOCAL_DATA_DIR=/srv/agent-runs\n",
    );
  });
});
