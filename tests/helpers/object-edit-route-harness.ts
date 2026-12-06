import { mock } from "bun:test";
import type { NextRequest } from "next/server";
import type {
  EditApplyAnswer,
  EditApplyRequest,
  EditCurrentAnswer,
  EditCurrentRequest,
  EditPlanAnswer,
  EditPlanRequest,
  EditRequest,
  ProviderImpl,
} from "@libredb/provider-sdk/calls";
import { getServerAuditBuffer, type AuditEvent } from "@/lib/audit";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import { digestPreimage, mintPlanToken, type PlanSealSession } from "@/lib/api/object-edit-plan-token";
import { type BuiltPackagePlan, packageFingerprint, stampPackagePlan } from "@/lib/api/object-edit-session";
import { clearProviderCache } from "@/lib/db/factory";
import { forgetServerCatalog, installServerCatalog, servedEngineRecord } from "@/lib/db/server-catalog";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import type { ObjectEditAuditKey } from "@/lib/db/object-edit";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { installHostCore } from "@/lib/provider-host/instance";
import type { DatabaseConnection } from "@/lib/types";
import type { ObjectEditPlan, ObjectEditStep, ObjectEditUnit, ObjectKindSpec } from "@/lib/db/types";
import { admittedFor, admittedManifest, type EditableEngine, packageRow } from "./package-catalog";

/**
 * The ONE route-test scaffold the two edit-route suites and the security suite stand on
 * (#789 Phase 3, discussion #778).
 *
 * WHY IT IS A HELPER AND NOT THREE LOCALS. `mock.module()` is PROCESS-WIDE in bun, so the two
 * mocks below (`@/lib/auth`, `@/lib/seed/resolve-connection`) are installed once at import time and
 * every importer gets the same stack. That is the property this file exists for.
 * The plan-minting half is not scaffolding a test file can keep private either:
 * `tests/api/db/objects/edit-apply.test.ts` and `tests/security/object-edit-audit.test.ts` both
 * need a token that VERIFIES, which means computing the routes' own fingerprint of `CONNECTION` for real
 * and minting through `mintPlanToken`, and two independently written minters would be two chances
 * to seal a plan the route then refuses for a reason the test did not mean to drive. The shipped
 * precedent is `tests/helpers/mock-provider.ts`, which THIRTEEN suites under `tests/api/` import,
 * fourteen across `tests/` once `tests/security/audit-type-safety.test.ts` is counted; this one
 * adds the plan-minting the two edit routes need.
 *
 * THE TWO HANDLERS ARE `POST_PLAN` AND `POST_APPLY` AND NEVER A BARE `POST`. One module cannot
 * export one `POST` that is two different handlers, so the disambiguation lives at the CONSUMER:
 * each suite writes `import { POST_PLAN as POST, ... }` or `import { POST_APPLY as POST, ... }`,
 * which costs one import line and leaves every call site below it reading as `POST(request(...))`,
 * the shape a route test reads as.
 *
 * BOTH ROUTE MODULES ARE IMPORTED AFTER THE MOCKS, with a top-level `await import`, on
 * `tests/api/db-objects.test.ts`'s own precedent. A static import is hoisted above the
 * `mock.module()` calls and the routes would close over the real `@/lib/db`.
 *
 * THE RESET IS `resetHarness` AND EACH SUITE REGISTERS IT ITSELF, for a measured reason recorded on
 * that function: a `beforeEach` called at this module's import time binds to the FIRST importing
 * file only. Three suites assert `toHaveBeenCalledTimes(0)` on the package's hooks and two count the
 * audit ring's own contents, so each has to start every test empty; the rate-limit store is cleared
 * with them because the `query` bucket is 120 per minute per username and these suites drive dozens
 * of requests well inside one.
 *
 * THE ENGINE IS A PLANTED PROVIDER PACKAGE'S (`EDIT_ENGINE`), whose package offers `objects.edit`: the
 * routes resolve its record, open its editor session through the real factory and host core, and call
 * the package's edit, which answers what the case's hooks (`edit`) answer. The suites built and applied
 * through a legacy provider double until LibreDB, the last legacy engine, moved into its provider
 * package (#3182); a case whose subject was the legacy arm itself left with it, with a sentence naming
 * backlog PP398.
 */

