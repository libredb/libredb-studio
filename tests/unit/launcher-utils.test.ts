/**
 * Unit tests for the npx launcher helpers (bin/lib/launcher-utils.mjs,
 * issue #110). Pure functions plus local-file hashing only - no network.
 */
import { afterAll, describe, expect, test } from "bun:test";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { pathToFileURL } from "url";
import {
  artifactName,
  startupUrl,
  assertReleaseVersion,
  BUNDLED_PROVIDERS_REFUSAL,
  PROVIDER_INSTALLER_REFUSAL,
  PROVIDER_INSTALLER_VARIABLE,
  providerInstallerEnv,
  BUNDLED_PROVIDERS_VARIABLE,
  bundledProvidersEnv,
  assessNodeRuntime,
  assessProvenance,
  extractArchive,
  extractionCommand,
  LAUNCH_DIRECTORY_VARIABLE,
  LauncherUsageError,
  launchDirectoryEnv,
  MALLOC_TUNABLES_VARIABLE,
  MANUAL_SIGNAL_HANDLING_VARIABLE,
  mallocTunablesEnv,
  manualSignalHandlingEnv,
  MCP_DEFAULT_URL_VARIABLE,
  mcpDefaultUrlEnv,
  mcpUrlFor,
  parseLauncherArgs,
  parseSha256Sums,
  PATH_VARIABLES,
  releaseDownloadUrl,
  resolveBindAddress,
  resolveCacheDir,
  resolveLedgerDir,
  resolveDataDir,
  resolvePathVariables,
  SAMPLE_PATH_VARIABLE_FORM as LAUNCHER_SAMPLE_PATH_VARIABLE_FORM,
  sha256File,
  youngGenerationEnv,
  STORAGE_FILE_NAME,
  STORAGE_PATH_VARIABLE,
  storagePathEnv,
  adminFileAccessEnv,
  storageProviderEnv,
  URL_PATH_VARIABLES,
  OTHER_PROGRAM_PATH_VARIABLES,
} from "../../bin/lib/launcher-utils.mjs";
import { DEFAULT_STORAGE_SQLITE_PATH } from "@/lib/data-dir";
import { LAUNCH_DIRECTORY_VARIABLE as HOST_LAUNCH_DIRECTORY_VARIABLE } from "@/lib/provider-host/launch-directory";
import { SAMPLE_PATH_VARIABLE_FORM, samplePathVariable } from "@/lib/seed/sample-names";
import { MCP_DEFAULT_URL_ENV } from "@/lib/settings/values";
import { MANUAL_SIGNAL_HANDLING_VARIABLE as SERVER_MANUAL_SIGNAL_HANDLING_VARIABLE } from "@/lib/shutdown-handler";
import { type SpawnProbeOptions, spawnProbe, untilPrinted } from "../helpers/launcher-spawn-probe";
import { describeIf, missingUnixTool, resolveUnixTool, testIf } from "../helpers/posix-tools";
import { assertOwnExit, howItFailed } from "../helpers/spawn-outcome";
import { bundledPackages } from "../../scripts/bundled-set.mjs";

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "launcher-utils-test-"));
/*
  Resolved rather than spawned by bare name: `Bun.spawnSync` THROWS ("Executable not found in
  $PATH", measured in this worktree) when a name does not resolve, which would take the whole file
  down instead of failing one assertion. tar is not POSIX-only here - Windows 11 ships bsdtar as
  System32\tar.exe, which both writes the fixture .tar.gz and honours the --strip-components the
  launcher passes - so the archive case runs everywhere a tar exists.
*/
const TAR = resolveUnixTool("tar");

afterAll(() => {
  fs.rmSync(tempDir, { recursive: true, force: true });
});

/** The text of every `.ts` and `.tsx` file under `dir`. */
function sourceTexts(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sourceTexts(full));
    else if (/\.tsx?$/.test(entry.name)) out.push(fs.readFileSync(full, "utf8"));
  }
  return out;
}

/** Every variable a bundled provider package declares as a path (`runtime.env[].path`). */
function declaredPathVariables(): Set<string> {
  const root = path.resolve(import.meta.dir, "../..");
  const names = new Set<string>();
  for (const { manifestFile } of bundledPackages(root)) {
    const manifest = JSON.parse(fs.readFileSync(manifestFile, "utf8")) as {
      readonly runtime?: { readonly env?: readonly { readonly name: string; readonly path?: true }[] };
    };
    for (const variable of manifest.runtime?.env ?? []) if (variable.path === true) names.add(variable.name);
  }
  return names;
}

describe("artifactName", () => {
  test("maps every supported platform-arch pair to the release tarball name", () => {
    expect(artifactName("0.9.41", "linux", "x64")).toBe("libredb-studio-standalone-0.9.41-linux-x64.tar.gz");
    expect(artifactName("0.9.41", "linux", "arm64")).toBe("libredb-studio-standalone-0.9.41-linux-arm64.tar.gz");
    expect(artifactName("0.9.41", "darwin", "x64")).toBe("libredb-studio-standalone-0.9.41-darwin-x64.tar.gz");
    expect(artifactName("1.0.0", "darwin", "arm64")).toBe("libredb-studio-standalone-1.0.0-darwin-arm64.tar.gz");
  });

  test("maps win32-x64 to the release zip name (issue #114)", () => {
    // Windows ships a .zip (winget InstallerType zip; bsdtar-extractable),
    // not a .tar.gz - the extension is part of the artifact contract.
    expect(artifactName("0.9.41", "win32", "x64")).toBe("libredb-studio-standalone-0.9.41-win32-x64.zip");
  });

  test("throws for targets the release workflow does not build", () => {
    expect(() => artifactName("0.9.41", "win32", "arm64")).toThrow(/win32-arm64/);
    expect(() => artifactName("0.9.41", "linux", "ia32")).toThrow(/linux-ia32/);
    expect(() => artifactName("0.9.41", "freebsd", "arm64")).toThrow(/Supported targets/);
    expect(() => artifactName("0.9.41", "freebsd", "arm64")).toThrow(/win32-x64/);
  });
});

describe("extractionCommand", () => {
  test("builds the strip-one-root tar command for .tar.gz archives", () => {
    expect(extractionCommand("/tmp/payload.tar.gz", "/tmp/dest", "linux", {})).toEqual({
      command: "tar",
      args: ["-xzf", "/tmp/payload.tar.gz", "-C", "/tmp/dest", "--strip-components=1"],
    });
  });

  test("uses the System32 bsdtar for .zip archives on win32 (Git Bash GNU tar cannot read zip)", () => {
    // The win32 zip is flat (no versioned root - winget's RelativeFilePath
    // must stay stable across versions), so no --strip-components here.
    expect(extractionCommand("C:\\cache\\payload.zip", "C:\\cache\\dest", "win32", { SystemRoot: "D:\\Win" })).toEqual({
      command: "D:\\Win\\System32\\tar.exe",
      args: ["-xf", "C:\\cache\\payload.zip", "-C", "C:\\cache\\dest"],
    });
  });

  test("falls back to C:\\Windows when SystemRoot is unset", () => {
    expect(extractionCommand("a.zip", "dest", "win32", {}).command).toBe("C:\\Windows\\System32\\tar.exe");
  });

  test("uses plain tar for .zip archives on macOS (the system tar is bsdtar and reads zip natively)", () => {
    expect(extractionCommand("/tmp/payload.zip", "/tmp/dest", "darwin", {})).toEqual({
      command: "tar",
      args: ["-xf", "/tmp/payload.zip", "-C", "/tmp/dest"],
    });
  });

  test("refuses .zip archives on linux (GNU tar cannot read zip - fail loudly, not cryptically)", () => {
    expect(() => extractionCommand("/tmp/payload.zip", "/tmp/dest", "linux", {})).toThrow(
      /zip archives cannot be extracted on linux/,
    );
    expect(() => extractionCommand("/tmp/payload.zip", "/tmp/dest", "linux", {})).toThrow(/tar\.gz/);
  });

  test("is case-insensitive on the .zip extension", () => {
    expect(extractionCommand("/tmp/PAYLOAD.ZIP", "/tmp/dest", "darwin", {}).args[0]).toBe("-xf");
  });
});

describe("assertReleaseVersion", () => {
  test.each(["0.9.41", "1.0.0", "10.20.30", "1.0.0-rc.1", "0.9.42-beta"])("accepts plain semver %s", (version) => {
    expect(assertReleaseVersion(version)).toBe(version);
  });

  test.each([
    "v0.9.41",
    "../../evil/evil",
    "0.9.41/../../other",
    "0.9.41?download=1",
    "0.9.41#frag",
    "0.9",
    "0.9.41..",
    "",
  ])("rejects %j before it can reach a URL or cache path", (version) => {
    expect(() => assertReleaseVersion(version)).toThrow(/Invalid release version/);
  });

  test("rejects non-string versions from a corrupted manifest", () => {
    expect(() => assertReleaseVersion(undefined as unknown as string)).toThrow(/Invalid release version/);
  });

  test("guards the URL and cache-path builders", () => {
    expect(() => releaseDownloadUrl("../evil", "SHA256SUMS")).toThrow(/Invalid release version/);
    expect(() => resolveCacheDir("../evil", "/home/alice")).toThrow(/Invalid release version/);
    expect(() => artifactName("../evil", "linux", "x64")).toThrow(/Invalid release version/);
  });
});

describe("releaseDownloadUrl", () => {
  test("builds the GitHub release asset URL without a v prefix", () => {
    expect(releaseDownloadUrl("0.9.41", "SHA256SUMS")).toBe(
      "https://github.com/libredb/libredb-studio/releases/download/0.9.41/SHA256SUMS",
    );
  });
});

describe("resolveCacheDir", () => {
  test("resolves to <home>/.libredb-studio/<version>", () => {
    expect(resolveCacheDir("0.9.41", "/home/alice")).toBe(path.join("/home/alice", ".libredb-studio", "0.9.41"));
  });
});

describe("resolveLedgerDir", () => {
  /**
   * The agent's run history (#331 T5). The payload is spawned with `cwd` set to
   * the extracted payload directory, so the workflow SDK's own default —
   * ".workflow-data" resolved against the working directory — would put the
   * ledger inside a cache that a re-extraction replaces. Beside the cache, not
   * inside it, for the same reason the version is left out of the path: run
   * history belongs to the user, not to the release they happened to start.
   */
  test("resolves beside the payload cache, not inside a versioned one", () => {
    expect(resolveLedgerDir("/home/alice")).toBe(path.resolve("/home/alice", ".libredb-studio", "workflow-data"));
  });

  test("does not depend on the working directory, which is what loses a run's history", () => {
    // The whole point: two `npx` invocations from two folders must reach one
    // ledger. A cwd-relative default silently gives each folder its own.
    expect(path.isAbsolute(resolveLedgerDir("/home/alice"))).toBe(true);
  });

  test("is absolute when the home directory is relative, since the server runs from the payload", () => {
    expect(resolveLedgerDir("rel-home")).toBe(path.resolve("rel-home", ".libredb-studio", "workflow-data"));
  });
});

describe("resolveDataDir", () => {
  test("resolves to <home>/.libredb-studio/data, beside the per-version caches", () => {
    expect(resolveDataDir("/home/alice")).toBe(path.resolve("/home/alice", ".libredb-studio", "data"));
    expect(path.relative(resolveCacheDir("2.0.1", "/home/alice"), resolveDataDir("/home/alice"))).toMatch(/^\.\./);
  });

  test("no release version names the data directory, so no cache directory can be it", () => {
    expect(() => assertReleaseVersion("data")).toThrow();
  });

  test("is absolute when the home directory is relative, since the server runs from the payload", () => {
    expect(resolveDataDir("rel-home")).toBe(path.resolve("rel-home", ".libredb-studio", "data"));
    expect(path.isAbsolute(resolveDataDir("rel-home"))).toBe(true);
  });
});

describe("storagePathEnv", () => {
  test("names the storage file in the data directory when the operator set none, empty included", () => {
    const expected = { [STORAGE_PATH_VARIABLE]: path.join(resolveDataDir("/home/alice"), STORAGE_FILE_NAME) };
    expect(storagePathEnv("/home/alice", undefined)).toEqual(expected);
    expect(storagePathEnv("/home/alice", "")).toEqual(expected);
  });

  test("adds nothing when the operator set a storage path", () => {
    expect(storagePathEnv("/home/alice", "/srv/studio/store.db")).toEqual({});
    expect(storagePathEnv("/home/alice", "./store.db")).toEqual({});
  });

  test("the launcher's names agree with the server's: the variable and the storage file", () => {
    expect(STORAGE_PATH_VARIABLE).toBe("STORAGE_SQLITE_PATH");
    expect(PATH_VARIABLES).toContain(STORAGE_PATH_VARIABLE);
    expect(STORAGE_FILE_NAME).toBe(path.basename(DEFAULT_STORAGE_SQLITE_PATH));
  });
});

