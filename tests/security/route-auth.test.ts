import { describe, expect, test, mock, spyOn, beforeEach } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as realAuth from "@/lib/auth";
import type { SessionReading, UserPayload } from "@/lib/auth";
import { ApiErrorCode } from "@/lib/api/error-codes";
import {
  ALL_ROUTES,
  API_ROOT_DIR,
  PROVIDER_ROUTES,
  ROUTES_WITHOUT_A_PROVIDER,
  SRC_ROOT_DIR,
} from "./helpers/provider-routes";
import { settingsChecks, useStoredSettings } from "../helpers/stored-settings";

const mockGetSession = mock(async (): Promise<UserPayload | null> => ({ role: "admin", username: "admin" }));

let storeUnavailableOverride: Error | null = null;
const mockReadSession = mock(async (): Promise<SessionReading> => {
  if (storeUnavailableOverride) {
    return { kind: "store_unavailable", error: storeUnavailableOverride };
  }
  const session = await mockGetSession();
  return session ? { kind: "authenticated", session } : { kind: "anonymous" };
});

mock.module("@/lib/auth", () => ({
  ...realAuth,
  getSession: mockGetSession,
  readSession: mockReadSession,
}));

// ─── Mock @/lib/llm so a bypassed guard can never be mistaken for a working one ──
//
// Without this, a route that lost its guard would fall through to the real
// createLLMProvider() (network call, needs a valid key) and, on some failure
// modes, src/lib/api/errors.ts maps LLMAuthError to HTTP 401 — the exact status
// this test expects from the guard. A status-only assertion could then pass for
// the wrong reason. Making createLLMProvider throw a plain Error (not one of the
// LLM* classes) means a bypassed guard can only produce a 500 (the "Generic
// Error" branch in createErrorResponse), never a 401 — so 401 here can only mean
// the guard actually ran. This also means the test makes no network call.

class MockLLMError extends Error {
  statusCode?: number;
  constructor(msg: string, _provider?: string, code?: number) {
    super(msg);
    this.name = "LLMError";
    this.statusCode = code;
  }
}
class MockLLMConfigError extends MockLLMError {
  constructor(msg: string) {
    super(msg);
    this.name = "LLMConfigError";
  }
}
class MockLLMAuthError extends MockLLMError {
  constructor(msg: string) {
    super(msg, undefined, 401);
    this.name = "LLMAuthError";
  }
}
class MockLLMRateLimitError extends MockLLMError {
  constructor(msg: string) {
    super(msg, undefined, 429);
    this.name = "LLMRateLimitError";
  }
}
class MockLLMSafetyError extends MockLLMError {
  constructor(msg: string) {
    super(msg, undefined, 400);
    this.name = "LLMSafetyError";
  }
}
class MockLLMStreamError extends MockLLMError {
  constructor(msg: string) {
    super(msg);
    this.name = "LLMStreamError";
  }
}
class MockLLMContextLengthError extends MockLLMStreamError {}

const mockCreateLLMProvider = mock(async () => {
  throw new Error("createLLMProvider must not be reached: the guardRoute guard should have returned 401 first");
});

mock.module("@/lib/llm", () => ({
  createLLMProvider: mockCreateLLMProvider,
  LLMError: MockLLMError,
  LLMConfigError: MockLLMConfigError,
  LLMAuthError: MockLLMAuthError,
  LLMRateLimitError: MockLLMRateLimitError,
  LLMSafetyError: MockLLMSafetyError,
}));

// Read from the real module before it is replaced, so this mock carries the one list the SDK pin
// in `tests/unit/llm/config.test.ts` keeps in step, not a copy that could drift from it.
const { LLM_MODEL_EFFORTS } = await import("@/lib/llm/types");

mock.module("@/lib/llm/types", () => ({
  LLMError: MockLLMError,
  LLMConfigError: MockLLMConfigError,
  LLMAuthError: MockLLMAuthError,
  LLMRateLimitError: MockLLMRateLimitError,
  LLMSafetyError: MockLLMSafetyError,
  LLMStreamError: MockLLMStreamError,
  LLMContextLengthError: MockLLMContextLengthError,
  /*
    Mirrors the real predicate over the classes mocked above, and it is here because a module mock
    is WHOLE: `mock.module` replaces the module, so an export this object omits does not fall
    through to the real one — it stops existing, and every importer of it fails to load. The agent
    drive imports this one, so leaving it out turned two 401 assertions in this file into
    `SyntaxError: Export named 'isRetryableError' not found`, and only under `test:coverage`, where
    each file runs in its own process and nothing else has loaded the real module first.

    Auth and safety are refused, so a misconfigured server still fails on its first turn; a broken
    stream is retryable, which is the case this file's subjects never reach but its importers hold.
  */
  isRetryableError: (error: unknown): boolean =>
    !(
      error instanceof MockLLMAuthError ||
      error instanceof MockLLMSafetyError ||
      error instanceof MockLLMConfigError
    ) && error instanceof MockLLMError,
  /*
    The same reason, one export later. `investigation.ts` imports this beside `isRetryableError`,
    so omitting it takes the module down for every importer exactly as omitting that one did —
    which is the failure this comment was written after, repeated because the note said what had
    happened and not that the NEXT export would do it too.
  */
  isToolCallParseError: (error: unknown): boolean =>
    error instanceof MockLLMStreamError && /parsing tool call/i.test(error.message),
  /*
    Same whole-module mock requirement: `errors.ts` imports `isContextLengthError`
    and route handlers import `MAX_SCHEMA_CONTEXT_CHARS`.
  */
  isContextLengthError: (error: unknown): boolean =>
    (error instanceof MockLLMStreamError || error instanceof Error) &&
    error.message.includes("exceeds the available context size"),
  MAX_SCHEMA_CONTEXT_CHARS: 30_000,
  // Same whole-module requirement: `utils/config.ts` validates `LLM_MODEL_EFFORT` against it.
  LLM_MODEL_EFFORTS,
}));

