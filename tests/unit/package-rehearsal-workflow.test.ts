/**
 * The package rehearsal (.github/workflows/package-rehearsal.yml): the release's package jobs on any commit, without
 * the release's gates, attestations, uploads to the release or publishes.
 *
 * release-artifacts.yml refuses a commit that is not the release tag, and its snap job publishes to the store before
 * the release is published, so a package job that fails only at the tag costs a patch version. The rehearsal runs
 * the same jobs before the tag. Each of its jobs is held here to the release job of the same id: its steps equal the
 * release job's steps after a named filter, which lists every release step the rehearsal leaves out or changes, each
 * with its reason. So a step added to a release job fails here until the rehearsal takes it or the filter names it.
 * A step the rehearsal adds is named in the filter too, with its place and its reason: the uploads that keep each
 * package job's packages for one day, so they can be installed by hand after the run.
 *
 * Its chart job is held the same way to helm-release.yml's lint-test job, whose two `ct install` runs install the
 * image the chart's appVersion names. The rehearsal installs the image tag its dispatch input names instead, after a
 * step that refuses a value that is not an image tag, so a candidate image is installed under the chart before the
 * release publishes it.
 *
 * payload-rehearsal.yml stays the quick, artifact-free check tests/unit/packaging-native-addons.test.ts holds.
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { assertOwnExit } from "../helpers/spawn-outcome";

const ROOT = join(import.meta.dir, "..", "..");
const FILE = "package-rehearsal.yml";

interface WorkflowStep {
  readonly name?: string;
  readonly id?: string;
  readonly if?: string;
  readonly uses?: string;
  readonly run?: string;
  readonly with?: Readonly<Record<string, unknown>>;
  readonly env?: Readonly<Record<string, unknown>>;
}

interface WorkflowJob {
  readonly name?: string;
  readonly if?: string;
  readonly needs?: string | readonly string[];
  readonly "runs-on"?: string;
  readonly "timeout-minutes"?: number;
  readonly strategy?: {
    readonly "fail-fast"?: boolean;
    readonly matrix?: { readonly include?: readonly Readonly<Record<string, string>>[] };
  };
  readonly defaults?: unknown;
  readonly env?: unknown;
  readonly permissions?: unknown;
  readonly outputs?: Readonly<Record<string, string>>;
  readonly steps: readonly WorkflowStep[];
}

interface Workflow {
  readonly on: Readonly<Record<string, unknown>>;
  readonly permissions?: unknown;
  readonly jobs: Readonly<Record<string, WorkflowJob>>;
}

function readText(file: string): string {
  return readFileSync(join(ROOT, ".github", "workflows", file), "utf8");
}

function readWorkflow(file: string): Workflow {
  return parseYaml(readText(file)) as Workflow;
}

/** A job of a workflow, or a thrown error naming it, so a renamed job fails here by name. */
function jobOf(workflow: Workflow, file: string, id: string): WorkflowJob {
  const job = workflow.jobs[id];
  if (job === undefined) throw new Error(`${file} has no job ${id}`);
  return job;
}

/** A change the rehearsal makes to a release step, with the reason it makes it. */
interface Change {
  readonly reason: string;
  readonly apply: (step: WorkflowStep) => WorkflowStep;
}

const GUARD_VERSION = "${{ needs.guard.outputs.version }}";
const REHEARSAL_VERSION = "${{ needs.version.outputs.version }}";
const STORE_GATE = "steps.snapstore.outputs.enabled == 'true'";

const VERSION_FROM_PACKAGE_JSON: Change = {
  reason: "the release's guard job checks the release tag; the rehearsal's version job reads package.json alone",
  apply: (step) => ({
    ...step,
    env: Object.fromEntries(
      Object.entries(step.env ?? {}).map(([name, value]) => [
        name,
        value === GUARD_VERSION ? REHEARSAL_VERSION : value,
      ]),
    ),
  }),
};

const NO_STORE_GATE: Change = {
  reason:
    "the release builds the snap only when it can publish it; the rehearsal builds it always and publishes nothing",
  apply: (step) => {
    const { if: condition, ...rest } = step;
    if (condition === STORE_GATE) return rest;
    if (condition?.startsWith(`${STORE_GATE} && `)) return { ...rest, if: condition.slice(STORE_GATE.length + 4) };
    return step;
  },
};

