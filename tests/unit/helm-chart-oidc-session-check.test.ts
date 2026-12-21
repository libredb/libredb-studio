// @requires helm
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { parseAllDocuments } from "yaml";
import { howItFailed } from "../helpers/spawn-outcome";

const CHART_DIR = join(import.meta.dir, "../../charts/libredb-studio");
const RELEASE = "libredb-studio";
const NAMESPACE = "libredb-studio";

function template(args: string[]): { exitCode: number; stdout: string; stderr: string } {
  const run = Bun.spawnSync(["helm", "template", RELEASE, CHART_DIR, "--namespace", NAMESPACE, ...args], {
    stdout: "pipe",
    stderr: "pipe",
  });
  return { exitCode: run.exitCode, stdout: run.stdout.toString(), stderr: run.stderr.toString() };
}

const BASE_OIDC_ARGS = [
  "--set",
  "authProvider=oidc",
  "--set",
  "config.oidcIssuer=https://idp.example.com/realms/studio",
  "--set",
  "secrets.oidcClientId=studio",
  "--set",
  "secrets.oidcClientSecret=secret-value",
  "--set",
  "config.oidcSessionCheckSeconds=60",
];

describe("helm chart oidcSessionCheckSeconds guard", () => {
  test("fails when replicaCount > 1", () => {
    const res = template([...BASE_OIDC_ARGS, "--set", "replicaCount=2"]);
    expect(res.exitCode).not.toBe(0);
    expect(res.stderr).toContain("config.oidcSessionCheckSeconds runs one replica only");
  });

  test("fails when autoscaling.enabled is true", () => {
    const res = template([...BASE_OIDC_ARGS, "--set", "autoscaling.enabled=true"]);
    expect(res.exitCode).not.toBe(0);
    expect(res.stderr).toContain("config.oidcSessionCheckSeconds runs one replica only");
  });

  test("renders OIDC_SESSION_CHECK_SECONDS in ConfigMap when replicaCount=1 and autoscaling=false", () => {
    const res = template([...BASE_OIDC_ARGS, "--set", "replicaCount=1", "--set", "autoscaling.enabled=false"]);
    expect(howItFailed(res)).toBe("");
    const docs = parseAllDocuments(res.stdout).map((d) => d.toJS() as { kind?: string; data?: Record<string, string> });
    const configMap = docs.find((d) => d?.kind === "ConfigMap");
    expect(configMap?.data?.OIDC_SESSION_CHECK_SECONDS).toBe("60");
  });
});
