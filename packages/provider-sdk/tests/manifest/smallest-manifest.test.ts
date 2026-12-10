/**
 * The smallest valid manifest, published as `@libredb/provider-sdk/smallest-manifest.json`: one engine stating exactly
 * the members an engine that offers nothing optional must state, in the smallest envelope the validator admits. It is
 * the starting point a new provider's author copies, and its member count is the isolation ratchet's
 * `contract.smallestEngineMembers`, which only falls: a member made optional leaves the schema's closure, this test
 * then fails until the file loses it, and the ratchet then takes the lower count in; a new required member fails this
 * test until the file states it, and the ratchet then refuses the rise.
 * The closure is computed from the schema by `../helpers/smallest-declaration.ts`, whose docblock states the rule. The
 * test reads files and compares member names only, so it reaches the same step on Linux, macOS and Windows.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { compileManifestValidator } from "@libredb/provider-sdk/manifest";
import { engineIds } from "../helpers/engine-ids";
import { smallestEngineMembers, statedMembers } from "../helpers/smallest-declaration";

const SCHEMA_BYTES = readFileSync(path.join(import.meta.dir, "../../src/manifest/manifest.schema.json"));
const SCHEMA = JSON.parse(SCHEMA_BYTES.toString("utf8")) as Record<string, unknown>;
/** The file, resolved by its published subpath, so the export is held with it. */
function smallestFile(): string {
  return createRequire(import.meta.url).resolve("@libredb/provider-sdk/smallest-manifest.json");
}

function smallest(): { engines: unknown[] } {
  return JSON.parse(readFileSync(smallestFile(), "utf8")) as { engines: unknown[] };
}

/** The one engine the file states; a file with none or several fails here, by count. */
function smallestEngine(): Record<string, unknown> {
  const { engines } = smallest();
  expect(engines.length).toBe(1);
  return engines[0] as Record<string, unknown>;
}

describe("the smallest valid manifest", () => {
  test("the smallest manifest is admitted by the validator", () => {
    const verdict = compileManifestValidator(SCHEMA_BYTES).validate(smallest());

    expect(verdict.admitted ? [] : verdict.refusals).toEqual([]);
    expect(path.basename(smallestFile())).toBe("smallest-manifest.json");
    expect(engineIds().has(smallestEngine().id as string)).toBe(false);
  });

  test("the smallest manifest's engine states exactly the members the schema requires of an engine that offers nothing optional", () => {
    const closure = smallestEngineMembers(SCHEMA);

    expect(closure).toContain("engines[].id");
    expect(closure).toContain("engines[].policy.writeReach");
    expect(statedMembers(smallestEngine())).toEqual(closure);
  });

  test("the smallest manifest states no optional member", () => {
    const closure = new Set(smallestEngineMembers(SCHEMA));

    expect(statedMembers(smallestEngine()).filter((member) => !closure.has(member))).toEqual([]);
  });
});
