/**
 * The error record: one kind per error class, the API or deny code, the engine's SQLSTATE, and whether the statement
 * may have reached the database. Held by seeded property tests where a property is over generated values.
 *
 * The generator is mulberry32 with fixed seeds, written here rather than taken from a property-testing library, as in
 * libredb-studio-plugins/sdk/tests/values/codec.test.ts. Every assertion message names the seed and the case, so a failure
 * can be replayed by running that seed alone. Every marker and credential is generated at run time, so no source line
 * holds one.
 */
import { describe, expect, test } from "bun:test";
import { ApiErrorCode } from "@/lib/api/error-codes";
import {
  ERROR_KINDS,
  type ErrorKind,
  isStatementPosition,
  PROVIDER_ERROR_KEY,
  PROVIDER_ERROR_KINDS,
  PROVIDER_ERROR_POSITION_KEY,
  PROVIDER_PROFILE_DENY_CODES,
  providerError,
} from "@libredb/provider-sdk/errors";
import {
  EXECUTION_PROFILE_DENY_CODES,
  type ErrorRecord,
  errorCode,
  errorKind,
  errorOutcome,
  packageErrorKind,
  packageErrorPosition,
} from "@/lib/db/error-record";
import * as errorsModule from "@/lib/db/errors";
import {
  AuthenticationError,
  ByteBudgetRefusal,
  ConnectionError,
  connectPhase,
  CutValueRefusal,
  DatabaseConfigError,
  DatabaseError,
  EngineNotInUseError,
  ExecutionProfileError,
  FacetNotOfferedError,
  PackageEngineUnsupportedError,
  ProviderUnavailableError,
  OffsetUnsupportedError,
  PermissionDeniedError,
  PoolExhaustedError,
  ProviderTextWithheldError,
  QueryCancelledError,
  QueryError,
  ReadAllowanceExceededError,
  RefusedBeforeSendError,
  RowBudgetRefusal,
  SerialisedResultRefusal,
  StudioByteBudgetRefusal,
  StudioObjectModelRefusal,
  StudioOffsetRefusal,
  StudioProfileRefusal,
  StudioRowBudgetRefusal,
  StudioTimeBudgetRefusal,
  StudioTimeoutRefusal,
  TimeBudgetRefusal,
  TimeoutError,
  TransactionLostError,
  UnknownProviderError,
} from "@/lib/db/errors";
import { errorRecord, isStudioRefusal, type ProviderTextScrub } from "@/lib/db/operations/provider-text";
import { secretForms } from "@/lib/db/utils/server-text";

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SEEDS = [1, 7, 42, 2026, 0x5eed] as const;
const CASES_PER_SEED = 200;

const int = (random: () => number, below: number) => Math.floor(random() * below);
const pick = <T>(random: () => number, values: readonly T[]): T => values[int(random, values.length)];

const UPPER_DIGITS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";

/** A SQLSTATE: five digits or upper-case letters, with a digit. */
function generatedSqlState(random: () => number): string {
  const chars = Array.from({ length: 5 }, () => pick(random, [...UPPER_DIGITS]));
  chars[int(random, 5)] = String(int(random, 10));
  return chars.join("");
}

/** A text of the error, generated, with no form of the scrub's credential. */
const marker = () => `marker-${crypto.randomUUID()}`;

/** A scrub whose forms are generated and occur in no text these tests build. */
const scrub: ProviderTextScrub = { type: "postgres", forms: secretForms([crypto.randomUUID()]) };

type ErrorClass = abstract new (...args: never[]) => Error;

