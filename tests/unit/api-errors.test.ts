import "../setup";
import { describe, test, expect, beforeEach, afterEach, spyOn } from "bun:test";
import type { Mock } from "bun:test";
import { createErrorResponse } from "@/lib/api/errors";
import { RateLimitError } from "@/lib/api/rate-limit";
import { validateConfig } from "@/lib/llm/utils/config";
import type { LLMConfig, LLMProviderType } from "@/lib/llm/types";
import {
  DatabaseError,
  DatabaseConfigError,
  ConnectionError,
  AuthenticationError,
  PermissionDeniedError,
  PoolExhaustedError,
  QueryError,
  QueryCancelledError,
  TimeoutError,
} from "@/lib/db/errors";
import {
  LLMError,
  LLMAuthError,
  LLMConfigError,
  LLMRateLimitError,
  LLMSafetyError,
  LLMContextLengthError,
  LLMStreamError,
} from "@/lib/llm/types";
import { VaultError } from "@/lib/seed/vault-client";
import { SeedConnectionError } from "@/lib/seed/resolve-connection";

describe("createErrorResponse", () => {
  // Suppress logger output during tests
  let debugSpy: Mock<typeof console.debug>;
  let infoSpy: Mock<typeof console.info>;
  let warnSpy: Mock<typeof console.warn>;
  let errorSpy: Mock<typeof console.error>;

  beforeEach(() => {
    debugSpy = spyOn(console, "debug").mockImplementation(() => {});
    infoSpy = spyOn(console, "info").mockImplementation(() => {});
    warnSpy = spyOn(console, "warn").mockImplementation(() => {});
    errorSpy = spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    debugSpy.mockRestore();
    infoSpy.mockRestore();
    warnSpy.mockRestore();
    errorSpy.mockRestore();
  });

  // ─── Database Errors ──────────────────────────────────────────────────────

  test("QueryError returns 400 with code QUERY_ERROR", async () => {
    const err = new QueryError("syntax error at position 5", "postgres", "SELECT *");
    const res = createErrorResponse(err);
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.code).toBe("QUERY_ERROR");
    expect(body.statusCode).toBe(400);
    expect(body.error).toContain("syntax error");
  });

  test("DatabaseConfigError returns 400 with code CONFIG_ERROR", async () => {
    const err = new DatabaseConfigError("missing host", "mysql");
    const res = createErrorResponse(err);
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.code).toBe("CONFIG_ERROR");
    expect(body.statusCode).toBe(400);
  });

  test("AuthenticationError returns 401 with code AUTH_ERROR", async () => {
    const err = new AuthenticationError("bad password", "postgres");
    const res = createErrorResponse(err);
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.code).toBe("AUTH_ERROR");
    expect(body.statusCode).toBe(401);
  });

  test("a 401 carries the fix statement next to the error when the provider set one, and only then", async () => {
    const withFix = createErrorResponse(
      new AuthenticationError("refused", undefined, { fixStatement: "ALTER USER ADD KEY PAIR k PUBLIC_KEY = 'b'" }),
    );
    expect(withFix.status).toBe(401);
    expect(await withFix.json()).toEqual({
      error: "refused",
      code: "AUTH_ERROR",
      statusCode: 401,
      fixStatement: "ALTER USER ADD KEY PAIR k PUBLIC_KEY = 'b'",
      kind: "authentication",
      outcome: "unknown",
    });
    const plain = createErrorResponse(new AuthenticationError("refused"));
    expect(Object.keys(await plain.json())).not.toContain("fixStatement");
    expect(Object.hasOwn(new AuthenticationError("refused"), "fixStatement")).toBe(false);
  });

  // A missing privilege is the database refusing the statement with the credential accepted: 403 with its own code,
  // never the 401 of a refused credential, which tells the user to re-enter a password that is right.
  test("PermissionDeniedError returns 403 with code PERMISSION_DENIED and the database's sentence", async () => {
    const res = createErrorResponse(
      new PermissionDeniedError("Permission denied: permission denied for table orders", "postgres", "INSERT"),
    );
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({
      error: "Permission denied: permission denied for table orders",
      code: "PERMISSION_DENIED",
      statusCode: 403,
      kind: "permission",
      outcome: "unknown",
    });
  });

  test("a TimeoutError is a statement's deadline on every route: a connect's arrives as a ConnectionError", async () => {
    const res = createErrorResponse(new TimeoutError("query took too long", "postgres", 30000), {
      route: "api/db/test-connection",
    });
    expect((await res.json()).error).toBe("Query timed out. Please try a simpler query or increase timeout.");
  });

  test("ConnectionError returns 503 with code CONNECTION_ERROR", async () => {
    const err = new ConnectionError("ECONNREFUSED", "postgres", "localhost", 5432);
    const res = createErrorResponse(err);
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.code).toBe("CONNECTION_ERROR");
    expect(body.statusCode).toBe(503);
    expect(body.retryable).toBe(true);
  });

  test("PoolExhaustedError returns 503 with code POOL_EXHAUSTED", async () => {
    const err = new PoolExhaustedError("no connections available", "postgres", 10);
    const res = createErrorResponse(err);
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.code).toBe("POOL_EXHAUSTED");
    expect(body.statusCode).toBe(503);
    expect(body.retryable).toBe(true);
  });

  test("DatabaseError (base) returns 500", async () => {
    const err = new DatabaseError("unknown db error", "postgres");
    const res = createErrorResponse(err);
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.statusCode).toBe(500);
    expect(body.error).toContain("unknown db error");
  });

  test("QueryCancelledError returns 499 with code QUERY_CANCELLED", async () => {
    const err = new QueryCancelledError("Query was cancelled", "postgres", "SELECT 1");
    const res = createErrorResponse(err);
    expect(res.status).toBe(499);
    const body = await res.json();
    expect(body.code).toBe("QUERY_CANCELLED");
    expect(body.statusCode).toBe(499);
  });

  // ─── LLM Errors ──────────────────────────────────────────────────────────

  test("LLMSafetyError returns 400 with code LLM_SAFETY", async () => {
    const err = new LLMSafetyError("content blocked", "gemini");
    const res = createErrorResponse(err);
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.code).toBe("LLM_SAFETY");
    expect(body.statusCode).toBe(400);
  });

  test("LLMAuthError returns 401 with code LLM_AUTH", async () => {
    const err = new LLMAuthError("invalid key", "openai");
    const res = createErrorResponse(err);
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.code).toBe("LLM_AUTH");
    expect(body.statusCode).toBe(401);
  });

  test("LLMRateLimitError returns 429 with code LLM_RATE_LIMIT", async () => {
    const err = new LLMRateLimitError("quota exceeded", "gemini");
    const res = createErrorResponse(err);
    expect(res.status).toBe(429);
    const body = await res.json();
    expect(body.code).toBe("LLM_RATE_LIMIT");
    expect(body.statusCode).toBe(429);
    expect(body.retryable).toBe(true);
  });

  test("LLMConfigError returns 503 with code LLM_CONFIG", async () => {
    const err = new LLMConfigError("missing API key", "ollama");
    const res = createErrorResponse(err);
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.code).toBe("LLM_CONFIG");
    expect(body.statusCode).toBe(503);
  });

  test("a model setting that is not known returns 503 LLM_CONFIG with its sentence", async () => {
    const sentence = "Studio could not read its stored settings, so it does not know LLM_MODEL. Try again in a moment.";
    const res = createErrorResponse(new LLMConfigError(sentence, undefined, "settings_unknown"));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: sentence, code: "LLM_CONFIG", statusCode: 503 });
  });

  test.each(["gemini", "openai"] as const)("missing %s credentials have their own code", async (provider) => {
    let failure: unknown;
    try {
      validateConfig({ provider, model: "test-model" });
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(LLMConfigError);
    const response = createErrorResponse(failure);
    expect(response.status).toBe(503);
    expect((await response.json()).code).toBe("LLM_UNCONFIGURED");
  });

  test.each([
    { provider: "gemni" as LLMProviderType, model: "test-model" },
    { provider: "ollama", model: "" },
    { provider: "custom", model: "test-model" },
  ] satisfies LLMConfig[])("invalid AI settings retain LLM_CONFIG: %j", async (config) => {
    let failure: unknown;
    try {
      validateConfig(config);
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(LLMConfigError);
    const response = createErrorResponse(failure);
    expect(response.status).toBe(503);
    expect((await response.json()).code).toBe("LLM_CONFIG");
  });

  test("LLMStreamError returns 502 with code LLM_STREAM", async () => {
    const err = new LLMStreamError("stream interrupted", "openai");
    const res = createErrorResponse(err);
    expect(res.status).toBe(502);
    const body = await res.json();
    expect(body.code).toBe("LLM_STREAM");
    expect(body.statusCode).toBe(502);
    expect(body.retryable).toBe(true);
  });
  test("LLMStreamError with context length exceeded returns 502 with friendly error and retryable false", async () => {
    const err = new LLMStreamError("request exceeds the available context size (32768 tokens)", "openai");
    const res = createErrorResponse(err);
    expect(res.status).toBe(502);
    const body = await res.json();
    expect(body.code).toBe("LLM_STREAM");
    expect(body.error).toBe("The request is too large for the configured model's context.");
    expect(body.retryable).toBe(false);
  });

  test.each([
    new LLMContextLengthError("Bad Request", "custom", { limit: 32_768 }),
    new LLMStreamError(
      "Custom API error: This model's maximum context length is 32768 tokens. However, your prompt contains 40012 input tokens",
      "custom",
    ),
    new LLMStreamError(
      "OpenAI API error: Your input exceeds the context window of this model. Please adjust your input and try again.",
      "openai",
    ),
  ])("an overflow in any known form keeps the AI routes' own sentence: %p", async (err) => {
    const res = createErrorResponse(err);
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({
      error: "The request is too large for the configured model's context.",
      code: "LLM_STREAM",
      statusCode: 502,
      retryable: false,
    });
  });

  test("LLMError (base) uses statusCode or 500", async () => {
    const err = new LLMError("generic llm error", "gemini", 503);
    const res = createErrorResponse(err);
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.code).toBe("LLM_ERROR");
    expect(body.statusCode).toBe(503);
  });

  test("LLMError (base) without statusCode defaults to 500", async () => {
    const err = new LLMError("generic llm error", "gemini");
    const res = createErrorResponse(err);
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.code).toBe("LLM_ERROR");
    expect(body.statusCode).toBe(500);
  });

  // ─── Seed Connections: Vault ──────────────────────────────────────────────
  // A `${vault:...}` reference fails on operator configuration - an unset
  // VAULT_ADDR, a path or key that is not there, a policy that does not grant it.
  // None of those is the product failing, so a reference is the CONFIG_ERROR class
  // rather than the generic 500, and the message names it so an operator reading
  // the response can tell what to fix.
  test("VaultError returns 400 with code CONFIG_ERROR and names the Vault reference", async () => {
    const err = new VaultError(
      'Vault address is not configured: set VAULT_ADDR to resolve "${vault:secret/data/prod/postgres#password}"',
    );
    const res = createErrorResponse(err);
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.code).toBe("CONFIG_ERROR");
    expect(body.statusCode).toBe(400);
    expect(body.error).toContain("Vault");
    expect(body.error).toContain("secret/data/prod/postgres");
  });

  test("an unreachable Vault is the same configuration class, not an internal error", async () => {
    const res = createErrorResponse(new VaultError('Vault is unreachable for "secret/data/prod/postgres"'));

    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.code).toBe("CONFIG_ERROR");
    expect(body.error).toContain("Vault");
  });

  // ALLOW_CUSTOM_CONNECTIONS off: the refusal names its own code, so a client tells the operator's
  // policy apart from the role filter's refusal, which is the same 403 with AUTH_ERROR.
  test("a SeedConnectionError carrying CUSTOM_CONNECTIONS_DISABLED answers 403 with that code", async () => {
    const res = createErrorResponse(
      new SeedConnectionError("Custom connections are disabled on this server", 403, "CUSTOM_CONNECTIONS_DISABLED"),
    );

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({
      error: "Custom connections are disabled on this server",
      code: "CUSTOM_CONNECTIONS_DISABLED",
      statusCode: 403,
    });
  });

  test("a SeedConnectionError without a code of its own keeps the code its status implies", async () => {
    const res = createErrorResponse(
      new SeedConnectionError('Access denied: connection "admin-only" not available for role "user"', 403),
    );

    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe("AUTH_ERROR");
  });

  // ─── Generic Errors ───────────────────────────────────────────────────────

  test("generic Error returns 500 with code INTERNAL_ERROR", async () => {
    const err = new Error("unexpected failure");
    const res = createErrorResponse(err);
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.code).toBe("INTERNAL_ERROR");
    expect(body.statusCode).toBe(500);
    expect(body.error).toBe("unexpected failure");
  });

  test("non-Error (string) returns 500 with code INTERNAL_ERROR", async () => {
    const res = createErrorResponse("something went wrong");
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.code).toBe("INTERNAL_ERROR");
    expect(body.statusCode).toBe(500);
    expect(body.error).toBe("Internal server error");
  });

  test("maps a rate-limit rejection to 429 with a Retry-After the client can obey", async () => {
    const res = createErrorResponse(new RateLimitError(47), { route: "POST /api/auth/login" });
    const body = (await res.json()) as { error: string; code: string; statusCode: number; retryable: boolean };

    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("47");
    expect(body.code).toBe("RATE_LIMITED");
    expect(body.statusCode).toBe(429);
    expect(body.retryable).toBe(true);
    expect(body.error).toBe("Too many requests. Try again in 47 seconds.");
  });
});
