/**
 * GET /api/admin/discovery: the status of each platform discovery source, CapRover and Kubernetes, for the admin
 * Overview card.
 *
 * The discovery loader runs for real against export files in a temp directory. Only getSession is
 * replaced, spread over the real @/lib/auth (pattern: tests/api/agent/config.test.ts), so
 * readCookieSecureOverride and isLoopbackHost stay real. getDiscoveryStatus is wrapped so one case
 * can make it throw and the 403 case can prove it never ran.
 */
import { beforeAll, afterAll, afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as realAuth from "@/lib/auth";
import * as realLoader from "@/lib/seed/discovery-loader";
import * as realKubernetesLoader from "@/lib/seed/kubernetes-discovery-loader";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import { logger } from "@/lib/logger";
import { resetSecurityConfigWarnings } from "@/lib/security/config";
import { parseResponseJSON } from "../../helpers/mock-next";
import { kubernetesExport } from "../../helpers/kubernetes-discovery-fixture";
import { forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import { servingBundledCommittedPackagesWithFunctions } from "../../helpers/committed-package-catalog";

// PostgreSQL, the connection type the cases here name, is served by its provider package (#3177), so the file installs
// the catalog serving it.
// A discovered service is connected by its provider package's discovery function, so the package serves its functions.
const SERVED = await servingBundledCommittedPackagesWithFunctions("provider-postgres");
beforeAll(() => installServerCatalog(SERVED));
afterAll(forgetServerCatalog);

const ADMIN: realAuth.UserPayload = { role: "admin", username: "admin" };
const mockGetSession = mock(async (): Promise<realAuth.UserPayload | null> => ADMIN);

const realGetDiscoveryStatus = realLoader.getDiscoveryStatus;
let discoveryFailure: Error | null = null;
let discoveryCalls = 0;
const realGetKubernetesDiscoveryStatus = realKubernetesLoader.getKubernetesDiscoveryStatus;
let kubernetesFailure: Error | null = null;
let kubernetesCalls = 0;

// Spread over the real modules: a partial replacement stays installed process-wide and breaks the
// next import of an export this file forgot.
mock.module("@/lib/auth", () => ({
  ...realAuth,
  getSession: mockGetSession,
  readSession: mock(async () => {
    const s = await mockGetSession();
    return s ? { kind: "authenticated", session: s } : { kind: "anonymous" };
  }),
}));
mock.module("@/lib/seed/discovery-loader", () => ({
  ...realLoader,
  getDiscoveryStatus: async (deps?: realLoader.DiscoveryDeps) => {
    discoveryCalls += 1;
    if (discoveryFailure) throw discoveryFailure;
    return realGetDiscoveryStatus(deps);
  },
}));

mock.module("@/lib/seed/kubernetes-discovery-loader", () => ({
  ...realKubernetesLoader,
  getKubernetesDiscoveryStatus: async (deps?: realKubernetesLoader.KubernetesDiscoveryDeps) => {
    kubernetesCalls += 1;
    if (kubernetesFailure) throw kubernetesFailure;
    return realGetKubernetesDiscoveryStatus(deps);
  },
}));

const { GET } = await import("@/app/api/admin/discovery/route");

interface DiscoveryBody {
  discovery: realLoader.DiscoveryStatus | null;
  kubernetesDiscovery: realKubernetesLoader.KubernetesDiscoveryStatus | null;
  transport?: { plainHttp: boolean; cookieSecureOff: boolean };
}

const ENV_KEYS = [
  "SEED_DISCOVERY_PATH",
  "SEED_DISCOVERY_MAX_AGE_MS",
  "SEED_CACHE_TTL_MS",
  "SEED_CONFIG_PATH",
  "AUTH_COOKIE_SECURE",
  "TRUST_PROXY_HEADERS",
  "RATE_LIMIT_QUERY_MAX",
  "GOVERNANCE_SOURCE",
  "SEED_KUBERNETES_DISCOVERY_PATH",
  "SEED_KUBERNETES_DISCOVERY_MAX_AGE_MS",
] as const;
const savedEnv: Record<string, string | undefined> = {};

const dir = mkdtempSync(join(tmpdir(), "libredb-admin-discovery-"));
const exportPath = join(dir, "services.json");
const kubernetesExportPath = join(dir, "export.json");
const PG_PASSWORD = "pg-discovered-secret-value";

function service(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "svc-pgtest",
    name: "pgtest",
    appName: "pgtest",
    host: "srv-captain--pgtest",
    image: "postgres:16",
    env: { POSTGRES_USER: "postgres", POSTGRES_PASSWORD: PG_PASSWORD, POSTGRES_DB: "appdb" },
    requirepassEnv: null,
    tasks: { running: 1, desired: 1 },
    ...overrides,
  };
}

function writeExport(overrides: Record<string, unknown> = {}): void {
  const now = new Date().toISOString();
  const body = {
    version: 1,
    platform: "caprover",
    generatedAt: now,
    checkedAt: now,
    status: { ok: true },
    network: { name: "captain-overlay-network", id: "jolhlap6b0rctoqh21rk8sidt" },
    services: [service()],
    excluded: [],
    ...overrides,
  };
  writeFileSync(exportPath, JSON.stringify(body));
}

function request(url = "http://localhost:3000/api/admin/discovery", headers: Record<string, string> = {}): Request {
  return new Request(url, { headers });
}

async function answer(req: Request = request()): Promise<{ status: number; body: DiscoveryBody }> {
  const res = await GET(req);
  return { status: res.status, body: await parseResponseJSON<DiscoveryBody>(res) };
}

/** The audit events a console.log spy captured: one JSON line each. */
function auditLines(sink: { mock: { calls: unknown[][] } }): Array<Record<string, unknown>> {
  return sink.mock.calls.map((call) => JSON.parse(String(call[0])) as Record<string, unknown>);
}

beforeEach(() => {
  for (const key of ENV_KEYS) {
    savedEnv[key] = process.env[key];
    delete process.env[key];
  }
  // A path that never exists: no developer seed file can change which ids are taken.
  process.env.SEED_CONFIG_PATH = join(dir, "no-seed-file.yaml");
  process.env.SEED_DISCOVERY_MAX_AGE_MS = "60000";
  rmSync(exportPath, { force: true });
  rmSync(kubernetesExportPath, { force: true });
  realLoader.resetDiscoveryCache();
  realKubernetesLoader.resetKubernetesDiscoveryCache();
  clearRateLimitState();
  resetSecurityConfigWarnings();
  realAuth.resetCookieSecurityWarning();
  discoveryFailure = null;
  discoveryCalls = 0;
  kubernetesFailure = null;
  kubernetesCalls = 0;
  mockGetSession.mockImplementation(async () => ADMIN);
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    const value = savedEnv[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  realLoader.resetDiscoveryCache();
  realKubernetesLoader.resetKubernetesDiscoveryCache();
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("GET /api/admin/discovery: access", () => {
  // guardRoute rejects a missing session before the route's own role check runs.
  test("returns 401 when no session exists", async () => {
    mockGetSession.mockResolvedValueOnce(null);
    process.env.SEED_DISCOVERY_PATH = exportPath;
    writeExport();

    const res = await GET(request());
    const data = await parseResponseJSON<{ error: string; code: string }>(res);

    expect(res.status).toBe(401);
    expect(data).toEqual({ error: "Authentication required", code: "AUTH_REQUIRED" });
    expect(discoveryCalls).toBe(0);
  });

  // A standard user learns nothing: the body is the unchanged 403 and the loader never runs. The
  // refusal is recorded as a permission_denied event with reason insufficient_role.
  test("returns 403 for a non-admin user without reading the discovery status", async () => {
    mockGetSession.mockResolvedValueOnce({ role: "user", username: "user" });
    process.env.SEED_DISCOVERY_PATH = exportPath;
    writeExport();
    const sink = spyOn(console, "log").mockImplementation(() => {});

    try {
      const res = await GET(request());
      const data = await parseResponseJSON<{ error: string; code?: string }>(res);

      expect(res.status).toBe(403);
      expect(data).toEqual({ error: "Unauthorized. Admin access required.", code: "ADMIN_REQUIRED" });
      expect(discoveryCalls).toBe(0);
      expect(auditLines(sink)).toEqual([
        expect.objectContaining({
          event: "permission_denied",
          reason: "insufficient_role",
          actor: "user",
          route: "GET /api/admin/discovery",
        }),
      ]);
    } finally {
      sink.mockRestore();
    }
  });

  // The route is metered on the query bucket and no other: the ai bucket allows 20 a minute by
  // default, so a route moved there would still answer 200 to all four requests below. The limit is
  // lowered for this test only: the file's afterEach restores it with the rest of the environment,
  // and the spent counters are cleared here so no later test starts with them.
  test("is metered on the query bucket: the third request in a window answers 429", async () => {
    process.env.RATE_LIMIT_QUERY_MAX = "2";
    const sink = spyOn(console, "log").mockImplementation(() => {});

    try {
      const first = await GET(request());
      const second = await GET(request());
      const third = await GET(request());
      const fourth = await GET(request());

      expect([first.status, second.status, third.status, fourth.status]).toEqual([200, 200, 429, 429]);
      // Only the first refusal in a window is audited, and the event names the bucket that refused it.
      expect(auditLines(sink)).toEqual([
        expect.objectContaining({
          event: "rate_limit_exceeded",
          bucket: "query",
          actor: "admin",
          route: "GET /api/admin/discovery",
        }),
      ]);
    } finally {
      sink.mockRestore();
      clearRateLimitState();
    }
  });
});

describe("GET /api/admin/discovery: states", () => {
  test("answers both sources null, and no transport, when neither export path is set", async () => {
    const { status, body } = await answer();

    expect(status).toBe(200);
    expect(body).toEqual({ discovery: null, kubernetesDiscovery: null });
  });

  test("answers state ok with the connected list and the skipped entries", async () => {
    process.env.SEED_DISCOVERY_PATH = exportPath;
    writeExport({
      services: [
        service(),
        // A repository match whose host breaks the host pattern: skipped with a reason.
        service({ id: "svc-legacy", name: "Legacy_DB", appName: "Legacy_DB", host: "Legacy_DB" }),
        // Not a database image: ignored without being counted as skipped.
        service({ id: "svc-web", name: "web", appName: "web", host: "srv-captain--web", image: "nginx:1.27", env: {} }),
      ],
    });

    const { status, body } = await answer();

    expect(status).toBe(200);
    expect(body.discovery?.platform).toBe("caprover");
    expect(body.discovery?.state).toBe("ok");
    expect(body.discovery?.error).toBeNull();
    expect(body.discovery?.connected).toEqual([{ name: "pgtest (PostgreSQL)", type: "postgres" }]);
    expect(body.discovery?.skipped.map((entry) => entry.appName)).toEqual(["Legacy_DB"]);
    // The route passes the loader's status through unchanged.
    expect(body.discovery).toEqual(JSON.parse(JSON.stringify(await realGetDiscoveryStatus())));
  });

  test("never carries a host name or an environment value", async () => {
    process.env.SEED_DISCOVERY_PATH = exportPath;
    writeExport();

    const { body } = await answer();
    const text = JSON.stringify(body);

    expect(text).not.toContain(PG_PASSWORD);
    expect(text).not.toContain("srv-captain--");
  });

  test("answers state waiting while the export file does not exist", async () => {
    process.env.SEED_DISCOVERY_PATH = exportPath;

    const { status, body } = await answer();

    expect(status).toBe(200);
    expect(body.discovery?.state).toBe("waiting");
    expect(body.discovery?.connected).toEqual([]);
  });

  test("answers state error with code invalid_export for an unparsable file", async () => {
    process.env.SEED_DISCOVERY_PATH = exportPath;
    writeFileSync(exportPath, '{"version": 1, "platform": "capr');

    const { body } = await answer();

    expect(body.discovery?.state).toBe("error");
    expect(body.discovery?.error?.code).toBe("invalid_export");
    expect(body.discovery?.connected).toEqual([]);
  });

  test("answers state error with the exporter's code before the first successful scan", async () => {
    process.env.SEED_DISCOVERY_PATH = exportPath;
    writeExport({
      generatedAt: null,
      services: [],
      network: null,
      status: { ok: false, code: "swarm_unavailable", httpStatus: 503, message: "This node is not a swarm manager." },
    });

    const { body } = await answer();

    expect(body.discovery?.state).toBe("error");
    expect(body.discovery?.error?.code).toBe("swarm_unavailable");
    expect(body.discovery?.generatedAt).toBeNull();
    expect(body.discovery?.connected).toEqual([]);
  });

  test("answers state error and still serves the last good scan while it is fresh", async () => {
    process.env.SEED_DISCOVERY_PATH = exportPath;
    writeExport({ status: { ok: false, code: "docker_error", httpStatus: 500, message: "server error" } });

    const { body } = await answer();

    expect(body.discovery?.state).toBe("error");
    expect(body.discovery?.error?.code).toBe("docker_error");
    expect(body.discovery?.connected).toEqual([{ name: "pgtest (PostgreSQL)", type: "postgres" }]);
  });

  test("answers state stale and withdraws the connections once generatedAt is older than the max age", async () => {
    process.env.SEED_DISCOVERY_PATH = exportPath;
    writeExport({ generatedAt: new Date(Date.now() - 120_000).toISOString() });

    const { body } = await answer();

    expect(body.discovery?.state).toBe("stale");
    expect(body.discovery?.connected).toEqual([]);
  });

  test("answers 500 through createErrorResponse when reading the status throws", async () => {
    process.env.SEED_DISCOVERY_PATH = exportPath;
    discoveryFailure = new Error("discovery status read failed");
    const error = spyOn(logger, "error").mockImplementation(() => {});

    try {
      const res = await GET(request());
      const data = await parseResponseJSON<{ error: string; code: string; statusCode: number }>(res);

      expect(res.status).toBe(500);
      expect(data).toEqual({ error: "discovery status read failed", code: "INTERNAL_ERROR", statusCode: 500 });
      expect(error).toHaveBeenCalled();
    } finally {
      error.mockRestore();
    }
  });
});

// Governance mode switches discovery off (docs/SEED_CONNECTIONS.md#governance-mode). The boot check refuses
// SEED_DISCOVERY_PATH under governance, and the route answers null where it was bypassed, without asking the loader.
describe("GET /api/admin/discovery: governance", () => {
  test("governance answers discovery null", async () => {
    // Control: without governance the export is read and reported.
    process.env.SEED_DISCOVERY_PATH = exportPath;
    writeExport();
    expect((await answer()).body.discovery?.state).toBe("ok");
    discoveryCalls = 0;
    kubernetesCalls = 0;

    process.env.GOVERNANCE_SOURCE = "postgres";
    process.env.SEED_KUBERNETES_DISCOVERY_PATH = kubernetesExportPath;
    writeFileSync(kubernetesExportPath, JSON.stringify(kubernetesExport(Date.now())));
    const { status, body } = await answer();

    expect(status).toBe(200);
    expect(body).toEqual({ discovery: null, kubernetesDiscovery: null });
    expect(discoveryCalls).toBe(0);
    expect(kubernetesCalls).toBe(0);
  });

  test("governance keeps the admin check: a standard user gets the shared 403", async () => {
    process.env.SEED_DISCOVERY_PATH = exportPath;
    writeExport();
    process.env.GOVERNANCE_SOURCE = "postgres";
    mockGetSession.mockResolvedValueOnce({ role: "user", username: "user" });
    const sink = spyOn(console, "log").mockImplementation(() => {});

    try {
      const res = await GET(request());

      expect(res.status).toBe(403);
      expect(await parseResponseJSON<{ error: string; code?: string }>(res)).toEqual({
        error: "Unauthorized. Admin access required.",
        code: "ADMIN_REQUIRED",
      });
      expect(discoveryCalls).toBe(0);
    } finally {
      sink.mockRestore();
    }
  });
});

describe("GET /api/admin/discovery: transport", () => {
  beforeEach(() => {
    process.env.SEED_DISCOVERY_PATH = exportPath;
    writeExport();
  });

  test("plainHttp is false for a loopback request", async () => {
    const { body } = await answer(request("http://localhost:3000/api/admin/discovery"));

    expect(body.transport).toEqual({ plainHttp: false, cookieSecureOff: false });
  });

  test("plainHttp is true for http on a public host", async () => {
    const { body } = await answer(request("http://studio.example.com/api/admin/discovery"));

    expect(body.transport).toEqual({ plainHttp: true, cookieSecureOff: false });
  });

  test("plainHttp follows a trusted X-Forwarded-Proto of https", async () => {
    const { body } = await answer(
      request("http://studio.example.com/api/admin/discovery", { "x-forwarded-proto": "https" }),
    );

    expect(body.transport?.plainHttp).toBe(false);
  });

  // The template ships AUTH_COOKIE_SECURE=false, so the cookie can still travel over http on the
  // same domain while the admin browses over https.
  test("cookieSecureOff is true for an https request when AUTH_COOKIE_SECURE is false", async () => {
    process.env.AUTH_COOKIE_SECURE = "false";

    const { body } = await answer(request("https://studio.example.com/api/admin/discovery"));

    expect(body.transport).toEqual({ plainHttp: false, cookieSecureOff: true });
  });

  test("cookieSecureOff is false when AUTH_COOKIE_SECURE is true or unset", async () => {
    process.env.AUTH_COOKIE_SECURE = "true";
    expect((await answer()).body.transport?.cookieSecureOff).toBe(false);

    delete process.env.AUTH_COOKIE_SECURE;
    expect((await answer()).body.transport?.cookieSecureOff).toBe(false);
  });
});

describe("GET /api/admin/discovery: the Kubernetes source", () => {
  test("answers the Kubernetes source alone, with transport, when only its export path is set", async () => {
    process.env.SEED_KUBERNETES_DISCOVERY_PATH = kubernetesExportPath;
    writeFileSync(kubernetesExportPath, JSON.stringify(kubernetesExport(Date.now())));

    const { status, body } = await answer();

    expect(status).toBe(200);
    expect(body.discovery).toBeNull();
    expect(body.kubernetesDiscovery?.state).toBe("ok");
    expect(body.kubernetesDiscovery?.connected.map((entry) => entry.name)).toEqual([
      "team-a/orders (CloudNativePG)",
      "team-b/analytics (CloudNativePG)",
      "prod/billing-db (CloudNativePG)",
    ]);
    expect(body.kubernetesDiscovery?.namespaces.map((entry) => entry.name)).toEqual(["prod", "team-a", "team-b"]);
    expect(body.transport).toEqual({ plainHttp: false, cookieSecureOff: false });
    // The route passes the loader's status through unchanged.
    expect(body.kubernetesDiscovery).toEqual(JSON.parse(JSON.stringify(await realGetKubernetesDiscoveryStatus())));
  });

  test("answers both sources side by side", async () => {
    process.env.SEED_DISCOVERY_PATH = exportPath;
    writeExport();
    process.env.SEED_KUBERNETES_DISCOVERY_PATH = kubernetesExportPath;

    const { body } = await answer();

    expect(body.discovery?.state).toBe("ok");
    expect(body.kubernetesDiscovery?.state).toBe("waiting");
  });

  test("never carries a Secret value or a host name", async () => {
    process.env.SEED_KUBERNETES_DISCOVERY_PATH = kubernetesExportPath;
    writeFileSync(kubernetesExportPath, JSON.stringify(kubernetesExport(Date.now())));

    const text = JSON.stringify((await answer()).body);

    expect(text).toContain("team-a/orders (CloudNativePG)");
    expect(text).not.toContain("not-a-real-password");
    expect(text).not.toContain("-rw.");
  });

  test("answers 500 through createErrorResponse when reading the Kubernetes status throws", async () => {
    process.env.SEED_KUBERNETES_DISCOVERY_PATH = kubernetesExportPath;
    kubernetesFailure = new Error("boom");
    const sink = spyOn(logger, "error").mockImplementation(() => {});

    try {
      const res = await GET(request());
      expect(res.status).toBe(500);
    } finally {
      sink.mockRestore();
    }
  });
});
