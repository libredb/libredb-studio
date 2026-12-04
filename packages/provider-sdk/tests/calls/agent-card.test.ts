/**
 * The one reader of a recommendation card's values (`readAgentCardValues`): what the model wrote in a card's own fields
 * is read by the fields the card states, as Studio's deep-frozen copy of the stated members alone, and anything else is
 * refused by rule and dotted path, never by value. `agentCardArguments` is the one argument list Studio hands the
 * package's check. The card is the planted, engine-neutral one (tests/helpers/planted-reading.ts).
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  AGENT_CARD_VALUE_RULES,
  type AgentCardValueRule,
  type AgentCardValues,
  agentCardArguments,
  agentCardLeafPaths,
  agentCardValueSentence,
  readAgentCardValues,
} from "@libredb/provider-sdk/calls";
import { plantedCard } from "../helpers/planted-reading";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- a candidate bent into a shape the reader refuses.
type Json = Record<string, any>;

/** A candidate writing every field of the planted card, each text a generated marker within its bound. */
function fullCandidate(): Json {
  const marker = () => randomUUID().slice(0, 8);
  return {
    space: "team-a",
    ownerKind: `Deployment ${marker()}`,
    note: `note ${marker()}`,
    current: { limits: { low: marker(), high: marker() } },
    proposed: { limits: { low: marker(), high: marker() } },
  };
}

/** Whether `value` and every record under it is frozen. */
function deepFrozen(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return true;
  return Object.isFrozen(value) && Object.values(value).every(deepFrozen);
}

