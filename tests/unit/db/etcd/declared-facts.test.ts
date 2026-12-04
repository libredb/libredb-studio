/**
 * etcd's fence tag, tab type and editor language: describe "fenceTagEngine" > "etcdctl names etcd, the agent's name for
 * the only command language etcd runs", moved out of the shared test tests/unit/lib/sql/fence-tags.test.ts with its
 * title, describe path, inputs and assertions kept, and the bundled fence tags it reads; describe "resolveTabType" >
 * "etcd gets an etcd tab, not the MongoDB one its queryLanguage json would give (#1089)" and describe
 * "editorLanguageForTabType" > "an etcd tab renders in the etcd language this repository registers over the provider's
 * lexer (#1089)", moved out of the shared test tests/unit/editor/tab-language.test.ts the same way, with the `makeCaps`
 * they read copied. The rules over every engine stay in those files: "a canonical type-id names its own engine" over
 * every legacy engine, the shell tags' control on the first legacy engine read at run time, and the other languages'
 * aliases; the tab type's dialect rung and its editor language on the LibreDB, S3 and Firestore titles. etcd's switch
 * removes tests/unit/db/etcd/ whole and names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import type { ProviderCapabilities } from "@/lib/db/types";
import { editorLanguageForTabType, resolveTabType } from "@/lib/editor/tab-language";
import { fenceTagEngine, isQueryFenceTag } from "@/lib/sql/fence-tags";
import { BUNDLED_FENCE_TAGS } from "../../../helpers/bundled-fence-tags";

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

describe("fenceTagEngine", () => {
  test("etcdctl names etcd, the agent's name for the only command language etcd runs", () => {
    expect(fenceTagEngine("etcdctl", BUNDLED_FENCE_TAGS)).toBe("etcd");
    expect(isQueryFenceTag("etcdctl", BUNDLED_FENCE_TAGS)).toBe(true);
    expect(fenceTagEngine("etcd", BUNDLED_FENCE_TAGS)).toBe("etcd");
  });
});

describe("resolveTabType", () => {
  test("etcd gets an etcd tab, not the MongoDB one its queryLanguage json would give (#1089)", () => {
    // An etcdctl command line is no MongoDB document either, so the dialect rung sits above the json rung.
    expect(resolveTabType(makeCaps({ queryLanguage: "json", queryDialect: "etcd" }))).toBe("etcd");
    // The control: the same declaration with the dialect removed is MongoDB's.
    expect(resolveTabType(makeCaps({ queryLanguage: "json" }))).toBe("mongodb");
  });
});

describe("editorLanguageForTabType", () => {
  test("an etcd tab renders in the etcd language this repository registers over the provider's lexer (#1089)", () => {
    expect(editorLanguageForTabType(resolveTabType(makeCaps({ queryLanguage: "json", queryDialect: "etcd" })))).toBe(
      "etcd",
    );
  });
});
