/**
 * A credential of the connection never crosses out of a provider's text on the agent and MCP paths.
 *
 * Core scrubs every error, warning and notice text a provider hands it with the calling connection's own secret-class
 * values and every form `secretForms` derives from them (src/lib/db/operations/provider-text.ts), and withholds a text
 * that holds one whole. This is the cross-path absence matrix: a provider whose engine error, pre-send refusal, profile
 * refusal and warnings each carry one form of the password, and no form anywhere a reader or a model could see it.
 * Each site's own shape (fence, notice, author, status) is held beside its code; the hand-over's is in
 * tests/api/agent/handover.test.ts, and MCP's, on a provider package's engine, in
 * tests/integration/mcp/run-statement-package-engine.test.ts.
 *
 * The password is generated at run time, so no source line holds one.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { foldLedgerEntries } from "@/components/agent/timeline";
import type { AgentLedgerEntry } from "@/lib/agent/run-store";
import { createErrorResponse } from "@/lib/api/errors";
import { ConnectionError, ProviderTextWithheldError, QueryError, RefusedBeforeSendError } from "@/lib/db/errors";
import {
  errorRecord,
  PROVIDER_TEXT_WITHHELD,
  providerTextScrub,
  readObjectEditOutcome,
  readObjectEditPlan,
  readObjectEditRefusal,
  recordedProviderCode,
  scrubKeyScanPage,
  scrubKindCounts,
  scrubMaintenancePreview,
  scrubMaintenanceResult,
  scrubMonitoringData,
  scrubObjectDetail,
  scrubSourceDocument,
  withheldErrorMessage,
  withholdProviderError,
} from "@/lib/db/operations/provider-text";
import type { ObjectEditOutcome, ObjectEditPlan, ObjectSourceDocument } from "@/lib/db/types";
import { secretForms } from "@/lib/db/utils/server-text";
import { logger } from "@/lib/logger";
import type { QueryResult } from "@/lib/types";
import {
  type EvalRun,
  forgetEvalPostgres,
  openEvalRun,
  serveEvalPostgres,
} from "../isolated/fixtures/agent-eval-harness";
import { answersProse, callsTool } from "../isolated/fixtures/agent-scripted-model";
import { pinMcpTestEnvironment, resetMcpTestState } from "../helpers/mcp-fixtures";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";

// The agent's statements run through the host core's read-only execute, so this file installs one for its runs.
beforeAll(() => installHostCore(createHostCore(), "test"));
afterAll(forgetHostCore);
// A run on PostgreSQL reads the record and agent functions of its committed provider package.
beforeAll(serveEvalPostgres);
afterAll(forgetEvalPostgres);

pinMcpTestEnvironment();

const password = `${crypto.randomUUID()}/${crypto.randomUUID().slice(0, 8)}`;
const forms = secretForms([password]);

/** A plan as a build answers it; each case sets the revision it means to drive. */
const EDIT_PLAN: ObjectEditPlan = {
  planVersion: 1,
  planId: "plan-1",
  issuedAt: "2026-09-13T00:00:00.000Z",
  connectionFingerprint: "fingerprint",
  type: "postgres",
  path: ["app", "order_total(integer)"],
  kind: "function",
  partId: "definition",
  strategy: "guarded-atomic-batch",
  unit: {
    medium: "statement",
    steps: [{ text: "SELECT 1", language: "pgsql", segments: [{ from: "provider", text: "SELECT 1" }] }],
  },
  session: [],
  revision: { check: "guarded", token: "xmin:1", basis: "pg_proc.xmin", scope: "server" },
  consequences: [],
};

/** Every line written to the console or the logger while a case runs. */
let written: string[] = [];
const spies: { mockRestore(): void }[] = [];
const runs: EvalRun[] = [];

beforeEach(() => {
  written = [];
  const capture = (...args: unknown[]) => {
    written.push(
      args
        .map((arg) => (arg instanceof Error ? `${arg.name} ${arg.message}\n${arg.stack}` : JSON.stringify(arg)))
        .join(" "),
    );
  };
  for (const method of ["debug", "info", "warn", "error"] as const) {
    spies.push(spyOn(logger, method).mockImplementation(capture));
  }
  for (const method of ["log", "warn", "error"] as const) {
    spies.push(spyOn(console, method).mockImplementation(capture));
  }
});

afterEach(async () => {
  for (const spy of spies.splice(0)) spy.mockRestore();
  await Promise.all(runs.splice(0).map((run) => run.dispose()));
  await resetMcpTestState();
});

