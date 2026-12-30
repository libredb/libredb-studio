/**
 * The rows of an answer held as text (src/lib/api/held-rows.ts): what is sent of them is the JSON the same rows have as
 * records, whatever their cells, their names and the batches they came in, and it is made a piece at a time.
 */
import { describe, expect, spyOn, test } from "bun:test";
import { encodedRowBytes } from "@libredb/provider-sdk/calls";
import { MAX_VALUE_DEPTH } from "@libredb/provider-sdk/values";
import { rowWriter } from "@/lib/api/held-rows";
import { packageRows } from "@/lib/api/package-rows";
import { rowsWithNonFiniteWords } from "@/lib/api/non-finite-rows";

type Row = readonly unknown[];

const PIECE_BYTES = 65_536;

/** `rows` written to a writer under `names`, `batch` of them at a time. */
function written(names: readonly string[], rows: readonly Row[], { batch = 7, holds = Infinity, sparse = false } = {}) {
  const writer = rowWriter({ columns: names.map((name) => ({ name })), ...(sparse && { sparseRows: true }) }, holds);
  for (let at = 0; at < rows.length; at += batch) writer.write(rows.slice(at, at + batch), []);
  return writer;
}

/** The JSON a writer's rows are sent as. */
const sent = (rows: { json(): Iterable<Uint8Array> }) => Buffer.concat([...rows.json()]).toString();

/** What holds rows no test lets go of. */
const keeps = { drop: () => {}, alone: () => {}, spare: () => {} };

/** The JSON of the same rows as records, which is what an answer held them as before. */
const ofRecords = (names: readonly string[], rows: readonly Row[], sparse = false) =>
  JSON.stringify(rowsWithNonFiniteWords(packageRows(names, rows, { sparseRows: sparse })));

const CELLS: readonly unknown[] = [
  "",
  "plain",
  'a "quoted" \\ word',
  "\u0000\u0001\u0002\u0003\n\t",
  "ğüşıöç 数据 \u{1F600}",
  "\uD800 alone",
  0,
  -0,
  1.5,
  1e21,
  Number.MAX_SAFE_INTEGER,
  Number.NaN,
  Infinity,
  -Infinity,
  true,
  false,
  null,
  BigInt("9223372036854775807"),
  new Date(1_700_000_000_123),
  new Uint8Array([]),
  new Uint8Array([0]),
  new Uint8Array([1, 2]),
  Buffer.from([1, 2, 3, 250, 255, 0]),
  new Uint8Array([9, 8, 7, 6, 5]).subarray(1, 4),
  [],
  [1, "a", null, [Number.NaN, BigInt(2)], new Uint8Array([1, 2])],
  [new Uint8Array([]), new Uint8Array([3]), new Uint8Array([200, 201, 202, 203])],
  { list: [{ bytes: Uint8Array.from({ length: 100 }, (_, byte) => 255 - byte) }, new Date(1)], "\u0003": "\u0004" },
  {},
  { a: 1, b: undefined, c: { d: [Infinity], e: new Date(0) }, $: "bytes", v: "x" },
];

