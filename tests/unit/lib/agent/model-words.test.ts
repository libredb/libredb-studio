import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { scrubModelWords } from "@/lib/agent/model-words";
import type { AgentRunNarrative } from "@/lib/agent/run-service";
import { type ProviderTextScrub, PROVIDER_TEXT_WITHHELD } from "@/lib/db/operations/provider-text";
import { secretForms } from "@/lib/db/utils/server-text";

const secret = `P${randomUUID()}`;
const scrub: ProviderTextScrub = { type: undefined, forms: secretForms([secret]) };
const told = `It is ${secret}.`;
const evidence = [{ source: "artifact", correlationId: "c1" }];
const cited = (locator: string) => ({ source: "artifact", correlationId: told, locator });
const scrubbed = (event: Record<string, unknown>) =>
  scrubModelWords(scrub, event as unknown as AgentRunNarrative) as unknown as Record<string, unknown>;

describe("the words the model gives a tool", () => {
  test.each<[Record<string, unknown>, Record<string, unknown>]>([
    [
      {
        kind: "report-composed",
        claims: [
          { claim: told, evidence },
          { claim: "Two.", evidence },
        ],
      },
      {
        claims: [
          { claim: PROVIDER_TEXT_WITHHELD, evidence },
          { claim: "Two.", evidence },
        ],
      },
    ],
    [{ kind: "statement-drafted", stepId: "s", sql: told, rationale: told }, { rationale: PROVIDER_TEXT_WITHHELD }],
    [
      { kind: "recommendation", change: "index", statement: told, rationale: told, evidence },
      { rationale: PROVIDER_TEXT_WITHHELD },
    ],
    // A citation's place is the model's own words; what the citation names is not.
    [
      { kind: "report-composed", claims: [{ claim: "One.", evidence: [cited(told), cited("id")] }] },
      { claims: [{ claim: "One.", evidence: [cited(PROVIDER_TEXT_WITHHELD), cited("id")] }] },
    ],
    [
      { kind: "recommendation", change: "index", statement: "s", rationale: "Why.", evidence: [cited(told)] },
      { evidence: [cited(PROVIDER_TEXT_WITHHELD)] },
    ],
    // A declared card names its own fields, and a group of them holds more.
    [
      {
        kind: "recommendation",
        change: "resources",
        rationale: "Why.",
        evidence,
        current: { requests: { cpu: told, memory: "1Gi" }, notes: [told, "two"] },
      },
      {
        current: {
          requests: { cpu: PROVIDER_TEXT_WITHHELD, memory: "1Gi" },
          notes: [PROVIDER_TEXT_WITHHELD, "two"],
        },
      },
    ],
    [
      { kind: "recommendation", change: told, goal: told, rationale: "Why.", evidence },
      { goal: PROVIDER_TEXT_WITHHELD },
    ],
    [
      { kind: "declared-evidence", event: "read", values: { scope: told, unit: "day" } },
      { values: { scope: PROVIDER_TEXT_WITHHELD, unit: "day" } },
    ],
    [
      { kind: "call-declined", tool: "compose_report", reasonCode: "INVALID_TOOL_INPUT", detail: told },
      { detail: PROVIDER_TEXT_WITHHELD },
    ],
    [{ kind: "call-declined", tool: "compose_report", reasonCode: "INVALID_TOOL_INPUT" }, {}],
    [
      { kind: "answer-composed", sql: told, presentation: { kind: "chart", spec: { type: "bar", caption: told } } },
      { presentation: { kind: "chart", spec: { type: "bar", caption: PROVIDER_TEXT_WITHHELD } } },
    ],
    [{ kind: "answer-composed", sql: told, presentation: { kind: "table" } }, {}],
    [{ kind: "closing-statement", text: "Done." }, {}],
  ])("%o", (event, changed) => {
    expect(scrubbed(event)).toEqual({ ...event, ...changed });
  });
});
