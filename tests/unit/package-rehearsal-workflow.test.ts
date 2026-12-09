/**
 * The package rehearsal (.github/workflows/package-rehearsal.yml): the release's package jobs on any commit, without
 * the release's gates, attestations, uploads to the release or publishes.
 *
 * release-artifacts.yml refuses a commit that is not the release tag, and its snap job publishes to the store before
 * the release is published, so a package job that fails only at the tag costs a patch version. The rehearsal runs
 * the same jobs before the tag. Each of its jobs is held here to the release job of the same id: its steps equal the
 * release job's steps after a named filter, which lists every release step the rehearsal leaves out or changes, each
 * with its reason. So a step added to a release job fails here until the rehearsal takes it or the filter names it.
 *
 * payload-rehearsal.yml stays the quick, artifact-free check tests/unit/packaging-native-addons.test.ts holds.
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";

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

/** What the rehearsal does with a release job's steps: the steps it leaves out and the steps it changes. */
interface JobFilter {
  /** Release step names the rehearsal leaves out, each with its reason. */
  readonly drop: Readonly<Record<string, string>>;
  /** Release step names the rehearsal changes, with the changes in the order they apply. */
  readonly change: Readonly<Record<string, readonly Change[]>>;
}

const ATTESTS = "an attestation signs a release asset; the rehearsal ships nothing to sign";
const UPLOADS = "it uploads to the release, which the rehearsal never touches";

const FILTERS: Readonly<Record<string, JobFilter>> = {
  build: {
    drop: {},
    change: { "Upload tarball artifact": [ONE_DAY_RETENTION] },
  },
  "windows-package": {
    drop: {},
    change: {
      "Bundle the Node runtime and launcher, re-pack the zip": [VERSION_FROM_PACKAGE_JSON],
      "Smoke test the final zip via libredb-studio.exe": [VERSION_FROM_PACKAGE_JSON],
      "Upload zip artifact": [ONE_DAY_RETENTION],
    },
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
  },
  "desktop-appimage": {
    drop: {
      "Attest the AppImage and GUI .deb": ATTESTS,
      "Upload the desktop artifacts to the GitHub release": UPLOADS,
    },
    change: {
      "Build the AppImage and GUI .deb, and smoke test the bundled server": [VERSION_FROM_PACKAGE_JSON],
    },
  },
  snap: {
    drop: {
      "Check Snap Store availability": "it reads the store credential, and the rehearsal reads no secret",
      "Publish to the Snap Store (stable)": "it publishes, which the rehearsal never does",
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
  },
};

/** The release job's steps after the filter: dropped steps left out, changed steps changed. */
function filtered(steps: readonly WorkflowStep[], filter: JobFilter): WorkflowStep[] {
  return steps
    .filter((step) => !Object.hasOwn(filter.drop, step.name ?? ""))
    .map((step) => (filter.change[step.name ?? ""] ?? []).reduce((current, change) => change.apply(current), step));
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
    expect(rehearsal.on.workflow_dispatch ?? null).toBeNull();
    expect(rehearsal.permissions).toEqual({ contents: "read" });
    for (const job of Object.values(rehearsal.jobs)) expect(job.permissions).toBeUndefined();
    // A reference to the secrets context, not the word: a run script the rehearsal keeps verbatim ends a sentence on
    // "secrets.".
    expect(readText(FILE)).not.toMatch(/\bsecrets\.[A-Za-z_]/);
  });

  test("runs the release's package jobs and a version job, each needing only rehearsal jobs", () => {
    expect(Object.keys(rehearsal.jobs).sort()).toEqual([...Object.keys(FILTERS), "version"].sort());
    expect(needsOf(jobOf(rehearsal, FILE, "version"))).toEqual([]);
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
      expect(ran.exitCode).toBe(0);
      const { version } = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { version: string };
      expect(readFileSync(output, "utf8")).toBe(`version=${version}\n`);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });

  test.each(Object.keys(FILTERS))("%s runs the release job's steps after its named filter", (id) => {
    const filter = FILTERS[id] as JobFilter;
    const releaseJob = jobOf(release, "release-artifacts.yml", id);
    const names = releaseJob.steps.map((step) => step.name);
    // A filter entry names a step the release job has, and every change changes it, so no entry outlives its step.
    for (const name of [...Object.keys(filter.drop), ...Object.keys(filter.change)]) {
      expect({ id, name, inRelease: names.includes(name) }).toEqual({ id, name, inRelease: true });
    }
    for (const [name, changes] of Object.entries(filter.change)) {
      const original = releaseJob.steps.find((step) => step.name === name) as WorkflowStep;
      for (const change of changes) {
        expect({ id, name, reason: change.reason, changes: change.apply(original) }).not.toEqual({
          id,
          name,
          reason: change.reason,
          changes: original,
        });
      }
    }
    expect(jobOf(rehearsal, FILE, id).steps).toEqual(filtered(releaseJob.steps, filter));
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
