/**
 * The schema a model is shown for a declared recommendation card (src/lib/agent/languages/declared-card.ts), held byte
 * for byte to what it was before a card's text leaves were read by the SDK's reader of a card's values alone: the
 * planted card of tests/helpers/declared-agent-language.ts, whose leaves are a DNS label, a text and a group, as a model
 * that calls tools is sent it (`modelToolJsonSchema`) and as a model that cannot is prompted with it
 * (`promptedToolContract`). The DNS label leaf shows the SDK's pattern.
 */
import { describe, expect, test } from "bun:test";
import { composeDeclaredCard } from "@/lib/agent/languages/declared-card";
import { modelToolJsonSchema } from "@/lib/agent/model-tool-schema";
import { promptedToolContract } from "@/lib/agent/prompted-tools";
import { acmereadCardData, composedAgentOf } from "../../../helpers/declared-agent-language";

/** The native schema, as it was rendered before the change. */
const NATIVE =
  '{"$schema":"http://json-schema.org/draft-07/schema#","type":"object","properties":{"change":{"type":"string","const":"resize"},"space":{"type":"string","pattern":"^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$"},"ownerKind":{"type":"string"},"current":{"type":"object","properties":{"limits":{"type":"object","properties":{"low":{"type":"string"}},"additionalProperties":false}},"required":["limits"],"additionalProperties":false},"rationale":{"type":"string"},"evidence":{"minItems":1,"type":"array","items":{"oneOf":[{"type":"object","properties":{"source":{"type":"string","const":"artifact"},"correlationId":{"type":"string","minLength":1},"locator":{"type":"string","minLength":1}},"required":["source","correlationId"],"additionalProperties":false},{"type":"object","properties":{"source":{"type":"string","const":"context-snapshot"},"fingerprint":{"type":"string","minLength":1},"locator":{"type":"string","minLength":1}},"required":["source","fingerprint"],"additionalProperties":false}]}}},"required":["change","space","ownerKind","current","rationale","evidence"],"additionalProperties":false}';

/** The prompted contract, as it was rendered before the change. */
const PROMPTED =
  'You cannot call tools directly here. To act, reply with NOTHING but a single JSON object: {"action": "<tool name>", "arguments": { ... }} No prose before or after it, and no markdown fence. That object IS the call: it is the only way anything happens. To say something without acting, reply with prose and no object.\n\nThe tools you have in this run:\n- recommend_change: Recommend one resize of a widget\'s limits. Each evidence item is ONE object: {"source":"artifact","correlationId":"<the artifact id a completed step reported>"} for a result this run read, or {"source":"context-snapshot","fingerprint":"<the fingerprint of the schema snapshot this run captured>"} for that inventory. Add "locator" only to point at a part of it.\n  arguments: {"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","properties":{"change":{"type":"string","const":"resize"},"space":{"type":"string","pattern":"^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$"},"ownerKind":{"type":"string"},"current":{"type":"object","properties":{"limits":{"type":"object","properties":{"low":{"type":"string"}},"additionalProperties":false}},"required":["limits"],"additionalProperties":false},"rationale":{"type":"string"},"evidence":{"minItems":1,"type":"array","items":{"oneOf":[{"type":"object","properties":{"source":{"type":"string","const":"artifact"},"correlationId":{"type":"string","minLength":1},"locator":{"type":"string","minLength":1}},"required":["source","correlationId"],"additionalProperties":false},{"type":"object","properties":{"source":{"type":"string","const":"context-snapshot"},"fingerprint":{"type":"string","minLength":1},"locator":{"type":"string","minLength":1}},"required":["source","fingerprint"],"additionalProperties":false}]}}},"required":["change","space","ownerKind","current","rationale","evidence"],"additionalProperties":false}';

describe("the schema a model is shown for a declared recommendation card", () => {
  test("is the schema it was, the DNS label leaf showing the SDK's pattern", () => {
    const { card } = composedAgentOf(acmereadCardData("acmecard", "run_acmecard_read"));
    if (card === undefined) throw new Error("the planted language states no card");
    const { definition } = composeDeclaredCard(card);
    expect(JSON.stringify(modelToolJsonSchema(definition.inputSchema))).toBe(NATIVE);
    expect(promptedToolContract([definition])).toBe(PROMPTED);
  });
});
