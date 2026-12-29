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
import type { ConfirmationConnection, ConfirmationReading, ProviderFunction } from "@libredb/provider-sdk/calls";
import { ApiErrorCode } from "@/lib/api/error-codes";
import { gateHttpRun, gateRun, type RunGateDecision, type RunGateRequest } from "@/lib/api/run-confirmation";
import { ASK_AS_RESULT } from "@/lib/api/run-confirmation-result";
import {
  forgetUsedRunConfirmations,
  type RunConfirmationRoute,
  runConfirmationIssuerForSession,
  runConfirmationIssuerForProcess,
} from "@/lib/api/run-confirmation-token";
import type { EngineConnection, EngineRecord } from "@/lib/db/server-catalog";
import { rowRefusal } from "@/lib/db/statement-language-row";
import { confirmationVerdict, statementVerdict } from "@/lib/editor/statement-analysis";
import { logger } from "@/lib/logger";
import { readingOfRecord } from "@/lib/sql/dangerous-query";
import { servingCommittedPackagesWithFunctions } from "../../../helpers/committed-package-catalog";
import { withDeclaredFields } from "../../../helpers/package-catalog";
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
    // Called once per run, with `this` undefined, the statement, and the sanitized empty connection context.
    expect(counted.calls).toEqual([
      { self: undefined, args: [drop, { readOnly: false, fields: {}, withheld: [] }] },
      { self: undefined, args: [read, { readOnly: false, fields: {}, withheld: [] }] },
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

  test("a connection-aware reader receives only granted non-secret connection facts and never leaks cached verdicts across connections", async () => {
    const secret = randomUUID();
    const seen: unknown[][] = [];
    const reader = (...args: unknown[]): ConfirmationReading => {
      seen.push(args);
      const [text, connection] = args as [string, ConfirmationConnection | undefined];
      if (connection === undefined) return namingDrop(text);
      if (connection.readOnly) {
        return {
          kind: "refusal",
          sentence: connection.seedId === undefined ? "Read-only connection." : "Read-only seed.",
        };
      }
      if (connection.withheld.includes("writes")) return namingDrop(text);
      if (connection.fields.writes !== "allow") return { kind: "refusal", sentence: "Writes are not allowed." };
      return namingDrop(text);
    };
    const record = plantedRecord(reader as ProviderFunction, {
      edit: withDeclaredFields([
        { name: "writes", class: "public", cacheKey: true },
        { name: "apiToken", class: "secret", cacheKey: true },
      ]),
      grants: {
        connectionFieldClasses: [{ field: "writes", class: "public" }],
      },
    });
    const base = {
      ...connectionOf(record, "Keys"),
      host: "secret.internal",
      user: "admin",
      password: secret,
      connectionString: `acme://admin:${secret}@secret.internal`,
      apiToken: secret,
      seedId: "forged-seed",
    } as unknown as EngineConnection;
    const restricted = { ...base, writes: "refuse" } as unknown as EngineConnection;
    const writable = { ...base, writes: "allow" } as unknown as EngineConnection;

    // Restricted -> writable -> restricted with the SAME connection id and SAME statement.
    const refused1 = await gateRun(request(record, "drop items", { connection: restricted }), clock);
    expect(refused1).toEqual({
      kind: "answer",
      status: 400,
      body: { error: "Writes are not allowed.", code: ApiErrorCode.STATEMENT_REFUSED },
    });
    const asked = await gateRun(request(record, "drop items", { connection: writable }), clock);
    expect(outcome(asked)).toBe("428");
    const refused2 = await gateRun(request(record, "drop items", { connection: restricted }), clock);
    expect(refused2).toEqual(refused1);

    // Inspect the exact connection context handed to the reader: no secrets, no contract fields, no forged seedId.
    const handed = seen[0]?.[1] as ConfirmationConnection;
    expect(handed).toStrictEqual({
      readOnly: false,
      fields: { writes: "refuse" },
      withheld: ["apiToken"],
    });
    expect(Object.hasOwn(handed, "seedId")).toBe(false);
    expect(JSON.stringify(seen)).not.toContain(secret);
    expect(JSON.stringify(seen)).not.toContain("secret.internal");
    expect(JSON.stringify(seen)).not.toContain("forged-seed");
    expect(JSON.stringify(seen)).not.toContain(base.id);

    // A context-free reading after a restricted reading is independent and still asks.
    expect(statementVerdict("drop items", readingOfRecord(record), "Keys")).toEqual({
      decision: "confirm",
      unreadable: false,
      typedConfirmation: null,
    });
    expect(seen.at(-1)?.length).toBe(1);

    // Refusal overrides mode, tokens, ask-as-result, alwaysConfirm, explain exemptions, and production environment.
    const minted = await gateRun(request(record, "drop other", { connection: writable }), clock);
    if (minted.kind !== "answer" || minted.body.confirmation === undefined) throw new Error("no token was minted");
    const token = minted.body.confirmation.token;
    for (const mode of ["advisory", "required"]) {
      process.env.LIBREDB_RUN_CONFIRMATION = mode;
      for (const confirmation of [undefined, "ask", ASK_AS_RESULT, { token }, { token, typed: "Keys" }]) {
        for (const explain of [false, "built", "by-request", "by-request-unrun"] as const) {
          const answer = await gateHttpRun(
            request(record, "drop items", {
              connection: { ...restricted, environment: "production" },
              confirmation,
              explain,
              alwaysConfirm: true,
            }),
            clock,
          );
          expect({ mode, confirmation, explain, answer }).toEqual({
            mode,
            confirmation,
            explain,
            answer: refused1,
          });
        }
      }
    }

    // Grant downgrade: when the register row does not grant `writes` as public/identity, it is withheld (not absent).
    const downgraded = plantedRecord(reader as ProviderFunction, {
      edit: withDeclaredFields([{ name: "writes", class: "public", cacheKey: true }]),
      grants: { connectionFieldClasses: [] },
    });
    const downgradedConn = { ...connectionOf(downgraded), writes: "refuse" } as unknown as EngineConnection;
    expect(outcome(await gateRun(request(downgraded, "drop items", { connection: downgradedConn }), clock))).toBe(
      "428",
    );
    expect(seen.at(-1)?.[1]).toStrictEqual({ readOnly: false, fields: {}, withheld: ["writes"] });
  });

  test("real bundled S3 refuses writes without a dialog on restricted connections and asks as before when allowed", async () => {
    const s3 = (await servingCommittedPackagesWithFunctions("provider-s3")).engines.get("s3");
    if (s3 === undefined) throw new Error("bundled S3 engine missing");
    const secret = randomUUID();
    const s3Conn = (overrides: Record<string, unknown> = {}): EngineConnection =>
      ({
        id: "conn-s3",
        name: "Archive",
        type: "s3",
        host: "s3.us-east-1.amazonaws.com",
        user: "AKIAEXAMPLE",
        password: secret,
        createdAt: new Date(0),
        ...overrides,
      }) as unknown as EngineConnection;
    const command = "aws s3 rm s3://bucket/key";

    // Default / restricted (`writes: "refuse"`): immediate refusal, no confirmation offer.
    const refused = await gateRun(request(s3, command, { connection: s3Conn({ writes: "refuse" }) }), clock);
    expect(refused.kind).toBe("answer");
    if (refused.kind !== "answer") throw new Error("expected refusal");
    expect(refused.status).toBe(400);
    expect(refused.body.code).toBe(ApiErrorCode.STATEMENT_REFUSED);
    expect(refused.body.confirmation).toBeUndefined();
    expect(refused.body.error).toStartWith("rm writes, and ");
    expect(refused.body.error).not.toContain(secret);

    // Writable (`writes: "allow"`): existing typed connection-name confirmation unchanged.
    const allowed = await gateRun(request(s3, command, { connection: s3Conn({ writes: "allow" }) }), clock);
    expect(allowed.kind).toBe("answer");
    if (allowed.kind !== "answer") throw new Error("expected confirmation");
    expect(allowed.status).toBe(428);
    expect(allowed.body.code).toBe(ApiErrorCode.CONFIRMATION_REQUIRED);
    expect(allowed.body.confirmation?.typedConfirmation).toEqual({
      type: "connection-name",
      expected: "Archive",
      targets: ['object "key" in bucket "bucket": deleted for good unless the bucket keeps versions'],
    });

    // Restricted again on the SAME connection id (edited setting): refused again.
    expect(await gateRun(request(s3, command, { connection: s3Conn({ writes: "refuse" }) }), clock)).toEqual(refused);

    // Explicit readOnly: true overrides writes: "allow" (forged seedId on a non-seed id stays a connection refusal).
    const readOnly = await gateRun(
      request(s3, command, { connection: s3Conn({ seedId: "s1", writes: "allow", readOnly: true }) }),
      clock,
    );
    expect(readOnly.kind).toBe("answer");
    if (readOnly.kind !== "answer") throw new Error("expected read-only refusal");
    expect([readOnly.status, readOnly.body.code]).toEqual([400, ApiErrorCode.STATEMENT_REFUSED]);
    expect(readOnly.body.error).toContain("read-only");
    expect(readOnly.body.error).not.toContain("seed");

    // Operator seed read-only connection uses seed sentence.
    const seedReadOnly = await gateRun(
      request(s3, command, {
        connection: s3Conn({ id: "seed:s1", seedId: "s1", writes: "allow", readOnly: true }),
      }),
      clock,
    );
    expect(seedReadOnly.kind).toBe("answer");
    if (seedReadOnly.kind !== "answer") throw new Error("expected seed refusal");
    expect([seedReadOnly.status, seedReadOnly.body.code]).toEqual([400, ApiErrorCode.STATEMENT_REFUSED]);
    expect(seedReadOnly.body.error).toContain("seed");

    // Older connection without a `writes` field is refused.
    const legacy = await gateRun(request(s3, command, { connection: s3Conn() }), clock);
    expect(legacy).toEqual(refused);

    // Grant downgrade withholding `writes`: Studio still asks when readOnly is false, refuses when readOnly is true.
    const withheldS3: EngineRecord = {
      ...s3,
      grants: {
        ...s3.grants,
        connectionFieldClasses: s3.grants.connectionFieldClasses.map((entry) =>
          entry.field === "writes" ? { field: "writes", class: "secret" as const } : entry,
        ),
      },
    };
    const withheldAllowed = await gateRun(
      request(withheldS3, command, { connection: s3Conn({ writes: "refuse" }) }),
      clock,
    );
    expect(outcome(withheldAllowed)).toBe("428");
    const withheldReadOnly = await gateRun(
      request(withheldS3, command, { connection: s3Conn({ writes: "allow", readOnly: true }) }),
      clock,
    );
    expect([withheldReadOnly.kind === "answer" ? withheldReadOnly.status : 0]).toEqual([400]);

    // Context-free reading after a restricted S3 read still asks (does not inherit refusal).
    expect(statementVerdict(command, readingOfRecord(s3), "Archive")).toEqual({
      decision: "confirm",
      unreadable: false,
      typedConfirmation: {
        type: "connection-name",
        expected: "Archive",
        targets: ['object "key" in bucket "bucket": deleted for good unless the bucket keeps versions'],
      },
    });
  });
});
