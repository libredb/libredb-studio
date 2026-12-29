import { beforeEach, describe, expect, spyOn, test } from "bun:test";
import { parseResponseJSON } from "../../../helpers/mock-next";
import { getServerAuditBuffer } from "@/lib/audit";
import { EDIT_CHARACTER_LIMIT, EDIT_PLAN_EXECUTABLE_LIMIT } from "@/lib/db/object-edit";
import { PROVIDER_TEXT_WITHHELD } from "@/lib/db/operations/provider-text";
import { PACKAGE_DEFECT_PREFIX } from "@/lib/api/package-errors";
import { logger } from "@/lib/logger";
import type { EditPlanAnswer } from "@libredb/provider-sdk/calls";
import type { ObjectEditPlan, ObjectEditPreimage, ObjectEditRefusal } from "@/lib/db/types";
import {
  POST_PLAN as POST,
  POST_APPLY,
  CONNECTION,
  PREIMAGE,
  REFUSAL,
  STEP,
  VALID,
  edit,
  mockGetSession,
  mockResolveConnection,
  opens,
  planAnswerFor,
  planAnswerOfLength,
  request,
  resetHarness,
} from "../../../helpers/object-edit-route-harness";

/**
 * `POST /api/db/objects/edit-plan`, the BUILD half (#789 Phase 3, discussion #778).
 *
 * `POST` here is the BUILD handler, aliased at the import above. The harness exports the two
 * handlers as `POST_PLAN` and `POST_APPLY` and never as a bare `POST`, because one module cannot
 * export one `POST` that is two different handlers; the alias is what keeps every call site below
 * reading as a route test.
 *
 * This suite adds NO mocking of its own. The whole `@/lib/auth` + `resolve-connection` stack, the
 * planted package's hooks, the audit-ring reset and the rate-limit reset are the harness's, and
 * `mock.module()` is process-wide, so a second copy here would be a second stack over one graph.
 * The engine is a planted provider package's whose package offers `objects.edit`; the package arm's
 * end-to-end cases are tests/api/db/objects/edit-package-engine.test.ts.
 */
