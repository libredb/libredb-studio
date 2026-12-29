/**
 * The rows of a provider package's pumped page as a legacy provider's rows hold the same data (`packageRows` in
 * src/lib/api/package-rows.ts): each row a record keyed by the column names, each cell of the value codec's domain in
 * the form a legacy provider returns it, so every reader of a legacy result reads a package's with the code it has.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { packageRows } from "@/lib/api/package-rows";

/** The one cell `value` is answered as, in a row of one column. */
function cell(value: unknown): unknown {
  return packageRows(["c"], [[value]])[0]?.c;
}

describe("packageRows", () => {
  test("each row is a record keyed by the column names, in the columns' order", () => {
    const rows = packageRows(
      ["a", "b"],
      [
        ["x", 1],
        ["y", 2],
      ],
    );
    expect(rows).toEqual([
      { a: "x", b: 1 },
      { a: "y", b: 2 },
    ]);
    expect(Object.keys(rows[0] ?? {})).toEqual(["a", "b"]);
  });

  test("a string, a boolean, null and a finite number are answered as themselves", () => {
    for (const value of ["text", "", true, false, null, 0, -1.5, Number.MAX_SAFE_INTEGER]) {
      expect(cell(value)).toBe(value);
    }
  });

  test("NaN and both infinities are answered as the numbers, for each JSON boundary to write as its word", () => {
    expect(cell(Number.NaN)).toBeNaN();
    expect(cell(Number.POSITIVE_INFINITY)).toBe(Number.POSITIVE_INFINITY);
    expect(cell(Number.NEGATIVE_INFINITY)).toBe(Number.NEGATIVE_INFINITY);
  });

  test("a bigint is answered as its decimal digits, as a legacy provider answers a 64-bit integer", () => {
    expect(cell(BigInt("9223372036854775807"))).toBe("9223372036854775807");
    expect(cell(BigInt("-9223372036854775808"))).toBe("-9223372036854775808");
    expect(cell(BigInt(0))).toBe("0");
  });

  test("a Uint8Array is answered as a Buffer over the same bytes, never a copy, and a Buffer as itself", () => {
    const backing = new Uint8Array([1, 2, 0xde, 0xad, 0xbe, 0xef, 3]);
    const bytes = backing.subarray(2, 6);
    const answered = cell(bytes);
    expect(Buffer.isBuffer(answered)).toBe(true);
    const buffer = answered as Buffer;
    expect(buffer.buffer).toBe(bytes.buffer);
    expect(buffer.byteOffset).toBe(2);
    expect(buffer.byteLength).toBe(4);
    expect(buffer.toString("hex")).toBe("deadbeef");

    const own = Buffer.from([0xca, 0xfe]);
    expect(cell(own)).toBe(own);
  });

  test("a valid Date is answered as itself", () => {
    const at = new Date("2026-11-30T12:00:00.000Z");
    expect(cell(at)).toBe(at);
  });

  test("an array is answered as a new array of its elements, each answered in the same form", () => {
    const source = [BigInt(7), Uint8Array.of(1), "x", [Number.NaN]];
    const answered = cell(source) as unknown[];
    expect(answered).not.toBe(source);
    expect(answered[0]).toBe("7");
    expect(Buffer.isBuffer(answered[1])).toBe(true);
    expect(answered[2]).toBe("x");
    expect(answered[3]).not.toBe(source[3]);
    expect((answered[3] as unknown[])[0]).toBeNaN();
  });

  test("an object whose keys are exactly $ and v is answered as a new object of itself, never read as a tag", () => {
    const source = { $: "bytes", v: "3q2+7w==" };
    const answered = cell(source);
    expect(answered).not.toBe(source);
    expect(answered).toEqual({ $: "bytes", v: "3q2+7w==" });
  });

  test("a plain object is answered as a new object, each member in the same form and an undefined member left out", () => {
    const at = new Date("2026-11-30T12:00:00.000Z");
    const source = { big: BigInt(9), at, gone: undefined, inner: { $: "obj", v: { n: 1 } } };
    const answered = cell(source) as Record<string, unknown>;
    expect(answered).not.toBe(source);
    expect(Object.keys(answered)).toEqual(["big", "at", "inner"]);
    expect(answered.big).toBe("9");
    expect(answered.at).toBe(at);
    expect(answered.inner).toEqual({ $: "obj", v: { n: 1 } });
    expect(answered.inner).not.toBe(source.inner);
  });

  test("a __proto__ key stays a key, and an object with a null prototype is read as a plain one", () => {
    const own = JSON.parse('{"__proto__": {"polluted": true}, "k": 1}') as Record<string, unknown>;
    const answered = cell(own) as Record<string, unknown>;
    expect(Object.getPrototypeOf(answered)).toBe(Object.prototype);
    expect(Object.keys(answered)).toEqual(["__proto__", "k"]);
    expect(JSON.stringify(answered)).toBe('{"__proto__":{"polluted":true},"k":1}');

    const bare = Object.assign(Object.create(null) as Record<string, unknown>, { k: BigInt(2) });
    expect(cell(bare)).toEqual({ k: "2" });
  });

  test("an object answered as a cell holds no reference to the package's own containers", () => {
    const source = { list: [1, 2], doc: { k: "v" } };
    const answered = cell(source) as { list: number[]; doc: Record<string, string> };
    answered.list.push(3);
    answered.doc.k = "changed";
    expect(source).toEqual({ list: [1, 2], doc: { k: "v" } });
  });

  test("an absent cell of a sparse page leaves its key out of the row", () => {
    const label = randomUUID();
    const rows = packageRows(
      ["id", "state", "value"],
      [
        ["a", undefined, 1],
        [undefined, label, undefined],
        [undefined, undefined, undefined],
      ],
      { sparseRows: true },
    );

    expect(rows).toEqual([{ id: "a", value: 1 }, { state: label }, {}]);
    expect(Object.hasOwn(rows[0] ?? {}, "state")).toBe(false);
    expect(Object.keys(rows[1] ?? {})).toEqual(["state"]);
    expect(JSON.stringify(rows)).toBe(`[{"id":"a","value":1},{"state":"${label}"},{}]`);
  });

  test("a null cell stays a null member, in a sparse page and in any other", () => {
    for (const options of [{ sparseRows: true }, { sparseRows: false }, undefined]) {
      const rows = packageRows(["id", "state"], [["a", null]], options);

      expect(rows).toEqual([{ id: "a", state: null }]);
      expect(Object.hasOwn(rows[0] ?? {}, "state")).toBe(true);
    }
    // A nested object's undefined member is left out in either, as it is today.
    expect(packageRows(["doc"], [[{ a: 1, b: undefined }]], { sparseRows: true })).toEqual([{ doc: { a: 1 } }]);
  });

  test("an undefined cell of a page not stated sparse is refused as a host defect", () => {
    for (const options of [{ sparseRows: false }, undefined]) {
      expect(() => packageRows(["id", "state"], [["a", undefined]], options)).toThrow(
        "Studio cannot answer a value of type undefined in a provider package's result cell: the host's pump admits only the value codec's domain, so meeting one is a defect of the host, or of a package that changed a row after the pump measured it.",
      );
    }
    // Inside a cell, an undefined element is refused in a sparse page too: only a row's own cell can be absent.
    expect(() => packageRows(["list"], [[[1, undefined]]], { sparseRows: true })).toThrow("a value of type undefined");
  });

  test("an invalid Date or an instance of a class is refused by its kind, never by its value", () => {
    const marker = randomUUID();
    class Shelf {
      readonly label = marker;
    }
    const anonymous = new (class {
      readonly label = marker;
    })();
    const nameless = Object.create(Object.create(null), {
      constructor: { value: undefined },
      label: { value: marker },
    });
    for (const [value, kind] of [
      [new Date(Number.NaN), "an invalid Date"],
      [new Shelf(), "an instance of Shelf"],
      [anonymous, "an instance of a class"],
      [nameless, "an instance of a class"],
      [new Map([[marker, marker]]), "an instance of Map"],
    ] as const) {
      let refusal: unknown;
      try {
        cell(value);
      } catch (error) {
        refusal = error;
      }
      expect(refusal, kind).toBeInstanceOf(Error);
      expect((refusal as Error).message, kind).toStartWith(
        `Studio cannot answer ${kind} in a provider package's result cell:`,
      );
      expect((refusal as Error).message, kind).not.toContain(marker);
    }
  });
});