const { guardRoute } = await import("@/lib/api/require-session");
const { clearRateLimitState } = await import("@/lib/api/rate-limit");

describe("control 0.3: guardRoute", () => {
  beforeEach(() => {
    clearRateLimitState();
    mockGetSession.mockClear();
    mockGetSession.mockImplementation(async () => ({ role: "admin", username: "admin" }));
  });

  test("returns the session when the caller is authenticated", async () => {
    const request = new Request("http://localhost:3000/api/db/query", { method: "POST" });

    const guard = await guardRoute({ route: "POST /api/db/query", bucket: "query", request });

    expect(guard).toEqual({ session: { role: "admin", username: "admin" } });
  });

  test("returns a 401 response when no session exists", async () => {
    mockGetSession.mockImplementation(async () => null);
    const request = new Request("http://localhost:3000/api/db/query", { method: "POST" });

    const guard = await guardRoute({ route: "POST /api/db/query", bucket: "query", request });

    expect("response" in guard).toBe(true);
    const response = (guard as { response: Response }).response;
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "Authentication required", code: "AUTH_REQUIRED" });
  });

  test("has the stored settings checked after the session and before the limiter", async () => {
    const request = () => new Request("http://localhost:3000/api/db/query", { method: "POST" });
    const guard = () => guardRoute({ route: "POST /api/db/query", bucket: "query", request: request() });
    const before = process.env.RATE_LIMIT_QUERY_MAX;
    // The first request spends the budget of one that the check of the second brings into force.
    expect("session" in (await guard())).toBe(true);
    const remove = useStoredSettings({}, () => {
      process.env.RATE_LIMIT_QUERY_MAX = "1";
    });
    try {
      const limited = await guard();
      expect("response" in limited && limited.response.status).toBe(429);
      expect(settingsChecks()).toBe(1);

      mockGetSession.mockImplementation(async () => null);
      const anonymous = await guard();
      expect("response" in anonymous && anonymous.response.status).toBe(401);
      expect(settingsChecks()).toBe(1);
    } finally {
      remove();
      if (before === undefined) delete process.env.RATE_LIMIT_QUERY_MAX;
      else process.env.RATE_LIMIT_QUERY_MAX = before;
    }
  });

  test("still returns 401 when the permission_denied audit emit throws", async () => {
    // Isolated in its own try/catch: a broken audit sink must never change a denial this route
    // already decided into an unrelated 500.
    mockGetSession.mockImplementation(async () => null);
    const logSpy = spyOn(console, "log").mockImplementation(() => {
      throw new Error("audit sink unavailable");
    });
    try {
      const request = new Request("http://localhost:3000/api/db/query", { method: "POST" });

      const guard = await guardRoute({ route: "POST /api/db/query", bucket: "query", request });

      expect("response" in guard).toBe(true);
      const response = (guard as { response: Response }).response;
      expect(response.status).toBe(401);
    } finally {
      logSpy.mockRestore();
    }
  });

  test("still returns 429 when the rate_limit_exceeded audit emit throws", async () => {
    const request = () => new Request("http://localhost:3000/api/db/query", { method: "POST" });
    // Trip the "query" bucket (default max 120) with a working audit sink first.
    for (let i = 0; i < 120; i += 1) {
      await guardRoute({ route: "POST /api/db/query", bucket: "query", request: request() });
    }

    const logSpy = spyOn(console, "log").mockImplementation(() => {
      throw new Error("audit sink unavailable");
    });
    try {
      const guard = await guardRoute({ route: "POST /api/db/query", bucket: "query", request: request() });

      expect("response" in guard).toBe(true);
      const response = (guard as { response: Response }).response;
      expect(response.status).toBe(429);
    } finally {
      logSpy.mockRestore();
    }
  });
});

/**
 * Route handlers that sit OUTSIDE `src/app/api/`, which the walk in ./helpers/provider-routes.ts cannot see.
 *
 * `/health` is one deliberately: it is the plainest path a platform's health field defaults
 * to, and it has to be at the app root to be that (#909). The walk is left where it is
 * rather than widened, because widening it would re-key every entry in the allowlist below
 * — so the scope is made explicit here instead, and this list fails the moment a second
 * handler appears outside `api/` without anyone deciding to put it there.
 *
 * `/health` itself is held by `tests/api/health-routes.test.ts` (it answers 200 with a fixed
 * body and no session) and by `tests/api/proxy.test.ts` (it is on the public list, so it can
 * never answer with a redirect to the login screen).
 */
const ROUTES_OUTSIDE_API = ["health"];