const ONE_DAY_RETENTION: Change = {
  reason: "the rehearsal's artifacts only pass between its own jobs, so they are kept one day",
  apply: (step) => ({ ...step, with: { ...step.with, "retention-days": 1 } }),
};

/** A step the rehearsal adds: the release step it follows (null for the first step) and the reason it is there. */
interface Addition {
  readonly after: string | null;
  readonly reason: string;
}

/** What the rehearsal does with a release job's steps: the steps it leaves out, changes and adds. */
interface JobFilter {
  /** Release step names the rehearsal leaves out, each with its reason. */
  readonly drop: Readonly<Record<string, string>>;
  /** Release step names the rehearsal changes, with the changes in the order they apply. */
  readonly change: Readonly<Record<string, readonly Change[]>>;
  /** Step names the rehearsal adds, each with its place and its reason. */
  readonly add: Readonly<Record<string, Addition>>;
}

const ATTESTS = "an attestation signs a release asset; the rehearsal ships nothing to sign";
const UPLOADS = "it uploads to the release, which the rehearsal never touches";
const KEEPS =
  "keeps the packages for one day, so they can be installed by hand; it follows the step that completes them, so a " +
  "check that fails after it still leaves them to inspect";

/** The pinned upload-artifact action every upload of the repository uses. */
const UPLOAD_ARTIFACT = "actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9";

const FILTERS: Readonly<Record<string, JobFilter>> = {
  build: {
    drop: {},
    change: { "Upload tarball artifact": [ONE_DAY_RETENTION] },
    add: {},
  },
  "windows-package": {
    drop: {},
    change: {
      "Bundle the Node runtime and launcher, re-pack the zip": [VERSION_FROM_PACKAGE_JSON],
      "Smoke test the final zip via libredb-studio.exe": [VERSION_FROM_PACKAGE_JSON],
      "Upload zip artifact": [ONE_DAY_RETENTION],
    },
    add: {},
  },
  "linux-packages": {
    drop: { "Attest the .deb and .rpm": ATTESTS, "Upload packages to GitHub release": UPLOADS },
    change: {
      "Unpack payload and bundle Node runtime": [VERSION_FROM_PACKAGE_JSON],
      "Build .deb and .rpm with nfpm": [VERSION_FROM_PACKAGE_JSON],
      "Smoke test the .deb (native arch only)": [VERSION_FROM_PACKAGE_JSON],
      "Channel E2E - deb (native arch only)": [VERSION_FROM_PACKAGE_JSON],
      "Channel E2E - rpm (native arch only)": [VERSION_FROM_PACKAGE_JSON],
    },
    add: { "Keep the .deb and .rpm for one day": { after: "Build .deb and .rpm with nfpm", reason: KEEPS } },
  },
  "desktop-appimage": {
    drop: {
      "Attest the AppImage and GUI .deb": ATTESTS,
      "Upload the desktop artifacts to the GitHub release": UPLOADS,
    },
    change: {
      "Build the AppImage and GUI .deb, and smoke test the bundled server": [VERSION_FROM_PACKAGE_JSON],
    },
    add: {
      "Keep the AppImage and GUI .deb for one day": {
        after: "Build the AppImage and GUI .deb, and smoke test the bundled server",
        reason: KEEPS,
      },
    },
  },
  snap: {
    drop: {
      "Check Snap Store availability": "it reads the store credential, and the rehearsal reads no secret",
      "Publish to the Snap Store": "it publishes, which the rehearsal never does",
      "Attest the snap": ATTESTS,
      "Upload snap and its checksum to GitHub release": UPLOADS,
    },
    change: {
      "Checkout code": [NO_STORE_GATE],
      "Download linux tarball": [NO_STORE_GATE],
      "Unpack payload for the snapcraft part": [NO_STORE_GATE, VERSION_FROM_PACKAGE_JSON],
      "Build the snap": [NO_STORE_GATE],
      "Verify snap version matches the release": [NO_STORE_GATE, VERSION_FROM_PACKAGE_JSON],
      "Setup Bun (channel E2E)": [NO_STORE_GATE],
      "Install dependencies (channel E2E)": [NO_STORE_GATE],
      "Install Playwright browsers (channel E2E)": [NO_STORE_GATE],
      "Channel E2E - snap (gates the store publish)": [NO_STORE_GATE],
    },
    add: { "Keep the snap for one day": { after: "Build the snap", reason: KEEPS } },
  },
  sbom: {
    drop: {
      "Check Docker Hub availability": "it reads the Docker Hub credential, and the rehearsal reads no secret",
      "Log in to Docker Hub": "the rehearsal logs in to no registry and pulls the scanner anonymously",
      "Attest the SBOM": ATTESTS,
      "Upload the SBOM and its checksum to the draft release": UPLOADS,
    },
    change: {
      "Generate the CycloneDX SBOM": [VERSION_FROM_PACKAGE_JSON],
      "Name and version the SBOM's root component": [VERSION_FROM_PACKAGE_JSON],
      "Verify the SBOM describes something": [VERSION_FROM_PACKAGE_JSON],
    },
    add: { "Keep the SBOM for one day": { after: "Name and version the SBOM's root component", reason: KEEPS } },
  },
};

