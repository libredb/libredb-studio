/**
 * etcd's case of POST /api/db/statement/analyze: describe "POST /api/db/statement/analyze without governance" > "an
 * etcd line of 1,000,000 %s answers its run decision, not 500", moved out of the shared test
 * tests/api/db/statement-analyze.test.ts with its title, describe path, inputs, assertions and comment kept. The part of
 * that file's harness the case reads is copied: the session reader replaced by a spy answering Alice, the console
 * silenced, the rate limit cleared, and governance off. The shared file's module wrappers record what the route handed
 * the factory and the query event modules, which this case does not read, so none is copied. The rules over every
 * engine stay in the shared file, its typed asks on the stand-in record. etcd's switch removes tests/unit/db/etcd/ whole
 * and names each title here in its case table.
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import * as auth from "@/lib/auth";

const { POST } = await import("@/app/api/db/statement/analyze/route");
const { clearRateLimitState } = await import("@/lib/api/rate-limit");

const ALICE: auth.UserPayload = {
  role: "user",
  username: "alice@example.com",
  idpSubject: "alice-subject",
  idpIssuer: "https://idp.example.com/realms/libredb",
};

/** A caret at `cursor` with no selection. */
const at = (cursor: number) => ({ selection: { start: cursor, end: cursor }, cursor });

async function analyze(body: unknown): Promise<{ status: number; body: unknown }> {
  const request = new Request("http://localhost:3000/api/db/statement/analyze", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const response = await POST(request as never);
  return { status: response.status, body: await response.json() };
}

const savedGovernance = process.env.GOVERNANCE_SOURCE;
let getSession: ReturnType<typeof spyOn>;
let readSession: ReturnType<typeof spyOn>;
/** The console, silenced: the factory announces each provider on it, and the audit trail writes its lines there. */
let consoleSpies: ReturnType<typeof spyOn>[] = [];

beforeEach(() => {
  clearRateLimitState();
  getSession = spyOn(auth, "getSession").mockResolvedValue(ALICE);
  readSession = spyOn(auth, "readSession").mockImplementation(async () => {
    const s = await auth.getSession();
    return s ? { kind: "authenticated", session: s } : { kind: "anonymous" };
  });
  consoleSpies = (["log", "info", "warn", "error", "debug"] as const).map((method) =>
    spyOn(console, method).mockImplementation(() => {}),
  );
});

afterEach(() => {
  getSession.mockRestore();
  readSession.mockRestore();
  for (const spy of consoleSpies) spy.mockRestore();
  if (savedGovernance === undefined) delete process.env.GOVERNANCE_SOURCE;
  else process.env.GOVERNANCE_SOURCE = savedGovernance;
});

describe("POST /api/db/statement/analyze without governance", () => {
  beforeEach(() => {
    delete process.env.GOVERNANCE_SOURCE;
  });

  // The etcd lexer places one refusal per character of a line of ; or (, and once took them as the arguments of one
  // call, so this route answered such a line 500 with the runtime's stack overflow: measured on 2026-11-04 at 650,000
  // characters here under Bun 1.4.4 (600,000 answered 200) and at 130,000 on the production server under Node 24.22.1
  // (120,000 answered 200). The parser refuses the text, so the gate asks nothing, and the provider refuses it before
  // any request.
  test.each([";", "("])("an etcd line of 1,000,000 %s answers its run decision, not 500", async (char) => {
    const connection = { id: "inline-etcd", name: "Inline", type: "etcd", host: "127.0.0.1", port: 1 };
    const text = char.repeat(1_000_000);

    const answer = await analyze({ connection, text, ...at(0) });
    expect(answer.status).toBe(200);
    expect(answer.body).toEqual({
      decision: "run",
      statement: text,
      range: { start: 0, end: 1_000_000 },
      route: "query",
    });
  });
});
