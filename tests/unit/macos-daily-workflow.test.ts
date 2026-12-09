/**
 * Where the hosted macOS jobs run: daily and on a dispatch, never in main's push run.
 *
 * On 2026-12-09 main's ci.yml push run 48305879818 stayed red for over an hour because no hosted macOS
 * runner was acquired, and no step had run. `timeout-minutes` counts from a job's start on a runner, so
 * nothing bounds the queue. The macOS legs moved to macos-daily.yml, which calls the same reusable
 * workflows ci.yml calls, so no step list is copied. The extension release still smokes on macOS.
 *
 * A job's operating systems are resolved through a reusable workflow call: a called job's
 * `runs-on: ${{ matrix.os }}` whose matrix is `${{ fromJSON(inputs.<name>) }}` runs on what the caller
 * passes, or on the input's default when the caller passes nothing.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";

interface Input {
  type?: string;
  required?: boolean;
  default?: string;
}
interface Job {
  name?: string;
  if?: string;
  uses?: string;
  with?: Record<string, string>;
  "runs-on"?: string;
  "timeout-minutes"?: number;
  strategy?: { matrix?: { os?: string | string[] } };
  steps?: unknown[];
}
interface Workflow {
  on?: Record<string, unknown> | null;
  permissions?: unknown;
  jobs: Record<string, Job>;
}

const WORKFLOWS = join(import.meta.dir, "../../.github/workflows");
const read = (file: string) => parseYaml(readFileSync(join(WORKFLOWS, file), "utf8")) as Workflow;
const LOCAL_CALL = "./.github/workflows/";

/** The inputs a reusable workflow declares. */
function inputsOf(workflow: Workflow): Record<string, Input> {
  const call = workflow.on?.workflow_call as { inputs?: Record<string, Input> } | null | undefined;
  return call?.inputs ?? {};
}

/** The runner labels one job runs on, given the inputs its workflow was called with. */
function runnersOf(job: Job, inputs: Record<string, string>): string[] {
  const runsOn = job["runs-on"];
  if (runsOn === undefined) throw new Error("a job with no runs-on and no uses");
  if (runsOn !== "${{ matrix.os }}") return [runsOn];
  const os = job.strategy?.matrix?.os;
  if (Array.isArray(os)) return os;
  const name = os?.match(/^\$\{\{ fromJSON\(inputs\.([\w-]+)\) \}\}$/)?.[1];
  if (name === undefined) throw new Error(`an os matrix this test cannot resolve: ${String(os)}`);
  const value = inputs[name];
  if (value === undefined) throw new Error(`input ${name} has no value`);
  return JSON.parse(value) as string[];
}

/** Every job a workflow starts, as `<file>:<job>` with its runners, following local reusable workflow calls. */
function startedJobs(file: string, passed: Record<string, string> = {}): Record<string, string[]> {
  const workflow = read(file);
  const inputs: Record<string, string> = {};
  for (const [name, input] of Object.entries(inputsOf(workflow))) {
    const value = passed[name] ?? input.default;
    if (value !== undefined) inputs[name] = value;
  }
  const started: Record<string, string[]> = {};
  for (const [id, job] of Object.entries(workflow.jobs)) {
    if (job.uses?.startsWith(LOCAL_CALL)) {
      Object.assign(started, startedJobs(job.uses.slice(LOCAL_CALL.length), job.with ?? {}));
    } else {
      started[`${file}:${id}`] = runnersOf(job, inputs);
    }
  }
  return started;
}

const onMacos = (jobs: Record<string, string[]>) =>
  Object.entries(jobs)
    .filter(([, runners]) => runners.some((runner) => runner.startsWith("macos")))
    .map(([job]) => job)
    .sort();

describe("ci.yml", () => {
  test("starts no job on a macOS runner, on push, pull request or dispatch", () => {
    const started = startedJobs("ci.yml");
    expect(Object.keys(started).length).toBeGreaterThan(10);
    expect(onMacos(started)).toEqual([]);
  });

  test("keeps the Windows legs: the cross-platform suite and the extension's smoke", () => {
    const started = startedJobs("ci.yml");
    expect(started["cross-platform-tests.yml:test-cross-platform"]).toEqual(["windows-latest"]);
    expect(started["vscode-extension.yml:vscode-extension-smoke"]).toEqual(["windows-latest"]);
  });

  test("calls the cross-platform suite on main only, under its own job id", () => {
    const job = read("ci.yml").jobs["test-cross-platform"];
    expect(job?.uses).toBe("./.github/workflows/cross-platform-tests.yml");
    expect(job?.if).toBe("github.event_name != 'pull_request'");
  });
});

describe("macos-daily.yml", () => {
  const daily = read("macos-daily.yml");

  test("runs daily and on a manual dispatch, at an hour the Insiders run does not take", () => {
    expect(Object.keys(daily.on ?? {}).sort()).toEqual(["schedule", "workflow_dispatch"]);
    const cronsOf = (workflow: Workflow) =>
      ((workflow.on?.schedule ?? []) as { cron: string }[]).map((entry) => entry.cron);
    const crons = cronsOf(daily);
    const insiders = cronsOf(read("vscode-extension-insiders.yml"));
    expect(insiders.length).toBe(1);
    expect(crons.length).toBe(1);
    expect(insiders).not.toContain(crons[0]);
  });

  test("reads the repository and nothing more", () => {
    expect(daily.permissions).toEqual({ contents: "read" });
    for (const job of Object.values(daily.jobs)) expect((job as { permissions?: unknown }).permissions).toBeUndefined();
  });

  test("runs both macOS legs through the reusable workflows ci.yml calls, with no step of its own", () => {
    for (const job of Object.values(daily.jobs)) {
      expect(job.uses?.startsWith(LOCAL_CALL)).toBe(true);
      expect(job.steps).toBeUndefined();
    }
    const started = startedJobs("macos-daily.yml");
    expect(started["cross-platform-tests.yml:test-cross-platform"]).toEqual(["macos-latest"]);
    expect(started["vscode-extension.yml:vscode-extension-smoke"]).toEqual(["macos-latest"]);
  });
});

describe("the reusable workflows", () => {
  test("cross-platform-tests.yml takes its operating systems from the caller, with no default", () => {
    const workflow = read("cross-platform-tests.yml");
    expect(Object.keys(workflow.on ?? {})).toEqual(["workflow_call"]);
    const os = inputsOf(workflow).os;
    expect([os?.type, os?.required, os?.default]).toEqual(["string", true, undefined]);
    const job = workflow.jobs["test-cross-platform"];
    expect(job?.name).toBe("Cross-platform Tests (${{ matrix.os }})");
    expect(job?.strategy?.matrix?.os).toBe("${{ fromJSON(inputs.os) }}");
  });

  test("vscode-extension.yml smokes on macOS and Windows unless the caller narrows it", () => {
    const input = inputsOf(read("vscode-extension.yml"))["smoke-os"];
    expect(input?.type).toBe("string");
    expect(JSON.parse(input?.default ?? "[]")).toEqual(["macos-latest", "windows-latest"]);
  });

  test("the extension release still smokes on macOS and Windows", () => {
    expect(read("vscode-extension-release.yml").jobs.gates?.with).toBeUndefined();
    const started = startedJobs("vscode-extension-release.yml");
    expect(started["vscode-extension.yml:vscode-extension-smoke"]).toEqual(["macos-latest", "windows-latest"]);
  });
});
