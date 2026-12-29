/**
 * Unit test for the Version field of the desktop GUI .deb (issue #3345).
 *
 * The Tauri bundler writes the configured version into the control file as given, and that version
 * is package.json's semver, so a release candidate's GUI package says `Version: 2.0.0-rc.1`. dpkg
 * sorts that ABOVE 2.0.0 (`dpkg --compare-versions 2.0.0-rc.1 gt 2.0.0` is true), which makes the
 * release a downgrade for everyone who installed the candidate. `scripts/lib/set-deb-version.sh`
 * rewrites the one control line to the Debian form `scripts/release-track.mjs` answers
 * (`2.0.0~rc.1`, which sorts below 2.0.0) and leaves everything else in the package as it was.
 *
 * The script runs against a one-file fixture package built here with dpkg-deb, the tool the script
 * itself drives. dpkg-deb exists on the Linux runners the desktop job builds on; macOS and Windows
 * have none, and the cases report themselves as not run there instead of passing quietly. The
 * build script's use of it is asserted as text, as tests/unit/desktop-appimage-host-libs.test.ts
 * does, because a real Tauri build is out of reach in a unit test.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { describeIf, missingPosixShell, missingUnixTool, posixShell, resolveUnixTool } from "../helpers/posix-tools";

const SCRIPT = join(import.meta.dir, "../../scripts/lib/set-deb-version.sh");
const BUILD_SCRIPT = readFileSync(join(import.meta.dir, "../../scripts/build-desktop-appimage.sh"), "utf8");

const SHELL = posixShell("bash");
const DPKG_DEB = resolveUnixTool("dpkg-deb");
const CANNOT_REPACK = missingPosixShell("bash") ?? missingUnixTool("dpkg-deb");

describeIf(CANNOT_REPACK, "scripts/lib/set-deb-version.sh", () => {
  const fixtureRoots: string[] = [];

  afterEach(() => {
    for (const root of fixtureRoots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  /** dpkg-deb's output, with its stderr on the assertion so a failure names its cause. */
  function dpkgDeb(...args: string[]): string {
    const run = Bun.spawnSync([DPKG_DEB!, ...args], { stdout: "pipe", stderr: "pipe" });
    expect(run.exitCode, `dpkg-deb ${args.join(" ")} stderr: ${run.stderr.toString()}`).toBe(0);
    return run.stdout.toString();
  }

  /** A package with one file under usr/, built the way the script rebuilds one. */
  function makeFixtureDeb(version: string): string {
    const root = mkdtempSync(join(tmpdir(), "set-deb-version-"));
    fixtureRoots.push(root);
    const tree = join(root, "tree");
    mkdirSync(join(tree, "DEBIAN"), { recursive: true });
    mkdirSync(join(tree, "usr/share/libredb-studio-desktop"), { recursive: true });
    writeFileSync(join(tree, "usr/share/libredb-studio-desktop/hello.txt"), "hello\n");
    writeFileSync(
      join(tree, "DEBIAN/control"),
      [
        "Package: libredb-studio-desktop",
        `Version: ${version}`,
        "Architecture: amd64",
        "Maintainer: Fixture <fixture@example.invalid>",
        "Description: fixture package",
        "",
      ].join("\n"),
    );
    const deb = join(root, "fixture.deb");
    dpkgDeb("--root-owner-group", "-Zgzip", "-b", tree, deb);
    return deb;
  }

  function runScript(...args: string[]) {
    return Bun.spawnSync([SHELL!, SCRIPT, ...args], { stdout: "pipe", stderr: "pipe" });
  }

  test("a candidate's control Version becomes the Debian form, and the contents stay as they were", () => {
    const deb = makeFixtureDeb("2.0.0-rc.1");
    const listingBefore = dpkgDeb("-c", deb);

    const run = runScript(deb, "2.0.0~rc.1");
    expect(run.exitCode, `set-deb-version.sh stderr: ${run.stderr.toString()}`).toBe(0);

    expect(dpkgDeb("-f", deb, "Version").trim()).toBe("2.0.0~rc.1");
    // Modes, owners, sizes, dates and paths: the rewrite touches the control file and nothing else.
    expect(dpkgDeb("-c", deb)).toBe(listingBefore);
    expect(dpkgDeb("-f", deb, "Package").trim()).toBe("libredb-studio-desktop");
    expect(dpkgDeb("-f", deb, "Architecture").trim()).toBe("amd64");
  });

  test("a package that already carries the version is left byte for byte", () => {
    const deb = makeFixtureDeb("2.0.0");
    const before = readFileSync(deb);

    const run = runScript(deb, "2.0.0");
    expect(run.exitCode, `set-deb-version.sh stderr: ${run.stderr.toString()}`).toBe(0);

    expect(Buffer.compare(readFileSync(deb), before)).toBe(0);
  });

  test("a missing package is refused with its path", () => {
    const root = mkdtempSync(join(tmpdir(), "set-deb-version-"));
    fixtureRoots.push(root);
    const missing = join(root, "absent.deb");

    const run = runScript(missing, "2.0.0~rc.1");
    expect(run.exitCode).not.toBe(0);
    expect(run.stderr.toString()).toContain(missing);
  });

  test("a wrong argument count is refused with the usage line", () => {
    const run = runScript("only-one-argument.deb");
    expect(run.exitCode).not.toBe(0);
    expect(run.stderr.toString()).toContain("Usage:");
  });
});

