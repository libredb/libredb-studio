/**
 * How a route answers a failure of a provider package's call (`packageFailureAnswer` in src/lib/api/package-errors.ts):
 * Studio's own failure, a `DatabaseError` or a refusal the host core raises about Studio's own request, are answered as
 * raised; a refusal of what the package answered is the package's defect, answered and logged under
 * `PACKAGE_DEFECT_PREFIX` on both grants, its log line naming each pointer and the closes that failed, and its answer
 * each pointer only where a row grants the package's words; any other value is the package's own error, logged once
 * through core's scrub on both grants and answered by its record's grant. A value raising a kind as data
 * (`providerError`) is answered as a fresh error of that kind's class, in Studio's sentence naming its code or in its
 * words through the scrub; any other open's as a not-sent `ConnectionError`, an execute's and a tree read's as Studio's
 * sentence naming its code or as raised. A statement a read-only statement session was sent that fails keeps its raised
 * kind's class, and is otherwise a `QueryError` in the same words (`packageStatementFailure`), and a
 * `StudioProfileRefusal` is Studio's own. A package's warnings reach the client only as Studio's sentence naming their
 * count. The refused records are built by hand and read by the real accessor (`refusalError`).
 */
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { type CallRefusal, callRefusalSentence } from "@libredb/provider-sdk/calls";
import { createErrorResponse } from "@/lib/api/errors";
import {
  isPackageFailure,
  notePackageBound,
  PACKAGE_DEFECT_PREFIX,
  packageAnswers,
  packageFailureAnswer,
  packageStatementFailure,
  packageWarnings,
} from "@/lib/api/package-errors";
import {
  PROVIDER_ERROR_KEY,
  PROVIDER_ERROR_KINDS,
  PROVIDER_ERROR_POSITION_KEY,
  PROVIDER_PROFILE_DENY_CODES,
  type ProviderErrorKind,
  providerError,
} from "@libredb/provider-sdk/errors";
import {
  AuthenticationError,
  ByteBudgetRefusal,
  ConnectionError,
  CutValueRefusal,
  DatabaseConfigError,
  DatabaseError,
  ExecutionProfileError,
  OffsetUnsupportedError,
  PermissionDeniedError,
  PoolExhaustedError,
  QueryCancelledError,
  QueryError,
  RefusedBeforeSendError,
  RowBudgetRefusal,
  SerialisedResultRefusal,
  StudioOffsetRefusal,
  StudioProfileRefusal,
  TimeBudgetRefusal,
  TimeoutError,
  TransactionLostError,
} from "@/lib/db/errors";
import { errorCode, errorKind, errorOutcome } from "@/lib/db/error-record";
import { PROVIDER_TEXT_WITHHELD } from "@/lib/db/operations/provider-text";
import type { EngineRecord } from "@/lib/db/server-catalog";
import { providerTextScrub } from "@/lib/db/operations/provider-text";
import { appendedBoundNote } from "@/lib/db/utils/query-limiter";
import { logger } from "@/lib/logger";
import { HOST_DEFECT_PREFIX, HostDefectError, refusalError } from "@/lib/provider-host/access";
import type { DatabaseConnection } from "@/lib/types";
import { parseResponseJSON } from "../../../helpers/mock-next";

const ROUTE = "api/db/query";
const secret = randomUUID();
const scrub = providerTextScrub(
  { id: "conn-1", name: "Keys", type: "postgres", host: "kv.local", password: secret } as DatabaseConnection,
  "any",
);

/** An engine record holding only what `packageFailureAnswer` reads: its grant. */
function engineOf(ownWords: "scrubbed" | "code-only"): EngineRecord {
  return { id: randomUUID(), grants: { ownWords } } as unknown as EngineRecord;
}
const CODE_ONLY = engineOf("code-only");
const GRANTED = engineOf("scrubbed");

/** The message a code-only engine's client gets for a package's defect: the rules it broke, and no pointer. */
function codeOnlyDefectSentence(...rules: string[]): string {
  return `${PACKAGE_DEFECT_PREFIX} it broke the ${rules.length === 1 ? "rule" : "rules"} ${rules.join(", ")}; the server's log names where.`;
}

/**
 * The error the accessor builds for a call the host refused with `refusals`, after the package was called, with the
 * errors of the closes that failed when given.
 */
function refused(refusals: CallRefusal[], closeFailures?: unknown[]): HostDefectError {
  const error = refusalError(
    { kind: "refused", called: true, refusals, ...(closeFailures === undefined ? {} : { closeFailures }) },
    { caller: new AbortController().signal, deadlineSentence: "The query ran past its timeout." },
  );
  if (!(error instanceof HostDefectError)) throw new Error(`expected a host defect, got ${error.name}`);
  return error;
}

let spies: { mockRestore(): void }[] = [];
afterEach(() => {
  for (const spy of spies) spy.mockRestore();
  spies = [];
});

/** The messages `logger.error` was called with while `run` ran. */
function errorLines(run: () => void): string[] {
  const error = spyOn(logger, "error").mockImplementation(() => undefined);
  try {
    run();
    return error.mock.calls.map(([message]) => String(message));
  } finally {
    error.mockRestore();
  }
}

