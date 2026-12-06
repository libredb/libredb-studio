/**
 * The testing kit's recommendation card check holds a package's card to what Studio's host does with it: the manifest
 * read by the schema and its rules, the candidate read by the card's stated fields before the package is called, and
 * the check called twice with the arguments Studio hands it, each answer held to the slot's form and to the card's
 * declared codes and leaf paths, so a package author tests a card without Studio. The package is planted and
 * engine-neutral (tests/helpers/planted-reading.ts).
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  type AgentCardValues,
  defineProvider,
  type ProviderFunction,
  ProviderDefinitionError,
  type ProviderImpl,
  type ProviderModule,
} from "@libredb/provider-sdk/calls";
import { type AgentCardCheckFailure, checkAgentCard } from "@libredb/provider-sdk/testing";
import { plantedCardManifest } from "../helpers/planted-reading";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- a draft manifest a case bends before it is defined.
type Json = Record<string, any>;

interface Handle {
  readonly session: string;
}

/** What the planted check was handed, call by call. */
interface Recorded {
  readonly self: unknown;
  readonly args: readonly unknown[];
}

/**
 * A planted package whose card's check is `check`, each call recorded in `calls`, its manifest changed by `change`.
 */
function planted(
  check: ProviderFunction,
  change: (manifest: Json) => void = () => {},
): { readonly module: ProviderModule; readonly calls: Recorded[] } {
  const calls: Recorded[] = [];
  const impl: ProviderImpl<Handle> = {
    open: async () => ({ handle: { session: "s" } }),
    close: async () => {},
    health: async () => ({ databaseSize: "0 B", cacheHitRatio: "100%", slowQueries: [], activeSessions: [] }),
    console: { execute: async () => ({ results: [], warnings: [], executionTimeMs: 0, pageApplied: false }) },
    agent: { reading: async () => ({ kind: "rows", columns: [], rows: [] }) },
  };
  const manifest = plantedCardManifest();
  change(manifest);
  const recording = function (this: unknown, ...args: unknown[]): unknown {
    calls.push({ self: this, args });
    return Reflect.apply(check, undefined, args);
  };
  return {
    module: defineProvider(manifest, impl, { exampledb: { checkResize: recording as ProviderFunction } }),
    calls,
  };
}

/** A candidate writing the planted card's required fields and one limit. */
function candidate(low = "1"): Json {
  return { space: "team-a", ownerKind: "Deployment", current: { limits: { low } }, proposed: { limits: {} } };
}

