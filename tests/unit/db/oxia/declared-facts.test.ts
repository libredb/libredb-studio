/**
 * Facts Oxia's declaration and register row state, read through the readers core composes from them: its row of each
 * wire-compatibility record, its connection dialog copy, its dialect row's SQL export offer, its tab type and editor
 * language, and its fence tags. The cases moved out of the shared tests tests/unit/db/compatibility.test.ts,
 * tests/unit/lib/db-ui-config.test.ts, tests/unit/db/sql-export-gate.test.ts, tests/unit/editor/tab-language.test.ts
 * and tests/unit/lib/sql/fence-tags.test.ts, each with its title, describe path, inputs and assertions kept, and the
 * register table, catalog and `makeCaps` they read copied. The rules over every engine stay in those files: the SQL
 * export gate on its crafted rows, the tab type's dialect rung and the console editor language on the etcd, s3 and
 * firestore titles, and the fence tags on the s3api and libredbkv titles and every legacy engine's own id. The data
 * servers, a field Oxia's declaration declares for itself and its register row grants the identity class core stored it
 * at, are held here too: their roles in the provider cache key, the agent identity and the fingerprint, their class,
 * the managed list, the resolution key and the seed's references (the managed and the reference cases moved out of
 * tests/unit/lib/storage/connection-secrets.test.ts, tests/unit/seed/credential-resolver.test.ts and
 * tests/unit/seed/credential-resolver-vault.test.ts, the resolution case out of
 * tests/unit/agent-connection-eligibility.test.ts). Oxia's switch ports or retires each title here through its case
 * table.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { resolveAgentRunConnectionId } from "@/hooks/use-connection-payload";
import { connectionIdentity } from "@/lib/agent/context-snapshot";
import { declaredFieldNames } from "@/lib/catalog/client-catalog";
import { legacyEngineGrants } from "@/lib/db/claim-grants";
import { compatibleEnginesFor, isExternalDatabaseType, SHIPPED_DATABASE_TYPES } from "@/lib/db/compatibility";
import { connectionFingerprint } from "@/lib/db/connection-fingerprint";
import { CREDENTIAL_WARNINGS } from "@/lib/db/credential-warnings";
import type { OxiaConnection } from "@/lib/db/providers/keyvalue/oxia/connection-options";
import { providerCacheKey } from "@/lib/db/provider-cache-key";
import { QUERY_DIALECTS } from "@/lib/db/query-dialects";
import { forgetServerCatalog, servedEngineRecord } from "@/lib/db/server-catalog";
import { storedFieldClasses } from "@/lib/db/stored-field-classes";
import { offersSqlExport, type ProviderCapabilities } from "@/lib/db/types";
import {
  connectionFieldPlaceholder,
  getDBConfig,
  hostUriSchemes,
  offersSshTunnel,
  takesConnectionField,
} from "@/lib/db-ui-config";
import { editorLanguageForTabType, resolveTabType } from "@/lib/editor/tab-language";
import { resolveConnectionCredentials, resolveVaultCredentials } from "@/lib/seed/credential-resolver";
import { resetVaultCache } from "@/lib/seed/vault-client";
import { fenceTagEngine, isQueryFenceTag } from "@/lib/sql/fence-tags";
import { bindingAad, connectionBinding } from "@/lib/storage/envelope-binding";
import { CONNECTION_FIELDS, identityFields, secretFieldValues, withoutSecretFields } from "@/lib/storage/secret-fields";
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

/** Two data servers' public addresses, as host:port entries: public, not a secret. */
const SERVERS = "oxia-0.internal:6648,oxia-1.internal:6648";

/** The token every connection of these cases holds, generated once so two connections differ only where a case says. */
const TOKEN = randomUUID();

/** An Oxia connection holding `extra`. */
const cluster = (extra: Record<string, unknown> = {}) =>
  ({
    id: "cluster",
    name: "Cluster",
    type: "oxia",
    host: "oxia.internal",
    port: 6648,
    password: TOKEN,
    database: "default",
    createdAt: new Date(0),
    ...extra,
  }) as unknown as OxiaConnection;

