/**
 * Facts Milvus's declaration and register row state, read through the readers core composes from them: its row of
 * each wire-compatibility record, its connection dialog copy, its fence tags, its dialect row's SQL export offer and
 * its tab type and editor language. The cases moved out of the shared tests tests/unit/db/compatibility.test.ts,
 * tests/unit/lib/db-ui-config.test.ts, tests/unit/lib/sql/fence-tags.test.ts, tests/unit/db/sql-export-gate.test.ts
 * and tests/unit/editor/tab-language.test.ts, each with its title, describe path, inputs and assertions kept, and the
 * register table, catalog and `makeCaps` they read copied. The rules over every engine stay in those files: the SQL
 * export gate on its crafted rows, the tab type's dialect rung and the console editor language on the other engines'
 * titles there. Milvus's switch removes tests/unit/db/milvus/ whole and names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { legacyEngineGrants } from "@/lib/db/claim-grants";
import { compatibleEnginesFor, isExternalDatabaseType, SHIPPED_DATABASE_TYPES } from "@/lib/db/compatibility";
import { CREDENTIAL_WARNINGS } from "@/lib/db/credential-warnings";
import { QUERY_DIALECTS } from "@/lib/db/query-dialects";
import { offersSqlExport, type ProviderCapabilities } from "@/lib/db/types";
import { getDBConfig, hostUriSchemes, offersSshTunnel } from "@/lib/db-ui-config";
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
  test("milvus ships as an external engine that keeps the read-only mode and is offered to MCP (vector-family spec 5.7, 10.2)", () => {
    // A server or cluster the user already runs, reached over its gRPC API. No relative is recorded: Zilliz Cloud
    // speaks the same API and is claimed nowhere until a test cluster passes gate 4 (vector-family spec 5.2).
    expect(SHIPPED_DATABASE_TYPES).toContain("milvus");
    expect(isExternalDatabaseType("milvus")).toBe(true);
    expect(compatibleEnginesFor("milvus")).toEqual([]);
    expect(legacyEngineGrants("milvus").readOnlyEnforced).toBe(true);
    expect(exposable.milvus).toBe(true);
  });
});

describe("declared connection-field copy (#1085)", () => {
  test("milvus declares its port, the Database box, Password or token, the field hints and the Host box addresses (vector-family spec 5.2)", () => {
    const milvus = getDBConfig("milvus");
    expect(milvus).toMatchObject({
      label: "Milvus",
      color: "text-hue-indigo-alt",
      defaultPort: "19530",
      showConnectionStringToggle: false,
      connectionFields: ["host", "port", "user", "password", "database"],
    });
    // The SSL panel and the SSH tunnel are both offered (vector-family spec 5.2).
    expect(offersSshTunnel(CATALOG, "milvus")).toBe(true);
    expect(milvus.fieldLabels).toEqual({ password: "Password or token" });
    expect(milvus.fieldHints).toEqual({
      host: "A name or address, or a pasted http:// or https:// address such as a Zilliz Cloud endpoint, which is split into Host and Port. Port 9091 is Milvus's management port, which Studio never dials.",
      database: "Optional; empty means default. A dbName in a request body overrides it.",
      user: "Optional. At most 32 characters, starting with a letter. Leave it empty to put a token in Password or token.",
      password:
        "Milvus receives the password or token on every call, so a password needs an SSL mode other than disable, unless the host is this machine or an SSH tunnel carries the connection.",
    });
    expect(hostUriSchemes(getDBConfig("milvus"))).toEqual(["http", "https"]);
    expect(milvus.credentialWarnings).toBe(CREDENTIAL_WARNINGS.milvus);
  });
});

describe("fenceTagEngine", () => {
  test("milvus has no alias: json, http and rest name other things, so none of them names Milvus (vector-family spec 5.7)", () => {
    for (const tag of ["json", "http", "rest"]) expect(fenceTagEngine(tag, BUNDLED_FENCE_TAGS)).not.toBe("milvus");
    expect(fenceTagEngine("milvus", BUNDLED_FENCE_TAGS)).toBe("milvus");
    expect(isQueryFenceTag("milvus", BUNDLED_FENCE_TAGS)).toBe(true);
  });

  test("milvusrpc names milvus, the agent's name for the only request language milvus runs", () => {
    expect(fenceTagEngine("milvusrpc", BUNDLED_FENCE_TAGS)).toBe("milvus");
    expect(isQueryFenceTag("milvusrpc", BUNDLED_FENCE_TAGS)).toBe(true);
    expect(fenceTagEngine("milvus", BUNDLED_FENCE_TAGS)).toBe("milvus");
  });
});

describe("offersSqlExport", () => {
  test("withholds them from milvus, whose record declines them (vector-family spec 5.7)", () => {
    expect(offersSqlExport(QUERY_DIALECTS.milvus)).toBe(false);
  });
});

describe("resolveTabType", () => {
  test("Milvus gets a milvus tab, not the MongoDB one its queryLanguage json would give (vector-family spec 5.7)", () => {
    expect(resolveTabType(makeCaps({ queryLanguage: "json", queryDialect: "milvus" }))).toBe("milvus");
    // The control: the same declaration with the dialect removed is MongoDB's.
    expect(resolveTabType(makeCaps({ queryLanguage: "json" }))).toBe("mongodb");
  });
});

describe("editorLanguageForTabType", () => {
  test("a milvus tab renders in the milvus console language, restored with no capabilities (vector-family spec 3.8)", () => {
    expect(editorLanguageForTabType("milvus")).toBe("milvus");
    expect(editorLanguageForTabType(resolveTabType(makeCaps({ queryLanguage: "json", queryDialect: "milvus" })))).toBe(
      "milvus",
    );
  });
});
