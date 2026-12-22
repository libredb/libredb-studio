/**
 * A statement language's confirmation reader that is its package's own (`reader: "package-function"`), read by the
 * server's run gate (`gateRun`, src/lib/api/run-confirmation.ts) over the engine record's statement language row, which
 * the server catalog's composer binds to the package's function (`readPackageConfirmation`) only where the engine's
 * register row reviewed the language data that names it.
 *
 * - The reader decides the run's verdict: a statement it names an operation of asks, one it names none of runs, and
 *   every failure of the reader asks, never runs and never refuses.
 * - The analysis the analyze route composes (the row's refusal, then `confirmationVerdict`) and the run gate answer one
 *   verdict for every reading.
 * - A reader's refusal is the gate's own step, ahead of the mode and the explain exemption: it is refused on every run
 *   route, in every mode, with or without a token, with the reader's sentence and `STATEMENT_REFUSED`.
 * - The reader binds only under the language data its row reviewed; otherwise it is never called and every statement
 *   asks.
 *
 * Engines are planted (`acme<case>` ids, tests/helpers/planted-confirmation-readers.ts); every marker is generated at
 * run time.
 */
// oxlint-disable no-await-in-loop -- each run is gated after the one before, so a case reads each run's log lines alone.
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { ConfirmationReading, ProviderFunction } from "@libredb/provider-sdk/calls";
import { ApiErrorCode } from "@/lib/api/error-codes";
import { gateRun, type RunGateDecision, type RunGateRequest } from "@/lib/api/run-confirmation";
import {
  forgetUsedRunConfirmations,
  type RunConfirmationRoute,
  runConfirmationIssuerForProcess,
  runConfirmationIssuerForSession,
} from "@/lib/api/run-confirmation-token";
import type { EngineConnection, EngineRecord } from "@/lib/db/server-catalog";
import { rowRefusal } from "@/lib/db/statement-language-row";
import { confirmationVerdict } from "@/lib/editor/statement-analysis";
import { logger } from "@/lib/logger";
import { readingOfRecord } from "@/lib/sql/dangerous-query";
import {
  confirmationCatalog,
  DROP_CONFIRMATION,
  namingDrop,
  type PlantedConfirmationRow,
} from "../../../helpers/planted-confirmation-readers";
import { answering } from "../../../helpers/planted-redaction-readers";
import { counting } from "../../../helpers/planted-request-readers";
import { throwing } from "../../../helpers/planted-seed-checks";

const NOW = Date.UTC(2026, 11, 2, 12, 0, 0);
const clock = () => NOW;

const ROUTES: readonly RunConfirmationRoute[] = [
  "query",
  "multi-query",
  "transaction",
  "vscode/query/run",
  "schema-migration",
];

/** The line a failed confirmation reader is logged under. */
const FAILURE_LINE =
  "[confirmation] A provider package's confirmation reader failed, so Studio asks for a confirmation of the statement.";

let planted = 0;

/** The record of a planted engine whose package exports `reader` as its confirmation reader. */
function plantedRecord(
  reader: ProviderFunction,
  options: Parameters<typeof confirmationCatalog>[2] = {},
): EngineRecord {
  planted += 1;
  return confirmationCatalog(`acmegatereader${planted}`, reader, options).record;
}

/** A connection of `record`'s engine named `name`, in `environment` where one is given. */
function connectionOf(record: EngineRecord, name = "Keys", environment?: "production"): EngineConnection {
  return {
    id: `conn-${record.id}`,
    name,
    type: record.id,
    host: "keys.internal",
    port: 2379,
    createdAt: new Date(0),
    ...(environment === undefined ? {} : { environment }),
  } as EngineConnection;
}

/** A run request of `sql` on a connection of `record`'s engine, changed by `overrides`. */
function request(record: EngineRecord, sql: string, overrides: Partial<RunGateRequest> = {}): RunGateRequest {
  return {
    route: "query",
    issuer: runConfirmationIssuerForSession({ username: "alice", role: "user", iat: 1_700_000_000 }),
    connection: connectionOf(record),
    engine: record,
    catalog: undefined,
    sql,
    params: undefined,
    confirmation: "ask",
    explain: false,
    ...overrides,
  };
}

