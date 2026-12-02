/**
 * The Milvus provider's read-only decision: Load and Release are refused before any
 * request with etcd's sentences, unchanged, naming where the mode was set, and nothing is refused without a mode.
 *
 * The package imports nothing of Studio's core, so etcd's three sentences are written here as Studio's legacy etcd
 * provider held them at the parent of the move (b37f39b0e, src/lib/db/providers/keyvalue/etcd/write-policy.ts).
 */
import { describe, expect, test } from "bun:test";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { readOnlySentence, refuseReadOnly } from "../../src/write-policy";

const ETCD_READ_ONLY_SENTENCES = {
  seed: "This connection is read-only (set in the operator's seed file).",
  connection: "This connection is read-only: turn off Read-only in its settings to write.",
  "execution-profile": "This run opens the connection read-only (agent execution profile).",
} as const;

describe("readOnlySentence", () => {
  test.each(["seed", "connection", "execution-profile"] as const)("words %s exactly as etcd does", (source) => {
    expect(readOnlySentence(source)).toBe(ETCD_READ_ONLY_SENTENCES[source]);
  });
});

describe("refuseReadOnly", () => {
  test("refuses with the sentence of the place the mode was set", () => {
    expect(refuseReadOnly({ readOnly: "seed" })).toBe(
      "This connection is read-only (set in the operator's seed file).",
    );
    expect(refuseReadOnly({ readOnly: "connection" })).toBe(
      "This connection is read-only: turn off Read-only in its settings to write.",
    );
    expect(refuseReadOnly({ readOnly: "execution-profile" })).toBe(
      "This run opens the connection read-only (agent execution profile).",
    );
  });

  test("refuses nothing without a read-only mode", () => {
    expect(refuseReadOnly({})).toBeUndefined();
  });
});

describe("the read-only record", () => {
  test("Milvus is enforced read-only", () => {
    // Studio derives readOnlyEnforced from the grants: true where the granted write reach is not open. Milvus's is
    // guarded, and its only writes, Load and Release, pass the gate this file holds.
    const [engine] = manifestJson.engines;
    expect(engine?.grants.grants.writeReach).toBe("guarded");
    expect(engine?.safeguards.writePaths.maintenance).toEqual({
      reach: "gated",
      gate: { module: "src/write-policy.ts", symbol: "refuseReadOnly" },
    });
  });
});
