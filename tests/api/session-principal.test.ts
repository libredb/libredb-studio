/**
 * Two people whose identity provider gives them one display name: what the server keeps for the one is never the
 * other's. Each case drives the real guard or route with two sessions that differ only in `idpSubject`.
 */
import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import * as realAuth from "@/lib/auth";
import type { UserPayload } from "@/lib/auth";
import { createMockRequest } from "../helpers/mock-next";

const ISSUER = "https://idp.example.test";
const FIRST: UserPayload = { role: "user", username: "chef", idpSubject: "s-1", idpIssuer: ISSUER };
const SECOND: UserPayload = { ...FIRST, idpSubject: "s-2" };

let session: UserPayload = FIRST;
mock.module("@/lib/auth", () => ({
  ...realAuth,
  getSession: async () => session,
  readSession: async () => ({ kind: "authenticated", session }),
}));

const { guardRoute } = await import("@/lib/api/require-session");
const { GET: readAudit } = await import("@/app/api/admin/audit/route");

let log: ReturnType<typeof spyOn<typeof console, "log">>;
const auditLines = () => log.mock.calls.map((call) => JSON.parse(String(call[0])) as Record<string, unknown>);

beforeEach(() => {
  clearRateLimitState();
  session = FIRST;
  log = spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  log.mockRestore();
  clearRateLimitState();
  delete process.env.RATE_LIMIT_QUERY_MAX;
});

async function guarded(as: UserPayload): Promise<number> {
  session = as;
  const guard = await guardRoute({ route: "POST /x", bucket: "query", request: createMockRequest("/x") });
  return "response" in guard ? guard.response.status : 200;
}

describe("control 1.14: two subjects that share one display name", () => {
  test("each has a request budget of its own, and the audit line still names the display name", async () => {
    process.env.RATE_LIMIT_QUERY_MAX = "1";

    expect(await guarded(FIRST)).toBe(200);
    expect(await guarded(FIRST)).toBe(429);
    expect(await guarded(SECOND)).toBe(200);
    expect(auditLines()).toHaveLength(1);
    expect(auditLines()[0]).toMatchObject({ event: "rate_limit_exceeded", actor: "chef" });
  });

  test("the role refusals of one do not use up the audit lines of the other", async () => {
    for (let attempt = 0; attempt < 8; attempt += 1) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal spends the bucket in turn.
      expect((await readAudit(createMockRequest("/api/admin/audit") as never)).status).toBe(403);
    }
    expect(auditLines()).toHaveLength(6);

    session = SECOND;
    expect((await readAudit(createMockRequest("/api/admin/audit") as never)).status).toBe(403);
    expect(auditLines()).toHaveLength(7);
    expect(auditLines()[6]).toMatchObject({ reason: "insufficient_role", actor: "chef" });
  });
});