/** What the gate answered, as its kind and status alone. */
function outcome(decision: RunGateDecision): string {
  return decision.kind === "run" ? "run" : String(decision.status);
}

describe("control 3.47: a package language's confirmation reader at the server's run gate", () => {
  const original = process.env.LIBREDB_RUN_CONFIRMATION;
  let warn: ReturnType<typeof spyOn>;
  let error: ReturnType<typeof spyOn>;

  beforeEach(() => {
    delete process.env.LIBREDB_RUN_CONFIRMATION;
    forgetUsedRunConfirmations();
    warn = spyOn(logger, "warn").mockImplementation(() => {});
    error = spyOn(logger, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    warn.mockRestore();
    error.mockRestore();
    if (original === undefined) delete process.env.LIBREDB_RUN_CONFIRMATION;
    else process.env.LIBREDB_RUN_CONFIRMATION = original;
  });

  test("a package language's reader decides the run's verdict on the server, and a throw reads as confirm", async () => {
    const counted = counting(namingDrop as ProviderFunction);
    const record = plantedRecord(counted.reader as ProviderFunction);
    const drop = `drop ${randomUUID()}`;
    const read = `read ${randomUUID()}`;

    const asked = await gateRun(request(record, drop), clock);
    expect(outcome(asked)).toBe("428");
    if (asked.kind !== "answer") throw new Error("the drop was not asked");
    expect(asked.body.code).toBe(ApiErrorCode.CONFIRMATION_REQUIRED);
    expect(asked.body.confirmation).toMatchObject({ unreadable: false, typedConfirmation: null });
    expect(await gateRun(request(record, read), clock)).toEqual({ kind: "run", unconfirmed: false });
    // Called once per run, with `this` undefined and the statement alone.
    expect(counted.calls).toEqual([
      { self: undefined, args: [drop] },
      { self: undefined, args: [read] },
    ]);
    expect(error).not.toHaveBeenCalled();

    // A reader that throws: the statement asks, a read among them, and one line names the failure.
    const marker = randomUUID();
    const thrown = plantedRecord(throwing(new Error(marker)) as ProviderFunction);
    const answer = await gateRun(request(thrown, `read ${marker}`), clock);
    expect(outcome(answer)).toBe("428");
    expect(error.mock.calls).toEqual([
      [FAILURE_LINE, { engine: thrown.id, slot: "/statementLanguageData/confirmation/function", kind: "threw" }],
    ]);
    expect(JSON.stringify([error.mock.calls, answer])).not.toContain(marker);
  });

  test("the analysis and the run gate answer one verdict for every reading, byte for byte", async () => {
    const readings: Record<string, ConfirmationReading> = {
      "drop one": { kind: "operations", operations: ["drop"] },
      "read one": { kind: "operations", operations: [] },
      "drop prefix": { kind: "operations", operations: ["drop"], typed: { type: "text", text: "prefix/" } },
      "drop all": { kind: "operations", operations: ["drop"], typed: { type: "connection-name", targets: ["a", "b"] } },
      "drop none": { kind: "operations", operations: ["drop"], typed: { type: "connection-name", targets: [] } },
      "two\nlines": { kind: "refusal", sentence: `Send one statement per run ${randomUUID()}.` },
      "??": { kind: "unreadable" },
    };
    const reader = (text: string): ConfirmationReading => {
      const reading = readings[text];
      if (reading === undefined) throw new Error(`no reading planted for ${text}`);
      return reading;
    };
    const record = plantedRecord(reader as ProviderFunction);
    const reading = readingOfRecord(record);
    for (const environment of [undefined, "production"] as const) {
      const connection = connectionOf(record, "Keys", environment);
      for (const text of Object.keys(readings)) {
        // The analysis: the row's refusal first, then the one verdict function, as analyzeStatement composes them.
        const refusal = rowRefusal(reading.row, text);
        const analysed =
          refusal === undefined
            ? confirmationVerdict(text, reading, "Keys", environment)
            : { decision: "refuse", refusal };
        const gated = await gateRun(request(record, text, { connection }), clock);
        let answered: unknown;
        if (gated.kind === "run") answered = { decision: "run" };
        else if (gated.status === 400) answered = { decision: "refuse", refusal: gated.body.error };
        else {
          const { unreadable, typedConfirmation } = gated.body.confirmation ?? {};
          answered = { decision: "confirm", unreadable, typedConfirmation };
        }
        expect({ text, environment, answer: JSON.stringify(answered) }).toEqual({
          text,
          environment,
          answer: JSON.stringify(analysed),
        });
      }
    }
    // Vacuity: each decision is among the answers, the typed ask of each kind included.
    const decisions = Object.keys(readings).map((text) => confirmationVerdict(text, reading, "Keys").decision);
    expect(new Set(decisions)).toEqual(new Set(["run", "confirm"]));
    expect(rowRefusal(reading.row, "two\nlines")).toBe((readings["two\nlines"] as { sentence: string }).sentence);
    expect(confirmationVerdict("drop prefix", reading, "Keys")).toEqual({
      decision: "confirm",
      unreadable: false,
      typedConfirmation: { type: "text", expected: "prefix/" },
    });
  });

  test("each failure of the reader asks, on every route and in both modes", async () => {
    const marker = randomUUID();
    const failures: [string, ProviderFunction][] = [
      ["an Error", throwing(new Error(marker))],
      ["a text thrown", throwing(marker)],
      ["a composed SQL reason code", throwing(Object.assign(new Error(marker), { reasonCode: "INVALID_STATEMENT" }))],
      ["a number", answering(42) as ProviderFunction],
      ["null", answering(null) as ProviderFunction],
      ["undefined", answering(undefined) as ProviderFunction],
      ["a list", answering([{ kind: "unreadable" }]) as ProviderFunction],
      ["a String object", answering(new String(marker)) as ProviderFunction],
      ["a proxy", answering(new Proxy({ kind: "operations", operations: [] }, {})) as ProviderFunction],
      ["a resolved promise", answering(Promise.resolve({ kind: "operations", operations: [] })) as ProviderFunction],
      ["an unknown kind", answering({ kind: marker }) as ProviderFunction],
      ["an extra key", answering({ kind: "operations", operations: [], note: marker }) as ProviderFunction],
      ["an undeclared operation", answering({ kind: "operations", operations: ["truncate"] }) as ProviderFunction],
      ["a repeated operation", answering({ kind: "operations", operations: ["drop", "drop"] }) as ProviderFunction],
      ["an empty sentence", answering({ kind: "refusal", sentence: "" }) as ProviderFunction],
      ["a sentence holding a line feed", answering({ kind: "refusal", sentence: `a\n${marker}` }) as ProviderFunction],
    ];
    for (const [name, reader] of failures) {
      const record = plantedRecord(reader);
      for (const mode of ["advisory", "required"]) {
        process.env.LIBREDB_RUN_CONFIRMATION = mode;
        for (const route of ROUTES) {
          error.mockClear();
          const issuer =
            route === "vscode/query/run"
              ? runConfirmationIssuerForProcess("vscode-extension")
              : runConfirmationIssuerForSession({ username: "alice", role: "user", iat: 1_700_000_000 });
          // A text of its own for each run: the row keeps its last reading, so a repeated text is not read again.
          const answer = await gateRun(request(record, `read ${marker} ${mode} ${route}`, { route, issuer }), clock);
          expect({ name, mode, route, outcome: outcome(answer) }).toEqual({ name, mode, route, outcome: "428" });
          const logged = error.mock.calls.map((call: unknown[]) => call[0]);
          expect({ name, logged }).toEqual({ name, logged: [FAILURE_LINE] });
          expect(JSON.stringify([error.mock.calls, answer])).not.toContain(marker);
        }
      }
    }
  });

  test("a reader's refusal is refused in every mode, with or without a token, and never spared", async () => {
    const sentence = `Send one statement per run, ${randomUUID()}.`;
    const counted = counting(((text: string): ConfirmationReading =>
      text.includes("\n") ? { kind: "refusal", sentence } : namingDrop(text)) as ProviderFunction);
    const record = plantedRecord(counted.reader as ProviderFunction);
    const refused: RunGateDecision = {
      kind: "answer",
      status: 400,
      body: { error: sentence, code: ApiErrorCode.STATEMENT_REFUSED },
    };
    // A token minted for another statement of the same connection.
    const minted = await gateRun(request(record, "drop other"), clock);
    if (minted.kind !== "answer" || minted.body.confirmation === undefined) throw new Error("no token was minted");
    const token = minted.body.confirmation.token;

    for (const mode of ["advisory", "required"]) {
      process.env.LIBREDB_RUN_CONFIRMATION = mode;
      for (const environment of [undefined, "production"] as const) {
        for (const route of ROUTES) {
          for (const confirmation of [undefined, "ask", { token }, { token, typed: "Keys" }]) {
            for (const explain of [false, "built", "by-request"] as const) {
              const answer = await gateRun(
                request(record, "read a\nread b", {
                  route,
                  confirmation,
                  explain,
                  connection: connectionOf(record, "Keys", environment),
                }),
                clock,
              );
              expect({ mode, environment, route, confirmation, explain, answer }).toEqual({
                mode,
                environment,
                route,
                confirmation,
                explain,
                answer: refused,
              });
            }
          }
        }
      }
    }
    // Advisory mode with no field off production spares an ask, never the reader's refusal.
    process.env.LIBREDB_RUN_CONFIRMATION = "advisory";
    expect(await gateRun(request(record, "drop x", { confirmation: undefined }), clock)).toEqual({
      kind: "run",
      unconfirmed: true,
    });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(error).not.toHaveBeenCalled();
  });

  test("a package reader binds only under the language its row reviewed", async () => {
    for (const row of ["absent", "other-digest", "other-language"] as const satisfies PlantedConfirmationRow[]) {
      const counted = counting(namingDrop as ProviderFunction);
      const record = plantedRecord(counted.reader as ProviderFunction, { row });
      expect({ row, reviewed: record.grants.reviewedLanguage }).toEqual({ row, reviewed: false });
      for (const text of ["read x", "drop x", "read a\nread b"]) {
        expect({ row, text, outcome: outcome(await gateRun(request(record, text), clock)) }).toEqual({
          row,
          text,
          outcome: "428",
        });
      }
      expect({ row, calls: counted.calls }).toEqual({ row, calls: [] });
    }
    expect(error).not.toHaveBeenCalled();
  });

  test("a reviewed reader that names no operation runs, and an ungranted decides-alone keeps the SQL reading in front", async () => {
    // The trust boundary, pinned so a later change is a decision: a reviewed reader's empty reading runs the text,
    // whatever it holds.
    const silent = plantedRecord(answering({ kind: "operations", operations: [] }) as ProviderFunction);
    expect(await gateRun(request(silent, "DELETE FROM t"), clock)).toEqual({ kind: "run", unconfirmed: false });

    // With decides-alone ungranted, the SQL reading of the reviewed grammar stays in front: a SQL write asks.
    const backstopped = plantedRecord(answering({ kind: "operations", operations: [] }) as ProviderFunction, {
      confirmation: { ...DROP_CONFIRMATION, decidesAlone: false },
    });
    expect(backstopped.grants.decidesAlone).toBe(false);
    expect(outcome(await gateRun(request(backstopped, "DELETE FROM t"), clock))).toBe("428");
    expect(await gateRun(request(backstopped, "read x"), clock)).toEqual({ kind: "run", unconfirmed: false });
  });
});