describe("rowWriter", () => {
  test("every kind of cell is sent as it is in a record's JSON", () => {
    const names = ["id", "cell", "after"];
    const rows = CELLS.map((cell, index) => [index, cell, "x"]);

    expect(sent(written(names, rows).first(rows.length, keeps))).toBe(ofRecords(names, rows));
    // The cell alone in its row, so that it is the first and the last.
    const alone = CELLS.map((cell) => [cell]);
    expect(sent(written(["cell"], alone).first(alone.length, keeps))).toBe(ofRecords(["cell"], alone));
  });

  test("a column's name is sent as JSON writes it, whatever it is and however long", () => {
    const names = ['a "b" \\', "\u0001", "ğ\u{1F600}", "__proto__", "n".repeat(200_000)];
    const rows = [
      [1, 2, 3, 4, 5],
      ["a", "b", "c", "d", "e"],
    ];

    expect(sent(written(names, rows).first(2, keeps))).toBe(ofRecords(names, rows));
  });

  test("the members stand in the order a record has them in, and columns of one name are its last one", () => {
    // JavaScript puts a name that is an array index before the others, from the lowest.
    const years = ["name", "2023", "2022", "01", "-1", "4294967294", "4294967295", "1.5", "0"];
    const values = years.map((_, index) => index);
    expect(sent(written(years, [values, values]).first(2, keeps))).toBe(ofRecords(years, [values, values]));

    const twice = ["id", "name", "id", "7", "name", "7"];
    const rows = [["a", "b", "c", "d", "e", "f"]];
    expect(sent(written(twice, rows).first(1, keeps))).toBe('[{"7":"f","id":"c","name":"e"}]');
    expect(sent(written(twice, rows).first(1, keeps))).toBe(ofRecords(twice, rows));
  });

  test("a member a sparse row lacks is left out, at any place, and a null one is sent", () => {
    const names = ["a", "b", "c"];
    const cells = [undefined, null, 1];
    const rows = cells.flatMap((a) => cells.flatMap((b) => cells.map((c) => [a, b, c])));

    expect(sent(written(names, rows, { sparse: true }).first(rows.length, keeps))).toBe(ofRecords(names, rows, true));
  });

  test("columns that rows bring are members of theirs and of every later row, and the rows before lack them", () => {
    const none = undefined;
    const batches: readonly (readonly [rows: readonly Row[], brings: readonly string[]])[] = [
      [
        [
          [1, 2],
          [none, 3],
        ],
        [],
      ],
      [[[4, none, "x"]], ["c"]],
      [
        [
          [5, 6, none, null, "y"],
          [none, none, none, none, none],
        ],
        ['a "d"', "7"],
      ],
      [[[7, 8, "z", 9, none]], []],
    ];
    const writer = rowWriter({ columns: [{ name: "b" }, { name: "a" }], sparseRows: true }, Infinity);
    for (const [rows, brings] of batches) {
      writer.write(
        rows,
        brings.map((name) => ({ name })),
      );
    }

    const text = sent(writer.first(6, keeps));
    expect(text).toBe(
      '[{"b":1,"a":2},{"a":3},{"b":4,"c":"x"},{"b":5,"a":6,"a \\"d\\"":null,"7":"y"},{},{"b":7,"a":8,"c":"z","a \\"d\\"":9}]',
    );
    // The same records as ones of all the columns, whose text has a name that is an array index first.
    const all = batches.flatMap(([rows]) => rows);
    expect(JSON.parse(text)).toEqual(JSON.parse(ofRecords(["b", "a", "c", 'a "d"', "7"], all, true)));
  });

  test("no row is an empty list, and a row without a column an empty record", () => {
    expect(sent(written(["a"], []).first(0, keeps))).toBe("[]");
    expect(sent(written([], [[], [], []]).first(3, keeps))).toBe("[{},{},{}]");
  });

  test("rows and cells of any size are sent whole, in pieces that stay small", () => {
    const names = ["id", "text", "bytes"];
    const large = "ğ\u{1F600}x".repeat(300_000);
    const binary = Uint8Array.from({ length: 700_001 }, (_, index) => index % 256);
    const rows: Row[] = Array.from({ length: 5_000 }, (_, index) => [
      index,
      `row ${index}`,
      new Uint8Array([index % 7]),
    ]);
    rows.splice(2_500, 0, [-1, large, binary], [-2, "between", null], [-3, null, binary.subarray(3)]);

    const held = written(names, rows, { batch: 1_000 }).first(rows.length, keeps);
    const pieces = [...held.json()];

    expect(Buffer.concat(pieces).toString()).toBe(ofRecords(names, rows));
    expect(pieces.length).toBeGreaterThan(50);
    expect(Math.max(...pieces.map(({ length }) => length))).toBeLessThanOrEqual(PIECE_BYTES);
    // Every piece but the last is well filled, so a page of small rows is not sent in crumbs.
    expect(Math.min(...pieces.slice(0, -1).map(({ length }) => length))).toBeGreaterThan(PIECE_BYTES / 2);
    // They are sent the same again: a script's answer holds the rows of its result twice.
    expect(sent(held)).toBe(ofRecords(names, rows));
  });

  test("a binary value and a name are sent whole wherever in a piece they begin, and a name as long as one too", () => {
    const binary = new Uint8Array([200, 7, 255]);
    const check = (names: readonly string[], row: Row) => {
      const pieces = [...written(names, [row]).first(1, keeps).json()];
      expect(Buffer.concat(pieces).equals(Buffer.from(ofRecords(names, [row])))).toBe(true);
    };
    // The text ends at every place around the end of the first piece, so what follows it begins at each.
    const name = "n".repeat(300);
    for (let left = 0; left < 400; left += 1) {
      check(["text", "bytes", name, "last"], ["x".repeat(PIECE_BYTES - left), binary, 1, binary]);
    }
    // And the names of a value's record fill a piece up to each of its last bytes.
    for (let left = -8; left < 64; left += 1) check(["n".repeat(PIECE_BYTES - left)], [binary]);
  });

  test("random rows in random batches are sent as their records are", () => {
    let seed = 20_261_228;
    const next = (below: number) => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed % below;
    };
    for (let round = 0; round < 200; round += 1) {
      const names = Array.from({ length: 1 + next(6) }, (_, index) => `${"c".repeat(next(9))}${index}x`);
      const sparse = next(2) === 0;
      const cell = () => (sparse && next(4) === 0 ? undefined : CELLS[next(CELLS.length)]);
      const rows = Array.from({ length: next(60) }, () => names.map(cell));
      const held = written(names, rows, { sparse, batch: 1 + next(20) });
      const through = next(rows.length + 1);
      expect(sent(held.first(through, keeps))).toBe(ofRecords(names, rows.slice(0, through), sparse));
    }
  });

  test("it holds the first rows it is asked to and counts the ones past them", () => {
    const rows = Array.from({ length: 12 }, (_, index) => [index]);
    const writer = written(["id"], rows, { holds: 9, batch: 5 });

    expect(writer.length).toBe(12);
    expect(sent(writer.first(9, keeps))).toBe(ofRecords(["id"], rows.slice(0, 9)));
    expect([writer.first(9, keeps).length, writer.first(4, keeps).length]).toEqual([9, 4]);
  });

  test("what the rows take is said, all together and one by one", () => {
    const names = ["id", "cell"];
    const rows = CELLS.map((cell, index) => [index, cell]);
    const writer = written(names, rows);
    const sizes = [...writer.sizes()];

    expect(sizes.length).toBe(rows.length);
    expect(writer.first(rows.length, keeps).bytes).toBe(sizes.reduce((sum, size) => sum + size, 0));
    // A row of two cells is their texts and the byte after each.
    expect(sizes[1]).toBe('1"plain"'.length + 2);
    expect(writer.first(2, keeps).bytes).toBe((sizes[0] as number) + (sizes[1] as number));
    // Across the buffers a page is held in, too.
    const many = Array.from({ length: 50_000 }, (_, index) => [index, "x".repeat(index % 90)]);
    const long = written(names, many, { batch: 999 });
    expect([...long.sizes()]).toEqual(many.map(([id, text]) => `${id}"${text}"`.length + 2));
    expect(sent(long.first(33_333, keeps))).toBe(ofRecords(names, many.slice(0, 33_333)));
  });

  describe("a long value is written a part at a time, with no copy of the whole", () => {
    const long = 3 * 1_048_576;
    const wide = `${"x".repeat(49_151)}\u{1F600}${"ğ\u{1F600}\n".repeat(200_000)}`;
    const binary = Uint8Array.from({ length: long + 1 }, (_, index) => index % 251);

    test.each<[string, unknown]>([
      ["a text", "x".repeat(long)],
      ["a text whose characters take two units, some of them where it is cut", wide],
      // The first two units are a half of a character each, and the third is the other half of the second.
      [
        "a text with a half of a character where it is cut",
        `${"x".repeat(49_151)}\uD83D\uD83D\uDE00${"y".repeat(long)}`,
      ],
      ["a text that ends in a half of a character", `${"y".repeat(long)}\uD83D`],
      ["a binary value", binary],
      ["a list of numbers", Array.from({ length: 500_000 }, (_, index) => index)],
      ["a list of texts", Array.from({ length: 40 }, (_, index) => `${index}`.repeat(50_000))],
      ["an object", { a: 1, text: "x".repeat(long), none: undefined, b: { bytes: binary, list: [wide, 2] }, c: null }],
      [
        "an object of many members",
        Object.fromEntries(Array.from({ length: 200_000 }, (_, index) => [`m${index}`, index])),
      ],
    ])("%s", (_, value) => {
      const names = ["before", "value", "after"];
      const rows = [
        [1, value, "x"],
        [2, "short", null],
      ];
      const [texts, buffers] = [spyOn(JSON, "stringify"), spyOn(Buffer, "allocUnsafeSlow")];
      let writer: ReturnType<typeof written>;
      let longest: number;
      try {
        writer = written(names, rows);
        longest = Math.max(
          ...texts.mock.results.map(({ value: text }) => String(text).length),
          ...buffers.mock.calls.map(([bytes]) => bytes),
        );
      } finally {
        texts.mockRestore();
        buffers.mockRestore();
      }

      // Compared as a whole, since the difference of two such texts is no use to a reader.
      expect(sent(writer.first(2, keeps)) === ofRecords(names, rows)).toBe(true);
      expect(longest).toBeLessThan(5 * PIECE_BYTES);
    });
  });

  test("rows let go of give their memory back at once, and so do the ones past the last one held", () => {
    // Until its next full collection the runtime keeps a buffer nothing refers to, beside the ones of the next page.
    const made: Buffer[] = [];
    const allocate = Buffer.allocUnsafeSlow;
    const spy = spyOn(Buffer, "allocUnsafeSlow").mockImplementation((size) => {
      const buffer = allocate(size);
      made.push(buffer);
      return buffer;
    });
    try {
      const rows = Array.from({ length: 400 }, (_, id) => [id, "x".repeat(1_000)]);
      const writer = written(["id", "text"], rows, { batch: 50 });
      const all = made.length;
      const given = () => made.filter((buffer) => buffer.length === 0).length;
      // One row past the page keeps nothing of the parts after it.
      const held = writer.first(100, { ...keeps, drop: () => writer.drop() });
      expect(all).toBeGreaterThan(4);
      // What is left is what the rows are counted as: of the part the last of them ends in, too.
      expect(made.reduce((sum, { length }) => sum + length, 0)).toBe(held.bytes);
      expect(given()).toBeGreaterThanOrEqual(all - 2);
      expect(sent(held)).toBe(ofRecords(["id", "text"], rows.slice(0, 100)));

      held.drop();
      expect(given()).toBe(made.length);
    } finally {
      spy.mockRestore();
    }
  });

  test("no row takes more than the page counts it as, whatever its cells are", () => {
    const names = ["id", "cell", "after"];
    const rows = CELLS.map((cell, index) => [index, cell, "x"]);

    for (const [index, size] of [...written(names, rows).sizes()].entries()) {
      expect(size).toBeLessThanOrEqual(encodedRowBytes(rows[index] as Row));
    }
  });

  test("a cell outside what a package may answer is refused, by its kind", () => {
    expect(() => written(["a"], [[undefined]])).toThrow("a value of type undefined");
    expect(() => written(["a"], [[new Date(Number.NaN)]])).toThrow("an invalid Date");
    expect(() => written(["a"], [[new Map()]])).toThrow("an instance of Map");
    // Inside a document or a list too, a hole of one among them.
    expect(() => written(["a"], [[{ b: [new Map()] }]])).toThrow("an instance of Map");
    expect(() => written(["a"], [[Array(2)]])).toThrow("a value of type undefined");
    for (const nest of [(inner: unknown) => [inner], (inner: unknown) => ({ inner })]) {
      let deep: unknown = 1;
      for (let depth = 0; depth <= MAX_VALUE_DEPTH; depth += 1) deep = nest(deep);
      expect(() => written(["a"], [[deep]])).toThrow(`nested deeper than ${MAX_VALUE_DEPTH}`);
    }
  });
});
