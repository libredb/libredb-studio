import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";

const WORKFLOWS = join(import.meta.dir, "../../.github/workflows");

// These limits use recent successful runs as a baseline, with extra room for
// runner variation and the external registries or services each job touches.
// Keeping the full matrix here also makes a newly added job fail until its
// expected runtime has been considered.
const EXPECTED_TIMEOUTS: Record<string, Record<string, number>> = {
  "azure-marketplace-package.yml": { package: 10 },
  "caprover-fork.yml": { validate: 15, push: 15 },
  "claude-plugin-mirror.yml": { sync: 10 },
  "codeql.yml": { analyze: 30 },
  "cross-platform-tests.yml": { "test-cross-platform": 45 },
  "do-packer-build.yml": { build: 30 },
  "flatpak-smoke.yml": { appimage: 30, flatpak: 20 },
  "integration-check.yml": { "integration-rules": 10 },
  // Both jobs call reusable workflows, whose own jobs carry their timeouts.
  "macos-daily.yml": {},
  "npm-publish.yml": { validate: 45, publish: 15, "tag-next": 5, "dispatch-smoke": 5 },
  "npx-engine-smoke.yml": { "npx-smoke": 55 },
  "operator-release.yml": { "build-and-push": 30, "submit-catalogs": 30 },
  "package-rehearsal.yml": {
    version: 5,
    build: 20,
    "windows-package": 30,
    sbom: 15,
    "linux-packages": 20,
    "desktop-appimage": 30,
    snap: 30,
    chart: 30,
  },
  "payload-rehearsal.yml": { build: 20, windows: 30 },
  "release-artifacts.yml": {
    guard: 5,
    channels: 10,
    draft: 5,
    build: 20,
    "windows-package": 30,
    publish: 15,
    sbom: 15,
    "linux-packages": 20,
    "desktop-appimage": 30,
    // Higher than the Linux desktop job: the macOS runners compile the Tauri
    // shell from scratch and the .dmg step runs hdiutil twice on a ~100 MB image.
    "desktop-macos": 45,
    "desktop-windows": 45,
    snap: 30,
    "publish-release": 10,
    "dispatch-downstream": 5,
    chocolatey: 15,
    winget: 15,
    aur: 30,
  },
  "vscode-extension.yml": { "vscode-extension": 35, "vscode-extension-smoke": 25 },
  "vscode-extension-insiders.yml": { insiders: 30, coexistence: 20, upgrade: 30 },
  // Its gates job calls vscode-extension.yml, whose own jobs carry their timeouts.
  "vscode-extension-release.yml": { verify: 5, publish: 10, "publish-open-vsx": 10 },
};

interface WorkflowJob {
  "timeout-minutes"?: unknown;
  uses?: string;
}

interface Workflow {
  jobs?: Record<string, WorkflowJob>;
}

function readJobs(file: string): [string, WorkflowJob][] {
  const workflow = parseYaml(readFileSync(join(WORKFLOWS, file), "utf8")) as Workflow;
  return Object.entries(workflow.jobs ?? {});
}

// A job that calls a reusable workflow takes no timeout-minutes: GitHub refuses the key there.
function readTimeouts(file: string): Record<string, unknown> {
  return Object.fromEntries(
    readJobs(file)
      .filter(([, definition]) => definition.uses === undefined)
      .map(([job, definition]) => [job, definition["timeout-minutes"]]),
  );
}

describe("workflow job timeouts", () => {
  test.each(Object.entries(EXPECTED_TIMEOUTS))("%s has a deliberate timeout for every job", (file, expected) => {
    expect(readTimeouts(file)).toStrictEqual(expected);
  });

  test.each(Object.keys(EXPECTED_TIMEOUTS))("%s gives no reusable workflow call a timeout", (file) => {
    const calls = readJobs(file).filter(([, definition]) => definition.uses !== undefined);
    for (const [, definition] of calls) expect(definition["timeout-minutes"]).toBeUndefined();
  });

  test("uses limits sized for different kinds of work", () => {
    const values = Object.values(EXPECTED_TIMEOUTS).flatMap(Object.values);
    expect(new Set(values).size).toBeGreaterThan(1);
  });
});
