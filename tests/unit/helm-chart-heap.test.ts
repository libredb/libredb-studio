// @requires helm
/**
 * The chart's V8 heap settings (#3532).
 *
 * The ConfigMap writes NODE_OPTIONS from one explicit value, `maxOldSpaceSizeMiB`, which an operator sets beside
 * `resources.limits.memory` from the table in docs/HELM_CHART.md, and the fixed `--max-semi-space-size=8`; the chart
 * computes nothing from the memory limit, and refuses a heap that is not below it. The default memory request covers what
 * an idle server with 100 signed-in users holds. Exercised against real `helm template` output.
 */
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { parseAllDocuments } from "yaml";
import { howItFailed } from "../helpers/spawn-outcome";

const CHART_DIR = join(import.meta.dir, "../../charts/libredb-studio");
const RELEASE = "release-under-test";

interface RenderedManifest {
  kind: string;
  metadata: { name: string };
  data?: Record<string, string>;
  spec?: { template: { spec: { containers: Array<{ name: string; resources?: unknown }> } } };
}

function template(args: string[]): { exitCode: number | null; stdout: string; stderr: string } {
  const run = Bun.spawnSync(["helm", "template", RELEASE, CHART_DIR, ...args], { stdout: "pipe", stderr: "pipe" });
  return { exitCode: run.exitCode, stdout: run.stdout.toString(), stderr: run.stderr.toString() };
}

function manifests(args: string[]): RenderedManifest[] {
  const run = template(args);
  if (run.exitCode !== 0) throw new Error(`helm template ${howItFailed(run)}: ${run.stderr}`);
  return parseAllDocuments(run.stdout).map((doc) => doc.toJSON() as RenderedManifest);
}

function nodeOptions(args: string[]): string | undefined {
  const configMap = manifests(args).find(
    (doc) => doc?.kind === "ConfigMap" && doc.metadata.name === `${RELEASE}-libredb-studio-config`,
  );
  if (!configMap?.data) throw new Error("no ConfigMap with data found in rendered chart output");
  return configMap.data.NODE_OPTIONS;
}

describe("NODE_OPTIONS carries the old-space value and the young-generation cap (#3532)", () => {
  test("the default writes an old space of 640 MiB, matched to the default 1Gi limit, and 8 MB semi-spaces", () => {
    expect(nodeOptions([])).toBe("--max-old-space-size=640 --max-semi-space-size=8");
  });

  test("maxOldSpaceSizeMiB writes the operator's value as given", () => {
    expect(nodeOptions(["--set", "maxOldSpaceSizeMiB=384", "--set", "resources.limits.memory=512Mi"])).toBe(
      "--max-old-space-size=384 --max-semi-space-size=8",
    );
  });

  test("the schema refuses a value that is not a whole number of MiB", () => {
    for (const value of ["384Mi", "0", "-1", "384.5"]) {
      const run = template(["--set-string", `maxOldSpaceSizeMiB=${value}`]);
      expect(run.exitCode).not.toBe(0);
      expect(run.stderr).toContain("maxOldSpaceSizeMiB");
    }
    const run = template(["--set", "maxOldSpaceSizeMiB=0"]);
    expect(run.exitCode).not.toBe(0);
    expect(run.stderr).toContain("maxOldSpaceSizeMiB");
  });
});

describe("a heap that is not below the memory limit is refused", () => {
  const limit = (value: string) => ["--set-string", `resources.limits.memory=${value}`];
  const heap = (mib: number) => ["--set", `maxOldSpaceSizeMiB=${mib}`];

  test.each([
    ["512Mi alone, under the default heap", limit("512Mi"), 640, "512Mi"],
    ["a heap of 1024 alone, over the default limit", heap(1024), 1024, "1Gi"],
    ["640Mi with 640", [...limit("640Mi"), ...heap(640)], 640, "640Mi"],
  ])("%s", (_case, args, mib, memory) => {
    const run = template(args);
    expect(run.exitCode).not.toBe(0);
    expect(run.stderr).toContain(
      `maxOldSpaceSizeMiB (${mib}) must be below resources.limits.memory (${memory}), since the server needs memory beside its heap: set both from the table in docs/HELM_CHART.md, "15. Heap limit"`,
    );
  });

  test.each([
    ["512Mi with 384", [...limit("512Mi"), ...heap(384)], 384],
    ["641Mi with 640", [...limit("641Mi"), ...heap(640)], 640],
    ["1Gi with 640", [...limit("1Gi"), ...heap(640)], 640],
    ["no limits", ["--set", "resources.limits=null"], 640],
    ["no resources", ["--set", "resources=null"], 640],
    ["a limit in a form the chart does not parse", limit("0.5Gi"), 640],
  ])("not %s", (_case, args, mib) => {
    expect(nodeOptions(args)).toBe(`--max-old-space-size=${mib} --max-semi-space-size=8`);
  });
});

test("the default memory request is 384Mi, what an idle server with 100 signed-in users holds (#3532)", () => {
  const deployment = manifests([]).find((doc) => doc?.kind === "Deployment");
  const studio = deployment?.spec?.template.spec.containers.find((container) => container.name === "libredb-studio");
  expect(studio?.resources).toEqual({ requests: { cpu: "100m", memory: "384Mi" }, limits: { memory: "1Gi" } });
});