describe("control 3.43: packageFailureAnswer", () => {
  test("packageFailureAnswer answers a Studio failure as itself, a package's host defect as its defect on both grants, and a package's open failure as a not-sent connection error by grant", () => {
    const studioRefusal = new StudioOffsetRefusal(randomUUID());
    const studioDefect = refused([{ rule: "request-scope-not-offered", pointer: "/scope" }]);
    for (const call of ["open", "execute"] as const) {
      let answers: unknown[] = [];
      const lines = errorLines(() => {
        answers = [CODE_ONLY, GRANTED].flatMap((engine) => [
          packageFailureAnswer(engine, call, studioRefusal, scrub, ROUTE),
          packageFailureAnswer(engine, call, studioDefect, scrub, ROUTE),
        ]);
      });
      expect(answers).toEqual([studioRefusal, studioDefect, studioRefusal, studioDefect]);
      expect(answers[1]).toBe(studioDefect);
      expect(lines).toEqual([]);
    }

    // A refusal of what the package answered is its defect on both grants, answered and logged in Studio's words: the
    // pointer, which may hold a key the package chose, reaches the client only where a row grants the package's words.
    const key = `k${randomUUID().replaceAll("-", "")}`;
    const malformed = refused([{ rule: "execute-answer-unreadable", pointer: `/warnings/0/${key}`, name: key }]);
    const sentence = `${PACKAGE_DEFECT_PREFIX} ${callRefusalSentence(malformed.refusals[0] as CallRefusal)}`;
    for (const [engine, client] of [
      [CODE_ONLY, codeOnlyDefectSentence("execute-answer-unreadable")],
      [GRANTED, sentence],
    ] as const) {
      const error = spyOn(logger, "error").mockImplementation(() => undefined);
      const answered = packageFailureAnswer(engine, "execute", malformed, scrub, ROUTE);
      expect(answered).not.toBeInstanceOf(HostDefectError);
      expect((answered as Error).message).toBe(client);
      expect(error.mock.calls.map(([message, logged]) => [message, (logged as Error).message])).toEqual([
        ["A provider package's execute failed", sentence],
      ]);
      error.mockRestore();
    }

    // The same defect of an open sent no statement: a not-sent connection error in the same words, on both grants.
    const widened = refused([{ rule: "refinement-widens", pointer: "/calls/console/cancel" }]);
    const widenedSentence = `${PACKAGE_DEFECT_PREFIX} ${callRefusalSentence(widened.refusals[0] as CallRefusal)}`;
    for (const [engine, client] of [
      [CODE_ONLY, codeOnlyDefectSentence("refinement-widens")],
      [GRANTED, widenedSentence],
    ] as const) {
      let answered: unknown;
      let logged: unknown[][] = [];
      const error = spyOn(logger, "error").mockImplementation(() => undefined);
      try {
        answered = packageFailureAnswer(engine, "open", widened, scrub, ROUTE);
        logged = error.mock.calls.map(([message, value]) => [message, (value as Error).message]);
      } finally {
        error.mockRestore();
      }
      expect(answered).toBeInstanceOf(ConnectionError);
      expect([(answered as Error).message, errorOutcome(answered)]).toEqual([client, "not-sent"]);
      expect(logged).toEqual([["A provider package's open failed", widenedSentence]]);
    }

    // A package's own open failure: not-sent, Studio's sentence where no row grants its words, its words through the
    // scrub where one does, a credential withheld on both, logged once on both.
    const words = `refused ${randomUUID()}`;
    for (const [engine, thrown, message] of [
      [
        CODE_ONLY,
        new Error(words),
        "The provider package's open failed (INTERNAL_ERROR); the server's log holds its words.",
      ],
      [GRANTED, new Error(words), words],
      [GRANTED, new Error(`${words} as ${secret}`), PROVIDER_TEXT_WITHHELD],
      [GRANTED, words, "The provider package's open failed (INTERNAL_ERROR); the server's log holds its words."],
    ] as const) {
      const error = spyOn(logger, "error").mockImplementation(() => undefined);
      const answered = packageFailureAnswer(engine, "open", thrown, scrub, ROUTE);
      expect(answered).toBeInstanceOf(ConnectionError);
      expect([(answered as Error).message, errorOutcome(answered)]).toEqual([message, "not-sent"]);
      expect(error.mock.calls.map(([line]) => line)).toEqual(["A provider package's open failed"]);
      expect(JSON.stringify(error.mock.calls)).not.toContain(secret);
      error.mockRestore();
    }

    // A package's own execute failure: Studio's sentence where no row grants its words, as raised where one does.
    const thrown = new Error(words);
    for (const [engine, expected] of [
      [CODE_ONLY, "The provider package's execute failed (INTERNAL_ERROR); the server's log holds its words."],
      [GRANTED, words],
    ] as const) {
      let answered: unknown;
      const lines = errorLines(() => {
        answered = packageFailureAnswer(engine, "execute", thrown, scrub, ROUTE);
      });
      expect((answered as Error).message).toBe(expected);
      expect(errorOutcome(answered)).toBe("unknown");
      expect(lines).toEqual(["A provider package's execute failed"]);
    }
  });

  test("a code-only package's defect names each rule it broke once, and the close failures of a refused answer go to its one log line only, through core's scrub", () => {
    const key = `k${randomUUID().replaceAll("-", "")}`;
    const closeWords = `close failed ${randomUUID()}`;
    const malformed = refused(
      [
        { rule: "execute-answer-unreadable", pointer: "/executionTimeMs" },
        { rule: "execute-answer-unreadable", pointer: `/warnings/0/${key}`, name: key },
        { rule: "batch-malformed", pointer: "/rows" },
      ],
      [new Error(closeWords), new Error(`as ${secret} said`), "a thrown text"],
    );
    const sentences = malformed.refusals.map((refusal) => callRefusalSentence(refusal)).join(" ");
    const logged = `${PACKAGE_DEFECT_PREFIX} ${sentences} Closing the result sources it handed over failed too: ${closeWords}; ${PROVIDER_TEXT_WITHHELD}; a thrown text.`;
    for (const [engine, client] of [
      [CODE_ONLY, codeOnlyDefectSentence("execute-answer-unreadable", "batch-malformed")],
      [GRANTED, `${PACKAGE_DEFECT_PREFIX} ${sentences}`],
    ] as const) {
      const error = spyOn(logger, "error").mockImplementation(() => undefined);
      try {
        const answered = packageFailureAnswer(engine, "execute", malformed, scrub, ROUTE);
        expect((answered as Error).message).toBe(client);
        expect(error.mock.calls.map(([message, value]) => [message, (value as Error).message])).toEqual([
          ["A provider package's execute failed", logged],
        ]);
        expect(JSON.stringify(error.mock.calls.map(([, value]) => String(value)))).not.toContain(secret);
      } finally {
        error.mockRestore();
      }
    }
  });

  test("a tree answer the core refused is the package's defect on both grants, and a package's tree error is answered by its grant", () => {
    const key = `k${randomUUID().replaceAll("-", "")}`;
    const malformed = refused([{ rule: "tree-answer-unreadable", pointer: `/objects/0/${key}`, name: key }]);
    const sentence = `${PACKAGE_DEFECT_PREFIX} ${callRefusalSentence(malformed.refusals[0] as CallRefusal)}`;

    // A tree read sends no statement that changes anything, and may still have run: answered as an execute's is.
    for (const [engine, client] of [
      [CODE_ONLY, codeOnlyDefectSentence("tree-answer-unreadable")],
      [GRANTED, sentence],
    ] as const) {
      let answered: unknown;
      let logged: unknown[][] = [];
      const error = spyOn(logger, "error").mockImplementation(() => undefined);
      try {
        answered = packageFailureAnswer(engine, "tree read", malformed, scrub, ROUTE);
        logged = error.mock.calls.map(([message, value]) => [message, (value as Error).message]);
      } finally {
        error.mockRestore();
      }
      expect(answered).not.toBeInstanceOf(HostDefectError);
      expect(answered).not.toBeInstanceOf(ConnectionError);
      expect([(answered as Error).message, errorOutcome(answered)]).toEqual([client, "unknown"]);
      expect(logged).toEqual([["A provider package's tree read failed", sentence]]);
    }

    // A package's own tree error: Studio's sentence where no row grants its words, as raised where one does, logged
    // once through core's scrub on both.
    const thrown = new Error(`refused as ${secret}`);
    for (const [engine, expected] of [
      [CODE_ONLY, "The provider package's tree read failed (INTERNAL_ERROR); the server's log holds its words."],
      [GRANTED, thrown.message],
    ] as const) {
      const error = spyOn(logger, "error").mockImplementation(() => undefined);
      try {
        const answered = packageFailureAnswer(engine, "tree read", thrown, scrub, ROUTE);
        expect((answered as Error).message).toBe(expected);
        expect(errorOutcome(answered)).toBe("unknown");
        expect(error.mock.calls.map(([line]) => line)).toEqual(["A provider package's tree read failed"]);
        expect(JSON.stringify(error.mock.calls)).not.toContain(secret);
      } finally {
        error.mockRestore();
      }
    }
  });

  test("a health, panel, pool statistics, run or preview answer the core refused is the package's defect on both grants, and a package's own error of each is answered by its grant", () => {
    const key = `k${randomUUID().replaceAll("-", "")}`;
    const thrown = new Error(`refused as ${secret}`);
    const calls = [
      ["health", "health-answer-unreadable"],
      ["panel read", "panel-answer-unreadable"],
      ["pool statistics read", "pool-stats-answer-unreadable"],
      ["maintenance run", "maintenance-run-answer-unreadable"],
      ["maintenance preview", "maintenance-preview-answer-unreadable"],
    ] as const;
    for (const [call, rule] of calls) {
      const malformed = refused([{ rule, pointer: `/${key}`, name: key }]);
      const sentence = `${PACKAGE_DEFECT_PREFIX} ${callRefusalSentence(malformed.refusals[0] as CallRefusal)}`;

      // Each read may have reached the engine, so each is answered as an execute's is.
      for (const [engine, client] of [
        [CODE_ONLY, codeOnlyDefectSentence(rule)],
        [GRANTED, sentence],
      ] as const) {
        let answered: unknown;
        let logged: unknown[][] = [];
        const error = spyOn(logger, "error").mockImplementation(() => undefined);
        try {
          answered = packageFailureAnswer(engine, call, malformed, scrub, ROUTE);
          logged = error.mock.calls.map(([message, value]) => [message, (value as Error).message]);
        } finally {
          error.mockRestore();
        }
        expect(answered).not.toBeInstanceOf(HostDefectError);
        expect(answered).not.toBeInstanceOf(ConnectionError);
        expect([(answered as Error).message, errorOutcome(answered)]).toEqual([client, "unknown"]);
        expect(logged).toEqual([[`A provider package's ${call} failed`, sentence]]);
      }

      // A package's own error of the call: Studio's sentence naming the call where no row grants its words, as raised
      // where one does, logged once through core's scrub on both.
      for (const [engine, expected] of [
        [CODE_ONLY, `The provider package's ${call} failed (INTERNAL_ERROR); the server's log holds its words.`],
        [GRANTED, thrown.message],
      ] as const) {
        const error = spyOn(logger, "error").mockImplementation(() => undefined);
        try {
          const answered = packageFailureAnswer(engine, call, thrown, scrub, ROUTE);
          expect((answered as Error).message).toBe(expected);
          expect(errorOutcome(answered)).toBe("unknown");
          expect(error.mock.calls.map(([line]) => line)).toEqual([`A provider package's ${call} failed`]);
          expect(JSON.stringify(error.mock.calls)).not.toContain(secret);
        } finally {
          error.mockRestore();
        }
      }
    }
  });

  test("a package's cancel failure is answered by its grant, and a refused cancel or end of scope answer as the package's defect on both grants", () => {
    const thrown = new Error(`refused as ${secret}`);
    // A cancel's refused answer is answered under the cancel, and an end of scope's under the execute whose run it
    // ended, the query route's call.
    const calls = [
      ["cancel", "cancel-answer-unreadable", "/cancelled"],
      ["execute", "end-scope-answer-unreadable", "/openTransaction"],
    ] as const;
    for (const [call, rule, pointer] of calls) {
      const malformed = refused([{ rule, pointer }]);
      const sentence = `${PACKAGE_DEFECT_PREFIX} ${callRefusalSentence(malformed.refusals[0] as CallRefusal)}`;
      for (const [engine, client] of [
        [CODE_ONLY, codeOnlyDefectSentence(rule)],
        [GRANTED, sentence],
      ] as const) {
        let answered: unknown;
        let logged: unknown[][] = [];
        const error = spyOn(logger, "error").mockImplementation(() => undefined);
        try {
          answered = packageFailureAnswer(engine, call, malformed, scrub, ROUTE);
          logged = error.mock.calls.map(([message, value]) => [message, (value as Error).message]);
        } finally {
          error.mockRestore();
        }
        expect(answered).not.toBeInstanceOf(HostDefectError);
        expect(answered).not.toBeInstanceOf(ConnectionError);
        expect([(answered as Error).message, errorOutcome(answered)]).toEqual([client, "unknown"]);
        expect(logged).toEqual([[`A provider package's ${call} failed`, sentence]]);
      }
    }

    // A package's own cancel error: Studio's sentence naming its code where no row grants its words, as raised where
    // one does, logged once through core's scrub on both.
    for (const [engine, expected] of [
      [CODE_ONLY, "The provider package's cancel failed (INTERNAL_ERROR); the server's log holds its words."],
      [GRANTED, thrown.message],
    ] as const) {
      const error = spyOn(logger, "error").mockImplementation(() => undefined);
      try {
        const answered = packageFailureAnswer(engine, "cancel", thrown, scrub, ROUTE);
        expect((answered as Error).message).toBe(expected);
        expect(answered).not.toBeInstanceOf(ConnectionError);
        expect(error.mock.calls.map(([line]) => line)).toEqual(["A provider package's cancel failed"]);
        expect(JSON.stringify(error.mock.calls)).not.toContain(secret);
      } finally {
        error.mockRestore();
      }
    }
  });

  test("a package's transaction failure is answered by its grant, and a refused transaction answer as the package's defect on both grants", () => {
    const thrown = new Error(`refused as ${secret}`);
    const malformed = refused([{ rule: "transaction-answer-unreadable", pointer: "/sessionState" }]);
    const sentence = `${PACKAGE_DEFECT_PREFIX} ${callRefusalSentence(malformed.refusals[0] as CallRefusal)}`;
    for (const [engine, client] of [
      [CODE_ONLY, codeOnlyDefectSentence("transaction-answer-unreadable")],
      [GRANTED, sentence],
    ] as const) {
      let answered: unknown;
      let logged: unknown[][] = [];
      const error = spyOn(logger, "error").mockImplementation(() => undefined);
      try {
        answered = packageFailureAnswer(engine, "transaction", malformed, scrub, ROUTE);
        logged = error.mock.calls.map(([message, value]) => [message, (value as Error).message]);
      } finally {
        error.mockRestore();
      }
      expect(answered).not.toBeInstanceOf(HostDefectError);
      expect(answered).not.toBeInstanceOf(ConnectionError);
      expect([(answered as Error).message, errorOutcome(answered)]).toEqual([client, "unknown"]);
      expect(logged).toEqual([["A provider package's transaction failed", sentence]]);
    }

    // A package's own transaction error: Studio's sentence naming its code where no row grants its words, as raised
    // where one does, logged once through core's scrub on both.
    for (const [engine, expected] of [
      [CODE_ONLY, "The provider package's transaction failed (INTERNAL_ERROR); the server's log holds its words."],
      [GRANTED, thrown.message],
    ] as const) {
      const error = spyOn(logger, "error").mockImplementation(() => undefined);
      try {
        const answered = packageFailureAnswer(engine, "transaction", thrown, scrub, ROUTE);
        expect((answered as Error).message).toBe(expected);
        expect(answered).not.toBeInstanceOf(ConnectionError);
        expect(error.mock.calls.map(([line]) => line)).toEqual(["A provider package's transaction failed"]);
        expect(JSON.stringify(error.mock.calls)).not.toContain(secret);
      } finally {
        error.mockRestore();
      }
    }
  });

  test("a granted package's refused member name reaches its client and the log only through core's scrub, on an execute and a tree read", () => {
    // A password holding a slash and a tilde, which a JSON Pointer writes as ~1 and ~0, so it is found as written there too.
    const slashed = `${randomUUID()}/~${randomUUID()}`;
    const slashedScrub = providerTextScrub(
      { id: "conn-2", name: "Keys", type: "postgres", host: "kv.local", password: slashed } as DatabaseConnection,
      "any",
    );
    const escaped = slashed.replaceAll("~", "~0").replaceAll("/", "~1");
    const clean: CallRefusal = { rule: "tree-answer-unreadable", pointer: "/objects/0/name" };
    for (const [call, refusals, connectionScrub, password] of [
      [
        "execute",
        [{ rule: "execute-answer-unreadable", pointer: `/warnings/0/${secret}`, name: secret }],
        scrub,
        secret,
      ],
      ["tree read", [{ rule: "tree-answer-unreadable", pointer: `/objects/0/${secret}`, name: secret }], scrub, secret],
      [
        "tree read",
        [clean, { rule: "tree-answer-unreadable", pointer: `/counts/${escaped}/count` }],
        slashedScrub,
        slashed,
      ],
    ] as const) {
      const malformed = refused([...refusals]);
      const expected = `${PACKAGE_DEFECT_PREFIX} ${refusals.length === 2 ? `${callRefusalSentence(clean)} ` : ""}${PROVIDER_TEXT_WITHHELD}`;
      let answered: unknown;
      let logged: unknown[][] = [];
      const error = spyOn(logger, "error").mockImplementation(() => undefined);
      try {
        answered = packageFailureAnswer(GRANTED, call, malformed, connectionScrub, ROUTE);
        logged = error.mock.calls.map(([message, value]) => [message, (value as Error).message]);
      } finally {
        error.mockRestore();
      }
      expect((answered as Error).message).toBe(expected);
      expect(logged).toEqual([[`A provider package's ${call} failed`, expected]]);
      expect(JSON.stringify([(answered as Error).message, logged])).not.toContain(password.slice(0, 36));
    }
  });

  test("isPackageFailure holds exactly for the failures packageFailureAnswer answers and logs as the package's", () => {
    const defect = refused([{ rule: "batch-malformed", pointer: "/rows" }]);
    const studioDefect = refused([{ rule: "request-scope-not-offered", pointer: "/scope" }]);
    const own = new Error(randomUUID());
    expect([
      isPackageFailure(new StudioOffsetRefusal(randomUUID())),
      isPackageFailure(studioDefect),
      isPackageFailure(defect),
      isPackageFailure(own),
      isPackageFailure("a thrown text"),
    ]).toEqual([false, false, true, true, true]);
  });

  test("a host defect Studio raised while serving a package call answers and logs as Studio's own internal error", async () => {
    // A scope sent to a session that offers no console.endScope is a request only Studio builds.
    const defect = refused([{ rule: "request-scope-not-offered", pointer: "/scope" }]);
    expect(defect.message.startsWith(HOST_DEFECT_PREFIX)).toBe(true);

    // The route answers it as any error of Studio's own: its sentence, code INTERNAL_ERROR, and its own log line.
    let response: Response | undefined;
    const lines = errorLines(() => {
      response = createErrorResponse(packageFailureAnswer(CODE_ONLY, "execute", defect, scrub, ROUTE), {
        route: ROUTE,
        scrub,
      });
    });
    const body = await parseResponseJSON<Record<string, unknown>>(response as Response);
    expect([response?.status, body.code, body.error]).toEqual([500, "INTERNAL_ERROR", defect.message]);
    expect(lines).toEqual(["Unhandled error"]);
  });

  test("the log line of a refusal of what the package answered names the package as its author, never Studio", () => {
    const key = `k${randomUUID().replaceAll("-", "")}`;
    const malformed = refused([{ rule: "batch-malformed", pointer: `/${key}` }]);
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    spies.push(error);

    packageFailureAnswer(CODE_ONLY, "execute", malformed, scrub, ROUTE);

    expect(error.mock.calls.length).toBe(1);
    const logged = error.mock.calls[0]?.[1] as Error;
    expect(logged.message).toBe(
      `${PACKAGE_DEFECT_PREFIX} ${callRefusalSentence(malformed.refusals[0] as CallRefusal)}`,
    );
    expect(logged.message).not.toContain("defect of Studio");
    expect(error.mock.calls[0]?.[2]).toEqual({ route: ROUTE });
  });

  test("a value the package rejects with is the package's failure, whatever its message says", () => {
    const posing = new Error(`${HOST_DEFECT_PREFIX} the package wrote this`);

    let answered: unknown;
    const lines = errorLines(() => {
      answered = packageFailureAnswer(CODE_ONLY, "execute", posing, scrub, ROUTE);
    });
    expect(answered).not.toBe(posing);
    expect((answered as Error).message).not.toContain("the package wrote this");
    expect(lines).toEqual(["A provider package's execute failed"]);
  });

  test("a Studio profile refusal is Studio's own failure, answered as raised and logged as no package's", () => {
    const refusal = new StudioProfileRefusal(randomUUID(), "PROFILE_UNSUPPORTED_BY_PROVIDER");
    const answered: unknown[] = [];
    const lines = errorLines(() => {
      for (const engine of [CODE_ONLY, GRANTED]) {
        answered.push(packageFailureAnswer(engine, "open", refusal, scrub, ROUTE));
        answered.push(packageFailureAnswer(engine, "execute", refusal, scrub, ROUTE));
      }
    });
    expect(answered).toEqual([refusal, refusal, refusal, refusal]);
    expect(answered.every((answer) => answer === refusal)).toBe(true);
    expect(lines).toEqual([]);
    expect(isPackageFailure(refusal)).toBe(false);
  });
});