const KINDS: readonly ObjectKindSpec[] = [
  // The editable kind the day-one PostgreSQL set declares.
  {
    id: "function",
    role: "routine",
    label: "Function",
    labelPlural: "Functions",
    hasSource: true,
    sourceLanguage: "pgsql",
    acceptsSourceEdits: true,
  },
  // DECLARED and NOT editable, which is what gives the build route's editability refusal a real
  // population: a kind this engine publishes a definition for and will not take one back for. A
  // kind that is simply undeclared would drive `requireEditableKind`'s FIRST sentence instead, and
  // the arm this suite means to drive is its second.
  { id: "view", role: "relation", label: "View", labelPlural: "Views", hasSource: true, sourceLanguage: "pgsql" },
];

/** The planted engine's id: no engine Studio ships. */
export const EDIT_ENGINE = "acmeedit";

/** A kind of the planted model: `spec`'s members over the absent values of every other member. */
const plantedKind = (spec: ObjectKindSpec) => ({
  hasSource: false,
  sourceLanguage: null,
  hasColumns: spec.role === "relation",
  acceptsSourceEdits: false,
  childKinds: [],
  attachedTo: null,
  acceptsRowWrites: false,
  enumeratedBy: null,
  countIsListing: false,
  machineNames: null,
  group: null,
  ...spec,
});

/**
 * The resolved connection every request in these suites is answered for.
 *
 * `database` is `appdb`, which is NEITHER of the two values the apply suite's
 * differs-only-in-database test uses, so both sides of that comparison are overrides and the arm
 * it drives cannot pass on the default by accident.
 */
export const CONNECTION: DatabaseConnection = {
  id: "conn-task-11",
  name: "Task 11",
  type: EDIT_ENGINE as DatabaseConnection["type"],
  host: "127.0.0.1",
  port: 5432,
  database: "appdb",
  user: "libredb",
  createdAt: new Date("2026-09-13T00:00:00.000Z"),
};

const STEP_PROVIDER_TEXT = "CREATE OR REPLACE ";
const STEP_USER_TEXT = "FUNCTION app.order_total(integer) RETURNS integer LANGUAGE sql AS $$ SELECT 1 $$";

/** One statement with a real segment map: a provider prefix and the whole of `text`, the reader's. */
function stepOf(text: string): ObjectEditStep {
  return {
    text: STEP_PROVIDER_TEXT + text,
    language: "pgsql",
    segments: [
      { from: "provider", text: STEP_PROVIDER_TEXT },
      { from: "user", start: 0, end: text.length },
    ],
  };
}

/** One statement with a real segment map: a provider prefix and the whole of the user's text. */
export const STEP: ObjectEditStep = stepOf(STEP_USER_TEXT);

export const PREIMAGE = { text: STEP_USER_TEXT, language: "pgsql" } as const;

export const REFUSAL = {
  refusal: "privilege",
  sentence: "must be owner of function order_total",
  code: "42501",
  at: { within: "none" },
} as const;

export const REVISION = {
  check: "guarded",
  token: "xmin:7841",
  basis: "pg_proc.xmin",
  scope: "server",
} as const;

export const CONSEQUENCE = {
  loses: "replaces-whole-container",
  fact: { source: "FUNCTION LIST LIBRARYNAME order_lib", observed: "order_total, order_tax" },
} as const;

/** What the package's plan answers for the reader's `text`: a guarded batch rendering it, read over `PREIMAGE`. */
export function planAnswerFor(text: string): BuiltPackagePlan {
  return {
    built: true,
    strategy: "guarded-atomic-batch",
    unit: { medium: "statement", steps: [stepOf(text)] },
    session: [{ mode: "pinned", setting: "search_path", value: "app, pg_catalog" }],
    revision: REVISION,
    consequences: [],
    preimage: PREIMAGE,
  };
}

/** The address every request of these suites names. */
const ADDRESS = { path: ["app", "order_total(integer)"], kind: "function", partId: "definition" } as const;

