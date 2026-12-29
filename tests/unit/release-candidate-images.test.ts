/**
 * Unit tests for how the image and chart workflows treat a release candidate (x.y.z-rc.N) against a
 * release (x.y.z): docker-build-push.yml asks scripts/release-track.mjs which one it builds, a
 * candidate publishes its version tags only (never `latest`, never the Docker Hub listing text, never
 * a chart dispatch), and helm-release.yml never publishes a chart whose appVersion is a candidate.
 *
 * Why the workflows hold the rule themselves: `latest` can move on two paths the release chain does
 * not take, a `release: published` event from a release a person publishes (a prerelease fires it
 * too) and a recovery dispatch with publish_latest=true; and helm-release.yml runs on every push to
 * main under charts/**, so once the candidate image exists the next chart merge would publish a
 * chart with the candidate as its appVersion, which Rancher's partner catalog takes every night.
 *
 * The `if:` and `enable=` expressions are evaluated over fake contexts with runInNewContext, as
 * tests/unit/workflow-triggers.test.ts does; the steps run in bash the way Actions runs them, with a
 * scratch GITHUB_OUTPUT and a recording `docker` stub first on PATH, as
 * tests/unit/release-candidate.test.ts does.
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
  run?: string;
  env?: Record<string, string>;
  with?: Record<string, string>;
}
interface Job {
  if?: string;
  needs?: string | string[];
  outputs?: Record<string, string>;
  steps?: Step[];
}
interface Workflow {
  jobs: Record<string, Job>;
}

const ROOT = join(import.meta.dir, "../..");

function workflow(file: string): Workflow {
  return parseYaml(readFileSync(join(ROOT, ".github/workflows", file), "utf8")) as Workflow;
}

const docker = workflow("docker-build-push.yml");
const helm = workflow("helm-release.yml");

function step(source: Workflow, file: string, job: string, id: string): Step {
  const found = source.jobs[job]?.steps?.find((candidate) => candidate.id === id);
  if (!found) throw new Error(`${file} has no step with id "${id}" in job ${job}`);
  return found;
}

const extractStep = step(docker, "docker-build-push.yml", "prepare", "extract-version");
const gateStep = step(helm, "helm-release.yml", "preflight", "gate");

/** The `enable=` expression of the `latest<suffix>` line of the metadata step's tag list. */
function latestEnable(): string {
  const tags = step(docker, "docker-build-push.yml", "build-and-push", "meta").with?.tags ?? "";
  const line = tags.split("\n").find((candidate) => candidate.trim().startsWith("type=raw,value=latest"));
  const expression = line?.match(/,enable=\$\{\{([\s\S]*)\}\}\s*$/)?.[1];
  if (expression === undefined)
    throw new Error("docker-build-push.yml has no latest tag line with an enable= expression");
  return expression;
}

interface Shape {
  event: "release" | "workflow_dispatch" | "push";
  prerelease: string;
  publishLatest?: boolean;
  variant?: string;
}

/** The contexts an expression of docker-build-push.yml reads, for one event and one release track. */
function contexts({ event, prerelease, publishLatest, variant }: Shape): Record<string, unknown> {
  return {
    github: { event_name: event, ref: event === "push" ? "refs/heads/main" : "refs/tags/2.0.0" },
    inputs: event === "workflow_dispatch" ? { publish_latest: publishLatest ?? false, variant: variant ?? "all" } : {},
    needs: { prepare: { outputs: { prerelease, dockerhub: "true", version: "2.0.0" } } },
    vars: { DOCKER_HUB_ORGANIZATION: "libredb" },
  };
}

function evaluate(expression: string, shape: Shape): boolean {
  // The bound only stops a loop in a one-line expression. It is wall clock, and a loaded windows-latest runner once
  // stalled a trivial expression past 100 ms, so it is sized for a loaded runner rather than for the expression.
  return Boolean(runInNewContext(expression, contexts(shape), { timeout: 10_000 }));
}