describe("control 3.43: a provider package's raised kind", () => {
  /** A Studio instance of each provider kind's class, whose code and kind the answer of that kind must have. */
  const STUDIO_CLASS: Readonly<Record<ProviderErrorKind, () => Error>> = {
    database: () => new DatabaseError("d"),
    config: () => new DatabaseConfigError("c"),
    connection: () => new ConnectionError("c"),
    "transaction-lost": () => new TransactionLostError("t"),
    authentication: () => new AuthenticationError("a"),
    permission: () => new PermissionDeniedError("p"),
    "pool-exhausted": () => new PoolExhaustedError("p"),
    query: () => new QueryError("q"),
    "offset-unsupported": () => new OffsetUnsupportedError("o"),
    "refused-before-send": () => new RefusedBeforeSendError("r"),
    "row-budget-refusal": () => new RowBudgetRefusal("r"),
    "byte-budget-refusal": () => new ByteBudgetRefusal("b"),
    "time-budget-refusal": () => new TimeBudgetRefusal("t"),
    "cut-value-refusal": () => new CutValueRefusal("c"),
    "serialised-result-refusal": () => new SerialisedResultRefusal("s"),
    timeout: () => new TimeoutError("t"),
    cancelled: () => new QueryCancelledError("c"),
    "execution-profile": () => new ExecutionProfileError("e", "PROFILE_UNSUPPORTED_BY_PROVIDER"),
  };
  /** The kinds whose record may claim not-sent. */
  const NOT_SENT = new Set<ProviderErrorKind>(["transaction-lost", "refused-before-send"]);
  /** The kinds answered not-sent whatever the call: those, and an offset refusal, whose class says it. */
  const ANSWERED_NOT_SENT = new Set<ProviderErrorKind>([...NOT_SENT, "offset-unsupported"]);
  const sentence = (call: string, code: string) =>
    `The provider package's ${call} failed (${code}); the server's log holds its words.`;

  /** The answer `packageFailureAnswer` gives for `error` of `call` on `engine`, and the error lines it logged. */
  function answered(
    engine: EngineRecord,
    call: "open" | "execute",
    error: unknown,
  ): { answer: unknown; lines: string[] } {
    let answer: unknown;
    const lines = errorLines(() => {
      answer = packageFailureAnswer(engine, call, error, scrub, ROUTE);
    });
    return { answer, lines };
  }

  test("a package's authentication failure on open answers AUTH_ERROR not-sent, in Studio's sentence where no row grants its words", () => {
    const words = `the server refused this login ${randomUUID()}`;
    const thrown = providerError("authentication", { message: words });

    const codeOnly = answered(CODE_ONLY, "open", thrown);
    expect(codeOnly.answer).toBeInstanceOf(AuthenticationError);
    expect([errorCode(codeOnly.answer), errorOutcome(codeOnly.answer), (codeOnly.answer as Error).message]).toEqual([
      "AUTH_ERROR",
      "not-sent",
      "The provider package's open failed (AUTH_ERROR); the server's log holds its words.",
    ]);
    expect(codeOnly.lines).toEqual(["A provider package's open failed"]);

    // A granted engine: the package's words through core's scrub, withheld whole where they hold the password.
    const granted = answered(GRANTED, "open", thrown);
    expect(granted.answer).toBeInstanceOf(AuthenticationError);
    expect([errorCode(granted.answer), errorOutcome(granted.answer), (granted.answer as Error).message]).toEqual([
      "AUTH_ERROR",
      "not-sent",
      words,
    ]);
    const withheld = answered(GRANTED, "open", providerError("authentication", { message: `${words} ${secret}` }));
    expect((withheld.answer as Error).message).toBe(PROVIDER_TEXT_WITHHELD);
    expect(granted.lines).toEqual(["A provider package's open failed"]);
    expect(isPackageFailure(thrown)).toBe(true);
  });

  test("a package's authentication refusal keeps its fix statement, which Test Connection's body answers", async () => {
    const words = `the server refused this key ${randomUUID()}`;
    const fixStatement = `ALTER USER <name> ADD KEY PAIR k PUBLIC_KEY = '${randomUUID()}'`;
    const thrown = providerError("authentication", { message: words, fixStatement });

    // A granted engine: the statement rides on the AuthenticationError, and the 401 body Test Connection draws.
    const granted = answered(GRANTED, "open", thrown);
    expect(granted.answer).toBeInstanceOf(AuthenticationError);
    expect((granted.answer as AuthenticationError).fixStatement).toBe(fixStatement);
    const response = createErrorResponse(granted.answer, { route: ROUTE, scrub, logged: true });
    const body = await parseResponseJSON<Record<string, unknown>>(response as Response);
    expect([response.status, body.code, body.error, body.fixStatement]).toEqual([
      401,
      "AUTH_ERROR",
      words,
      fixStatement,
    ]);
    // An execute's refusal keeps it too.
    const execute = answered(GRANTED, "execute", thrown).answer as AuthenticationError;
    expect(execute.fixStatement).toBe(fixStatement);

    // No row grants the package's words: the statement is the package's text, so it is not answered.
    const codeOnly = answered(CODE_ONLY, "open", thrown).answer as AuthenticationError;
    expect(Object.hasOwn(codeOnly, "fixStatement")).toBe(false);
    // A statement holding the connection's password is withheld through core's scrub, and only the statement.
    const holding = providerError("authentication", { message: words, fixStatement: `${fixStatement} -- ${secret}` });
    const withheld = answered(GRANTED, "open", holding).answer as AuthenticationError;
    expect([withheld.message, Object.hasOwn(withheld, "fixStatement")]).toEqual([words, false]);
  });

  test("the position a package's query error states is answered as a place in the request's text, only where a row grants its words, and never for a statement no request wrote", async () => {
    const written = "\nSELECT nocol FROM t";
    const sent = "SELECT nocol FROM t LIMIT 501";
    const raised = () =>
      providerError("query", { message: `no such column ${randomUUID()}`, position: sent.indexOf("nocol") + 1 });
    const answerOf = (engine: EngineRecord, error: unknown) => answered(engine, "execute", error).answer as QueryError;

    const granted = answerOf(GRANTED, notePackageBound(raised(), written, sent));
    const response = createErrorResponse(granted, { route: ROUTE, scrub, logged: true });
    const body = await parseResponseJSON<Record<string, unknown>>(response as Response);
    expect([response.status, body.code, body.details]).toEqual([
      400,
      "QUERY_ERROR",
      { position: written.indexOf("nocol") + 1 },
    ]);

    // Studio's sentence carries nothing the package chose.
    expect(answerOf(CODE_ONLY, notePackageBound(raised(), written, sent)).position).toBeUndefined();
    // No text of the request's was named, as for a read the data profile composed.
    expect(answerOf(GRANTED, raised()).position).toBeUndefined();
    // One error thrown for two statements keeps nothing of the first.
    const again = raised();
    notePackageBound(again, written, sent);
    expect(answerOf(GRANTED, notePackageBound(again, "SELECT 1", "SELECT 2")).position).toBeUndefined();
  });

  test("the position a package states on a statement it refused before sending is answered as a query error's is, with not-sent", async () => {
    const written = "\nSELECT nocol FROM t";
    const sent = "SELECT nocol FROM t LIMIT 501";
    const refused = providerError("refused-before-send", { message: "the package's words", outcome: "not-sent" });
    // Set by hand: SDK 0.11.0's `providerError` takes a position on a query error alone.
    Object.defineProperty(refused, PROVIDER_ERROR_POSITION_KEY, { value: sent.indexOf("nocol") + 1 });
    notePackageBound(refused, written, sent);

    const granted = answered(GRANTED, "execute", refused).answer;
    expect(granted).toBeInstanceOf(RefusedBeforeSendError);
    const response = createErrorResponse(granted, { route: ROUTE, scrub, logged: true });
    const body = await parseResponseJSON<Record<string, unknown>>(response as Response);
    expect([response.status, body.code, body.kind, body.outcome, body.details]).toEqual([
      400,
      "QUERY_ERROR",
      "refused-before-send",
      "not-sent",
      { position: written.indexOf("nocol") + 1 },
    ]);
    expect((answered(CODE_ONLY, "execute", refused).answer as QueryError).position).toBeUndefined();
  });

  test("a fault a package places at a word of the request's own is not blamed on the clause Studio added, though the clause holds that word", () => {
    const written = "SELECT id, LIMIT FROM t";
    const sent = `${written} LIMIT 501`;
    const message = 'syntax error at or near "LIMIT"';
    const own = providerError("query", { message, position: sent.indexOf("LIMIT") + 1 });
    expect(notePackageBound(own, written, sent)).toBe(own);
    const added = providerError("query", { message, position: sent.lastIndexOf("LIMIT") + 1 });
    expect((notePackageBound(added, written, sent) as Error).message).toBe(
      `${message} ${appendedBoundNote("LIMIT 501")}`,
    );
  });

  test("Studio's own failure, and an error whose message is no string, are answered as themselves, with no note", () => {
    const own = new QueryError('syntax error at or near "LIMIT"');
    const wordless = Object.assign(new Error(), { message: 7 });
    for (const error of [own, wordless]) {
      expect(notePackageBound(error, "SELECT * FROM", "SELECT * FROM LIMIT 501")).toBe(error);
    }
  });

  test("a package's error of each provider kind answers that kind's class and code on open and execute, by grant", () => {
    const engineCode = `E${randomUUID().slice(0, 8)}`;
    // A SQLSTATE and an engine code that are a form of the connection's password, dropped on a granted engine.
    const formScrub = providerTextScrub(
      { id: "conn-3", name: "Keys", type: "postgres", host: "kv.local", password: "08006" } as DatabaseConnection,
      "any",
    );
    for (const kind of PROVIDER_ERROR_KINDS) {
      const studio = STUDIO_CLASS[kind]();
      const words = `refused ${randomUUID()}`;
      const notSent = NOT_SENT.has(kind) ? { outcome: "not-sent" as const } : {};
      const thrown = providerError(kind, { message: words, engineCode, sqlState: "42P01", ...notSent });
      for (const engine of [CODE_ONLY, GRANTED]) {
        const granted = engine === GRANTED;
        for (const call of ["open", "execute"] as const) {
          const { answer, lines } = answered(engine, call, thrown);
          const outcome = call === "open" || ANSWERED_NOT_SENT.has(kind) ? "not-sent" : "unknown";
          const database = answer instanceof DatabaseError;
          expect({
            kind,
            engine: engine.grants.ownWords,
            call,
            read: [
              errorKind(answer),
              errorCode(answer),
              errorOutcome(answer),
              (answer as Error).message,
              database ? answer.sqlstate : undefined,
              database ? answer.engineCode : undefined,
              lines,
            ],
          }).toEqual({
            kind,
            engine: engine.grants.ownWords,
            call,
            read: [
              errorKind(studio),
              errorCode(studio),
              outcome,
              granted ? words : sentence(call, errorCode(studio)),
              granted && database ? "42P01" : undefined,
              granted && database ? engineCode : undefined,
              [`A provider package's ${call} failed`],
            ],
          });
          expect(answer).not.toBe(thrown);
          expect(isPackageFailure(thrown)).toBe(true);
        }
      }

      // On a granted engine, a code that holds a form of the password is dropped and the words are kept.
      const formed = providerError(kind, { message: words, engineCode: "08006", sqlState: "08006" });
      let answer: unknown;
      errorLines(() => {
        answer = packageFailureAnswer(GRANTED, "execute", formed, formScrub, ROUTE);
      });
      expect({ kind, message: (answer as Error).message, codes: Object.keys(answer as object) }).toEqual({
        kind,
        message: words,
        codes: Object.keys(studio).filter((key) => key !== "sqlstate" && key !== "engineCode"),
      });
    }
  });

  test("a package's execution profile refusal answers the deny code it states on open and execute, by grant, and PROFILE_UNSUPPORTED_BY_PROVIDER where it states none", () => {
    for (const reasonCode of [...PROVIDER_PROFILE_DENY_CODES, undefined]) {
      const code = reasonCode ?? "PROFILE_UNSUPPORTED_BY_PROVIDER";
      const words = `refused ${randomUUID()}`;
      const thrown = providerError("execution-profile", {
        message: words,
        ...(reasonCode === undefined ? {} : { reasonCode }),
      });
      for (const engine of [CODE_ONLY, GRANTED]) {
        const granted = engine === GRANTED;
        for (const call of ["open", "execute"] as const) {
          const { answer, lines } = answered(engine, call, thrown);
          expect({
            code,
            engine: engine.grants.ownWords,
            call,
            read: [
              answer instanceof ExecutionProfileError,
              answer instanceof StudioProfileRefusal,
              answer === thrown,
              errorKind(answer),
              errorCode(answer),
              (answer as ExecutionProfileError).reasonCode,
              errorOutcome(answer),
              (answer as Error).message,
              lines,
            ],
          }).toEqual({
            code,
            engine: engine.grants.ownWords,
            call,
            read: [
              true,
              false,
              false,
              "execution-profile",
              code,
              code,
              call === "open" ? "not-sent" : "unknown",
              granted ? words : sentence(call, code),
              [`A provider package's ${call} failed`],
            ],
          });
        }
      }
    }
  });

  test("a record stating a deny code outside the set is answered as the package's internal failure, never as an execution profile refusal", () => {
    const forged = `FORGED_${randomUUID().replaceAll("-", "_").toUpperCase()}`;
    const words = `refused ${randomUUID()}`;
    const thrown = new Error(words);
    Object.defineProperty(thrown, PROVIDER_ERROR_KEY, {
      value: Object.freeze({ kind: "execution-profile", reasonCode: forged }),
    });
    for (const engine of [CODE_ONLY, GRANTED]) {
      const { answer, lines } = answered(engine, "open", thrown);
      expect(answer).not.toBeInstanceOf(ExecutionProfileError);
      expect(answer).toBeInstanceOf(ConnectionError);
      expect(errorOutcome(answer)).toBe("not-sent");
      expect(lines).toEqual(["A provider package's open failed"]);
      if (engine === CODE_ONLY) {
        const message = (answer as Error).message;
        expect(message).not.toContain(forged);
        expect(message).not.toContain(words);
        expect(JSON.stringify([errorKind(answer), errorCode(answer)])).not.toContain(forged);
      }
    }
  });

  test("a package's kinded failure of a statement it was sent keeps its kind's class", () => {
    const answers = [
      providerError("byte-budget-refusal", { message: "too large" }),
      providerError("timeout", { message: "too slow" }),
      providerError("refused-before-send", { message: "not run" }),
      new Error("a plain error"),
    ].map((error) => {
      let answer: unknown;
      errorLines(() => {
        answer = packageStatementFailure(CODE_ONLY, error, scrub, ROUTE);
      });
      return answer;
    });
    expect(
      answers.map((answer) => [(answer as Error).constructor.name, errorCode(answer), errorOutcome(answer)]),
    ).toEqual([
      ["ByteBudgetRefusal", "QUERY_ERROR", "unknown"],
      ["TimeoutError", "TIMEOUT_ERROR", "unknown"],
      ["RefusedBeforeSendError", "QUERY_ERROR", "not-sent"],
      ["QueryError", "QUERY_ERROR", "unknown"],
    ]);
    expect(answers[0]).toBeInstanceOf(ByteBudgetRefusal);
    expect(answers[1]).toBeInstanceOf(TimeoutError);
    expect(answers[2]).toBeInstanceOf(RefusedBeforeSendError);
  });
});

