/**
 * Unit tests for the exit owner the deb/rpm/AUR and Homebrew wrappers and the desktop shell hand the server
 * (docs/DISTRIBUTION.md, "Stopping the server"): NEXT_MANUAL_SIG_HANDLE=true, so Studio's shutdown handler ends it,
 * unless the operator set a value, which is kept as given, the empty one included. Each wrapper is exercised as a
 * real subprocess against a stub "node" binary that only echoes the variable it was started with, on the harness of
 * packaging-bind-address.test.ts - no real server ever starts. The same wrappers hand the server on Linux
 * GLIBC_TUNABLES=glibc.malloc.mmap_threshold=131072 unless the operator set a value, kept as given as well, and on
 * every platform NODE_OPTIONS with --max-semi-space-size=8 first, followed by the operator's own NODE_OPTIONS (#3532).
 */
import { afterEach, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MISSING_POSIX_FILE_MODES, describeIf, missingPosixShell, posixShell } from "../helpers/posix-tools";

/*
  Both wrappers are shell files shipped in the .deb/.rpm/AUR packages and in the Homebrew formula, and each is
  exercised against a stub `node` that is itself a `#!/bin/sh` script made runnable with chmod 0755. Windows has
  neither the shells on a PowerShell PATH nor a mode bit for the stub, and there is no Windows artifact behind these
  wrappers, so the skip names that (packaging-bind-address.test.ts).
*/
const SH = posixShell("sh");
const BASH = posixShell("bash");
const NO_SH = missingPosixShell("sh") ?? MISSING_POSIX_FILE_MODES;
const NO_BASH = missingPosixShell("bash") ?? MISSING_POSIX_FILE_MODES;

const REPO_ROOT = join(import.meta.dir, "../..");
/** `-` and not `:-`: an empty value is printed as empty, not as `<unset>`. */
const STUB_NODE_SCRIPT =
  '#!/bin/sh\necho "NEXT_MANUAL_SIG_HANDLE=${NEXT_MANUAL_SIG_HANDLE-<unset>}"\n' +
  'echo "GLIBC_TUNABLES=${GLIBC_TUNABLES-<unset>}"\n' +
  'echo "NODE_OPTIONS=${NODE_OPTIONS-<unset>}"\n';
/** glibc's own initial mmap threshold, which switches off its dynamic raise (mallopt(3), M_MMAP_THRESHOLD). */
const FIXED_MMAP_THRESHOLD = "glibc.malloc.mmap_threshold=131072";
const TEMPLATE = readFileSync(join(REPO_ROOT, "packaging/homebrew/libredb-studio.rb.tmpl"), "utf8");
const SYSTEMD_INVOCATION_ID = "e7d6c5b4a3f2e1d0c9b8a7f6e5d4c3b2";
/** V8's young generation capped at 8 MB semi-spaces; an operator's own NODE_OPTIONS follows it, so theirs win. */
const YOUNG_GENERATION_CAP = "--max-semi-space-size=8";
const OPERATOR_NODE_OPTIONS = "--max-semi-space-size=16 --no-warnings";

function writeStubNode(binDir: string): string {
  mkdirSync(binDir, { recursive: true });
  const nodePath = join(binDir, "node");
  writeFileSync(nodePath, STUB_NODE_SCRIPT);
  chmodSync(nodePath, 0o755);
  return nodePath;
}

/**
 * The ambient environment without NEXT_MANUAL_SIG_HANDLE, GLIBC_TUNABLES and NODE_OPTIONS, so a contributor's own
 * value never decides a case.
 */
function ambientEnv(): Record<string, string | undefined> {
  const env = { ...process.env };
  delete env.NEXT_MANUAL_SIG_HANDLE;
  delete env.GLIBC_TUNABLES;
  delete env.NODE_OPTIONS;
  return env;
}

