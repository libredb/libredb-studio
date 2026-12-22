/**
 * Unit tests for the bundled providers directory the packaged launchers hand the server
 * (docs/DISTRIBUTION.md, "Bundled providers directory"): every launcher sets LIBREDB_BUNDLED_PROVIDERS_DIR to its
 * payload's `providers` directory, and refuses a value the environment it starts in already holds, the empty one
 * included, by the one sentence bin/lib/launcher-utils.mjs exports, exit 1, before any server starts. The deb/rpm/AUR,
 * Homebrew and snap wrappers are exercised as real subprocesses against a stub "node" binary that only echoes the
 * variable and leaves a marker file, on the harness of packaging-manual-signal-handling.test.ts - no real server ever
 * starts. The Windows launcher and the desktop shell are held by their own Go and Rust tests; the cases at the end hold
 * their text here.
 */
import { afterEach, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { BUNDLED_PROVIDERS_REFUSAL, BUNDLED_PROVIDERS_VARIABLE } from "../../bin/lib/launcher-utils.mjs";
import { MISSING_POSIX_FILE_MODES, describeIf, missingPosixShell, posixShell } from "../helpers/posix-tools";

/*
  The wrappers are shell files shipped in the .deb/.rpm/AUR packages, the Homebrew formula and the snap, and each is
  exercised against a stub `node` that is itself a `#!/bin/sh` script made runnable with chmod 0755. Windows has
  neither the shells on a PowerShell PATH nor a mode bit for the stub, and there is no Windows artifact behind these
  wrappers, so the skip names that (packaging-bind-address.test.ts).
*/
const SH = posixShell("sh");
const BASH = posixShell("bash");
const NO_SH = missingPosixShell("sh") ?? MISSING_POSIX_FILE_MODES;
const NO_BASH = missingPosixShell("bash") ?? MISSING_POSIX_FILE_MODES;

const REPO_ROOT = join(import.meta.dir, "../..");
const TEMPLATE = readFileSync(join(REPO_ROOT, "packaging/homebrew/libredb-studio.rb.tmpl"), "utf8");
const SYSTEMD_INVOCATION_ID = "e7d6c5b4a3f2e1d0c9b8a7f6e5d4c3b2";
/** A value a caller could set: an absolute path, and the empty value, which is refused all the same. */
const CALLER_VALUES = ["/srv/own-providers", ""];

/**
 * A stub `node` that prints the variable (`-` and not `:-`, so an empty value prints as empty, not as `<unset>`) and
 * leaves `marker`, so a case can tell that no server was started.
 */
function writeStubNode(binDir: string, marker: string): string {
  mkdirSync(binDir, { recursive: true });
  const nodePath = join(binDir, "node");
  writeFileSync(
    nodePath,
    `#!/bin/sh\necho "${BUNDLED_PROVIDERS_VARIABLE}=\${${BUNDLED_PROVIDERS_VARIABLE}-<unset>}"\n: > '${marker}'\n`,
  );
  chmodSync(nodePath, 0o755);
  return nodePath;
}

/** The ambient environment without the variable, so a contributor's own value never decides a case. */
function ambientEnv(): Record<string, string | undefined> {
  const env = { ...process.env };
  delete env[BUNDLED_PROVIDERS_VARIABLE];
  return env;
}

interface WrapperRun {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  started: boolean;
}

function expectRefused(run: WrapperRun): void {
  expect(run.stderr).toBe(`${BUNDLED_PROVIDERS_REFUSAL}\n`);
  expect(run.exitCode).toBe(1);
  expect(run.stdout).toBe("");
  expect(run.started).toBe(false);
}

describeIf(NO_SH, "packaging/linux/libredb-studio bundled providers directory", () => {
  const WRAPPER = join(REPO_ROOT, "packaging/linux/libredb-studio");
  const fixtureRoots: string[] = [];

  afterEach(() => {
    for (const root of fixtureRoots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  /**
   * Run the wrapper against a fresh fixture home. With `relativeHome`, the wrapper runs from the home's parent
   * directory and gets the home as its bare name; with `missingHome`, LIBREDB_STUDIO_HOME names a directory that does
   * not exist.
   */
  function runWrapper(
    env: Record<string, string> = {},
    { relativeHome = false, missingHome = false } = {},
  ): WrapperRun & { home: string } {
    const root = mkdtempSync(join(tmpdir(), "libredb-deb-bundled-providers-"));
    fixtureRoots.push(root);
    const home = join(root, "home");
    const marker = join(root, "started");
    writeStubNode(join(home, "node/bin"), marker);
    writeFileSync(join(home, "server.js"), "");
    const homeValue = missingHome ? join(root, "no-such-home") : relativeHome ? basename(home) : home;
    const result = Bun.spawnSync([SH!, WRAPPER], {
      cwd: relativeHome ? dirname(home) : undefined,
      env: { ...ambientEnv(), LIBREDB_STUDIO_HOME: homeValue, HOME: root, INVOCATION_ID: "", ...env },
      stdout: "pipe",
      stderr: "pipe",
    });
    return {
      exitCode: result.exitCode,
      stdout: result.stdout.toString(),
      stderr: result.stderr.toString(),
      started: existsSync(marker),
      home,
    };
  }

  test("points LIBREDB_BUNDLED_PROVIDERS_DIR at the payload's providers on a direct run and under systemd", () => {
    for (const invocationId of ["", SYSTEMD_INVOCATION_ID]) {
      const run = runWrapper({ INVOCATION_ID: invocationId });
      expect(run.exitCode, `wrapper stderr: ${run.stderr}`).toBe(0);
      expect(run.stdout).toBe(`${BUNDLED_PROVIDERS_VARIABLE}=${join(run.home, "providers")}\n`);
    }
  });

  test("hands an absolute directory when LIBREDB_STUDIO_HOME is relative", () => {
    const run = runWrapper({}, { relativeHome: true });
    expect(run.exitCode, `wrapper stderr: ${run.stderr}`).toBe(0);
    // realpath: on macOS the temp directory is a symlink, and the wrapper's `pwd -P` reports its target.
    expect(run.stdout).toBe(`${BUNDLED_PROVIDERS_VARIABLE}=${join(realpathSync(run.home), "providers")}\n`);
  });

  test("refuses one the caller or the env file sets, the empty one included, by one sentence, exit 1, and starts no server", () => {
    // Under systemd the env file's values reach the wrapper in its environment, as the caller's do on a direct run.
    for (const value of CALLER_VALUES) {
      expectRefused(runWrapper({ [BUNDLED_PROVIDERS_VARIABLE]: value }));
      expectRefused(runWrapper({ [BUNDLED_PROVIDERS_VARIABLE]: value, INVOCATION_ID: SYSTEMD_INVOCATION_ID }));
      // The refusal precedes the home's resolution, so a home that does not exist still prints the sentence.
      expectRefused(runWrapper({ [BUNDLED_PROVIDERS_VARIABLE]: value }, { missingHome: true }));
    }
  });
});

describeIf(NO_BASH, "packaging/homebrew/libredb-studio.rb.tmpl bundled providers directory", () => {
  const heredocMatch = /\(bin\/"libredb-studio"\)\.write <<~SCRIPT\n([\s\S]*?)\n\s*SCRIPT\b/.exec(TEMPLATE);
  if (!heredocMatch) throw new Error('could not locate the bin/"libredb-studio" heredoc in the Homebrew template');
  const rawScript = heredocMatch[1];
  const fixtureRoots: string[] = [];

  afterEach(() => {
    for (const root of fixtureRoots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  function runWrapper(env: Record<string, string> = {}): WrapperRun & { libexec: string } {
    const dir = mkdtempSync(join(tmpdir(), "libredb-brew-bundled-providers-"));
    fixtureRoots.push(dir);
    const libexec = join(dir, "keg-libexec");
    const marker = join(dir, "started");
    const nodePath = writeStubNode(join(dir, "node-bin"), marker);
    mkdirSync(libexec, { recursive: true });
    writeFileSync(join(libexec, "server.js"), "");
    const script = rawScript
      .replaceAll('#{Formula["node@24"].opt_bin}/node', nodePath)
      .replaceAll("#{var}", join(dir, "brew-var"))
      .replaceAll("#{libexec}", libexec);
    const result = Bun.spawnSync([BASH!, "-c", script], {
      env: { ...ambientEnv(), HOME: dir, ...env },
      stdout: "pipe",
      stderr: "pipe",
    });
    return {
      exitCode: result.exitCode,
      stdout: result.stdout.toString(),
      stderr: result.stderr.toString(),
      started: existsSync(marker),
      libexec,
    };
  }

  test("points it at the keg's libexec/providers", () => {
    const run = runWrapper();
    expect(run.exitCode, `wrapper stderr: ${run.stderr}`).toBe(0);
    expect(run.stdout).toBe(`${BUNDLED_PROVIDERS_VARIABLE}=${join(run.libexec, "providers")}\n`);
  });

  test("refuses one the caller sets, the empty one included, by one sentence, exit 1, and starts no server", () => {
    for (const value of CALLER_VALUES) expectRefused(runWrapper({ [BUNDLED_PROVIDERS_VARIABLE]: value }));
  });
});

describeIf(NO_SH, "snap/local/launch.sh bundled providers directory", () => {
  const LAUNCHER = join(REPO_ROOT, "snap/local/launch.sh");
  const fixtureRoots: string[] = [];

  afterEach(() => {
    for (const root of fixtureRoots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  function runLauncher(env: Record<string, string> = {}): WrapperRun & { snap: string } {
    const root = mkdtempSync(join(tmpdir(), "libredb-snap-bundled-providers-"));
    fixtureRoots.push(root);
    const snap = join(root, "snap");
    const marker = join(root, "started");
    writeStubNode(join(snap, "node/bin"), marker);
    writeFileSync(join(snap, "server.js"), "");
    const result = Bun.spawnSync([SH!, LAUNCHER], {
      env: { ...ambientEnv(), SNAP: snap, SNAP_DATA: join(root, "data"), INVOCATION_ID: "", ...env },
      stdout: "pipe",
      stderr: "pipe",
    });
    return {
      exitCode: result.exitCode,
      stdout: result.stdout.toString(),
      stderr: result.stderr.toString(),
      started: existsSync(marker),
      snap,
    };
  }

  test("points it at $SNAP/providers under systemd and on a direct run", () => {
    for (const invocationId of [SYSTEMD_INVOCATION_ID, ""]) {
      const run = runLauncher({ INVOCATION_ID: invocationId });
      expect(run.exitCode, `launcher stderr: ${run.stderr}`).toBe(0);
      expect(run.stdout).toBe(`${BUNDLED_PROVIDERS_VARIABLE}=${join(run.snap, "providers")}\n`);
    }
  });

  test("refuses one a systemd drop-in or the caller sets, the empty one included, by one sentence, exit 1, and starts no server", () => {
    // A drop-in's Environment= reaches the launcher in its environment under systemd, as the caller's does on a
    // direct `snap run`.
    for (const value of CALLER_VALUES) {
      expectRefused(runLauncher({ [BUNDLED_PROVIDERS_VARIABLE]: value, INVOCATION_ID: SYSTEMD_INVOCATION_ID }));
      expectRefused(runLauncher({ [BUNDLED_PROVIDERS_VARIABLE]: value }));
    }
  });
});

test("the Windows launcher and the desktop shell refuse with the npx launcher's sentence", () => {
  const goSource = readFileSync(join(REPO_ROOT, "packaging/windows/launcher/launch.go"), "utf8");
  const rustSource = readFileSync(join(REPO_ROOT, "desktop/src-tauri/src/sidecar.rs"), "utf8");
  expect(goSource).toContain(`"${BUNDLED_PROVIDERS_REFUSAL}"`);
  expect(rustSource).toContain(`"${BUNDLED_PROVIDERS_REFUSAL}"`);
});

/**
 * The desktop shell's environment is a fixed contract (`sidecar_env`), and `supervise` refuses an inherited value
 * before it creates the data directory or starts the sidecar. No Rust toolchain runs in this job: the behaviour is
 * held by the Rust tests named below, which the Flatpak Smoke workflow runs; this case holds the text here.
 */
test("the desktop shell's environment contract names the payload's providers directory, held by its Rust tests", () => {
  const sidecar = readFileSync(join(REPO_ROOT, "desktop/src-tauri/src/sidecar.rs"), "utf8");
  const envBody = /\npub fn sidecar_env\([^)]*\)[^{]*\{\n([\s\S]*?)\n\}\n/.exec(sidecar)?.[1];
  expect(envBody).toBeDefined();
  expect(envBody).toContain('"LIBREDB_BUNDLED_PROVIDERS_DIR".to_string()');
  const commandBody = /\npub fn build_command\([^)]*\)[^{]*\{\n([\s\S]*?)\n\}\n/.exec(sidecar)?.[1];
  expect(commandBody).toBeDefined();
  expect(commandBody).toContain("join(BUNDLED_PROVIDERS)");
  for (const name of [
    "env_points_the_server_at_the_payloads_bundled_providers",
    "command_points_the_server_at_the_payloads_bundled_providers",
    "an_inherited_bundled_providers_directory_is_refused_by_name",
  ]) {
    expect(sidecar).toContain(`fn ${name}()`);
  }

  const lib = readFileSync(join(REPO_ROOT, "desktop/src-tauri/src/lib.rs"), "utf8");
  const superviseBody = /\nfn supervise\([^)]*\)[^{]*\{\n([\s\S]*?)\n\}\n/.exec(lib)?.[1];
  expect(superviseBody).toBeDefined();
  const refusal = superviseBody!.indexOf("sidecar::refuse_inherited_bundled_providers(");
  expect(refusal).toBeGreaterThan(-1);
  expect(refusal).toBeLessThan(superviseBody!.indexOf("data_dir("));
});

test("the AppImage smoke boots the bundled payload with its providers directory, as the desktop shell does", () => {
  const script = readFileSync(join(REPO_ROOT, "scripts/build-desktop-appimage.sh"), "utf8");
  // The smoke's own loop over the bundled payload, the one that requires its node_modules too.
  const requiredLoop = /\n\s*for required in (server\.js [^;\n]*\.next\/node_modules[^;\n]*); do\n/.exec(script)?.[1];
  expect(requiredLoop).toBeDefined();
  expect(requiredLoop!.split(/\s+/)).toContain("providers/providers.lock.json");
  expect(script).toContain('LIBREDB_BUNDLED_PROVIDERS_DIR="$APPDIR_PAYLOAD/providers"');
});