describe("Oxia's data servers, a field its declaration declares for itself", () => {
  afterEach(() => forgetServerCatalog());

  test("the data servers are framed in the provider cache key and the agent identity, and not in the fingerprint, so an edited list opens a new provider and is another catalog", async () => {
    forgetServerCatalog();
    const { cacheKeyFields, fingerprintFields, agentIdentityFields, resolvableFields } =
      servedEngineRecord("oxia").connection;
    expect({ cacheKeyFields, fingerprintFields, agentIdentityFields, resolvableFields }).toEqual({
      cacheKeyFields: ["dataServers"],
      fingerprintFields: [],
      agentIdentityFields: ["dataServers"],
      resolvableFields: ["dataServers"],
    });
    const first = cluster({ dataServers: SERVERS });
    const edited = cluster({ dataServers: "oxia-0.internal:6648" });
    // The factory caches a provider under this key: a connection whose list was edited is handed a new provider, never
    // the one whose policy admitted the hosts of the earlier list.
    expect(await providerCacheKey(first)).not.toBe(await providerCacheKey(edited));
    // Which servers answer is part of which catalog this is, so an edited list is another agent identity.
    expect(connectionIdentity(first, agentIdentityFields)).not.toBe(connectionIdentity(edited, agentIdentityFields));
    // The list admits or refuses the leaders the cluster at host and port advertises and sends no plan to another
    // server, so the fingerprint does not read it.
    expect(await connectionFingerprint(first, fingerprintFields)).toBe(
      await connectionFingerprint(edited, fingerprintFields),
    );
    // No list and the empty list frame nothing, so a connection without one keeps the key and the identity it had.
    expect(await providerCacheKey(cluster({ dataServers: "" }))).toBe(await providerCacheKey(cluster()));
    expect(connectionIdentity(cluster({ dataServers: "" }), agentIdentityFields)).toBe(
      connectionIdentity(cluster(), agentIdentityFields),
    );
  });

  test("an Oxia record's data servers are bound into its digest by its engine's grant, and by nothing of core's", () => {
    // Core's class map no longer names the field; Oxia's register row grants the class core stored it at.
    expect(Object.hasOwn(CONNECTION_FIELDS, "dataServers")).toBe(false);
    const granted = storedFieldClasses("oxia");
    expect(granted).toEqual([{ field: "dataServers", class: "identity" }]);
    const record = cluster({ dataServers: SERVERS });
    // Under the grant the list is readable and bound into every sealed value, as on the base.
    expect(identityFields(record, granted)).toMatchObject({ dataServers: SERVERS });
    expect(Object.hasOwn(secretFieldValues(record, granted), "dataServers")).toBe(false);
    // Under no grant it is a stray text key, read as secret: out of the identity projection, so the digest moves.
    expect(Object.hasOwn(identityFields(record, null), "dataServers")).toBe(false);
    expect(bindingAad(connectionBinding("alice", record, granted).field("password"))).not.toEqual(
      bindingAad(connectionBinding("alice", record, null).field("password")),
    );
    // A record without a list moves nothing: the digest is the one core's fields alone give.
    const plain = cluster();
    expect(bindingAad(connectionBinding("alice", plain, granted).field("password"))).toEqual(
      bindingAad(connectionBinding("alice", plain, null).field("password")),
    );
  });

  test("a managed Oxia connection keeps its data servers and loses its token", () => {
    const managed = cluster({ managed: true, dataServers: SERVERS });
    const withheld = withoutSecretFields(managed, storedFieldClasses("oxia")) as unknown as Record<string, unknown>;
    expect(withheld.dataServers).toBe(SERVERS);
    expect("password" in withheld).toBe(false);
  });

  test("an editable copy that lists other data servers is not startable by the seed id", () => {
    // Which addresses a read may reach and the token may be sent to: every field an engine declares is a resolution
    // field, so the page hands Oxia's declared names in.
    const declared = declaredFieldNames(bundledClientCatalog(), "oxia");
    expect(declared).toEqual(["dataServers"]);
    const served = { ...cluster({ dataServers: SERVERS }), id: "seed:cluster", seedId: "cluster", managed: false };
    const seeds = { loaded: true as const, seeds: [{ ...served, createdAt: "1970-01-01T00:00:00.000Z" }] };
    const startable = (edits: Record<string, unknown>) =>
      resolveAgentRunConnectionId({ ...served, ...edits } as never, seeds as never, declared).id;
    expect(startable({})).toBe("seed:cluster");
    expect(startable({ dataServers: "oxia-0.internal:6648" })).toBeNull();
    expect(startable({ dataServers: undefined })).toBeNull();
  });

  test("a reference in an Oxia seed's data servers is resolved, from the environment and from the vault", async () => {
    const resolvable = servedEngineRecord("oxia").connection.resolvableFields;
    const seed = (dataServers: string) =>
      ({ id: "cluster", name: "Cluster", type: "oxia", host: "oxia.internal", dataServers, roles: ["*"] }) as never;
    process.env.CORPUS_OXIA_DATA_SERVERS = SERVERS;
    try {
      const resolved = resolveConnectionCredentials(seed("${CORPUS_OXIA_DATA_SERVERS}"), resolvable) as Record<
        string,
        unknown
      >;
      expect(resolved.dataServers).toBe(SERVERS);
    } finally {
      delete process.env.CORPUS_OXIA_DATA_SERVERS;
    }
    resetVaultCache();
    const vault = { VAULT_ADDR: process.env.VAULT_ADDR, VAULT_TOKEN: process.env.VAULT_TOKEN };
    process.env.VAULT_ADDR = "http://127.0.0.1:8200";
    process.env.VAULT_TOKEN = randomUUID();
    try {
      const resolved = (await resolveVaultCredentials(seed("${vault:secret/data/oxia#servers}"), resolvable, {
        fetch: (async () =>
          new Response(JSON.stringify({ data: { data: { servers: SERVERS } } }), {
            status: 200,
            headers: { "content-type": "application/json" },
          })) as unknown as typeof fetch,
      })) as Record<string, unknown>;
      expect(resolved.dataServers).toBe(SERVERS);
    } finally {
      for (const [name, value] of Object.entries(vault)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  });
});
