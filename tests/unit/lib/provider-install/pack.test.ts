/**
 * The pack reader and writer (src/lib/provider-install/pack.ts): a `libredb.provider-pack/1` document holds the archive
 * of a provider catalog with its provenance document and the archives of provider packages. It is read strictly from its
 * bytes, every refusal named by its JSON pointer and never by the value. What an archive holds is not judged here.
 */
import { describe, expect, test } from "bun:test";
import { LOCK_ENTRY_CAP } from "@/lib/provider-host/providers-lock-format";
import {
  PACK_ARCHIVES_CAP,
  PACK_FILE_CAP,
  packArchiveBytes,
  type PackRefusal,
  packText,
  type ProviderPack,
  readPack,
} from "@/lib/provider-install/pack";
import { TARBALL_BYTE_CAP } from "@/lib/provider-install/tarball";

const MIB = 1024 * 1024;
const INTEGRITY = `sha512-${"A".repeat(85)}A==`;

/** The Base64 text of `length` zero bytes, `length` a multiple of 3. */
const zeros = (length: number) => "A".repeat((length / 3) * 4);

function packageOf(name: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { name: `@libredb/provider-${name}`, version: "1.0.0", integrity: INTEGRITY, archive: "AQI=", ...extra };
}

/** A pack as a fresh value, to change one member of. */
// oxlint-disable-next-line typescript/no-explicit-any -- a document is changed one member at a time, at any depth
function document(): Record<string, any> {
  return {
    schema: "libredb.provider-pack/1",
    catalog: { version: "1.2.0", integrity: INTEGRITY, archive: "AQID", proof: { attestations: [] } },
    packages: [packageOf("mysql"), packageOf("redis", { version: "2.0.0-rc.1" })],
  };
}

const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));

/** The pack the reader admits from `value`; fails when it refuses it. */
function admitted(value: unknown): ProviderPack {
  const result = readPack(bytes(value));
  if (Array.isArray(result)) throw new Error(`the reader refused the pack: ${JSON.stringify(result)}`);
  return result as ProviderPack;
}

/** Each refusal of `value` as `<pointer> <problem>`; fails when the reader admits it. */
function refusalsOf(value: unknown): string[] {
  const result = readPack(bytes(value));
  if (!Array.isArray(result)) throw new Error("the reader admitted the pack");
  expect((result as PackRefusal[]).every(({ rule }) => rule === "install-pack")).toBe(true);
  return (result as PackRefusal[]).map(({ pointer, problem }) => `${pointer} ${problem}`);
}

describe("a pack the reader admits", () => {
  test("what it reads is what was written, and its text is read back as the same pack", () => {
    const { schema: _, ...content } = document();
    const pack = admitted(document());
    expect(pack).toEqual(content as ProviderPack);
    const text = packText(pack);
    expect(JSON.parse(text)).toEqual(document());
    expect(text.endsWith("}\n")).toBe(true);
    expect(readPack(new TextEncoder().encode(text))).toEqual(pack);
  });

  test("it may hold the catalog alone, and its proof is any JSON value, which the provenance check judges", () => {
    expect(admitted({ ...document(), packages: [] }).packages).toEqual([]);
    const unproven = document();
    unproven.catalog.proof = null;
    expect(admitted(unproven).catalog.proof).toBeNull();
  });
});

