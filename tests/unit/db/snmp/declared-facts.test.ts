/**
 * SNMP's own declared facts: its MCP arm description case of the shared test tests/unit/mcp/descriptions.test.ts ("the
 * tool descriptions") and its case of tests/unit/lib/sql/fence-tags.test.ts ("fenceTagEngine"), moved here with their
 * titles, describe paths, inputs and assertions kept, and the arm that file reads (`RUN_SNMP_READ_ARM`) copied. The
 * rules over every MCP arm's description and every fence tag stay in those files, on the other arms and tags. SNMP's
 * switch removes tests/unit/db/snmp/ whole and names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { mcpStatementArm } from "@/lib/mcp/tools/statement-arms";
import { fenceTagEngine, isQueryFenceTag } from "@/lib/sql/fence-tags";
import { BUNDLED_FENCE_TAGS } from "../../../helpers/bundled-fence-tags";

const RUN_SNMP_READ_ARM = mcpStatementArm("run_snmp_read");

describe("the tool descriptions", () => {
  test("run_snmp_read names SNMP, says what it withholds and why its notes say so, that the community is no principal, and takes no offset", () => {
    expect(RUN_SNMP_READ_ARM.description).toContain("Runs on SNMP; other engines refuse it.");
    expect(RUN_SNMP_READ_ARM.description).toContain("the running processes (hrSWRun, 1.3.6.1.2.1.25.4)");
    expect(RUN_SNMP_READ_ARM.description).toContain(
      "the commands the agent runs and what they print (1.3.6.1.4.1.8072.1.3, 1.3.6.1.4.1.2021.8 and 1.3.6.1.4.1.2021.2.1.103)",
    );
    expect(RUN_SNMP_READ_ARM.description).toContain(
      "Cisco's copy tables (1.3.6.1.4.1.9.9.96 and 1.3.6.1.4.1.9.9.10.1.2.1)",
    );
    expect(RUN_SNMP_READ_ARM.description).toContain("the answer's notes name each and why");
    expect(RUN_SNMP_READ_ARM.description).toContain("The community is no principal");
    expect(RUN_SNMP_READ_ARM.description).toContain("none inside a withheld subtree");
    expect(RUN_SNMP_READ_ARM.description).toContain("this tool takes no offset");
  });
});

describe("fenceTagEngine", () => {
  test("snmpget names snmp, the agent's name for the only read command language SNMP runs", () => {
    expect(fenceTagEngine("snmpget", BUNDLED_FENCE_TAGS)).toBe("snmp");
    expect(isQueryFenceTag("snmpget", BUNDLED_FENCE_TAGS)).toBe(true);
    expect(fenceTagEngine("snmp", BUNDLED_FENCE_TAGS)).toBe("snmp");
  });
});
