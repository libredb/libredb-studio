/**
 * The answer of Admin, Settings (src/lib/settings/screen.ts): what each row says of the environment, the defaults and
 * the holds. The route's own test (tests/api/admin/settings.test.ts) holds that no secret is answered.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isAgentRuntimeEnabled, isThreadContextEnabled } from "@/lib/agent/config";
import { AGENT_MODEL_TURN_TIMEOUT_MS } from "@/lib/agent/execution-policy";
import { downloadMaxBytes } from "@/lib/api/object-download";
import { uploadMaxBytes } from "@/lib/api/object-upload-limits";
import { BUCKETS } from "@/lib/api/rate-limit";
import { bootstrapAuth, forgetAuthSecretOrigins } from "@/lib/auth-bootstrap";
import { aiOnUserConnectionsEnabled } from "@/lib/config/user-connections-ai";
import { forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import { DEFAULT_MODELS, resolveConfig } from "@/lib/llm/utils/config";
import { MCP_DEFAULT_URL_ENV, mcpChannelStatus, readMcpSwitch, readMcpTokenTtlDays } from "@/lib/mcp/config";
import { SAMPLE_ORDER } from "@/lib/seed/samples";
import { samplePathVariable, sampleSwitchVariable } from "@/lib/seed/sample-names";
import type { SettingRow } from "@/lib/settings/answer";
import { SETTINGS } from "@/lib/settings/definitions";
import { settingsAnswer } from "@/lib/settings/screen";
import { servingCommittedPackages } from "../../../helpers/committed-package-catalog";

/** The settings whose default the page shows. */
const WITH_DEFAULT = [
  "LLM_PROVIDER",
  "LLM_MODEL",
  "LLM_API_URL",
  "LIBREDB_AGENT_ENABLED",
  "LIBREDB_AGENT_THREAD_CONTEXT",
  "AGENT_MODEL_TURN_TIMEOUT_MS",
  "LIBREDB_AI_ON_USER_CONNECTIONS",
  "LIBREDB_MCP_ENABLED",
  "LIBREDB_MCP_TOKEN_TTL_DAYS",
  ...["LOGIN", "LOGIN_ACCOUNT", "PASSKEY", "AI", "QUERY", "UPLOAD", "IMPORT", "PASTE"].flatMap((bucket) => [
    `RATE_LIMIT_${bucket}_MAX`,
    `RATE_LIMIT_${bucket}_WINDOW_SEC`,
  ]),
  "OBJECT_DOWNLOAD_MAX_BYTES",
  "OBJECT_UPLOAD_MAX_BYTES",
];

const savedEnv = { ...process.env };

beforeEach(() => {
  for (const { name } of SETTINGS) delete process.env[name];
  delete process.env.NEXT_PUBLIC_BASE_PATH;
  delete process.env.NEXT_PUBLIC_BUILT_MONACO_VS_PATH;
  delete process.env[MCP_DEFAULT_URL_ENV];
  forgetAuthSecretOrigins();
  forgetServerCatalog();
});

afterEach(() => {
  for (const name of Object.keys(process.env)) if (!(name in savedEnv)) delete process.env[name];
  Object.assign(process.env, savedEnv);
  forgetAuthSecretOrigins();
  forgetServerCatalog();
});

function row(name: string): SettingRow {
  const found = settingsAnswer().settings.filter((setting) => setting.name === name);
  expect(found, name).toHaveLength(1);
  return found[0];
}

