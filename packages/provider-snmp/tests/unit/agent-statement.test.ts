/**
 * The agent's reader of one SNMP statement: the console's four commands, read by the console's own parser and resolver,
 * every name resolved before anything is sent, and every walk or table that would reach a withheld security or target
 * subtree refused, decided by the prefix of the resolved identifier and never by the text written.
 */
import { describe, expect, test } from "bun:test";
import {
  readSnmpAgentStatement,
  resumeAfter,
  SNMP_AGENT_SENTENCES,
  SNMP_WITHHELD_MODULES_TEXT,
  SNMP_WITHHELD_SUBTREES,
  withheldReason,
  withheldSubtreeOf,
  withheldWithin,
} from "../../src/agent-statement";
import { MIB_NAMES } from "../../src/mib-names";
import { MAX_REPETITIONS_CAP } from "../../src/statement";

const refusedWith = (text: string) => {
  const reading = readSnmpAgentStatement(text);
  if (reading.ok) throw new Error(`admitted: ${text}`);
  return reading;
};

describe("the withheld subtrees", () => {
  test("are the security, target and transport security modules' roots, Net-SNMP's access extension, and the process, command and copy subtrees that carry credentials, in agent order", () => {
    expect(SNMP_WITHHELD_SUBTREES.map((entry) => [entry.module, entry.root.join(".")])).toEqual([
      ["HOST-RESOURCES-MIB::hrSWRun", "1.3.6.1.2.1.25.4"],
      ["SNMP-SSH-TM-MIB", "1.3.6.1.2.1.189"],
      ["SNMP-TSM-MIB", "1.3.6.1.2.1.190"],
      ["SNMP-TLS-TM-MIB", "1.3.6.1.2.1.198"],
      ["SNMP-USM-DH-OBJECTS-MIB", "1.3.6.1.3.101"],
      ["CISCO-FLASH-MIB::ciscoFlashCopyTable", "1.3.6.1.4.1.9.9.10.1.2.1"],
      ["CISCO-CONFIG-COPY-MIB", "1.3.6.1.4.1.9.9.96"],
      ["UCD-SNMP-MIB::prErrFixCmd", "1.3.6.1.4.1.2021.2.1.103"],
      ["UCD-SNMP-MIB::extTable", "1.3.6.1.4.1.2021.8"],
      ["NET-SNMP-AGENT-MIB::nsExtensions", "1.3.6.1.4.1.8072.1.3"],
      ["NET-SNMP-VACM-MIB", "1.3.6.1.4.1.8072.1.9"],
      ["SNMP-TARGET-MIB", "1.3.6.1.6.3.12"],
      ["SNMP-NOTIFICATION-MIB", "1.3.6.1.6.3.13"],
      ["SNMP-PROXY-MIB", "1.3.6.1.6.3.14"],
      ["SNMP-USER-BASED-SM-MIB", "1.3.6.1.6.3.15"],
      ["SNMP-VIEW-BASED-ACM-MIB", "1.3.6.1.6.3.16"],
      ["SNMP-COMMUNITY-MIB", "1.3.6.1.6.3.18"],
    ]);
  });

  test("the only names the bundled modules define inside one are hrSWRun's, so a numeric identifier reaches the rest", () => {
    const inside = [...MIB_NAMES.entries()].filter(([, oid]) => withheldSubtreeOf(oid) !== undefined);
    expect(inside.map(([name]) => name).sort()).toEqual([
      "hrSWOSIndex",
      "hrSWRun",
      "hrSWRunEntry",
      "hrSWRunID",
      "hrSWRunIndex",
      "hrSWRunName",
      "hrSWRunParameters",
      "hrSWRunPath",
      "hrSWRunStatus",
      "hrSWRunTable",
      "hrSWRunType",
    ]);
    expect(inside.every(([, oid]) => withheldSubtreeOf(oid)?.module === "HOST-RESOURCES-MIB::hrSWRun")).toBe(true);
  });

  // Measured on the Net-SNMP 5.9.4 fixture with markers planted in a running process's arguments and in the extend,
  // exec and procfix directives: a raw walk of 1.3 answered them under these four roots and nowhere else outside the
  // framework modules. The two Cisco roots are from the vendor's own MIB text, whose copy tables hold a server's user
  // name and password.
  test("a process's command line, a command the agent runs and its output, and a copy's login are inside one", () => {
    const at = (oid: string) => withheldSubtreeOf(oid.split(".").map(Number))?.module;
    expect(at("1.3.6.1.2.1.25.4.2.1.5.6")).toBe("HOST-RESOURCES-MIB::hrSWRun");
    expect(at("1.3.6.1.2.1.25.4.2.1.4.6")).toBe("HOST-RESOURCES-MIB::hrSWRun");
    expect(at("1.3.6.1.2.1.25.4.1.0")).toBe("HOST-RESOURCES-MIB::hrSWRun");
    expect(at("1.3.6.1.2.1.25.5.1.1.1.6")).toBeUndefined();
    expect(at("1.3.6.1.2.1.25.6.3.1.2.1")).toBeUndefined();
    expect(at("1.3.6.1.4.1.2021.2.1.103.1")).toBe("UCD-SNMP-MIB::prErrFixCmd");
    expect(at("1.3.6.1.4.1.2021.2.1.2.1")).toBeUndefined();
    expect(at("1.3.6.1.4.1.2021.2.1.102.1")).toBeUndefined();
    expect(at("1.3.6.1.4.1.2021.8.1.3.1")).toBe("UCD-SNMP-MIB::extTable");
    expect(at("1.3.6.1.4.1.2021.8.1.101.1")).toBe("UCD-SNMP-MIB::extTable");
    expect(at("1.3.6.1.4.1.2021.9.1.2.1")).toBeUndefined();
    expect(at("1.3.6.1.4.1.8072.1.3.2.3.1.1.8.112.114.111.98.101.101.120.116")).toBe(
      "NET-SNMP-AGENT-MIB::nsExtensions",
    );
    expect(at("1.3.6.1.4.1.8072.1.2.1.1.4.0")).toBeUndefined();
    expect(at("1.3.6.1.4.1.8072.1.5.1")).toBeUndefined();
    expect(at("1.3.6.1.4.1.9.9.96.1.1.1.1.8.7")).toBe("CISCO-CONFIG-COPY-MIB");
    expect(at("1.3.6.1.4.1.9.9.10.1.2.1.1.15.3")).toBe("CISCO-FLASH-MIB::ciscoFlashCopyTable");
    expect(at("1.3.6.1.4.1.9.9.10.1.1.4.1.1.2.1")).toBeUndefined();
    expect(at("1.3.6.1.4.1.9.9.10.1.2.2")).toBeUndefined();
  });

  test("an identifier is inside one by its prefix, from the root down, and the neighbours are not", () => {
    expect(withheldSubtreeOf([1, 3, 6, 1, 6, 3, 18])?.module).toBe("SNMP-COMMUNITY-MIB");
    expect(withheldSubtreeOf([1, 3, 6, 1, 6, 3, 18, 1, 1, 1, 2, 99, 97])?.module).toBe("SNMP-COMMUNITY-MIB");
    expect(withheldSubtreeOf([1, 3, 6, 1, 6, 3, 15, 1, 1, 3, 0])?.module).toBe("SNMP-USER-BASED-SM-MIB");
    expect(withheldSubtreeOf([1, 3, 6, 1, 6, 3, 17])).toBeUndefined();
    expect(withheldSubtreeOf([1, 3, 6, 1, 6, 3, 10, 2, 1, 1, 0])).toBeUndefined();
    expect(withheldSubtreeOf([1, 3, 6, 1, 6, 3, 1])).toBeUndefined();
    expect(withheldSubtreeOf([1, 3, 6, 1, 6, 3])).toBeUndefined();
    expect(withheldSubtreeOf([1, 3, 6, 1, 6, 3, 180])).toBeUndefined();
    expect(withheldSubtreeOf([1, 3, 6, 1, 4, 1, 8072, 1, 9, 1, 1, 2])?.module).toBe("NET-SNMP-VACM-MIB");
    expect(withheldSubtreeOf([1, 3, 6, 1, 4, 1, 8072, 1, 10])).toBeUndefined();
    expect(withheldSubtreeOf([1, 3, 6, 1, 4, 1, 8072, 1, 90])).toBeUndefined();
    expect(withheldSubtreeOf([1, 3, 6, 1, 2, 1, 198, 2, 2, 1, 4])?.module).toBe("SNMP-TLS-TM-MIB");
    expect(withheldSubtreeOf([1, 3, 6, 1, 2, 1, 19])).toBeUndefined();
    expect(withheldSubtreeOf([1, 3, 6, 1, 3, 101, 1])?.module).toBe("SNMP-USM-DH-OBJECTS-MIB");
  });

  test("a walk steps over every root it contains and resumes past it, past adjacent roots together", () => {
    expect(withheldWithin([1, 3, 6, 1, 4, 1]).map((entry) => entry.module)).toEqual([
      "CISCO-FLASH-MIB::ciscoFlashCopyTable",
      "CISCO-CONFIG-COPY-MIB",
      "UCD-SNMP-MIB::prErrFixCmd",
      "UCD-SNMP-MIB::extTable",
      "NET-SNMP-AGENT-MIB::nsExtensions",
      "NET-SNMP-VACM-MIB",
    ]);
    expect(withheldWithin([1, 3, 6, 1, 2, 1])).toHaveLength(4);
    expect(withheldWithin([1, 3, 6, 1, 2, 1, 25]).map((entry) => entry.module)).toEqual([
      "HOST-RESOURCES-MIB::hrSWRun",
    ]);
    expect(withheldWithin([1])).toEqual(SNMP_WITHHELD_SUBTREES);
    expect(withheldWithin([1, 3, 6, 1, 2, 1, 2])).toEqual([]);
    const at = (module: string) => SNMP_WITHHELD_SUBTREES.find((entry) => entry.module === module)!;
    expect(resumeAfter(at("NET-SNMP-VACM-MIB")).join(".")).toBe("1.3.6.1.4.1.8072.1.10");
    expect(resumeAfter(at("SNMP-TARGET-MIB")).join(".")).toBe("1.3.6.1.6.3.17");
    expect(resumeAfter(at("SNMP-COMMUNITY-MIB")).join(".")).toBe("1.3.6.1.6.3.19");
    expect(resumeAfter(at("SNMP-SSH-TM-MIB")).join(".")).toBe("1.3.6.1.2.1.191");
    expect(resumeAfter(at("HOST-RESOURCES-MIB::hrSWRun")).join(".")).toBe("1.3.6.1.2.1.25.5");
    expect(resumeAfter(at("UCD-SNMP-MIB::prErrFixCmd")).join(".")).toBe("1.3.6.1.4.1.2021.2.1.104");
    expect(resumeAfter(at("UCD-SNMP-MIB::extTable")).join(".")).toBe("1.3.6.1.4.1.2021.9");
    expect(resumeAfter(at("NET-SNMP-AGENT-MIB::nsExtensions")).join(".")).toBe("1.3.6.1.4.1.8072.1.4");
    expect(resumeAfter(at("CISCO-CONFIG-COPY-MIB")).join(".")).toBe("1.3.6.1.4.1.9.9.97");
    expect(resumeAfter(at("CISCO-FLASH-MIB::ciscoFlashCopyTable")).join(".")).toBe("1.3.6.1.4.1.9.9.10.1.2.2");
  });

  test("a withheld row's reason names the module and its root and nothing below it", () => {
    const community = SNMP_WITHHELD_SUBTREES.at(-1)!;
    expect(withheldReason(community)).toBe(
      "SNMP-COMMUNITY-MIB (1.3.6.1.6.3.18) is withheld from agent mode: it holds the community strings and the security names they map to, so no value or instance of it is read or answered.",
    );
  });
});

