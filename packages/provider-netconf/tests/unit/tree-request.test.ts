/**
 * The request a tree click writes and runs, and the one Generate Query writes: the function the manifest names at both
 * of the dialect row's request function slots, served from the entry's function table, held to what the legacy
 * generator wrote over the paths Studio captured.
 *
 * tests/fixtures/legacy-generator-requests.json is NETCONF's list of Studio's capture of the legacy generators' answers
 * (tests/fixtures/dialect-requests/legacy-generator-requests.json at the base of the port, afbd39ad6): each path with
 * the request the legacy `NETCONF_GENERATORS` wrote for its tree click (`table`) and for Generate Query (`select`).
 */
import { describe, expect, test } from "bun:test";
import { checkFunctionAnswer } from "@libredb/provider-sdk/calls";
import manifest from "../../libredb-provider.json" with { type: "json" };
import record from "../../src/index";
import { parseReadRequest } from "../../src/read-request";
import captured from "../fixtures/legacy-generator-requests.json" with { type: "json" };

describe("the tree click's request", () => {
  test("every tree click and Generate Query request is the legacy generator's", () => {
    const engine = manifest.engines[0];
    if (engine === undefined) throw new Error("The manifest states no engine.");
    const names = (engine.editor.dialect as { requestFunctions?: { table: string; select: string } }).requestFunctions;
    if (names === undefined) throw new Error("The manifest names no request functions.");
    const table = record.functions?.netconf as Readonly<Record<string, unknown>> | undefined;
    if (table === undefined) throw new Error("The entry's record exports no function table for netconf.");
    expect(captured.netconf.length).toBeGreaterThan(20);
    for (const { path, table: clicked, select } of captured.netconf) {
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

  test("a click writes the console's read request for the node, datastore and module:node, which the console's own parser reads", () => {
    const fn = record.functions?.netconf?.netconfTreeRequest as (path: readonly string[]) => string;
    const clicked = fn(["running", "ietf-interfaces", "interfaces"]);
    expect(clicked).toBe('{\n  "datastore": "running",\n  "path": "ietf-interfaces:interfaces",\n  "limit": 1000\n}');
    expect(parseReadRequest(clicked)).toEqual({
      datastore: "running",
      path: [{ module: "ietf-interfaces", name: "interfaces" }],
      limit: 1000,
    });
    // A deeper path names the module and the last node; a shorter one names no node, which the console refuses by name.
    expect(JSON.parse(fn(["operational", "ietf-system", "system", "clock"])).path).toBe("ietf-system:clock");
    expect(JSON.parse(fn(["running", "ietf-system"])).path).toBe("");
    expect(() => parseReadRequest(fn(["running", "ietf-system"]))).toThrow("names no path");
  });
});