/** Each class errors.ts exports, its kind, and an instance carrying `text` in every text field it has. */
const CLASSES: readonly (readonly [ErrorClass, ErrorKind, (text: string) => Error])[] = [
  [DatabaseError, "database", (text) => new DatabaseError(text, "postgres", undefined, text)],
  [DatabaseConfigError, "config", (text) => new DatabaseConfigError(text, "postgres")],
  [
    UnknownProviderError,
    "unknown-provider",
    (text) => new UnknownProviderError({ reason: "unknown", typeId: text, sentence: text }),
  ],
  [
    ProviderUnavailableError,
    "provider-unavailable",
    (text) => new ProviderUnavailableError(text, text, ["PROVIDER_LOAD_FAILED"]),
  ],
  [
    PackageEngineUnsupportedError,
    "package-engine-unsupported",
    (text) => new PackageEngineUnsupportedError(text, text),
  ],
  [FacetNotOfferedError, "not-offered", (text) => new FacetNotOfferedError(text, "mysql", "maintenance", text)],
  [ConnectionError, "connection", (text) => new ConnectionError(text, "postgres", text, 5432)],
  [TransactionLostError, "transaction-lost", (text) => new TransactionLostError(text, "postgres", text, 5432)],
  [AuthenticationError, "authentication", (text) => new AuthenticationError(text, "postgres", { fixStatement: text })],
  [PermissionDeniedError, "permission", (text) => new PermissionDeniedError(text, "postgres", text)],
  [PoolExhaustedError, "pool-exhausted", (text) => new PoolExhaustedError(text, "postgres", 10)],
  [QueryError, "query", (text) => new QueryError(text, "postgres", text, 3, text)],
  [OffsetUnsupportedError, "offset-unsupported", (text) => new OffsetUnsupportedError(text, "cassandra", text)],
  [StudioOffsetRefusal, "studio-offset-refusal", (text) => new StudioOffsetRefusal(text, "sqlite")],
  [StudioObjectModelRefusal, "studio-object-model-refusal", (text) => new StudioObjectModelRefusal(text)],
  [RefusedBeforeSendError, "refused-before-send", (text) => new RefusedBeforeSendError(text, "postgres", text)],
  [ReadAllowanceExceededError, "read-allowance-exceeded", (text) => new ReadAllowanceExceededError(text, "postgres")],
  [RowBudgetRefusal, "row-budget-refusal", (text) => new RowBudgetRefusal(text, "postgres", text)],
  [ByteBudgetRefusal, "byte-budget-refusal", (text) => new ByteBudgetRefusal(text, "postgres", text)],
  [TimeBudgetRefusal, "time-budget-refusal", (text) => new TimeBudgetRefusal(text, "postgres", text)],
  [CutValueRefusal, "cut-value-refusal", (text) => new CutValueRefusal(text, "mssql", text)],
  [SerialisedResultRefusal, "serialised-result-refusal", (text) => new SerialisedResultRefusal(text, "mssql", text)],
  [StudioRowBudgetRefusal, "studio-row-budget-refusal", (text) => new StudioRowBudgetRefusal(text, "postgres", text)],
  [
    StudioByteBudgetRefusal,
    "studio-byte-budget-refusal",
    (text) => new StudioByteBudgetRefusal(text, "postgres", text),
  ],
  [
    StudioTimeBudgetRefusal,
    "studio-time-budget-refusal",
    (text) => new StudioTimeBudgetRefusal(text, "postgres", text),
  ],
  [TimeoutError, "timeout", (text) => new TimeoutError(text, "postgres", 1000, text)],
  [StudioTimeoutRefusal, "studio-timeout-refusal", (text) => new StudioTimeoutRefusal(text, "postgres", 1000)],
  [QueryCancelledError, "cancelled", (text) => new QueryCancelledError(text, "postgres", text)],
  [ExecutionProfileError, "execution-profile", (text) => new ExecutionProfileError(text, "UNSUPPORTED_PROFILE")],
  [
    StudioProfileRefusal,
    "studio-profile-refusal",
    (text) => new StudioProfileRefusal(text, "PROFILE_UNSUPPORTED_BY_PROVIDER"),
  ],
  [ProviderTextWithheldError, "provider-text-withheld", (text) => new ProviderTextWithheldError(text, "postgres")],
];

/**
 * The same instance re-parented onto a prototype that inherits from its class's, which is what `class X extends C`
 * makes and what a provider's own subclass constructor sets with `Object.setPrototypeOf`.
 */
function asSubclass(error: Error): Error {
  return Object.setPrototypeOf(error, Object.create(Object.getPrototypeOf(error))) as Error;
}

/** Every instance: one of each class, and one of a subclass of each. */
function everyInstance(): { readonly error: Error; readonly label: string }[] {
  return CLASSES.flatMap(([Class, , make]) => [
    { error: make(marker()), label: Class.name },
    { error: asSubclass(make(marker())), label: `a subclass of ${Class.name}` },
  ]);
}

async function throughConnect(error: unknown): Promise<unknown> {
  return connectPhase(() => Promise.reject(error)).catch((raised: unknown) => raised);
}

