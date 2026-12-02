/**
 * SNMP's own agent posture: the "the posture on SNMP" describe of the shared test tests/unit/lib/agent/posture.test.ts,
 * moved here whole with its titles, describe path, inputs and assertions kept, and that file's `CATALOG` and
 * `STATEMENT_BUDGETS` copied. The posture rule over every module language stays in that file, on the other languages'
 * describes. SNMP's switch removes tests/unit/db/snmp/ whole and names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { AGENT_WORKFLOW_BUDGETS } from "@/lib/agent/execution-policy";
import { agentPosture } from "@/lib/agent/posture";
import { bundledClientCatalog } from "../../../helpers/engine-catalog";

/** The browser's copy of the bundled catalog, the one GET /api/engines answers with nothing installed. */
const CATALOG = bundledClientCatalog();
const STATEMENT_BUDGETS = AGENT_WORKFLOW_BUDGETS.investigation.policy.budgets;

describe("the posture on SNMP", () => {
  const posture = agentPosture({
    catalog: CATALOG,
    mode: "agent",
    engine: "snmp",
    engineLabel: "SNMP",
    handover: false,
  });

  test("names exactly what the agent reads: the device's values through four named commands, never a write", () => {
    expect(posture.qualifier).toBe(
      `${STATEMENT_BUDGETS.maxResultRows} rows and ${STATEMENT_BUDGETS.statementTimeoutMs / 1000} s per read, over a client that sends only Get, GetNext and GetBulk, with the SNMP security modules withheld`,
    );
    expect(posture.body).toContain(
      "each one of the console's four commands, get, next, walk and table, and answers the device's values as the console renders them",
    );
    expect(posture.body).toContain("Studio's agent client holds only the Get, GetNext and GetBulk requests");
    expect(posture.body).not.toMatch(/metadata only|those three/);
  });

  test("names every withheld module, and why, and counts none of them", () => {
    expect(posture.body).toContain(
      "Withheld, because they hold community strings, user names, keys and access rules, are SNMP-TARGET-MIB, SNMP-NOTIFICATION-MIB, SNMP-PROXY-MIB, SNMP-USER-BASED-SM-MIB, SNMP-VIEW-BASED-ACM-MIB, SNMP-COMMUNITY-MIB, SNMP-SSH-TM-MIB, SNMP-TSM-MIB, SNMP-TLS-TM-MIB, SNMP-USM-DH-OBJECTS-MIB and Net-SNMP's NET-SNMP-VACM-MIB, and, because a command line, a script's output or a copy's login can carry credentials, the running processes (HOST-RESOURCES-MIB::hrSWRun), the commands the agent runs and what they print (NET-SNMP-AGENT-MIB::nsExtensions, UCD-SNMP-MIB::extTable and UCD-SNMP-MIB::prErrFixCmd) and Cisco's file copies (CISCO-CONFIG-COPY-MIB and CISCO-FLASH-MIB::ciscoFlashCopyTable);",
    );
    expect(posture.body).toContain(
      "a walk that covers one steps over it and names it, and a walk inside one is refused",
    );
    expect(posture.body).not.toMatch(/\b(?:Six|six|Eleven|eleven) modules\b/);
    expect(posture.body).toContain("The community never reaches an answer.");
  });
});
