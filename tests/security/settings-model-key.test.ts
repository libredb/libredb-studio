/**
 * Property: the stored key of the AI model goes to the provider and the address it was typed for, or nowhere.
 *
 * A real SQLite store, the service over it, the readers and the model providers are the real ones; two servers on the
 * loopback address stand in for the model's and count what reaches them. The rows are written as a save writes them,
 * and then changed with SQL as an operator's tool or a restored backup would change them.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import Database from "better-sqlite3";
import { NextRequest } from "next/server";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import { createLLMProvider } from "@/lib/llm/factory";
import { sealModelKey } from "@/lib/settings/model-key";
import {
  createStoredSettings,
  installStoredSettings,
  type SettingsChange,
  type StoredSettingsService,
} from "@/lib/settings/stored";
import { unknownSettingSentence } from "@/lib/settings/unknown";
import { resetStorageEncryptionKey } from "@/lib/storage/encryption";
import { closeStorageProvider, getStorageProvider } from "@/lib/storage/factory";
import type { SettingsStore } from "@/lib/storage/types";
import type { DatabaseConnection } from "@/lib/types";
import { type AnsweringModelServer, startAnsweringModelServer } from "../helpers/answering-model-server";
import { captureConsole } from "../helpers/console-lines";
import { setEgressFlag } from "../helpers/egress-flag";
import { NOTHING_FOR_THE_MODEL } from "../helpers/stored-settings";

const OWNER = "ada@example.com";
const session = { role: "admin", username: OWNER };
mock.module("@/lib/auth", () => ({
  getSession: mock(async () => session),
  readSession: mock(async () => ({ kind: "authenticated", session })),
}));

const { GET: getStorage } = await import("@/app/api/storage/route");

const KEY = "LLM_API_KEY";
const environment = { ...process.env };

/** A model's server, and the authorization of each request that reached it. */
interface ModelServer {
  readonly address: string;
  readonly authorizations: (string | undefined)[];
  readonly server: AnsweringModelServer;
}

async function modelServer(): Promise<ModelServer> {
  const server = await startAnsweringModelServer();
  const authorizations: (string | undefined)[] = [];
  server.answer = (response, request) => {
    authorizations.push(request.headers.authorization);
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end('data: {"choices":[{"delta":{"content":"an answer"}}]}\n\ndata: [DONE]\n\n');
  };
  return { address: `http://${server.host}/v1`, authorizations, server };
}

let typed: ModelServer;
let other: ModelServer;
let directory: string;
let file: string;
let service: StoredSettingsService;
let logged: ReturnType<typeof captureConsole>;
/** What a caller was told instead of an answer. */
let refusals: string[];
/** Every key and sealed text of the test, none of which may be written anywhere. */
let secrets: string[];

beforeAll(async () => {
  [typed, other] = await Promise.all([modelServer(), modelServer()]);
});
afterAll(() => Promise.all([typed.server.stop(), other.server.stop()]));

beforeEach(() => {
  for (const name of Object.keys(NOTHING_FOR_THE_MODEL)) delete process.env[name];
  setEgressFlag(undefined);
  directory = fs.mkdtempSync(path.join(os.tmpdir(), "settings-model-key-"));
  file = path.join(directory, "store.db");
  process.env.STORAGE_PROVIDER = "sqlite";
  process.env.STORAGE_SQLITE_PATH = file;
  process.env.STORAGE_ENCRYPTION_KEY = randomUUID();
  resetStorageEncryptionKey();
  clearRateLimitState();
  refusals = [];
  secrets = [];
  typed.authorizations.length = 0;
  other.authorizations.length = 0;
  logged = captureConsole();
  start();
});

afterEach(async () => {
  logged.restore();
  installStoredSettings(null);
  await closeStorageProvider();
  process.env = { ...environment };
  setEgressFlag(process.env.DB_HTTP_BLOCK_PRIVATE_HOSTS);
  resetStorageEncryptionKey();
  fs.rmSync(directory, { recursive: true, force: true });
  const written = `${logged.text()}\n${refusals.join("\n")}`;
  expect(secrets.filter((secret) => written.includes(secret))).toEqual([]);
});

/** A Studio that starts now: it holds nothing it read before. */
function start(): void {
  service = createStoredSettings({ open: async () => (await getStorageProvider()) as SettingsStore });
  installStoredSettings(service);
}

type Values = Readonly<Record<string, string>>;

const at = (server: ModelServer): Values => ({ LLM_PROVIDER: "custom", LLM_API_URL: server.address });

async function write(change: Partial<SettingsChange>): Promise<void> {
  await service.readNow();
  const base = service.snapshot().storeVersion;
  const kept = { by: OWNER, action: "save", changed: [], values: {}, secrets: {}, seal: {}, remove: [] } as const;
  expect(await service.write({ ...kept, base, ...change })).toMatchObject({ kind: "saved", inForce: true });
}

/** Saves these values with a key typed for them, and answers the key. */
async function save(values: Values): Promise<string> {
  const key = `sk-${randomUUID()}`;
  const { sealed, digest } = sealModelKey(key, values);
  secrets.push(key, sealed);
  await write({ values, secrets: { [KEY]: digest }, seal: { [KEY]: sealed } });
  return key;
}

function sql<Row>(statement: string, ...parameters: string[]): Row[] {
  const db = new Database(file);
  try {
    const prepared = db.prepare(statement);
    if (prepared.reader) return prepared.all(...parameters) as Row[];
    prepared.run(...parameters);
    return [];
  } finally {
    db.close();
  }
}