/**
 * The hooks the planted package's edit answers each action with: `plan` what an apply of the reader's text would send,
 * `current` what the part holds now (`PREIMAGE`, the text every plan of these suites read, by default), and `apply`
 * what an apply did (`applied`, by default). Each is a `mock()`, so a case reads what reached the package.
 */
export const edit = {
  plan: mock(async (request: EditPlanRequest): Promise<EditPlanAnswer> => planAnswerFor(request.text)),
  current: mock(async (_request: EditCurrentRequest): Promise<EditCurrentAnswer> => ({ current: PREIMAGE })),
  apply: mock(
    async (_request: EditApplyRequest): Promise<EditApplyAnswer> => ({ outcome: "applied", revision: REVISION }),
  ),
};

/** Each open of the planted package's session: a case reads whether a request opened the package at all. */
export const opens = mock(() => undefined);

/** The planted package: its open counts on `opens`, and its edit answers what `edit` answers each action. */
const IMPL = {
  open: async () => {
    opens();
    return { handle: Object.freeze({}) };
  },
  close: async () => undefined,
  objects: {
    edit: (_handle: unknown, request: EditRequest) =>
      request.action === "plan"
        ? edit.plan(request)
        : request.action === "current"
          ? edit.current(request)
          : edit.apply(request),
  },
} as unknown as ProviderImpl<unknown>;

const PACKAGE = admittedFor(
  "acme-edit",
  admittedManifest(
    EDIT_ENGINE,
    (engine: EditableEngine) => {
      (engine as Record<string, unknown>).objects = {
        containerLevels: [{ id: "schema", label: "Schema", labelPlural: "Schemas" }],
        containerPathShapes: "exact",
        containerNameSpelling: null,
        objectKinds: KINDS.map(plantedKind),
        rowActions: [],
        containersNameKinds: false,
        tablesNeedContainer: false,
        tablesAreDerivedGroupings: false,
        agentWalkScope: null,
        schemaDiffScope: null,
        maskedNameKinds: [],
      };
    },
    [],
    (raw) => {
      const objects = (raw.calls as Record<string, Record<string, unknown>>).objects as Record<string, unknown>;
      objects.tree = "offered";
      objects.source = "offered";
      objects.edit = "offered";
    },
  ),
  { impl: IMPL },
);

// The catalog serving the planted engine, its register row granting a caller whose file access is denied its
// connections, opening no local file, and granting the package its own words through core's scrub; and the host core
// every route's calls go through.
forgetServerCatalog();
installServerCatalog(
  composeServerCatalog(
    [PACKAGE],
    [],
    STUDIO_GRANT_REGISTER.withPackageRows([
      packageRow(PACKAGE, EDIT_ENGINE, {
        deniedFileAccessRefusal: null,
        readsFileAccessPosture: false,
        opensLocalFile: false,
        ownWords: "scrubbed",
      }),
    ]),
  ),
);
installHostCore(createHostCore(), "test");

/** The fingerprint the edit routes seal a plan for `connection` with, with the fields its engine declares for it. */
function routeFingerprint(connection: DatabaseConnection): Promise<string> {
  return packageFingerprint(connection, servedEngineRecord(connection.type));
}

const FINGERPRINT = await routeFingerprint(CONNECTION);

/** The digest of the text every plan of these suites read, which a token seals and the apply compares. */
const PREIMAGE_DIGEST = await digestPreimage(PREIMAGE.text);

/**
 * A valid plan against `CONNECTION`, as the build route stamps the package's plan, carrying NO consequence, so a request
 * needs no acknowledgement.
 */
export const PLAN: ObjectEditPlan = {
  ...stampPackagePlan(planAnswerFor(STEP_USER_TEXT), ADDRESS, EDIT_ENGINE, FINGERPRINT),
  planId: "plan-task-11",
  issuedAt: "2026-09-13T00:00:00.000Z",
};

/** A well-formed BUILD request body: the four fields the build route reads, plus the connection. */
export const VALID: Record<string, unknown> = {
  connection: CONNECTION,
  path: [...ADDRESS.path],
  kind: ADDRESS.kind,
  partId: ADDRESS.partId,
  text: STEP_USER_TEXT,
};

