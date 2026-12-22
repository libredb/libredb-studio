/**
 * Unit tests for how npm-publish.yml and npx-engine-smoke.yml treat a release candidate (x.y.z-rc.N)
 * against a release (x.y.z): the publish job asks scripts/release-track.mjs for the dist-tag, so a
 * candidate goes to `next` and a release to `latest`; after a release a job of its own moves `next`
 * to it, so `next` is never older than `latest`; and the registry smoke accepts a candidate, starts
 * it as `@libredb/studio@next` on the supported runtimes and checks that `latest` did not move.
 *
 * Why a test for YAML: npm refuses to publish a prerelease without --tag, and before this it did so
 * after the GitHub release was already public. A version published under the wrong dist-tag cannot
 * be published again. Each step runs here in bash the way Actions runs it
 * (`bash --noprofile --norc -eo pipefail`), with the step's env, a scratch GITHUB_OUTPUT and
 * recording stubs first on PATH, as tests/unit/release-candidate.test.ts does.
 */
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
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
import { releaseTrack } from "../../scripts/release-track.mjs";
import { MISSING_POSIX_FILE_MODES, describeIf, missingPosixShell, posixShell } from "../helpers/posix-tools";
import { assertOwnExit } from "../helpers/spawn-outcome";

interface Step {
  name?: string;
  id?: string;
  if?: string;
  run?: string;
  uses?: string;
  env?: Record<string, string>;
}
interface Job {
  if?: string;
  "timeout-minutes"?: number;
  needs?: string | string[];
  outputs?: Record<string, string>;
  steps?: Step[];
}

const ROOT = join(import.meta.dir, "../..");
const workflow = (file: string) =>
  parseYaml(readFileSync(join(ROOT, ".github/workflows", file), "utf8")) as { jobs: Record<string, Job> };
const npmPublish = workflow("npm-publish.yml");
const smoke = workflow("npx-engine-smoke.yml");

function step(source: { jobs: Record<string, Job> }, job: string, name: string): Step {
  const found = source.jobs[job]?.steps?.find((candidate) => candidate.name === name);
  if (!found) throw new Error(`no step "${name}" in job ${job}`);
  return found;
}

const trackStep = step(npmPublish, "publish", "Resolve the release track");
const dryRunStep = step(npmPublish, "publish", "Publish (dry run)");
const publishStep = step(npmPublish, "publish", "Publish");
const tagNextStep = step(npmPublish, "tag-next", "Point next at the release");
const expectedStep = step(smoke, "npx-smoke", "Resolve expected version");
const waitStep = step(smoke, "npx-smoke", "Wait for the registry to serve the expected version");
const defaultTagStep = step(smoke, "npx-smoke", "The default tag did not move");
const npxStep = step(smoke, "npx-smoke", "Run bare npx and assert resolution");

/** Evaluates the body of a `${{ ... }}` expression, or a bare `if:` condition, over fake contexts. */
function evaluate(expression: string, context: Record<string, unknown>): unknown {
  const body = expression.match(/^\$\{\{([\s\S]*)\}\}$/)?.[1] ?? expression;
  // The bound only stops a loop in a one-line expression. It is wall clock, and a loaded windows-latest runner once
  // stalled a trivial expression past 100 ms, so it is sized for a loaded runner rather than for the expression.
  return runInNewContext(body, context, { timeout: 10_000 });
}

const DIST_TAG_INPUT = "${{ steps.track.outputs.npm_dist_tag }}";

/** Most tests of this file run a workflow step in a shell that may run for 30 s, so the file's bound is above that. */
setDefaultTimeout(60_000);

