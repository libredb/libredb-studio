/**
 * The manifest schema bounds the source of an engine's schema refresh pattern (`$defs.schemaRefreshPattern`), and an
 * engine that moves into a provider package states its pattern there, so the bound must admit every pattern a legacy
 * engine's provider answers today (`getCapabilities().schemaRefreshPattern`), or that engine's manifest is refused
 * with its own pattern. This measures every legacy engine through the real `createDatabaseProvider` on its census
 * connection, never a number written in prose, and reads the bound from the schema file itself. It names no engine,
 * and its population empties as engines move into packages.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createDatabaseProvider } from "@/lib/db";
import { censusConnection } from "../../helpers/census-connection";
import { legacyEngineIds } from "../../helpers/shipped-engines";

const SCHEMA = JSON.parse(
  readFileSync(
    path.resolve(import.meta.dir, "../../../packages/provider-sdk/src/manifest/manifest.schema.json"),
    "utf8",
  ),
) as {
  readonly $defs: {
    readonly schemaRefreshPattern: { readonly properties: { readonly source: { maxLength: number } } };
  };
};

describe("schema refresh pattern bound", () => {
  test("every legacy engine's schema refresh pattern fits the bound the manifest schema gives one", async () => {
    const bound = SCHEMA.$defs.schemaRefreshPattern.properties.source.maxLength;
    expect(Number.isInteger(bound)).toBe(true);
    const over: string[] = [];
    for (const type of legacyEngineIds()) {
      // oxlint-disable-next-line no-await-in-loop -- one provider at a time, each built and read alone.
      const provider = await createDatabaseProvider(censusConnection(type));
      const { length } = provider.getCapabilities().schemaRefreshPattern;
      if (length > bound) over.push(`${type}: ${length}`);
    }
    expect(over).toEqual([]);
  });
});