function expectNoForm(where: string, text: string): void {
  for (const form of forms) expect(text.includes(form), `${where} holds a form of the password`).toBe(false);
}

describe("control 3.43: on the agent path", () => {
  const scenarios: [string, (form: string) => (sql: string) => Promise<QueryResult>][] = [
    [
      "an engine error",
      (form) => async () => {
        throw new QueryError(`password authentication failed for ${form}`, "postgres");
      },
    ],
    [
      "a refusal before sending",
      (form) => async () => {
        throw new RefusedBeforeSendError(`refused for the login ${form}`, "postgres");
      },
    ],
    [
      "a result's warnings",
      (form) => async () => ({
        rows: [{ n: 1 }],
        fields: ["n"],
        rowCount: 1,
        executionTime: 1,
        warnings: [{ message: `notice from ${form}`, code: form, severity: "WARNING" }],
      }),
    ],
  ];

  test.each(scenarios.flatMap(([label, make]) => forms.map((form) => [label, form, make] as const)))(
    "%s holding %s reaches no prompt, ledger, timeline or log line",
    async (_label, form, make) => {
      const run = await openEvalRun({
        objective: "How many orders are there?",
        answer: make(form),
        connectionFields: { password },
      });
      runs.push(run);

      const drive = await run.drive([
        callsTool("run_read_query", { sql: "SELECT count(*) AS n FROM orders", rationale: "count" }),
        answersProse("Done."),
        answersProse("Done."),
      ]);
      const events = await run.events();
      const entries: AgentLedgerEntry[] = [
        {
          kind: "run-opened",
          atMs: 0,
          runId: run.runId,
          mode: "agent",
          actor: { sessionId: "eval", role: "user" },
          connectionId: run.engine.connection.id,
          objective: "How many orders are there?",
        },
        ...events.map((event) => ({ kind: "event" as const, event })),
      ];

      const prompts = drive.transcripts.join("\n");
      expectNoForm("a prompt", prompts);
      expectNoForm("the ledger", JSON.stringify(events));
      expectNoForm("the timeline", JSON.stringify(foldLedgerEntries(entries)));
      expectNoForm("a log line", written.join("\n"));
      expect(prompts).toContain(PROVIDER_TEXT_WITHHELD);
      if (_label !== "a result's warnings") expect(JSON.stringify(events)).toContain(PROVIDER_TEXT_WITHHELD);
    },
  );
});

// The MCP cases stood a legacy provider in for run_read_query's and inspect_schema's acquisition, and left with
// PostgreSQL's legacy provider (#3177): no legacy engine left serves run_read_query. On a provider package's engine,
// an open or execute failure holding the connection's secret, and a warning holding it as a note, are withheld on MCP
// in tests/integration/mcp/run-statement-package-engine.test.ts.

describe("control 3.43: an error's SQLSTATE", () => {
  test("a credential in an error's SQLSTATE is withheld with the error", () => {
    // A five-character credential shaped as a SQLSTATE, generated at run time: upper-case hex with a digit.
    const shaped =
      `${Math.floor(Math.random() * 10)}${crypto.randomUUID().replace(/-/g, "").slice(0, 4)}`.toUpperCase();
    const scrub = providerTextScrub(
      { id: "c1", name: "Prod", type: "postgres", password: shaped, createdAt: new Date(0) },
      "any",
    );
    const error = new QueryError("relation does not exist", "postgres");
    error.sqlstate = shaped;

    const withheld = withholdProviderError(scrub, error);
    expect(withheld).toBeInstanceOf(ProviderTextWithheldError);
    const record = errorRecord(scrub, error);
    expect(record.sqlState).toBeUndefined();
    expect(JSON.stringify(record)).not.toContain(shaped);
    expect(JSON.stringify(withheld)).not.toContain(shaped);
  });
});