describe("readAgentCardValues", () => {
  test("a card's values are read by its stated fields, and anything else is refused by rule and path", () => {
    const card = plantedCard();
    const candidate = fullCandidate();
    const read = readAgentCardValues(card, candidate);
    expect(read).toEqual({ kind: "read", values: candidate });
    if (read.kind !== "read") throw new Error("the full candidate was refused");
    expect(read.values).not.toBe(candidate);
    expect(read.values.current).not.toBe(candidate.current);
    expect(deepFrozen(read.values)).toBe(true);

    // An optional leaf not written is left out, and a group of optional leaves written empty is read empty.
    const sparse = {
      space: "a",
      ownerKind: "Deployment",
      current: { limits: {} },
      proposed: { limits: { high: "2" } },
    };
    expect(readAgentCardValues(card, sparse)).toEqual({ kind: "read", values: sparse });

    let calls = 0;
    const accessor = { ...fullCandidate() };
    Object.defineProperty(accessor, "ownerKind", {
      enumerable: true,
      get() {
        calls += 1;
        return "Deployment";
      },
    });
    const marker = `marker-${randomUUID()}`;
    const cases: [string, (draft: Json) => Json, { rule: AgentCardValueRule; path: string }[]][] = [
      [
        "an unstated key at the top",
        (draft) => ({ ...draft, extra: marker }),
        [{ rule: "card-field-unstated", path: "extra" }],
      ],
      [
        "an unstated key in a group",
        (draft) => ({ ...draft, current: { limits: { ...draft.current.limits, mid: marker } } }),
        [{ rule: "card-field-unstated", path: "current.limits.mid" }],
      ],
      [
        "a required leaf absent",
        ({ ownerKind: _ownerKind, ...rest }) => rest,
        [{ rule: "card-field-missing", path: "ownerKind" }],
      ],
      [
        "a group absent",
        ({ proposed: _proposed, ...rest }) => rest,
        [{ rule: "card-field-missing", path: "proposed" }],
      ],
      [
        "a group inside a group absent",
        (draft) => ({ ...draft, current: {} }),
        [{ rule: "card-field-missing", path: "current.limits" }],
      ],
      [
        "a group that is a list",
        (draft) => ({ ...draft, current: [marker] }),
        [{ rule: "card-group-not-record", path: "current" }],
      ],
      [
        "a group that is a text",
        (draft) => ({ ...draft, current: { limits: marker } }),
        [{ rule: "card-group-not-record", path: "current.limits" }],
      ],
      ["a leaf that is a number", (draft) => ({ ...draft, note: 5 }), [{ rule: "card-field-not-text", path: "note" }]],
      [
        "a blank text",
        (draft) => ({ ...draft, ownerKind: "   " }),
        [{ rule: "card-field-not-value", path: "ownerKind" }],
      ],
      [
        "a text past its length",
        (draft) => ({ ...draft, current: { limits: { low: "x".repeat(33) } } }),
        [{ rule: "card-field-not-value", path: "current.limits.low" }],
      ],
      [
        "a text holding a bidi override",
        (draft) => ({ ...draft, note: `${marker}\u202E` }),
        [{ rule: "card-field-character", path: "note" }],
      ],
      [
        "a text holding a bell",
        (draft) => ({ ...draft, ownerKind: "Deploy\u0007ment" }),
        [{ rule: "card-field-character", path: "ownerKind" }],
      ],
      [
        "a label that is no label",
        (draft) => ({ ...draft, space: "Bad_Label" }),
        [{ rule: "card-field-not-value", path: "space" }],
      ],
      ["an accessor", () => accessor, [{ rule: "card-field-accessor", path: "ownerKind" }]],
    ];
    const answers = cases.map(([name, change]) => [name, readAgentCardValues(card, change(fullCandidate()))]);
    expect(answers).toEqual(cases.map(([name, , refusals]) => [name, { kind: "refused", refusals }]));
    // A refusal carries no value of the candidate, and no getter is called.
    expect(JSON.stringify(answers)).not.toContain(marker);
    expect(calls).toBe(0);
    // A candidate that is no record is refused at the card itself, the empty path.
    for (const candidate of [null, [], marker, Object.create(Map.prototype)]) {
      expect(readAgentCardValues(card, candidate)).toEqual({
        kind: "refused",
        refusals: [{ rule: "card-group-not-record", path: "" }],
      });
    }
    // Every rule is worded once, naming the path and no value.
    expect([...AGENT_CARD_VALUE_RULES].sort()).toEqual([
      "card-field-accessor",
      "card-field-character",
      "card-field-missing",
      "card-field-not-text",
      "card-field-not-value",
      "card-field-unstated",
      "card-group-not-record",
    ]);
    expect(Object.isFrozen(AGENT_CARD_VALUE_RULES)).toBe(true);
    for (const rule of AGENT_CARD_VALUE_RULES) {
      expect(agentCardValueSentence({ rule, path: "current.limits" }), rule).toContain("current.limits");
    }
    expect(agentCardLeafPaths(card)).toEqual([
      "space",
      "ownerKind",
      "note",
      "current.limits.low",
      "current.limits.high",
      "proposed.limits.low",
      "proposed.limits.high",
    ]);
  });

  test("the check is handed a frozen copy of the stated fields alone", () => {
    const values: AgentCardValues = { space: "a", current: { limits: { low: "1" } } };
    const handed = agentCardArguments(values);
    expect(handed).toEqual([values]);
    expect(handed).toHaveLength(1);
    expect(handed[0]).not.toBe(values);
    expect((handed[0].current as AgentCardValues).limits).not.toBe((values.current as AgentCardValues).limits);
    expect(deepFrozen(handed)).toBe(true);
    // What the reader read is what the check is handed: the stated members alone, an unwritten leaf left out.
    const read = readAgentCardValues(plantedCard(), {
      space: "a",
      ownerKind: "Deployment",
      current: { limits: {} },
      proposed: { limits: { low: "1" } },
    });
    if (read.kind !== "read") throw new Error("the candidate was refused");
    expect(agentCardArguments(read.values)).toEqual([
      { space: "a", ownerKind: "Deployment", current: { limits: {} }, proposed: { limits: { low: "1" } } },
    ]);
  });
});
