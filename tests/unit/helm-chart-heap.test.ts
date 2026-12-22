// @requires helm
/**
 * The chart's V8 heap settings (#3532).
 *
 * The ConfigMap writes NODE_OPTIONS from one explicit value, `maxOldSpaceSizeMiB`, which an operator sets beside
 * `resources.limits.memory` from the table in docs/HELM_CHART.md, and the fixed `--max-semi-space-size=8`; the chart
 * computes nothing from the memory limit. The default memory request covers what an idle server with 100 signed-in
 * users holds. Exercised against real `helm template` output.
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
  test("the default writes an old space of 384 MiB, matched to the default 512Mi limit, and 8 MB semi-spaces", () => {
    expect(nodeOptions([])).toBe("--max-old-space-size=384 --max-semi-space-size=8");
  });

  test("maxOldSpaceSizeMiB writes the operator's value as given", () => {
    expect(nodeOptions(["--set", "maxOldSpaceSizeMiB=640", "--set", "resources.limits.memory=1Gi"])).toBe(
      "--max-old-space-size=640 --max-semi-space-size=8",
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

test("the default memory request is 384Mi, what an idle server with 100 signed-in users holds (#3532)", () => {
  const deployment = manifests([]).find((doc) => doc?.kind === "Deployment");
  const studio = deployment?.spec?.template.spec.containers.find((container) => container.name === "libredb-studio");
  expect(studio?.resources).toEqual({ requests: { cpu: "100m", memory: "384Mi" }, limits: { memory: "512Mi" } });
});
