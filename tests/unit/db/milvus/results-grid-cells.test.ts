/**
 * Milvus's expected cells drawn and copied by the results grid's vector renderer (vector-family spec 3.10): Milvus's
 * cases moved out of the shared test tests/unit/components/results-grid-vector-renderer.test.ts, with their titles,
 * describe paths, inputs and assertions kept (the describe "the ${engine} expected cells" prints "the milvus expected
 * cells", as it did), and Milvus's lines of the two titles of "classification over both engines' expected cells"
 * moved under the describe "classification over Milvus's expected cells". The helpers they read (`column`, `display`,
 * `copy`, `columnOf`, `where`, the token and size readers) and Milvus's rows of the encoding and seed tables are
 * copied; the cells are tests/fixtures/vector/milvus/expected-cells.json, read through
 * tests/helpers/vector-fixtures.ts. The renderer's rules stay in the shared test on hand-written cells, isVectorCell
 * and a provider package's served result. Milvus's switch removes tests/unit/db/milvus/ whole and names these titles
 * in its case table.
 */
import { describe, expect, test } from "bun:test";
import { classifyValue } from "@/components/results-grid/renderers/classify";
import type { RenderContext } from "@/components/results-grid/renderers/types";
import { isVectorCell, vectorRenderer } from "@/components/results-grid/renderers/vector";
import type { SparseEncoding, VectorColumn, VectorDType, VectorKind } from "@/lib/db/vector/types";
import type { ExpectedCell } from "../../../live/vector-evidence-derive";
import { MILVUS_VECTOR_FIXTURES } from "../../../helpers/milvus-vector-fixtures";
import { expectedCells } from "../../../helpers/vector-fixtures";

const engine = "milvus";

function column(
  kind: VectorKind,
  dtype: VectorDType,
  dimension: number | null = null,
  sparseEncoding?: SparseEncoding,
): VectorColumn {
  return sparseEncoding === undefined ? { kind, dtype, dimension } : { kind, dtype, dimension, sparseEncoding };
}

const display = (value: unknown, ctx: RenderContext): string => vectorRenderer.renderCompact(value, ctx).display;

function copy(value: unknown, ctx: RenderContext | undefined): string {
  const write = vectorRenderer.renderCopy;
  if (write === undefined) throw new Error("the vector renderer has no copy form");
  return write(value, ctx);
}

/** Milvus's sparse cell encoding, as its provider will declare it (spec 3.10). */
const ENCODING: SparseEncoding = "index-map";

/** What Milvus's seed writes, at least (tests/fixtures/vector/README.md). */
const SEEDED: { readonly kinds: readonly VectorKind[]; readonly dtypes: readonly VectorDType[] } = {
  kinds: ["dense", "sparse"],
  dtypes: ["binary", "bfloat16", "float16", "float32", "int8"],
};

const FLOAT_DTYPES: ReadonlySet<VectorDType> = new Set<VectorDType>(["float32", "float64", "float16", "bfloat16"]);

function columnOf(cell: ExpectedCell): VectorColumn {
  return column(cell.kind, cell.dtype, null, cell.kind === "sparse" ? ENCODING : undefined);
}

const where = (cell: ExpectedCell): string => `${cell.collection} seq ${cell.seq} ${cell.field}`;

const NUMBER = /-?\d+(?:\.\d+)?(?:e[+-]?\d+)?/g;

/** The numbers a copy writes, outside its quoted keys. */
function numbersIn(text: string): readonly string[] {
  return text.replace(/"[^"]*"/g, "").match(NUMBER) ?? [];
}

function expectForm(numbers: readonly string[], form: "float" | "integer", at: string): void {
  for (const token of numbers) {
    const written = form === "float" ? /[.e]/.test(token) : /^-?\d+$/.test(token);
    expect(written, `${at}: ${token} is not written as ${form === "float" ? "a float" : "an integer"}`).toBe(true);
  }
}

function counted(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** The size a cell's display ends with, from the cell itself. */
function sizeOf(cell: ExpectedCell): string {
  const value = cell.cell;
  if (cell.kind === "sparse") {
    const pair = value as { readonly indices?: readonly unknown[] };
    return counted(
      pair.indices === undefined ? Object.keys(value as object).length : pair.indices.length,
      "entry",
      "entries",
    );
  }
  const items = value as readonly unknown[];
  if (cell.kind === "multi") {
    const rowSize = items.length === 0 ? 0 : (items[0] as readonly unknown[]).length;
    return `${counted(items.length, "row", "rows")} of ${counted(rowSize, "dim", "dims")}`;
  }
  return cell.dtype === "binary" ? counted(items.length * 8, "bit", "bits") : counted(items.length, "dim", "dims");
}

describe(`the ${engine} expected cells`, () => {
  const cells = expectedCells(MILVUS_VECTOR_FIXTURES).cells;
  const present = cells.filter((cell) => cell.cell !== null);

  test("hold every kind and element type the seed writes", () => {
    expect([...new Set(cells.map((cell) => cell.kind))]).toEqual(expect.arrayContaining([...SEEDED.kinds]));
    expect([...new Set(cells.map((cell) => cell.dtype))]).toEqual(expect.arrayContaining([...SEEDED.dtypes]));
  });

  test("every cell is a cell of its column, and its copy reads back as the same value", () => {
    expect(present.length).toBeGreaterThan(0);
    for (const cell of present) {
      const declared = columnOf(cell);
      expect(isVectorCell(cell.cell, declared), where(cell)).toBe(true);
      expect(JSON.parse(copy(cell.cell, { vector: declared })), where(cell)).toEqual(cell.cell);
    }
  });

  test("every copy writes float elements with a fraction, and integer elements and sparse indices without", () => {
    for (const cell of present) {
      const text = copy(cell.cell, { vector: columnOf(cell) });
      const valueForm = cell.kind === "multi" || FLOAT_DTYPES.has(cell.dtype) ? "float" : "integer";
      // Milvus writes a sparse cell as an index map, whose keys are quoted, so only its values are numbers here.
      expectForm(numbersIn(text), valueForm, where(cell));
    }
  });

  test("every grid cell ends with the size the cell holds, and the detail is its header over its copy", () => {
    for (const cell of present) {
      const ctx = { vector: columnOf(cell) };
      const size = sizeOf(cell);
      expect(
        display(cell.cell, ctx).endsWith(`] ${size}`) || display(cell.cell, ctx).endsWith(`} ${size}`),
        where(cell),
      ).toBe(true);
      expect(vectorRenderer.renderDetail(cell.cell, ctx).text, where(cell)).toBe(
        `${cell.kind} ${cell.dtype}, ${size}\n${copy(cell.cell, ctx)}`,
      );
    }
  });
});

describe("classification over Milvus's expected cells", () => {
  test("every cell of a declared column is a vector, and a cell the engine left empty is null", () => {
    for (const cell of expectedCells(MILVUS_VECTOR_FIXTURES).cells) {
      const expected = cell.cell === null ? "null" : "vector";
      expect(classifyValue(cell.cell, { vector: columnOf(cell) }), where(cell)).toBe(expected);
    }
  });

  test("without the declaration every one of those cells is the JSON it was", () => {
    for (const cell of expectedCells(MILVUS_VECTOR_FIXTURES).cells.filter((entry) => entry.cell !== null)) {
      expect(classifyValue(cell.cell), where(cell)).toBe("json");
    }
  });
});
