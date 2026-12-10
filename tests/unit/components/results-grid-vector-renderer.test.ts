/**
 * The vector cell (vector-family spec 3.10): what the grid, the row detail and Copy Cell write for a cell of a
 * declared vector column, over hand-written cells and a provider package's served result. Each engine's expected
 * cells, captured from its seed, are held by that engine's own unit tests.
 */
import { describe, expect, test } from "bun:test";
import { classifyValue } from "@/components/results-grid/renderers/classify";
import type { RenderContext } from "@/components/results-grid/renderers/types";
import { isVectorCell, vectorRenderer } from "@/components/results-grid/renderers/vector";
import { formatCellCopy, formatCellValue, renderContextFor } from "@/components/results-grid/utils";
import type { SparseEncoding, VectorColumn, VectorDType, VectorKind } from "@/lib/db/vector/types";
import { packageBody } from "../../helpers/package-cells";
import { VECTOR_RESULT_COLUMNS, vectorResultRow } from "../../helpers/package-vector-result";

const CLASS = "text-hue-teal font-mono";
const REFUSAL = "A value that is not a cell of a declared vector column reached the vector renderer";

function column(
  kind: VectorKind,
  dtype: VectorDType,
  dimension: number | null = null,
  sparseEncoding?: SparseEncoding,
): VectorColumn {
  return sparseEncoding === undefined ? { kind, dtype, dimension } : { kind, dtype, dimension, sparseEncoding };
}

function context(
  kind: VectorKind,
  dtype: VectorDType,
  dimension: number | null = null,
  sparseEncoding?: SparseEncoding,
): RenderContext {
  return { vector: column(kind, dtype, dimension, sparseEncoding) };
}

const display = (value: unknown, ctx: RenderContext): string => vectorRenderer.renderCompact(value, ctx).display;

function copy(value: unknown, ctx: RenderContext | undefined): string {
  const write = vectorRenderer.renderCopy;
  if (write === undefined) throw new Error("the vector renderer has no copy form");
  return write(value, ctx);
}

/** 768 elements cycling -1, -0.75, ..., 1: each exact in float32, and -1, 0 and 1 integral. */
const EMBEDDING = Array.from({ length: 768 }, (_, index) => ((index % 9) - 4) / 4);
/** The same, written the way the spec says a float vector is copied: a fraction on every integral element. */
const EMBEDDING_COPY = `[${EMBEDDING.map((value) => (Number.isInteger(value) ? value.toFixed(1) : String(value))).join(",")}]`;

describe("the grid cell", () => {
  test("a dense cell shows its first 8 elements, an ellipsis and its dimension", () => {
    expect(vectorRenderer.renderCompact(EMBEDDING, context("dense", "float32", 768))).toEqual({
      display: "[-1.0, -0.75, -0.5, -0.25, 0.0, 0.25, 0.5, 0.75, …] 768 dims",
      className: CLASS,
    });
  });

  test("a short cell shows every element and no ellipsis, and an undeclared dimension is the cell's length", () => {
    expect(display([1, 2.5], context("dense", "float32"))).toBe("[1.0, 2.5] 2 dims");
    expect(display([7], context("dense", "float16"))).toBe("[7.0] 1 dim");
    expect(display([-128, 0, 127], context("dense", "int8", 3))).toBe("[-128, 0, 127] 3 dims");
  });

  test("a binary cell shows its bytes and its bit dimension", () => {
    expect(display([0, 255], context("dense", "binary", 16))).toBe("[0, 255] 16 bits");
    expect(display([85], context("dense", "binary"))).toBe("[85] 8 bits");
    expect(display([1, 2, 3, 4, 5, 6, 7, 8, 9], context("dense", "binary", 72))).toBe(
      "[1, 2, 3, 4, 5, 6, 7, 8, …] 72 bits",
    );
  });

  test("a sparse cell shows its entries and their count, in either encoding", () => {
    expect(display({ "3": 0.5, "10": 1 }, context("sparse", "float32", null, "index-map"))).toBe(
      "{3: 0.5, 10: 1.0} 2 entries",
    );
    expect(display({ indices: [7], values: [2] }, context("sparse", "uint8", null, "indices-values"))).toBe(
      "{7: 2} 1 entry",
    );
    const ten = { indices: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], values: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1] };
    expect(display(ten, context("sparse", "float32", null, "indices-values"))).toBe(
      "{0: 1.0, 1: 1.0, 2: 1.0, 3: 1.0, 4: 1.0, 5: 1.0, 6: 1.0, 7: 1.0, …} 10 entries",
    );
  });

  test("a multivector cell shows its first row and its row count", () => {
    expect(
      display(
        [
          [1, 2],
          [3, 4],
        ],
        context("multi", "float32", 2),
      ),
    ).toBe("[[1.0, 2.0], …] 2 rows of 2 dims");
    expect(display([[0.5]], context("multi", "float32"))).toBe("[[0.5]] 1 row of 1 dim");
    expect(display([], context("multi", "float32"))).toBe("[] 0 rows of 0 dims");
  });

  test("a cell whose length differs from the declared dimension states its own length", () => {
    expect(display([], context("dense", "float32", 768))).toBe("[] 0 dims");
    expect(display([1, 2], context("dense", "float32", 768))).toBe("[1.0, 2.0] 2 dims");
    expect(display([255], context("dense", "binary", 16))).toBe("[255] 8 bits");
    expect(display([[]], context("multi", "float32", 2))).toBe("[[]] 1 row of 0 dims");
    expect(vectorRenderer.renderDetail([1, 2], context("dense", "float32", 768)).text).toBe(
      "dense float32, 2 dims\n[1.0,2.0]",
    );
  });
});

