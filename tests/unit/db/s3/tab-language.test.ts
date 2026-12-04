/**
 * S3's tab type and its editor language: describe "resolveTabType" > "S3 gets an s3 tab, not the MongoDB one its
 * queryLanguage json would give" and describe "editorLanguageForTabType" > "an s3 tab renders in the s3 language,
 * restored with no capabilities", moved out of the shared test tests/unit/editor/tab-language.test.ts with their
 * titles, describe paths, inputs and assertions kept (`makeCaps` copied). The rule over every dialect, its own tab and
 * not MongoDB's, stays in that file on Firestore's and LibreDB's cases. S3's switch ports or removes tests/unit/db/s3/
 * and names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import type { ProviderCapabilities } from "@/lib/db/types";
import { editorLanguageForTabType, resolveTabType } from "@/lib/editor/tab-language";

function makeCaps(overrides: Partial<ProviderCapabilities> = {}): ProviderCapabilities {
  return {
    queryLanguage: "sql",
    supportsExplain: true,
    supportsExternalQueryLimiting: true,
    supportsInlineRowEdit: true,
    supportsMaintenance: true,
    maintenanceOperations: [],
    supportsConnectionString: true,
    schemaRefreshPattern: "CREATE|ALTER|DROP",
    defaultPort: 5432,
    ...overrides,
  } as ProviderCapabilities;
}

describe("resolveTabType", () => {
  test("S3 gets an s3 tab, not the MongoDB one its queryLanguage json would give", () => {
    expect(resolveTabType(makeCaps({ queryLanguage: "json", queryDialect: "s3" }))).toBe("s3");
  });
});

describe("editorLanguageForTabType", () => {
  test("an s3 tab renders in the s3 language, restored with no capabilities", () => {
    expect(editorLanguageForTabType("s3")).toBe("s3");
    expect(editorLanguageForTabType(resolveTabType(makeCaps({ queryLanguage: "json", queryDialect: "s3" })))).toBe(
      "s3",
    );
  });
});