describe("what is admitted", () => {
  test("a get and a next, each name resolved, in the order written, a leading dot read as the console reads it", () => {
    expect(readSnmpAgentStatement("get sysDescr.0 .1.3.6.1.2.1.1.5.0")).toEqual({
      ok: true,
      plan: {
        command: "get",
        oids: [
          [1, 3, 6, 1, 2, 1, 1, 1, 0],
          [1, 3, 6, 1, 2, 1, 1, 5, 0],
        ],
      },
    });
    expect(readSnmpAgentStatement("  next   system  ")).toEqual({
      ok: true,
      plan: { command: "next", oids: [[1, 3, 6, 1, 2, 1, 1]] },
    });
  });

  test("a get or next naming a withheld identifier is admitted: the read answers it withheld without sending it", () => {
    expect(readSnmpAgentStatement("get 1.3.6.1.6.3.18.1.1.1.2.1")).toEqual({
      ok: true,
      plan: { command: "get", oids: [[1, 3, 6, 1, 6, 3, 18, 1, 1, 1, 2, 1]] },
    });
    expect(readSnmpAgentStatement("next 1.3.6.1.6.3.17").ok).toBe(true);
  });

  test("a walk carries the console's max-repetitions, a limit narrowing the first request's and capping no rows", () => {
    expect(readSnmpAgentStatement("walk ifTable")).toEqual({
      ok: true,
      plan: { command: "walk", subtree: [1, 3, 6, 1, 2, 1, 2, 2], maxRepetitions: MAX_REPETITIONS_CAP },
    });
    expect(readSnmpAgentStatement("walk 1.3.6.1.2.1 limit 7")).toEqual({
      ok: true,
      plan: { command: "walk", subtree: [1, 3, 6, 1, 2, 1], maxRepetitions: 7 },
    });
  });

  test("a table, walks beside the withheld subtrees, and walks covering them, which step over them", () => {
    expect(readSnmpAgentStatement("table ifTable")).toEqual({
      ok: true,
      plan: { command: "table", table: [1, 3, 6, 1, 2, 1, 2, 2], maxRepetitions: MAX_REPETITIONS_CAP },
    });
    const beside = [
      "1.3.6.1.6.3.10",
      "1.3.6.1.6.3.17",
      "1.3.6.1.6.3.1",
      "1.3.6.1.6.3.180",
      "1.3.6.1.4.1.8072.1.10",
      "hrSWRunPerfTable",
      "hrSWInstalledTable",
      "1.3.6.1.4.1.2021.2",
      "1.3.6.1.4.1.8072.1.2",
    ];
    const covering = [
      "1.3",
      ".1.3.6",
      "1.3.6.1.6",
      "1.3.6.1.6.3",
      "snmpModules",
      "1.3.6.1.4.1",
      "1.3.6.1.2.1",
      "mib-2",
      "host",
      "1.3.6.1.4.1.2021",
      "1.3.6.1.4.1.9",
    ];
    for (const subtree of [...beside, ...covering]) {
      expect(readSnmpAgentStatement(`walk ${subtree}`).ok).toBe(true);
    }
  });
});

