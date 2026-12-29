import { describe, test, expect } from "bun:test";
import {
  DatabaseError,
  DatabaseConfigError,
  ConnectionError,
  AuthenticationError,
  PermissionDeniedError,
  PoolExhaustedError,
  QueryError,
  OffsetUnsupportedError,
  StudioObjectModelRefusal,
  StudioOffsetRefusal,
  TimeoutError,
  UnknownProviderError,
  FacetNotOfferedError,
  TransactionLostError,
  StudioProfileRefusal,
  RefusedBeforeSendError,
  RowBudgetRefusal,
  ByteBudgetRefusal,
  TimeBudgetRefusal,
  CutValueRefusal,
  SerialisedResultRefusal,
  StudioRowBudgetRefusal,
  StudioByteBudgetRefusal,
  StudioTimeBudgetRefusal,
  isDatabaseError,
  waitedSeconds,
  connectPhase,
  buildPhase,
  ExecutionProfileError,
} from "@/lib/db/errors";
import * as errorsModule from "@/lib/db/errors";
import { errorKind, errorOutcome } from "@/lib/db/error-record";
import { ApiErrorCode } from "@/lib/api/error-codes";

// ============================================================================
// Error Classes
// ============================================================================

describe("DatabaseError", () => {
  test('sets name to "DatabaseError"', () => {
    const err = new DatabaseError("test message");
    expect(err.name).toBe("DatabaseError");
  });

  test("stores message, provider, code, and query", () => {
    const err = new DatabaseError("msg", "postgres", ApiErrorCode.DATABASE_ERROR, "SELECT 1");
    expect(err.message).toBe("msg");
    expect(err.provider).toBe("postgres");
    expect(err.code).toBe(ApiErrorCode.DATABASE_ERROR);
    expect(err.query).toBe("SELECT 1");
  });

  test("is instanceof Error", () => {
    const err = new DatabaseError("test");
    expect(err).toBeInstanceOf(Error);
  });

  test("toJSON() returns structured object", () => {
    const err = new DatabaseError("test", "mysql", ApiErrorCode.QUERY_ERROR, "SELECT 1");
    const json = err.toJSON();
    expect(json).toEqual({
      name: "DatabaseError",
      message: "test",
      provider: "mysql",
      code: ApiErrorCode.QUERY_ERROR,
      query: "SELECT 1",
    });
  });

  test("toJSON() preserves a query at the preview limit", () => {
    const query = "A".repeat(100);
    const json = new DatabaseError("msg", "postgres", undefined, query).toJSON();
    expect(json.query).toBe(query);
    expect(json.query?.endsWith("...")).toBe(false);
  });

  test("toJSON() marks a query just beyond the preview limit", () => {
    const query = "A".repeat(101);
    const json = new DatabaseError("msg", "postgres", undefined, query).toJSON();
    expect(json.query).toBe("A".repeat(100) + "...");
    expect(json.query?.length).toBe(103);
    expect(json.query?.endsWith("...")).toBe(true);
  });

  test("toJSON() truncates query to 100 chars", () => {
    const longQuery = "A".repeat(200);
    const err = new DatabaseError("msg", "postgres", undefined, longQuery);
    const json = err.toJSON();
    expect((json.query as string).length).toBe(103); // substring(0,100) + '...'
    expect((json.query as string).endsWith("...")).toBe(true);
  });

  test("toJSON() returns undefined query when no query provided", () => {
    const err = new DatabaseError("msg");
    const json = err.toJSON();
    expect(json.query).toBeUndefined();
  });
});

describe("DatabaseConfigError", () => {
  test('sets name to "DatabaseConfigError"', () => {
    const err = new DatabaseConfigError("bad config");
    expect(err.name).toBe("DatabaseConfigError");
  });

  test("sets code to CONFIG_ERROR", () => {
    const err = new DatabaseConfigError("bad config", "postgres");
    expect(err.code).toBe("CONFIG_ERROR");
  });

  test("is instanceof DatabaseError and Error", () => {
    const err = new DatabaseConfigError("bad config");
    expect(err).toBeInstanceOf(DatabaseError);
    expect(err).toBeInstanceOf(Error);
  });
});

