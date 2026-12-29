/**
 * The provider set reader (src/lib/provider-install/set.ts): a `libredb.provider-set/1` document is read strictly from
 * its bytes, and every value it refuses is named by its rule and its JSON pointer, never by the value.
 * The fixture tests/fixtures/provider-install/set.json pins two packages at their published integrities and a catalog
 * at an invented integrity of the right form.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { LOCK_ENTRY_CAP } from "@/lib/provider-host/providers-lock-format";
import { type ProviderSet, readProviderSet, type SetRefusal } from "@/lib/provider-install/set";

const FIXTURE = path.join(import.meta.dir, "../../../fixtures/provider-install/set.json");
const REDIS_INTEGRITY =
  "sha512-uAPbAwkaqywIXKRWAt0Sc19uD4XETAhfxUMpvkXb5S20HwW2xguVxXwyp/uFlO68ZxtzA54UFoCe8b7BfSFkpw==";

/** The fixture as a fresh value, to change one member of. */
// oxlint-disable-next-line typescript/no-explicit-any -- a fixture is changed one member at a time, at any depth
function fixture(): Record<string, any> {
  return JSON.parse(readFileSync(FIXTURE, "utf8"));
}

function bytes(value: unknown): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(value));
}

/** The refusals of `value`; fails when the reader admits it. */
function refusalsOf(value: unknown): SetRefusal[] {
  const result = readProviderSet(bytes(value));
  if (!Array.isArray(result)) throw new Error("the reader admitted the set");
  return result;
}

/** The set the reader admits from `value`; fails when it refuses it. */
function admitted(value: unknown): ProviderSet {
  const result = readProviderSet(bytes(value));
  if (Array.isArray(result)) throw new Error(`the reader refused the set: ${JSON.stringify(result)}`);
  return result;
}

function packageOf(name: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { name, version: "1.0.0", integrity: REDIS_INTEGRITY, ...extra };
}

describe("a set the reader admits", () => {
  test("the fixture is read into its catalog pin and its packages, in order, frozen", () => {
    const set = readProviderSet(readFileSync(FIXTURE));
    expect(set).toEqual({
      catalog: {
        version: "1.3.0",
        integrity: "sha512-olMvqRN9BDfp5p2s+5IeHbWShmRJRPcm/78y6UGQBQuSSHQysQ21bTMEaXgjlXimD792Cy5jN0uSujXxZfnEEg==",
      },
      packages: [
        {
          name: "@libredb/provider-opcua",
          version: "0.1.4",
          integrity: "sha512-FXRPIg8ma0k5LpgbW7hv2SvGPIYmFaxwCSU62d+EuaRb93IEoMJdV32GY6yddr4eqycK9RhRl9mbq5LpKf6ucQ==",
          downgrade: false,
        },
        { name: "@libredb/provider-redis", version: "0.1.4", integrity: REDIS_INTEGRITY, downgrade: true },
      ],
    });
    const read = set as ProviderSet;
    expect(Object.isFrozen(read)).toBe(true);
    expect(Object.isFrozen(read.catalog)).toBe(true);
    expect(Object.isFrozen(read.packages)).toBe(true);
    expect(Object.isFrozen(read.packages[0])).toBe(true);
  });

  test("an absent downgrade reads false and a stated false reads false", () => {
    const value = fixture();
    value.packages = [packageOf("@libredb/provider-a"), packageOf("@libredb/provider-b", { downgrade: false })];
    expect(admitted(value).packages.map((item) => item.downgrade)).toEqual([false, false]);
  });

  test("a set of no packages is read", () => {
    const value = fixture();
    value.packages = [];
    expect(admitted(value).packages).toEqual([]);
  });

  test("an exact pre-release version is read", () => {
    const value = fixture();
    value.packages = [packageOf("@libredb/provider-a", { version: "1.0.0-rc.1" })];
    expect(admitted(value).packages[0]?.version).toBe("1.0.0-rc.1");
  });

  test("the cap is LOCK_ENTRY_CAP packages: that many are read", () => {
    const value = fixture();
    value.packages = Array.from({ length: LOCK_ENTRY_CAP }, (_, index) =>
      packageOf(`@libredb/provider-p${String(index).padStart(3, "0")}`),
    );
    expect(admitted(value).packages).toHaveLength(LOCK_ENTRY_CAP);
  });
});

