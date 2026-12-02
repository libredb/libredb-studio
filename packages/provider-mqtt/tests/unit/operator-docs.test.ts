/**
 * What the package's doc (docs/mqtt.md) states for an operator: the accepted limitations of a protocol that lists no
 * topics and a key space with no cursor, and the measurements table, whose every number is the package's own, read from
 * its source, so a row that disagrees with the code fails.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import manifest from "../../libredb-provider.json" with { type: "json" };
import { MQTT_AGENT_MIN_STATEMENT_MS } from "../../src/agent-read";
import {
  MQTT_CONNECT_TIMEOUT_MS,
  MQTT_DEFAULT_PORT,
  MQTT_KEY_SCAN_DEFAULT_COUNT,
  MQTT_KEY_SCAN_MAX_COUNT,
  MQTT_MAX_INBOUND_BYTES,
  MQTT_MAX_STRING_BYTES,
  MQTT_READ_BUDGET_BYTES,
  MQTT_READ_BUDGET_MESSAGES,
  MQTT_READ_BUDGET_MS,
} from "../../src/constants";

const DOC = readFileSync(path.join(import.meta.dir, "..", "..", "docs", "mqtt.md"), "utf8");

/**
 * The paragraph of the doc that holds `sentence`: the run of non-blank lines around it, since the doc writes one
 * sentence per line and a blank line between paragraphs. Undefined where no paragraph holds it.
 */
function paragraphHolding(sentence: string): string | undefined {
  return DOC.split(/\n\s*\n/).find((paragraph) => paragraph.includes(sentence));
}

/** Whether `sentence` stands in a paragraph the doc opens as an accepted limitation. */
function acceptedLimitation(sentence: string): string | undefined {
  const paragraph = paragraphHolding(sentence);
  return paragraph?.startsWith("**Accepted limitation") ? paragraph : undefined;
}

/** The measurements table's rows, in the doc's "Measurements" section, each constant's name to the value it states. */
function measurements(): Map<string, string> {
  const start = DOC.indexOf("\n## Measurements\n");
  if (start < 0) throw new Error("the doc has no Measurements section");
  const rest = DOC.slice(start + 1);
  const end = rest.indexOf("\n## ");
  const section = end < 0 ? rest : rest.slice(0, end);
  const rows = section.split("\n").filter((line) => /^\| `[A-Za-z_]+` \| `[^`]+` \|/.test(line));
  return new Map(
    rows.map((line) => {
      const [, name, value] = /^\| `([A-Za-z_]+)` \| `([^`]+)` \|/.exec(line) as RegExpExecArray;
      return [name as string, value as string];
    }),
  );
}

describe("the doc's accepted limitations", () => {
  test("the Keys panel cannot ask for a second page, since MQTT has no cursor", () => {
    const paragraph = acceptedLimitation("the Keys panel cannot ask for a second page");
    expect(paragraph).toBeDefined();
    expect(paragraph).toContain("MQTT has no cursor to resume from");
  });

  test("no read is ever complete, since MQTT has no command that lists topics", () => {
    expect(acceptedLimitation("MQTT has no command that lists topics, so no read is ever complete")).toBeDefined();
  });

  test("the topic scope of an agent or MCP read is the broker's ACL", () => {
    expect(acceptedLimitation("the topic scope is the broker's ACL")).toBeDefined();
  });

  test("the agent section the grant's statement read reason names is the doc's own heading", () => {
    const reason = manifest.engines[0]?.grants.reasons.statementRead ?? "";
    const heading = /packages\/provider-mqtt\/docs\/mqtt\.md, "([^"]+)"/.exec(reason)?.[1];
    expect(heading).toBeDefined();
    expect(DOC).toContain(`\n## ${heading}\n`);
  });
});

describe("the doc's measurements", () => {
  test("the measurements table states the package's constants", () => {
    expect(manifest.engines[0]?.connection.defaults.port).toBe(MQTT_DEFAULT_PORT);
    expect(manifest.engines[0]?.objects.keyScan).toMatchObject({
      defaultCount: MQTT_KEY_SCAN_DEFAULT_COUNT,
      maxCount: MQTT_KEY_SCAN_MAX_COUNT,
    });
    expect(Object.fromEntries(measurements())).toEqual({
      MQTT_DEFAULT_PORT: String(MQTT_DEFAULT_PORT),
      MQTT_READ_BUDGET_MS: String(MQTT_READ_BUDGET_MS),
      MQTT_READ_BUDGET_MESSAGES: String(MQTT_READ_BUDGET_MESSAGES),
      MQTT_READ_BUDGET_BYTES: String(MQTT_READ_BUDGET_BYTES),
      MQTT_CONNECT_TIMEOUT_MS: String(MQTT_CONNECT_TIMEOUT_MS),
      MQTT_MAX_INBOUND_BYTES: String(MQTT_MAX_INBOUND_BYTES),
      MQTT_MAX_STRING_BYTES: String(MQTT_MAX_STRING_BYTES),
      MQTT_KEY_SCAN_DEFAULT_COUNT: String(MQTT_KEY_SCAN_DEFAULT_COUNT),
      MQTT_KEY_SCAN_MAX_COUNT: String(MQTT_KEY_SCAN_MAX_COUNT),
      MQTT_AGENT_MIN_STATEMENT_MS: String(MQTT_AGENT_MIN_STATEMENT_MS),
    });
  });
});
