/**
 * InfluxDB's MCP statement service: describe "mcpStatementEngines" > "opening InfluxDB 3 leaves InfluxDB over InfluxQL
 * unserved by every statement tool", moved out of the shared test tests/unit/mcp/served-engines.test.ts with its title,
 * describe path, inputs, assertions and comment kept, and the file's register reads and `servedIds` copied (without the
 * exposure argument no case here passes). The rules over every engine's service stay in that file, the two type-ids of
 * one provider directory on the Elasticsearch and OpenSearch title. The pair's switch ports or removes
 * tests/unit/db/influxdb/ and names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import type { AgentStatementLanguageId } from "@/lib/agent/agent-manifest";
import { mcpStatementEngines } from "@/lib/mcp/tools/served-engines";
import { legacyRegisterTable, legacyStatementLanguageTable } from "../../../helpers/legacy-register";
import { RUN_READ_QUERY_TYPES } from "../../../helpers/run-read-query";

const statementRead = legacyRegisterTable("statementRead");
const statementLanguage = legacyStatementLanguageTable();

/** The engines `language`'s tool serves, as text: the served records' ids. */
const servedIds = (language: AgentStatementLanguageId): readonly string[] =>
  mcpStatementEngines(language).map((engine) => engine.id);

describe("mcpStatementEngines", () => {
  // InfluxDB 3's SQL shares a provider directory with InfluxDB's InfluxQL, and opening the first left the second shut.
  test("opening InfluxDB 3 leaves InfluxDB over InfluxQL unserved by every statement tool", () => {
    expect(statementRead.influxdb).toBe(false);
    expect(statementLanguage.influxdb).toBe("influxql");
    expect(servedIds("influxql")).toEqual([]);
    expect(RUN_READ_QUERY_TYPES).not.toContain("influxdb");
  });
});
