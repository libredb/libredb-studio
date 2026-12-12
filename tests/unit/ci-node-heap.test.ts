import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { posixShell, testIf } from "../helpers/posix-tools";

// tsconfig.json includes every TypeScript file in the repository, tests among them, and checking that program peaks
// within tens of MB of Node's default heap of about 4 GB on a GitHub runner: a pull request that added 0.3% more types
// ran out of memory in `tsc --noEmit` and, in another run, in `next build`, whose type check is the same program,
// while main still passed. The release payload build raised its heap for the same reason in #1535
// (scripts/build-standalone-payload.sh). So every step of every workflow that runs that check, through
// `bun run typecheck`, `bun run build` or a Playwright run whose first web server builds, carries the same raise, and a
// new such step without it fails here instead of on a pull request, an image build or a release that happens to tip
// the limit: the image workflow's type check ran out of memory on main once ci.yml's had been raised alone.
// The program then outgrew 6 GB the same way: on 2026-12-08 a pull request that added 0.3% more types ran out of memory
// in both `tsc --noEmit` and `next build` on its GitHub runs, each last full collection keeping about 6,090 MiB live of
// 6,144, while main passed; with a 12 GB heap the check reports about 6.9 GB used on main as on that pull request. So the
// raise is 8 GB, about 2 GB above the live peak, on GitHub's Linux runners of 16 GB.
// That program was checked by TypeScript 6, which runs on Node. TypeScript 7's `tsc` is a native program: checking the
// whole tree cold (`tsc --noEmit --incremental false`) peaked at 3.35 GB of its own memory on 2026-12-12, which no Node
// heap option bounds. So `bun run typecheck` and the CI steps that run it set no heap, and a step that sets one fails
// here, since the option would claim a bound it does not give. `next build` keeps the raise: it runs the same native
// `tsc` for its type check, and its own Node processes were not measured apart from it.

const HEAP = "--max-old-space-size=8192";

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

const guarded = stepsWhere(buildsTheApp);

describe("every CI step that builds the app runs Node with an 8 GB heap", () => {
  test("finds the builds of every workflow, so the check below cannot pass empty", () => {
    expect(guarded.map(({ where }) => where)).toEqual(
      expect.arrayContaining(["ci.yml lint-and-build: Build project", "npm-publish.yml validate: Build"]),
    );
  });

  test("each of them sets NODE_OPTIONS to the raised heap", () => {
    const missing = guarded.filter(({ nodeOptions }) => !nodeOptions.includes(HEAP)).map(({ where }) => where);
    expect(missing).toEqual([]);
  });
});

const typeChecks = stepsWhere((run) => /\bbun run typecheck\b/.test(run));

describe("no CI step that runs the native type check sets a Node heap", () => {
  test("finds the type checks of every workflow, so the check below cannot pass empty", () => {
    expect(typeChecks.map(({ where }) => where)).toEqual(
      expect.arrayContaining([
        "ci.yml lint-and-build: Run TypeScript type check",
        "docker-build-push.yml prepare: Run TypeScript type check",
        "npm-publish.yml validate: Typecheck",
      ]),
    );
  });

  test("none of them sets --max-old-space-size", () => {
    expect(typeChecks.filter(({ nodeOptions }) => nodeOptions.includes("--max-old-space-size"))).toEqual([]);
  });
});

// Under TypeScript 6 the same check outgrew the default heap on a workstation too, whenever it ran cold: a fresh clone
// or worktree, or a change that invalidated most of tsconfig.tsbuildinfo, aborted `tsc --noEmit` at about 4.07 GB
// against a 4288 MiB default. So the build script raises the heap itself, through NODE_OPTIONS, which `next build` and
// the workers it starts take their heap from, with the caller's own NODE_OPTIONS after it so a caller can still choose
// a larger heap. The typecheck script runs the native `tsc` and sets no heap, as the CI steps above. `bun run` runs scripts in the system shell on POSIX and in Bun's own shell on Windows, the
// documented default of Bun's `run.shell` setting, which this repo's bunfig.toml does not change, so the prefix is
// proven in both.

