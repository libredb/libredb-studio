/**
 * The SDK's subpaths name what Studio defines, never an engine: no key of the package's `exports` holds an engine's id
 * or the id of a statement language one engine alone speaks, since an entry named after one engine is that engine's
 * code in the SDK. A key's words are its text after `./`, split at every character that is not a letter or a digit,
 * and a word that holds an id, compared lower-cased, is a finding (the rule `namesHoldingAnId` of ./sql/entry.test.ts
 * applies to export names). A language several engines speak, `sql`, is no finding. The test compares text only, so it
 * reaches the same step on Linux, macOS and Windows.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { engineIds } from "./helpers/engine-ids";
import { singleEngineStatementLanguages } from "./helpers/statement-languages";

/** The keys of the SDK's `exports`. */
function exportKeys(): string[] {
  const manifest = JSON.parse(readFileSync(path.join(import.meta.dir, "../package.json"), "utf8")) as {
    exports: Record<string, string>;
  };
  return Object.keys(manifest.exports);
}

/** Each key of `keys` with each id of `ids` one of its words holds, compared lower-cased, as `[key, id]`. */
function keysHoldingAnId(keys: readonly string[], ids: ReadonlySet<string>): [string, string][] {
  const found: [string, string][] = [];
  for (const key of keys) {
    const words = key
      .replace(/^\.\/?/, "")
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((word) => word !== "");
    for (const id of [...ids].sort()) {
      if (words.some((word) => word.includes(id.toLowerCase()))) found.push([key, id]);
    }
  }
  return found;
}

/** The engine ids and the single-engine statement languages, one set. */
function namedIds(): Set<string> {
  return new Set([...engineIds(), ...singleEngineStatementLanguages()]);
}

describe("the SDK's subpath names", () => {
  test("no key of the SDK's exports names an engine or a statement language one engine speaks", () => {
    const keys = exportKeys();
    expect(keys).toContain(".");
    expect(keys).toContain("./sql");
    const languages = singleEngineStatementLanguages();
    expect(engineIds().size).toBeGreaterThan(40);
    expect(languages.size).toBeGreaterThan(10);
    expect(languages.has("sql")).toBe(false);
    expect(keysHoldingAnId(keys, namedIds())).toEqual([]);
  });

  test("a planted key that names one is reported by key and id, and a language several engines speak is not", () => {
    const languages = singleEngineStatementLanguages();
    expect([languages.has("kafkaread"), languages.has("mongo")]).toEqual([true, true]);
    expect(engineIds().has("kafka")).toBe(true);
    const planted = ["./kafka", "./tools/kafkaread", "./Kafka-admin", "./mongo", "./sql", "."];
    expect(keysHoldingAnId(planted, namedIds())).toEqual([
      ["./kafka", "kafka"],
      ["./tools/kafkaread", "kafka"],
      ["./tools/kafkaread", "kafkaread"],
      ["./Kafka-admin", "kafka"],
      ["./mongo", "mongo"],
    ]);
  });
});