/**
 * A statement unit whose `steps[0].text` is EXACTLY `characters` long.
 *
 * IT ASSERTS ITS OWN OUTPUT before returning, because a padder that lands one character on the
 * wrong side of a bound turns a bound test into a coin flip that passes for the wrong reason. The
 * map is ONE PROVIDER SEGMENT carrying the whole text, which is what `spansTheText` in
 * `src/lib/api/object-edit-wire.ts` requires: the segments laid end to end span the text exactly,
 * and a provider segment's bytes must BE the text at its computed offset.
 *
 * One padder for both bound tests, one at build and one at apply, because two independently
 * written ones would be two chances to sit on the wrong side of the same bound.
 */
export function unitOfLength(characters: number): ObjectEditUnit {
  const text = "x".repeat(characters);
  if (text.length !== characters) {
    throw new Error(`unitOfLength built ${text.length} characters and was asked for ${characters}`);
  }
  return { medium: "statement", steps: [{ text, language: "pgsql", segments: [{ from: "provider", text }] }] };
}

/**
 * The package's plan for the reader's `text` whose one step wraps it to EXACTLY `characters`: a provider prefix of
 * `characters - text.length` characters, then the reader's text, as a package's plan renders it.
 */
export function planAnswerOfLength(text: string, characters: number): BuiltPackagePlan {
  const prefix = "x".repeat(characters - text.length);
  const step: ObjectEditStep = {
    text: prefix + text,
    language: "pgsql",
    segments: [
      { from: "provider", text: prefix },
      { from: "user", start: 0, end: text.length },
    ],
  };
  if (step.text.length !== characters) {
    throw new Error(`planAnswerOfLength built ${step.text.length} characters and was asked for ${characters}`);
  }
  return { ...planAnswerFor(text), unit: { medium: "statement", steps: [step] } };
}

export const mockGetSession = mock(async () => ({ role: "user", username: "reader" }) as unknown);

/** The session the route's guard answers now, which a plan the harness mints is sealed under. */
export async function postingSession(): Promise<PlanSealSession> {
  return (await mockGetSession()) as PlanSealSession;
}
export const mockResolveConnection = mock(async (): Promise<DatabaseConnection> => CONNECTION);

mock.module("@/lib/auth", () => ({
  getSession: mockGetSession,
  readSession: mock(async () => {
    const s = await mockGetSession();
    return s ? { kind: "authenticated", session: s } : { kind: "anonymous" };
  }),
  signJWT: mock(async () => "mock-token"),
  verifyJWT: mock(async () => null),
  login: mock(async () => {}),
  logout: mock(async () => {}),
}));

mock.module("@/lib/seed/resolve-connection", () => {
  class SeedConnectionError extends Error {
    constructor(
      message: string,
      public statusCode: number,
    ) {
      super(message);
      this.name = "SeedConnectionError";
    }
  }
  return {
    // The edit routes resolve through the served resolve: the same connection, with its engine's record.
    resolveServedConnection: async (body: Record<string, unknown>, session: unknown) => {
      const connection = await (mockResolveConnection as (...args: unknown[]) => Promise<DatabaseConnection>)(
        body,
        session,
      );
      return { connection, engine: servedEngineRecord(connection.type) };
    },
    SeedConnectionError,
  };
});

const editPlanRoute = await import("@/app/api/db/objects/edit-plan/route");
const editApplyRoute = await import("@/app/api/db/objects/edit-apply/route");

/** The BUILD handler. Aliased to `POST` at each suite's own import, never exported as a bare `POST`. */
export const POST_PLAN = editPlanRoute.POST;
/** The APPLY handler, same rule. */
export const POST_APPLY = editApplyRoute.POST;
/**
 * A POST carrying `body` as JSON.
 *
 * A plain `Request` cast to `NextRequest`, which is what `tests/api/db-objects.test.ts` already
 * does at each of its own call sites: `handleObjectRequest` reads `req.body` as a stream and hands
 * the request to `guardRoute`, which reads headers, and both are `Request`'s own surface. The cast
 * lives here rather than at twenty-six call sites.
 */
