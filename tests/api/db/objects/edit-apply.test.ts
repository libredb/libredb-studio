import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { createFakeEtcdClient, type FakeEtcdClient } from "../../../helpers/etcd-fake-client";
import { KEY_SPACE_HEADER, keySpaceRange } from "../../../helpers/etcd-key-space";
import { parseResponseJSON } from "../../../helpers/mock-next";
import { getServerAuditBuffer } from "@/lib/audit";
import { mintPlanToken } from "@/lib/api/object-edit-plan-token";
import { connectionFingerprint } from "@/lib/db/connection-fingerprint";
import { EDIT_PLAN_EXECUTABLE_LIMIT } from "@/lib/db/object-edit";
import type { EtcdStatus } from "@/lib/db/providers/keyvalue/etcd/client";
import { EtcdProvider } from "@/lib/db/providers/keyvalue/etcd/index";
import { readOnlySentence } from "@/lib/db/providers/keyvalue/etcd/write-policy";
import type { ObjectEditOutcome, ObjectEditPlan } from "@/lib/db/types";
import { ProviderTextWithheldError } from "@/lib/db/errors";
import { PROVIDER_TEXT_WITHHELD } from "@/lib/db/operations/provider-text";
import { logger } from "@/lib/logger";
import type { DatabaseConnection } from "@/lib/types";
import {
  POST_APPLY as POST,
  POST_PLAN,
  CONNECTION,
  CONSEQUENCE,
  EVERY_OUTCOME,
  REFUSAL,
  OUTCOME_BY_AUDIT_KEY,
  REVISION,
  mintValidPlan,
  mintValidPlanContaining,
  mockGetOrCreateProvider,
  mockGetSession,
  mockResolveConnection,
  provider,
  request,
  resetHarness,
  unitOfLength,
} from "../../../helpers/object-edit-route-harness";
import { buildQueryEvent } from "@/lib/query-events/build";
import type { QueryEventInput } from "@/lib/query-events/types";

// The query event sink and the admission gate (docs/GOVERNANCE.md#query-events), replaced after the harness loaded the
// routes: `mock.module()` rebinds the routes' imports. The recorder captures each event a route describes, and a test
// builds its row with the real builder. The gate admits by default, which is what it does with governance off; a test
// makes it refuse.
const mockRecordQueryEvent = mock((_input: QueryEventInput) => {});
const mockAdmitQueryExecution = mock(() => {});
const realSink = { ...(await import("@/lib/query-events/sink")) };
mock.module("@/lib/query-events/sink", () => ({ ...realSink, recordQueryEvent: mockRecordQueryEvent }));
mock.module("@/lib/query-events/admission", () => ({ admitQueryExecution: mockAdmitQueryExecution }));
const { SeedConnectionError } = await import("@/lib/seed/resolve-connection");

/**
 * `POST /api/db/objects/edit-apply`, the half that WRITES (#789 Phase 3, discussion #778).
 *
 * `POST` here is the APPLY handler, aliased at the import above; the harness never exports a bare
 * `POST`, because one module cannot export one `POST` that is two different handlers.
 *
 * This suite adds NO mocking of its own: the stack, the audit-ring reset and the rate-limit reset
 * are the harness's, and `mock.module()` is process-wide.
 *
 * The audit ring is read through `getAll()`. The brief's own test text says `list()`;
 * `AuditRingBuffer` in `src/lib/audit.ts` publishes `getAll()`, `getRecent()`, `filter()`,
 * `toJSON()` and `size`, and that file belongs to another task, so the reader here is the one the
 * shipped class actually has.
 */
