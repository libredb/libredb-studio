/**
 * Whether a host is this machine, the one place plain HTTP may go (kubectl proxy): an address in the loopback networks,
 * bare, bracketed or IPv4-mapped, or the name localhost in any case, and nothing else. The package's copy of the
 * predicate Studio's own transport rule reads, held here to the same spellings.
 */
import { describe, expect, test } from "bun:test";
import { isLoopbackHost } from "../../src/plaintext";

describe("this machine", () => {
  test("a loopback host in any spelling is this machine", () => {
    for (const host of [
      "localhost",
      "LocalHost",
      "127.0.0.1",
      "127.255.0.9",
      "::1",
      "[::1]",
      "0:0:0:0:0:0:0:1",
      "::ffff:127.0.0.1",
      "[::ffff:7f00:1]",
    ])
      expect(isLoopbackHost(host)).toBe(true);
  });

  test("any other host is not, a name that only starts like localhost included", () => {
    for (const host of [
      "api.example",
      "localhost.example",
      "localhost.",
      "128.0.0.1",
      "10.0.0.5",
      "0.0.0.0",
      "::2",
      "::",
      "::ffff:10.0.0.1",
    ])
      expect(isLoopbackHost(host)).toBe(false);
  });
});