describe("UnknownProviderError", () => {
  const sentence = 'No provider for the connection type "acmefoo" is installed in this LibreDB Studio.';

  test("UnknownProviderError is a DatabaseConfigError with code PROVIDER_UNKNOWN and no provider", () => {
    const err = new UnknownProviderError({ reason: "unknown", typeId: "acmefoo", sentence });
    expect(err.name).toBe("UnknownProviderError");
    expect(err.code).toBe(ApiErrorCode.PROVIDER_UNKNOWN);
    expect(err.reason).toBe("unknown");
    expect(err.typeId).toBe("acmefoo");
    expect(err.message).toBe(sentence);
    expect(err.provider).toBeUndefined();
    expect(err.toJSON().code).toBe("PROVIDER_UNKNOWN");
    expect(err).toBeInstanceOf(DatabaseConfigError);
    expect(err).toBeInstanceOf(DatabaseError);
  });

  test("an absent type carries no type id", () => {
    const err = new UnknownProviderError({ reason: "absent", sentence: "no type" });
    expect(err.reason).toBe("absent");
    expect(err.typeId).toBeUndefined();
    expect(err.message).toBe("no type");
  });

  test("UnknownProviderError of a type that is not text has reason malformed and no typeId", () => {
    const err = new UnknownProviderError({ reason: "malformed", sentence: "not text" });
    expect(err.reason).toBe("malformed");
    expect(err.typeId).toBeUndefined();
    expect(err.message).toBe("not text");
    expect(err.code).toBe(ApiErrorCode.PROVIDER_UNKNOWN);
  });
});

describe("FacetNotOfferedError", () => {
  const sentence = '"vacuum" is not a maintenance operation LibreDB Studio offers on MySQL, which offers analyze.';

  test("FacetNotOfferedError is a DatabaseError carrying FACET_NOT_OFFERED, its engine, facet and operation", () => {
    const err = new FacetNotOfferedError(sentence, "mysql", "maintenance", "vacuum");
    expect(err.name).toBe("FacetNotOfferedError");
    expect(err.code).toBe(ApiErrorCode.FACET_NOT_OFFERED);
    expect(err.provider).toBe("mysql");
    expect(err.facet).toBe("maintenance");
    expect(err.operation).toBe("vacuum");
    expect(err.message).toBe(sentence);
    expect(err.toJSON().code).toBe("FACET_NOT_OFFERED");
    expect(err).toBeInstanceOf(FacetNotOfferedError);
    expect(err).toBeInstanceOf(DatabaseError);
    expect(err).not.toBeInstanceOf(DatabaseConfigError);
  });
});

describe("ConnectionError", () => {
  test('sets name to "ConnectionError"', () => {
    const err = new ConnectionError("conn fail");
    expect(err.name).toBe("ConnectionError");
  });

  test("stores host and port", () => {
    const err = new ConnectionError("fail", "postgres", "localhost", 5432);
    expect(err.host).toBe("localhost");
    expect(err.port).toBe(5432);
    expect(err.code).toBe("CONNECTION_ERROR");
  });

  test("is instanceof DatabaseError", () => {
    const err = new ConnectionError("fail");
    expect(err).toBeInstanceOf(DatabaseError);
  });
});

describe("TransactionLostError", () => {
  test("is a ConnectionError with the TRANSACTION_LOST code, its host and its port", () => {
    const err = new TransactionLostError("The transaction was lost", "postgres", "db.internal", 5432);
    expect(err).toBeInstanceOf(ConnectionError);
    expect(err.name).toBe("TransactionLostError");
    expect(err.code).toBe("TRANSACTION_LOST");
    expect(err.provider).toBe("postgres");
    expect(err.host).toBe("db.internal");
    expect(err.port).toBe(5432);
  });

  test("a TransactionLostError raised before anything was sent answers not-sent, and one raised without beforeSend answers unknown", () => {
    const beforeSend = new TransactionLostError("The transaction was lost", "postgres", "db.internal", 5432, {
      beforeSend: true,
    });
    const during = new TransactionLostError("The transaction was lost", "postgres", "db.internal", 5432);

    expect(Object.hasOwn(beforeSend, "outcome")).toBe(true);
    expect(beforeSend.outcome).toBe("not-sent");
    expect(Object.hasOwn(during, "outcome")).toBe(false);
    expect(errorOutcome(during)).toBe("unknown");
    for (const err of [beforeSend, during]) {
      expect(errorKind(err)).toBe("transaction-lost");
      expect(err.code).toBe("TRANSACTION_LOST");
    }
  });
});

