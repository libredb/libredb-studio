// @requires helm
/**
 * The chart's `providers.install` block (#3538): an init container that installs a provider set from the npm
 * registry into an emptyDir, which the server reads as its operator providers directory.
 *
 * Off by default, so a default render has no init container, volume, ConfigMap, annotation or variable of it.
 * Enabled, a ConfigMap carries the set (and the grants, when given), the init container runs the image's own
 * `libredb-studio providers install` with a read-only root and no capability, and the server reads
 * `/providers/set-<digest>` read-only, the digest being the installer's own: sha256 over the set's JSON with its keys
 * sorted at every level and no whitespace. A values set that cannot work fails the render and names the value.
 *
 * Exercises real `helm template` output, as helm-chart-mcp.test.ts does.
 */
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseAllDocuments } from "yaml";
import { howItFailed } from "../helpers/spawn-outcome";

const CHART_DIR = join(import.meta.dir, "../../charts/libredb-studio");
const RELEASE = "release-under-test";
const FULLNAME = `${RELEASE}-libredb-studio`;
const SET = JSON.parse(readFileSync(join(import.meta.dir, "../fixtures/provider-install/set.json"), "utf8"));
const GRANTS = [
  {
    name: "@libredb/provider-redis",
    version: "0.1.4",
    digest: "sha256-fixture",
    engine: "redis",
    grants: { exampleClaim: true },
  },
];

// Words rather than hex, as helm-chart-agent.test.ts explains: a scanner cannot tell a fixture from a credential by
// its entropy. An image after 2.0.0, the last release whose image has no `providers install`.
const BASE = ["--set", "secrets.jwtSecret=not-a-secret-helm-template-fixture-value", "--set", "image.tag=2.1.0"];
const ENABLED = [
  "--set",
  "providers.install.enabled=true",
  "--set-json",
  `providers.install.set=${JSON.stringify(SET)}`,
];

interface EnvVar {
  name: string;
  value?: string;
}
interface Mount {
  name: string;
  mountPath: string;
  readOnly?: boolean;
}
interface Container {
  name: string;
  image: string;
  imagePullPolicy?: string;
  command?: string[];
  args?: string[];
  env?: EnvVar[];
  envFrom?: unknown[];
  securityContext?: Record<string, unknown>;
  resources?: Record<string, Record<string, string>>;
  volumeMounts?: Mount[];
}
interface Volume {
  name: string;
  emptyDir?: { sizeLimit?: string };
  configMap?: { name: string };
}
interface Manifest {
  kind: string;
  metadata: { name: string };
  data?: Record<string, string>;
  spec?: {
    egress?: Array<{ ports?: Array<{ port: number }>; to?: unknown[] }>;
    template?: {
      metadata: { annotations?: Record<string, string> };
      spec: { initContainers?: Container[]; containers: Container[]; volumes?: Volume[] };
    };
  };
}

function helmTemplate(args: string[]): { exitCode: number | null; stdout: string; stderr: string } {
  const run = Bun.spawnSync(["helm", "template", RELEASE, CHART_DIR, ...BASE, ...args], {
    stdout: "pipe",
    stderr: "pipe",
  });
  return { exitCode: run.exitCode, stdout: run.stdout.toString(), stderr: run.stderr.toString() };
}

function render(args: string[] = []) {
  const run = helmTemplate(args);
  if (run.exitCode !== 0) throw new Error(`helm template ${howItFailed(run)}: ${run.stderr}`);
  const docs = parseAllDocuments(run.stdout)
    .map((doc) => doc.toJSON() as Manifest)
    .filter(Boolean);
  const deployment = docs.find((doc) => doc.kind === "Deployment" && doc.metadata.name === FULLNAME);
  if (!deployment?.spec?.template) throw new Error("no Deployment manifest found in rendered chart output");
  const pod = deployment.spec.template;
  return {
    docs,
    pod,
    annotations: pod.metadata.annotations ?? {},
    initContainers: pod.spec.initContainers ?? [],
    main: pod.spec.containers[0],
    volumes: pod.spec.volumes ?? [],
    setConfigMap: docs.find((doc) => doc.kind === "ConfigMap" && doc.metadata.name === `${FULLNAME}-provider-set`),
  };
}

