/**
 * MQTT's statement language, mqttread, as its declaration states it (`statementLanguageData` in
 * src/lib/db/engine-declarations/mqtt.json): the numbers its texts write out are held to the provider's constants, and
 * the texts agent mode composes from it are held to what the provider reads and withholds, so no copy of the reads, the
 * window or the completeness sentence can drift from what it names. The census of its request form against the
 * provider's reader is tests/unit/lib/agent/declared-language-admission.test.ts's.
 */
import { describe, expect, test } from "bun:test";
import type { StatementLanguageData } from "@libredb/provider-sdk/manifest";
import { planDeliverableOf } from "@/lib/agent/agent-manifest";
import { AGENT_WORKFLOW_BUDGETS } from "@/lib/agent/execution-policy";
import { languageServerPack, workflowToolRules } from "@/lib/agent/languages/server";
import { agentPosture } from "@/lib/agent/posture";
import { MQTT_AGENT_MIN_STATEMENT_MS, MQTT_COMPLETENESS } from "@/lib/db/providers/keyvalue/mqtt/agent-read";
import { MQTT_AGENT_READS } from "@/lib/db/providers/keyvalue/mqtt/agent-statement";
import { MQTT_TOPICS_WITHHELD_SENTENCE } from "@/lib/db/providers/keyvalue/mqtt/agent-surface";
import { MQTT_READ_BUDGET_MS } from "@/lib/db/providers/keyvalue/mqtt/constants";
import {
  AGENT_WORKFLOW_VARIANTS,
  BUNDLED_CLIENT_PACKS,
  workflowAvailability,
} from "../../../helpers/bundled-agent-registry";
import { shippedStatementLanguages } from "../../../helpers/declared-language-census";
import { bundledClientCatalog } from "../../../helpers/engine-catalog";
import { legacyAgentEngine } from "../../../helpers/legacy-agent-engine";
import { shippedDeclaredLanguage } from "../../../helpers/shipped-declared-language";

const BUDGETS = AGENT_WORKFLOW_BUDGETS.investigation.policy.budgets;

/** MQTT's declared statement language data, as its committed declaration states it. */
function mqttData(): NonNullable<StatementLanguageData> {
  const stated = shippedStatementLanguages().find(
    ({ engine, source }) => engine === "mqtt" && source === "declaration",
  );
  if (stated === undefined) throw new Error("MQTT's declaration states no statement language data.");
  return stated.data;
}

/** A declared text as one string, each fill written as its name in braces. */
function written(text: string | readonly (string | { readonly fill: string })[]): string {
  return typeof text === "string"
    ? text
    : text.map((part) => (typeof part === "string" ? part : `{${part.fill}}`)).join("");
}

/** A number as the texts write it out, grouped as English groups it. */
const ms = (value: number) => value.toLocaleString("en-US");

describe("mqttread's declared data", () => {
  test("the numbers MQTT's declared language writes out are the provider's constants", () => {
    const data = mqttData();
    const agent = data.agent;
    if (agent === null) throw new Error("MQTT's declaration states no agent part.");
    const mcp = agent.mcp;
    if (mcp === null || mcp.leastTimeout === undefined || mcp.leastTimeout === null) {
      throw new Error("MQTT's declaration states no MCP tool with a least timeout.");
    }

    expect(data.name).toBe("mqttread");
    // The least timeout is the read's own least plus the 1,000 ms a call leaves the acquisition's handshake, which
    // dials the broker and waits for its CONNACK before the read's time is counted.
    expect(mcp.leastTimeout.ms).toBe(MQTT_AGENT_MIN_STATEMENT_MS + 1_000);
    const why = written(mcp.leastTimeout.why);
    expect(why).toContain(`listens for a ${ms(MQTT_READ_BUDGET_MS)} ms window`);
    expect(why).toContain(`needs ${ms(MQTT_AGENT_MIN_STATEMENT_MS)} ms with its dial`);
    const description = written(mcp.text.description);
    expect(description).toContain(`for one ${ms(MQTT_READ_BUDGET_MS)} ms window`);
    expect(description).toContain(`timeout_ms must be at least ${mcp.leastTimeout.ms}.`);
    expect(description).toContain(MQTT_COMPLETENESS);
    // The request bound is the number its refusal names.
    expect(written(agent.request.refusals.tooLong.sentence)).toContain(
      `longer than ${agent.request.maxCharacters} characters`,
    );
    // The window's seconds, written out in the posture.
    expect(written(agent.text.posture.qualifier)).toContain(
      `each read one ${MQTT_READ_BUDGET_MS / 1000}-second window`,
    );
    expect(written(agent.text.posture.body)).toContain(`for ${MQTT_READ_BUDGET_MS / 1000} seconds`);
    // The provider's own sentences, word for word.
    const investigation = agent.text.investigation;
    expect(written(investigation.toolDescription)).toContain(MQTT_AGENT_READS);
    for (const text of [investigation.toolDescription, investigation.toolRule, agent.text.grounding.omissionAdvice]) {
      expect(written(text)).toContain(MQTT_COMPLETENESS);
      expect(written(text)).toContain(MQTT_TOPICS_WITHHELD_SENTENCE);
    }
  });
});

