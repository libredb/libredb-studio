/**
 * The strict tar reader of the provider installer (src/lib/provider-install/tarball.ts): an npm tarball, gzip over a
 * POSIX ustar archive, is read in memory into its files and directories under `package/`, or refused by one rule
 * (`install-size`, `install-tarball-shape`), one problem and the index of the entry, never a name read from it.
 *
 * tests/fixtures/provider-install/provider-redis-0.1.4.tgz is the published tarball of `@libredb/provider-redis`
 * 0.1.4, byte for byte (its sha512 is the integrity distribution/bundled/bun.lock pins); every other archive is built
 * here, header by header, so each case breaks exactly one thing.
 */
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";
import {
  readProviderTarball,
  TARBALL_BYTE_CAP,
  type TarballRead,
  type TarEntry,
  UNPACKED_BYTE_CAP,
} from "@/lib/provider-install/tarball";

const FIXTURE = path.join(import.meta.dir, "../../../fixtures/provider-install/provider-redis-0.1.4.tgz");
const REDIS_INTEGRITY =
  "sha512-uAPbAwkaqywIXKRWAt0Sc19uD4XETAhfxUMpvkXb5S20HwW2xguVxXwyp/uFlO68ZxtzA54UFoCe8b7BfSFkpw==";

/** One entry of a built archive; `raw` replaces the name field's bytes. */
interface Built {
  readonly name: string;
  readonly type?: string;
  readonly body?: string | Uint8Array;
  readonly prefix?: string;
  readonly magic?: string;
  readonly size?: string;
  readonly raw?: Uint8Array;
  readonly checksumDelta?: number;
}

function field(target: Uint8Array, offset: number, length: number, text: string): void {
  const bytes = new TextEncoder().encode(text);
  if (bytes.length > length) throw new Error(`${text} does not fit ${length} bytes`);
  target.set(bytes, offset);
}

/** The 512-byte ustar header of `entry`, its checksum computed unless `checksumDelta` spoils it. */
function header(entry: Built, size: number): Uint8Array {
  const block = new Uint8Array(512);
  if (entry.raw === undefined) field(block, 0, 100, entry.name);
  else block.set(entry.raw, 0);
  field(block, 100, 8, "0000644\0");
  field(block, 108, 8, "0000000\0");
  field(block, 116, 8, "0000000\0");
  field(block, 124, 12, entry.size ?? `${size.toString(8).padStart(11, "0")}\0`);
  field(block, 136, 12, "00000000000\0");
  field(block, 156, 1, entry.type ?? "0");
  field(block, 257, 8, entry.magic ?? "ustar\u000000");
  if (entry.prefix !== undefined) field(block, 345, 155, entry.prefix);
  block.fill(0x20, 148, 156);
  const sum = block.reduce((total, byte) => total + byte, 0) + (entry.checksumDelta ?? 0);
  field(block, 148, 8, `${sum.toString(8).padStart(6, "0")}\0 `);
  return block;
}

/** The uncompressed archive of `entries`, ended by `end` (two zero blocks unless given). */
function archive(entries: readonly Built[], end: Uint8Array = new Uint8Array(1024)): Uint8Array {
  const parts: Uint8Array[] = [];
  for (const entry of entries) {
    const body =
      typeof entry.body === "string" ? new TextEncoder().encode(entry.body) : (entry.body ?? new Uint8Array());
    parts.push(header(entry, body.length), body, new Uint8Array((512 - (body.length % 512)) % 512));
  }
  parts.push(end);
  return Buffer.concat(parts);
}

function tarball(entries: readonly Built[], end?: Uint8Array): Uint8Array {
  return gzipSync(archive(entries, end));
}

function entriesOf(read: TarballRead): readonly TarEntry[] {
  if (!read.ok) throw new Error(`the reader refused the tarball: ${JSON.stringify(read.refusal)}`);
  return read.entries;
}

