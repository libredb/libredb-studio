/**
 * An engine on this server that is not in use, at every surface that answers for a connection's engine: each says so by
 * the engine's display name or its quoted id, and none calls it unknown, missing or refused, which would send the person
 * to the wrong cause. One catalog holds an engine in use, one not in use and one of a refused package.
 *
 * The last cases read `src/` itself: the files that ask for the refused packages' engines, and the files that decide on
 * the kind of a server's answer, are listed here with what each does for an engine not in use. A new one fails until its
 * author has decided that.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { runHeaderRefusal } from "@/lib/agent/run-ledger-ids";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import { engineRefusal } from "@/lib/catalog/client-catalog";
import { operatorOnlyFieldsOf, servedClientCatalog } from "@/lib/catalog/served-client-catalog";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { EngineNotInUseError } from "@/lib/db/errors";
import { withOneShotTunnel } from "@/lib/db/factory";
import { forgetServerCatalog, installServerCatalog, servedEngineRecord } from "@/lib/db/server-catalog";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import type { DatabaseConnection } from "@/lib/db/types";
import { mcpConnectionUnavailable } from "@/lib/mcp/availability";
import { bundledPackageSamples } from "@/lib/provider-host/declared-samples";
import { parseSavedQueries } from "@/lib/saved-query-import";
import type { ManagedConnection } from "@/lib/seed";
import { detectEngine } from "@/lib/seed/discovery-fingerprint";
import { mapKubernetesDatabase } from "@/lib/seed/kubernetes-discovery-contract";
import { loadOperatorSources, resetCache } from "@/lib/seed/operator-loader";
import { resolveServedConnection } from "@/lib/seed/resolve-connection";
import { admittedFor, admittedManifest, withDialogFacts } from "../../../helpers/package-catalog";

const ADMIN = { role: "admin" as const, username: "admin" };

const realAuth = await import("@/lib/auth");
mock.module("@/lib/auth", () => ({
  ...realAuth,
  getSession: async () => ADMIN,
  readSession: async () => ({ kind: "authenticated", session: ADMIN }),
}));
const { POST: paste } = await import("@/app/api/connections/paste/route");
const { POST: importConnection } = await import("@/app/api/connections/import/route");
const { POST: disconnect } = await import("@/app/api/db/disconnect/route");

const IDLE = "acmeidle";
const NAME = "Acme Idle";
const IMAGE = "acme/idle";
const CONNECTION = {
  id: "c1",
  name: "c1",
  type: IDLE,
  host: "db.internal",
  createdAt: new Date(0),
} as unknown as DatabaseConnection;

/** A resource kind in the smallest form the manifest's schema takes. */
const IDLE_KIND = {
  slug: "idle",
  label: "Acme Idle Operator",
  group: "idle.acme.example",
  version: "v1",
  kind: "Idle",
  plural: "idles",
  service: { name: "{name}-svc" },
  secret: {
    type: "example.test/idle-auth",
    name: "{name}-app",
    kept: ["username", "password"],
  },
};

/** How often anything of the idle package ran: a function of its table, or a member of its implementation. */
let packageCalls = 0;
const counted = () => {
  packageCalls += 1;
  throw new Error("the package of an engine not in use was called");
};

const scratch = mkdtempSync(path.join(tmpdir(), "libredb-not-in-use-"));
const saved = { seed: process.env.SEED_CONFIG_PATH, enabled: process.env.LIBREDB_ENABLED_PROVIDERS };

beforeAll(() => {
  delete process.env.LIBREDB_ENABLED_PROVIDERS;
  const seed = path.join(scratch, "seed.json");
  const entry = { id: "idle", name: "idle", type: IDLE, host: "db.internal", roles: ["*"] };
  writeFileSync(seed, JSON.stringify({ version: "1", connections: [entry] }));
  process.env.SEED_CONFIG_PATH = seed;
  resetCache();

  const idle = admittedManifest(IDLE, (engine) => {
    withDialogFacts(engine);
    Object.assign(engine, {
      displayName: NAME,
      discovery: { variants: [{ label: NAME, images: [IMAGE] }], envKeys: ["ACME_IDLE"], connection: "discovered" },
      resourceDiscovery: { connection: "acmeConnect", kinds: [IDLE_KIND] },
    });
  });
  const names = ["discovered", "acmeConnect", "pasteReader", "importer"];
  installServerCatalog(
    composeServerCatalog(
      [
        admittedFor("acme-used", admittedManifest("acmeused"), { bundled: true }),
        admittedFor("acme-idle", idle, {
          bundled: true,
          functions: { [IDLE]: Object.fromEntries(names.map((name) => [name, counted])) },
          impl: { open: counted, close: counted, health: counted } as never,
        }),
      ],
      [{ name: "acme-gone", version: "1.0.0", engines: ["acmegone"], code: "PROVIDER_LOAD_FAILED" }],
      STUDIO_GRANT_REGISTER,
      [],
      (id) => id !== IDLE,
    ),
  );
});

afterAll(() => {
  forgetServerCatalog();
  resetCache();
  rmSync(scratch, { recursive: true, force: true });
  if (saved.seed === undefined) delete process.env.SEED_CONFIG_PATH;
  else process.env.SEED_CONFIG_PATH = saved.seed;
  if (saved.enabled === undefined) delete process.env.LIBREDB_ENABLED_PROVIDERS;
  else process.env.LIBREDB_ENABLED_PROVIDERS = saved.enabled;
});

beforeEach(() => {
  clearRateLimitState();
  packageCalls = 0;
});

/** The message of the `EngineNotInUseError` `run` raises. */
async function refusedWith(run: () => unknown): Promise<string> {
  try {
    await run();
  } catch (error) {
    if (error instanceof EngineNotInUseError) return error.message;
    throw error;
  }
  throw new Error("the engine was opened");
}