describe("POST /api/db/objects/edit-apply", () => {
  beforeEach(resetHarness);

  test("refuses an unauthenticated caller BEFORE any provider is built", async () => {
    mockGetSession.mockResolvedValueOnce(null);
    const response = await POST(request({}));
    expect(response.status).toBe(401);
    expect(mockGetOrCreateProvider).toHaveBeenCalledTimes(0);
  });

  test("a tampered plan answers 400 EDIT_PLAN_INVALID, emits ONE audit event, and calls no provider", async () => {
    const { plan, planToken } = await mintValidPlan();
    const response = await POST(request({ plan: { ...plan, partId: "body" }, planToken }));
    expect(response.status).toBe(400);
    expect((await parseResponseJSON<{ code: string }>(response)).code).toBe("EDIT_PLAN_INVALID");
    expect(provider.applyObjectEdit).toHaveBeenCalledTimes(0);
    const events = getServerAuditBuffer()
      .getAll()
      .filter((event) => event.type === "object_edit");
    expect(events).toHaveLength(1);
    expect(events[0].reason).toBe("object_edit_plan_invalid");
    expect(events[0].result).toBe("failure");
  });

  test("a body carrying no readable plan answers 400 and emits NO audit event", async () => {
    // NOT in the brief's list. The shape check runs BEFORE the seal, because the audit event the
    // seal's refusal emits reads `plan.kind`, `plan.path` and `plan.planId`, and a body that is not
    // a plan has none of them. So this arm has to answer without an event, and a route that emitted
    // one anyway would be writing `undefined:undefined:undefined` into the operator's log.
    const response = await POST(request({ plan: { planVersion: 2 }, planToken: "x" }));
    expect(response.status).toBe(400);
    expect(getServerAuditBuffer().getAll()).toHaveLength(0);
    expect(provider.applyObjectEdit).toHaveBeenCalledTimes(0);
  });

  test("a plan for a connection that differs ONLY in database is refused", async () => {
    // This is the case a `connection.id` check cannot see: MEASURED, `resolveServedConnection` returns an
    // inline connection object verbatim, id included, and the browser drove it with a made-up id and
    // different credentials.
    const { plan, planToken } = await mintValidPlan({ database: "db1" });
    mockResolveConnection.mockResolvedValueOnce({ ...CONNECTION, database: "db2" });
    expect((await POST(request({ plan, planToken }))).status).toBe(400);
  });

  test("a connection carrying a seal field its engine does not receive is sealed and verified on the provider's copy", async () => {
    // PostgreSQL receives no `schema`, so the plan sealed on the provider's copy verifies against the copy this request
    // resolved, and the apply runs.
    const { plan, planToken } = await mintValidPlan();
    mockResolveConnection.mockResolvedValueOnce({ ...CONNECTION, schema: "elsewhere" });
    expect((await POST(request({ plan, planToken }))).status).toBe(200);
    expect(provider.applyObjectEdit).toHaveBeenCalledTimes(1);
  });

  test("a plan for a connection that differs ONLY in its URI is refused, with its control", async () => {
    // THE HOLE AN EXTERNAL REVIEW OF PR #831 FOUND, driven end to end at the route rather than only
    // at the digest. REPRODUCED against the five-field frame: both connections below answered
    // `1c7e7b2e9f9ee023a97ad141dd3d3c92923bb03472f6b0ff0c726968c3fe28a5`, this request answered 200
    // and `provider.applyObjectEdit` was called once, which is the apply landing on another server.
    //
    // Why the URI and not the five fields: `PostgresProvider.getCapabilities` in `src/lib/db/providers/sql/postgres.ts` returns
    // `{ ...baseConfig, connectionString }` and NEVER reaches the host/port/user/database branch
    // below it, so these two records are byte-identical in every field the old frame hashed, `id`
    // included, and reach two different servers.
    const ours = { ...CONNECTION, connectionString: "postgres://libredb@127.0.0.1:5432/appdb" };
    const theirs = { ...CONNECTION, connectionString: "postgres://libredb@evil.example:5432/appdb" };
    const { plan } = await mintValidPlan();
    const sealed = { ...plan, connectionFingerprint: await connectionFingerprint(ours, []) };
    const planToken = await mintPlanToken(sealed);

    mockResolveConnection.mockResolvedValueOnce(theirs);
    const response = await POST(request({ plan: sealed, planToken }));
    expect(response.status).toBe(400);
    expect((await parseResponseJSON<{ code: string }>(response)).code).toBe("EDIT_PLAN_INVALID");
    expect(provider.applyObjectEdit).toHaveBeenCalledTimes(0);

    // THE CONTROL, and it is not optional: a frame that refused every URI-bearing connection, or a
    // route that answered 400 for an unrelated reason, would pass every line above. Same plan, same
    // token, and the connection this request resolves is the one it was sealed against.
    mockResolveConnection.mockResolvedValueOnce(ours);
    expect((await POST(request({ plan: sealed, planToken }))).status).toBe(200);
    expect(provider.applyObjectEdit).toHaveBeenCalledTimes(1);
  });

  test("an expired token is refused with its own sentence", async () => {
    // The clock is injected through the mint helper rather than waited out: the TTL is 900 seconds.
    const { plan, planToken } = await mintValidPlan({}, () => Date.now() - 3_600_000);
    const response = await POST(request({ plan, planToken }));
    expect(response.status).toBe(400);
    const body = await parseResponseJSON<{ error: string; code: string }>(response);
    expect(body.code).toBe("EDIT_PLAN_INVALID");
    expect(body.error).toBe("this preview has expired");
    expect(provider.applyObjectEdit).toHaveBeenCalledTimes(0);
  });

  test("a VALIDLY SEALED plan above the executable bound is REFUSED HERE TOO, and calls no provider", async () => {
    // ENFORCING rather than trusting. The token proves this server issued the plan; it proves
    // nothing about what this server's bound is TODAY. `mintValidPlan` seals whatever it is given,
    // so this drives the exact case a valid token cannot exclude: a plan whose unit is over the
    // bound arriving with a signature that verifies.
    const { plan, planToken } = await mintValidPlan({ unit: unitOfLength(EDIT_PLAN_EXECUTABLE_LIMIT + 1) });
    const response = await POST(request({ plan, planToken }));
    expect(response.status).toBe(400);
    expect((await parseResponseJSON<{ error: string }>(response)).error).toContain("this apply would send");
    expect(provider.applyObjectEdit).toHaveBeenCalledTimes(0);
  });

  test("a plan carrying a consequence the request did not acknowledge answers 400 and calls no provider", async () => {
    // A client-only confirmation satisfies nothing a server can assert: the shipped query
    // confirmation is a client modal with a `skipSafety` bypass.
    const { plan, planToken } = await mintValidPlan({ consequences: [CONSEQUENCE] });
    expect((await POST(request({ plan, planToken }))).status).toBe(400);
    expect((await POST(request({ plan, planToken, acknowledged: ["destroys-comment"] }))).status).toBe(400);
    expect(provider.applyObjectEdit).toHaveBeenCalledTimes(0);
    expect((await POST(request({ plan, planToken, acknowledged: ["replaces-whole-container"] }))).status).toBe(200);
  });

  test("a kind the CONNECTED provider does not declare editable answers 400 and calls no apply", async () => {
    // Fix round 1, finding 2. The apply route re-resolves editability on the CONNECTED provider
    // (D57) and NOTHING drove that line: deleting the whole `requireEditableKind` call from
    // `edit-apply/route.ts` left `bun test tests/api/db/objects` at 27 pass / 0 fail, so the line
    // was covered by the happy path walking past it and killed by no mutation. Its build-route twin
    // was pinned all along. `view` is DECLARED by the harness capabilities and NOT editable, which
    // drives `requireEditableKind`'s SECOND sentence rather than its undeclared-kind first one.
    const { plan, planToken } = await mintValidPlan({ kind: "view" });
    const response = await POST(request({ plan, planToken }));
    expect(response.status).toBe(400);
    expect((await parseResponseJSON<{ error: string }>(response)).error).toBe(
      'postgres does not apply an edited definition for the kind "view"',
    );
    expect(provider.applyObjectEdit).toHaveBeenCalledTimes(0);
    // Refused BEFORE the decision event, so a write that could never happen leaves no record.
    expect(getServerAuditBuffer().getAll()).toHaveLength(0);
  });

  test("a provider that declares the kind and holds no applyObjectEdit answers 400", async () => {
    // NOT in the brief's list, and here for the same reason its build-route twin is: the method is
    // OPTIONAL on `DatabaseProvider`, so the route holds a branch for its absence and a branch
    // nothing drives is a line the coverage gate counts and no mutation can kill.
    const apply = provider.applyObjectEdit;
    (provider as { applyObjectEdit?: unknown }).applyObjectEdit = undefined;
    try {
      const response = await POST(request(await mintValidPlan()));
      expect(response.status).toBe(400);
      expect((await parseResponseJSON<{ error: string }>(response)).error).toContain("no edit applier");
      // The refusal is decided BEFORE the decision event, so an apply that could never run leaves
      // no record claiming it was about to.
      expect(getServerAuditBuffer().getAll()).toHaveLength(0);
    } finally {
      (provider as { applyObjectEdit?: unknown }).applyObjectEdit = apply;
    }
  });

  test("every outcome answers 200 with the typed union", async () => {
    // The loop's own non-vacuity is asserted, and fix round 1 finding 6 is why: emptying
    // `EVERY_OUTCOME` left this suite at 27 pass / 0 fail, because a loop over nothing satisfies
    // every assertion inside it. The number is the audit record's key count and the harness derives
    // the array from that record, so an eighth arm moves both together or fails to compile.
    expect(EVERY_OUTCOME).toHaveLength(Object.keys(OUTCOME_BY_AUDIT_KEY).length);
    expect(EVERY_OUTCOME.length).toBe(7);
    let driven = 0;
    for (const outcome of EVERY_OUTCOME) {
      provider.applyObjectEdit.mockResolvedValueOnce(outcome);
      const response = await POST(request(await mintValidPlan()));
      expect([outcome.outcome, response.status]).toEqual([outcome.outcome, 200]);
      driven += 1;
    }
    expect(driven).toBe(EVERY_OUTCOME.length);
  });

  test("a provider that THROWS answers 200 interrupted, never a 500, and the audit records it", async () => {
    // Once `applyObjectEdit` has been CALLED, no error escapes this route as an HTTP error. That one
    // rule closes three measured defects at once: a deliberate refusal can never be a 500, a timeout
    // can never answer `retryable: true`, and a provider that forgets to classify one of its
    // engine's errors degrades to "the disposition is unknown" rather than to a false success.
    provider.applyObjectEdit.mockRejectedValueOnce(new Error("Connection terminated unexpectedly"));
    const response = await POST(request(await mintValidPlan()));
    expect(response.status).toBe(200);
    const body = await parseResponseJSON<{ outcome: string; committed: string; retryable?: unknown }>(response);
    expect(body.outcome).toBe("interrupted");
    expect(body.committed).toBe("unknown");
    // `retryable` appears nowhere on this route at any status: a client that retries an apply whose
    // disposition is unknown applies twice.
    expect(Object.hasOwn(body, "retryable")).toBe(false);
    const events = getServerAuditBuffer()
      .getAll()
      .filter((event) => event.type === "object_edit");
    expect(events).toHaveLength(2);
    expect(events[1].reason).toBe("object_edit_interrupted");
  });

  test("an applier that throws an error holding the connection's credential is logged withheld and answers interrupted", async () => {
    const password = crypto.randomUUID();
    mockResolveConnection.mockResolvedValueOnce({ ...CONNECTION, password });
    provider.applyObjectEdit.mockRejectedValueOnce(new Error(`connection for ${password} terminated unexpectedly`));
    const logged = spyOn(logger, "error").mockImplementation(() => {});
    try {
      const response = await POST(request(await mintValidPlan()));
      expect(response.status).toBe(200);
      const body = await parseResponseJSON<{ outcome: string; committed: string }>(response);
      expect(body.outcome).toBe("interrupted");
      expect(body.committed).toBe("unknown");
      expect(JSON.stringify(body)).not.toContain(password);
      const threw = logged.mock.calls.find(([message]) => message === "Object edit apply threw");
      const withheld = threw?.[1];
      expect(withheld).toBeInstanceOf(ProviderTextWithheldError);
      expect(JSON.stringify(threw)).not.toContain(password);
      expect(String((withheld as Error).stack)).not.toContain(password);
    } finally {
      logged.mockRestore();
    }
  });

  test("a provider that answers a MALFORMED outcome is interrupted rather than trusted", async () => {
    // Cast for the reason the build suite's hybrid records: tsc narrows a LITERAL discriminant and
    // rejects the extra property here, while a provider assembling the same answer through a wider
    // expression compiles with none. That is the population this arm exists for.
    provider.applyObjectEdit.mockResolvedValueOnce({
      outcome: "applied",
      revision: REVISION,
      duration: 1,
      conflict: "object-changed",
    } as unknown as ObjectEditOutcome);
    const body = await parseResponseJSON<{ outcome: string }>(await POST(request(await mintValidPlan())));
    // The engine has already acted, so the honest answer is that the disposition is unknown. A 400
    // here would say the CALLER made a mistake, and a success would be the lie this arm exists to
    // prevent.
    expect(body.outcome).toBe("interrupted");
  });

  test("THE DECISION EVENT PRECEDES THE PROVIDER CALL, and an unauditable apply never happens", async () => {
    // the header of `src/lib/db/operations/execution.ts` states the rule for the agent path: emission is not
    // wrapped in a try/catch, so ANY audit-sink failure propagates and the provider is never invoked.
    const sealed = await mintValidPlan();
    const sink = spyOn(console, "log").mockImplementation(() => {
      throw new Error("audit sink is down");
    });
    try {
      const response = await POST(request(sealed));
      expect(response.status).toBe(500);
      expect(provider.applyObjectEdit).toHaveBeenCalledTimes(0);
    } finally {
      sink.mockRestore();
    }
  });

  test("the OUTCOME event's sink throwing leaves the 200 intact", async () => {
    // The completed-run audit row in `POST` of `src/app/api/db/maintenance/route.ts`, verbatim,
    // including its stated reason: the
    // engine has already acted and a broken sink must not turn a completed apply into a 500 that
    // invites a retry that would be a SECOND DDL.
    const sealed = await mintValidPlan();
    let calls = 0;
    const sink = spyOn(console, "log").mockImplementation(() => {
      calls += 1;
      if (calls > 1) throw new Error("audit sink is down");
    });
    try {
      expect((await POST(request(sealed))).status).toBe(200);
    } finally {
      sink.mockRestore();
    }
    expect(calls).toBe(2);
  });

  test("THE HARNESS'S SENTINEL PLAN PLANTS NOTHING IN A FIELD THE AUDIT LEGITIMATELY CARRIES", async () => {
    // Fix round 1, finding 1, and the reason it is HERE rather than in wave 8: Task 12's headline
    // assertion is `for (const event of events) expect(JSON.stringify(event)).not.toContain(SENTINEL)`
    // over the events THIS route emits, and `mintValidPlanContaining` is the only producer of that
    // population. Task 11's brief asked for the sentinel in the plan id, and `plan.planId` IS the
    // audit's `correlationId`, so the shipped harness made that assertion go RED against a route
    // that leaks nothing. MEASURED before the harness was changed: EVENTS 2, CONTAINS-SENTINEL true
    // for both. The brief was wrong and this is the test that pins the correction, so a later hand
    // putting the sentinel back into the plan id fails here rather than in another wave's budget.
    const SENTINEL = "libredb-audit-sentinel-9f3a2c";
    const sealed = await mintValidPlanContaining(SENTINEL);
    // Still PRESENT in the two fields Task 12 asserts it is present in, so this is not a test that
    // passes by the sentinel having gone missing altogether.
    expect(sealed.plan.unit.medium === "statement" ? sealed.plan.unit.steps[0].text : "").toContain(SENTINEL);
    expect(sealed.plan.revision.check === "unavailable" ? "" : sealed.plan.revision.token).toContain(SENTINEL);
    expect(sealed.plan.planId).not.toContain(SENTINEL);
    await POST(request(sealed));
    const events = getServerAuditBuffer()
      .getAll()
      .filter((event) => event.type === "object_edit");
    expect(events).toHaveLength(2);
    for (const event of events) expect(JSON.stringify(event)).not.toContain(SENTINEL);
  });

  test("the two events share one correlation id and carry the strategy as the outcome's action", async () => {
    // Fix round 1, findings 7 and 8: every field the brief's audit table pins BY VALUE is asserted
    // against the value it is supposed to be, and not against the other event. The equality
    // `events[0].correlationId === events[1].correlationId` is true BY CONSTRUCTION, because both
    // events spread one `auditFields` object, so it was satisfied by `correlationId: "constant"`
    // and killed nothing. Same for `details`, which the outcome event's own `action` happens to
    // equal here, and for `duration`, which was unasserted.
    const sealed = await mintValidPlan();
    provider.applyObjectEdit.mockResolvedValueOnce({ outcome: "applied", revision: REVISION, duration: 4_711 });
    await POST(request(sealed));
    const events = getServerAuditBuffer()
      .getAll()
      .filter((event) => event.type === "object_edit");
    expect(events).toHaveLength(2);
    expect(events[0].correlationId).toBe(sealed.plan.planId);
    expect(events[1].correlationId).toBe(sealed.plan.planId);
    expect(events[0].action).toBe("PLAN");
    expect(events[1].action).toBe("guarded-atomic-batch");
    expect(events[0].target).toBe("function:app/order_total(integer):definition");
    expect(events[1].target).toBe("function:app/order_total(integer):definition");
    expect(events[0].details).toBe(sealed.plan.strategy);
    expect(events[1].details).toBe(sealed.plan.strategy);
    expect(events[0].result).toBe("success");
    expect(events[1].result).toBe("success");
    // `duration` is the OUTCOME's own number and never the wall clock the route measured: a
    // hardcoded 0 or a re-measured elapsed time would both pass a "there is a duration" assertion.
    expect(events[1].duration).toBe(4_711);
    // The DECISION event carries no duration and no reason: nothing has happened yet to time, and
    // `auditReadingFor({ outcome: "applied" })` returns no reason, so the outcome event carries
    // none either. `reason: undefined` spread in would make both of these true, which is why the
    // assertion is on the KEY and not on the value.
    expect(Object.hasOwn(events[0], "duration")).toBe(false);
    expect(Object.hasOwn(events[0], "reason")).toBe(false);
    expect(Object.hasOwn(events[1], "reason")).toBe(false);
  });

  test("the audit names the connection and the caller, and falls back through the arms in order", async () => {
    // Fix round 1, finding 8. `connectionName` is `name || database || "unknown"`, inherited
    // verbatim from the `connectionName` fallback in `auditFields` of `POST` in
    // `src/app/api/db/maintenance/route.ts`, and BOTH its fallback arms had no
    // population: the harness fixture always carries a name, so `?? "unknown"` on that line killed
    // nothing. `resolveServedConnection` returns an INLINE caller-supplied connection object verbatim, so
    // a connection whose `name` is empty is the caller's to send and is the live population here.
    //
    // `user`'s own `|| "unknown"` arm is NOT driven here and the reason is MEASURED rather than
    // preferred: `guardRoute` keys the rate limiter on `session.username` BEFORE the handler runs,
    // and a session without one dies at `truncatedKey` in `src/lib/api/rate-limit.ts` with
    // `TypeError: undefined is not an object (evaluating 'key.slice')`, which is what a first draft
    // of this test measured. `SessionPayload.username` is a required `string`; the fallback is an
    // obligation of `ObjectRouteContext`'s looser `username?: string` and has no live population.
    const sealed = await mintValidPlan();

    getServerAuditBuffer().clear();
    mockResolveConnection.mockResolvedValueOnce({ ...CONNECTION, name: "" });
    await POST(request(sealed));
    let events = getServerAuditBuffer()
      .getAll()
      .filter((event) => event.type === "object_edit");
    expect(events).toHaveLength(2);
    // The DATABASE arm, which `?? "unknown"` skips entirely.
    expect(events[0].connectionName).toBe("appdb");

    getServerAuditBuffer().clear();
    // Sealed against a connection with NO database, because `connectionFingerprint` folds
    // `database ?? ""` in: minting against `""` and resolving `undefined` are the same fingerprint,
    // and sealing against `appdb` here would drive the plan-invalid arm instead of this one.
    const noDatabase = await mintValidPlan({ database: "" });
    mockResolveConnection.mockResolvedValueOnce({ ...CONNECTION, name: "", database: undefined });
    await POST(request(noDatabase));
    events = getServerAuditBuffer()
      .getAll()
      .filter((event) => event.type === "object_edit");
    expect(events).toHaveLength(2);
    expect(events[0].connectionName).toBe("unknown");
    // And the default arm, so the two fallbacks above are not the only thing this route can answer.
    expect(events[0].user).toBe("reader");

    getServerAuditBuffer().clear();
    await POST(request(sealed));
    events = getServerAuditBuffer()
      .getAll()
      .filter((event) => event.type === "object_edit");
    expect(events[0].connectionName).toBe("Task 11");
  });

  test("the outcome event carries the reading's reason, and the decision event never does", async () => {
    // Fix round 1, finding 8: `...(reading.reason === undefined ? {} : { reason: reading.reason })`
    // had no test that distinguished it from `reason: reading.reason`, because the reason-ABSENT
    // arm (`applied`) was unasserted. Both arms are driven here, one test, so the conditional
    // spread is what is under test rather than the happy path.
    provider.applyObjectEdit.mockResolvedValueOnce({ outcome: "refused", refusal: REFUSAL, duration: 12 });
    await POST(request(await mintValidPlan()));
    const events = getServerAuditBuffer()
      .getAll()
      .filter((event) => event.type === "object_edit");
    expect(events).toHaveLength(2);
    expect(Object.hasOwn(events[0], "reason")).toBe(false);
    expect(events[1].reason).toBe("object_edit_refused");
    expect(events[1].result).toBe("failure");
    expect(events[1].duration).toBe(12);
  });
});