const IMAGE_TAG_INPUT = "${{ inputs.image_tag }}";
const TAG_CHECK = "Refuse an image_tag that is not an image tag";

/** A `ct install` that installs the dispatched image tag, read from the step's environment. */
function installsTheTag(reason: string, pattern: RegExp, replacement: string): Change {
  return {
    reason,
    apply: (step) => ({
      ...step,
      env: { ...step.env, IMAGE_TAG: IMAGE_TAG_INPUT },
      run: (step.run ?? "").replace(pattern, replacement),
    }),
  };
}

/** The rehearsal's chart job against helm-release.yml's lint-test job. */
const CHART: JobFilter = {
  drop: {},
  change: {
    "Run chart-testing install": [
      installsTheTag(
        "installs the dispatched image tag as a string, added to the values the release's install already sets",
        /"\n$/,
        ' \\\n    --set-string image.tag=${IMAGE_TAG}"\n',
      ),
      {
        reason: "sets the two account passwords to values generated for the run, not the release's literal test values",
        apply: (step) => ({
          ...step,
          run: (step.run ?? "").replace(/(--set secrets\.(admin|user)Password=)\S+ /g, "$1$(openssl rand -hex 16) "),
        }),
      },
    ],
    "Run chart-testing install (default values, zero-config)": [
      installsTheTag(
        "installs the dispatched image tag as a string and otherwise the default values",
        /\n$/,
        ' \\\n  --helm-extra-set-args "--set-string image.tag=${IMAGE_TAG}"\n',
      ),
    ],
  },
  add: {
    [TAG_CHECK]: {
      after: null,
      reason: "refuses a dispatched value that is not an image tag before any other step runs",
    },
  },
};

/**
 * The steps a rehearsal job must have: the source job's steps with dropped steps left out and changed steps changed,
 * and the rehearsal's added steps, taken from the rehearsal job by name, put in the place the filter names. An added
 * step the rehearsal lacks stands in as a marker, so the comparison names it.
 */
function expectedSteps(
  steps: readonly WorkflowStep[],
  filter: JobFilter,
  rehearsalSteps: readonly WorkflowStep[],
): unknown[] {
  const result: unknown[] = steps
    .filter((step) => !Object.hasOwn(filter.drop, step.name ?? ""))
    .map((step) => (filter.change[step.name ?? ""] ?? []).reduce((current, change) => change.apply(current), step));
  for (const [name, { after }] of Object.entries(filter.add)) {
    const added = rehearsalSteps.find((step) => step.name === name) ?? { missingAddedStep: name };
    const index = after === null ? 0 : result.findIndex((step) => (step as WorkflowStep).name === after) + 1;
    result.splice(index, 0, added);
  }
  return result;
}

