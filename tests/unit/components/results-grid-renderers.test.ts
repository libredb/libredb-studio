import { describe, test, expect } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { MAX_VALUE_DEPTH } from "@libredb/provider-sdk/values";
import { classifyValue } from "@/components/results-grid/renderers/classify";
import { getRenderer } from "@/components/results-grid/renderers/registry";
import { jsonRenderer } from "@/components/results-grid/renderers/json";
import { nullRenderer } from "@/components/results-grid/renderers/null";
import { scalarRenderer } from "@/components/results-grid/renderers/scalar";
import { binaryRenderer } from "@/components/results-grid/renderers/binary";
import { vectorRenderer } from "@/components/results-grid/renderers/vector";
import type { RenderContext, ValueKind } from "@/components/results-grid/renderers/types";
import { formatCellCopy } from "@/components/results-grid/utils";
import { keepJsonTexts } from "@/lib/results/json-texts";
import { shippedEngineIds } from "../../helpers/shipped-engines";

// =============================================================================
// classifyValue — value-shape classification (#96)
// =============================================================================

describe("classifyValue", () => {
  test("null and undefined are kind null", () => {
    expect(classifyValue(null)).toBe("null");
    expect(classifyValue(undefined)).toBe("null");
  });

  test("strings, numbers and booleans are kind scalar", () => {
    expect(classifyValue("hello")).toBe("scalar");
    expect(classifyValue("")).toBe("scalar");
    expect(classifyValue(42)).toBe("scalar");
    expect(classifyValue(0)).toBe("scalar");
    expect(classifyValue(true)).toBe("scalar");
    expect(classifyValue(false)).toBe("scalar");
  });

  test("objects and arrays are kind json", () => {
    expect(classifyValue({ a: 1 })).toBe("json");
    expect(classifyValue({})).toBe("json");
    expect(classifyValue([1, 2, 3])).toBe("json");
    expect(classifyValue([])).toBe("json");
  });

  test("a string parsing to a JSON object or array is kind json", () => {
    expect(classifyValue('{"a": 1}')).toBe("json");
    expect(classifyValue("[1, 2]")).toBe("json");
    expect(classifyValue('{\n  "id": "1",\n  "name": "Ada"\n}')).toBe("json");
    expect(classifyValue('  {"padded": true}  ')).toBe("json");
  });

  test("a string parsing to a JSON primitive stays scalar", () => {
    // Only containers get the json treatment — bare JSON primitives render as
    // the plain strings they are ("true" keeps its status coloring, etc.).
    expect(classifyValue("true")).toBe("scalar");
    expect(classifyValue("123")).toBe("scalar");
    expect(classifyValue('"quoted"')).toBe("scalar");
    expect(classifyValue("null")).toBe("scalar");
  });

  test("a byte-shaped value is kind binary, in both the wire and the live form", () => {
    // The HTTP path hands the JSON shape a Node Buffer stringifies to; the
    // embeddable shell hands the live object.
    expect(classifyValue({ type: "Buffer", data: [1, 2, 171] })).toBe("binary");
    expect(classifyValue({ type: "Buffer", data: [] })).toBe("binary");
    expect(classifyValue(new Uint8Array([1, 2]))).toBe("binary");
    expect(classifyValue(Buffer.from([1, 2]))).toBe("binary");
  });

  test("an object that only looks like a serialized Buffer stays json", () => {
    expect(classifyValue({ type: "Buffer" })).toBe("json");
    expect(classifyValue({ type: "Buffer", data: [1, "two"] })).toBe("json");
    expect(classifyValue({ type: "Buffer", data: [999] })).toBe("json");
  });

  test("a non-JSON string stays scalar", () => {
    expect(classifyValue("{not json")).toBe("scalar");
    expect(classifyValue("[1, 2")).toBe("scalar");
    expect(classifyValue("plain text with { braces }")).toBe("scalar");
  });

  test("a vector-shaped value without its column's declaration stays json, as it always was", () => {
    expect(classifyValue([0.1, 0.2])).toBe("json");
    expect(
      classifyValue([
        [1, 2],
        [3, 4],
      ]),
    ).toBe("json");
    expect(classifyValue({ indices: [1], values: [0.5] })).toBe("json");
    expect(classifyValue({ "3": 0.5 })).toBe("json");
  });

  test("a declared vector column classifies a value of its shape as vector", () => {
    const dense: RenderContext = { vector: { kind: "dense", dtype: "float32", dimension: 2 } };
    const multi: RenderContext = { vector: { kind: "multi", dtype: "float32", dimension: 2 } };
    const sparse: RenderContext = {
      vector: { kind: "sparse", dtype: "float32", dimension: null, sparseEncoding: "indices-values" },
    };
    expect(classifyValue([0.1, 0.2], dense)).toBe("vector");
    expect(classifyValue([[1, 2]], multi)).toBe("vector");
    expect(classifyValue({ indices: [1], values: [0.5] }, sparse)).toBe("vector");
  });

  test("a declared column whose value is not of its shape keeps that shape's own kind", () => {
    // A masked cell and a pending edit hold text, and a host may hand JSON as a string: each renders as itself.
    const dense: RenderContext = { vector: { kind: "dense", dtype: "float32", dimension: 2 } };
    expect(classifyValue("***", dense)).toBe("scalar");
    expect(classifyValue("[0.1,0.2]", dense)).toBe("json");
    expect(classifyValue({ a: 1 }, dense)).toBe("json");
    expect(classifyValue([Number.POSITIVE_INFINITY], dense)).toBe("json");
    expect(classifyValue({ type: "Buffer", data: [1, 2] }, dense)).toBe("binary");
    expect(classifyValue(null, dense)).toBe("null");
    expect(classifyValue(undefined, dense)).toBe("null");
  });
});