describe("the release track in npm-publish.yml", () => {
  test("the track step runs after the version is set and before either publish", () => {
    const names = (npmPublish.jobs.publish?.steps ?? []).map((candidate) => candidate.name);
    expect(trackStep.id).toBe("track");
    expect(names.indexOf("Set version (if provided)")).toBeLessThan(names.indexOf("Resolve the release track"));
    expect(names.indexOf("Resolve the release track")).toBeLessThan(names.indexOf("Publish (dry run)"));
    expect(names.indexOf("Resolve the release track")).toBeLessThan(names.indexOf("Publish"));
  });

  test("both publish steps and the summary read the dist-tag from the track step", () => {
    for (const read of [dryRunStep, publishStep, step(npmPublish, "publish", "Summary")]) {
      expect({ step: read.name, tag: read.env?.DIST_TAG }).toEqual({ step: read.name, tag: DIST_TAG_INPUT });
    }
    expect(dryRunStep.run).toContain('--tag "$DIST_TAG"');
    expect(publishStep.run).toContain('--tag "$DIST_TAG"');
  });

  test("the publish job hands the version and the prerelease flag to the job that moves next", () => {
    expect(npmPublish.jobs.publish?.outputs).toEqual({
      version: "${{ steps.track.outputs.version }}",
      prerelease: "${{ steps.track.outputs.prerelease }}",
    });
    expect([npmPublish.jobs["tag-next"]?.needs].flat()).toEqual(["publish"]);
    expect(tagNextStep.env?.VERSION).toBe("${{ needs.publish.outputs.version }}");
  });

  test("next moves after a published release only: never on a dry run or for a candidate", () => {
    const condition = String(npmPublish.jobs["tag-next"]?.if);
    const cases = [
      { dry_run: false, prerelease: "false", runs: true },
      // A release event carries no inputs, so dry_run reads as null there.
      { dry_run: null, prerelease: "false", runs: true },
      { dry_run: true, prerelease: "false", runs: false },
      { dry_run: false, prerelease: "true", runs: false },
      { dry_run: null, prerelease: "true", runs: false },
      { dry_run: false, prerelease: "", runs: false },
    ];
    for (const { dry_run, prerelease, runs } of cases) {
      const context = { inputs: { dry_run }, needs: { publish: { outputs: { prerelease } } } };
      expect({ dry_run, prerelease, runs: evaluate(condition, context) }).toEqual({ dry_run, prerelease, runs });
    }
  });

  test("the smoke dispatch does not wait for next to move", () => {
    expect([npmPublish.jobs["dispatch-smoke"]?.needs].flat()).toEqual(["publish"]);
  });
});

describe("the release track in npx-engine-smoke.yml", () => {
  test("the event name reaches the version step through env, so the step runs as written", () => {
    expect(expectedStep.env?.EVENT_NAME).toBe("${{ github.event_name }}");
    expect(expectedStep.run).not.toContain("${{");
  });

  test("the default tag check runs for a candidate only, after the registry serves it", () => {
    expect(defaultTagStep.if).toBe("steps.expected.outputs.candidate == 'true'");
    const names = (smoke.jobs["npx-smoke"]?.steps ?? []).map((candidate) => candidate.name);
    expect(names.indexOf("Wait for the registry to serve the expected version")).toBeLessThan(
      names.indexOf("The default tag did not move"),
    );
    expect(names.indexOf("The default tag did not move")).toBeLessThan(
      names.indexOf("Run bare npx and assert resolution"),
    );
    expect(npxStep.env?.CANDIDATE).toBe("${{ steps.expected.outputs.candidate }}");
  });

  test("the registry wait outlasts the lag measured on 2.0.0-rc.1 and fits inside the job's timeout", () => {
    // 2.0.0-rc.1, 2026-12-10: npm publish returned at 00:01:22Z, the registry served the version at
    // 00:19:51Z, and its tarball answered 404 at 00:21:45Z and 200 at 00:27:30Z, 26 minutes after.
    const waitMinutes = (Number(waitStep.env?.WAIT_ATTEMPTS) * Number(waitStep.env?.WAIT_SECONDS)) / 60;
    expect(waitMinutes).toBeGreaterThanOrEqual(27);
    // The npx step then polls /api/db/health for up to 150 x 2 s, and the job needs a few minutes for
    // its setup steps before either wait starts.
    const npxMinutes = 5;
    const setupMinutes = 5;
    expect(smoke.jobs["npx-smoke"]?.["timeout-minutes"]).toBeGreaterThanOrEqual(
      waitMinutes + npxMinutes + setupMinutes,
    );
  });
});

