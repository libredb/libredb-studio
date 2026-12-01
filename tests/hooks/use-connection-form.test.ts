import "../setup-dom";

import { describe, test, expect, beforeEach, afterEach, mock, spyOn } from "bun:test";
import { useEffect, useRef } from "react";
import { act } from "@testing-library/react";
import type { ClientCatalog } from "@/lib/catalog/client-catalog";
import { bundledClientCatalog, renderHookWithEngineCatalog as renderHook } from "../helpers/engine-catalog";
import { withSaslMechanismField, withUrlForm } from "../helpers/package-catalog";
import { plantedClientCatalog, withGrants } from "../helpers/planted-client-catalog";
import { mockGlobalFetch, restoreGlobalFetch } from "../helpers/mock-fetch";

// ── Shared mocks — process-wide singletons (no contamination) ────────────────
import { mockToastSuccess, mockToastError } from "../helpers/mock-sonner";
import "../helpers/mock-navigation";

// ── Mock @/lib/db-ui-config ─────────────────────────────────────────────────
/** Every catalog the hook handed the mocked `offersSshTunnel`, in order. */
const sshTunnelCatalogs: ClientCatalog[] = [];

const DEFAULT_PORTS: Record<string, string> = {
  mysql: "3306",
  mongodb: "27017",
  redis: "6379",
  couchbase: "8091",
  acmeformsasl: "9092",
  mssql: "1433",
  etcd: "2379",
  milvus: "19530",
  qdrant: "6333",
  influxdb: "8086",
  influxdb3: "8181",
  oxia: "6648",
  databend: "8000",
  s3: "9000",
  snowflake: "",
};

// The engines whose addressing fields diverge from the networked default. Spelled out
// rather than collapsed to "everything but the file-based ones": `connectionFields` is what
// `buildConnection` writes from, so a mock that hands every type the full set cannot fail
// when the real list is wrong - which is how Redis came to have its ACL user discarded by a
// list that omitted `user` while the provider authenticated with it. The real table is the
// authority; tests/unit/lib/db-ui-config.test.ts derives it from the provider sources.
const MOCK_CONNECTION_FIELDS: Record<string, string[]> = {
  trino: ["host", "port", "user", "password", "database", "schema"],
  libredb: ["database"],
  duckdb: ["database"],
  // The planted engine that takes a user and no database.
  acmeusernodb: ["host", "port", "user", "password"],
  // The planted engine that opens a local file: a path and nothing else.
  acmefileform: ["database"],
  // Named explicitly even though it matches the default: it is the one this table exists
  // for, and `user` being present here is a statement about the real config, not a
  // convenience.
  redis: ["host", "port", "user", "password", "database"],
  druid: ["host", "port", "user", "password"],
  elasticsearch: ["host", "port", "user", "password", "apiKeyId", "apiKeySecret"],
  opensearch: ["host", "port", "user", "password"],
  // The planted engine that declares core's SASL mechanism field: the mechanism is a field of its own and no database
  // is taken, so under the fallback below `buildConnection` would write a `database` and never a `saslMechanism`.
  acmeformsasl: ["host", "port", "saslMechanism", "user", "password"],
  // No database: one connection is one cluster (#1089 6.1).
  etcd: ["host", "port", "user", "password"],
  // The consent to a cleartext password is a field of Db2's own (#786).
  db2: ["host", "port", "user", "password", "database", "allowInsecureAuth"],
  // No User and no Database: Qdrant has neither, and the key or JWT is the password (vector-family spec 6.2).
  qdrant: ["host", "port", "password"],
  // The consent to a cleartext password or token is both InfluxDB types' too; InfluxDB 3 takes no user name,
  // its token being the password (InfluxDB spec A.3).
  influxdb: ["host", "port", "user", "password", "database", "allowInsecureAuth"],
  influxdb3: ["host", "port", "password", "database", "allowInsecureAuth"],
  // No User: Oxia has no user name; the token is the password, the namespace the database, and a cluster's data
  // servers and the consent to a cleartext token are fields of Oxia's own (SB3-1.5).
  oxia: ["host", "port", "password", "database", "dataServers", "allowInsecureAuth"],
  // The warehouse and the consent to a cleartext password are fields of Databend's own (design 6.1).
  databend: ["host", "port", "user", "password", "database", "warehouse", "allowInsecureAuth"],
  bigquery: ["database", "schema", "password", "location"],
  // The signing region and the consent to plain HTTP are fields of S3's own.
  s3: ["host", "port", "user", "password", "database", "region", "allowInsecureAuth"],
  // No User: basic authentication is refused; the token is the password, the default namespace the database, and the
  // namespace list, the API path and the TLS server name are fields of Kubernetes' own.
  kubernetes: ["host", "port", "password", "database", "namespaces", "apiPath", "tlsServerName"],
  // The broker address, an optional credential, the discovery filter in the Database field, and the consent to
  // send that credential without TLS. No namespaces, no API path, no TLS server name: those are Kubernetes'
  // fields, and this row was a copy of its neighbour until an audit read it.
  mqtt: ["host", "port", "user", "password", "database", "allowInsecureAuth"],
  // The project, the database and one credential; no host, port, user or connection string (Firestore spec 4.1).
  firestore: ["database", "schema", "password"],
  rabbitmq: ["host", "port", "user", "password", "amqpPort", "apiPath", "allowInsecureAuth"],
  // The account in Host with no port, the sign-in method and its two credentials, and the role: Snowflake's own fields.
  snowflake: [
    "host",
    "user",
    "authMethod",
    "privateKey",
    "privateKeyPassphrase",
    "password",
    "warehouse",
    "database",
    "schema",
    "role",
  ],
  // The four engines with a field of their own that `buildConnection` wrote by type id until it read these lists.
  oracle: ["host", "port", "user", "password", "database", "serviceName"],
  mssql: ["host", "port", "user", "password", "database", "instanceName"],
  cassandra: ["host", "port", "user", "password", "database", "localDataCenter"],
  mongodb: ["host", "port", "user", "password", "database", "connectionString", "authSource"],
};
const mockFields = (type: string): string[] =>
  MOCK_CONNECTION_FIELDS[type] ?? ["host", "port", "user", "password", "database"];

// Databend's form checks (design 6.3), with sentences of this file's own: the real declaration and its sentences are
// held to the provider's by tests/unit/lib/db-ui-config.test.ts, and this file tests that the dialog asks before it
// sends. Every other type declares none but S3's Region format, as in the real table.
const MOCK_USER_REQUIRED = "User is required (mock).";
const MOCK_WAREHOUSE_FORMAT = "Warehouse must be a warehouse name (mock).";
const MOCK_REGION_FORMAT = "Region must be a region name (mock).";
const MOCK_FORMAT_SENTENCES: Record<string, string> = { warehouse: MOCK_WAREHOUSE_FORMAT, region: MOCK_REGION_FORMAT };
const MOCK_FIELD_RULES: Record<string, Record<string, { required?: string; format?: RegExp }>> = {
  databend: { user: { required: MOCK_USER_REQUIRED }, warehouse: { format: /^[A-Za-z0-9_-]{1,63}$/ } },
  s3: { region: { format: /^[A-Za-z0-9_-]{1,64}$/ } },
};
const mockFieldRefusal = (config: { label: string }, connection: Record<string, unknown>): string | undefined => {
  const rules = MOCK_FIELD_RULES[config.label.toLowerCase()] ?? {};
  for (const [field, rule] of Object.entries(rules)) {
    const value = connection[field];
    if (value === undefined || value === "") {
      if (rule.required) return rule.required;
    } else if (rule.format && !rule.format.test(String(value))) {
      const sentence = MOCK_FORMAT_SENTENCES[field];
      if (sentence === undefined) throw new Error(`the mock declares no format sentence for ${field}`);
      return sentence;
    }
  }
  return undefined;
};

// Snowflake's one-credential-at-a-time declaration, as in the real table, and a reader that mirrors the real one: an
// unset controlling field reads as its first option. tests/unit/lib/db-ui-config.test.ts tests the real reader.
const MOCK_SHOWN_WHEN: Record<string, Record<string, { field: string; equals: string }>> = {
  snowflake: {
    privateKey: { field: "authMethod", equals: "keypair" },
    privateKeyPassphrase: { field: "authMethod", equals: "keypair" },
    password: { field: "authMethod", equals: "pat" },
  },
};
const MOCK_FIRST_OPTIONS: Record<string, Record<string, string>> = { snowflake: { authMethod: "keypair" } };
const mockFieldShown = (config: { label: string }, field: string, connection: Record<string, unknown>): boolean => {
  const type = config.label.toLowerCase();
  const condition = MOCK_SHOWN_WHEN[type]?.[field];
  if (condition === undefined) return true;
  return String(connection[condition.field] ?? MOCK_FIRST_OPTIONS[type]?.[condition.field]) === condition.equals;
};

// Where the four engines with a placeable field draw it, as in the real table: the dialog's layout reads it, and the
// hook opens the Advanced accordion for a loaded or imported value of a field placed there.
const MOCK_PLACEMENT: Record<string, Record<string, "open" | "advanced">> = {
  oracle: { serviceName: "advanced" },
  mssql: { instanceName: "advanced" },
  cassandra: { localDataCenter: "open" },
  mongodb: { authSource: "open" },
};

mock.module("@/lib/db-ui-config", () => ({
  // The form the hook reads for an engine, from the catalog it is rendered in; the mock answers by type alone.
  engineConnectionForm: (_catalog: ClientCatalog, type: string) => ({
    ...(MOCK_SHOWN_WHEN[type] ? { fieldShownWhen: MOCK_SHOWN_WHEN[type] } : {}),
    ...(MOCK_PLACEMENT[type] ? { fieldPlacement: MOCK_PLACEMENT[type] } : {}),
    label: type.charAt(0).toUpperCase() + type.slice(1),
    icon: "Database",
    color: "#000",
    defaultPort: DEFAULT_PORTS[type] ?? "5432",
    // Mirrors the real config: Snowflake's Account opens empty when it is chosen after another engine, and its Sign-in
    // select offers no None choice, so a new form starts at its declared absent value.
    ...(type === "snowflake"
      ? {
          defaultHost: "",
          fieldOptions: {
            authMethod: [
              { value: "keypair", label: "Key pair" },
              { value: "pat", label: "Programmatic access token" },
            ],
          },
          fieldDefaults: { authMethod: "keypair" },
        }
      : {}),
    // Mirrors the real config: the URI-addressed providers offer the toggle.
    showConnectionStringToggle: type === "mongodb" || type === "couchbase",
    // Mirrors the real config: the file-addressed engines take a path and nothing
    // else. A mock that gave every type the full network field set would hide what
    // the editor does to a SQLite or LibreDB connection, which is exactly where it
    // went wrong.
    connectionFields: mockFields(type),
    // Mirrors the real config: BigQuery and Firestore declare no TLS mode, so the dialog offers no SSL panel.
    ...(type === "bigquery" || type === "firestore"
      ? { showSslPanel: false, tlsModes: [] }
      : { tlsModes: ["disable", "require", "verify-system", "verify-ca", "verify-full"] }),
  }),
  takesConnectionField: (type: string, field: string) => mockFields(type).includes(field),
  connectionFieldRefusal: mockFieldRefusal,
  connectionFieldShown: mockFieldShown,
  // The real rule: the tunnel grant of the engine's entry in the catalog the hook hands it (FND-2 slice 5). Each catalog
  // the hook hands it is recorded, so a test can hold that the hook reads the catalog it is rendered in.
  offersSshTunnel: (catalog: ClientCatalog, type: string) => {
    sshTunnelCatalogs.push(catalog);
    return catalog.engines.find((engine) => engine.id === type)?.grants.sshTunnel === null;
  },
}));

import { CONNECTION_FORM_DEFAULTS, readOnlyControl, useConnectionForm } from "@/hooks/use-connection-form";
import { resolveAgentRunConnectionId } from "@/hooks/use-connection-payload";
import { ENVIRONMENT_LABELS, type DatabaseConnection, type DatabaseType } from "@/lib/types";
import {
  SNOWFLAKE_PASTE_SENTENCES,
  DATABEND_DSN_CAUTIONS,
  DATABEND_DSN_REFUSALS,
  DATABEND_SSLMODE_NOTICES,
  databendNotAppliedNotice,
} from "@/lib/connection-string-parser";
import { SHIPPED_DATABASE_TYPES } from "@/lib/db/compatibility";
import { providerCacheKey } from "@/lib/db/provider-cache-key";
import { CONNECTION_FORM } from "@/lib/db/connection-form";
import { inPickerOrder } from "@/lib/catalog/engine-order";
import { pasteFormatsText } from "@/lib/connection-paste-formats";
import { BODY_CONNECTION_FIELDS, initialFieldValues } from "@/lib/db/connection-fields";
import { legacyRegisterTable } from "../helpers/legacy-register";

const writeReach = legacyRegisterTable("writeReach");

