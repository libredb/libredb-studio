/**
 * Facts Qdrant's declaration and register row state, read through the readers core composes from them: its row of
 * each wire-compatibility record, its connection dialog copy, its fence tags, its dialect row's SQL export offer and
 * its tab type and editor language. The cases moved out of the shared tests tests/unit/db/compatibility.test.ts,
 * tests/unit/lib/db-ui-config.test.ts, tests/unit/lib/sql/fence-tags.test.ts, tests/unit/db/sql-export-gate.test.ts
 * and tests/unit/editor/tab-language.test.ts, each with its title, describe path, inputs and assertions kept, and the
 * register table, catalog and `makeCaps` they read copied. The rules over every engine stay in those files: the SQL
 * export gate on its crafted rows, the tab type's dialect rung and the console editor language on the other engines'
 * titles there. Qdrant's switch removes tests/unit/db/qdrant/ whole and names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { legacyEngineGrants } from "@/lib/db/claim-grants";
import { compatibleEnginesFor, isExternalDatabaseType, SHIPPED_DATABASE_TYPES } from "@/lib/db/compatibility";
import { CREDENTIAL_WARNINGS } from "@/lib/db/credential-warnings";
import { QUERY_DIALECTS } from "@/lib/db/query-dialects";
import { offersSqlExport, type ProviderCapabilities } from "@/lib/db/types";
import { getDBConfig, hostUriSchemes, offersSshTunnel, takesConnectionField } from "@/lib/db-ui-config";
import { editorLanguageForTabType, resolveTabType } from "@/lib/editor/tab-language";
import { fenceTagEngine, isQueryFenceTag } from "@/lib/sql/fence-tags";
import { BUNDLED_FENCE_TAGS } from "../../../helpers/bundled-fence-tags";
import { bundledClientCatalog } from "../../../helpers/engine-catalog";
import { legacyRegisterTable } from "../../../helpers/legacy-register";

const exposable = legacyRegisterTable("exposable");
const CATALOG = bundledClientCatalog();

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

describe("wire-compatibility registry", () => {
  test("qdrant ships as an external engine that keeps the read-only mode and is offered to MCP (vector-family spec 6.7, 10.2)", () => {
    // A server the user already runs, reached over its REST API. No relative is recorded: Qdrant Cloud speaks the
    // same API and is claimed nowhere until a test cluster passes gate 4 (vector-family spec 6.2).
    expect(SHIPPED_DATABASE_TYPES).toContain("qdrant");
    expect(isExternalDatabaseType("qdrant")).toBe(true);
    expect(compatibleEnginesFor("qdrant")).toEqual([]);
    expect(legacyEngineGrants("qdrant").readOnlyEnforced).toBe(true);
    expect(exposable.qdrant).toBe(true);
  });
});

describe("declared connection-field copy (#1085)", () => {
  test("qdrant declares its port, no Database box, no User field, API key or JWT, the hints and the Host box addresses (vector-family spec 6.2)", () => {
    const qdrant = getDBConfig("qdrant");
    expect(qdrant).toMatchObject({
      label: "Qdrant",
      color: "text-hue-rose-alt",
      defaultPort: "6333",
      showConnectionStringToggle: false,
      connectionFields: ["host", "port", "password"],
    });
    // The SSL panel and the SSH tunnel are both offered, the tunnel's far end being the TLS identity (vector-family spec 4.4).
    expect(offersSshTunnel(CATALOG, "qdrant")).toBe(true);
    expect(takesConnectionField("qdrant", "user")).toBe(false);
    expect(takesConnectionField("qdrant", "database")).toBe(false);
    expect(qdrant.fieldLabels).toEqual({ password: "API key or JWT" });
    expect(qdrant.fieldHints).toEqual({
      host: "A name or address, or a pasted http:// or https:// address such as http://localhost:6333, which is split into Host and Port. Studio dials this REST port only, never Qdrant's gRPC port 6334 or its cluster port 6335.",
      password:
        "Qdrant receives the API key or JWT on every request, so a key needs an SSL mode other than disable, unless the host is this machine or an SSH tunnel carries the connection. A read-only or collection-scoped key with an expiry is the safest choice.",
    });
    expect(hostUriSchemes(getDBConfig("qdrant"))).toEqual(["http", "https"]);
    expect(qdrant.credentialWarnings).toBe(CREDENTIAL_WARNINGS.qdrant);
  });
});

describe("fenceTagEngine", () => {
  test("qdrant has no alias: json, http and rest name other things, so none of them names Qdrant (vector-family spec 6.7)", () => {
    for (const tag of ["json", "http", "rest"]) expect(fenceTagEngine(tag, BUNDLED_FENCE_TAGS)).not.toBe("qdrant");
    expect(fenceTagEngine("qdrant", BUNDLED_FENCE_TAGS)).toBe("qdrant");
    expect(isQueryFenceTag("qdrant", BUNDLED_FENCE_TAGS)).toBe(true);
  });

  test("qdrantapi names qdrant, the agent's name for the only request language qdrant runs", () => {
    expect(fenceTagEngine("qdrantapi", BUNDLED_FENCE_TAGS)).toBe("qdrant");
    expect(isQueryFenceTag("qdrantapi", BUNDLED_FENCE_TAGS)).toBe(true);
    expect(fenceTagEngine("qdrant", BUNDLED_FENCE_TAGS)).toBe("qdrant");
  });
});

describe("offersSqlExport", () => {
  test("withholds them from qdrant, whose record declines them (vector-family spec 3.10)", () => {
    expect(offersSqlExport(QUERY_DIALECTS.qdrant)).toBe(false);
  });
});

describe("resolveTabType", () => {
  test("Qdrant gets a qdrant tab, not the MongoDB one its queryLanguage json would give (vector-family spec 6.7)", () => {
    expect(resolveTabType(makeCaps({ queryLanguage: "json", queryDialect: "qdrant" }))).toBe("qdrant");
    // The control: the same declaration with the dialect removed is MongoDB's.
    expect(resolveTabType(makeCaps({ queryLanguage: "json" }))).toBe("mongodb");
  });
});

describe("editorLanguageForTabType", () => {
  test("a qdrant tab renders in the qdrant console language, restored with no capabilities (vector-family spec 3.8)", () => {
    expect(editorLanguageForTabType("qdrant")).toBe("qdrant");
    expect(editorLanguageForTabType(resolveTabType(makeCaps({ queryLanguage: "json", queryDialect: "qdrant" })))).toBe(
      "qdrant",
    );
  });
});