describe("control 0.3: routes that reach a provider require a session", () => {
  beforeEach(() => {
    mockGetSession.mockClear();
    mockGetSession.mockImplementation(async () => null);
  });

  // A directory-listing bug that silently finds zero routes would make every test below
  // vacuously pass (a `for` loop over an empty array runs no assertions). This is the guard
  // that keeps the guard honest: today there are 21 provider-reaching routes (16 db/ + 3 AI +
  // admin/fleet-health + agent/runs), and the enumeration must find at least that many, or
  // this test suite is no longer proving what it claims to prove.
  test("the filesystem enumeration finds at least today's 21 provider-reaching routes", () => {
    expect(PROVIDER_ROUTES.length).toBeGreaterThanOrEqual(21);
  });

  // A recursion bug that only ever looked one level deep would still pass the check above by
  // over-counting somewhere else; this independently confirms the AI routes specifically -
  // exactly one directory level under src/app/api/ai/ - are still found by the same walk that
  // also has to reach three levels deep for db/schema/list and db/schema/relations.
  //
  // Three since #331 T3 removed chat with the in-editor assistant it served, after T2 removed
  // nl2sql, autopilot, impact and index-advisor with their panels: describe-schema, explain,
  // query-safety.
  test("no route handler outside src/app/api/ escapes this audit unnoticed", () => {
    const appRoot = join(SRC_ROOT_DIR, "app");
    const found: string[] = [];
    const walk = (dir: string, prefix: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        if (prefix === "" && entry.name === "api") continue;
        const key = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
        if (existsSync(join(dir, entry.name, "route.ts"))) found.push(key);
        walk(join(dir, entry.name), key);
      }
    };
    walk(appRoot, "");

    expect(found.sort()).toEqual(ROUTES_OUTSIDE_API);
  });

  test("the same walk finds at least today's three AI routes", () => {
    expect(ALL_ROUTES.filter(([key]) => key.startsWith("ai/")).length).toBeGreaterThanOrEqual(3);
  });

  // A typo'd or stale allowlist key silently exempts fewer routes than intended (or a route
  // that no longer exists) without ever failing loudly - this is what catches that.
  test("every allowlist entry names a route that actually exists", () => {
    for (const key of Object.keys(ROUTES_WITHOUT_A_PROVIDER)) {
      expect(ALL_ROUTES.some(([routeKey]) => routeKey === key)).toBe(true);
    }
  });

  // The check above proves an allowlist key names a real route. It does NOT prove the key's
  // REASON - "reaches no database or LLM provider" - is still true, so a route already on the
  // allowlist that later grows a provider call escapes the sweep above forever, silently. This
  // is the second, independent check: it reads each allowlisted route's own source and fails if
  // the file reaches any of the provider entry points the non-allowlisted routes use.
  //
  // The entry-point set below is not a guess: it is every way a route under src/app/api/ obtains
  // a provider today - the `@/lib/db` barrel and `@/lib/db/factory`
  // (getOrCreateProvider, createDatabaseProvider, removeProvider, findOpenSingleWriterProvider,
  // acquireExecutionProfileProvider, withOneShotTunnel), `@/lib/llm`
  // (createLLMProvider) and its config helpers, and `@/lib/api/schema-route`
  // (handleSchemaRequest), which is how db/schema/list and db/schema/relations reach a provider
  // without naming @/lib/db themselves. Matching on the module specifier prefix rather than on a
  // fixed list of exported names means a NEW factory export is covered the day it is added.
  //
  // Deliberately NOT flagged: `@/lib/api/errors`, which nearly every route imports and which
  // itself imports @/lib/db/errors and @/lib/llm/types - error mapping reaches no provider, and
  // treating it as an entry point would make this check fire on all sixteen allowlisted routes.
  const PROVIDER_ENTRY_POINTS: Array<{ label: string; pattern: RegExp }> = [
    { label: 'a "@/lib/db" import', pattern: /from\s+"@\/lib\/db(?:\/[^"]*)?"/ },
    { label: 'a "@/lib/llm" import', pattern: /from\s+"@\/lib\/llm(?:\/[^"]*)?"/ },
    { label: 'a "@/lib/api/schema-route" import', pattern: /from\s+"@\/lib\/api\/schema-route"/ },
    { label: "a getOrCreateProvider() call", pattern: /\bgetOrCreateProvider\s*\(/ },
    { label: "a createDatabaseProvider() call", pattern: /\bcreateDatabaseProvider\s*\(/ },
    { label: "an acquireExecutionProfileProvider() call", pattern: /\bacquireExecutionProfileProvider\s*\(/ },
    { label: "a findOpenSingleWriterProvider() call", pattern: /\bfindOpenSingleWriterProvider\s*\(/ },
    { label: "a withOneShotTunnel() call", pattern: /\bwithOneShotTunnel\s*\(/ },
    { label: "a removeProvider() call", pattern: /\bremoveProvider\s*\(/ },
    { label: "a createLLMProvider() call", pattern: /\bcreateLLMProvider\s*\(/ },
    { label: "a handleSchemaRequest() call", pattern: /\bhandleSchemaRequest\s*\(/ },
  ];

  // The allowlist entry whose reason does NOT claim to be provider-free (see the doc comment
  // on ROUTES_WITHOUT_A_PROVIDER). Skipping it is itself verified below - the assertion requires
  // its reason to still say so, so this set cannot quietly grow into a second unchecked
  // allowlist.
  const ALLOWLISTED_BUT_REACHES_A_PROVIDER = ["mcp"];

  /** Blanks out comments while preserving line numbering, so a mention in prose is not a hit. */
  function withoutComments(source: string): string {
    return source
      .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, " "))
      .replace(/(^|[^:])\/\/.*$/gm, "$1");
  }

  test("every allowlisted route entry that claims to reach a provider still says so", () => {
    for (const key of ALLOWLISTED_BUT_REACHES_A_PROVIDER) {
      expect(ROUTES_WITHOUT_A_PROVIDER[key]).toContain("reaches a provider");
    }
  });

  test("every allowlisted route is still provider-free in its own source", () => {
    const violations: string[] = [];

    for (const key of Object.keys(ROUTES_WITHOUT_A_PROVIDER)) {
      if (ALLOWLISTED_BUT_REACHES_A_PROVIDER.includes(key)) {
        continue;
      }
      const source = withoutComments(readFileSync(join(API_ROOT_DIR, key, "route.ts"), "utf8"));
      source.split("\n").forEach((rawLine, index) => {
        // A type-only import is erased at compile time and can reach nothing at runtime.
        if (rawLine.trimStart().startsWith("import type ")) {
          return;
        }
        for (const { label, pattern } of PROVIDER_ENTRY_POINTS) {
          if (pattern.test(rawLine)) {
            violations.push(
              `"${key}" is allowlisted as provider-free but route.ts:${index + 1} contains ${label}: ${rawLine.trim()}`,
            );
          }
        }
      });
    }

    expect(violations).toEqual([]);
  });

  // ─── The residual the check above leaves: what the route's IMPORTS reach ────
  //
  // Reading a route's own source proves it names no provider entry point itself. It does not
  // prove the module it delegates to names none either, so a route that obtained a provider
  // through a NEW indirect helper would still pass. `@/lib/api/schema-route` is the one such
  // helper that exists on the non-allowlisted side, and it is only covered above because
  // somebody thought to name it.
  //
  // Resolving the import graph transitively was measured 2026-08-27 and rejected: it flags four
  // of the fifteen allowlisted routes, all of them wrongly. The three `agent/runs/*` routes reach
  // `@/lib/agent/runtime`, which does import `@/lib/db` - but for the in-process
  // `ExecutionArtifactStore` the route reads, not for a provider; `agent/config` reaches
  // `@/lib/llm/utils/config` to validate a model id. A module-level graph cannot tell an import
  // used on this route's path from a sibling in the same file, so transitively it answers "reaches
  // a provider" for every route that touches a shared module - a guard that is red for correct
  // code teaches people to widen it.
  //
  // So the SET of indirect helpers is pinned instead. A new one cannot appear unnoticed: it has to
  // be added here with a reason, and adding it is where the judgement gets made.
  //
  // Each reason also carries whether the helper names a provider module of its own, and both
  // directions are enforced below - a helper that GROWS a provider import fails until its reason
  // says so, and a stale marker on a helper that lost one fails too, so the marker cannot rot into
  // a blanket exemption.
  const PROVIDER_NAMING_HELPER = "names a provider module";

  const ALLOWLISTED_ROUTE_HELPERS: Record<string, string> = {
    "@/hooks/use-connection-payload": "shapes a connection record for the client; opens nothing",
    "@/lib/agent/config": `reads the agent runtime's env config and ${PROVIDER_NAMING_HELPER} (@/lib/llm/utils/config) to validate the model id, which resolves config rather than calling a model`,
    "@/lib/agent/context/window/ranges":
      "compares a window with the two sizes the agent knows and words the repair; pure, opens nothing",
    "@/lib/agent/model-window": `asks the model server for its context window, and it ${PROVIDER_NAMING_HELPER} (@/lib/llm/utils/config) to resolve the model id and the address; the route imports only modelWindowAnswer, which reads the server's model list and never loads or calls a model`,
    "@/lib/agent/model-tuning": "the per-model tuning table; data only",
    "@/lib/agent/runtime": `the run loop, and it ${PROVIDER_NAMING_HELPER} - the artifacts route imports only readAgentArtifact (the in-process ExecutionArtifactStore), the conversations routes import only getAgentRunService, which reads the run ledger, and agent/runs/[runId] imports driveAgentRun, which the resume action uses to drive the run`,
    "@/lib/agent/run-service": `the run lifecycle service (pause/unpause/cancel/status), and it ${PROVIDER_NAMING_HELPER} (@/lib/db/operations/execution) - but only for releaseExecutionRun, which releases the run's in-process budget and artifacts, never a database or model`,
    "@/lib/agent/streamed-entry":
      "shapes a recorded ledger entry for its reader: an inventory's objects counted, the model server's error for an administrator only; data only, imports types alone",
    "@/lib/api/account-response": "maps account-registry failures to HTTP responses; opens nothing",
    "@/lib/api/account-store-error":
      "error payload and message for account store read failures; data only, pure, opens no provider (#1942)",
    "@/lib/api/agent-history-page": "reads a history page's limit and cursor from the request; opens nothing",
    "@/lib/api/conversation-answers": "builds the fixed bodies of a conversation's 404 and 409; touches nothing",
    "@/lib/api/agent-result-rows":
      "writes a result's rows for a grid, with the columns the served catalog exempts from masking; opens nothing",
    "@/lib/agent/one-at-a-time": "queues steps in memory; imports nothing",
    "@/lib/api/agent-off":
      "answers for an agent that is off, from the settings in memory; builds a response and opens nothing",
    "@/lib/api/agent-run-access": "resolves a run id to its ledger behind guardRoute; reads no provider",
    "@/lib/api/bounded-json": "reads a request body up to a byte limit; opens nothing",
    "@/lib/api/client-address": "parses the forwarded-for chain for the audit record",
    "@/lib/api/liveness": "builds the fixed liveness body; imports nothing and touches nothing",
    "@/lib/api/errors": `maps a thrown error to a response and ${PROVIDER_NAMING_HELPER} (@/lib/db/errors, @/lib/llm/types) for the error CLASSES alone - nearly every route imports it, and treating it as an entry point would fire on all fifteen`,
    "@/lib/api/if-none-match": "compares an If-None-Match header with an entity tag; string checks only",
    "@/lib/api/login-budget":
      "the login failure budgets shared by every route that checks a password, a code or a passkey",
    "@/lib/api/rate-limit": "the in-process token buckets",
    "@/lib/api/request-scheme":
      "reads the request's scheme and host for a display-only plain-HTTP warning; opens nothing",
    "@/lib/api/session-ended":
      "the session-required 401 body and the return-path check for sign-in; data and string checks only",
    "@/lib/api/json-object-body": "reads a request body as one JSON object; parsing only, opens nothing",
    "@/lib/api/require-session": "guardRoute itself",
    "@/lib/audit": "the in-process audit ring buffer",
    "@/lib/auth": "session cookie minting and reading",
    "@/lib/auth-compare": "constant-time credential comparison",
    "@/lib/auth-cookies":
      "the Secure decision and the name and path each Studio cookie takes from it; computation only, opens nothing",
    "@/lib/auth-errors": "the auth failure taxonomy",
    "@/lib/catalog/served-client-catalog": `composes the client catalog from the served records and answers the operator-only field names of a listed connection's record, and it ${PROVIDER_NAMING_HELPER} (@/lib/db/server-catalog, @/lib/db/canonical-json, @/lib/db/compatibility) for the records' data and the wire-compatible names alone; it opens no session or provider`,
    "@/lib/config/auth-env": "reads JWT_SECRET and AUTH_SESSION_TTL_SECONDS from process.env; opens nothing",
    "@/lib/config/base-path": "prefixes redirect URLs and cookie paths; these routes use no fetch or provider",
    "@/lib/config/auth-provider":
      "reads NEXT_PUBLIC_AUTH_PROVIDER from process.env, the one reader of the sign-in mode; opens nothing",
    "@/lib/config/custom-connections":
      "reads ALLOW_CUSTOM_CONNECTIONS from process.env and logs an unrecognised value once; opens nothing",
    "@/lib/config/oidc-logout-hint":
      "reads OIDC_LOGOUT_HINT from process.env and names the logout hint cookie and its path; opens nothing",
    "@/lib/config/oidc-session-check":
      "reads OIDC_SESSION_CHECK_SECONDS and OIDC_SCOPE from process.env; opens nothing",
    "@/lib/oidc-session-store":
      "process-local bounded map of OIDC refresh-token records keyed by session handle; opens nothing",
    "@/lib/governance/config":
      "reads GOVERNANCE_SOURCE and the other GOVERNANCE_* settings from process.env; opens nothing, the governance source included",
    "@/lib/governance/contract":
      "the bridge contract's constants and zod shapes, among them the readiness answers; data only, opens nothing",
    "@/lib/governance/freshness":
      "derives the freshness state from the in-process governance state and the GOVERNANCE_* settings; imports no pg and opens nothing",
    "@/lib/governance/settings":
      "the runtime settings store, read from the in-process governance snapshot; imports no pg and opens nothing",
    "@/lib/governance/state": "the in-process governance state holder; data only, imports no pg and opens nothing",
    "@/lib/governance/status":
      "builds the admin governance status from the in-process governance state, the GOVERNANCE_* settings and the keyring file's key ids; opens nothing, the governance source included",
    "@/lib/governance/visible":
      "lists the connections a session may see: without governance through @/lib/seed, and under governance from the in-process governance snapshot by the session's grants; opens nothing, the governance source included",
    "@/lib/is-record": "a plain-object type guard; data only",
    "@/lib/kubernetes-access/config":
      "reads KUBERNETES_ACCESS_REVIEW and the other KUBERNETES_ACCESS_REVIEW_* settings from process.env; opens nothing",
    "@/lib/kubernetes-access/gate":
      "the access review's sign-in and admin decisions: SubjectAccessReviews sent to the Kubernetes API with the pod's ServiceAccount token, never a database or LLM provider",
    "@/lib/kubernetes-access/groups":
      "the in-process groups store and the checks of the ID token's groups claim and subject; data only, opens nothing",
    "@/lib/kubernetes-access/session-guard":
      "decides from the in-process groups store whether a session keeps its groups record, and names the retry marker cookie; opens nothing",
    "@/lib/launch/config": "reads the three LAUNCH_TOKEN_* variables; opens nothing",
    "@/lib/launch/verify":
      "verifies a launch token with jose and spends its jti in an in-process map; computation only",
    "@/lib/local-accounts":
      "the local account registry on the app's storage backend; opens no user database or LLM provider",
    "@/lib/masking-policy-config":
      "validates masking policy payloads and loads MASKING_POLICY_PATH; opens no database or LLM provider",
    "@/lib/masking-policy-service":
      "reads and writes the deployment masking policy in STORAGE_PROVIDER or MASKING_POLICY_PATH; opens no user database or LLM provider",
    "@/lib/passkey/management":
      "passkey registration and management on the caller's own stored account in the app's storage backend; no user database or LLM provider",
    "@/lib/passkey/policy": "passkey limits and constants; data only",
    "@/lib/provider-install/engines-change":
      "checks a save of the engines in use and writes it as the next provider set version in the app's storage backend, with an audit event; imports no package code and opens no database or LLM provider",
    "@/lib/provider-install/engines-dependencies": `the production dependencies of Admin, Engines: the app's storage backend, what boot recorded and the operator's seed sources by id, name and engine, and it ${PROVIDER_NAMING_HELPER} (@/lib/db/server-catalog) for the served engines' names alone; opens no database or LLM provider`,
    "@/lib/provider-install/engines-screen":
      "the answer of Admin, Engines over those dependencies: names stored connections by owner, id, name and engine; imports no package code and opens no database or LLM provider",
    "@/lib/provider-install/screen":
      "the provider install screen's answers: the desired provider set and its plans in the app's storage backend, the catalog and the trial through the installer run as a child process; imports no package code and opens no database or LLM provider",
    "@/lib/provider-install/screen-dependencies":
      "the install screen's production dependencies: the app's storage backend, the process environment and the installer child process; imports no package code and opens no database or LLM provider",
    "@/lib/settings/change":
      "the steps every change of the stored settings shares and the limit of its body; writes only the app's own storage backend through the settings service, emits an audit event and opens no user connection",
    "@/lib/settings/copy":
      "copies settings of this server from the process environment into the app's own storage backend through the settings service, and emits an audit event; reaches the same modules as settings/save and opens no user connection",
    "@/lib/settings/going-back":
      "works out what going back to an earlier version of the stored settings changes, and has settings/change write it; reads and writes only the app's own storage backend through the settings service and opens no user connection",
    "@/lib/settings/save":
      "saves settings of this server through the settings service, which writes only the app's own storage backend, and emits an audit event; reaches the same modules as settings/screen and opens no user connection",
    "@/lib/settings/screen":
      "the settings of this server from the process environment, the readers' constants, the installed catalog and the boot's record of generated secrets; names a provider module, because it reads the served engines' declarations and the model client's default constants, and calls neither; reads the app's own storage backend through the settings service, and the operator's seed sources for a warning, without opening a connection of either",
    "@/lib/provider-host/package-states":
      "the provider package states boot recorded, held in a process global; imports nothing at run time and runs no package code",
    "@/lib/provider-host/engine-choice":
      "what boot recorded of the engines in use, held in a process global; imports nothing at run time and reaches no provider",
    "@/lib/passkey/sign-in": "passkey sign-in against the app's own account store; no user database or LLM provider",
    "@/lib/passkey/webauthn": "WebAuthn verification through @simplewebauthn/server; computation only",
    "@/lib/openshift-auth/config":
      "reads the OPENSHIFT_* sign-in settings from process.env and checks their shape; opens nothing",
    "@/lib/openshift-auth/files": "checks and reads the client secret file and the CA file on disk; opens nothing",
    "@/lib/openshift-auth/flow":
      "the OAuth 2.0 code exchange with the cluster's OAuth server through openid-client and @/lib/openshift-auth/http; never a database or LLM provider",
    "@/lib/openshift-auth/identity":
      "reads users/~ from the cluster's API server through @/lib/openshift-auth/http; never a database or LLM provider",
    "@/lib/openshift-auth/metadata":
      "reads the OAuth metadata from the cluster's API server through @/lib/openshift-auth/http; never a database or LLM provider",
    "@/lib/openshift-auth/redirect": "builds the login page location from OPENSHIFT_PUBLIC_URL; string checks only",
    "@/lib/openshift-auth/responses":
      "the 404, redirect and audit answers of the OpenShift sign-in routes; opens nothing",
    "@/lib/openshift-auth/role": "the sign-in role seam; answers user and opens nothing",
    "@/lib/openshift-auth/session":
      "the session handle, lifetime and record check of OpenShift sign-in over the in-process token store; opens nothing",
    "@/lib/openshift-auth/state": "signs and verifies the OpenShift sign-in state cookie with jose; computation only",
    "@/lib/openshift-auth/token-store":
      "the in-process store of the OpenShift users' access tokens; data only, opens nothing",
    "@/lib/own-connections/availability":
      "reads the switches and settings that decide whether Agent, Plan and MCP may use a user's own connections from process.env; opens nothing",
    "@/lib/password-hash": "scrypt for stored account passwords; no provider",
    "@/lib/logger": "structured logging",
    "@/lib/plan/server-plan": `draws a plan from rows Studio already holds, and it ${PROVIDER_NAMING_HELPER} (@/lib/db/client-capabilities, @/lib/db/server-catalog) for an engine's record and its declared plan format alone - the artifacts route calls only storedPlanOf, which reads the run's engine record and draws the plan of the rows the run stored, opening no session or provider and sending nothing; where the run's engine declares a renderer, the plan is drawn by the function its package declares (@/lib/provider-host/package-functions), package code that is handed the stored rows and reaches no connection`,
    "@/lib/oidc": "the OIDC discovery and PKCE exchange",
    "@/lib/oidc-identity":
      "the issuer comparison and the username rule for identity provider claims; pure, imports nothing",
    "@/lib/seed":
      "reads seed connection metadata from config and the CapRover and Kubernetes discovery exports, and strips a listed connection's secrets under its engine's storage classes, read from the server catalog's record; its only network use is a bare node:net reachability probe for built-image candidates, through ./discovery-loader, never a database or LLM provider",
    "@/lib/seed/discovery-loader":
      "reads the CapRover discovery export file and builds its status; its only network use is a bare node:net reachability probe for built-image candidates, never a database or LLM provider",
    "@/lib/seed/kubernetes-discovery-loader":
      "reads the Kubernetes discovery export file the kubelet projects from the exporter's Secret and builds its status; opens nothing, never a database or LLM provider",
    "@/lib/seed/operator-loader": `reads the operator seed sources (seed files on disk and the process environment), resolves \${ENV} references and keeps the result and its status in process memory, and it ${PROVIDER_NAMING_HELPER} (@/lib/db/type-id) for quoteTypeId and unknownTypeSentence alone, string helpers that open nothing; never a database or LLM provider`,
    "@/lib/session-principal": "names the person a session belongs to; pure, opens nothing",
    "@/lib/settings/values":
      "answers a setting from the environment or the installed settings service and has that service check its own store; imports nothing at run time and opens nothing itself",
    "@/lib/storage/factory": "the app's own storage backend (STORAGE_PROVIDER), not a user database",
    "@/lib/storage/legacy-owner":
      "offers for and moves the rows earlier releases filed under an ID token's claims, in the app's own storage backend",
    "@/lib/storage/owner-decisions":
      "reads and decides the claims on earlier storage keys through the storage provider it is handed, the app's own backend",
    "@/lib/storage/owner-key":
      "derives the storage row key from the session and reads whether earlier keys are decided here, both from the environment; opens nothing",
    "@/lib/storage/session-owner":
      "derives the storage row key and reads the caller's own claims through the storage provider it is handed",
    "@/lib/storage/types": "the storage backend's interfaces",
    "@/lib/studio-cookie": "reads the request's Host and x-forwarded-proto headers to scope a cookie; opens nothing",
    "@/lib/totp": "second-factor verification: an HMAC over the submitted code and an in-process spent-step map",
  };

  /**
   * The `@/`-aliased modules this source imports at runtime, one level deep.
   *
   * A `from "@/…"` on a continuation line of a multi-line `import type` block reads as a runtime
   * import here. That errs toward demanding a pin entry for a module that could reach nothing,
   * which is the safe direction: the guard fails loudly rather than falling silent.
   */
  function aliasedImports(source: string): string[] {
    const specifiers = new Set<string>();

    for (const line of withoutComments(source).split("\n")) {
      if (line.trimStart().startsWith("import type ")) {
        continue;
      }
      const match = line.match(/from\s+"(@\/[^"]+)"/);
      if (match !== null) {
        specifiers.add(match[1]);
      }
    }

    return [...specifiers];
  }

  /** Where `@/x` lives on disk, or null. Both shapes are in use: `@/lib/auth`, `@/lib/seed`. */
  function resolveAliasedModule(specifier: string): string | null {
    const relative = specifier.slice("@/".length);

    for (const candidate of [`${relative}.ts`, join(relative, "index.ts")]) {
      const path = join(SRC_ROOT_DIR, candidate);
      if (existsSync(path)) {
        return path;
      }
    }

    return null;
  }

  function allowlistedRouteKeys(): string[] {
    return Object.keys(ROUTES_WITHOUT_A_PROVIDER).filter((key) => !ALLOWLISTED_BUT_REACHES_A_PROVIDER.includes(key));
  }

  test("every module an allowlisted route imports is pinned", () => {
    const unpinned: string[] = [];

    for (const key of allowlistedRouteKeys()) {
      const source = readFileSync(join(API_ROOT_DIR, key, "route.ts"), "utf8");
      for (const specifier of aliasedImports(source)) {
        if (!(specifier in ALLOWLISTED_ROUTE_HELPERS)) {
          unpinned.push(
            `"${key}" imports "${specifier}", which is not pinned: add it to ALLOWLISTED_ROUTE_HELPERS with a reason it reaches no provider on this route's path, or stop importing it`,
          );
        }
      }
    }

    expect(unpinned).toEqual([]);
  });

  // A pin nobody imports any more is the same drift as a stale allowlist key: it keeps a reason
  // alive for a path that no longer exists, and the next reader trusts it.
  test("every pinned module is still imported by an allowlisted route", () => {
    const imported = new Set(
      allowlistedRouteKeys().flatMap((key) =>
        aliasedImports(readFileSync(join(API_ROOT_DIR, key, "route.ts"), "utf8")),
      ),
    );

    expect(Object.keys(ALLOWLISTED_ROUTE_HELPERS).filter((specifier) => !imported.has(specifier))).toEqual([]);
  });

  test("every pinned module resolves to a file", () => {
    for (const specifier of Object.keys(ALLOWLISTED_ROUTE_HELPERS)) {
      expect(resolveAliasedModule(specifier), specifier).not.toBeNull();
    }
  });

  test("a pinned module's reason says whether the module names a provider module", () => {
    const wrong: string[] = [];

    for (const [specifier, reason] of Object.entries(ALLOWLISTED_ROUTE_HELPERS)) {
      const path = resolveAliasedModule(specifier);
      if (path === null) {
        continue;
      }
      const source = withoutComments(readFileSync(path, "utf8"));
      const named = source
        .split("\n")
        .filter((line) => !line.trimStart().startsWith("import type "))
        .some((line) => PROVIDER_ENTRY_POINTS.some(({ pattern }) => pattern.test(line)));
      const claimed = reason.includes(PROVIDER_NAMING_HELPER);

      if (named && !claimed) {
        wrong.push(`"${specifier}" now names a provider module; its reason has to say so and explain the path`);
      }
      if (!named && claimed) {
        wrong.push(`"${specifier}" no longer names a provider module; drop the claim from its reason`);
      }
    }

    expect(wrong).toEqual([]);
  });

  for (const [route, load] of PROVIDER_ROUTES) {
    test(`POST /api/${route} returns 401 without a session`, async () => {
      const routeModule = await load();
      const POST = routeModule.POST;
      // Narrows POST off its optional RouteModule type and doubles as its own assertion: a
      // route in PROVIDER_ROUTES that exports no POST is either missing one or belongs in the
      // allowlist above, not something this loop should silently skip.
      if (typeof POST !== "function") {
        throw new Error(`"${route}" reaches a provider but exports no POST - allowlist it or add one`);
      }

      // A non-empty body clears every route's own pre-guard "empty body" check (several parse
      // and validate the body before reaching the guard), so every route's guard is reached
      // regardless of what it validates afterward - the guard-here-blocks-everything property
      // this test proves does not depend on the request being otherwise well-formed.
      const req = new Request(`http://localhost/api/${route}`, {
        method: "POST",
        body: JSON.stringify({ probe: true }),
        headers: { "Content-Type": "application/json" },
      });

      const res = await POST(req as never);

      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ error: "Authentication required", code: "AUTH_REQUIRED" });
    });
  }
});

