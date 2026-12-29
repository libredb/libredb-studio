/**
 * The list of settings (src/lib/settings/definitions.ts) against `.env.example`, the file every variable of the server
 * is documented in: both ways, so neither can gain a name the other does not hold.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { SAMPLE_ORDER } from "@/lib/seed/samples";
import { samplePathVariable, sampleSwitchVariable } from "@/lib/seed/sample-names";
import { type SettingDefinition, SETTINGS } from "@/lib/settings/definitions";

const ROOT = path.resolve(import.meta.dir, "../../../..");

/** The variables `.env.example` documents that no Studio server reads, each with who does. */
const NOT_THE_SERVERS: Record<string, string> = {
  DEV_ALLOWED_ORIGINS: "read by next.config.ts for the development server only",
  MY_DB_PASSWORD: "an example of a name a seed file refers to, chosen by whoever writes that file",
  DISCOVERY_OUTPUT: "read by the platform discovery exporter, a process of its own",
  DISCOVERY_NETWORK: "read by the platform discovery exporter, a process of its own",
  DISCOVERY_INTERVAL_MS: "read by the platform discovery exporter, a process of its own",
  DISCOVERY_EXCLUDE: "read by the platform discovery exporter, a process of its own",
  DISCOVERY_FILE_UID: "read by the platform discovery exporter, a process of its own",
  DISCOVERY_FILE_GID: "read by the platform discovery exporter, a process of its own",
  DOCKER_SOCKET: "read by the platform discovery exporter, a process of its own",
  DISCOVERY_ONCE: "read by the platform discovery exporter, a process of its own",
  KUBERNETES_DISCOVERY_NAMESPACES: "read by the Kubernetes discovery exporter, a process of its own",
  KUBERNETES_DISCOVERY_EXPORT_SECRET: "read by the Kubernetes discovery exporter, a process of its own",
  KUBERNETES_DISCOVERY_KINDS: "read by the Kubernetes discovery exporter, a process of its own",
  KUBERNETES_DISCOVERY_INTERVAL_MS: "read by the Kubernetes discovery exporter, a process of its own",
  KUBERNETES_DISCOVERY_API_URL: "read by the Kubernetes discovery exporter, a process of its own",
  KUBERNETES_DISCOVERY_TOKEN_PATH: "read by the Kubernetes discovery exporter, a process of its own",
  KUBERNETES_DISCOVERY_CA_PATH: "read by the Kubernetes discovery exporter, a process of its own",
  KUBERNETES_DISCOVERY_ONCE: "read by the Kubernetes discovery exporter, a process of its own",
};

/** The names `.env.example` assigns on a line of its own, commented out or not. */
function documentedNames(): Set<string> {
  const names = readFileSync(path.join(ROOT, ".env.example"), "utf8")
    .split(/\r?\n/)
    .flatMap((line) => /^[#\s]*([A-Z][A-Z0-9_]*)=/.exec(line)?.[1] ?? []);
  return new Set(names);
}

/** The variables the manifests of the bundled provider packages declare. */
function declaredByPackages(): string[] {
  const packages = path.join(ROOT, "distribution/bundled/node_modules/@libredb");
  return readdirSync(packages).flatMap((name) => {
    const manifest = JSON.parse(readFileSync(path.join(packages, name, "libredb-provider.json"), "utf8")) as {
      runtime: { env?: { name: string }[] };
    };
    return (manifest.runtime.env ?? []).map((declared) => declared.name);
  });
}

const DOCUMENTED = documentedNames();
const PACKAGES = new Set(declaredByPackages());
const SAMPLES = new Set(SAMPLE_ORDER.flatMap((engine) => [sampleSwitchVariable(engine), samplePathVariable(engine)]));
const LISTED = new Set<string>(SETTINGS.map(({ name }) => name));

describe("the list of settings", () => {
  test("the agent's card holds its four settings", () => {
    const edited = SETTINGS.filter((setting) => setting.group === "agent" && setting.control !== undefined);
    expect(edited.map(({ name }) => name).toSorted()).toEqual([
      "AGENT_MODEL_TURN_TIMEOUT_MS",
      "LIBREDB_AGENT_ENABLED",
      "LIBREDB_AGENT_THREAD_CONTEXT",
      "LIBREDB_AI_ON_USER_CONNECTIONS",
    ]);
  });

  test("holds every variable .env.example documents for the server", () => {
    const missing = [...DOCUMENTED].filter(
      (name) => !LISTED.has(name) && !PACKAGES.has(name) && !SAMPLES.has(name) && !(name in NOT_THE_SERVERS),
    );
    expect(missing).toEqual([]);
  });

  test("holds no name .env.example leaves out", () => {
    expect([...LISTED].filter((name) => !DOCUMENTED.has(name))).toEqual([]);
  });

  test("leaves the settings of the samples and of the provider packages to where they are declared", () => {
    expect([...SAMPLES].filter((name) => !DOCUMENTED.has(name))).toEqual([]);
    expect([...LISTED].filter((name) => SAMPLES.has(name) || PACKAGES.has(name))).toEqual([]);
  });

  test("the names that are not the server's are documented, not listed, and carry a reason", () => {
    for (const [name, reason] of Object.entries(NOT_THE_SERVERS)) {
      expect(DOCUMENTED.has(name), `${name} is no longer documented`).toBe(true);
      expect(LISTED.has(name), `${name} is listed as a setting of the server`).toBe(false);
      expect(reason.length).toBeGreaterThan(20);
    }
  });

  test("names each secret by hand", () => {
    expect(
      SETTINGS.filter((setting) => setting.class === "secret")
        .map(({ name }) => name)
        .sort(),
    ).toEqual([
      "ADMIN_PASSWORD",
      "ADMIN_TOTP_SECRET",
      "GOVERNANCE_POSTGRES_URL",
      "JWT_SECRET",
      "LAUNCH_TOKEN_SECRET",
      "LLM_API_KEY",
      "OIDC_CLIENT_SECRET",
      "STORAGE_ENCRYPTION_KEY",
      "STORAGE_POSTGRES_URL",
      "USER_PASSWORD",
      "USER_TOTP_SECRET",
      "VAULT_TOKEN",
      "WORKFLOW_POSTGRES_URL",
    ]);
  });

  test("names by hand each setting that decides where a secret is sent, or which one is accepted", () => {
    const named = SETTINGS.filter((setting) => setting.class === "identity").map(({ name }) => name);
    expect(named.sort()).toEqual(["LIBREDB_MCP_TOKEN_LABEL", "LIBREDB_MCP_URL", "LLM_API_URL", "LLM_PROVIDER"]);
  });

  test("a setting without a class does not compile", () => {
    // @ts-expect-error -- `class` is required: a new setting states whether it holds a secret
    const unclassed: SettingDefinition = { group: "ai", label: "Model", help: "The model Studio asks." };
    expect(unclassed.class).toBeUndefined();
  });

  test("each help text is one short sentence that names no variable", () => {
    for (const { name, label, help } of SETTINGS) {
      expect(label, name).toMatch(/^[A-Z].*[^.]$/);
      expect(help, name).toMatch(/^[A-Z][^]*\.$/);
      expect(help, name).not.toMatch(/\. |[A-Z]+_[A-Z]|=|`/);
      expect(help.split(" ").length, `${name}: ${help}`).toBeLessThanOrEqual(16);
    }
  });

  test("no two settings share a label in one group", () => {
    const labels = SETTINGS.map(({ group, label }) => `${group}: ${label}`);
    expect(labels.filter((label, at) => labels.indexOf(label) !== at)).toEqual([]);
  });
});
