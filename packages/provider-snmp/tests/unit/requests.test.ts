/**
 * The request a tree click writes and runs, and the one Generate Query writes: the function the manifest names at both
 * of the dialect row's request function slots, served from the entry's function table, held to what the legacy
 * generator wrote over the paths Studio captured.
 *
 * tests/fixtures/legacy-generator-requests.json is SNMP's list of Studio's capture of the legacy generators' answers
 * (tests/fixtures/dialect-requests/legacy-generator-requests.json at the parent of the move, d2654e78b): each path
 * with the request the legacy `SNMP_GENERATORS` wrote for its tree click (`table`) and for Generate Query (`select`).
 */
import { describe, expect, test } from "bun:test";
import { checkFunctionAnswer } from "@libredb/provider-sdk/calls";
import manifest from "../../libredb-provider.json" with { type: "json" };
import record from "../../src/index";
import captured from "../fixtures/legacy-generator-requests.json" with { type: "json" };

describe("the tree click's request", () => {
  test("every tree click and Generate Query request is the legacy generator's", () => {
    const engine = manifest.engines[0];
    if (engine === undefined) throw new Error("The manifest states no engine.");
    const names = (engine.editor.dialect as { requestFunctions?: { table: string; select: string } }).requestFunctions;
    if (names === undefined) throw new Error("The manifest names no request functions.");
    const table = record.functions?.snmp;
    if (table === undefined) throw new Error("The entry's record exports no function table for snmp.");
    expect(captured.snmp.length).toBeGreaterThan(20);
    for (const { path, table: clicked, select } of captured.snmp) {
      for (const [slot, name, expected] of [
        ["/editor/dialect/requestFunctions/table", names.table, clicked],
        ["/editor/dialect/requestFunctions/select", names.select, select],
      ] as const) {
        const fn = table[name] as (path: readonly string[]) => unknown;
        const answer = fn(path);
        expect({ path, slot, answer }).toEqual({ path, slot, answer: expected });
        expect(checkFunctionAnswer(slot, answer, [path])).toEqual({ kind: "read", answer: expected });
      }
    }
  });

  test("a click writes a walk of the object's numbered name, which the console's own grammar reads", () => {
    const fn = record.functions?.snmp?.snmpTreeRequest as (path: readonly string[]) => string;
    expect(fn(["ifTable"])).toBe("walk ifTable");
    expect(fn(["IF-MIB", "ifTable", "ifDescr"])).toBe("walk ifDescr");
  });
});