describe("the settings of the server", () => {
  test("each listed setting has one row, in the list's order, and an unset one says so", () => {
    const names = settingsAnswer().settings.map(({ name }) => name);
    expect(names.slice(0, SETTINGS.length)).toEqual(SETTINGS.map(({ name }) => name));
    expect(new Set(names).size).toBe(names.length);
    expect(row("OIDC_ISSUER")).toEqual({
      name: "OIDC_ISSUER",
      group: "sign-in",
      label: "Identity provider",
      help: "Address of the identity provider people sign in with.",
      secret: false,
      source: "unset",
      value: null,
      isSet: false,
      default: null,
      defaultsByProvider: null,
      fixedAtBuild: false,
      problem: null,
    });
  });

  test("a value of the environment is shown as it is, and a blank one counts as not set", () => {
    process.env.OIDC_ISSUER = "https://id.example.com";
    expect(row("OIDC_ISSUER")).toMatchObject({ source: "environment", value: "https://id.example.com", isSet: true });
    process.env.OIDC_ISSUER = "   ";
    expect(row("OIDC_ISSUER")).toMatchObject({ source: "unset", value: null, isSet: false });
  });

  test("a secret says only that it is set", () => {
    process.env.LLM_API_KEY = randomUUID();
    expect(row("LLM_API_KEY")).toMatchObject({ secret: true, source: "environment", value: null, isSet: true });
  });

  const KEY = randomUUID();

  test.each([
    `https://user:${KEY}@host.example.com/v1`,
    `https://${KEY}@host.example.com/v1`,
    `user:${KEY}@host.example.com`,
    `https://studio.example.com,https://user:${KEY}@b.example.com`,
    `https://us er:${KEY}@[`,
    `https://host.example.com/v1?api_key=${KEY}`,
    `https://host.example.com/v1?user=u&password=${KEY}`,
    `https://host.example.com/v1 ?key=${KEY}`,
    `https://host.example.com/v1#${KEY}`,
    `host.example.com/v1?key=${KEY}`,
    `localhost?key=${KEY}`,
    `${KEY}@host.example.com:8443`,
    `${KEY}@[::1]:8443`,
    `${KEY}@host.example.com/v1`,
    `//${KEY}@host.example.com/v1`,
    `https://a.example.com, ${KEY}@b.example.com/v1`,
    `https://a.example.com,https://b.example.com?token=${KEY}`,
  ])("a value that may hold a password or a key is set and not shown: %#", (address) => {
    process.env.LLM_API_URL = address;
    expect(row("LLM_API_URL"), address).toMatchObject({ secret: false, value: null, isSet: true });
    // The rows other sources declare are read by the same rule.
    process.env[samplePathVariable(SAMPLE_ORDER[0])] = address;
    expect(row(samplePathVariable(SAMPLE_ORDER[0])), address).toMatchObject({ value: null, isSet: true });
  });

  test.each([
    "https://models.example.com:8443/v1",
    "admin@example.com",
    "example.com, @example.org",
    "ops@example.com, admin@example.org",
    "/home/ops@example.com/studio/storage.db",
    "/app/node_modules/@scope/package",
    "Studio #1",
    // A key in one of these looks like any other text, so the row shows them.
    `https://host.example.com/${KEY}/v1`,
    `Host=h;Username=u;Password=${KEY}`,
    `host=h password=${KEY}`,
    JSON.stringify({ host: "h", password: KEY }),
    `Bearer ${KEY}`,
    `${KEY}@host.example.com`,
  ])("any other value is shown as it stands: %#", (value) => {
    process.env.LLM_API_URL = value;
    expect(row("LLM_API_URL").value).toBe(value);
  });

  test("a secret the first start made is generated, and one of the environment is not", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "libredb-settings-"));
    process.env.STORAGE_SQLITE_PATH = path.join(directory, "storage.db");
    process.env.JWT_SECRET = randomUUID() + randomUUID();
    bootstrapAuth();
    expect(row("JWT_SECRET")).toMatchObject({ source: "environment", isSet: true });
    expect(row("ADMIN_PASSWORD")).toMatchObject({ source: "generated", isSet: true, value: null });

    delete process.env.JWT_SECRET;
    bootstrapAuth();
    expect(row("JWT_SECRET")).toMatchObject({ source: "generated", isSet: true, value: null });
    fs.rmSync(directory, { recursive: true });
  });

  test("the sign-in mode is the one its reader answers", () => {
    expect(row("NEXT_PUBLIC_AUTH_PROVIDER")).toMatchObject({ source: "unset", value: null });
    process.env.NEXT_PUBLIC_AUTH_PROVIDER = " oidc ";
    expect(row("NEXT_PUBLIC_AUTH_PROVIDER")).toMatchObject({ source: "environment", value: "oidc" });
  });

  test("the MCP address is the launcher's while the environment holds none", () => {
    const address = "http://127.0.0.1:3000/api/mcp";
    process.env[MCP_DEFAULT_URL_ENV] = address;
    expect(row("LIBREDB_MCP_URL")).toMatchObject({ source: "launcher", value: address, isSet: true });
    process.env.LIBREDB_MCP_URL = "   ";
    expect(row("LIBREDB_MCP_URL")).toMatchObject({ source: "launcher", value: address, isSet: true });
    process.env[MCP_DEFAULT_URL_ENV] = "http://ada:secret@127.0.0.1:3000/api/mcp";
    expect(row("LIBREDB_MCP_URL")).toMatchObject({ source: "launcher", value: null, isSet: true });
    process.env.LIBREDB_MCP_URL = "https://studio.example.com/api/mcp";
    expect(row("LIBREDB_MCP_URL")).toMatchObject({
      source: "environment",
      value: "https://studio.example.com/api/mcp",
      isSet: true,
    });
    expect(settingsAnswer().settings.map(({ name }) => name)).not.toContain(MCP_DEFAULT_URL_ENV);
  });

  test("the two values fixed when Studio is built are the built ones", () => {
    process.env.BASE_PATH = "/elsewhere";
    process.env.NEXT_PUBLIC_MONACO_VS_PATH = "/elsewhere/vs";
    expect(row("BASE_PATH")).toMatchObject({ fixedAtBuild: true, value: null, isSet: false });
    expect(row("NEXT_PUBLIC_MONACO_VS_PATH")).toMatchObject({ fixedAtBuild: true, value: null, isSet: false });
    process.env.NEXT_PUBLIC_BASE_PATH = "/tools/libredb";
    process.env.NEXT_PUBLIC_BUILT_MONACO_VS_PATH = "/assets/vs";
    expect(row("BASE_PATH")).toMatchObject({ fixedAtBuild: true, value: "/tools/libredb", isSet: true });
    expect(row("NEXT_PUBLIC_MONACO_VS_PATH")).toMatchObject({ fixedAtBuild: true, value: "/assets/vs", isSet: true });
    // The browser's scripts hold both, so neither is ever held back.
    const cdn = "https://cdn.example.com/npm/monaco-editor@0.55.1/min/vs?v=1";
    process.env.NEXT_PUBLIC_BUILT_MONACO_VS_PATH = cdn;
    expect(row("NEXT_PUBLIC_MONACO_VS_PATH").value).toBe(cdn);
    expect(
      settingsAnswer()
        .settings.filter((setting) => setting.fixedAtBuild)
        .map(({ name }) => name),
    ).toEqual(["BASE_PATH", "NEXT_PUBLIC_MONACO_VS_PATH"]);
  });
});

