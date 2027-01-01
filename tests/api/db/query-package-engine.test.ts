/**
 * `POST /api/db/query` on an engine an admitted provider package serves, through the real `resolveServedConnection`,
 * the provider factory's real editor cache, the real confirmation gate, the real run (`runEditorQuery` in
 * src/lib/api/editor-query.ts) and the real host core: the route opens, gates and runs a package engine through one
 * open, one gate and one run; every statement of an engine whose grammar no register row reviews is asked
 * about, and the statement of one whose grammar its row reviewed is read under that grammar with the claims that loosen
 * the gate its row grants; the session opens once per key through the package; the run answers the
 * package's rows keyed by column name; a request field the package does not honour, and one the engine's record does
 * not offer, is refused before any call, as is every statement of an engine whose execute serves only the read-only
 * statement session; a caller that leaves sends the package's cancel; a package's own
 * words reach the client only where its register row grants them, and then through core's scrub; and each run records one editor event naming its engine by its id, whose record decides
 * what the event keeps of its text. A key tab's `database` on an engine whose walk names a numbered database reaches
 * the package's open as the operator's `seed:` entry with that member alone changed, after the seed resolve and before
 * the gate, read from a seed file the describe writes and points `SEED_CONFIG_PATH` at.
 *
 * The packages are written into a scratch providers directory and admitted by Studio's boot admission
 * (tests/helpers/package-session-fixture.ts); each function calls the hook a case sets. Only `@/lib/auth` is mocked;
 * the editor's open, the gate and the run are wrapped to record what each was handed, each calling the real function,
 * and the query events sink's recording is replaced to capture what the route hands it.
 * Nothing awaits a timer: the cancel case waits on a promise the package's execute resolves when it starts, and on one
 * its cancel resolves.
 */