// =============================================================================
// getRenderer — registry selection with scalar fallback
// =============================================================================

describe("getRenderer", () => {
  test("returns the renderer registered for each kind", () => {
    expect(getRenderer("null")).toBe(nullRenderer);
    expect(getRenderer("scalar")).toBe(scalarRenderer);
    expect(getRenderer("json")).toBe(jsonRenderer);
    expect(getRenderer("binary")).toBe(binaryRenderer);
    expect(getRenderer("vector")).toBe(vectorRenderer);
  });

  test("falls back to the scalar renderer for an unregistered kind", () => {
    expect(getRenderer("matrix" as ValueKind)).toBe(scalarRenderer);
  });

  test("every renderer declares the kind it is registered under", () => {
    for (const kind of ["null", "scalar", "json", "binary", "vector"] as const) {
      expect(getRenderer(kind).kind).toBe(kind);
    }
  });
});

// =============================================================================
// renderCompact — per-renderer grid-cell output
// =============================================================================

describe("renderCompact", () => {
  test("nullRenderer renders the NULL marker for any input", () => {
    expect(nullRenderer.renderCompact(null)).toEqual({ display: "NULL", className: "text-fg-subtle italic" });
    expect(nullRenderer.renderCompact(undefined)).toEqual({ display: "NULL", className: "text-fg-subtle italic" });
  });

  test("jsonRenderer compact-stringifies objects and arrays on a single line", () => {
    expect(jsonRenderer.renderCompact({ a: 1 })).toEqual({
      display: '{"a":1}',
      className: "text-hue-blue/80 italic font-light",
    });
    expect(jsonRenderer.renderCompact([1, 2])).toEqual({
      display: "[1,2]",
      className: "text-hue-blue/80 italic font-light",
    });
  });

  test("jsonRenderer writes a document that arrived with the engine's text with the engine's numbers", () => {
    const text = '{"n": 9007199254740993, "p": [0.10000000000000001]}';
    const document = { n: "9007199254740993", p: [0.1] };
    const jsonTexts = [{ row: 0, column: 0, text }];
    keepJsonTexts({ rows: [{ document }], fields: ["document"], rowCount: 1, executionTime: 1, jsonTexts });
    const { display, className } = jsonRenderer.renderCompact(document);
    expect(display).toBe('{"n":9007199254740993,"p":[0.10000000000000001]}');
    expect(className).toBe(jsonRenderer.renderCompact({}).className);
    expect(formatCellCopy(document)).toBe(display);
    expect(jsonRenderer.renderDetail(document)).toEqual({
      ...jsonRenderer.renderDetail({}),
      text: '{\n  "n": 9007199254740993,\n  "p": [\n    0.10000000000000001\n  ]\n}',
    });
  });

  test("jsonRenderer keeps a JSON string's raw display in the grid", () => {
    const pretty = '{\n  "id": 1\n}';
    expect(jsonRenderer.renderCompact(pretty)).toEqual({ display: pretty, className: "text-fg-secondary" });
  });

  test("binaryRenderer renders hex in the cell and truncates a long value with its size", () => {
    expect(binaryRenderer.renderCompact({ type: "Buffer", data: [1, 2, 171, 255] })).toEqual({
      display: "\\x0102abff",
      className: "text-hue-cyan/80 font-mono",
    });
    const long = new Uint8Array(1024 * 1024).fill(0xab);
    expect(binaryRenderer.renderCompact(long).display).toBe(`\\x${"ab".repeat(32)}... (1.0 MB)`);
  });

  test("scalarRenderer keeps the status-string coloring", () => {
    expect(scalarRenderer.renderCompact("active")).toEqual({ display: "active", className: "text-hue-emerald/90" });
    expect(scalarRenderer.renderCompact("disabled")).toEqual({ display: "disabled", className: "text-hue-rose/90" });
    expect(scalarRenderer.renderCompact("plain")).toEqual({ display: "plain", className: "text-fg-secondary" });
  });
});

