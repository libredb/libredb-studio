/**
 * The agent reading facade (src/lib/api/agent-reading.ts): one curated reading of a provider package's engine runs
 * through the host core's agent reading call on the engine's read-only statement session, under a deadline of the
 * statement timeout from its own start and the caller's signal, and its answer is held before any agent code reads it:
 * the review gate and the budget check first, rows as a result held to the byte budget in the caller's refusal, a
 * declared refusal and an over-ceiling as outcomes, the time refusal at the deadline with the stopped call handed to the
 * caller's hold, a package's failure in the words its record grants, and a request Studio should never have built as
 * Studio's own defect, the package never called.
 *
 * The package is written into a scratch providers directory and admitted by Studio's boot admission
 * (tests/helpers/package-session-fixture.ts); its engine states the planted reading of a planted language its register
 * row grants by the data's digest (tests/helpers/declared-agent-language.ts), and each package function calls the hook
 * the case sets. A stop is driven by a short real deadline settled with a plain `await` before asserting, and the
 * package's promise is settled by the test afterwards. Paths are the scratch directory's real paths, the same step on
 * every platform; every password and marker is generated at run time.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { AgentReadingRequest, CallContext } from "@libredb/provider-sdk/calls";
import type { AgentCuratedReading } from "@libredb/provider-sdk/manifest";
import { type AgentReadingCall, runAgentReading } from "@/lib/api/agent-reading";
import { readOnlyStatementSession } from "@/lib/api/editor-provider";
import { clearProviderCache } from "@/lib/db/factory";
import { errorOutcome } from "@/lib/db/error-record";
import { QueryError, StudioProfileRefusal, StudioTimeBudgetRefusal } from "@/lib/db/errors";
import { RunReadAllowance } from "@/lib/db/read-allowance";
import type { EngineConnection, EngineRecord } from "@/lib/db/server-catalog";
import type { ReadOnlyStatementBudget } from "@/lib/db/types";
import { HostDefectError } from "@/lib/provider-host/access";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import { acmereadReading, acmereadReadingData } from "../../../helpers/declared-agent-language";
import { admittedManifest, declaredLanguageSha256, withStatementLanguageData } from "../../../helpers/package-catalog";
import { admitSessionPackages, type SessionPackage, setHooks } from "../../../helpers/package-session-fixture";
import { removeScratch, scratchDirectory } from "../../../helpers/provider-artifacts";

beforeAll(() => installHostCore(createHostCore(), "test"));
afterAll(forgetHostCore);

const unhandled: unknown[] = [];
const onUnhandled = (reason: unknown): void => {
  unhandled.push(reason);
};
beforeAll(() => {
  process.on("unhandledRejection", onUnhandled);
});
afterAll(() => {
  process.off("unhandledRejection", onUnhandled);
  expect(unhandled).toEqual([]);
});

/** The planted language, a neutral name of this file's own. */
const LANGUAGE = "acmeagentread";
const ROUTE = "agent-reading-test";
/** The engine states the planted reading, offers the reading call, honours readOnly, and is reviewed. */
const READING = "acmeagentreading";
/** The same package under a row that does not grant agent execution. */
const UNREVIEWED = "acmeagentreadingunrev";

/** The planted language's data with its reading, built once: its texts carry markers generated at run time. */
const DATA = acmereadReadingData(LANGUAGE, "run_acmeagentread_read");
/** The engine edit that states `DATA`, a copy of it, and requests its language. */
const statesReading = (engine: Record<string, Record<string, unknown>>) => {
  engine.agent = { statementLanguage: LANGUAGE };
  withStatementLanguageData(engine as never, DATA);
};
const packageOf = (name: string, engine: string): SessionPackage => ({
  name,
  engine,
  honours: ["readOnly"],
  offered: ["agent.reading"],
  edit: statesReading,
});
/** The register row's grant of the planted language, reviewed by the digest of the data the engine declares. */
const languageGrant = (engine: string) => ({
  statementLanguage: LANGUAGE,
  languageSha256: declaredLanguageSha256(
    admittedManifest(engine, statesReading, ["readOnly"], (manifest) => {
      (manifest.calls as Record<string, unknown>).agent = { reading: "offered" };
    }),
  ),
});
const providers = scratchDirectory("studio-agent-reading-");
let engines: Map<string, EngineRecord>;

beforeAll(async () => {
  engines = await admitSessionPackages(
    providers,
    [packageOf("acme-agent-reading", READING), packageOf("acme-agent-reading-unrev", UNREVIEWED)],
    {
      [READING]: { agentExecution: true, readRootsRequired: false, ...languageGrant(READING) },
      [UNREVIEWED]: { agentExecution: false, readRootsRequired: false },
    },
  );
});
afterAll(async () => {
  await clearProviderCache();
  removeScratch(providers);
});

/** A connection of `id`'s engine with a generated password. */
function connectionOf(id: string): EngineConnection {
  return { id: `conn-${randomUUID()}`, name: "AR", type: id, host: "db.local", password: randomUUID() } as never;
}

/** What one reading hook received. */
interface ReadingSeen {
  readonly request: AgentReadingRequest;
  readonly ctx: CallContext;
}

