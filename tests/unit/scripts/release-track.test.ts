/**
 * Unit tests for scripts/release-track.mjs, the one rule that says whether a version is a release
 * or a release candidate, and what each publishing channel does with it.
 *
 * A wrong answer here publishes to a channel that cannot be amended (an immutable GitHub release, an
 * npm version, a snap revision), so the rule is a table: the two accepted shapes with every value
 * each channel reads, and the shapes the chain refuses. The function is imported and the CLI the
 * workflows run is spawned with the same node a runner has, as tests/unit/render-aur-pkgbuild.test.ts
 * does.
 */
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { releaseTrack } from "../../../scripts/release-track.mjs";

const SCRIPT = join(import.meta.dir, "../../../scripts/release-track.mjs");

const ACCEPTED = [
  {
    version: "2.0.0",
    track: { prerelease: false, npm_dist_tag: "latest", snap_channels: "stable,candidate", debian_version: "2.0.0" },
  },
  {
    version: "2.0.0-rc.1",
    track: { prerelease: true, npm_dist_tag: "next", snap_channels: "candidate", debian_version: "2.0.0~rc.1" },
  },
  {
    version: "2.0.0-rc.12",
    track: { prerelease: true, npm_dist_tag: "next", snap_channels: "candidate", debian_version: "2.0.0~rc.12" },
  },
  {
    version: "0.10.0",
    track: { prerelease: false, npm_dist_tag: "latest", snap_channels: "stable,candidate", debian_version: "0.10.0" },
  },
] as const;

const REFUSED = [
  "2.0.0-RC.1",
  "2.0.0-rc1",
  "2.0.0-rc.0",
  "2.0.0-rc.01",
  "2.0.0-beta.1",
  "2.0.0.1",
  "v2.0.0",
  "2.0",
  "",
  "2.0.0-rc.1+build",
  "libredb-studio-0.1.122",
  "01.2.3",
  " 2.0.0",
  "2.0.0\n",
];

function runCli(args: string[]) {
  const child = Bun.spawnSync(["node", SCRIPT, ...args], { stdout: "pipe", stderr: "pipe" });
  return { code: child.exitCode, stdout: child.stdout.toString(), stderr: child.stderr.toString() };
}

describe("releaseTrack", () => {
  for (const { version, track } of ACCEPTED) {
    test(`${version} reads as ${track.prerelease ? "a release candidate" : "a release"}`, () => {
      expect(releaseTrack(version)).toEqual(track);
    });
  }

  for (const version of REFUSED) {
    test(`refuses ${JSON.stringify(version)} with a sentence naming both accepted shapes`, () => {
      expect(() => releaseTrack(version)).toThrow(
        `Version ${JSON.stringify(version)} is neither a release (x.y.z) nor a release candidate (x.y.z-rc.N, lower case, N from 1)`,
      );
    });
  }
});

describe("the release-track CLI", () => {
  test("prints the four values in GITHUB_OUTPUT form for a candidate", () => {
    const run = runCli(["2.0.0-rc.1"]);
    expect(run.code).toBe(0);
    expect(run.stdout).toBe("prerelease=true\nnpm_dist_tag=next\nsnap_channels=candidate\ndebian_version=2.0.0~rc.1\n");
    expect(run.stderr).toBe("");
  });

  test("prints the four values in GITHUB_OUTPUT form for a release", () => {
    const run = runCli(["2.0.0"]);
    expect(run.code).toBe(0);
    expect(run.stdout).toBe(
      "prerelease=false\nnpm_dist_tag=latest\nsnap_channels=stable,candidate\ndebian_version=2.0.0\n",
    );
  });

  test("exits 2 on a refused version, with the sentence on stderr and nothing on stdout", () => {
    const run = runCli(["2.0.0-beta.1"]);
    expect(run.code).toBe(2);
    expect(run.stdout).toBe("");
    expect(run.stderr).toContain('Version "2.0.0-beta.1" is neither a release (x.y.z) nor a release candidate');
  });

  test("exits 2 with its usage when the version argument is missing or doubled", () => {
    for (const args of [[], ["2.0.0", "2.0.0-rc.1"]]) {
      const run = runCli(args);
      expect({ args, code: run.code }).toEqual({ args, code: 2 });
      expect(run.stdout).toBe("");
      expect(run.stderr).toContain("Usage: node scripts/release-track.mjs <version>");
    }
  });
});