describe("checkAgentCard", () => {
  // One title per case: each kit check compiles the manifest schema, which takes most of a second under coverage on CI.
  test("an accepting check is called twice, synchronously, with Studio's frozen copy of the stated fields", () => {
    const accepting = planted((() => ({ accepted: true })) as ProviderFunction);
    expect(checkAgentCard(accepting.module, { engine: "exampledb", candidate: candidate() })).toEqual({
      kind: "checked",
      check: { accepted: true },
    });
    // Called twice, synchronously, with this undefined and Studio's frozen copy of the stated fields as one argument.
    expect(accepting.calls).toHaveLength(2);
    for (const call of accepting.calls) {
      expect(call.self).toBeUndefined();
      expect(call.args).toEqual([candidate()]);
      expect(Object.isFrozen(call.args[0])).toBe(true);
      expect(Object.isFrozen((call.args[0] as AgentCardValues).current)).toBe(true);
    }
  });

  test("a declared refusal at a leaf path is answered with its declared sentence", () => {
    const refusing = planted(((values: AgentCardValues) =>
      (values.current as Json).limits.low === "1"
        ? { accepted: false, refusals: [{ code: "not-a-size", field: "current.limits.low" }] }
        : { accepted: true }) as ProviderFunction);
    expect(checkAgentCard(refusing.module, { engine: "exampledb", candidate: candidate() })).toEqual({
      kind: "checked",
      check: {
        accepted: false,
        refusals: [
          {
            refusal: { code: "not-a-size", sentence: "That limit is not a size this server reads." },
            field: "current.limits.low",
          },
        ],
      },
    });
  });

  test("a candidate the card's fields refuse never reaches the check", () => {
    const values = planted((() => ({ accepted: true })) as ProviderFunction);
    expect(
      checkAgentCard(values.module, { engine: "exampledb", candidate: { ...candidate(), extra: randomUUID() } }),
    ).toEqual({ kind: "values-refused", refusals: [{ rule: "card-field-unstated", path: "extra" }] });
    expect(values.calls).toEqual([]);
  });

  test("a manifest the host would refuse is answered with its refusals, and the check is never called", () => {
    const refused = planted(
      (() => ({ accepted: true })) as ProviderFunction,
      (m) => (m.engines[0].statementLanguageData.agent.card.change = "index"),
    );
    const manifest = checkAgentCard(refused.module, { engine: "exampledb", candidate: candidate() });
    expect(manifest.kind).toBe("manifest-refused");
    if (manifest.kind === "manifest-refused") {
      expect(manifest.refusals.map((refusal) => ("rule" in refusal ? refusal.rule : refusal.code))).toEqual([
        "agent-card-change-studio",
      ]);
    }
    expect(refused.calls).toEqual([]);
  });

  // Every failure the host logs is a finding by its kind, the function's own words never in it.
  const marker = `marker-${randomUUID()}`;
  test.each<[string, ProviderFunction, AgentCardCheckFailure]>([
    [
      "a throw",
      (() => {
        throw new Error(marker);
      }) as ProviderFunction,
      "threw",
    ],
    ["a promise", (() => Promise.resolve({ accepted: true })) as ProviderFunction, "thenable"],
    ["an answer outside the form", (() => ({ accepted: marker })) as ProviderFunction, "wrong-form"],
    [
      "an undeclared code",
      (() => ({ accepted: false, refusals: [{ code: "too-big" }] })) as ProviderFunction,
      "undeclared-refusal",
    ],
    [
      "the generic code",
      (() => ({ accepted: false, refusals: [{ code: "resize-unchecked" }] })) as ProviderFunction,
      "undeclared-refusal",
    ],
    [
      "a group's path",
      (() => ({ accepted: false, refusals: [{ code: "not-a-size", field: "current.limits" }] })) as ProviderFunction,
      "undeclared-field",
    ],
    [
      "no path of the card",
      (() => ({
        accepted: false,
        refusals: [{ code: "not-a-size", field: "current.limits.mid" }],
      })) as ProviderFunction,
      "undeclared-field",
    ],
  ])("a check that answers with %s is a finding by its kind, its own words never in it", (_name, check, failure) => {
    const found = checkAgentCard(planted(check).module, { engine: "exampledb", candidate: candidate() });
    expect(found).toEqual({ kind: "check-failed", failure });
    expect(JSON.stringify(found)).not.toContain(marker);
  });

  test("a module the loader refuses is thrown, and an engine the manifest does not declare is the test's defect", () => {
    const accepting = planted((() => ({ accepted: true })) as ProviderFunction);
    expect(() =>
      checkAgentCard({ ...accepting.module, functions: {} } as unknown as ProviderModule, {
        engine: "exampledb",
        candidate: candidate(),
      }),
    ).toThrow(ProviderDefinitionError);
    expect(() => checkAgentCard(accepting.module, { engine: "nosuchdb", candidate: candidate() })).toThrow(RangeError);
  });

  test("a check that answers one card two ways is a finding", () => {
    let calls = 0;
    const changing = planted((() => {
      calls += 1;
      return calls === 1 ? { accepted: true } : { accepted: false, refusals: [{ code: "not-a-size" }] };
    }) as ProviderFunction);
    expect(checkAgentCard(changing.module, { engine: "exampledb", candidate: candidate() })).toEqual({
      kind: "check-failed",
      failure: "answered-two-ways",
    });
    expect(changing.calls).toHaveLength(2);
  });
});