describe("the document as a whole", () => {
  test("bytes that are not UTF-8 are refused as not-json at the root", () => {
    expect(readProviderSet(new Uint8Array([0x7b, 0xff, 0x7d]))).toEqual([
      { rule: "set-shape", pointer: "", problem: "not-json" },
    ]);
  });

  test("text that is not JSON is refused as not-json at the root", () => {
    expect(readProviderSet(new TextEncoder().encode("{ schema"))).toEqual([
      { rule: "set-shape", pointer: "", problem: "not-json" },
    ]);
  });

  test("a byte order mark is refused as not-json at the root", () => {
    const withMark = new Uint8Array([0xef, 0xbb, 0xbf, ...readFileSync(FIXTURE)]);
    expect(readProviderSet(withMark)).toEqual([{ rule: "set-shape", pointer: "", problem: "not-json" }]);
  });

  test.each([[[]], [null], ["set"], [1]])("a root of %p is refused as wrong-type", (root) => {
    expect(refusalsOf(root)).toEqual([{ rule: "set-shape", pointer: "", problem: "wrong-type" }]);
  });

  test("an unknown key, a missing key and another schema are each refused by pointer", () => {
    const value = fixture();
    value.extra = 1;
    value["a/b~c"] = 2;
    delete value.catalog;
    value.schema = "libredb.provider-set/2";
    expect(refusalsOf(value)).toEqual([
      { rule: "set-shape", pointer: "/extra", problem: "unknown-key" },
      { rule: "set-shape", pointer: "/a~1b~0c", problem: "unknown-key" },
      { rule: "set-shape", pointer: "/catalog", problem: "missing-key" },
      { rule: "set-shape", pointer: "/schema", problem: "value-not-allowed" },
    ]);
  });

  test("packages that are not a list are refused as wrong-type", () => {
    const value = fixture();
    value.packages = {};
    expect(refusalsOf(value)).toEqual([{ rule: "set-shape", pointer: "/packages", problem: "wrong-type" }]);
  });

  test("more packages than LOCK_ENTRY_CAP are refused as too-many before any is read", () => {
    const value = fixture();
    value.packages = Array.from({ length: LOCK_ENTRY_CAP + 1 }, () => "not read");
    expect(refusalsOf(value)).toEqual([{ rule: "set-shape", pointer: "/packages", problem: "too-many" }]);
  });
});

describe("the catalog pin", () => {
  test("a catalog that is not an object is refused as wrong-type", () => {
    const value = fixture();
    value.catalog = ["1.3.0"];
    expect(refusalsOf(value)).toEqual([{ rule: "set-shape", pointer: "/catalog", problem: "wrong-type" }]);
  });

  test("its keys, its version and its integrity are each refused by pointer", () => {
    const value = fixture();
    value.catalog = { version: "^1.3.0", integrity: 7, name: "x" };
    expect(refusalsOf(value)).toEqual([
      { rule: "set-shape", pointer: "/catalog/name", problem: "unknown-key" },
      { rule: "set-shape", pointer: "/catalog/version", problem: "pattern-mismatch" },
      { rule: "set-shape", pointer: "/catalog/integrity", problem: "wrong-type" },
    ]);
  });
});

