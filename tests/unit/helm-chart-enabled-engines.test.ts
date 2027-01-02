// @requires helm
/**
 * The chart's `config.enabledEngines` (#4133): the engines this install uses, as a comma-separated text, written to
 * LIBREDB_ENABLED_PROVIDERS in the ConfigMap.
 *
 * Empty is the default and writes nothing, as does a text of commas and spaces alone, so an install that does not name
 * its engines renders as before. Otherwise the text is written as given: the server reads it and names the ids it does
 * not know, and the chart knows no engine. The ConfigMap's checksum rolls the pods to another list. An extraEnv entry of
 * the variable would win over the ConfigMap in silence, so the render fails for the two together, while the entry alone
 * keeps working.
 *
 * Exercises real `helm template` output, as helm-chart-providers-install.test.ts does.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse, parseAllDocuments, stringify } from "yaml";
import { howItFailed } from "../helpers/spawn-outcome";

const ROOT = join(import.meta.dir, "../..");
const CHART_DIR = join(ROOT, "charts/libredb-studio");
const RELEASE = "release-under-test";
const FULLNAME = `${RELEASE}-libredb-studio`;
const VARIABLE = "LIBREDB_ENABLED_PROVIDERS";
const SET = JSON.parse(readFileSync(join(import.meta.dir, "../fixtures/provider-install/set.json"), "utf8"));

// Words rather than hex, as helm-chart-agent.test.ts explains.
const BASE = ["--set", "secrets.jwtSecret=not-a-secret-helm-template-fixture-value"];
const LIST = "postgres, sqlite";
const ENGINES = ["--set-json", `config.enabledEngines=${JSON.stringify(LIST)}`];
const EXTRA_ENV = ["--set-json", `extraEnv=${JSON.stringify([{ name: VARIABLE, value: "redis" }])}`];

interface Container {
  name: string;
  env?: Array<{ name: string; value?: string }>;
  envFrom?: Array<{ configMapRef?: { name: string } }>;
}
interface Manifest {
  kind: string;
  metadata: { name: string };
  data?: Record<string, string>;
  spec?: {
    template?: {
      metadata: { annotations?: Record<string, string> };
      spec: { initContainers?: Container[]; containers: Container[] };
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
  const pod = docs.find((doc) => doc.kind === "Deployment" && doc.metadata.name === FULLNAME)?.spec?.template;
  const main = pod?.spec.containers[0];
  const configMap = main?.envFrom?.find((source) => source.configMapRef)?.configMapRef?.name;
  const data = docs.find((doc) => doc.kind === "ConfigMap" && doc.metadata.name === configMap)?.data;
  if (!pod || !main || !data) throw new Error("no Deployment with its ConfigMap found in rendered chart output");
  return { text: run.stdout, data, env: main.env ?? [], pod, annotations: pod.metadata.annotations ?? {} };
}

/** The render's stderr, which must say it failed. */
function refusal(args: string[]): string {
  const run = helmTemplate(args);
  expect(run.exitCode).not.toBe(0);
  return run.stderr;
}

const scratch = mkdtempSync(join(tmpdir(), "enabled-engines-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe("config.enabledEngines unset", () => {
  const bare = render();

  test("writes no variable", () => {
    expect(bare.data).not.toHaveProperty(VARIABLE);
    expect(bare.env.map((entry) => entry.name)).not.toContain(VARIABLE);
  });

  test.each([
    ["empty", ""],
    ["blank", "  "],
    ["commas and spaces alone", " , ,"],
    // What a values set from before the key carries, as an upgrade with --reuse-values does.
    ["removed", null],
  ])("renders the same manifests when it is %s", (_case, value) => {
    expect(render(["--set-json", `config.enabledEngines=${JSON.stringify(value)}`]).text).toBe(bare.text);
  });

  test("leaves an extraEnv entry of the variable working", () => {
    for (const args of [EXTRA_ENV, [...EXTRA_ENV, "--set-json", 'config.enabledEngines=" , "']]) {
      const rendered = render(args);
      expect(rendered.data).not.toHaveProperty(VARIABLE);
      expect(rendered.env).toContainEqual({ name: VARIABLE, value: "redis" });
    }
  });
});

describe("config.enabledEngines set", () => {
  const rendered = render(ENGINES);

  test("writes the text as given, in the ConfigMap alone", () => {
    expect(rendered.data[VARIABLE]).toBe(LIST);
    expect(rendered.env.map((entry) => entry.name)).not.toContain(VARIABLE);
  });

  // The server reads the text and names what it does not know, so the chart changes none of it.
  test.each(["7", "postgres: x", "POSTGRES", "postgres,\nsqlite"])("writes %j as it is typed", (text) => {
    expect(render(["--set-json", `config.enabledEngines=${JSON.stringify(text)}`]).data[VARIABLE]).toBe(text);
  });

  test("changes the ConfigMap's checksum and nothing else of the pod, so another list rolls the pods", () => {
    const other = render(["--set", "config.enabledEngines=redis"]);
    expect(other.data[VARIABLE]).toBe("redis");
    const { "checksum/config": before, ...annotations } = rendered.annotations;
    const { "checksum/config": after, ...otherAnnotations } = other.annotations;
    expect(before).toMatch(/^[0-9a-f]{64}$/);
    expect(after).toMatch(/^[0-9a-f]{64}$/);
    expect(after).not.toBe(before);
    expect(otherAnnotations).toEqual(annotations);
    expect(other.pod.spec).toEqual(rendered.pod.spec);
  });

  test.each([
    ["a value", { value: "redis" }],
    ["an empty value", { value: "" }],
    ["a value from elsewhere", { valueFrom: { secretKeyRef: { name: "engines", key: "list" } } }],
  ])("fails beside an extraEnv entry of the variable with %s, naming both and what to remove", (_case, entry) => {
    const beside = ["--set-json", `extraEnv=${JSON.stringify([{ name: VARIABLE, ...entry }])}`];
    expect(refusal([...ENGINES, ...beside])).toContain(
      `config.enabledEngines sets ${VARIABLE}, and extraEnv sets it too: remove the extraEnv entry, or leave config.enabledEngines empty`,
    );
  });

  test.each([
    ["a number", "7"],
    ["a list", '["postgres","sqlite"]'],
  ])("is refused by the schema as %s", (_case, value) => {
    expect(refusal(["--set-json", `config.enabledEngines=${value}`])).toContain("/config/enabledEngines");
  });
});