/** The sentence `route` answers `body` with, under the code of an engine not in use. */
async function answeredBy(route: (request: never) => Promise<Response>, body: unknown): Promise<string> {
  const request = new Request("http://localhost:3000/", { method: "POST", body: JSON.stringify(body) });
  const response = await route(request as never);
  const answer = (await response.json()) as { error: string; code: string };
  expect([response.status, answer.code]).toEqual([400, "ENGINE_NOT_IN_USE"]);
  return answer.error;
}

/** The reason of an answer that is a skip or a refusal. */
function reasonOf(answer: object | null): string {
  if (answer === null || !("reason" in answer) || typeof answer.reason !== "string") {
    throw new Error(`no reason in ${JSON.stringify(answer)}`);
  }
  return answer.reason;
}

const SURFACES: readonly [string, () => string | Promise<string>][] = [
  ["the record lookup", () => refusedWith(() => servedEngineRecord(IDLE))],
  ["an open", () => refusedWith(() => withOneShotTunnel(CONNECTION, async () => counted()))],
  [
    "the resolve of a request's connection",
    () => refusedWith(() => resolveServedConnection({ connection: CONNECTION }, ADMIN)),
  ],
  ["the paste route", () => answeredBy(paste, { type: IDLE, text: "acmeform://db.internal" })],
  ["the import route", () => answeredBy(importConnection, { type: IDLE, text: "{}" })],
  ["the disconnect route", () => answeredBy(disconnect, { connection: CONNECTION })],
  [
    "MCP's list",
    () => mcpConnectionUnavailable(ADMIN, { ...CONNECTION, managed: true } as unknown as ManagedConnection) ?? "",
  ],
  [
    "the operator seed report",
    async () => (await loadOperatorSources()).reports.flatMap(({ unavailable }) => unavailable)[0]?.reason ?? "",
  ],
  [
    "CapRover discovery",
    () =>
      reasonOf(
        detectEngine({
          id: "s1",
          name: "srv-captain--app1",
          appName: "app1",
          host: "srv-captain--app1",
          image: `${IMAGE}:1`,
          env: {},
          requirepassEnv: null,
          tasks: { running: 1, desired: 1 },
        }),
      ),
  ],
  [
    "Kubernetes discovery",
    () =>
      reasonOf(
        mapKubernetesDatabase({
          kind: IDLE_KIND.slug,
          resource: { metadata: { namespace: "team-a", name: "orders" } },
          secret: { name: "orders-app" },
        }),
      ),
  ],
  ["a stored run", () => runHeaderRefusal({ mode: "planning", engine: IDLE })?.sentence ?? ""],
  ["the browser's gate", () => engineRefusal(servedClientCatalog().catalog, IDLE)?.sentence ?? ""],
  [
    "a backup of saved queries",
    () => {
      const at = new Date(0).toISOString();
      const query = { id: "q", name: "q", query: "SELECT 1", connectionType: IDLE, createdAt: at, updatedAt: at };
      return parseSavedQueries(servedClientCatalog().catalog, JSON.stringify([query])).refused[0]?.error.message ?? "";
    },
  ],
];

describe("an engine that is not in use", () => {
  test.each(SURFACES)("%s says so, and calls nothing of its package", async (_, said) => {
    const text = await said();
    expect(text).toContain("in use");
    expect(text.includes(NAME) || text.includes(`"${IDLE}"`)).toBe(true);
    expect(text).not.toMatch(/No provider for|no admitted provider package|provider package .* refused/);
    expect(packageCalls).toBe(0);
  });

  test("declares no operator field, offers no sample and is not among the refused packages' engines", () => {
    expect(operatorOnlyFieldsOf(IDLE)).toEqual([]);
    const samples = bundledPackageSamples();
    expect(samples.declared).toEqual([]);
    expect([...samples.refused.keys()]).toEqual(["acmegone"]);
  });
});

/** The files of `src/` whose text `pattern` matches, by path from `src/`, without the module that defines the readers. */
function filesOfSource(pattern: RegExp): string[] {
  const root = path.join(import.meta.dir, "..", "..", "..", "..", "src");
  return readdirSync(root, { recursive: true, encoding: "utf8" })
    .map((file) => file.split(path.sep).join("/"))
    .filter((file) => /\.tsx?$/.test(file) && file !== "lib/db/server-catalog.ts")
    .filter((file) => pattern.test(readFileSync(path.join(root, file), "utf8")))
    .sort();
}

describe("the readers of the catalog in Studio's source", () => {
  test("the files that read the refused packages' engines are these, each with its answer for one not in use", () => {
    const readers = {
      "lib/catalog/served-client-catalog.ts": "hands the browser notInUseEngines beside them",
      "lib/governance/preflight.ts": "asks notInUseEngines too",
      // A sample of an engine no one uses is not offered, and that is no fault to report.
      "lib/provider-host/declared-samples.ts": "leaves it out",
    };
    expect(filesOfSource(/\bunavailableEngines\(/)).toEqual(Object.keys(readers));
  });

  test("the files that decide on what the server knows of a type are these, each with its answer for one not in use", () => {
    const readers = {
      "lib/agent/run-ledger-ids.ts": "asks for the kind, before the header's other ids",
      "lib/catalog/served-client-catalog.ts": "no operator field, as for every engine without a record",
      "lib/db/stored-field-classes.ts": "the classes its manifest declares (unloadedFieldClasses)",
      "lib/governance/admission.ts": "PROVIDER_UNKNOWN, a row no user is offered",
      "lib/storage/reseal.ts": "names it in the refusal as on this server and not in use",
    };
    expect(filesOfSource(/\bserverEngine\(/)).toEqual(Object.keys(readers));
  });
});
