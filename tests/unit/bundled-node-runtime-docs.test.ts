/**
 * Drift guard: the bundled-runtime entry of docs/DISTRIBUTION.md matches the fetch scripts (#545).
 *
 * The pinned Node.js runtime is fetched by a shell script rather than resolved
 * from `bun.lock`, so the CycloneDX SBOM never mentions it even though it is
 * the largest single binary in most packaged artefacts. The "Software bill of
 * materials" section of docs/DISTRIBUTION.md describes it by hand, and a
 * hand-maintained component entry is exactly the kind of thing that goes stale
 * the first time someone bumps the pin.
 *
 * These tests read the version out of both scripts and require that section to
 * agree. A version bump that forgets the doc fails here rather than shipping a
 * release guide that names the wrong runtime.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dir, "../..");
const read = (relative: string): string => readFileSync(path.join(ROOT, relative), "utf8");

const LINUX_SCRIPT = "packaging/linux/fetch-node.sh";
const WINDOWS_SCRIPT = "packaging/windows/fetch-node.sh";
const DISTRIBUTION = read("docs/DISTRIBUTION.md");

/** The "Software bill of materials" section of docs/DISTRIBUTION.md, up to the next second-level heading. */
const SBOM_SECTION = /^## Software bill of materials\n([\s\S]*?)(?=^## )/m.exec(DISTRIBUTION)?.[1] ?? "";

/** The `NODE_VERSION="..."` assignment in a fetch script. */
const pinnedVersion = (script: string): string => {
  const match = /^NODE_VERSION="([^"]+)"/m.exec(read(script));
  expect(match, `${script} has no NODE_VERSION assignment`).not.toBeNull();
  return (match as RegExpExecArray)[1];
};

describe("bundled Node.js runtime documentation", () => {
  test("both fetch scripts pin the same version", () => {
    // The scripts already tell each other to move together; this is the check
    // that says so out loud, and it is the precondition for everything below.
    expect(pinnedVersion(LINUX_SCRIPT)).toBe(pinnedVersion(WINDOWS_SCRIPT));
  });

  test("docs/DISTRIBUTION.md names the pinned version in the table's Version row", () => {
    const version = pinnedVersion(LINUX_SCRIPT);
    // indexOf returns -1 when the heading is gone, and slice(-1) is a
    // one-character string, so asserting on the slice's length can never fail.
    // Assert on the index itself, then read the section from it.
    const heading = SBOM_SECTION.indexOf("### Bundled Node.js runtime");
    expect(heading, "docs/DISTRIBUTION.md has no bundled-runtime section").not.toBe(-1);
    // The Version row itself: the upstream URL and the artefact names repeat the
    // version, so a stale Version cell would pass a search of the whole section.
    const row = /^\| Version \| \*\*([^*]+)\*\*/m.exec(SBOM_SECTION.slice(heading));
    expect(row, "the bundled-runtime table has no Version row with a bold version").not.toBeNull();
    expect((row as RegExpExecArray)[1], "the Version row names another version than the fetch scripts").toBe(version);
  });

  test("docs/DISTRIBUTION.md names the upstream dist directory for that version", () => {
    // Provenance is half the point of the entry: a version with no origin does
    // not tell a reader where the bytes came from.
    const version = pinnedVersion(LINUX_SCRIPT);
    expect(SBOM_SECTION).toContain(`https://nodejs.org/dist/v${version}/`);
  });

  test("docs/DISTRIBUTION.md names the exact artefacts each platform fetches", () => {
    const version = pinnedVersion(LINUX_SCRIPT);
    for (const artefact of [
      `node-v${version}-linux-x64.tar.xz`,
      `node-v${version}-linux-arm64.tar.xz`,
      `node-v${version}-win-x64.zip`,
    ]) {
      expect(SBOM_SECTION, `docs/DISTRIBUTION.md does not name ${artefact}`).toContain(artefact);
    }
  });

  test("docs/DISTRIBUTION.md cites both scripts as the source of truth", () => {
    expect(SBOM_SECTION).toContain(LINUX_SCRIPT);
    expect(SBOM_SECTION).toContain(WINDOWS_SCRIPT);
  });

  test("docs/DISTRIBUTION.md still says the SBOM does not cover the runtime", () => {
    // The entry documents the gap; it does not close it. If someone later makes
    // the SBOM cover the runtime, this failing is the prompt to rewrite the
    // section rather than leave two contradictory claims in one document.
    expect(SBOM_SECTION).toContain("does **not** describe the pinned Node.js runtime");
  });

  test("the pin stays at or above the engines.node floor", () => {
    // The scripts say to keep the pin >= package.json's floor. Nothing checked.
    const engines = JSON.parse(read("package.json")).engines.node as string;
    const floor = /(\d+)/.exec(engines);
    expect(floor).not.toBeNull();
    const major = Number(pinnedVersion(LINUX_SCRIPT).split(".")[0]);
    expect(major).toBeGreaterThanOrEqual(Number((floor as RegExpExecArray)[1]));
    // The section quotes the floor in prose. Nothing guarded that literal, so
    // it went stale the day the floor moved; this pins it to package.json.
    expect(SBOM_SECTION, `docs/DISTRIBUTION.md does not quote the engines.node floor ${engines}`).toContain(engines);
  });
});
