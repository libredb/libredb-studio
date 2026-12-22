import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";

// The app's type check and build run on Node's default heap, and a workflow step or a script that sets a heap fails
// here: a raise is a measured decision, and this comment is where its measurement lives.
//
// Under TypeScript 6 the type check ran inside Node.js. Checking tsconfig.json's program peaked within tens of MB of
// Node's default heap of about 4 GB on a GitHub runner, so every step that ran it, through `bun run typecheck`,
// `bun run build` or a Playwright run whose first web server builds, carried a raise; on 2026-12-08 a pull request that
// added 0.3% more types outgrew 6 GB (each last full collection keeping about 6,090 MiB live of 6,144), and the raise
// became 8 GB. The release payload build raised its heap for the same reason in #1535: the 0.18.0 tag stopped on
// macos-14 and macos-15-intel with "JavaScript heap out of memory" at about 2 GB.
//
// TypeScript 7's `tsc` is a native program, and `next build` runs it for its own type check (Next.js's
// `experimental.useTypeScriptCli`): checking the whole tree cold peaked at 3.35 GB of its own memory on 2026-12-12,
// which no Node heap option bounds. The build's own Node.js processes, measured the same day from a cold `.next`,
// completed `next build` under `--max-old-space-size` of 768, 1024 and 1536 MiB, below the 2 GB that stopped the
// smaller release runners. So nothing sets a heap.
//
// `bun run typecheck` runs `bun check`, Bun's own port of the TypeScript 7 checker, inside Bun rather than Node.js, so
// no Node heap option reaches it either, and the script still sets none.

interface Step {
  readonly name?: string;
  readonly run?: string;
  readonly env?: Readonly<Record<string, unknown>>;
}

interface Workflow {
  readonly env?: Readonly<Record<string, unknown>>;
  readonly jobs?: Readonly<
    Record<string, { readonly env?: Readonly<Record<string, unknown>>; readonly steps?: readonly Step[] }>
  >;
}

const WORKFLOWS = join(import.meta.dir, "../../.github/workflows");

/** Whether a command builds the app: `next build`, alone or in Playwright. */
const buildsTheApp = (run: string): boolean =>
  /\bbun run build\b(?!:)/.test(run) || /\bplaywright test\b/.test(run) || /\btest:e2e:base-path\b/.test(run);

/** Each step of every workflow `matches` picks, with the NODE_OPTIONS it runs under: its own, else its job's, else the workflow's. */
const stepsWhere = (matches: (run: string) => boolean) =>
  readdirSync(WORKFLOWS)
    .filter((file) => /\.ya?ml$/.test(file))
    .sort()
    .flatMap((file) => {
      const workflow = parse(readFileSync(join(WORKFLOWS, file), "utf8")) as Workflow;
      return Object.entries(workflow.jobs ?? {}).flatMap(([job, { env, steps = [] }]) =>
        steps
          .filter((step) => matches(step.run ?? ""))
          .map((step) => ({
            where: `${file} ${job}: ${step.name}`,
            nodeOptions: String(step.env?.NODE_OPTIONS ?? env?.NODE_OPTIONS ?? workflow.env?.NODE_OPTIONS ?? ""),
          })),
      );
    });

const builds = stepsWhere(buildsTheApp);
const typeChecks = stepsWhere((run) => /\bbun run typecheck\b/.test(run));

describe("no CI step that builds the app or runs the type check sets a Node heap", () => {
  test("finds the builds and type checks of every workflow, so the check below cannot pass empty", () => {
    expect(builds.map(({ where }) => where)).toEqual(
      expect.arrayContaining(["ci.yml lint-and-build: Build project", "npm-publish.yml validate: Build"]),
    );
    expect(typeChecks.map(({ where }) => where)).toEqual(
      expect.arrayContaining([
        "ci.yml lint-and-build: Run TypeScript type check",
        "docker-build-push.yml prepare: Run TypeScript type check",
        "npm-publish.yml validate: Typecheck",
      ]),
    );
  });

  test("none of them sets --max-old-space-size", () => {
    const raised = [...builds, ...typeChecks].filter(({ nodeOptions }) => nodeOptions.includes("--max-old-space-size"));
    expect(raised.map(({ where }) => where)).toEqual([]);
  });
});

const SCRIPTS = (
  JSON.parse(readFileSync(join(import.meta.dir, "../../package.json"), "utf8")) as {
    scripts: Record<string, string>;
  }
).scripts;

test("the build and typecheck scripts set no Node heap", () => {
  expect(SCRIPTS.build).toBe("node scripts/copy-monaco.mjs && next build");
  expect(SCRIPTS.typecheck).toBe("bun scripts/check-bun-version.ts && bun check --no-script --incremental false");
});