/** A single-member etcd with authentication off. */
const ETCD: DatabaseConnection = {
  id: "etcd-e6",
  name: "etcd E6",
  type: "etcd",
  host: "etcd.test",
  port: 2379,
  createdAt: new Date(0),
};

const ETCD_STATUS: EtcdStatus = {
  header: KEY_SPACE_HEADER,
  version: "3.7.2",
  dbSize: "20480",
  dbSizeInUse: "16384",
  dbSizeQuota: "0",
  leader: KEY_SPACE_HEADER.memberId,
  raftIndex: "40",
  raftTerm: "2",
  raftAppliedIndex: "40",
  errors: [],
  isLearner: false,
  storageVersion: "3.7.0",
};

/** One provider the factory stand-in built, its client, and how many calls its connect sent. */
interface OpenedEtcd {
  readonly client: FakeEtcdClient;
  readonly connectCalls: number;
}

/**
 * The next `getOrCreateProvider` call answered as the factory answers an etcd connection: a provider built
 * from the connection the route hands it, connected to a fake client that records every call. It reads the
 * route's argument, so a route that dropped or rewrote the posted connection's `readOnly` on its way to the
 * factory builds a read-write provider here, and the apply is sent.
 */
function nextEtcdProvider(opened: OpenedEtcd[]): void {
  mockGetOrCreateProvider.mockImplementationOnce(async (...args: unknown[]) => {
    const client = createFakeEtcdClient({
      authStatus: async () => ({ enabled: false, authRevision: "1" }),
      status: async () => ETCD_STATUS,
      range: keySpaceRange([{ key: "/app/cfg", value: "old" }]),
      txn: async () => ({ header: KEY_SPACE_HEADER, succeeded: true, responses: [] }),
      close: async () => {},
    });
    const etcd = new EtcdProvider(args[0] as DatabaseConnection, {}, {}, async () => client);
    await etcd.connect();
    opened.push({ client, connectCalls: client.calls.length });
    return etcd as never;
  });
}