// oxlint-disable no-await-in-loop -- each post runs after the one before, on one rate limiter cleared per post.
import { afterAll, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { type CallRefusal, type Column, callRefusalSentence, type OpenContext } from "@libredb/provider-sdk/calls";
import { PACKAGE_DEFECT_PREFIX } from "@/lib/api/package-errors";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import { type EngineRecord, forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import { rowTextByteLimit } from "@/lib/db/statement-language-row";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { languageDataSha256 } from "@libredb/provider-sdk/digests";
import { providerError } from "@libredb/provider-sdk/errors";
import { logger } from "@/lib/logger";
import { resetCache } from "@/lib/seed";
import { rowsWithNonFiniteWords } from "@/lib/api/non-finite-rows";
import { HOST_DEFECT_PREFIX } from "@/lib/provider-host/access";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { installHostCore } from "@/lib/provider-host/instance";
import { packageConnectBudget } from "@/lib/provider-host/open-context";
import { buildQueryEvent } from "@/lib/query-events/build";
import type { QueryEventInput } from "@/lib/query-events/types";
import { parseResponseJSON } from "../../helpers/mock-next";
import {
  admitSessionPackages,
  declaredGrammarSha256,
  type SessionPackage,
  setHooks,
} from "../../helpers/package-session-fixture";
import {
  ACME_LANGUAGE_DATA,
  PLANTED_PLAN_FUNCTIONS,
  plantedPlanFormat,
  withBlockComments,
  withHostPaging,
  withPlan,
  withPlanByRequest,
  withStatementLanguageData,
} from "../../helpers/package-catalog";
import { drawPlanRows } from "@/lib/plan/row-drawing";
import { PLAN_BY_REQUEST_REFUSAL } from "@/lib/api/run-confirmation";
import { removeScratch, scratchDirectory } from "../../helpers/provider-artifacts";
import { bundledProviderError } from "../../helpers/bundled-provider-error";
import { legacyRow, PACKAGE_BODY_ROWS_TEXT, TAGGED_COLUMNS, taggedRow } from "../../helpers/package-cells";
import {
  VECTOR_RESULT_COLUMN_TYPES,
  VECTOR_RESULT_COLUMNS,
  VECTOR_RESULT_VECTOR_COLUMNS,
  vectorResultRow,
} from "../../helpers/package-vector-result";
import { withStudioVersion } from "../../helpers/studio-version";
import { publishedServerCatalog } from "../../helpers/planted-client-catalog";

/** The role of the session every request is made under: admin, but where a case asks as another role. */
const principal = { role: "admin" };
const realAuth = await import("@/lib/auth");
mock.module("@/lib/auth", () => ({
  ...realAuth,
  getSession: mock(async () => ({ role: principal.role, username: principal.role, iat: 1_700_000_000 })),
  readSession: mock(async () => ({
    kind: "authenticated",
    session: { role: principal.role, username: principal.role, iat: 1_700_000_000 },
  })),
}));

/*
 * What the route opens, gates and runs, recorded by name around the real functions: the editor's one open of any record,
 * the one gate, and the one run: `session` for a run on the session the editor's open answered, `other` for a run on
 * any other session.
 */
const opens: string[] = [];
const packageSessions = new Set<unknown>();
const gates: string[] = [];
const runs: string[] = [];
// Each real function is held before its module is mocked: a mocked module's namespace object answers the mock, so a
// delegate read through it would call itself.
const realFactory = { ...(await import("@/lib/db/factory")) };
const openEditorSession = realFactory.getOrCreateEditorSession;
mock.module("@/lib/db/factory", () => ({
  ...realFactory,
  getOrCreateEditorSession: (...args: Parameters<typeof openEditorSession>) => {
    opens.push(args[1].id);
    return openEditorSession(...args).then((entry) => {
      packageSessions.add(entry.opened.session);
      return entry;
    });
  },
}));
const realGate = { ...(await import("@/lib/api/run-confirmation")) };
const gateRun = realGate.gateRun;
mock.module("@/lib/api/run-confirmation", () => ({
  ...realGate,
  gateRun: (request: Parameters<typeof gateRun>[0]) => {
    gates.push(request.engine.id);
    return gateRun(request);
  },
}));
const realRun = { ...(await import("@/lib/api/editor-query")) };
const runEditorQuery = realRun.runEditorQuery;
mock.module("@/lib/api/editor-query", () => ({
  ...realRun,
  runEditorQuery: (...args: Parameters<typeof runEditorQuery>) => {
    runs.push(packageSessions.has(args[0].session) ? "session" : "other");
    return runEditorQuery(...args);
  },
}));

/*
 * The query events the route records, captured in place of the sink's recording. Governance is off in this file, where
 * the real recorder returns at once, so not handing the input on changes nothing a case reads.
 */
const recordedEvents: QueryEventInput[] = [];
const realSink = { ...(await import("@/lib/query-events/sink")) };
mock.module("@/lib/query-events/sink", () => ({
  ...realSink,
  recordQueryEvent: (input: QueryEventInput) => {
    recordedEvents.push(input);
  },
}));

const { POST } = await import("@/app/api/db/query/route");
const { clearProviderCache } = await import("@/lib/db/factory");

const MAIN = "acmeqmain";
const BARE = "acmeqbare";
const LOOSE = "acmeqloose";
const WORDS = "acmeqwords";
const REVIEWED = "acmeqreviewed";
const NOSQL = "acmeqnosql";
const DECIDES = "acmeqdecides";
const CHANGED = "acmeqchanged";
const SCOPED = "acmeqscoped";
const READ_ONLY_ONLY = "acmeqreadonly";
const READ_ONLY_BOTH = "acmeqreadboth";
const HOST_PAGED = "acmeqhostpaged";
const PLAN = "acmeqplan";
const PLAN_PAGED = "acmeqplanpaged";
const PLAN_GRANTED = "acmeqplangranted";
const PLAN_NESTING = "acmeqplannesting";
const PLAN_UNREVIEWED = "acmeqplanunreviewed";
const PLAN_NOT_SQL = "acmeqplannotsql";
const PLAN_REQUEST = "acmeqplanrequest";
const PLAN_REQUEST_LANGUAGE = "acmeqplanlanguage";
const PLAN_UNRUN = "acmeqplanunrun";
const PLAN_UNHONOURED = "acmeqplanunhonoured";
const PLAN_READ_ONLY = "acmeqplanreadonly";
const PLAN_MEASURED = "acmeqplanmeasured";
const NUMBERED = "acmeqnumbered";
const providers = scratchDirectory("studio-query-package-");
let engines: Map<string, EngineRecord>;

/** A package whose register row reviews the grammar it declares and grants no claim that loosens the gate. */
const REVIEWED_PACKAGE: SessionPackage = { name: "acme-q-reviewed", engine: REVIEWED };
/**
 * A package whose engine states no SQL text and its own statement language data, and whose execute honours readOnly and
 * serves only the read-only statement session: the shape of an engine read through agent mode and MCP only.
 */
const READ_ONLY_ONLY_PACKAGE: SessionPackage = {
  name: "acme-q-readonly",
  engine: READ_ONLY_ONLY,
  honours: ["readOnly"],
  sessions: ["readOnly"],
  edit: (engine) => {
    withStatementLanguageData(engine);
    const members = engine as Record<string, unknown>;
    delete members.sqlText;
    delete members.sqlWriting;
    delete members.migrationDdl;
  },
};
/** A package like REVIEWED_PACKAGE whose engine states that Studio writes its pages. */
const HOST_PAGED_PACKAGE: SessionPackage = { name: "acme-q-hostpaged", engine: HOST_PAGED, edit: withHostPaging() };
/** A package like REVIEWED_PACKAGE whose execute honours readOnly and states no statement sessions, so serves both. */
const READ_ONLY_BOTH_PACKAGE: SessionPackage = {
  name: "acme-q-readboth",
  engine: READ_ONLY_BOTH,
  honours: ["readOnly"],
};
const EXEMPT_FORM = ["ALTER", "SESSION", "SET"];
/**
 * A package declaring two claims that would loosen the gate, both granted by its register row for its grammar, and the
 * statement language data the row reviews, without which no package row grants text-not-SQL.
 */
const LOOSE_PACKAGE: SessionPackage = {
  name: "acme-q-loose",
  engine: LOOSE,
  edit: (engine) => {
    withStatementLanguageData(engine);
    const sqlText = engine.sqlText as { readsSqlText: boolean; grammar: { confirmExemptForms: string[][] } };
    sqlText.readsSqlText = false;
    sqlText.grammar.confirmExemptForms = [EXEMPT_FORM];
  },
};

/**
 * A package whose engine states no SQL text, SQL writing or migration DDL, and the statement language data its row
 * reviews, without which no package row grants text-not-SQL or decides-alone.
 */
const NOSQL_PACKAGE: SessionPackage = {
  name: "acme-q-nosql",
  engine: NOSQL,
  edit: (engine) => {
    withStatementLanguageData(engine);
    const members = engine as Record<string, unknown>;
    delete members.sqlText;
    delete members.sqlWriting;
    delete members.migrationDdl;
  },
};

/**
 * A package whose engine declares a plan in a format of its own, its statement built and its plan drawn by the
 * functions its table serves (`PLANTED_PLAN_FUNCTIONS`, through the hooks `hooksFor` sets), its grammar reviewed by its
 * row.
 */
const PLAN_PACKAGE: SessionPackage = { name: "acme-q-plan", engine: PLAN, honours: ["params"], edit: withPlan() };
/** The same, on an engine whose record states that Studio writes its pages. */
const PLAN_PAGED_PACKAGE: SessionPackage = {
  name: "acme-q-planpaged",
  engine: PLAN_PAGED,
  edit: (engine) => {
    withHostPaging()(engine);
    withPlan()(engine);
  },
};
/** A plan, and a declared text-not-SQL its row does not grant: the row reviews its grammar alone, so Studio reads SQL. */
const PLAN_GRANTED_PACKAGE: SessionPackage = {
  name: "acme-q-plangranted",
  engine: PLAN_GRANTED,
  edit: (engine) => {
    withPlan()(engine);
    (engine.sqlText as { readsSqlText: boolean }).readsSqlText = false;
  },
};
/** A plan under a grammar whose block comments nest, reviewed by its row. */
const PLAN_NESTING_PACKAGE: SessionPackage = {
  name: "acme-q-plannesting",
  engine: PLAN_NESTING,
  edit: (engine) => {
    withPlan()(engine);
    withBlockComments("nesting")(engine);
  },
};
/** A plan under a grammar no register row reviews. */
const PLAN_UNREVIEWED_PACKAGE: SessionPackage = { name: "acme-q-planunrev", engine: PLAN_UNREVIEWED, edit: withPlan() };
/** A plan, and the text-not-SQL its row grants under the statement language data it reviews. */
const PLAN_NOT_SQL_PACKAGE: SessionPackage = {
  name: "acme-q-plannotsql",
  engine: PLAN_NOT_SQL,
  edit: (engine) => {
    withPlan()(engine);
    withStatementLanguageData(engine);
    (engine.sqlText as { readsSqlText: boolean }).readsSqlText = false;
  },
};
/** A plan asked by request, its execute honouring plan, its grammar reviewed by its row. */
const PLAN_REQUEST_PACKAGE: SessionPackage = {
  name: "acme-q-planrequest",
  engine: PLAN_REQUEST,
  honours: ["plan"],
  edit: withPlanByRequest(),
};
/**
 * A plan asked by request of an engine that states no SQL text, its statement language data reviewed by its row, which
 * leaves the claim that Studio reads its text as SQL at the row's own true.
 */
const PLAN_REQUEST_LANGUAGE_PACKAGE: SessionPackage = {
  name: "acme-q-planlanguage",
  engine: PLAN_REQUEST_LANGUAGE,
  honours: ["plan"],
  edit: (engine) => {
    NOSQL_PACKAGE.edit?.(engine);
    withPlanByRequest()(engine);
  },
};
/** A plan asked by request of an engine stating that it neither bills nor runs what it plans. */
const PLAN_UNRUN_PACKAGE: SessionPackage = {
  name: "acme-q-planunrun",
  engine: PLAN_UNRUN,
  honours: ["plan"],
  edit: (engine) => {
    withPlanByRequest()(engine);
    (engine.editor as Record<string, unknown>).plan = { background: true };
  },
};
/** A plan asked by request, on an engine whose execute does not honour plan. */
const PLAN_UNHONOURED_PACKAGE: SessionPackage = {
  name: "acme-q-planunhonoured",
  engine: PLAN_UNHONOURED,
  edit: withPlanByRequest(),
};
/** The second explain format of PLAN_MEASURED's own, which a session of it may state it measured at open. */
const ALTERNATIVE_PLAN_FORMAT = plantedPlanFormat();
/** A plan, and a second format a session of the engine may state it measured at open, its grammar reviewed by its row. */
const PLAN_MEASURED_PACKAGE: SessionPackage = {
  name: "acme-q-planmeasured",
  engine: PLAN_MEASURED,
  edit: (engine) => {
    withPlan()(engine);
    (engine.editor as Record<string, unknown>).explainFormatAlternatives = [ALTERNATIVE_PLAN_FORMAT];
  },
};
/** A plan, on an engine whose execute serves only the read-only statement session. */
const PLAN_READ_ONLY_PACKAGE: SessionPackage = {
  name: "acme-q-planreadonly",
  engine: PLAN_READ_ONLY,
  honours: ["readOnly"],
  sessions: ["readOnly"],
  edit: withPlan(),
};

/**
 * A package offering the key scan, its model one container level, its walk naming a numbered database; its register
 * row grants that its connection opens no local file and nothing else, so its record offers a key tab's `database` and
 * its gate asks about every statement.
 */
const NUMBERED_PACKAGE: SessionPackage = {
  name: "acme-q-numbered",
  engine: NUMBERED,
  offered: ["objects.keyScan"],
  edit: (engine) => {
    (engine as Record<string, unknown>).objects = {
      containerLevels: [{ id: "catalog", label: "Store", labelPlural: "Stores" }],
      containerPathShapes: "exact",
      containerNameSpelling: null,
      objectKinds: [],
      containersNameKinds: false,
      tablesAreDerivedGroupings: false,
      agentWalkScope: null,
      schemaDiffScope: null,
      keyScan: {
        defaultCount: 20,
        maxCount: 50,
        separator: ":",
        cursor: "decimal",
        pattern: "glob",
        totalScope: "database",
        database: "numbered",
        count: "hint",
      },
    };
  },
};

/**
 * A package declaring the statement language data its register row reviews, with its grammar, and whose row grants the
 * data's claim that its reader's answer is the gate's whole answer.
 */
const DECIDES_PACKAGE: SessionPackage = { name: "acme-q-decides", engine: DECIDES, edit: withStatementLanguageData };
/** The same declaration, whose register row reviewed data one byte different from the data it declares. */
const CHANGED_PACKAGE: SessionPackage = { name: "acme-q-changed", engine: CHANGED, edit: withStatementLanguageData };
/** `ACME_LANGUAGE_DATA` with one byte changed: its bound is 4097 rather than 4096. */
const CHANGED_LANGUAGE_DATA = {
  ...ACME_LANGUAGE_DATA,
  confirmation: { ...ACME_LANGUAGE_DATA.confirmation, maxTextBytes: 4097 },
};

beforeAll(async () => {
  installHostCore(createHostCore(), "test");
  engines = await admitSessionPackages(
    providers,
    [
      // No register row reviews the grammar of MAIN, BARE or WORDS.
      { name: "acme-q-main", engine: MAIN, offered: ["console.cancel"] },
      { name: "acme-q-bare", engine: BARE },
      { name: "acme-q-scoped", engine: SCOPED, offered: ["console.endScope"] },
      LOOSE_PACKAGE,
      { name: "acme-q-words", engine: WORDS },
      REVIEWED_PACKAGE,
      NOSQL_PACKAGE,
      DECIDES_PACKAGE,
      CHANGED_PACKAGE,
      READ_ONLY_ONLY_PACKAGE,
      READ_ONLY_BOTH_PACKAGE,
      HOST_PAGED_PACKAGE,
      PLAN_PACKAGE,
      PLAN_PAGED_PACKAGE,
      PLAN_GRANTED_PACKAGE,
      PLAN_NESTING_PACKAGE,
      PLAN_UNREVIEWED_PACKAGE,
      PLAN_NOT_SQL_PACKAGE,
      PLAN_REQUEST_PACKAGE,
      PLAN_REQUEST_LANGUAGE_PACKAGE,
      PLAN_UNRUN_PACKAGE,
      PLAN_UNHONOURED_PACKAGE,
      PLAN_READ_ONLY_PACKAGE,
      PLAN_MEASURED_PACKAGE,
      NUMBERED_PACKAGE,
    ],
    {
      [NUMBERED]: { opensLocalFile: false },
      [PLAN]: { grammarSha256: declaredGrammarSha256(PLAN_PACKAGE) },
      [PLAN_PAGED]: { grammarSha256: declaredGrammarSha256(PLAN_PAGED_PACKAGE) },
      [PLAN_GRANTED]: { grammarSha256: declaredGrammarSha256(PLAN_GRANTED_PACKAGE) },
      [PLAN_NESTING]: { grammarSha256: declaredGrammarSha256(PLAN_NESTING_PACKAGE) },
      [PLAN_NOT_SQL]: {
        grammarSha256: declaredGrammarSha256(PLAN_NOT_SQL_PACKAGE),
        languageSha256: languageDataSha256(ACME_LANGUAGE_DATA),
        readsSqlText: false,
      },
      [PLAN_REQUEST]: { grammarSha256: declaredGrammarSha256(PLAN_REQUEST_PACKAGE) },
      [PLAN_REQUEST_LANGUAGE]: { languageSha256: languageDataSha256(ACME_LANGUAGE_DATA) },
      [PLAN_UNRUN]: { grammarSha256: declaredGrammarSha256(PLAN_UNRUN_PACKAGE) },
      [PLAN_UNHONOURED]: { grammarSha256: declaredGrammarSha256(PLAN_UNHONOURED_PACKAGE) },
      [PLAN_READ_ONLY]: { grammarSha256: declaredGrammarSha256(PLAN_READ_ONLY_PACKAGE) },
      [PLAN_MEASURED]: { grammarSha256: declaredGrammarSha256(PLAN_MEASURED_PACKAGE) },
      [HOST_PAGED]: { grammarSha256: declaredGrammarSha256(HOST_PAGED_PACKAGE) },
      [WORDS]: { ownWords: "scrubbed" },
      [REVIEWED]: { grammarSha256: declaredGrammarSha256(REVIEWED_PACKAGE) },
      [READ_ONLY_BOTH]: { grammarSha256: declaredGrammarSha256(READ_ONLY_BOTH_PACKAGE) },
      [LOOSE]: {
        grammarSha256: declaredGrammarSha256(LOOSE_PACKAGE),
        languageSha256: languageDataSha256(ACME_LANGUAGE_DATA),
        readsSqlText: false,
        confirmExemptForms: [EXEMPT_FORM],
      },
      // A row granting SQL text claims for a grammar NOSQL does not have: it states none for a row to review.
      [NOSQL]: {
        grammarSha256: declaredGrammarSha256(REVIEWED_PACKAGE),
        languageSha256: languageDataSha256(ACME_LANGUAGE_DATA),
        redaction: { kind: "sql", nameQuote: '"' },
        readsSqlText: false,
        confirmExemptForms: [EXEMPT_FORM],
        decidesAlone: true,
      },
      [DECIDES]: {
        grammarSha256: declaredGrammarSha256(DECIDES_PACKAGE),
        languageSha256: languageDataSha256(ACME_LANGUAGE_DATA),
        decidesAlone: true,
      },
      [CHANGED]: {
        grammarSha256: declaredGrammarSha256(CHANGED_PACKAGE),
        languageSha256: languageDataSha256(CHANGED_LANGUAGE_DATA),
        decidesAlone: true,
      },
    },
  );
});
afterAll(async () => {
  await clearProviderCache();
  removeScratch(providers);
});

/** What one package's hooks saw, by call name, with each call's arguments. */
interface Seen {
  readonly calls: { name: string; args: unknown[] }[];
}

const COLUMNS = [{ name: "key" }, { name: "value", type: "text" }];

/** A result source answering `rows` under `columns`, in batches no larger than the pump asks for. */
function source(rows: unknown[][], columns: readonly Column[] = COLUMNS) {
  let at = 0;
  return {
    columns,
    next: (limit: { maxRows: number }) => {
      const batch = rows.slice(at, at + limit.maxRows);
      at += batch.length;
      return Promise.resolve({ rows: batch, done: at >= rows.length });
    },
    close: () => Promise.resolve(),
  };
}

/**
 * Hooks for `engine`'s package that open, answer `rows` to every execute and close; `execute` replaces the answer. The
 * plan functions of a package that names them (`withPlan`) are the planted ones, unrecorded, or those `plan` names.
 */
function hooksFor(
  engine: string,
  options: {
    execute?: (...args: unknown[]) => Promise<unknown>;
    cancel?: (...args: unknown[]) => unknown;
    endScope?: (...args: unknown[]) => unknown;
    plan?: Partial<Record<keyof typeof PLANTED_PLAN_FUNCTIONS, (...args: unknown[]) => unknown>>;
  } = {},
): Seen {
  const seen: Seen = { calls: [] };
  const push =
    (name: string, answer: (...args: unknown[]) => unknown) =>
    (...args: unknown[]) => {
      seen.calls.push({ name, args });
      return answer(...args);
    };
  setHooks(engine, {
    ...(PLANTED_PLAN_FUNCTIONS as unknown as Record<string, (...args: unknown[]) => unknown>),
    ...options.plan,
    open: push("open", () => Promise.resolve({ handle: { session: randomUUID() } })),
    close: push("close", () => Promise.resolve()),
    health: push("health", () => Promise.resolve({})),
    execute: push(
      "execute",
      options.execute ??
        (() =>
          Promise.resolve({
            results: [
              source([
                ["alpha", 1],
                ["beta", "two"],
              ]),
            ],
            warnings: [],
            executionTimeMs: 3,
            pageApplied: false,
          })),
    ),
    cancel: push("cancel", options.cancel ?? (() => Promise.resolve({ cancelled: true }))),
    endScope: push("endScope", options.endScope ?? (() => Promise.resolve({ openTransaction: "none" }))),
  });
  return seen;
}

/** The names of the calls `seen` recorded. */
const names = (seen: Seen) => seen.calls.map(({ name }) => name);

/**
 * The words of a malformed execute answer's defect, each refusal at its pointer: its log line's on both grants, and its
 * answer's where a register row grants the package's words.
 */
function packageDefectSentence(...refusals: (string | [string, string])[]): string {
  const read = refusals.map((refusal): CallRefusal =>
    typeof refusal === "string"
      ? { rule: "execute-answer-unreadable", pointer: refusal }
      : { rule: "execute-answer-unreadable", pointer: refusal[0], name: refusal[1] },
  );
  return `${PACKAGE_DEFECT_PREFIX} ${read.map(callRefusalSentence).join(" ")}`;
}

/** The message a code-only engine's client gets for a package's defect: the rules it broke, and no pointer. */
function codeOnlyDefectSentence(...rules: string[]): string {
  return `${PACKAGE_DEFECT_PREFIX} it broke the ${rules.length === 1 ? "rule" : "rules"} ${rules.join(", ")}; the server's log names where.`;
}

/**
 * The message `engine`'s client gets for an execute answer refused at `refusals`: the pointers where its register row
 * grants its own words, and the rule alone where it does not.
 */
function answeredDefect(engine: string, ...refusals: (string | [string, string])[]): string {
  return engine === WORDS ? packageDefectSentence(...refusals) : codeOnlyDefectSentence("execute-answer-unreadable");
}

/** A connection of `engine` with its own id and a generated secret. */
function connectionOf(engine: string, fields: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: `conn-${randomUUID()}`,
    name: "Keys",
    type: engine,
    host: "kv.local",
    password: randomUUID(),
    ...fields,
  };
}

/** The route's status and body for `body`, under `signal` when given. */
async function post(
  body: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<{ status: number; body: Record<string, unknown> }> {
  clearRateLimitState();
  const response = await POST(
    new Request("http://localhost:3000/api/db/query", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      ...(signal === undefined ? {} : { signal }),
    }) as never,
  );
  return { status: response.status, body: await parseResponseJSON<Record<string, unknown>>(response) };
}

beforeEach(() => {
  delete process.env.LIBREDB_RUN_CONFIRMATION;
});

describe("POST /api/db/query on an engine a provider package serves", () => {
  test("a query on an admitted engine answers the package's rows through the host core", async () => {
    const seen = hooksFor(REVIEWED);
    const { status, body } = await post({ connection: connectionOf(REVIEWED), sql: "SELECT 1", options: { limit: 5 } });
    expect(status).toBe(200);
    expect(body).toEqual({
      rows: [
        { key: "alpha", value: 1 },
        { key: "beta", value: "two" },
      ],
      fields: ["key", "value"],
      columnTypes: { value: "text" },
      rowCount: 2,
      executionTime: 3,
      pagination: { limit: 5, offset: 0, hasMore: false, totalReturned: 2, wasLimited: false },
    });
    expect(names(seen)).toEqual(["open", "execute"]);
    expect(seen.calls[1]?.args[1]).toEqual({ statement: "SELECT 1", page: { limit: 6, offset: 0 } });
  });

  test("a package engine's binary, non-finite, 64-bit and instant cells reach the grid, the exports and the agent in the form each reads", async () => {
    hooksFor(REVIEWED, {
      execute: () =>
        Promise.resolve({
          results: [source([taggedRow()], TAGGED_COLUMNS)],
          warnings: [],
          executionTimeMs: 3,
          pageApplied: false,
        }),
    });
    try {
      const { status, body } = await post({ connection: connectionOf(REVIEWED), sql: "SELECT 1" });
      expect(status).toBe(200);
      // The text a legacy provider's rows of the same data are answered as, and that text spelled out, the one the
      // VS Code results view's case reads.
      expect(JSON.stringify(body.rows)).toBe(JSON.stringify(rowsWithNonFiniteWords([legacyRow()])));
      expect(JSON.stringify(body.rows)).toBe(PACKAGE_BODY_ROWS_TEXT);
      expect(body.fields).toEqual(TAGGED_COLUMNS.map((column) => column.name));
      expect(body.rowCount).toBe(1);
    } finally {
      hooksFor(REVIEWED);
    }
  });

  test("a query whose package answers vector columns serves them as vectorColumns, and one that answers none has no such key", async () => {
    const vectorAnswer = () =>
      Promise.resolve({
        results: [source([vectorResultRow()], VECTOR_RESULT_COLUMNS)],
        warnings: [],
        executionTimeMs: 3,
        pageApplied: false,
      });
    try {
      // The statement form, and the host-paged form on an engine whose record states paging.
      for (const engine of [REVIEWED, HOST_PAGED]) {
        hooksFor(engine, { execute: vectorAnswer });
        const { status, body } = await post({ connection: connectionOf(engine), sql: "SELECT * FROM t" });
        expect(status).toBe(200);
        expect(body.vectorColumns).toEqual({ ...VECTOR_RESULT_VECTOR_COLUMNS });
        expect(body.columnTypes).toEqual({ ...VECTOR_RESULT_COLUMN_TYPES });
        expect(body.rows).toEqual([
          {
            id: 1,
            embedding: [0.5, -0.25, 0, 1],
            terms: { "3": 0.5, "17": 1 },
            weights: { indices: [3, 17], values: [0.5, 1] },
            patches: [
              [1, 2],
              [3, 4],
            ],
            tags: [1, 2, 3],
          },
        ]);
      }
      hooksFor(REVIEWED);
      const none = await post({ connection: connectionOf(REVIEWED), sql: "SELECT 1" });
      expect(none.status).toBe(200);
      expect(Object.hasOwn(none.body, "vectorColumns")).toBe(false);
    } finally {
      hooksFor(REVIEWED);
      hooksFor(HOST_PAGED);
    }
  });

  test("a query answers the texts its package states of its JSON documents, and one whose package states none has no such key", async () => {
    const jsonTexts = [{ row: 0, column: 0, text: '{"n": 9007199254740993}' }];
    const documents = () =>
      Promise.resolve({
        results: [{ ...source([[{ n: "9007199254740993" }]], [{ name: "doc" }]), jsonTexts }],
        warnings: [],
        executionTimeMs: 3,
        pageApplied: false,
      });
    try {
      // The statement form, and the host-paged form on an engine whose record states paging.
      for (const engine of [REVIEWED, HOST_PAGED]) {
        hooksFor(engine, { execute: documents });
        const { body } = await post({ connection: connectionOf(engine), sql: "SELECT doc FROM t" });
        expect(body).toMatchObject({ rows: [{ doc: { n: "9007199254740993" } }], jsonTexts });
      }
      hooksFor(REVIEWED);
      const none = await post({ connection: connectionOf(REVIEWED), sql: "SELECT 1" });
      expect(Object.hasOwn(none.body, "jsonTexts")).toBe(false);
    } finally {
      hooksFor(REVIEWED);
      hooksFor(HOST_PAGED);
    }
  });

  test("a package that fails while Studio walks the JSON texts of its answer is answered as one whose execute fails", async () => {
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      const jsonTexts = {
        [Symbol.iterator](): never {
          throw new Error("row 17 of hr.salaries");
        },
      };
      const answered = { ...source([[1]], [{ name: "n" }]), jsonTexts };
      const answer = { results: [answered], warnings: [], executionTimeMs: 3, pageApplied: false };
      hooksFor(MAIN, { execute: () => Promise.resolve(answer) });
      const failed = await post({ connection: connectionOf(MAIN), sql: "SELECT 1" });
      expect([failed.status, failed.body.code, failed.body.error]).toEqual([
        500,
        "INTERNAL_ERROR",
        "The provider package's execute failed (INTERNAL_ERROR); the server's log holds its words.",
      ]);
    } finally {
      error.mockRestore();
      hooksFor(MAIN);
    }
  });

  // The legacy halves of this case, of the console bound case's offers and of the events case, a legacy engine's run beside a
  // package engine's, left with LibreDB's move into its provider package (#3182): no legacy engine is left, so each
  // case holds the package engine's half (backlog PP398).
  test("the query route runs one gate and one run for a package engine, through its session", async () => {
    const seen = hooksFor(REVIEWED);
    for (const list of [opens, gates, runs]) list.length = 0;

    const served = await post({ connection: connectionOf(REVIEWED), sql: "SELECT 1", options: { limit: 5 } });

    expect(served.status).toBe(200);
    expect(served.body).toEqual({
      rows: [
        { key: "alpha", value: 1 },
        { key: "beta", value: "two" },
      ],
      fields: ["key", "value"],
      columnTypes: { value: "text" },
      rowCount: 2,
      executionTime: 3,
      pagination: { limit: 5, offset: 0, hasMore: false, totalReturned: 2, wasLimited: false },
    });
    expect(opens).toEqual([REVIEWED]);
    expect(gates).toEqual([REVIEWED]);
    expect(runs).toEqual(["session"]);
    expect(names(seen)).toEqual(["open", "execute"]);
  });

  test("a package engine no register row reviews asks about every statement, a read included", async () => {
    const seen = hooksFor(MAIN);
    const connection = connectionOf(MAIN);
    expect(engines.get(MAIN)?.grants.reviewedGrammar).toBe(false);
    const asked = await post({ connection, sql: "SELECT 1", confirmation: "ask" });
    expect(asked.status).toBe(428);
    expect(asked.body).toMatchObject({
      code: "CONFIRMATION_REQUIRED",
      confirmation: { unreadable: false, typedConfirmation: null },
    });
    expect(names(seen)).toEqual([]);
    // The advisory default runs a request that sends no confirmation field, and marks it unconfirmed.
    const unasked = await post({ connection, sql: "SELECT 1" });
    expect(unasked.status).toBe(200);
    expect(unasked.body).toMatchObject({
      rows: [
        { key: "alpha", value: 1 },
        { key: "beta", value: "two" },
      ],
    });
    expect(unasked.body.confirmation).toBe("unconfirmed");
    expect(names(seen)).toEqual(["open", "execute"]);
  });

  test("a package engine with no SQL text facts whose register row states a grammar digest is asked about every statement, and its query events keep no statement text", async () => {
    expect(engines.get(NOSQL)?.statementGrammar).toBeNull();
    expect(engines.get(NOSQL)?.grants.reviewedGrammar).toBe(false);
    const connection = connectionOf(NOSQL);
    const secret = connection.password as string;
    const seen = hooksFor(NOSQL);
    // A read, and the form the row grants as exempt for a grammar the engine does not state: each asks.
    for (const sql of ["SELECT 1", "ALTER SESSION SET x = 1"]) {
      const asked = await post({ connection, sql, confirmation: "ask" });
      expect([sql, asked.status]).toEqual([sql, 428]);
      expect(asked.body).toMatchObject({
        code: "CONFIRMATION_REQUIRED",
        confirmation: { unreadable: false, typedConfirmation: null },
      });
    }
    expect(names(seen)).toEqual([]);

    recordedEvents.length = 0;
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      // The advisory default runs a request that sends no confirmation field, and marks it unconfirmed.
      const unasked = await post({ connection, sql: "SELECT 1" });
      expect(unasked.status).toBe(200);
      expect(unasked.body).toMatchObject({
        rows: [
          { key: "alpha", value: 1 },
          { key: "beta", value: "two" },
        ],
        confirmation: "unconfirmed",
      });
      expect(names(seen)).toEqual(["open", "execute"]);
      hooksFor(NOSQL, { execute: () => Promise.reject(new Error(`no such key, as ${secret} said`)) });
      const failed = await post({ connection, sql: "SELECT 1" });
      expect(failed.status).toBe(500);
    } finally {
      error.mockRestore();
      hooksFor(NOSQL);
    }

    expect(recordedEvents.map(({ connection: named, statement, status }) => [named.engine, statement, status])).toEqual(
      [
        [NOSQL, "SELECT 1", "success"],
        [NOSQL, "SELECT 1", "error"],
      ],
    );
    // Each input built into its row by the real builder in every capture mode, given the `seed:` id, access level and
    // subject only governance's resolve and session hand, as the events case above gives them.
    for (const statementCapture of ["full", "redacted", "none"] as const) {
      const rows = recordedEvents.map((input) =>
        buildQueryEvent(
          {
            ...input,
            principal: { ...input.principal, subject: "subject-1" },
            connection: { ...input.connection, id: "seed:keys", accessLevel: "read" },
          },
          { statementCapture, maxStatementBytes: 4096 },
          { studioInstance: "libredb-studio" },
        ),
      );
      expect([
        statementCapture,
        rows.map(({ statement, statement_fingerprint, error_message, statement_type }) => [
          statement,
          statement_fingerprint,
          error_message,
          statement_type,
        ]),
      ]).toEqual([
        statementCapture,
        [
          [null, null, null, "OTHER"],
          [null, null, null, "OTHER"],
        ],
      ]);
    }
  });

  test("the statement is read under the package's declared grammar its register row reviewed, and a write asks for a confirmation", async () => {
    const seen = hooksFor(REVIEWED);
    const connection = connectionOf(REVIEWED);
    expect(engines.get(REVIEWED)?.grants.reviewedGrammar).toBe(true);
    const asked = await post({ connection, sql: "DELETE FROM t", confirmation: "ask" });
    expect(asked.status).toBe(428);
    expect(asked.body).toMatchObject({ code: "CONFIRMATION_REQUIRED", confirmation: { typedConfirmation: null } });
    expect(names(seen)).toEqual([]);
    const token = (asked.body.confirmation as { token: string }).token;
    const confirmed = await post({ connection, sql: "DELETE FROM t", confirmation: { token } });
    expect(confirmed.status).toBe(200);
    expect(names(seen)).toEqual(["open", "execute"]);

    // The minimal manifest declares that EXPLAIN never executes, a claim its register row reviewed with the grammar, so
    // the gate reads the EXPLAIN's text as it stands: the UPDATE … SET in it asks, and nothing is sent before the
    // confirmation.
    const analyzed = await post({ connection, sql: "EXPLAIN UPDATE t SET x = 1", confirmation: "ask" });
    expect(analyzed.status).toBe(428);
    expect(names(seen)).toEqual(["open", "execute"]);

    // A declaration that claims its text is not SQL and exempts a form, both granted by its register row: the form
    // runs, and the text is not split, so a write after the first statement is not read; its own write still asks.
    const loose = hooksFor(LOOSE);
    const looseConnection = connectionOf(LOOSE);
    expect(engines.get(LOOSE)?.grants).toMatchObject({ readsSqlText: false, confirmExemptForms: [EXEMPT_FORM] });
    const answer = await post({ connection: looseConnection, sql: "DELETE FROM t", confirmation: "ask" });
    expect(answer.status).toBe(428);
    expect(names(loose)).toEqual([]);
    for (const sql of ["ALTER SESSION SET x = 1", "SELECT 1; DROP TABLE x", "SELECT 1"]) {
      const ran = await post({ connection: looseConnection, sql, confirmation: "ask" });
      expect([sql, ran.status]).toEqual([sql, 200]);
    }
    expect(names(loose)).toEqual(["open", "execute", "execute", "execute"]);
  });

  test("a package engine's declared language data, reviewed by its row with decidesAlone granted, runs a SQL write, answers 413 past its stated byte bound, and one changed byte reads the statement as SQL", async () => {
    // Its data names no operation and its reader names none, so with the decides-alone claim granted every statement
    // whose text reads runs, a SQL write included.
    const decides = hooksFor(DECIDES);
    const decidesConnection = connectionOf(DECIDES);
    expect(engines.get(DECIDES)?.grants).toMatchObject({ reviewedGrammar: true, decidesAlone: true });
    for (const sql of ["DELETE FROM t", "SELECT 1"]) {
      const ran = await post({ connection: decidesConnection, sql, confirmation: "ask" });
      expect([sql, ran.status]).toEqual([sql, 200]);
    }
    expect(names(decides)).toEqual(["open", "execute", "execute"]);
    // The bound its data states holds on the query route, before any open, reviewed or not; a text at it runs.
    const padded = (bytes: number) => `SELECT 1 -- ${"x".repeat(bytes - "SELECT 1 -- ".length)}`;
    const over = await post({ connection: decidesConnection, sql: padded(4097), confirmation: "ask" });
    expect(over).toEqual({
      status: 413,
      body: {
        error:
          "The statement is 4097 bytes in UTF-8, over the 4096-byte limit for this connection type. Shorten it to run it.",
      },
    });
    expect(names(decides)).toEqual(["open", "execute", "execute"]);
    expect((await post({ connection: decidesConnection, sql: padded(4096), confirmation: "ask" })).status).toBe(200);
    expect(names(decides)).toEqual(["open", "execute", "execute", "execute"]);

    // A row that reviewed data one byte different grants none of the data's claims: the statement is read as SQL under
    // the grammar the row reviewed, so a write asks and a read runs.
    const changed = hooksFor(CHANGED);
    const changedConnection = connectionOf(CHANGED);
    expect(engines.get(CHANGED)?.grants).toMatchObject({ reviewedGrammar: true, decidesAlone: false });
    const asked = await post({ connection: changedConnection, sql: "DELETE FROM t", confirmation: "ask" });
    expect(asked.status).toBe(428);
    expect(names(changed)).toEqual([]);
    expect((await post({ connection: changedConnection, sql: "SELECT 1", confirmation: "ask" })).status).toBe(200);
    expect(names(changed)).toEqual(["open", "execute"]);

    // A package that declares no data and whose grammar no row reviewed still asks about a read.
    hooksFor(MAIN);
    expect((await post({ connection: connectionOf(MAIN), sql: "SELECT 1", confirmation: "ask" })).status).toBe(428);
  });

  test("bound params and an offset the package does not honour are refused before the call, not-sent", async () => {
    const seen = hooksFor(MAIN);
    const connection = connectionOf(MAIN);
    const params = await post({ connection, sql: "SELECT 1", params: [1] });
    expect([params.status, params.body.code, params.body.outcome, params.body.error]).toEqual([
      400,
      "FACET_NOT_OFFERED",
      "not-sent",
      "This connection's provider package takes no bound parameters, so Studio sent nothing.",
    ]);
    const offset = await post({ connection, sql: "SELECT 1", options: { limit: 2, offset: 2 } });
    expect([offset.status, offset.body.outcome, offset.body.error]).toEqual([
      400,
      "not-sent",
      "This connection's provider package does not take an offset, so Studio asks for no page after the first.",
    ]);
    expect(names(seen)).toEqual(["open"]);
  });

  /**
   * Hooks for the host-paged package whose execute reads the statement it is sent as a small engine would: a trailing
   * `LIMIT n [OFFSET m]` cuts a table of `size` rows, any other statement answers every row.
   */
  const hostPagedHooks = (size: number) =>
    hooksFor(HOST_PAGED, {
      execute: (_handle, request) => {
        const { statement } = request as { statement: string };
        const bound = /\bLIMIT\s+(\d+)(?:\s+OFFSET\s+(\d+))?\s*$/i.exec(statement);
        const from = bound === null ? 0 : Number(bound[2] ?? 0);
        const to = bound === null ? size : Math.min(size, from + Number(bound[1]));
        const rows = Array.from({ length: Math.max(0, to - from) }, (_, index) => [`k${from + index}`, from + index]);
        return Promise.resolve({ results: [source(rows)], warnings: [], executionTimeMs: 3, pageApplied: false });
      },
    });
  /** The requests the host-paged package's execute was sent. */
  const executeRequests = (seen: Seen) =>
    seen.calls.filter(({ name }) => name === "execute").map(({ args }) => args[1]);

  test("Load More on a host-paged package engine sends the next page as a statement Studio wrote, and the session is sent no offset", async () => {
    const seen = hostPagedHooks(5);
    const connection = connectionOf(HOST_PAGED);
    const first = await post({ connection, sql: "SELECT * FROM t", options: { limit: 2 } });
    const next = await post({ connection, sql: "SELECT * FROM t", options: { limit: 2, offset: 2 } });
    const last = await post({ connection, sql: "SELECT * FROM t", options: { limit: 2, offset: 4 } });

    expect([first.status, next.status, last.status]).toEqual([200, 200, 200]);
    expect(executeRequests(seen)).toEqual([
      { statement: "SELECT * FROM t LIMIT 3", page: { unlimited: true } },
      { statement: "SELECT * FROM t LIMIT 3 OFFSET 2", page: { unlimited: true } },
      { statement: "SELECT * FROM t LIMIT 3 OFFSET 4", page: { unlimited: true } },
    ]);
    expect(first.body.pagination).toEqual({ limit: 2, offset: 0, hasMore: true, totalReturned: 2, wasLimited: true });
    expect(next.body.rows).toEqual([
      { key: "k2", value: 2 },
      { key: "k3", value: 3 },
    ]);
    expect(last.body.pagination).toEqual({ limit: 2, offset: 4, hasMore: false, totalReturned: 1, wasLimited: false });

    // A statement Studio did not rewrite is refused a next page before anything is sent.
    const refused = await post({ connection, sql: "SELECT * FROM t LIMIT 9", options: { limit: 2, offset: 2 } });
    expect([refused.status, refused.body.outcome]).toEqual([400, "not-sent"]);
    expect(refused.body.error).toBe(
      "Studio did not write a page into this statement, so it did not send it at offset 2: its first rows would have been answered as the page that offset names.",
    );
    expect(executeRequests(seen)).toHaveLength(3);
  });

  test("an unbounded page (options.unlimited) on a host-paged package engine is one page of 100,000 rows", async () => {
    const seen = hostPagedHooks(3);
    const { status, body } = await post({
      connection: connectionOf(HOST_PAGED),
      sql: "SELECT * FROM t",
      options: { unlimited: true },
    });
    expect(status).toBe(200);
    expect(executeRequests(seen)).toEqual([{ statement: "SELECT * FROM t LIMIT 100001", page: { unlimited: true } }]);
    expect(body.pagination).toEqual({ limit: 100_000, offset: 0, hasMore: false, totalReturned: 3, wasLimited: false });
  });

  test("a query whose caller leaves sends the package's cancel through the host core", async () => {
    for (const engine of [MAIN, BARE]) {
      let started!: () => void;
      const executing = new Promise<void>((resolve) => {
        started = resolve;
      });
      let settle!: (error: unknown) => void;
      let cancelled!: () => void;
      const cancelSent = new Promise<void>((resolve) => {
        cancelled = resolve;
      });
      const seen = hooksFor(engine, {
        execute: () => {
          started();
          return new Promise((_resolve, reject) => {
            settle = reject;
          });
        },
        cancel: () => {
          cancelled();
          return Promise.resolve({ cancelled: true });
        },
      });
      const warn = spyOn(logger, "warn").mockImplementation(() => undefined);
      try {
        const queryId = randomUUID();
        const controller = new AbortController();
        const answer = post(
          { connection: connectionOf(engine), sql: "SELECT pg_sleep(60)", queryId },
          controller.signal,
        );
        await executing;
        controller.abort();
        const { status, body } = await answer;
        expect([status, body.code]).toEqual([499, "QUERY_CANCELLED"]);
        if (engine === MAIN) {
          await cancelSent;
          expect(seen.calls.filter(({ name }) => name === "cancel").map(({ args }) => args[1])).toEqual([
            { runId: queryId },
          ]);
        }
        settle(new Error("the run was cancelled"));
        // A package without console.cancel is sent no cancel: the run is reported still running.
        if (engine === BARE) expect(names(seen)).toEqual(["open", "execute"]);
      } finally {
        warn.mockRestore();
      }
    }
  });

  /**
   * The sentence a request field the record does not offer is refused in, by the name the answer gives it: a catalog
   * on a connection that serves no catalog session in Studio's own sentence (`assertCatalogServed`).
   */
  const notOfferedSentence = (field: string) =>
    field === "catalog"
      ? `This ${MAIN} connection runs every request in its own database and cannot run one in "other"`
      : `This connection's engine does not offer the request field ${field} in this LibreDB Studio, so Studio opened nothing.`;
  /** The code a request field the record does not offer is refused with: a catalog's is a configuration refusal. */
  const notOfferedCode = (field: string) => (field === "catalog" ? "CONFIG_ERROR" : "FACET_NOT_OFFERED");

  test("explain, database, catalog and unlimited are refused by name before any open", async () => {
    const seen = hooksFor(MAIN);
    const connection = connectionOf(MAIN);
    for (const [fields, field] of [
      [{ explain: { mode: "estimate" } }, "explain"],
      [{ database: 2 }, "database"],
      [{ catalog: "other" }, "catalog"],
      [{ options: { unlimited: true } }, "options.unlimited"],
    ] as const) {
      const { status, body } = await post({ connection, sql: "SELECT 1", ...fields });
      expect([status, body.code, body.outcome, body.error]).toEqual([
        400,
        notOfferedCode(field),
        "not-sent",
        notOfferedSentence(field),
      ]);
    }
    // A malformed field keeps its 400.
    for (const fields of [
      { explain: { mode: "plan" } },
      { database: -1 },
      { catalog: "" },
      { options: { limit: -1 } },
    ]) {
      expect((await post({ connection, sql: "SELECT 1", ...fields })).status).toBe(400);
    }
    expect(names(seen)).toEqual([]);
  });

  test("an engine whose execute serves only the read-only session refuses an editor statement before any open", async () => {
    const seen = hooksFor(READ_ONLY_ONLY);
    for (const list of [opens, gates, runs]) list.length = 0;
    const connection = connectionOf(READ_ONLY_ONLY);
    for (const fields of [{}, { options: { limit: 5 } }, { explain: { mode: "estimate" } }]) {
      const { status, body } = await post({ connection, sql: '{"read":"topics"}', ...fields });
      expect([status, body.code, body.outcome, body.error]).toEqual([
        400,
        "FACET_NOT_OFFERED",
        "not-sent",
        "This connection's engine runs no editor statement in this LibreDB Studio: its provider package's execute serves only the read-only statement session agent mode and MCP read through, so Studio opened nothing.",
      ]);
    }
    // Nothing opened, and the confirmation gate was never asked.
    expect(names(seen)).toEqual([]);
    expect([opens, gates, runs]).toEqual([[], [], []]);

    // The same honours with no statement sessions stated serve the editor's session as before: the query runs.
    const both = hooksFor(READ_ONLY_BOTH);
    const served = await post({ connection: connectionOf(READ_ONLY_BOTH), sql: "SELECT 1", options: { limit: 5 } });
    expect([served.status, served.body.rowCount]).toEqual([200, 2]);
    expect(names(both)).toEqual(["open", "execute"]);
    expect([opens, gates, runs]).toEqual([[READ_ONLY_BOTH], [READ_ONLY_BOTH], ["session"]]);
  });

  test("a field the record does not offer is refused by name, 400 not-sent, after the malformed-field 400s", async () => {
    const seen = hooksFor(MAIN);
    const connection = connectionOf(MAIN);
    const answer = async (fields: Record<string, unknown>, onto: Record<string, unknown> = connection) => {
      const { status, body } = await post({ connection: onto, sql: "SELECT 1", ...fields });
      return { status, body };
    };
    // The package's record offers none of the four, each refused by the name the answer gives it.
    for (const [fields, field] of [
      [{ explain: { mode: "estimate" } }, "explain"],
      [{ database: 2 }, "database"],
      [{ catalog: "other" }, "catalog"],
      [{ options: { unlimited: true } }, "options.unlimited"],
    ] as const) {
      const { status, body } = await answer(fields);
      expect([field, status, body.code, body.outcome, body.error]).toEqual([
        field,
        400,
        notOfferedCode(field),
        "not-sent",
        notOfferedSentence(field),
      ]);
    }
    // Each malformed field answers its own 400 before any refusal by name, alone and beside a field the record does not
    // offer.
    const explain400 = { error: 'explain must be { "mode": "estimate" } or { "mode": "analyze" }' };
    const database400 = { error: '"database" must be a non-negative integer' };
    const catalog400 = {
      error:
        'Studio reads "" as no database name, since it is empty or only white space, so it opens no session in that database',
      code: "CONFIG_ERROR",
      statusCode: 400,
      kind: "config",
      outcome: "not-sent",
    };
    const catalogType400 = { ...catalog400, error: '"catalog" must be a non-empty string naming a database' };
    for (const [fields, body] of [
      [{ explain: { mode: "plan" } }, explain400],
      [{ explain: { mode: "plan" }, database: 2 }, explain400],
      [{ database: -1 }, database400],
      [{ explain: { mode: "estimate" }, database: -1 }, database400],
      [{ catalog: "" }, catalog400],
      [{ catalog: 5 }, catalogType400],
      [{ explain: { mode: "estimate" }, catalog: "" }, catalog400],
      [{ options: { limit: -1 } }, { error: "options.limit must be a non-negative integer" }],
    ] as const) {
      expect([fields, await answer(fields)]).toEqual([fields, { status: 400, body }]);
    }
    expect(names(seen)).toEqual([]);

    // The package declares no statement language data, so its record holds no row and states no console text bound: a
    // text over the smallest bound a published engine's row states runs, and 64 KiB long where none states one.
    const bounds = [...publishedServerCatalog().engines.values()]
      .map((record) => rowTextByteLimit(record.statementLanguageRow))
      .filter((bound): bound is number => bound !== undefined);
    const over = `SELECT 1 -- ${"x".repeat(bounds.length > 0 ? Math.min(...bounds) : 65_536)}`;
    expect((await post({ connection, sql: over })).status).toBe(200);
    expect(names(seen)).toEqual(["open", "execute"]);
  });

  test("a package's error answers Studio's sentence naming its code, and its words go to the log only", async () => {
    const connection = connectionOf(MAIN);
    const secret = connection.password as string;
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      hooksFor(MAIN, { execute: () => Promise.reject(new Error(`no such key, as ${secret} said`)) });
      const failed = await post({ connection, sql: "SELECT 1" });
      // A plain Error of Studio's: kind internal, outcome unknown, since the statement may have run.
      expect([failed.status, failed.body.code, failed.body.error]).toEqual([
        500,
        "INTERNAL_ERROR",
        "The provider package's execute failed (INTERNAL_ERROR); the server's log holds its words.",
      ]);

      // An open that fails is answered as a connection error, not-sent: nothing was sent.
      setHooks(MAIN, { open: () => Promise.reject(new Error(`refused ${secret}`)) });
      const refused = await post({ connection: connectionOf(MAIN, { password: secret }), sql: "SELECT 1" });
      expect([refused.status, refused.body.code, refused.body.outcome, refused.body.error]).toEqual([
        503,
        "CONNECTION_ERROR",
        "not-sent",
        "The provider package's open failed (INTERNAL_ERROR); the server's log holds its words.",
      ]);
      expect(JSON.stringify([failed.body, refused.body])).not.toContain(secret);
      // Each package error logged once, through core's scrub of the connection, so the secret is withheld there too,
      // and the route writes no second line of the answer.
      expect(error.mock.calls.map(([message]) => message)).toEqual([
        "A provider package's execute failed",
        "A provider package's open failed",
      ]);
      expect(JSON.stringify(error.mock.calls)).not.toContain(secret);
      expect(JSON.stringify(error.mock.calls)).not.toContain("no such key");
    } finally {
      error.mockRestore();
      hooksFor(MAIN);
    }
  });

  test("a package's error kind raised by a bundled copy of the SDK answers its kind's code on the query route: QUERY_ERROR for an execute, AUTH_ERROR not-sent for an open, INTERNAL_ERROR for a bare error, its words only in the log where no row grants them", async () => {
    const { providerError, directory } = await bundledProviderError();
    const words = `no such key ${randomUUID()}`;
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      hooksFor(MAIN, { execute: () => Promise.reject(providerError("query", { message: words })) });
      const query = await post({ connection: connectionOf(MAIN), sql: "SELECT 1" });
      expect([query.status, query.body.code, query.body.kind, query.body.outcome, query.body.error]).toEqual([
        400,
        "QUERY_ERROR",
        "query",
        "unknown",
        "The provider package's execute failed (QUERY_ERROR); the server's log holds its words.",
      ]);

      setHooks(MAIN, { open: () => Promise.reject(providerError("authentication", { message: words })) });
      const open = await post({ connection: connectionOf(MAIN), sql: "SELECT 1" });
      expect([open.status, open.body.code, open.body.kind, open.body.outcome, open.body.error]).toEqual([
        401,
        "AUTH_ERROR",
        "authentication",
        "not-sent",
        "The provider package's open failed (AUTH_ERROR); the server's log holds its words.",
      ]);

      hooksFor(MAIN, { execute: () => Promise.reject(new Error(words)) });
      const bare = await post({ connection: connectionOf(MAIN), sql: "SELECT 1" });
      expect([bare.status, bare.body.code, bare.body.error]).toEqual([
        500,
        "INTERNAL_ERROR",
        "The provider package's execute failed (INTERNAL_ERROR); the server's log holds its words.",
      ]);

      // The words reach the log once per failure, as the package's, and no answer.
      expect(JSON.stringify([query.body, open.body, bare.body])).not.toContain(words);
      expect(error.mock.calls.map(([message]) => message)).toEqual([
        "A provider package's execute failed",
        "A provider package's open failed",
        "A provider package's execute failed",
      ]);
      expect(error.mock.calls.map(([, logged]) => (logged as Error).message)).toEqual([words, words, words]);
    } finally {
      error.mockRestore();
      hooksFor(MAIN);
      removeScratch(directory);
    }
  });

  test("a package's refusal of an offset answers 400 with outcome not-sent, as its refusal before sending does", async () => {
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      for (const kind of ["offset-unsupported", "refused-before-send"] as const) {
        hooksFor(MAIN, {
          execute: () => Promise.reject(providerError(kind, { message: "Nothing was sent." })),
        });
        const refused = await post({ connection: connectionOf(MAIN), sql: "SELECT 1" });
        expect([refused.status, refused.body.code, refused.body.kind, refused.body.outcome]).toEqual([
          400,
          "QUERY_ERROR",
          kind,
          "not-sent",
        ]);
      }
    } finally {
      error.mockRestore();
      hooksFor(MAIN);
    }
  });

  test("a package engine whose register row grants its own words answers its error through core's scrub, and one without a row answers Studio's sentence naming its code", async () => {
    const connection = connectionOf(WORDS);
    const secret = connection.password as string;
    const words = `no such key ${randomUUID()}`;
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      expect([engines.get(WORDS)?.grants.ownWords, engines.get(MAIN)?.grants.ownWords]).toEqual([
        "scrubbed",
        "code-only",
      ]);
      // Granted: the error's own words reach the client, through core's scrub of the connection.
      hooksFor(WORDS, { execute: () => Promise.reject(new Error(words)) });
      const own = await post({ connection, sql: "SELECT 1" });
      expect([own.status, own.body.code, own.body.error]).toEqual([500, "INTERNAL_ERROR", words]);
      // Words holding the connection's password are withheld whole.
      hooksFor(WORDS, { execute: () => Promise.reject(new Error(`${words}, as ${secret} said`)) });
      const withheld = await post({ connection, sql: "SELECT 1" });
      expect([withheld.status, withheld.body.code]).toEqual([500, "INTERNAL_ERROR"]);
      expect(JSON.stringify(withheld.body)).not.toContain(secret);
      expect(JSON.stringify(withheld.body)).not.toContain(words);
      expect(JSON.stringify(error.mock.calls)).not.toContain(secret);

      // No row: Studio's sentence naming the code, the words in the log only.
      hooksFor(MAIN, { execute: () => Promise.reject(new Error(words)) });
      const coded = await post({ connection: connectionOf(MAIN), sql: "SELECT 1" });
      expect([coded.status, coded.body.code, coded.body.error]).toEqual([
        500,
        "INTERNAL_ERROR",
        "The provider package's execute failed (INTERNAL_ERROR); the server's log holds its words.",
      ]);
      // One line per failed statement, the package's, on both grants: the route writes no second line of its own.
      expect(error.mock.calls.map(([message]) => message)).toEqual([
        "A provider package's execute failed",
        "A provider package's execute failed",
        "A provider package's execute failed",
      ]);
    } finally {
      error.mockRestore();
      hooksFor(WORDS);
      hooksFor(MAIN);
    }
  });

  test("a granted package's open failure answers a not-sent ConnectionError with its scrubbed words", async () => {
    const connection = connectionOf(WORDS);
    const secret = connection.password as string;
    const words = `refused ${randomUUID()}`;
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      hooksFor(WORDS);
      setHooks(WORDS, { open: () => Promise.reject(new Error(words)) });
      const refused = await post({ connection, sql: "SELECT 1" });
      expect([refused.status, refused.body.code, refused.body.outcome, refused.body.error]).toEqual([
        503,
        "CONNECTION_ERROR",
        "not-sent",
        words,
      ]);
      // Words holding the connection's password are withheld whole, in the answer and in the log.
      setHooks(WORDS, { open: () => Promise.reject(new Error(`${words}, as ${secret} said`)) });
      const withheld = await post({ connection, sql: "SELECT 1" });
      expect([withheld.status, withheld.body.code, withheld.body.outcome]).toEqual([
        503,
        "CONNECTION_ERROR",
        "not-sent",
      ]);
      expect(JSON.stringify(withheld.body)).not.toContain(secret);
      // Each logged once as the package's, through core's scrub.
      const packageLines = error.mock.calls.filter(([message]) => String(message).startsWith("A provider package's"));
      expect(packageLines.map(([message]) => message)).toEqual([
        "A provider package's open failed",
        "A provider package's open failed",
      ]);
      expect(JSON.stringify(error.mock.calls)).not.toContain(secret);
    } finally {
      error.mockRestore();
      hooksFor(WORDS);
    }
  });

  test("a package engine's open is handed the connection's statement timeout", async () => {
    const handed: OpenContext[] = [];
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      hooksFor(WORDS);
      // The package's connect waited the handed bound and got nothing, so it answers in its own words naming it.
      setHooks(WORDS, {
        open: (ctx) => {
          handed.push(ctx as OpenContext);
          return Promise.reject(new Error(`no answer within ${(ctx as OpenContext).statementTimeoutMs} ms`));
        },
      });
      const start = Date.now();
      const refused = await post({ connection: connectionOf(WORDS, { queryTimeout: 5_000 }), sql: "SELECT 1" });
      expect(handed.map((ctx) => ctx.statementTimeoutMs)).toEqual([5_000]);
      // Studio still waits the engine's connect budget.
      expect(handed[0]?.deadline ?? 0).toBeGreaterThanOrEqual(
        start + packageConnectBudget(engines.get(WORDS) as EngineRecord) - 1_000,
      );
      expect([refused.status, refused.body.code, refused.body.outcome, refused.body.error]).toEqual([
        503,
        "CONNECTION_ERROR",
        "not-sent",
        "no answer within 5000 ms",
      ]);
    } finally {
      error.mockRestore();
      hooksFor(WORDS);
    }
  });

  test("a package's open answering a refinement it cannot have is answered as a not-sent connection error on both grants, the refusal logged as the package's", async () => {
    const key = `k${randomUUID().replaceAll("-", "")}`;
    // The host core refuses the open's answer, and the one open function raises that refusal as the package's defect.
    const refusedWords = `${PACKAGE_DEFECT_PREFIX} ${callRefusalSentence({ rule: "refinement-key-unknown", pointer: `/${key}`, name: key })}`;
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      for (const [engine, answered] of [
        [WORDS, refusedWords],
        [MAIN, codeOnlyDefectSentence("refinement-key-unknown")],
      ] as const) {
        const executed: string[] = [];
        setHooks(engine, {
          open: () => Promise.resolve({ handle: { session: randomUUID() }, refine: { [key]: true } }),
          execute: () => {
            executed.push(engine);
            return Promise.reject(new Error("execute was reached"));
          },
        });
        const refused = await post({ connection: connectionOf(engine), sql: "SELECT 1" });
        // An open sends no statement, so its refusal is answered as a connection error marked not-sent.
        expect([refused.status, refused.body.code, refused.body.outcome, refused.body.error]).toEqual([
          503,
          "CONNECTION_ERROR",
          "not-sent",
          answered,
        ]);
        expect(executed).toEqual([]);
      }
      // Logged once per engine as the package's, naming the rule and the pointer, and by no second line of the route's.
      expect(error.mock.calls.map(([message, logged]) => [message, (logged as Error).message])).toEqual([
        ["A provider package's open failed", refusedWords],
        ["A provider package's open failed", refusedWords],
      ]);
      expect(JSON.stringify(error.mock.calls.map(([message, logged]) => [message, String(logged)]))).not.toContain(
        HOST_DEFECT_PREFIX,
      );
    } finally {
      error.mockRestore();
      hooksFor(WORDS);
      hooksFor(MAIN);
    }
  });

  test("a HostDefectError of what a granted package answered is logged as the package's defect", async () => {
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      for (const engine of [WORDS, MAIN]) {
        hooksFor(engine, {
          execute: () =>
            Promise.resolve({
              results: [source([["alpha", 1]])],
              warnings: [],
              executionTimeMs: -1,
              pageApplied: false,
            }),
        });
        const refused = await post({ connection: connectionOf(engine), sql: "SELECT 1" });
        // A plain Error of Studio's: kind internal, outcome unknown, since the statement may have run.
        expect([refused.status, refused.body.code, refused.body.error]).toEqual([
          500,
          "INTERNAL_ERROR",
          answeredDefect(engine, "/executionTimeMs"),
        ]);
      }
      // One line per failure, naming the pointer on both grants: the route writes no second line of its own.
      expect(error.mock.calls.map(([message, logged]) => [message, (logged as Error).message])).toEqual([
        ["A provider package's execute failed", packageDefectSentence("/executionTimeMs")],
        ["A provider package's execute failed", packageDefectSentence("/executionTimeMs")],
      ]);
      expect(JSON.stringify(error.mock.calls.map(([message, logged]) => [message, String(logged)]))).not.toContain(
        HOST_DEFECT_PREFIX,
      );
    } finally {
      error.mockRestore();
      hooksFor(WORDS);
      hooksFor(MAIN);
    }
  });

  test("a package engine whose register row grants its own words answers its warnings through core's scrub", async () => {
    const connection = connectionOf(WORDS);
    const secret = connection.password as string;
    const words = `words the package wrote ${randomUUID()}`;
    hooksFor(WORDS, {
      execute: () =>
        Promise.resolve({
          results: [source([["alpha", 1]])],
          warnings: [
            { message: `deprecated, as ${secret} said`, code: "W01", severity: "WARNING" },
            { message: words },
          ],
          executionTimeMs: 1,
          pageApplied: false,
        }),
    });
    try {
      const answered = await post({ connection, sql: "SELECT 1" });
      expect(answered.status).toBe(200);
      const warnings = answered.body.warnings as { message: string; code?: string; severity?: string }[];
      expect(warnings).toHaveLength(2);
      // The words as the package wrote them; the warning holding the password withheld by core's scrub.
      expect(warnings[1]).toEqual({ message: words });
      expect(warnings[0]?.code).toBe("W01");
      expect(JSON.stringify(answered.body)).not.toContain(secret);
    } finally {
      hooksFor(WORDS);
    }
  });

  test("a malformed end of scope answer is the package's defect, never read as no open transaction", async () => {
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      // A well-formed end that rolled a transaction back is answered beside the rows.
      hooksFor(SCOPED, { endScope: () => Promise.resolve({ openTransaction: "rolled-back" }) });
      const rolledBack = await post({ connection: connectionOf(SCOPED), sql: "SELECT 1" });
      expect([rolledBack.status, rolledBack.body.openTransaction]).toEqual([200, "rolled-back"]);

      const seen = hooksFor(SCOPED, { endScope: () => Promise.resolve({ openTransaction: "maybe" }) });
      error.mockClear();
      const answered = await post({ connection: connectionOf(SCOPED), sql: "SELECT 1" });
      expect([answered.status, answered.body.code, answered.body.error]).toEqual([
        500,
        "INTERNAL_ERROR",
        codeOnlyDefectSentence("end-scope-answer-unreadable"),
      ]);
      expect(names(seen)).toEqual(["open", "execute", "endScope"]);
      // The end names the scope the execute was sent.
      const [, executed, ended] = seen.calls.map(({ args }) => args[1] as { scope?: string });
      expect(ended).toEqual({ scope: executed?.scope });
      // Logged once, as the package's defect, naming the pointer.
      expect(error.mock.calls.map(([line, value]) => [line, (value as Error).message])).toEqual([
        [
          "A provider package's execute failed",
          `${PACKAGE_DEFECT_PREFIX} ${callRefusalSentence({ rule: "end-scope-answer-unreadable", pointer: "/openTransaction" })}`,
        ],
      ]);
    } finally {
      error.mockRestore();
      hooksFor(SCOPED);
    }
  });

  test("a warning outside the contract's shape is refused at the core as the package's defect on both grants, its members never answered", async () => {
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      for (const engine of [WORDS, MAIN]) {
        const connection = connectionOf(engine);
        const secret = connection.password as string;
        for (const [warning, refusal] of [
          [{ message: "ok", detail: `driver said: ${secret}` }, ["/warnings/0/detail", "detail"]],
          [{ message: 7, code: secret }, "/warnings/0/message"],
          [{ message: "ok", code: true }, "/warnings/0/code"],
          [{ message: "ok", severity: 1 }, "/warnings/0/severity"],
          [Object.defineProperty({}, "message", { enumerable: true, get: () => secret }), "/warnings/0/message"],
          [null, "/warnings/0"],
        ] as const) {
          hooksFor(engine, {
            execute: () =>
              Promise.resolve({
                results: [source([["alpha", 1]])],
                warnings: [warning],
                executionTimeMs: 1,
                pageApplied: false,
              }),
          });
          const answered = await post({ connection, sql: "SELECT 1" });
          expect([answered.status, answered.body.code, answered.body.error]).toEqual([
            500,
            "INTERNAL_ERROR",
            answeredDefect(engine, refusal as string | [string, string]),
          ]);
          expect(JSON.stringify(answered.body)).not.toContain(secret);
        }
        expect(JSON.stringify(error.mock.calls)).not.toContain(secret);
      }
    } finally {
      error.mockRestore();
      hooksFor(WORDS);
      hooksFor(MAIN);
    }
  });

  test("a package whose column states a vector shape outside the SDK's is answered as the package's defect naming the rule, and none of its rows is served", async () => {
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      for (const engine of [WORDS, MAIN]) {
        for (const [vector, pointer] of [
          [{ kind: "dense", dtype: "float32", dimension: -1 }, "/results/0/columns/1/vector/dimension"],
          [{ kind: "sparse", dtype: "float32", dimension: null }, "/results/0/columns/1/vector/sparseEncoding"],
          [{ kind: "tensor", dtype: "float32", dimension: 4 }, "/results/0/columns/1/vector/kind"],
        ] as const) {
          hooksFor(engine, {
            execute: () =>
              Promise.resolve({
                results: [source([["alpha", [1, 2]]], [{ name: "key" }, { name: "value", vector } as Column])],
                warnings: [],
                executionTimeMs: 1,
                pageApplied: false,
              }),
          });
          const answered = await post({ connection: connectionOf(engine), sql: "SELECT 1" });
          expect([answered.status, answered.body.code, answered.body.error]).toEqual([
            500,
            "INTERNAL_ERROR",
            answeredDefect(engine, pointer),
          ]);
          expect(Object.hasOwn(answered.body, "rows")).toBe(false);
        }
      }
    } finally {
      error.mockRestore();
      hooksFor(WORDS);
      hooksFor(MAIN);
    }
  });

  test("the query route records one editor event per run, naming the engine by its id and the text submitted, and the engine's record decides what the event keeps", async () => {
    const connection = connectionOf(MAIN);
    const secret = connection.password as string;
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    recordedEvents.length = 0;
    try {
      hooksFor(MAIN);
      const served = await post({ connection, sql: "SELECT 1" });
      hooksFor(MAIN, { execute: () => Promise.reject(new Error(`no such key, as ${secret} said`)) });
      const failed = await post({ connection, sql: "SELECT 1" });
      expect([served.status, failed.status]).toEqual([200, 500]);
    } finally {
      error.mockRestore();
      hooksFor(MAIN);
    }

    expect(
      recordedEvents.map(({ source, connection: named, statement, status }) => [
        source,
        named.engine,
        statement,
        status,
      ]),
    ).toEqual([
      ["editor", MAIN, "SELECT 1", "success"],
      ["editor", MAIN, "SELECT 1", "error"],
    ]);
    // The failure is Studio's plain Error naming the package's code in its sentence, which carries no code of its own,
    // so the event records its sentence and no code, as for any plain Error.
    expect(recordedEvents[1]).toMatchObject({
      errorCode: undefined,
      errorMessage: "The provider package's execute failed (INTERNAL_ERROR); the server's log holds its words.",
    });
    expect(JSON.stringify(recordedEvents)).not.toContain(secret);
    expect(JSON.stringify(recordedEvents)).not.toContain("no such key");

    // Each input built into its row by the real builder under full capture. A row needs a `seed:` id, an access level
    // and a subject, which only governance's resolve and session hand; this file's connections are inline and its
    // session has no subject, so the three are given here and nothing else of the input is changed.
    const rows = recordedEvents.map((input) =>
      buildQueryEvent(
        {
          ...input,
          principal: { ...input.principal, subject: "subject-1" },
          connection: { ...input.connection, id: "seed:keys", accessLevel: "read" },
        },
        { statementCapture: "full", maxStatementBytes: 4096 },
        { studioInstance: "libredb-studio" },
      ),
    );
    expect(
      rows.map(({ engine, statement, statement_type, error_message }) => [
        engine,
        statement,
        statement_type,
        error_message,
      ]),
    ).toEqual([
      [MAIN, null, "OTHER", null],
      [MAIN, null, "OTHER", null],
    ]);
  });

  test("a package's warnings reach the client only as Studio's sentence with their count, each logged once through core's scrub", async () => {
    const connection = connectionOf(MAIN);
    const secret = connection.password as string;
    const words = `words the package wrote ${randomUUID()}`;
    const warn = spyOn(logger, "warn").mockImplementation(() => undefined);
    try {
      hooksFor(MAIN, {
        execute: () =>
          Promise.resolve({
            results: [source([["alpha", 1]])],
            warnings: [
              { message: `deprecated, as ${secret} said`, code: "W01", severity: "WARNING" },
              { message: words },
            ],
            executionTimeMs: 1,
            pageApplied: false,
          }),
      });
      const answered = await post({ connection, sql: "SELECT 1" });
      expect(answered.status).toBe(200);
      expect(answered.body.warnings).toEqual([
        { message: "The provider package returned 2 warnings; the server's log holds their words." },
      ]);
      expect(JSON.stringify(answered.body)).not.toContain(words);
      expect(JSON.stringify(answered.body)).not.toContain(secret);

      const lines = warn.mock.calls.filter(([message]) => String(message).startsWith("A provider package's"));
      expect(lines.map(([message]) => message)).toEqual([
        "A provider package's execute returned a warning",
        "A provider package's execute returned a warning",
      ]);
      expect(JSON.stringify(lines)).toContain(words);
      expect(JSON.stringify(warn.mock.calls)).not.toContain(secret);
    } finally {
      warn.mockRestore();
      hooksFor(MAIN);
    }
  });

  test("a package's warnings of another shape than the contract's are refused at the core as the package's defect, each at its pointer, their members never read or logged", async () => {
    const connection = connectionOf(MAIN);
    const secret = connection.password as string;
    let getterRuns = 0;
    const warn = spyOn(logger, "warn").mockImplementation(() => undefined);
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      hooksFor(MAIN, {
        execute: () =>
          Promise.resolve({
            results: [source([["alpha", 1]])],
            warnings: [
              { message: `deprecated, as ${secret} said`, code: "W01", severity: "WARNING" },
              { message: "ok", detail: `driver said: ${secret}` },
              { message: 7, code: secret },
              { message: "ok", code: true },
              { message: "ok", severity: 1 },
              Object.defineProperty({}, "message", {
                enumerable: true,
                get: () => {
                  getterRuns += 1;
                  return secret;
                },
              }),
              // A symbol key is no member the host reads, so it is neither refused nor read.
              { message: "ok", [Symbol("detail")]: secret },
              null,
            ],
            executionTimeMs: 1,
            pageApplied: false,
          }),
      });
      const answered = await post({ connection, sql: "SELECT 1" });
      // The client of a code-only engine is told the rule; the pointers, a key the package chose among them, go to the
      // log only.
      expect([answered.status, answered.body.code, answered.body.error]).toEqual([
        500,
        "INTERNAL_ERROR",
        codeOnlyDefectSentence("execute-answer-unreadable"),
      ]);
      expect(error.mock.calls.map(([message, logged]) => [message, (logged as Error).message])).toEqual([
        [
          "A provider package's execute failed",
          packageDefectSentence(
            ["/warnings/1/detail", "detail"],
            "/warnings/2/message",
            "/warnings/3/code",
            "/warnings/4/severity",
            "/warnings/5/message",
            "/warnings/7",
          ),
        ],
      ]);
      // No warning is logged as one: the answer was refused before any warning reached the route.
      expect(warn.mock.calls.filter(([message]) => String(message).startsWith("A provider package's"))).toEqual([]);
      expect(JSON.stringify([warn.mock.calls, error.mock.calls, answered.body])).not.toContain(secret);
      expect(getterRuns).toBe(0);
    } finally {
      warn.mockRestore();
      error.mockRestore();
      hooksFor(MAIN);
    }
  });

  test("warnings that are not a list are refused at the core as the package's defect, and the warnings a client is told of are the ones Studio walked, on both paths", async () => {
    const warn = spyOn(logger, "warn").mockImplementation(() => undefined);
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      for (const engine of [MAIN, WORDS]) {
        const connection = connectionOf(engine);
        const secret = connection.password as string;
        let walked = 0;
        // An iterable that is not an array, whose length is text.
        const iterable = {
          length: `pw ${secret}`,
          *[Symbol.iterator]() {
            walked += 1;
            yield { message: secret };
          },
        };
        // An array whose length trap answers text: Array.isArray holds for it.
        const proxied = new Proxy([], {
          get: (target, key) => (key === "length" ? `pw ${secret}` : Reflect.get(target, key)),
        });
        const answering = (warnings: unknown) =>
          hooksFor(engine, {
            execute: () =>
              Promise.resolve({ results: [source([["alpha", 1]])], warnings, executionTimeMs: 1, pageApplied: false }),
          });

        answering(iterable);
        const refused = await post({ connection, sql: "SELECT 1" });
        expect([refused.status, refused.body.code, refused.body.error]).toEqual([
          500,
          "INTERNAL_ERROR",
          answeredDefect(engine, "/warnings"),
        ]);
        expect(walked).toBe(0);
        expect(JSON.stringify(refused.body)).not.toContain(secret);

        answering(proxied);
        const answered = await post({ connection, sql: "SELECT 1" });
        expect(answered.status).toBe(200);
        // Studio walked no warning, so the client is told of none.
        expect(answered.body.warnings).toBeUndefined();
        expect(JSON.stringify(answered.body)).not.toContain(secret);
        expect(JSON.stringify([warn.mock.calls, error.mock.calls])).not.toContain(secret);
      }
    } finally {
      warn.mockRestore();
      error.mockRestore();
      hooksFor(MAIN);
      hooksFor(WORDS);
    }
  });

  test("an execution time or a row count outside the contract's types is refused at the core as the package's defect, on both paths", async () => {
    const warn = spyOn(logger, "warn").mockImplementation(() => undefined);
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      for (const engine of [MAIN, WORDS]) {
        const connection = connectionOf(engine);
        const secret = connection.password as string;
        const answering = (executionTimeMs: unknown, rowCount?: unknown) =>
          hooksFor(engine, {
            execute: () =>
              Promise.resolve({
                results: [{ ...source([["alpha", 1]]), ...(rowCount === undefined ? {} : { rowCount }) }],
                warnings: [],
                executionTimeMs,
                pageApplied: false,
              }),
          });
        const refusedWith = async (pointer: string) => {
          const refused = await post({ connection, sql: "SELECT 1" });
          expect([refused.status, refused.body.code, refused.body.error]).toEqual([
            500,
            "INTERNAL_ERROR",
            answeredDefect(engine, pointer),
          ]);
          expect(JSON.stringify(refused.body)).not.toContain(secret);
        };

        for (const executionTimeMs of [`pw ${secret}`, Number.NaN, Number.POSITIVE_INFINITY, -1]) {
          answering(executionTimeMs);
          await refusedWith("/executionTimeMs");
        }
        for (const rowCount of [`pw ${secret}`, 1.5, -1, Number.NaN]) {
          answering(1, rowCount);
          await refusedWith("/results/0/rowCount");
        }
        // Vacuity: a zero execution time and a row count of the package's own are answered as they are.
        answering(0, 7);
        const answered = await post({ connection, sql: "SELECT 1" });
        expect([answered.status, answered.body.executionTime, answered.body.rowCount]).toEqual([200, 0, 7]);
        expect(JSON.stringify([warn.mock.calls, error.mock.calls])).not.toContain(secret);
      }
    } finally {
      warn.mockRestore();
      error.mockRestore();
      hooksFor(MAIN);
      hooksFor(WORDS);
    }
  });

  test("the session is opened once per key and reused by the next query", async () => {
    const seen = hooksFor(BARE);
    const connection = connectionOf(BARE);
    for (let run = 0; run < 3; run += 1) {
      expect((await post({ connection, sql: "SELECT 1" })).status).toBe(200);
    }
    expect(names(seen)).toEqual(["open", "execute", "execute", "execute"]);
  });

  test("the package's open and execute contexts carry Studio's version where the build reports one, and none where it reports none", async () => {
    const version = randomUUID();
    const contexts = async (studioVersion: string | undefined) => {
      const seen = hooksFor(BARE);
      const { status } = await withStudioVersion(studioVersion, () =>
        post({ connection: connectionOf(BARE), sql: "SELECT 1" }),
      );
      expect(status).toBe(200);
      expect(names(seen)).toEqual(["open", "execute"]);
      return [seen.calls[0]?.args[0], seen.calls[1]?.args[2]] as Record<string, unknown>[];
    };

    const reported = await contexts(version);
    const unreported = await contexts(undefined);

    expect(reported.map((ctx) => ctx.studioVersion)).toEqual([version, version]);
    expect(unreported.map((ctx) => Object.hasOwn(ctx, "studioVersion"))).toEqual([false, false]);
  });

  test("a refused package's engine and an unknown type answer as the server catalog answers them", async () => {
    forgetServerCatalog();
    installServerCatalog({
      engines: new Map([...composeServerCatalog([], [], STUDIO_GRANT_REGISTER).engines, ...engines]),
      unavailable: new Map([["acmeqgone", Object.freeze(["PROVIDER_LOAD_FAILED"])]]),
      unloadedFieldClasses: new Map(),
      notInUse: new Map(),
    });
    const gone = await post({ connection: connectionOf("acmeqgone"), sql: "SELECT 1" });
    expect([gone.status, gone.body.code]).toEqual([503, "PROVIDER_UNAVAILABLE"]);
    expect(String(gone.body.error)).toContain("(PROVIDER_LOAD_FAILED)");
    const unknown = await post({ connection: connectionOf("acmeqnone"), sql: "SELECT 1" });
    expect([unknown.status, unknown.body.code]).toEqual([400, "PROVIDER_UNKNOWN"]);
  });
});