export function request(body: Record<string, unknown>): NextRequest {
  return new Request("http://localhost:3100/api/db/objects/edit", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }) as NextRequest;
}

/**
 * A plan that verifies, plus its token.
 *
 * `overrides` merges into the plan BEFORE the token is minted, so a caller asking for
 * `{ consequences: [CONSEQUENCE] }` gets a token that MATCHES the plan it is handed, rather than
 * one the route refuses for a digest mismatch the test did not mean to drive.
 *
 * `database` is NOT a plan field and is handled apart: it recomputes the fingerprint from
 * `{ ...CONNECTION, database }`, which is the only way to build the population the apply route's
 * different-server arm exists for. A plan built against `db1` reaching a request that resolved
 * `db2` differs ONLY in database, so `connection.id` is IDENTICAL on both sides and an id check
 * would pass. That is the case an id check cannot see: MEASURED, `resolveServedConnection` returns an
 * inline connection object verbatim, id included.
 *
 * `clock` is threaded to `mintPlanToken`, so the expiry arm is asserted rather than waited out. The token is minted
 * under the session the route's guard answers now (`mockGetSession`), since the seal names the Studio session that
 * built the plan and the apply verifies it against its own, and seals the digest of `PREIMAGE`, the text the plan
 * read, which the apply compares with what the part holds now (`edit.current`).
 */
export async function mintValidPlan(
  overrides: Partial<ObjectEditPlan> & { readonly database?: string } = {},
  clock?: () => number,
): Promise<{ plan: ObjectEditPlan; planToken: string }> {
  const { database, ...planFields } = overrides;
  const fingerprint = database === undefined ? FINGERPRINT : await routeFingerprint({ ...CONNECTION, database });
  const plan: ObjectEditPlan = { ...PLAN, connectionFingerprint: fingerprint, ...planFields };
  return {
    plan,
    planToken: await mintPlanToken(plan, { session: await postingSession(), preimage: PREIMAGE_DIGEST }, clock),
  };
}

/**
 * The same, with `sentinel` placed in the unit's text and in the revision token, and DELIBERATELY
 * NOT in the plan id.
 *
 * Two fields rather than one, because the leak assertion this exists for is over the audit record
 * and the stdout line, and a sentinel sitting only in the statement would certify nothing about the
 * other plan strings an audit field could pick up.
 *
 * NOT THE PLAN ID, and the brief asked for the plan id. `plan.planId` IS the audit's
 * `correlationId`, which both events carry BY DESIGN, so a sentinel planted there makes
 * `expect(JSON.stringify(event)).not.toContain(SENTINEL)` go RED against a route that leaks
 * nothing. MEASURED at commit `4a7dda43` with the plan id carrying it: two `object_edit` events,
 * `JSON.stringify(event).includes(SENTINEL)` TRUE for both, from
 * `"correlationId":"plan-libredb-audit-sentinel-9f3a2c"`. The brief was wrong on this one value and
 * the correction is pinned by a test rather than left as a comment: see
 * "THE HARNESS'S SENTINEL PLAN PLANTS NOTHING IN A FIELD THE AUDIT LEGITIMATELY CARRIES" in
 * `tests/api/db/objects/edit-apply.test.ts`.
 */
export async function mintValidPlanContaining(sentinel: string): Promise<{ plan: ObjectEditPlan; planToken: string }> {
  const text = `${STEP_PROVIDER_TEXT}${sentinel}`;
  return mintValidPlan({
    planId: "plan-task-11-leak-probe",
    unit: { medium: "statement", steps: [{ text, language: "pgsql", segments: [{ from: "provider", text }] }] },
    revision: { check: "guarded", token: sentinel, basis: "pg_proc.xmin", scope: "server" },
  });
}

