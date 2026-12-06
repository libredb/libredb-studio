/**
 * The testing kits' card and reading checks read a package's manifest with one validator, compiled on the first check
 * of the process and reused by every check after it, of either kit, and each check still answers what it answered when
 * it compiled its own.
 *
 * The SDK's manifest validate module is mocked with its own exports, `compileManifestValidator` wrapped to count its
 * calls, so the count observes the call the compile's cost lives in. The mock is process-wide, so this is a file of its
 * own: the runner starts a process per file, and the mock reaches no other test file. Nothing here is timed.
 */
import { describe, expect, mock, test } from "bun:test";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { plantedCardManifest, plantedReadingManifest } from "../helpers/planted-reading";

const VALIDATE = path.resolve(import.meta.dir, "../../src/manifest/validate.ts");
const real = { ...(await import(VALIDATE)) };
const compile: typeof real.compileManifestValidator = real.compileManifestValidator;
let compiles = 0;

mock.module(VALIDATE, () => ({
  ...real,
  compileManifestValidator: (bytes: Uint8Array) => {
    compiles += 1;
    return compile(bytes);
  },
}));

const { checkAgentCard, checkAgentReading } = await import("@libredb/provider-sdk/testing");
const { defineProvider, envReader } = await import("@libredb/provider-sdk/calls");
type ProviderImpl = import("@libredb/provider-sdk/calls").ProviderImpl<{ readonly session: string }>;
type ProviderFunction = import("@libredb/provider-sdk/calls").ProviderFunction;
type AgentReadingAnswer = import("@libredb/provider-sdk/calls").AgentReadingAnswer;

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- a draft manifest a case bends before it is defined.
type Json = Record<string, any>;

/** A planted implementation whose reading answers `answer`. */
function impl(answer: AgentReadingAnswer): ProviderImpl {
  return {
    open: async () => ({ handle: { session: "s" } }),
    close: async () => {},
    health: async () => ({ databaseSize: "0 B", cacheHitRatio: "100%", slowQueries: [], activeSessions: [] }),
    console: { execute: async () => ({ results: [], warnings: [], executionTimeMs: 0, pageApplied: false }) },
    agent: { reading: async () => answer },
  };
}

/** A planted card package whose check accepts, its manifest changed by `change`. */
function cardModule(change: (manifest: Json) => void = () => {}) {
  const manifest = plantedCardManifest();
  change(manifest);
  const accepting = (() => ({ accepted: true })) as ProviderFunction;
  return defineProvider(manifest, impl({ kind: "rows", columns: [], rows: [] }), {
    exampledb: { checkResize: accepting },
  });
}

/** A candidate writing the planted card's required fields and one limit. */
const candidate = {
  space: "team-a",
  ownerKind: "Deployment",
  current: { limits: { low: "1" } },
  proposed: { limits: {} },
};

describe("the testing kits' manifest validator", () => {
  test("the card and reading checks compile the manifest validator once per process and answer as before", async () => {
    expect(compiles).toBe(0);

    expect(checkAgentCard(cardModule(), { engine: "exampledb", candidate })).toEqual({
      kind: "checked",
      check: { accepted: true },
    });
    const refused = checkAgentCard(
      cardModule((m) => (m.engines[0].statementLanguageData.agent.card.change = "index")),
      { engine: "exampledb", candidate },
    );
    expect(refused.kind).toBe("manifest-refused");
    if (refused.kind === "manifest-refused") {
      expect(refused.refusals.map((refusal) => ("rule" in refusal ? refusal.rule : refusal.code))).toEqual([
        "agent-card-change-studio",
      ]);
    }
    // A refusal left on the shared validator is not read by the next check.
    expect(checkAgentCard(cardModule(), { engine: "exampledb", candidate })).toEqual({
      kind: "checked",
      check: { accepted: true },
    });

    for (const value of [randomUUID(), randomUUID()]) {
      const rows: AgentReadingAnswer = { kind: "rows", columns: [{ name: "widget" }], rows: [[value]] };
      const reader = defineProvider(plantedReadingManifest(), impl(rows));
      const options = {
        engine: "exampledb",
        handle: { session: "s" },
        ctx: {
          deadline: Date.now() + 60_000,
          signal: new AbortController().signal,
          env: envReader([], () => undefined),
        },
        reading: "sample",
        input: { space: "a" },
        maxBytes: 65_536,
      };
      expect(await checkAgentReading(reader, options)).toEqual({
        kind: "read",
        request: { reading: "sample", input: { space: "a" }, maxRows: 50, maxBytes: 65_536 },
        answer: rows,
      });
    }

    expect(compiles).toBe(1);
  });
});