describe("AuthenticationError", () => {
  test('sets name to "AuthenticationError"', () => {
    const err = new AuthenticationError("auth fail");
    expect(err.name).toBe("AuthenticationError");
  });

  test("sets code to AUTH_ERROR", () => {
    const err = new AuthenticationError("auth fail", "mysql");
    expect(err.code).toBe("AUTH_ERROR");
    expect(err.provider).toBe("mysql");
  });

  test("is instanceof DatabaseError", () => {
    const err = new AuthenticationError("fail");
    expect(err).toBeInstanceOf(DatabaseError);
  });
});

describe("PermissionDeniedError", () => {
  test('sets name to "PermissionDeniedError"', () => {
    expect(new PermissionDeniedError("denied").name).toBe("PermissionDeniedError");
  });

  test("sets code to PERMISSION_DENIED and keeps the provider and the statement", () => {
    const err = new PermissionDeniedError("denied", "postgres", "INSERT INTO orders VALUES (1)");
    expect(err.code).toBe("PERMISSION_DENIED");
    expect(err.provider).toBe("postgres");
    expect(err.query).toBe("INSERT INTO orders VALUES (1)");
  });

  test("is a DatabaseError and not a refused credential", () => {
    const err = new PermissionDeniedError("denied");
    expect(err).toBeInstanceOf(DatabaseError);
    expect(err).not.toBeInstanceOf(AuthenticationError);
  });
});

describe("PoolExhaustedError", () => {
  test('sets name to "PoolExhaustedError"', () => {
    const err = new PoolExhaustedError("pool full");
    expect(err.name).toBe("PoolExhaustedError");
  });

  test("stores poolSize", () => {
    const err = new PoolExhaustedError("pool full", "postgres", 10);
    expect(err.poolSize).toBe(10);
    expect(err.code).toBe("POOL_EXHAUSTED");
  });

  test("is instanceof DatabaseError", () => {
    const err = new PoolExhaustedError("fail");
    expect(err).toBeInstanceOf(DatabaseError);
  });
});

describe("QueryError", () => {
  test('sets name to "QueryError"', () => {
    const err = new QueryError("syntax error");
    expect(err.name).toBe("QueryError");
  });

  test("stores position and detail", () => {
    const err = new QueryError("fail", "postgres", "SELECT * FORM", 12, "near FORM");
    expect(err.position).toBe(12);
    expect(err.detail).toBe("near FORM");
    expect(err.query).toBe("SELECT * FORM");
    expect(err.code).toBe("QUERY_ERROR");
  });

  test("is instanceof DatabaseError", () => {
    const err = new QueryError("fail");
    expect(err).toBeInstanceOf(DatabaseError);
  });
});

describe("OffsetUnsupportedError", () => {
  test("is a QueryError a caller can tell apart from any other, with the provider's own sentence", () => {
    const err = new OffsetUnsupportedError("CQL has no OFFSET clause.", "cassandra", "SELECT * FROM t");
    expect(err).toBeInstanceOf(QueryError);
    expect(err.name).toBe("OffsetUnsupportedError");
    expect(err.message).toBe("CQL has no OFFSET clause.");
    expect(err.code).toBe("QUERY_ERROR");
    expect(err.provider).toBe("cassandra");
    expect(err.query).toBe("SELECT * FROM t");
    expect(err.outcome).toBe("not-sent");
    expect(new QueryError("syntax")).not.toBeInstanceOf(OffsetUnsupportedError);
  });
});

