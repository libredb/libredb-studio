/**
 * The testing kit's agent reading check holds a package's curated reading to what Studio's host does with it: the
 * manifest read by the schema and its rules, the request built from the reading as the host builds it and checked
 * before the package is called, and the answer read by its closed forms, so a package author tests a reading without
 * Studio. The package is planted and engine-neutral (tests/helpers/planted-reading.ts).
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  type AgentReadingAnswer,
  type AgentReadingRequest,
  type CallContext,
  defineProvider,
  envReader,
  ProviderDefinitionError,
  type ProviderImpl,
  type ProviderModule,
} from "@libredb/provider-sdk/calls";
import { checkAgentReading } from "@libredb/provider-sdk/testing";
import { plantedReadingManifest } from "../helpers/planted-reading";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- a draft manifest a case bends before it is defined.
type Json = Record<string, any>;

interface Handle {
  readonly session: string;
}

/**
 * A planted package whose reading answers `answer`, each call recorded in `calls`, its manifest changed by `change`.
 */
function planted(
  answer: (request: AgentReadingRequest) => AgentReadingAnswer,
  change: (manifest: Json) => void = () => {},
): { readonly module: ProviderModule; readonly calls: AgentReadingRequest[] } {
  const calls: AgentReadingRequest[] = [];
  const impl: ProviderImpl<Handle> = {
    open: async () => ({ handle: { session: "s" } }),
    close: async () => {},
    health: async () => ({ databaseSize: "0 B", cacheHitRatio: "100%", slowQueries: [], activeSessions: [] }),
    console: { execute: async () => ({ results: [], warnings: [], executionTimeMs: 0, pageApplied: false }) },
    agent: {
      reading: async (_handle, request) => {
        calls.push(request);
        return answer(request);
      },
    },
  };
  const manifest = plantedReadingManifest();
  change(manifest);
  return { module: defineProvider(manifest, impl), calls };
}

const handle: Handle = { session: "s" };
const ctx = (): CallContext => ({
  deadline: Date.now() + 60_000,
  signal: new AbortController().signal,
  env: envReader([], () => undefined),
});

describe("checkAgentReading", () => {
  // One title per case: each kit check compiles the manifest schema, which takes most of a second under coverage on CI.
  const value = randomUUID();
  const rows: AgentReadingAnswer = { kind: "rows", columns: [{ name: "widget" }], rows: [[value]] };
  const options = (reading: string, input: Record<string, string>) => ({
    engine: "exampledb",
    handle,
    ctx: ctx(),
    reading,
    input,
    maxBytes: 65_536,
  });

  test("the host asks for the reading's own ceiling, and the kit answers what the host reads", async () => {
    const { module, calls } = planted(() => rows);
    expect(await checkAgentReading(module, options("sample", { space: "a" }))).toEqual({
      kind: "read",
      request: { reading: "sample", input: { space: "a" }, maxRows: 50, maxBytes: 65_536 },
      answer: rows,
    });
    expect(calls).toHaveLength(1);
  });

  test("a request outside the stated input is refused before the package is called", async () => {
    const { module, calls } = planted(() => rows);
    expect(await checkAgentReading(module, options("sample", { space: "Not_A_Label" }))).toEqual({
      kind: "request-refused",
      refusals: [{ rule: "request-input-value-refused", pointer: "/input/space" }],
    });
    expect(calls).toHaveLength(0);
  });

  test("a reading the engine does not state is refused before the package is called", async () => {
    const { module, calls } = planted(() => rows);
    expect(await checkAgentReading(module, options("gauge", { space: "a" }))).toEqual({
      kind: "request-refused",
      refusals: [{ rule: "request-reading-not-stated", pointer: "/reading" }],
    });
    expect(calls).toHaveLength(0);
  });

  test("an answer outside the closed forms is refused", async () => {
    const undeclared = planted(() => ({ kind: "refused", code: "SAMPLER_GONE" }));
    expect(await checkAgentReading(undeclared.module, options("sample", { space: "a" }))).toEqual({
      kind: "answer-refused",
      refusals: [{ rule: "agent-reading-answer-unreadable", pointer: "/code" }],
    });
  });

  test("an answer past the ceiling reads as over-ceiling", async () => {
    const past = planted((request) => ({
      kind: "rows",
      columns: [],
      rows: Array.from({ length: request.maxRows + 1 }, () => []),
    }));
    expect(await checkAgentReading(past.module, options("sample", { space: "a" }))).toMatchObject({
      kind: "read",
      answer: { kind: "over-ceiling" },
    });
  });

  test("a manifest the schema's rules refuse is never called", async () => {
    const misnamed = planted(
      () => rows,
      (manifest) => {
        manifest.engines[0].statementLanguageData.agent.readings[0].id = "query";
      },
    );
    expect(await checkAgentReading(misnamed.module, options("query", { space: "a" }))).toEqual({
      kind: "manifest-refused",
      refusals: [
        {
          code: "PROVIDER_SCHEMA_INVALID",
          rule: "agent-reading-id-reserved",
          pointer: "/engines/0/statementLanguageData/agent/readings/0/id",
        },
      ],
    });
    expect(misnamed.calls).toHaveLength(0);
  });

  test("an engine the manifest does not declare, and a module the host would refuse, are the test's defect", async () => {
    const { module } = planted(() => ({ kind: "over-ceiling" }));
    const options = { handle, ctx: ctx(), reading: "sample", input: { space: "a" }, maxBytes: 65_536 };
    await expect(checkAgentReading(module, { ...options, engine: "other" })).rejects.toThrow(RangeError);
    const broken = { ...module, impl: { ...module.impl, agent: {} } } as ProviderModule;
    await expect(checkAgentReading(broken, { ...options, engine: "exampledb" })).rejects.toThrow(
      ProviderDefinitionError,
    );
  });
});
