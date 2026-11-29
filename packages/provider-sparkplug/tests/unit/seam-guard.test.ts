/**
 * The package's outbound seam: which of its source files write to a socket, how many times, and what they write.
 *
 * A Sparkplug read writes five packets, connect, subscribe, ping, unsubscribe and disconnect, and the read-only
 * guarantee is what those bytes are: every write is handed a value `encoder.ts` produced, and the encoder has no
 * function that writes a PUBLISH. A sixth write, a write in another file, or a write passed bytes from anywhere else
 * fails here. Comments are stripped before counting `.write(`, so a doc comment naming the rule is not mistaken for a
 * call site.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const SRC = path.join(import.meta.dir, "..", "..", "src");

/** A source file's code, comments stripped. */
function code(name: string): string {
  return readFileSync(path.join(SRC, name), "utf8")
    .replaceAll(/\/\*[\s\S]*?\*\//g, "")
    .replaceAll(/\/\/.*$/gm, "");
}

describe("the package's outbound seam", () => {
  test("the FILES that write are exactly the declared ones, and the COUNT matches too", () => {
    // Two claims, kept apart because they fail for different reasons: a file that writes and is not declared is a new
    // seam nobody reviewed, and a declared file with more writes is a new packet nobody reviewed.
    const perFile = new Map<string, number>();
    for (const name of readdirSync(SRC).filter((entry) => entry.endsWith(".ts"))) {
      const hits = (code(name).match(/\.write\(/g) ?? []).length;
      if (hits > 0) perFile.set(name, hits);
    }
    expect(Object.fromEntries(perFile)).toEqual({ "session.ts": 5 });
  });

  test("EVERY write in the Sparkplug session is handed a packet its own encoder produced", () => {
    // `[^;]` crosses newlines and stops at the statement's own semicolon, so a write cannot swallow the next one.
    const writes = [...code("session.ts").matchAll(/\.write\(([^;]*?)\)\s*;/g)].map((match) =>
      (match[1] as string).trim(),
    );
    expect(writes).toHaveLength(5);
    for (const argument of writes) {
      expect(argument).toMatch(/^encode(Connect|Subscribe|Unsubscribe|PingReq|Disconnect)\(/);
    }
    // All five encoders are used, so none of them is dead and none is called twice in place of another.
    expect(writes.map((argument) => argument.slice(0, argument.indexOf("("))).sort()).toEqual([
      "encodeConnect",
      "encodeDisconnect",
      "encodePingReq",
      "encodeSubscribe",
      "encodeUnsubscribe",
    ]);
  });
});
