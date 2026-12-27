// @requires helm
/**
 * The chart's `providers.screen` block (#3539): the admin screen's store mode, `LIBREDB_PROVIDER_INSTALL=store`, in
 * which the server keeps the provider set in its store and installs it into an emptyDir at every boot, running the
 * installer as a child inside Studio's own container.
 *
 * Off by default, so a default render has no variable, volume, ConfigMap or annotation of it. Enabled, Studio's
 * container gets the switch, the install directory `/providers` on a size-limited emptyDir it may write, the data
 * persistence the restart cost reads, and, with grants, the grants file from a ConfigMap of its own whose checksum
 * rolls the pods. Resources and probes are never raised by the chart: a values set whose memory limit or startup
 * budget the measured install does not fit in fails the render, as does every values set the boot would refuse.
 *
 * Exercises real `helm template` output, as helm-chart-providers-install.test.ts does.
 */
import { describe, expect, test } from "bun:test";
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

/** The measured floors (docs/HELM_CHART.md, "17. Provider install screen"). */
const MEMORY_FLOOR = "1088Mi";
const MEMORY_BELOW_FLOOR = "1087Mi";
const STARTUP_FLOOR_SECONDS = 180;

// Words rather than hex, as helm-chart-agent.test.ts explains. An image after 2.0.0, the last release that does not
// read LIBREDB_PROVIDER_INSTALL.
const BASE = ["--set", "secrets.jwtSecret=not-a-secret-helm-template-fixture-value", "--set", "image.tag=2.1.0"];
/** The screen on, with a server store, the measured memory floor and a startup budget of 90 x 2 s. */
const ENABLED = [
  "--set",
  "providers.screen.enabled=true",
  "--set",
  "config.storageProvider=postgres",
  "--set",
  `resources.limits.memory=${MEMORY_FLOOR}`,
  "--set",
  `startupProbe.failureThreshold=${STARTUP_FLOOR_SECONDS / 2}`,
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
  env?: EnvVar[];
  resources?: Record<string, Record<string, string>>;
  startupProbe?: { failureThreshold?: number; periodSeconds?: number };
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
  const main = pod.spec.containers[0];
  return {
    docs,
    annotations: pod.metadata.annotations ?? {},
    initContainers: pod.spec.initContainers ?? [],
    main,
    env: main.env ?? [],
    volumes: pod.spec.volumes ?? [],
    grantsConfigMap: docs.find(
      (doc) => doc.kind === "ConfigMap" && doc.metadata.name === `${FULLNAME}-provider-grants`,
    ),
  };
}

/** The render's stderr, which must say it failed. */
function refusal(args: string[]): string {
  const run = helmTemplate(args);
  expect(run.exitCode).not.toBe(0);
  return run.stderr;
}

const SCREEN_VARIABLES = [
  "LIBREDB_PROVIDER_INSTALL",
  "LIBREDB_PROVIDER_INSTALL_DIR",
  "LIBREDB_PROVIDER_GRANTS_FILE",
  "LIBREDB_DATA_PERSISTENCE",
];

describe("a default render", () => {
  test("has no screen variable, providers volume, grants ConfigMap or grants annotation", () => {
    const rendered = render();
    const names = rendered.env.map((entry) => entry.name);
    for (const name of SCREEN_VARIABLES) expect(names).not.toContain(name);
    expect(rendered.volumes.map((volume) => volume.name)).not.toContain("providers");
    expect(rendered.volumes.map((volume) => volume.name)).not.toContain("provider-grants");
    expect(rendered.grantsConfigMap).toBeUndefined();
    expect(Object.keys(rendered.annotations)).not.toContain("checksum/provider-grants");
  });
});

