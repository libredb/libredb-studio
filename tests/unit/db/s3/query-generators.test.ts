/**
 * S3's tree click and Generate Command: describe "generateTableQuery and generateSelectQuery: S3" moved out of the
 * shared test tests/unit/lib/query-generators.test.ts with its banner, titles, inputs and assertions kept (`makeCaps`
 * copied, `generatorEngine` imported from the shared helper the file reads it from). The rules over every dialect's
 * generators stay in that file on its other dialects' and planted engines' cases. S3's switch ports or removes
 * tests/unit/db/s3/ and names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { parseS3Command } from "@/lib/db/providers/objectstore/s3/console/commands";
import { s3SelectQuery, s3TableQuery } from "@/lib/db/providers/objectstore/s3/console/generators";
import type { ProviderCapabilities } from "@/lib/db/types";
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

// S3: both generators read the DIALECT_GENERATORS record, which writes the console's own
// browser-safe text, every output a command the console's parser accepts, and no count statement.
describe("generateTableQuery and generateSelectQuery: S3", () => {
  const s3Caps = makeCaps({ queryLanguage: "json", queryDialect: "s3", supportsExplain: false });

  test("the click on a bucket lists its top level, never a MongoDB find", () => {
    const text = generateTableQuery(["sales"], generatorEngine("s3"), s3Caps, []);
    expect(text).toBe(s3TableQuery(["sales"]));
    expect(text).toBe("aws s3 ls s3://sales/");
    const parsed = parseS3Command(text, {});
    expect(parsed.ok && parsed.parsed.command).toMatchObject({ kind: "ls", bucket: "sales", prefix: "" });
  });

  test("Generate Command writes the listing, with two reads as comments", () => {
    const text = generateSelectQuery(["sales"], [], generatorEngine("s3"), s3Caps);
    expect(text).toBe(s3SelectQuery(["sales"]));
    expect(text.split("\n").slice(1)).toEqual([
      "# aws s3api list-objects-v2 --bucket sales --delimiter / --max-items 50",
      "# aws s3api get-bucket-versioning --bucket sales",
    ]);
    expect(parseS3Command(text, {}).ok).toBe(true);
  });

  test("offers no count statement", () => {
    expect(generators.generateCountQuery(["sales"], generatorEngine("s3"), s3Caps)).toBeNull();
  });
});