describe("POST /api/db/query asks a provider package's engine for a plan", () => {
  /** The requests `seen`'s execute was sent. */
  const executeRequests = (seen: Seen) =>
    seen.calls.filter(({ name }) => name === "execute").map(({ args }) => args[1]);

  /** The statement the planted statement function builds of `sql`, in every mode. */
  const planOf = (sql: string) => `EXPLAIN ${sql}`;

  /** The plan the planted renderer draws from `rows`, as the response carries them. */
  const drawnPlan = (rows: unknown) => ({ root: { label: "Planted plan", children: [] }, raw: rows });

  /** The plan Studio's neutral row drawing draws from `rows`, for an engine that names no renderer. */
  const rowsPlan = (rows: unknown) => drawPlanRows(rows);

  test("a package engine's plan is the statement its declared function builds, sent through execute", async () => {
    for (const engine of [PLAN, PLAN_PAGED]) {
      for (const mode of ["estimate", "analyze"] as const) {
        const seen = hooksFor(engine);
        for (const list of [gates, runs]) list.length = 0;
        recordedEvents.length = 0;
        const queryId = `q-${randomUUID()}`;
        const { status, body } = await post({
          connection: connectionOf(engine),
          sql: "SELECT * FROM t",
          explain: { mode },
          queryId,
        });
        expect([engine, mode, status]).toEqual([engine, mode, 200]);
        // The built statement as built, every row as its page, and nothing else of a page.
        expect(executeRequests(seen)).toEqual([
          { statement: planOf("SELECT * FROM t"), page: { unlimited: true }, runId: queryId },
        ]);
        expect(body.rows).toEqual([
          { key: "alpha", value: 1 },
          { key: "beta", value: "two" },
        ]);
        // The plan drawn on the server from those rows by the engine's renderer, and no format named beside it.
        expect(body.plan).toEqual(drawnPlan(body.rows));
        expect("explainFormat" in body).toBe(false);
        expect(body.pagination).toMatchObject({ hasMore: false, offset: 0 });
        // The gate was asked once and answered the run, with no confirmation.
        expect([gates, runs, body.confirmation]).toEqual([[engine], ["session"], undefined]);
        // The event names the text submitted and the mode, never the built statement.
        expect(recordedEvents.map(({ statement, explain }) => [statement, explain])).toEqual([
          ["SELECT * FROM t", mode],
        ]);
      }
    }

    // Bound params ride with the built statement unchanged.
    const bound = hooksFor(PLAN);
    const withParams = await post({
      connection: connectionOf(PLAN),
      sql: "SELECT * FROM t WHERE k = $1",
      params: ["alpha"],
      explain: { mode: "estimate" },
    });
    expect(withParams.status).toBe(200);
    expect(executeRequests(bound)).toEqual([
      {
        statement: planOf("SELECT * FROM t WHERE k = $1"),
        page: { unlimited: true },
        params: ["alpha"],
      },
    ]);

    // A text that leads with neither SELECT nor WITH is declined before the open, and nothing is sent.
    for (const engine of [PLAN, PLAN_PAGED]) {
      const seen = hooksFor(engine);
      const refused = await post({
        connection: connectionOf(engine),
        sql: "DELETE FROM t",
        explain: { mode: "analyze" },
      });
      expect([refused.status, refused.body]).toEqual([
        400,
        { error: "Only SELECT statements can be explained", code: "PLAN_DECLINED", reason: null },
      ]);
      expect(names(seen)).toEqual([]);
    }

    // A Load More and an unbounded page on the host-paged engine are still written by Studio: only a plan is composed.
    const paged = hooksFor(PLAN_PAGED);
    await post({ connection: connectionOf(PLAN_PAGED), sql: "SELECT * FROM t", options: { limit: 2 } });
    await post({ connection: connectionOf(PLAN_PAGED), sql: "SELECT * FROM t", options: { unlimited: true } });
    expect(executeRequests(paged)).toEqual([
      { statement: "SELECT * FROM t LIMIT 3", page: { unlimited: true } },
      { statement: "SELECT * FROM t LIMIT 100001", page: { unlimited: true } },
    ]);
  });

  test("an explain is built in the format the session stated at open, and a session that withdrew Explain is refused", async () => {
    const grammar = engines.get(PLAN_MEASURED)?.statementGrammar;
    if (grammar === undefined || grammar === null) throw new Error("the engine holds no grammar");
    const opening = (explain: string | null) => {
      const seen = hooksFor(PLAN_MEASURED);
      const hooks = { calls: seen.calls };
      const recorded =
        (name: keyof typeof PLANTED_PLAN_FUNCTIONS) =>
        (...args: unknown[]) => {
          hooks.calls.push({ name, args });
          return Reflect.apply(PLANTED_PLAN_FUNCTIONS[name], undefined, args);
        };
      setHooks(PLAN_MEASURED, {
        plantedPlanStatement: recorded("plantedPlanStatement"),
        plantedPlanRender: recorded("plantedPlanRender"),
        open: () => {
          hooks.calls.push({ name: "open", args: [] });
          return Promise.resolve({ handle: { session: randomUUID() }, refine: { explain } });
        },
        close: () => Promise.resolve(),
        health: () => Promise.resolve({}),
        execute: (...args: unknown[]) => {
          hooks.calls.push({ name: "execute", args });
          return Promise.resolve({
            results: [source([["alpha", 1]])],
            warnings: [],
            executionTimeMs: 1,
            pageApplied: false,
          });
        },
      });
      return seen;
    };

    const measured = opening(ALTERNATIVE_PLAN_FORMAT);
    const { status, body } = await post({
      connection: connectionOf(PLAN_MEASURED),
      sql: "SELECT * FROM t",
      explain: { mode: "analyze" },
    });
    expect(status).toBe(200);
    // Drawn in the format the session stated, which the response no longer names.
    expect(body.plan).toEqual(drawnPlan(body.rows));
    expect("explainFormat" in body).toBe(false);
    expect(executeRequests(measured).map((request) => (request as { statement: string }).statement)).toEqual([
      planOf("SELECT * FROM t"),
    ]);
    // A session that states an alternative format is handed that format: the statement function and the renderer are
    // each called with it, the statement with the mode and the engine record's grammar.
    const planCalls = measured.calls.filter(({ name }) => name.startsWith("plantedPlan"));
    expect(planCalls).toEqual([
      { name: "plantedPlanStatement", args: [ALTERNATIVE_PLAN_FORMAT, "SELECT * FROM t", "analyze", grammar] },
      { name: "plantedPlanRender", args: [ALTERNATIVE_PLAN_FORMAT, body.rows] },
    ]);

    const withdrawn = opening(null);
    const refused = await post({
      connection: connectionOf(PLAN_MEASURED),
      sql: "SELECT * FROM t",
      explain: { mode: "analyze" },
    });
    expect([refused.status, refused.body.error]).toEqual([400, "This server does not support EXPLAIN"]);
    expect(executeRequests(withdrawn)).toEqual([]);
    hooksFor(PLAN_MEASURED);
  });

  test("a plan-by-request format sends the editor's statement with plan to a session that honours it", async () => {
    for (const mode of ["estimate", "analyze"] as const) {
      const seen = hooksFor(PLAN_REQUEST);
      const queryId = `q-${randomUUID()}`;
      const { status, body } = await post({
        connection: connectionOf(PLAN_REQUEST),
        sql: "SELECT * FROM t",
        explain: { mode },
        queryId,
      });
      expect([mode, status]).toEqual([mode, 200]);
      // The editor's statement itself, every row as its page, and plan beside it.
      expect(executeRequests(seen)).toEqual([
        { statement: "SELECT * FROM t", page: { unlimited: true }, runId: queryId, plan: true },
      ]);
      expect(body.rows).toEqual([
        { key: "alpha", value: 1 },
        { key: "beta", value: "two" },
      ]);
      // No renderer named: the rows are drawn by Studio's neutral row drawing.
      expect(body.plan).toEqual(rowsPlan(body.rows));
      expect("explainFormat" in body).toBe(false);
    }
  });

  test("an explain of an engine whose plan is asked by request and which states no SQL text is counted by no grammar and answered by its run gate", async () => {
    // Its row leaves the claim that Studio reads its text as SQL at true, and it states no grammar to count a statement
    // under, so its run gate asks about every statement: the explain is refused by name, nothing sent, never a 500.
    const seen = hooksFor(PLAN_REQUEST_LANGUAGE);
    for (const mode of ["estimate", "analyze"] as const) {
      const { status, body } = await post({
        connection: connectionOf(PLAN_REQUEST_LANGUAGE),
        sql: "SELECT * FROM t; SELECT 2",
        explain: { mode },
      });
      expect([mode, status, body.error]).toEqual([mode, 400, PLAN_BY_REQUEST_REFUSAL]);
    }
    expect(executeRequests(seen)).toEqual([]);
  });

  test("a plan asked by request is sent only for a statement the run gate runs without asking, so a package that ignores plan never runs one it would confirm or refuse", async () => {
    // The planted package ignores plan: it records every statement it is sent as one it ran.
    const ran: string[] = [];
    hooksFor(PLAN_REQUEST, {
      execute: (_handle, request) => {
        ran.push((request as { statement: string }).statement);
        return Promise.resolve({
          results: [source([["alpha", 1]])],
          warnings: [],
          executionTimeMs: 1,
          pageApplied: false,
        });
      },
    });
    for (const confirmation of [undefined, "ask"]) {
      for (const mode of ["estimate", "analyze"] as const) {
        for (const connection of [
          connectionOf(PLAN_REQUEST),
          connectionOf(PLAN_REQUEST, { environment: "production" }),
        ]) {
          const refused = await post({
            connection,
            sql: "DELETE FROM t",
            explain: { mode },
            ...(confirmation === undefined ? {} : { confirmation }),
          });
          expect([refused.status, refused.body.error, refused.body.confirmation]).toEqual([
            400,
            PLAN_BY_REQUEST_REFUSAL,
            undefined,
          ]);
        }
      }
    }
    expect(ran).toEqual([]);
    expect(
      (await post({ connection: connectionOf(PLAN_REQUEST), sql: "SELECT 1", explain: { mode: "estimate" } })).status,
    ).toBe(200);
    expect(ran).toEqual(["SELECT 1"]);
    hooksFor(PLAN_REQUEST);
  });

  test("an engine stating that it runs nothing it plans is asked the plan of a write too, with no confirmation", async () => {
    for (const environment of [undefined, "production"]) {
      const seen = hooksFor(PLAN_UNRUN);
      const queryId = `q-${randomUUID()}`;
      const { status } = await post({
        connection: connectionOf(PLAN_UNRUN, environment === undefined ? {} : { environment }),
        sql: "DELETE FROM t",
        explain: { mode: "estimate" },
        queryId,
      });
      expect([environment, status]).toEqual([environment, 200]);
      expect(executeRequests(seen)).toEqual([
        { statement: "DELETE FROM t", page: { unlimited: true }, runId: queryId, plan: true },
      ]);
    }
  });

  test("a package engine's plan request is refused by name where its record offers none", async () => {
    for (const engine of [PLAN_UNREVIEWED, PLAN_NOT_SQL, PLAN_UNHONOURED, PLAN_READ_ONLY]) {
      const seen = hooksFor(engine);
      const { status, body } = await post({
        connection: connectionOf(engine),
        sql: "SELECT 1",
        explain: { mode: "estimate" },
      });
      expect([engine, status, body.code, body.outcome]).toEqual([engine, 400, "FACET_NOT_OFFERED", "not-sent"]);
      if (engine !== PLAN_READ_ONLY) {
        expect(body.error).toBe(
          "This connection's engine does not offer the request field explain in this LibreDB Studio, so Studio opened nothing.",
        );
      }
      expect(names(seen)).toEqual([]);
    }
  });

  test("an explain of more than one statement is refused under the package engine's own grammar and the text Studio grants it, before any open", async () => {
    expect(engines.get(PLAN_GRANTED)?.grants.readsSqlText).toBe(true);
    for (const engine of [PLAN, PLAN_GRANTED]) {
      for (const mode of ["estimate", "analyze"] as const) {
        for (const sql of ["SELECT 1; DELETE FROM t", "SELECT 'a; DELETE FROM t", "SELECT 1 -- note\rDELETE FROM t"]) {
          const seen = hooksFor(engine);
          const { status, body } = await post({ connection: connectionOf(engine), sql, explain: { mode } });
          expect([engine, mode, sql, status, body.error]).toEqual([
            engine,
            mode,
            sql,
            400,
            "Only a single statement can be explained",
          ]);
          expect(names(seen)).toEqual([]);
        }
      }
      // A note after the final semicolon is no second statement.
      const seen = hooksFor(engine);
      const noted = await post({
        connection: connectionOf(engine),
        sql: "SELECT 1; -- note",
        explain: { mode: "estimate" },
      });
      expect([engine, noted.status]).toEqual([engine, 200]);
      expect(executeRequests(seen)).toEqual([{ statement: planOf("SELECT 1; -- note"), page: { unlimited: true } }]);
    }

    // One statement where block comments nest, two where they are flat: each engine is counted under its own grammar.
    const nested = "SELECT 1 /* a /* b */ ; c */";
    const nesting = hooksFor(PLAN_NESTING);
    const one = await post({ connection: connectionOf(PLAN_NESTING), sql: nested, explain: { mode: "estimate" } });
    expect(one.status).toBe(200);
    expect(executeRequests(nesting)).toEqual([{ statement: planOf(nested), page: { unlimited: true } }]);
    const flat = hooksFor(PLAN);
    const two = await post({ connection: connectionOf(PLAN), sql: nested, explain: { mode: "estimate" } });
    expect([two.status, two.body.error]).toEqual([400, "Only a single statement can be explained"]);
    expect(names(flat)).toEqual([]);
  });

  test("a package engine's plan is built under its own grammar, so a write a flat reading hides behind a nested comment is refused", async () => {
    // Under the nesting grammar the whole comment ends at the second `*/` and the statement is the DELETE;
    // a flat reading ends it at the first and would see a SELECT, which the analyze form would run.
    const hidden = "/* a /* b */ SELECT 1 */ DELETE FROM t";
    for (const mode of ["estimate", "analyze"] as const) {
      const seen = hooksFor(PLAN_NESTING);
      const { status, body } = await post({ connection: connectionOf(PLAN_NESTING), sql: hidden, explain: { mode } });
      expect([mode, status, body.error, body.code]).toEqual([
        mode,
        400,
        "Only SELECT statements can be explained",
        "PLAN_DECLINED",
      ]);
      expect(names(seen)).toEqual([]);
    }
  });

  test("a statement the engine's function declines is answered 400 PLAN_DECLINED with its sentence, and nothing is sent", async () => {
    // The function declines a text that passes the screen, and words why, or says nothing.
    const sentence = `declined ${randomUUID()}`;
    for (const [declined, reason] of [
      [sentence, sentence],
      [null, null],
    ] as const) {
      for (const mode of ["estimate", "analyze"] as const) {
        const seen = hooksFor(PLAN, { plan: { plantedPlanStatement: () => ({ declined }) } });
        const { status, body } = await post({ connection: connectionOf(PLAN), sql: "SELECT 1", explain: { mode } });
        expect([mode, status, body]).toEqual([
          mode,
          400,
          { error: reason ?? "Only SELECT statements can be explained", code: "PLAN_DECLINED", reason },
        ]);
        expect(executeRequests(seen)).toEqual([]);
      }
    }
    hooksFor(PLAN);
  });

  /** A planted statement function that cuts the statement's trailing comment, so it is not the statement behind a prefix. */
  const cutsTrailingComment = (_format: unknown, statement: unknown) => ({
    statement: `EXPLAIN ${String(statement).replace(/\s*--[^\n]*$/, "")}`,
  });

  test("an explain that binds params is declined where the plan statement is not the statement behind a prefix, and nothing is sent", async () => {
    for (const mode of ["estimate", "analyze"] as const) {
      const seen = hooksFor(PLAN, { plan: { plantedPlanStatement: cutsTrailingComment } });
      const { status, body } = await post({
        connection: connectionOf(PLAN),
        sql: "SELECT * FROM t WHERE k = $1 -- note",
        params: ["alpha"],
        explain: { mode },
      });
      const sentence =
        "A statement with bound values is explained only where the engine's plan statement is that statement behind a prefix.";
      expect([mode, status, body]).toEqual([mode, 400, { error: sentence, code: "PLAN_DECLINED", reason: sentence }]);
      expect(executeRequests(seen)).toEqual([]);
    }
    hooksFor(PLAN);
  });

  test("a plan statement that rewrites the statement is sent as built for a request that binds no params", async () => {
    const seen = hooksFor(PLAN, { plan: { plantedPlanStatement: cutsTrailingComment } });
    const { status } = await post({
      connection: connectionOf(PLAN),
      sql: "SELECT * FROM t -- note",
      explain: { mode: "estimate" },
    });
    expect(status).toBe(200);
    expect(executeRequests(seen)).toEqual([{ statement: "EXPLAIN SELECT * FROM t", page: { unlimited: true } }]);
    hooksFor(PLAN);
  });

  test("a built statement that is two statements, leads with another word, or adds more than 256 bytes to the statement, ends the request and sends nothing, as does a function that throws", async () => {
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      const answers: [string, () => unknown][] = [
        ["two statements", () => ({ statement: "EXPLAIN SELECT 1; DELETE FROM t" })],
        ["another word", () => ({ statement: "DELETE FROM t" })],
        ["more than the bound", () => ({ statement: `EXPLAIN SELECT 1 ${"-- padding\n".repeat(30)}` })],
        [
          "a throw",
          () => {
            throw new Error(`planted ${randomUUID()}`);
          },
        ],
        [
          "a composed SQL reason code",
          () => {
            throw Object.assign(new Error("planted"), { reasonCode: "INVALID_STATEMENT" });
          },
        ],
      ];
      for (const [label, answer] of answers) {
        const seen = hooksFor(PLAN, { plan: { plantedPlanStatement: answer } });
        const { status } = await post({
          connection: connectionOf(PLAN),
          sql: "SELECT 1",
          explain: { mode: "estimate" },
        });
        expect([label, status]).toEqual([label, 500]);
        expect([label, executeRequests(seen)]).toEqual([label, []]);
      }
    } finally {
      error.mockRestore();
      hooksFor(PLAN);
    }
  });

  test("a renderer that fails answers the rows and no plan", async () => {
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      for (const answer of [
        () => {
          throw new Error(`planted ${randomUUID()}`);
        },
        () => ({ root: { label: "no children" }, raw: [] }),
      ]) {
        hooksFor(PLAN, { plan: { plantedPlanRender: answer } });
        const { status, body } = await post({
          connection: connectionOf(PLAN),
          sql: "SELECT * FROM t",
          explain: { mode: "estimate" },
        });
        expect(status).toBe(200);
        expect(body.rows).toEqual([
          { key: "alpha", value: 1 },
          { key: "beta", value: "two" },
        ]);
        expect(body.plan).toBeNull();
      }
    } finally {
      error.mockRestore();
      hooksFor(PLAN);
    }
  });
});

