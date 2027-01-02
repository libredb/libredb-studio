/**
 * The stored set reader (src/lib/provider-install/stored-set.ts) and the set digest (`providerSetDigest` in
 * src/lib/provider-install/set.ts): a set version row is read strictly, its document by the set reader and its digest
 * recomputed, so a row whose digest does not match its document is refused by rule, never installed.
 */
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { providerSetDigest } from "@/lib/provider-install/set";
import { readStoredSet } from "@/lib/provider-install/stored-set";

const FIXTURE = path.join(import.meta.dir, "../../../fixtures/provider-install/set.json");
const DOCUMENT = readFileSync(FIXTURE, "utf8");

/** The digest as the installer's documentation states it, computed here independently of the module. */
function expectedDigest(value: unknown): string {
  const sorted = (item: unknown): unknown => {
    if (Array.isArray(item)) return item.map(sorted);
    if (typeof item !== "object" || item === null) return item;
    const record = item as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(record)
        .sort()
        .map((key) => [key, sorted(record[key])]),
    );
  };
  return createHash("sha256")
    .update(JSON.stringify(sorted(value)))
    .digest("hex");
}

describe("providerSetDigest", () => {
  test("is the lowercase hex sha256 of the document with its keys sorted at every level and no whitespace", () => {
    const value = JSON.parse(DOCUMENT);
    expect(providerSetDigest(value)).toBe(expectedDigest(value));
    expect(providerSetDigest(value)).toMatch(/^[0-9a-f]{64}$/);
  });

  test("does not depend on key order or whitespace, and does on any value", () => {
    const value = JSON.parse(DOCUMENT);
    const reordered = { packages: value.packages, catalog: value.catalog, schema: value.schema };
    expect(providerSetDigest(reordered)).toBe(providerSetDigest(value));
    const changed = { ...value, catalog: { ...value.catalog, version: "1.3.1" } };
    expect(providerSetDigest(changed)).not.toBe(providerSetDigest(value));
  });
});

describe("readStoredSet", () => {
  test("a row whose digest is its document's reads into the set and that digest", () => {
    const digest = expectedDigest(JSON.parse(DOCUMENT));
    const read = readStoredSet({ document: DOCUMENT, digest });
    if (Array.isArray(read)) throw new Error(`refused: ${JSON.stringify(read)}`);
    expect(read.digest).toBe(digest);
    expect(read.set.catalog?.version).toBe("1.3.0");
    expect(read.set.choice).toBeNull();
    expect(read.set.packages.map((entry) => entry.name)).toEqual([
      "@libredb/provider-opcua",
      "@libredb/provider-redis",
    ]);
  });

  test("a row that holds a choice reads into it, and one changed tick under the same digest is refused", () => {
    const entry = { package: "@acme/provider-ledger", inUse: true };
    const value = {
      schema: "libredb.provider-set/2",
      catalog: null,
      packages: [],
      choice: [entry, { package: "@libredb/provider-kafka", inUse: false }],
    };
    const digest = expectedDigest(value);
    const read = readStoredSet({ document: JSON.stringify(value), digest });
    if (Array.isArray(read)) throw new Error(`refused: ${JSON.stringify(read)}`);
    expect(read).toEqual({ digest, set: { catalog: null, packages: [], choice: value.choice } });
    const ticked = { ...value, choice: [entry, { package: "@libredb/provider-kafka", inUse: true }] };
    expect(readStoredSet({ document: JSON.stringify(ticked), digest })).toEqual([
      { rule: "set-digest", pointer: "", problem: "value-not-allowed" },
    ]);
  });

  test("a row whose digest is not its document's is refused as set-digest at the root", () => {
    const other = expectedDigest({ other: true });
    expect(readStoredSet({ document: DOCUMENT, digest: other })).toEqual([
      { rule: "set-digest", pointer: "", problem: "value-not-allowed" },
    ]);
  });

  test("a document the set reader refuses is answered with the set reader's refusals", () => {
    const value = JSON.parse(DOCUMENT);
    delete value.catalog;
    const document = JSON.stringify(value);
    expect(readStoredSet({ document, digest: expectedDigest(value) })).toEqual([
      { rule: "set-shape", pointer: "/catalog", problem: "missing-key" },
    ]);
  });

  test("text that is not well-formed Unicode is refused as not-json at the root, never re-encoded", () => {
    const document = `${DOCUMENT.slice(0, -2)}\uD800}`;
    expect(readStoredSet({ document, digest: expectedDigest(JSON.parse(DOCUMENT)) })).toEqual([
      { rule: "set-shape", pointer: "", problem: "not-json" },
    ]);
  });
});