describe("a package", () => {
  test("a package that is not an object is refused as wrong-type", () => {
    const value = fixture();
    value.packages = ["@libredb/provider-redis"];
    expect(refusalsOf(value)).toEqual([{ rule: "set-shape", pointer: "/packages/0", problem: "wrong-type" }]);
  });

  test("an unknown key and a missing key are refused by pointer", () => {
    const value = fixture();
    value.packages = [{ name: "@libredb/provider-a", version: "1.0.0", grants: [] }];
    expect(refusalsOf(value)).toEqual([
      { rule: "set-shape", pointer: "/packages/0/grants", problem: "unknown-key" },
      { rule: "set-shape", pointer: "/packages/0/integrity", problem: "missing-key" },
    ]);
  });

  test.each([
    ["lodash"],
    ["@libredb/studio"],
    ["@libredb/provider-"],
    ["@libredb/provider-Redis"],
    ["@other/provider-redis"],
    ["@libredb/provider-sdk"],
    ["@libredb/provider-catalog"],
    [`@libredb/provider-${"a".repeat(200)}`],
  ])("the name %p is outside the provider scope", (name) => {
    const value = fixture();
    value.packages = [packageOf(name)];
    expect(refusalsOf(value)).toEqual([
      { rule: "install-scope", pointer: "/packages/0/name", problem: "outside-scope" },
    ]);
  });

  test("a name that is not a string is refused as wrong-type", () => {
    const value = fixture();
    value.packages = [packageOf("x", { name: 1 })];
    expect(refusalsOf(value)).toEqual([{ rule: "set-shape", pointer: "/packages/0/name", problem: "wrong-type" }]);
  });

  test.each([["1.0"], ["^1.0.0"], ["01.0.0"], ["latest"], ["1.0.0+build"], [`1.0.0-${"a".repeat(64)}`]])(
    "the version %p is not an exact version",
    (version) => {
      const value = fixture();
      value.packages = [packageOf("@libredb/provider-a", { version })];
      expect(refusalsOf(value)).toEqual([
        { rule: "set-shape", pointer: "/packages/0/version", problem: "pattern-mismatch" },
      ]);
    },
  );

  test.each([
    ["sha256-uAPbAwkaqywIXKRWAt0Sc19uD4XETAhfxUMpvkXb5S20HwW2xguVxXwyp/uFlO68ZxtzA54UFoCe8b7BfSFkpw=="],
    ["sha512-uAPbAwkaqywIXKRWAt0Sc19uD4XETAhfxUMpvkXb5S20HwW2xguVxXwyp/uFlO68ZxtzA54UFoCe8b7BfSFkp=="],
    ["sha512-uAPbAwkaqywIXKRWAt0Sc19uD4XETAhfxUMpvkXb5S20HwW2xguVxXwyp/uFlO68ZxtzA54UFoCe8b7BfSFkpw"],
    // 64 bytes whose last character carries bits past the 512th: base64 that no 64 bytes encode to.
    [`sha512-${"A".repeat(85)}B==`],
    [`${REDIS_INTEGRITY} `],
  ])("the integrity %p is not sha512 of 64 bytes", (integrity) => {
    const value = fixture();
    value.packages = [packageOf("@libredb/provider-a", { integrity })];
    expect(refusalsOf(value)).toEqual([
      { rule: "set-shape", pointer: "/packages/0/integrity", problem: "pattern-mismatch" },
    ]);
  });

  test.each([["yes"], [1], [null]])("a downgrade of %p is refused as wrong-type", (downgrade) => {
    const value = fixture();
    value.packages = [packageOf("@libredb/provider-a", { downgrade })];
    expect(refusalsOf(value)).toEqual([{ rule: "set-shape", pointer: "/packages/0/downgrade", problem: "wrong-type" }]);
  });
});

describe("the order of the packages", () => {
  test("a package after one whose name sorts after it is refused as set-order", () => {
    const value = fixture();
    value.packages = [
      packageOf("@libredb/provider-b"),
      packageOf("@libredb/provider-a"),
      packageOf("@libredb/provider-c"),
    ];
    expect(refusalsOf(value)).toEqual([{ rule: "set-order", pointer: "/packages/1/name", problem: "out-of-order" }]);
  });

  test("the order is code-unit order: a hyphen sorts before a dot and a dot before a digit", () => {
    const value = fixture();
    value.packages = [
      packageOf("@libredb/provider-a.b"),
      packageOf("@libredb/provider-a-b"),
      packageOf("@libredb/provider-a1"),
    ];
    expect(refusalsOf(value)).toEqual([{ rule: "set-order", pointer: "/packages/1/name", problem: "out-of-order" }]);
  });

  test("a name twice is refused as set-duplicate, at the second", () => {
    const value = fixture();
    value.packages = [
      packageOf("@libredb/provider-a"),
      packageOf("@libredb/provider-a", { version: "2.0.0" }),
      packageOf("@libredb/provider-b"),
    ];
    expect(refusalsOf(value)).toEqual([{ rule: "set-duplicate", pointer: "/packages/1/name", problem: "duplicate" }]);
  });

  test("a package refused for its own values takes no part in the order", () => {
    const value = fixture();
    value.packages = [packageOf("@libredb/provider-b"), packageOf("lodash"), packageOf("@libredb/provider-c")];
    expect(refusalsOf(value)).toEqual([
      { rule: "install-scope", pointer: "/packages/1/name", problem: "outside-scope" },
    ]);
  });
});

describe("every refusal is collected", () => {
  test("refusals in the catalog and in two packages are all answered, in document order", () => {
    const value = fixture();
    value.catalog.version = "1";
    value.packages = [packageOf("lodash"), packageOf("@libredb/provider-a", { version: "x" })];
    expect(refusalsOf(value)).toEqual([
      { rule: "set-shape", pointer: "/catalog/version", problem: "pattern-mismatch" },
      { rule: "install-scope", pointer: "/packages/0/name", problem: "outside-scope" },
      { rule: "set-shape", pointer: "/packages/1/version", problem: "pattern-mismatch" },
    ]);
  });

  test("each refusal is frozen", () => {
    const [refusal] = refusalsOf([]);
    expect(Object.isFrozen(refusal)).toBe(true);
  });
});
