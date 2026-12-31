/**
 * The Kubernetes access review holds MCP and the agent off (docs/SECURITY_CONTROLS.md, control 1.12): an MCP token and an agent
 * run carry no groups record, so no review could decide which reviewed connections they open, and this version runs
 * neither while `KUBERNETES_ACCESS_REVIEW` is on, whatever LIBREDB_MCP_ENABLED, LIBREDB_AGENT_ENABLED and the AI
 * configuration say. The boot preflight refuses an environment that switches either on; this file proves that both
 * stay off when that check is bypassed: the review, both switches and a configured model are all set after boot.
 * openshift sign-in runs the review whatever the switch says, so `NEXT_PUBLIC_AUTH_PROVIDER=openshift` alone holds
 * both as well, refuses password sign-in and hides the built-in sample (control 3.30).
 *
 * Every route under src/app/api/agent/ is found on disk, so a route added later is held here without editing this
 * file. A provider is counted where it is built: a database session by the connect of the fake package session the
 * seed's engine is served with (tests/helpers/fake-package-provider.ts), which every path to that database reaches, and a model by the agent's one model factory. The control at the
 * end builds each of them with the review off, so a count of zero is the hold's and not a request that could reach
 * nothing. Identity is held open, so every answer here is the hold's and never an identity refusal.
 */