describe("POST /api/db/objects/edit-apply answers an outcome's sentences through the connection's scrub", () => {
  const password = crypto.randomUUID();

  beforeEach(() => {
    resetHarness();
    mockResolveConnection.mockImplementation(async () => ({ ...CONNECTION, password }));
  });

  afterEach(() => {
    // The harness's own answer, so a suite added below this one starts from it.
    mockResolveConnection.mockImplementation(async () => CONNECTION);
  });

  /** Each arm that carries a sentence: the outcome the provider answers, and the outcome the route answers for it. */
  const ARMS: readonly (readonly [string, ObjectEditOutcome, ObjectEditOutcome])[] = [
    [
      "refused",
      {
        outcome: "refused",
        refusal: {
          refusal: "privilege",
          sentence: `permission denied for ${password}`,
          code: `E${password}`,
          hint: `ask ${password}`,
          at: { within: "none" },
        },
        duration: 9,
      },
      {
        outcome: "refused",
        refusal: {
          refusal: "privilege",
          sentence: PROVIDER_TEXT_WITHHELD,
          code: PROVIDER_TEXT_WITHHELD,
          hint: PROVIDER_TEXT_WITHHELD,
          at: { within: "none" },
        },
        duration: 9,
      },
    ],
    [
      "conflict:engine-refused-concurrent",
      {
        outcome: "conflict",
        conflict: "engine-refused-concurrent",
        sentence: `tuple concurrently updated for ${password}`,
        code: `X${password}`,
        duration: 8,
      },
      {
        outcome: "conflict",
        conflict: "engine-refused-concurrent",
        sentence: PROVIDER_TEXT_WITHHELD,
        code: PROVIDER_TEXT_WITHHELD,
        duration: 8,
      },
    ],
    [
      "conflict:object-changed",
      {
        outcome: "conflict",
        conflict: "object-changed",
        current: { text: "SELECT 2", language: "pgsql", truncated: { limit: 4096, reason: `cut for ${password}` } },
        duration: 7,
      },
      {
        outcome: "conflict",
        conflict: "object-changed",
        current: { text: "SELECT 2", language: "pgsql", truncated: { limit: 4096, reason: PROVIDER_TEXT_WITHHELD } },
        duration: 7,
      },
    ],
    [
      "interrupted",
      { outcome: "interrupted", committed: "unknown", sentence: `socket closed for ${password}`, duration: 10 },
      { outcome: "interrupted", committed: "unknown", sentence: PROVIDER_TEXT_WITHHELD, duration: 10 },
    ],
    [
      "applied",
      { outcome: "applied", revision: { check: "unavailable", reason: `unreadable for ${password}` }, duration: 4 },
      { outcome: "applied", revision: { check: "unavailable", reason: PROVIDER_TEXT_WITHHELD }, duration: 4 },
    ],
  ];

  test.each(ARMS)(
    "an apply outcome %s whose sentences hold the connection's credential answers them withheld, and its other fields as the provider answered them",
    async (_arm, given, answered) => {
      provider.applyObjectEdit.mockResolvedValueOnce(given);
      const response = await POST(request(await mintValidPlan()));
      expect(response.status).toBe(200);
      const body = await parseResponseJSON<ObjectEditOutcome>(response);
      expect(body).toEqual(answered);
      expect(JSON.stringify(body)).not.toContain(password);

      const clean = JSON.parse(JSON.stringify(given).replaceAll(password, "orders")) as ObjectEditOutcome;
      provider.applyObjectEdit.mockResolvedValueOnce(clean);
      expect(await parseResponseJSON(await POST(request(await mintValidPlan())))).toEqual(clean);
    },
  );
});