/** Holds a rehearsal job to its source job: every filter entry names a real step, and the steps agree. */
function expectFollows(id: string, sourceFile: string, sourceJob: WorkflowJob, job: WorkflowJob, filter: JobFilter) {
  const names = sourceJob.steps.map((step) => step.name);
  // A filter entry names a step the source job has, and every change changes it, so no entry outlives its step.
  for (const name of [...Object.keys(filter.drop), ...Object.keys(filter.change)]) {
    expect({ id, name, inSource: names.includes(name) }).toEqual({ id, name, inSource: true });
  }
  for (const [name, changes] of Object.entries(filter.change)) {
    const original = sourceJob.steps.find((step) => step.name === name) as WorkflowStep;
    for (const change of changes) {
      expect({ id, name, reason: change.reason, changes: change.apply(original) }).not.toEqual({
        id,
        name,
        reason: change.reason,
        changes: original,
      });
    }
  }
  // An added step is the rehearsal's own: its name is no source step's, and it follows a step the source job has.
  for (const [name, { after }] of Object.entries(filter.add)) {
    expect({ id, name, inSource: names.includes(name) }).toEqual({ id, name, inSource: false });
    if (after !== null) expect({ id, name, after, inSource: names.includes(after) }).toMatchObject({ inSource: true });
  }
  expect({ sourceFile, id, steps: job.steps as readonly unknown[] }).toEqual({
    sourceFile,
    id,
    steps: expectedSteps(sourceJob.steps, filter, job.steps),
  });
}

/** The `needs` of a job as a sorted list. */
function needsOf(job: WorkflowJob): string[] {
  if (job.needs === undefined) return [];
  return (typeof job.needs === "string" ? [job.needs] : [...job.needs]).sort();
}