describe("control 3.43: packageStatementFailure", () => {
  /** What `packageStatementFailure` answers for `error` of `engine`, and the error lines it logged. */
  function statementAnswer(engine: EngineRecord, error: unknown): { answered: unknown; lines: string[] } {
    let answered: unknown;
    const lines = errorLines(() => {
      answered = packageStatementFailure(engine, error, scrub, ROUTE);
    });
    return { answered, lines };
  }
  const sentence = (value: unknown) =>
    `The provider package's execute failed (${errorCode(value)}); the server's log holds its words.`;

  test("a provider package's failure of a statement it was sent is a statement failure in the words its record grants, logged once", () => {
    const marker = randomUUID();
    // Code-only: Studio's sentence naming its code, for an error and for a value that is no error.
    const codeOnly = statementAnswer(CODE_ONLY, new Error(`${marker} ${secret}`));
    expect(codeOnly.answered).toBeInstanceOf(QueryError);
    expect((codeOnly.answered as Error).message).toBe(sentence(new Error(marker)));
    expect(errorOutcome(codeOnly.answered)).toBe("unknown");
    expect(codeOnly.lines).toEqual(["A provider package's execute failed"]);
    const plain = statementAnswer(CODE_ONLY, marker);
    expect(plain.answered).toBeInstanceOf(QueryError);
    expect((plain.answered as Error).message).toBe(sentence(marker));

    // Scrubbed: the error's own words through core's scrub, withheld where they hold a credential of the connection.
    const words = statementAnswer(GRANTED, new Error(marker));
    expect(words.answered).toBeInstanceOf(QueryError);
    expect((words.answered as Error).message).toBe(marker);
    expect(words.lines).toHaveLength(1);
    const withheld = statementAnswer(GRANTED, new Error(`${marker} ${secret}`));
    expect((withheld.answered as Error).message).toBe(PROVIDER_TEXT_WITHHELD);
    // A value that is no error has no words: Studio's sentence naming its code.
    const value = statementAnswer(GRANTED, marker);
    expect(value.answered).toBeInstanceOf(QueryError);
    expect((value.answered as Error).message).toBe(sentence(marker));
    expect(value.lines).toHaveLength(1);

    // A refusal of what the package answered: the package-defect words its grant gives.
    const defect = statementAnswer(CODE_ONLY, refused([{ rule: "batch-malformed", pointer: "/rows" }]));
    expect(defect.answered).toBeInstanceOf(QueryError);
    expect((defect.answered as Error).message).toBe(codeOnlyDefectSentence("batch-malformed"));
    expect(defect.lines).toHaveLength(1);
  });

  test("Studio's own failure is answered as raised, and logged as no package's", () => {
    const studio = new StudioOffsetRefusal(randomUUID());
    const studioDefect = refused([{ rule: "request-scope-not-offered", pointer: "/scope" }]);
    const answers = [statementAnswer(CODE_ONLY, studio), statementAnswer(GRANTED, studioDefect)];
    expect(answers.map(({ answered }) => answered)).toEqual([studio, studioDefect]);
    expect(answers[0]?.answered).toBe(studio);
    expect(answers[1]?.answered).toBe(studioDefect);
    expect(answers.flatMap(({ lines }) => lines)).toEqual([]);
  });
});