/** The cases every release-context gate of docker-build-push.yml must answer the same way. */
const CASES: Array<{ title: string; shape: Shape; release: boolean }> = [
  {
    title: "the chain's dispatch for a candidate",
    shape: { event: "workflow_dispatch", prerelease: "true", publishLatest: true },
    release: false,
  },
  { title: "a release event for a candidate", shape: { event: "release", prerelease: "true" }, release: false },
  {
    title: "the chain's dispatch for a release",
    shape: { event: "workflow_dispatch", prerelease: "false", publishLatest: true },
    release: true,
  },
  { title: "a release event for a release", shape: { event: "release", prerelease: "false" }, release: true },
  {
    title: "a backfill dispatch without publish_latest",
    shape: { event: "workflow_dispatch", prerelease: "false" },
    release: false,
  },
  { title: "a push to main", shape: { event: "push", prerelease: "false" }, release: false },
  { title: "a release event whose track is unknown", shape: { event: "release", prerelease: "" }, release: false },
];

describe("docker-build-push.yml with a release candidate", () => {
  test("prepare outputs the prerelease flag from the version step", () => {
    expect(docker.jobs.prepare?.outputs?.prerelease).toBe("${{ steps.extract-version.outputs.prerelease }}");
  });

  test("the version step asks scripts/release-track.mjs and keeps no version pattern of its own", () => {
    expect(extractStep.run).toContain('node scripts/release-track.mjs "$VERSION"');
    expect(extractStep.run).not.toContain("grep -Eq");
  });

  for (const { title, shape, release } of CASES) {
    test(`the latest tags ${release ? "move" : "do not move"} on ${title}`, () => {
      expect(evaluate(latestEnable(), shape)).toBe(release);
    });

    test(`the chart dispatch ${release ? "runs" : "does not run"} on ${title}`, () => {
      expect(evaluate(String(docker.jobs["dispatch-helm-release"]?.if), shape)).toBe(release);
    });

    test(`the Docker Hub listing ${release ? "is" : "is not"} pushed on ${title}`, () => {
      expect(evaluate(String(docker.jobs["sync-dockerhub-description"]?.if), shape)).toBe(release);
    });
  }

  test("a single-variant recovery of a release still dispatches no chart", () => {
    const shape: Shape = { event: "workflow_dispatch", prerelease: "false", publishLatest: true, variant: "alpine" };
    expect(evaluate(String(docker.jobs["dispatch-helm-release"]?.if), shape)).toBe(false);
  });

  test("the jobs that read the prerelease flag need prepare", () => {
    // A job reads another job's outputs only through needs.
    for (const job of ["build-and-push", "dispatch-helm-release", "sync-dockerhub-description"]) {
      expect({ job, needs: [docker.jobs[job]?.needs].flat() }).toEqual({
        job,
        needs: expect.arrayContaining(["prepare"]),
      });
    }
  });
});

/*
  The step runs are POSIX-only fixtures: PATH carries an extension-less `#!/usr/bin/env bash` stub
  made runnable with chmod 0755, which Windows cannot dispatch (no exec bit, no shebang dispatch for
  a file without an extension), so the skip names itself there, as in tests/unit/ci-install.test.ts.
*/
const SHELL = posixShell("bash");
const CANNOT_RUN = missingPosixShell("bash") ?? MISSING_POSIX_FILE_MODES;