describe("parseSha256Sums", () => {
  const digestA = "a".repeat(64);
  const digestB = "b".repeat(64);

  test("parses sha256sum output into a name-to-digest map", () => {
    const sums = parseSha256Sums(
      `${digestA}  libredb-studio-standalone-0.9.41-linux-x64.tar.gz\n` +
        `${digestB}  libredb-studio-standalone-0.9.41-darwin-arm64.tar.gz\n`,
    );
    expect(sums.size).toBe(2);
    expect(sums.get("libredb-studio-standalone-0.9.41-linux-x64.tar.gz")).toBe(digestA);
    expect(sums.get("libredb-studio-standalone-0.9.41-darwin-arm64.tar.gz")).toBe(digestB);
  });

  test("accepts the binary marker and normalizes uppercase digests", () => {
    const sums = parseSha256Sums(`${"C".repeat(64)}  *archive.tar.gz\n`);
    expect(sums.get("archive.tar.gz")).toBe("c".repeat(64));
  });

  test("skips blank and malformed lines", () => {
    const sums = parseSha256Sums(`\nnot a sums line\n${"d".repeat(63)}  short-digest.tar.gz\n${digestA}  ok.tar.gz\n`);
    expect(sums.size).toBe(1);
    expect(sums.get("ok.tar.gz")).toBe(digestA);
  });
});

describe("sha256File", () => {
  test("computes the sha256 hex digest of a file", async () => {
    const filePath = path.join(tempDir, "hello.txt");
    fs.writeFileSync(filePath, "hello\n");
    // sha256 of "hello\n" (printf 'hello\n' | sha256sum)
    expect(await sha256File(filePath)).toBe("5891b5b522d5df086d0ff0b110fbd9d21bb4fc7163af34d08286a2e846f6be03");
  });

  test("rejects when the file does not exist", async () => {
    await expect(sha256File(path.join(tempDir, "missing.txt"))).rejects.toThrow();
  });
});

describe("parseLauncherArgs", () => {
  test("returns defaults for an empty argv", () => {
    expect(parseLauncherArgs([])).toEqual({
      help: false,
      port: null,
      host: null,
      archive: null,
      archiveSha256: null,
      verifyCache: false,
    });
  });

  test("parses --help and -h", () => {
    expect(parseLauncherArgs(["--help"]).help).toBe(true);
    expect(parseLauncherArgs(["-h"]).help).toBe(true);
  });

  test("parses --port with a separate or inline value", () => {
    expect(parseLauncherArgs(["--port", "3893"]).port).toBe(3893);
    expect(parseLauncherArgs(["--port=3893"]).port).toBe(3893);
  });

  test("parses --archive with a separate or inline value", () => {
    expect(parseLauncherArgs(["--archive", "/tmp/payload.tar.gz"]).archive).toBe("/tmp/payload.tar.gz");
    expect(parseLauncherArgs(["--archive=/tmp/payload.tar.gz"]).archive).toBe("/tmp/payload.tar.gz");
  });

  test("parses --host with a separate or inline value", () => {
    expect(parseLauncherArgs(["--host", "0.0.0.0"]).host).toBe("0.0.0.0");
    expect(parseLauncherArgs(["--host=::1"]).host).toBe("::1");
  });

  test("parses --verify-cache", () => {
    expect(parseLauncherArgs(["--verify-cache"]).verifyCache).toBe(true);
  });

  test("parses --archive-sha256 and lowercases the digest", () => {
    const digest = "A".repeat(64);
    expect(parseLauncherArgs(["--archive-sha256", digest]).archiveSha256).toBe("a".repeat(64));
  });

  test("rejects malformed --archive-sha256 digests", () => {
    for (const value of ["abc", "g".repeat(64), "a".repeat(63), ""]) {
      expect(() => parseLauncherArgs(["--archive-sha256", value])).toThrow(LauncherUsageError);
    }
    expect(() => parseLauncherArgs(["--archive-sha256"])).toThrow(LauncherUsageError);
  });

  test("parses combined flags", () => {
    expect(parseLauncherArgs(["--port", "3893", "--host", "0.0.0.0", "--archive", "/tmp/a.tar.gz"])).toEqual({
      help: false,
      port: 3893,
      host: "0.0.0.0",
      archive: "/tmp/a.tar.gz",
      archiveSha256: null,
      verifyCache: false,
    });
  });

  test("rejects invalid ports", () => {
    for (const value of ["abc", "0", "65536", "80.5", "-1"]) {
      expect(() => parseLauncherArgs(["--port", value])).toThrow(LauncherUsageError);
    }
  });

  test("rejects flags with missing values", () => {
    expect(() => parseLauncherArgs(["--port"])).toThrow(LauncherUsageError);
    expect(() => parseLauncherArgs(["--archive"])).toThrow(LauncherUsageError);
    expect(() => parseLauncherArgs(["--archive="])).toThrow(LauncherUsageError);
    expect(() => parseLauncherArgs(["--host"])).toThrow(LauncherUsageError);
    expect(() => parseLauncherArgs(["--host="])).toThrow(LauncherUsageError);
  });

  test("rejects unknown arguments", () => {
    expect(() => parseLauncherArgs(["--verbose"])).toThrow(LauncherUsageError);
    expect(() => parseLauncherArgs(["serve"])).toThrow(LauncherUsageError);
  });
});