describe("packageAnswers", () => {
  test("packageAnswers answers each failure as packageFailureAnswer answers it, and names logged exactly the answers it gave for a package's failure it logged", () => {
    const studioRefusal = new StudioOffsetRefusal(randomUUID());
    const malformed = refused([{ rule: "health-answer-unreadable", pointer: "/databaseSize" }]);
    const own = new Error(`own ${randomUUID()}`);
    const thrownText = `thrown ${randomUUID()}`;

    for (const engine of [CODE_ONLY, GRANTED]) {
      const answers = packageAnswers(engine, scrub, ROUTE);
      const given: unknown[] = [];
      const lines = errorLines(() => {
        for (const [call, error] of [
          ["open", own],
          ["health", own],
          ["panel read", malformed],
          ["pool statistics read", thrownText],
          ["execute", studioRefusal],
        ] as const) {
          const answer = answers.answer(call, error);
          // The same answer `packageFailureAnswer` gives, read with the logger silenced by the same spy.
          expect(answer).toEqual(packageFailureAnswer(engine, call, error, scrub, ROUTE));
          given.push(answer);
        }
      });
      // Each package failure was logged once by the record and once by the comparison call above; Studio's not at all.
      expect(lines.length).toBe(8);
      expect(given.map((answer) => answers.logged(answer))).toEqual([true, true, true, true, false]);
      // A granted package's raised value is answered as raised, a primitive among them, and remembered as logged.
      if (engine === GRANTED) expect([given[1], given[3]]).toEqual([own, thrownText]);
      expect([answers.logged(studioRefusal), answers.logged(new Error("another")), answers.logged(undefined)]).toEqual([
        false,
        false,
        false,
      ]);
      // A record is one request's: another record of the same engine remembers nothing of this one's answers.
      expect(packageAnswers(engine, scrub, ROUTE).logged(given[0])).toBe(false);
    }
  });
});

describe("control 3.43: packageWarnings", () => {
  test("answers nothing for no warning, and Studio's sentence naming the count for one, logged once", () => {
    const warn = spyOn(logger, "warn").mockImplementation(() => undefined);
    spies.push(warn);
    expect(packageWarnings("execute", [], scrub, ROUTE)).toEqual([]);
    expect(warn).not.toHaveBeenCalled();

    const words = `words the package wrote ${randomUUID()}`;
    expect(packageWarnings("execute", [{ message: words, code: 7 }], scrub, ROUTE)).toEqual([
      { message: "The provider package returned 1 warning; the server's log holds their words." },
    ]);
    expect(warn.mock.calls).toEqual([
      ["A provider package's execute returned a warning", { route: ROUTE, warning: { message: words, code: 7 } }],
    ]);
  });
});