const SCRIPTS = (
  JSON.parse(readFileSync(join(import.meta.dir, "../../package.json"), "utf8")) as {
    scripts: Record<string, string>;
  }
).scripts;

/** The NODE_OPTIONS assignment that prefixes `command` inside a package.json script, or "" when there is none. */
const heapPrefix = (script: string, command: string): string =>
  new RegExp(`(NODE_OPTIONS="[^"]*") ${command}`).exec(script)?.[1] ?? "";

const LOCAL = [{ script: "build", command: "next build" }] as const;

const PRINT_HEAP_MIB = `node -p "Math.round(v8.getHeapStatistics().heap_size_limit / 2 ** 20)"`;

/** The process environment without NODE_OPTIONS, plus `nodeOptions` when given. */
const envWith = (nodeOptions?: string): Record<string, string> => {
  const env = Object.fromEntries(
    Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined),
  );
  delete env.NODE_OPTIONS;
  return nodeOptions === undefined ? env : { ...env, NODE_OPTIONS: nodeOptions };
};

const heapUnderBunShell = async (command: string, env: Record<string, string>): Promise<number> =>
  Number((await Bun.$`${{ raw: command }}`.env(env).quiet().text()).trim());

// On Windows `bun run` never hands a script to sh, and a bare `sh` is not on a PowerShell PATH there
// (tests/helpers/posix-tools.ts), so the system-shell leg runs only where it is the shell scripts run in.
const SYSTEM_SHELL = process.platform === "win32" ? null : posixShell("sh");
const MISSING_SYSTEM_SHELL: string | null =
  process.platform === "win32"
    ? "system shell: on Windows `bun run` runs scripts in Bun's own shell, which the other leg covers"
    : SYSTEM_SHELL === null
      ? "no POSIX sh on PATH"
      : null;

const heapUnderSystemShell = (command: string, env: Record<string, string>): number => {
  const run = Bun.spawnSync([SYSTEM_SHELL ?? "sh", "-c", command], { env, stdout: "pipe", stderr: "pipe" });
  expect(run.stderr.toString()).toBe("");
  return Number(run.stdout.toString().trim());
};

test("the typecheck script runs the native tsc with no Node heap", () => {
  expect(SCRIPTS.typecheck).toBe("tsc --noEmit");
});

describe("the build script raises the heap itself, so a cold local run does not need CI's env", () => {
  for (const { script, command } of LOCAL) {
    test(`${script} runs \`${command}\` with the raised heap first and the caller's NODE_OPTIONS after it`, () => {
      expect(heapPrefix(SCRIPTS[script] ?? "", command)).toBe(`NODE_OPTIONS="${HEAP} $NODE_OPTIONS"`);
    });

    const probe = `${heapPrefix(SCRIPTS[script] ?? "", command)} ${PRINT_HEAP_MIB}`;

    test(`${script}'s prefix gives Node the raised heap under Bun's shell`, async () => {
      expect(await heapUnderBunShell(probe, envWith())).toBeGreaterThanOrEqual(8192);
      expect(await heapUnderBunShell(probe, envWith("--max-old-space-size=10240"))).toBeGreaterThanOrEqual(10240);
      expect(await heapUnderBunShell(probe, envWith("--max-old-space-size=10240"))).toBeLessThan(10240 + 1024);
    });

    testIf(MISSING_SYSTEM_SHELL, `${script}'s prefix gives Node the raised heap under the system shell`, () => {
      expect(heapUnderSystemShell(probe, envWith())).toBeGreaterThanOrEqual(8192);
      expect(heapUnderSystemShell(probe, envWith("--max-old-space-size=10240"))).toBeGreaterThanOrEqual(10240);
      expect(heapUnderSystemShell(probe, envWith("--max-old-space-size=10240"))).toBeLessThan(10240 + 1024);
    });
  }
});
