/**
 * Oxia's generator dispatch: the describe "generateTableQuery and generateSelectQuery: Oxia" moved whole out of the
 * shared test tests/unit/lib/query-generators.test.ts, with its comment, its tests' titles, inputs and assertions kept,
 * and the file-local `makeCaps` it reads copied. The rules over every dialect's generators stay in that file, on the
 * S3 describe and the planted generator rows. Oxia's own generators are pinned in generators.test.ts beside this file.
 * Oxia's switch ports or retires each title here through its case table.
 */
import { describe, expect, test } from "bun:test";
import { oxiaSelectQuery, oxiaTableQuery } from "@/lib/db/providers/keyvalue/oxia/generators";
import type { ProviderCapabilities } from "@/lib/db/types";
import { parseOxiaCommand } from "@/lib/languages/oxiacli/commands";
import * as generators from "@/lib/query-generators";
import { generateSelectQuery, generateTableQuery } from "@/lib/query-generators";
import { generatorEngine } from "../../../helpers/generator-engine";

function makeCaps(overrides: Partial<ProviderCapabilities> = {}): ProviderCapabilities {
  return {
    queryLanguage: "sql",
    supportsExplain: true,
    supportsExternalQueryLimiting: true,
    supportsInlineRowEdit: true,
    supportsMaintenance: true,
    maintenanceOperations: [],
    supportsConnectionString: true,
    defaultPort: 5432,
    schemaRefreshPattern: "CREATE|ALTER|DROP|TRUNCATE",
    ...overrides,
  };
}

// Oxia (SB2-4.5): both generators read the DIALECT_GENERATORS record, which writes the provider's own browser-safe
// text, every output a command the provider's parser accepts, and no count statement.
describe("generateTableQuery and generateSelectQuery: Oxia", () => {
  const oxiaCaps = makeCaps({ queryLanguage: "json", queryDialect: "oxia", supportsExplain: false });
  const path = ["/admin/policies"];

  test("the click on an Oxia key writes get, never a MongoDB find", () => {
    const text = generateTableQuery(path, generatorEngine("oxia"), oxiaCaps, []);
    expect(text).toBe(oxiaTableQuery(path));
    expect(text).toBe("get /admin/policies");
    const parsed = parseOxiaCommand(text, {});
    expect(parsed.ok && parsed.parsed.command).toEqual({
      kind: "get",
      key: "/admin/policies",
      comparison: "equal",
      hex: false,
    });
  });

  test("Generate Command writes the get, with the prefix forms as comments", () => {
    const text = generateSelectQuery(path, [], generatorEngine("oxia"), oxiaCaps);
    expect(text).toBe(oxiaSelectQuery(path));
    expect(parseOxiaCommand(text, {}).ok).toBe(true);
  });

  test("offers no count statement", () => {
    expect(generators.generateCountQuery(path, generatorEngine("oxia"), oxiaCaps)).toBeNull();
  });
});