describe("StudioOffsetRefusal", () => {
  test("is an OffsetUnsupportedError only Studio raises, outcome not-sent", () => {
    const sentence = `refused ${crypto.randomUUID()}`;
    const err = new StudioOffsetRefusal(sentence, "postgres");
    expect(err).toBeInstanceOf(OffsetUnsupportedError);
    expect(err).toBeInstanceOf(QueryError);
    expect(err).not.toBeInstanceOf(RefusedBeforeSendError);
    expect(err.name).toBe("OffsetUnsupportedError");
    expect(err.message).toBe(sentence);
    expect(err.code).toBe("QUERY_ERROR");
    expect(err.provider).toBe("postgres");
    expect(err.query).toBeUndefined();
    expect(err.outcome).toBe("not-sent");
    expect(errorOutcome(err)).toBe("not-sent");
    expect(errorKind(err)).toBe("studio-offset-refusal");
    expect(errorKind(new OffsetUnsupportedError(sentence, "cassandra"))).toBe("offset-unsupported");
    expect(errorOutcome(new OffsetUnsupportedError(sentence, "cassandra"))).toBe("not-sent");
  });
});

describe("StudioObjectModelRefusal", () => {
  test("is a QueryError only Studio raises, outcome not-sent, of its own kind", () => {
    const sentence = `refused ${crypto.randomUUID()}`;
    const err = new StudioObjectModelRefusal(sentence);
    expect(err).toBeInstanceOf(QueryError);
    expect(err).not.toBeInstanceOf(RefusedBeforeSendError);
    expect(err).not.toBeInstanceOf(OffsetUnsupportedError);
    expect(err.name).toBe("QueryError");
    expect(err.message).toBe(sentence);
    expect(err.code).toBe("QUERY_ERROR");
    expect(err.provider).toBeUndefined();
    expect(err.query).toBeUndefined();
    expect(err.outcome).toBe("not-sent");
    expect(errorOutcome(err)).toBe("not-sent");
    expect(errorKind(err)).toBe("studio-object-model-refusal");
  });
});

describe("budget refusal classes", () => {
  const BUDGET_REFUSALS = [
    RowBudgetRefusal,
    ByteBudgetRefusal,
    TimeBudgetRefusal,
    CutValueRefusal,
    SerialisedResultRefusal,
  ] as const;

  test.each(BUDGET_REFUSALS.map((Class) => [Class.name, Class] as const))(
    "each is a QueryError named QueryError, with its provider and statement, and is no refusal before send: %s",
    (_name, Class) => {
      const sentence = `refused ${crypto.randomUUID()}`;
      const err = new Class(sentence, "postgres", "SELECT 1");
      expect(err).toBeInstanceOf(Class);
      expect(err).toBeInstanceOf(QueryError);
      expect(err).toBeInstanceOf(DatabaseError);
      expect(err).not.toBeInstanceOf(RefusedBeforeSendError);
      expect(err).not.toBeInstanceOf(TimeoutError);
      expect(err.name).toBe("QueryError");
      expect(err.message).toBe(sentence);
      expect(err.code).toBe("QUERY_ERROR");
      expect(err.provider).toBe("postgres");
      expect(err.query).toBe("SELECT 1");
      for (const Other of BUDGET_REFUSALS) if (Other !== Class) expect(err).not.toBeInstanceOf(Other);
    },
  );

  test("none answers an outcome of its own", () => {
    for (const Class of BUDGET_REFUSALS) {
      const err = new Class("refused", "postgres");
      expect(err.outcome, Class.name).toBeUndefined();
      expect(Object.hasOwn(err, "outcome"), Class.name).toBe(false);
    }
  });

  const STUDIO_BUDGET_REFUSALS = [
    [StudioRowBudgetRefusal, RowBudgetRefusal, "studio-row-budget-refusal"],
    [StudioByteBudgetRefusal, ByteBudgetRefusal, "studio-byte-budget-refusal"],
    [StudioTimeBudgetRefusal, TimeBudgetRefusal, "studio-time-budget-refusal"],
  ] as const;

  test.each(
    STUDIO_BUDGET_REFUSALS.map(([Studio, Parent, kind]) => [Studio.name, Parent.name, Studio, Parent, kind] as const),
  )(
    "Studio's %s is a %s named QueryError, with its provider and statement, and is neither other budget",
    (_studio, _parent, Studio, Parent, kind) => {
      const sentence = `refused ${crypto.randomUUID()}`;
      const err = new Studio(sentence, "postgres", "SELECT 1");
      expect(err).toBeInstanceOf(Parent);
      expect(err).toBeInstanceOf(QueryError);
      expect(err).toBeInstanceOf(DatabaseError);
      expect(err).not.toBeInstanceOf(RefusedBeforeSendError);
      expect(err).not.toBeInstanceOf(TimeoutError);
      for (const [OtherStudio, OtherParent] of STUDIO_BUDGET_REFUSALS) {
        if (OtherStudio === Studio) continue;
        expect(err).not.toBeInstanceOf(OtherStudio);
        expect(err).not.toBeInstanceOf(OtherParent);
      }
      expect(err.name).toBe("QueryError");
      expect(err.message).toBe(sentence);
      expect(err.code).toBe("QUERY_ERROR");
      expect(err.provider).toBe("postgres");
      expect(err.query).toBe("SELECT 1");
      expect(err.outcome).toBeUndefined();
      expect(Object.hasOwn(err, "outcome")).toBe(false);
      expect(errorKind(err)).toBe(kind);
    },
  );

  test("no class holds all three budgets: StudioBudgetRefusal is no export", () => {
    expect(Object.keys(errorsModule)).not.toContain("StudioBudgetRefusal");
  });
});