describe("control 3.6, 3.43: POST /api/db/objects/edit-plan", () => {
  beforeEach(resetHarness);

  test("refuses an unauthenticated caller BEFORE any provider is built", async () => {
    mockGetSession.mockResolvedValueOnce(null);
    const response = await POST(request({}));
    expect(response.status).toBe(401);
    expect(opens).toHaveBeenCalledTimes(0);
  });

  test("a body above the byte bound answers 413 with a sentence naming the real reason", async () => {
    const response = await POST(request({ text: "x".repeat(9_000_000) }));
    expect(response.status).toBe(413);
    expect((await parseResponseJSON<{ error: string }>(response)).error).toContain("larger than");
  });

  test("a text above the character bound answers 413, and never a truncated body reported as empty", async () => {
    const response = await POST(
      request({ path: ["app", "f(integer)"], kind: "function", partId: "definition", text: "x".repeat(1_000_001) }),
    );
    expect(response.status).toBe(413);
  });

  test("a kind the CONNECTED provider does not declare editable answers 400 and calls no build", async () => {
    // The client predicate is an affordance and not a gate: a tampered client, an old client, or a
    // host that lies gets the provider's refusal. D57 is why this is re-resolved here.
    const response = await POST(
      request({ path: ["app", "order_summary"], kind: "view", partId: "definition", text: "SELECT 1" }),
    );
    expect(response.status).toBe(400);
    expect(edit.plan).toHaveBeenCalledTimes(0);
  });

  // The case "a provider that declares the kind and holds no buildObjectEdit answers 400" held the legacy arm's
  // optional builder, which no engine has since LibreDB, the last legacy engine, moved into its provider package
  // (#3182); the legacy arm goes with PP398. A package that does not offer the edit is refused by its record before any
  // open: "a package that does not offer the edit is refused by the record before any open, on both routes" in
  // tests/api/db/objects/edit-package-engine.test.ts.

  test("a build that answers a plan answers 200 with the plan, the pre-image and a token", async () => {
    const body = await parseResponseJSON<{ built: boolean; plan: unknown; preimage: unknown; planToken: string }>(
      await POST(request(VALID)),
    );
    expect(body.built).toBe(true);
    expect(typeof body.planToken).toBe("string");
    // The pre-image rides in the RESPONSE and never inside the plan: the response is outbound and is
    // subject to no body clone, while a plan carrying both would be about 12 MB inbound on the apply
    // and would be silently cut at 10,485,760 bytes.
    expect(body.preimage).toBeDefined();
    expect(Object.hasOwn(body.plan as object, "preimage")).toBe(false);
  });

  test("a build that REFUSES answers 200 with the refusal, because the engine's verdict is the payload", async () => {
    edit.plan.mockResolvedValueOnce({
      built: false,
      refusal: {
        refusal: "privilege",
        sentence: "must be owner of function order_total",
        code: "42501",
        at: { within: "none" },
      },
    });
    const response = await POST(request(VALID));
    expect(response.status).toBe(200);
    // A deliberate engine refusal is never a 4xx and never a 5xx: the request was well formed and
    // was carried out, and today the identical refusal reaches the browser as HTTP 401
    // "Authentication failed: permission denied for schema app".
    expect((await parseResponseJSON<{ built: boolean }>(response)).built).toBe(false);
  });

  test("a refusal's sentence, code and hint that hold the connection's credential answer the withheld sentence, and its class and position as the provider answered them", async () => {
    const password = crypto.randomUUID();
    mockResolveConnection.mockResolvedValueOnce({ ...CONNECTION, password });
    edit.plan.mockResolvedValueOnce({
      built: false,
      refusal: {
        refusal: "privilege",
        sentence: `must be owner of function ${password}`,
        code: `E${password}`,
        hint: `Use DROP FUNCTION ${password} first.`,
        at: { within: "user", line: 2, column: 5 },
      },
    });
    const response = await POST(request(VALID));
    expect(response.status).toBe(200);
    const body = await parseResponseJSON<{ built: boolean; refusal: ObjectEditRefusal }>(response);
    expect(body).toEqual({
      built: false,
      refusal: {
        refusal: "privilege",
        sentence: PROVIDER_TEXT_WITHHELD,
        code: PROVIDER_TEXT_WITHHELD,
        hint: PROVIDER_TEXT_WITHHELD,
        at: { within: "user", line: 2, column: 5 },
      },
    });
    expect(JSON.stringify(body)).not.toContain(password);

    mockResolveConnection.mockResolvedValueOnce({ ...CONNECTION, password });
    edit.plan.mockResolvedValueOnce({ built: false, refusal: REFUSAL });
    expect(await parseResponseJSON(await POST(request(VALID)))).toEqual({ built: false, refusal: REFUSAL });
  });

  // A package's pre-image is never cut (a cut one is the package's defect: "a plan answer off its form is refused by the
  // host, and no token is minted" in tests/api/db/objects/edit-package-engine.test.ts), so the truncation reason the
  // legacy arm scrubbed has no producer since LibreDB, the last legacy engine, moved into its provider package (#3182).
  test("a plan's unavailable revision reason that holds the connection's credential answers the withheld sentence, and the token seals the plan answered", async () => {
    const password = crypto.randomUUID();
    mockResolveConnection.mockResolvedValueOnce({ ...CONNECTION, password });
    edit.plan.mockImplementationOnce(async (planned) => ({
      ...planAnswerFor(planned.text),
      revision: { check: "unavailable", reason: `pg_proc is not readable by ${password}` },
    }));
    const response = await POST(request(VALID));
    expect(response.status).toBe(200);
    const body = await parseResponseJSON<{
      built: boolean;
      plan: ObjectEditPlan;
      preimage: ObjectEditPreimage;
      planToken: string;
    }>(response);
    expect(JSON.stringify(body)).not.toContain(password);
    expect(body.plan.revision).toEqual({ check: "unavailable", reason: PROVIDER_TEXT_WITHHELD });
    expect(body.preimage).toEqual(PREIMAGE);

    mockResolveConnection.mockResolvedValueOnce({ ...CONNECTION, password });
    const applied = await POST_APPLY(request({ plan: body.plan, planToken: body.planToken }));
    expect(applied.status).toBe(200);
    expect(edit.apply).toHaveBeenCalledTimes(1);
    // The package is handed the sealed plan's unit and an unavailable revision without its reason.
    const handed = edit.apply.mock.calls[0]![0] as unknown as { unit: unknown; revision: unknown };
    expect(handed.unit).toEqual(body.plan.unit);
    expect(handed.revision).toEqual({ check: "unavailable" });
  });

  test("a build answering BOTH a plan and a refusal answers 400 and nothing is returned to the caller", async () => {
    // THE CAST IS PART OF THE EVIDENCE. Measured against tsc 6.0.3 at this commit: written out as a
    // literal with a LITERAL discriminant, tsc narrows to the `built: false` member and rejects the
    // two extra properties, so the hybrid needs the cast HERE. A provider assembling the same object
    // through a wider expression compiles with none, which is the population the route's runtime
    // refusal exists for.
    // A package's plan is the host's to read: an answer holding both forms is off the form, the package's defect.
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      edit.plan.mockImplementationOnce(
        async (planned) => ({ ...planAnswerFor(planned.text), refusal: REFUSAL }) as unknown as EditPlanAnswer,
      );
      const response = await POST(request(VALID));
      expect(response.status).toBe(500);
      expect((await parseResponseJSON<{ error: string }>(response)).error).toStartWith(PACKAGE_DEFECT_PREFIX);
    } finally {
      error.mockRestore();
    }
  });

  test("a plan whose EXECUTABLE TEXT exceeds the bound is refused at BUILD, with the real reason", async () => {
    // Refusing to issue a plan it knows cannot be posted back, rather than issuing one the apply
    // route will refuse ninety seconds later. The bound is EDIT_PLAN_EXECUTABLE_LIMIT and NOT
    // EDIT_CHARACTER_LIMIT, and the literal below is above the former.
    // A package's plan past the bound is the package's defect, refused by the host before any token.
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      edit.plan.mockImplementationOnce(async (planned) =>
        planAnswerOfLength(planned.text, EDIT_PLAN_EXECUTABLE_LIMIT + 1),
      );
      const response = await POST(request(VALID));
      expect(response.status).toBe(500);
      const body = await parseResponseJSON<{ error: string }>(response);
      expect(body.error).toStartWith(PACKAGE_DEFECT_PREFIX);
      expect(body).not.toHaveProperty("planToken");
    } finally {
      error.mockRestore();
    }
  });

  test("THE CONTROL: a MAXIMAL part wrapped in a guard block still builds, which the read bound would refuse", async () => {
    // This is the regression for the defect the pre-flight caught. A maximal readable part is
    // 1,000,000 characters and every day-one unit wraps it, so a plan bound equal to
    // EDIT_CHARACTER_LIMIT refuses THIS ROUTE'S OWN PLAN: the reader opens a 999,500-character
    // function, the preview renders, they press Apply, and the route that issued the plan ninety
    // seconds earlier answers 400. The PostgreSQL fixture's under-limit control sits at about
    // 975,134 characters, inside the guard block's distance of that edge, so the population is
    // real and committed rather than hypothetical.
    edit.plan.mockImplementationOnce(async (planned) => planAnswerOfLength(planned.text, EDIT_CHARACTER_LIMIT + 1_500));
    const response = await POST(request(VALID));
    expect(response.status).toBe(200);
  });

  test("a provider that answers a HYBRID UNIT is refused at BUILD, before a token is minted", async () => {
    // Design 7.9 by name: a unit whose `medium` is `command` and which also carries `steps`
    // answers 400. It is REPRESENTABLE because the excess-property check on a union admits any
    // property declared on any member, so the type cannot stop it and only `isObjectEditPlanShape`
    // at this seam can. Without this the hybrid gets a sealed plan and a 200, and the design's
    // named 400 has no producer anywhere.
    // On a package's plan the host reads the unit, and a hybrid one is the package's defect.
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      edit.plan.mockImplementationOnce(
        async (planned) =>
          ({
            ...planAnswerFor(planned.text),
            unit: { medium: "command", name: "F", arguments: [], payload: STEP, steps: [STEP] },
          }) as unknown as EditPlanAnswer,
      );
      const response = await POST(request(VALID));
      expect(response.status).toBe(500);
      expect(await parseResponseJSON<{ planToken?: string }>(response)).not.toHaveProperty("planToken");
    } finally {
      error.mockRestore();
    }
  });

  // The case "a plan sealed against a DIFFERENT server is refused at BUILD, and no token is minted" held the legacy
  // arm's check of the fingerprint a legacy provider wrote, which no engine has since LibreDB, the last legacy engine,
  // moved into its provider package (#3182); the legacy arm goes with PP398. A package answers no fingerprint: Studio
  // stamps the plan's identity from the connection the request resolved ("a planted package's object plans, and the
  // plan's identity is Studio's" in tests/api/db/objects/edit-package-engine.test.ts).

  // The case "a connection carrying a seal field its engine does not receive is sealed and verified on the provider's
  // copy" held the legacy arm's seal over a legacy provider's copy of the connection (`providerConnection`), which no
  // engine is built from since LibreDB, the last legacy engine, moved into its provider package (#3182); the legacy
  // open goes with PP398. A package's seal frames the connection the request resolved, so a field the frame reads
  // differs the server ("a plan for a connection that differs ONLY in database is refused" in tests/api/db/objects/edit-apply.test.ts).

  test("THE BUILD ROUTE EMITS NO AUDIT EVENT", async () => {
    // It executes no statement, it is a read, every other read in this product is unaudited, and
    // auditing one read of nine would be a signal an operator would misread.
    const before = getServerAuditBuffer().getAll().length;
    await POST(request(VALID));
    expect(getServerAuditBuffer().getAll().length).toBe(before);
  });
});