function refusalOf(bytes: Uint8Array): unknown {
  const read = readProviderTarball(bytes);
  if (read.ok) throw new Error("the reader admitted the tarball");
  return read.refusal;
}

function shape(problem: string, entry: number | null): unknown {
  return { rule: "install-tarball-shape", problem, entry };
}

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

describe("a tarball the reader admits", () => {
  test("the published redis 0.1.4 tarball is read into its nine files under package/, bytes intact", () => {
    const bytes = readFileSync(FIXTURE);
    expect(`sha512-${createHash("sha512").update(bytes).digest("base64")}`).toBe(REDIS_INTEGRITY);
    const entries = entriesOf(readProviderTarball(bytes));
    expect(entries.map((entry) => [entry.kind, entry.path])).toEqual([
      ["file", "LICENSE"],
      ["file", "libredb-provider.json"],
      ["file", "package.json"],
      ["file", "README.md"],
      ["file", "docs/redis.md"],
      ["file", "dist/chunks/chunk-6VEGGSP6.mjs"],
      ["file", "dist/index.mjs"],
      ["file", "dist/chunks/wire-GWEMNPHF.mjs"],
      ["file", "THIRD_PARTY_NOTICES.txt"],
    ]);
    const files = entries.filter((entry) => entry.kind === "file");
    expect(files.reduce((total, file) => total + file.bytes.length, 0)).toBe(477_909);
    const packageJson = JSON.parse(text(files[2]?.bytes ?? new Uint8Array()));
    expect([packageJson.name, packageJson.version]).toEqual(["@libredb/provider-redis", "0.1.4"]);
  });

  test("directories are read, the package root's own entry is dropped, and the prefix field is joined", () => {
    const entries = entriesOf(
      readProviderTarball(
        tarball([
          { name: "package/", type: "5" },
          { name: "package/dist/", type: "5" },
          { name: "index.mjs", prefix: "package/dist", body: "export default {};\n" },
          { name: "package/empty", type: "\0" },
        ]),
      ),
    );
    expect(entries.map((entry) => (entry.kind === "file" ? [entry.path, text(entry.bytes)] : [entry.path]))).toEqual([
      ["dist"],
      ["dist/index.mjs", "export default {};\n"],
      ["empty", ""],
    ]);
  });

  test("a body of exactly one block needs no padding", () => {
    const entries = entriesOf(readProviderTarball(tarball([{ name: "package/a", body: "x".repeat(512) }])));
    expect(entries[0]?.kind === "file" && entries[0].bytes.length).toBe(512);
  });

  test("an end of more than two zero blocks is read", () => {
    expect(entriesOf(readProviderTarball(tarball([{ name: "package/a" }], new Uint8Array(10240))))).toHaveLength(1);
  });

  test("a tarball of exactly the byte cap is not refused for its size", () => {
    const padded = new Uint8Array(TARBALL_BYTE_CAP);
    expect(refusalOf(padded)).toEqual(shape("not-gzip", null));
  });
});

describe("install-size", () => {
  test(`a tarball over ${TARBALL_BYTE_CAP} bytes is refused before it is decompressed`, () => {
    expect(refusalOf(new Uint8Array(TARBALL_BYTE_CAP + 1))).toEqual({
      rule: "install-size",
      problem: "over-tarball-cap",
      entry: null,
    });
  });

  test(`an archive that decompresses past ${UNPACKED_BYTE_CAP} bytes is refused`, () => {
    const bomb = gzipSync(new Uint8Array(UNPACKED_BYTE_CAP + 1));
    expect(bomb.length).toBeLessThan(TARBALL_BYTE_CAP);
    expect(refusalOf(bomb)).toEqual({ rule: "install-size", problem: "over-unpacked-cap", entry: null });
  });

  test("an archive of exactly the unpacked cap is read", () => {
    const atCap = tarball([{ name: "package/a" }], new Uint8Array(UNPACKED_BYTE_CAP - 512));
    expect(entriesOf(readProviderTarball(atCap))).toHaveLength(1);
  });
});