describe("TimeoutError", () => {
  test('sets name to "TimeoutError"', () => {
    const err = new TimeoutError("timed out");
    expect(err.name).toBe("TimeoutError");
  });

  test("stores timeout and query", () => {
    const err = new TimeoutError("timed out", "postgres", 30000, "SELECT pg_sleep(60)");
    expect(err.timeout).toBe(30000);
    expect(err.query).toBe("SELECT pg_sleep(60)");
    expect(err.code).toBe("TIMEOUT_ERROR");
  });

  test("is instanceof DatabaseError", () => {
    const err = new TimeoutError("fail");
    expect(err).toBeInstanceOf(DatabaseError);
  });
});

// ============================================================================
// Type Guards
// ============================================================================

describe("isDatabaseError", () => {
  test("returns true for DatabaseError instances", () => {
    expect(isDatabaseError(new DatabaseError("err"))).toBe(true);
  });

  test("returns true for subclass instances", () => {
    expect(isDatabaseError(new ConnectionError("err"))).toBe(true);
    expect(isDatabaseError(new QueryError("err"))).toBe(true);
  });

  test("returns false for plain Error", () => {
    expect(isDatabaseError(new Error("plain"))).toBe(false);
  });

  test("returns false for non-error values", () => {
    expect(isDatabaseError("string")).toBe(false);
    expect(isDatabaseError(null)).toBe(false);
    expect(isDatabaseError(undefined)).toBe(false);
  });
});

describe("waitedSeconds", () => {
  test("tenths below 10 s, never fewer than 0.1", () => {
    expect(waitedSeconds(0)).toBe("0.1 seconds");
    expect(waitedSeconds(30)).toBe("0.1 seconds");
    expect(waitedSeconds(300)).toBe("0.3 seconds");
    expect(waitedSeconds(1500)).toBe("1.5 seconds");
    expect(waitedSeconds(9940)).toBe("9.9 seconds");
  });

  test("the singular for one second", () => {
    expect(waitedSeconds(1000)).toBe("1 second");
    expect(waitedSeconds(1040)).toBe("1 second");
  });

  test("whole seconds from 10 s up", () => {
    expect(waitedSeconds(9960)).toBe("10 seconds");
    expect(waitedSeconds(10_000)).toBe("10 seconds");
    expect(waitedSeconds(20_232)).toBe("20 seconds");
  });
});