describeIf(CANNOT_RUN, "the image and chart steps run with a release and a candidate", () => {
  const roots: string[] = [];
  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  /**
   * Runs a step's own shell in a scratch checkout holding the track module, with a `docker` stub first
   * on PATH that records each call and answers as if the image were published.
   */
  function runStep(run: Step, env: Record<string, string>, setup?: (dir: string) => void) {
    const root = mkdtempSync(join(tmpdir(), "release-candidate-images-"));
    roots.push(root);
    const bin = join(root, "bin");
    const work = join(root, "work");
    mkdirSync(bin);
    mkdirSync(join(work, "scripts"), { recursive: true });
    copyFileSync(join(ROOT, "scripts/release-track.mjs"), join(work, "scripts/release-track.mjs"));
    const calls = join(root, "docker-calls.log");
    const output = join(root, "github-output");
    const summary = join(root, "github-step-summary");
    writeFileSync(output, "");
    writeFileSync(summary, "");
    writeFileSync(
      join(bin, "docker"),
      `#!/usr/bin/env bash
printf '%s\\t' "$@" >> ${JSON.stringify(calls)}
printf '\\n' >> ${JSON.stringify(calls)}
exit 0
`,
    );
    chmodSync(join(bin, "docker"), 0o755);
    setup?.(work);
    const script = join(root, "step.sh");
    writeFileSync(script, run.run ?? "exit 99");
    const child = Bun.spawnSync([SHELL as string, "--noprofile", "--norc", "-eo", "pipefail", script], {
      cwd: work,
      env: {
        PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`,
        GITHUB_OUTPUT: output,
        GITHUB_STEP_SUMMARY: summary,
        ...env,
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    return {
      code: child.exitCode,
      log: `${child.stdout.toString()}${child.stderr.toString()}`,
      output: readFileSync(output, "utf8"),
      summary: readFileSync(summary, "utf8"),
      calls: existsSync(calls) ? readFileSync(calls, "utf8").split("\n").filter(Boolean) : [],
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

  /** A checkout whose chart carries `appVersion`, as the preflight job's checkout does. */
  function chart(appVersion: string) {
    return (dir: string) => {
      mkdirSync(join(dir, "charts/libredb-studio"), { recursive: true });
      writeFileSync(
        join(dir, "charts/libredb-studio/Chart.yaml"),
        `apiVersion: v2\nname: libredb-studio\nversion: 0.1.123\nappVersion: "${appVersion}"\n`,
      );
    };
  }

  test("the version step writes prerelease=true for a candidate dispatch", () => {
    const run = runStep(extractStep, { EVENT_NAME: "workflow_dispatch", INPUT_VERSION: "2.0.0-rc.1" });
    expect(run.code).toBe(0);
    expect(outputs(run.output)).toMatchObject({ version: "2.0.0-rc.1", prerelease: "true" });
  });

  test("the version step writes prerelease=false for a release dispatch", () => {
    const run = runStep(extractStep, { EVENT_NAME: "workflow_dispatch", INPUT_VERSION: "2.0.0" });
    expect(run.code).toBe(0);
    expect(outputs(run.output)).toMatchObject({ version: "2.0.0", prerelease: "false" });
  });

  test("the version step refuses any other shape and writes no output", () => {
    for (const version of ["2.0.0-beta.1", "2.0.0-RC.1"]) {
      const run = runStep(extractStep, { EVENT_NAME: "workflow_dispatch", INPUT_VERSION: version });
      expect({ version, failed: run.code !== 0, output: run.output }).toEqual({ version, failed: true, output: "" });
      expect(run.log).toContain("is neither a release (x.y.z) nor a release candidate");
    }
  });

  test("a push run of the chart gate ends as a green no-op for a candidate appVersion, without asking the registry", () => {
    const run = runStep(gateStep, { EVENT_NAME: "push" }, chart("2.0.0-rc.1"));
    expect(run.code).toBe(0);
    expect(outputs(run.output)).toEqual({ proceed: "false" });
    expect(run.calls).toEqual([]);
    expect(run.log).toContain("::notice::");
    expect(run.log).toContain("--set image.tag=2.0.0-rc.1");
    expect(run.summary).toContain("--set image.tag=2.0.0-rc.1");
  });

  test("a dispatched run of the chart gate fails for a candidate appVersion, without asking the registry", () => {
    for (const force of ["false", "true"]) {
      const run = runStep(gateStep, { EVENT_NAME: "workflow_dispatch", FORCE_REPUBLISH: force }, chart("2.0.0-rc.1"));
      expect({ force, code: run.code, calls: run.calls }).toEqual({ force, code: 1, calls: [] });
      expect(run.log).toContain("::error::");
      expect(run.log).toContain("--set image.tag=2.0.0-rc.1");
    }
  });

  test("the chart gate asks the registry for a release appVersion as before", () => {
    const run = runStep(gateStep, { EVENT_NAME: "push" }, chart("1.3.0"));
    expect(run.code).toBe(0);
    expect(outputs(run.output)).toEqual({ proceed: "true" });
    expect(run.calls).toEqual(["manifest\tinspect\tghcr.io/libredb/libredb-studio:1.3.0\t"]);
  });

  test("the chart gate refuses an appVersion of any other shape before asking the registry", () => {
    const run = runStep(gateStep, { EVENT_NAME: "push" }, chart("2.0.0-beta.1"));
    expect(run.code).not.toBe(0);
    expect(run.output).toBe("");
    expect(run.calls).toEqual([]);
    expect(run.log).toContain("is neither a release (x.y.z) nor a release candidate");
  });
});