describe("scripts/build-desktop-appimage.sh sets the GUI .deb's Debian version", () => {
  const REPACK = 'bash "$ROOT_DIR/scripts/lib/set-deb-version.sh" "$OUT_DIR/$ASSET_DEB" "$DEBIAN_VERSION"';

  test("the Debian version is the one scripts/release-track.mjs answers for package.json's version", () => {
    // Asserted as booleans so a failure names the missing line instead of printing the whole script.
    expect(BUILD_SCRIPT.includes('node "$ROOT_DIR/scripts/release-track.mjs" "$VERSION"')).toBe(true);
    expect(/DEBIAN_VERSION=\$\(.*sed -n 's\/\^debian_version=\/\/p'\)/.test(BUILD_SCRIPT)).toBe(true);
  });

  test("the shipped .deb is rewritten after it is copied out and before its checksum is written", () => {
    const repackIndex = BUILD_SCRIPT.indexOf(REPACK);
    expect(repackIndex).toBeGreaterThan(BUILD_SCRIPT.indexOf('install -m 0644 "$BUILT_DEB" "$OUT_DIR/$ASSET_DEB"'));
    expect(repackIndex).toBeLessThan(BUILD_SCRIPT.indexOf('sha256sum "$ASSET_DEB" > "${ASSET_DEB}.sha256"'));
  });

  test("the file name keeps package.json's version, as every other release asset does", () => {
    expect(BUILD_SCRIPT.includes('ASSET_DEB="libredb-studio-desktop_${VERSION}_${DEB_ARCH}.deb"')).toBe(true);
  });

  test("the smoke step fails when the shipped .deb's Version is not the Debian version", () => {
    const smokeIndex = BUILD_SCRIPT.indexOf('echo "==> Smoke: inspecting $ASSET_DEB"');
    const checkIndex = BUILD_SCRIPT.indexOf('dpkg-deb -f "$OUT_DIR/$ASSET_DEB" Version');
    expect(smokeIndex).toBeGreaterThan(-1);
    expect(checkIndex).toBeGreaterThan(smokeIndex);
  });
});

describe("flatpak-smoke.yml builds the desktop bundle when the version rewrite changes", () => {
  // The smoke workflow is the one build of the desktop bundle outside a release, and it is
  // path-filtered, so a script the build runs but the filter does not name changes untested.
  const smoke = parseYaml(readFileSync(join(import.meta.dir, "../../.github/workflows/flatpak-smoke.yml"), "utf8")) as {
    on: { pull_request: { paths: string[] }; push: { paths: string[] } };
  };

  for (const trigger of ["pull_request", "push"] as const) {
    test(`${trigger} runs on a change to either script the .deb version comes from`, () => {
      expect(smoke.on[trigger].paths).toContain("scripts/lib/set-deb-version.sh");
      expect(smoke.on[trigger].paths).toContain("scripts/release-track.mjs");
    });
  }
});