/**
 * One member per arm of `ObjectEditOutcome`, INCLUDING BOTH `conflict` arms, as the package's apply answers it: with no
 * duration, which Studio measures.
 *
 * DERIVED FROM A TOTAL RECORD rather than hand-listed, on `OBJECT_EDIT_AUDIT`'s own precedent in
 * `src/lib/db/object-edit.ts`: the keys are `ObjectEditAuditKey`, which is computed FROM the union
 * and carries `conflict`'s second discriminant, so an eighth arm or a third `conflict` discriminant
 * fails to COMPILE here instead of quietly never being driven. A hand-listed array has no tie to
 * the union it claims to enumerate, and fix round 1 finding 6 measured what that costs: emptying it
 * to `[]` left `bun test tests/api/db/objects` at 27 pass / 0 fail, so "every outcome answers 200
 * with the typed union" certified nothing when its loop ran zero times.
 *
 * The `Record` is the invariant and the array is the consumer's shape, so both are exported: the
 * loop wants something iterable and the compile-time totality wants the keys.
 */
export const OUTCOME_BY_AUDIT_KEY: Readonly<Record<ObjectEditAuditKey, EditApplyAnswer>> = Object.freeze({
  applied: { outcome: "applied", revision: REVISION },
  "applied-with-collateral": { outcome: "applied-with-collateral", lost: [CONSEQUENCE], revision: REVISION },
  "applied-elsewhere": { outcome: "applied-elsewhere", undone: true, wrote: "app.order_total(bigint)" },
  "conflict:object-changed": {
    outcome: "conflict",
    conflict: "object-changed",
    current: { text: "SELECT 2", language: "pgsql" },
  },
  "conflict:engine-refused-concurrent": {
    outcome: "conflict",
    conflict: "engine-refused-concurrent",
    sentence: "tuple concurrently updated",
  },
  refused: { outcome: "refused", refusal: REFUSAL },
  interrupted: { outcome: "interrupted", committed: "unknown", sentence: "Connection terminated unexpectedly" },
});

/**
 * The same members as an array, and it ASSERTS ITS OWN NON-EMPTINESS at module load.
 *
 * The assertion is not decoration: a loop over an empty array passes every assertion inside it, and
 * the type alone cannot say the spread produced anything, so the one number that makes the loop
 * non-vacuous is checked where it is produced rather than in each consumer.
 */
export const EVERY_OUTCOME: readonly EditApplyAnswer[] = Object.freeze(Object.values(OUTCOME_BY_AUDIT_KEY));

if (EVERY_OUTCOME.length !== Object.keys(OUTCOME_BY_AUDIT_KEY).length || EVERY_OUTCOME.length === 0) {
  throw new Error(
    `EVERY_OUTCOME carries ${EVERY_OUTCOME.length} members and the record has ${Object.keys(OUTCOME_BY_AUDIT_KEY).length}`,
  );
}

/** One valid apply, and the two `object_edit` events it left in the ring, in order. */
export async function applyAndRead(): Promise<readonly AuditEvent[]> {
  await POST_APPLY(request(await mintValidPlan()));
  return getServerAuditBuffer()
    .getAll()
    .filter((event) => event.type === "object_edit");
}

/**
 * The per-test reset, and it is EXPORTED and registered by each suite rather than registered here.
 *
 * The brief named twenty-one exports and this is a twenty-second, added because the shape it
 * replaces DOES NOT WORK and the failure is measured rather than argued. A `beforeEach` called at
 * this module's own import time binds to the file that was executing when the import ran, which is
 * the FIRST importer only. MEASURED at this commit: with the reset registered here,
 * `bun test tests/api/db/objects` ran 27 tests across the two suites and answered 21 pass, 6 fail,
 * every failure in `edit-apply.test.ts`, which is the second file bun loaded, and both files pass
 * when run one at a time. The three call-count assertions and the two audit-ring counts in that
 * suite were reading state the plan suite had left.
 *
 * The alternative was three copies of this body in three suites, which is the duplication D69 was
 * filed for and the exact thing this helper exists to prevent. It also closes the factory's cached
 * sessions, so each case opens the package afresh and `opens` reads that case's opens alone.
 */
export async function resetHarness(): Promise<void> {
  edit.plan.mockClear();
  edit.current.mockClear();
  edit.apply.mockClear();
  opens.mockClear();
  mockGetSession.mockClear();
  mockResolveConnection.mockClear();
  getServerAuditBuffer().clear();
  clearRateLimitState();
  // Each case opens the package's editor session afresh, so `opens` says whether this case's request opened it.
  await clearProviderCache();
}