/** The value with its keys sorted at every level, the form the installer takes the set's digest over. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value === null || typeof value !== "object") return value;
  const record = value as Record<string, unknown>;
  return Object.fromEntries(
    Object.keys(record)
      .sort()
      .map((key) => [key, canonical(record[key])]),
  );
}

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const DIGEST = sha256(JSON.stringify(canonical(SET)));
const OUT = `/providers/set-${DIGEST}`;

describe("a default render", () => {
  test("has no installer, providers volume, set ConfigMap, annotation or LIBREDB_PROVIDERS_DIR", () => {
    const rendered = render();
    expect(rendered.initContainers.map((container) => container.name)).not.toContain("install-providers");
    expect(rendered.volumes.map((volume) => volume.name)).not.toContain("providers");
    expect(rendered.volumes.map((volume) => volume.name)).not.toContain("provider-set");
    expect(rendered.main.volumeMounts?.map((mount) => mount.name)).not.toContain("providers");
    expect(rendered.main.env?.map((entry) => entry.name)).not.toContain("LIBREDB_PROVIDERS_DIR");
    expect(rendered.setConfigMap).toBeUndefined();
    expect(Object.keys(rendered.annotations)).not.toContain("checksum/provider-set");
  });
});

describe("an enabled render", () => {
  const rendered = render(ENABLED);
  const installer = rendered.initContainers.find((container) => container.name === "install-providers");

  test("writes the set into the ConfigMap as its digest's own bytes, and no grants file without grants", () => {
    const data = rendered.setConfigMap?.data ?? {};
    expect(Object.keys(data)).toEqual(["set.json"]);
    expect(JSON.parse(data["set.json"])).toEqual(SET);
    expect(sha256(data["set.json"])).toBe(DIGEST);
  });

  test("runs the image's install command into the digest-named directory it owns, so a restart installs again", () => {
    expect(installer?.image).toBe(rendered.main.image);
    expect(installer?.imagePullPolicy).toBe(rendered.main.imagePullPolicy);
    expect(installer?.command).toEqual([
      "libredb-studio",
      "providers",
      "install",
      "--set",
      "/etc/libredb-providers/set.json",
      "--out",
      OUT,
      "--owned-out",
    ]);
    expect(installer?.args).toBeUndefined();
  });

  test("takes only TMPDIR on the emptyDir, and none of the server's environment", () => {
    expect(installer?.env).toEqual([{ name: "TMPDIR", value: "/providers" }]);
    expect(installer?.envFrom).toBeUndefined();
  });

  test("runs non-root with a read-only root filesystem and every capability dropped", () => {
    expect(installer?.securityContext).toEqual({
      allowPrivilegeEscalation: false,
      readOnlyRootFilesystem: true,
      runAsNonRoot: true,
      capabilities: { drop: ["ALL"] },
    });
  });

  test("requests the 10-package cgroup peak and limits at 1.5 times the 38-package one, each rounded up to 64Mi", () => {
    expect(installer?.resources).toEqual({ requests: { cpu: "100m", memory: "320Mi" }, limits: { memory: "640Mi" } });
  });

  test("mounts the emptyDir read-write and the set read-only", () => {
    expect(installer?.volumeMounts).toEqual([
      { name: "providers", mountPath: "/providers" },
      { name: "provider-set", mountPath: "/etc/libredb-providers", readOnly: true },
    ]);
  });

  test("gives the server the directory read-only and names it in LIBREDB_PROVIDERS_DIR", () => {
    expect(rendered.main.volumeMounts).toContainEqual({ name: "providers", mountPath: "/providers", readOnly: true });
    expect(rendered.main.env).toContainEqual({ name: "LIBREDB_PROVIDERS_DIR", value: OUT });
  });

  test("backs /providers with a size-limited emptyDir and the set with the ConfigMap", () => {
    expect(rendered.volumes).toContainEqual({ name: "providers", emptyDir: { sizeLimit: "128Mi" } });
    expect(rendered.volumes).toContainEqual({ name: "provider-set", configMap: { name: `${FULLNAME}-provider-set` } });
  });

  test("annotates the pod with the set's checksum, so another set rolls the pods into another directory", () => {
    const other = structuredClone(SET);
    other.packages[1].version = "0.1.5";
    const changed = render([
      "--set",
      "providers.install.enabled=true",
      "--set-json",
      `providers.install.set=${JSON.stringify(other)}`,
    ]);
    expect(rendered.annotations["checksum/provider-set"]).toMatch(/^[0-9a-f]{64}$/);
    expect(changed.annotations["checksum/provider-set"]).not.toBe(rendered.annotations["checksum/provider-set"]);
    const otherOut = `/providers/set-${sha256(JSON.stringify(canonical(other)))}`;
    expect(changed.main.env).toContainEqual({ name: "LIBREDB_PROVIDERS_DIR", value: otherOut });
  });

  test("takes sizeLimit and resources from the values", () => {
    const tuned = render([
      ...ENABLED,
      "--set",
      "providers.install.sizeLimit=1Gi",
      "--set",
      "providers.install.resources.limits.memory=768Mi",
    ]);
    expect(tuned.volumes).toContainEqual({ name: "providers", emptyDir: { sizeLimit: "1Gi" } });
    const tunedInstaller = tuned.initContainers.find((container) => container.name === "install-providers");
    expect(tunedInstaller?.resources?.limits).toEqual({ memory: "768Mi" });
  });

  test("runs after the permission fix when both are on", () => {
    const both = render([...ENABLED, "--set", "persistence.enabled=true", "--set", "persistence.fixPermissions=true"]);
    expect(both.initContainers.map((container) => container.name)).toEqual([
      "fix-data-permissions",
      "install-providers",
    ]);
  });

  test("leaves the NetworkPolicy's 443 egress, open to every address, as the registry read's route", () => {
    const policy = render([...ENABLED, "--set", "networkPolicy.enabled=true"]).docs.find(
      (doc) => doc.kind === "NetworkPolicy",
    );
    const https = policy?.spec?.egress?.find((rule) => rule.ports?.some((port) => port.port === 443));
    expect(https).toBeDefined();
    expect(https?.to).toBeUndefined();
  });
});

describe("an enabled render with grants", () => {
  const rendered = render([...ENABLED, "--set-json", `providers.install.grants=${JSON.stringify(GRANTS)}`]);
  const installer = rendered.initContainers.find((container) => container.name === "install-providers");

  test("writes grants.json beside set.json", () => {
    const data = rendered.setConfigMap?.data ?? {};
    expect(Object.keys(data).sort()).toEqual(["grants.json", "set.json"]);
    expect(JSON.parse(data["grants.json"])).toEqual(GRANTS);
  });

  test("passes the grants file to the installer", () => {
    expect(installer?.command?.slice(-3)).toEqual(["--grants", "/etc/libredb-providers/grants.json", "--owned-out"]);
  });

  test("keeps the directory's digest the set's alone", () => {
    expect(rendered.main.env).toContainEqual({ name: "LIBREDB_PROVIDERS_DIR", value: OUT });
  });
});

describe("an enabled render that cannot work", () => {
  test("fails with no set and names the value", () => {
    const run = helmTemplate(["--set", "providers.install.enabled=true"]);
    expect(run.exitCode).not.toBe(0);
    expect(run.stderr).toContain("providers.install.set");
  });

  test("fails with a set that names no package", () => {
    const empty = { ...SET, packages: [] };
    const run = helmTemplate([
      "--set",
      "providers.install.enabled=true",
      "--set-json",
      `providers.install.set=${JSON.stringify(empty)}`,
    ]);
    expect(run.exitCode).not.toBe(0);
    expect(run.stderr).toContain("providers.install.set");
  });

  test("fails with an extraEnv LIBREDB_PROVIDERS_DIR and names it", () => {
    const run = helmTemplate([
      ...ENABLED,
      "--set",
      "extraEnv[0].name=LIBREDB_PROVIDERS_DIR",
      "--set",
      "extraEnv[0].value=/elsewhere",
    ]);
    expect(run.exitCode).not.toBe(0);
    expect(run.stderr).toContain("LIBREDB_PROVIDERS_DIR");
  });

  test.each(["2.0.0", "1.3.0", "v2.0.0", "2.0.0-rc.1"])(
    "fails with image.tag %s, which has no install command",
    (tag) => {
      const run = helmTemplate([...ENABLED, "--set", `image.tag=${tag}`]);
      expect(run.exitCode).not.toBe(0);
      expect(run.stderr).toContain(`image.tag is ${tag}`);
    },
  );

  test("accepts a tag it cannot compare", () => {
    const run = helmTemplate([...ENABLED, "--set", "image.tag=latest"]);
    expect(run.exitCode).toBe(0);
  });

  test("is refused by the schema for a key the block does not have", () => {
    const run = helmTemplate([...ENABLED, "--set", "providers.install.registry=https://example.invalid/"]);
    expect(run.exitCode).not.toBe(0);
    expect(run.stderr).toContain("registry");
  });
});