describe("the row detail", () => {
  test("a header line over the whole value on one line, which the sheet wraps", () => {
    expect(vectorRenderer.renderDetail(EMBEDDING, context("dense", "float32", 768))).toEqual({
      text: `dense float32, 768 dims\n${EMBEDDING_COPY}`,
      className: CLASS,
      preserveWhitespace: true,
    });
    expect(
      vectorRenderer.renderDetail({ indices: [3], values: [0.5] }, context("sparse", "float32", null, "indices-values"))
        .text,
    ).toBe('sparse float32, 1 entry\n{"indices":[3],"values":[0.5]}');
  });
});

describe("Copy Cell", () => {
  test("a dense float cell copies every element, an integral one with a fraction", () => {
    expect(copy(EMBEDDING, context("dense", "float32", 768))).toBe(EMBEDDING_COPY);
    expect(JSON.parse(copy(EMBEDDING, context("dense", "float32", 768)))).toEqual(EMBEDDING);
  });

  test("a two-row integral multivector copies with a fraction on every element, so it is not read as a sparse pair", () => {
    expect(
      copy(
        [
          [1, 2],
          [3, 4],
        ],
        context("multi", "float32", 2),
      ),
    ).toBe("[[1.0,2.0],[3.0,4.0]]");
    expect(copy([[1, 2]], context("multi", "uint8", 2))).toBe("[[1.0,2.0]]");
  });

  test("int8, uint8 and binary elements of a dense cell copy as integers", () => {
    expect(copy([-128, 0, 127], context("dense", "int8", 3))).toBe("[-128,0,127]");
    expect(copy([0, 255], context("dense", "uint8", 2))).toBe("[0,255]");
    expect(copy([0, 255], context("dense", "binary", 16))).toBe("[0,255]");
  });

  test("float elements keep their exponent form, -0 keeps its sign and null stays null", () => {
    const edge = [3.4028234663852886e38, 1e21, -0, 0, 1.401298464324817e-45, null];
    const text = copy(edge, context("dense", "float32"));
    expect(text).toBe("[3.4028234663852886e+38,1e+21,-0.0,0.0,1.401298464324817e-45,null]");
    expect(JSON.parse(text)).toEqual(edge);
    expect(Object.is(JSON.parse(text)[2], -0)).toBe(true);
  });

  test("a sparse cell copies in its own encoding, indices as integers and values by element type", () => {
    expect(copy({ "3": 0.5, "10": 1 }, context("sparse", "float32", null, "index-map"))).toBe('{"3":0.5,"10":1.0}');
    expect(copy({ indices: [3, 10], values: [0.5, 1] }, context("sparse", "float32", null, "indices-values"))).toBe(
      '{"indices":[3,10],"values":[0.5,1.0]}',
    );
    expect(copy({ indices: [3], values: [2] }, context("sparse", "uint8", null, "indices-values"))).toBe(
      '{"indices":[3],"values":[2]}',
    );
  });
});

