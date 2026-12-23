import { createHash } from "node:crypto";
import { describe, expect, test } from "bun:test";
import { sha256Hex } from "@/lib/sha256";

const byNode = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

describe("the SHA-256 of a text in the browser", () => {
  test("is the standard's own example", () => {
    expect(sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });

  test("is the server's for every length around the end of a block", () => {
    const lengths = Array.from({ length: 200 }, (_, length) => length);
    expect(lengths.filter((length) => sha256Hex("q".repeat(length)) !== byNode("q".repeat(length)))).toEqual([]);
  });

  test("is the server's for text outside ASCII, and for the longest text a question carries", () => {
    const texts = ["şehir = 'İzmir'", "名前 🚀", "\ud800 alone", "select 1;\r\n".repeat(2_000)];
    expect(texts.map(sha256Hex)).toEqual(texts.map(byNode));
  });

  test("needs no secure origin", () => {
    const { crypto } = globalThis;
    try {
      Object.defineProperty(globalThis, "crypto", { value: undefined, configurable: true });
      expect(sha256Hex("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    } finally {
      Object.defineProperty(globalThis, "crypto", { value: crypto, configurable: true });
    }
  });
});