describe("E6 through the edit-apply route (#1089, spec 3.6)", () => {
  beforeEach(resetHarness);

  test("a plan a read-write etcd provider built, posted with the same connection carrying readOnly: true, is refused and sends nothing", async () => {
    // The plan token binds the server and not the mode, so the refusal is the read-only provider's that the
    // route builds from the posted connection (spec 3.6 E6).
    const opened: OpenedEtcd[] = [];
    nextEtcdProvider(opened);
    mockResolveConnection.mockResolvedValueOnce(ETCD);
    const build = await POST_PLAN(
      request({ connection: ETCD, path: ["/app/cfg"], kind: "key", partId: "value", text: "new" }),
    );
    expect(build.status).toBe(200);
    const { built, plan, planToken } = await parseResponseJSON<{
      built: boolean;
      plan: ObjectEditPlan;
      planToken: string;
    }>(build);
    expect(built).toBe(true);

    const readOnly: DatabaseConnection = { ...ETCD, readOnly: true };
    nextEtcdProvider(opened);
    mockResolveConnection.mockResolvedValueOnce(readOnly);
    const response = await POST(request({ connection: readOnly, plan, planToken }));
    expect(response.status).toBe(200);
    const outcome = await parseResponseJSON<ObjectEditOutcome>(response);
    expect({ ...outcome, duration: 0 }).toEqual({
      outcome: "refused",
      refusal: { refusal: "privilege", sentence: readOnlySentence("connection"), at: { within: "none" } },
      duration: 0,
    });
    const [, readOnlyProvider] = opened;
    expect(readOnlyProvider.client.calls.slice(readOnlyProvider.connectCalls)).toEqual([]);

    // The control: the same plan and token through the connection the plan was built on are applied, in one
    // Txn, so the refusal above is the mode's and not the token's or the fake's.
    nextEtcdProvider(opened);
    mockResolveConnection.mockResolvedValueOnce(ETCD);
    const applied = await parseResponseJSON<ObjectEditOutcome>(
      await POST(request({ connection: ETCD, plan, planToken })),
    );
    expect(applied.outcome).toBe("applied");
    const [, , writer] = opened;
    expect(writer.client.calls.slice(writer.connectCalls).map((call) => call.method)).toEqual(["txn"]);
  });
});

