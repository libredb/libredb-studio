import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

describe("the wording of docs/SECURITY.md row 3.8", () => {
  const security = readFileSync(join(import.meta.dir, "..", "..", "..", "docs", "SECURITY.md"), "utf8");
  const row = security.split("\n").find((line) => line.startsWith("| 3.8 |")) ?? "";

  test("states its rule by the grant rather than naming engines", () => {
    expect(row).toContain("on every engine whose granted `policy.writeReach` is `open`");
  });

  test("keeps its precondition: the mode is a boundary only on a managed seed whose secret stays on the server", () => {
    expect(security).toContain(
      "**3.8.** Partial for one precondition: the mode is a boundary only on a managed seed, which `resolveServedConnection` re-resolves from the operator's file whatever a caller sends",
    );
  });
});
