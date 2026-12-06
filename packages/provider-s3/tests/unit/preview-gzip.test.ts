/**
 * The S3 preview's gzip layer: a streaming gunzip with Z_SYNC_FLUSH decodes
 * a stored prefix, stops a bomb within one 64 KiB chunk of the cap and slices to exactly the cap, and says the stream
 * ended only when it ended by itself on a whole object.
 *
 * The bomb runs in a Node child, never in this process: a layer that lost its cap would decode the whole 64 MiB here.
 * The child's heap is bounded by --max-old-space-size and its life by a timeout; the decoded chunks are buffers outside
 * that heap, so what holds a cap lost in the child is the bomb's own fixed size and the timeout.
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { gunzipPrefix } from "../../src/preview-gzip";
import { howItFailed } from "../helpers/spawn-outcome";

const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);
const text = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);
const gzip = (bytes: Uint8Array): Uint8Array => new Uint8Array(gzipSync(bytes));
const broken = Uint8Array.of(0x1f, 0x8b, 0x09, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x03);
const sample = Array.from({ length: 20_000 }, (_, index) => `line ${index} ${(index * 7919) % 10_007}\n`).join("");

/**
 * What `gunzipPrefix` answers for a 64 MiB zero bomb under a 1,000,000-byte cap, decoded by the package's module
 * bundled into a Node child with a 256 MiB heap and a 60 s timeout: the answer's length, not its bytes.
 */
async function bombInChild(): Promise<unknown> {
  const node = Bun.which("node");
  if (node === null) throw new Error("No node on PATH: the gzip bomb runs in a bounded Node child");
  const dir = mkdtempSync(join(tmpdir(), "s3-preview-gzip-"));
  try {
    writeFileSync(
      join(dir, "child.ts"),
      [
        'import { gzipSync } from "node:zlib";',
        `import { gunzipPrefix } from ${JSON.stringify(join(import.meta.dir, "../../src/preview-gzip.ts"))};`,
        "const stored = new Uint8Array(gzipSync(new Uint8Array(64 * 1_048_576)));",
        "const result = await gunzipPrefix(stored, 1_000_000, true);",
        "const answer = result.bad ? result : { bad: false, length: result.bytes.length, ended: result.ended };",
        'process.stdout.write(JSON.stringify(answer) + "\\n");',
        "",
      ].join("\n"),
    );
    const build = await Bun.build({ entrypoints: [join(dir, "child.ts")], target: "node", format: "esm", outdir: dir });
    if (!build.success) throw new Error(`Bun.build could not bundle the child: ${build.logs.join("\n")}`);
    const child = Bun.spawn([node, "--max-old-space-size=256", join(dir, "child.js")], {
      cwd: dir,
      stdout: "pipe",
      stderr: "pipe",
      timeout: 60_000,
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    if (exitCode !== 0) throw new Error(`The gzip bomb's child ${howItFailed(child)}: ${stderr}`);
    return JSON.parse(stdout.trim());
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("gunzipPrefix", () => {
  test("a prefix of a gzip file decodes to its decodable part, with ended false", async () => {
    const stored = gzip(utf8(sample));
    const result = await gunzipPrefix(stored.subarray(0, Math.floor(stored.length / 2)), 1_000_000, false);
    expect(result.bad).toBe(false);
    if (result.bad) return;
    expect(result.ended).toBe(false);
    expect(result.bytes.length).toBeGreaterThan(0);
    expect(sample.startsWith(text(result.bytes))).toBe(true);
  });

  test("the output is exactly cap bytes long when the cap is hit", async () => {
    const result = await gunzipPrefix(gzip(utf8("a".repeat(200_000))), 1_000, true);
    expect(result).toEqual({ bad: false, bytes: utf8("a".repeat(1_000)), ended: false });
  });

  test("a whole small object gives ended true only when whole is true", async () => {
    const stored = gzip(utf8('{"a":1}'));
    expect(await gunzipPrefix(stored, 1_000, true)).toEqual({ bad: false, bytes: utf8('{"a":1}'), ended: true });
    expect(await gunzipPrefix(stored, 1_000, false)).toEqual({ bad: false, bytes: utf8('{"a":1}'), ended: false });
  });

  test("a 64 MiB zero bomb stops at the cap", async () => {
    expect(await bombInChild()).toEqual({ bad: false, length: 1_000_000, ended: false });
  }, 120_000);

  test("bytes that are not gzip are bad", async () => {
    expect(await gunzipPrefix(utf8("id,name\n1,a\n"), 1_000, true)).toEqual({ bad: true });
  });

  test("an error after some output keeps that output, with ended false", async () => {
    const first = gzip(utf8("a".repeat(200_000)));
    const stored = new Uint8Array([...first, ...broken]);
    const result = await gunzipPrefix(stored, 1_000_000, true);
    expect(result.bad).toBe(false);
    if (result.bad) return;
    expect(result.ended).toBe(false);
    expect(result.bytes.length).toBeGreaterThan(0);
    expect(result.bytes.length).toBeLessThan(200_000);
    expect(result.bytes.every((byte) => byte === 97)).toBe(true);
  });

  test("a small member followed by a broken header is bad, because the failing call's output is lost", async () => {
    const stored = new Uint8Array([...gzip(utf8("first member")), ...broken]);
    expect(await gunzipPrefix(stored, 1_000, true)).toEqual({ bad: true });
  });

  test("a whole object whose gzip stream is cut gives ended false", async () => {
    const stored = gzip(utf8(sample.slice(0, 140_000)));
    const result = await gunzipPrefix(stored.subarray(0, Math.floor(stored.length * 0.6)), 1_000_000, true);
    expect(result.bad).toBe(false);
    if (result.bad) return;
    expect(result.ended).toBe(false);
    expect(result.bytes.length).toBeGreaterThan(0);
    expect(sample.startsWith(text(result.bytes))).toBe(true);
  });

  test("a whole object whose gzip stream lacks its 8-byte trailer gives ended false", async () => {
    const decoded = utf8(sample.slice(0, 140_000));
    const stored = gzip(decoded);
    const result = await gunzipPrefix(stored.subarray(0, stored.length - 8), 1_000_000, true);
    expect(result).toEqual({ bad: false, bytes: decoded, ended: false });
  });

  test("an empty gzip member read whole ends", async () => {
    expect(await gunzipPrefix(gzip(new Uint8Array(0)), 1_000, true)).toEqual({
      bad: false,
      bytes: new Uint8Array(0),
      ended: true,
    });
  });

  test("two members decode as one stream", async () => {
    const stored = new Uint8Array([...gzip(utf8("ab")), ...gzip(utf8("cd"))]);
    expect(await gunzipPrefix(stored, 1_000, true)).toEqual({ bad: false, bytes: utf8("abcd"), ended: true });
  });

  test("empty input decodes to nothing and ends", async () => {
    expect(await gunzipPrefix(new Uint8Array(0), 1_000, true)).toEqual({
      bad: false,
      bytes: new Uint8Array(0),
      ended: true,
    });
  });
});
