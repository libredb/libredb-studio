import { createHash } from "node:crypto";
import { describe, expect, test } from "bun:test";
import { tabTextHash } from "@/lib/agent/text-hash";

const reference = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

describe("the hash of a tab's text", () => {
  test("is SHA-256 in lower-case hex, at every length around the borders of its blocks", () => {
    for (let length = 0; length < 200; length++) {
      const text = "SELECT ç, 'x' ".repeat(20).slice(0, length);
      expect(tabTextHash(text)).toBe(reference(text));
    }
    const long = "SELECT 'ş' FROM orders;\n".repeat(5_000);
    expect(tabTextHash(long)).toBe(reference(long));
  });

  test("needs no Web Crypto, which a page served over plain HTTP does not have", () => {
    const held = Object.getOwnPropertyDescriptor(globalThis, "crypto")!;
    Object.defineProperty(globalThis, "crypto", { value: undefined, configurable: true });
    try {
      expect(tabTextHash("SELECT 1")).toBe(reference("SELECT 1"));
    } finally {
      Object.defineProperty(globalThis, "crypto", held);
    }
  });

  test("is one for a text whose line endings alone differ, and another after one character", () => {
    const text = "SELECT 1;\nSELECT 2;";
    expect(tabTextHash(text.replaceAll("\n", "\r\n"))).toBe(tabTextHash(text));
    expect(tabTextHash(`\uFEFF${text}`)).toBe(tabTextHash(text));
    expect(tabTextHash(`${text} `)).not.toBe(tabTextHash(text));
  });
});
