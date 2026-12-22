import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { parse } from "yaml";

// The Bun version lives in one place, package.json's `packageManager`, and everything else either reads it or repeats
// it where reading is impossible.
//
// Every `oven-sh/setup-bun` step reads it through `bun-version-file: package.json`. The action treats a file it cannot
// read as a warning and then installs the latest Bun, so each such step must come after a plain checkout of this
// repository; scripts/ci-install.sh then fails the job when the Bun on PATH is not the pinned one, which is the half of
// the guard a static test cannot see. The two Playwright container jobs install Bun with npm and read the same field.
// A Dockerfile `FROM` line, the dev container's build argument and the seed image of database-compose.yml cannot read
// package.json, so they repeat the number, and this test holds each of them equal to it.

const ROOT = join(import.meta.dir, "../..");
const WORKFLOWS = join(ROOT, ".github/workflows");
const ACTIONS = join(ROOT, ".github/actions");

interface Step {
  readonly name?: string;
  readonly uses?: string;
  readonly run?: string;
  readonly with?: Readonly<Record<string, unknown>>;
}

interface Workflow {
  readonly jobs?: Readonly<Record<string, { readonly steps?: readonly Step[] }>>;
}

function pinnedVersion(): string {
  const { packageManager } = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as {
    packageManager?: unknown;
  };
  const match = typeof packageManager === "string" ? /^bun@(\d+\.\d+\.\d+)$/.exec(packageManager) : null;
  if (!match) throw new Error(`package.json packageManager is ${JSON.stringify(packageManager)}, not bun@<x.y.z>`);
  return match[1];
}

const workflowFiles = (): string[] =>
  readdirSync(WORKFLOWS)
    .filter((name) => /\.ya?ml$/.test(name))
    .sort();

const actionFiles = (): string[] =>
  readdirSync(ACTIONS, { recursive: true, encoding: "utf8" })
    .filter((name) => /\.ya?ml$/.test(name))
    .map((name) => join(ACTIONS, name))
    .sort();

/** Every step of every workflow, with its index in its job. */
function steps(): { where: string; job: readonly Step[]; index: number; step: Step }[] {
  return workflowFiles().flatMap((file) => {
    const workflow = parse(readFileSync(join(WORKFLOWS, file), "utf8")) as Workflow;
    return Object.entries(workflow.jobs ?? {}).flatMap(([job, { steps: jobSteps = [] }]) =>
      jobSteps.map((step, index) => ({
        where: `${file} ${job}: ${step.name ?? step.uses}`,
        job: jobSteps,
        index,
        step,
      })),
    );
  });
}

const setupBunSteps = () => steps().filter(({ step }) => step.uses?.startsWith("oven-sh/setup-bun@"));

describe("package.json pins the Bun version", () => {
  test("packageManager is bun@<major>.<minor>.<patch>", () => {
    expect(pinnedVersion()).toMatch(/^\d+\.\d+\.\d+$/);
  });
});

describe("the workflows read the Bun version from package.json", () => {
  test("the workflows hold at least one setup-bun step, so the checks below cannot pass empty", () => {
    expect(setupBunSteps().length).toBeGreaterThan(0);
  });

  test("every setup-bun step reads package.json and names no version of its own", () => {
    const drifted = setupBunSteps()
      .filter(({ step }) => step.with?.["bun-version-file"] !== "package.json" || "bun-version" in (step.with ?? {}))
      .map(({ where, step }) => `${where} has ${JSON.stringify(step.with ?? {})}`);
    expect(drifted).toEqual([]);
  });

  test("a plain checkout of this repository precedes every setup-bun step, so package.json is there to read", () => {
    const unread = setupBunSteps()
      .filter(
        ({ job, index }) =>
          !job
            .slice(0, index)
            .some(
              (earlier) =>
                earlier.uses?.startsWith("actions/checkout@") &&
                !("path" in (earlier.with ?? {})) &&
                !("repository" in (earlier.with ?? {})),
            ),
      )
      .map(({ where }) => where);
    expect(unread).toEqual([]);
  });

  test("every step that installs Bun with npm reads the version from package.json", () => {
    const npmInstalls = steps().filter(({ step }) => /\bnpm install\b[^\n]*\bbun@/.test(step.run ?? ""));
    expect(npmInstalls.length).toBeGreaterThan(0);
    const literal = npmInstalls
      .filter(({ step }) => !step.run!.includes(`require("./package.json").packageManager`))
      .map(({ where, step }) => `${where}: ${step.run}`);
    expect(literal).toEqual([]);
  });

  test("no workflow or composite action names a Bun version", () => {
    const literals: string[] = [];
    for (const path of [...workflowFiles().map((file) => join(WORKFLOWS, file)), ...actionFiles()]) {
      readFileSync(path, "utf8")
        .split("\n")
        .forEach((text, index) => {
          if (/\bbun@\d+\.\d|\bbun-version:/.test(text))
            literals.push(`${relative(ROOT, path)}:${index + 1}: ${text.trim()}`);
        });
    }
    expect(literals).toEqual([]);
  });
});

describe("the images repeat the pinned Bun version", () => {
  for (const [file, suffix] of [
    ["Dockerfile", ""],
    ["Dockerfile.alpine", "-alpine"],
    ["Dockerfile.alpine-slim", "-alpine"],
  ] as const) {
    test(`${file} builds its deps stage on oven/bun:<packageManager>${suffix}`, () => {
      const froms = readFileSync(join(ROOT, file), "utf8").match(/^FROM oven\/bun:\S+ AS deps$/gm) ?? [];
      expect(froms).toEqual([`FROM oven/bun:${pinnedVersion()}${suffix} AS deps`]);
    });
  }

  test(".devcontainer/Dockerfile installs the pinned Bun", () => {
    const args = readFileSync(join(ROOT, ".devcontainer/Dockerfile"), "utf8").match(/^ARG BUN_VERSION=.*$/gm) ?? [];
    expect(args).toEqual([`ARG BUN_VERSION=${pinnedVersion()}`]);
  });

  test("every oven/bun image of database-compose.yml is the pinned Bun, fixed by digest", () => {
    const images = readFileSync(join(ROOT, "database-compose.yml"), "utf8").match(/oven\/bun:\S+/g) ?? [];
    expect(images.length).toBeGreaterThan(0);
    const drifted = images.filter(
      (image) => !new RegExp(`^oven/bun:${pinnedVersion()}@sha256:[0-9a-f]{64}$`).test(image),
    );
    expect(drifted).toEqual([]);
  });
});

describe("the contributor guide states the pinned Bun version", () => {
  const guide = readFileSync(join(ROOT, "CONTRIBUTING.md"), "utf8");

  test("the prerequisites table names it as the packageManager pin", () => {
    expect(guide).toContain(`| [Bun](https://bun.sh/) | ${pinnedVersion()}, the \`packageManager\` pin |`);
  });

  test("the dev container sentence names it", () => {
    expect(guide).toMatch(
      new RegExp(
        `builds \\[\`\\.devcontainer/\`\\]\\([^)]*\\) with [^\\n]*Bun ${pinnedVersion().replaceAll(".", "\\.")},`,
      ),
    );
  });
});
