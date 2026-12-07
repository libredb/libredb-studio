/**
 * The SDK's admission of a request written in a statement language an engine declares as data
 * (`admitDeclaredRequest` and `declaredRequestIdentity`, exported from `@libredb/provider-sdk/manifest`): one form,
 * written here, is read in the fixed order its module's docblock states, each refusal answered by its declared code
 * and sentence and never by a byte of the request, and a request every step passes is admitted with one repair
 * identity. No file, path or line ending is read, so every platform reaches the same step.
 */
import { describe, expect, test } from "bun:test";
import {
  type AgentRequestObjectForm,
  type AgentRequestRefusal,
  type AgentRequestTextForm,
  admitDeclaredRequest,
  type ComposedAgentRequestInteger,
  type ComposedAgentRequestName,
  type ComposedAgentRequestObjectForm,
  type ComposedAgentRequestRefusedNames,
  composeStatementLanguageData,
  declaredRequestIdentity,
} from "@libredb/provider-sdk/manifest";

/** A declared refusal whose code and sentence both name `step`. */
const refusal = (step: string): AgentRequestRefusal => ({
  code: `REFUSED_${step.toUpperCase()}`,
  sentence: `The request is refused at ${step}.`,
});

/**
 * A form with a selector `read` naming `items` or `names`, a common `limit` integer of 1 to 50 that defaults to 10,
 * a `names` read that refuses `limit` and checks `name`, a name of 1 to 8 lowercase letters that refuses `sys`, every
 * name opening with `tmp` and every name holding `xq`. It states every member a form may leave out, so it is the form
 * as a manifest states it and as Studio composes it alike.
 */
const FORM: ComposedAgentRequestObjectForm = {
  kind: "json-object",
  maxCharacters: 64,
  refusals: {
    tooLong: refusal("tooLong"),
    empty: refusal("empty"),
    notAnObject: refusal("notAnObject"),
    repeatedKey: refusal("repeatedKey"),
    unknownKey: refusal("unknownKey"),
  },
  keys: ["read", "limit", "name"],
  selector: { key: "read", refusal: refusal("selector") },
  common: [
    {
      key: "limit",
      absent: null,
      rule: { kind: "integer", minimum: 1, maximum: 50, default: 10, refusal: refusal("limit") },
    },
  ],
  reads: [
    { value: "items", refuses: [], checks: [] },
    {
      value: "names",
      refuses: [{ key: "limit", refusal: refusal("refusedKey") }],
      checks: [
        {
          key: "name",
          absent: refusal("nameAbsent"),
          rule: {
            kind: "name",
            characters: [{ from: "a", to: "z" }],
            minLength: 1,
            maxLength: 8,
            refused: [{ names: ["sys"], prefixes: ["tmp"], contains: ["xq"], refusal: refusal("refusedName") }],
            refusal: refusal("name"),
          },
        },
      ],
    },
  ],
};