describe("control 3.43: on the editor routes and the connection test", () => {
  test("an error answer that holds the connection's credential in any form secretForms derives keeps its status, code, kind and outcome and holds none of the forms", async () => {
    const scrub = providerTextScrub(
      { id: "c1", name: "Prod", type: "postgres", host: "db.internal", password, createdAt: new Date(0) },
      "any",
    );
    const answers = forms.map((form) => ({
      queryFailure: createErrorResponse(new QueryError(`syntax error near ${form}`, "postgres"), {
        route: "api/db/query",
        scrub,
      }),
      connectFailure: createErrorResponse(new ConnectionError(`could not connect as ${form}`, "postgres"), {
        route: "api/db/test-connection",
        scrub,
      }),
    }));
    const bodies = await Promise.all(
      answers.map(async ({ queryFailure, connectFailure }) => ({
        queryBody: await queryFailure.json(),
        connectBody: await connectFailure.json(),
      })),
    );
    answers.forEach(({ queryFailure, connectFailure }, index) => {
      const { queryBody, connectBody } = bodies[index];
      expect(queryFailure.status).toBe(400);
      expect(queryBody).toMatchObject({ code: "QUERY_ERROR", kind: "query", outcome: "unknown" });
      expectNoForm("a query error answer", JSON.stringify(queryBody));

      expect(connectFailure.status).toBe(503);
      expect(connectBody).toMatchObject({ code: "CONNECTION_ERROR", kind: "connection", retryable: true });
      expectNoForm("a connection error answer", JSON.stringify(connectBody));
    });
    expectNoForm("a log line", written.join("\n"));
  });

  test("a connection test whose password is the user name answers the withheld sentence with its hint and keeps the kind and code", async () => {
    // The password is a word of the server's own sentence, so no part of that sentence is shown, not even masked.
    const user = "postgres";
    const scrub = providerTextScrub(
      { id: "c1", name: "Prod", type: "postgres", host: "db.internal", user, password: user, createdAt: new Date(0) },
      "any",
    );
    const answer = createErrorResponse(
      new ConnectionError(`password authentication failed for user "${user}"`, "postgres"),
      { route: "api/db/test-connection", scrub },
    );
    const body = await answer.json();
    expect(answer.status).toBe(503);
    expect(body).toMatchObject({
      error: withheldErrorMessage("ConnectionError"),
      code: "CONNECTION_ERROR",
      kind: "connection",
      retryable: true,
    });
    expect(body.error).toContain("such as the user name");
    expect(JSON.stringify(body)).not.toContain("authentication failed");
    expect(JSON.stringify(body)).not.toContain("***");
  });
});