describe("the package rehearsal", () => {
  const release = readWorkflow("release-artifacts.yml");
  const rehearsal = readWorkflow(FILE);

  test("runs only when dispatched, reads the repository and reads no secret", () => {
    expect(Object.keys(rehearsal.on)).toEqual(["workflow_dispatch"]);
    expect(rehearsal.permissions).toEqual({ contents: "read" });
    for (const job of Object.values(rehearsal.jobs)) expect(job.permissions).toBeUndefined();
    // A reference to the secrets context inside an expression, not the word: a run script the rehearsal keeps
    // verbatim ends a sentence on "secrets.", and the chart's install sets the chart's own secrets.* values.
    expect(readText(FILE)).not.toMatch(/\$\{\{[^}]*\bsecrets\b/);
  });

  test("takes one dispatch input, the image tag the chart job installs, which defaults to main", () => {
    // main is the tag docker-build-push.yml pushes on every push to main, so a dispatch with no input installs the
    // image of the newest main commit.
    const dispatch = rehearsal.on.workflow_dispatch as {
      readonly inputs: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
    };
    expect(Object.keys(dispatch)).toEqual(["inputs"]);
    expect(Object.keys(dispatch.inputs)).toEqual(["image_tag"]);
    const { description, ...rest } = dispatch.inputs.image_tag ?? {};
    expect(rest).toEqual({ type: "string", default: "main" });
    expect(typeof description === "string" && description.length > 0).toBe(true);
  });

  test("runs the release's package jobs, a version job and a chart job, each needing only rehearsal jobs", () => {
    expect(Object.keys(rehearsal.jobs).sort()).toEqual([...Object.keys(FILTERS), "chart", "version"].sort());
    expect(needsOf(jobOf(rehearsal, FILE, "version"))).toEqual([]);
    expect(needsOf(jobOf(rehearsal, FILE, "chart"))).toEqual([]);
    expect(needsOf(jobOf(rehearsal, FILE, "build"))).toEqual([]);
    expect(needsOf(jobOf(rehearsal, FILE, "windows-package"))).toEqual(["version"]);
    expect(needsOf(jobOf(rehearsal, FILE, "sbom"))).toEqual(["version"]);
    for (const id of ["linux-packages", "desktop-appimage", "snap"]) {
      expect({ id, needs: needsOf(jobOf(rehearsal, FILE, id)) }).toEqual({ id, needs: ["build", "version"] });
    }
    const text = readText(FILE);
    for (const gone of ["needs.guard.", "needs.draft.", "needs.channels."]) expect(text).not.toContain(gone);
  });

  test("the version job writes package.json's version as its output, with no tag check", () => {
    const job = jobOf(rehearsal, FILE, "version");
    expect(job.outputs).toEqual({ version: "${{ steps.version.outputs.version }}" });
    const step = job.steps.find((candidate) => candidate.id === "version");
    expect(step?.run ?? "").not.toMatch(/\bgit\b|refs\/tags/);
    const scratch = mkdtempSync(join(tmpdir(), "package-rehearsal-version-"));
    try {
      const output = join(scratch, "github-output");
      const ran = Bun.spawnSync(["bash", "-e", "-c", step?.run ?? "exit 3"], {
        cwd: ROOT,
        env: { PATH: process.env.PATH, GITHUB_OUTPUT: output },
        timeout: 30_000,
      });
      assertOwnExit(ran, "the version step");
      expect(ran.exitCode).toBe(0);
      const { version } = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { version: string };
      expect(readFileSync(output, "utf8")).toBe(`version=${version}\n`);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  }, 60_000);

  test.each(Object.keys(FILTERS))("%s runs the release job's steps after its named filter", (id) => {
    const releaseJob = jobOf(release, "release-artifacts.yml", id);
    expectFollows(id, "release-artifacts.yml", releaseJob, jobOf(rehearsal, FILE, id), FILTERS[id] as JobFilter);
  });

  test.each(
    Object.entries(FILTERS).flatMap(([id, filter]) => Object.keys(filter.add).map((name) => [id, name] as const)),
  )("%s keeps its packages for one day through the step %s", (id, name) => {
    const step = jobOf(rehearsal, FILE, id).steps.find((candidate) => candidate.name === name);
    expect(step?.uses).toBe(UPLOAD_ARTIFACT);
    expect(step?.with?.["retention-days"]).toBe(1);
    expect(step?.with?.["if-no-files-found"]).toBe("error");
    expect(step?.if).toBeUndefined();
  });

  test("names every kept artifact apart, a matrix job's by its leg", () => {
    // upload-artifact refuses a second artifact of the same name in a run, so each matrix leg names its own.
    const names = Object.entries(rehearsal.jobs).flatMap(([id, job]) =>
      job.steps
        .filter((step) => (step.uses ?? "").startsWith("actions/upload-artifact@"))
        .map((step) => ({ id, name: String(step.with?.name ?? ""), matrix: job.strategy?.matrix !== undefined })),
    );
    expect(new Set(names.map((entry) => entry.name)).size).toBe(names.length);
    for (const { id, name, matrix } of names) {
      if (matrix) expect({ id, name, byLeg: name.includes("${{ matrix.") }).toEqual({ id, name, byLeg: true });
    }
    expect(names.map((entry) => entry.name.replace(/-\$\{\{ matrix\.[a-z_]+ \}\}$/, "")).sort()).toEqual(
      ["desktop-appimage", "linux-packages", "sbom", "snap", "standalone", "standalone-win32-x64"].sort(),
    );
  });

  test("the chart job runs helm-release.yml's lint-test steps after its named filter", () => {
    const lintTest = jobOf(readWorkflow("helm-release.yml"), "helm-release.yml", "lint-test");
    expectFollows("chart", "helm-release.yml", lintTest, jobOf(rehearsal, FILE, "chart"), CHART);
  });

  test("the chart job keeps lint-test's runner and has its own timeout and no gate", () => {
    // lint-test needs the release's preflight gate and sets no timeout; workflow-timeouts.test.ts holds this one.
    const lintTest = jobOf(readWorkflow("helm-release.yml"), "helm-release.yml", "lint-test");
    const chart = jobOf(rehearsal, FILE, "chart");
    expect(chart["runs-on"]).toBe(lintTest["runs-on"] as string);
    expect(chart.if).toBeUndefined();
    expect(chart.strategy).toEqual(lintTest.strategy);
    expect(chart.defaults).toEqual(lintTest.defaults);
    expect(chart.env).toEqual(lintTest.env);
  });

  test("no run script reads a dispatch input, and the chart's installs read the tag from their environment", () => {
    // An expression inside a run script is pasted into the script before the shell parses it, so a dispatched value
    // would run as code; read from the environment, it is a plain string.
    for (const [id, job] of Object.entries(rehearsal.jobs)) {
      for (const step of job.steps) {
        expect({ id, step: step.name, run: step.run ?? "" }).not.toEqual({
          id,
          step: step.name,
          run: expect.stringMatching(/\$\{\{[^}]*\binputs\b/),
        });
      }
    }
    const chart = jobOf(rehearsal, FILE, "chart");
    for (const name of [TAG_CHECK, ...Object.keys(CHART.change)]) {
      const step = chart.steps.find((candidate) => candidate.name === name);
      expect({ name, env: step?.env }).toEqual({ name, env: { IMAGE_TAG: IMAGE_TAG_INPUT } });
      expect(step?.run ?? "").toContain("${IMAGE_TAG}");
    }
  });

  describe("the image tag check", () => {
    function check(tag: string) {
      const step = jobOf(rehearsal, FILE, "chart").steps.find((candidate) => candidate.name === TAG_CHECK);
      const ran = Bun.spawnSync(["bash", "-e", "-c", step?.run ?? "exit 3"], {
        env: { PATH: process.env.PATH, IMAGE_TAG: tag },
        timeout: 30_000,
      });
      assertOwnExit(ran, "the image tag check");
      return { exitCode: ran.exitCode, stderr: ran.stderr.toString(), stdout: ran.stdout.toString() };
    }

    test.each(["main", "1.3.0", "sha-0123abc", "_x", "a".repeat(128)])(
      "accepts %s",
      (tag) => {
        expect(check(tag)).toMatchObject({ exitCode: 0 });
      },
      60_000,
    );

    test.each([
      ["an empty value", ""],
      ["a leading hyphen", "-main"],
      ["a leading dot", ".main"],
      ["a space", "main x"],
      ["a shell metacharacter", "main;id"],
      ["a command substitution", "$(id)"],
      ["a second line", "main\nx"],
      ["a slash", "libredb/studio"],
      ["129 characters", "a".repeat(129)],
    ])(
      "refuses %s and names the value",
      (_label, tag) => {
        const result = check(tag);
        expect(result.exitCode).toBe(1);
        // The value is printed shell-quoted (%q), so a second line or a workflow command stays on the one error line.
        // It is quoted from the environment, as the step reads it: on Windows an argument is cut at its first line break.
        const quoted = Bun.spawnSync(["bash", "-c", 'printf %q "$TAG"'], {
          env: { PATH: process.env.PATH, TAG: tag },
        }).stdout.toString();
        expect(result.stdout).toContain(`::error::image_tag ${quoted} is not an image tag`);
      },
      60_000,
    );
  });

  test.each(Object.keys(FILTERS))("%s keeps the release job's runner, matrix, timeout, defaults and env", (id) => {
    const releaseJob = jobOf(release, "release-artifacts.yml", id);
    const job = jobOf(rehearsal, FILE, id);
    expect(job["runs-on"]).toBe(releaseJob["runs-on"] as string);
    expect(job["timeout-minutes"]).toBe(releaseJob["timeout-minutes"] as number);
    expect(job.defaults).toEqual(releaseJob.defaults);
    expect(job.env).toEqual(releaseJob.env);
    if (id !== "build") expect(job.strategy).toEqual(releaseJob.strategy);
  });

  test("builds the payload on the release's two Linux targets only, which every package job reads", () => {
    // The darwin targets are payload-rehearsal.yml's, and no package job reads their tarballs.
    const releaseBuild = jobOf(release, "release-artifacts.yml", "build");
    const build = jobOf(rehearsal, FILE, "build");
    expect(build.strategy).toEqual({
      ...releaseBuild.strategy,
      matrix: {
        include: (releaseBuild.strategy?.matrix?.include ?? []).filter((entry) =>
          (entry.platform ?? "").startsWith("linux-"),
        ),
      },
    });
    expect((build.strategy?.matrix?.include ?? []).map((entry) => entry.platform)).toEqual([
      "linux-x64",
      "linux-arm64",
    ]);
  });

  test("no step logs in, pushes, attests, uploads to a release or publishes", () => {
    for (const [id, job] of Object.entries(rehearsal.jobs)) {
      for (const step of job.steps) {
        const where = { id, step: step.name };
        expect({ ...where, uses: step.uses ?? "" }).not.toEqual({
          ...where,
          uses: expect.stringMatching(/login|attest|publish|release/),
        });
        expect({ ...where, run: step.run ?? "" }).not.toEqual({
          ...where,
          run: expect.stringMatching(
            /\bgh\s+release\b|--clobber|\bsnapcraft\s+upload\b|\bnpm\s+publish\b|\b(?:docker|helm)\s+(?:login|push)\b|\bgit\b[^\n]*\bpush\b/,
          ),
        });
      }
    }
    const text = readText(FILE);
    expect(text).not.toContain("id-token: write");
    expect(text).not.toContain("attestations: write");
  });
});