/**
 * The agent reading target of a fresh connection of the planted engine, opened by the read-only statement session's
 * opener, each reading calling `reading` after recording what it received, every open counted in `opens`; and the
 * read-only execute's target of the same opening.
 */
async function readingSession(reading: (seen: ReadingSeen) => Promise<unknown>) {
  const seen: ReadingSeen[] = [];
  let opens = 0;
  setHooks(READING, {
    open: () => {
      opens += 1;
      return Promise.resolve({ handle: { session: randomUUID() } });
    },
    close: () => Promise.resolve(),
    health: () => Promise.resolve({ databaseSize: "1", cacheHitRatio: "1", slowQueries: [], activeSessions: [] }),
    execute: () => Promise.resolve({ results: [], warnings: [], executionTimeMs: 0, pageApplied: false }),
    reading: (_handle, request, ctx) => {
      const call = { request: request as AgentReadingRequest, ctx: ctx as CallContext };
      seen.push(call);
      return reading(call);
    },
  });
  const opened = await readOnlyStatementSession(
    { role: "admin" },
    connectionOf(READING),
    engines.get(READING) as never,
  );
  return { ...opened, seen, opens: () => opens };
}

const budgetOf = (over: Partial<ReadOnlyStatementBudget> = {}): ReadOnlyStatementBudget => ({
  statementTimeoutMs: 60_000,
  maxResultRows: 200,
  maxResultBytes: 262_144,
  ...over,
});

/** The refusal the caller raises past the bytes, its sentence naming both counts. */
class BytesRefused extends Error {}

/** One call of the facade for the planted reading, each member overridable, recording what it was handed. */
function callOf(over: Partial<AgentReadingCall> = {}) {
  const held: Promise<void>[] = [];
  const answered: unknown[] = [];
  const call: AgentReadingCall = {
    reading: acmereadReading(LANGUAGE),
    input: { space: "a" },
    budget: budgetOf(),
    caller: new AbortController().signal,
    route: ROUTE,
    holdUntilSettled: (settled) => {
      held.push(Promise.resolve(settled).then(() => undefined));
    },
    refuseBytes: (bytes, allowed) => new BytesRefused(`${bytes} bytes past ${allowed}`),
    packageAnswered: (answer) => {
      answered.push(answer);
    },
    ...over,
  };
  return { call, held, answered };
}

/** What `run` rejected with. */
async function failure(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  throw new Error("The reading was expected to fail, and it answered.");
}