describe("control 3.43: on every route that resolves the calling connection", () => {
  test("an object read's sentences that hold the connection's credential in any form secretForms derives are withheld", () => {
    const scrub = providerTextScrub(
      { id: "c1", name: "Prod", type: "postgres", host: "db.internal", password, createdAt: new Date(0) },
      "any",
    );
    for (const form of forms) {
      const counts = scrubKindCounts(
        { scrub, ownWords: "scrubbed", route: "provider-text-scrub" },
        {
          table: { unavailable: `refused for ${form}` },
          view: { count: 4, sampledFrom: `sampled as ${form}` },
        },
      );
      expect(counts).toEqual({
        table: { unavailable: PROVIDER_TEXT_WITHHELD },
        view: { count: 4, sampledFrom: PROVIDER_TEXT_WITHHELD },
      });
      const detail = scrubObjectDetail(
        { scrub, ownWords: "scrubbed", route: "provider-text-scrub" },
        {
          path: ["orders"],
          columns: [],
          indexes: { unavailable: `index read refused for ${form}` },
          foreignKeys: [],
        },
      );
      expect(detail.indexes).toEqual({ unavailable: PROVIDER_TEXT_WITHHELD });
      const document: ObjectSourceDocument = {
        path: ["report"],
        kind: "function",
        parts: [
          { id: "definition", label: "Definition", unavailable: `refused for ${form}` },
          {
            id: "body",
            label: "Body",
            text: "SELECT 1",
            language: "sql",
            form: "partial",
            origin: "stored",
            truncated: { limit: 8, reason: `cut for ${form}` },
            edit: { offered: false, reason: `owned by ${form}` },
          },
        ],
      };
      const source = scrubSourceDocument({ scrub, ownWords: "scrubbed", route: "provider-text-scrub" }, document);
      expectNoForm("an object read's sentences", JSON.stringify([counts, detail, source]));
    }
  });

  test("a success sentence of a monitoring, maintenance, key walk or object edit answer that holds the connection's credential in any form secretForms derives is withheld", () => {
    const scrub = providerTextScrub(
      { id: "c1", name: "Prod", type: "postgres", host: "db.internal", password, createdAt: new Date(0) },
      "any",
    );
    for (const form of forms) {
      const monitoring = scrubMonitoringData(
        { scrub, ownWords: "scrubbed", route: "provider-text" },
        {
          timestamp: new Date(0),
          overview: {
            version: "PostgreSQL 16.1",
            uptime: "1 day",
            maxConnections: 10,
            databaseSize: "1 MB",
            tableCount: 1000,
            tableCountSampledFrom: `sampled by ${form}`,
            indexCount: 0,
            metrics: [{ id: "nodes", label: "Nodes", value: 1, detail: `asked with ${form}` }],
          },
          performance: { cacheHitAdvice: `raise it for ${form}` },
          errors: { slowQueries: `permission denied for ${form}` },
        },
      );
      expect(monitoring.errors).toEqual({ slowQueries: PROVIDER_TEXT_WITHHELD });
      expect(monitoring.overview?.tableCountSampledFrom).toBe(PROVIDER_TEXT_WITHHELD);
      expect(monitoring.overview?.metrics).toEqual([
        { id: "nodes", label: "Nodes", value: 1, detail: PROVIDER_TEXT_WITHHELD },
      ]);
      expect(monitoring.performance).toEqual({ cacheHitAdvice: PROVIDER_TEXT_WITHHELD });
      const result = scrubMaintenanceResult(
        { scrub, ownWords: "scrubbed", route: "provider-text" },
        { success: false, executionTime: 1, message: `refused ${form}` },
      );
      expect(result.message).toBe(PROVIDER_TEXT_WITHHELD);
      const preview = scrubMaintenancePreview(
        { scrub, ownWords: "scrubbed", route: "provider-text" },
        {
          summary: `Loads ${form}`,
          facts: [],
          refusal: `refused ${form}`,
          note: `stale for ${form}`,
        },
      );
      expect(preview).toEqual({
        summary: PROVIDER_TEXT_WITHHELD,
        facts: [],
        refusal: PROVIDER_TEXT_WITHHELD,
        note: PROVIDER_TEXT_WITHHELD,
      });
      const page = scrubKeyScanPage(
        { scrub, ownWords: "scrubbed", route: "provider-text" },
        {
          keys: [],
          cursor: "0",
          total: 0,
          types: {},
          skipped: { count: 1, reason: `skipped for ${form}` },
          readOutcome: { scope: "incomplete", endReason: `ended for ${form}`, provenLoss: [`lost for ${form}`] },
        },
      );
      const words = { scrub, ownWords: "scrubbed", route: "provider-text" } as const;
      const refusal = readObjectEditRefusal(words, {
        refusal: "privilege",
        sentence: `denied ${form}`,
        code: `E${form}`,
        hint: `ask ${form}`,
        at: { within: "none" },
      });
      expect([refusal.sentence, refusal.code, refusal.hint]).toEqual([
        PROVIDER_TEXT_WITHHELD,
        PROVIDER_TEXT_WITHHELD,
        PROVIDER_TEXT_WITHHELD,
      ]);
      const plan = readObjectEditPlan(words, {
        ...EDIT_PLAN,
        revision: { check: "unavailable", reason: `unreadable for ${form}` },
      });
      expect(plan.revision).toEqual({ check: "unavailable", reason: PROVIDER_TEXT_WITHHELD });
      const outcomes = (
        [
          {
            outcome: "refused",
            refusal: { refusal: "guard", sentence: `refused ${form}`, code: form, at: { within: "none" } },
            duration: 1,
          },
          {
            outcome: "conflict",
            conflict: "engine-refused-concurrent",
            sentence: `busy ${form}`,
            code: form,
            duration: 1,
          },
          {
            outcome: "conflict",
            conflict: "object-changed",
            current: { text: "SELECT 2", language: "pgsql", truncated: { limit: 8, reason: `cut ${form}` } },
            duration: 1,
          },
          { outcome: "interrupted", committed: "unknown", sentence: `lost ${form}`, duration: 1 },
          { outcome: "applied", revision: { check: "unavailable", reason: `unreadable ${form}` }, duration: 1 },
          {
            outcome: "applied-with-collateral",
            lost: [{ loses: "destroys-comment", fact: { source: "pg_description", observed: "a comment" } }],
            revision: { check: "unavailable", reason: `unreadable ${form}` },
            duration: 1,
          },
        ] satisfies ObjectEditOutcome[]
      ).map((outcome) => readObjectEditOutcome(words, outcome));
      expect(recordedProviderCode(scrub, form)).toBeUndefined();
      expectNoForm(
        "a success answer's sentences",
        JSON.stringify([monitoring, result, preview, page, refusal, plan, outcomes]),
      );
    }
  });
});
