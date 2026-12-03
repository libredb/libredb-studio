/**
 * Facts Oxia's declaration and register row state, read through the readers core composes from them: its row of each
 * wire-compatibility record, its connection dialog copy, its dialect row's SQL export offer, its tab type and editor
 * language, and its fence tags. The cases moved out of the shared tests tests/unit/db/compatibility.test.ts,
 * tests/unit/lib/db-ui-config.test.ts, tests/unit/db/sql-export-gate.test.ts, tests/unit/editor/tab-language.test.ts
 * and tests/unit/lib/sql/fence-tags.test.ts, each with its title, describe path, inputs and assertions kept, and the
 * register table, catalog and `makeCaps` they read copied. The rules over every engine stay in those files: the SQL
 * export gate on its crafted rows, the tab type's dialect rung and the console editor language on the etcd, s3 and
 * firestore titles, and the fence tags on the s3api and libredbkv titles and every legacy engine's own id. Oxia's
 * switch ports or retires each title here through its case table.
 */
import { describe, expect, test } from "bun:test";
import { legacyEngineGrants } from "@/lib/db/claim-grants";
import { compatibleEnginesFor, isExternalDatabaseType, SHIPPED_DATABASE_TYPES } from "@/lib/db/compatibility";
import { CREDENTIAL_WARNINGS } from "@/lib/db/credential-warnings";
import { QUERY_DIALECTS } from "@/lib/db/query-dialects";
import { offersSqlExport, type ProviderCapabilities } from "@/lib/db/types";
import {
  connectionFieldPlaceholder,
  getDBConfig,
  hostUriSchemes,
  offersSshTunnel,
  takesConnectionField,
} from "@/lib/db-ui-config";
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
  test("oxia ships as an external engine that keeps the read-only mode and is not offered to MCP (SB3-1.2)", () => {
    // A server or cluster the user already runs, reached over Oxia's gRPC client API; no relative is recorded.
    expect(SHIPPED_DATABASE_TYPES).toContain("oxia");
    expect(isExternalDatabaseType("oxia")).toBe(true);
    expect(compatibleEnginesFor("oxia")).toEqual([]);
    expect(legacyEngineGrants("oxia").readOnlyEnforced).toBe(true);
    expect(exposable.oxia).toBe(false);
  });
});

describe("declared connection-field copy (#1085)", () => {
  test("oxia declares its label, port, fields, labels, the five hints and the read-only hint (SB3-1.5)", () => {
    const oxia = getDBConfig("oxia");
    expect(oxia.label).toBe("Oxia");
    expect(oxia.color).toBe("text-hue-orange-alt");
    expect(oxia.defaultPort).toBe("6648");
    expect(oxia.showConnectionStringToggle).toBe(false);
    expect(oxia.connectionFields).toEqual(["host", "port", "password", "database", "dataServers", "allowInsecureAuth"]);
    expect(oxia.fieldLabels).toEqual({ password: "Token", database: "Namespace", dataServers: "Data servers" });
    expect(oxia.fieldHints).toEqual({
      host: "A name or address only. For Pulsar's oxia://host:6648/ns, type host here, 6648 in Port and ns in Namespace. If Studio runs in a container, localhost is that container: use host.docker.internal.",
      password:
        "An OIDC token, sent as a bearer token on every call; empty for a server without authentication. A token grants read and write on every namespace: Oxia has no authorization. A token needs an SSL mode other than disable, unless the host is this machine or an SSH tunnel carries the connection.",
      database:
        "Empty means default, the only namespace of oxia standalone. Names are case sensitive, and a cluster's namespaces are in its coordinator configuration.",
      dataServers:
        "Only for a cluster that advertises other addresses: every data server's public address (servers[].public in the coordinator configuration) as host:port, separated by commas or spaces, at most 64. List every server, not only today's leaders. Patterns are not accepted, because the token would follow any address a pattern matches. Leave empty for oxia standalone.",
      allowInsecureAuth:
        "Oxia receives the token on every call, so with no SSL mode it crosses the network in cleartext, to the host and to every data server. A token sent without TLS to a host that is not this machine is refused unless this is ticked. Choose an SSL mode under SSL / TLS instead wherever the server offers one.",
    });
    // The Namespace box shows the namespace an empty one means, not the dialog's "db" (ruling R34).
    expect(oxia.fieldPlaceholders).toEqual({ database: "default" });
    expect(connectionFieldPlaceholder(oxia, "database", "db")).toBe("default");
    expect(connectionFieldPlaceholder(oxia, "host", "localhost")).toBe("localhost");
    expect(connectionFieldPlaceholder(getDBConfig("postgres"), "database", "db")).toBe("db");
    // No User box, no Host address, no option list and the default SSH tunnel (SB3-1.5).
    expect(takesConnectionField("oxia", "user")).toBe(false);
    expect(oxia.hostAcceptsUri).toBeUndefined();
    expect(oxia.fieldOptions).toBeUndefined();
    expect(offersSshTunnel(CATALOG, "oxia")).toBe(true);
    expect(hostUriSchemes(getDBConfig("oxia"))).toEqual([]);
    expect(oxia.credentialWarnings).toBe(CREDENTIAL_WARNINGS.oxia);
  });
});

describe("offersSqlExport", () => {
  test("withholds them from oxia, whose record declines them (SB2-4.4)", () => {
    expect(offersSqlExport(QUERY_DIALECTS.oxia)).toBe(false);
  });
});

describe("resolveTabType", () => {
  test("Oxia gets an oxia tab, not the MongoDB one its queryLanguage json would give (SB2-4.4)", () => {
    expect(resolveTabType(makeCaps({ queryLanguage: "json", queryDialect: "oxia" }))).toBe("oxia");
  });
});

describe("editorLanguageForTabType", () => {
  test("an oxia tab renders in the oxia language, restored with no capabilities (SB2-4.6)", () => {
    expect(editorLanguageForTabType("oxia")).toBe("oxia");
    expect(editorLanguageForTabType(resolveTabType(makeCaps({ queryLanguage: "json", queryDialect: "oxia" })))).toBe(
      "oxia",
    );
  });
});

describe("fenceTagEngine", () => {
  test("oxiacli names oxia, the agent's name for the only command language Oxia runs", () => {
    expect(fenceTagEngine("oxiacli", BUNDLED_FENCE_TAGS)).toBe("oxia");
    expect(isQueryFenceTag("oxiacli", BUNDLED_FENCE_TAGS)).toBe(true);
    expect(fenceTagEngine("oxia", BUNDLED_FENCE_TAGS)).toBe("oxia");
  });

  test("oxia has no alias: `oxia` already names the engine and its CLI, and the shell tags name no engine (O14)", () => {
    for (const tag of ["sh", "bash", "shell", "oxia-client"])
      expect(fenceTagEngine(tag, BUNDLED_FENCE_TAGS)).toBeNull();
    expect(fenceTagEngine("oxia", BUNDLED_FENCE_TAGS)).toBe("oxia");
    expect(isQueryFenceTag("oxia", BUNDLED_FENCE_TAGS)).toBe(true);
  });
});