describe("config.enabledEngines beside other values", () => {
  test("is not compared with governance.allowedEngines", () => {
    const { data } = render([
      ...ENGINES,
      ...[
        "governance.enabled=true",
        "governance.allowedEngines=mysql",
        "authProvider=oidc",
        "config.oidcIssuer=https://auth.example.com/realms/libredb",
        "config.oidcRoleClaim=libredb_roles",
        "config.oidcUserRoles=user",
        "config.storageProvider=postgres",
        "config.storagePostgresSchema=studio",
        "secrets.existingSecret=studio-installer-secret",
      ].flatMap((pair) => ["--set", pair]),
    ]);
    expect(data[VARIABLE]).toBe(LIST);
    expect(data.GOVERNANCE_ALLOWED_ENGINES).toBe("mysql");
  });

  test("stands beside providers.install, whose init container takes none of it", () => {
    const { data, env, pod } = render([
      ...ENGINES,
      "--set",
      "providers.install.enabled=true",
      "--set-json",
      `providers.install.set=${JSON.stringify(SET)}`,
    ]);
    expect(data[VARIABLE]).toBe(LIST);
    expect(env.map((entry) => entry.name)).toContain("LIBREDB_PROVIDERS_DIR");
    const installer = pod.spec.initContainers?.find((container) => container.name === "install-providers");
    expect(installer?.env?.map((entry) => entry.name)).toEqual(["TMPDIR"]);
    expect(installer?.envFrom).toBeUndefined();
  });

  test("stands beside providers.screen", () => {
    const { data, env } = render([
      ...ENGINES,
      ...[
        "providers.screen.enabled=true",
        "config.storageProvider=postgres",
        "resources.limits.memory=1088Mi",
        "startupProbe.failureThreshold=90",
      ].flatMap((pair) => ["--set", pair]),
    ]);
    expect(data[VARIABLE]).toBe(LIST);
    expect(env).toContainEqual({ name: "LIBREDB_PROVIDER_INSTALL", value: "store" });
  });
});

describe("where an operator of the chart meets config.enabledEngines", () => {
  test("questions.yaml asks for it as a text, empty by default", () => {
    const form = parse(readFileSync(join(CHART_DIR, "questions.yaml"), "utf8")) as {
      questions: Array<{ variable: string; type: string; default?: unknown }>;
    };
    expect(form.questions.find((question) => question.variable === "config.enabledEngines")).toMatchObject({
      type: "string",
      default: "",
    });
  });

  test.each(["config/crd/bases", "bundle/manifests"])(
    "a LibreDBStudio passes it through the CRD of operator/%s",
    (directory) => {
      const crd = parse(
        readFileSync(join(ROOT, "operator", directory, "studio.libredb.org_libredbstudios.yaml"), "utf8"),
      ) as {
        spec: {
          versions: Array<{ schema: { openAPIV3Schema: { properties: { spec: Record<string, unknown> } } } }>;
        };
      };
      const spec = crd.spec.versions[0].schema.openAPIV3Schema.properties.spec;
      expect(spec["x-kubernetes-preserve-unknown-fields"]).toBe(true);
      expect(spec.properties).not.toHaveProperty("config");
    },
  );

  test("a LibreDBStudio's spec reaches the ConfigMap under the values the operator sets on every resource", () => {
    // helm-operator takes the spec as the chart's values and its own as --set-string (operator-openshift-watches.test.ts).
    const spec = join(scratch, "spec.yaml");
    writeFileSync(spec, stringify({ config: { enabledEngines: LIST } }));
    const [watch] = parse(readFileSync(join(ROOT, "operator/watches.yaml"), "utf8")) as Array<{
      overrideValues: Record<string, string>;
    }>;
    const { openshift } = parse(readFileSync(join(CHART_DIR, "values.yaml"), "utf8")) as {
      openshift: { consolePlugin: { image: string } };
    };
    const overrides = Object.entries(watch.overrideValues).flatMap(([key, value]) => [
      "--set-string",
      `${key}=${value.replace("$WATCH_NAMESPACE", "default").replace("$RELATED_IMAGE_PLUGIN", openshift.consolePlugin.image)}`,
    ]);
    expect(render(["-f", spec, ...overrides]).data[VARIABLE]).toBe(LIST);
  });
});