describeIf(NO_SH, "packaging/linux/libredb-studio NEXT_MANUAL_SIG_HANDLE", () => {
  const WRAPPER = join(REPO_ROOT, "packaging/linux/libredb-studio");
  const fixtureRoots: string[] = [];

  afterEach(() => {
    for (const root of fixtureRoots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  function runWrapper(env: Record<string, string> = {}): string {
    const home = mkdtempSync(join(tmpdir(), "libredb-deb-manual-signal-"));
    fixtureRoots.push(home);
    writeStubNode(join(home, "node/bin"));
    writeFileSync(join(home, "server.js"), "");
    const result = Bun.spawnSync([SH!, WRAPPER], {
      env: { ...ambientEnv(), LIBREDB_STUDIO_HOME: home, HOME: home, INVOCATION_ID: "", ...env },
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(result.exitCode, `wrapper stderr: ${result.stderr.toString()}`).toBe(0);
    return result.stdout.toString();
  }

  test("hands the server NEXT_MANUAL_SIG_HANDLE=true on a direct run", () => {
    expect(runWrapper()).toContain("NEXT_MANUAL_SIG_HANDLE=true\n");
  });

  test("hands it under systemd too, where the unit sets none", () => {
    expect(runWrapper({ INVOCATION_ID: SYSTEMD_INVOCATION_ID })).toContain("NEXT_MANUAL_SIG_HANDLE=true\n");
  });

  test("keeps an operator's empty NEXT_MANUAL_SIG_HANDLE, which leaves the exit to Next.js's handler", () => {
    expect(runWrapper({ INVOCATION_ID: SYSTEMD_INVOCATION_ID, NEXT_MANUAL_SIG_HANDLE: "" })).toContain(
      "NEXT_MANUAL_SIG_HANDLE=\n",
    );
  });

  test("keeps an operator's other value for the server to refuse by name", () => {
    expect(runWrapper({ NEXT_MANUAL_SIG_HANDLE: "1" })).toContain("NEXT_MANUAL_SIG_HANDLE=1\n");
  });

  // The .deb and .rpm packages are Linux builds on glibc, which reads GLIBC_TUNABLES when the server starts.
  test("sets GLIBC_TUNABLES when the operator set none", () => {
    expect(runWrapper()).toContain(`GLIBC_TUNABLES=${FIXED_MMAP_THRESHOLD}\n`);
    expect(runWrapper({ INVOCATION_ID: SYSTEMD_INVOCATION_ID })).toContain(`GLIBC_TUNABLES=${FIXED_MMAP_THRESHOLD}\n`);
  });

  test("keeps the operator's GLIBC_TUNABLES", () => {
    expect(runWrapper({ GLIBC_TUNABLES: "glibc.malloc.arena_max=2" })).toContain(
      "GLIBC_TUNABLES=glibc.malloc.arena_max=2\n",
    );
    expect(runWrapper({ INVOCATION_ID: SYSTEMD_INVOCATION_ID, GLIBC_TUNABLES: "" })).toContain("GLIBC_TUNABLES=\n");
  });

  test("caps V8's young generation when the operator set no NODE_OPTIONS, or an empty one", () => {
    expect(runWrapper()).toContain(`NODE_OPTIONS=${YOUNG_GENERATION_CAP}\n`);
    expect(runWrapper({ INVOCATION_ID: SYSTEMD_INVOCATION_ID, NODE_OPTIONS: "" })).toContain(
      `NODE_OPTIONS=${YOUNG_GENERATION_CAP}\n`,
    );
  });

  test("keeps the operator's NODE_OPTIONS after the flag, so their own value wins", () => {
    expect(runWrapper({ INVOCATION_ID: SYSTEMD_INVOCATION_ID, NODE_OPTIONS: OPERATOR_NODE_OPTIONS })).toContain(
      `NODE_OPTIONS=${YOUNG_GENERATION_CAP} ${OPERATOR_NODE_OPTIONS}\n`,
    );
  });
});

test("the .deb, .rpm and AUR unit runs the wrapper and sets no NEXT_MANUAL_SIG_HANDLE of its own, so the env file decides", () => {
  const unit = readFileSync(join(REPO_ROOT, "packaging/linux/libredb-studio.service"), "utf8");
  const lines = unit.split("\n").map((line) => line.trim());
  expect(lines).toContain("ExecStart=/usr/bin/libredb-studio");
  expect(lines.filter((line) => line.startsWith("Environment=") && line.includes("NEXT_MANUAL_SIG_HANDLE"))).toEqual(
    [],
  );
  // systemd.exec(5): settings from an EnvironmentFile= override those made with Environment=, wherever it stands.
  expect(lines).toContain("EnvironmentFile=-/etc/libredb-studio/env");
});

describeIf(NO_BASH, "packaging/homebrew/libredb-studio.rb.tmpl NEXT_MANUAL_SIG_HANDLE", () => {
  const heredocMatch = /\(bin\/"libredb-studio"\)\.write <<~SCRIPT\n([\s\S]*?)\n\s*SCRIPT\b/.exec(TEMPLATE);
  if (!heredocMatch) throw new Error('could not locate the bin/"libredb-studio" heredoc in the Homebrew template');
  const rawScript = heredocMatch[1];
  const fixtureRoots: string[] = [];

  afterEach(() => {
    for (const root of fixtureRoots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  /**
   * Runs the launcher text with a stub `uname` first on PATH, so the case decides which kernel the launcher sees on
   * every CI runner: a Homebrew install runs on macOS or, under the formula's on_linux block, on Linux.
   */
  function runWrapper(env: Record<string, string> = {}, kernel = "Linux"): string {
    const dir = mkdtempSync(join(tmpdir(), "libredb-brew-manual-signal-"));
    fixtureRoots.push(dir);
    const libexec = join(dir, "keg-libexec");
    const nodePath = writeStubNode(join(dir, "node-bin"));
    const stubBin = join(dir, "stub-bin");
    mkdirSync(stubBin, { recursive: true });
    writeFileSync(join(stubBin, "uname"), `#!/bin/sh\necho ${kernel}\n`);
    chmodSync(join(stubBin, "uname"), 0o755);
    mkdirSync(libexec, { recursive: true });
    writeFileSync(join(libexec, "server.js"), "");
    const script = rawScript
      .replaceAll('#{Formula["node@24"].opt_bin}/node', nodePath)
      .replaceAll("#{var}", join(dir, "brew-var"))
      .replaceAll("#{libexec}", libexec);
    const result = Bun.spawnSync([BASH!, "-c", script], {
      env: { ...ambientEnv(), HOME: dir, PATH: `${stubBin}:${process.env.PATH ?? ""}`, ...env },
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(result.exitCode, `wrapper stderr: ${result.stderr.toString()}`).toBe(0);
    return result.stdout.toString();
  }

  test("hands the server NEXT_MANUAL_SIG_HANDLE=true", () => {
    expect(runWrapper()).toContain("NEXT_MANUAL_SIG_HANDLE=true\n");
  });

  test("keeps an operator's empty NEXT_MANUAL_SIG_HANDLE, which leaves the exit to Next.js's handler", () => {
    expect(runWrapper({ NEXT_MANUAL_SIG_HANDLE: "" })).toContain("NEXT_MANUAL_SIG_HANDLE=\n");
  });

  test("keeps an operator's other value for the server to refuse by name", () => {
    expect(runWrapper({ NEXT_MANUAL_SIG_HANDLE: "1" })).toContain("NEXT_MANUAL_SIG_HANDLE=1\n");
  });

  test("sets GLIBC_TUNABLES on Linux when the operator set none", () => {
    expect(runWrapper()).toContain(`GLIBC_TUNABLES=${FIXED_MMAP_THRESHOLD}\n`);
  });

  test("keeps the operator's GLIBC_TUNABLES on Linux", () => {
    expect(runWrapper({ GLIBC_TUNABLES: "glibc.malloc.arena_max=2" })).toContain(
      "GLIBC_TUNABLES=glibc.malloc.arena_max=2\n",
    );
    expect(runWrapper({ GLIBC_TUNABLES: "" })).toContain("GLIBC_TUNABLES=\n");
  });

  test("sets no GLIBC_TUNABLES on macOS, which has no glibc", () => {
    expect(runWrapper({}, "Darwin")).toContain("GLIBC_TUNABLES=<unset>\n");
  });

  test.each(["Linux", "Darwin"])("caps V8's young generation on %s when the operator set no NODE_OPTIONS", (kernel) => {
    expect(runWrapper({}, kernel)).toContain(`NODE_OPTIONS=${YOUNG_GENERATION_CAP}\n`);
    expect(runWrapper({ NODE_OPTIONS: "" }, kernel)).toContain(`NODE_OPTIONS=${YOUNG_GENERATION_CAP}\n`);
  });

  test("keeps the operator's NODE_OPTIONS after the flag, so their own value wins", () => {
    expect(runWrapper({ NODE_OPTIONS: OPERATOR_NODE_OPTIONS })).toContain(
      `NODE_OPTIONS=${YOUNG_GENERATION_CAP} ${OPERATOR_NODE_OPTIONS}\n`,
    );
  });
});

/**
 * The desktop shell's environment is a fixed contract (`sidecar_env`), so it always sets the variable. No Rust
 * toolchain runs in this job: the behaviour is held by the Rust test `env_gives_studios_shutdown_handler_the_exit`
 * in desktop/src-tauri/src/sidecar.rs, which the Flatpak Smoke workflow runs; this case holds the text here.
 */
test("the desktop sidecar's environment contract gives Studio's shutdown handler the exit", () => {
  const source = readFileSync(join(REPO_ROOT, "desktop/src-tauri/src/sidecar.rs"), "utf8");
  const body = /\npub fn sidecar_env\([^)]*\)[^{]*\{\n([\s\S]*?)\n\}\n/.exec(source)?.[1];
  expect(body).toBeDefined();
  expect(body).toContain('("NEXT_MANUAL_SIG_HANDLE".to_string(), "true".to_string())');
  expect(source).toContain("fn env_gives_studios_shutdown_handler_the_exit()");
});

/**
 * The desktop sidecar's NODE_OPTIONS is part of the same fixed contract (#3532): `--max-semi-space-size=8` caps V8's
 * young generation, and it replaces any NODE_OPTIONS the shell inherited. The Rust test
 * `command_caps_the_young_generation_and_drops_inherited_node_options` holds the behaviour; this case holds the text.
 */
test("the desktop sidecar's environment contract caps V8's young generation", () => {
  const source = readFileSync(join(REPO_ROOT, "desktop/src-tauri/src/sidecar.rs"), "utf8");
  const body = /\npub fn sidecar_env\([^)]*\)[^{]*\{\n([\s\S]*?)\n\}\n/.exec(source)?.[1];
  expect(body).toBeDefined();
  expect(body).toContain('("NODE_OPTIONS".to_string(), "--max-semi-space-size=8".to_string())');
  expect(source).toContain("fn command_caps_the_young_generation_and_drops_inherited_node_options()");
});
