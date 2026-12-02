/**
 * SNMP's own agent language cases: the snmpget describe of the shared test tests/unit/lib/agent/statement-languages.test.ts
 * ("the snmpget language's server adapter and admission"), moved here whole with its titles, describe path, inputs,
 * assertions and comment kept, and the imports it reads copied. The rule over every module language's server adapter,
 * admission and workflows stays in that file, on the other languages' describes. SNMP's switch removes
 * tests/unit/db/snmp/ whole and names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { fingerprintSnmpget, snmpgetRowCapAdvice } from "@/lib/agent/languages/snmpget/adapter";
import { languageServer, languageServerPack, workflowToolRules } from "@/lib/agent/languages/server";
import {
  admitSnmpgetStatement,
  SNMPGET_AGENT_MAX_STATEMENT_CHARS,
  snmpgetAgentReadInput,
} from "@/lib/db/operations/snmpget-admission";
import { SNMP_AGENT_SENTENCES } from "@/lib/db/providers/network/snmp/agent-statement";
import { AGENT_LANGUAGE_COPY, AGENT_WORKFLOW_VARIANTS } from "../../../helpers/bundled-agent-registry";

describe("the snmpget language's server adapter and admission", () => {
  const READ = "get sysDescr.0";
  const WITHHELD =
    "Withheld from agent mode are SNMP-TARGET-MIB (1.3.6.1.6.3.12), SNMP-NOTIFICATION-MIB (1.3.6.1.6.3.13), SNMP-PROXY-MIB (1.3.6.1.6.3.14), SNMP-USER-BASED-SM-MIB (1.3.6.1.6.3.15), SNMP-VIEW-BASED-ACM-MIB (1.3.6.1.6.3.16) and SNMP-COMMUNITY-MIB (1.3.6.1.6.3.18), the transport security modules SNMP-SSH-TM-MIB (1.3.6.1.2.1.189), SNMP-TSM-MIB (1.3.6.1.2.1.190) and SNMP-TLS-TM-MIB (1.3.6.1.2.1.198), SNMP-USM-DH-OBJECTS-MIB (1.3.6.1.3.101) and Net-SNMP's NET-SNMP-VACM-MIB (1.3.6.1.4.1.8072.1.9), since they hold community strings, user names, keys and access rules, and HOST-RESOURCES-MIB::hrSWRun (1.3.6.1.2.1.25.4), the running processes, NET-SNMP-AGENT-MIB::nsExtensions (1.3.6.1.4.1.8072.1.3), UCD-SNMP-MIB::extTable (1.3.6.1.4.1.2021.8) and UCD-SNMP-MIB::prErrFixCmd (1.3.6.1.4.1.2021.2.1.103), the commands the agent runs and what they print, and CISCO-CONFIG-COPY-MIB (1.3.6.1.4.1.9.9.96) and CISCO-FLASH-MIB::ciscoFlashCopyTable (1.3.6.1.4.1.9.9.10.1.2.1), the file copies and their servers' logins, since a command line, a script's output and a copy's login can carry credentials; every other identifier under 1.3.6.1.6.3, the engine and MPD objects among them, is readable, and a walk that covers a withheld module steps over that module and answers the rest. Nothing of a withheld module is read or answered.";

  test("the fingerprint is the plan the reader sends, so one read written two ways is one identity", () => {
    const one = fingerprintSnmpget(READ);
    expect(fingerprintSnmpget("  get   .1.3.6.1.2.1.1.1.0 ")).toBe(one);
    expect(fingerprintSnmpget("get sysName.0")).not.toBe(one);
    expect(fingerprintSnmpget("next sysDescr.0")).not.toBe(one);
  });

  test("the fingerprint is total: a refused statement is identified by its raw text, so it is refused again", () => {
    const raw = "set sysName.0 s x";
    expect(fingerprintSnmpget(raw)).toBe(fingerprintSnmpget(raw));
    expect(fingerprintSnmpget(raw)).toMatch(/^[0-9a-f]{64}$/);
    expect(fingerprintSnmpget(`${raw} `)).not.toBe(fingerprintSnmpget(raw));
  });

  test("the row-cap advice names a narrower subtree, never a cut", () => {
    expect(AGENT_LANGUAGE_COPY.snmpget.adviceKeys).toEqual([]);
    expect(snmpgetRowCapAdvice(READ, "2")).toBe(
      "Ask for at most 2 rows: get and next answer one row per object they name, walk one row per instance under its subtree and table one row per index, so walk a narrower subtree (one column, such as ifDescr, rather than ifEntry) or name the instances with get.",
    );
    expect(snmpgetRowCapAdvice(READ, "1")).toBe(
      "Ask for at most 1 row: get and next answer one row per object they name, walk one row per instance under its subtree and table one row per index, so walk a narrower subtree (one column, such as ifDescr, rather than ifEntry) or name the instances with get.",
    );
    expect(languageServer("snmpget").shapeAdvice).toContain("a valid console command");
  });

  test("the grounding advice names what grounding carries, the catalog's declarations, and the withheld modules", () => {
    const advice = languageServerPack("snmpget").grounding.omissionAdvice;
    expect(advice).toContain(
      "Object groups are listed from the bundled MIB modules with their declared columns, never with a value.",
    );
    expect(advice).toContain(WITHHELD);
    const rule = workflowToolRules().snmpget.investigation as string;
    expect(rule).toContain(WITHHELD);
    expect(rule).toContain(
      "a walk or table covering one, such as walk mib-2 (1.3.6.1.2.1) or walk 1.3.6.1.4.1, steps over it",
    );
  });

  test("the admission is the provider's reader, plus a length the agent's contract names", () => {
    expect(admitSnmpgetStatement(READ)).toBeNull();
    expect(admitSnmpgetStatement("")).toEqual({ code: "request", message: SNMP_AGENT_SENTENCES.empty });
    expect(admitSnmpgetStatement("walk 1.3.6.1.4.1.8072.1.9")?.code).toBe("withheld");
    expect(admitSnmpgetStatement("walk 1.3.6.1.4.1")).toBeNull();
    // The admission reads a walk's limit as the provider does, whatever the run's row budget.
    expect(admitSnmpgetStatement("walk ifDescr limit 600")).toBeNull();
    const long = `get ${"1.".repeat(SNMPGET_AGENT_MAX_STATEMENT_CHARS)}1`;
    expect(admitSnmpgetStatement(long)).toEqual({
      code: "agent-too-large",
      message: `The command is longer than ${SNMPGET_AGENT_MAX_STATEMENT_CHARS} characters, the most an agent read takes: shorten it. Nothing was sent.`,
    });
    expect(languageServer("snmpget").admit?.(READ)).toBeNull();
  });

  test("an ungrounded run is sent to a read it holds and told what is withheld; plan mode is told none of the reader's rules", () => {
    const ungrounded = languageServerPack("snmpget").grounding.ungrounded;
    expect(ungrounded?.("The capture failed.", { singular: "object group", plural: "object groups" })).toBe(
      `The capture failed.\nSo nothing about this agent has been established for you: not one object group name. ${WITHHELD} Read what you need with run_read_query, starting with get sysDescr.0 sysUpTime.0.`,
    );
    expect(languageServerPack("snmpget").grounding.planningRules).toBeUndefined();
  });

  test("the descriptor's input is strict, carries the statement, and refuses what the admission refuses", () => {
    expect(snmpgetAgentReadInput.safeParse({ statement: READ }).success).toBe(true);
    expect(snmpgetAgentReadInput.safeParse({ statement: READ, sql: "x" }).success).toBe(false);
    const refused = snmpgetAgentReadInput.safeParse({ statement: "set sysName.0 s x" });
    expect(refused.success).toBe(false);
    expect(refused.error?.issues[0]?.path).toEqual(["statement"]);
    expect(refused.error?.issues[0]?.message).toStartWith("`set` is not a command this provider has");
  });

  test("only the investigation and the operations workflow are offered", () => {
    expect(Object.keys(AGENT_WORKFLOW_VARIANTS.snmpget).sort()).toEqual(["investigation", "operations"]);
    expect(AGENT_WORKFLOW_VARIANTS.snmpget.investigation?.canAutoExecute).toBe(false);
  });
});