const sealedRow = (): string => sql<{ sealed: string }>("SELECT sealed FROM settings_secrets")[0].sealed;

/** Asks the model one question once the store was read again. Answers its text, or keeps what the caller was told. */
async function ask(): Promise<string> {
  await service.readNow();
  try {
    const provider = await createLLMProvider();
    return await new Response(await provider.stream({ messages: [{ role: "user", content: "a question" }] })).text();
  } catch (error) {
    refusals.push(error instanceof Error ? `${error.message}\n${error.stack}` : String(error));
    return (error as Error).message;
  }
}

const requests = () => [...typed.authorizations, ...other.authorizations];

describe("control 3.1: the stored key of the AI model is sent only where it was typed for", () => {
  test("the server it was typed for gets it, also from a Studio that starts afterwards", async () => {
    const key = await save(at(typed));
    expect(await ask()).toBe("an answer");
    start();
    expect(await ask()).toBe("an answer");
    expect(typed.authorizations).toEqual([`Bearer ${key}`, `Bearer ${key}`]);
    expect(other.authorizations).toEqual([]);
  });

  test("the stored address changed with SQL gets no request", async () => {
    const key = await save(at(typed));
    sql("UPDATE settings_versions SET document = replace(document, ?, ?)", typed.address, other.address);
    // The Studio that runs keeps the record it checked, and with it the address the key was typed for.
    await ask();
    expect(typed.authorizations).toEqual([`Bearer ${key}`]);
    start();
    expect(await ask()).toBe(unknownSettingSentence("LLM_PROVIDER", "refused"));
    expect(typed.authorizations).toHaveLength(1);
    expect(other.authorizations).toEqual([]);
  });

  test("an older record of Studio's own, put back beside the newer key, sends none", async () => {
    await save(at(other));
    await save(at(typed));
    sql("DELETE FROM settings_versions WHERE version = 2");
    start();
    expect(await ask()).toBe(unknownSettingSentence(KEY, "key-gone"));
    expect(requests()).toEqual([]);
  });

  test("another address in the environment gets no request, and the first one again once it is gone", async () => {
    const key = await save(at(typed));
    process.env.LLM_API_URL = other.address;
    expect(await ask()).toBe(unknownSettingSentence(KEY, "key-elsewhere"));
    expect(requests()).toEqual([]);
    delete process.env.LLM_API_URL;
    expect(await ask()).toBe("an answer");
    expect(typed.authorizations).toEqual([`Bearer ${key}`]);
  });

  test("an older sealed key put back with SQL is not used", async () => {
    await save(at(typed));
    const older = sealedRow();
    await save(at(typed));
    sql("UPDATE settings_secrets SET sealed = ?", older);
    expect(await ask()).toBe(unknownSettingSentence(KEY, "key-gone"));
    expect(requests()).toEqual([]);
  });

  test("the row of a removed key put back with SQL is not used", async () => {
    await save(at(typed));
    const removed = sealedRow();
    await write({ values: at(typed), remove: [KEY] });
    sql("INSERT INTO settings_secrets (name, sealed) VALUES (?, ?)", KEY, removed);
    // This provider can be asked without a key, and the record says that there is none.
    expect(await ask()).toBe("an answer");
    expect(typed.authorizations).toEqual([undefined]);
  });

  test("a key in the environment does not go to a stored address, and the stored key goes nowhere", async () => {
    const stored = await save({ LLM_PROVIDER: "openai", LLM_API_URL: other.address });
    process.env.LLM_PROVIDER = "openai";
    process.env.LLM_API_KEY = `sk-${randomUUID()}`;
    secrets.push(process.env.LLM_API_KEY);
    const sent: [string, string | null][] = [];
    // Stands in for the provider's own server, which no test may ask.
    const network = spyOn(globalThis, "fetch").mockImplementation((async (to: string, init: RequestInit) => {
      sent.push([to, new Headers(init.headers).get("authorization")]);
      return new Response("data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
    }) as unknown as typeof fetch);
    try {
      await ask();
    } finally {
      network.mockRestore();
    }
    expect(sent).toEqual([["https://api.openai.com/v1/chat/completions", `Bearer ${process.env.LLM_API_KEY}`]]);
    expect(JSON.stringify(sent)).not.toContain(stored);
    expect(requests()).toEqual([]);
  });

  test("with the private network guard on, a stored address gets no request", async () => {
    await save(at(typed));
    setEgressFlag("true");
    expect(await ask()).toBe(unknownSettingSentence("LLM_API_URL", "address-held"));
    expect(requests()).toEqual([]);
  });

  test("a sealed key copied into a connection's password is not in the answer of GET /api/storage", async () => {
    const key = await save(at(typed));
    const store = (await getStorageProvider())!;
    const password = randomUUID();
    const connection = { id: "c1", name: "c1", type: "postgres", host: "db.internal", user: "app", password };
    await store.setCollection(OWNER, "connections", [connection as unknown as DatabaseConnection]);
    const read = async () => (await getStorage(new NextRequest("http://localhost/api/storage"))).text();
    expect(await read()).toContain(password);

    const sealed = sealedRow();
    const [{ data }] = sql<{ data: string }>("SELECT data FROM user_storage WHERE collection = 'connections'");
    const [record] = JSON.parse(data) as Record<string, unknown>[];
    sql(
      "UPDATE user_storage SET data = ? WHERE collection = 'connections'",
      JSON.stringify([{ ...record, password: sealed }]),
    );

    const answer = await read();
    expect(answer).toContain("db.internal");
    expect(answer).not.toContain(key);
    expect(answer).not.toContain(sealed);
  });
});
