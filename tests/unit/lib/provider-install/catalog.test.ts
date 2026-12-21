/**
 * The provider catalog reader (src/lib/provider-install/catalog.ts): `catalog.json` of `@libredb/provider-catalog`,
 * `libredb.provider-catalog/1`, read strictly from its bytes, every refusal named by `catalog-shape`, its JSON pointer
 * and its problem, never by the value.
 * The fixture tests/fixtures/provider-install/catalog.json holds redis 0.1.4 at its published integrity; its other two
 * rows are invented for their shape (a withdrawn row and a row stating a state directory).
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { LOCK_ENGINE_CAP } from "@/lib/provider-host/providers-lock-format";
import { type CatalogRefusal, type ProviderCatalog, readProviderCatalog } from "@/lib/provider-install/catalog";

const FIXTURE = path.join(import.meta.dir, "../../../fixtures/provider-install/catalog.json");
const REDIS = "@libredb/provider-redis";

// oxlint-disable-next-line typescript/no-explicit-any -- a fixture is changed one member at a time, at any depth
function fixture(): Record<string, any> {
  return JSON.parse(readFileSync(FIXTURE, "utf8"));
}

function bytes(value: unknown): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(value));
}

function refusalsOf(value: unknown): CatalogRefusal[] {
  const result = readProviderCatalog(bytes(value));
  if (!Array.isArray(result)) throw new Error("the reader admitted the catalog");
  return result;
}

function admitted(value: unknown): ProviderCatalog {
  const result = readProviderCatalog(bytes(value));
  if (Array.isArray(result)) throw new Error(`the reader refused the catalog: ${JSON.stringify(result)}`);
  return result;
}

/** A fixture whose redis 0.1.4 row has `change` applied. */
// oxlint-disable-next-line typescript/no-explicit-any -- a fixture is changed one member at a time, at any depth
function withRow(change: (row: Record<string, any>) => void): Record<string, any> {
  const value = fixture();
  change(value.packages[REDIS]["0.1.4"]);
  return value;
}

const ROW = `/packages/@libredb~1provider-redis/0.1.4`;

function shape(pointer: string, problem: string): CatalogRefusal {
  return { rule: "catalog-shape", pointer, problem } as CatalogRefusal;
}

describe("a catalog the reader admits", () => {
  test("the fixture is read into its sequence and its rows by name and version, in document order, frozen", () => {
    const catalog = readProviderCatalog(readFileSync(FIXTURE)) as ProviderCatalog;
    expect(catalog.sequence).toBe(14);
    expect(Object.keys(catalog.packages)).toEqual([REDIS, "@libredb/provider-sqlite"]);
    expect(Object.keys(catalog.packages[REDIS] ?? {})).toEqual(["0.1.4", "0.1.0"]);
    expect(catalog.packages[REDIS]?.["0.1.4"]).toEqual({
      integrity: "sha512-uAPbAwkaqywIXKRWAt0Sc19uD4XETAhfxUMpvkXb5S20HwW2xguVxXwyp/uFlO68ZxtzA54UFoCe8b7BfSFkpw==",
      contract: "0.1",
      engines: ["redis"],
      native: false,
      stateDirectory: false,
      unpackedSize: 477909,
      withdrawn: null,
      review: null,
    });
    expect(catalog.packages[REDIS]?.["0.1.0"]?.withdrawn).toEqual({
      reason: "published before the trusted publisher was bound",
      advisory: "none",
    });
    expect(catalog.packages["@libredb/provider-sqlite"]?.["0.1.3"]?.stateDirectory).toBe(true);
    const row = catalog.packages[REDIS]?.["0.1.0"];
    expect(Object.isFrozen(catalog)).toBe(true);
    expect(Object.isFrozen(row)).toBe(true);
    expect(Object.isFrozen(row?.engines)).toBe(true);
    expect(Object.isFrozen(row?.withdrawn)).toBe(true);
  });

  test("the records hold no prototype, so no inherited name reads as a package or a version", () => {
    const catalog = admitted(fixture());
    expect(Object.getPrototypeOf(catalog.packages)).toBeNull();
    expect(Object.getPrototypeOf(catalog.packages[REDIS])).toBeNull();
    expect(catalog.packages.constructor).toBeUndefined();
    expect(Object.isFrozen(catalog.packages)).toBe(true);
    expect(Object.isFrozen(catalog.packages[REDIS])).toBe(true);
  });

  test("a catalog of no packages is read", () => {
    const value = fixture();
    value.packages = {};
    expect(Object.keys(admitted(value).packages)).toEqual([]);
  });

  test(`a row of ${LOCK_ENGINE_CAP} engines is read`, () => {
    const engines = Array.from({ length: LOCK_ENGINE_CAP }, (_, index) => `e${index}`);
    expect(admitted(withRow((row) => (row.engines = engines))).packages[REDIS]?.["0.1.4"]?.engines).toEqual(engines);
  });
});