describe("the defaults", () => {
  test("are shown for the settings whose reader states one, and for no other", () => {
    const rows = settingsAnswer().settings.filter((setting) => setting.default !== null);
    expect(rows.map(({ name }) => name).sort()).toEqual([...WITH_DEFAULT].sort());
    for (const shown of rows) {
      expect(shown, shown.name).toMatchObject({ source: "default", value: shown.default, isSet: false });
    }
  });

  test("of the model and the address follow the provider in effect", () => {
    process.env.LLM_API_KEY = randomUUID();
    process.env.LLM_API_URL = "http://localhost:4000/v1";
    const providers = Object.keys(DEFAULT_MODELS);
    expect(providers).toHaveLength(4);
    for (const provider of [undefined, "GEMINI", ...providers]) {
      if (provider === undefined) delete process.env.LLM_PROVIDER;
      else process.env.LLM_PROVIDER = provider;
      expect(row("LLM_MODEL").value, provider).toBe(resolveConfig().model);
    }

    expect(row("LLM_MODEL").defaultsByProvider).toEqual(DEFAULT_MODELS);
    process.env.LLM_PROVIDER = "ollama";
    expect(row("LLM_API_URL")).toMatchObject({ source: "environment", value: "http://localhost:4000/v1" });
    delete process.env.LLM_API_URL;
    expect(row("LLM_API_URL")).toMatchObject({
      source: "default",
      value: resolveConfig().apiUrl,
      defaultsByProvider: {
        gemini: "https://generativelanguage.googleapis.com/v1beta",
        openai: "https://api.openai.com/v1",
        ollama: "http://localhost:11434/v1",
        custom: null,
      },
    });
    process.env.LLM_PROVIDER = "custom";
    expect(row("LLM_API_URL")).toMatchObject({ source: "unset", value: null, default: null });
  });

  test("of the switches are what each feature does while its switch is not set", () => {
    process.env.LLM_API_KEY = randomUUID();
    expect(row("LIBREDB_AGENT_ENABLED").default).toBe(String(isAgentRuntimeEnabled()));
    expect(row("LIBREDB_AGENT_THREAD_CONTEXT").default).toBe(String(isThreadContextEnabled()));
    expect(row("LIBREDB_AI_ON_USER_CONNECTIONS").default).toBe(String(aiOnUserConnectionsEnabled()));
    expect(row("LIBREDB_MCP_ENABLED").default).toBe(String(readMcpSwitch().state === "on"));
  });

  test("of the numbers are the readers' own", () => {
    expect(row("AGENT_MODEL_TURN_TIMEOUT_MS").default).toBe(String(AGENT_MODEL_TURN_TIMEOUT_MS));
    const ttl = readMcpTokenTtlDays();
    expect(row("LIBREDB_MCP_TOKEN_TTL_DAYS").default).toBe(String(ttl.ok && ttl.value));
    expect(row("OBJECT_DOWNLOAD_MAX_BYTES").default).toBe(String(downloadMaxBytes()));
    expect(row("OBJECT_UPLOAD_MAX_BYTES").default).toBe(String(uploadMaxBytes()));
    expect(BUCKETS.query).toMatchObject({
      maxDefault: Number(row("RATE_LIMIT_QUERY_MAX").default),
      windowDefault: Number(row("RATE_LIMIT_QUERY_WINDOW_SEC").default),
    });
    expect(row("RATE_LIMIT_ANON_MAX")).toMatchObject({ source: "unset", default: null });
  });
});