describe("an enabled render", () => {
  const rendered = render(ENABLED);

  test("turns store mode on and names /providers as the install directory", () => {
    expect(rendered.env).toContainEqual({ name: "LIBREDB_PROVIDER_INSTALL", value: "store" });
    expect(rendered.env).toContainEqual({ name: "LIBREDB_PROVIDER_INSTALL_DIR", value: "/providers" });
  });

  test("declares the data directory ephemeral while /app/data is an emptyDir", () => {
    expect(rendered.env).toContainEqual({ name: "LIBREDB_DATA_PERSISTENCE", value: "ephemeral" });
  });

  test("writes no grants file, operator directory or init container", () => {
    const names = rendered.env.map((entry) => entry.name);
    expect(names).not.toContain("LIBREDB_PROVIDER_GRANTS_FILE");
    expect(names).not.toContain("LIBREDB_PROVIDERS_DIR");
    expect(rendered.initContainers.map((container) => container.name)).not.toContain("install-providers");
    expect(rendered.grantsConfigMap).toBeUndefined();
    expect(Object.keys(rendered.annotations)).not.toContain("checksum/provider-grants");
  });

  test("mounts /providers read-write in Studio's container, on an emptyDir of the measured size", () => {
    expect(rendered.main.volumeMounts).toContainEqual({ name: "providers", mountPath: "/providers" });
    expect(rendered.volumes).toContainEqual({ name: "providers", emptyDir: { sizeLimit: "64Mi" } });
  });

  test("takes the emptyDir's size from the values", () => {
    const tuned = render([...ENABLED, "--set", "providers.screen.directory.sizeLimit=1Gi"]);
    expect(tuned.volumes).toContainEqual({ name: "providers", emptyDir: { sizeLimit: "1Gi" } });
  });

  test("renders the resources and the startup probe as the values give them, never raised", () => {
    expect(rendered.main.resources).toEqual({
      requests: { cpu: "100m", memory: "384Mi" },
      limits: { memory: MEMORY_FLOOR },
    });
    expect(rendered.main.startupProbe?.failureThreshold).toBe(STARTUP_FLOOR_SECONDS / 2);
    expect(rendered.main.startupProbe?.periodSeconds).toBe(2);
  });

  test("declares the data directory persistent on a claim, and with sqlite or libredb storage, which claims one", () => {
    const claimed = render([...ENABLED, "--set", "persistence.enabled=true"]);
    expect(claimed.env).toContainEqual({ name: "LIBREDB_DATA_PERSISTENCE", value: "persistent" });
    for (const provider of ["sqlite", "libredb"]) {
      const stored = render([...ENABLED, "--set", `config.storageProvider=${provider}`]);
      expect(stored.env).toContainEqual({ name: "LIBREDB_DATA_PERSISTENCE", value: "persistent" });
    }
  });

  test("accepts local storage that the bundled PostgreSQL turns into postgres", () => {
    const bundled = render([...ENABLED, "--set", "config.storageProvider=local", "--set", "postgresql.enabled=true"]);
    expect(bundled.env).toContainEqual({ name: "LIBREDB_PROVIDER_INSTALL", value: "store" });
  });
});

describe("an enabled render with grants", () => {
  const args = [...ENABLED, "--set-json", `providers.screen.grants=${JSON.stringify(GRANTS)}`];
  const rendered = render(args);

  test("writes the grants into a ConfigMap of their own", () => {
    expect(Object.keys(rendered.grantsConfigMap?.data ?? {})).toEqual(["grants.json"]);
    expect(JSON.parse(rendered.grantsConfigMap?.data?.["grants.json"] ?? "null")).toEqual(GRANTS);
  });

  test("mounts it read-only and names the file in LIBREDB_PROVIDER_GRANTS_FILE", () => {
    expect(rendered.volumes).toContainEqual({
      name: "provider-grants",
      configMap: { name: `${FULLNAME}-provider-grants` },
    });
    expect(rendered.main.volumeMounts).toContainEqual({
      name: "provider-grants",
      mountPath: "/etc/libredb-provider-grants",
      readOnly: true,
    });
    expect(rendered.env).toContainEqual({
      name: "LIBREDB_PROVIDER_GRANTS_FILE",
      value: "/etc/libredb-provider-grants/grants.json",
    });
  });

  test("annotates the pod with the grants' checksum, so a grants change rolls the pods", () => {
    const other = structuredClone(GRANTS);
    other[0].grants.exampleClaim = false;
    const changed = render([...ENABLED, "--set-json", `providers.screen.grants=${JSON.stringify(other)}`]);
    expect(rendered.annotations["checksum/provider-grants"]).toMatch(/^[0-9a-f]{64}$/);
    expect(changed.annotations["checksum/provider-grants"]).not.toBe(rendered.annotations["checksum/provider-grants"]);
  });
});