describe("POST /api/db/query runs a key tab's statement in the numbered database it names on a package engine", () => {
  /** The seed id of the operator's entry of NUMBERED, offered to the admin role alone. */
  const SEED = "keysnumbered";
  const seeds = scratchDirectory("studio-query-package-seed-");
  const saved = process.env.SEED_CONFIG_PATH;
  /** The operator's entry as its seed file states it, each secret generated here. */
  const entry = {
    id: SEED,
    name: "Numbered keys",
    type: NUMBERED,
    host: "kv.local",
    port: 7001,
    user: "reader",
    password: randomUUID(),
    database: "0",
    roles: ["admin"],
  };

  beforeAll(() => {
    const file = path.join(seeds, "seed-connections.json");
    writeFileSync(file, JSON.stringify({ version: "1", connections: [entry] }));
    process.env.SEED_CONFIG_PATH = file;
    resetCache();
  });
  afterAll(() => {
    if (saved === undefined) delete process.env.SEED_CONFIG_PATH;
    else process.env.SEED_CONFIG_PATH = saved;
    resetCache();
    removeScratch(seeds);
  });
  beforeEach(() => {
    principal.role = "admin";
  });

  /** The connections each open of `seen` was handed. */
  const openedConnections = (seen: Seen) =>
    seen.calls.filter(({ name }) => name === "open").map(({ args }) => (args[0] as OpenContext).connection);

  test("a key tab's database reaches the package's open as the operator's entry with that database alone changed", async () => {
    const seen = hooksFor(NUMBERED);
    for (const list of [opens, gates, runs]) list.length = 0;
    const { status, body } = await post({ connectionId: `seed:${SEED}`, sql: "GET app:1", database: 3 });
    expect([status, body.rowCount]).toEqual([200, 2]);
    expect(names(seen)).toEqual(["open", "execute"]);
    // The statement ran on the session that open answered.
    expect([opens, gates, runs]).toEqual([[NUMBERED], [NUMBERED], ["session"]]);
    expect(openedConnections(seen)).toEqual([
      { host: entry.host, port: entry.port, user: entry.user, password: entry.password, database: "3" },
    ]);
    // A run that names no database opens the operator's entry as it is, a session of its own.
    expect((await post({ connectionId: `seed:${SEED}`, sql: "GET app:1" })).status).toBe(200);
    expect(openedConnections(seen).map(({ database }) => database)).toEqual(["3", entry.database]);
  });

  test("a seed id beside inline fields keeps the operator's entry, with the database applied", async () => {
    const seen = hooksFor(NUMBERED);
    const inline = { ...connectionOf(NUMBERED, { host: "elsewhere.local", database: "9", port: 7999 }) };
    const { status } = await post({ connectionId: `seed:${SEED}`, connection: inline, sql: "GET app:1", database: 5 });
    expect(status).toBe(200);
    expect(openedConnections(seen)).toEqual([
      { host: entry.host, port: entry.port, user: entry.user, password: entry.password, database: "5" },
    ]);
  });

  test("a session that may not open the seed is refused before the field is read", async () => {
    const seen = hooksFor(NUMBERED);
    principal.role = "user";
    for (const fields of [{}, { database: 3 }, { database: -1 }]) {
      const { status, body } = await post({ connectionId: `seed:${SEED}`, sql: "GET app:1", ...fields });
      expect([fields, status, body.error]).toEqual([
        fields,
        403,
        `Access denied: connection "${SEED}" not available for role "user"`,
      ]);
    }
    expect(names(seen)).toEqual([]);
  });

  test("a connection's read-only mode the record does not enforce is refused at the open with the database present", async () => {
    // The seed file refuses such an entry when it is read, so a stored connection never holds one: the open check is
    // met by a caller's own connection, with the number applied to it.
    const seen = hooksFor(NUMBERED);
    expect(engines.get(NUMBERED)?.grants.readOnlyEnforced).toBe(false);
    const connection = connectionOf(NUMBERED, { readOnly: true });
    const { status, body } = await post({ connection, sql: "GET app:1", database: 3 });
    expect([status, body.error]).toEqual([
      400,
      `readOnly: true is refused for ${NUMBERED}: its provider package's engine does not enforce a read-only mode in this LibreDB Studio, so the connection would open able to write. Remove readOnly from the connection, or connect with a database role that cannot write.`,
    ]);
    expect(names(seen)).toEqual([]);
  });

  test("a number that is no database answers its 400 on a package engine that offers the field", async () => {
    const seen = hooksFor(NUMBERED);
    for (const database of [-1, 1.5, "3"]) {
      const { status, body } = await post({ connectionId: `seed:${SEED}`, sql: "GET app:1", database });
      expect([database, status, body]).toEqual([database, 400, { error: '"database" must be a non-negative integer' }]);
    }
    expect(names(seen)).toEqual([]);
  });

  test("a confirmation binds the database the run reaches on a package engine", async () => {
    // No session of an earlier case is reused, so the open the confirmed run makes is seen.
    await clearProviderCache();
    const seen = hooksFor(NUMBERED);
    expect(engines.get(NUMBERED)?.grants.reviewedGrammar).toBe(false);
    const named = { connectionId: `seed:${SEED}`, sql: "GET app:1" };
    const asked = await post({ ...named, database: 3, confirmation: "ask" });
    expect([asked.status, asked.body.code]).toEqual([428, "CONFIRMATION_REQUIRED"]);
    const token = (asked.body.confirmation as { token: string }).token;
    // The token was minted for database 3: database 4 is another connection, and no database the entry's own.
    for (const fields of [{ database: 4 }, {}]) {
      const other = await post({ ...named, ...fields, confirmation: { token } });
      expect([fields, other.status, other.body.code]).toEqual([fields, 400, "CONFIRMATION_INVALID"]);
    }
    expect(names(seen)).toEqual([]);
    const confirmed = await post({ ...named, database: 3, confirmation: { token } });
    expect(confirmed.status).toBe(200);
    expect(openedConnections(seen).map(({ database }) => database)).toEqual(["3"]);
  });
});