// =============================================================================
// renderDetail — per-renderer detail-sheet output (#96 phase 1)
// =============================================================================

describe("renderDetail", () => {
  test("nullRenderer pins the detail sheet's historical null/undefined split", () => {
    // The sheet has always shown lowercase "null" for null (typeof null ===
    // "object" took the JSON.stringify branch) and "NULL" for undefined.
    expect(nullRenderer.renderDetail(null)).toEqual({
      text: "null",
      className: "text-fg-subtle italic",
      preserveWhitespace: false,
    });
    expect(nullRenderer.renderDetail(undefined)).toEqual({
      text: "NULL",
      className: "text-fg-subtle italic",
      preserveWhitespace: false,
    });
  });

  test("scalarRenderer detail output matches its compact output inline", () => {
    for (const value of [42, true, false, "active", "disabled", "plain text"]) {
      const compact = scalarRenderer.renderCompact(value);
      expect(scalarRenderer.renderDetail(value)).toEqual({
        text: compact.display,
        className: compact.className,
        preserveWhitespace: false,
      });
    }
  });

  test("jsonRenderer pretty-prints objects and arrays with preserved whitespace", () => {
    const obj = { a: 1, b: [1, 2] };
    expect(jsonRenderer.renderDetail(obj)).toEqual({
      text: JSON.stringify(obj, null, 2),
      className: "text-fg-secondary",
      preserveWhitespace: true,
    });
    expect(jsonRenderer.renderDetail([1, 2]).text).toBe("[\n  1,\n  2\n]");
  });

  test("jsonRenderer parses a JSON container string before pretty-printing", () => {
    expect(jsonRenderer.renderDetail('{"id":1}').text).toBe('{\n  "id": 1\n}');
    // An already-pretty JSON string round-trips to canonical two-space form.
    expect(jsonRenderer.renderDetail('{\n    "id": 1\n}').text).toBe('{\n  "id": 1\n}');
  });

  test("jsonRenderer parses the trimmed text classifyValue parsed, so a leading U+00A0 never throws", () => {
    // String.prototype.trim drops U+00A0 but JSON.parse rejects it as a token.
    const nbsp = ' {"a":1}';
    expect(classifyValue(nbsp)).toBe("json");
    expect(jsonRenderer.renderDetail(nbsp).text).toBe('{\n  "a": 1\n}');
    // A lossy value with the same padding keeps its stored text as-is.
    const nbspLossy = ' {"n":9007199254740993}';
    expect(jsonRenderer.renderDetail(nbspLossy).text).toBe(nbspLossy);
  });

  test("jsonRenderer keeps the raw string when the number round-trip would lose fidelity", () => {
    // 9007199254740993 > 2^53: JSON.parse would round it to ...992, so the
    // detail sheet must show the stored text, not the canonicalized lie.
    const bigInt = '{"n":9007199254740993}';
    expect(jsonRenderer.renderDetail(bigInt)).toEqual({
      text: bigInt,
      className: "text-fg-secondary",
      preserveWhitespace: true,
    });
    // Same for representations stringify would normalize (1.50 -> 1.5).
    const trailingZero = '{"price":1.50}';
    expect(jsonRenderer.renderDetail(trailingZero).text).toBe(trailingZero);
    // A pretty-printed original with a lossy number keeps its own newlines.
    const prettyLossy = '{\n  "n": 9007199254740993\n}';
    const detail = jsonRenderer.renderDetail(prettyLossy);
    expect(detail.text).toBe(prettyLossy);
    expect(detail.preserveWhitespace).toBe(true);
  });

  test("binaryRenderer writes the whole value in the detail sheet, never a preview", () => {
    const long = new Uint8Array(1024).fill(0xab);
    expect(binaryRenderer.renderDetail(long)).toEqual({
      text: `\\x${"ab".repeat(1024)}`,
      className: "text-hue-cyan/80 font-mono",
      preserveWhitespace: false,
    });
    expect(binaryRenderer.renderDetail({ type: "Buffer", data: [] }).text).toBe("\\x");
  });

  test("binaryRenderer copies the whole value, the form the detail sheet and the export write", () => {
    const long = new Uint8Array(1024 * 1024).fill(0xab);
    expect(binaryRenderer.renderCopy?.(long)).toBe(`\\x${"ab".repeat(1024 * 1024)}`);
    expect(binaryRenderer.renderCopy?.({ type: "Buffer", data: [] })).toBe("\\x");
  });

  test("whitespace inside JSON string values never triggers the raw fallback", () => {
    // Spaces/newlines inside string literals are significant and survive the
    // canonical round-trip, so this input still gets the pretty treatment.
    expect(jsonRenderer.renderDetail('{"note":"a  b"}').text).toBe('{\n  "note": "a  b"\n}');
    expect(jsonRenderer.renderDetail('{"quote":"she said \\"hi\\""}').text).toBe(
      '{\n  "quote": "she said \\"hi\\""\n}',
    );
  });

  test("jsonRenderer keeps the stored text for deeply nested JSON strings", () => {
    for (const depth of [1000, 3000, 5000]) {
      const deepArray = "[".repeat(depth) + "]".repeat(depth);
      const detail = jsonRenderer.renderDetail(deepArray);
      expect(detail.text.length <= deepArray.length).toBe(true);
      expect(detail.text === deepArray).toBe(true);
      expect(detail.preserveWhitespace).toBe(true);
    }

    let deepObj = "1";
    for (let i = 0; i < 1000; i++) deepObj = `{"a":${deepObj}}`;
    const withLeadingSpace = `  \n${deepObj}`;
    const objDetail = jsonRenderer.renderDetail(withLeadingSpace);
    expect(objDetail.text === withLeadingSpace).toBe(true);
  });

  test("jsonRenderer keeps the stored text when formatted output would exceed the size limit", () => {
    const wideAndDeep = "[".repeat(200) + "0" + ",0".repeat(9999) + "]".repeat(200);
    const detail = jsonRenderer.renderDetail(wideAndDeep);
    expect(detail.text.length <= 1_000_000).toBe(true);
    expect(detail.text === wideAndDeep).toBe(true);
  });

  test("jsonRenderer renders an object value compact when its indented print would exceed the size limit", () => {
    let val: unknown = [0];
    const leaf = val as number[];
    for (let i = 1; i < 10_000; i++) leaf.push(0);
    for (let i = 0; i < 200; i++) val = [val];

    const detail = jsonRenderer.renderDetail(val);
    expect(detail.text.length <= 1_000_000).toBe(true);
    expect(detail.text === JSON.stringify(val)).toBe(true);
  });

  test("brackets inside JSON string literals do not count toward nesting depth", () => {
    const bracketsInString = JSON.stringify({ text: "[".repeat(500) + "]".repeat(500) });
    const detail = jsonRenderer.renderDetail(bracketsInString);
    expect(detail.text).toBe(`{\n  "text": "${"[".repeat(500)}${"]".repeat(500)}"\n}`);
  });

  test("the depth limit is the depth a value from a provider can have", () => {
    const nested = (depth: number) => `${"[".repeat(depth)}1${"]".repeat(depth)}`;
    const atLimit = nested(MAX_VALUE_DEPTH);
    expect(jsonRenderer.renderDetail(atLimit).text === JSON.stringify(JSON.parse(atLimit), null, 2)).toBe(true);
    const pastLimit = nested(MAX_VALUE_DEPTH + 1);
    expect(jsonRenderer.renderDetail(pastLimit).text === pastLimit).toBe(true);
    // The same for an object value, which an embedding host may nest past what a provider can.
    expect(jsonRenderer.renderDetail(JSON.parse(atLimit)).text.length).toBeGreaterThan(atLimit.length);
    expect(jsonRenderer.renderDetail(JSON.parse(pastLimit)).text === pastLimit).toBe(true);
  });

  test("the size limit is the length of the indented print, to the character", () => {
    // Every token the count reads: empty and nested containers, keys, escapes, and brackets and commas inside a string.
    const document = (padding: number) => ({
      empty: [{}, [], [[]]],
      nested: { list: [1, -2.5, true, null, { deep: ["a", { b: [] }] }] },
      text: 'a "quoted" \\ [1, {2: 3}] \n',
      padding: "x".repeat(padding),
    });
    const printed = (padding: number) => JSON.stringify(document(padding), null, 2);
    const fits = 1_000_000 - printed(0).length;

    for (const spacing of [undefined, 1]) {
      const stored = (padding: number) => JSON.stringify(document(padding), null, spacing);
      expect(jsonRenderer.renderDetail(stored(fits)).text === printed(fits)).toBe(true);
      expect(jsonRenderer.renderDetail(stored(fits + 1)).text === stored(fits + 1)).toBe(true);
    }
    expect(jsonRenderer.renderDetail(document(fits)).text === printed(fits)).toBe(true);
    expect(jsonRenderer.renderDetail(document(fits + 1)).text === JSON.stringify(document(fits + 1))).toBe(true);
  });
});

