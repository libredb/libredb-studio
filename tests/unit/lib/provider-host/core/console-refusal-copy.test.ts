/**
 * A refusal a provider package throws from its own copy of the SDK (src/lib/provider-host/core/console.ts): a published
 * provider package inlines the SDK code it imports, so a `CallRefusalError` its result source throws is an instance of
 * the package's copy of the class, never of Studio's. The console reads such a refusal by its record, as it reads one of
 * its own copy, so a page whose pump a package refuses answers `refused` with the package's refusals.
 *
 * The package's copy is made the way a published package makes it (tests/helpers/sdk-copy.ts): the SDK's published
 * `calls` export inlined into one file in a scratch directory and loaded a second time from there.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import {
  BATCH_MAX_BYTES,
  CALL_REFUSAL_KEY,
  type CallContext,
  type CallRefusal,
  CallRefusalError,
  callRefusalSentence,
  envReader,
  type ExecuteAnswer,
  PAGE_MAX_BYTES,
  type PumpLimits,
  type ResultSource,
} from "@libredb/provider-sdk/calls";
import { type ConsoleCalls, type ConsoleSession, consoleCalls } from "@/lib/provider-host/core/console";
import { createPageBudget } from "@/lib/provider-host/core/page-budget";
import { removeScratch, scratchDirectory } from "../../../../helpers/provider-artifacts";
import { inlinedSdkCopy } from "../../../../helpers/sdk-copy";

const HOUR = 3_600_000;
const LIMITS: PumpLimits = { maxRows: 100, maxBytes: PAGE_MAX_BYTES, batchMaxBytes: BATCH_MAX_BYTES };

/** The package's copy of the SDK's refusal class. */
let PackageCallRefusalError: typeof CallRefusalError;
let scratch = "";

beforeAll(async () => {
  scratch = scratchDirectory("studio-sdk-copy-");
  ({ CallRefusalError: PackageCallRefusalError } = await inlinedSdkCopy<{
    CallRefusalError: typeof CallRefusalError;
  }>("calls", scratch));
});

afterAll(() => removeScratch(scratch));

let calls: ConsoleCalls;

beforeEach(() => {
  calls = consoleCalls(createPageBudget(1));
});

/** A session whose execute answers `source`, and no other call. */
function sessionOf(source: ResultSource): ConsoleSession {
  return {
    calls: {
      console: {
        execute: { honours: ["params", "offset"] },
        cancel: "not-offered",
        endScope: "not-offered",
        transaction: "not-offered",
      },
      objects: { tree: "not-offered", source: "not-offered" },
      maintenance: { run: "not-offered", preview: "not-offered" },
      monitoring: { panel: "not-offered", poolStats: "not-offered" },
    },
    readOnlyStatements: false,
    execute: async (): Promise<ExecuteAnswer> => ({
      results: [source],
      warnings: [],
      executionTimeMs: 1,
      pageApplied: true,
    }),
  };
}

function contextOf(): CallContext {
  return { deadline: Date.now() + HOUR, signal: new AbortController().signal, env: envReader([], () => undefined) };
}

/** A source whose first pull throws `error`, and that records its closes. */
function throwingSource(error: unknown) {
  const seen = { closes: 0 };
  const source: ResultSource = {
    columns: [{ name: "v" }],
    next: async () => {
      throw error;
    },
    close: async () => {
      seen.closes += 1;
    },
  };
  return { source, seen };
}

/** One execute of `source` on the file's console calls. */
function run(source: ResultSource) {
  return calls.executeCall(
    sessionOf(source),
    { statement: "select 1", page: { limit: 100, offset: 0 } },
    contextOf(),
    () => LIMITS,
    { late: () => {}, cancelFailed: () => {} },
  );
}

/** The refusal a package's own pump raises once the call's deadline passed. */
const DEADLINE_PASSED: CallRefusal = { rule: "call-deadline-passed", pointer: "" };

describe("a refusal a provider package throws from its own copy of the SDK", () => {
  test("the copy's class is not Studio's, and its refusal states the same sentence", () => {
    const thrown = new PackageCallRefusalError([DEADLINE_PASSED]);
    expect(PackageCallRefusalError).not.toBe(CallRefusalError);
    expect(thrown instanceof CallRefusalError).toBe(false);
    expect(thrown.message).toBe(callRefusalSentence(DEADLINE_PASSED));
  });

  test("a page whose result source throws the copy's refusal answers refused with the package's refusals", async () => {
    const cause = new Error("the package's own deadline reason");
    const { source, seen } = throwingSource(new PackageCallRefusalError([DEADLINE_PASSED], { cause }));
    const record = await run(source);
    expect(record).toEqual({ kind: "refused", called: true, refusals: [DEADLINE_PASSED], cause });
    expect(seen.closes).toBe(1);
  });

  test("a page whose result source throws a malformed record ends the call with the SDK's TypeError", async () => {
    const thrown = Object.defineProperty(new Error("refused"), CALL_REFUSAL_KEY, { value: { refusals: "none" } });
    const { source, seen } = throwingSource(thrown);
    const ended = await run(source).catch((error: unknown) => error);
    expect(ended).toBeInstanceOf(TypeError);
    expect(ended).toHaveProperty("message", "The call refusal record's refusals is not an array.");
    expect(seen.closes).toBe(1);
  });

  test("a page whose result source throws Studio's own refusal answers the same record", async () => {
    const { source } = throwingSource(new CallRefusalError([DEADLINE_PASSED]));
    expect(await run(source)).toEqual({ kind: "refused", called: true, refusals: [DEADLINE_PASSED] });
  });
});