describe("the document as a whole", () => {
  test("bytes that are not UTF-8 JSON are refused as not-json", () => {
    expect(readProviderCatalog(new Uint8Array([0xff]))).toEqual([shape("", "not-json")]);
    expect(readProviderCatalog(new TextEncoder().encode("{"))).toEqual([shape("", "not-json")]);
  });

  test.each([[[]], [null], [3]])("a root of %p is refused as wrong-type", (root) => {
    expect(refusalsOf(root)).toEqual([shape("", "wrong-type")]);
  });

  test("an unknown key, a missing key and another schema are refused by pointer", () => {
    const value = fixture();
    value.signature = "x";
    delete value.sequence;
    value.schema = "libredb.provider-catalog/2";
    expect(refusalsOf(value)).toEqual([
      shape("/signature", "unknown-key"),
      shape("/sequence", "missing-key"),
      shape("/schema", "value-not-allowed"),
    ]);
  });

  test.each([
    ["14", "wrong-type"],
    [0, "out-of-range"],
    [-1, "out-of-range"],
    [1.5, "out-of-range"],
    [2 ** 53, "out-of-range"],
  ])("a sequence of %p is refused as %s", (sequence, problem) => {
    const value = fixture();
    value.sequence = sequence;
    expect(refusalsOf(value)).toEqual([shape("/sequence", problem)]);
  });

  test.each([[[]], ["x"], [null]])("packages of %p are refused as wrong-type", (packages) => {
    const value = fixture();
    value.packages = packages;
    expect(refusalsOf(value)).toEqual([shape("/packages", "wrong-type")]);
  });
});

describe("a package and its versions", () => {
  test("a name outside the provider scope is refused at its escaped pointer", () => {
    const value = fixture();
    value.packages["@libredb/provider-sdk"] = value.packages[REDIS];
    value.packages["a~b"] = value.packages[REDIS];
    expect(refusalsOf(value)).toEqual([
      shape("/packages/@libredb~1provider-sdk", "outside-scope"),
      shape("/packages/a~0b", "outside-scope"),
    ]);
  });

  test("versions that are not an object are refused as wrong-type", () => {
    const value = fixture();
    value.packages[REDIS] = [];
    expect(refusalsOf(value)).toEqual([shape("/packages/@libredb~1provider-redis", "wrong-type")]);
  });

  test("a package of no versions is refused as too-few", () => {
    const value = fixture();
    value.packages[REDIS] = {};
    expect(refusalsOf(value)).toEqual([shape("/packages/@libredb~1provider-redis", "too-few")]);
  });

  test("a version that is not exact is refused as pattern-mismatch", () => {
    const value = fixture();
    value.packages[REDIS]["^0.1.4"] = value.packages[REDIS]["0.1.4"];
    expect(refusalsOf(value)).toEqual([shape("/packages/@libredb~1provider-redis/^0.1.4", "pattern-mismatch")]);
  });

  test("a row that is not an object is refused as wrong-type", () => {
    const value = fixture();
    value.packages[REDIS]["0.1.4"] = "sha512-x";
    expect(refusalsOf(value)).toEqual([shape(ROW, "wrong-type")]);
  });
});