describe("kinds", () => {
  test.each(CLASSES.map(([Class, kind, make]) => [Class.name, kind, make] as const))(
    "each error class answers its own kind: %s is %s",
    (_name, kind, make) => {
      expect(errorKind(make(marker()))).toBe(kind);
    },
  );

  test.each(CLASSES.map(([Class, kind, make]) => [Class.name, kind, make] as const))(
    "a subclass declared elsewhere answers its nearest core class's kind: a subclass of %s is %s",
    (_name, kind, make) => {
      expect(errorKind(asSubclass(make(marker())))).toBe(kind);
    },
  );

  test("a connection error answers connection, whatever its own kind field says", () => {
    for (const own of [
      "timeout",
      "unreachable",
      "aborted",
      "too-large",
      "redirect",
      "encoding",
      "tls",
      "network",
    ] as const) {
      const error = Object.assign(new ConnectionError(marker()), { kind: own });
      expect(error.kind).toBe(own);
      expect(errorKind(error)).toBe("connection");
    }
  });

  test("a value that is no error class answers internal", () => {
    for (const value of [new Error(marker()), new TypeError("fetch failed"), marker(), undefined, null, 7]) {
      expect(errorKind(value)).toBe("internal");
      expect(errorCode(value)).toBe(ApiErrorCode.INTERNAL_ERROR);
    }
    expect(errorKind({ kind: "connection", code: "CONNECTION_ERROR" })).toBe("internal");
    expect(errorKind(Object.create(null))).toBe("internal");
  });

  test("an engine that is not in use is a configuration refusal under a code of its own", () => {
    const error = new EngineNotInUseError(marker(), "acmeidle");
    expect([errorKind(error), errorCode(error), errorOutcome(error)]).toEqual([
      "config",
      ApiErrorCode.ENGINE_NOT_IN_USE,
      "unknown",
    ]);
  });

  test("every class errors.ts exports has exactly one kind, and no two share one but the engine not in use", () => {
    const exported = (Object.values(errorsModule) as unknown[])
      .filter((value): value is ErrorClass => typeof value === "function" && value.prototype instanceof Error)
      .filter((value) => value !== EngineNotInUseError);
    expect(exported.map((Class) => Class.name).sort()).toEqual(CLASSES.map(([Class]) => Class.name).sort());
    const kinds = exported.map((Class) => errorKind(Object.create(Class.prototype)));
    expect(kinds).not.toContain("internal");
    expect(new Set(kinds).size).toBe(exported.length);
    expect([...kinds, "internal"].sort()).toEqual([...ERROR_KINDS].sort());
  });
});

describe("outcome", () => {
  class LocalRefusal extends RefusedBeforeSendError {
    constructor(message: string) {
      super(message, "postgres");
      Object.setPrototypeOf(this, LocalRefusal.prototype);
    }
  }

  test("a refusal before send answers not-sent wherever it is raised", async () => {
    const makers = [
      () => new RefusedBeforeSendError(marker(), "postgres"),
      () => new ReadAllowanceExceededError(marker(), "postgres"),
      () => new LocalRefusal(marker()),
    ];
    for (const make of makers) expect(errorOutcome(make())).toBe("not-sent");
    const raised = await Promise.all(makers.map((make) => throughConnect(make())));
    for (const error of raised) expect(errorOutcome(error)).toBe("not-sent");
    expect(errorKind(new LocalRefusal(marker()))).toBe("refused-before-send");
  });

  test("a refusal of an offset, a provider's or Studio's, answers not-sent wherever it is raised", async () => {
    for (const make of [
      () => new OffsetUnsupportedError(marker(), "cassandra"),
      () => new StudioOffsetRefusal(marker(), "sqlite"),
    ]) {
      expect(errorOutcome(make())).toBe("not-sent");
      expect(errorOutcome(await throughConnect(make()))).toBe("not-sent");
    }
  });

  test("Studio's refusal of a level or a kind the object model does not state answers not-sent wherever it is raised", async () => {
    const refusal = new StudioObjectModelRefusal(marker());
    expect(errorOutcome(refusal)).toBe("not-sent");
    expect(errorOutcome(await throughConnect(refusal))).toBe("not-sent");
  });

  test("a connection error raised by a statement answers unknown", () => {
    expect(errorOutcome(new ConnectionError(marker(), "postgres"))).toBe("unknown");
    expect(errorOutcome(Object.assign(new ConnectionError(marker()), { truncated: true }))).toBe("unknown");
  });

  test("every other class answers unknown", () => {
    for (const [Class, , make] of CLASSES) {
      const made = make(marker());
      if (
        made instanceof RefusedBeforeSendError ||
        made instanceof OffsetUnsupportedError ||
        made instanceof StudioObjectModelRefusal
      )
        continue;
      expect(errorOutcome(made), Class.name).toBe("unknown");
    }
    for (const value of [new Error(marker()), marker(), undefined]) expect(errorOutcome(value)).toBe("unknown");
  });
});