describe("install-tarball-shape: the stream", () => {
  test("bytes that are not gzip are refused", () => {
    expect(refusalOf(new TextEncoder().encode("package/index.mjs"))).toEqual(shape("not-gzip", null));
  });

  test("a gzip stream cut short is refused", () => {
    const whole = tarball([{ name: "package/a", body: "abc" }]);
    expect(refusalOf(whole.subarray(0, whole.length - 12))).toEqual(shape("not-gzip", null));
  });

  test("an archive of no end blocks is refused as missing-end", () => {
    expect(refusalOf(tarball([{ name: "package/a" }], new Uint8Array()))).toEqual(shape("missing-end", null));
  });

  test("an archive ended by one zero block is refused as missing-end", () => {
    expect(refusalOf(tarball([{ name: "package/a" }], new Uint8Array(512)))).toEqual(shape("missing-end", null));
  });

  test("a header cut short is refused as truncated", () => {
    const whole = archive([{ name: "package/a" }], new Uint8Array());
    expect(refusalOf(gzipSync(whole.subarray(0, 300)))).toEqual(shape("truncated", 0));
  });

  test("a body cut short is refused as truncated", () => {
    const whole = archive([{ name: "package/a", body: "x".repeat(600) }], new Uint8Array());
    expect(refusalOf(gzipSync(whole.subarray(0, 1024)))).toEqual(shape("truncated", 0));
  });

  test("a byte that is not zero after the end blocks is refused as trailing-data", () => {
    const end = new Uint8Array(1536);
    end[1200] = 1;
    expect(refusalOf(tarball([{ name: "package/a" }], end))).toEqual(shape("trailing-data", null));
  });

  test("a block that is not whole after the end blocks is refused as trailing-data", () => {
    expect(refusalOf(tarball([{ name: "package/a" }], new Uint8Array(1100)))).toEqual(shape("trailing-data", null));
  });
});

describe("install-tarball-shape: a header", () => {
  test("a checksum that does not match is refused", () => {
    expect(refusalOf(tarball([{ name: "package/a" }, { name: "package/b", checksumDelta: 1 }]))).toEqual(
      shape("bad-checksum", 1),
    );
  });

  test.each([["ustar  \0"], ["ustar\u000001"], ["\0\0\0\0\0\0\0\0"]])("the magic %p is not POSIX ustar", (magic) => {
    expect(refusalOf(tarball([{ name: "package/a", magic }]))).toEqual(shape("not-ustar", 0));
  });

  test.each([["0000000009\0\0"], ["\0".repeat(12)], ["-1\0"], ["\u0080".padEnd(11, "0")]])(
    "a size field of %p is refused as bad-header",
    (size) => {
      expect(refusalOf(tarball([{ name: "package/a", size }]))).toEqual(shape("bad-header", 0));
    },
  );

  test("a size in base-256 is refused as bad-header", () => {
    const block = archive([{ name: "package/a" }]);
    block[124] = 0x80;
    let sum = 0;
    block.fill(0x20, 148, 156);
    for (let index = 0; index < 512; index++) sum += block[index] as number;
    block.set(new TextEncoder().encode(`${sum.toString(8).padStart(6, "0")}\0 `), 148);
    expect(refusalOf(gzipSync(block))).toEqual(shape("bad-header", 0));
  });

  test("a name that is not UTF-8 is refused as bad-header", () => {
    const raw = new Uint8Array([...new TextEncoder().encode("package/"), 0xff]);
    expect(refusalOf(tarball([{ name: "", raw }]))).toEqual(shape("bad-header", 0));
  });

  test("a directory with a size is refused as bad-header", () => {
    expect(refusalOf(tarball([{ name: "package/d/", type: "5", body: "x" }]))).toEqual(shape("bad-header", 0));
  });
});