describe("a row", () => {
  test("an unknown key and a missing key are refused by pointer", () => {
    const value = withRow((row) => {
      row.scripts = {};
      delete row.review;
    });
    expect(refusalsOf(value)).toEqual([shape(`${ROW}/scripts`, "unknown-key"), shape(`${ROW}/review`, "missing-key")]);
  });

  test.each([
    ["integrity", 1, "wrong-type"],
    ["integrity", "sha1-abc", "pattern-mismatch"],
    ["contract", 0.1, "wrong-type"],
    ["contract", "0.1.0", "pattern-mismatch"],
    ["contract", "01.1", "pattern-mismatch"],
    ["engines", "redis", "wrong-type"],
    ["engines", [], "too-few"],
    ["native", "false", "wrong-type"],
    ["stateDirectory", null, "wrong-type"],
    ["unpackedSize", "393264", "wrong-type"],
    ["unpackedSize", 0, "out-of-range"],
    ["unpackedSize", 1.5, "out-of-range"],
    ["withdrawn", false, "wrong-type"],
    ["withdrawn", [], "wrong-type"],
    ["review", {}, "value-not-allowed"],
    ["review", false, "value-not-allowed"],
  ])("%s of %p is refused as %s", (key, member, problem) => {
    expect(refusalsOf(withRow((row) => (row[key] = member)))).toEqual([shape(`${ROW}/${key}`, problem)]);
  });

  test(`more than ${LOCK_ENGINE_CAP} engines are refused as too-many`, () => {
    const engines = Array.from({ length: LOCK_ENGINE_CAP + 1 }, (_, index) => `e${index}`);
    expect(refusalsOf(withRow((row) => (row.engines = engines)))).toEqual([shape(`${ROW}/engines`, "too-many")]);
  });

  test("an engine id out of its form, of another type or twice is refused at its index", () => {
    const value = withRow((row) => (row.engines = ["redis", "Redis", 7, "redis", "a".repeat(33)]));
    expect(refusalsOf(value)).toEqual([
      shape(`${ROW}/engines/1`, "pattern-mismatch"),
      shape(`${ROW}/engines/2`, "wrong-type"),
      shape(`${ROW}/engines/3`, "duplicate"),
      shape(`${ROW}/engines/4`, "pattern-mismatch"),
    ]);
  });

  test("a withdrawal's keys and members are refused by pointer", () => {
    const value = withRow((row) => (row.withdrawn = { reason: 1, date: "2026-12-14" }));
    expect(refusalsOf(value)).toEqual([
      shape(`${ROW}/withdrawn/date`, "unknown-key"),
      shape(`${ROW}/withdrawn/advisory`, "missing-key"),
      shape(`${ROW}/withdrawn/reason`, "wrong-type"),
    ]);
  });

  test("a withdrawal without a reason is refused as missing-key", () => {
    const value = withRow((row) => (row.withdrawn = { advisory: "GHSA-0000-0000-0000" }));
    expect(refusalsOf(value)).toEqual([shape(`${ROW}/withdrawn/reason`, "missing-key")]);
  });

  test.each([
    ["reason", ""],
    ["reason", "two\nlines"],
    ["reason", "an escape \u001b[2J"],
    ["reason", "a".repeat(1025)],
    ["advisory", "\u007f"],
    ["advisory", "a".repeat(257)],
  ])("a withdrawal %s of %p is refused as pattern-mismatch", (key, member) => {
    const value = withRow((row) => (row.withdrawn = { reason: "r", advisory: "a", [key]: member }));
    expect(refusalsOf(value)).toEqual([shape(`${ROW}/withdrawn/${key}`, "pattern-mismatch")]);
  });

  test("a withdrawal at its longest is read", () => {
    const withdrawn = { reason: "r".repeat(1024), advisory: "a".repeat(256) };
    const catalog = admitted(withRow((row) => (row.withdrawn = withdrawn)));
    expect(catalog.packages[REDIS]?.["0.1.4"]?.withdrawn).toEqual(withdrawn);
  });
});

describe("every refusal is collected", () => {
  test("refusals in two packages and the sequence are all answered, in document order", () => {
    const value = fixture();
    value.sequence = 0;
    value.packages[REDIS]["0.1.0"].native = "no";
    value.packages["@libredb/provider-sqlite"]["0.1.3"].unpackedSize = -4;
    expect(refusalsOf(value)).toEqual([
      shape("/sequence", "out-of-range"),
      shape("/packages/@libredb~1provider-redis/0.1.0/native", "wrong-type"),
      shape("/packages/@libredb~1provider-sqlite/0.1.3/unpackedSize", "out-of-range"),
    ]);
  });

  test("each refusal is frozen", () => {
    const [refusal] = refusalsOf(null);
    expect(Object.isFrozen(refusal)).toBe(true);
  });
});