describe("the prompt texts", () => {
  const MQTTREAD = shippedDeclaredLanguage("mqttread");

  test("the topic read's flag, QoS and size are named as the last message's, never as a total", () => {
    // Seen in a browser pass: a model read `payload_bytes` of a topic with seven messages as their combined size, and
    // `retained: false` as "the messages were not retained" of a topic the broker held a retained message on.
    const lastMessage =
      "answers whether a message was seen on it and how many, and of the last message seen on it its retained flag, the QoS it was delivered at, its payload size and when it arrived";
    expect(MQTT_AGENT_READS).toContain(lastMessage);
    const posture = agentPosture({
      catalog: bundledClientCatalog(),
      mode: "agent",
      engine: "mqtt",
      engineLabel: "MQTT",
      handover: false,
    });
    expect(posture.body).toContain(lastMessage);
  });

  test("the rule reads a named topic directly, never guesses one, and never reports one absent", () => {
    const rule = workflowToolRules()[MQTTREAD]?.investigation as string;
    expect(rule).toContain("When the question names a topic in full, read that topic directly");
    expect(rule).toContain("read the window");
    expect(rule).toContain("only for the broker's totals, never to look for a topic");
    expect(rule).toContain("never derive one from another");
    expect(rule).toContain("report a topic not seen as not seen in that window, never as absent");
    expect(rule).toContain(MQTT_COMPLETENESS);
    expect(rule).toContain(MQTT_TOPICS_WITHHELD_SENTENCE);
    const grounding = languageServerPack(MQTTREAD).grounding;
    expect(grounding.omissionAdvice).toContain(MQTT_TOPICS_WITHHELD_SENTENCE);
    expect(grounding.omissionAdvice).toContain(MQTT_COMPLETENESS);
    expect(grounding.relations).toBe(false);
    expect(grounding.ungrounded?.("No inventory.", { singular: "topic", plural: "topics" })).toStartWith(
      "No inventory.\nSo nothing about this broker has been established for you: not one topic name. No topic is listed for the run, and none ever will be",
    );
    expect(grounding.planningRules).toBeUndefined();
    expect(grounding.ungroundedPlanning).toBeUndefined();
  });

  test("only the investigation and the operations variants are held, the operations workflow opens nowhere here, a plan is prose, and nothing auto-executes", () => {
    expect(Object.keys(AGENT_WORKFLOW_VARIANTS[MQTTREAD]).sort()).toEqual(["investigation", "operations"]);
    expect(AGENT_WORKFLOW_VARIANTS[MQTTREAD].investigation?.canAutoExecute).toBe(false);
    expect(planDeliverableOf(MQTTREAD, "investigation", BUNDLED_CLIENT_PACKS)).toEqual({ kind: "prose" });
    expect(workflowAvailability("agent", "investigation", legacyAgentEngine("mqtt")).open).toBe(true);
    // The language holds an operations variant, and the workflow still does not open: the engine offers agent mode no
    // curated reading (its legacy row in the grant register lists none).
    expect(workflowAvailability("agent", "operations", legacyAgentEngine("mqtt")).open).toBe(false);
    expect(workflowAvailability("agent", "data-analysis", legacyAgentEngine("mqtt")).open).toBe(false);
  });
});

describe("the posture on MQTT", () => {
  const posture = agentPosture({
    catalog: bundledClientCatalog(),
    mode: "agent",
    engine: "mqtt",
    engineLabel: "MQTT",
    handover: false,
  });

  test("names exactly what the agent reads, its window, what is withheld, and never a write", () => {
    expect(posture.headline).toBe("Reads only");
    expect(posture.qualifier).toBe(
      `metadata only, one row per read, each read one ${MQTT_READ_BUDGET_MS / 1000}-second window within ${BUDGETS.statementTimeoutMs / 1000} s, over an encoder that cannot write a publish or a will`,
    );
    expect(posture.body).toContain(`listens to every topic (the filter #) for ${MQTT_READ_BUDGET_MS / 1000} seconds`);
    expect(posture.body).toContain("that a topic not seen in the window may still exist");
    expect(posture.body).toContain("No answer names a topic or carries a payload, a user property or a $SYS reading");
    expect(posture.body).toContain(
      "cannot publish, register a will, take a shared subscription or write a topic filter",
    );
    expect(posture.body).not.toMatch(/does not exist/);
  });

  test("plan mode says what is true here: nothing is listed, and the connection only shakes hands", () => {
    const plan = agentPosture({
      catalog: bundledClientCatalog(),
      mode: "planning",
      engine: "mqtt",
      engineLabel: "MQTT",
      handover: false,
    });
    expect(plan.qualifier).toBe(
      "no topic is listed for it; opening the connection is a handshake that subscribes to nothing",
    );
    expect(plan.body).not.toContain("schema read");
    // Why the plan is prose: the panel says it, since a plan that drafts nothing reads as one that fell short.
    expect(plan.body).toContain(
      "It drafts no read request, because an MQTT connection has no query console that runs one: agent mode alone sends the window and topic reads.",
    );
  });

  test("the hand-over is never offered", () => {
    const widened = agentPosture({
      catalog: bundledClientCatalog(),
      mode: "agent",
      engine: "mqtt",
      engineLabel: "MQTT",
      handover: true,
    });
    expect(widened.headline).toBe("Reads only");
    expect(widened.qualifier).toBe(posture.qualifier);
  });
});