describe("install-tarball-shape: an entry's type", () => {
  test.each([["x"], ["g"], ["L"], ["K"]])("an extended header of type %p is refused", (type) => {
    expect(refusalOf(tarball([{ name: "package/a" }, { name: "././@LongLink", type, body: "a".repeat(120) }]))).toEqual(
      shape("extended-header", 1),
    );
  });

  test.each([["1"], ["2"], ["3"], ["4"], ["6"], ["7"], ["S"]])("an entry of type %p is refused", (type) => {
    expect(refusalOf(tarball([{ name: "package/link", type }]))).toEqual(shape("entry-type", 0));
  });
});

describe("install-tarball-shape: an entry's path", () => {
  test.each([
    ["/package/a", "absolute-path"],
    ["/etc/passwd", "absolute-path"],
    ["a", "outside-package"],
    ["packages/a", "outside-package"],
    ["package", "outside-package"],
    ["package/../a", "dot-segment"],
    ["package/a/../../b", "dot-segment"],
    ["package/./a", "dot-segment"],
    ["package/a/..", "dot-segment"],
    ["package//a", "empty-segment"],
    ["package/a/", "empty-segment"],
    // A name Windows reads as a path or a stream: a backslash is its separator, so `..\` climbs out of the staging
    // directory there, and a colon names a drive or an NTFS alternate data stream.
    ["package/lib/..\\..\\..\\..\\evil.js", "unportable-segment"],
    ["package/a\\b", "unportable-segment"],
    ["package/C:evil.js", "unportable-segment"],
    ["package/index.js:stream", "unportable-segment"],
  ])("the file %p is refused as %s", (name, problem) => {
    expect(refusalOf(tarball([{ name }]))).toEqual(shape(problem, 0));
  });

  test("a directory path is read without its one trailing slash, and two are refused", () => {
    expect(refusalOf(tarball([{ name: "package/d//", type: "5" }]))).toEqual(shape("empty-segment", 0));
  });

  test("a file named twice is refused at the second", () => {
    expect(refusalOf(tarball([{ name: "package/a" }, { name: "package/b" }, { name: "package/a" }]))).toEqual(
      shape("duplicate", 2),
    );
  });

  test("a directory named twice is refused, and a file and a directory of one path", () => {
    expect(
      refusalOf(
        tarball([
          { name: "package/d/", type: "5" },
          { name: "package/d/", type: "5" },
        ]),
      ),
    ).toEqual(shape("duplicate", 1));
    expect(refusalOf(tarball([{ name: "package/d" }, { name: "package/d/", type: "5" }]))).toEqual(
      shape("duplicate", 1),
    );
  });

  test("a path below a file is refused as path-conflict", () => {
    expect(refusalOf(tarball([{ name: "package/a" }, { name: "package/a/b" }]))).toEqual(shape("path-conflict", 1));
  });

  test("a file at a path an earlier entry is below is refused as path-conflict", () => {
    expect(refusalOf(tarball([{ name: "package/a/b" }, { name: "package/a" }]))).toEqual(shape("path-conflict", 1));
  });

  test("a directory at a path an earlier entry is below is read", () => {
    const entries = entriesOf(
      readProviderTarball(tarball([{ name: "package/a/b" }, { name: "package/a/", type: "5" }])),
    );
    expect(entries.map((entry) => entry.path)).toEqual(["a/b", "a"]);
  });
});

describe("what the reader answers", () => {
  test("the entries and the refusal are frozen", () => {
    const read = readProviderTarball(tarball([{ name: "package/a" }]));
    expect(Object.isFrozen(read)).toBe(true);
    expect(Object.isFrozen(entriesOf(read))).toBe(true);
    expect(Object.isFrozen(entriesOf(read)[0])).toBe(true);
    const refused = readProviderTarball(new Uint8Array(1));
    expect(Object.isFrozen(refused)).toBe(true);
    expect(refused.ok === false && Object.isFrozen(refused.refusal)).toBe(true);
  });
});