// Threat: a role denial that leaves no trace. guardRoute audits SESSION failures; the admin-only
// routes check the ROLE themselves, afterwards, and used to answer 403 silently - so an
// authenticated (or stolen) session probing for a role it does not hold was invisible in the one
// channel this project treats as authoritative.
//
// This lives here rather than beside each route's own tests because the assertion reads the real
// stdout line: several files under tests/api mock @/lib/audit process-wide, and nothing under
// tests/security does.
describe("an admin-only route's role denial is audited", () => {
  beforeEach(() => {
    clearRateLimitState();
    mockGetSession.mockClear();
    mockGetSession.mockImplementation(async () => ({ role: "user", username: "bob" }));
  });

  function probe(): Request {
    return new Request("http://localhost/api/admin/fleet-health", {
      method: "POST",
      body: JSON.stringify({ connections: [] }),
      headers: { "Content-Type": "application/json" },
    });
  }

  test("POST /api/admin/fleet-health emits permission_denied with reason insufficient_role", async () => {
    const { POST } = await import("@/app/api/admin/fleet-health/route");
    const logSpy = spyOn(console, "log").mockImplementation(() => {});
    try {
      const res = await POST(probe());

      expect(res.status).toBe(403);
      const lines = logSpy.mock.calls.map(
        (call: unknown[]) => JSON.parse(call[0] as string) as Record<string, unknown>,
      );
      expect(lines).toHaveLength(1);
      expect(lines[0].event).toBe("permission_denied");
      expect(lines[0].reason).toBe("insufficient_role");
      expect(lines[0].actor).toBe("bob");
      expect(lines[0].route).toBe("POST /api/admin/fleet-health");
    } finally {
      logSpy.mockRestore();
    }
  });

  test("still returns 403 when that audit emit throws", async () => {
    const { POST } = await import("@/app/api/admin/fleet-health/route");
    const logSpy = spyOn(console, "log").mockImplementation(() => {
      throw new Error("audit sink unavailable");
    });
    try {
      const res = await POST(probe());

      expect(res.status).toBe(403);
    } finally {
      logSpy.mockRestore();
    }
  });

  describe("guardRoute store outage (#1942)", () => {
    beforeEach(() => {
      storeUnavailableOverride = null;
    });

    test("answers 503 with ACCOUNT_STORE_UNAVAILABLE when account store throws", async () => {
      const { POST } = await import("@/app/api/admin/fleet-health/route");
      storeUnavailableOverride = new Error("sqlite disk I/O error");
      const logSpy = spyOn(console, "log").mockImplementation(() => {});
      try {
        const res = await POST(probe());
        expect(res.status).toBe(503);
        const data = (await res.json()) as { code: string; error: string };
        expect(data.code).toBe(ApiErrorCode.ACCOUNT_STORE_UNAVAILABLE);
        // No permission_denied audit event emitted on store outage
        const auditLines = logSpy.mock.calls
          .map((c: unknown[]) => {
            try {
              return JSON.parse(c[0] as string);
            } catch {
              return null;
            }
          })
          .filter((e) => e?.event === "permission_denied");
        expect(auditLines).toHaveLength(0);
      } finally {
        logSpy.mockRestore();
        storeUnavailableOverride = null;
      }
    });
  });
});