/*
  The step runs are POSIX-only fixtures: PATH carries extension-less `#!/usr/bin/env bash` stubs made
  runnable with chmod 0755, which Windows cannot dispatch (no exec bit, no shebang dispatch for a file
  without an extension), so the skip names itself there, as in tests/unit/release-candidate.test.ts.
*/
const SHELL = posixShell("bash");
const CANNOT_RUN = missingPosixShell("bash") ?? MISSING_POSIX_FILE_MODES;

describeIf(CANNOT_RUN, "npm-publish.yml and npx-engine-smoke.yml steps run with a release and a candidate", () => {
  const roots: string[] = [];
  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  /**
   * Runs a step's own shell in a scratch directory. Each named stub is put first on PATH; it records
   * its arguments as one tab-separated line in `<name>-calls.log` and then runs the given body.
   */
  function runStep(
    run: Step,
    env: Record<string, string>,
    options: { stubs?: Record<string, string>; setup?: (dir: string) => void } = {},
  ) {
    const root = mkdtempSync(join(tmpdir(), "release-candidate-npm-"));
    roots.push(root);
    const bin = join(root, "bin");
    const work = join(root, "work");
    mkdirSync(bin);
    mkdirSync(work);
    const output = join(root, "github-output");
    writeFileSync(output, "");
    for (const [name, body] of Object.entries(options.stubs ?? {})) {
      const calls = join(root, `${name}-calls.log`);
      writeFileSync(
        join(bin, name),
        `#!/usr/bin/env bash
printf '%s\\t' "$@" >> ${JSON.stringify(calls)}
printf '\\n' >> ${JSON.stringify(calls)}
${body}
`,
      );
      chmodSync(join(bin, name), 0o755);
    }
    options.setup?.(work);
    const script = join(root, "step.sh");
    writeFileSync(script, run.run ?? "exit 99");
    const child = Bun.spawnSync([SHELL as string, "--noprofile", "--norc", "-eo", "pipefail", script], {
      cwd: work,
      env: {
        PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`,
        GITHUB_OUTPUT: output,
        GITHUB_STEP_SUMMARY: join(root, "summary"),
        STUB_ROOT: root,
        ...env,
      },
      stdout: "pipe",
      stderr: "pipe",
      timeout: 30_000,
    });
    assertOwnExit(child, "the step's script");
    const calls = (name: string) => {
      const file = join(root, `${name}-calls.log`);
      return existsSync(file)
        ? readFileSync(file, "utf8")
            .split("\n")
            .filter(Boolean)
            .map((line) => line.split("\t").slice(0, -1))
        : [];
    };
    return {
      code: child.exitCode,
      log: `${child.stdout.toString()}${child.stderr.toString()}`,
      output: readFileSync(output, "utf8"),
      calls,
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

  /** A checkout holding package.json at `version` and the track module, as the publish job's checkout does. */
  function checkout(version: string) {
    return (dir: string) => {
      writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "@libredb/studio", version }));
      mkdirSync(join(dir, "scripts"));
      copyFileSync(join(ROOT, "scripts/release-track.mjs"), join(dir, "scripts/release-track.mjs"));
    };
  }

  test("the track step gives a candidate the next dist-tag and a release the latest one", () => {
    const candidate = runStep(trackStep, {}, { setup: checkout("2.0.0-rc.1") });
    expect(candidate.code).toBe(0);
    expect(outputs(candidate.output)).toMatchObject({
      version: "2.0.0-rc.1",
      prerelease: "true",
      npm_dist_tag: "next",
    });

    const release = runStep(trackStep, {}, { setup: checkout("2.0.0") });
    expect(release.code).toBe(0);
    expect(outputs(release.output)).toMatchObject({ version: "2.0.0", prerelease: "false", npm_dist_tag: "latest" });
  });

  test("the track step refuses any other version and writes no output", () => {
    for (const version of ["2.0.0-beta.1", "2.0.0-RC.1"]) {
      const run = runStep(trackStep, {}, { setup: checkout(version) });
      expect({ version, failed: run.code !== 0, output: run.output }).toEqual({ version, failed: true, output: "" });
      expect(run.log).toContain("is neither a release (x.y.z) nor a release candidate");
    }
  });

  test("both publish steps pass the dist-tag to npm", () => {
    for (const [read, args] of [
      [publishStep, ["publish", "--access", "public", "--provenance"]],
      [dryRunStep, ["publish", "--access", "public", "--dry-run"]],
    ] as const) {
      for (const tag of ["next", "latest"]) {
        const run = runStep(read, { DIST_TAG: tag }, { stubs: { npm: "exit 0" } });
        expect({ step: read.name, code: run.code }).toEqual({ step: read.name, code: 0 });
        expect(run.calls("npm")).toEqual([[...args, "--tag", tag]]);
      }
    }
  });

  test("a publish step refuses a dist-tag that is neither latest nor next before it calls npm", () => {
    for (const read of [publishStep, dryRunStep]) {
      const run = runStep(read, { DIST_TAG: "" }, { stubs: { npm: "exit 0" } });
      expect({ step: read.name, failed: run.code !== 0 }).toEqual({ step: read.name, failed: true });
      expect(run.log).toContain("::error::");
      expect(run.calls("npm")).toEqual([]);
    }
  });

  test("the next job points next at the released version", () => {
    const run = runStep(tagNextStep, { VERSION: "2.0.0" }, { stubs: { npm: "exit 0" } });
    expect(run.code).toBe(0);
    expect(run.calls("npm")).toEqual([["dist-tag", "add", "@libredb/studio@2.0.0", "next"]]);
  });

  test("the next job refuses an empty version before it calls npm", () => {
    const run = runStep(tagNextStep, { VERSION: "" }, { stubs: { npm: "exit 0" } });
    expect(run.code).not.toBe(0);
    expect(run.log).toContain("::error::");
    expect(run.calls("npm")).toEqual([]);
  });

  // The smoke has no checkout on purpose, so it carries its own copy of the module's pattern; this
  // table holds that copy to the module, version by version, through the real grep.
  const VERSIONS = [
    "2.0.0",
    "0.9.52",
    "10.20.30",
    "2.0.0-rc.1",
    "2.0.0-rc.12",
    "2.0.0-RC.1",
    "2.0.0-rc1",
    "2.0.0-rc.0",
    "2.0.0-rc.01",
    "2.0.0-beta.1",
    "2.0.0.1",
    "v2.0.0",
    "2.0",
    "02.0.0",
    "2.00.0",
    "2.0.0-rc.1+build",
    "libredb-studio-0.1.122",
  ];

  function accepted(version: string): boolean {
    try {
      releaseTrack(version);
      return true;
    } catch {
      return false;
    }
  }

  test("a dispatch accepts exactly the versions scripts/release-track.mjs accepts, and names a candidate", () => {
    for (const version of VERSIONS) {
      const run = runStep(expectedStep, { EVENT_NAME: "workflow_dispatch", INPUT_VERSION: version });
      const expected = accepted(version);
      expect({ version, accepted: run.code === 0 }).toEqual({ version, accepted: expected });
      if (expected) {
        expect(outputs(run.output)).toEqual({
          version,
          candidate: String(releaseTrack(version).prerelease),
        });
      }
    }
  });

  test("an empty dispatch and a workflow_run from a branch assert a runnable server only", () => {
    const empty = runStep(expectedStep, { EVENT_NAME: "workflow_dispatch", INPUT_VERSION: "" });
    expect(empty.code).toBe(0);
    expect(outputs(empty.output)).toEqual({ version: "", candidate: "false" });

    for (const branch of ["main", "2.0.0-RC.1", "2.0.0-beta.1"]) {
      const run = runStep(expectedStep, { EVENT_NAME: "workflow_run", RUN_HEAD_BRANCH: branch });
      expect({ branch, code: run.code }).toEqual({ branch, code: 0 });
      expect(outputs(run.output)).toEqual({ version: "", candidate: "false" });
    }

    const tag = runStep(expectedStep, { EVENT_NAME: "workflow_run", RUN_HEAD_BRANCH: "2.0.0-rc.1" });
    expect(tag.code).toBe(0);
    expect(outputs(tag.output)).toEqual({ version: "2.0.0-rc.1", candidate: "true" });
  });

  /*
    The registry wait asks npm for the version's tarball URL and then asks the tarball itself, since a
    version the registry already lists can still answer its tarball 404 for minutes, and npx fetches the
    tarball. The npm stub answers the URL once STUB_SERVED_AT calls have passed, the curl stub answers
    200 once STUB_TARBALL_AT calls have passed, and the sleep stub returns at once.
  */
  const TARBALL = "https://registry.npmjs.org/@libredb/studio/-/studio-2.0.0-rc.1.tgz";
  function registryStubs(servedAt: number, tarballAt: number) {
    const counted = (
      name: string,
      at: number,
      then: string,
    ) => `n=$(cat "$STUB_ROOT/${name}-count" 2>/dev/null || echo 0)
n=$((n + 1))
echo "$n" > "$STUB_ROOT/${name}-count"
[ "$n" -ge ${at} ] || exit 1
${then}`;
    return {
      npm: counted("npm", servedAt, `echo "${TARBALL}"`),
      curl: counted("curl", tarballAt, "exit 0"),
      sleep: "exit 0",
    };
  }
  const WAIT_ENV = { EXPECTED_VERSION: "2.0.0-rc.1", WAIT_ATTEMPTS: "6", WAIT_SECONDS: "20" };

  test("the registry wait ends only once the version's tarball answers, not when the version is listed", () => {
    const run = runStep(waitStep, WAIT_ENV, { stubs: registryStubs(1, 3) });
    expect(run.code).toBe(0);
    expect(run.log).toContain("registry serves 2.0.0-rc.1 and its tarball");
    expect(run.calls("npm")).toEqual(Array(3).fill(["view", "@libredb/studio@2.0.0-rc.1", "dist.tarball"]));
    expect(run.calls("curl").map((args) => args.at(-1))).toEqual([TARBALL, TARBALL, TARBALL]);
    expect(run.calls("sleep")).toEqual([["20"], ["20"]]);
  });

  test("the registry wait does not ask for a tarball while the version is not listed", () => {
    const run = runStep(waitStep, WAIT_ENV, { stubs: registryStubs(3, 1) });
    expect(run.code).toBe(0);
    expect(run.calls("npm")).toHaveLength(3);
    expect(run.calls("curl")).toHaveLength(1);
  });

  test("the registry wait fails once its attempts are spent, saying the tarball was not served", () => {
    const run = runStep(waitStep, WAIT_ENV, { stubs: registryStubs(1, 99) });
    expect(run.code).not.toBe(0);
    expect(run.calls("curl")).toHaveLength(6);
    expect(run.log).toContain(
      "FAIL: the registry did not serve 2.0.0-rc.1 with its tarball after 6 attempts 20 s apart",
    );
  });

  /** An npm stub that answers `npm view @libredb/studio dist-tags.<tag>` from STUB_LATEST and STUB_NEXT. */
  const NPM_VIEW = `case "$3" in
  dist-tags.latest) echo "$STUB_LATEST" ;;
  dist-tags.next) echo "$STUB_NEXT" ;;
  *) exit 3 ;;
esac`;

  test("the default tag check passes while latest is a release and next is the candidate", () => {
    const run = runStep(
      defaultTagStep,
      { EXPECTED_VERSION: "2.0.0-rc.1", STUB_LATEST: "1.3.0", STUB_NEXT: "2.0.0-rc.1" },
      { stubs: { npm: NPM_VIEW } },
    );
    expect(run.code).toBe(0);
  });

  test("the default tag check fails when latest moved to the candidate or next did not", () => {
    for (const [latest, next] of [
      ["2.0.0-rc.1", "2.0.0-rc.1"],
      ["1.3.0", "1.3.0"],
      ["1.3.0", ""],
    ]) {
      const run = runStep(
        defaultTagStep,
        { EXPECTED_VERSION: "2.0.0-rc.1", STUB_LATEST: latest, STUB_NEXT: next },
        { stubs: { npm: NPM_VIEW } },
      );
      expect({ latest, next, failed: run.code !== 0 }).toEqual({ latest, next, failed: true });
      expect(run.log).toContain("FAIL:");
    }
  });

  /*
    The npx step backgrounds npx and polls the health URL with curl. The npx stub writes the
    launcher's banner to its stdout, which the step sends to npx.log, and then creates a ready file;
    the curl stub answers 200 only once that file exists, so the step reads a complete log. The sleep
    stub keeps the poll loop short without changing its count.
  */
  function npxStubs(banner: string) {
    return {
      npx: `printf '%s\\n' "Checksum verified" "${banner}"
: > "$STUB_ROOT/ready"`,
      curl: `[ -e "$STUB_ROOT/ready" ]`,
      sleep: "exec /bin/sleep 0.05",
    };
  }
  const BANNER = (version: string) => `Starting LibreDB Studio ${version} on http://127.0.0.1:3105`;

  test("on a supported runtime a candidate is started as next and its banner must read the candidate", () => {
    const run = runStep(
      npxStep,
      { EXPECTED_VERSION: "2.0.0-rc.1", EXPECT_MODE: "exact", CANDIDATE: "true" },
      { stubs: npxStubs(BANNER("2.0.0-rc.1")) },
    );
    expect(run.log).toContain("resolved version: 2.0.0-rc.1");
    expect(run.code).toBe(0);
    expect(run.calls("npx")).toEqual([["-y", "@libredb/studio@next", "--port", "3105", "--host", "127.0.0.1"]]);

    const stale = runStep(
      npxStep,
      { EXPECTED_VERSION: "2.0.0-rc.1", EXPECT_MODE: "exact", CANDIDATE: "true" },
      { stubs: npxStubs(BANNER("1.3.0")) },
    );
    expect(stale.code).not.toBe(0);
    expect(stale.log).toContain("FAIL: npx resolved '1.3.0', expected '2.0.0-rc.1'");
  });

  test("below the engines floor a candidate is not asked for, and bare npx must not resolve it", () => {
    const run = runStep(
      npxStep,
      { EXPECTED_VERSION: "2.0.0-rc.1", EXPECT_MODE: "pinned", CANDIDATE: "true" },
      { stubs: npxStubs(BANNER("1.1.0")) },
    );
    expect(run.code).toBe(0);
    expect(run.calls("npx")).toEqual([["-y", "@libredb/studio", "--port", "3105", "--host", "127.0.0.1"]]);

    const leaked = runStep(
      npxStep,
      { EXPECTED_VERSION: "2.0.0-rc.1", EXPECT_MODE: "pinned", CANDIDATE: "true" },
      { stubs: npxStubs(BANNER("2.0.0-rc.1")) },
    );
    expect(leaked.code).not.toBe(0);
    expect(leaked.log).toContain("the floor is not being honoured");
  });

  test("a release is still started bare on every runtime and read from its banner", () => {
    const run = runStep(
      npxStep,
      { EXPECTED_VERSION: "2.0.0", EXPECT_MODE: "exact", CANDIDATE: "false" },
      { stubs: npxStubs(BANNER("2.0.0")) },
    );
    expect(run.log).toContain("resolved version: 2.0.0");
    expect(run.code).toBe(0);
    expect(run.calls("npx")).toEqual([["-y", "@libredb/studio", "--port", "3105", "--host", "127.0.0.1"]]);
  });

  test("a candidate flag that is neither true nor false stops the npx step before it starts npx", () => {
    const run = runStep(
      npxStep,
      { EXPECTED_VERSION: "2.0.0", EXPECT_MODE: "exact", CANDIDATE: "" },
      { stubs: npxStubs(BANNER("2.0.0")) },
    );
    expect(run.code).not.toBe(0);
    expect(run.log).toContain("FAIL:");
    expect(run.calls("npx")).toEqual([]);
  });
});