describe("connectPhase", () => {
  const SENTENCE =
    /^The connection got no answer after (\d+(?:\.\d)?) seconds?: check the address, the port, the network path and that the server is running\.$/;

  test("a connect that returns returns", async () => {
    await expect(connectPhase(async () => {})).resolves.toBeUndefined();
  });

  test("a deadline in the connect is a ConnectionError naming the wait, with the provider and the cause, never a query", async () => {
    const deadline = new TimeoutError("The server did not answer the request within 10 s.", "postgres", 10000);
    const error = await connectPhase(async () => {
      await new Promise((resolve) => setTimeout(resolve, 250));
      throw deadline;
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConnectionError);
    expect(error).not.toBeInstanceOf(TimeoutError);
    const failure = error as ConnectionError;
    const match = SENTENCE.exec(failure.message);
    expect(match).not.toBeNull();
    expect(Number(match?.[1])).toBeGreaterThanOrEqual(0.2);
    expect(Number(match?.[1])).toBeLessThan(2);
    expect(failure.provider).toBe("postgres");
    expect(failure.cause).toBe(deadline);
    expect(failure.message.toLowerCase()).not.toContain("query");
  });

  test("every other failure passes through as it was raised", async () => {
    const refused = new ConnectionError("No answer from db.test:6443 after 10 seconds: check the address.");
    const denied = new AuthenticationError("bad token", "postgres");
    expect(await connectPhase(() => Promise.reject(refused)).catch((e: unknown) => e)).toBe(refused);
    expect(await connectPhase(() => Promise.reject(denied)).catch((e: unknown) => e)).toBe(denied);
  });

  test("a failure the connect raises keeps its identity and answers not-sent", async () => {
    const raised = [
      new ConnectionError("No answer from db.test:5432", "postgres"),
      new AuthenticationError("bad token", "postgres"),
      new DatabaseConfigError("bad config", "postgres"),
      new StudioProfileRefusal("refused", "PROFILE_UNSUPPORTED_TARGET"),
    ];
    const rejections = await Promise.all(
      raised.map((error) => connectPhase(() => Promise.reject(error)).catch((e: unknown) => e)),
    );
    expect(rejections).toEqual(raised);
    rejections.forEach((rejection, index) => expect(rejection).toBe(raised[index]));
    for (const error of raised) expect(error.outcome).toBe("not-sent");
    const outside = new ConnectionError("Connection terminated unexpectedly", "postgres");
    expect(outside.outcome).toBeUndefined();
    expect(Object.keys(outside)).not.toContain("outcome");
    const raw = new Error("socket hang up");
    expect(await connectPhase(() => Promise.reject(raw)).catch((e: unknown) => e)).toBe(raw);
    expect(Object.keys(raw)).toEqual([]);
  });

  test("a connect deadline becomes a ConnectionError that answers not-sent", async () => {
    const deadline = new TimeoutError("The server did not answer the request within 10 s.", "postgres", 10000);
    const error = await connectPhase(() => Promise.reject(deadline)).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConnectionError);
    expect((error as ConnectionError).outcome).toBe("not-sent");
    expect(deadline.outcome).toBeUndefined();
  });
});

describe("buildPhase", () => {
  test("marks a database error and an execution profile refusal not-sent, keeping each instance", async () => {
    const raised = [
      new DatabaseConfigError("bad config", "postgres"),
      new ConnectionError("No answer from db.test:5432", "postgres"),
      new ExecutionProfileError("refused", "PROFILE_UNSUPPORTED_TARGET"),
      new StudioProfileRefusal("refused", "PROFILE_UNSUPPORTED_TARGET"),
    ];
    const rejections = await Promise.all(
      raised.map((error) => buildPhase(() => Promise.reject(error)).catch((e: unknown) => e)),
    );
    rejections.forEach((rejection, index) => expect(rejection).toBe(raised[index]));
    for (const error of raised) expect(error.outcome).toBe("not-sent");
  });

  test("passes any other value unmarked", async () => {
    const raw = new Error("socket hang up");
    expect(await buildPhase(() => Promise.reject(raw)).catch((e: unknown) => e)).toBe(raw);
    expect(Object.keys(raw)).toEqual([]);
    const text = "not an error";
    expect(await buildPhase(() => Promise.reject(text)).catch((e: unknown) => e)).toBe(text);
  });

  test("resolves to what the build answers", async () => {
    const built = { built: true };
    expect(await buildPhase(async () => built)).toBe(built);
  });
});