describe("what is refused before anything is sent", () => {
  test("an empty request names the commands", () => {
    expect(refusedWith("   ")).toEqual({ ok: false, rule: "empty", message: SNMP_AGENT_SENTENCES.empty });
  });

  test("a set, a trap, an unknown command and bulkwalk carry the parser's sentence and the agent's commands", () => {
    expect(refusedWith("set 1.3.6.1.2.1.1.5.0 s x").message).toBe(
      `\`set\` is not a command this provider has: it reads and never writes. ${SNMP_AGENT_SENTENCES.reads} Nothing was sent.`,
    );
    for (const text of ["trap 1", "inform 1", "bulkwalk 1.3.6.1.2.1", "delete 1", "getbulk 1"]) {
      const reading = refusedWith(text);
      expect(["write-command", "bulkwalk", "unknown-command"]).toContain(reading.rule);
      expect(reading.message.endsWith(`${SNMP_AGENT_SENTENCES.reads} Nothing was sent.`)).toBe(true);
    }
  });

  test("a malformed identifier, an overlong arc, too many arcs and an unknown name are the parser's", () => {
    expect(refusedWith("get 1.3.6.1.x").message).toStartWith("`x` is not a sub-identifier. ");
    expect(refusedWith("get 1.3.6.1.4294967296").message).toStartWith("a sub-identifier is at most 4294967295");
    expect(refusedWith(`get ${Array.from({ length: 129 }, () => "1").join(".")}`).message).toStartWith(
      "an object identifier holds at most 128",
    );
    expect(refusedWith("get snmpCommunityName.1").message).toContain("snmpCommunityName");
    expect(refusedWith("walk 1.3 limit 0").rule).toBe("bad-limit");
    for (const text of ["walk 1", "table .1", "get 1", "next 1.3 2"]) {
      expect(refusedWith(text).message).toBe(
        `an object identifier is sent with at least two sub-identifiers, such as 1.3. ${SNMP_AGENT_SENTENCES.reads} Nothing was sent.`,
      );
    }
    expect(refusedWith("walk 1.3.6.1.2.1 extra").rule).toBe("walk-arguments");
  });

  test("each rule of the parser, the resolver and agent mode answers its own refusal code", () => {
    const cases: Array<[string, string]> = [
      ["   ", "empty"],
      ["get sysDescr.", "oid-empty"],
      [`get ${Array.from({ length: 129 }, () => "1").join(".")}`, "oid-too-long"],
      ["get 1.3.6.1.x", "not-a-sub-identifier"],
      ["get 1.3.6.1.4294967296", "sub-identifier-too-large"],
      ["get has_underscore", "not-a-descriptor"],
      [`get a${"b".repeat(64)}`, "descriptor-too-long"],
      ["get", "no-object"],
      [`next ${Array.from({ length: 401 }, () => "1.3").join(" ")}`, "too-many-objects"],
      ["walk", "no-subtree"],
      ["walk 1.3.6.1.2.1 extra", "walk-arguments"],
      ["walk 1.3 limit 0", "bad-limit"],
      ["walk 1.3.6.1.2.1 limit 5001", "limit-over-budget"],
      ["table ifTable ifXTable", "table-arguments"],
      ["set 1.3.6.1.2.1.1.5.0 s x", "write-command"],
      ["bulkwalk 1.3.6.1.2.1", "bulkwalk"],
      ["delete 1", "unknown-command"],
      ["get noSuchObjectName.0", "unknown-name"],
      ["get ENTITY-MIB::entPhysicalDescr.1", "module-not-carried"],
      ["walk 1", "short-identifier"],
      ["walk 1.3.6.1.6.3.18", "walk-withheld"],
    ];
    expect(cases.map(([text]) => [text.slice(0, 40), refusedWith(text).rule])).toEqual(
      cases.map(([text, rule]) => [text.slice(0, 40), rule]),
    );
  });

  test("a walk limit is read under the console's walk budget whatever the run's row budget, so admission and provider agree", () => {
    expect(readSnmpAgentStatement("walk 1.3.6.1.2.1 limit 600").ok).toBe(true);
    expect(refusedWith("walk 1.3.6.1.2.1 limit 5001").message).toStartWith(
      "`limit` is above this walk's row budget of 5000. ",
    );
  });

  test("a walk or table inside a withheld subtree, or of its root, is refused by prefix", () => {
    const cases: Array<[string, string]> = [
      ["walk 1.3.6.1.6.3.18", "SNMP-COMMUNITY-MIB"],
      ["walk .1.3.6.1.6.3.16.1.2", "SNMP-VIEW-BASED-ACM-MIB"],
      ["table 1.3.6.1.6.3.15.1.2.2", "SNMP-USER-BASED-SM-MIB"],
      ["walk 1.3.6.1.4.1.8072.1.9", "NET-SNMP-VACM-MIB"],
      ["table .1.3.6.1.4.1.8072.1.9.1.1", "NET-SNMP-VACM-MIB"],
      ["walk 1.3.6.1.2.1.198.2", "SNMP-TLS-TM-MIB"],
      ["walk 1.3.6.1.3.101", "SNMP-USM-DH-OBJECTS-MIB"],
      ["table hrSWRunTable", "HOST-RESOURCES-MIB::hrSWRun"],
      ["walk hrSWRunParameters", "HOST-RESOURCES-MIB::hrSWRun"],
      ["walk 1.3.6.1.2.1.25.4", "HOST-RESOURCES-MIB::hrSWRun"],
      ["walk 1.3.6.1.4.1.8072.1.3", "NET-SNMP-AGENT-MIB::nsExtensions"],
      ["walk 1.3.6.1.4.1.2021.8.1.101", "UCD-SNMP-MIB::extTable"],
      ["walk 1.3.6.1.4.1.2021.2.1.103", "UCD-SNMP-MIB::prErrFixCmd"],
      ["table 1.3.6.1.4.1.9.9.96.1.1.1", "CISCO-CONFIG-COPY-MIB"],
      ["walk 1.3.6.1.4.1.9.9.10.1.2.1", "CISCO-FLASH-MIB::ciscoFlashCopyTable"],
    ];
    for (const [text, module] of cases) {
      const reading = refusedWith(text);
      expect(reading.rule).toBe("walk-withheld");
      expect(reading.message).toContain(`inside ${module}`);
      expect(reading.message.endsWith(`${SNMP_AGENT_SENTENCES.reads} Nothing was sent.`)).toBe(true);
    }
    expect(refusedWith("walk 1.3.6.1.6.3.18.1.1.1.2.1").message).toStartWith(
      "A walk of 1.3.6.1.6.3.18.1.1.1.2.1 would read inside SNMP-COMMUNITY-MIB (1.3.6.1.6.3.18), which holds the community strings and the security names they map to and is withheld from agent mode, so the walk is refused rather than read; walk a subtree outside it, such as mib-2 (1.3.6.1.2.1) or one of its groups.",
    );
  });

  test("the agent's list of commands names every withheld module before anything counts them, and no limit", () => {
    for (const entry of SNMP_WITHHELD_SUBTREES) expect(SNMP_WITHHELD_MODULES_TEXT).toContain(entry.module);
    expect(SNMP_AGENT_SENTENCES.reads).toContain(SNMP_WITHHELD_MODULES_TEXT);
    expect(SNMP_AGENT_SENTENCES.reads).not.toContain("limit");
  });

  test("the withheld sentence names every withheld module by its own root, and says the rest of 1.3.6.1.6.3 is read", () => {
    for (const entry of SNMP_WITHHELD_SUBTREES) {
      expect(SNMP_WITHHELD_MODULES_TEXT).toContain(`${entry.module} (${entry.root.join(".")})`);
    }
    expect(SNMP_WITHHELD_MODULES_TEXT).not.toContain("modules under 1.3.6.1.6.3");
    expect(SNMP_WITHHELD_MODULES_TEXT).toContain(
      "since a command line, a script's output and a copy's login can carry credentials",
    );
    expect(SNMP_WITHHELD_MODULES_TEXT).toContain(
      "every other identifier under 1.3.6.1.6.3, the engine and MPD objects among them, is readable",
    );
  });
});
