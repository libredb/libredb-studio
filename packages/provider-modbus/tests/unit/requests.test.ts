/**
 * The texts the object tree and Generate Query write for a Modbus device, through the record's function table as
 * Studio's host calls them, and sent through the console's own parser, so "runs as is" is a test and not a claim.
 *
 * A click lands on one of two depths and the request function answers differently for each: a point has a name the map
 * already holds the unit, table, address and type for, and a unit has no point to name, so the one shape that needs no
 * map is written instead. Both texts are parsed with `parseReadRequest`, the function the record runs them through,
 * because a generated request that does not parse is a tree click that opens an editor and refuses on execute.
 *
 * tests/fixtures/legacy-requests.json is a copy of the `modbus` rows of Studio's
 * tests/fixtures/dialect-requests/legacy-generator-requests.json at 8997d948a: what the legacy generator wrote for each
 * path, at both slots.
 */
import { describe, expect, test } from "bun:test";
import { checkFunctionAnswer, type DialectRequestFunction, dialectRequestArguments } from "@libredb/provider-sdk/calls";
import type { ProviderManifest } from "@libredb/provider-sdk/manifest";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import record from "../../src/index";
import { parseReadRequest } from "../../src/request";
import { modbusTreeRequest } from "../../src/requests";
import captures from "../fixtures/legacy-requests.json" with { type: "json" };

const [engine] = (manifestJson as unknown as ProviderManifest).engines;
const NAMES: ReadonlySet<string> = new Set(["volts"]);

/** What Studio's host is answered at `slot` for a click on `path`: the request function the manifest names there. */
function written(slot: "table" | "select", path: readonly string[]): string {
  const name = engine?.editor.dialect?.requestFunctions?.[slot];
  if (name === undefined) throw new Error(`The manifest names no request function at ${slot}.`);
  const write = record.functions?.modbus?.[name] as DialectRequestFunction | undefined;
  if (write === undefined) throw new Error(`The function table serves no function ${name}.`);
  const args = dialectRequestArguments(path, []);
  const answer = checkFunctionAnswer(`/editor/dialect/requestFunctions/${slot}`, write(...args), args);
  if (answer.kind !== "read") throw new Error(`The request function at ${slot} answered ${JSON.stringify(answer)}.`);
  return answer.answer as string;
}

describe("a click on a point", () => {
  test("writes a read of that point by name, and the provider parses it as one", () => {
    const text = written("table", ["1", "volts"]);

    expect(JSON.parse(text)).toEqual({ read: ["volts"] });
    expect(parseReadRequest(text, NAMES)).toEqual({ kind: "points", names: ["volts"] });
  });
});

describe("a click on a unit, where there is no point to name", () => {
  test("writes the one shape that needs no map: a range by address, with the unit filled in", () => {
    const text = written("table", ["10"]);

    expect(JSON.parse(text)).toEqual({ unit: 10, table: "holding_register", address: 0, count: 1 });
    expect(parseReadRequest(text, NAMES)).toEqual({
      kind: "range",
      unitId: 10,
      table: "holding_register",
      address: 0,
      count: 1,
    });
  });

  test("falls back to unit 1 where the segment is not a unit id, rather than writing one that is not", () => {
    // An empty segment, a word and a fraction are the three ways the segment can fail to be a unit id, and a request
    // carrying `NaN` would not be JSON at all.
    for (const segment of ["", "all", "1.5"]) {
      expect(JSON.parse(written("table", [segment])).unit).toBe(1);
    }
  });

  test("the select generator answers the same line, because the line is correct wherever it lands", () => {
    expect(written("select", ["10"])).toBe(written("table", ["10"]));
    expect(engine?.editor.dialect?.requestFunctions).toEqual({
      table: "modbusTreeRequest",
      select: "modbusTreeRequest",
    });
    expect(record.functions?.modbus?.modbusTreeRequest).toBe(modbusTreeRequest);
  });
});

describe("the legacy generator's captures", () => {
  test("every legacy capture row is written byte for byte", () => {
    expect(captures).toHaveLength(29);
    const differing = captures.flatMap((row) => {
      const table = written("table", row.path);
      const select = written("select", row.path);
      return table === row.table && select === row.select ? [] : [{ path: row.path, table, select }];
    });
    expect(differing).toEqual([]);
  });
});