describe("round trip", () => {
  const roundTrip = (record: ErrorRecord): unknown => JSON.parse(JSON.stringify(record));

  test("every record built from a generated instance of every class crosses JSON unchanged", async () => {
    const cases: Promise<{ readonly label: string; readonly error: unknown }>[] = [];
    for (const seed of SEEDS) {
      const random = mulberry32(seed);
      for (const [Class, , make] of CLASSES) {
        for (let n = 0; n < CASES_PER_SEED; n++) {
          const label = `seed ${seed}, ${Class.name}, case ${n}`;
          const error = make(`${marker()} ${int(random, 1_000_000)}`);
          if (error instanceof DatabaseError && random() < 0.5) error.sqlstate = generatedSqlState(random);
          const raised = random() < 0.5 ? throughConnect(error) : Promise.resolve(error);
          cases.push(raised.then((settled) => ({ label, error: settled })));
        }
      }
    }
    for (const { label, error } of await Promise.all(cases)) {
      const record = errorRecord(scrub, error);
      expect(roundTrip(record), label).toEqual(record);
    }
  });
});

describe("no text", () => {
  test("no record holds any text the error carries", async () => {
    const keys = new Set(["kind", "code", "sqlState", "engineCode", "outcome", "sessionState"]);
    const texts = CLASSES.map(() => marker());
    const raised = await Promise.all(CLASSES.map(([, , make], index) => throughConnect(make(texts[index]))));
    CLASSES.forEach(([Class, , make], index) => {
      for (const error of [make(texts[index]), raised[index]]) {
        const record = errorRecord(scrub, error);
        expect(JSON.stringify(record), Class.name).not.toContain(texts[index]);
        for (const key of Object.keys(record)) expect(keys.has(key), `${Class.name}: ${key}`).toBe(true);
      }
    });
  });
});

describe("carries what today's branches read", () => {
  test("Studio's own refusals are told apart by kind", () => {
    for (const { error, label } of everyInstance()) {
      const kind = errorRecord(scrub, error).kind;
      const studio = [
        "read-allowance-exceeded",
        "studio-row-budget-refusal",
        "studio-byte-budget-refusal",
        "studio-time-budget-refusal",
        "studio-timeout-refusal",
        "studio-profile-refusal",
        "studio-offset-refusal",
        "studio-object-model-refusal",
      ];
      expect(studio.includes(kind), label).toBe(isStudioRefusal(error));
    }
  });

  test("a refusal before send is told apart by kind and outcome", () => {
    for (const { error, label } of everyInstance()) {
      const record = errorRecord(scrub, error);
      const refused = error instanceof RefusedBeforeSendError;
      expect(record.kind === "refused-before-send" || record.kind === "read-allowance-exceeded", label).toBe(refused);
      expect(record.outcome === "not-sent", label).toBe(
        refused || error instanceof OffsetUnsupportedError || error instanceof StudioObjectModelRefusal,
      );
    }
  });

  test("the agent's environment failures are told apart by kind (ENVIRONMENT_FAILURES in src/lib/agent/tools.ts)", () => {
    const environmentFailures = [ConnectionError, PoolExhaustedError, DatabaseConfigError, StudioObjectModelRefusal];
    const environmentKinds = new Set<ErrorKind>([
      "studio-object-model-refusal",
      "connection",
      "transaction-lost",
      "pool-exhausted",
      "config",
      "unknown-provider",
      "provider-unavailable",
    ]);
    for (const { error, label } of everyInstance()) {
      expect(environmentKinds.has(errorRecord(scrub, error).kind), label).toBe(
        environmentFailures.some((Class) => error instanceof Class),
      );
    }
  });

  test("a profile refusal's code is its reason code", () => {
    for (const reasonCode of EXECUTION_PROFILE_DENY_CODES) {
      for (const error of [
        new ExecutionProfileError(marker(), reasonCode),
        new StudioProfileRefusal(marker(), reasonCode),
      ]) {
        expect(errorRecord(scrub, error).code).toBe(reasonCode);
        expect(errorCode(asSubclass(error))).toBe(reasonCode);
      }
    }
  });
});