describe("the render fails, naming the value", () => {
  test("for local storage, which keeps no server store", () => {
    expect(refusal([...ENABLED, "--set", "config.storageProvider=local"])).toContain(
      'providers.screen.enabled keeps the provider set in Studio\'s server store, and the effective config.storageProvider is "local", which keeps none: set config.storageProvider to sqlite, libredb or postgres, or postgresql.enabled=true, or turn providers.screen.enabled off',
    );
  });

  test("beside providers.install", () => {
    const install = [
      "--set",
      "providers.install.enabled=true",
      "--set-json",
      `providers.install.set=${JSON.stringify(SET)}`,
    ];
    expect(refusal([...ENABLED, ...install])).toContain(
      "providers.screen.enabled refuses providers.install.enabled: the screen keeps the provider set in the server store and providers.install keeps it in values, and the server takes its set from one place; turn one of the two off",
    );
  });

  test("under governance", () => {
    expect(refusal([...ENABLED, "--set", "governance.enabled=true"])).toContain(
      "providers.screen.enabled refuses governance.enabled: under governance the provider set comes from values, never from the admin screen; use providers.install, or turn one of the two off",
    );
  });

  test("for an extraEnv LIBREDB_PROVIDERS_DIR with the screen on, and not with it off", () => {
    const entry = ["--set", "extraEnv[0].name=LIBREDB_PROVIDERS_DIR", "--set", "extraEnv[0].value=/opt/providers"];
    expect(refusal([...ENABLED, ...entry])).toContain(
      "providers.screen.enabled refuses extraEnv entry LIBREDB_PROVIDERS_DIR: the operator providers directory comes from the admin screen or from values, never both; remove the entry, or turn providers.screen.enabled off",
    );
    expect(render(entry).env).toContainEqual({ name: "LIBREDB_PROVIDERS_DIR", value: "/opt/providers" });
  });

  test("for an extraEnv LIBREDB_DATA_PERSISTENCE with the screen on, and not with it off", () => {
    const entry = ["--set", "extraEnv[0].name=LIBREDB_DATA_PERSISTENCE", "--set", "extraEnv[0].value=persistent"];
    expect(refusal([...ENABLED, ...entry])).toContain(
      "providers.screen.enabled writes LIBREDB_DATA_PERSISTENCE from the persistence values, and extraEnv sets it too: remove the extraEnv entry",
    );
    expect(render(entry).env).toContainEqual({ name: "LIBREDB_DATA_PERSISTENCE", value: "persistent" });
  });

  for (const name of ["LIBREDB_PROVIDER_INSTALL", "LIBREDB_PROVIDER_INSTALL_DIR", "LIBREDB_PROVIDER_GRANTS_FILE"]) {
    test(`for an extraEnv ${name}, with the screen on or off`, () => {
      const entry = ["--set", `extraEnv[0].name=${name}`, "--set", "extraEnv[0].value=store"];
      const message = `extraEnv entry ${name} is written by providers.screen: set providers.screen.enabled (and providers.screen.grants) instead, and remove the extraEnv entry`;
      expect(refusal(entry)).toContain(message);
      expect(refusal([...ENABLED, ...entry])).toContain(message);
    });
  }

  test("for an extraEnv LIBREDB_PROVIDER_INSTALLER, with the screen on or off", () => {
    const entry = ["--set", "extraEnv[0].name=LIBREDB_PROVIDER_INSTALLER", "--set", "extraEnv[0].value=/tmp/x.mjs"];
    const message =
      "extraEnv entry LIBREDB_PROVIDER_INSTALLER is the image's own: it names the installer the image ships, and Studio's launchers refuse it from anyone else; remove the entry";
    expect(refusal(entry)).toContain(message);
    expect(refusal([...ENABLED, ...entry])).toContain(message);
  });

  for (const tag of ["2.0.0", "v2.0.0", "1.3.0", "2.0.0-rc.1"]) {
    test(`for image tag ${tag}, which does not read LIBREDB_PROVIDER_INSTALL`, () => {
      expect(refusal([...ENABLED, "--set", `image.tag=${tag}`])).toContain(
        `providers.screen.enabled needs an application image after 2.0.0, and image.tag is ${tag}: release 2.0.0 and earlier do not read LIBREDB_PROVIDER_INSTALL, so the screen would stay read-only; set image.tag to a later release`,
      );
    });
  }

  for (const tag of ["2.0.1", "latest", "main"]) {
    test(`not for image tag ${tag}`, () => {
      expect(render([...ENABLED, "--set", `image.tag=${tag}`]).env).toContainEqual({
        name: "LIBREDB_PROVIDER_INSTALL",
        value: "store",
      });
    });
  }

  test("for a memory limit below the measured floor, the default one included", () => {
    const message = (limit: string) =>
      `providers.screen.enabled runs the provider installer inside Studio's container at every pod start and at every plan, so resources.limits.memory must be at least ${MEMORY_FLOOR}, not ${limit} (docs/HELM_CHART.md, "17. Provider install screen")`;
    expect(refusal([...ENABLED, "--set", `resources.limits.memory=${MEMORY_BELOW_FLOOR}`])).toContain(
      message(MEMORY_BELOW_FLOOR),
    );
    expect(refusal([...ENABLED, "--set", "resources.limits.memory=512Mi"])).toContain(message("512Mi"));
    expect(refusal([...ENABLED, "--set", "resources.limits.memory=1Gi"])).toContain(message("1Gi"));
    expect(refusal([...ENABLED, "--set", "resources.limits.memory=1M"])).toContain(message("1M"));
  });

  test("not for a memory limit at or above the floor in any unit, one it cannot parse, or none", () => {
    for (const limit of [MEMORY_FLOOR, "2Gi", "2G", "4294967296", "1Ti"]) {
      const tuned = render([...ENABLED, "--set-string", `resources.limits.memory=${limit}`]);
      expect(tuned.main.resources?.limits?.memory).toBe(limit);
    }
    expect(render([...ENABLED, "--set", "resources.limits.memory=1.5Gi"]).main.resources?.limits?.memory).toBe("1.5Gi");
    expect(render([...ENABLED, "--set", "resources.limits=null"]).main.resources?.limits).toBeUndefined();
  });

  test("for a startup budget below the floor, the default one included", () => {
    const message = (budget: number) =>
      `providers.screen.enabled installs the provider set before the server answers, for up to 120 s, so startupProbe.failureThreshold times startupProbe.periodSeconds must be at least ${STARTUP_FLOOR_SECONDS}, not ${budget}`;
    expect(refusal([...ENABLED, "--set", `startupProbe.failureThreshold=${STARTUP_FLOOR_SECONDS / 2 - 1}`])).toContain(
      message(STARTUP_FLOOR_SECONDS - 2),
    );
    expect(refusal([...ENABLED, "--set", "startupProbe.failureThreshold=30"])).toContain(message(60));
  });

  test("for no startup probe, which leaves a slow boot to the liveness probe", () => {
    expect(refusal([...ENABLED, "--set", "startupProbe=null"])).toContain(
      `providers.screen.enabled needs a startupProbe: the boot installs the provider set before the server answers, for up to 120 s, and without one the liveness probe restarts a slow boot; set startupProbe with failureThreshold times periodSeconds of at least ${STARTUP_FLOOR_SECONDS}`,
    );
  });

  test("not for a startup budget at the floor from another period", () => {
    const tuned = render([
      ...ENABLED,
      "--set",
      "startupProbe.periodSeconds=10",
      "--set",
      `startupProbe.failureThreshold=${STARTUP_FLOOR_SECONDS / 10}`,
    ]);
    expect(tuned.main.startupProbe?.failureThreshold).toBe(STARTUP_FLOOR_SECONDS / 10);
  });

  test("for a key the schema does not know, a bad size and a string switch", () => {
    expect(refusal([...ENABLED, "--set", "providers.screen.directory.existingClaim=claim"])).toContain("existingClaim");
    expect(refusal([...ENABLED, "--set", "providers.screen.directory.sizeLimit=lots"])).toContain("sizeLimit");
    expect(refusal(["--set", "providers.screen.enabled=yes"])).toContain("enabled");
  });
});
