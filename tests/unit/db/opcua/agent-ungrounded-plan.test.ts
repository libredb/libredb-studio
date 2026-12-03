/**
 * OPC UA's ungrounded plan: converted from the shared test tests/isolated/agent-investigation.test.ts, "planning mode
 * runs no statement of the user's > a plan run is asked for a statement, not for a lecture > an ungrounded OPC UA plan
 * is given the statement contract and told to use only the node ids its question names", which composed a plan run on
 * OPC UA's legacy capabilities. What is OPC UA's own is the sentences its read request language states for an
 * ungrounded plan, asserted here on its language pack. The composition, those sentences joined with one space leading
 * the statement contract in place of the no-inventory refusal, is held on a planted package language in
 * tests/isolated/agent-package-engine-drive.test.ts, "a statement plan on a never-listed package engine whose language
 * states ungrounded planning sentences is told them and the statement contract in place of the no-inventory refusal,
 * and agent mode is told none of them". OPC UA's switch removes tests/unit/db/opcua/ whole and names each title here in
 * its case table.
 *
 * OPC UA is never grounded: an address space is browsed one level at a time rather than listed, so no inventory reaches
 * a plan. Measured in a browser on OPC PLC 2.15.10, a plan asked for the read of two node ids its question named was
 * given the no-inventory refusal, answered "NO STATEMENT" and asked for the inventory, although the posture says the
 * request is drafted from the question and the node ids it names. A language that drafts from the question's own names
 * says so (`ungroundedPlanning`), and its plan is given the statement contract and those rules in place of the refusal,
 * with no sentence about an inventory it does not have.
 */
import { describe, expect, test } from "bun:test";
import { languageServerPack } from "@/lib/agent/languages/server";

describe("OPC UA's read request language", () => {
  test("OPC UA's read request language states the sentences an ungrounded plan is told, and they name only the node ids its question names", () => {
    const sentences = languageServerPack("opcuaread").grounding.ungroundedPlanning ?? [];
    expect(sentences.length).toBeGreaterThan(0);
    const text = sentences.join(" ");
    expect(text).toContain("the node ids of the request you draft are the ones the question names");
    expect(text).toContain("invent none");
    // No sentence sends the plan to an inventory it is never shown.
    expect(text).not.toContain("in that inventory");
    expect(text).not.toContain("in the inventory");
  });
});