describe("assessNodeRuntime", () => {
  test.each(["18.19.0", "20.9.0", "20.19.5", "22.12.0", "22.13.0", "23.11.1"])(
    "fails below the Node 24 floor (%s)",
    (version) => {
      const result = assessNodeRuntime(version);
      expect(result.action).toBe("fail");
      expect(result.message).toContain("requires Node.js 24.0 or newer");
      expect(result.message).toContain(version);
      expect(result.message).toContain("docker run -p 3000:3000 --memory 1g ");
    },
  );

  // Every major at or above the floor is silent, including majors newer than
  // the one the payload was built on. That is only true because BOTH native
  // modules in the payload are N-API - better-sqlite3 since v13, and the DuckDB
  // driver's binding addon - so their prebuilt binaries are ABI-independent and
  // a payload built on Node 24 runs them on Node 26 unchanged (probed under
  // node:26-trixie-slim). Under better-sqlite3 v12's per-ABI binding this tier
  // had to warn that server-side SQLite storage was unavailable.
  test.each(["24.0.0", "24.14.0", "24.19.0", "25.9.0", "26.0.0", "26.7.0"])(
    "is silent on the fully supported %s",
    (version) => {
      const result = assessNodeRuntime(version);
      expect(result.action).toBe("ok");
      expect(result.message).toBeNull();
    },
  );

  test("handles prerelease-style version strings by their numeric prefix", () => {
    expect(assessNodeRuntime("24.0.0-nightly202512").action).toBe("ok");
    expect(assessNodeRuntime("23.11.0-rc.1").action).toBe("fail");
  });

  test("fails loudly on an unparsable version string", () => {
    const result = assessNodeRuntime("weird");
    expect(result.action).toBe("fail");
    expect(result.message).toContain("could not parse");
  });

  test("fails closed on two-component version strings (process.versions.node is always three)", () => {
    expect(assessNodeRuntime("24.19").action).toBe("fail");
  });

  test("fail boundary matches the package.json engines floor (single source of truth)", () => {
    // MINIMUM_NODE in launcher-utils.mjs and engines.node in package.json
    // state the same floor in two places; this pins them together so bumping
    // one without the other fails a test instead of shipping a drift.
    const pkg = JSON.parse(fs.readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
    const match = /^>=(\d+)\.(\d+)\.(\d+)$/.exec(pkg.engines.node);
    expect(match).not.toBeNull();
    const [major, minor, patch] = [Number(match![1]), Number(match![2]), Number(match![3])];
    expect(assessNodeRuntime(`${major}.${minor}.${patch}`).action).not.toBe("fail");
    const justBelow = minor > 0 ? `${major}.${minor - 1}.999` : `${major - 1}.999.999`;
    expect(assessNodeRuntime(justBelow).action).toBe("fail");
  });
});

describeIf(missingUnixTool("tar"), "extractArchive", () => {
  // Release tarballs are packed with a top-level libredb-studio-<version>/
  // root (issue #133, scripts/lib/pack-standalone-tarball.sh) instead of a
  // tarbomb; extractArchive must strip that one path component so the
  // payload (server.js, etc.) lands directly in destDir, matching every
  // caller's expectation (e.g. `payloadDir/server.js`). Windows .zip
  // archives are flat by design (issue #114) and take the zip branch of
  // extractionCommand, covered above.
  function buildFixtureTarball(rootName: string): string {
    const sourceDir = fs.mkdtempSync(path.join(tempDir, "extract-src-"));
    const versionedRoot = path.join(sourceDir, rootName);
    fs.mkdirSync(path.join(versionedRoot, "nested"), { recursive: true });
    fs.writeFileSync(path.join(versionedRoot, "server.js"), "// stub server");
    fs.writeFileSync(path.join(versionedRoot, "nested", "file.txt"), "nested contents");

    const tarballPath = path.join(sourceDir, "fixture.tar.gz");
    const result = Bun.spawnSync([TAR!, "-czf", tarballPath, "-C", sourceDir, rootName], {
      stdout: "pipe",
      stderr: "pipe",
    });
    if (result.exitCode !== 0)
      throw new Error(`building the fixture tarball ${howItFailed(result)}: ${result.stderr.toString()}`);
    return tarballPath;
  }

  test("strips the top-level libredb-studio-<version>/ root so the payload lands directly in destDir", () => {
    const tarballPath = buildFixtureTarball("libredb-studio-9.9.9");
    const destDir = fs.mkdtempSync(path.join(tempDir, "extract-dest-"));

    const { status, error } = extractArchive(tarballPath, destDir);

    expect(error).toBeNull();
    expect(status).toBe(0);
    expect(fs.readFileSync(path.join(destDir, "server.js"), "utf8")).toBe("// stub server");
    expect(fs.readFileSync(path.join(destDir, "nested", "file.txt"), "utf8")).toBe("nested contents");
    expect(fs.existsSync(path.join(destDir, "libredb-studio-9.9.9"))).toBe(false);
  });
});

/**
 * Provenance verification policy (issue #123, step 3).
 *
 * The stderr fixtures below are verbatim `gh attestation verify` output,
 * captured from the real CLI against this repo's first live attestation - not
 * invented. gh exits 1 for every failure, so the message is the only signal
 * that separates "cannot verify" from "verification says no".
 */
const ATTESTATION_404 =
  "\nError: HTTP 404: Not Found (https://api.github.com/repos/libredb/libredb-studio/attestations/" +
  "sha256:ebac3f4cf5b31b3d64b5336aa194a4810e5ae45373e5efbb47ffde837fa24dc1?per_page=30&" +
  "predicate_type=https://slsa.dev/provenance/v1)\n";
const ATTESTATION_401 =
  "\nError: HTTP 401: Bad credentials (https://api.github.com/repos/libredb/libredb-studio/attestations/" +
  "sha256:ebac3f4cf5b31b3d64b5336aa194a4810e5ae45373e5efbb47ffde837fa24dc1)\n";
const POLICY_MISMATCH = '\nError: verifying with issuer "sigstore.dev"\n';
const GH_NEVER_LOGGED_IN =
  "To get started with GitHub CLI, please run:  gh auth login\n" +
  "Alternatively, populate the GH_TOKEN environment variable with a GitHub API authentication token.\n";
const ARTIFACT = "libredb-studio-standalone-0.9.63-linux-x64.tar.gz";

const assess = (overrides: Record<string, unknown> = {}) =>
  assessProvenance({
    spawnError: null,
    exitCode: 1,
    stderr: "",
    version: "0.9.63",
    artifactName: ARTIFACT,
    ...overrides,
  });

describe("assessProvenance", () => {
  test("a clean exit is the only success", () => {
    const result = assess({ exitCode: 0 });
    expect(result.action).toBe("ok");
    expect(result.message).toContain("Provenance verified");
  });

  test("a missing gh binary warns instead of blocking startup", () => {
    // The launcher's contract is zero dependencies; gh is an optional bonus.
    const result = assess({ spawnError: Object.assign(new Error("spawn gh ENOENT"), { code: "ENOENT" }) });
    expect(result.action).toBe("warn");
    expect(result.message).toContain("gh");
    expect(result.message).toContain("checksum");
  });

  test("a gh that hangs is not allowed to hold the server hostage", () => {
    const result = assess({ spawnError: Object.assign(new Error("timeout"), { code: "ETIMEDOUT" }) });
    expect(result.action).toBe("warn");
  });

  test("an unauthenticated gh warns and points at the fix", () => {
    const result = assess({ stderr: ATTESTATION_401 });
    expect(result.action).toBe("warn");
    expect(result.message).toContain("gh auth login");
  });

  test("a gh that was never logged in warns with the actual fix (exit 4)", () => {
    // Captured live: gh writes this to stderr and exits 4 - the most common
    // real-world "cannot verify", and it never mentions HTTP at all.
    const result = assess({ exitCode: 4, stderr: GH_NEVER_LOGGED_IN });
    expect(result.action).toBe("warn");
    expect(result.message).toContain("not authenticated");
    expect(result.message).toContain("gh auth login");
  });

  test("exit code 4 alone is enough to read as an auth problem", () => {
    // Defence against a gh release that rewords the hint or moves it to stdout.
    const result = assess({ exitCode: 4, stderr: "" });
    expect(result.action).toBe("warn");
    expect(result.message).toContain("not authenticated");
  });

  test("no network warns", () => {
    const result = assess({ stderr: "error connecting to api.github.com: no such host\n" });
    expect(result.action).toBe("warn");
  });

  test("a rate-limited API warns and names the reason", () => {
    // Hit for real while testing: repeated attestation lookups tripped the
    // API limit, and the opaque fallback below made it undiagnosable.
    const result = assess({ stderr: "\nError: HTTP 429: You have exceeded a secondary rate limit\n" });
    expect(result.action).toBe("warn");
    expect(result.message).toContain("rate limit");
  });

  test("an unrecognised failure warns - the policy fails open", () => {
    const result = assess({ stderr: "Error: something nobody has seen before\n" });
    expect(result.action).toBe("warn");
    expect(result.message).toContain("checksum");
  });

  test("an unrecognised failure quotes gh so the next person can diagnose it", () => {
    // "gh attestation verify exited 1" alone cost a debugging round: the whole
    // point of failing open is that someone can still find out why.
    const result = assess({ stderr: "\nError: something nobody has seen before\n" });
    expect(result.message).toContain("something nobody has seen before");
  });

  test("an unrecognised failure with no output at least reports the exit code", () => {
    const result = assess({ exitCode: 7, stderr: "" });
    expect(result.action).toBe("warn");
    expect(result.message).toContain("7");
  });

  describe("a missing attestation", () => {
    test("REFUSES to start for a release that must have one", () => {
      // This is the attack the whole issue is about: an attacker who can swap
      // the tarball can swap its SHA256SUMS line too, so the checksum passes.
      // What they cannot do is forge an attestation, so for an attested-era
      // release "no attestation for this digest" IS the tampering signal -
      // treating it as merely "unverifiable" would make the check decorative.
      const result = assess({ stderr: ATTESTATION_404, version: "0.9.63" });
      expect(result.action).toBe("fail");
      expect(result.message).toContain(ARTIFACT);
      expect(result.message).toContain("LIBREDB_STUDIO_SKIP_PROVENANCE");
    });

    test("advises deleting that version's cache only, never the directory that holds the user's data", () => {
      const result = assess({ stderr: ATTESTATION_404, version: "0.9.63" });
      expect(result.message).toContain("rm -rf ~/.libredb-studio/0.9.63 ");
      expect(result.message).not.toMatch(/rm -rf ~\/\.libredb-studio(?!\/0\.9\.63 )/);
    });

    test.each(["0.9.63", "0.9.64", "0.10.0", "1.0.0"])("refuses for %s (numeric compare, not string)", (version) => {
      expect(assess({ stderr: ATTESTATION_404, version }).action).toBe("fail");
    });

    test.each(["0.9.62", "0.9.0", "0.8.99"])("warns for %s - the release predates attestations", (version) => {
      const result = assess({ stderr: ATTESTATION_404, version });
      expect(result.action).toBe("warn");
      expect(result.message).toContain("predates");
    });

    test("refuses for a prerelease of an attested version - the same CI signs it", () => {
      expect(assess({ stderr: ATTESTATION_404, version: "0.9.63-rc.1" }).action).toBe("fail");
    });
  });

  test("a signer-policy mismatch refuses regardless of the release age", () => {
    // An attestation exists but was not produced by the release workflow -
    // e.g. a branch build's image. Definite negative, era is irrelevant.
    const result = assess({ stderr: POLICY_MISMATCH, version: "0.9.0" });
    expect(result.action).toBe("fail");
    expect(result.message).toContain(ARTIFACT);
  });
});

describe("startupUrl", () => {
  test.each([
    ["0.0.0.0", "4000", "http://127.0.0.1:4000"],
    ["::", "4000", "http://[::1]:4000"],
    ["[::]", "4000", "http://[::1]:4000"],
    ["fe80::1", "4000", "http://[fe80::1]:4000"],
    ["[fe80::1]", "4000", "http://[fe80::1]:4000"],
    ["127.0.0.1", "4000", "http://127.0.0.1:4000"],
    ["example.internal", "4000", "http://example.internal:4000"],
    ["", "4000", "http://127.0.0.1:4000"],
    [undefined, undefined, "http://127.0.0.1:3000"],
    [null, null, "http://127.0.0.1:3000"],
    ["127.0.0.1", "", "http://127.0.0.1:3000"],
    ["127.0.0.1", 4000, "http://127.0.0.1:4000"],
  ])("formats host %s and port %s", (host, port, expected) => {
    expect(startupUrl(host, port)).toBe(expected);
  });
});

describe("mcpUrlFor (#246)", () => {
  test.each([
    ["127.0.0.1", "3000", "http://127.0.0.1:3000/api/mcp"],
    ["::", "3000", "http://[::1]:3000/api/mcp"],
    ["0.0.0.0", "4123", "http://127.0.0.1:4123/api/mcp"],
    [undefined, undefined, "http://127.0.0.1:3000/api/mcp"],
  ])("derives the canonical MCP URL for host %p and port %p", (host, port, expected) => {
    expect(mcpUrlFor(host, port)).toBe(expected);
  });
});

describe("mcpDefaultUrlEnv", () => {
  test("the launcher's and the server's names of the MCP address variable are one", () => {
    expect(MCP_DEFAULT_URL_VARIABLE).toBe(MCP_DEFAULT_URL_ENV);
  });

  test("states the MCP address of the host and port the server binds", () => {
    expect(mcpDefaultUrlEnv("0.0.0.0", "4123")).toEqual({
      [MCP_DEFAULT_URL_VARIABLE]: "http://127.0.0.1:4123/api/mcp",
    });
  });
});

describe("resolvePathVariables", () => {
  const cwd = path.resolve(tempDir, "invoked-from");

  test.each(PATH_VARIABLES.map((name) => [name]))("resolves a relative %s against the invoking directory", (name) => {
    expect(resolvePathVariables({ [name]: "./data/x" }, cwd)[name]).toBe(path.join(cwd, "data", "x"));
  });

  test("every variable the launcher resolves is one Studio's own source reads", () => {
    // A variable only a provider package reads is the package's: its manifest declares it as a path
    // (`runtime.env[].path`) and the host resolves it against the launch directory, so the launcher names none.
    // NODE_EXTRA_CA_CERTS, which Node reads when server.js starts, is read by src/lib/db/trust-material.ts too.
    const sources = sourceTexts(path.resolve(import.meta.dir, "../../src"));
    const unread = PATH_VARIABLES.filter((name) => !sources.some((text) => new RegExp(`\\b${name}\\b`).test(text)));
    expect(unread).toEqual([]);
  });

  test("resolves a bare relative name, not only one starting with ./", () => {
    expect(resolvePathVariables({ SEED_CONFIG_PATH: "seed.yaml" }, cwd).SEED_CONFIG_PATH).toBe(
      path.join(cwd, "seed.yaml"),
    );
  });

  test("leaves an absolute value untouched", () => {
    const absolute = path.resolve(os.tmpdir(), "seed.yaml");
    expect(resolvePathVariables({ SEED_CONFIG_PATH: absolute }, cwd).SEED_CONFIG_PATH).toBe(absolute);
  });

  test.each([[""], ["   "]])(
    "leaves an empty value %p untouched, so the server's own default still applies",
    (value) => {
      expect(resolvePathVariables({ STORAGE_SQLITE_PATH: value }, cwd).STORAGE_SQLITE_PATH).toBe(value);
    },
  );

  test("leaves alone a path another program in the image reads, which the server never does", () => {
    const env = {
      KUBERNETES_DISCOVERY_TOKEN_PATH: "token",
      KUBERNETES_DISCOVERY_CA_PATH: "ca.crt",
      SEED_CONFIG_PATH: "s.yaml",
    };
    const resolved = resolvePathVariables(env, cwd);
    expect(resolved.KUBERNETES_DISCOVERY_TOKEN_PATH).toBe("token");
    expect(resolved.KUBERNETES_DISCOVERY_CA_PATH).toBe("ca.crt");
    expect(resolved.SEED_CONFIG_PATH).toBe(path.join(cwd, "s.yaml"));
    expect(Object.keys(OTHER_PROGRAM_PATH_VARIABLES)).toEqual([
      "KUBERNETES_DISCOVERY_TOKEN_PATH",
      "KUBERNETES_DISCOVERY_CA_PATH",
    ]);
  });

  test("a served sample's path variable is classified as a path", () => {
    // Every sample's path override follows from its engine id (src/lib/seed/sample-names.ts), so the launcher, which
    // runs before the server and ships without src, classifies it by the same name form rather than by a list.
    expect(LAUNCHER_SAMPLE_PATH_VARIABLE_FORM.source).toBe(SAMPLE_PATH_VARIABLE_FORM.source);
    expect(LAUNCHER_SAMPLE_PATH_VARIABLE_FORM.flags).toBe(SAMPLE_PATH_VARIABLE_FORM.flags);

    const planted = samplePathVariable("acmelauncher");
    const absolute = path.resolve(tempDir, "sample.db");
    const resembling = [`${planted}S`, `X_${planted}`, planted.toLowerCase(), "ACME_STORE_EMBEDDED_SAMPLE_PATH"];
    const env: Record<string, string> = { [planted]: "./samples/acme.db", ABSOLUTE_EMBEDDED_SAMPLE_PATH: absolute };
    for (const name of resembling) env[name] = "./not/resolved";
    env.EMPTY_EMBEDDED_SAMPLE_PATH = "  ";

    const resolved = resolvePathVariables(env, cwd);
    expect(resolved[planted]).toBe(path.join(cwd, "samples", "acme.db"));
    expect(resolved.ABSOLUTE_EMBEDDED_SAMPLE_PATH).toBe(absolute);
    expect(resolved.EMPTY_EMBEDDED_SAMPLE_PATH).toBe("  ");
    for (const name of resembling) expect(resolved[name]).toBe("./not/resolved");
    // No sample's path is listed by name.
    expect(PATH_VARIABLES.filter((name) => SAMPLE_PATH_VARIABLE_FORM.test(name))).toEqual([]);
  });

  test("resolves the Kubernetes discovery export path, which the server reads", () => {
    expect(PATH_VARIABLES).toContain("SEED_KUBERNETES_DISCOVERY_PATH");
  });

  test("resolves the two files openshift sign-in reads, which the server reads", () => {
    const env = { OPENSHIFT_OAUTH_TOKEN_FILE: "oauth-client-token", OPENSHIFT_API_CA_FILE: "ca.crt" };
    const resolved = resolvePathVariables(env, cwd);
    expect(resolved.OPENSHIFT_OAUTH_TOKEN_FILE).toBe(path.join(cwd, "oauth-client-token"));
    expect(resolved.OPENSHIFT_API_CA_FILE).toBe(path.join(cwd, "ca.crt"));
  });

  test("never resolves a URL path, even a relative-looking one", () => {
    const env = { BASE_PATH: "tools/libredb", NEXT_PUBLIC_MONACO_VS_PATH: "monaco/vs", SEED_CONFIG_PATH: "s.yaml" };
    const resolved = resolvePathVariables(env, cwd);
    expect(resolved.BASE_PATH).toBe("tools/libredb");
    expect(resolved.NEXT_PUBLIC_MONACO_VS_PATH).toBe("monaco/vs");
    // The control: the same call did resolve a filesystem path.
    expect(resolved.SEED_CONFIG_PATH).toBe(path.join(cwd, "s.yaml"));
  });

  test("copies every other variable through and does not mutate its input", () => {
    const env = { SEED_CONFIG_PATH: "s.yaml", JWT_SECRET: "./not-a-path" };
    const resolved = resolvePathVariables(env, cwd);
    expect(resolved.JWT_SECRET).toBe("./not-a-path");
    expect(resolved).not.toHaveProperty("STORAGE_SQLITE_PATH");
    expect(env.SEED_CONFIG_PATH).toBe("s.yaml");
  });

  /*
    The guard that keeps the list honest: a new *_PATH, *_DIR or *_FILE variable documented in
    .env.example must be classified here, either resolved (PATH_VARIABLES, or declared as a path by a
    provider package's manifest and resolved by the host) or left alone with a reason (URL_PATH_VARIABLES,
    OTHER_PROGRAM_PATH_VARIABLES), so it cannot silently keep the old cwd-relative behaviour.
  */
  test("every *_PATH, *_DIR or *_FILE variable in .env.example is classified", () => {
    const example = fs.readFileSync(path.resolve(import.meta.dir, "../../.env.example"), "utf8");
    const documented = [...example.matchAll(/^#?\s*([A-Z][A-Z0-9_]*_(?:PATH|DIR|FILE))=/gm)].map((m) => m[1]);
    // The control: the pattern does find the variables this fix was written for.
    expect(documented).toContain("SEED_CONFIG_PATH");
    expect(documented).toContain("BASE_PATH");
    // A variable a provider package's manifest declares as a path is resolved by the host against the launch
    // directory the launcher states, so it is classified by that declaration, read from the manifests.
    const declaredAsPath = declaredPathVariables();
    expect(
      documented.filter((name) => declaredAsPath.has(name) && !PATH_VARIABLES.includes(name)).length,
    ).toBeGreaterThan(0);
    const classified = new Set([
      ...PATH_VARIABLES,
      ...Object.keys(URL_PATH_VARIABLES),
      ...Object.keys(OTHER_PROGRAM_PATH_VARIABLES),
      ...declaredAsPath,
    ]);
    // A sample's path override is classified by its name's form.
    const byForm = documented.filter((name) => LAUNCHER_SAMPLE_PATH_VARIABLE_FORM.test(name));
    expect(byForm.length).toBeGreaterThan(0);
    expect(documented.filter((name) => !classified.has(name) && !byForm.includes(name))).toEqual([]);
  });

  test("no variable is both resolved and excluded", () => {
    expect(PATH_VARIABLES.filter((name) => Object.hasOwn(URL_PATH_VARIABLES, name))).toEqual([]);
    expect(PATH_VARIABLES.filter((name) => Object.hasOwn(OTHER_PROGRAM_PATH_VARIABLES, name))).toEqual([]);
  });
});

describe("bundledProvidersEnv", () => {
  test("names the payload's providers directory as an absolute path", () => {
    const payloadDir = path.join(tempDir, "payload");
    expect(bundledProvidersEnv(payloadDir)).toEqual({
      [BUNDLED_PROVIDERS_VARIABLE]: path.join(payloadDir, "providers"),
    });
    // A relative HOME gives a relative payload directory, and server.js changes into it before it reads the
    // variable, so the value is resolved here against the launcher's directory, as spawn resolves cwd.
    expect(bundledProvidersEnv(path.join("rel-home", "payload"))).toEqual({
      LIBREDB_BUNDLED_PROVIDERS_DIR: path.resolve("rel-home", "payload", "providers"),
    });
  });
});

describe("providerInstallerEnv", () => {
  test("names the package's built installer module as an absolute path", () => {
    expect(providerInstallerEnv(path.join(tempDir, "pkg"))).toEqual({
      [PROVIDER_INSTALLER_VARIABLE]: path.join(tempDir, "pkg", "dist", "providers-install.mjs"),
    });
    expect(providerInstallerEnv("rel-pkg")).toEqual({
      LIBREDB_PROVIDER_INSTALLER: path.resolve("rel-pkg", "dist", "providers-install.mjs"),
    });
  });
});

describe("launchDirectoryEnv", () => {
  test("the launcher's and the host's names of that variable are one", () => {
    expect(LAUNCH_DIRECTORY_VARIABLE).toBe(HOST_LAUNCH_DIRECTORY_VARIABLE);
  });

  test("names the directory the launcher was run from", () => {
    const cwd = path.join(tempDir, "invoked-from");
    expect(launchDirectoryEnv(cwd)).toEqual({ [LAUNCH_DIRECTORY_VARIABLE]: cwd });
  });
});

describe("manualSignalHandlingEnv", () => {
  const onNode = { node: "24.11.0" };
  const onBun = { node: "26.3.0", bun: "1.4.4" };

  test("names the variable the server's shutdown handler reads", () => {
    expect(MANUAL_SIGNAL_HANDLING_VARIABLE).toBe(SERVER_MANUAL_SIGNAL_HANDLING_VARIABLE);
  });

  test("hands NEXT_MANUAL_SIG_HANDLE=true to a server on Node.js when the operator set none", () => {
    expect(manualSignalHandlingEnv(onNode, undefined)).toEqual({ NEXT_MANUAL_SIG_HANDLE: "true" });
  });

  test("adds nothing on Bun, where the operator decides", () => {
    expect(manualSignalHandlingEnv(onBun, undefined)).toEqual({});
  });

  test.each(["", "true", "1"])("keeps an operator's value %p on Node.js and on Bun", (current) => {
    expect(manualSignalHandlingEnv(onNode, current)).toEqual({});
    expect(manualSignalHandlingEnv(onBun, current)).toEqual({});
  });
});

describe("mallocTunablesEnv", () => {
  test("fixes glibc's mmap threshold for the server on Linux when the operator set none", () => {
    expect(MALLOC_TUNABLES_VARIABLE).toBe("GLIBC_TUNABLES");
    expect(mallocTunablesEnv("linux", undefined)).toEqual({ GLIBC_TUNABLES: "glibc.malloc.mmap_threshold=131072" });
  });

  test.each(["", "glibc.malloc.arena_max=2", "glibc.malloc.mmap_threshold=262144"])(
    "passes an operator's GLIBC_TUNABLES on untouched, an empty one included: %p",
    (current) => {
      expect(mallocTunablesEnv("linux", current)).toEqual({});
    },
  );

  test.each(["darwin", "win32"] as const)("adds nothing on %s", (platform) => {
    expect(mallocTunablesEnv(platform, undefined)).toEqual({});
  });
});

describe("youngGenerationEnv (#3532)", () => {
  test.each([undefined, ""])(
    "caps V8's young generation at 8 MB semi-spaces when the operator's NODE_OPTIONS is %p",
    (current) => {
      expect(youngGenerationEnv(current)).toEqual({ NODE_OPTIONS: "--max-semi-space-size=8" });
    },
  );

  test.each([
    ["--inspect", "--max-semi-space-size=8 --inspect"],
    ["--max-semi-space-size=16", "--max-semi-space-size=8 --max-semi-space-size=16"],
    ["--max-old-space-size=512 --trace-gc", "--max-semi-space-size=8 --max-old-space-size=512 --trace-gc"],
  ])(
    "puts the flag before an operator's NODE_OPTIONS %p, so their own options win and are kept",
    (current, expected) => {
      expect(youngGenerationEnv(current)).toEqual({ NODE_OPTIONS: expected });
    },
  );
});

describe("resolveBindAddress (issue #813)", () => {
  /*
    Named rather than numbered, because the rows move: the pair carrying the issue
    is "an inherited value equal to the machine name" - what Docker's
    <container-id> and a kubelet's <pod-name> look like from inside, and the value
    the launcher used to bind verbatim. The rows after it are the other side of
    the contract: the documented opt-ins have to keep working, or the fix trades a
    dead port for a server that cannot be exposed at all. "a named container
    escapes that ambiguity" is the case @cevheri raised on #813 - the one shape
    step 3 costs - and LIBREDB_BIND is the way out of it.
  */
  test.each([
    ["--host wins over LIBREDB_BIND", "::", "0.0.0.0", "46db4676bb04", "46db4676bb04", "::"],
    ["--host wins over an injected HOSTNAME", "0.0.0.0", undefined, "46db4676bb04", "46db4676bb04", "0.0.0.0"],
    ["--host wins over a deliberate HOSTNAME", "::", undefined, "0.0.0.0", "laptop", "::"],
    ["LIBREDB_BIND wins over an injected HOSTNAME", null, "0.0.0.0", "46db4676bb04", "46db4676bb04", "0.0.0.0"],
    ["LIBREDB_BIND wins over a deliberate HOSTNAME", null, "::", "0.0.0.0", "laptop", "::"],
    ["LIBREDB_BIND on its own is the address", null, "0.0.0.0", undefined, "laptop", "0.0.0.0"],
    [
      "a LIBREDB_BIND with surrounding whitespace is returned trimmed",
      null,
      "  0.0.0.0  ",
      undefined,
      "laptop",
      "0.0.0.0",
    ],
    ["an empty LIBREDB_BIND falls through to HOSTNAME", null, "", "0.0.0.0", "laptop", "0.0.0.0"],
    ["a whitespace-only LIBREDB_BIND falls through to HOSTNAME", null, "   ", "0.0.0.0", "laptop", "0.0.0.0"],
    [
      "an inherited value equal to the machine name is not a choice (container id)",
      null,
      undefined,
      "46db4676bb04",
      "46db4676bb04",
      "127.0.0.1",
    ],
    [
      "an inherited value equal to the machine name is not a choice (pod name)",
      null,
      undefined,
      "studio-7d9f",
      "studio-7d9f",
      "127.0.0.1",
    ],
    ["a value differing from the machine name is the operator's", null, undefined, "0.0.0.0", "laptop", "0.0.0.0"],
    ["an IPv6 literal differing from the machine name is honoured", null, undefined, "::", "laptop", "::"],
    ["an unset HOSTNAME falls back to loopback", null, undefined, undefined, "laptop", "127.0.0.1"],
    ["an empty HOSTNAME falls back to loopback", null, undefined, "", "laptop", "127.0.0.1"],
    ["a whitespace-only HOSTNAME falls back to loopback", null, undefined, "   ", "laptop", "127.0.0.1"],
    ["whitespace is trimmed before the comparison", null, undefined, " laptop ", "laptop", "127.0.0.1"],
    ["a deliberate value is returned trimmed", null, undefined, "  0.0.0.0  ", "laptop", "0.0.0.0"],
    [
      "a host named after the address it also pins is indistinguishable, and documentedly so",
      null,
      undefined,
      "0.0.0.0",
      "0.0.0.0",
      "127.0.0.1",
    ],
    ["a named container escapes that ambiguity through LIBREDB_BIND", null, "0.0.0.0", "studio", "studio", "0.0.0.0"],
    ["an unreadable machine hostname keeps the inherited value", null, undefined, "0.0.0.0", undefined, "0.0.0.0"],
    [
      "an unreadable machine hostname with no HOSTNAME still lands on loopback",
      null,
      undefined,
      undefined,
      undefined,
      "127.0.0.1",
    ],
  ])("%s", (_name, host, libredbBind, hostnameEnv, systemHostname, expected) => {
    expect(resolveBindAddress({ host, libredbBind, hostnameEnv, systemHostname })).toBe(expected);
  });
});

/**
 * The pure table above covers every formatting rule; these three cases cover the
 * wiring, that `bin/studio.js` passes the real HOSTNAME and PORT through the helper
 * and leaves the bind address alone. They spawn the launcher, so they need an
 * ambient `node` at or above its floor: the `Unit & Integration Tests` job pins
 * Node 24 for exactly this reason (.github/workflows/ci.yml). Originally written by
 * @mikevillari in #709 and removed there while that job still ran on the runner's
 * default Node 22.
 */
describe("launcher startup URL", () => {
  test.each([
    ["0.0.0.0", "http://127.0.0.1:3000"],
    ["::", "http://[::1]:3000"],
    ["127.0.0.1", "http://127.0.0.1:3000"],
  ])("prints a usable URL for %s without changing the bind address", (host, url) => {
    const node = Bun.which("node");
    expect(node).not.toBeNull();
    // Below the floor the launcher refuses and exits 1, which reads here as a bare
    // exit code with no reason. Ask the launcher's own check first so the failure
    // arrives as its sentence instead.
    const ambient = Bun.spawnSync([node!, "-p", "process.versions.node"]).stdout.toString().trim();
    expect(assessNodeRuntime(ambient).message).toBeNull();

    const home = fs.mkdtempSync(path.join(tempDir, "startup-"));
    const root = path.resolve(import.meta.dir, "../..");
    const version = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version;
    const payload = path.join(home, ".libredb-studio", version, "payload");
    fs.mkdirSync(payload, { recursive: true });
    fs.writeFileSync(path.join(payload, "server.js"), 'console.log("BIND=" + process.env.HOSTNAME);');
    const preload = path.join(home, "home-fixture.mjs");
    fs.writeFileSync(
      preload,
      'import os from "node:os"; import { syncBuiltinESMExports } from "node:module"; ' +
        `os.homedir = () => ${JSON.stringify(home)}; syncBuiltinESMExports();`,
    );
    /*
      The environment is kept and only what would change the answer is removed. The launcher reads
      PORT for the URL it prints and LIBREDB_STUDIO_ARCHIVE to skip the download, so a contributor
      who exports either would see this fail for a reason that is not the test's.

      It used to pass `{ PATH: process.env.PATH }`, which drops SystemRoot, windir, TEMP and TMP: a
      node child started without SystemRoot can fail to initialise on Windows, and the failure
      arrives as a bare non-zero exit code - exactly the opaque shape the assertion above tries to
      avoid.
    */
    const env = { ...process.env };
    delete env.PORT;
    delete env.LIBREDB_STUDIO_ARCHIVE;
    /*
      The preload goes to `--import` as a file: URL, not as the path it is. `--import` resolves its
      value by ESM rules, where an absolute Windows path is not a path at all: it parses as a URL
      whose scheme is the drive letter. Measured with node 24.14.0, `--import 'C:\tmp\fixture.mjs'`
      dies at startup with ERR_UNSUPPORTED_ESM_URL_SCHEME ("Received protocol 'c:'") before reading
      a line of bin/studio.js, while the same argument on Linux fails to parse as a URL and falls
      back to a path - which is why this spawned fine everywhere but Windows.
    */
    const run = Bun.spawnSync(
      [node!, "--import", pathToFileURL(preload).href, path.join(root, "bin/studio.js"), "--host", host],
      { env, stdout: "pipe", stderr: "pipe" },
    );
    // The launcher's own stderr rides on the exit code: node reports a startup failure there and
    // nowhere else, and "Received: 1" on its own sends the next reader back to a machine they may
    // not have.
    expect(run.exitCode, `launcher stderr: ${run.stderr.toString()}`).toBe(0);
    const output = run.stdout.toString();
    expect(output).toContain(`Starting LibreDB Studio ${version} on ${url}\n`);
    expect(output).toContain(`BIND=${host}\n`);
    // The class after the first digit reads a release candidate such as 2.0.0-rc.1 as well as a release.
    expect(output.match(/^Starting LibreDB Studio ([0-9][0-9A-Za-z.-]*) /m)?.[1]).toBe(version);
  });
});

/**
 * The bind address the launcher hands the server (issue #813), read back from a
 * real launcher process rather than from a mock.
 *
 * Same harness as `launcher startup URL` above, with `--host` left off, because
 * the inherited environment is the thing under test: the first case reproduces
 * the container shape on any host by exporting this machine's own hostname, which
 * is what a container runtime injects. The second is the other half of the
 * contract - a value nobody else would write still reaches the server untouched.
 * The third is the override @cevheri asked for on #813, asserted where it has to
 * hold: on the process, not only in the pure table.
 */
describe("launcher bind address", () => {
  /**
   * Run the real launcher against a stub payload that prints the address it was
   * given, and return its stdout.
   *
   * `PORT`, `LIBREDB_STUDIO_ARCHIVE` and `LIBREDB_BIND` are dropped from the
   * ambient environment before `overrides` is applied: the launcher reads all
   * three, so a contributor who exports one would otherwise watch this file decide
   * something the test never asked it to.
   *
   * @param {{ HOSTNAME: string, LIBREDB_BIND?: string }} overrides
   */
  function startWith(overrides: { HOSTNAME: string; LIBREDB_BIND?: string }) {
    const node = Bun.which("node");
    expect(node).not.toBeNull();
    // Below the floor the launcher refuses and exits 1 with its own sentence on
    // stderr, which is asserted below; ask its own check first so the failure
    // arrives as that sentence rather than as a bare exit code.
    const ambient = Bun.spawnSync([node!, "-p", "process.versions.node"]).stdout.toString().trim();
    expect(assessNodeRuntime(ambient).message).toBeNull();

    const home = fs.mkdtempSync(path.join(tempDir, "bind-"));
    const root = path.resolve(import.meta.dir, "../..");
    const version = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version;
    const payload = path.join(home, ".libredb-studio", version, "payload");
    fs.mkdirSync(payload, { recursive: true });
    fs.writeFileSync(path.join(payload, "server.js"), 'console.log("BIND=" + process.env.HOSTNAME);');
    const preload = path.join(home, "home-fixture.mjs");
    fs.writeFileSync(
      preload,
      'import os from "node:os"; import { syncBuiltinESMExports } from "node:module"; ' +
        `os.homedir = () => ${JSON.stringify(home)}; syncBuiltinESMExports();`,
    );
    const env = { ...process.env };
    delete env.PORT;
    delete env.LIBREDB_STUDIO_ARCHIVE;
    delete env.LIBREDB_BIND;
    delete env.HOSTNAME;
    Object.assign(env, overrides);
    const run = Bun.spawnSync([node!, "--import", pathToFileURL(preload).href, path.join(root, "bin/studio.js")], {
      env,
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(run.exitCode, `launcher stderr: ${run.stderr.toString()}`).toBe(0);
    return run.stdout.toString();
  }

  test("an inherited HOSTNAME equal to this machine's own hostname never becomes the bind address", () => {
    expect(startWith({ HOSTNAME: os.hostname() })).toContain("BIND=127.0.0.1\n");
  });

  test("a HOSTNAME differing from this machine's own hostname still reaches the server", () => {
    expect(startWith({ HOSTNAME: "0.0.0.0" })).toContain("BIND=0.0.0.0\n");
  });

  test("LIBREDB_BIND reaches the server and outranks a container-shaped HOSTNAME", () => {
    // The container named after itself, which is the one shape the HOSTNAME rule
    // costs (#813, @cevheri).
    expect(startWith({ HOSTNAME: os.hostname(), LIBREDB_BIND: "0.0.0.0" })).toContain("BIND=0.0.0.0\n");
  });
});

/**
 * The MCP address the launcher hands the server (#246), read back from a real launcher process,
 * on the harness of `launcher bind address` above: the stub payload prints what it was given.
 */
describe("launcher MCP URL", () => {
  function launch(args: string[], overrides: Record<string, string> = {}): string {
    const node = Bun.which("node");
    expect(node).not.toBeNull();
    const ambient = Bun.spawnSync([node!, "-p", "process.versions.node"]).stdout.toString().trim();
    expect(assessNodeRuntime(ambient).message).toBeNull();

    const home = fs.mkdtempSync(path.join(tempDir, "mcp-url-"));
    const root = path.resolve(import.meta.dir, "../..");
    const version = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version;
    const payload = path.join(home, ".libredb-studio", version, "payload");
    fs.mkdirSync(payload, { recursive: true });
    fs.writeFileSync(
      path.join(payload, "server.js"),
      'console.log("URL=" + process.env.LIBREDB_MCP_URL); ' +
        `console.log("DEFAULT=" + process.env.${MCP_DEFAULT_URL_VARIABLE});`,
    );
    const preload = path.join(home, "home-fixture.mjs");
    fs.writeFileSync(
      preload,
      'import os from "node:os"; import { syncBuiltinESMExports } from "node:module"; ' +
        `os.homedir = () => ${JSON.stringify(home)}; syncBuiltinESMExports();`,
    );
    const env = { ...process.env };
    for (const name of [
      "PORT",
      "LIBREDB_STUDIO_ARCHIVE",
      "LIBREDB_BIND",
      "HOSTNAME",
      "LIBREDB_MCP_URL",
      MCP_DEFAULT_URL_VARIABLE,
    ])
      delete env[name];
    Object.assign(env, overrides);
    const run = Bun.spawnSync(
      [node!, "--import", pathToFileURL(preload).href, path.join(root, "bin/studio.js"), ...args],
      { env, stdout: "pipe", stderr: "pipe" },
    );
    expect(run.exitCode, `launcher stderr: ${run.stderr.toString()}`).toBe(0);
    return run.stdout.toString();
  }

  test("derives it from --host and --port when the operator set none", () => {
    expect(launch(["--host", "0.0.0.0", "--port", "4123"])).toContain(
      "URL=undefined\nDEFAULT=http://127.0.0.1:4123/api/mcp\n",
    );
  });

  test("follows the bind address, so a changed --host changes it", () => {
    expect(launch(["--host", "::"])).toContain("URL=undefined\nDEFAULT=http://[::1]:3000/api/mcp\n");
  });

  test("passes a blank LIBREDB_MCP_URL on and still states its own address", () => {
    expect(launch(["--port", "4123"], { LIBREDB_MCP_URL: "   " })).toContain(
      "URL=   \nDEFAULT=http://127.0.0.1:4123/api/mcp\n",
    );
  });

  test("leaves an operator's own LIBREDB_MCP_URL untouched", () => {
    const own = "https://studio.example.com/tools/libredb/api/mcp";
    expect(launch(["--port", "4123"], { LIBREDB_MCP_URL: own })).toContain(`URL=${own}\n`);
  });

  test("states its own address over one the caller set", () => {
    expect(launch(["--port", "4123"], { [MCP_DEFAULT_URL_VARIABLE]: "https://studio.example.com/api/mcp" })).toContain(
      "DEFAULT=http://127.0.0.1:4123/api/mcp\n",
    );
  });
});

/**
 * The NODE_OPTIONS the launcher hands the server (#3532), read back from a real launcher process, on the harness of
 * `launcher MCP URL` above: the stub payload prints what it was given.
 */
describe("launcher NODE_OPTIONS", () => {
  function launch(overrides: Record<string, string>): string {
    const node = Bun.which("node");
    expect(node).not.toBeNull();
    const ambient = Bun.spawnSync([node!, "-p", "process.versions.node"]).stdout.toString().trim();
    expect(assessNodeRuntime(ambient).message).toBeNull();

    const home = fs.mkdtempSync(path.join(tempDir, "node-options-"));
    const root = path.resolve(import.meta.dir, "../..");
    const version = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version;
    const payload = path.join(home, ".libredb-studio", version, "payload");
    fs.mkdirSync(payload, { recursive: true });
    fs.writeFileSync(path.join(payload, "server.js"), 'console.log("NODE_OPTIONS=" + process.env.NODE_OPTIONS);');
    const preload = path.join(home, "home-fixture.mjs");
    fs.writeFileSync(
      preload,
      'import os from "node:os"; import { syncBuiltinESMExports } from "node:module"; ' +
        `os.homedir = () => ${JSON.stringify(home)}; syncBuiltinESMExports();`,
    );
    const env = { ...process.env };
    for (const name of ["PORT", "LIBREDB_STUDIO_ARCHIVE", "LIBREDB_BIND", "HOSTNAME", "NODE_OPTIONS"]) delete env[name];
    Object.assign(env, overrides);
    const run = Bun.spawnSync([node!, "--import", pathToFileURL(preload).href, path.join(root, "bin/studio.js")], {
      env,
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(run.exitCode, `launcher stderr: ${run.stderr.toString()}`).toBe(0);
    return run.stdout.toString();
  }

  test("caps V8's young generation in the server when the operator set no NODE_OPTIONS", () => {
    expect(launch({})).toContain("NODE_OPTIONS=--max-semi-space-size=8\n");
  });

  test("keeps the operator's NODE_OPTIONS after the flag, so their own value wins", () => {
    expect(launch({ NODE_OPTIONS: "--max-semi-space-size=16 --no-warnings" })).toContain(
      "NODE_OPTIONS=--max-semi-space-size=8 --max-semi-space-size=16 --no-warnings\n",
    );
  });
});

/**
 * Relative path variables, read back from a real launcher process started from a directory of the
 * test's choosing, on the harness of `launcher bind address` above. This is the reported shape: the
 * server runs with its cwd in the payload cache, so SEED_CONFIG_PATH=./seed-connections.yaml used to
 * point into the cache and seed connections were silently skipped.
 */
describe("launcher path variables", () => {
  /** Runs bin/studio.js from a fresh directory with `overrides`; the stub payload prints what it was given. */
  function launchFrom(overrides: Record<string, string>): {
    exitCode: number | null;
    stdout: string;
    stderr: string;
    invokedFrom: string;
  } {
    const node = Bun.which("node");
    expect(node).not.toBeNull();
    const ambient = Bun.spawnSync([node!, "-p", "process.versions.node"]).stdout.toString().trim();
    expect(assessNodeRuntime(ambient).message).toBeNull();

    const home = fs.mkdtempSync(path.join(tempDir, "path-vars-"));
    const invokedFrom = fs.mkdtempSync(path.join(tempDir, "invoked-"));
    const root = path.resolve(import.meta.dir, "../..");
    const version = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version;
    const payload = path.join(home, ".libredb-studio", version, "payload");
    fs.mkdirSync(payload, { recursive: true });
    fs.writeFileSync(
      path.join(payload, "server.js"),
      'console.log("SEED=" + process.env.SEED_CONFIG_PATH); console.log("BASE=" + process.env.BASE_PATH); ' +
        `console.log("LAUNCH=" + process.env.${LAUNCH_DIRECTORY_VARIABLE});`,
    );
    const preload = path.join(home, "home-fixture.mjs");
    fs.writeFileSync(
      preload,
      'import os from "node:os"; import { syncBuiltinESMExports } from "node:module"; ' +
        `os.homedir = () => ${JSON.stringify(home)}; syncBuiltinESMExports();`,
    );
    const env = { ...process.env };
    for (const name of ["PORT", "LIBREDB_STUDIO_ARCHIVE", "LIBREDB_BIND", "HOSTNAME", LAUNCH_DIRECTORY_VARIABLE])
      delete env[name];
    Object.assign(env, overrides);
    const run = Bun.spawnSync([node!, "--import", pathToFileURL(preload).href, path.join(root, "bin/studio.js")], {
      cwd: invokedFrom,
      env,
      stdout: "pipe",
      stderr: "pipe",
    });
    return { exitCode: run.exitCode, stdout: run.stdout.toString(), stderr: run.stderr.toString(), invokedFrom };
  }

  test("resolves a relative path against the directory the launcher was run from", () => {
    const { exitCode, stdout, stderr, invokedFrom } = launchFrom({
      SEED_CONFIG_PATH: "./seed-connections.yaml",
      BASE_PATH: "/tools/libredb",
    });
    expect(exitCode, `launcher stderr: ${stderr}`).toBe(0);
    // realpath: on macOS the temp directory is a symlink, and process.cwd() reports its target.
    expect(stdout).toContain(`SEED=${path.join(fs.realpathSync(invokedFrom), "seed-connections.yaml")}\n`);
    expect(stdout).toContain("BASE=/tools/libredb\n");
  });

  test("the launcher states the directory it was run from, whatever the caller set", () => {
    const callers: Record<string, string>[] = [{}, { [LAUNCH_DIRECTORY_VARIABLE]: path.join(tempDir, "caller-set") }];
    for (const overrides of callers) {
      const { exitCode, stdout, stderr, invokedFrom } = launchFrom(overrides);
      expect(exitCode, `launcher stderr: ${stderr}`).toBe(0);
      // realpath: on macOS the temp directory is a symlink, and process.cwd() reports its target.
      expect(stdout).toContain(`LAUNCH=${fs.realpathSync(invokedFrom)}\n`);
    }
  });
});

/**
 * The bundled providers directory the launcher hands the server (docs/DISTRIBUTION.md, "Bundled providers
 * directory"), read back from a real launcher process on the harness of `launcher MCP URL` above: the
 * stub payload prints what it was given. The launcher always sets it, and refuses a value the caller set.
 */
describe("launcher bundled providers directory", () => {
  /**
   * With `relativeHome`, os.homedir() reports the fixture home by its bare name and the launcher runs from
   * the home's parent directory, as with a relative HOME on POSIX, where os.homedir() returns HOME as given.
   */
  function launch(
    overrides: Record<string, string> = {},
    { relativeHome = false } = {},
  ): { exitCode: number | null; stdout: string; stderr: string; payload: string } {
    const node = Bun.which("node");
    expect(node).not.toBeNull();
    const ambient = Bun.spawnSync([node!, "-p", "process.versions.node"]).stdout.toString().trim();
    expect(assessNodeRuntime(ambient).message).toBeNull();

    const home = fs.mkdtempSync(path.join(tempDir, "bundled-providers-"));
    const cwd = relativeHome ? path.dirname(home) : undefined;
    const root = path.resolve(import.meta.dir, "../..");
    const version = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version;
    const payload = path.join(home, ".libredb-studio", version, "payload");
    fs.mkdirSync(payload, { recursive: true });
    fs.writeFileSync(
      path.join(payload, "server.js"),
      'console.log("BUNDLED=" + process.env.LIBREDB_BUNDLED_PROVIDERS_DIR); console.log("INSTALLER=" + process.env.LIBREDB_PROVIDER_INSTALLER);',
    );
    const preload = path.join(home, "home-fixture.mjs");
    fs.writeFileSync(
      preload,
      'import os from "node:os"; import { syncBuiltinESMExports } from "node:module"; ' +
        `os.homedir = () => ${JSON.stringify(relativeHome ? path.basename(home) : home)}; syncBuiltinESMExports();`,
    );
    const env = { ...process.env };
    for (const name of [
      "PORT",
      "LIBREDB_STUDIO_ARCHIVE",
      "LIBREDB_BIND",
      "HOSTNAME",
      BUNDLED_PROVIDERS_VARIABLE,
      PROVIDER_INSTALLER_VARIABLE,
    ])
      delete env[name];
    Object.assign(env, overrides);
    const run = Bun.spawnSync([node!, "--import", pathToFileURL(preload).href, path.join(root, "bin/studio.js")], {
      cwd,
      env,
      stdout: "pipe",
      stderr: "pipe",
    });
    return { exitCode: run.exitCode, stdout: run.stdout.toString(), stderr: run.stderr.toString(), payload };
  }

  test("hands the server the payload's providers directory", () => {
    const { exitCode, stdout, stderr, payload } = launch();
    expect(exitCode, `launcher stderr: ${stderr}`).toBe(0);
    expect(stdout).toContain(`BUNDLED=${path.join(payload, "providers")}\n`);
  });

  test("hands the server the provider installer module its package ships", () => {
    const { exitCode, stdout, stderr } = launch();
    expect(exitCode, `launcher stderr: ${stderr}`).toBe(0);
    const root = fs.realpathSync(path.resolve(import.meta.dir, "../.."));
    expect(stdout).toContain(`INSTALLER=${path.join(root, "dist", "providers-install.mjs")}\n`);
  });

  test("refuses a LIBREDB_PROVIDER_INSTALLER the caller sets by one sentence, exit 1, before any payload step", () => {
    const { exitCode, stdout, stderr } = launch({
      [PROVIDER_INSTALLER_VARIABLE]: path.join(tempDir, "caller-installer.mjs"),
      LIBREDB_STUDIO_ARCHIVE: path.join(tempDir, "no-such-archive.tar.gz"),
    });
    expect(stderr).toBe(`${PROVIDER_INSTALLER_REFUSAL}\n`);
    expect(exitCode).toBe(1);
    expect(stdout).not.toContain("INSTALLER=");
  });

  test("hands an absolute providers directory when the home directory is relative", () => {
    const { exitCode, stdout, stderr, payload } = launch({}, { relativeHome: true });
    expect(exitCode, `launcher stderr: ${stderr}`).toBe(0);
    // realpath: on macOS the temp directory is a symlink, and process.cwd() reports its target.
    expect(stdout).toContain(`BUNDLED=${path.join(fs.realpathSync(payload), "providers")}\n`);
  });

  test("refuses a LIBREDB_BUNDLED_PROVIDERS_DIR the caller sets by one sentence, exit 1, before any payload step", () => {
    // The empty value is a POSIX case: Bun's spawn on Windows is not relied on to pass an empty value through.
    const values = [path.join(tempDir, "caller-providers"), ...(process.platform === "win32" ? [] : [""])];
    for (const value of values) {
      // A missing archive fails the first payload step with "Archive not found", so its absence shows the
      // refusal came first.
      const { exitCode, stdout, stderr } = launch({
        [BUNDLED_PROVIDERS_VARIABLE]: value,
        LIBREDB_STUDIO_ARCHIVE: path.join(tempDir, "no-such-archive.tar.gz"),
      });
      expect(stderr).toBe(`${BUNDLED_PROVIDERS_REFUSAL}\n`);
      expect(exitCode).toBe(1);
      expect(stdout).not.toContain("BUNDLED=");
    }
  });

  // Only Windows reads environment names without letter case.
  testIf(
    process.platform === "win32" ? null : "letter case in environment names: only Windows ignores it",
    "refuses it under a name in another letter case",
    () => {
      const { exitCode, stdout, stderr } = launch({ libredb_bundled_providers_dir: path.join(tempDir, "lower") });
      expect(stderr).toBe(`${BUNDLED_PROVIDERS_REFUSAL}\n`);
      expect(exitCode).toBe(1);
      expect(stdout).not.toContain("BUNDLED=");
    },
  );
});

/**
 * Where the launcher has the server keep its data: the generated credentials, the storage database, the built-in
 * samples and the state directories engines declare all live in the directory of STORAGE_SQLITE_PATH
 * (src/lib/data-dir.ts). Each launcher below is a planted package root holding copies of bin/ beside a package.json
 * of the version under test, so two versions can run against one home, and a preload replaces os.homedir() with the
 * fixture home, the same on all three platforms. The stub payload stands for the server's own rule and nothing else:
 * it resolves STORAGE_SQLITE_PATH, or the server's default when that is unset or empty, against its working directory,
 * prints the directory as DATA=, and keeps an auth-bootstrap.json there the way the server's first run does.
 */
describe("launcher data location", () => {
  const STUB_SERVER = [
    'const fs = require("node:fs");',
    'const path = require("node:path");',
    `const storage = path.resolve(process.env.STORAGE_SQLITE_PATH || ${JSON.stringify(DEFAULT_STORAGE_SQLITE_PATH)});`,
    'const bootstrap = path.join(path.dirname(storage), "auth-bootstrap.json");',
    'console.log("DATA=" + path.dirname(storage));',
    'console.log("STORAGE_SQLITE_PATH=" + process.env.STORAGE_SQLITE_PATH);',
    'console.log("STORAGE_PROVIDER=" + process.env.STORAGE_PROVIDER);',
    'console.log("LIBREDB_ADMIN_FILE_ACCESS=" + process.env.LIBREDB_ADMIN_FILE_ACCESS);',
    'console.log("WORKFLOW_LOCAL_DATA_DIR=" + process.env.WORKFLOW_LOCAL_DATA_DIR);',
    'if (fs.existsSync(bootstrap)) console.log("KEPT=" + fs.readFileSync(bootstrap, "utf8"));',
    "else {",
    "  fs.mkdirSync(path.dirname(bootstrap), { recursive: true });",
    '  fs.writeFileSync(bootstrap, "written-by-" + path.basename(path.dirname(process.cwd())));',
    '  console.log("FIRST_RUN");',
    "}",
    "",
  ].join("\n");

  /** A fixture home, and the directory the launcher is run from (its parent with `relativeHome`). */
  function fixtureHome(): { home: string; invokedFrom: string } {
    const root = fs.mkdtempSync(path.join(tempDir, "data-location-"));
    const home = path.join(root, "home");
    const invokedFrom = path.join(root, "invoked");
    fs.mkdirSync(home);
    fs.mkdirSync(invokedFrom);
    return { home, invokedFrom };
  }

  /** A package root holding copies of the launcher under `version`, and that version's cached stub payload. */
  function plant(home: string, version: string): string {
    const root = path.resolve(import.meta.dir, "../..");
    const planted = fs.mkdtempSync(path.join(tempDir, `launcher-${version}-`));
    for (const file of ["bin/studio.js", "bin/lib/launcher-utils.mjs", "bin/package.json"]) {
      fs.mkdirSync(path.dirname(path.join(planted, file)), { recursive: true });
      fs.copyFileSync(path.join(root, file), path.join(planted, file));
    }
    fs.writeFileSync(path.join(planted, "package.json"), JSON.stringify({ name: "@libredb/studio", version }));
    const payload = path.join(home, ".libredb-studio", version, "payload");
    fs.mkdirSync(payload, { recursive: true });
    fs.writeFileSync(path.join(payload, "server.js"), STUB_SERVER);
    return planted;
  }

  /**
   * Runs the planted launcher with `args`. The environment is the ambient one without the variables that would
   * decide the outcome, so a contributor's own export decides nothing, plus `overrides`. With `relativeHome`,
   * os.homedir() reports the home by its bare name and the launcher runs from the home's parent, as with a relative
   * HOME on POSIX, where os.homedir() returns HOME as given.
   */
  function launch(
    planted: string,
    home: string,
    {
      overrides = {},
      relativeHome = false,
      invokedFrom,
      args = [],
    }: { overrides?: Record<string, string>; relativeHome?: boolean; invokedFrom?: string; args?: string[] } = {},
  ): string[] {
    const node = Bun.which("node");
    expect(node).not.toBeNull();
    const ambient = Bun.spawnSync([node!, "-p", "process.versions.node"]).stdout.toString().trim();
    expect(assessNodeRuntime(ambient).message).toBeNull();
    const preload = path.join(planted, "home-fixture.mjs");
    fs.writeFileSync(
      preload,
      'import os from "node:os"; import { syncBuiltinESMExports } from "node:module"; ' +
        `os.homedir = () => ${JSON.stringify(relativeHome ? path.basename(home) : home)}; syncBuiltinESMExports();`,
    );
    const env = { ...process.env };
    for (const name of [
      "PORT",
      "LIBREDB_STUDIO_ARCHIVE",
      "LIBREDB_BIND",
      "HOSTNAME",
      "STORAGE_SQLITE_PATH",
      "STORAGE_PROVIDER",
      "LIBREDB_ADMIN_FILE_ACCESS",
      "WORKFLOW_LOCAL_DATA_DIR",
    ])
      delete env[name];
    Object.assign(env, overrides);
    const run = Bun.spawnSync(
      [node!, "--import", pathToFileURL(preload).href, path.join(planted, "bin", "studio.js"), ...args],
      {
        cwd: relativeHome ? path.dirname(home) : invokedFrom,
        env,
        stdout: "pipe",
        stderr: "pipe",
        timeout: 30_000,
      },
    );
    assertOwnExit(run, "the launcher");
    expect(run.exitCode, `launcher stderr: ${run.stderr.toString()}`).toBe(0);
    return run.stdout.toString().split(/\r?\n/).filter(Boolean);
  }

  test("the launcher of a later version starts the server on the data the earlier version's launcher left", () => {
    const { home } = fixtureHome();
    const first = launch(plant(home, "2.0.0"), home);
    const second = launch(plant(home, "2.0.1"), home);

    // What a user sees first: the second version keeps the credentials the first one wrote.
    expect(second).toContain("KEPT=written-by-2.0.0");
    expect(second).not.toContain("FIRST_RUN");
    expect(first).toContain("FIRST_RUN");
    const data = path.join(home, ".libredb-studio", "data");
    expect(first).toContain(`DATA=${data}`);
    expect(second).toContain(`DATA=${data}`);
    expect(second).toContain(`STORAGE_SQLITE_PATH=${path.join(data, "libredb-storage.db")}`);
  }, 60_000);

  test("an operator's STORAGE_SQLITE_PATH is kept: absolute as given, relative against the launch directory", () => {
    const { home, invokedFrom } = fixtureHome();
    const planted = plant(home, "2.0.0");
    const own = path.join(tempDir, "own-storage", "store.db");
    expect(launch(planted, home, { overrides: { STORAGE_SQLITE_PATH: own } })).toContain(`DATA=${path.dirname(own)}`);
    // realpath: on macOS the temp directory is a symlink, and process.cwd() reports its target.
    expect(launch(planted, home, { overrides: { STORAGE_SQLITE_PATH: "./mine/store.db" }, invokedFrom })).toContain(
      `DATA=${path.join(fs.realpathSync(invokedFrom), "mine")}`,
    );
  }, 60_000);

  // The empty value is a POSIX case: Bun's spawn on Windows is not relied on to pass an empty value through.
  testIf(
    process.platform === "win32" ? "an empty environment value: Bun's spawn on Windows does not pass it" : null,
    "an empty STORAGE_SQLITE_PATH counts as unset",
    () => {
      const { home } = fixtureHome();
      expect(launch(plant(home, "2.0.0"), home, { overrides: { STORAGE_SQLITE_PATH: "" } })).toContain(
        `DATA=${path.join(home, ".libredb-studio", "data")}`,
      );
    },
    60_000,
  );

  test("the server keeps its data in SQLite unless the operator chose a storage, and every storage gets the same data directory", () => {
    const { home } = fixtureHome();
    const planted = plant(home, "2.0.0");
    const data = path.join(home, ".libredb-studio", "data");
    for (const provider of [undefined, "local", "sqlite", "postgres"]) {
      const out = launch(planted, home, { overrides: provider === undefined ? {} : { STORAGE_PROVIDER: provider } });
      expect([
        provider,
        out.includes(`DATA=${data}`),
        out.includes(`STORAGE_PROVIDER=${provider ?? "sqlite"}`),
      ]).toEqual([provider, true, true]);
    }
  }, 60_000);

  test("an administrator reaches every file of the person's machine unless the operator chose otherwise", () => {
    const { home } = fixtureHome();
    const planted = plant(home, "2.0.0");
    expect(launch(planted, home)).toContain("LIBREDB_ADMIN_FILE_ACCESS=full");
    expect(launch(planted, home, { overrides: { LIBREDB_ADMIN_FILE_ACCESS: "database" } })).toContain(
      "LIBREDB_ADMIN_FILE_ACCESS=database",
    );
    expect(adminFileAccessEnv("")).toEqual({ LIBREDB_ADMIN_FILE_ACCESS: "full" });
    expect(adminFileAccessEnv("anything")).toEqual({});
  }, 60_000);

  test("an empty STORAGE_PROVIDER counts as unset", () => {
    expect(storageProviderEnv(undefined)).toEqual({ STORAGE_PROVIDER: "sqlite" });
    expect(storageProviderEnv("")).toEqual({ STORAGE_PROVIDER: "sqlite" });
    expect(storageProviderEnv("local")).toEqual({});
  });

  test("hands an absolute storage path when the home directory is relative", () => {
    const { home } = fixtureHome();
    const out = launch(plant(home, "2.0.0"), home, { relativeHome: true });
    // realpath: on macOS the temp directory is a symlink, and process.cwd() reports its target.
    const data = path.join(fs.realpathSync(home), ".libredb-studio", "data");
    expect(out).toContain(`STORAGE_SQLITE_PATH=${path.join(data, "libredb-storage.db")}`);
    expect(out).toContain(`DATA=${data}`);
  }, 60_000);

  test("hands an absolute agent ledger directory when the home directory is relative", () => {
    const { home } = fixtureHome();
    const out = launch(plant(home, "2.0.0"), home, { relativeHome: true });
    // realpath: on macOS the temp directory is a symlink, and process.cwd() reports its target.
    expect(out).toContain(
      `WORKFLOW_LOCAL_DATA_DIR=${path.join(fs.realpathSync(home), ".libredb-studio", "workflow-data")}`,
    );
  }, 60_000);

  // Only Windows reads environment names without letter case.
  testIf(
    process.platform === "win32" ? null : "letter case in environment names: only Windows ignores it",
    "keeps a storage path set under a name in another letter case and adds no default",
    () => {
      const { home } = fixtureHome();
      const own = path.join(tempDir, "lower-case-storage", "store.db");
      const out = launch(plant(home, "2.0.0"), home, { overrides: { storage_sqlite_path: own } });
      expect(out).toContain(`DATA=${path.dirname(own)}`);
      expect(out).not.toContain(`DATA=${path.join(home, ".libredb-studio", "data")}`);
    },
    60_000,
  );

  testIf(
    process.platform === "win32" ? null : "letter case in environment names: only Windows ignores it",
    "keeps a storage chosen under a name in another letter case",
    () => {
      const { home } = fixtureHome();
      const out = launch(plant(home, "2.0.0"), home, { overrides: { storage_provider: "local" } });
      expect(out).toContain("STORAGE_PROVIDER=local");
    },
    60_000,
  );

  test("the launcher's help says where the data are kept and names the variable that moves them", () => {
    const { home } = fixtureHome();
    const text = launch(plant(home, "2.0.0"), home, { args: ["--help"] }).join("\n");
    expect(text).toContain("~/.libredb-studio/data");
    expect(text).toContain("STORAGE_SQLITE_PATH");
    expect(text.replace(/\s+/g, " ")).toMatch(/~\/\.libredb-studio\/data unless STORAGE_SQLITE_PATH/);
  }, 60_000);
});

/**
 * The exit owner the launcher hands the server (docs/DISTRIBUTION.md, "Stopping the server"), read back from a
 * real launcher process: the stub payload prints the variable it was given and the runtime it runs on. The
 * launcher spawns process.execPath, so the server runs on the launcher's own runtime.
 */
describe("launcher NEXT_MANUAL_SIG_HANDLE", () => {
  const root = path.resolve(import.meta.dir, "../..");
  const version = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version;

  function fixtureHome(): string {
    const home = fs.mkdtempSync(path.join(tempDir, "manual-signal-"));
    const payload = path.join(home, ".libredb-studio", version, "payload");
    fs.mkdirSync(payload, { recursive: true });
    fs.writeFileSync(
      path.join(payload, "server.js"),
      'console.log("MANUAL=" + (process.env.NEXT_MANUAL_SIG_HANDLE ?? "<unset>")); ' +
        'console.log("RUNTIME=" + (typeof process.versions.bun === "string" ? "bun" : "node")); ' +
        'console.log("TUNABLES=" + (process.env.GLIBC_TUNABLES ?? "<unset>"));',
    );
    return home;
  }

  function baseEnv(home: string, overrides: Record<string, string>): Record<string, string | undefined> {
    const env: Record<string, string | undefined> = { ...process.env };
    for (const name of Object.keys(env)) {
      if (["NEXT_MANUAL_SIG_HANDLE", "GLIBC_TUNABLES"].includes(name.toUpperCase())) delete env[name];
    }
    for (const name of ["PORT", "LIBREDB_STUDIO_ARCHIVE", "LIBREDB_BIND", "HOSTNAME"]) delete env[name];
    Object.assign(env, { HOME: home, USERPROFILE: home }, overrides);
    return env;
  }

  function finish(run: ReturnType<typeof Bun.spawnSync>): string {
    expect(run.exitCode, `launcher stderr: ${run.stderr?.toString()}`).toBe(0);
    return run.stdout!.toString();
  }

  /** The launcher on Node.js, with os.homedir() pointed at the fixture home by an --import preload. */
  function onNode(overrides: Record<string, string> = {}): string {
    const node = Bun.which("node");
    expect(node).not.toBeNull();
    const ambient = Bun.spawnSync([node!, "-p", "process.versions.node"]).stdout.toString().trim();
    expect(assessNodeRuntime(ambient).message).toBeNull();
    const home = fixtureHome();
    const preload = path.join(home, "home-fixture.mjs");
    fs.writeFileSync(
      preload,
      'import os from "node:os"; import { syncBuiltinESMExports } from "node:module"; ' +
        `os.homedir = () => ${JSON.stringify(home)}; syncBuiltinESMExports();`,
    );
    const run = Bun.spawnSync([node!, "--import", pathToFileURL(preload).href, path.join(root, "bin/studio.js")], {
      env: baseEnv(home, overrides),
      stdout: "pipe",
      stderr: "pipe",
    });
    return finish(run);
  }

  /**
   * The launcher on Bun. No preload: the home comes from HOME and USERPROFILE, and this Bun is first asked
   * where it puts os.homedir() with that same environment, so a run never reaches the real home's cache or
   * the network to fill it. Both run in the fixture home, which holds no .env file: Bun loads the working
   * directory's .env files into a file it runs, and the checkout's own would add the keys baseEnv leaves out.
   */
  function onBun(overrides: Record<string, string> = {}): string {
    const home = fixtureHome();
    const env = baseEnv(home, overrides);
    const probe = Bun.spawnSync([process.execPath, "-e", "console.log(require('node:os').homedir())"], {
      cwd: home,
      env,
      stdout: "pipe",
      stderr: "pipe",
    });
    const reported = probe.stdout.toString().trim();
    if (reported !== home) {
      throw new Error(`Bun reports the home ${JSON.stringify(reported)} with HOME and USERPROFILE set to ${home}`);
    }
    const run = Bun.spawnSync([process.execPath, path.join(root, "bin/studio.js")], {
      cwd: home,
      env,
      stdout: "pipe",
      stderr: "pipe",
    });
    return finish(run);
  }

  test("on Node.js hands the server NEXT_MANUAL_SIG_HANDLE=true when the operator set none", () => {
    const output = onNode();
    expect(output).toContain("RUNTIME=node\n");
    expect(output).toContain("MANUAL=true\n");
  });

  // The launcher reads process.platform, so the expected value follows the platform the test runs on.
  test("hands the server glibc's fixed mmap threshold on Linux and nothing elsewhere, beside NEXT_MANUAL_SIG_HANDLE", () => {
    const output = onNode();
    expect(output).toContain("MANUAL=true\n");
    expect(output).toContain(
      process.platform === "linux" ? "TUNABLES=glibc.malloc.mmap_threshold=131072\n" : "TUNABLES=<unset>\n",
    );
  });

  test("keeps an operator's GLIBC_TUNABLES as given", () => {
    expect(onNode({ GLIBC_TUNABLES: "glibc.malloc.arena_max=2" })).toContain("TUNABLES=glibc.malloc.arena_max=2\n");
  });

  test("on Node.js keeps an operator's empty NEXT_MANUAL_SIG_HANDLE, which leaves the exit to Next.js's handler", () => {
    expect(onNode({ NEXT_MANUAL_SIG_HANDLE: "" })).toContain("MANUAL=\n");
  });

  test("on Node.js passes an operator's other value on, for the server to refuse by name", () => {
    expect(onNode({ NEXT_MANUAL_SIG_HANDLE: "1" })).toContain("MANUAL=1\n");
  });

  test("on Bun starts the server on Bun without NEXT_MANUAL_SIG_HANDLE", () => {
    const output = onBun();
    expect(output).toContain("RUNTIME=bun\n");
    expect(output).toContain("MANUAL=<unset>\n");
  });

  test("on Bun passes an operator's NEXT_MANUAL_SIG_HANDLE=true on, for the server to accept or refuse by its Bun version", () => {
    const output = onBun({ NEXT_MANUAL_SIG_HANDLE: "true" });
    expect(output).toContain("RUNTIME=bun\n");
    expect(output).toContain("MANUAL=true\n");
  });

  // Only Windows reads environment names without letter case: a plain-object read of NEXT_MANUAL_SIG_HANDLE
  // would miss this value, and the launcher's true would be added beside it.
  testIf(
    process.platform === "win32" ? null : "letter case in environment names: only Windows ignores it",
    "keeps an operator's next_manual_sig_handle in another letter case",
    () => {
      expect(onNode({ next_manual_sig_handle: "" })).toContain("MANUAL=\n");
    },
  );
});

/**
 * The launcher's SIGINT and SIGTERM forwarding (docs/DISTRIBUTION.md, "Stopping the server"), read from a real
 * launcher process with two preloads: one points os.homedir() at a fixture home whose cached payload holds a stub
 * server.js, and the spawn probe records what held when the launcher spawned it, so no case depends on how the
 * launcher and the stub are scheduled.
 */
describe("launcher signal forwarding", () => {
  const NO_POSIX_SIGNALS =
    process.platform === "win32"
      ? "POSIX signals: Windows has no SIGINT or SIGTERM to forward, and kill() there ends a process at once"
      : null;
  const root = path.resolve(import.meta.dir, "../..");
  const version = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version;

  /** The launcher on Node.js against a payload whose server.js is `server`, with the spawn probe preloaded. */
  function launcherWith(server: string, options: SpawnProbeOptions = {}) {
    const node = Bun.which("node");
    expect(node).not.toBeNull();
    const ambient = Bun.spawnSync([node!, "-p", "process.versions.node"]).stdout.toString().trim();
    expect(assessNodeRuntime(ambient).message).toBeNull();
    const home = fs.mkdtempSync(path.join(tempDir, "signals-"));
    const payload = path.join(home, ".libredb-studio", version, "payload");
    fs.mkdirSync(payload, { recursive: true });
    fs.writeFileSync(path.join(payload, "server.js"), server);
    const preload = path.join(home, "home-fixture.mjs");
    fs.writeFileSync(
      preload,
      'import os from "node:os"; import { syncBuiltinESMExports } from "node:module"; ' +
        `os.homedir = () => ${JSON.stringify(home)}; syncBuiltinESMExports();`,
    );
    const probe = spawnProbe(home, options);
    const env = { ...process.env };
    for (const name of ["PORT", "LIBREDB_STUDIO_ARCHIVE", "LIBREDB_BIND", "HOSTNAME"]) delete env[name];
    const command = [
      node!,
      "--import",
      pathToFileURL(preload).href,
      "--import",
      probe.importUrl,
      path.join(root, "bin/studio.js"),
    ];
    return { probe, command, env };
  }

  test("installs its SIGINT and SIGTERM forwarding before it spawns the server", () => {
    const { probe, command, env } = launcherWith('console.log("served");');
    const run = Bun.spawnSync(command, { env, stdout: "pipe", stderr: "pipe" });
    expect(run.exitCode, `launcher stderr: ${run.stderr.toString()}`).toBe(0);
    expect(probe.listenersAtSpawn()).toEqual({ SIGINT: 1, SIGTERM: 1 });
  });

  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    testIf(
      NO_POSIX_SIGNALS,
      `forwards a ${signal} that reaches it as it spawns the server to the server once it exists, and exits 1`,
      () => {
        // The probe sends the signal before the real spawn runs; the stub has no handler, so the forwarded signal
        // ends it, and only a forwarded one does: it would otherwise exit 99 after five seconds.
        const { probe, command, env } = launcherWith("setTimeout(() => process.exit(99), 5000);", { signal });
        const run = Bun.spawnSync(command, { env, stdout: "pipe", stderr: "pipe" });
        expect(probe.childEnd()).toEqual([null, signal]);
        expect([run.exitCode, run.signalCode ?? null]).toEqual([1, null]);
      },
    );
  }

  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    testIf(
      NO_POSIX_SIGNALS,
      `ends with a ${signal} that reaches it while it checks its cached payload, and starts no server`,
      () => {
        // The probe sends the signal at the launcher's first look for the payload's server.js, main's cache check,
        // before the spawn step; the forwarding is not installed yet, so the signal ends the launcher.
        const { probe, command, env } = launcherWith('console.log("served");', { signal, before: "server.js" });
        const run = Bun.spawnSync(command, { env, stdout: "pipe", stderr: "pipe" });
        expect(probe.listenersAtSpawn()).toBeNull();
        expect([run.exitCode, run.signalCode ?? null]).toEqual([null, signal]);
      },
    );
  }

  for (const [signal, code] of [
    ["SIGTERM", 143],
    ["SIGINT", 130],
  ] as const) {
    testIf(
      NO_POSIX_SIGNALS,
      `forwards ${signal} to the server and exits with the code it then exits with`,
      async () => {
        // `ready` only says the stub has its handlers; the launcher has its own by then because it installs them
        // before the spawn, which the probe asserts.
        const { probe, command, env } = launcherWith(
          'process.on("SIGINT", () => process.exit(130)); process.on("SIGTERM", () => process.exit(143)); ' +
            'setTimeout(() => process.exit(99), 5000); console.log("ready");',
        );
        const proc = Bun.spawn(command, { env, stdout: "pipe", stderr: "pipe" });
        await untilPrinted(proc.stdout, "ready");
        expect(probe.listenersAtSpawn()).toEqual({ SIGINT: 1, SIGTERM: 1 });
        proc.kill(signal);
        await proc.exited;
        expect([proc.exitCode, proc.signalCode ?? null]).toEqual([code, null]);
      },
    );
  }
});

/**
 * The `providers lock` and `providers install` subcommands (docs/DISTRIBUTION.md, "Locking a providers directory";
 * docs/PROVIDER_HOST.md, "Installing a package"): the launcher hands each to its module in the package's dist before
 * any download, cache or payload step, the installer with the package's own dist/providers as the bundled directory.
 *
 * Each case runs the real launcher with the node on PATH from a planted package root: copies of bin/studio.js,
 * bin/lib/launcher-utils.mjs and bin/package.json, a package.json with the repository's version, and a stub
 * dist/providers-lock.mjs and dist/providers-install.mjs whose `main` prints its arguments as one JSON line (the
 * installer's with the bundled directory it was given) and answers 1 when they hold a marker, 0 otherwise. HOME and
 * USERPROFILE (which Windows reads) point at an empty directory, which must still be empty after the run; PORT,
 * LIBREDB_STUDIO_ARCHIVE and LIBREDB_BUNDLED_PROVIDERS_DIR are removed, since the launcher reads them. Lines are split
 * on CRLF or LF.
 */
describe("launcher providers lock and providers install", () => {
  const STUB_USAGE = "Usage: stub lock usage";
  const MARKER = "--stub-fails";

  function plantedLauncher() {
    const root = path.resolve(import.meta.dir, "../..");
    const planted = fs.mkdtempSync(path.join(tempDir, "providers-lock-"));
    for (const file of ["bin/studio.js", "bin/lib/launcher-utils.mjs", "bin/package.json"]) {
      fs.mkdirSync(path.dirname(path.join(planted, file)), { recursive: true });
      fs.copyFileSync(path.join(root, file), path.join(planted, file));
    }
    const version = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version;
    fs.writeFileSync(path.join(planted, "package.json"), JSON.stringify({ name: "@libredb/studio", version }));
    fs.mkdirSync(path.join(planted, "dist"));
    fs.writeFileSync(
      path.join(planted, "dist", "providers-lock.mjs"),
      [
        `export const USAGE = ${JSON.stringify(STUB_USAGE)};`,
        "export function main(argv) {",
        "  console.log(JSON.stringify(argv));",
        `  return argv.includes(${JSON.stringify(MARKER)}) ? 1 : 0;`,
        "}",
        "",
      ].join("\n"),
    );
    fs.writeFileSync(
      path.join(planted, "dist", "providers-install.mjs"),
      [
        `export const USAGE = ${JSON.stringify(STUB_USAGE)};`,
        "export async function main(argv) {",
        "  console.log(JSON.stringify({ argv, bundled: process.env.LIBREDB_BUNDLED_PROVIDERS_DIR }));",
        `  return argv.includes(${JSON.stringify(MARKER)}) ? 1 : 0;`,
        "}",
        "export async function catalog(argv) {",
        "  console.log(JSON.stringify({ catalog: argv, bundled: process.env.LIBREDB_BUNDLED_PROVIDERS_DIR }));",
        `  return argv.includes(${JSON.stringify(MARKER)}) ? 1 : 0;`,
        "}",
        "",
      ].join("\n"),
    );
    const home = path.join(planted, "home");
    fs.mkdirSync(home);
    const env: Record<string, string | undefined> = { ...process.env, HOME: home, USERPROFILE: home };
    delete env.PORT;
    delete env.LIBREDB_STUDIO_ARCHIVE;
    delete env.LIBREDB_BUNDLED_PROVIDERS_DIR;
    const node = Bun.which("node");
    expect(node).not.toBeNull();
    const runWith = (nodeArgs: string[], ...args: string[]) => {
      const result = Bun.spawnSync([node!, ...nodeArgs, path.join(planted, "bin", "studio.js"), ...args], {
        env,
        stdout: "pipe",
        stderr: "pipe",
        timeout: 30_000,
      });
      assertOwnExit(result, "the launcher");
      return {
        code: result.exitCode,
        out: result.stdout.toString().split(/\r?\n/).filter(Boolean),
        err: result.stderr.toString().split(/\r?\n/).filter(Boolean),
      };
    };
    const run = (...args: string[]) => runWith([], ...args);
    return { planted, home, run, runWith, env };
  }

  test("the launcher dispatches providers install before any download, naming the package's own bundled providers directory", () => {
    const { planted, home, run } = plantedLauncher();
    const args = ["--set", path.join(planted, "set.json"), "--out", path.join(planted, "out")];
    const bundled = path.join(fs.realpathSync(planted), "dist", "providers");
    const installed = run("providers", "install", ...args);
    expect(installed).toEqual({ code: 0, out: [JSON.stringify({ argv: args, bundled })], err: [] });
    const refused = run("providers", "install", ...args, MARKER);
    expect(refused).toEqual({ code: 1, out: [JSON.stringify({ argv: [...args, MARKER], bundled })], err: [] });
    expect(fs.readdirSync(home)).toEqual([]);
  }, 60_000);

  test("the launcher dispatches providers catalog before any download, naming the package's own bundled providers directory", () => {
    const { planted, home, run } = plantedLauncher();
    const args = ["--report", path.join(planted, "catalog.json")];
    const bundled = path.join(fs.realpathSync(planted), "dist", "providers");
    expect(run("providers", "catalog", ...args)).toEqual({
      code: 0,
      out: [JSON.stringify({ catalog: args, bundled })],
      err: [],
    });
    expect(run("providers", "catalog", ...args, MARKER).code).toBe(1);
    expect(fs.readdirSync(home)).toEqual([]);
  }, 60_000);

  test("the launcher refuses providers catalog when the caller set the bundled providers directory, before the module loads", () => {
    const { planted, env } = plantedLauncher();
    const node = Bun.which("node") as string;
    const result = Bun.spawnSync(
      [node, path.join(planted, "bin", "studio.js"), "providers", "catalog", "--report", "/r.json"],
      { env: { ...env, LIBREDB_BUNDLED_PROVIDERS_DIR: "/elsewhere" }, stdout: "pipe", stderr: "pipe", timeout: 30_000 },
    );
    assertOwnExit(result, "the launcher");
    expect(result.exitCode).toBe(1);
    expect(result.stdout.toString()).toBe("");
    expect(result.stderr.toString().split(/\r?\n/).filter(Boolean)).toEqual([BUNDLED_PROVIDERS_REFUSAL]);
  }, 60_000);

  test("the launcher refuses providers install when the caller set the bundled providers directory, before the module loads", () => {
    const { planted, env } = plantedLauncher();
    const node = Bun.which("node") as string;
    const result = Bun.spawnSync(
      [node, path.join(planted, "bin", "studio.js"), "providers", "install", "--set", "/s.json", "--out", "/o"],
      { env: { ...env, LIBREDB_BUNDLED_PROVIDERS_DIR: "/elsewhere" }, stdout: "pipe", stderr: "pipe", timeout: 30_000 },
    );
    assertOwnExit(result, "the launcher");
    expect(result.exitCode).toBe(1);
    expect(result.stdout.toString()).toBe("");
    expect(result.stderr.toString().split(/\r?\n/).filter(Boolean)).toEqual([BUNDLED_PROVIDERS_REFUSAL]);
  }, 60_000);

  test("the launcher dispatches providers lock before any download", () => {
    const { planted, home, run } = plantedLauncher();
    const directory = path.join(planted, "providers");

    const locked = run("providers", "lock", "--dir", directory);
    expect(locked).toEqual({ code: 0, out: [JSON.stringify(["--dir", directory])], err: [] });
    const refused = run("providers", "lock", "--dir", directory, MARKER);
    expect(refused).toEqual({ code: 1, out: [JSON.stringify(["--dir", directory, MARKER])], err: [] });

    expect(fs.readdirSync(home)).toEqual([]);
    for (const line of [...locked.out, ...refused.out]) {
      expect(line).not.toMatch(/Downloading|Using cached|Using local archive|Starting LibreDB Studio/);
    }
  }, 60_000);

  test("the launcher answers any other providers command with the lock command's usage, exit 2, and runs nothing", () => {
    const { home, run } = plantedLauncher();
    for (const args of [["providers"], ["providers", "key"], ["providers", "LOCK"], ["providers", "--help"]]) {
      expect([args, run(...args)]).toEqual([args, { code: 2, out: [], err: [STUB_USAGE] }]);
    }
    expect(fs.readdirSync(home)).toEqual([]);
  }, 60_000);

  /*
    The preload sets process.versions.node to a version below the floor before bin/studio.js runs: on Node.js the
    property is configurable (not writable), so Object.defineProperty replaces it on every platform. The planted module
    prints a line when it is imported, so an empty stdout shows it never loaded.
  */
  test("the launcher refuses providers lock on a Node.js below its floor by name, before the module loads", () => {
    const { planted, home, runWith } = plantedLauncher();
    const lockModule = path.join(planted, "dist", "providers-lock.mjs");
    fs.writeFileSync(lockModule, `console.log("module imported");\n${fs.readFileSync(lockModule, "utf8")}`);
    const preload = path.join(planted, "old-node.mjs");
    fs.writeFileSync(preload, 'Object.defineProperty(process.versions, "node", { value: "22.12.0" });\n');

    const refused = runWith(["--import", pathToFileURL(preload).href], "providers", "lock", "--dir", planted);
    expect(refused).toEqual({
      code: 1,
      out: [],
      err: (assessNodeRuntime("22.12.0").message ?? "").split("\n"),
    });
    expect(refused.err[0]).toBe("LibreDB Studio requires Node.js 24.0 or newer; this is Node 22.12.0.");
    expect(fs.readdirSync(home)).toEqual([]);
  }, 60_000);

  test("the launcher's help lists providers lock beside its unchanged options", () => {
    const { run } = plantedLauncher();
    const help = run("--help");
    expect(help.code).toBe(0);
    const text = help.out.join("\n");
    expect(text).toContain("Usage: npx @libredb/studio [options]");
    expect(text).toContain("       npx @libredb/studio providers lock --dir <absolute directory>");
    expect(text).toContain(
      "       npx @libredb/studio providers install --set <absolute file> --out <absolute directory>",
    );
    expect(text).toContain("       npx @libredb/studio providers catalog --report <absolute file>");
    for (const option of [
      "--port <n>",
      "--host <addr>",
      "--archive <path>",
      "--archive-sha256 <hex>",
      "--verify-cache",
      "--help, -h",
      "providers lock --dir <absolute directory>",
      "providers install --set <absolute file> --out <absolute directory>",
      "providers catalog --report <absolute file>",
    ]) {
      expect([option, help.out.some((line) => line.trimStart().startsWith(option))]).toEqual([option, true]);
    }
  }, 60_000);
});