// =============================================================================
// useConnectionForm Tests
// =============================================================================
describe("useConnectionForm", () => {
  const defaultProps = {
    isOpen: true,
    onClose: mock(() => {}),
    onConnect: mock(() => {}),
    editConnection: null as DatabaseConnection | null,
  };

  beforeEach(() => {
    defaultProps.onClose.mockClear();
    defaultProps.onConnect.mockClear();
    mockToastSuccess.mockClear();
    mockToastError.mockClear();
  });

  afterEach(() => {
    restoreGlobalFetch();
  });

  // ── Default State ──────────────────────────────────────────────────────────

  test("whitespace-only query timeout keeps the provider default", async () => {
    const onConnect = mock((_connection: DatabaseConnection) => {});
    const { result } = renderHook(() =>
      useConnectionForm({ ...defaultProps, onConnect, onTestConnection: async () => ({ success: true }) }),
    );
    act(() => result.current.setType("postgres"));
    act(() => result.current.setQueryTimeout("   "));
    await act(async () => {
      await result.current.handleConnect();
    });
    expect(onConnect).toHaveBeenCalledTimes(1);
    expect(onConnect.mock.calls[0][0].queryTimeout).toBeUndefined();
  });

  test("query timeout is optional and saved in milliseconds", async () => {
    const onConnect = mock((_connection: DatabaseConnection) => {});
    const onTestConnection = mock(async () => ({ success: true }));
    const { result } = renderHook(() => useConnectionForm({ ...defaultProps, onConnect, onTestConnection }));
    act(() => result.current.setType("postgres"));
    expect(result.current.queryTimeout).toBe("");
    await act(async () => {
      await result.current.handleConnect();
    });
    expect(onConnect.mock.calls[0][0].queryTimeout).toBeUndefined();
    // The save reset the form, which names no engine again.
    act(() => result.current.setType("postgres"));
    act(() => result.current.setQueryTimeout("120000"));
    await act(async () => {
      await result.current.handleConnect();
    });
    expect(onConnect.mock.calls[1][0].queryTimeout).toBe(120000);
    expect(result.current.queryTimeout).toBe("");
  });

  const POSTGRES_CONN: DatabaseConnection = {
    id: "conn-base",
    name: "Base",
    type: "postgres",
    host: "db.internal",
    port: 5432,
    database: "app",
    user: "app",
    createdAt: new Date(),
  };

  test("Db2's consent to a cleartext password is written only while it is ticked with no TLS, and reopens (#786)", async () => {
    const onConnect = mock((_connection: DatabaseConnection) => {});
    const editConnection: DatabaseConnection = {
      id: "warehouse",
      name: "Warehouse",
      type: "db2",
      host: "db2.internal",
      port: 50000,
      user: "db2inst1",
      password: "secret",
      database: "TESTDB",
      createdAt: new Date(),
      allowInsecureAuth: true,
    };
    const { result, rerender } = renderHook(
      ({ connection }) =>
        useConnectionForm({
          ...defaultProps,
          editConnection: connection,
          onConnect,
          onTestConnection: async () => ({ success: true }),
        }),
      { initialProps: { connection: editConnection } },
    );
    expect(result.current.allowInsecureAuth).toBe(true);
    await act(async () => {
      await result.current.handleConnect();
    });
    expect(onConnect.mock.calls[0][0].allowInsecureAuth).toBe(true);

    // A TLS mode makes the consent moot, and it is not sent.
    act(() => result.current.setSSLMode("verify-full"));
    await act(async () => {
      await result.current.handleConnect();
    });
    expect(onConnect.mock.calls[1][0]).not.toHaveProperty("allowInsecureAuth");

    // Unticked, it is cleared, and a connection that never consented reopens unticked.
    act(() => {
      result.current.setSSLMode("disable");
      result.current.setAllowInsecureAuth(false);
    });
    await act(async () => {
      await result.current.handleConnect();
    });
    expect(onConnect.mock.calls[2][0]).not.toHaveProperty("allowInsecureAuth");
    rerender({ connection: { ...editConnection, allowInsecureAuth: undefined } });
    expect(result.current.allowInsecureAuth).toBe(false);
  });

  test("reopens a saved timeout and clearing it restores the default", async () => {
    const onConnect = mock((_connection: DatabaseConnection) => {});
    const editConnection: DatabaseConnection = {
      id: "timeout",
      name: "Reporting",
      type: "postgres",
      createdAt: new Date(),
      queryTimeout: 120000,
    };
    const { result, rerender } = renderHook(
      ({ connection }) =>
        useConnectionForm({
          ...defaultProps,
          editConnection: connection,
          onConnect,
          onTestConnection: async () => ({ success: true }),
        }),
      { initialProps: { connection: editConnection } },
    );
    expect(result.current.queryTimeout).toBe("120000");
    act(() => result.current.setQueryTimeout(""));
    await act(async () => {
      await result.current.handleConnect();
    });
    expect(onConnect.mock.calls[0][0].queryTimeout).toBeUndefined();
    rerender({ connection: { ...editConnection, queryTimeout: 5000 } });
    expect(result.current.queryTimeout).toBe("5000");
    rerender({ connection: { ...editConnection, queryTimeout: undefined } });
    expect(result.current.queryTimeout).toBe("");
  });

  test("closing a new connection resets its timeout", () => {
    const { result, rerender } = renderHook(({ isOpen }) => useConnectionForm({ ...defaultProps, isOpen }), {
      initialProps: { isOpen: true },
    });
    act(() => result.current.setQueryTimeout("5000"));
    rerender({ isOpen: false });
    expect(result.current.queryTimeout).toBe("");
  });

  test.each(["0", "-1", "1.5", "abc", "Infinity", "2147483648"])(
    "rejects invalid timeout %s before testing or saving",
    async (value) => {
      const onConnect = mock(() => {});
      const onTestConnection = mock(async () => ({ success: true }));
      const { result } = renderHook(() => useConnectionForm({ ...defaultProps, onConnect, onTestConnection }));
      act(() => result.current.setQueryTimeout(value));
      await act(async () => {
        await result.current.handleTestConnection();
      });
      expect(result.current.testResult?.message).toMatch(/Query timeout must be a whole number/);
      await act(async () => {
        await result.current.handleConnect();
      });
      expect(result.current.testResult?.tone).toBe("error");
      expect(onTestConnection).not.toHaveBeenCalled();
      expect(onConnect).not.toHaveBeenCalled();
    },
  );

  test("a new connection names no engine: no type, the host box's default, no port", () => {
    const { result } = renderHook(() => useConnectionForm(defaultProps));

    expect(result.current.type).toBeNull();
    expect(result.current.host).toBe("localhost");
    expect(result.current.port).toBe("");
    expect(CONNECTION_FORM_DEFAULTS.type).toBeNull();
    expect(CONNECTION_FORM_DEFAULTS.port).toBe("");
    // With no engine there is no read-only control to draw and no credential to warn about.
    expect(result.current.readOnlyControl).toBe("none");
    expect(result.current.credentialWarning).toBeUndefined();
  });

  test("closing a new connection names no engine again", () => {
    const { result, rerender } = renderHook((props: typeof defaultProps) => useConnectionForm(props), {
      initialProps: defaultProps,
    });
    act(() => result.current.setType("postgres"));
    expect(result.current.type).toBe("postgres");
    expect(result.current.port).toBe("5432");

    rerender({ ...defaultProps, isOpen: false });
    rerender(defaultProps);

    expect(result.current.type).toBeNull();
    expect(result.current.port).toBe("");
  });

  test("an action that reads the engine refuses by name while none is chosen", async () => {
    const refusal = "No engine is chosen: the connection dialog draws this only once the person chooses an engine.";
    const { result } = renderHook(() => useConnectionForm(defaultProps));

    // Test Connection validates the Host box first, which reads the engine, and then builds the connection.
    let tested: unknown = null;
    await act(async () => {
      tested = await result.current.handleTestConnection().then(
        () => null,
        (error: unknown) => error,
      );
    });
    expect((tested as Error).message).toBe(refusal);
    expect(() => result.current.setFieldValue("user", "reader")).toThrow(refusal);
    expect(() => result.current.takeHostAddress("http://db.example.test:8123")).toThrow(refusal);
    expect(() => result.current.settleHost()).toThrow(refusal);
    expect(() => result.current.applyImported({ name: "staging", fields: {}, notices: [] })).toThrow(refusal);
    expect(result.current.type).toBeNull();
  });

  test("a paste with no engine chosen chooses the engine it names, and a refused one keeps none", () => {
    const { result } = renderHook(() => useConnectionForm(defaultProps));

    act(() => result.current.setPasteInput("postgres://reader@db.example.test:6543/sales"));
    act(() => result.current.handlePasteConnectionString());
    expect(result.current.type).toBe("postgres");
    expect(result.current.host).toBe("db.example.test");
    expect(result.current.port).toBe("6543");

    const fresh = renderHook(() => useConnectionForm(defaultProps));
    act(() => fresh.result.current.setPasteInput("databend+flight://db.example.test:8900/sales"));
    act(() => fresh.result.current.handlePasteConnectionString());
    expect(fresh.result.current.type).toBeNull();
    expect(fresh.result.current.testResult?.tone).toBe("error");
  });

  test("an unparseable paste names the catalog's formats", () => {
    const { result } = renderHook(() => useConnectionForm(defaultProps));

    act(() => result.current.setPasteInput("not a connection string"));
    act(() => result.current.handlePasteConnectionString());

    expect(result.current.testResult?.message).toBe(
      `Could not parse connection string. Supported formats: ${pasteFormatsText(bundledClientCatalog().engines)}`,
    );
    expect(result.current.pasteFormats).toBe(pasteFormatsText(bundledClientCatalog().engines));
  });

  // ── setType Changes Database Type ──────────────────────────────────────────

  test("setType changes database type", () => {
    const { result } = renderHook(() => useConnectionForm(defaultProps));

    act(() => {
      result.current.setType("mysql");
    });

    expect(result.current.type).toBe("mysql");
  });

  // ── Populate from editConnection ───────────────────────────────────────────

  test("populates form from editConnection on mount", () => {
    const editConn: DatabaseConnection = {
      id: "edit-1",
      name: "My PG",
      type: "postgres",
      host: "db.example.com",
      port: 5432,
      user: "pgadmin",
      password: "pgpass",
      database: "mydb",
      createdAt: new Date(),
      environment: "staging",
    };

    const { result } = renderHook(() => useConnectionForm({ ...defaultProps, editConnection: editConn }));

    expect(result.current.type).toBe("postgres");
    expect(result.current.name).toBe("My PG");
    expect(result.current.host).toBe("db.example.com");
    expect(result.current.port).toBe("5432");
    expect(result.current.user).toBe("pgadmin");
    expect(result.current.password).toBe("pgpass");
    expect(result.current.database).toBe("mydb");
    expect(result.current.environment).toBe("staging");
  });

  // ── The edit target is applied before the first commit ────────────────────

  /**
   * The population happens DURING the render that first sees `editConnection`, not
   * in an effect afterwards. The difference is invisible to a test that reads
   * `result.current` (React Testing Library has already flushed the effects by
   * then), so this one snapshots the values as of the first commit: with an effect
   * they are the new connection's defaults, and the user sees a frame of them.
   */
  test("applies the edit target in the first committed render", () => {
    const editConn: DatabaseConnection = {
      id: "edit-first-commit",
      name: "Committed First",
      type: "mysql",
      host: "db.first-commit.example",
      port: 3306,
      createdAt: new Date(),
    };

    const firstCommit: { type?: string | null; host?: string; name?: string } = {};

    renderHook(() => {
      const form = useConnectionForm({ ...defaultProps, editConnection: editConn });
      const recorded = useRef(false);
      // The guard, not an empty dependency array, is what pins this to the FIRST
      // commit: the effect is allowed to re-run when the values change, but only the
      // first reading is kept — which is exactly what an effect-based population
      // would have got wrong, by committing the defaults before repopulating.
      useEffect(() => {
        if (recorded.current) return;
        recorded.current = true;
        firstCommit.type = form.type;
        firstCommit.host = form.host;
        firstCommit.name = form.name;
      }, [form.type, form.host, form.name]);
      return form;
    });

    expect(firstCommit.type).toBe("mysql");
    expect(firstCommit.host).toBe("db.first-commit.example");
    expect(firstCommit.name).toBe("Committed First");
  });

  // ── Reset form when modal closes ──────────────────────────────────────────

  test("resets form when modal closes (isOpen false)", () => {
    const { result, rerender } = renderHook((props) => useConnectionForm(props), {
      initialProps: { ...defaultProps, isOpen: true },
    });
    act(() => result.current.setType("postgres"));

    // Set some form state
    act(() => {
      result.current.setName("TestConn");
      result.current.setUser("testuser");
      result.current.setPassword("pass123");
      result.current.setDatabase("testdb");
    });

    expect(result.current.name).toBe("TestConn");

    // Close the modal
    rerender({ ...defaultProps, isOpen: false });

    expect(result.current.name).toBe("");
    expect(result.current.user).toBe("");
    expect(result.current.password).toBe("");
    expect(result.current.database).toBe("");
    expect(result.current.type).toBeNull();
    expect(result.current.host).toBe("localhost");
    expect(result.current.port).toBe("");
  });

  /**
   * The TLS, SSH, environment and Advanced fields are connection-scoped like the
   * credentials above (#1125): a leftover CA certificate or client key is sent with the
   * next connection's test and saved onto it, and a leftover tunnel routes the next
   * connection through the previous one's bastion.
   */
  test("closing a new connection resets its TLS, SSH, environment and Advanced fields", () => {
    const { result, rerender } = renderHook((props) => useConnectionForm(props), {
      initialProps: { ...defaultProps, isOpen: true },
    });
    act(() => result.current.setType("postgres"));

    act(() => {
      result.current.setShowSSL(true);
      result.current.setSSLMode("verify-full");
      result.current.setCaCert("-----BEGIN CERTIFICATE-----ca");
      result.current.setClientCert("-----BEGIN CERTIFICATE-----client");
      // Opaque on purpose: a "BEGIN PRIVATE KEY" literal trips the Secret Scan.
      result.current.setClientKey("client-key-pem");
      result.current.setShowSSH(true);
      result.current.setSSHEnabled(true);
      result.current.setSSHHost("bastion.example.com");
      result.current.setSSHPort("2222");
      result.current.setSSHUsername("tunneluser");
      result.current.setSSHAuthMethod("privateKey");
      result.current.setSSHPassword("tunnel-secret");
      result.current.setSSHPrivateKey("-----BEGIN OPENSSH PRIVATE KEY-----");
      result.current.setSSHPassphrase("key-passphrase");
      result.current.setEnvironment("production");
      result.current.setShowAdvanced(true);
      result.current.setServiceName("ORCLPDB1");
      result.current.setInstanceName("SQLEXPRESS");
    });

    rerender({ ...defaultProps, isOpen: false });
    rerender({ ...defaultProps, isOpen: true });

    expect(result.current.showSSL).toBe(false);
    expect(result.current.sslMode).toBe("disable");
    expect(result.current.caCert).toBe("");
    expect(result.current.clientCert).toBe("");
    expect(result.current.clientKey).toBe("");
    expect(result.current.showSSH).toBe(false);
    expect(result.current.sshEnabled).toBe(false);
    expect(result.current.sshHost).toBe("");
    expect(result.current.sshPort).toBe("22");
    expect(result.current.sshUsername).toBe("");
    expect(result.current.sshAuthMethod).toBe("password");
    expect(result.current.sshPassword).toBe("");
    expect(result.current.sshPrivateKey).toBe("");
    expect(result.current.sshPassphrase).toBe("");
    expect(result.current.environment).toBe("other");
    expect(result.current.showAdvanced).toBe(false);
    expect(result.current.serviceName).toBe("");
    expect(result.current.instanceName).toBe("");
  });

  test("the next test-connection request after a closed TLS and SSH connection carries neither", async () => {
    const fetchMock = mockGlobalFetch({
      "/api/db/test-connection": { ok: true, json: { success: true, latency: 5 } },
    });
    const { result, rerender } = renderHook((props) => useConnectionForm(props), {
      initialProps: { ...defaultProps, isOpen: true },
    });
    act(() => result.current.setType("postgres"));

    act(() => {
      result.current.setSSLMode("verify-full");
      result.current.setCaCert("-----BEGIN CERTIFICATE-----ca");
      result.current.setSSHEnabled(true);
      result.current.setSSHHost("bastion.example.com");
      result.current.setSSHUsername("tunneluser");
      result.current.setSSHPassword("tunnel-secret");
    });

    rerender({ ...defaultProps, isOpen: false });
    rerender({ ...defaultProps, isOpen: true });
    // The reopened dialog names no engine: the next connection is PostgreSQL's again.
    act(() => result.current.setType("postgres"));

    await act(async () => {
      await result.current.handleTestConnection();
    });

    const [body] = testConnectionBodies(fetchMock);
    expect("ssl" in body).toBe(false);
    expect("sshTunnel" in body).toBe(false);
  });

  /**
   * Every field in the defaults object is reset, not only the ones named above: the
   * object is what the reset iterates, so a field added to it is covered here without
   * another assertion.
   */
  test("closing a new connection puts every field of CONNECTION_FORM_DEFAULTS back to its default", () => {
    const { result, rerender } = renderHook((props) => useConnectionForm(props), {
      initialProps: { ...defaultProps, isOpen: true },
    });
    act(() => result.current.setType("postgres"));
    const setterFor = (key: string) =>
      Object.entries(result.current).find(([name]) => name.toLowerCase() === `set${key}`.toLowerCase())?.[1] as
        | ((value: unknown) => void)
        | undefined;

    const changed: Record<string, unknown> = {
      type: "mysql",
      port: "3306",
      host: "db.example.com",
      mongoConnectionMode: "connectionString",
      sslMode: "require",
      sshAuthMethod: "privateKey",
      sshPort: "2222",
      environment: "staging",
      saslMechanism: "PLAIN",
    };
    act(() => {
      for (const [key, fallback] of Object.entries(CONNECTION_FORM_DEFAULTS)) {
        const setter = setterFor(key);
        expect(setter).toBeDefined();
        const value = key in changed ? changed[key] : typeof fallback === "boolean" ? !fallback : `${key}-leftover`;
        setter?.(value);
      }
    });
    for (const key of Object.keys(CONNECTION_FORM_DEFAULTS)) {
      expect(result.current[key as keyof typeof result.current]).not.toEqual(
        CONNECTION_FORM_DEFAULTS[key as keyof typeof CONNECTION_FORM_DEFAULTS],
      );
    }

    rerender({ ...defaultProps, isOpen: false });

    for (const [key, value] of Object.entries(CONNECTION_FORM_DEFAULTS)) {
      expect({ key, value: result.current[key as keyof typeof result.current] }).toEqual({ key, value });
    }
  });

  describe("an edit target replaced by another without passing through null (#1156)", () => {
    const securedOracle: DatabaseConnection = {
      id: "ora-x",
      name: "Oracle X",
      type: "oracle",
      host: "ora.x",
      port: 1521,
      serviceName: "XPDB",
      createdAt: new Date(),
      ssl: {
        mode: "verify-full",
        caCert: "-----BEGIN CERTIFICATE-----ca",
        clientCert: "-----BEGIN CERTIFICATE-----client",
        clientKey: "client-key-pem",
      },
      sshTunnel: {
        enabled: true,
        host: "bastion.x",
        port: 2222,
        username: "tunneluser",
        authMethod: "privateKey",
        privateKey: "-----BEGIN OPENSSH PRIVATE KEY-----",
        passphrase: "key-passphrase",
      },
    };
    const plainPostgres: DatabaseConnection = {
      id: "pg-y",
      name: "Postgres Y",
      type: "postgres",
      host: "pg.y",
      port: 5432,
      createdAt: new Date(),
    };

    const expectPlainTarget = async (
      result: { current: ReturnType<typeof useConnectionForm> },
      onConnect: ReturnType<typeof mock>,
    ) => {
      expect(result.current.name).toBe("Postgres Y");
      for (const key of [
        "showSSL",
        "sslMode",
        "caCert",
        "clientCert",
        "clientKey",
        "showSSH",
        "sshEnabled",
        "sshHost",
        "sshPort",
        "sshUsername",
        "sshAuthMethod",
        "sshPassword",
        "sshPrivateKey",
        "sshPassphrase",
        "showAdvanced",
        "serviceName",
        "instanceName",
        "mongoConnectionMode",
      ] as const) {
        expect({ key, value: result.current[key] }).toEqual({ key, value: CONNECTION_FORM_DEFAULTS[key] });
      }

      await act(async () => {
        await result.current.handleConnect();
      });
      expect(onConnect).toHaveBeenCalledTimes(1);
      const saved = onConnect.mock.calls[0][0] as DatabaseConnection;
      expect(saved.ssl).toBeUndefined();
      expect(saved.sshTunnel).toBeUndefined();
      expect(saved.serviceName).toBeUndefined();
    };

    test("kept across the close", async () => {
      const onConnect = mock((_connection: DatabaseConnection) => {});
      const props = { ...defaultProps, onConnect, onTestConnection: async () => ({ success: true }) };
      const { result, rerender } = renderHook((p) => useConnectionForm(p), {
        initialProps: { ...props, isOpen: true, editConnection: securedOracle },
      });
      expect(result.current.sshEnabled).toBe(true);
      rerender({ ...props, isOpen: false, editConnection: securedOracle });
      rerender({ ...props, isOpen: true, editConnection: plainPostgres });

      await expectPlainTarget(result, onConnect);
    });

    test("swapped while open", async () => {
      const onConnect = mock((_connection: DatabaseConnection) => {});
      const props = { ...defaultProps, onConnect, onTestConnection: async () => ({ success: true }) };
      const { result, rerender } = renderHook((p) => useConnectionForm(p), {
        initialProps: { ...props, isOpen: true, editConnection: securedOracle },
      });
      expect(result.current.sshEnabled).toBe(true);
      rerender({ ...props, isOpen: true, editConnection: plainPostgres });

      await expectPlainTarget(result, onConnect);
    });
  });

  /**
   * The save path needs a reset of its own (#1155). A host that keeps the dialog open
   * after a save never runs the close path, so the save itself has to leave the form
   * the way a close does: every connection-scoped field from
   * `CONNECTION_FORM_DEFAULTS`, through the same walk. The hand-kept list this
   * replaced cleared only the credentials, so the host, TLS, SSH tunnel and
   * environment of the connection just saved stayed in the dialog and reached the
   * next one's test and save.
   */
  test("saving a new connection with the dialog left open resets the form for the next one", async () => {
    mockGlobalFetch({
      "/api/db/test-connection": { ok: true, json: { success: true, latency: 5 } },
    });

    const onConnect = mock((_connection: DatabaseConnection) => {});
    const { result } = renderHook(() => useConnectionForm({ ...defaultProps, onConnect }));
    act(() => result.current.setType("postgres"));

    // Connection A carries the fields the old reset missed: a host, a verifying TLS
    // mode with a CA, a tunnel with a password, and an environment.
    act(() => {
      result.current.setName("A");
      result.current.setHost("db-a");
      result.current.setSSLMode("verify-full");
      result.current.setCaCert("-----BEGIN CERTIFICATE-----ca-a");
      result.current.setSSHEnabled(true);
      result.current.setSSHHost("bastion-a");
      result.current.setSSHPassword("tunnel-secret");
      result.current.setEnvironment("production");
    });
    await act(async () => {
      await result.current.handleConnect();
    });

    // Not vacuous: A really was saved with all of it, so the reset below has
    // something to clear.
    expect(onConnect).toHaveBeenCalledTimes(1);
    const first = onConnect.mock.calls[0][0];
    expect(first.name).toBe("A");
    expect(first.ssl?.mode).toBe("verify-full");
    expect(first.sshTunnel?.host).toBe("bastion-a");
    expect(first.environment).toBe("production");

    // The dialog stays open: `isOpen` belongs to the host, and a save is not a close.
    // Every connection-scoped field must be back at its default, as after a close.
    for (const [key, value] of Object.entries(CONNECTION_FORM_DEFAULTS)) {
      expect({ key, value: result.current[key as keyof typeof result.current] }).toEqual({ key, value });
    }

    // Connection B, typed into the same still-open dialog, must not reach the host
    // with A's certificates, tunnel or environment.
    act(() => result.current.setType("postgres"));
    act(() => {
      result.current.setName("B");
      result.current.setHost("db-b");
    });
    await act(async () => {
      await result.current.handleConnect();
    });

    expect(onConnect).toHaveBeenCalledTimes(2);
    const second = onConnect.mock.calls[1][0];
    expect(second.name).toBe("B");
    expect(second.host).toBe("db-b");
    expect(second.ssl).toBeUndefined();
    expect(second.sshTunnel).toBeUndefined();
    expect(second.environment).toBe("other");
  });

  /**
   * Edit mode keeps the target's fields (#1155). The dialog is still bound to the
   * connection just saved, so a save must not clear them: a half-cleared form would
   * save a credential-less connection on the next click. The close path leaves an edit
   * target's state alone for the same reason.
   */
  test("saving an edit with the dialog left open keeps that connection's fields", async () => {
    const editConn: DatabaseConnection = {
      id: "edit-kept",
      name: "Kept",
      type: "postgres",
      host: "kept.example.com",
      port: 5432,
      user: "pgadmin",
      password: "pgpass",
      database: "keptdb",
      createdAt: new Date(),
      ssl: { mode: "verify-full", caCert: "-----BEGIN CERTIFICATE-----ca" },
      sshTunnel: {
        enabled: true,
        host: "bastion.kept",
        port: 22,
        username: "tunnel",
        authMethod: "password",
        password: "tunnel-secret",
      },
    };
    const onConnect = mock((_connection: DatabaseConnection) => {});
    const { result } = renderHook(() =>
      useConnectionForm({
        ...defaultProps,
        editConnection: editConn,
        onConnect,
        onTestConnection: async () => ({ success: true }),
      }),
    );

    await act(async () => {
      await result.current.handleConnect();
    });

    expect(onConnect).toHaveBeenCalledTimes(1);
    expect(result.current.name).toBe("Kept");
    expect(result.current.host).toBe("kept.example.com");
    expect(result.current.user).toBe("pgadmin");
    expect(result.current.sslMode).toBe("verify-full");
    expect(result.current.caCert).toContain("CERTIFICATE");
    expect(result.current.sshEnabled).toBe(true);
    expect(result.current.sshHost).toBe("bastion.kept");
    expect(result.current.sshPassword).toBe("tunnel-secret");
  });

  /**
   * The degraded-save acknowledgement belongs to the connection that was warned, not
   * to the dialog. A host that keeps the dialog open after A's save must warn about B
   * on its first click, the way closing the dialog does (#1155).
   */
  test("a new connection saved through the degraded offer does not carry the acknowledgement to the next one", async () => {
    mockGlobalFetch({
      "/api/db/test-connection": {
        ok: true,
        json: {
          success: true,
          degraded: true,
          message: "Connected, but this server answered no health data: Keyspace system_views does not exist",
        },
      },
    });
    const onConnect = mock((_connection: DatabaseConnection) => {});
    const { result } = renderHook(() => useConnectionForm({ ...defaultProps, onConnect }));
    act(() => result.current.setType("postgres"));

    await act(async () => {
      await result.current.handleConnect();
    });
    expect(onConnect).not.toHaveBeenCalled();

    act(() => result.current.setName("A"));
    await act(async () => {
      await result.current.handleConnect();
    });
    expect(onConnect).toHaveBeenCalledTimes(1);

    act(() => result.current.setType("postgres"));
    act(() => result.current.setName("B"));
    await act(async () => {
      await result.current.handleConnect();
    });

    expect(onConnect).toHaveBeenCalledTimes(1);
    expect(result.current.testResult?.tone).toBe("warning");
    expect(result.current.testResult?.message).toContain("again");
  });

  /**
   * A dialog can mount already closed with an edit target — the shell renders this hook
   * whether or not the dialog is on screen — and that mount must apply the target, in
   * the first committed render, exactly as the open one does.
   *
   * The first-commit reading is the whole point: a plain `result.current` check passes
   * against the effect-based population too (React Testing Library has flushed the
   * effects by then), so it would pin nothing. Reading the first commit is what
   * separates the two — with the population in an effect, this mount commits the
   * postgres/localhost defaults first, the same frame of wrong values the open dialog
   * was fixed for.
   */
  test("a dialog mounted closed with an edit target applies it in the first committed render", () => {
    const editConn: DatabaseConnection = {
      id: "edit-closed",
      name: "Closed But Editing",
      type: "mysql",
      host: "closed.example.com",
      port: 3306,
      database: "closeddb",
      createdAt: new Date(),
    };

    const firstCommit: { name?: string; host?: string; database?: string } = {};

    const { result } = renderHook(() => {
      const form = useConnectionForm({ ...defaultProps, isOpen: false, editConnection: editConn });
      const recorded = useRef(false);
      useEffect(() => {
        if (recorded.current) return;
        recorded.current = true;
        firstCommit.name = form.name;
        firstCommit.host = form.host;
        firstCommit.database = form.database;
      }, [form.name, form.host, form.database]);
      return form;
    });

    expect(firstCommit.name).toBe("Closed But Editing");
    expect(firstCommit.host).toBe("closed.example.com");
    expect(firstCommit.database).toBe("closeddb");
    expect(result.current.name).toBe("Closed But Editing");
  });

  /**
   * The other half of the reset's guard, now that the edit target's absence is itself a
   * trigger: closing the dialog on a connection that is STILL being edited must leave
   * its fields alone. The trigger fires on that transition too, and only the guard
   * stops it from blanking the connection the dialog will reopen on.
   */
  test("closing the dialog while the edit target remains keeps that connection's fields", () => {
    const editConn: DatabaseConnection = {
      id: "edit-still-open",
      name: "Still Editing",
      type: "postgres",
      host: "still.example.com",
      port: 5432,
      user: "pgadmin",
      password: "pgpass",
      database: "stilldb",
      createdAt: new Date(),
    };

    const { result, rerender } = renderHook((props) => useConnectionForm(props), {
      initialProps: { ...defaultProps, isOpen: true, editConnection: editConn },
    });

    rerender({ ...defaultProps, isOpen: false, editConnection: editConn });

    expect(result.current.name).toBe("Still Editing");
    expect(result.current.user).toBe("pgadmin");
    expect(result.current.password).toBe("pgpass");
    expect(result.current.database).toBe("stilldb");
    expect(result.current.host).toBe("still.example.com");
  });

  /**
   * The credentials of the connection last edited must not open the NEXT dialog.
   *
   * `Studio.tsx` happens to clear `editConnection` and `isOpen` in the same handler
   * today, so `isOpen` co-changes and the close transition does the clearing — but a
   * caller that drops the edit target on its own is not doing anything wrong, and the
   * price of the hook not covering it is another connection's user, password and
   * database sitting in the Add-Connection dialog when it opens.
   */
  test("dropping the edit target while closed clears the credentials before the dialog reopens", () => {
    const editConn: DatabaseConnection = {
      id: "edit-dropped",
      name: "Prod PG",
      type: "postgres",
      host: "prod.example.com",
      port: 5432,
      user: "pgadmin",
      password: "pgpass",
      database: "prod",
      createdAt: new Date(),
    };

    const { result, rerender } = renderHook((props) => useConnectionForm(props), {
      // Widened deliberately: the point of this test is the rerender that drops the
      // target, and inferring the initial props from `editConn` alone would type the
      // field as non-nullable.
      initialProps: { ...defaultProps, isOpen: false, editConnection: editConn as DatabaseConnection | null },
    });

    expect(result.current.user).toBe("pgadmin");
    expect(result.current.password).toBe("pgpass");

    // The edit target goes away while the dialog is still closed…
    rerender({ ...defaultProps, isOpen: false, editConnection: null });
    // …and only then does it open, as the Add-Connection dialog.
    rerender({ ...defaultProps, isOpen: true, editConnection: null });

    expect(result.current.name).toBe("");
    expect(result.current.user).toBe("");
    expect(result.current.password).toBe("");
    expect(result.current.database).toBe("");
    expect(result.current.host).toBe("localhost");
  });

  // ── handleTestConnection calls POST ────────────────────────────────────────

  test("handleTestConnection calls /api/db/test-connection POST", async () => {
    const fetchMock = mockGlobalFetch({
      "/api/db/test-connection": { ok: true, json: { success: true, latency: 42 } },
    });

    const { result } = renderHook(() => useConnectionForm(defaultProps));
    act(() => result.current.setType("postgres"));

    await act(async () => {
      await result.current.handleTestConnection();
    });

    const testCall = fetchMock.mock.calls.find(
      (call) => typeof call[0] === "string" && call[0].includes("/api/db/test-connection"),
    );
    expect(testCall).toBeDefined();
    expect(testCall![1]).toMatchObject({ method: "POST" });
  });

  // ── handleTestConnection sets testResult on success ────────────────────────

  test("handleTestConnection sets testResult on success", async () => {
    mockGlobalFetch({
      "/api/db/test-connection": { ok: true, json: { success: true, latency: 25 } },
    });

    const { result } = renderHook(() => useConnectionForm(defaultProps));
    act(() => result.current.setType("postgres"));

    await act(async () => {
      await result.current.handleTestConnection();
    });

    expect(result.current.testResult).not.toBeNull();
    expect(result.current.testResult!.tone).toBe("success");
    expect(result.current.testResult!.message).toContain("Connected successfully");
    expect(result.current.testResult!.latency).toBe(25);
  });

  // ── handleTestConnection sets error on failure ─────────────────────────────

  test("handleTestConnection sets error on failure", async () => {
    mockGlobalFetch({
      "/api/db/test-connection": { ok: true, json: { success: false, error: "Connection refused" } },
    });

    const { result } = renderHook(() => useConnectionForm(defaultProps));
    act(() => result.current.setType("postgres"));

    await act(async () => {
      await result.current.handleTestConnection();
    });

    expect(result.current.testResult).not.toBeNull();
    expect(result.current.testResult!.tone).toBe("error");
    expect(result.current.testResult!.message).toBe("Connection refused");
  });

  /*
    An edit must not silently drop what this form does not show.

    The editor rebuilds the connection from its own fields, so anything it has no
    input for used to vanish on save. Three of those matter, and none of them
    announced itself: `seedId`/`managed` are a seed copy's provenance, and losing
    them made the connection stop matching its seed — the merge on the next load
    then re-created the seed copy over the top, discarding the user's edit
    entirely, and the agent rail refused a connection it had accepted a moment
    before. `agentUser`/`agentPassword` are the least-privilege execution profile
    (#328), so dropping them silently downgrades an agent run to the connection's
    main credentials. `group` is just lost.
  */
  test("editing a connection preserves the fields the form does not manage", async () => {
    mockGlobalFetch({
      "/api/db/test-connection": { ok: true, json: { success: true, latency: 10 } },
    });

    const seedCopy: DatabaseConnection = {
      id: "seed:sample",
      seedId: "sample",
      managed: false,
      group: "samples",
      agentUser: "agent_ro",
      agentPassword: "agent_pw",
      name: "Sample",
      type: "postgres",
      host: "db.example.com",
      port: 5432,
      user: "pgadmin",
      password: "pgpass",
      database: "mydb",
      createdAt: new Date(0),
    };

    const onConnect = mock(() => {});
    const { result } = renderHook(() => useConnectionForm({ ...defaultProps, editConnection: seedCopy, onConnect }));

    // A presentation-only edit: the one the rail promises stays startable.
    act(() => {
      result.current.setName("My Sample");
    });

    await act(async () => {
      await result.current.handleConnect();
    });

    const saved = (onConnect.mock.calls as unknown[][])[0][0] as DatabaseConnection;
    expect(saved.name).toBe("My Sample");
    expect(saved.seedId).toBe("sample");
    expect(saved.managed).toBe(false);
    expect(saved.group).toBe("samples");
    expect(saved.agentUser).toBe("agent_ro");
    expect(saved.agentPassword).toBe("agent_pw");

    // The two sides, joined across the path a user actually takes. The rail promises
    // that a presentation-only edit stays startable; asserting the preserved fields
    // alone would not have caught this, because the earlier eligibility tests built
    // their "edited" copy by hand rather than through the editor that produces it.
    const served = { ...seedCopy, createdAt: seedCopy.createdAt.toISOString() };
    expect(resolveAgentRunConnectionId(saved, { loaded: true, seeds: [served] })).toEqual({ id: "seed:sample" });
  });

  // Read roots never reach the browser, so they decide nothing here: the run resolves the seed's own roots on the
  // server, and an editable copy without them is still the seed.
  test("an OPC UA seed's editable copy without read roots stays eligible", () => {
    const copy = {
      id: "seed:plant",
      name: "Plant",
      type: "opcua",
      host: "opc.tcp://plc.ornek.net:4840/",
      seedId: "plant",
      managed: false,
      createdAt: new Date(),
    } as DatabaseConnection;
    const served = { ...copy, agentReadRoots: ["nsu=urn:plant;s=Line1"], createdAt: copy.createdAt.toISOString() };
    expect(resolveAgentRunConnectionId(copy, { loaded: true, seeds: [served] })).toEqual({ id: "seed:plant" });
  });

  // The policy URI and the client certificate and key paths never reach the browser either, so they decide nothing
  // here: an editable copy saved while the managed list still carried them is still the seed, and the run resolves the
  // seed's own fields on the server.
  test("an OPC UA seed's editable copy that still carries its policy URI and client identity paths stays eligible", () => {
    const served = {
      id: "seed:plant",
      name: "Plant",
      type: "opcua",
      host: "opc.tcp://plc.ornek.net:4840/",
      seedId: "plant",
      managed: false,
      createdAt: new Date().toISOString(),
    } as const;
    const copy = {
      ...served,
      securityPolicyUri: "http://opcfoundation.org/UA/SecurityPolicy#Basic256Sha256",
      clientCertificatePath: "/run/secrets/client.pem",
      clientPrivateKeyPath: "/run/secrets/client.key",
      createdAt: new Date(served.createdAt),
    } as DatabaseConnection;
    expect(resolveAgentRunConnectionId(copy, { loaded: true, seeds: [served] })).toEqual({ id: "seed:plant" });
  });

  /*
    A file-addressed engine takes a path and nothing else, and the editor shows it
    nothing else — but it used to write `host: "localhost"`, an empty user and
    password, and a `port` parsed from an empty string anyway. Harmless-looking, and
    it is what actually broke the two connections a default deployment ships: the
    seed descriptor has no host, so a copy the editor had touched no longer matched
    it, and a rename made the rail refuse the sample it had just accepted.

    Both built-in samples are file-addressed, so this is the case that matters, and
    the earlier eligibility tests used a postgres connection whose fields survive the
    round trip unchanged — which is why they passed while the real thing did not.
  */
  test("editing a file-addressed connection does not invent transport fields it never showed", async () => {
    mockGlobalFetch({
      "/api/db/test-connection": { ok: true, json: { success: true, latency: 10 } },
    });

    // A planted engine that opens a local file: its one field is the database, it states no default and no TLS mode,
    // and its record refuses a tunnel.
    const FILE_ENGINE = "acmefileform";
    const catalog = plantedClientCatalog([FILE_ENGINE], [], {
      [FILE_ENGINE]: (engine) => {
        const connection = engine.connection as Record<string, unknown>;
        connection.fields = ["database"];
        connection.defaults = {};
        connection.opensLocalFile = true;
        connection.tls = { modes: [] };
        connection.sshTunnel = {
          offered: false,
          refusal: "This engine opens a file, so there is no address to forward.",
        };
        const dialog = connection.dialog as Record<string, unknown>;
        dialog.labels = [];
        dialog.hints = [];
        dialog.placeholders = [];
      },
    }).client;
    const fileSeed: DatabaseConnection = {
      id: "seed:file-sample",
      seedId: "file-sample",
      managed: false,
      name: "Sample (Employees)",
      type: FILE_ENGINE as DatabaseType,
      database: "data/sample-employees.db",
      createdAt: new Date(0),
    };

    const onConnect = mock(() => {});
    const { result } = renderHook(() => useConnectionForm({ ...defaultProps, editConnection: fileSeed, onConnect }), {
      catalog,
    });

    act(() => {
      result.current.setName("My Employees");
    });

    await act(async () => {
      await result.current.handleConnect();
    });

    const saved = (onConnect.mock.calls as unknown[][])[0][0] as DatabaseConnection;
    expect(saved.name).toBe("My Employees");
    expect(saved.database).toBe("data/sample-employees.db");
    expect(saved.host).toBeUndefined();
    expect(saved.port).toBeUndefined();
    expect(saved.user).toBeUndefined();
    expect(saved.password).toBeUndefined();

    const served = { ...fileSeed, createdAt: fileSeed.createdAt.toISOString() };
    expect(resolveAgentRunConnectionId(saved, { loaded: true, seeds: [served] })).toEqual({
      id: "seed:file-sample",
    });
  });

  // Preserving must not resurrect what the user turned OFF: the form owns TLS and
  // the tunnel, so clearing them has to survive the save.
  test("editing a connection does not resurrect transport settings the user disabled", async () => {
    mockGlobalFetch({
      "/api/db/test-connection": { ok: true, json: { success: true, latency: 10 } },
    });

    const secured: DatabaseConnection = {
      id: "edit-2",
      name: "Secured",
      type: "postgres",
      host: "db.example.com",
      port: 5432,
      database: "mydb",
      createdAt: new Date(0),
      ssl: { mode: "require", rejectUnauthorized: true },
      sshTunnel: { enabled: true, host: "bastion", port: 22, username: "ops", authMethod: "password" },
    };

    const onConnect = mock(() => {});
    const { result } = renderHook(() => useConnectionForm({ ...defaultProps, editConnection: secured, onConnect }));

    act(() => {
      result.current.setSSLMode("disable");
      result.current.setSSHEnabled(false);
    });

    await act(async () => {
      await result.current.handleConnect();
    });

    const saved = (onConnect.mock.calls as unknown[][])[0][0] as DatabaseConnection;
    expect(saved.ssl).toBeUndefined();
    expect(saved.sshTunnel).toBeUndefined();
  });

  // ── handleConnect calls onConnect on successful test ───────────────────────

  test.each(["unchanged", "tls", "host", "port", "environment"])(
    "saving a copy preserves applicable connection settings: %s",
    async (changed) => {
      const source: DatabaseConnection = {
        id: "independent-copy",
        name: "Team (copy)",
        type: "postgres",
        host: "db.example.test",
        port: 5432,
        user: "fixture_user",
        password: "fixture_password",
        database: "app",
        createdAt: new Date(0),
        color: "#123456",
        environment: "development",
        group: "team",
        agentUser: "agent_ro",
        agentPassword: "fixture_agent",
        ssl: {
          mode: "require",
          rejectUnauthorized: true,
          caCert: "fixture-ca",
          clientCert: "fixture-cert",
          clientKey: "fixture-key",
        },
        sshTunnel: {
          enabled: true,
          host: "bastion.example.test",
          port: 22,
          username: "ops",
          authMethod: "password",
          password: "fixture_ssh",
          hostKeyFingerprint: "SHA256:fixture-host-fingerprint",
        },
      };
      const original = structuredClone(source);
      const onConnect = mock((_connection: DatabaseConnection) => {});
      const { result } = renderHook(() =>
        useConnectionForm({
          ...defaultProps,
          editConnection: source,
          onConnect,
          onTestConnection: async () => ({ success: true }),
        }),
      );
      act(() => {
        if (changed === "tls") result.current.setSSLMode("verify-full");
        if (changed === "host") result.current.setSSHHost("new-bastion.example.test");
        if (changed === "port") result.current.setSSHPort("2222");
        if (changed === "environment") result.current.setEnvironment("production");
      });
      await act(async () => {
        await result.current.handleConnect();
      });
      const saved = onConnect.mock.calls[0][0];
      expect(saved.ssl?.rejectUnauthorized).toBe(changed === "tls" ? undefined : true);
      expect(saved.sshTunnel?.hostKeyFingerprint).toBe(
        changed === "host" || changed === "port" ? undefined : source.sshTunnel?.hostKeyFingerprint,
      );
      if (changed === "unchanged") expect(saved).toEqual(source);
      if (changed === "environment") expect(saved.color).not.toBe(source.color);
      expect(source).toEqual(original);
    },
  );

  test("handleConnect calls onConnect on successful test", async () => {
    mockGlobalFetch({
      "/api/db/test-connection": { ok: true, json: { success: true, latency: 10 } },
    });

    const onConnect = mock(() => {});
    const { result } = renderHook(() => useConnectionForm({ ...defaultProps, onConnect }));
    act(() => result.current.setType("postgres"));

    // Set required fields for a valid connection
    act(() => {
      result.current.setName("TestConn");
      result.current.setHost("localhost");
      result.current.setPort("5432");
    });

    await act(async () => {
      await result.current.handleConnect();
    });

    expect(onConnect).toHaveBeenCalledTimes(1);
    const connArg = (onConnect.mock.calls as unknown[][])[0][0] as DatabaseConnection;
    expect(connArg.type).toBe("postgres");
    expect(connArg.host).toBe("localhost");
  });

  // ── handleConnect does not call onConnect on failed test ───────────────────

  test("handleConnect does not call onConnect on failed test", async () => {
    mockGlobalFetch({
      "/api/db/test-connection": { ok: true, json: { success: false, error: "Auth failed" } },
    });

    const onConnect = mock(() => {});
    const { result } = renderHook(() => useConnectionForm({ ...defaultProps, onConnect }));
    act(() => result.current.setType("postgres"));

    await act(async () => {
      await result.current.handleConnect();
    });

    expect(onConnect).not.toHaveBeenCalled();
    expect(result.current.testResult).not.toBeNull();
    expect(result.current.testResult!.tone).toBe("error");
  });

  /*
    ── A connectable server whose health surface does not answer ──

    `handleConnect` used to save only `if (result.success)`, and the route answered
    `success: false` whenever `provider.getHealth()` threw for ANY reason. That is one
    gate serving two different facts, and three published engines fell through it: on
    ScyllaDB the health read asked for Cassandra's `system_views` keyspace, which the
    build does not have (measured 2026-08-24: `Keyspace system_views does not exist`,
    code 8704), and StarRocks and SingleStore fail health for reasons of their own
    (the prepared-statement
    protocol, fixed 2026-08-24). All three connect and run statements fine, and none of them could be
    created in the dialog at all.

    A connection that `connect()`s is usable, so the route now separates the two facts
    and the save follows the connect. It is NOT silent: the first click reports what the
    server refused and saves nothing, and only a second click saves - which is why both
    arms are asserted here.
  */
  const DEGRADED_BODY = {
    success: true,
    degraded: true,
    message: "Connected, but this server answered no health data: Keyspace system_views does not exist",
  };

  test("a health surface that does not answer no longer refuses the save outright", async () => {
    mockGlobalFetch({ "/api/db/test-connection": { ok: true, json: DEGRADED_BODY } });

    const onConnect = mock(() => {});
    const { result } = renderHook(() => useConnectionForm({ ...defaultProps, onConnect }));
    act(() => result.current.setType("postgres"));

    await act(async () => {
      await result.current.handleConnect();
    });

    // Nothing saved yet - but the user is told what was found, in the server's words.
    // The sentence asks the user to click again, which is neither a success nor a
    // failure, so it renders neither (#498): the warning tone, not the green tick.
    expect(onConnect).not.toHaveBeenCalled();
    expect(result.current.testResult!.tone).toBe("warning");
    expect(result.current.testResult!.message).toContain("Keyspace system_views does not exist");
    expect(result.current.testResult!.message).toContain("again");

    await act(async () => {
      await result.current.handleConnect();
    });

    expect(onConnect).toHaveBeenCalledTimes(1);
  });

  test("the sentence names the button that is actually on screen", async () => {
    // The dialog renders "Save Changes" when editing and "Establish Connection" when
    // creating; telling the user to click a button that is not there is worse than
    // telling them to click none.
    mockGlobalFetch({ "/api/db/test-connection": { ok: true, json: DEGRADED_BODY } });

    const existing: DatabaseConnection = {
      id: "edit-degraded",
      name: "Scylla ring",
      type: "cassandra",
      host: "127.0.0.1",
      port: 9042,
      database: "probe",
      createdAt: new Date(0),
    };
    const { result } = renderHook(() => useConnectionForm({ ...defaultProps, editConnection: existing }));

    await act(async () => {
      await result.current.handleConnect();
    });

    expect(result.current.testResult!.message).toContain("Click Save Changes again");
  });

  test("a hard connect failure is still refused however many times it is clicked", async () => {
    // The distinction the fix rests on: `success: false` is a connection that does not
    // exist, and no number of clicks may save one.
    mockGlobalFetch({
      "/api/db/test-connection": { ok: true, json: { success: false, error: "ECONNREFUSED" } },
    });

    const onConnect = mock(() => {});
    const { result } = renderHook(() => useConnectionForm({ ...defaultProps, onConnect }));
    act(() => result.current.setType("postgres"));

    await act(async () => {
      await result.current.handleConnect();
    });
    await act(async () => {
      await result.current.handleConnect();
    });

    expect(onConnect).not.toHaveBeenCalled();
    expect(result.current.testResult!.tone).toBe("error");
  });

  test("Test Connection reports the degradation rather than a bare success", async () => {
    mockGlobalFetch({ "/api/db/test-connection": { ok: true, json: DEGRADED_BODY } });

    const { result } = renderHook(() => useConnectionForm(defaultProps));
    act(() => result.current.setType("postgres"));

    await act(async () => {
      await result.current.handleTestConnection();
    });

    // It connected, so this is not an error - but it is not a plain success either:
    // the sentence says what is missing instead of the "Connected successfully" that
    // hid it, so it gets the warning tone (#498).
    expect(result.current.testResult!.tone).toBe("warning");
    expect(result.current.testResult!.message).toContain("no health data");
  });

  test("closing the dialog withdraws the acknowledgement", async () => {
    // Otherwise a second connection typed into the same reopened dialog would be saved
    // on its first click, having reported nothing.
    mockGlobalFetch({ "/api/db/test-connection": { ok: true, json: DEGRADED_BODY } });

    const onConnect = mock(() => {});
    const { result, rerender } = renderHook(
      (props: { isOpen: boolean }) => useConnectionForm({ ...defaultProps, onConnect, isOpen: props.isOpen }),
      { initialProps: { isOpen: true } },
    );
    act(() => result.current.setType("postgres"));

    await act(async () => {
      await result.current.handleConnect();
    });
    expect(onConnect).not.toHaveBeenCalled();

    act(() => {
      rerender({ isOpen: false });
    });
    act(() => {
      rerender({ isOpen: true });
    });
    act(() => result.current.setType("postgres"));

    await act(async () => {
      await result.current.handleConnect();
    });

    expect(onConnect).not.toHaveBeenCalled();
  });

  test("applying a new edit target while the dialog is open withdraws the acknowledgement", async () => {
    // #1180. A host of the published modal can swap `editConnection` without closing,
    // because the close path is the only thing that used to withdraw the acknowledgement.
    // The next target then inherits the previous one's warning, is saved on its FIRST
    // click having reported nothing, and shows a banner about a connection that is no
    // longer on screen.
    mockGlobalFetch({ "/api/db/test-connection": { ok: true, json: DEGRADED_BODY } });

    const x: DatabaseConnection = { ...POSTGRES_CONN, id: "conn-x", name: "X" };
    const y: DatabaseConnection = { ...POSTGRES_CONN, id: "conn-y", name: "Y" };
    const onConnect = mock(() => {});
    const { result, rerender } = renderHook(
      (props: { isOpen: boolean; editConnection: DatabaseConnection }) =>
        useConnectionForm({ ...defaultProps, onConnect, isOpen: props.isOpen, editConnection: props.editConnection }),
      { initialProps: { isOpen: true, editConnection: x } },
    );

    await act(async () => {
      await result.current.handleConnect();
    });
    expect(onConnect).not.toHaveBeenCalled();
    expect(result.current.testResult!.tone).toBe("warning");

    // The dialog never closes, so nothing has withdrawn the acknowledgement but the
    // target change itself.
    act(() => {
      rerender({ isOpen: true, editConnection: y });
    });
    expect(result.current.testResult).toBeNull();
    expect(result.current.name).toBe("Y");

    // Y is now warned about on its own first click, and only saves on the second.
    await act(async () => {
      await result.current.handleConnect();
    });
    expect(onConnect).not.toHaveBeenCalled();
    expect(result.current.testResult!.tone).toBe("warning");

    await act(async () => {
      await result.current.handleConnect();
    });
    expect(onConnect).toHaveBeenCalledTimes(1);
    expect((onConnect.mock.calls[0] as unknown as [DatabaseConnection])[0].id).toBe("conn-y");
  });

  test("a rerender that does not change the edit target does not withdraw the acknowledgement", async () => {
    // The other side of #1180, and the reason the fix keeps the block's existing trigger
    // rather than adding an id comparison: a rerender carrying the SAME target is not a
    // new connection, so asking again would make the second click unreachable for every
    // host that re-renders while the dialog is open.
    mockGlobalFetch({ "/api/db/test-connection": { ok: true, json: DEGRADED_BODY } });

    const x: DatabaseConnection = { ...POSTGRES_CONN, id: "conn-x", name: "X" };
    const onConnect = mock(() => {});
    const { result, rerender } = renderHook(
      (props: { isOpen: boolean; editConnection: DatabaseConnection }) =>
        useConnectionForm({ ...defaultProps, onConnect, isOpen: props.isOpen, editConnection: props.editConnection }),
      { initialProps: { isOpen: true, editConnection: x } },
    );

    await act(async () => {
      await result.current.handleConnect();
    });
    expect(onConnect).not.toHaveBeenCalled();

    act(() => {
      rerender({ isOpen: true, editConnection: x });
    });

    await act(async () => {
      await result.current.handleConnect();
    });

    // Saved on this click, with no second warning: the acknowledgement survived.
    expect(onConnect).toHaveBeenCalledTimes(1);
    expect((onConnect.mock.calls[0] as unknown as [DatabaseConnection])[0].id).toBe("conn-x");
  });

  test("the platform adapter carries the same two facts", async () => {
    // The embedded surface passes `onTestConnection` instead of reaching the route, and
    // a fix that only reached the fetch path would leave the platform dialog refusing.
    const onTestConnection = mock(async () => ({ success: true, degraded: true, error: "no monitoring here" }));
    const onConnect = mock(() => {});
    const { result } = renderHook(() =>
      useConnectionForm({ ...defaultProps, onConnect, onTestConnection: onTestConnection as never }),
    );
    act(() => result.current.setType("postgres"));

    await act(async () => {
      await result.current.handleConnect();
    });
    expect(onConnect).not.toHaveBeenCalled();
    expect(result.current.testResult!.tone).toBe("warning");
    expect(result.current.testResult!.message).toContain("no monitoring here");

    await act(async () => {
      await result.current.handleConnect();
    });

    expect(onConnect).toHaveBeenCalledTimes(1);
  });

  describe("a server's own caution at connect (#1401)", () => {
    // Materialize v26.44.1's startup NOTICE for a session database that does not exist.
    const caution = { message: 'session database "nosuchdb" does not exist', code: "MZ004", severity: "NOTICE" };

    test("Test Connection shows it in a warning instead of a plain success", async () => {
      const onTestConnection = mock(async () => ({ success: true, latency: 3, warnings: [caution] }));
      const { result } = renderHook(() => useConnectionForm({ ...defaultProps, onTestConnection }));
      act(() => result.current.setType("postgres"));

      await act(async () => {
        await result.current.handleTestConnection();
      });

      expect(result.current.testResult!.tone).toBe("warning");
      expect(result.current.testResult!.message).toBe(
        'Connected. The server reported: NOTICE: session database "nosuchdb" does not exist',
      );
    });

    test("is added to a degraded answer's own sentence rather than replacing it", async () => {
      const onTestConnection = mock(async () => ({
        success: true,
        degraded: true,
        message: "Connected, but this server answered no health data: nope",
        warnings: [caution, { message: "second", severity: "WARNING" }],
      }));
      const { result } = renderHook(() => useConnectionForm({ ...defaultProps, onTestConnection }));
      act(() => result.current.setType("postgres"));

      await act(async () => {
        await result.current.handleTestConnection();
      });

      expect(result.current.testResult!.message).toBe(
        'Connected, but this server answered no health data: nope The server reported: NOTICE: session database "nosuchdb" does not exist; WARNING: second',
      );
    });

    test("holds the first save back to show it, and the second click saves", async () => {
      const onTestConnection = mock(async () => ({ success: true, warnings: [caution] }));
      const onConnect = mock(() => {});
      const { result } = renderHook(() => useConnectionForm({ ...defaultProps, onConnect, onTestConnection }));
      act(() => result.current.setType("postgres"));

      await act(async () => {
        await result.current.handleConnect();
      });
      expect(onConnect).not.toHaveBeenCalled();
      expect(result.current.testResult!.tone).toBe("warning");
      expect(result.current.testResult!.message).toContain('session database "nosuchdb" does not exist');

      await act(async () => {
        await result.current.handleConnect();
      });
      expect(onConnect).toHaveBeenCalledTimes(1);
    });

    test("a different caution on the second click is shown again rather than saved past", async () => {
      const other = { message: 'session database "otherdb" does not exist', code: "MZ004", severity: "NOTICE" };
      const answers = [[caution], [other], [other]];
      const onTestConnection = mock(async () => ({ success: true, warnings: answers.shift() }));
      const onConnect = mock(() => {});
      const { result } = renderHook(() => useConnectionForm({ ...defaultProps, onConnect, onTestConnection }));
      act(() => result.current.setType("postgres"));

      await act(async () => {
        await result.current.handleConnect();
      });
      await act(async () => {
        await result.current.handleConnect();
      });
      expect(onConnect).not.toHaveBeenCalled();
      expect(result.current.testResult!.message).toContain('"otherdb" does not exist');

      await act(async () => {
        await result.current.handleConnect();
      });
      expect(onConnect).toHaveBeenCalledTimes(1);
    });
  });

  // ── handlePasteConnectionString parses and fills form ──────────────────────

  test("handlePasteConnectionString parses and fills form fields", () => {
    const { result } = renderHook(() => useConnectionForm(defaultProps));

    act(() => {
      result.current.setPasteInput("postgres://admin:secret@parsed-host:5432/parsed-db");
    });

    act(() => {
      result.current.handlePasteConnectionString();
    });

    expect(result.current.type).toBe("postgres");
    expect(result.current.host).toBe("parsed-host");
    expect(result.current.port).toBe("5432");
    expect(result.current.user).toBe("admin");
    expect(result.current.password).toBe("secret");
    expect(result.current.database).toBe("parsed-db");
    expect(result.current.testResult).not.toBeNull();
    expect(result.current.testResult!.tone).toBe("success");
    expect(result.current.testResult!.message).toContain("parsed successfully");
  });

  test("handlePasteConnectionString fills the Db2 fields from a db2:// URL, with ?security=SSL as verified TLS (#786)", () => {
    const { result } = renderHook(() => useConnectionForm(defaultProps));

    act(() => {
      result.current.setPasteInput("db2://db2inst1:secret@db2.example.com:50001/TESTDB?security=SSL");
    });
    act(() => {
      result.current.handlePasteConnectionString();
    });

    expect(result.current.type).toBe("db2");
    expect(result.current.host).toBe("db2.example.com");
    expect(result.current.port).toBe("50001");
    expect(result.current.user).toBe("db2inst1");
    expect(result.current.password).toBe("secret");
    expect(result.current.database).toBe("TESTDB");
    expect(result.current.sslMode).toBe("verify-system");
    expect(result.current.testResult!.tone).toBe("success");
  });

  test("handlePasteConnectionString keeps the TLS intent of a pasted https ClickHouse URL", () => {
    // A ClickHouse Cloud endpoint is the common case. Losing the scheme here sends a
    // plaintext POST to the TLS port, which fails with a bare "fetch failed".
    const { result } = renderHook(() => useConnectionForm(defaultProps));

    act(() => {
      result.current.setPasteInput("https://user:pass@abc.clickhouse.cloud/default");
    });
    act(() => {
      result.current.handlePasteConnectionString();
    });

    expect(result.current.type).toBe("clickhouse");
    expect(result.current.port).toBe("8443");
    expect(result.current.sslMode).toBe("require");
  });

  test("handlePasteConnectionString leaves TLS off for a plaintext ClickHouse URL", () => {
    const { result } = renderHook(() => useConnectionForm(defaultProps));

    act(() => {
      result.current.setPasteInput("http://ch-host:8123/demo");
    });
    act(() => {
      result.current.handlePasteConnectionString();
    });

    expect(result.current.type).toBe("clickhouse");
    expect(result.current.sslMode).toBe("disable");
  });

  // Pasting is an overwrite, not a merge. After editing a TLS connection the form
  // still holds "require", and an explicit http:// URL that left it alone would be
  // saved as HTTPS against a plaintext endpoint.
  test("handlePasteConnectionString clears a stale TLS mode when the pasted URL is plaintext", () => {
    const { result } = renderHook(() => useConnectionForm(defaultProps));

    act(() => {
      result.current.setSSLMode("require");
    });
    act(() => {
      result.current.setPasteInput("http://ch-host:8123/demo");
    });
    act(() => {
      result.current.handlePasteConnectionString();
    });

    expect(result.current.sslMode).toBe("disable");
  });

  test("handlePasteConnectionString keeps the form's TLS mode for the scheme-neutral clickhouse:// form", () => {
    const { result } = renderHook(() => useConnectionForm(defaultProps));

    act(() => {
      result.current.setSSLMode("require");
    });
    act(() => {
      result.current.setPasteInput("clickhouse://ch-host:8123/demo");
    });
    act(() => {
      result.current.handlePasteConnectionString();
    });

    expect(result.current.sslMode).toBe("require");
  });

  // ── TLS carried in the pasted string's query string ────────────────────────

  test("handlePasteConnectionString applies a postgres sslmode from the query string", () => {
    const { result } = renderHook(() => useConnectionForm(defaultProps));

    act(() => {
      result.current.setPasteInput("postgresql://u:p@pg.example.com:5432/app?sslmode=verify-full");
    });
    act(() => {
      result.current.handlePasteConnectionString();
    });

    expect(result.current.sslMode).toBe("verify-full");
    expect(result.current.testResult!.message).toContain("parsed successfully");
    expect(result.current.testResult!.message).not.toContain("SSL Mode");
  });

  test("handlePasteConnectionString applies MySQL's ssl-mode=REQUIRED", () => {
    const { result } = renderHook(() => useConnectionForm(defaultProps));

    act(() => {
      result.current.setPasteInput("mysql://root:pw@my.example.com/app?ssl-mode=REQUIRED");
    });
    act(() => {
      result.current.handlePasteConnectionString();
    });

    expect(result.current.sslMode).toBe("require");
  });

  test("handlePasteConnectionString reads Encrypt out of an ADO.NET string", () => {
    const { result } = renderHook(() => useConnectionForm(defaultProps));

    act(() => {
      result.current.setPasteInput("Server=sql.example.com,1433;Database=db;Encrypt=True;TrustServerCertificate=True;");
    });
    act(() => {
      result.current.handlePasteConnectionString();
    });

    expect(result.current.type).toBe("mssql");
    expect(result.current.sslMode).toBe("require");
  });

  // The caution has to be VISIBLE, and visible in the right colour. The paste itself
  // worked - every other field was filled in - so this is not a red refusal (that was
  // the affordance-contradicts-the-sentence defect of #449 in the other direction: a
  // green tick over "your TLS setting was dropped"); it is the amber warning tone
  // #U19 added, because the parse both worked AND lost something.
  test("handlePasteConnectionString warns when it refuses to map an opportunistic sslmode", () => {
    const { result } = renderHook(() => useConnectionForm(defaultProps));

    act(() => {
      result.current.setPasteInput("postgres://u:p@pg.example.com/app?sslmode=prefer");
    });
    act(() => {
      result.current.handlePasteConnectionString();
    });

    expect(result.current.sslMode).toBe("disable");
    expect(result.current.testResult!.tone).toBe("warning");
    expect(result.current.testResult!.message).toContain("sslmode=prefer");
    expect(result.current.testResult!.message).toContain("SSL Mode");
    // The banner must not read as a plain, unqualified success in its own text either.
    expect(result.current.testResult!.message).not.toContain("parsed successfully");
  });

  test("an unmapped TLS parameter does not overwrite a mode the form already holds", () => {
    const { result } = renderHook(() => useConnectionForm(defaultProps));

    act(() => {
      result.current.setSSLMode("verify-ca");
    });
    act(() => {
      result.current.setPasteInput("mysql://root:pw@my.example.com/app?ssl-mode=PREFERRED");
    });
    act(() => {
      result.current.handlePasteConnectionString();
    });

    expect(result.current.sslMode).toBe("verify-ca");
    expect(result.current.testResult!.tone).toBe("warning");
    expect(result.current.testResult!.message).toContain("ssl-mode=PREFERRED");
    expect(result.current.testResult!.message).toContain("verify-ca");
    // The fields WERE filled, and the banner must not leave the user thinking otherwise.
    expect(result.current.host).toBe("my.example.com");
    expect(result.current.testResult!.message).toContain("other fields");
  });

  // A pasted MySQL URL carrying only the boolean spelling used to reach the form with no
  // mode AND no banner. Both ends of a boolean are mappable, so this one is applied, not
  // refused - and the banner stays the plain success.
  test("handlePasteConnectionString applies MySQL's boolean useSSL=true", () => {
    const { result } = renderHook(() => useConnectionForm(defaultProps));

    act(() => {
      result.current.setPasteInput("mysql://root:pw@my.example.com/app?useSSL=true");
    });
    act(() => {
      result.current.handlePasteConnectionString();
    });

    expect(result.current.sslMode).toBe("verify-system");
    expect(result.current.testResult!.tone).toBe("success");
    expect(result.current.testResult!.message).toContain("parsed successfully");
  });

  // D26: the paste has to land on a mode the user can actually connect with. verify-system
  // verifies AND asks for no certificate file, so a Neon/Supabase URL is complete as pasted.
  test("a managed PostgreSQL URL's ssl=true lands on a verifying mode that needs no CA file", () => {
    const { result } = renderHook(() => useConnectionForm(defaultProps));

    act(() => {
      result.current.setPasteInput("postgres://user:pw@ep-cool-1.eu-central-1.aws.neon.tech/neondb?ssl=true");
    });
    act(() => {
      result.current.handlePasteConnectionString();
    });

    expect(result.current.sslMode).toBe("verify-system");
    expect(result.current.caCert).toBe("");
    expect(result.current.testResult!.tone).toBe("success");
  });

  // The banner names the modes it could not match the parameter to, so the list has to be
  // the real one - a mode missing from the sentence is a mode the user does not know exists.
  test("the unmapped-parameter banner names verify-system among the modes on offer", () => {
    const { result } = renderHook(() => useConnectionForm(defaultProps));

    act(() => {
      result.current.setPasteInput("postgres://u:p@pg.example.com/app?sslmode=prefer");
    });
    act(() => {
      result.current.handlePasteConnectionString();
    });

    expect(result.current.testResult!.message).toContain("verify-system");
  });

  // ── handlePasteConnectionString shows error for invalid string ─────────────

  test("handlePasteConnectionString shows error for invalid string", () => {
    const { result } = renderHook(() => useConnectionForm(defaultProps));

    act(() => {
      result.current.setPasteInput("not-a-valid-connection-string");
    });

    act(() => {
      result.current.handlePasteConnectionString();
    });

    expect(result.current.testResult).not.toBeNull();
    expect(result.current.testResult!.tone).toBe("error");
    expect(result.current.testResult!.message).toContain("Could not parse");
    // The list of formats it names includes every scheme the parser reads, `db2://` among them (#786).
    expect(result.current.testResult!.message).toContain("db2://");
    // Apache Spark's sc:// address is read by the parser's sc:// branch, so the sentence names it too.
    expect(result.current.testResult!.message).toContain("sc://");
  });

  // ── environment defaults to 'other' ────────────────────────────────────────

  /**
   * A new connection is not labelled until the user picks a label. It used to start as
   * Local, so every connection nobody labelled, a Databend Cloud warehouse among them,
   * carried a LOCAL badge in the header and the sidebar.
   */
  test("a new connection starts with environment other, which shows no badge", () => {
    const { result } = renderHook(() => useConnectionForm(defaultProps));

    expect(result.current.environment).toBe("other");
    expect(ENVIRONMENT_LABELS[result.current.environment]).toBe("");
  });

  test("an edited connection with no environment stays unlabelled and keeps its color", async () => {
    const source: DatabaseConnection = {
      id: "unlabelled",
      name: "Unlabelled",
      type: "postgres",
      host: "db.example.test",
      port: 5432,
      user: "fixture_user",
      password: "fixture_password",
      database: "app",
      createdAt: new Date(0),
      color: "#123456",
    };
    const onConnect = mock((_connection: DatabaseConnection) => {});
    const { result } = renderHook(() =>
      useConnectionForm({
        ...defaultProps,
        editConnection: source,
        onConnect,
        onTestConnection: async () => ({ success: true }),
      }),
    );

    expect(result.current.environment).toBe("other");
    await act(async () => {
      await result.current.handleConnect();
    });
    const saved = onConnect.mock.calls[0][0];
    expect(saved.environment).toBe("other");
    expect(saved.color).toBe("#123456");
  });

  // ── isEditMode is true when editConnection is provided ─────────────────────

  test("isEditMode is true when editConnection is provided", () => {
    const editConn: DatabaseConnection = {
      id: "edit-1",
      name: "Edit Conn",
      type: "mysql",
      host: "localhost",
      port: 3306,
      createdAt: new Date(),
    };

    const { result } = renderHook(() => useConnectionForm({ ...defaultProps, editConnection: editConn }));

    expect(result.current.isEditMode).toBe(true);
  });

  test("isEditMode is false when editConnection is null", () => {
    const { result } = renderHook(() => useConnectionForm({ ...defaultProps, editConnection: null }));

    expect(result.current.isEditMode).toBe(false);
  });

  // ── dbTypes returns array of selectable types ──────────────────────────────

  test("dbTypes returns array of selectable types", () => {
    const { result } = renderHook(() => useConnectionForm(defaultProps));

    expect(result.current.dbTypes).toBeDefined();
    expect(Array.isArray(result.current.dbTypes)).toBe(true);
    expect(result.current.dbTypes.length).toBeGreaterThan(0);

    const types = result.current.dbTypes.map((t: { value: string }) => t.value);
    expect(types).toContain("postgres");
    expect(types).toContain("mysql");
    expect(types).toContain("mongodb");

    // Each entry has value, label, icon, color
    const first = result.current.dbTypes[0];
    expect(first).toHaveProperty("value");
    expect(first).toHaveProperty("label");
    expect(first).toHaveProperty("icon");
    expect(first).toHaveProperty("color");
  });

  test("dbTypes lists the catalog's engines in the picker's order, with their locations", () => {
    // The dialog is also the edit form: a type the hook drops leaves its edit dialog with no tile selected (#127), so
    // every engine the catalog serves is listed.
    const catalog = bundledClientCatalog();
    const { result } = renderHook(() => useConnectionForm(defaultProps), { catalog });

    const ordered = inPickerOrder(catalog.engines);
    expect(result.current.dbTypes.map((t: { value: string }) => t.value)).toEqual(ordered.map(({ id }) => id));
    expect(result.current.dbTypes.map((t: { location: string }) => t.location)).toEqual(
      ordered.map(({ client }) => client.location),
    );
    expect(result.current.dbTypes.map((t: { label: string }) => t.label)).toEqual(
      ordered.map(({ client }) => client.displayName),
    );
  });

  // ── handleTestConnection handles network error ─────────────────────────────

  test("handleTestConnection sets network error on fetch failure", async () => {
    // Mock fetch to throw
    globalThis.fetch = (async () => {
      throw new Error("Network error");
    }) as unknown as typeof fetch;

    const { result } = renderHook(() => useConnectionForm(defaultProps));
    act(() => result.current.setType("postgres"));

    await act(async () => {
      await result.current.handleTestConnection();
    });

    expect(result.current.testResult).not.toBeNull();
    expect(result.current.testResult!.tone).toBe("error");
    expect(result.current.testResult!.message).toContain("Network error");
  });

  // ── Edit mode with Oracle serviceName ──────────────────────────────────

  test("populates Oracle serviceName and showAdvanced in edit mode", () => {
    const editConn: DatabaseConnection = {
      id: "edit-oracle",
      name: "Oracle DB",
      type: "oracle",
      host: "oracle.example.com",
      port: 1521,
      user: "sys",
      password: "oraclepass",
      database: "ORCL",
      serviceName: "myservice",
      createdAt: new Date(),
    };

    const { result } = renderHook(() => useConnectionForm({ ...defaultProps, editConnection: editConn }));

    expect(result.current.type).toBe("oracle");
    expect(result.current.serviceName).toBe("myservice");
    expect(result.current.showAdvanced).toBe(true);
  });

  // ── Edit mode with MSSQL instanceName ──────────────────────────────────

  test("populates MSSQL instanceName and showAdvanced in edit mode", () => {
    const editConn: DatabaseConnection = {
      id: "edit-mssql",
      name: "MSSQL DB",
      type: "mssql",
      host: "mssql.example.com",
      port: 1433,
      user: "sa",
      password: "mssqlpass",
      database: "master",
      instanceName: "SQLEXPRESS",
      createdAt: new Date(),
    };

    const { result } = renderHook(() => useConnectionForm({ ...defaultProps, editConnection: editConn }));

    expect(result.current.type).toBe("mssql");
    expect(result.current.instanceName).toBe("SQLEXPRESS");
    expect(result.current.showAdvanced).toBe(true);
  });

  // ── Edit mode with SSL config ──────────────────────────────────────────

  test("populates SSL config in edit mode", () => {
    const editConn: DatabaseConnection = {
      id: "edit-ssl",
      name: "SSL PG",
      type: "postgres",
      host: "ssl.example.com",
      port: 5432,
      createdAt: new Date(),
      ssl: {
        mode: "verify-full",
        caCert: "-----BEGIN CERTIFICATE-----\nCA\n-----END CERTIFICATE-----",
        clientCert: "-----BEGIN CERTIFICATE-----\nCLIENT\n-----END CERTIFICATE-----",
        clientKey: "-----BEGIN KEY-----\nKEY\n-----END KEY-----",
      },
    };

    const { result } = renderHook(() => useConnectionForm({ ...defaultProps, editConnection: editConn }));

    expect(result.current.sslMode).toBe("verify-full");
    expect(result.current.caCert).toContain("CA");
    expect(result.current.clientCert).toContain("CLIENT");
    expect(result.current.clientKey).toContain("KEY");
    expect(result.current.showSSL).toBe(true);
  });

  // ── Edit mode with SSH tunnel ──────────────────────────────────────────

  test("populates SSH tunnel config in edit mode", () => {
    const editConn: DatabaseConnection = {
      id: "edit-ssh",
      name: "SSH PG",
      type: "postgres",
      host: "internal.example.com",
      port: 5432,
      createdAt: new Date(),
      sshTunnel: {
        enabled: true,
        host: "bastion.example.com",
        port: 22,
        username: "tunneluser",
        authMethod: "privateKey",
        privateKey: "-----BEGIN RSA PRIVATE KEY-----\nKEY\n-----END RSA PRIVATE KEY-----",
        passphrase: "keypass",
      },
    };

    const { result } = renderHook(() => useConnectionForm({ ...defaultProps, editConnection: editConn }));

    expect(result.current.sshEnabled).toBe(true);
    expect(result.current.showSSH).toBe(true);
    expect(result.current.sshHost).toBe("bastion.example.com");
    expect(result.current.sshPort).toBe("22");
    expect(result.current.sshUsername).toBe("tunneluser");
    expect(result.current.sshAuthMethod).toBe("privateKey");
    expect(result.current.sshPrivateKey).toContain("RSA PRIVATE KEY");
    expect(result.current.sshPassphrase).toBe("keypass");
  });

  // ── Edit mode with SSH password auth ───────────────────────────────────

  test("populates SSH password auth in edit mode", () => {
    const editConn: DatabaseConnection = {
      id: "edit-ssh-pw",
      name: "SSH PG",
      type: "postgres",
      host: "internal.example.com",
      port: 5432,
      createdAt: new Date(),
      sshTunnel: {
        enabled: true,
        host: "bastion.example.com",
        port: 2222,
        username: "sshuser",
        authMethod: "password",
        password: "sshpass",
      },
    };

    const { result } = renderHook(() => useConnectionForm({ ...defaultProps, editConnection: editConn }));

    expect(result.current.sshAuthMethod).toBe("password");
    expect(result.current.sshPassword).toBe("sshpass");
  });

  // ── Edit mode with MongoDB connectionString ───────────────────────────

  test("populates MongoDB connection string mode in edit mode", () => {
    const editConn: DatabaseConnection = {
      id: "edit-mongo",
      name: "Mongo Atlas",
      type: "mongodb",
      host: "localhost",
      port: 27017,
      createdAt: new Date(),
      connectionString: "mongodb+srv://user:pass@cluster.mongodb.net/mydb",
    };

    const { result } = renderHook(() => useConnectionForm({ ...defaultProps, editConnection: editConn }));

    expect(result.current.type).toBe("mongodb");
    expect(result.current.connectionString).toBe("mongodb+srv://user:pass@cluster.mongodb.net/mydb");
    expect(result.current.mongoConnectionMode).toBe("connectionString");
  });

  // ── buildConnection includes SSL config when mode is not disable ───────

  test("handleTestConnection includes SSL config when sslMode is not disable", async () => {
    const fetchMock = mockGlobalFetch({
      "/api/db/test-connection": { ok: true, json: { success: true, latency: 30 } },
    });

    const { result } = renderHook(() => useConnectionForm(defaultProps));
    act(() => result.current.setType("postgres"));

    act(() => {
      result.current.setSSLMode("require");
      result.current.setCaCert("test-ca-cert");
    });

    await act(async () => {
      await result.current.handleTestConnection();
    });

    const testCall = fetchMock.mock.calls.find(
      (call) => typeof call[0] === "string" && call[0].includes("/api/db/test-connection"),
    );
    expect(testCall).toBeDefined();
    const body = JSON.parse(testCall![1]!.body as string);
    expect(body.ssl).toBeDefined();
    expect(body.ssl.mode).toBe("require");
    expect(body.ssl.caCert).toBe("test-ca-cert");
  });

  // ── buildConnection includes SSH tunnel config ─────────────────────────

  test("handleTestConnection includes SSH tunnel config when enabled", async () => {
    const fetchMock = mockGlobalFetch({
      "/api/db/test-connection": { ok: true, json: { success: true, latency: 30 } },
    });

    const { result } = renderHook(() => useConnectionForm(defaultProps));
    act(() => result.current.setType("postgres"));

    act(() => {
      result.current.setSSHEnabled(true);
      result.current.setSSHHost("bastion.test.com");
      result.current.setSSHPort("2222");
      result.current.setSSHUsername("tunnel");
      result.current.setSSHAuthMethod("password");
      result.current.setSSHPassword("tunnelpass");
    });

    await act(async () => {
      await result.current.handleTestConnection();
    });

    const testCall = fetchMock.mock.calls.find(
      (call) => typeof call[0] === "string" && call[0].includes("/api/db/test-connection"),
    );
    const body = JSON.parse(testCall![1]!.body as string);
    expect(body.sshTunnel).toBeDefined();
    expect(body.sshTunnel.enabled).toBe(true);
    expect(body.sshTunnel.host).toBe("bastion.test.com");
    expect(body.sshTunnel.port).toBe(2222);
    expect(body.sshTunnel.username).toBe("tunnel");
    expect(body.sshTunnel.password).toBe("tunnelpass");
  });

  test.each(["cassandra", "couchbase"] as const)(
    "a tunnel left switched on in the dialog is not saved on a %s connection (FND-2 slice 5)",
    async (type) => {
      const fetchMock = mockGlobalFetch({
        "/api/db/test-connection": { ok: true, json: { success: true, latency: 30 } },
      });
      const { result } = renderHook(() => useConnectionForm(defaultProps));

      act(() => {
        result.current.setSSHEnabled(true);
        result.current.setSSHHost("bastion.test.com");
        result.current.setSSHPort("2222");
        result.current.setSSHUsername("tunnel");
        result.current.setSSHAuthMethod("password");
        result.current.setSSHPassword(crypto.randomUUID());
      });
      // The field setter reads the engine it is drawn for, so the engine is chosen first.
      act(() => result.current.setType(type));
      act(() => result.current.setDatabase("app.db"));
      expect(result.current.sshEnabled).toBe(true);

      await act(async () => {
        await result.current.handleTestConnection();
      });

      const testCall = fetchMock.mock.calls.find(
        (call) => typeof call[0] === "string" && call[0].includes("/api/db/test-connection"),
      );
      const body = JSON.parse(testCall![1]!.body as string) as Record<string, unknown>;
      expect(body.type).toBe(type);
      expect("sshTunnel" in body).toBe(false);
    },
  );

  // ── buildConnection with privateKey SSH auth ───────────────────────────

  test("handleTestConnection includes SSH privateKey config", async () => {
    const fetchMock = mockGlobalFetch({
      "/api/db/test-connection": { ok: true, json: { success: true, latency: 30 } },
    });

    const { result } = renderHook(() => useConnectionForm(defaultProps));
    act(() => result.current.setType("postgres"));

    act(() => {
      result.current.setSSHEnabled(true);
      result.current.setSSHHost("bastion.test.com");
      result.current.setSSHUsername("tunnel");
      result.current.setSSHAuthMethod("privateKey");
      result.current.setSSHPrivateKey("my-private-key");
      result.current.setSSHPassphrase("mypassphrase");
    });

    await act(async () => {
      await result.current.handleTestConnection();
    });

    const testCall = fetchMock.mock.calls.find(
      (call) => typeof call[0] === "string" && call[0].includes("/api/db/test-connection"),
    );
    const body = JSON.parse(testCall![1]!.body as string);
    expect(body.sshTunnel.authMethod).toBe("privateKey");
    expect(body.sshTunnel.privateKey).toBe("my-private-key");
    expect(body.sshTunnel.passphrase).toBe("mypassphrase");
  });

  // ── buildConnection with MongoDB connectionString mode ─────────────────

  test("buildConnection with MongoDB connectionString mode clears host/port", async () => {
    const fetchMock = mockGlobalFetch({
      "/api/db/test-connection": { ok: true, json: { success: true, latency: 20 } },
    });

    const { result } = renderHook(() => useConnectionForm(defaultProps));

    act(() => {
      result.current.setType("mongodb");
      result.current.setMongoConnectionMode("connectionString");
      result.current.setConnectionString("mongodb://localhost:27017/testdb");
    });

    await act(async () => {
      await result.current.handleTestConnection();
    });

    const testCall = fetchMock.mock.calls.find(
      (call) => typeof call[0] === "string" && call[0].includes("/api/db/test-connection"),
    );
    const body = JSON.parse(testCall![1]!.body as string);
    expect(body.connectionString).toBe("mongodb://localhost:27017/testdb");
    expect(body.host).toBeUndefined();
    expect(body.port).toBeUndefined();
  });

  // ── buildConnection with Oracle serviceName ────────────────────────────

  test("buildConnection includes Oracle serviceName", async () => {
    const fetchMock = mockGlobalFetch({
      "/api/db/test-connection": { ok: true, json: { success: true, latency: 20 } },
    });

    const { result } = renderHook(() => useConnectionForm(defaultProps));
    act(() => result.current.setType("postgres"));

    act(() => {
      result.current.setType("oracle");
      result.current.setServiceName("MYSERVICE");
    });

    await act(async () => {
      await result.current.handleTestConnection();
    });

    const testCall = fetchMock.mock.calls.find(
      (call) => typeof call[0] === "string" && call[0].includes("/api/db/test-connection"),
    );
    const body = JSON.parse(testCall![1]!.body as string);
    expect(body.serviceName).toBe("MYSERVICE");
  });

  // ── buildConnection with Cassandra localDataCenter ─────────────────────

  test("buildConnection includes the Cassandra localDataCenter", async () => {
    const fetchMock = mockGlobalFetch({
      "/api/db/test-connection": { ok: true, json: { success: true, latency: 20 } },
    });

    const { result } = renderHook(() => useConnectionForm(defaultProps));
    act(() => result.current.setType("postgres"));

    act(() => {
      result.current.setType("cassandra");
      result.current.setLocalDataCenter("datacenter1");
    });

    await act(async () => {
      await result.current.handleTestConnection();
    });

    const testCall = fetchMock.mock.calls.find(
      (call) => typeof call[0] === "string" && call[0].includes("/api/db/test-connection"),
    );
    const body = JSON.parse(testCall![1]!.body as string);
    expect(body.localDataCenter).toBe("datacenter1");
  });

  test("a localDataCenter typed for another engine is not sent", async () => {
    // The field is Cassandra's alone. Carrying it onto a PostgreSQL connection would
    // store a topology answer that engine has no use for, exactly as `serviceName`
    // stays on Oracle.
    const fetchMock = mockGlobalFetch({
      "/api/db/test-connection": { ok: true, json: { success: true, latency: 20 } },
    });

    const { result } = renderHook(() => useConnectionForm(defaultProps));
    act(() => result.current.setType("postgres"));

    act(() => {
      result.current.setType("postgres");
      result.current.setLocalDataCenter("datacenter1");
    });

    await act(async () => {
      await result.current.handleTestConnection();
    });

    const testCall = fetchMock.mock.calls.find(
      (call) => typeof call[0] === "string" && call[0].includes("/api/db/test-connection"),
    );
    const body = JSON.parse(testCall![1]!.body as string);
    expect(body.localDataCenter).toBeUndefined();
  });

  // ── The no-scan escape hatch (#765) ────────────────────────────────────

  test("the no-scan choice is saved, and omitted rather than written false", async () => {
    const onConnect = mock((_connection: DatabaseConnection) => {});
    const { result } = renderHook(() =>
      useConnectionForm({ ...defaultProps, onConnect, onTestConnection: async () => ({ success: true }) }),
    );
    act(() => result.current.setType("postgres"));

    expect(result.current.skipObjectScan).toBe(false);
    await act(async () => {
      await result.current.handleConnect();
    });
    // Absent, not `false`: every other optional field on `DatabaseConnection` is written
    // only when it says something, and a stored `false` would survive as noise on every
    // connection ever saved.
    expect(onConnect.mock.calls[0][0].skipObjectScan).toBeUndefined();

    act(() => result.current.setType("postgres"));
    act(() => result.current.setSkipObjectScan(true));
    await act(async () => {
      await result.current.handleConnect();
    });
    expect(onConnect.mock.calls[1][0].skipObjectScan).toBe(true);
  });

  test("editing a connection shows its saved no-scan choice", () => {
    const conn: DatabaseConnection = {
      id: "c1",
      name: "Big owner",
      type: "oracle",
      host: "oracle.internal",
      port: 1521,
      database: "app",
      skipObjectScan: true,
      createdAt: new Date(),
    };

    const { result } = renderHook(() => useConnectionForm({ ...defaultProps, editConnection: conn }));

    expect(result.current.skipObjectScan).toBe(true);
  });

  test("unticking the box clears the flag rather than preserving it", async () => {
    // `FIELD_OWNERSHIP` calls this field `edited`, and this is what that buys: a
    // `preserved` classification would leave the box unticked on screen while the saved
    // connection went on skipping its scan.
    const conn: DatabaseConnection = {
      id: "c1",
      name: "Big owner",
      type: "oracle",
      host: "oracle.internal",
      port: 1521,
      database: "app",
      skipObjectScan: true,
      createdAt: new Date(),
    };
    const onConnect = mock((_connection: DatabaseConnection) => {});
    const { result } = renderHook(() =>
      useConnectionForm({
        ...defaultProps,
        editConnection: conn,
        onConnect,
        onTestConnection: async () => ({ success: true }),
      }),
    );

    act(() => result.current.setSkipObjectScan(false));
    await act(async () => {
      await result.current.handleConnect();
    });

    expect(onConnect.mock.calls[0][0].skipObjectScan).toBeUndefined();
  });

  test("editing a connection that does not skip its scan does not inherit the last one", () => {
    // The edit block OVERWRITES, like the data centre above: a connection that reads its
    // catalog must show an unticked box, or the previously edited connection's choice is
    // saved onto it.
    const skipping: DatabaseConnection = {
      id: "c1",
      name: "Big owner",
      type: "oracle",
      skipObjectScan: true,
      createdAt: new Date(),
    };
    const scanning: DatabaseConnection = { id: "c2", name: "Small", type: "oracle", createdAt: new Date() };

    const { result, rerender } = renderHook((props) => useConnectionForm(props), {
      initialProps: { ...defaultProps, editConnection: skipping },
    });
    expect(result.current.skipObjectScan).toBe(true);

    rerender({ ...defaultProps, editConnection: scanning });
    expect(result.current.skipObjectScan).toBe(false);
  });

  test("closing the modal clears the choice before the next new connection", () => {
    const { result, rerender } = renderHook((props) => useConnectionForm(props), {
      initialProps: { ...defaultProps, isOpen: true },
    });

    act(() => result.current.setSkipObjectScan(true));
    expect(result.current.skipObjectScan).toBe(true);

    rerender({ ...defaultProps, isOpen: false });

    expect(result.current.skipObjectScan).toBe(false);
  });

  // ── The read-only mode (#1089) ─────────────────────────────────────────
  //
  // The reset to `CONNECTION_FORM_DEFAULTS` on close is held for this field too by the test above that
  // walks every default: it finds `setReadOnly` by name.

  test("the read-only mode starts off and is never written for an engine that does not enforce it", async () => {
    // The factory refuses `readOnly: true` on such an engine, so a tick carried over from an engine that
    // does enforce it would save a connection nothing can open, while its box is hidden.
    const onConnect = mock<(connection: DatabaseConnection) => void>(() => {});
    const { result } = renderHook(() =>
      useConnectionForm({ ...defaultProps, onConnect, onTestConnection: async () => ({ success: true }) }),
    );
    act(() => result.current.setType("postgres"));

    expect(result.current.readOnly).toBe(false);
    act(() => result.current.setReadOnly(true));
    await act(async () => {
      await result.current.handleConnect();
    });

    expect(onConnect).toHaveBeenCalledTimes(1);
    expect("readOnly" in onConnect.mock.calls[0][0]).toBe(false);
  });

  test("editing a connection shows its saved mode, and saving it on an engine that ignores the mode writes none", async () => {
    // Loaded as it was saved, so the box says what the record says; written only where the engine
    // enforces it, so a stale field is cleared on save rather than refused at every open.
    const conn: DatabaseConnection = {
      id: "c1",
      name: "Carried",
      type: "postgres",
      host: "db.internal",
      port: 5432,
      readOnly: true,
      createdAt: new Date(),
    };
    const onConnect = mock<(connection: DatabaseConnection) => void>(() => {});
    const { result } = renderHook(() =>
      useConnectionForm({
        ...defaultProps,
        editConnection: conn,
        onConnect,
        onTestConnection: async () => ({ success: true }),
      }),
    );

    expect(result.current.readOnly).toBe(true);
    await act(async () => {
      await result.current.handleConnect();
    });

    expect(onConnect).toHaveBeenCalledTimes(1);
    expect("readOnly" in onConnect.mock.calls[0][0]).toBe(false);
  });

  test("editing a connection that is not read-only does not inherit the last one's mode", () => {
    // The edit block OVERWRITES, like the no-scan choice: otherwise the previously edited connection's
    // mode is saved onto this one.
    const guarded: DatabaseConnection = {
      id: "c1",
      name: "Guarded",
      type: "postgres",
      readOnly: true,
      createdAt: new Date(),
    };
    const plain: DatabaseConnection = { id: "c2", name: "Plain", type: "postgres", createdAt: new Date() };

    const { result, rerender } = renderHook((props) => useConnectionForm(props), {
      initialProps: { ...defaultProps, editConnection: guarded },
    });
    expect(result.current.readOnly).toBe(true);

    rerender({ ...defaultProps, editConnection: plain });
    expect(result.current.readOnly).toBe(false);
  });

  test("the read-only control and the saved readOnly follow the write reach of the type's catalog entry", async () => {
    const onConnect = mock<(connection: DatabaseConnection) => void>(() => {});
    const props = { ...defaultProps, onConnect, onTestConnection: async () => ({ success: true }) };
    const catalog = withGrants(bundledClientCatalog(), "postgres", { writeReach: "guarded" });
    sshTunnelCatalogs.length = 0;
    const guarded = renderHook(() => useConnectionForm(props), { catalog });
    act(() => guarded.result.current.setType("postgres"));
    expect(guarded.result.current.readOnlyControl).toBe("toggle");
    act(() => guarded.result.current.setReadOnly(true));
    // A tunnel switched on, so the saved connection reads the tunnel grant too.
    act(() => {
      guarded.result.current.setSSHEnabled(true);
      guarded.result.current.setSSHHost("bastion.test.com");
      guarded.result.current.setSSHUsername("tunnel");
    });
    await act(async () => {
      await guarded.result.current.handleConnect();
    });
    expect(onConnect).toHaveBeenCalledTimes(1);
    expect(onConnect.mock.calls[0][0]).toMatchObject({ type: "postgres", readOnly: true });
    // The tunnel grant is read from the same catalog the hook is rendered in.
    expect(sshTunnelCatalogs.length).toBeGreaterThan(0);
    expect(sshTunnelCatalogs.every((handed) => handed === catalog)).toBe(true);

    // Inside the bundled catalog postgres is open and qdrant has no write path, as their entries say.
    const bundled = renderHook(() => useConnectionForm(props));
    act(() => bundled.result.current.setType("postgres"));
    expect(bundled.result.current.readOnlyControl).toBe("none");
    act(() => bundled.result.current.setType("qdrant"));
    expect(bundled.result.current.readOnlyControl).toBe("fixed");
  });

  test("draws no read-only control on an engine whose reach is open", () => {
    const { result } = renderHook(() => useConnectionForm(defaultProps));
    const open = SHIPPED_DATABASE_TYPES.filter((type) => writeReach[type] === "open");
    // Vacuity, by name: an empty population would draw nothing and pass.
    expect(open).toContain("postgres");
    for (const type of open) {
      act(() => result.current.setType(type));
      expect({ type, control: result.current.readOnlyControl }).toEqual({ type, control: "none" });
    }
  });

  test("draws the fixed Read-only label on every engine Studio has no write path on, and the toggle on every guarded one", () => {
    const { result } = renderHook(() => useConnectionForm(defaultProps));
    const none = SHIPPED_DATABASE_TYPES.filter((type) => writeReach[type] === "none");
    const guarded = SHIPPED_DATABASE_TYPES.filter((type) => writeReach[type] === "guarded");
    expect(none).toContain("qdrant");
    expect(guarded).toContain("etcd");
    for (const type of none) {
      act(() => result.current.setType(type));
      expect({ type, control: result.current.readOnlyControl }).toEqual({ type, control: "fixed" });
    }
    for (const type of guarded) {
      act(() => result.current.setType(type));
      expect({ type, control: result.current.readOnlyControl }).toEqual({ type, control: "toggle" });
    }
  });

  test("never writes readOnly for an engine Studio has no write path on, ticked or loaded", async () => {
    // A state left ticked by a guarded engine, and the stored field of an edited connection, both stay out: the
    // field changes no write there.
    const onConnect = mock<(connection: DatabaseConnection) => void>(() => {});
    const { result } = renderHook(() =>
      useConnectionForm({ ...defaultProps, onConnect, onTestConnection: async () => ({ success: true }) }),
    );
    const none = SHIPPED_DATABASE_TYPES.filter((type) => writeReach[type] === "none");
    for (const type of none) {
      act(() => result.current.setType("etcd"));
      act(() => result.current.setReadOnly(true));
      act(() => result.current.setType(type));
      expect(result.current.readOnly).toBe(true);
      onConnect.mockClear();
      await act(async () => {
        await result.current.handleConnect();
      });
      expect(onConnect).toHaveBeenCalledTimes(1);
      expect({ type, written: "readOnly" in onConnect.mock.calls[0][0] }).toEqual({ type, written: false });
    }
  });

  test("saving a stored read-only Qdrant connection drops the field, which keys one new read-write provider", async () => {
    // A stored connection holding readOnly: true still loads, since the server accepts it on every engine whose
    // reach is not open; saved from the form it loses the field, so its cache key moves from read-only to
    // read-write once, the same key an absent field already has. Qdrant has no write path either way.
    const stored: DatabaseConnection = {
      id: "c-qdrant",
      name: "Vectors",
      type: "qdrant",
      host: "qdrant.internal",
      port: 6333,
      readOnly: true,
      createdAt: new Date(0),
    };
    const onConnect = mock<(connection: DatabaseConnection) => void>(() => {});
    const { result } = renderHook(() =>
      useConnectionForm({
        ...defaultProps,
        editConnection: stored,
        onConnect,
        onTestConnection: async () => ({ success: true }),
      }),
    );
    expect(result.current.readOnly).toBe(true);
    expect(result.current.readOnlyControl).toBe("fixed");
    await act(async () => {
      await result.current.handleConnect();
    });
    expect(onConnect).toHaveBeenCalledTimes(1);
    const saved = onConnect.mock.calls[0][0];
    expect("readOnly" in saved).toBe(false);

    const { readOnly: _dropped, ...withoutField } = stored;
    const [before, after, absent] = await Promise.all([
      providerCacheKey(stored),
      providerCacheKey({ ...stored, readOnly: saved.readOnly }),
      providerCacheKey(withoutField),
    ]);
    expect(after).not.toBe(before);
    expect(after).toBe(absent);
  });

  test("offers the Read-only toggle on etcd, whose provider enforces the mode, and writes a tick as readOnly: true (#1089)", async () => {
    const onConnect = mock<(connection: DatabaseConnection) => void>(() => {});
    const { result } = renderHook(() =>
      useConnectionForm({ ...defaultProps, onConnect, onTestConnection: async () => ({ success: true }) }),
    );
    act(() => result.current.setType("etcd"));
    expect(result.current.readOnlyControl).toBe("toggle");
    act(() => result.current.setReadOnly(true));
    await act(async () => {
      await result.current.handleConnect();
    });
    expect(onConnect).toHaveBeenCalledTimes(1);
    expect(onConnect.mock.calls[0][0]).toMatchObject({ type: "etcd", readOnly: true });
  });

  test("a tick left on etcd is not written after a switch to an engine that ignores the mode (#1089)", async () => {
    const onConnect = mock<(connection: DatabaseConnection) => void>(() => {});
    const { result } = renderHook(() =>
      useConnectionForm({ ...defaultProps, onConnect, onTestConnection: async () => ({ success: true }) }),
    );
    act(() => result.current.setType("etcd"));
    act(() => result.current.setReadOnly(true));
    act(() => result.current.setType("postgres"));
    expect(result.current.readOnlyControl).toBe("none");
    await act(async () => {
      await result.current.handleConnect();
    });
    expect(onConnect).toHaveBeenCalledTimes(1);
    expect("readOnly" in onConnect.mock.calls[0][0]).toBe(false);
  });

  test("a copy of an etcd seed offers no Read-only toggle, since the server re-resolves the seed (#1089)", () => {
    const seedCopy: DatabaseConnection = {
      id: "seed:prod-etcd",
      seedId: "prod-etcd",
      name: "Prod etcd",
      type: "etcd",
      host: "etcd.internal",
      port: 2379,
      createdAt: new Date(0),
    };
    const { result } = renderHook(() => useConnectionForm({ ...defaultProps, editConnection: seedCopy }));
    expect(result.current.type).toBe("etcd");
    expect(result.current.readOnlyControl).toBe("none");
  });

  test("a copy of a Qdrant seed draws the fixed Read-only label, which states a fact the operator cannot change", () => {
    const seedCopy: DatabaseConnection = {
      id: "seed:prod-qdrant",
      seedId: "prod-qdrant",
      name: "Prod Qdrant",
      type: "qdrant",
      host: "qdrant.internal",
      port: 6333,
      createdAt: new Date(0),
    };
    const { result } = renderHook(() => useConnectionForm({ ...defaultProps, editConnection: seedCopy }));
    expect(result.current.type).toBe("qdrant");
    expect(result.current.readOnlyControl).toBe("fixed");
  });

  test("populates the Cassandra localDataCenter in edit mode", () => {
    const conn: DatabaseConnection = {
      id: "c1",
      name: "Ring",
      type: "cassandra",
      host: "cassandra.internal",
      port: 9042,
      database: "probe",
      localDataCenter: "eu-west-1",
      createdAt: new Date(),
    };

    const { result } = renderHook(() => useConnectionForm({ ...defaultProps, editConnection: conn }));

    expect(result.current.localDataCenter).toBe("eu-west-1");
  });

  test("clearing the modal clears the data centre before the next new connection", () => {
    // A leftover ring identity is not cosmetic: the next host would be dialled with
    // the previous ring's `localDataCenter`, which the driver either refuses or - if
    // the name happens to exist on the new ring - accepts as a silently wrong
    // topology. It resets with the other new-connection fields.
    const { result, rerender } = renderHook((props) => useConnectionForm(props), {
      initialProps: { ...defaultProps, isOpen: true },
    });
    act(() => result.current.setType("postgres"));

    act(() => {
      result.current.setType("cassandra");
      result.current.setLocalDataCenter("datacenter1");
    });

    expect(result.current.localDataCenter).toBe("datacenter1");

    rerender({ ...defaultProps, isOpen: false });

    expect(result.current.localDataCenter).toBe("");
  });

  test("editing a connection without a data centre does not inherit the last one", () => {
    // The edit effect must OVERWRITE, not skip: a connection carrying no data centre
    // has to show an empty field, otherwise the previously edited ring's name is
    // saved onto it.
    const withDC: DatabaseConnection = {
      id: "c1",
      name: "Ring",
      type: "cassandra",
      host: "cassandra.internal",
      port: 9042,
      database: "probe",
      localDataCenter: "eu-west-1",
      createdAt: new Date(),
    };
    const withoutDC: DatabaseConnection = {
      id: "c2",
      name: "Other ring",
      type: "cassandra",
      host: "cassandra-2.internal",
      port: 9042,
      database: "probe",
      createdAt: new Date(),
    };

    const { result, rerender } = renderHook((props) => useConnectionForm(props), {
      initialProps: { ...defaultProps, editConnection: withDC },
    });

    expect(result.current.localDataCenter).toBe("eu-west-1");

    rerender({ ...defaultProps, editConnection: withoutDC });

    expect(result.current.localDataCenter).toBe("");
  });

  // ── buildConnection with the MongoDB authSource ────────────────────────

  test("buildConnection includes the MongoDB authSource", async () => {
    const fetchMock = mockGlobalFetch({
      "/api/db/test-connection": { ok: true, json: { success: true, latency: 20 } },
    });

    const { result } = renderHook(() => useConnectionForm(defaultProps));
    act(() => result.current.setType("postgres"));

    act(() => {
      result.current.setType("mongodb");
      result.current.setAuthSource("admin");
    });

    await act(async () => {
      await result.current.handleTestConnection();
    });

    const testCall = fetchMock.mock.calls.find(
      (call) => typeof call[0] === "string" && call[0].includes("/api/db/test-connection"),
    );
    const body = JSON.parse(testCall![1]!.body as string);
    expect(body.authSource).toBe("admin");
  });

  test("an authSource typed for another engine is not sent", async () => {
    // MongoDB is the only engine here that keeps its users in a database of their
    // own, so the field stays on it, exactly as `serviceName` stays on Oracle.
    const fetchMock = mockGlobalFetch({
      "/api/db/test-connection": { ok: true, json: { success: true, latency: 20 } },
    });

    const { result } = renderHook(() => useConnectionForm(defaultProps));
    act(() => result.current.setType("postgres"));

    act(() => {
      result.current.setType("postgres");
      result.current.setAuthSource("admin");
    });

    await act(async () => {
      await result.current.handleTestConnection();
    });

    const testCall = fetchMock.mock.calls.find(
      (call) => typeof call[0] === "string" && call[0].includes("/api/db/test-connection"),
    );
    const body = JSON.parse(testCall![1]!.body as string);
    expect(body.authSource).toBeUndefined();
  });

  test("populates the MongoDB authSource in edit mode, and clears it when there is none", () => {
    // The edit effect OVERWRITES: a connection whose credentials live in the database
    // it opens must show an empty field, otherwise the last connection's `admin` is
    // saved onto it and the driver looks for the user in the wrong place.
    const withAuthDb: DatabaseConnection = {
      id: "m1",
      name: "Shop",
      type: "mongodb",
      host: "mongo.internal",
      port: 27017,
      database: "shop",
      authSource: "admin",
      createdAt: new Date(),
    };
    const withoutAuthDb: DatabaseConnection = {
      id: "m2",
      name: "Other",
      type: "mongodb",
      host: "mongo-2.internal",
      port: 27017,
      database: "shop",
      createdAt: new Date(),
    };

    const { result, rerender } = renderHook((props) => useConnectionForm(props), {
      initialProps: { ...defaultProps, editConnection: withAuthDb },
    });

    expect(result.current.authSource).toBe("admin");

    rerender({ ...defaultProps, editConnection: withoutAuthDb });

    expect(result.current.authSource).toBe("");
  });

  test("clearing the modal clears the authSource before the next new connection", () => {
    const { result, rerender } = renderHook((props) => useConnectionForm(props), {
      initialProps: { ...defaultProps, isOpen: true },
    });
    act(() => result.current.setType("postgres"));

    act(() => {
      result.current.setType("mongodb");
      result.current.setAuthSource("admin");
    });

    expect(result.current.authSource).toBe("admin");

    rerender({ ...defaultProps, isOpen: false });

    expect(result.current.authSource).toBe("");
  });

  // ── The SASL mechanism field (#1088 6.1) ───────────────────────────────
  //
  // Core's field, held on a planted package engine whose manifest declares it, rendered in a catalog that serves it.

  const SASL_ENGINE = "acmeformsasl";
  const saslCatalog = plantedClientCatalog([SASL_ENGINE], [], {
    [SASL_ENGINE]: (engine) => withSaslMechanismField(engine),
  }).client;

  /** The JSON body of every POST the hook sent to the test-connection route, in order. */
  const testConnectionBodies = (fetchMock: ReturnType<typeof mockGlobalFetch>): Record<string, unknown>[] =>
    fetchMock.mock.calls
      .filter((call) => typeof call[0] === "string" && call[0].includes("/api/db/test-connection"))
      .map((call) => JSON.parse(call[1]!.body as string) as Record<string, unknown>);

  const WITH_MECHANISM: DatabaseConnection = {
    id: "k1",
    name: "Events",
    type: SASL_ENGINE as DatabaseConnection["type"],
    host: "broker.internal",
    port: 9092,
    user: "reader",
    password: crypto.randomUUID(),
    saslMechanism: "SCRAM-SHA-512",
    ssl: { mode: "verify-full" },
    createdAt: new Date(),
  };

  test("a chosen SASL mechanism reaches both the tested and the saved connection", async () => {
    const fetchMock = mockGlobalFetch({
      "/api/db/test-connection": { ok: true, json: { success: true, latency: 5 } },
    });
    const onConnect = mock<(connection: DatabaseConnection) => void>(() => {});
    const { result } = renderHook(() => useConnectionForm({ ...defaultProps, onConnect }), { catalog: saslCatalog });
    act(() => result.current.setType("postgres"));

    act(() => {
      result.current.setType(SASL_ENGINE);
      result.current.setHost("broker.internal");
      result.current.setPort("9092");
      result.current.setSaslMechanism("SCRAM-SHA-512");
      result.current.setUser("reader");
      result.current.setPassword(crypto.randomUUID());
    });
    expect(result.current.saslMechanism).toBe("SCRAM-SHA-512");

    await act(async () => {
      await result.current.handleTestConnection();
    });
    await act(async () => {
      await result.current.handleConnect();
    });

    const bodies = testConnectionBodies(fetchMock);
    expect(bodies).toHaveLength(2);
    for (const body of bodies) {
      expect(body.type).toBe(SASL_ENGINE);
      expect(body.saslMechanism).toBe("SCRAM-SHA-512");
      // No database box: one connection is one cluster.
      expect("database" in body).toBe(false);
    }
    expect(onConnect).toHaveBeenCalledTimes(1);
    expect(onConnect.mock.calls[0][0].saslMechanism).toBe("SCRAM-SHA-512");
  });

  test("choosing None sends no mechanism at all, rather than an empty one", async () => {
    const fetchMock = mockGlobalFetch({
      "/api/db/test-connection": { ok: true, json: { success: true, latency: 5 } },
    });
    const { result } = renderHook(() => useConnectionForm(defaultProps), { catalog: saslCatalog });
    act(() => result.current.setType("postgres"));

    act(() => {
      result.current.setType(SASL_ENGINE);
      result.current.setSaslMechanism("SCRAM-SHA-256");
    });
    act(() => {
      result.current.setSaslMechanism("");
    });

    await act(async () => {
      await result.current.handleTestConnection();
    });

    const [body] = testConnectionBodies(fetchMock);
    expect(body.type).toBe(SASL_ENGINE);
    expect("saslMechanism" in body).toBe(false);
  });

  test("a mechanism chosen and then left behind by a switch to another engine is not sent", async () => {
    const fetchMock = mockGlobalFetch({
      "/api/db/test-connection": { ok: true, json: { success: true, latency: 5 } },
    });
    const { result } = renderHook(() => useConnectionForm(defaultProps), { catalog: saslCatalog });
    act(() => result.current.setType("postgres"));

    act(() => {
      result.current.setType(SASL_ENGINE);
      result.current.setSaslMechanism("PLAIN");
    });
    act(() => {
      result.current.setType("postgres");
    });

    await act(async () => {
      await result.current.handleTestConnection();
    });

    const [body] = testConnectionBodies(fetchMock);
    expect(body.type).toBe("postgres");
    expect("saslMechanism" in body).toBe(false);
  });

  test("editing a saved SCRAM-SHA-512 connection shows and keeps its mechanism", async () => {
    const onConnect = mock<(connection: DatabaseConnection) => void>(() => {});
    const { result } = renderHook(
      () =>
        useConnectionForm({
          ...defaultProps,
          editConnection: WITH_MECHANISM,
          onConnect,
          onTestConnection: async () => ({ success: true }),
        }),
      { catalog: saslCatalog },
    );

    expect(result.current.saslMechanism).toBe("SCRAM-SHA-512");

    await act(async () => {
      await result.current.handleConnect();
    });

    expect(onConnect).toHaveBeenCalledTimes(1);
    expect(onConnect.mock.calls[0][0].saslMechanism).toBe("SCRAM-SHA-512");
  });

  test("choosing None while editing clears the stored mechanism rather than preserving it", async () => {
    // The select owns the field (`FIELD_OWNERSHIP.saslMechanism` is "edited"), so a cleared
    // choice is saved as absent. Preserving it would keep a mechanism the user took away.
    const onConnect = mock<(connection: DatabaseConnection) => void>(() => {});
    const { result } = renderHook(
      () =>
        useConnectionForm({
          ...defaultProps,
          editConnection: WITH_MECHANISM,
          onConnect,
          onTestConnection: async () => ({ success: true }),
        }),
      { catalog: saslCatalog },
    );

    act(() => {
      result.current.setSaslMechanism("");
    });
    await act(async () => {
      await result.current.handleConnect();
    });

    expect(onConnect).toHaveBeenCalledTimes(1);
    expect("saslMechanism" in onConnect.mock.calls[0][0]).toBe(false);
  });

  test("editing a connection without a mechanism does not inherit the last one", () => {
    // The edit load OVERWRITES: a connection with no mechanism must show None, or the previously
    // edited connection's mechanism is saved onto it.
    const withoutMechanism: DatabaseConnection = {
      id: "k2",
      name: "Plaintext",
      type: SASL_ENGINE as DatabaseConnection["type"],
      host: "broker-2.internal",
      port: 9092,
      createdAt: new Date(),
    };
    const { result, rerender } = renderHook((props) => useConnectionForm(props), {
      initialProps: { ...defaultProps, editConnection: WITH_MECHANISM },
      catalog: saslCatalog,
    });

    expect(result.current.saslMechanism).toBe("SCRAM-SHA-512");

    rerender({ ...defaultProps, editConnection: withoutMechanism });

    expect(result.current.saslMechanism).toBe("");
  });

  test("closing the dialog clears the mechanism before the next new connection", () => {
    const { result, rerender } = renderHook((props) => useConnectionForm(props), {
      initialProps: { ...defaultProps, isOpen: true },
      catalog: saslCatalog,
    });
    act(() => result.current.setType("postgres"));

    act(() => {
      result.current.setType(SASL_ENGINE);
      result.current.setSaslMechanism("PLAIN");
    });

    expect(result.current.saslMechanism).toBe("PLAIN");

    rerender({ ...defaultProps, isOpen: false });

    expect(result.current.saslMechanism).toBe("");
  });

  // ── The SSH tunnel is written only for an engine that offers one (#1088 6.1) ──

  test("a tunnel switched on under PostgreSQL is not sent once the dialog is switched to an engine that takes none", async () => {
    const fetchMock = mockGlobalFetch({
      "/api/db/test-connection": { ok: true, json: { success: true, latency: 5 } },
    });
    // A planted package engine with no register row, so its entry's tunnel grant is the ungranted refusal.
    const planted = "acmeformnotunnel";
    const catalog = plantedClientCatalog([planted]).client;
    const onConnect = mock<(connection: DatabaseConnection) => void>(() => {});
    const { result } = renderHook(() => useConnectionForm({ ...defaultProps, onConnect }), { catalog });
    act(() => result.current.setType("postgres"));

    act(() => {
      result.current.setSSHEnabled(true);
      result.current.setSSHHost("bastion.test.com");
      result.current.setSSHUsername("tunnel");
      result.current.setSSHAuthMethod("password");
      result.current.setSSHPassword("tunnelpass");
    });
    // The control: under PostgreSQL the same state sends its tunnel.
    await act(async () => {
      await result.current.handleTestConnection();
    });

    act(() => {
      result.current.setType(planted);
      result.current.setHost("acme.internal");
      result.current.setPort("7000");
    });
    await act(async () => {
      await result.current.handleTestConnection();
    });
    await act(async () => {
      await result.current.handleConnect();
    });

    const [underPostgres, underPlanted, savedUnderPlanted] = testConnectionBodies(fetchMock);
    expect(underPostgres.type).toBe("postgres");
    expect((underPostgres.sshTunnel as { host?: string } | undefined)?.host).toBe("bastion.test.com");
    for (const body of [underPlanted, savedUnderPlanted]) {
      expect(body.type).toBe(planted);
      expect("sshTunnel" in body).toBe(false);
    }
    // The save reset (#1155) has cleared the tunnel from the dialog's state as well.
    // The bodies above were built while it was still switched on: the write gate, not
    // the reset, is what kept it off them.
    expect(result.current.sshEnabled).toBe(false);
    expect(onConnect).toHaveBeenCalledTimes(1);
    expect("sshTunnel" in onConnect.mock.calls[0][0]).toBe(false);
  });

  test("an edit after a tunnelled one opens with the tunnel off, on an engine that takes none", async () => {
    const fetchMock = mockGlobalFetch({
      "/api/db/test-connection": { ok: true, json: { success: true, latency: 5 } },
    });
    const tunnelledPostgres: DatabaseConnection = {
      id: "pg-ssh",
      name: "Tunnelled PG",
      type: "postgres",
      host: "internal.example.com",
      port: 5432,
      createdAt: new Date(),
      sshTunnel: {
        enabled: true,
        host: "bastion.example.com",
        port: 22,
        username: "tunneluser",
        authMethod: "password",
        password: "tunnel-secret",
      },
    };
    // A planted package engine with no register row, so its entry's tunnel grant is the ungranted refusal.
    const planted = "acmeformnotunnel";
    const catalog = plantedClientCatalog([planted]).client;
    const plantedWithoutTunnel = {
      id: "acme-edit",
      name: "Acme",
      type: planted,
      host: "acme.internal",
      port: 7000,
      createdAt: new Date(),
    } as unknown as DatabaseConnection;
    const { result, rerender } = renderHook((props) => useConnectionForm(props), {
      initialProps: { ...defaultProps, isOpen: true, editConnection: tunnelledPostgres },
      catalog,
    });
    rerender({ ...defaultProps, isOpen: false, editConnection: tunnelledPostgres });
    rerender({ ...defaultProps, isOpen: true, editConnection: plantedWithoutTunnel });

    expect(result.current.type).toBe(planted);
    expect(result.current.sshEnabled).toBe(false);

    await act(async () => {
      await result.current.handleTestConnection();
    });

    const [body] = testConnectionBodies(fetchMock);
    expect(body.type).toBe(planted);
    expect("sshTunnel" in body).toBe(false);
  });

  // ── A paste a package engine's declared URL form claims (docs/providers/CONTRACT.md, clause M-95) ──

  test("a paste a package engine's declared form claims is read in the browser and sent nowhere", () => {
    const fetchMock = mockGlobalFetch({});
    const onTestConnection = mock(async () => ({ success: true }));
    const planted = "acmeurlform";
    const catalog = plantedClientCatalog([planted], [], {
      [planted]: withUrlForm({ schemes: [[planted, 7443, "require"]], queryParameter: "ticket" }),
    }).client;
    const marker = crypto.randomUUID();
    const other = crypto.randomUUID();
    const methods = ["log", "info", "warn", "error", "debug"] as const;
    const spies = methods.map((method) => spyOn(console, method));
    try {
      const { result } = renderHook(() => useConnectionForm({ ...defaultProps, onTestConnection }), { catalog });
      act(() => result.current.setPasteInput(`${planted}://ignored:${other}@db.example.test?ticket=${marker}`));
      act(() => result.current.handlePasteConnectionString());

      expect(result.current.type).toBe(planted);
      expect(result.current.host).toBe("db.example.test");
      expect(result.current.port).toBe("7443");
      expect(result.current.sslMode).toBe("require");
      expect(result.current.fieldValues.password).toBe(marker);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(onTestConnection).not.toHaveBeenCalled();
      const shown = [
        result.current.host,
        result.current.port,
        result.current.name,
        result.current.connectionString,
        result.current.pasteInput,
        result.current.testResult?.message ?? "",
      ];
      for (const text of shown) expect(text).not.toContain(marker);
      const logged = JSON.stringify(spies.flatMap((spy) => spy.mock.calls));
      expect(logged).not.toContain(marker);
      expect(logged).not.toContain(other);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  // ── buildConnection with the Elasticsearch API key pair ─────────────────

  test("buildConnection includes the Elasticsearch API key pair", async () => {
    const fetchMock = mockGlobalFetch({
      "/api/db/test-connection": { ok: true, json: { success: true, latency: 20 } },
    });

    const { result } = renderHook(() => useConnectionForm(defaultProps));
    act(() => result.current.setType("postgres"));

    act(() => {
      result.current.setType("elasticsearch");
      result.current.setApiKeyId("seed-key-id");
      result.current.setApiKeySecret("seed-key-secret");
    });

    await act(async () => {
      await result.current.handleTestConnection();
    });

    const testCall = fetchMock.mock.calls.find(
      (call) => typeof call[0] === "string" && call[0].includes("/api/db/test-connection"),
    );
    const body = JSON.parse(testCall![1]!.body as string);
    expect(body.apiKeyId).toBe("seed-key-id");
    expect(body.apiKeySecret).toBe("seed-key-secret");
  });

  test("an API key pair typed for another engine is not sent", async () => {
    // The fields are on elasticsearch's connectionFields list, not on a type
    // branch inside buildConnection. Carrying them onto OpenSearch would store a
    // pair that engine refuses.
    const fetchMock = mockGlobalFetch({
      "/api/db/test-connection": { ok: true, json: { success: true, latency: 20 } },
    });

    const { result } = renderHook(() => useConnectionForm(defaultProps));
    act(() => result.current.setType("postgres"));

    act(() => {
      result.current.setType("opensearch");
      result.current.setApiKeyId("seed-key-id");
      result.current.setApiKeySecret("seed-key-secret");
    });

    await act(async () => {
      await result.current.handleTestConnection();
    });

    const testCall = fetchMock.mock.calls.find(
      (call) => typeof call[0] === "string" && call[0].includes("/api/db/test-connection"),
    );
    const body = JSON.parse(testCall![1]!.body as string);
    expect(body.apiKeyId).toBeUndefined();
    expect(body.apiKeySecret).toBeUndefined();
  });

  test("buildConnection includes the Trino schema", async () => {
    const fetchMock = mockGlobalFetch({
      "/api/db/test-connection": { ok: true, json: { success: true, latency: 20 } },
    });

    const { result } = renderHook(() => useConnectionForm(defaultProps));
    act(() => result.current.setType("postgres"));

    act(() => {
      result.current.setType("trino");
      result.current.setSchema("default");
    });

    await act(async () => {
      await result.current.handleTestConnection();
    });

    const testCall = fetchMock.mock.calls.find(
      (call) => typeof call[0] === "string" && call[0].includes("/api/db/test-connection"),
    );
    const body = JSON.parse(testCall![1]!.body as string);
    expect(body.schema).toBe("default");
  });

  test.each(["default", ""])("saving an edited Trino connection writes schema %s", async (schema) => {
    mockGlobalFetch({
      "/api/db/test-connection": { ok: true, json: { success: true } },
    });
    const onConnect = mock<(connection: DatabaseConnection) => void>(() => {});
    const editConnection: DatabaseConnection = {
      id: "trino-1",
      name: "Trino",
      type: "trino",
      host: "localhost",
      database: "memory",
      schema: "tiny",
      createdAt: new Date(),
    };
    const { result } = renderHook(() => useConnectionForm({ ...defaultProps, onConnect, editConnection }));
    act(() => result.current.setSchema(schema));
    await act(async () => {
      await result.current.handleConnect();
    });
    expect(onConnect).toHaveBeenCalledWith(expect.objectContaining({ database: "memory" }));
    const saved = onConnect.mock.calls[0]![0];
    expect(saved.schema).toBe(schema || undefined);
  });

  test("a schema typed for another engine is not sent", async () => {
    const fetchMock = mockGlobalFetch({
      "/api/db/test-connection": { ok: true, json: { success: true, latency: 20 } },
    });

    const { result } = renderHook(() => useConnectionForm(defaultProps));
    act(() => result.current.setType("postgres"));

    act(() => {
      result.current.setType("postgres");
      result.current.setSchema("default");
    });

    await act(async () => {
      await result.current.handleTestConnection();
    });

    const testCall = fetchMock.mock.calls.find(
      (call) => typeof call[0] === "string" && call[0].includes("/api/db/test-connection"),
    );
    const body = JSON.parse(testCall![1]!.body as string);
    expect(body.schema).toBeUndefined();
  });

  test("populates the Trino schema in edit mode, and clears it when there is none", () => {
    const withSchema: DatabaseConnection = {
      id: "m1",
      name: "Shop",
      type: "trino",
      host: "trino.internal",
      port: 8080,
      database: "memory",
      schema: "default",
      createdAt: new Date(),
    };
    const withoutSchema: DatabaseConnection = {
      id: "m2",
      name: "Other",
      type: "trino",
      host: "trino-2.internal",
      port: 8080,
      database: "memory",
      createdAt: new Date(),
    };

    const { result, rerender } = renderHook((props) => useConnectionForm(props), {
      initialProps: { ...defaultProps, editConnection: withSchema },
    });

    expect(result.current.schema).toBe("default");

    rerender({ ...defaultProps, editConnection: withoutSchema });

    expect(result.current.schema).toBe("");
  });

  test("clearing the modal clears the schema before the next new connection", () => {
    const { result, rerender } = renderHook((props) => useConnectionForm(props), {
      initialProps: { ...defaultProps, isOpen: true },
    });
    act(() => result.current.setType("postgres"));

    act(() => {
      result.current.setType("trino");
      result.current.setSchema("default");
    });

    expect(result.current.schema).toBe("default");

    rerender({ ...defaultProps, isOpen: false });

    expect(result.current.schema).toBe("");
  });

  // ── buildConnection with MSSQL instanceName ────────────────────────────

  test("buildConnection includes MSSQL instanceName", async () => {
    const fetchMock = mockGlobalFetch({
      "/api/db/test-connection": { ok: true, json: { success: true, latency: 20 } },
    });

    const { result } = renderHook(() => useConnectionForm(defaultProps));
    act(() => result.current.setType("postgres"));

    act(() => {
      result.current.setType("mssql");
      result.current.setInstanceName("SQLEXPRESS");
    });

    await act(async () => {
      await result.current.handleTestConnection();
    });

    const testCall = fetchMock.mock.calls.find(
      (call) => typeof call[0] === "string" && call[0].includes("/api/db/test-connection"),
    );
    const body = JSON.parse(testCall![1]!.body as string);
    expect(body.instanceName).toBe("SQLEXPRESS");
  });

  // ── handleConnect sets network error on fetch failure ──────────────────

  test("handleConnect sets network error on fetch failure", async () => {
    globalThis.fetch = (async () => {
      throw new Error("Network error");
    }) as unknown as typeof fetch;

    const { result } = renderHook(() => useConnectionForm(defaultProps));
    act(() => result.current.setType("postgres"));

    await act(async () => {
      await result.current.handleConnect();
    });

    expect(result.current.testResult).not.toBeNull();
    expect(result.current.testResult!.tone).toBe("error");
    expect(result.current.testResult!.message).toContain("Network error");
  });

  // ── handlePasteConnectionString for MongoDB ────────────────────────────

  test("handlePasteConnectionString sets MongoDB connectionString mode", () => {
    const { result } = renderHook(() => useConnectionForm(defaultProps));

    act(() => {
      result.current.setPasteInput("mongodb://admin:pass@mongo.example.com:27017/mydb");
    });

    act(() => {
      result.current.handlePasteConnectionString();
    });

    expect(result.current.type).toBe("mongodb");
    expect(result.current.connectionString).toBe("mongodb://admin:pass@mongo.example.com:27017/mydb");
    expect(result.current.mongoConnectionMode).toBe("connectionString");
  });

  // #842: an unescaped "@" in the credentials makes the auth/host split ambiguous.
  test("handlePasteConnectionString warns instead of guessing at ambiguous MongoDB credentials", () => {
    const { result } = renderHook(() => useConnectionForm(defaultProps));

    act(() => {
      result.current.setPasteInput("mongodb://user:p@ss:w#rd@realhost/db");
    });
    act(() => {
      result.current.handlePasteConnectionString();
    });

    expect(result.current.testResult!.tone).toBe("warning");
    expect(result.current.testResult!.message).toContain("more than one unescaped");
    // the guess is not written into the fields - they stay at the form's own defaults
    expect(result.current.host).toBe("localhost");
    expect(result.current.user).toBe("");
    expect(result.current.password).toBe("");
  });

  // #1211: tedious reaches SQL Server over TCP only, so an np:/lpc: server cannot be honoured.
  test("handlePasteConnectionString warns instead of filling host from a named-pipes server", () => {
    const { result } = renderHook(() => useConnectionForm(defaultProps));

    act(() => {
      result.current.setPasteInput("Server=np:myserver;Database=mydb;");
    });
    act(() => {
      result.current.handlePasteConnectionString();
    });

    expect(result.current.type).toBe("mssql");
    expect(result.current.testResult!.tone).toBe("warning");
    expect(result.current.testResult!.message).toContain('"np:"');
    expect(result.current.host).toBe("localhost");
    // The form opened on PostgreSQL; its 5432 must not survive the switch to SQL Server.
    expect(result.current.port).toBe("1433");
    expect(result.current.database).toBe("mydb");
  });

  // #842: AWS DocumentDB's own console gives out `tlsCAFile=global-bundle.pem`, a path on
  // the machine that pasted it, not the one running the server process.
  test("handlePasteConnectionString warns when a MongoDB URI carries a file-path TLS parameter", () => {
    const { result } = renderHook(() => useConnectionForm(defaultProps));

    act(() => {
      result.current.setPasteInput("mongodb://user:pass@host:27017/db?tls=true&tlsCAFile=global-bundle.pem");
    });
    act(() => {
      result.current.handlePasteConnectionString();
    });

    expect(result.current.testResult!.tone).toBe("warning");
    expect(result.current.testResult!.message).toContain("tlsCAFile=global-bundle.pem");
    expect(result.current.testResult!.message).toContain("CA field");
    // the mode that shows the CA box and says to paste into it
    expect(result.current.sslMode).toBe("verify-ca");
    // the fields that could be read were still filled in
    expect(result.current.host).toBe("host");
  });

  // ── handlePasteConnectionString for Couchbase ──────────────────────────

  test("handlePasteConnectionString sets Couchbase bucket and connectionString mode", () => {
    const { result } = renderHook(() => useConnectionForm(defaultProps));

    act(() => {
      result.current.setPasteInput("couchbase://admin:pass@cb.example.com:8091/travel");
    });

    act(() => {
      result.current.handlePasteConnectionString();
    });

    expect(result.current.type).toBe("couchbase");
    expect(result.current.host).toBe("cb.example.com");
    expect(result.current.port).toBe("8091");
    // The bucket rides in the `database` field.
    expect(result.current.database).toBe("travel");
    expect(result.current.connectionString).toBe("couchbase://admin:pass@cb.example.com:8091/travel");
    expect(result.current.mongoConnectionMode).toBe("connectionString");
  });

  // ── handlePasteConnectionString does nothing for empty input ───────────

  test("handlePasteConnectionString does nothing for empty input", () => {
    const { result } = renderHook(() => useConnectionForm(defaultProps));

    act(() => {
      result.current.setPasteInput("   ");
    });

    act(() => {
      result.current.handlePasteConnectionString();
    });

    // testResult should remain null — no action taken
    expect(result.current.testResult).toBeNull();
  });

  // ── onTestConnection adapter (platform embedding) ───────────────────────

  test("handleTestConnection uses onTestConnection adapter on success", async () => {
    const fetchMock = mockGlobalFetch({});
    const onTestConnection = mock(async () => ({ success: true, latency: 42 }));

    const { result } = renderHook(() => useConnectionForm({ ...defaultProps, onTestConnection }));
    act(() => result.current.setType("postgres"));

    await act(async () => {
      await result.current.handleTestConnection();
    });

    // The adapter replaces the built-in fetch entirely
    expect(onTestConnection).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.current.testResult?.tone).toBe("success");
    expect(result.current.testResult?.message).toBe("Connected successfully (42ms)");
    expect(result.current.testResult?.latency).toBe(42);
  });

  test("handleTestConnection uses onTestConnection adapter error on failure", async () => {
    mockGlobalFetch({});
    const onTestConnection = mock(async () => ({ success: false, error: "Auth failed" }));

    const { result } = renderHook(() => useConnectionForm({ ...defaultProps, onTestConnection }));
    act(() => result.current.setType("postgres"));

    await act(async () => {
      await result.current.handleTestConnection();
    });

    expect(result.current.testResult?.tone).toBe("error");
    expect(result.current.testResult?.message).toBe("Auth failed");
  });

  test("handleConnect uses onTestConnection adapter and connects on success", async () => {
    const fetchMock = mockGlobalFetch({});
    const onTestConnection = mock(async () => ({ success: true }));

    const { result } = renderHook(() => useConnectionForm({ ...defaultProps, onTestConnection }));
    act(() => result.current.setType("postgres"));

    act(() => {
      result.current.setName("Adapter Conn");
    });

    await act(async () => {
      await result.current.handleConnect();
    });

    expect(onTestConnection).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(defaultProps.onConnect).toHaveBeenCalledTimes(1);
    // Form is reset after a successful connect
    expect(result.current.name).toBe("");
  });

  // ── an addressing field is written when, and only when, the engine takes it ───

  test("a Redis ACL username reaches the saved connection", async () => {
    // `RedisProvider.connect()` passes `config.user` to ioredis as `username`, and its
    // docblock records the two-arm measurement behind it (#502): without it `ACL WHOAMI`
    // answered `default`, so a restricted principal reported full health. That repair is
    // only reachable if the write list names the field, and it did not - the value was
    // discarded between the box the user typed it into and the driver that needed it.
    //
    // What this test pins is the MECHANISM: given a list that names `user`, the field
    // survives the save. It cannot pin the list itself, because this file mocks
    // `@/lib/db-ui-config` - that is what
    // tests/unit/lib/db-ui-config.test.ts does, deriving each engine's fields from
    // whether its provider source ever reads them.
    mockGlobalFetch({
      "/api/db/test-connection": { ok: true, json: { success: true, latency: 5 } },
    });

    const onConnect = mock(() => {});
    const { result } = renderHook(() => useConnectionForm({ ...defaultProps, onConnect }));
    act(() => result.current.setType("postgres"));

    act(() => {
      result.current.setType("redis");
      result.current.setUser("probe");
      result.current.setPassword("probepw");
    });

    await act(async () => {
      await result.current.handleConnect();
    });

    const saved = (onConnect.mock.calls as unknown[][])[0][0] as DatabaseConnection;
    expect(saved.user).toBe("probe");
    expect(saved.password).toBe("probepw");
  });

  test("a user name typed for an engine that takes one and no database is saved, and a database is not", async () => {
    // A planted engine whose fields take a user and no database: the user is written, and the database is not, because
    // the engine takes none, and were a value to arrive anyway - a stale form state, a future edit to the modal -
    // nothing carries it onto the connection.
    const engine = "acmeusernodb";
    const catalog = plantedClientCatalog([engine]).client;
    mockGlobalFetch({
      "/api/db/test-connection": { ok: true, json: { success: true, latency: 5 } },
    });

    const onConnect = mock(() => {});
    const { result } = renderHook(() => useConnectionForm({ ...defaultProps, onConnect }), { catalog });
    act(() => result.current.setType("postgres"));

    act(() => {
      result.current.setType(engine);
      result.current.setUser("reader");
      result.current.setDatabase("ignored");
      result.current.setHost("db.example.com");
    });

    await act(async () => {
      await result.current.handleConnect();
    });

    const saved = (onConnect.mock.calls as unknown[][])[0][0] as DatabaseConnection;
    expect(saved.user).toBe("reader");
    expect(saved.database).toBeUndefined();
    // Non-vacuous: the connection WAS built, and the fields the engine does take survived.
    expect(saved.host).toBe("db.example.com");
    expect<string>(saved.type).toBe(engine);
  });
});

describe("readOnlyControl (#1089)", () => {
  const own: DatabaseConnection = { id: "own", name: "Own", type: "postgres", createdAt: new Date(0) };
  const seedCopy: DatabaseConnection = {
    id: "seed:prod",
    seedId: "prod",
    name: "Prod",
    type: "postgres",
    createdAt: new Date(0),
  };

  test("the toggle on a new connection and on one of the user's own, where every write path is gated", () => {
    expect(readOnlyControl("guarded", null)).toBe("toggle");
    expect(readOnlyControl("guarded", undefined)).toBe("toggle");
    expect(readOnlyControl("guarded", own)).toBe("toggle");
  });

  test("no toggle on a copy of a guarded seed, whose id the server re-resolves from the operator's file", () => {
    // The server discards the copy's fields, so a toggle there would change nothing it claims to.
    expect(readOnlyControl("guarded", seedCopy)).toBe("none");
  });

  test("the fixed label where Studio has no write path, a seed copy included, since nothing can change it", () => {
    expect(readOnlyControl("none", null)).toBe("fixed");
    expect(readOnlyControl("none", own)).toBe("fixed");
    expect(readOnlyControl("none", seedCopy)).toBe("fixed");
  });

  test("nothing where a write path is open", () => {
    expect(readOnlyControl("open", null)).toBe("none");
    expect(readOnlyControl("open", own)).toBe("none");
    expect(readOnlyControl("open", seedCopy)).toBe("none");
  });
});

describe("the dataServers field", () => {
  const props = {
    isOpen: true,
    onClose: mock(() => {}),
    onConnect: mock<(connection: DatabaseConnection) => void>(() => {}),
    onTestConnection: async () => ({ success: true }),
    editConnection: null as DatabaseConnection | null,
  };
  beforeEach(() => {
    props.onConnect.mockClear();
  });

  test("typed text is saved as typed for a type that takes the field", async () => {
    const { result } = renderHook(() => useConnectionForm(props));
    act(() => result.current.setType("oxia"));
    act(() => result.current.setDataServers("  a.internal:6648, b.internal:6648 "));
    await act(async () => {
      await result.current.handleConnect();
    });
    expect(props.onConnect).toHaveBeenCalledTimes(1);
    expect(props.onConnect.mock.calls[0][0].dataServers).toBe("  a.internal:6648, b.internal:6648 ");
  });

  test.each(["", "   "])("an empty or blank box writes no key (%p)", async (typed) => {
    const { result } = renderHook(() => useConnectionForm(props));
    act(() => result.current.setType("oxia"));
    act(() => result.current.setDataServers(typed));
    await act(async () => {
      await result.current.handleConnect();
    });
    expect(props.onConnect).toHaveBeenCalledTimes(1);
    expect(props.onConnect.mock.calls[0][0]).not.toHaveProperty("dataServers");
  });

  test("a type that does not take the field drops it", async () => {
    const { result } = renderHook(() => useConnectionForm(props));
    act(() => result.current.setType("oxia"));
    act(() => result.current.setDataServers("a.internal:6648"));
    act(() => result.current.setType("postgres"));
    await act(async () => {
      await result.current.handleConnect();
    });
    expect(props.onConnect).toHaveBeenCalledTimes(1);
    expect(props.onConnect.mock.calls[0][0]).not.toHaveProperty("dataServers");
  });

  test("editing a connection without one shows an empty box", () => {
    const listed: DatabaseConnection = {
      id: "c1",
      name: "Cluster",
      type: "oxia",
      host: "a.internal",
      port: 6648,
      dataServers: "a.internal:6648",
      createdAt: new Date(),
    };
    const unlisted: DatabaseConnection = {
      id: "c2",
      name: "Other cluster",
      type: "oxia",
      host: "b.internal",
      port: 6648,
      createdAt: new Date(),
    };

    const { result, rerender } = renderHook((p) => useConnectionForm(p), {
      initialProps: { ...props, editConnection: listed },
    });
    expect(result.current.dataServers).toBe("a.internal:6648");

    rerender({ ...props, editConnection: unlisted });
    expect(result.current.dataServers).toBe("");
  });

  test("emptying the box of an edited connection clears the list it had", async () => {
    // The text box owns the field: a list kept from the stored connection would keep sending the
    // token to servers the user took off it.
    const listed: DatabaseConnection = {
      id: "c1",
      name: "Cluster",
      type: "oxia",
      host: "a.internal",
      port: 6648,
      dataServers: "a.internal:6648,b.internal:6648",
      createdAt: new Date(),
    };
    const { result } = renderHook(() => useConnectionForm({ ...props, editConnection: listed }));
    expect(result.current.dataServers).toBe("a.internal:6648,b.internal:6648");
    act(() => result.current.setDataServers(""));
    await act(async () => {
      await result.current.handleConnect();
    });
    expect(props.onConnect).toHaveBeenCalledTimes(1);
    expect(props.onConnect.mock.calls[0][0]).not.toHaveProperty("dataServers");
  });

  test("closing the dialog resets it", () => {
    const { result, rerender } = renderHook((p) => useConnectionForm(p), {
      initialProps: { ...props, isOpen: true },
    });
    act(() => result.current.setType("postgres"));
    act(() => result.current.setType("oxia"));
    act(() => result.current.setDataServers("a.internal:6648"));
    expect(result.current.dataServers).toBe("a.internal:6648");

    rerender({ ...props, isOpen: false });
    rerender({ ...props, isOpen: true, editConnection: null });
    expect(result.current.dataServers).toBe("");
    expect(CONNECTION_FORM_DEFAULTS.dataServers).toBe("");
  });
});

describe("the warehouse field (Databend design 6.1)", () => {
  const props = {
    isOpen: true,
    onClose: mock(() => {}),
    onConnect: mock<(connection: DatabaseConnection) => void>(() => {}),
    onTestConnection: async () => ({ success: true }),
    editConnection: null as DatabaseConnection | null,
  };
  beforeEach(() => {
    props.onConnect.mockClear();
  });

  const saved = async (result: { current: ReturnType<typeof useConnectionForm> }) => {
    await act(async () => {
      await result.current.handleConnect();
    });
    expect(props.onConnect).toHaveBeenCalledTimes(1);
    return props.onConnect.mock.calls[0][0];
  };

  test("buildConnection carries the warehouse for a type that takes the field", async () => {
    const { result } = renderHook(() => useConnectionForm(props));
    act(() => result.current.setType("databend"));
    act(() => result.current.setUser("cloudapp"));
    act(() => result.current.setWarehouse("small-xy2t"));
    expect((await saved(result)).warehouse).toBe("small-xy2t");
  });

  test("an empty box writes no key, and a type that does not take the field drops it", async () => {
    const empty = renderHook(() => useConnectionForm(props));
    act(() => empty.result.current.setType("databend"));
    act(() => empty.result.current.setUser("root"));
    expect(await saved(empty.result)).not.toHaveProperty("warehouse");

    props.onConnect.mockClear();
    const switched = renderHook(() => useConnectionForm(props));
    act(() => switched.result.current.setType("databend"));
    act(() => switched.result.current.setWarehouse("small-xy2t"));
    act(() => switched.result.current.setType("postgres"));
    expect(await saved(switched.result)).not.toHaveProperty("warehouse");
  });

  test("editing loads the stored warehouse, and a connection without one shows an empty box", () => {
    const named: DatabaseConnection = {
      id: "c1",
      name: "Cloud",
      type: "databend",
      host: "tenant.gw.aws-us-east-2.default.databend.com",
      port: 443,
      warehouse: "small-xy2t",
      createdAt: new Date(),
    };
    const unnamed: DatabaseConnection = { ...named, id: "c2", warehouse: undefined };
    const { result, rerender } = renderHook((p) => useConnectionForm(p), {
      initialProps: { ...props, editConnection: named },
    });
    expect(result.current.warehouse).toBe("small-xy2t");
    rerender({ ...props, editConnection: unnamed });
    expect(result.current.warehouse).toBe("");
  });

  test("closing the dialog resets it", () => {
    const { result, rerender } = renderHook((p) => useConnectionForm(p), {
      initialProps: { ...props, isOpen: true },
    });
    act(() => result.current.setType("databend"));
    act(() => result.current.setWarehouse("small-xy2t"));
    rerender({ ...props, isOpen: false });
    rerender({ ...props, isOpen: true, editConnection: null });
    expect(result.current.warehouse).toBe("");
    expect(CONNECTION_FORM_DEFAULTS.warehouse).toBe("");
  });
});

describe("Snowflake's sign-in method, key, passphrase and role", () => {
  const props = {
    isOpen: true,
    onClose: mock(() => {}),
    onConnect: mock<(connection: DatabaseConnection) => void>(() => {}),
    onTestConnection: async () => ({ success: true }),
    editConnection: null as DatabaseConnection | null,
  };
  beforeEach(() => {
    props.onConnect.mockClear();
  });

  const saved = async (result: { current: ReturnType<typeof useConnectionForm> }) => {
    await act(async () => {
      await result.current.handleConnect();
    });
    expect(props.onConnect).toHaveBeenCalledTimes(1);
    return props.onConnect.mock.calls[0][0];
  };

  const PEM = "-----BEGIN PRIVATE KEY-----\r\nstand-in\r\n-----END PRIVATE KEY-----\n";

  test("buildConnection carries the four fields byte for byte for a type that takes them", async () => {
    const { result } = renderHook(() => useConnectionForm(props));
    act(() => result.current.setType("snowflake"));
    act(() => result.current.setHost("myorg-myaccount"));
    act(() => result.current.setUser("studio_svc"));
    act(() => result.current.setPrivateKey(PEM));
    act(() => result.current.setPrivateKeyPassphrase("stand-in-pass"));
    act(() => result.current.setRole('"Studio RO"'));
    const connection = await saved(result);
    expect(connection.authMethod).toBe("keypair");
    expect(connection.privateKey).toBe(PEM);
    expect(connection.privateKeyPassphrase).toBe("stand-in-pass");
    expect(connection.role).toBe('"Studio RO"');
  });

  test("empty boxes write no key, and a type that does not take the fields drops them", async () => {
    const empty = renderHook(() => useConnectionForm(props));
    act(() => empty.result.current.setType("snowflake"));
    const blank = await saved(empty.result);
    for (const field of ["privateKey", "privateKeyPassphrase", "role"]) expect(blank).not.toHaveProperty(field);

    props.onConnect.mockClear();
    const switched = renderHook(() => useConnectionForm(props));
    act(() => switched.result.current.setType("snowflake"));
    act(() => switched.result.current.setAuthMethod("pat"));
    act(() => switched.result.current.setPrivateKey(PEM));
    act(() => switched.result.current.setRole("STUDIO_RO"));
    act(() => switched.result.current.setType("postgres"));
    const other = await saved(switched.result);
    for (const field of ["authMethod", "privateKey", "privateKeyPassphrase", "role"]) {
      expect(other).not.toHaveProperty(field);
    }
  });

  test("editing loads the stored four, and a connection without them shows the defaults", () => {
    const stored: DatabaseConnection = {
      id: "c1",
      name: "Account",
      type: "snowflake",
      host: "myorg-myaccount",
      authMethod: "pat",
      privateKey: PEM,
      privateKeyPassphrase: "stand-in-pass",
      role: "STUDIO_RO",
      createdAt: new Date(),
    };
    const bare: DatabaseConnection = {
      ...stored,
      id: "c2",
      authMethod: undefined,
      privateKey: undefined,
      privateKeyPassphrase: undefined,
      role: undefined,
    };
    const { result, rerender } = renderHook((p) => useConnectionForm(p), {
      initialProps: { ...props, editConnection: stored },
    });
    expect(result.current.authMethod).toBe("pat");
    expect(result.current.privateKey).toBe(PEM);
    expect(result.current.privateKeyPassphrase).toBe("stand-in-pass");
    expect(result.current.role).toBe("STUDIO_RO");
    rerender({ ...props, editConnection: bare });
    expect(result.current.authMethod).toBe("keypair");
    expect(result.current.privateKey).toBe("");
    expect(result.current.privateKeyPassphrase).toBe("");
    expect(result.current.role).toBe("");
  });

  const keyPairForm = () => {
    const rendered = renderHook(() => useConnectionForm(props));
    act(() => rendered.result.current.setType("snowflake"));
    act(() => rendered.result.current.setHost("myorg-myaccount"));
    act(() => rendered.result.current.setUser("studio_svc"));
    act(() => rendered.result.current.setRole("STUDIO_RO"));
    return rendered;
  };

  test("a key pair saves the key and the passphrase byte for byte and no token", async () => {
    const { result } = keyPairForm();
    act(() => result.current.setPrivateKey(PEM));
    act(() => result.current.setPrivateKeyPassphrase("stand-in-pass"));
    // A value typed into the hidden token box under another method is never saved with a key pair.
    act(() => result.current.setPassword("left-behind"));
    const connection = await saved(result);
    expect(connection.authMethod).toBe("keypair");
    expect(connection.privateKey).toBe(PEM);
    expect(connection.privateKeyPassphrase).toBe("stand-in-pass");
    expect(connection.role).toBe("STUDIO_RO");
    expect(connection).not.toHaveProperty("password");
  });

  test("switching to an access token clears the key and the passphrase, and saves the token alone", async () => {
    const { result } = keyPairForm();
    act(() => result.current.setPrivateKey(PEM));
    act(() => result.current.setPrivateKeyPassphrase("stand-in-pass"));
    act(() => result.current.setAuthMethod("pat"));
    expect(result.current.privateKey).toBe("");
    expect(result.current.privateKeyPassphrase).toBe("");
    act(() => result.current.setPassword("S-TOKEN"));
    const connection = await saved(result);
    expect(connection.authMethod).toBe("pat");
    expect(connection.password).toBe("S-TOKEN");
    expect(connection).not.toHaveProperty("privateKey");
    expect(connection).not.toHaveProperty("privateKeyPassphrase");
  });

  test("switching back to a key pair clears the token", () => {
    const { result } = keyPairForm();
    act(() => result.current.setAuthMethod("pat"));
    act(() => result.current.setPassword("S-TOKEN"));
    act(() => result.current.setAuthMethod("keypair"));
    expect(result.current.password).toBe("");
    expect(result.current.authMethod).toBe("keypair");
  });

  test("an edited key-pair connection switched to a token and back holds no key until one is pasted again", async () => {
    const stored: DatabaseConnection = {
      id: "c1",
      name: "Account",
      type: "snowflake",
      host: "myorg-myaccount",
      user: "studio_svc",
      authMethod: "keypair",
      privateKey: PEM,
      privateKeyPassphrase: "stand-in-pass",
      role: "STUDIO_RO",
      createdAt: new Date(),
    };
    const { result } = renderHook(() => useConnectionForm({ ...props, editConnection: stored }));
    expect(result.current.privateKey).toBe(PEM);
    act(() => result.current.setAuthMethod("pat"));
    act(() => result.current.setAuthMethod("keypair"));
    expect(result.current.privateKey).toBe("");
    expect(result.current.privateKeyPassphrase).toBe("");
    act(() => result.current.setAuthMethod("pat"));
    act(() => result.current.setPassword("S-TOKEN"));
    const connection = await saved(result);
    expect(connection).toMatchObject({ authMethod: "pat", password: "S-TOKEN" });
    expect(connection).not.toHaveProperty("privateKey");
    expect(connection).not.toHaveProperty("privateKeyPassphrase");
  });

  test("a method set on a type that declares no conditional field clears nothing", () => {
    const { result } = renderHook(() => useConnectionForm(props));
    act(() => result.current.setType("postgres"));
    act(() => result.current.setPassword("pw"));
    act(() => result.current.setAuthMethod("keypair"));
    expect(result.current.password).toBe("pw");
  });

  test("a refusal's fix statement reaches the result the dialog reads, from the route and from an adapter", async () => {
    const statement = "ALTER USER STUDIO_SVC SET RSA_PUBLIC_KEY = 'MIIB'";
    mockGlobalFetch({
      "/api/db/test-connection": {
        status: 401,
        ok: false,
        json: { error: "Snowflake refused the key.", code: "AUTH_ERROR", statusCode: 401, fixStatement: statement },
      },
    });
    try {
      const { result } = renderHook(() => useConnectionForm({ ...props, onTestConnection: undefined }));
      act(() => result.current.setType("postgres"));
      act(() => result.current.setHost("db"));
      await act(async () => {
        await result.current.handleTestConnection();
      });
      expect(result.current.testResult).toEqual({
        tone: "error",
        message: "Snowflake refused the key.",
        fixStatement: statement,
        latency: undefined,
      });
      await act(async () => {
        await result.current.handleConnect();
      });
      expect(result.current.testResult).toEqual({
        tone: "error",
        message: "Snowflake refused the key.",
        fixStatement: statement,
      });
    } finally {
      restoreGlobalFetch();
    }

    const adapted = renderHook(() =>
      useConnectionForm({
        ...props,
        onTestConnection: async () => ({ success: false, error: "Refused.", fixStatement: statement }),
      }),
    );
    act(() => adapted.result.current.setType("postgres"));
    await act(async () => {
      await adapted.result.current.handleTestConnection();
    });
    expect(adapted.result.current.testResult?.fixStatement).toBe(statement);

    // A refusal without one carries no key, and neither does a success.
    const plain = renderHook(() =>
      useConnectionForm({ ...props, onTestConnection: async () => ({ success: false, error: "Refused." }) }),
    );
    act(() => plain.result.current.setType("postgres"));
    await act(async () => {
      await plain.result.current.handleTestConnection();
    });
    expect(plain.result.current.testResult).not.toHaveProperty("fixStatement");
  });

  test("closing the dialog resets them", () => {
    const { result, rerender } = renderHook((p) => useConnectionForm(p), {
      initialProps: { ...props, isOpen: true },
    });
    act(() => result.current.setType("postgres"));
    act(() => result.current.setAuthMethod("pat"));
    act(() => result.current.setPrivateKey(PEM));
    act(() => result.current.setRole("STUDIO_RO"));
    rerender({ ...props, isOpen: false });
    rerender({ ...props, isOpen: true, editConnection: null });
    // With no engine chosen every field is the empty box; choosing Snowflake starts its Sign-in at the key pair.
    expect(result.current.authMethod).toBe("");
    expect(result.current.privateKey).toBe("");
    expect(result.current.role).toBe("");
    expect(CONNECTION_FORM_DEFAULTS.authMethod).toBe("");
    act(() => result.current.setType("snowflake"));
    expect(result.current.authMethod).toBe("keypair");
  });
});

describe("Kubernetes' namespace list, API path and TLS server name", () => {
  const props = {
    isOpen: true,
    onClose: mock(() => {}),
    onConnect: mock<(connection: DatabaseConnection) => void>(() => {}),
    onTestConnection: async () => ({ success: true }),
    editConnection: null as DatabaseConnection | null,
  };
  beforeEach(() => {
    props.onConnect.mockClear();
  });

  const saved = async (result: { current: ReturnType<typeof useConnectionForm> }) => {
    await act(async () => {
      await result.current.handleConnect();
    });
    expect(props.onConnect).toHaveBeenCalledTimes(1);
    return props.onConnect.mock.calls[0][0];
  };

  test("buildConnection carries the three fields, as typed, for a type that takes them", async () => {
    const { result } = renderHook(() => useConnectionForm(props));
    act(() => result.current.setType("kubernetes"));
    act(() => result.current.setNamespaces("shop, web"));
    act(() => result.current.setApiPath("/k8s/clusters/c-1"));
    act(() => result.current.setTlsServerName("api.internal"));
    const connection = await saved(result);
    expect([connection.namespaces, connection.apiPath, connection.tlsServerName]).toEqual([
      "shop, web",
      "/k8s/clusters/c-1",
      "api.internal",
    ]);
    expect(connection).not.toHaveProperty("user");
  });

  test("empty boxes write no key, and a type that does not take the fields drops them", async () => {
    const empty = renderHook(() => useConnectionForm(props));
    act(() => empty.result.current.setType("kubernetes"));
    const blank = await saved(empty.result);
    for (const field of ["namespaces", "apiPath", "tlsServerName"]) expect(blank).not.toHaveProperty(field);

    props.onConnect.mockClear();
    const switched = renderHook(() => useConnectionForm(props));
    act(() => switched.result.current.setType("kubernetes"));
    act(() => switched.result.current.setApiPath("/k8s/clusters/c-1"));
    act(() => switched.result.current.setType("postgres"));
    expect(await saved(switched.result)).not.toHaveProperty("apiPath");
  });

  test("editing loads the stored fields, a connection without them shows empty boxes, and closing resets them", () => {
    const stored: DatabaseConnection = {
      id: "k1",
      name: "Cluster",
      type: "kubernetes",
      host: "rancher.example",
      port: 443,
      namespaces: "shop",
      apiPath: "/k8s/clusters/c-1",
      tlsServerName: "api.internal",
      createdAt: new Date(),
    };
    const bare: DatabaseConnection = {
      ...stored,
      id: "k2",
      namespaces: undefined,
      apiPath: undefined,
      tlsServerName: undefined,
    };
    const { result, rerender } = renderHook((p) => useConnectionForm(p), {
      initialProps: { ...props, editConnection: stored as DatabaseConnection | null },
    });
    expect([result.current.namespaces, result.current.apiPath, result.current.tlsServerName]).toEqual([
      "shop",
      "/k8s/clusters/c-1",
      "api.internal",
    ]);
    rerender({ ...props, editConnection: bare });
    expect([result.current.namespaces, result.current.apiPath, result.current.tlsServerName]).toEqual(["", "", ""]);
    act(() => result.current.setApiPath("/x"));
    rerender({ ...props, isOpen: false });
    rerender({ ...props, isOpen: true, editConnection: null });
    expect(result.current.apiPath).toBe("");
    expect([
      CONNECTION_FORM_DEFAULTS.namespaces,
      CONNECTION_FORM_DEFAULTS.apiPath,
      CONNECTION_FORM_DEFAULTS.tlsServerName,
    ]).toEqual(["", "", ""]);
  });
});

describe("the AMQP port field", () => {
  // No shipped type takes the AMQP port yet, so these cases lend it to PostgreSQL's mocked field list and take it back,
  // which drives the dialog's plumbing for the field before any engine reads it. MySQL stays the type without it.
  const PROBE: DatabaseType = "postgres";
  const props = {
    isOpen: true,
    onClose: mock(() => {}),
    onConnect: mock<(connection: DatabaseConnection) => void>(() => {}),
    onTestConnection: async () => ({ success: true }),
    editConnection: null as DatabaseConnection | null,
  };
  const stored: DatabaseConnection = {
    id: "a1",
    name: "Broker",
    type: PROBE,
    host: "mq.example",
    port: 15672,
    amqpPort: "5671",
    createdAt: new Date(),
  };
  beforeEach(() => {
    props.onConnect.mockClear();
    MOCK_CONNECTION_FIELDS[PROBE] = ["host", "port", "user", "password", "database", "amqpPort"];
  });
  afterEach(() => {
    delete MOCK_CONNECTION_FIELDS[PROBE];
  });

  const saved = async (result: { current: ReturnType<typeof useConnectionForm> }) => {
    props.onConnect.mockClear();
    await act(async () => {
      await result.current.handleConnect();
    });
    expect(props.onConnect).toHaveBeenCalledTimes(1);
    const connection = props.onConnect.mock.calls[0][0] as DatabaseConnection;
    // The save reset the new connection, which names no engine again: the test goes on with the engine it saved.
    act(() => result.current.setType(connection.type as DatabaseType));
    return connection;
  };

  test("buildConnection carries the port as typed for a type that takes it", async () => {
    const { result } = renderHook(() => useConnectionForm(props));
    act(() => result.current.setType(PROBE));
    act(() => result.current.setAmqpPort("5672"));
    expect((await saved(result)).amqpPort).toBe("5672");
    // A new connection's save clears the form, so the next one typed into the open dialog starts without the port.
    expect(result.current.amqpPort).toBe("");
  });

  test("an import fills the port for a type that takes it, and a type without the field refuses the entry", () => {
    const imported = { name: "broker", fields: { host: "mq.example", amqpPort: "5672" }, notices: [] };
    const taking = renderHook(() => useConnectionForm(props)).result;
    act(() => taking.current.setType(PROBE));
    act(() => taking.current.applyImported(imported));
    expect([taking.current.host, taking.current.amqpPort, taking.current.testResult?.tone]).toEqual([
      "mq.example",
      "5672",
      "success",
    ]);

    const refusing = renderHook(() => useConnectionForm(props)).result;
    act(() => refusing.current.setType("mysql"));
    const hostBefore = refusing.current.host;
    act(() => refusing.current.applyImported(imported));
    expect(refusing.current.testResult).toEqual({
      tone: "error",
      message: "The imported entry names a field this connection type does not take, so nothing was filled.",
    });
    expect([refusing.current.host, refusing.current.amqpPort]).toEqual([hostBefore, ""]);
  });

  test("an empty or blank box writes no key, and a type that does not take the field drops it", async () => {
    const { result } = renderHook(() => useConnectionForm(props));
    act(() => result.current.setType(PROBE));
    expect(await saved(result)).not.toHaveProperty("amqpPort");
    act(() => result.current.setAmqpPort("   "));
    expect(await saved(result)).not.toHaveProperty("amqpPort");

    act(() => result.current.setAmqpPort("5672"));
    act(() => result.current.setType("mysql"));
    expect(await saved(result)).not.toHaveProperty("amqpPort");
  });

  test("an edit that changes only the port reaches the saved connection", async () => {
    // The payload is memoized over its fields: a port missing from its dependency list leaves the first value in place.
    const { result } = renderHook(() => useConnectionForm(props));
    act(() => result.current.setType(PROBE));
    act(() => result.current.setAmqpPort("5672"));
    expect((await saved(result)).amqpPort).toBe("5672");
    act(() => result.current.setAmqpPort("5671"));
    expect((await saved(result)).amqpPort).toBe("5671");
  });

  test("editing a stored port: saved unchanged it stays, emptied or on a type without the field it is dropped", async () => {
    const { result } = renderHook(() => useConnectionForm({ ...props, editConnection: stored }));
    expect((await saved(result)).amqpPort).toBe("5671");
    act(() => result.current.setAmqpPort(""));
    expect(await saved(result)).not.toHaveProperty("amqpPort");
    act(() => result.current.setAmqpPort("5672"));
    act(() => result.current.setType("mysql"));
    expect(await saved(result)).not.toHaveProperty("amqpPort");
  });

  test("editing loads the stored port, a connection without one shows an empty box, and closing resets it", () => {
    const bare: DatabaseConnection = { ...stored, id: "a2", amqpPort: undefined };
    const { result, rerender } = renderHook((p) => useConnectionForm(p), {
      initialProps: { ...props, editConnection: stored as DatabaseConnection | null },
    });
    expect(result.current.amqpPort).toBe("5671");
    rerender({ ...props, editConnection: bare });
    expect(result.current.amqpPort).toBe("");
    act(() => result.current.setAmqpPort("5672"));
    rerender({ ...props, isOpen: false });
    rerender({ ...props, isOpen: true, editConnection: null });
    expect(result.current.amqpPort).toBe("");
    expect(CONNECTION_FORM_DEFAULTS.amqpPort).toBe("");
  });
});

describe("the form checks before Test Connection and Save (Databend design 6.3)", () => {
  const props = {
    isOpen: true,
    onClose: mock(() => {}),
    onConnect: mock<(connection: DatabaseConnection) => void>(() => {}),
    onTestConnection: mock(async () => ({ success: true })),
    editConnection: null as DatabaseConnection | null,
  };
  beforeEach(() => {
    props.onConnect.mockClear();
    props.onTestConnection.mockClear();
  });

  const form = (type: DatabaseType, user: string, warehouse: string) => {
    const { result } = renderHook(() => useConnectionForm(props));
    act(() => result.current.setType(type));
    act(() => result.current.setUser(user));
    act(() => result.current.setWarehouse(warehouse));
    return result;
  };
  const pressBoth = async (result: { current: ReturnType<typeof useConnectionForm> }) => {
    await act(async () => {
      await result.current.handleTestConnection();
    });
    const tested = result.current.testResult;
    await act(async () => {
      await result.current.handleConnect();
    });
    return { tested, saved: result.current.testResult };
  };

  test("an empty User blocks Test Connection and Save with its sentence, and nothing is sent", async () => {
    const result = form("databend", "", "");
    const refusal = { tone: "error" as const, message: MOCK_USER_REQUIRED };
    expect(await pressBoth(result)).toEqual({ tested: refusal, saved: refusal });
    expect(props.onTestConnection).not.toHaveBeenCalled();
    expect(props.onConnect).not.toHaveBeenCalled();
  });

  test.each([
    ["a space", "small xy"],
    ["64 characters", "w".repeat(64)],
  ])("a Warehouse with %s is refused naming the field, never the value", async (_case, warehouse) => {
    const result = form("databend", "root", warehouse);
    const refusal = { tone: "error" as const, message: MOCK_WAREHOUSE_FORMAT };
    expect(await pressBoth(result)).toEqual({ tested: refusal, saved: refusal });
    expect(props.onTestConnection).not.toHaveBeenCalled();
    expect(props.onConnect).not.toHaveBeenCalled();
  });

  test.each([
    ["a valid Warehouse", "small-xy2t"],
    ["63 characters", "w".repeat(63)],
    ["an empty Warehouse", ""],
    ["a blank Warehouse, which writes no key", "   "],
  ])("%s passes to the probe and the save", async (_case, warehouse) => {
    const result = form("databend", "root", warehouse);
    const { tested } = await pressBoth(result);
    expect(tested?.tone).toBe("success");
    expect(props.onTestConnection).toHaveBeenCalledTimes(2);
    expect(props.onConnect).toHaveBeenCalledTimes(1);
  });

  test("no other type is checked: an empty User and a leftover Warehouse still reach the probe and the save", async () => {
    const result = form("databend", "", "small xy");
    act(() => result.current.setType("postgres"));
    const { tested } = await pressBoth(result);
    expect(tested?.tone).toBe("success");
    expect(props.onTestConnection).toHaveBeenCalledTimes(2);
    expect(props.onConnect).toHaveBeenCalledTimes(1);
  });
});

describe("the region field", () => {
  const props = {
    isOpen: true,
    onClose: mock(() => {}),
    onConnect: mock<(connection: DatabaseConnection) => void>(() => {}),
    onTestConnection: async () => ({ success: true }),
    editConnection: null as DatabaseConnection | null,
  };
  beforeEach(() => {
    props.onConnect.mockClear();
  });

  const saved = async (result: { current: ReturnType<typeof useConnectionForm> }) => {
    await act(async () => {
      await result.current.handleConnect();
    });
    expect(props.onConnect).toHaveBeenCalledTimes(1);
    return props.onConnect.mock.calls[0][0];
  };

  test("buildConnection carries the region for s3 whenever the box is not empty", async () => {
    const { result } = renderHook(() => useConnectionForm(props));
    act(() => result.current.setType("s3"));
    act(() => result.current.setRegion("eu-central-1"));
    expect((await saved(result)).region).toBe("eu-central-1");
  });

  test("an empty box writes no key, and a type that does not take the field drops it", async () => {
    const empty = renderHook(() => useConnectionForm(props));
    act(() => empty.result.current.setType("s3"));
    expect(await saved(empty.result)).not.toHaveProperty("region");

    props.onConnect.mockClear();
    const switched = renderHook(() => useConnectionForm(props));
    act(() => switched.result.current.setType("s3"));
    act(() => switched.result.current.setRegion("eu-central-1"));
    act(() => switched.result.current.setType("postgres"));
    expect(await saved(switched.result)).not.toHaveProperty("region");
  });

  test("editing loads the stored region, a connection without one shows an empty box, and emptying it removes it", async () => {
    const named: DatabaseConnection = {
      id: "c1",
      name: "Objects",
      type: "s3",
      host: "garage.internal",
      port: 3900,
      region: "garage",
      createdAt: new Date(),
    };
    const unnamed: DatabaseConnection = { ...named, id: "c2", region: undefined };
    const { result, rerender } = renderHook((p) => useConnectionForm(p), {
      initialProps: { ...props, editConnection: named },
    });
    expect(result.current.region).toBe("garage");
    rerender({ ...props, editConnection: unnamed });
    expect(result.current.region).toBe("");
    rerender({ ...props, editConnection: named });
    expect(result.current.region).toBe("garage");
    act(() => result.current.setRegion(""));
    expect(await saved(result)).not.toHaveProperty("region");
  });

  test("closing the dialog resets it", () => {
    const { result, rerender } = renderHook((p) => useConnectionForm(p), {
      initialProps: { ...props, isOpen: true },
    });
    act(() => result.current.setType("s3"));
    act(() => result.current.setRegion("eu-central-1"));
    rerender({ ...props, isOpen: false });
    rerender({ ...props, isOpen: true, editConnection: null });
    expect(result.current.region).toBe("");
    expect(CONNECTION_FORM_DEFAULTS.region).toBe("");
  });
});

describe("the Region check before Test Connection and Save", () => {
  const props = {
    isOpen: true,
    onClose: mock(() => {}),
    onConnect: mock<(connection: DatabaseConnection) => void>(() => {}),
    onTestConnection: mock(async () => ({ success: true })),
    editConnection: null as DatabaseConnection | null,
  };
  beforeEach(() => {
    props.onConnect.mockClear();
    props.onTestConnection.mockClear();
  });

  const form = (region: string) => {
    const { result } = renderHook(() => useConnectionForm(props));
    act(() => result.current.setType("s3"));
    act(() => result.current.setRegion(region));
    return result;
  };
  const pressBoth = async (result: { current: ReturnType<typeof useConnectionForm> }) => {
    await act(async () => {
      await result.current.handleTestConnection();
    });
    const tested = result.current.testResult;
    await act(async () => {
      await result.current.handleConnect();
    });
    return { tested, saved: result.current.testResult };
  };

  // A pasted Region keeps its stray whitespace, so the rule refuses it instead of the box being dropped
  // and the connection signing for us-east-1 with no word.
  test.each([
    ["three spaces", "   "],
    ["a leading space", " eu-central-1"],
    ["a trailing newline from a paste", "eu-central-1\n"],
  ])("a Region of %s is refused naming Region, and nothing is sent", async (_case, region) => {
    const result = form(region);
    const refusal = { tone: "error" as const, message: MOCK_REGION_FORMAT };
    expect(await pressBoth(result)).toEqual({ tested: refusal, saved: refusal });
    expect(props.onTestConnection).not.toHaveBeenCalled();
    expect(props.onConnect).not.toHaveBeenCalled();
  });

  test.each([
    ["a region name", "eu-central-1"],
    ["Garage's region", "garage"],
    ["an empty Region, which writes no key", ""],
  ])("%s passes to the probe and the save", async (_case, region) => {
    const result = form(region);
    const { tested } = await pressBoth(result);
    expect(tested?.tone).toBe("success");
    expect(props.onTestConnection).toHaveBeenCalledTimes(2);
    expect(props.onConnect).toHaveBeenCalledTimes(1);
  });
});

describe("a databend:// paste (Databend design 6.2)", () => {
  // Each setup step runs in its own act, so a step after one that chooses the engine reads that engine.
  const paste = (text: string, ...setups: ((form: ReturnType<typeof useConnectionForm>) => void)[]) => {
    const { result } = renderHook(() => useConnectionForm(defaultPasteProps));
    for (const setup of setups) act(() => setup(result.current));
    act(() => result.current.setPasteInput(text));
    act(() => result.current.handlePasteConnectionString());
    return result;
  };
  const defaultPasteProps = {
    isOpen: true,
    onClose: mock(() => {}),
    onConnect: mock(() => {}),
    editConnection: null as DatabaseConnection | null,
  };

  test("a Cloud DSN switches the type and fills Host, Port 443, verify-system and Warehouse", () => {
    const result = paste(
      "databend://cloudapp:p%40ss@tn3ftqihs.gw.aws-us-east-2.default.databend.com/default?warehouse=small-xy2t",
    );
    expect(result.current.type).toBe("databend");
    expect(result.current.host).toBe("tn3ftqihs.gw.aws-us-east-2.default.databend.com");
    // No port in the DSN: 443 from TLS, never the type's default 8000.
    expect(result.current.port).toBe("443");
    expect(result.current.sslMode).toBe("verify-system");
    expect(result.current.user).toBe("cloudapp");
    expect(result.current.password).toBe("p@ss");
    expect(result.current.database).toBe("default");
    expect(result.current.warehouse).toBe("small-xy2t");
    expect(result.current.testResult).toEqual({
      tone: "success",
      message: "Connection string parsed successfully. Review the fields and connect.",
    });
  });

  test("sslmode=require sets verify-system and shows its notice (X34)", () => {
    const result = paste("databend://root:pw@db.example.com:8000/default?sslmode=require");
    expect(result.current.sslMode).toBe("verify-system");
    expect(result.current.testResult!.tone).toBe("success");
    expect(result.current.testResult!.message).toContain(DATABEND_SSLMODE_NOTICES.require);
  });

  test("parameters not applied are named in a warning, with the notice after them", () => {
    const result = paste("databend://root:pw@db.example.com/default?role=analyst&sslmode=enable");
    expect(result.current.type).toBe("databend");
    expect(result.current.testResult).toEqual({
      tone: "warning",
      message: `${databendNotAppliedNotice(["role"])} ${DATABEND_SSLMODE_NOTICES.enable}`,
    });
    const plain = paste("databend://root:pw@db.example.com/default?role=analyst");
    expect(plain.current.testResult).toEqual({ tone: "warning", message: databendNotAppliedNotice(["role"]) });
  });

  test.each([
    ["databend://u:p@host/db?password=SENTINELA&SENTINELB", "Not applied: 2 parameters."],
    ["databend://u:p@host/db?warehouse=w&SENTINELBARETOKEN", "Not applied: 1 parameter."],
    ["databend://u:p@host/db?role=r&enable_dphyp=1", "Not applied: role and 1 other parameter."],
  ])("a paste of %s shows no text of a value in its warning, and counts what it cannot name", (text, lead) => {
    const result = paste(text);
    expect(result.current.testResult).toEqual({
      tone: "warning",
      message: `${lead} Studio's Databend connection takes host, port, user, password, database, warehouse and TLS; the other fields were filled in.`,
    });
    expect(result.current.testResult!.message).not.toContain("SENTINEL");
  });

  test("a tls_ca_file says Studio reads no CA path and where the certificate goes, after the names not applied", () => {
    const file = paste("databend://u:p@host/db?tls_ca_file=/etc/databend/ca.pem&role=r&sslmode=require");
    expect(file.current.sslMode).toBe("verify-system");
    expect(file.current.testResult).toEqual({
      tone: "warning",
      message: `${databendNotAppliedNotice(["role"])} ${DATABEND_DSN_CAUTIONS.caFile} ${DATABEND_SSLMODE_NOTICES.require}`,
    });
    // Not the MongoDB sentence, which says the server reads the file and a pasted CA is used instead of it.
    expect(file.current.testResult!.message).not.toContain("is a file path");
    expect(file.current.testResult!.message).not.toContain("/etc/databend/ca.pem");
    const alone = paste("databend://u:p@host/db?tls_ca_file=/etc/databend/ca.pem");
    expect(alone.current.testResult).toEqual({ tone: "warning", message: DATABEND_DSN_CAUTIONS.caFile });
  });

  test("an sslmode BendSQL does not read gets Databend's caution and leaves SSL mode as it was", () => {
    const unmapped = paste("databend://u:p@host/db?sslmode=verify-full&role=r&tenant=t", (form) =>
      form.setSSLMode("verify-ca"),
    );
    expect(unmapped.current.sslMode).toBe("verify-ca");
    expect(unmapped.current.testResult).toEqual({
      tone: "warning",
      message: `${databendNotAppliedNotice(["role", "tenant"])} ${DATABEND_DSN_CAUTIONS.sslmode("verify-full")}`,
    });
    // Not the form's sentence, which lists verify-full among the modes it says the parameter has no equivalent in.
    expect(unmapped.current.testResult!.message).not.toContain("has no equivalent among");
  });

  test("a databend+http:// paste with an sslmode BendSQL does not read fills Port 80 from the scheme, never 443", () => {
    const plain = paste("databend+http://u:p@db.example.com/db?sslmode=verify-full");
    expect(plain.current.type).toBe("databend");
    expect(plain.current.port).toBe("80");
    expect(plain.current.testResult).toEqual({
      tone: "warning",
      message: DATABEND_DSN_CAUTIONS.sslmode("verify-full"),
    });
    expect(paste("databend://u:p@db.example.com/db?sslmode=verify-full").current.port).toBe("443");
  });

  test("a second paste replaces the first one's warehouse, or clears it, so its host is never sent that warehouse", async () => {
    const onTestConnection = mock<(connection: DatabaseConnection) => Promise<{ success: boolean }>>(async () => ({
      success: true,
    }));
    const { result } = renderHook(() => useConnectionForm({ ...defaultPasteProps, onTestConnection }));
    const pasteNext = (text: string) => {
      act(() => result.current.setPasteInput(text));
      act(() => result.current.handlePasteConnectionString());
    };
    pasteNext("databend://cloudapp@tenant.gw.aws-us-east-2.default.databend.com:443/default?warehouse=w1");
    expect(result.current.warehouse).toBe("w1");
    pasteNext("databend://root@databend.other-team.example:8000/default?warehouse=w2");
    expect(result.current.warehouse).toBe("w2");
    pasteNext("databend://root@databend.other-team.example:8000/default?sslmode=disable");
    expect(result.current.host).toBe("databend.other-team.example");
    expect(result.current.warehouse).toBe("");
    await act(async () => {
      await result.current.handleTestConnection();
    });
    expect(onTestConnection).toHaveBeenCalledTimes(1);
    expect(onTestConnection.mock.calls[0][0]).not.toHaveProperty("warehouse");
  });

  test("a second paste never keeps the first host's consent to a password without TLS, so the new host gets none", async () => {
    const onTestConnection = mock<(connection: DatabaseConnection) => Promise<{ success: boolean }>>(async () => ({
      success: true,
    }));
    const { result } = renderHook(() => useConnectionForm({ ...defaultPasteProps, onTestConnection }));
    const pasteNext = (text: string) => {
      act(() => result.current.setPasteInput(text));
      act(() => result.current.handlePasteConnectionString());
    };
    const probe = async () => {
      await act(async () => {
        await result.current.handleTestConnection();
      });
      return onTestConnection.mock.calls.at(-1)![0];
    };
    pasteNext("databend+http://root:pw@databend-a.example:8000/default");
    act(() => result.current.setAllowInsecureAuth(true));
    const first = await probe();
    expect(first).toMatchObject({ host: "databend-a.example", allowInsecureAuth: true });
    // No TLS: the consent is what lets the password go.
    expect(first).not.toHaveProperty("ssl");
    pasteNext("databend+http://root:pw@databend-b.example:8000/default");
    expect(result.current.sslMode).toBe("disable");
    expect(result.current.allowInsecureAuth).toBe(false);
    const second = await probe();
    expect(second).toMatchObject({ host: "databend-b.example", password: "pw" });
    expect(second).not.toHaveProperty("allowInsecureAuth");
  });

  test("a databend:// paste clears a consent the form held from another connection; a db2:// paste leaves it", () => {
    const databend = paste("databend+http://root:pw@databend-b.example:8000/default", (form) => {
      form.setType("db2");
      form.setAllowInsecureAuth(true);
    });
    expect(databend.current.type).toBe("databend");
    expect(databend.current.allowInsecureAuth).toBe(false);
    // Db2's form shares the box: a paste naming the server the form already holds keeps what the user ticked for it.
    const db2 = paste("db2://db2inst1:pw@db2.example:50000/TESTDB", (form) => {
      form.setType("db2");
      form.setHost("db2.example");
      form.setAllowInsecureAuth(true);
    });
    expect(db2.current.type).toBe("db2");
    expect(db2.current.allowInsecureAuth).toBe(true);
    // A consent given for another engine is that engine's, so a db2:// paste over it does not inherit it (SF-002).
    const fromPostgres = paste("db2://db2inst1:pw@db2.example:50000/TESTDB", (form) => form.setAllowInsecureAuth(true));
    expect(fromPostgres.current.allowInsecureAuth).toBe(false);
  });

  test("a paste of another engine's string clears a leftover warehouse too, which that engine never sends", () => {
    const result = paste(
      "postgres://app:pw@db.example.com:5432/prod",
      (form) => form.setType("databend"),
      (form) => form.setWarehouse("w1"),
    );
    expect(result.current.type).toBe("postgres");
    expect(result.current.warehouse).toBe("");
  });

  test("an older Databend Cloud host fills Warehouse from the host", () => {
    const result = paste("databend://cloudapp@tn3ftqihs--eric.gw.aws-us-east-2.default.databend.com:443/default");
    expect(result.current.host).toBe("tn3ftqihs--eric.gw.aws-us-east-2.default.databend.com");
    expect(result.current.warehouse).toBe("eric");
    expect(result.current.testResult!.tone).toBe("success");
  });

  test("a / in the password before the @ is refused with its sentence, and nothing is filled", () => {
    const text =
      "databend://cloudapp:2024/Secret-Tail@tenant.gw.aws-us-east-2.default.databend.com:443/default?warehouse=w1";
    const result = paste(
      text,
      (form) => form.setType("postgres"),
      (form) => form.setShowPasteInput(true),
    );
    expect(result.current.testResult).toEqual({ tone: "error", message: DATABEND_DSN_REFUSALS.userinfo });
    expect(result.current.type).toBe("postgres");
    expect(result.current.host).toBe("localhost");
    expect(result.current.port).toBe("5432");
    expect(result.current.name).toBe("");
    expect(result.current.database).toBe("");
    expect(result.current.warehouse).toBe("");
    expect(result.current.showPasteInput).toBe(true);
    expect(result.current.pasteInput).toBe(text);
  });

  test("an @ in a parameter of a DSN with no sign-in is refused with the sentence naming each encoding", () => {
    const text = "databend://db.example.com:8000/default?tls_ca_file=/home/jane@corp.example/ca.pem";
    const result = paste(
      text,
      (form) => form.setType("postgres"),
      (form) => form.setShowPasteInput(true),
    );
    expect(result.current.testResult).toEqual({ tone: "error", message: DATABEND_DSN_REFUSALS.userinfo });
    expect(result.current.testResult!.message).toContain("and an @ in the path or a parameter as %40");
    expect(result.current.type).toBe("postgres");
    expect(result.current.host).toBe("localhost");
    expect(result.current.pasteInput).toBe(text);
  });

  // The sign-in's own @ settles nothing: `root:p@ss/x@db.example.com` is a password holding an @ and a /.
  test.each([
    "databend://root:pw@db.example.com:8000/default?role=analyst@corp",
    "databend://root:p@ss/x@db.example.com:8000/default",
  ])("an @ past the address part is refused after the sign-in's own @ too, and nothing is filled: %s", (text) => {
    const result = paste(
      text,
      (form) => form.setType("postgres"),
      (form) => form.setShowPasteInput(true),
    );
    expect(result.current.testResult).toEqual({ tone: "error", message: DATABEND_DSN_REFUSALS.userinfo });
    expect(result.current.type).toBe("postgres");
    expect(result.current.host).toBe("localhost");
    expect(result.current.password).toBe("");
    expect(result.current.database).toBe("");
    expect(result.current.pasteInput).toBe(text);
  });

  test("percent-encoded, an @ in a parameter after the sign-in fills the fields", () => {
    const result = paste("databend://root:pw@db.example.com:8000/default?role=analyst%40corp");
    expect(result.current.type).toBe("databend");
    expect(result.current.host).toBe("db.example.com");
    expect(result.current.port).toBe("8000");
    expect(result.current.user).toBe("root");
    expect(result.current.password).toBe("pw");
    expect(result.current.database).toBe("default");
    expect(result.current.testResult).toEqual({ tone: "warning", message: databendNotAppliedNotice(["role"]) });
  });

  test.each([
    ["databend+flight://root:@localhost:8900/db", DATABEND_DSN_REFUSALS.flight],
    ["databend://root:pa#ss@host/db", DATABEND_DSN_REFUSALS.fragment],
    ["databend://root:pw@host/db?access_token=abc", DATABEND_DSN_REFUSALS.signIn],
  ])("a refused paste (%s) shows its sentence and changes nothing, the type included", (text, sentence) => {
    const result = paste(
      text,
      (form) => form.setType("postgres"),
      (form) => {
        form.setWarehouse("kept");
        form.setShowPasteInput(true);
      },
    );
    expect(result.current.testResult).toEqual({ tone: "error", message: sentence });
    expect(result.current.type).toBe("postgres");
    expect(result.current.host).toBe("localhost");
    expect(result.current.port).toBe("5432");
    expect(result.current.warehouse).toBe("kept");
    // The paste stays open with its text, so the person can correct it.
    expect(result.current.showPasteInput).toBe(true);
    expect(result.current.pasteInput).toBe(text);
  });

  test("the unparsed-paste sentence names databend://", () => {
    const result = paste("ftp://nowhere");
    expect(result.current.testResult!.message).toContain("databend://");
  });
});

describe("a Snowflake paste, applied field by field", () => {
  const props = {
    isOpen: true,
    onClose: mock(() => {}),
    onConnect: mock((_connection: DatabaseConnection) => {}),
    onTestConnection: mock(async (_connection: DatabaseConnection) => ({ success: true })),
    editConnection: null as DatabaseConnection | null,
  };
  // Each setup step runs in its own act, so a step after one that chooses the engine reads that engine.
  const paste = (text: string, ...setups: ((form: ReturnType<typeof useConnectionForm>) => void)[]) => {
    const { result } = renderHook(() => useConnectionForm(props));
    for (const setup of setups) act(() => setup(result.current));
    act(() => result.current.setShowPasteInput(true));
    act(() => result.current.setPasteInput(text));
    act(() => result.current.handlePasteConnectionString());
    return result;
  };

  test("a JDBC URL with a token fills Account, User, Warehouse and the token, signs in by token and keeps no text", async () => {
    const result = paste(
      "jdbc:snowflake://myorg-myacct.snowflakecomputing.com/?user=u&token=S-SENT&warehouse=wh&db=SALES&schema=PUBLIC&role=STUDIO_RO",
    );
    expect(result.current.type).toBe("snowflake");
    expect(result.current.host).toBe("myorg-myacct.snowflakecomputing.com");
    expect(result.current.user).toBe("u");
    expect(result.current.warehouse).toBe("wh");
    expect(result.current.database).toBe("SALES");
    expect(result.current.schema).toBe("PUBLIC");
    expect(result.current.role).toBe("STUDIO_RO");
    expect(result.current.password).toBe("S-SENT");
    expect(result.current.authMethod).toBe("pat");
    expect(result.current.connectionString).toBe("");
    expect(result.current.pasteInput).toBe("");
    expect(result.current.showPasteInput).toBe(false);
    expect(result.current.testResult?.tone).toBe("success");

    await act(async () => {
      await result.current.handleConnect();
    });
    const saved = props.onConnect.mock.calls.at(-1)?.[0];
    expect(saved).not.toHaveProperty("connectionString");
    expect(saved).toMatchObject({ type: "snowflake", authMethod: "pat", password: "S-SENT" });
    expect(JSON.stringify(saved)).not.toContain("jdbc:");
  });

  test("a token paste over a key pair clears the key and the passphrase", () => {
    const result = paste("jdbc:snowflake://myorg-myacct.snowflakecomputing.com/?user=u&token=S-SENT", (form) => {
      form.setType("snowflake");
    });
    expect(result.current.authMethod).toBe("pat");
    const keyed = renderHook(() => useConnectionForm(props));
    act(() => keyed.result.current.setType("snowflake"));
    act(() => keyed.result.current.setPrivateKey("-----BEGIN PRIVATE KEY-----"));
    act(() => keyed.result.current.setPrivateKeyPassphrase("pass"));
    act(() => keyed.result.current.setPasteInput("jdbc:snowflake://myorg-myacct.snowflakecomputing.com/?token=S-SENT"));
    act(() => keyed.result.current.handlePasteConnectionString());
    expect(keyed.result.current.authMethod).toBe("pat");
    expect(keyed.result.current.password).toBe("S-SENT");
    expect(keyed.result.current.privateKey).toBe("");
    expect(keyed.result.current.privateKeyPassphrase).toBe("");
  });

  test("a key-pair paste carries the passphrase to its field, and a paste that names no role leaves none behind", () => {
    const result = paste(
      "jdbc:snowflake://myorg-myacct.snowflakecomputing.com/?user=u&authenticator=SNOWFLAKE_JWT&private_key_pwd=PW",
      (form) => form.setType("snowflake"),
      (form) => {
        form.setAuthMethod("pat");
        form.setPassword("old-token");
        form.setRole("OLD_ROLE");
      },
    );
    expect(result.current.authMethod).toBe("keypair");
    expect(result.current.privateKeyPassphrase).toBe("PW");
    expect(result.current.password).toBe("");
    expect(result.current.role).toBe("");
  });

  test("an inline key is refused by name, and nothing of the paste is applied", () => {
    const result = paste(
      "jdbc:snowflake://myorg-myacct.snowflakecomputing.com/?user=u&token=S-SENT&private_key_base64=K-SENTINEL",
    );
    expect(result.current.testResult).toEqual({
      tone: "error",
      message: SNOWFLAKE_PASTE_SENTENCES.inlineKey("private_key_base64"),
    });
    expect(result.current.testResult?.message).not.toContain("K-SENTINEL");
    // The text may hold a secret, so it does not stay in the paste box to be corrected.
    expect(result.current.pasteInput).toBe("");
    // The form shows Snowflake's fields, so the Private key box the sentence names is in view, and fills none of them.
    expect(result.current.type).toBe("snowflake");
    expect(result.current.host).toBe("");
    expect(result.current.user).toBe("");
    expect(result.current.password).toBe("");
    expect(result.current.authMethod).toBe("keypair");
  });
});

describe("the form's values and setters by field, for the dialog's one field renderer", () => {
  const props = {
    isOpen: true,
    onClose: mock(() => {}),
    onConnect: mock<(connection: DatabaseConnection) => void>(() => {}),
    editConnection: null as DatabaseConnection | null,
  };

  test("fieldValues holds each typed field's own state, and setFieldValue writes that state", () => {
    const { result } = renderHook(() => useConnectionForm(props));
    act(() => result.current.setType("postgres"));
    const fields = Object.keys(result.current.fieldValues) as (keyof typeof result.current.fieldValues)[];
    expect(([...fields] as string[]).sort()).toEqual(([...BODY_CONNECTION_FIELDS] as string[]).sort());
    for (const field of fields) {
      // The select and the Sign-in setter store a choice; any text stands in for one here.
      act(() => result.current.setFieldValue(field, `typed-${field}`));
    }
    for (const field of fields) {
      expect({ field, value: result.current.fieldValues[field] }).toEqual({ field, value: `typed-${field}` });
      expect({ field, value: (result.current as Record<string, unknown>)[field] }).toEqual({
        field,
        value: `typed-${field}`,
      });
    }
  });

  test("an edit loads every drawn field the connection carries, and the start of every one it does not", () => {
    const carried = Object.fromEntries(BODY_CONNECTION_FIELDS.map((field) => [field, `stored-${field}`]));
    const { result, rerender } = renderHook((p) => useConnectionForm(p), {
      initialProps: { ...props, editConnection: { id: "e1", name: "e", type: "postgres", ...carried } as never },
    });
    expect(result.current.fieldValues).toEqual(carried as never);
    rerender({ ...props, editConnection: { id: "e2", name: "f", type: "postgres" } as never });
    expect(result.current.fieldValues).toEqual(initialFieldValues());
  });

  test("closing a new connection's dialog puts every drawn field back to its start", () => {
    const { result, rerender } = renderHook((p) => useConnectionForm(p), { initialProps: props });
    act(() => result.current.setType("postgres"));
    for (const field of BODY_CONNECTION_FIELDS) act(() => result.current.setFieldValue(field, `typed-${field}`));
    rerender({ ...props, isOpen: false });
    expect(result.current.fieldValues).toEqual(initialFieldValues());
  });

  test("a save writes each drawn field the engine takes by its descriptor's rule, and no other", async () => {
    const onConnect = mock<(connection: DatabaseConnection) => void>(() => {});
    const onTestConnection = async () => ({ success: true });
    const { result } = renderHook(() => useConnectionForm({ ...props, onConnect, onTestConnection }));
    act(() => result.current.setType("rabbitmq"));
    act(() => result.current.setFieldValue("amqpPort", " 5672 "));
    act(() => result.current.setFieldValue("apiPath", "   "));
    act(() => result.current.setFieldValue("registerMap", "not taken by rabbitmq"));
    await act(async () => {
      await result.current.handleConnect();
    });
    const saved = onConnect.mock.calls[0]?.[0] as DatabaseConnection;
    expect(saved.amqpPort).toBe(" 5672 ");
    expect(saved).not.toHaveProperty("apiPath");
    expect(saved).not.toHaveProperty("registerMap");
    expect(saved.user).toBe("");
  });

  test("the Sign-in setter by field clears the credential the other method draws, as the select's own does", () => {
    const { result } = renderHook(() => useConnectionForm(props));
    act(() => result.current.setType("snowflake"));
    act(() => result.current.setPrivateKey("not-a-real-key"));
    act(() => result.current.setFieldValue("authMethod", "pat"));
    expect(result.current.authMethod).toBe("pat");
    expect(result.current.privateKey).toBe("");
  });
});