describe("the SDK's admission of a declared request form", () => {
  test("the SDK's admission of a declared request form answers its refusals in the form's fixed order, quoting no byte of the request, and admits a request every step passes", () => {
    const answered = (text: string) => admitDeclaredRequest(FORM, text);
    const refusedAt = (step: string) => ({ code: refusal(step).code, message: refusal(step).sentence });
    const cases: [string, string][] = [
      // A text past the bound is refused before it is parsed, whatever it holds.
      [`{"read":"${"x".repeat(64)}"}`, "tooLong"],
      ["  \n ", "empty"],
      ["[1, 2]", "notAnObject"],
      ["{not json", "notAnObject"],
      // The repeated key is found by its spelling JSON reads as the same key.
      ['{"read":"items","re\\u0061d":"items"}', "repeatedKey"],
      ['{"read":"items","other":1}', "unknownKey"],
      ['{"read":"rows"}', "selector"],
      ['{"read":"items","limit":51}', "limit"],
      ['{"read":"items","limit":null}', "limit"],
      ['{"read":"names","limit":5,"name":"orders"}', "refusedKey"],
      ['{"read":"names"}', "nameAbsent"],
      ['{"read":"names","name":"Orders"}', "name"],
      ['{"read":"names","name":"tmpfile"}', "refusedName"],
    ];
    for (const [text, step] of cases) {
      const answer = answered(text);
      expect({ text, answer }).toEqual({ text, answer: refusedAt(step) });
    }
    // An admitted request answers no refusal, and its identity writes the form's keys in order, the default included.
    expect(answered('{"read":"names","name":"orders"}')).toBeNull();
    expect(answered('{ "limit": 5.0, "read": "items" }')).toBeNull();
    expect(declaredRequestIdentity(FORM, '{ "limit": 5.0, "read": "items" }')).toBe('{"read":"items","limit":5}');
    expect(declaredRequestIdentity(FORM, '{"read":"items"}')).toBe('{"read":"items","limit":10}');
    expect(declaredRequestIdentity(FORM, '{"read":"rows"}')).toBeNull();
  });

  test("an integer rule that leaves its default out gives a read written without the key the identity it has under no default", () => {
    // The form as Studio's admission holds it: the engine's data composed once, the default it leaves out read as none
    // (#3253).
    const stated = FORM.common[0];
    if (stated === undefined) throw new Error("the form reads no common key");
    const { default: _stated, ...limitRule } = stated.rule as ComposedAgentRequestInteger;
    const authored = { ...FORM, common: [{ key: "limit", absent: null, rule: limitRule }] };
    const composed = composeStatementLanguageData({
      name: "acmeread",
      confirmation: { operations: [], reader: "names-no-operation", maxTextBytes: null },
      agent: { request: authored as never, text: { posture: {} } as never },
    })?.agent?.request;
    if (composed?.kind !== "json-object") throw new Error("the data composes its object form");

    expect(composed.common[0]?.rule).toEqual({ ...limitRule, default: null });
    expect(declaredRequestIdentity(composed, '{"read":"items"}')).toBe('{"read":"items"}');
    expect(declaredRequestIdentity(composed, '{"read":"items","limit":10}')).toBe('{"read":"items","limit":10}');
  });

  test("a text form answers its bound and a blank text and admits any other text to its reader", () => {
    const form: AgentRequestTextForm = {
      kind: "text",
      maxCharacters: 16,
      refusals: { tooLong: refusal("tooLong"), empty: refusal("empty") },
      reader: "readText",
      readerRefusals: { failed: refusal("failed"), answered: [] },
    };
    const refusedAt = (step: string) => ({ code: refusal(step).code, message: refusal(step).sentence });

    expect(admitDeclaredRequest(form, "g".repeat(17))).toEqual(refusedAt("tooLong"));
    expect(admitDeclaredRequest(form, " \n\t ")).toEqual(refusedAt("empty"));
    expect(admitDeclaredRequest(form, "")).toEqual(refusedAt("empty"));
    // Any other text is the reader's to read: not JSON, a JSON object, a repeated key and a text at the bound alike.
    for (const text of ["g".repeat(16), "get sysName", "{not json", '{"a":1,"a":2}', "[1]", "\u0000"]) {
      expect({ text, answer: admitDeclaredRequest(form, text) }).toEqual({ text, answer: null });
    }
  });

  test("a refused group refuses a name containing one of its texts anywhere, after its names and prefixes", () => {
    /** A form with no selector whose one common check reads `topic`, printable ASCII of 1 to 16 characters, under `refused`. */
    const topicForm = (refused: ComposedAgentRequestRefusedNames[]): ComposedAgentRequestObjectForm => {
      const rule: ComposedAgentRequestName = {
        kind: "name",
        characters: [{ from: "!", to: "~" }],
        minLength: 1,
        maxLength: 16,
        refused,
        refusal: refusal("topic"),
      };
      return {
        ...FORM,
        keys: ["topic"],
        selector: null,
        common: [{ key: "topic", absent: refusal("topicAbsent"), rule }],
        reads: [],
      };
    };
    const form = topicForm([
      { names: [], prefixes: ["$"], contains: [], refusal: refusal("dollar") },
      { names: [], prefixes: [], contains: ["+", "#"], refusal: refusal("wildcard") },
    ]);
    const request = (topic: string) => JSON.stringify({ topic });
    const refusedAt = (step: string) => ({ code: refusal(step).code, message: refusal(step).sentence });
    const cases: [string, string | null][] = [
      ["a+b", "wildcard"],
      // The groups are read in order, so a name both groups refuse answers the first.
      ["$a+", "dollar"],
      ["+", "wildcard"],
      ["a#", "wildcard"],
      ["#a", "wildcard"],
      // A character the ranges refuse answers the rule's own refusal before any group is read.
      ["a +", "topic"],
      ["ab", null],
      ["a$", null],
    ];
    for (const [topic, step] of cases) {
      const answer = admitDeclaredRequest(form, request(topic));
      expect({ topic, answer }).toEqual({ topic, answer: step === null ? null : refusedAt(step) });
    }
    // A request a contained text refuses is no read, so it has no repair identity.
    expect(declaredRequestIdentity(form, request("a+b"))).toBeNull();
    expect(declaredRequestIdentity(form, request("ab"))).toBe('{"topic":"ab"}');
    // A declared group that leaves its texts out is read at their absent reading, none, as the composed form reads it.
    const dollar = { names: [], prefixes: ["$"], refusal: refusal("dollar") };
    const composedNone = topicForm([{ ...dollar, contains: [] }]);
    const leftOut: AgentRequestObjectForm = {
      ...composedNone,
      reads: [],
      common: composedNone.common.map((check) => ({
        ...check,
        rule: { ...(check.rule as ComposedAgentRequestName), refused: [dollar] },
      })),
    };
    for (const [topic] of cases) {
      expect({ topic, answer: admitDeclaredRequest(leftOut, request(topic)) }).toEqual({
        topic,
        answer: admitDeclaredRequest(composedNone, request(topic)),
      });
    }
  });
});
