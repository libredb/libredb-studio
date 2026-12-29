/**
 * The warning a removal plan carries (src/lib/provider-install/removal-warning.ts): the stored connections of the
 * package's engines, grouped by owner, named by id and name only; every owner whose stored list could not be read,
 * since it may hold one; and the seeded connections of those engines. No other field of a connection is answered.
 */
import { describe, expect, test } from "bun:test";
import { removalWarning } from "@/lib/provider-install/removal-warning";

const STORED = {
  connections: [
    { owner: "bob", id: "c2", name: "Cache", type: "redis" },
    { owner: "alice", id: "c1", name: "Sessions", type: "redis" },
    { owner: "alice", id: "c3", name: "Orders", type: "postgres" },
    { owner: "alice", id: "c4", name: null, type: "rediscluster" },
    { owner: "carol", id: null, name: null, type: null },
  ],
  unreadable: [{ owner: "dave", reason: "not-json" as const }],
};

const SEEDED = [
  { id: "seed-redis", name: "Shared cache", type: "redis" },
  { id: "seed-pg", name: "Warehouse", type: "postgres" },
];

describe("removalWarning", () => {
  test("names the stored connections of the engines by owner, the unreadable owners and the seeded connections", () => {
    expect(removalWarning(["redis", "rediscluster"], STORED, SEEDED)).toEqual({
      engines: ["redis", "rediscluster"],
      stored: [
        {
          owner: "alice",
          connections: [
            { id: "c1", name: "Sessions" },
            { id: "c4", name: null },
          ],
        },
        { owner: "bob", connections: [{ id: "c2", name: "Cache" }] },
      ],
      unreadable: [{ owner: "dave", reason: "not-json" }],
      seeded: [{ id: "seed-redis", name: "Shared cache" }],
    });
  });

  test("engines nobody connects to answer empty lists", () => {
    expect(removalWarning(["mysql"], { connections: [], unreadable: [] }, [])).toEqual({
      engines: ["mysql"],
      stored: [],
      unreadable: [],
      seeded: [],
    });
  });
});
