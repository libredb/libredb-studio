/**
 * The answer of Admin, Settings (src/lib/settings/screen.ts): what each row says of the environment, the defaults and
 * the holds. The route's own test (tests/api/admin/settings.test.ts) holds that no secret is answered.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { agentModelTurnTimeoutMs, isAgentRuntimeEnabled, isThreadContextEnabled } from "@/lib/agent/config";
import { AGENT_MODEL_TURN_TIMEOUT_MS } from "@/lib/agent/execution-policy";
import { downloadMaxBytes } from "@/lib/api/object-download";
import { uploadMaxBytes } from "@/lib/api/object-upload-limits";
import { BUCKETS } from "@/lib/api/rate-limit";
import type { UserPayload } from "@/lib/auth";
import { bootstrapAuth, forgetAuthSecretOrigins } from "@/lib/auth-bootstrap";
import { aiOnUserConnectionsEnabled } from "@/lib/config/user-connections-ai";
import { forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import { DEFAULT_MODELS, resolveConfig } from "@/lib/llm/utils/config";
import { mcpChannelStatus, readMcpSwitch, readMcpTokenTtlDays } from "@/lib/mcp/config";
import { SAMPLE_ORDER } from "@/lib/seed/samples";
import { samplePathVariable, sampleSwitchVariable } from "@/lib/seed/sample-names";
import type { SettingRow } from "@/lib/settings/answer";
import { SETTINGS } from "@/lib/settings/definitions";
import { settingsAnswer } from "@/lib/settings/screen";
import { createStoredSettings, installStoredSettings } from "@/lib/settings/stored";
import { MCP_DEFAULT_URL_ENV } from "@/lib/settings/values";
import { servingCommittedPackages } from "../../../helpers/committed-package-catalog";
import { leavingOut } from "../../../helpers/package-catalog";
import { FakeSettingsStore } from "../../../helpers/fake-settings-store";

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
  installStoredSettings(null);
  forgetAuthSecretOrigins();
  forgetServerCatalog();
});

const SESSION: UserPayload = { role: "admin", username: "admin" };

async function row(name: string): Promise<SettingRow> {
  const found = (await settingsAnswer(SESSION)).settings.filter((setting) => setting.name === name);
  expect(found, name).toHaveLength(1);
  return found[0];
}

describe("the settings of the server", () => {
  test("each listed setting has one row, in the list's order, and an unset one says so", async () => {
    const names = (await settingsAnswer(SESSION)).settings.map(({ name }) => name);
    expect(names.slice(0, SETTINGS.length)).toEqual(SETTINGS.map(({ name }) => name));
    expect(new Set(names).size).toBe(names.length);
    expect(await row("OIDC_ISSUER")).toEqual({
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
      control: null,
      needsRecentSignIn: false,
      lockedBy: null,
      stored: null,
      copy: null,
      problem: null,
    });
  });

  test("a value of the environment is shown as it is, and a blank one counts as not set", async () => {
    process.env.OIDC_ISSUER = "https://id.example.com";
    expect(await row("OIDC_ISSUER")).toMatchObject({
      source: "environment",
      value: "https://id.example.com",
      isSet: true,
    });
    process.env.OIDC_ISSUER = "   ";
    expect(await row("OIDC_ISSUER")).toMatchObject({ source: "unset", value: null, isSet: false });
  });

  test("a secret says only that it is set", async () => {
    process.env.LLM_API_KEY = randomUUID();
    expect(await row("LLM_API_KEY")).toMatchObject({ secret: true, source: "environment", value: null, isSet: true });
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
  ])("a value that may hold a password or a key is set and not shown: %#", async (address) => {
    process.env.LLM_API_URL = address;
    expect(await row("LLM_API_URL"), address).toMatchObject({ secret: false, value: null, isSet: true });
    // The rows other sources declare are read by the same rule.
    process.env[samplePathVariable(SAMPLE_ORDER[0])] = address;
    expect(await row(samplePathVariable(SAMPLE_ORDER[0])), address).toMatchObject({ value: null, isSet: true });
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
  ])("any other value is shown as it stands: %#", async (value) => {
    process.env.LLM_API_URL = value;
    expect((await row("LLM_API_URL")).value).toBe(value);
  });

  test("a secret the first start made is generated, and one of the environment is not", async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "libredb-settings-"));
    process.env.STORAGE_SQLITE_PATH = path.join(directory, "storage.db");
    process.env.JWT_SECRET = randomUUID() + randomUUID();
    bootstrapAuth();
    expect(await row("JWT_SECRET")).toMatchObject({ source: "environment", isSet: true });
    expect(await row("ADMIN_PASSWORD")).toMatchObject({ source: "generated", isSet: true, value: null });

    delete process.env.JWT_SECRET;
    bootstrapAuth();
    expect(await row("JWT_SECRET")).toMatchObject({ source: "generated", isSet: true, value: null });
    fs.rmSync(directory, { recursive: true });
  });

  test("the sign-in mode is the one its reader answers", async () => {
    expect(await row("NEXT_PUBLIC_AUTH_PROVIDER")).toMatchObject({ source: "unset", value: null });
    process.env.NEXT_PUBLIC_AUTH_PROVIDER = " oidc ";
    expect(await row("NEXT_PUBLIC_AUTH_PROVIDER")).toMatchObject({ source: "environment", value: "oidc" });
  });

  test("the MCP address is the launcher's while the environment holds none", async () => {
    const address = "http://127.0.0.1:3000/api/mcp";
    process.env[MCP_DEFAULT_URL_ENV] = address;
    expect(await row("LIBREDB_MCP_URL")).toMatchObject({ source: "launcher", value: address, isSet: true });
    process.env.LIBREDB_MCP_URL = "   ";
    expect(await row("LIBREDB_MCP_URL")).toMatchObject({ source: "launcher", value: address, isSet: true });
    process.env[MCP_DEFAULT_URL_ENV] = "http://ada:secret@127.0.0.1:3000/api/mcp";
    expect(await row("LIBREDB_MCP_URL")).toMatchObject({ source: "launcher", value: null, isSet: true });
    process.env.LIBREDB_MCP_URL = "https://studio.example.com/api/mcp";
    expect(await row("LIBREDB_MCP_URL")).toMatchObject({
      source: "environment",
      value: "https://studio.example.com/api/mcp",
      isSet: true,
    });
    expect((await settingsAnswer(SESSION)).settings.map(({ name }) => name)).not.toContain(MCP_DEFAULT_URL_ENV);
  });

  test("the two values fixed when Studio is built are the built ones", async () => {
    process.env.BASE_PATH = "/elsewhere";
    process.env.NEXT_PUBLIC_MONACO_VS_PATH = "/elsewhere/vs";
    expect(await row("BASE_PATH")).toMatchObject({ fixedAtBuild: true, value: null, isSet: false });
    expect(await row("NEXT_PUBLIC_MONACO_VS_PATH")).toMatchObject({ fixedAtBuild: true, value: null, isSet: false });
    process.env.NEXT_PUBLIC_BASE_PATH = "/tools/libredb";
    process.env.NEXT_PUBLIC_BUILT_MONACO_VS_PATH = "/assets/vs";
    expect(await row("BASE_PATH")).toMatchObject({ fixedAtBuild: true, value: "/tools/libredb", isSet: true });
    expect(await row("NEXT_PUBLIC_MONACO_VS_PATH")).toMatchObject({
      fixedAtBuild: true,
      value: "/assets/vs",
      isSet: true,
    });
    // The browser's scripts hold both, so neither is ever held back.
    const cdn = "https://cdn.example.com/npm/monaco-editor@0.55.1/min/vs?v=1";
    process.env.NEXT_PUBLIC_BUILT_MONACO_VS_PATH = cdn;
    expect((await row("NEXT_PUBLIC_MONACO_VS_PATH")).value).toBe(cdn);
    expect(
      (await settingsAnswer(SESSION)).settings.filter((setting) => setting.fixedAtBuild).map(({ name }) => name),
    ).toEqual(["BASE_PATH", "NEXT_PUBLIC_MONACO_VS_PATH"]);
  });
});

describe("the defaults", () => {
  test("are shown for the settings whose reader states one, and for no other", async () => {
    const rows = (await settingsAnswer(SESSION)).settings.filter((setting) => setting.default !== null);
    expect(rows.map(({ name }) => name).sort()).toEqual([...WITH_DEFAULT].sort());
    for (const shown of rows) {
      expect(shown, shown.name).toMatchObject({ source: "default", value: shown.default, isSet: false });
    }
  });

  test("of the model and the address follow the provider in effect", async () => {
    process.env.LLM_API_KEY = randomUUID();
    process.env.LLM_API_URL = "http://localhost:4000/v1";
    const providers = Object.keys(DEFAULT_MODELS);
    expect(providers).toHaveLength(4);
    for (const provider of [undefined, "GEMINI", ...providers]) {
      if (provider === undefined) delete process.env.LLM_PROVIDER;
      else process.env.LLM_PROVIDER = provider;
      expect((await row("LLM_MODEL")).value, provider).toBe(resolveConfig().model);
    }

    expect((await row("LLM_MODEL")).defaultsByProvider).toEqual(DEFAULT_MODELS);
    process.env.LLM_PROVIDER = "ollama";
    expect(await row("LLM_API_URL")).toMatchObject({ source: "environment", value: "http://localhost:4000/v1" });
    delete process.env.LLM_API_URL;
    expect(await row("LLM_API_URL")).toMatchObject({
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
    expect(await row("LLM_API_URL")).toMatchObject({ source: "unset", value: null, default: null });
  });

  test("of the switches are what each feature does while its switch is not set", async () => {
    process.env.LLM_API_KEY = randomUUID();
    expect((await row("LIBREDB_AGENT_ENABLED")).default).toBe(String(isAgentRuntimeEnabled()));
    expect((await row("LIBREDB_AGENT_THREAD_CONTEXT")).default).toBe(String(isThreadContextEnabled()));
    expect((await row("LIBREDB_AI_ON_USER_CONNECTIONS")).default).toBe(String(aiOnUserConnectionsEnabled()));
    expect((await row("LIBREDB_MCP_ENABLED")).default).toBe(String(readMcpSwitch().state === "on"));
  });

  test("of the numbers are the readers' own", async () => {
    expect((await row("AGENT_MODEL_TURN_TIMEOUT_MS")).default).toBe(String(AGENT_MODEL_TURN_TIMEOUT_MS));
    const ttl = readMcpTokenTtlDays();
    expect((await row("LIBREDB_MCP_TOKEN_TTL_DAYS")).default).toBe(String(ttl.ok && ttl.value));
    expect((await row("OBJECT_DOWNLOAD_MAX_BYTES")).default).toBe(String(downloadMaxBytes()));
    expect((await row("OBJECT_UPLOAD_MAX_BYTES")).default).toBe(String(uploadMaxBytes()));
    expect(BUCKETS.query).toMatchObject({
      maxDefault: Number((await row("RATE_LIMIT_QUERY_MAX")).default),
      windowDefault: Number((await row("RATE_LIMIT_QUERY_WINDOW_SEC")).default),
    });
    expect(await row("RATE_LIMIT_ANON_MAX")).toMatchObject({ source: "unset", default: null });
  });
});

describe("the wait for the model in the environment", () => {
  test.each([
    ["600000", 179_999],
    ["90s", 90_000],
    ["0", 90_000],
    ["-5", 90_000],
  ])("%s: the row says that Studio uses %i", async (text, inUse) => {
    process.env.AGENT_MODEL_TURN_TIMEOUT_MS = text;
    expect(agentModelTurnTimeoutMs()).toBe(inUse);
    expect(await row("AGENT_MODEL_TURN_TIMEOUT_MS")).toMatchObject({
      value: text,
      problem: `Studio uses ${inUse} instead of this value.`,
    });
  });

  test("that is the number in use has nothing to say", async () => {
    process.env.AGENT_MODEL_TURN_TIMEOUT_MS = "120000";
    expect((await row("AGENT_MODEL_TURN_TIMEOUT_MS")).problem).toBeNull();
  });
});

describe("a rate limit of the environment", () => {
  test.each([
    ["RATE_LIMIT_QUERY_MAX", "5000000", 1_000_000],
    ["RATE_LIMIT_AI_WINDOW_SEC", "1000000", 86_400],
    ["RATE_LIMIT_UPLOAD_WINDOW_SEC", "0", 1],
    ["RATE_LIMIT_IMPORT_MAX", "12.5", 12],
    ["RATE_LIMIT_LOGIN_MAX", "abc", 5],
    ["RATE_LIMIT_ANON_MAX", "-1", 5],
  ])("%s=%s: the row says that Studio uses %i", async (name, text, inUse) => {
    process.env[name] = text;
    expect(await row(name)).toMatchObject({
      source: "environment",
      value: text,
      problem: `Studio uses ${inUse} instead of this value.`,
    });
  });

  test("that is the number in use has nothing to say, however it is written", async () => {
    for (const text of ["7", " 7 ", "07", "0", "1000000"]) {
      process.env.RATE_LIMIT_QUERY_MAX = text;
      // oxlint-disable-next-line no-await-in-loop -- each row is read under its own variable.
      expect((await row("RATE_LIMIT_QUERY_MAX")).problem, text).toBeNull();
    }
    expect((await row("RATE_LIMIT_AI_MAX")).problem).toBeNull();
  });

  test("that may hold a password shows neither its text nor a number read from it", async () => {
    process.env.RATE_LIMIT_QUERY_MAX = `12:${randomUUID()}@example.com`;
    expect(await row("RATE_LIMIT_QUERY_MAX")).toMatchObject({
      value: null,
      problem:
        "Studio cannot use the value of RATE_LIMIT_QUERY_MAX, and does not show it, because it may hold a password or a key.",
    });
  });
});

describe("the features another setting holds off", () => {
  test.each([
    ["GOVERNANCE_SOURCE", "postgres"],
    ["KUBERNETES_ACCESS_REVIEW", "on"],
    ["NEXT_PUBLIC_AUTH_PROVIDER", "openshift"],
  ])(
    "under %s=%s the agent, users' connections and MCP show the environment's value and the reason",
    async (holding, value) => {
      expect((await row("LIBREDB_AGENT_ENABLED")).problem).toBeNull();
      expect((await row("LIBREDB_MCP_ENABLED")).problem).toBeNull();
      process.env[holding] = value;
      process.env.LIBREDB_MCP_ENABLED = "true";
      expect((await row("LIBREDB_AGENT_ENABLED")).problem).toStartWith(holding);
      expect(await row("LIBREDB_MCP_ENABLED")).toMatchObject({
        source: "environment",
        value: "true",
        problem: `${mcpChannelStatus().problems[0]}.`,
      });
      expect(await row("LIBREDB_AI_ON_USER_CONNECTIONS")).toMatchObject({
        lockedBy: holding,
        problem: `Without effect while ${holding} holds the agent off.`,
      });
      const { settings, states } = await settingsAnswer(SESSION);
      expect(settings.filter(({ problem }) => problem !== null)).toHaveLength(3);
      // By this the card of MCP knows a hold, and says it once.
      expect(states.mcp.sentence).toBe((await row("LIBREDB_MCP_ENABLED")).problem);
    },
  );
});

describe("the storage", () => {
  test("a name Studio does not know has a problem that says what is used instead", async () => {
    installStoredSettings(createStoredSettings({ open: async () => new FakeSettingsStore() }));
    for (const known of ["local", "SQLite", "postgres", "  "]) {
      process.env.STORAGE_PROVIDER = known;
      expect((await row("STORAGE_PROVIDER")).problem, known).toBeNull();
    }
    process.env.STORAGE_PROVIDER = "postgress";
    expect(await row("STORAGE_PROVIDER")).toMatchObject({
      source: "environment",
      value: "postgress",
      problem:
        "Studio does not know this storage and uses local instead; the ones it knows are local, sqlite, libredb, postgres.",
    });
  });
});

describe("the settings other sources declare", () => {
  test("the samples' variables follow the distribution's samples", async () => {
    const [engine] = SAMPLE_ORDER;
    process.env[sampleSwitchVariable(engine)] = "false";
    expect(await row(sampleSwitchVariable(engine))).toMatchObject({
      group: "connections",
      secret: false,
      source: "environment",
      value: "false",
    });
    expect(await row(samplePathVariable(engine))).toMatchObject({
      group: "connections",
      source: "unset",
      default: null,
    });
  });

  test("a sample's settings name its engine, in use or not", async () => {
    const [engine] = SAMPLE_ORDER;
    const catalog = servingCommittedPackages(`provider-${engine}`);
    const label = `Sample database (${catalog.engines.get(engine)?.displayName})`;
    for (const installed of [catalog, leavingOut(catalog, engine)]) {
      installServerCatalog(installed);
      // oxlint-disable-next-line no-await-in-loop -- one catalog is installed at a time.
      expect((await row(sampleSwitchVariable(engine))).label).toBe(label);
      forgetServerCatalog();
    }
  });

  test("the admitted packages' variables carry their purpose and never a value", async () => {
    expect((await settingsAnswer(SESSION)).settings.filter(({ group }) => group === "providers")).toHaveLength(
      SETTINGS.filter(({ group }) => group === "providers").length,
    );
    installServerCatalog(servingCommittedPackages("provider-bigquery", "provider-firestore"));
    process.env.GOOGLE_APPLICATION_CREDENTIALS = `/run/${randomUUID()}.json`;
    const credentials = await row("GOOGLE_APPLICATION_CREDENTIALS");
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
    expect(await row("BIGQUERY_EMULATOR_HOST")).toMatchObject({ source: "unset", isSet: false, value: null });
  });
});