describe("the features another setting holds off", () => {
  test.each([
    ["GOVERNANCE_SOURCE", "postgres"],
    ["KUBERNETES_ACCESS_REVIEW", "on"],
    ["NEXT_PUBLIC_AUTH_PROVIDER", "openshift"],
  ])("under %s=%s the agent and MCP show the environment's value and the reason", (holding, value) => {
    expect(row("LIBREDB_AGENT_ENABLED").problem).toBeNull();
    expect(row("LIBREDB_MCP_ENABLED").problem).toBeNull();
    process.env[holding] = value;
    process.env.LIBREDB_MCP_ENABLED = "true";
    expect(row("LIBREDB_AGENT_ENABLED").problem).toStartWith(holding);
    expect(row("LIBREDB_MCP_ENABLED")).toMatchObject({
      source: "environment",
      value: "true",
      problem: mcpChannelStatus().problems[0],
    });
    expect(settingsAnswer().settings.filter(({ problem }) => problem !== null)).toHaveLength(2);
  });
});

describe("the storage", () => {
  test("a name Studio does not know has a problem that says what is used instead", () => {
    for (const known of ["local", "SQLite", "postgres", "  "]) {
      process.env.STORAGE_PROVIDER = known;
      expect(row("STORAGE_PROVIDER").problem, known).toBeNull();
    }
    process.env.STORAGE_PROVIDER = "postgress";
    expect(row("STORAGE_PROVIDER")).toMatchObject({
      source: "environment",
      value: "postgress",
      problem:
        "Studio does not know this storage and uses local instead; the ones it knows are local, sqlite, postgres",
    });
  });
});

describe("the settings other sources declare", () => {
  test("the samples' variables follow the distribution's samples", () => {
    const [engine] = SAMPLE_ORDER;
    process.env[sampleSwitchVariable(engine)] = "false";
    expect(row(sampleSwitchVariable(engine))).toMatchObject({
      group: "connections",
      secret: false,
      source: "environment",
      value: "false",
    });
    expect(row(samplePathVariable(engine))).toMatchObject({ group: "connections", source: "unset", default: null });
  });

  test("the admitted packages' variables carry their purpose and never a value", () => {
    expect(settingsAnswer().settings.filter(({ group }) => group === "providers")).toHaveLength(
      SETTINGS.filter(({ group }) => group === "providers").length,
    );
    installServerCatalog(servingCommittedPackages("provider-bigquery", "provider-firestore"));
    process.env.GOOGLE_APPLICATION_CREDENTIALS = `/run/${randomUUID()}.json`;
    const credentials = row("GOOGLE_APPLICATION_CREDENTIALS");
    expect(credentials).toMatchObject({
      group: "providers",
      label: "@libredb/provider-bigquery, @libredb/provider-firestore",
      secret: true,
      source: "environment",
      value: null,
      isSet: true,
    });
    expect(credentials.help).toContain("credentials file");
    delete process.env.BIGQUERY_EMULATOR_HOST;
    expect(row("BIGQUERY_EMULATOR_HOST")).toMatchObject({ source: "unset", isSet: false, value: null });
  });
});
