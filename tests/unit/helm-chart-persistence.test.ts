// @requires helm
/**
 * Regression test for issue #137: a default Helm install
 * (persistence.enabled=false) must render a writable mount at /app/data so
 * the embedded "Sample (LibreDB)" connection can seed under
 * readOnlyRootFilesystem, instead of the pod silently keeping /app/data
 * unwritable. Exercises the real `helm template` output against the actual
 * chart - no reimplementation of the templating logic.
 *
 * Also the two storage modes that keep Studio's store in a file there, sqlite
 * and libredb: each turns the claim on by itself and writes its own path only.
 */
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { parseAllDocuments } from "yaml";
import { howItFailed } from "../helpers/spawn-outcome";

const CHART_DIR = join(import.meta.dir, "../../charts/libredb-studio");

interface VolumeMount {
  name: string;
  mountPath: string;
}

interface Volume {
  name: string;
  emptyDir?: Record<string, never>;
  persistentVolumeClaim?: { claimName: string };
}

interface RenderedDeployment {
  kind: string;
  spec: {
    template: {
      spec: {
        containers: Array<{ volumeMounts: VolumeMount[] }>;
        volumes: Volume[];
      };
    };
  };
}

interface RenderedManifest {
  kind: string;
  metadata: { name: string };
  data?: Record<string, string>;
}

function renderDocs(extraArgs: string[] = []): RenderedManifest[] {
  const run = Bun.spawnSync(["helm", "template", "release-under-test", CHART_DIR, ...extraArgs], {
    stdout: "pipe",
    stderr: "pipe",
  });
  if (run.exitCode !== 0) {
    throw new Error(`helm template ${howItFailed(run)}: ${run.stderr.toString()}`);
  }
  return parseAllDocuments(run.stdout.toString())
    .map((doc) => doc.toJSON() as RenderedManifest)
    .filter((doc) => doc != null);
}

function renderDeployment(extraArgs: string[] = []): RenderedDeployment {
  const deployment = renderDocs(extraArgs).find((doc) => doc.kind === "Deployment");
  if (!deployment) throw new Error("no Deployment manifest found in rendered chart output");
  return deployment as unknown as RenderedDeployment;
}

/** The STORAGE_* lines of the rendered ConfigMap. */
function storageVariables(docs: RenderedManifest[]): Record<string, string> {
  const configMap = docs.find((doc) => doc.kind === "ConfigMap" && doc.metadata.name.endsWith("-config"));
  if (!configMap) throw new Error("no ConfigMap manifest found in rendered chart output");
  return Object.fromEntries(Object.entries(configMap.data ?? {}).filter(([name]) => name.startsWith("STORAGE_")));
}

describe("charts/libredb-studio Deployment /app/data mount (#137)", () => {
  test("default install (persistence.enabled=false) mounts a writable emptyDir at /app/data", () => {
    const podSpec = renderDeployment().spec.template.spec;

    const dataMount = podSpec.containers[0].volumeMounts.find((m) => m.name === "data");
    expect(dataMount).toBeDefined();
    expect(dataMount?.mountPath).toBe("/app/data");

    const dataVolume = podSpec.volumes.find((v) => v.name === "data");
    expect(dataVolume).toBeDefined();
    expect(dataVolume?.emptyDir).toBeDefined();
    expect(dataVolume?.persistentVolumeClaim).toBeUndefined();
  });

  test("persistence.enabled=true still mounts the PVC at /app/data (no regression)", () => {
    const podSpec = renderDeployment(["--set", "persistence.enabled=true"]).spec.template.spec;

    const dataVolume = podSpec.volumes.find((v) => v.name === "data");
    expect(dataVolume).toBeDefined();
    expect(dataVolume?.persistentVolumeClaim).toBeDefined();
    expect(dataVolume?.emptyDir).toBeUndefined();
  });
});

describe("charts/libredb-studio storage in a file on /app/data", () => {
  const FILE_STORES = [
    {
      provider: "sqlite",
      value: "storageSqlitePath",
      variable: "STORAGE_SQLITE_PATH",
      path: "/app/data/libredb-storage.db",
    },
    {
      provider: "libredb",
      value: "storageLibredbPath",
      variable: "STORAGE_LIBREDB_PATH",
      path: "/app/data/libredb-storage.libredb",
    },
  ];

  test.each(FILE_STORES)("$provider claims a volume with persistence.enabled left off", ({ provider }) => {
    const args = ["--set", `config.storageProvider=${provider}`];
    expect(renderDocs(args).filter((doc) => doc.kind === "PersistentVolumeClaim")).toHaveLength(1);
    const dataVolume = renderDeployment(args).spec.template.spec.volumes.find((v) => v.name === "data");
    expect(dataVolume?.persistentVolumeClaim).toBeDefined();
  });

  test.each(FILE_STORES)("$provider writes $variable and no other path", ({ provider, value, variable, path }) => {
    const args = ["--set", `config.storageProvider=${provider}`];
    expect(storageVariables(renderDocs(args))).toEqual({ STORAGE_PROVIDER: provider, [variable]: path });
    const moved = [...args, "--set", `config.${value}=/app/data/moved.file`];
    expect(storageVariables(renderDocs(moved))[variable]).toBe("/app/data/moved.file");
  });

  test("the default storage writes neither path", () => {
    expect(storageVariables(renderDocs())).toEqual({ STORAGE_PROVIDER: "local" });
  });
});