describe("a pack the reader refuses", () => {
  test("bytes that are not UTF-8 or not JSON, and a document that is not an object of this schema", () => {
    expect(readPack(new Uint8Array([0x22, 0xff, 0x22]))).toEqual([
      { rule: "install-pack", pointer: "", problem: "not-json" },
    ]);
    expect(readPack(new TextEncoder().encode("{"))).toEqual([
      { rule: "install-pack", pointer: "", problem: "not-json" },
    ]);
    expect(refusalsOf([])).toEqual([" wrong-type"]);
    expect(refusalsOf({ ...document(), schema: "libredb.provider-pack/2" })).toEqual(["/schema value-not-allowed"]);
  });

  test("every object is closed, and every member is required", () => {
    expect(refusalsOf({})).toEqual(["/schema missing-key", "/catalog missing-key", "/packages missing-key"]);
    const value = document();
    value.extra = 1;
    value.catalog = { extra: 1 };
    value.packages = [{ extra: 1 }];
    expect(refusalsOf(value)).toEqual([
      "/extra unknown-key",
      "/catalog/extra unknown-key",
      "/catalog/version missing-key",
      "/catalog/integrity missing-key",
      "/catalog/archive missing-key",
      "/catalog/proof missing-key",
      "/packages/0/extra unknown-key",
      "/packages/0/name missing-key",
      "/packages/0/version missing-key",
      "/packages/0/integrity missing-key",
      "/packages/0/archive missing-key",
    ]);
  });

  test("a member of another type or another form is named by its pointer", () => {
    expect(refusalsOf({ ...document(), catalog: [], packages: {} })).toEqual([
      "/catalog wrong-type",
      "/packages wrong-type",
    ]);
    const value = document();
    value.catalog = { version: "^1.2.0", integrity: "sha1-AA==", archive: 1, proof: {} };
    value.packages = [null, packageOf("redis", { name: "../escape", version: 2, integrity: null, archive: "A" })];
    expect(refusalsOf(value)).toEqual([
      "/catalog/version pattern-mismatch",
      "/catalog/integrity pattern-mismatch",
      "/catalog/archive wrong-type",
      "/packages/0 wrong-type",
      "/packages/1/name pattern-mismatch",
      "/packages/1/version wrong-type",
      "/packages/1/integrity wrong-type",
      "/packages/1/archive pattern-mismatch",
    ]);
  });

  test("an archive is the canonical Base64 of its bytes and nothing else", () => {
    // Without its padding, in the URL alphabet, with a line end, and with bits set that no byte has.
    for (const archive of ["AQI", "-_8=", "AQ\nI=", "AQJ="]) {
      const value = document();
      value.packages[0].archive = archive;
      expect([archive, refusalsOf(value)]).toEqual([archive, ["/packages/0/archive pattern-mismatch"]]);
    }
  });

  test("packages are sorted by name, each name once, at most as many as a lock holds", () => {
    const packages = ["redis", "mysql", "mysql"].map((name) => packageOf(name));
    expect(refusalsOf({ ...document(), packages })).toEqual([
      "/packages/1/name out-of-order",
      "/packages/2/name duplicate",
    ]);
    const many = Array.from({ length: LOCK_ENTRY_CAP + 1 }, (_, index) => packageOf(`p${1000 + index}`));
    expect(refusalsOf({ ...document(), packages: many })).toEqual(["/packages too-many"]);
    expect(admitted({ ...document(), packages: many.slice(1) }).packages).toHaveLength(LOCK_ENTRY_CAP);
  });
});

describe("the sizes of a pack", () => {
  test("an archive has at most the bytes of an installable tarball", () => {
    const value = document();
    // 8 MiB is no multiple of 3: one byte past it, and one less.
    value.packages[0].archive = zeros(TARBALL_BYTE_CAP + 1);
    value.packages[1].archive = zeros(TARBALL_BYTE_CAP - 2);
    expect(refusalsOf(value)).toEqual(["/packages/0/archive out-of-range"]);
  });

  test("the archives have at most 32 MiB together, the catalog's among them", () => {
    expect([PACK_ARCHIVES_CAP, PACK_FILE_CAP]).toEqual([32 * MIB, 48 * MIB]);
    const value = document();
    const quarter = TARBALL_BYTE_CAP - 2;
    value.packages = ["a", "b", "c", "d"].map((name) => packageOf(name, { archive: zeros(quarter) }));
    value.catalog.archive = zeros(6);
    const pack = admitted(value);
    expect(packArchiveBytes(pack)).toBe(4 * quarter + 6);
    value.catalog.archive = zeros(9);
    expect(refusalsOf(value)).toEqual(["/packages out-of-range"]);
    // The largest pack is a file the bounded read of the installer takes.
    expect(packText(pack).length).toBeLessThan(PACK_FILE_CAP);
  });
});
