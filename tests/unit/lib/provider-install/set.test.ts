/**
 * The provider set reader (src/lib/provider-install/set.ts): a `libredb.provider-set/1` document is read strictly from
 * its bytes, and every value it refuses is named by its rule and its JSON pointer, never by the value. What a version of
 * the store holds (`readSetVersion`) may also be a `libredb.provider-set/2`, which says which packages are in use.
 * The fixture tests/fixtures/provider-install/set.json pins two packages at their published integrities and a catalog
 * at an invented integrity of the right form.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { LOCK_ENTRY_CAP } from "@/lib/provider-host/providers-lock-format";
import {
  choiceDocument,
  type EngineEntry,
  installDocument,
  type ProviderSet,
  type ProviderSetPin,
  providerSetDigest,
  readProviderSet,
  readSetVersion,
  type SetRefusal,
  type SetVersionContent,
} from "@/lib/provider-install/set";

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

describe("a choice, libredb.provider-set/2", () => {
  const PIN: ProviderSetPin = { version: "1.1.0", integrity: `sha512-${"A".repeat(86)}==` };
  const REDIS = { name: "@libredb/provider-redis", version: "0.1.4", integrity: PIN.integrity };
  const LEDGER: EngineEntry = { package: "@acme/provider-ledger", inUse: true };
  const KAFKA: EngineEntry = { package: "@libredb/provider-kafka", inUse: false };

  /** A choice without packages, `changes` its changed members. */
  function choice(changes: Record<string, unknown> = {}): Record<string, unknown> {
    return { schema: "libredb.provider-set/2", catalog: null, packages: [], choice: [LEDGER, KAFKA], ...changes };
  }

  /** A choice that also pins a package. */
  function pinned(changes: Record<string, unknown> = {}): Record<string, unknown> {
    const entries = [KAFKA, { package: REDIS.name, inUse: true }];
    return choice({ catalog: PIN, packages: [REDIS], choice: entries, ...changes });
  }

  function contentOf(value: unknown): SetVersionContent {
    const result = readSetVersion(bytes(value));
    if (Array.isArray(result)) throw new Error(`the reader refused the version: ${JSON.stringify(result)}`);
    return result;
  }

  function refused(value: unknown): SetRefusal[] {
    const result = readSetVersion(bytes(value));
    if (!Array.isArray(result)) throw new Error("the reader admitted the version");
    return result;
  }

  test("the digests of a set and of two choices that differ by one tick", () => {
    const one = { schema: "libredb.provider-set/1", catalog: PIN, packages: [REDIS] };
    expect(providerSetDigest(one)).toBe("467601809849898adcadd7d0b47839ddeabd5e6312fce2b861bd2707b0c944f5");
    expect(providerSetDigest(choice())).toBe("db037f20aaa16c8cfd12f3138ba8ae259ef63988e28ad361cbdc8190eeab9753");
    expect(providerSetDigest(choice({ choice: [LEDGER, { ...KAFKA, inUse: true }] }))).toBe(
      "ff819722ee9f1e452aac6e90d60c2a8c1ca5e51896424a7c7579ba4e284ac879",
    );
  });

  test("a choice without packages and one with a package are read whole, frozen at every level", () => {
    expect(contentOf(choice())).toEqual({ catalog: null, packages: [], choice: [LEDGER, KAFKA] });
    const content = contentOf(pinned());
    expect(content).toEqual({
      catalog: PIN,
      packages: [{ ...REDIS, downgrade: false }],
      choice: [KAFKA, { package: REDIS.name, inUse: true }],
    });
    for (const part of [content, content.catalog, content.packages, content.packages[0], content.choice]) {
      expect(Object.isFrozen(part)).toBe(true);
    }
    expect(content.choice?.every((entry) => Object.isFrozen(entry))).toBe(true);
  });

  test("a set of the first form is read as it always was, and holds no choice", () => {
    const set = readProviderSet(readFileSync(FIXTURE)) as ProviderSet;
    const content = readSetVersion(readFileSync(FIXTURE)) as SetVersionContent;
    expect(content).toEqual({ catalog: set.catalog, packages: set.packages, choice: null });
    expect(Object.isFrozen(content)).toBe(true);
    for (const value of [[], { ...fixture(), extra: 1 }, { ...fixture(), catalog: null }, { schema: 7 }]) {
      expect(refused(value)).toEqual(refusalsOf(value));
    }
    expect(readSetVersion(new TextEncoder().encode("{"))).toEqual(
      readProviderSet(new TextEncoder().encode("{")) as SetRefusal[],
    );
  });

  test("512 entries are read, as many as two providers directories hold", () => {
    const entries = Array.from({ length: 512 }, (_, index) => ({
      package: `@acme/provider-p${String(index).padStart(3, "0")}`,
      inUse: index === 511,
    }));
    expect(contentOf(choice({ choice: entries })).choice).toHaveLength(512);
  });

  const entry = (name: unknown, inUse: unknown = true) => ({ package: name, inUse });
  const cases: [string, Record<string, unknown>, SetRefusal[]][] = [
    ["an unknown member", choice({ note: 1 }), [{ rule: "set-shape", pointer: "/note", problem: "unknown-key" }]],
    [
      "no catalog beside a package",
      pinned({ catalog: null }),
      [{ rule: "set-shape", pointer: "/catalog", problem: "value-not-allowed" }],
    ],
    [
      "a catalog beside no package",
      choice({ catalog: PIN }),
      [{ rule: "set-shape", pointer: "/catalog", problem: "value-not-allowed" }],
    ],
    [
      "a catalog of another type",
      choice({ catalog: "1.1.0" }),
      [{ rule: "set-shape", pointer: "/catalog", problem: "wrong-type" }],
    ],
    [
      "a package outside the provider scope",
      pinned({ packages: [{ ...REDIS, name: "lodash" }] }),
      [{ rule: "install-scope", pointer: "/packages/0/name", problem: "outside-scope" }],
    ],
    ["an empty choice", choice({ choice: [] }), [{ rule: "set-shape", pointer: "/choice", problem: "too-few" }]],
    [
      "513 entries",
      choice({ choice: Array.from({ length: 513 }, () => "not read") }),
      [{ rule: "set-shape", pointer: "/choice", problem: "too-many" }],
    ],
    [
      "a choice that is no list",
      choice({ choice: { "@acme/provider-ledger": true } }),
      [{ rule: "set-shape", pointer: "/choice", problem: "wrong-type" }],
    ],
    [
      "an entry that is no object",
      choice({ choice: [LEDGER, KAFKA.package] }),
      [{ rule: "set-shape", pointer: "/choice/1", problem: "wrong-type" }],
    ],
    [
      "an entry with another member and without its own",
      choice({ choice: [LEDGER, { package: KAFKA.package, used: true }] }),
      [
        { rule: "set-shape", pointer: "/choice/1/used", problem: "unknown-key" },
        { rule: "set-shape", pointer: "/choice/1/inUse", problem: "missing-key" },
      ],
    ],
    [
      "an entry whose tick is text",
      choice({ choice: [entry(LEDGER.package, "true")] }),
      [{ rule: "set-shape", pointer: "/choice/0/inUse", problem: "wrong-type" }],
    ],
    [
      "an entry whose name is no text",
      choice({ choice: [entry(7)] }),
      [{ rule: "set-shape", pointer: "/choice/0/package", problem: "wrong-type" }],
    ],
    [
      "a name that is no package's",
      choice({ choice: [entry("@Acme/provider-ledger")] }),
      [{ rule: "set-shape", pointer: "/choice/0/package", problem: "pattern-mismatch" }],
    ],
    [
      "a name longer than a package's may be",
      choice({ choice: [entry(`@acme/${"a".repeat(209)}`)] }),
      [{ rule: "set-shape", pointer: "/choice/0/package", problem: "pattern-mismatch" }],
    ],
    [
      "names out of order",
      choice({ choice: [KAFKA, LEDGER] }),
      [{ rule: "set-order", pointer: "/choice/1/package", problem: "out-of-order" }],
    ],
    [
      "a name twice",
      choice({ choice: [LEDGER, { ...LEDGER, inUse: false }] }),
      [{ rule: "set-duplicate", pointer: "/choice/1/package", problem: "duplicate" }],
    ],
    [
      "a package without an entry",
      pinned({ choice: [LEDGER, KAFKA] }),
      [{ rule: "set-choice-missing", pointer: "/packages/0/name", problem: "value-not-allowed" }],
    ],
    [
      "nothing in use",
      choice({ choice: [KAFKA] }),
      [{ rule: "set-choice-empty", pointer: "/choice", problem: "too-few" }],
    ],
    [
      "a later form",
      choice({ schema: "libredb.provider-set/3" }),
      [
        { rule: "set-shape", pointer: "/choice", problem: "unknown-key" },
        { rule: "set-shape", pointer: "/schema", problem: "value-not-allowed" },
        { rule: "set-shape", pointer: "/catalog", problem: "wrong-type" },
      ],
    ],
  ];

  test.each(cases)("%s is refused", (_name, value, refusals) => {
    expect(refused(value)).toEqual(refusals);
  });

  const keys = Object.keys(pinned()).filter((key) => key !== "schema");

  test("the keys beside the schema are three", () => {
    expect(keys.length).toBe(3);
  });

  test.each(keys)("a choice without %s is refused by that key", (key) => {
    const value = pinned();
    delete value[key];
    expect(refused(value)).toEqual([{ rule: "set-shape", pointer: `/${key}`, problem: "missing-key" }]);
  });

  test("the refusals of every part are collected, in document order", () => {
    const value = pinned({
      catalog: { ...PIN, version: "1" },
      packages: [REDIS, REDIS],
      choice: [entry("B"), entry(1)],
    });
    expect(refused(value).map(({ pointer }) => pointer)).toEqual([
      "/catalog/version",
      "/packages/1/name",
      "/choice/0/package",
      "/choice/1/package",
    ]);
  });

  test("the installer's reader refuses a choice, so neither the command nor the installer's child takes one", () => {
    expect(refusalsOf(pinned())).toEqual([
      { rule: "set-shape", pointer: "/choice", problem: "unknown-key" },
      { rule: "set-shape", pointer: "/schema", problem: "value-not-allowed" },
    ]);
  });

  test("the document for the installer is the set of the first form with the version's packages and nothing of its choice", () => {
    const lowered = { ...REDIS, downgrade: true };
    const content = contentOf(pinned({ packages: [lowered] }));
    const { document, digest } = installDocument({ ...content, catalog: PIN });
    const expected = { schema: "libredb.provider-set/1", catalog: PIN, packages: [lowered] };
    expect(document).toBe(`${JSON.stringify(expected, null, 2)}\n`);
    expect(digest).toBe(providerSetDigest(expected));
    expect(admitted(JSON.parse(document)).packages).toEqual(content.packages);
    const plain = installDocument({ ...contentOf(pinned()), catalog: PIN });
    expect(plain.digest).toBe("467601809849898adcadd7d0b47839ddeabd5e6312fce2b861bd2707b0c944f5");
  });

  test("the document of a choice has its entries sorted, its keys in one order, and reads back as it was given", () => {
    const { document, digest } = choiceDocument({ catalog: null, packages: [], choice: [KAFKA, LEDGER] });
    expect(document).toBe(`${JSON.stringify(choice(), null, 2)}\n`);
    expect(digest).toBe("db037f20aaa16c8cfd12f3138ba8ae259ef63988e28ad361cbdc8190eeab9753");
    const content = contentOf(pinned({ packages: [{ ...REDIS, downgrade: true }] }));
    const written = choiceDocument({ ...content, choice: content.choice ?? [] });
    expect(contentOf(JSON.parse(written.document))).toEqual(content);
  });
});