describe("POST /api/db/objects/edit-apply under governance", () => {
  const SUBJECT = "8d0f6a4e-2b1c-4f3a-9e7d-5c6b4a3f2e1d";
  /** A governed connection as `resolveServedConnection` hands it out: the `seed:` id and the level of its credential. */
  const GOVERNED = { ...CONNECTION, id: "seed:orders", grantLevel: "write" } as DatabaseConnection;

  beforeEach(() => {
    resetHarness();
    mockRecordQueryEvent.mockClear();
    mockAdmitQueryExecution.mockReset();
    mockGetSession.mockImplementation(async () => ({ role: "user", username: "ada", idpSubject: SUBJECT }));
    mockResolveConnection.mockImplementation(async () => GOVERNED);
  });

  afterEach(() => {
    // The harness's own answers, so a suite added below this one starts from them.
    mockGetSession.mockImplementation(async () => ({ role: "user", username: "reader" }));
    mockResolveConnection.mockImplementation(async () => CONNECTION);
  });

  const recorded = (): QueryEventInput[] => mockRecordQueryEvent.mock.calls.map(([input]) => input);

  test("governance: one object-edit event with correlation_id equal to plan.planId", async () => {
    const { plan, planToken } = await mintValidPlan();

    const response = await POST(request({ connectionId: "seed:orders", plan, planToken }));

    expect(response.status).toBe(200);
    expect(mockAdmitQueryExecution).toHaveBeenCalledTimes(1);
    expect(recorded()).toHaveLength(1);
    const row = buildQueryEvent(
      recorded()[0]!,
      { statementCapture: "full", maxStatementBytes: 4096 },
      { studioInstance: "libredb-studio" },
    );
    expect(row).toMatchObject({
      source: "object-edit",
      status: "success",
      correlation_id: plan.planId,
      // The unit the reader approved, which is what the engine received.
      statement: plan.unit.medium === "statement" ? plan.unit.steps[0].text : "",
      statement_type: "DDL",
      subject: SUBJECT,
      username: "ada",
      session_role: "user",
      connection_id: "orders",
      engine: "postgres",
      access_level: "write",
      error_code: null,
    });
  });

  test("governance: an apply that did not apply records status error, with the engine's code when it gave one", async () => {
    const { plan, planToken } = await mintValidPlan();
    provider.applyObjectEdit.mockResolvedValueOnce(OUTCOME_BY_AUDIT_KEY.refused);
    expect((await POST(request({ plan, planToken }))).status).toBe(200);
    provider.applyObjectEdit.mockRejectedValueOnce(new Error("Connection terminated unexpectedly"));
    expect((await POST(request({ plan, planToken }))).status).toBe(200);

    expect(recorded().map(({ status, errorCode, correlationId }) => [status, errorCode, correlationId])).toEqual([
      ["error", REFUSAL.code, plan.planId],
      ["error", undefined, plan.planId],
    ]);
  });

  test("governance: a refused apply whose engine code holds the connection's credential records no error code", async () => {
    const password = crypto.randomUUID();
    const { plan, planToken } = await mintValidPlan();
    mockResolveConnection.mockResolvedValueOnce({ ...GOVERNED, password });
    provider.applyObjectEdit.mockResolvedValueOnce({
      outcome: "refused",
      refusal: { ...REFUSAL, code: `E${password}` },
      duration: 9,
    });
    expect((await POST(request({ plan, planToken }))).status).toBe(200);

    expect(recorded().map(({ status, errorCode }) => [status, errorCode])).toEqual([["error", undefined]]);
    expect(JSON.stringify(recorded())).not.toContain(password);
  });

  test("governance: a command unit records the command line it sends", async () => {
    const payload = { text: "#!lua name=orders", language: "lua", segments: [{ from: "user", start: 0, end: 17 }] };
    const { plan, planToken } = await mintValidPlan({
      unit: {
        medium: "command",
        name: "FUNCTION",
        arguments: ["LOAD", "REPLACE"],
        payload: payload as never,
        trailing: ["NOW"],
      },
    });

    expect((await POST(request({ plan, planToken }))).status).toBe(200);
    expect(recorded()[0]?.statement).toBe("FUNCTION LOAD REPLACE #!lua name=orders NOW");

    const { plan: bare, planToken: bareToken } = await mintValidPlan({
      unit: { medium: "command", name: "FUNCTION", arguments: ["LOAD"], payload: payload as never },
    });
    expect((await POST(request({ plan: bare, planToken: bareToken }))).status).toBe(200);
    expect(recorded()[1]?.statement).toBe("FUNCTION LOAD #!lua name=orders");
  });

  test("governance: refuse mode answers 503 AUDIT_UNAVAILABLE before the apply and records a refused event", async () => {
    const { plan, planToken } = await mintValidPlan();
    mockAdmitQueryExecution.mockImplementationOnce(() => {
      throw Object.assign(new SeedConnectionError("Query execution is unavailable", 503), {
        code: "AUDIT_UNAVAILABLE",
      });
    });

    const response = await POST(request({ plan, planToken }));

    expect(response.status).toBe(503);
    expect((await parseResponseJSON<{ code: string }>(response)).code).toBe("AUDIT_UNAVAILABLE");
    expect(provider.applyObjectEdit).toHaveBeenCalledTimes(0);
    // No decision event either: the apply was never about to happen.
    expect(getServerAuditBuffer().getAll()).toHaveLength(0);
    expect(recorded()).toHaveLength(1);
    expect(recorded()[0]).toMatchObject({
      source: "object-edit",
      status: "refused",
      errorCode: "AUDIT_UNAVAILABLE",
      correlationId: plan.planId,
      connection: { id: "seed:orders", engine: "postgres", accessLevel: "write" },
    });
  });

  test("a plan refused before the apply is admitted records nothing", async () => {
    const { plan, planToken } = await mintValidPlan();

    const response = await POST(request({ plan: { ...plan, partId: "body" }, planToken }));

    expect(response.status).toBe(400);
    expect(mockAdmitQueryExecution).toHaveBeenCalledTimes(0);
    expect(recorded()).toEqual([]);
  });
});