// =============================================================================
// Rendering layer stays provider-agnostic (#96 acceptance: greppable)
// =============================================================================

describe("rendering layer is provider-agnostic", () => {
  // Anchored to this file rather than to process.cwd(), so the scan is correct whoever launches it.
  const root = resolve(import.meta.dir, "../../..");
  const renderersDir = join(root, "src/components/results-grid/renderers");

  test("no connection-type identifier in the renderer modules or the formatter", () => {
    const sources = readdirSync(renderersDir).map((f) => join(renderersDir, f));
    sources.push(join(root, "src/components/results-grid/utils.ts"));

    // Every shipped engine's id, legacy or package, read from tests/helpers/shipped-engines.ts rather than listed
    // here, so an engine added later is forbidden the day it lands and one moved into its package stays forbidden.
    const providerTypeIds = new RegExp(`\\b(${shippedEngineIds().join("|")})\\b`, "i");
    for (const file of sources) {
      expect(readFileSync(file, "utf8")).not.toMatch(providerTypeIds);
    }
  });

  test("the vector renderer names no engine, vendor path, or native type or metric spelling", () => {
    const text = readFileSync(join(renderersDir, "vector.ts"), "utf8");
    const spellings = [
      ...shippedEngineIds().map((id) => new RegExp(`\\b${id}\\b`, "i")),
      /\bzilliz\b/i,
      /\/v2\/vectordb\//,
      /collections\/\{/,
      /\bFloatVector\b/,
      /\bSparseFloatVector\b/,
      /\bFloat16Vector\b/,
      /\bBFloat16Vector\b/,
      /\bInt8Vector\b/,
      /\bBinaryVector\b/,
      /\bCOSINE\b/,
      /\bEuclid\b/,
      /\bHNSW\b/,
      /\bAUTOINDEX\b/,
    ];
    for (const spelling of spellings) {
      expect(text).not.toMatch(spelling);
    }
  });
});
