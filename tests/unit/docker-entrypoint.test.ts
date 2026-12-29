/**
 * Unit tests for the container entrypoint's bind-address wiring (issue #432).
 *
 * The entrypoint is exercised as a real subprocess against a stub "node" that
 * either runs the resolver fixture or echoes the HOSTNAME it was started with -
 * no real server ever starts, and no /proc or network is touched. The resolver
 * itself is covered by tests/unit/docker-bind-address.test.ts; what is pinned
 * here is the glue: that the resolved address reaches the exec'd command, that
 * a broken resolver can never stop the container starting, and that argv is
 * forwarded verbatim (so `exec "$@"` keeps the app at PID 1 and SIGTERM keeps
 * being delivered straight to it).
 *
 * These tests run as a non-root user, so they take the plain `exec "$@"` path.
 * That is precisely why the resolution must sit ABOVE the `id -u` branch: there
 * is no USER instruction in the Dockerfile, so a plain `docker run` takes the
 * OTHER (root -> gosu) path, and resolution placed inside either branch would
 * silently apply to only half of the deployments.
 */
import { afterEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { MISSING_POSIX_FILE_MODES, describeIf, missingPosixShell, posixShell } from "../helpers/posix-tools";

const ENTRYPOINT = join(import.meta.dir, "../../docker-entrypoint.sh");
/*
  The shell is resolved, not spawned by bare name: `Bun.spawnSync(["sh", ...])` THROWS
  ("Executable not found in $PATH", measured in this worktree) rather than returning a non-zero
  exit code, and in a PowerShell session there is no `sh` - Git for Windows keeps sh.exe in usr\bin,
  which is not on that PATH.

  And where the shell resolves, the fixture still cannot stand up: the stub `node` below is a
  `#!/bin/sh` script made runnable with chmod 0755 and found through PATH, which is POSIX process
  execution. Windows has no exec bit and cannot exec an extension-less #! file. The entrypoint
  itself only ever runs as /bin/sh PID 1 inside the Linux image, so a Windows contributor has
  nothing to verify here - better said by name than passed quietly.
*/
const SHELL = posixShell("sh");
const CANNOT_RUN = missingPosixShell("sh") ?? MISSING_POSIX_FILE_MODES;

/**
 * A stub `node`: when handed the resolver path it runs the fixture as a shell
 * script (so a fixture can print an address, print nothing, or fail); otherwise
 * it stands in for `node server.js` and reports the environment it inherited.
 */
const STUB_NODE_SCRIPT = [
  "#!/bin/sh",
  'if [ -n "$LIBREDB_BIND_RESOLVER" ] && [ "$1" = "$LIBREDB_BIND_RESOLVER" ]; then',
  '  sh "$1"',
  "  exit $?",
  "fi",
  'echo "HOSTNAME=$HOSTNAME"',
  'echo "ARGS=$*"',
  "",
].join("\n");

describeIf(CANNOT_RUN, "docker-entrypoint.sh bind address (#432)", () => {
  const fixtureRoots: string[] = [];

  afterEach(() => {
    for (const root of fixtureRoots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  /** Runs the entrypoint with a resolver fixture whose body is `resolverScript`. */
  function runEntrypoint(resolverScript: string | null, args: string[] = ["node", "server.js"]) {
    const root = mkdtempSync(join(tmpdir(), "libredb-entrypoint-"));
    fixtureRoots.push(root);
    const binDir = join(root, "bin");
    mkdirSync(binDir, { recursive: true });
    const stubNode = join(binDir, "node");
    writeFileSync(stubNode, STUB_NODE_SCRIPT);
    chmodSync(stubNode, 0o755);

    const resolver = join(root, "bind-address.mjs");
    if (resolverScript !== null) writeFileSync(resolver, resolverScript);

    return Bun.spawnSync([SHELL!, ENTRYPOINT, ...args], {
      env: {
        ...process.env,
        PATH: `${binDir}${delimiter}${process.env.PATH}`,
        LIBREDB_BIND_RESOLVER: resolver,
        HOSTNAME: "",
      },
      stdout: "pipe",
      stderr: "pipe",
    });
  }

  test("exports the address the resolver chose", () => {
    const result = runEntrypoint('echo "::"');
    expect(result.stdout.toString()).toContain("HOSTNAME=::");
  });

  test("exports 0.0.0.0 just as faithfully - the resolver, not the entrypoint, decides", () => {
    const result = runEntrypoint('echo "0.0.0.0"');
    expect(result.stdout.toString()).toContain("HOSTNAME=0.0.0.0");
  });

  test("trims stray whitespace off the resolver's answer", () => {
    const result = runEntrypoint('printf "  ::  \\n"');
    expect(result.stdout.toString()).toContain("HOSTNAME=::");
  });

  test("passes the resolver's explanatory line through to the container log", () => {
    const result = runEntrypoint('echo "::"; echo "libredb-studio: bind address :: (dual-stack verified)" >&2');
    expect(result.stderr.toString()).toContain("libredb-studio: bind address ::");
  });

  test("a resolver that fails still starts the container, on the pre-#432 address", () => {
    const result = runEntrypoint('echo "::"; exit 3');
    expect(result.stdout.toString()).toContain("HOSTNAME=0.0.0.0");
    expect(result.stderr.toString()).toContain("bind resolver unavailable");
    expect(result.exitCode).toBe(0);
  });

  test("a resolver that prints nothing falls back the same way", () => {
    const result = runEntrypoint("exit 0");
    expect(result.stdout.toString()).toContain("HOSTNAME=0.0.0.0");
    expect(result.stderr.toString()).toContain("bind resolver unavailable");
  });

  test("a missing resolver file falls back rather than failing the start", () => {
    const result = runEntrypoint(null);
    expect(result.stdout.toString()).toContain("HOSTNAME=0.0.0.0");
    expect(result.exitCode).toBe(0);
  });

  test("forwards argv verbatim, so the app is still what gets exec'd", () => {
    const result = runEntrypoint('echo "::"', ["node", "server.js", "--extra"]);
    expect(result.stdout.toString()).toContain("ARGS=server.js --extra");
  });
});

/**
 * The two user branches, pinned before the image changes around them. As root the entrypoint chowns
 * the data directory and drops to `nextjs:nodejs` through gosu (su-exec on alpine-slim, which takes the
 * same `user:group cmd` argv); as any other UID, which is how OpenShift's restricted-v2 SCC starts the
 * image (an arbitrary UID whose only group is 0), it execs the app directly and touches nothing. `id`,
 * `gosu` and `chown` are stubs that log their argv, so the root branch runs without root.
 */
describeIf(CANNOT_RUN, "docker-entrypoint.sh user branches", () => {
  const fixtureRoots: string[] = [];

  afterEach(() => {
    for (const root of fixtureRoots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  function writeStub(binDir: string, name: string, lines: string[]) {
    const path = join(binDir, name);
    writeFileSync(path, ["#!/bin/sh", ...lines, ""].join("\n"));
    chmodSync(path, 0o755);
  }

  /** Runs the entrypoint as `uid`; `libredbPath` gives STORAGE_LIBREDB_PATH from the fixture's root, unset without it. */
  function runAs(uid: string, libredbPath?: (root: string) => string) {
    const root = mkdtempSync(join(tmpdir(), "libredb-entrypoint-user-"));
    fixtureRoots.push(root);
    const binDir = join(root, "bin");
    mkdirSync(binDir, { recursive: true });
    const callLog = join(root, "calls.log");
    writeFileSync(callLog, "");

    writeStub(binDir, "node", STUB_NODE_SCRIPT.split("\n").slice(1));
    writeStub(binDir, "id", ['if [ "$1" = "-u" ]; then echo "$STUB_UID"; else echo 0; fi']);
    writeStub(binDir, "gosu", ['echo "gosu $*" >> "$CALL_LOG"', "shift", 'exec "$@"']);
    writeStub(binDir, "chown", ['echo "chown $*" >> "$CALL_LOG"']);

    const dataDir = join(root, "data");
    const result = Bun.spawnSync([SHELL!, ENTRYPOINT, "node", "server.js"], {
      env: {
        ...process.env,
        PATH: `${binDir}${delimiter}${process.env.PATH}`,
        // A resolver that does not exist: the root branch then makes no `gosu nextjs:nodejs node
        // <resolver>` call, so the log holds only the calls under test.
        LIBREDB_BIND_RESOLVER: join(root, "no-such-resolver.mjs"),
        STORAGE_SQLITE_PATH: join(dataDir, "libredb-storage.db"),
        STORAGE_LIBREDB_PATH: libredbPath?.(root),
        STUB_UID: uid,
        CALL_LOG: callLog,
        HOSTNAME: "",
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const calls = readFileSync(callLog, "utf8").split("\n").filter(Boolean);
    return { result, calls, dataDir, root };
  }

  test("as uid 0 it chowns the data directory to nextjs:nodejs and execs the app through gosu", () => {
    const { result, calls, dataDir } = runAs("0");

    expect(result.exitCode).toBe(0);
    expect(calls).toContain(`chown -R nextjs:nodejs ${dataDir}`);
    expect(calls.filter((line) => line.startsWith("gosu "))).toEqual(["gosu nextjs:nodejs node server.js"]);
    expect(existsSync(dataDir)).toBe(true);
    expect(result.stdout.toString()).toContain("ARGS=server.js");
  });

  test("as uid 0 it also makes and chowns the directory of STORAGE_LIBREDB_PATH when that is another one", () => {
    const { result, calls, dataDir, root } = runAs("0", (at) => join(at, "store", "studio.libredb"));

    expect(result.exitCode).toBe(0);
    expect(calls.filter((line) => line.startsWith("chown "))).toEqual([
      `chown -R nextjs:nodejs ${dataDir}`,
      `chown -R nextjs:nodejs ${join(root, "store")}`,
    ]);
    expect(existsSync(join(root, "store"))).toBe(true);
  });

  test("as uid 0 it chowns a directory both store paths share once, and an empty STORAGE_LIBREDB_PATH adds none", () => {
    for (const libredbPath of [(root: string) => join(root, "data", "libredb-storage.libredb"), () => ""]) {
      const { result, calls, dataDir } = runAs("0", libredbPath);
      expect(result.exitCode).toBe(0);
      expect(calls.filter((line) => line.startsWith("chown "))).toEqual([`chown -R nextjs:nodejs ${dataDir}`]);
    }
  });

  test("as an arbitrary uid whose only group is 0 it execs the app directly, with no chown and no gosu", () => {
    const { result, calls } = runAs("1000680000");

    expect(result.exitCode).toBe(0);
    expect(calls.filter((line) => line.startsWith("chown "))).toEqual([]);
    expect(calls.filter((line) => line.startsWith("gosu "))).toEqual([]);
    expect(result.stdout.toString()).toContain("ARGS=server.js");
  });
});
