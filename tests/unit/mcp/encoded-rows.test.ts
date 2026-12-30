/** The rows of an MCP result, encoded as far as one result can hold them (src/lib/mcp/tools/encoded-rows.ts). */
import { encodedRowBytes } from "@libredb/provider-sdk/calls";
import { encodeValue } from "@libredb/provider-sdk/values";
import { describe, expect, test } from "bun:test";
import { MCP_RESULT_CAP_BYTES } from "@/lib/mcp/output";
import { encodedRowsWithinCap } from "@/lib/mcp/tools/encoded-rows";

/** A row whose one cell is a text by which the row's cells take `bytes` as JSON. */
const rowOf = (bytes: number) => ({ v: "x".repeat(bytes - '[""]'.length) });

describe("the rows of a result", () => {
  test("are encoded as the value codec writes them", () => {
    const rows = [
      { a: 1, "2": new Date(0) },
      { a: [BigInt(1)], "2": { $: 1, v: 2 } },
    ];

    expect(encodedRowsWithinCap(rows)).toEqual(rows.map((row) => encodeValue(row)) as never);
    expect(encodedRowsWithinCap([])).toEqual([]);
  });

  test("end before the one whose cells take what is over the cap together with those before it", () => {
    const half = rowOf(MCP_RESULT_CAP_BYTES / 2);
    expect(encodedRowBytes(Object.values(half))).toBe(MCP_RESULT_CAP_BYTES / 2);

    expect(encodedRowsWithinCap([half, half])).toHaveLength(2);
    expect(encodedRowsWithinCap([half, rowOf(MCP_RESULT_CAP_BYTES / 2 + 1)])).toHaveLength(1);
    // A small row behind one that does not fit is not answered in its place.
    expect(encodedRowsWithinCap([half, rowOf(MCP_RESULT_CAP_BYTES), rowOf(10)])).toHaveLength(1);
    expect(encodedRowsWithinCap([rowOf(MCP_RESULT_CAP_BYTES + 1)])).toEqual([]);
  });

  test("past the cap are not read, and the one that passes it no further than that", () => {
    let read = 0;
    const counted = new Proxy(
      Array.from({ length: 200_000 }, () => 1),
      {
        get(list, member, receiver) {
          if (typeof member === "string" && /^\d+$/.test(member)) read += 1;
          return Reflect.get(list, member, receiver) as unknown;
        },
      },
    );

    expect(encodedRowsWithinCap([{ v: 1 }, { v: counted }, { v: counted }])).toEqual([{ v: 1 }]);
    // Two bytes an item: its digit and a comma.
    expect(read).toBeLessThanOrEqual(MCP_RESULT_CAP_BYTES / 2 + 2);
  });
});