describe("isVectorCell", () => {
  test("accepts a value of the shape its column declares", () => {
    expect(isVectorCell([0.1, null], column("dense", "float16", 2))).toBe(true);
    expect(isVectorCell([[1], [2]], column("multi", "float32", 1))).toBe(true);
    expect(isVectorCell({ "3": 0.5 }, column("sparse", "float32", null, "index-map"))).toBe(true);
    expect(isVectorCell({ indices: [3], values: [0.5] }, column("sparse", "float32", null, "indices-values"))).toBe(
      true,
    );
  });

  test("refuses a value its column does not describe", () => {
    const dense = column("dense", "float32", 2);
    for (const value of ["[1,2]", "***", { a: 1 }, [1, "2"], [Number.POSITIVE_INFINITY], [Number.NaN], 7, null]) {
      expect(isVectorCell(value, dense), JSON.stringify(value) ?? String(value)).toBe(false);
    }
    expect(isVectorCell([1, 2], column("multi", "float32", 2))).toBe(false);
    expect(isVectorCell([[1], [Number.POSITIVE_INFINITY]], column("multi", "float32", 1))).toBe(false);
    expect(isVectorCell({ indices: [1], values: [0.5] }, column("sparse", "float32"))).toBe(false);
    expect(isVectorCell(null, column("sparse", "float32", null, "index-map"))).toBe(false);
    expect(isVectorCell(7, column("sparse", "float32", null, "index-map"))).toBe(false);
    expect(isVectorCell({ indices: [1, 2], values: [0.5] }, column("sparse", "float32", null, "indices-values"))).toBe(
      false,
    );
  });

  test("refuses every value under a kind it does not know, so a newer host's declaration draws the cell as what it is", () => {
    const unknown = { kind: "Dense", dtype: "float32", dimension: 3 } as unknown as VectorColumn;
    for (const value of [[1, 2, 3], "abc", 5, "****"]) {
      expect(isVectorCell(value, unknown), JSON.stringify(value)).toBe(false);
      expect(classifyValue(value, { vector: unknown }), JSON.stringify(value)).not.toBe("vector");
    }
  });

  test("refuses every value under a declaration that is not an object", () => {
    const missing = null as unknown as VectorColumn;
    expect(isVectorCell([1, 2, 3], missing)).toBe(false);
    expect(classifyValue("x", { vector: missing })).toBe("scalar");
  });

  test("refuses a sparse cell whose encoding it does not know", () => {
    const csr = { kind: "sparse", dtype: "float32", dimension: null, sparseEncoding: "csr" } as unknown as VectorColumn;
    expect(isVectorCell({ indices: [1], values: [0.5] }, csr)).toBe(false);
    expect(isVectorCell({ "1": 0.5 }, csr)).toBe(false);
  });

  test("the renderer refuses a value its column does not describe, rather than drawing a vector", () => {
    expect(() => vectorRenderer.renderCompact("***", context("dense", "float32"))).toThrow(REFUSAL);
    expect(() => vectorRenderer.renderDetail([1], undefined)).toThrow(REFUSAL);
    expect(() => copy([1], undefined)).toThrow(REFUSAL);
  });
});

describe("a provider package's served result", () => {
  test("each declared column's cell draws as a vector and an undeclared array cell stays JSON", () => {
    // The real editor page body of the planted package's result, through the JSON text the query route answers.
    const body = packageBody(VECTOR_RESULT_COLUMNS, [vectorResultRow()]);
    const vectorColumns = body.vectorColumns as Readonly<Record<string, VectorColumn>> | undefined;
    const [row] = body.rows as Record<string, unknown>[];
    const drawn = (field: string) => {
      const ctx = renderContextFor(vectorColumns, field);
      return [classifyValue(row?.[field], ctx), formatCellValue(row?.[field], ctx).display];
    };
    expect(drawn("embedding")).toEqual(["vector", "[0.5, -0.25, 0.0, 1.0] 4 dims"]);
    expect(drawn("terms")).toEqual(["vector", "{3: 0.5, 17: 1.0} 2 entries"]);
    expect(drawn("weights")).toEqual(["vector", "{3: 0.5, 17: 1.0} 2 entries"]);
    expect(drawn("patches")).toEqual(["vector", "[[1.0, 2.0], …] 2 rows of 2 dims"]);
    expect(drawn("tags")).toEqual(["json", "[1,2,3]"]);
    // Copy Cell writes each sparse cell in its own encoding.
    expect(formatCellCopy(row?.terms, renderContextFor(vectorColumns, "terms"))).toBe('{"3":0.5,"17":1.0}');
    expect(formatCellCopy(row?.weights, renderContextFor(vectorColumns, "weights"))).toBe(
      '{"indices":[3,17],"values":[0.5,1.0]}',
    );
  });
});