import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test, beforeAll } from "bun:test";
import { forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import * as mcpRoute from "@/app/api/mcp/route";
import * as modelAdapter from "@/lib/agent/model-adapter";
import * as auth from "@/lib/auth";
import { logger } from "@/lib/logger";
import * as accountCheck from "@/lib/mcp/account-check";
import { configureAgentModel, restoreAgentModel } from "../helpers/agent-model-env";
import { closeWorld, openFilesUnder } from "../helpers/local-world";
import { countMethod, pinMcpTestEnvironment, resetMcpTestState, writeSeedFile } from "../helpers/mcp-fixtures";
import { legacyPost, readJsonRpc } from "../helpers/mcp-harness";
import { mintTestToken, useMcpChannel } from "../helpers/mcp-token";
import { discoverRoutes } from "./helpers/discover-routes";
import { mcpRequest } from "./helpers/mcp-requests";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import {
  openedPackageStandIn,
  FakePackageProvider,
  fakePackageCatalog,
  PACKAGE_STAND_IN,
  resetFakePackage,
} from "../helpers/fake-package-provider";

beforeAll(async () => installServerCatalog(await fakePackageCatalog()));
afterAll(forgetServerCatalog);

/** The fake's read answers one row; a case that reads rows reads these. */
beforeEach(() => {
  FakePackageProvider.answer = () => ({ rows: [{ id: 1 }], fields: ["id"], rowCount: 1, executionTime: 1 });
});
afterEach(resetFakePackage);

test("the provider the factory built is the fake", async () => {
  expect(await openedPackageStandIn()).toBeInstanceOf(FakePackageProvider);
});

beforeAll(() => installHostCore(createHostCore(), "test"));
afterAll(forgetHostCore);

pinMcpTestEnvironment();

const ROOT = resolve(import.meta.dir, "../..");
const AGENT_ROUTES = discoverRoutes(join(ROOT, "src/app/api/agent"));
const HANDLERS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;

/** The value each dynamic segment of an agent route takes; a segment missing here fails the test that meets it. */
const SEGMENT_VALUES: Readonly<Record<string, string>> = {
  runId: "arun_0123456789abcdef",
  correlationId: "corr_access_review_hold",
  conversationId: "arun_access_review_hold",
  resultId: "r1",
};

/** One body every agent handler can read: a question to ask and an action to take. */
const AGENT_BODY = {
  permission: "read-data",
  objective: "why is checkout slow",
  connectionId: "seed:shop",
  action: "pause",
};

const SESSION: auth.UserPayload = {
  role: "admin",
  username: "alice@example.com",
  idpSubject: "0f6c8d3e-5b1a-4c2e-9d7f-2a4b6c8e0f13",
  idpIssuer: "https://idp.example.com/realms/libredb",
};

/** Set here for one test each and put back afterwards. */
const ENV_NAMES = [
  "KUBERNETES_ACCESS_REVIEW",
  "NEXT_PUBLIC_AUTH_PROVIDER",
  "LIBREDB_AGENT_ENABLED",
  "WORKFLOW_LOCAL_DATA_DIR",
  "SEED_CONFIG_PATH",
] as const;

type Handler = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>;

const dir = mkdtempSync(join(tmpdir(), "libredb-access-review-holds-"));
const ledgerDir = join(dir, "ledger");
const saved = new Map<string, string | undefined>();
let restoreChannel: () => void = () => {};
let spies: { mockRestore(): void }[] = [];

beforeEach(() => {
  for (const name of ENV_NAMES) saved.set(name, process.env[name]);
  process.env.NEXT_PUBLIC_AUTH_PROVIDER = "oidc";
  process.env.LIBREDB_AGENT_ENABLED = "true";
  process.env.WORKFLOW_LOCAL_DATA_DIR = ledgerDir;
  restoreChannel = useMcpChannel();
  configureAgentModel();
  writeSeedFile(dir, [{ id: "shop", type: PACKAGE_STAND_IN.type, database: "shop" }]);
  spies = [
    spyOn(auth, "getSession").mockResolvedValue(SESSION),
    spyOn(auth, "readSession").mockImplementation(async () => {
      const s = await auth.getSession();
      return s ? { kind: "authenticated", session: s } : { kind: "anonymous" };
    }),
    spyOn(accountCheck, "mcpTokenOwnerAllowed").mockResolvedValue(true),
    // The start of a run logs a model it could not build; the count is what is read.
    spyOn(logger, "warn").mockImplementation(() => {}),
  ];
});

afterEach(async () => {
  for (const spy of spies) spy.mockRestore();
  restoreAgentModel();
  restoreChannel();
  for (const [name, value] of saved) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  // Windows refuses to remove a file that is still open; Linux removes it and says nothing, so the list is read first.
  const open = existsSync(ledgerDir) ? openFilesUnder(ledgerDir) : [];
  rmSync(ledgerDir, { recursive: true, force: true });
  await resetMcpTestState();
  expect(open).toEqual([]);
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

/**
 * A run_libredb_read call on the seeded database, the MCP request that builds a provider when it runs: the statement
 * tool of the package stand-in's engine, LibreDB, whose package the fake session serves, as its package declares it.
 */
function runReadQuery(token: string): Request {
  return legacyPost(
    {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "run_libredb_read", arguments: { connection_id: "seed:shop", statement: "get users:1" } },
    },
    { token },
  );
}

/** Counts the database providers and the models built while `action` runs. Every model build is refused. */
async function countBuilds(action: () => Promise<void>): Promise<{ connects: number; models: number }> {
  const connects = countMethod(FakePackageProvider.prototype, "connect");
  const models = spyOn(modelAdapter, "createAgentModel").mockImplementation(async () => {
    throw new Error("this suite builds no model");
  });
  try {
    await action();
    return { connects: connects.calls, models: models.mock.calls.length };
  } finally {
    connects.restore();
    models.mockRestore();
  }
}

/** Calls one agent handler as Next.js would, with every dynamic segment filled in. */
async function callAgentHandler(key: string, method: string, handler: Handler): Promise<Response> {
  const segments = [...key.matchAll(/\[(\w+)\]/g)].map(([, name]) => name);
  const missing = segments.filter((name) => !(name in SEGMENT_VALUES));
  if (missing.length > 0) throw new Error(`agent route "${key}" has segments this test has no value for: ${missing}`);
  const path = key.replace(/\[(\w+)\]/g, (_segment, name: string) => SEGMENT_VALUES[name]);
  const withBody = method === "POST" || method === "PUT" || method === "PATCH";
  const request = new Request(`http://localhost:3000/api/agent/${path}`, {
    method,
    headers: { "content-type": "application/json" },
    ...(withBody ? { body: JSON.stringify(AGENT_BODY) } : {}),
  });
  const params = Object.fromEntries(segments.map((name) => [name, SEGMENT_VALUES[name]]));
  return handler(request, { params: Promise.resolve(params) });
}

describe("control 1.12, 3.30: the Kubernetes access review holds MCP and the agent off", () => {
  test("the walk finds the agent routes, the probe among them", () => {
    const keys = AGENT_ROUTES.map(([key]) => key);
    expect(keys.length).toBeGreaterThanOrEqual(7);
    expect(keys).toContain("config");
    expect(keys).toContain("runs");
  });

  test.each([
    { mode: "oidc", review: "on", names: "KUBERNETES_ACCESS_REVIEW" },
    { mode: "openshift", review: undefined, names: "NEXT_PUBLIC_AUTH_PROVIDER" },
  ])(
    "with NEXT_PUBLIC_AUTH_PROVIDER=$mode and KUBERNETES_ACCESS_REVIEW=$review, LIBREDB_MCP_ENABLED=true and an LLM configured, /api/mcp and every agent route answer 404, agent/config reports the agent off, and no provider is constructed",
    async ({ mode, review, names }) => {
      process.env.NEXT_PUBLIC_AUTH_PROVIDER = mode;
      if (review === undefined) delete process.env.KUBERNETES_ACCESS_REVIEW;
      else process.env.KUBERNETES_ACCESS_REVIEW = review;
      const token = await mintTestToken();
      const answered: string[] = [];

      const builds = await countBuilds(async () => {
        for (const request of [runReadQuery(token), ...["GET", "DELETE"].map((method) => withBearer(method, token))]) {
          const response = await mcpServe(request);
          // Read whole before any assertion, so a call that was served has ended before the next test starts.
          const body = await response.text();
          expect(response.status, `${request.method} /api/mcp`).toBe(404);
          expect(JSON.parse(body)).toEqual({ error: "MCP is not enabled on this server" });
          answered.push(`${request.method} /api/mcp`);
        }

        for (const [key, load] of AGENT_ROUTES) {
          const routeModule = await load();
          for (const method of HANDLERS) {
            const handler = routeModule[method] as Handler | undefined;
            if (handler === undefined) continue;
            const label = `${method} /api/agent/${key}`;
            const response = await callAgentHandler(key, method, handler);
            answered.push(label);
            if (key === "config") {
              // The probe answers for the surface instead of being one: the agent is off, and the hold is the reason.
              expect(response.status, label).toBe(200);
              const body = (await response.json()) as { enabled: unknown; reason: unknown; detail: string };
              expect(body).toMatchObject({ enabled: false, reason: "ACCESS_REVIEW_HOLD" });
              expect(body.detail).toStartWith(names);
            } else {
              expect(response.status, label).toBe(404);
            }
          }
        }
      });

      expect(answered).toContain("POST /api/agent/runs");
      expect(answered).toContain("GET /api/agent/config");
      expect(builds).toEqual({ connects: 0, models: 0 });
      // No run service was reached either: the durable ledger was never opened.
      expect(existsSync(ledgerDir)).toBe(false);
    },
  );

  test("openshift sign-in alone refuses password sign-in with 403 and hides the built-in sample unless asked for", async () => {
    process.env.NEXT_PUBLIC_AUTH_PROVIDER = "openshift";
    delete process.env.KUBERNETES_ACCESS_REVIEW;
    // A built-in sample offered to every role, as a bundled package declares one: the planted second sample, since
    // LibreDB's sample, this case's subject until #3182, is its provider package's declared sample.
    const { SECOND_SAMPLE_ENGINE, SECOND_SAMPLE_SWITCH } = await import("../helpers/planted-declared-sample");
    const savedSample = process.env[SECOND_SAMPLE_SWITCH];
    const { POST: login } = await import("@/app/api/auth/login/route");
    const { sampleEnabled } = await import("@/lib/seed/samples");
    const isSampleEnabled = () =>
      sampleEnabled(SECOND_SAMPLE_ENGINE, { roles: ["*"], switchVariable: SECOND_SAMPLE_SWITCH });
    try {
      const request = new Request("http://localhost:3000/api/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "admin@libredb.org", password: "not-a-real-password-holds" }),
      });
      const response = await login(request as never);
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ success: false });
      delete process.env[SECOND_SAMPLE_SWITCH];
      expect(isSampleEnabled()).toBe(false);
      process.env[SECOND_SAMPLE_SWITCH] = "true";
      expect(isSampleEnabled()).toBe(true);
    } finally {
      if (savedSample === undefined) delete process.env[SECOND_SAMPLE_SWITCH];
      else process.env[SECOND_SAMPLE_SWITCH] = savedSample;
    }
  });

  test("the control: with the review off, the same MCP call connects, a question builds a model and the probe opens the ledger", async () => {
    process.env.KUBERNETES_ACCESS_REVIEW = "off";
    const token = await mintTestToken();
    const runs = AGENT_ROUTES.find(([key]) => key === "runs");
    const config = AGENT_ROUTES.find(([key]) => key === "config");
    if (runs === undefined || config === undefined) throw new Error("the runs and config agent routes moved");

    const builds = await countBuilds(async () => {
      expect((await readJsonRpc(await mcpServe(runReadQuery(token)))).error).toBeUndefined();
      const asked = await callAgentHandler("runs", "POST", (await runs[1]()).POST as unknown as Handler);
      expect(asked.status).toBe(202);
      try {
        // Its drive goes on behind the answer and needs the ledger's directory, so the test waits for its end.
        await endOfRun(((await asked.json()) as { runId: string }).runId);
        const probe = await callAgentHandler("config", "GET", (await config[1]()).GET as unknown as Handler);
        expect(await probe.json()).toMatchObject({ enabled: true, ledgerVerified: true });
      } finally {
        // The accepted question built the runtime's world, closed here so that the ledger's folder can be removed.
        const { getWorld } = await import("workflow/runtime");
        await closeWorld(await getWorld());
      }
    });

    expect(builds).toEqual({ connects: 1, models: 2 });
    expect(existsSync(ledgerDir)).toBe(true);
  });
});

/** Waits until the run has ended, which it does soon: its model cannot be built. */
async function endOfRun(runId: string): Promise<void> {
  const { GET } = (await import("@/app/api/agent/runs/[runId]/route")) as unknown as { GET: Handler };
  for (let read = 0; read < 200; read += 1) {
    const request = new Request(`http://localhost:3000/api/agent/runs/${runId}`);
    const answer = await GET(request, { params: Promise.resolve({ runId }) });
    const { record } = (await answer.json()) as { record: { events: readonly { kind: string }[] } };
    if (record.events.some(({ kind }) => kind === "run-finished")) return;
    await Bun.sleep(10);
  }
  throw new Error("the run has not ended");
}

/** A GET or DELETE to /api/mcp with the token as its bearer. */
function withBearer(method: string, token: string): Request {
  return mcpRequest(method, { authorization: `Bearer ${token}` });
}

/** The /api/mcp route's handler for the request's method. */
function mcpServe(request: Request): Promise<Response> {
  if (request.method === "POST") return mcpRoute.POST(request);
  if (request.method === "DELETE") return mcpRoute.DELETE(request);
  return mcpRoute.GET(request);
}