describe("a provider package's record", () => {
  /** An `Error` carrying `record` under the registered key, as `providerError` brands one, the record left as given. */
  function branded(record: unknown, error: object = new Error(randomMarker())): object {
    Object.defineProperty(error, PROVIDER_ERROR_KEY, { value: record });
    return error;
  }
  const randomMarker = () => `marker ${crypto.randomUUID()}`;

  test("a package's thrown record is read for its kind, outcome and codes, and anything else is internal", () => {
    // Every provider kind the SDK brands is read back as itself, and the legacy readings stay internal.
    for (const kind of PROVIDER_ERROR_KINDS) {
      const raised = providerError(kind, { message: randomMarker() });
      expect({ kind, read: packageErrorKind(raised) }).toEqual({ kind, read: { kind } });
      expect([kind, errorKind(raised), errorCode(raised), errorOutcome(raised)]).toEqual([
        kind,
        "internal",
        ApiErrorCode.INTERNAL_ERROR,
        "unknown",
      ]);
    }
    // The members the record carries, and a record not frozen, which is read the same.
    const engineCode = `E${crypto.randomUUID().slice(0, 8)}`;
    expect(
      packageErrorKind(
        providerError("transaction-lost", { message: "ended", outcome: "not-sent", engineCode, sqlState: "08006" }),
      ),
    ).toEqual({ kind: "transaction-lost", outcome: "not-sent", engineCode, sqlState: "08006" });
    expect(packageErrorKind(branded({ kind: "refused-before-send", outcome: "not-sent" }))).toEqual({
      kind: "refused-before-send",
      outcome: "not-sent",
    });
    expect(packageErrorKind(branded(Object.create(null, { kind: { value: "query", enumerable: true } })))).toEqual({
      kind: "query",
    });

    // A getter anywhere is never run: the brand and each member are read as own data properties only.
    let reads = 0;
    const spy = () => {
      reads += 1;
      return "query";
    };
    const accessorBrand = new Error(randomMarker());
    Object.defineProperty(accessorBrand, PROVIDER_ERROR_KEY, { get: spy });
    const accessorKind = branded(Object.defineProperty({}, "kind", { get: spy, enumerable: true }));
    const accessorCode = branded(
      Object.defineProperty({ kind: "query" }, "engineCode", { get: spy, enumerable: true }),
    );

    class KindHolder {
      readonly kind = "query";
    }
    const internal: [string, unknown][] = [
      ["no brand", new Error(randomMarker())],
      ["a primitive", randomMarker()],
      ["nothing", undefined],
      ["a brand on a value that is no Error", branded({ kind: "query" }, {})],
      ["an inherited brand", Object.create(providerError("query", { message: randomMarker() }))],
      ["a brand that is an accessor", accessorBrand],
      ["a kind that is an accessor", accessorKind],
      ["a code that is an accessor", accessorCode],
      ["a record that is null", branded(null)],
      ["a record that is a string", branded("query")],
      ["a record that is an array", branded(["query"])],
      ["a record of a class", branded(new KindHolder())],
      ["a record with a member the SDK does not define", branded({ kind: "query", [crypto.randomUUID()]: true })],
      ["a record with a symbol member", branded({ kind: "query", [Symbol(randomMarker())]: true })],
      ["a record with no kind", branded({ engineCode: "E1" })],
      ["a core kind", branded({ kind: "studio-timeout-refusal" })],
      ["an internal kind", branded({ kind: "internal" })],
      ["an unknown kind", branded({ kind: crypto.randomUUID() })],
      ["an outcome of unknown", branded({ kind: "query", outcome: "unknown" })],
      ["a not-sent claim on a kind that may not claim it", branded({ kind: "query", outcome: "not-sent" })],
      ["a malformed engine code", branded({ kind: "query", engineCode: `${crypto.randomUUID()} x` })],
      ["an engine code that is no string", branded({ kind: "query", engineCode: 1146 })],
      ["a malformed SQLSTATE", branded({ kind: "query", sqlState: "EPIPE" })],
      ["a SQLSTATE that is no string", branded({ kind: "query", sqlState: 42_000 })],
    ];
    for (const [name, value] of internal)
      expect({ name, read: packageErrorKind(value) }).toEqual({ name, read: { kind: "internal" } });
    expect(reads).toBe(0);
  });

  test("the position a package's query error states is read beside its kind, and one that is no whole number from 1 is left out with the kind kept", () => {
    const stated = providerError("query", { message: randomMarker(), sqlState: "42703", position: 8 });
    expect([packageErrorKind(stated), packageErrorPosition(stated)]).toEqual([{ kind: "query", sqlState: "42703" }, 8]);
    expect(packageErrorPosition(providerError("query", { message: randomMarker(), position: 1 }))).toBe(1);
    expect(packageErrorPosition(providerError("query", { message: randomMarker() }))).toBeUndefined();

    // A position no package states through the SDK, a getter's never run.
    let reads = 0;
    const refused: [string, PropertyDescriptor][] = [
      ["zero", { value: 0 }],
      ["a fraction", { value: 1.5 }],
      ["a number past the safe ones", { value: 2 ** 53 }],
      ["text", { value: "8" }],
      ["an accessor", { get: () => (reads += 1) }],
    ];
    for (const [name, place] of refused) {
      // The SDK's own rule refuses each value, so Studio reads none of them.
      if ("value" in place) expect([name, isStatementPosition(place.value)]).toEqual([name, false]);
      const raised = branded({ kind: "query" }) as Error;
      Object.defineProperty(raised, PROVIDER_ERROR_POSITION_KEY, place);
      expect([name, packageErrorKind(raised), packageErrorPosition(raised)]).toEqual([
        name,
        { kind: "query" },
        undefined,
      ]);
    }
    expect(reads).toBe(0);
  });

  test("a package's stated deny code is read from an execution-profile record, and a code outside the set, on another kind, of another type or behind an accessor is internal", () => {
    // Every code the SDK lets a package state is one of Studio's deny codes, and is read back as stated.
    for (const reasonCode of PROVIDER_PROFILE_DENY_CODES) {
      expect(EXECUTION_PROFILE_DENY_CODES).toContain(reasonCode);
      const raised = providerError("execution-profile", { message: randomMarker(), reasonCode });
      expect({ reasonCode, read: packageErrorKind(raised) }).toEqual({
        reasonCode,
        read: { kind: "execution-profile", reasonCode },
      });
    }
    // No code stated: the kind alone.
    expect(packageErrorKind(providerError("execution-profile", { message: randomMarker() }))).toEqual({
      kind: "execution-profile",
    });

    // A hand-built record the SDK would refuse is read as internal, so its code is never passed through.
    let reads = 0;
    const spy = () => {
      reads += 1;
      return "PROFILE_PRIVILEGES_TOO_BROAD";
    };
    const internal: [string, unknown][] = [
      ["a code outside the set", branded({ kind: "execution-profile", reasonCode: crypto.randomUUID() })],
      ["a code only Studio writes", branded({ kind: "execution-profile", reasonCode: "PROFILE_ENGINE_NOT_REVIEWED" })],
      [
        "Studio's code for no read-only path",
        branded({ kind: "execution-profile", reasonCode: "PROFILE_UNSUPPORTED_BY_PROVIDER" }),
      ],
      ["a code that is no string", branded({ kind: "execution-profile", reasonCode: 7 })],
      ["a code on another kind", branded({ kind: "permission", reasonCode: "PROFILE_PRIVILEGES_TOO_BROAD" })],
      [
        "a code that is an accessor",
        branded(Object.defineProperty({ kind: "execution-profile" }, "reasonCode", { get: spy, enumerable: true })),
      ],
    ];
    for (const [name, value] of internal)
      expect({ name, read: packageErrorKind(value) }).toEqual({ name, read: { kind: "internal" } });
    expect(reads).toBe(0);
  });

  test("a package's fix statement is read from an authentication record, and one the SDK would refuse, on another kind or behind an accessor is internal", () => {
    const fixStatement = `ALTER USER <name> ADD KEY PAIR k PUBLIC_KEY = '${randomMarker()}'`;
    expect(packageErrorKind(providerError("authentication", { message: randomMarker(), fixStatement }))).toEqual({
      kind: "authentication",
      fixStatement,
    });
    let reads = 0;
    const spy = () => {
      reads += 1;
      return fixStatement;
    };
    const internal: [string, unknown][] = [
      ["a statement on another kind", branded({ kind: "connection", fixStatement })],
      ["an empty statement", branded({ kind: "authentication", fixStatement: "" })],
      ["a statement holding a bidirectional override", branded({ kind: "authentication", fixStatement: "a\u202eb" })],
      ["a statement that is no string", branded({ kind: "authentication", fixStatement: 7 })],
      [
        "a statement that is an accessor",
        branded(Object.defineProperty({ kind: "authentication" }, "fixStatement", { get: spy, enumerable: true })),
      ],
    ];
    for (const [name, value] of internal)
      expect({ name, read: packageErrorKind(value) }).toEqual({ name, read: { kind: "internal" } });
    expect(reads).toBe(0);
  });
});
