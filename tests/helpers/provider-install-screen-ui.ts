/**
 * Answers of the provider install screen's routes as the admin screen's components read them
 * (src/components/admin/providers/screen-types.ts), for the component tests under tests/components/admin/providers/.
 */
import type {
  CatalogAnswer,
  CatalogAnswerRow,
  PlanAnswer,
  RolloutAnswer,
  RolloutReplica,
} from "@/components/admin/providers/screen-types";
import type { ProviderSetVersionSummary } from "@/lib/storage/types";

export const DIGEST_ONE = "1".repeat(64);
export const DIGEST_TWO = "2".repeat(64);
const INTEGRITY = `sha512-${"A".repeat(86)}==`;

export function catalogRow(overrides: Partial<CatalogAnswerRow> = {}): CatalogAnswerRow {
  return {
    name: "@libredb/provider-redis",
    version: "0.1.4",
    engines: ["redis"],
    unpackedSize: 2_500_000,
    native: false,
    stateDirectory: false,
    withdrawn: null,
    installable: true,
    reasons: [],
    inSet: null,
    ...overrides,
  };
}

export function catalogAnswer(
  rows: readonly CatalogAnswerRow[] = [catalogRow()],
  unlisted: CatalogAnswer["unlisted"] = [],
): CatalogAnswer {
  return {
    catalog: { version: "1.3.1", sequence: 15, integrity: INTEGRITY },
    readAt: "2026-12-15T10:00:00.000Z",
    rows,
    unlisted,
  };
}

export function version(number: number, overrides: Partial<ProviderSetVersionSummary> = {}): ProviderSetVersionSummary {
  return {
    version: number,
    digest: number === 1 ? DIGEST_ONE : DIGEST_TWO,
    author: "alice",
    action: "install",
    subject: "@libredb/provider-redis@0.1.4",
    createdAt: "2026-12-15T09:00:00.000Z",
    ...overrides,
  };
}

export function replica(overrides: Partial<RolloutReplica> = {}): RolloutReplica {
  return {
    replica: "studio-0",
    runningVersion: 2,
    runningDigest: DIGEST_TWO,
    state: "serving",
    failure: null,
    bootedAt: "2026-12-15T09:30:00.000Z",
    seenAt: "2026-12-15T09:59:00.000Z",
    recent: true,
    ...overrides,
  };
}

export function rolloutAnswer(overrides: Partial<RolloutAnswer> = {}): RolloutAnswer {
  return {
    desired: version(2, { action: "upgrade" }),
    replicas: [replica()],
    restartRequired: false,
    versions: [version(2, { action: "upgrade" }), version(1)],
    unreadableVersions: [],
    ...overrides,
  };
}

/** The expiry of the plan planAnswer gives, a fixed time so a test never depends on the day it runs. */
const PLAN_EXPIRES_AT = "2026-12-15T10:15:00.000Z";

/**
 * A time before PLAN_EXPIRES_AT. A test that renders a screen holding the plan dialog, which reads the wall clock,
 * sets the clock to it with bun's setSystemTime, so the plan stays applicable on any day.
 */
export const BEFORE_PLAN_EXPIRY = "2026-12-15T10:05:00.000Z";

export function planAnswer(overrides: Partial<PlanAnswer> = {}): PlanAnswer {
  return {
    plan: {
      id: "0".repeat(31) + "1",
      baseVersion: 1,
      action: "install",
      subject: "@libredb/provider-redis@0.1.4",
      digest: DIGEST_TWO,
      author: "admin",
      expiresAt: PLAN_EXPIRES_AT,
    },
    report: {
      mode: "trial",
      outcome: "would-write",
      setDigest: `sha256:${DIGEST_TWO}`,
      catalog: { pinned: { version: "1.3.1", sequence: 15 }, newest: { version: "1.3.1", sequence: 15 } },
      packages: [
        {
          name: "@libredb/provider-redis",
          version: "0.1.4",
          integrity: INTEGRITY,
          outcome: "passed",
          engines: ["redis"],
          unpackedSize: 2_500_000,
          native: false,
          stateDirectory: false,
          ungrantedEngines: [],
          lockDigest: `sha256:${"9".repeat(64)}`,
        },
      ],
      refusals: [],
      timing: { startedAt: "2026-12-15T10:00:00.000Z", durationMs: 4200, admissionMs: 300 },
    },
    claims: [],
    restartCost: {
      cases: [{ case: "rolling-possible", recentReplicas: 2 }],
      memory: { packagesAdded: 1, bootHeapMb: 0.8, installerPeakMib: 152, containerLimit: { kind: "unknown" } },
    },
    removal: null,
    ...overrides,
  };
}

/** One request the screen made, as the fetch stand-in saw it. */
export interface ScreenCall {
  readonly method: string;
  readonly path: string;
  readonly search: string;
  readonly body: unknown;
}

type ScreenHandler = (
  call: ScreenCall & { readonly signal: AbortSignal | null | undefined },
) => Response | Promise<Response>;

export function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

/**
 * Replaces `fetch` with a stand-in that answers `<METHOD> <path>` from the handlers set with `route`, records every call,
 * and hands each handler the request's signal; anything unrouted is 404. The catalog and the rollout answer their
 * fixtures until routed otherwise. `restore` puts the real fetch back.
 */
export function mockScreenFetch() {
  const realFetch = globalThis.fetch;
  const calls: ScreenCall[] = [];
  const handlers = new Map<string, ScreenHandler>();
  const route = (key: string, handler: ScreenHandler) => handlers.set(key, handler);
  route("GET /api/admin/providers/catalog", () => jsonResponse(200, catalogAnswer()));
  route("GET /api/admin/providers/rollout", () => jsonResponse(200, rolloutAnswer()));
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost:3000");
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    const call = { method, path: url.pathname, search: url.search, body };
    calls.push(call);
    const handler = handlers.get(`${method} ${url.pathname}`);
    if (handler === undefined) return jsonResponse(404, { error: "Not found" });
    return handler({ ...call, signal: init?.signal });
  }) as typeof fetch;
  return {
    calls,
    route,
    restore: () => {
      globalThis.fetch = realFetch;
    },
  };
}