describe("runAgentReading", () => {
  test("a reading's rows are answered as a result, the package asked for the reading's ceiling and the budget's bytes, on the one read-only statement session", async () => {
    const value = randomUUID();
    const { agent, statements, seen, opens } = await readingSession(() =>
      Promise.resolve({
        kind: "rows",
        columns: [{ name: "widget", type: "text" }, { name: "count" }],
        rows: [
          [value, 1],
          ["beta", BigInt(10)],
        ],
      }),
    );
    // One open serves the run's statements and its readings.
    expect(opens()).toBe(1);
    expect(agent.session as unknown).toBe(statements.session);
    expect(agent.engine).toBe(statements.engine);

    const { call } = callOf({ input: { space: "a", filter: value } });
    const outcome = await runAgentReading(agent, call);
    expect(outcome).toEqual({
      kind: "rows",
      result: {
        rows: [
          { widget: value, count: 1 },
          { widget: "beta", count: "10" },
        ],
        fields: ["widget", "count"],
        columnTypes: { widget: "text" },
        rowCount: 2,
        executionTime: expect.any(Number),
      },
    });
    expect(seen.map(({ request }) => request)).toEqual([
      { reading: "sample", input: { space: "a", filter: value }, maxRows: 50, maxBytes: 262_144 },
    ]);
    // The context carries the session's environment, no read allowance outside a run, and the deadline ahead.
    expect(() => seen[0]?.ctx.env.get("PATH")).toThrow();
    expect(Object.hasOwn(seen[0]?.ctx as object, "readAllowance")).toBe(false);
    expect((seen[0]?.ctx.deadline ?? 0) > Date.now()).toBe(true);
  });

  test("a reading's rows past the byte budget are refused in the caller's refusal, none kept", async () => {
    const { agent } = await readingSession(() =>
      Promise.resolve({ kind: "rows", columns: [{ name: "w" }], rows: [["x".repeat(40)], ["y".repeat(40)]] }),
    );
    const { call } = callOf({ budget: budgetOf({ maxResultBytes: 60 }) });
    const refused = await failure(() => runAgentReading(agent, call));
    expect(refused).toBeInstanceOf(BytesRefused);
    expect((refused as Error).message).toMatch(/^\d+ bytes past 60$/);
  });

  test("a declared refusal and an over-ceiling are answered as outcomes, never as rows", async () => {
    const refusedSession = await readingSession(() => Promise.resolve({ kind: "refused", code: "SAMPLER_OFFLINE" }));
    const { call } = callOf();
    const refusal = call.reading.refusals?.find(({ code }) => code === "SAMPLER_OFFLINE");
    if (refusal === undefined) throw new Error("the planted reading states no SAMPLER_OFFLINE refusal");
    // Answered with the row the reading states for its code, so a caller words it without looking the code up.
    expect(await runAgentReading(refusedSession.agent, call)).toEqual({
      kind: "refused",
      code: "SAMPLER_OFFLINE",
      refusal,
    });
    const declared = await readingSession(() => Promise.resolve({ kind: "over-ceiling" }));
    expect(await runAgentReading(declared.agent, callOf().call)).toEqual({ kind: "over-ceiling" });
    // Rows past the ceiling the request carried are the reading's over-ceiling, none of them read.
    const past = await readingSession(({ request }) =>
      Promise.resolve({
        kind: "rows",
        columns: [{ name: "n" }],
        rows: Array.from({ length: request.maxRows + 1 }, (_, index) => [index]),
      }),
    );
    expect(await runAgentReading(past.agent, callOf().call)).toEqual({ kind: "over-ceiling" });
  });

  test("an engine off the review record is refused by name before the host core or the package is read", async () => {
    const { agent, seen } = await readingSession(() => Promise.resolve({ kind: "over-ceiling" }));
    const unreviewed = { ...agent, engine: engines.get(UNREVIEWED) as EngineRecord };
    const refused = await failure(() => runAgentReading(unreviewed, callOf().call));
    expect(refused).toBeInstanceOf(StudioProfileRefusal);
    expect((refused as StudioProfileRefusal).reasonCode).toBe("PROFILE_ENGINE_NOT_REVIEWED");
    expect(seen).toEqual([]);
    // A budget that is not whole positive numbers is refused before the package too.
    const budget = await failure(() =>
      runAgentReading(agent, callOf({ budget: budgetOf({ maxResultBytes: 0 }) }).call),
    );
    expect(budget).toBeInstanceOf(QueryError);
    expect(seen).toEqual([]);
  });

  test("a reading its deadline stopped is the time refusal, its settlement handed to the caller's hold", async () => {
    const pending = Promise.withResolvers<unknown>();
    const { agent } = await readingSession(() => pending.promise);
    const { call, held } = callOf({ budget: budgetOf({ statementTimeoutMs: 50 }) });
    const timed = await failure(() => runAgentReading(agent, call));
    expect(timed).toBeInstanceOf(StudioTimeBudgetRefusal);
    expect((timed as Error).message).toContain("no answer within 50ms");
    expect(errorOutcome(timed)).toBe("unknown");
    expect(held).toHaveLength(1);
    pending.resolve({ kind: "over-ceiling" });
    await Promise.all(held);
  });

  test("a package that throws, and one that answers outside the reading's forms, end in its statement failure in its granted words, handed to packageAnswered once", async () => {
    const thrown = new Error(randomUUID());
    const throwing = await readingSession(() => Promise.reject(thrown));
    const first = callOf();
    const failed = await failure(() => runAgentReading(throwing.agent, first.call));
    expect(failed).toBeInstanceOf(QueryError);
    expect(first.answered).toEqual([failed]);

    const planted = randomUUID();
    const malformed = await readingSession(() => Promise.resolve({ kind: "refused", code: planted }));
    const second = callOf();
    const refused = await failure(() => runAgentReading(malformed.agent, second.call));
    expect(refused).toBeInstanceOf(QueryError);
    expect((refused as Error).message).toContain("agent-reading-answer-unreadable");
    expect((refused as Error).message).not.toContain(planted);
    expect(second.answered).toEqual([refused]);
  });

  test("an input outside the reading's stated schema is Studio's host defect, and the package is never called", async () => {
    const { agent, seen } = await readingSession(() => Promise.resolve({ kind: "over-ceiling" }));
    const { call, answered } = callOf({ input: { space: "Not_A_Label" } });
    const defect = await failure(() => runAgentReading(agent, call));
    expect(defect).toBeInstanceOf(HostDefectError);
    expect((defect as HostDefectError).refusals).toEqual([
      { rule: "request-input-value-refused", pointer: "/input/space" },
    ]);
    expect(answered).toEqual([]);
    expect(seen).toEqual([]);
    // A reading the engine does not state is refused the same way.
    const unstated: AgentCuratedReading = { ...acmereadReading(LANGUAGE), id: "gauge" };
    const other = await failure(() => runAgentReading(agent, callOf({ reading: unstated }).call));
    expect((other as HostDefectError).refusals).toEqual([{ rule: "request-reading-not-stated", pointer: "/reading" }]);
    expect(seen).toEqual([]);
  });

  test("a budget carrying the run's read allowance hands the reading's context the host's service over it", async () => {
    const { agent, seen } = await readingSession(({ ctx }) => {
      ctx.readAllowance?.charge(3);
      return Promise.resolve({ kind: "over-ceiling" });
    });
    const allowance = new RunReadAllowance(10, { scope: "call" });
    await runAgentReading(agent, callOf({ budget: budgetOf({ readAllowance: allowance }) }).call);
    expect(typeof seen[0]?.ctx.readAllowance?.charge).toBe("function");
    expect(allowance.spent()).toBe(3);
  });
});
