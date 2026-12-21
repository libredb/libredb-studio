/**
 * Unit tests for how release-artifacts.yml treats a release candidate (x.y.z-rc.N) against a
 * release (x.y.z): the guard asks scripts/release-track.mjs which one a tag is, the draft the
 * workflow creates for a candidate is a prerelease, the publish step sets the prerelease and Latest
 * fields itself for both shapes, and the downstream image dispatch never asks for the `latest` tags
 * for a candidate. A candidate also skips the stores whose users get every version they publish (the
 * Homebrew tap, winget and Chocolatey), and the snap goes to the channels the track names, so only a
 * person who asked for the candidate channel gets a candidate.
 *
 * Why a test for YAML: the GitHub release is immutable once published, and before this a candidate
 * was published as Latest and dispatched the image workflow with publish_latest=true. Each step runs
 * here in bash the way Actions runs it (`bash --noprofile --norc -eo pipefail`), with the step's env,
 * a scratch GITHUB_OUTPUT and a recording `gh` stub first on PATH, as
 * tests/unit/claude-plugin-mirror-workflow.test.ts and tests/unit/ci-install.test.ts do.
 */
import { afterEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { parse as parseYaml } from "yaml";
import { MISSING_POSIX_FILE_MODES, describeIf, missingPosixShell, posixShell } from "../helpers/posix-tools";

interface Step {
  name?: string;
  id?: string;
  if?: string;
  uses?: string;
  with?: Record<string, unknown>;
  run?: string;
  env?: Record<string, string>;
}
interface Job {
  if?: string;
  needs?: string | string[];
  outputs?: Record<string, string>;
  steps?: Step[];
}

const ROOT = join(import.meta.dir, "../..");
const workflow = parseYaml(readFileSync(join(ROOT, ".github/workflows/release-artifacts.yml"), "utf8")) as {
  jobs: Record<string, Job>;
};

function step(job: string, name: string): Step {
  const found = workflow.jobs[job]?.steps?.find((candidate) => candidate.name === name);
  if (!found) throw new Error(`release-artifacts.yml has no step "${name}" in job ${job}`);
  return found;
}

const guardStep = step("guard", "Validate version against package.json");
const draftStep = step("draft", "Create or reuse the draft release");
const publishStep = step("publish-release", "Publish the release");
const dispatchStep = step("dispatch-downstream", "Dispatch npm and Docker publish");
const tapStep = step("publish", "Check Homebrew tap availability");

const PRERELEASE_INPUT = "${{ needs.guard.outputs.prerelease }}";

describe("the release track in release-artifacts.yml", () => {
  test("the guard job's outputs name the version, the prerelease flag and the snap channels", () => {
    expect(workflow.jobs.guard?.outputs).toEqual({
      version: "${{ steps.version.outputs.version }}",
      prerelease: "${{ steps.version.outputs.prerelease }}",
      snap_channels: "${{ steps.version.outputs.snap_channels }}",
    });
  });

  test("the guard asks scripts/release-track.mjs and keeps no version pattern of its own", () => {
    expect(guardStep.run).toContain('node scripts/release-track.mjs "$VERSION"');
    expect(guardStep.run).not.toContain("grep -Eq");
  });

  test("the draft, publish and dispatch steps read the guard's prerelease flag", () => {
    for (const read of [draftStep, publishStep, dispatchStep]) {
      expect({ step: read.name, prerelease: read.env?.PRERELEASE }).toEqual({
        step: read.name,
        prerelease: PRERELEASE_INPUT,
      });
    }
    // A job reads another job's outputs only through needs.
    for (const job of ["draft", "publish-release", "dispatch-downstream"]) {
      expect({ job, needs: [workflow.jobs[job]?.needs].flat() }).toEqual({
        job,
        needs: expect.arrayContaining(["guard"]),
      });
    }
  });
});

/** Evaluates a job's `if:`, written with or without `${{ }}`, over fake contexts. */
function evaluateIf(expression: string, context: Record<string, unknown>): unknown {
  const body = expression.match(/^\$\{\{([\s\S]*)\}\}$/)?.[1] ?? expression;
  // The bound only stops a loop in a one-line expression. It is wall clock, and a loaded windows-latest runner once
  // stalled a trivial expression past 100 ms, so it is sized for a loaded runner rather than for the expression.
  return runInNewContext(body, context, { timeout: 10_000 });
}

describe("the stores a release candidate reaches in release-artifacts.yml", () => {
  test("the snap is published to the channels the guard names, and no step of the snap job names one of its own", () => {
    const steps = workflow.jobs.snap?.steps ?? [];
    const publishes = steps.filter((candidate) => candidate.uses?.startsWith("snapcore/action-publish@"));
    expect(publishes.map((publish) => ({ name: publish.name, release: publish.with?.release }))).toEqual([
      { name: "Publish to the Snap Store", release: "${{ needs.guard.outputs.snap_channels }}" },
    ]);
    for (const other of steps.filter((candidate) => !publishes.includes(candidate))) {
      expect({ step: other.name, release: other.with?.release }).toEqual({ step: other.name, release: undefined });
      const releasesBySnapcraft = /snapcraft (release|upload)|--release/.test(other.run ?? "");
      expect({ step: other.name, releasesBySnapcraft }).toEqual({ step: other.name, releasesBySnapcraft: false });
    }
    expect([workflow.jobs.snap?.needs].flat()).toContain("guard");
  });

  test("Chocolatey and winget run for a release only", () => {
    const decide = (job: string, prerelease: string) =>
      evaluateIf(workflow.jobs[job]?.if ?? "true", { needs: { guard: { outputs: { prerelease } } } });
    for (const job of ["chocolatey", "winget"]) {
      expect([workflow.jobs[job]?.needs].flat()).toContain("guard");
      // An output that is neither value is not a release: the job stays skipped, as the publish step refuses it.
      expect({ job, candidate: decide(job, "true"), release: decide(job, "false"), unknown: decide(job, "") }).toEqual({
        job,
        candidate: false,
        release: true,
        unknown: false,
      });
    }
  });

  test("the Homebrew tap gate reads the guard's prerelease flag", () => {
    expect(tapStep.env?.PRERELEASE).toBe(PRERELEASE_INPUT);
  });
});

/*
  The step runs are POSIX-only fixtures: PATH carries an extension-less `#!/usr/bin/env bash` stub
  made runnable with chmod 0755, which Windows cannot dispatch (no exec bit, no shebang dispatch for
  a file without an extension), so the skip names itself there, as in tests/unit/ci-install.test.ts.
*/
const SHELL = posixShell("bash");
const CANNOT_RUN = missingPosixShell("bash") ?? MISSING_POSIX_FILE_MODES;

describeIf(CANNOT_RUN, "release-artifacts.yml steps run with a release and a candidate", () => {
  const roots: string[] = [];
  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  /**
   * Runs a step's own shell in a scratch directory, with a `gh` stub first on PATH that records each
   * call as one line of tab-separated arguments and fails `gh release view` (no release exists yet).
   */
  function runStep(run: Step, env: Record<string, string>, setup?: (dir: string) => void) {
    const root = mkdtempSync(join(tmpdir(), "release-candidate-"));
    roots.push(root);
    const bin = join(root, "bin");
    const work = join(root, "work");
    mkdirSync(bin);
    mkdirSync(work);
    const calls = join(root, "gh-calls.log");
    const output = join(root, "github-output");
    writeFileSync(output, "");
    writeFileSync(
      join(bin, "gh"),
      `#!/usr/bin/env bash
printf '%s\\t' "$@" >> ${JSON.stringify(calls)}
printf '\\n' >> ${JSON.stringify(calls)}
if [ "$1 $2" = "release view" ]; then exit 1; fi
exit 0
`,
    );
    chmodSync(join(bin, "gh"), 0o755);
    setup?.(work);
    const script = join(root, "step.sh");
    writeFileSync(script, run.run ?? "exit 99");
    const child = Bun.spawnSync([SHELL as string, "--noprofile", "--norc", "-eo", "pipefail", script], {
      cwd: work,
      env: { PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`, GITHUB_OUTPUT: output, ...env },
      stdout: "pipe",
      stderr: "pipe",
    });
    const recorded = existsSync(calls)
      ? readFileSync(calls, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((line) => line.split("\t").slice(0, -1))
      : [];
    return {
      code: child.exitCode,
      log: `${child.stdout.toString()}${child.stderr.toString()}`,
      output: readFileSync(output, "utf8"),
      calls: recorded,
    };
  }

  /** A checkout holding package.json at `version` and the track module, as the guard job's checkout does. */
  function checkout(version: string) {
    return (dir: string) => {
      writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "@libredb/studio", version }));
      mkdirSync(join(dir, "scripts"));
      copyFileSync(join(ROOT, "scripts/release-track.mjs"), join(dir, "scripts/release-track.mjs"));
    };
  }

  function outputs(text: string): Record<string, string> {
    return Object.fromEntries(
      text
        .split("\n")
        .filter(Boolean)
        .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
    );
  }

  test("the guard writes prerelease=true and the candidate snap channel for a candidate tag", () => {
    const run = runStep(guardStep, { EVENT_NAME: "push", PUSHED_TAG: "2.0.0-rc.1" }, checkout("2.0.0-rc.1"));
    expect(run.code).toBe(0);
    expect(outputs(run.output)).toMatchObject({
      version: "2.0.0-rc.1",
      prerelease: "true",
      snap_channels: "candidate",
    });
  });

  test("the guard writes prerelease=false and both snap channels for a release tag", () => {
    const run = runStep(guardStep, { EVENT_NAME: "push", PUSHED_TAG: "2.0.0" }, checkout("2.0.0"));
    expect(run.code).toBe(0);
    expect(outputs(run.output)).toMatchObject({
      version: "2.0.0",
      prerelease: "false",
      snap_channels: "stable,candidate",
    });
  });

  test("the guard refuses any other shape, even one package.json carries, and writes no output", () => {
    for (const version of ["2.0.0-beta.1", "2.0.0-RC.1"]) {
      const run = runStep(guardStep, { EVENT_NAME: "push", PUSHED_TAG: version }, checkout(version));
      expect({ version, failed: run.code !== 0, output: run.output }).toEqual({ version, failed: true, output: "" });
      expect(run.log).toContain("is neither a release (x.y.z) nor a release candidate");
    }
  });

  test("a draft the workflow creates for a candidate is a prerelease, and one for a release is not", () => {
    const candidate = runStep(draftStep, { TAG: "2.0.0-rc.1", PRERELEASE: "true" });
    expect(candidate.code).toBe(0);
    expect(candidate.calls.find((call) => call[1] === "create")).toEqual([
      "release",
      "create",
      "2.0.0-rc.1",
      "--draft",
      "--prerelease",
      "--title",
      "2.0.0-rc.1",
      "--generate-notes",
    ]);

    const release = runStep(draftStep, { TAG: "2.0.0", PRERELEASE: "false" });
    expect(release.code).toBe(0);
    expect(release.calls.find((call) => call[1] === "create")).toEqual([
      "release",
      "create",
      "2.0.0",
      "--draft",
      "--title",
      "2.0.0",
      "--generate-notes",
    ]);
  });

  test("publishing sets the prerelease and Latest fields for both shapes", () => {
    const candidate = runStep(publishStep, { TAG: "2.0.0-rc.1", PRERELEASE: "true" });
    expect(candidate.code).toBe(0);
    expect(candidate.calls).toEqual([
      ["release", "edit", "2.0.0-rc.1", "--draft=false", "--prerelease", "--latest=false"],
    ]);

    const release = runStep(publishStep, { TAG: "2.0.0", PRERELEASE: "false" });
    expect(release.code).toBe(0);
    expect(release.calls).toEqual([["release", "edit", "2.0.0", "--draft=false", "--prerelease=false", "--latest"]]);
  });

  test("the downstream dispatch asks for the latest image tags for a release only", () => {
    const expected = (tag: string, latest: string) => [
      ["workflow", "run", "npm-publish.yml", "--ref", `refs/tags/${tag}`],
      [
        "workflow",
        "run",
        "docker-build-push.yml",
        "--ref",
        `refs/tags/${tag}`,
        "-f",
        `version=${tag}`,
        "-f",
        `publish_latest=${latest}`,
      ],
      ["workflow", "run", "operator-release.yml", "--ref", `refs/tags/${tag}`, "-f", `version=${tag}`],
    ];

    const candidate = runStep(dispatchStep, { TAG: "2.0.0-rc.1", PRERELEASE: "true" });
    expect(candidate.code).toBe(0);
    expect(candidate.calls).toEqual(expected("2.0.0-rc.1", "false"));

    const release = runStep(dispatchStep, { TAG: "2.0.0", PRERELEASE: "false" });
    expect(release.code).toBe(0);
    expect(release.calls).toEqual(expected("2.0.0", "true"));
  });

  test("a prerelease flag that is neither true nor false stops each step before it calls gh to change anything", () => {
    for (const read of [draftStep, publishStep, dispatchStep]) {
      const run = runStep(read, { TAG: "2.0.0", PRERELEASE: "" });
      expect({ step: read.name, failed: run.code !== 0 }).toEqual({ step: read.name, failed: true });
      expect(run.log).toContain("::error::");
      expect(run.calls.filter((call) => call[1] !== "view")).toEqual([]);
    }
  });

  test("the Homebrew tap gate skips a candidate with a notice and opens for a release", () => {
    // A generated value: the gate only tests that the secret is set.
    const env = { CI_ENABLED: "true", TAP_GITHUB_TOKEN: crypto.randomUUID() };

    const candidate = runStep(tapStep, { ...env, PRERELEASE: "true" });
    expect(candidate.code).toBe(0);
    expect(candidate.output).toBe("enabled=false\n");
    expect(candidate.log).toContain("::notice::");
    expect(candidate.log).toContain("is a release candidate");

    const release = runStep(tapStep, { ...env, PRERELEASE: "false" });
    expect(release.code).toBe(0);
    expect(release.output).toBe("enabled=true\n");
  });

  test("the Homebrew tap gate refuses a prerelease flag that is neither true nor false and writes no output", () => {
    const run = runStep(tapStep, { CI_ENABLED: "true", TAP_GITHUB_TOKEN: crypto.randomUUID(), PRERELEASE: "" });
    expect(run.code).not.toBe(0);
    expect(run.log).toContain("::error::");
    expect(run.output).toBe("");
  });
});
