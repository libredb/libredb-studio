import "../setup-dom";
import "../helpers/mock-sonner";
import "../helpers/mock-navigation";
import { pemArmour } from "../helpers/pem-armour";

import { mock } from "bun:test";
import { withFieldAccess } from "../helpers/mock-connection-form-fields";
import { enginesNamedIn } from "../helpers/published-engines";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import React from "react";

// ── Mock framer-motion before component imports ─────────────────────────────
mock.module("framer-motion", () => {
  const passthrough = ({ children, ...props }: Record<string, unknown>) =>
    React.createElement("div", props, children as React.ReactNode);

  return {
    motion: new Proxy(
      {},
      {
        get: () => passthrough,
      },
    ),
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    useAnimation: () => ({ start: mock(() => {}), stop: mock(() => {}) }),
    useInView: () => true,
  };
});

// ── Mock Drawer (vaul) ──────────────────────────────────────────────────────
mock.module("@/components/ui/drawer", () => ({
  Drawer: ({ open, children }: { open?: boolean; children: React.ReactNode }) => {
    if (!open) return null;
    return React.createElement("div", { "data-testid": "drawer" }, children);
  },
  DrawerContent: ({ children, className }: { children: React.ReactNode; className?: string }) =>
    React.createElement("div", { "data-testid": "drawer-content", className }, children),
  DrawerHeader: ({ children, className }: { children: React.ReactNode; className?: string }) =>
    React.createElement("div", { "data-testid": "drawer-header", className }, children),
  DrawerTitle: ({ children }: { children: React.ReactNode }) => React.createElement("h2", null, children),
  DrawerDescription: ({ children }: { children: React.ReactNode }) => React.createElement("p", null, children),
  DrawerFooter: ({ children, className }: { children: React.ReactNode; className?: string }) =>
    React.createElement("div", { "data-testid": "drawer-footer", className }, children),
}));

// ── Mock useIsMobile — tests always use Dialog (desktop) path ───────────────
mock.module("@/hooks/use-mobile", () => ({
  useIsMobile: () => false,
}));

// ── Mock Radix Dialog via @/components/ui/dialog ────────────────────────────
mock.module("@/components/ui/dialog", () => ({
  Dialog: ({
    open,
    children,
  }: {
    open?: boolean;
    children: React.ReactNode;
    onOpenChange?: (open: boolean) => void;
  }) => {
    if (!open) return null;
    return React.createElement("div", { "data-testid": "dialog", "data-open": open }, children);
  },
  DialogContent: ({ children, className }: { children: React.ReactNode; className?: string }) =>
    React.createElement("div", { "data-testid": "dialog-content", className }, children),
  DialogHeader: ({ children, className }: { children: React.ReactNode; className?: string }) =>
    React.createElement("div", { "data-testid": "dialog-header", className }, children),
  DialogTitle: ({ children, className }: { children: React.ReactNode; className?: string }) =>
    React.createElement("h2", { "data-testid": "dialog-title", className }, children),
  DialogFooter: ({ children, className }: { children: React.ReactNode; className?: string }) =>
    React.createElement("div", { "data-testid": "dialog-footer", className }, children),
  DialogDescription: ({ children }: { children: React.ReactNode }) => React.createElement("p", null, children),
  DialogClose: ({ children }: { children: React.ReactNode }) => React.createElement("button", null, children),
  DialogTrigger: ({ children }: { children: React.ReactNode }) => children,
  DialogPortal: ({ children }: { children: React.ReactNode }) => children,
  DialogOverlay: () => null,
}));

// ── Mock Shadcn UI primitives ───────────────────────────────────────────────
mock.module("@/components/ui/button", () => ({
  Button: ({ children, onClick, className, disabled, ...rest }: Record<string, unknown>) =>
    React.createElement(
      "button",
      { onClick: onClick as () => void, className, disabled, ...rest },
      children as React.ReactNode,
    ),
}));

mock.module("@/components/ui/input", () => ({
  Input: (props: Record<string, unknown>) => React.createElement("input", props),
}));

mock.module("@/components/ui/label", () => ({
  Label: ({ children, className, htmlFor }: Record<string, unknown>) =>
    React.createElement("label", { className, htmlFor }, children as React.ReactNode),
}));

// ── Mock useConnectionForm hook ─────────────────────────────────────────────
const mockSetType = mock(() => {});
const mockSetName = mock(() => {});
const mockSetQueryTimeout = mock(() => {});
const mockSetHost = mock(() => {});
const mockSettleHost = mock(() => {});
const mockTakeHostAddress = mock<(text: string) => boolean>(() => false);
const mockSetPort = mock(() => {});
const mockSetUser = mock(() => {});
const mockSetPassword = mock(() => {});
const mockSetDatabase = mock(() => {});
const mockSetConnectionString = mock(() => {});
const mockSetConnectionMode = mock(() => {});
const mockSetEnvironment = mock(() => {});
const mockSetTestResult = mock(() => {});
const mockSetPasteInput = mock(() => {});
const mockSetShowPasteInput = mock(() => {});
const mockSetShowSSL = mock(() => {});
const mockSetSSLMode = mock(() => {});
const mockSetCaCert = mock(() => {});
const mockSetClientCert = mock(() => {});
const mockSetClientKey = mock(() => {});
const mockSetShowAdvanced = mock(() => {});
const mockSetServiceName = mock(() => {});
const mockSetInstanceName = mock(() => {});
const mockSetShowSSH = mock(() => {});
const mockSetSSHEnabled = mock(() => {});
const mockSetSSHHost = mock(() => {});
const mockSetSSHPort = mock(() => {});
const mockSetSSHUsername = mock(() => {});
const mockSetSSHAuthMethod = mock(() => {});
const mockSetSSHPassword = mock(() => {});
const mockSetSSHPrivateKey = mock(() => {});
const mockSetSSHPassphrase = mock(() => {});
const mockHandleTestConnection = mock(async () => {});
const mockHandleConnect = mock(async () => {});
const mockHandlePasteConnectionString = mock(() => {});

const mockSetLocalDataCenter = mock(() => {});
const mockSetAuthSource = mock(() => {});
const mockSetApiKeyId = mock(() => {});
const mockSetApiKeySecret = mock(() => {});
const mockSetSkipObjectScan = mock(() => {});
const mockSetReadOnly = mock(() => {});
const mockSetAllowInsecureAuth = mock(() => {});
const mockSetWarehouse = mock(() => {});
const mockSetApiPath = mock(() => {});
const mockSetRegion = mock(() => {});
const mockSetAmqpPort = mock(() => {});
const mockSetSaslMechanism = mock(() => {});
const mockSetAuthMethod = mock(() => {});
const mockSetPrivateKey = mock(() => {});
const mockSetPrivateKeyPassphrase = mock(() => {});
const mockSetRole = mock(() => {});

let mockFormOverrides: Record<string, unknown> = {};

/** The paste formats the mocked hook answers: the real phrase of the catalog the dialog renders in (the published one). */
const MOCK_PASTE_FORMATS = pasteFormatsText(defaultClientCatalog().engines);

function getDefaultForm() {
  return withFieldAccess({
    // An edit target a provider can open, or none: the refusal is driven in ConnectionModal.unavailable.test.tsx,
    // through the real hook.
    editRefusal: null,
    type: "postgres" as const,
    setType: mockSetType,
    name: "",
    setName: mockSetName,
    queryTimeout: "",
    setQueryTimeout: mockSetQueryTimeout,
    skipObjectScan: false,
    setSkipObjectScan: mockSetSkipObjectScan,
    offersObjectScanChoice: true,
    readOnly: false,
    setReadOnly: mockSetReadOnly,
    allowInsecureAuth: false,
    setAllowInsecureAuth: mockSetAllowInsecureAuth,
    warehouse: "",
    setWarehouse: mockSetWarehouse,
    apiPath: "",
    setApiPath: mockSetApiPath,
    setRegion: mockSetRegion,
    setAmqpPort: mockSetAmqpPort,
    setAuthMethod: mockSetAuthMethod,
    privateKey: "",
    setPrivateKey: mockSetPrivateKey,
    privateKeyPassphrase: "",
    setPrivateKeyPassphrase: mockSetPrivateKeyPassphrase,
    role: "",
    setRole: mockSetRole,
    readOnlyControl: "none" as "toggle" | "fixed" | "none",
    credentialWarning: undefined as string | undefined,
    host: "localhost",
    setHost: mockSetHost,
    settleHost: mockSettleHost,
    takeHostAddress: mockTakeHostAddress,
    hostError: undefined as string | undefined,
    port: "5432",
    setPort: mockSetPort,
    user: "",
    setUser: mockSetUser,
    password: "",
    setPassword: mockSetPassword,
    database: "",
    setDatabase: mockSetDatabase,
    connectionString: "",
    setConnectionString: mockSetConnectionString,
    connectionMode: "host" as const,
    setConnectionMode: mockSetConnectionMode,
    environment: "local" as const,
    setEnvironment: mockSetEnvironment,
    isTesting: false,
    testResult: null,
    setTestResult: mockSetTestResult,
    withdrawResult: mock(() => {}),
    pasteInput: "",
    setPasteInput: mockSetPasteInput,
    showPasteInput: false,
    setShowPasteInput: mockSetShowPasteInput,
    isEditMode: false,
    showSSL: false,
    setShowSSL: mockSetShowSSL,
    sslMode: "disable" as const,
    setSSLMode: mockSetSSLMode,
    caCert: "",
    setCaCert: mockSetCaCert,
    clientCert: "",
    setClientCert: mockSetClientCert,
    clientKey: "",
    setClientKey: mockSetClientKey,
    showAdvanced: false,
    setShowAdvanced: mockSetShowAdvanced,
    // The setters of the fields five engines declare for themselves, which `setFieldValue` reaches by name; their values
    // are `declaredValues`.
    setServiceName: mockSetServiceName,
    setInstanceName: mockSetInstanceName,
    setLocalDataCenter: mockSetLocalDataCenter,
    schema: "",
    setSchema: mock(() => {}),
    setAuthSource: mockSetAuthSource,
    setApiKeyId: mockSetApiKeyId,
    setApiKeySecret: mockSetApiKeySecret,
    // The value of each field the engine declares for itself, Kafka's mechanism among them.
    declaredValues: {},
    setSaslMechanism: mockSetSaslMechanism,
    showSSH: false,
    setShowSSH: mockSetShowSSH,
    sshEnabled: false,
    setSSHEnabled: mockSetSSHEnabled,
    sshHost: "",
    setSSHHost: mockSetSSHHost,
    sshPort: "22",
    setSSHPort: mockSetSSHPort,
    sshUsername: "",
    setSSHUsername: mockSetSSHUsername,
    sshAuthMethod: "password" as const,
    setSSHAuthMethod: mockSetSSHAuthMethod,
    sshPassword: "",
    setSSHPassword: mockSetSSHPassword,
    sshPrivateKey: "",
    setSSHPrivateKey: mockSetSSHPrivateKey,
    sshPassphrase: "",
    setSSHPassphrase: mockSetSSHPassphrase,
    handleTestConnection: mockHandleTestConnection,
    handleConnect: mockHandleConnect,
    handlePasteConnectionString: mockHandlePasteConnectionString,
    pasteFormats: MOCK_PASTE_FORMATS,
    dbTypes: [
      {
        value: "postgres",
        label: "PostgreSQL",
        icon: () => React.createElement("span", null, "PG"),
        color: "text-hue-blue",
        location: "external",
        products: [],
      },
      {
        value: "mysql",
        label: "MySQL",
        icon: () => React.createElement("span", null, "MY"),
        color: "text-hue-amber",
        location: "external",
        products: [],
      },
      {
        value: "sqlite",
        label: "SQLite",
        icon: () => React.createElement("span", null, "SL"),
        color: "text-hue-cyan",
        location: "external",
        products: [],
      },
      {
        value: "mongodb",
        label: "MongoDB",
        icon: () => React.createElement("span", null, "MG"),
        color: "text-hue-emerald",
        location: "external",
        products: [],
      },
      {
        value: "redis",
        label: "Redis",
        icon: () => React.createElement("span", null, "RD"),
        color: "text-hue-red",
        location: "external",
        products: [],
      },
    ],
    ...mockFormOverrides,
  });
}

mock.module("@/hooks/use-connection-form", () => ({
  useConnectionForm: mock(() => getDefaultForm()),
}));

import { pasteFormatsText } from "@/lib/connection-paste-formats";
import { defaultClientCatalog } from "../helpers/engine-catalog";
import type { ClientCatalog } from "@/lib/catalog/client-catalog";

import { CONNECTION_FIELD_DESCRIPTORS } from "@/lib/db/connection-fields";
import { composeConnection } from "@/lib/db/connection-compose";
import { shippedEngines } from "../helpers/shipped-engines";

// ── Mock @/lib/db-ui-config ─────────────────────────────────────────────────
// Mirrors the real table for the engines that diverge from the networked default. A mock
// that gave every type the full field set is what let the modal draw a Username box for
// libSQL and a Database box for Druid unnoticed: the assertion that the box is absent
// passes or fails against THIS list, not against src/lib/db-ui-config.ts. The real table is
// the authority and tests/unit/lib/db-ui-config.test.ts derives it from the providers.
const MOCK_CONNECTION_FIELDS: Record<string, string[]> = {
  trino: ["host", "port", "user", "password", "database", "schema"],
  sqlite: ["database"],
  libredb: ["database"],
  libsql: ["host", "port", "user", "password", "connectionString"],
  druid: ["host", "port", "user", "password"],
  elasticsearch: ["host", "port", "user", "password", "apiKeyId", "apiKeySecret"],
  opensearch: ["host", "port", "user", "password"],
  prometheus: ["host", "port", "user", "password"],
  kafka: ["host", "port", "saslMechanism", "user", "password"],
  etcd: ["host", "port", "user", "password"],
  db2: ["host", "port", "user", "password", "database", "allowInsecureAuth"],
  qdrant: ["host", "port", "password"],
  databend: ["host", "port", "user", "password", "database", "warehouse", "allowInsecureAuth"],
  // A planted engine that declares a region field for itself, as S3's package does (#3309), and takes the consent to
  // plain HTTP.
  acmeformregion: ["host", "port", "user", "password", "database", "region", "allowInsecureAuth"],
  // A planted engine that takes core's API path, and no user.
  acmeformcluster: ["host", "port", "password", "database", "apiPath"],
  rabbitmq: ["host", "port", "user", "password", "amqpPort", "apiPath", "allowInsecureAuth"],
  // A planted engine addressed by an account name alone, signing in by a key pair or a token chosen in a select it
  // declares for itself, as Snowflake's package does (#3309).
  acmesignin: [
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
  spark: ["host", "port", "password", "database", "schema"],
  // Modbus takes no credential at all - the protocol defines none - and takes the register map,
  // the only thing that can name a point on an engine that answers no discovery request.
  modbus: ["host", "port", "registerMap"],
  // The four engines with a field of their own that the dialog drew by type id until it read these lists.
  oracle: ["host", "port", "user", "password", "database", "connectionString", "serviceName"],
  mssql: ["host", "port", "user", "password", "database", "instanceName"],
  cassandra: ["host", "port", "user", "password", "database", "localDataCenter"],
  mongodb: ["host", "port", "user", "password", "database", "connectionString", "authSource"],
};
/** A field list one test declares on top of the mirrored table, reset before every test. */
let mockDeclaredFields: Record<string, string[]> = {};
const mockFields = (type: string): string[] =>
  mockDeclaredFields[type] ?? MOCK_CONNECTION_FIELDS[type] ?? ["host", "port", "user", "password", "database"];

/**
 * What a `DatabaseUIConfig` may declare about its connection fields: labels and hints keyed by
 * field (#1085), the choices of a field drawn as a select, and whether the SSL panel is offered. Whether the SSH
 * panel is offered is Studio's grant of the tunnel claim in the engine's catalog entry, read below as the real
 * offersSshTunnel reads it (FND-2 slice 5).
 */
interface MockFieldCopy {
  readonly fieldLabels?: Readonly<Record<string, string>>;
  readonly fieldHints?: Readonly<Record<string, string>>;
  readonly fieldPlaceholders?: Readonly<Record<string, string>>;
  readonly fieldOptions?: Readonly<Record<string, readonly { readonly value: string; readonly label: string }[]>>;
  readonly showSslPanel?: false;
  readonly fieldShownWhen?: Readonly<Record<string, { readonly field: string; readonly equals: string }>>;
  readonly declaredFields?: Readonly<Record<string, unknown>>;
  readonly fieldClasses?: Readonly<Record<string, "secret" | "public" | "identity">>;
  readonly fieldDefaults?: Readonly<Record<string, string>>;
}

/**
 * The copy each engine DECLARES for its connection fields (#1085), mirrored from the real table the
 * way MOCK_CONNECTION_FIELDS mirrors its field lists. Prometheus and Kafka are the shipped entries
 * that declare any, which tests/unit/lib/db-ui-config.test.ts pins against the real table.
 */
const MOCK_FIELD_COPY: Record<string, MockFieldCopy> = {
  // Mirrored from the real entry; tests/unit/lib/db-ui-config.test.ts pins the real one.
  libsql: {
    fieldLabels: { password: "Auth Token" },
    fieldPlaceholders: { connectionString: "libsql://<database>-<org>.turso.io?authToken=<jwt>" },
    fieldHints: {
      user: "Only for a self-hosted libSQL server started with SQLD_HTTP_AUTH, which checks a user name and password as HTTP Basic: the Auth Token box then takes the password. Leave it empty for Turso Cloud and for a server that checks tokens.",
      password:
        "Turso Cloud mints this per database (`turso db tokens create`). A self-hosted libSQL server started without authentication takes none - leave it empty.",
    },
  },
  // Mirrored from the real entries (engine contract, row 8): the words the dialog chose by type id before these
  // entries declared them. tests/unit/lib/db-ui-config.test.ts pins the real ones.
  // The four fields engines declare for themselves (#3309) mirror their packages' manifests, each composed as its form
  // composes it: a text box in the open, or the Advanced accordion's compact box where the declaration states
  // `dialog.advanced`.
  mongodb: {
    declaredFields: {
      authSource: {
        slot: "body",
        save: "nonEmpty",
        label: "Authentication Database",
        placeholder: "",
        icon: "key",
        control: { kind: "text", typing: "free", monospace: true },
      },
    },
    fieldClasses: { authSource: "identity" },
    fieldLabels: { authSource: "Authentication Database" },
    fieldPlaceholders: {
      connectionString: "mongodb://localhost:27017/mydb  or  mongodb+srv://...",
      authSource: "admin",
    },
    fieldHints: {
      authSource:
        "The database the user was created in, usually admin. Leave empty when the credentials live in the database above.",
    },
  },
  clickhouse: {
    fieldPlaceholders: { connectionString: "mongodb://localhost:27017/mydb  or  mongodb+srv://..." },
  },
  couchbase: {
    fieldLabels: { database: "Bucket Name" },
    fieldPlaceholders: {
      connectionString: "couchbase://localhost:8091/travel-sample  or  couchbases://cb.<id>.cloud.couchbase.com/...",
    },
  },
  trino: {
    fieldLabels: { database: "Catalog Name" },
    fieldPlaceholders: { database: "tpch" },
    fieldHints: {
      password:
        "Trino refuses a password over plain HTTP. Enable TLS below, or leave this empty to connect as an unauthenticated user.",
      database: "The Trino catalog to open, such as tpch or hive. Its schemas are the level below.",
    },
  },
  cassandra: {
    declaredFields: {
      localDataCenter: {
        slot: "body",
        save: "nonEmpty",
        label: "Local Data Center",
        placeholder: "",
        icon: "server",
        control: { kind: "text", typing: "free", monospace: true },
      },
    },
    fieldClasses: { localDataCenter: "public" },
    fieldLabels: { database: "Keyspace Name", localDataCenter: "Local Data Center" },
    fieldPlaceholders: { database: "probe", localDataCenter: "datacenter1" },
    fieldHints: {
      database:
        "The keyspace to open. Tables inside it are the level below; statements can still name any keyspace in full.",
      localDataCenter:
        "Required: the Cassandra driver refuses to connect without it. A stock single-node install reports datacenter1; the server lists the ones it has if this is wrong.",
    },
  },
  oracle: {
    declaredFields: {
      serviceName: {
        slot: "body",
        save: "nonEmpty",
        label: "Service Name",
        placeholder: "",
        control: { kind: "text", typing: "free", compact: true },
      },
    },
    fieldClasses: { serviceName: "identity" },
    fieldLabels: { serviceName: "Service Name" },
    fieldPlaceholders: { serviceName: "ORCL or XEPDB1" },
    fieldHints: { serviceName: "If empty, the Database Name field is used as the service name." },
  },
  mssql: {
    declaredFields: {
      instanceName: {
        slot: "body",
        save: "nonEmpty",
        label: "Instance Name",
        placeholder: "",
        control: { kind: "text", typing: "free", compact: true },
      },
    },
    fieldClasses: { instanceName: "identity" },
    fieldLabels: { instanceName: "Instance Name" },
    fieldPlaceholders: { instanceName: "SQLEXPRESS" },
    fieldHints: { instanceName: "For named instances (e.g. SQLEXPRESS). Leave empty for default instance." },
  },
  // Elasticsearch's API key pair, declared secret by its package (#3309), so both halves are composed masked.
  elasticsearch: {
    declaredFields: {
      apiKeyId: {
        slot: "body",
        save: "nonEmpty",
        label: "API Key ID",
        placeholder: "",
        icon: "key",
        control: { kind: "text", typing: "secret", monospace: true },
      },
      apiKeySecret: {
        slot: "body",
        save: "nonEmpty",
        label: "API Key Secret",
        placeholder: "",
        icon: "shield",
        control: { kind: "text", typing: "secret", monospace: true },
      },
    },
    fieldClasses: { apiKeyId: "secret", apiKeySecret: "secret" },
    fieldLabels: { apiKeyId: "API Key ID", apiKeySecret: "API Key Secret" },
    fieldPlaceholders: { apiKeyId: "EWkMhKACjF5eHMlg6Car", apiKeySecret: "***" },
    fieldHints: {
      apiKeySecret:
        'Kibana shows this pair under the key\'s "Beats" or "Logstash" format. Preferred over username/password when both are set; leave either half empty to fall back to them.',
    },
  },
  prometheus: {
    fieldLabels: { user: "User", password: "Password or token" },
    fieldHints: { password: "Leave User empty to send this as a bearer token." },
  },
  // Modbus's register map is a field it declares for itself, granted public.
  modbus: {
    declaredFields: {
      registerMap: {
        slot: "body",
        save: "nonEmpty",
        label: "Register map",
        placeholder: "",
        icon: "database",
        control: { kind: "textarea", rows: 6 },
      },
    },
    fieldClasses: { registerMap: "public" },
    fieldLabels: { registerMap: "Register map" },
  },
  // Kafka's mechanism is a field it declares for itself, granted identity.
  kafka: {
    declaredFields: {
      saslMechanism: {
        slot: "body",
        save: "nonEmpty",
        label: "SASL mechanism",
        icon: "key",
        control: { kind: "select", offerNone: true },
      },
    },
    fieldClasses: { saslMechanism: "identity" },
    fieldLabels: { saslMechanism: "SASL mechanism" },
    fieldHints: { saslMechanism: "PLAIN and SCRAM require TLS" },
    fieldOptions: {
      saslMechanism: [
        { value: "PLAIN", label: "PLAIN" },
        { value: "SCRAM-SHA-256", label: "SCRAM-SHA-256" },
        { value: "SCRAM-SHA-512", label: "SCRAM-SHA-512" },
      ],
    },
  },
  // Mirrored from the real entry (#786, #1303); tests/unit/lib/db-ui-config.test.ts pins the real one.
  db2: {
    fieldHints: {
      allowInsecureAuth:
        "With no SSL mode this driver sends the password in cleartext, so the connection is refused unless this is ticked. Choose an SSL mode under SSL / TLS instead wherever the server offers one.",
    },
  },
  // Mirrored from the real entry (#1089 6.1), which libredb-studio-plugins/providers/etcd/libredb-provider.json states.
  etcd: {
    fieldHints: {
      host: "A name or address only. For etcdctl's --endpoints=https://10.0.0.5:2379, type 10.0.0.5 here, 2379 in Port, and choose an SSL mode under SSL / TLS.",
      user: "Leave User and Password empty to sign in with the client certificate under SSL / TLS (shown in verify-ca and verify-full): etcd uses its Common Name as the user when the server runs with --client-cert-auth. When both are set, etcd uses the password.",
      password:
        "etcd receives the password, then a token on every call, so a password needs an SSL mode other than disable, with or without an SSH tunnel.",
    },
  },
  // Mirrored from the real entry (Neo4j spec A7), which libredb-studio-plugins/providers/neo4j/libredb-provider.json states.
  neo4j: {
    fieldHints: { database: "Leave empty to use the server's home database." },
  },
  // Mirrored from the real entry (vector-family spec 5.2); tests/unit/lib/db-ui-config.test.ts pins the real one.
  milvus: {
    fieldLabels: { password: "Password or token" },
    fieldHints: {
      host: "A name or address, or a pasted http:// or https:// address such as a Zilliz Cloud endpoint, which is split into Host and Port. Port 9091 is Milvus's management port, which Studio never dials.",
      database: "Optional; empty means default. A dbName in a request body overrides it.",
      user: "Optional. At most 32 characters, starting with a letter. Leave it empty to put a token in Password or token.",
      password:
        "Milvus receives the password or token on every call, so a password needs an SSL mode other than disable, unless the host is this machine or an SSH tunnel carries the connection.",
    },
  },
  // Mirrored from the real entry (vector-family spec 6.2), which the Qdrant provider package's manifest states.
  qdrant: {
    fieldLabels: { password: "API key or JWT" },
    fieldHints: {
      host: "A name or address, or a pasted http:// or https:// address such as http://localhost:6333, which is split into Host and Port. Studio dials this REST port only, never Qdrant's gRPC port 6334 or its cluster port 6335.",
      password:
        "Qdrant receives the API key or JWT on every request, so a key needs an SSL mode other than disable, unless the host is this machine or an SSH tunnel carries the connection. A read-only or collection-scoped key with an expiry is the safest choice.",
    },
  },
  // Mirrored from the real entry (Databend design 6.1); tests/unit/lib/db-ui-config.test.ts pins the real one.
  databend: {
    fieldLabels: { warehouse: "Warehouse" },
    fieldPlaceholders: { database: "default" },
    fieldHints: {
      host: "A host name or address, or a pasted https:// address, which is split into Host and Port. Databend Cloud: the host from Connect in the Cloud console, on port 443 with SSL mode verify-system. Self-hosted: the query node, port 8000 unless http_handler_port was changed.",
      user: "A SQL user. On Databend Cloud: cloudapp, or a user created with CREATE USER; the email you sign in to the Cloud console with is not a SQL user.",
      database: "The current database for names a statement does not qualify. Empty means default.",
      warehouse:
        "Databend Cloud: the warehouse= value of the DSN from Connect. A suspended warehouse resumes on the first statement, opening the connection included, because it reads the object tree, and is billed while it runs; with Warehouse set, Studio sends no background health checks. Self-hosted: leave empty unless your cluster routes requests by warehouse.",
      allowInsecureAuth:
        "Ticked, the password crosses the network in cleartext to this host. Databend Cloud never needs this: it serves HTTPS on port 443.",
    },
  },
  // A planted engine that declares its region field for itself, granted public, with copy of its own for its region and
  // its consent box.
  acmeformregion: {
    declaredFields: {
      region: {
        slot: "body",
        save: "nonEmpty",
        label: "Region",
        placeholder: "us-east-1",
        icon: "globe",
        control: { kind: "text", typing: "unchecked", monospace: true },
      },
    },
    fieldClasses: { region: "public" },
    fieldLabels: { region: "Region", allowInsecureAuth: "Connect without TLS" },
    fieldPlaceholders: { database: "every database", region: "us-east-1" },
    fieldHints: {
      region: "The region every request is signed for. Empty means the server's own default region.",
      allowInsecureAuth:
        "Ticked, Studio connects to this host over plain HTTP, and every name and value it reads travels in the clear.",
    },
  },
  // A planted engine that takes core's API path, with copy of its own for it.
  acmeformcluster: {
    fieldLabels: {
      host: "Server",
      password: "Token",
      database: "Default namespace",
      apiPath: "API path",
    },
    fieldPlaceholders: { database: "default" },
    fieldHints: {
      apiPath: "Optional: a path every request goes under.",
    },
  },
  // Mirrored from the real entry; tests/unit/lib/db-ui-config.test.ts pins the real one. The AMQP port is a field
  // RabbitMQ declares for itself, granted identity.
  rabbitmq: {
    declaredFields: {
      amqpPort: {
        slot: "body",
        save: "typed",
        label: "AMQP port",
        placeholder: "",
        icon: "server",
        control: { kind: "text", typing: "unchecked", monospace: true, numeric: true },
      },
    },
    fieldClasses: { amqpPort: "identity" },
    fieldLabels: {
      host: "Host",
      port: "Management port",
      amqpPort: "AMQP port",
      apiPath: "Path prefix",
      allowInsecureAuth: "Send the password without TLS",
    },
    fieldPlaceholders: { amqpPort: "Empty: browse only" },
    fieldHints: {
      amqpPort:
        "5672, or 5671 with TLS. Only for stream reads; leave empty to browse only. Test Connection checks the management API only; the AMQP port is checked on the first read.",
      apiPath:
        "The path the management API is served under, for management.path_prefix or a reverse proxy location, such as /rabbitmq. Empty for a direct connection.",
      allowInsecureAuth:
        "Sends the username and password in clear text to the management API and the AMQP port, where anyone on the path can read them. Prefer an SSL mode and the TLS ports 15671 and 5671.",
    },
  },
  // Mirrored from the real entry, which libredb-studio-plugins/providers/spark/libredb-provider.json states.
  spark: {
    fieldLabels: { host: "Host", port: "Port", password: "Token", database: "Catalog", schema: "Namespace" },
    fieldPlaceholders: { database: "server default (spark_catalog)", schema: "catalog default" },
    fieldHints: {
      host: "The host of the Spark Connect server, or of a TLS proxy in front of it. Spark Connect listens on 15002 unless the server was started on another port. Paste an sc:// address with Paste URL.",
      password:
        "The server's spark.connect.authenticate.token (Spark 4.0 and later), sent on every call. Leave it empty for a server without a token. Studio sends a token only over TLS or an SSH tunnel, unless the host is this machine.",
      database:
        "The catalog unqualified names resolve in, and the one the tree opens first. Empty: the server's default catalog.",
      schema:
        "The namespace in that catalog, written as in Spark SQL: parts joined by dots, a part with other characters in backticks. Empty: the catalog's current namespace.",
    },
  },
};

/**
 * The planted sign-in engine's copy: a select of two sign-in methods, each showing its own secret fields, a host row with
 * no port, and no hint under the Account box.
 */
const MOCK_SIGNIN_COPY: MockFieldCopy = {
  declaredFields: {
    authMethod: {
      slot: "body",
      save: "always",
      label: "Sign-in",
      placeholder: "",
      icon: "key",
      control: { kind: "select", offerNone: false },
    },
  },
  fieldClasses: { authMethod: "public" },
  fieldDefaults: { authMethod: "keypair" },
  fieldLabels: {
    host: "Account",
    user: "User",
    authMethod: "Sign-in",
    privateKey: "Private key",
    privateKeyPassphrase: "Passphrase",
    password: "Access token",
    warehouse: "Warehouse",
    database: "Database",
    schema: "Schema",
    role: "Role",
  },
  fieldOptions: {
    authMethod: [
      { value: "keypair", label: "Key pair" },
      { value: "pat", label: "Programmatic access token" },
    ],
  },
  fieldPlaceholders: {
    host: "an account name or its URL",
    privateKey: pemArmour("BEGIN"),
  },
  fieldHints: {
    user: "The user's login name (LOGIN_NAME).",
    privateKey: "Paste the private key's contents. Studio reads no key file.",
    privateKeyPassphrase: "Only for an encrypted key.",
    password: "A programmatic access token for this user.",
    warehouse: "Leave empty to use the user's default warehouse. Queries need one; browsing does not.",
    database: "Opened first in the tree, and the default for unqualified names.",
    schema: "The default schema for unqualified names.",
    role: "Every statement runs as this role; Studio checks it when it connects.",
  },
  fieldShownWhen: {
    privateKey: { field: "authMethod", equals: "keypair" },
    privateKeyPassphrase: { field: "authMethod", equals: "keypair" },
    password: { field: "authMethod", equals: "pat" },
  },
  showSslPanel: false,
};
(MOCK_FIELD_COPY as Record<string, MockFieldCopy>).acmesignin = MOCK_SIGNIN_COPY;

/** Copy one test declares on top of the mirrored table, reset before every test. */
let mockDeclaredCopy: MockFieldCopy = {};

mock.module("@/lib/db-ui-config", () => ({
  // The form the modal reads for an engine, from the catalog it is rendered in; the mock answers by type alone.
  engineConnectionForm: (_catalog: unknown, type: string) => {
    const form = {
      label: type,
      defaultPort: type === "mysql" ? "3306" : type === "mongodb" ? "27017" : "5432",
      // Mirrors the real config: the URI-addressed providers offer the toggle.
      showConnectionStringToggle: type === "mongodb" || type === "couchbase",
      connectionFields: mockFields(type),
      ...MOCK_FIELD_COPY[type],
      ...mockDeclaredCopy,
    };
    // The SSL panel's modes: all five, or none where the form offers no panel.
    return {
      ...form,
      tlsModes: form.showSslPanel === false ? [] : ["disable", "require", "verify-system", "verify-ca", "verify-full"],
    };
  },
  takesConnectionField: (type: string, field: string) => mockFields(type).includes(field),
  // The real rule: Studio's grant of the tunnel claim in the engine's entry of the catalog the dialog renders in. The
  // planted types this file's mocked form alone answers are entries of no catalog, so none of them is offered one.
  offersSshTunnel: (catalog: ClientCatalog, type: string) =>
    catalog.engines.some((engine) => engine.id === type && engine.grants.sshTunnel === null),
  // The real pair's rule, mirrored the way `isFileBased` below mirrors its own: the modal reads
  // its field copy through these two, and the real ones run in tests/unit/lib/db-ui-config.test.ts.
  connectionFieldLabel: (config: MockFieldCopy, field: string, fallback: string) =>
    config.fieldLabels?.[field] ?? fallback,
  connectionFieldHint: (config: MockFieldCopy, field: string) => config.fieldHints?.[field],
  connectionFieldPlaceholder: (config: MockFieldCopy, field: string, fallback: string) =>
    config.fieldPlaceholders?.[field] ?? fallback,
  // The real reader's rule: an unset controlling field reads as its first option.
  connectionFieldShown: (
    config: MockFieldCopy & { readonly fieldOptions?: MockFieldCopy["fieldOptions"] },
    field: string,
    connection: Record<string, unknown>,
  ) => {
    const condition = config.fieldShownWhen?.[field];
    if (condition === undefined) return true;
    const value = connection[condition.field] ?? config.fieldOptions?.[condition.field]?.[0]?.value;
    return value !== undefined && String(value) === condition.equals;
  },
  READ_ONLY_TOGGLE_HINT:
    "Writes, value edits and maintenance are refused on this connection. You can turn this off here, so on your own connection it is a safety rail, not a permission.",
  READ_ONLY_FIXED_HINT: "Studio has no write path on this engine, so every connection to it is read-only.",
  getDBIcon: () => () => null,
  getDBColor: () => "text-hue-blue",
  // The real rules over the form the mock hands the modal: a file-based provider carries only a path, and the SSL panel
  // is offered unless the form says `showSslPanel: false`.
  isFileBased: (config: { readonly connectionFields: readonly string[] }) =>
    config.connectionFields.length === 1 && config.connectionFields[0] === "database",
  sslPanelOffered: (config: { readonly showSslPanel?: false }) => config.showSslPanel !== false,
  DB_UI_CONFIG: {},
}));

// ── Mock lucide-react icons as simple spans ─────────────────────────────────
mock.module("lucide-react", () => {
  return new Proxy(
    {},
    {
      get: (_target, prop) => {
        if (prop === "__esModule") return true;
        return (props: Record<string, unknown>) =>
          React.createElement("span", { "data-icon": prop, className: props.className as string });
      },
    },
  );
});

// ── Imports AFTER mocks ─────────────────────────────────────────────────────
import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { fireEvent, cleanup, act, within } from "@testing-library/react";
import { renderWithEngineCatalog as render } from "../helpers/engine-catalog";
import { ConnectionModal } from "@/components/ConnectionModal";

// =============================================================================
// ConnectionModal Tests
// =============================================================================

function createDefaultProps(overrides: Partial<Parameters<typeof ConnectionModal>[0]> = {}) {
  return {
    isOpen: true,
    onClose: mock(() => {}),
    onConnect: mock(() => {}),
    editConnection: null,
    ...overrides,
  };
}

describe("ConnectionModal", () => {
  afterEach(() => {
    cleanup();
  });

  beforeEach(() => {
    mockFormOverrides = {};
    mockDeclaredCopy = {};
    mockDeclaredFields = {};
    mockSetType.mockClear();
    mockSetName.mockClear();
    mockSetQueryTimeout.mockClear();
    mockSetHost.mockClear();
    mockSetPort.mockClear();
    mockSetShowPasteInput.mockClear();
    mockSetShowSSL.mockClear();
    mockSetSaslMechanism.mockClear();
    mockSetReadOnly.mockClear();
    mockHandleTestConnection.mockClear();
    mockHandleConnect.mockClear();
  });

  // ── 1. Does not render when isOpen=false ────────────────────────────────────

  test("shows an optional query timeout with the default hint and forwards edits", () => {
    const { getByLabelText, getByText, rerender } = render(React.createElement(ConnectionModal, createDefaultProps()));
    const input = getByLabelText("Query Timeout (ms)") as HTMLInputElement;
    expect(input.value).toBe("");
    expect(input.placeholder).toBe("60000");
    expect(input.min).toBe("1");
    expect(input.max).toBe("2147483647");
    expect(input.step).toBe("1");
    expect(getByText("Leave blank to use the default of 60 seconds.")).toBeDefined();
    fireEvent.change(input, { target: { value: "120000" } });
    expect(mockSetQueryTimeout).toHaveBeenCalledWith("120000");
    mockFormOverrides = { queryTimeout: "120000" };
    rerender(React.createElement(ConnectionModal, createDefaultProps()));
    fireEvent.change(input, { target: { value: "" } });
    expect(mockSetQueryTimeout).toHaveBeenCalledWith("");
  });

  // #765: the connection that holds tens of thousands of objects is the one that knows,
  // so the choice is made here rather than in a global setting.
  test("offers the no-scan choice with its consequence spelled out, and forwards it", () => {
    const { getByLabelText, getByText } = render(React.createElement(ConnectionModal, createDefaultProps()));
    const box = getByLabelText("Do not read the object list on connect") as HTMLInputElement;

    expect(box.checked).toBe(false);
    expect(getByText("The editor still works. The object panel offers a load action instead.")).toBeDefined();

    fireEvent.click(box);
    expect(mockSetSkipObjectScan).toHaveBeenCalledWith(true);
  });

  test("shows the saved no-scan choice when editing", () => {
    mockFormOverrides = { isEditMode: true, skipObjectScan: true };
    const { getByLabelText } = render(React.createElement(ConnectionModal, createDefaultProps()));
    expect((getByLabelText("Do not read the object list on connect") as HTMLInputElement).checked).toBe(true);
  });

  // #1089: the read-only control is the one the form names: a toggle where every write path is gated, a fixed label
  // where Studio has no write path, and nothing where a path is open. tests/hooks/use-connection-form.test.ts pins
  // which engine gets which, so the dialog is exercised here through the form's answer alone.
  test("draws no read-only control where the form names none", () => {
    const { container, queryByLabelText, queryByText } = render(
      React.createElement(ConnectionModal, createDefaultProps()),
    );
    expect(queryByLabelText("Read-only")).toBeNull();
    expect(queryByText("Read-only")).toBeNull();
    expect(container.querySelector("#readOnly-hint")).toBeNull();
  });

  test("draws the fixed Read-only label and the one shared sentence, with no box, where the form says fixed", () => {
    mockFormOverrides = { readOnlyControl: "fixed", type: "neo4j" };
    const { container, getByRole, getByText, queryByText } = render(
      React.createElement(ConnectionModal, createDefaultProps()),
    );
    expect(container.querySelector("#readOnly")).toBeNull();
    expect(getByText("Read-only").id).toBe("readOnly-label");
    expect(getByText("Studio has no write path on this engine, so every connection to it is read-only.").id).toBe(
      "readOnly-hint",
    );
    // One group a screen reader reads as the label and its sentence.
    const group = getByRole("group", { name: "Read-only" });
    expect(group.getAttribute("aria-describedby")).toBe("readOnly-hint");
    expect(queryByText(/You can turn this off here/)).toBeNull();
  });

  test("offers the Read-only toggle where the form says toggle, says what it refuses, and forwards it", () => {
    mockFormOverrides = { readOnlyControl: "toggle" };
    const { getByLabelText, getByText, queryByText, rerender } = render(
      React.createElement(ConnectionModal, createDefaultProps()),
    );
    const box = getByLabelText("Read-only") as HTMLInputElement;

    expect(box.checked).toBe(false);
    expect(box.getAttribute("aria-describedby")).toBe("readOnly-hint");
    expect(
      getByText(
        "Writes, value edits and maintenance are refused on this connection. You can turn this off here, so on your own connection it is a safety rail, not a permission.",
      ).id,
    ).toBe("readOnly-hint");
    expect(queryByText(/Studio has no write path/)).toBeNull();

    fireEvent.click(box);
    expect(mockSetReadOnly).toHaveBeenCalledWith(true);

    mockFormOverrides = { readOnlyControl: "toggle", readOnly: true };
    rerender(React.createElement(ConnectionModal, createDefaultProps()));
    expect((getByLabelText("Read-only") as HTMLInputElement).checked).toBe(true);

    // The untick is forwarded too: the hint says the mode can be turned off here, and a handler
    // that forwarded a constant true would pass the tick above on its own.
    mockSetReadOnly.mockClear();
    fireEvent.click(getByLabelText("Read-only"));
    expect(mockSetReadOnly).toHaveBeenCalledWith(false);
  });

  test("offers Db2's consent to a cleartext password only while SSL Mode is disable, and forwards it (#786)", () => {
    mockFormOverrides = { type: "db2", sslMode: "disable" };
    const { container, getByLabelText, queryByLabelText, rerender } = render(
      React.createElement(ConnectionModal, createDefaultProps()),
    );
    const box = getByLabelText("Send the password without TLS") as HTMLInputElement;

    expect(box.checked).toBe(false);
    expect(box.getAttribute("aria-describedby")).toBe("allowInsecureAuth-hint");
    expect(container.querySelector('[data-testid="allowInsecureAuth-hint"]')?.textContent).toBe(
      "With no SSL mode this driver sends the password in cleartext, so the connection is refused unless this is ticked. Choose an SSL mode under SSL / TLS instead wherever the server offers one.",
    );
    fireEvent.click(box);
    expect(mockSetAllowInsecureAuth).toHaveBeenCalledWith(true);

    mockFormOverrides = { type: "db2", sslMode: "disable", allowInsecureAuth: true };
    rerender(React.createElement(ConnectionModal, createDefaultProps()));
    expect((getByLabelText("Send the password without TLS") as HTMLInputElement).checked).toBe(true);

    // Under a TLS mode there is nothing to consent to, and on another engine no such field.
    mockFormOverrides = { type: "db2", sslMode: "verify-full" };
    rerender(React.createElement(ConnectionModal, createDefaultProps()));
    expect(queryByLabelText("Send the password without TLS")).toBeNull();
    mockFormOverrides = { type: "postgres", sslMode: "disable" };
    rerender(React.createElement(ConnectionModal, createDefaultProps()));
    expect(queryByLabelText("Send the password without TLS")).toBeNull();
  });

  test("an engine that hides both the SSL/TLS and SSH panels still draws its consent to a cleartext password", () => {
    // RabbitMQ, whose legacy register row refuses a tunnel, with the SSL panel withheld on top.
    mockFormOverrides = { type: "rabbitmq", sslMode: "disable" };
    mockDeclaredFields = { rabbitmq: ["host", "port", "user", "password", "allowInsecureAuth"] };
    mockDeclaredCopy = { showSslPanel: false };
    const { getByLabelText, queryByText } = render(React.createElement(ConnectionModal, createDefaultProps()));

    expect(queryByText("SSL / TLS")).toBeNull();
    expect(queryByText("SSH Tunnel")).toBeNull();
    expect(getByLabelText("Send the password without TLS")).not.toBeNull();
  });

  test("the consent box draws the hint its type declares, and none where the type declares none", () => {
    mockFormOverrides = { type: "db2", sslMode: "disable" };
    mockDeclaredCopy = { fieldHints: { allowInsecureAuth: "Declared hint for allowInsecureAuth." } };
    const { container, getByLabelText, rerender } = render(React.createElement(ConnectionModal, createDefaultProps()));
    expect(container.querySelector("#allowInsecureAuth-hint")?.textContent).toBe(
      "Declared hint for allowInsecureAuth.",
    );
    expect(getByLabelText("Send the password without TLS").getAttribute("aria-describedby")).toBe(
      "allowInsecureAuth-hint",
    );

    // A type that takes the field and declares no hint draws the box with no sentence and no dangling reference.
    mockFormOverrides = { type: "postgres", sslMode: "disable" };
    mockDeclaredFields = { postgres: ["host", "port", "user", "password", "database", "allowInsecureAuth"] };
    mockDeclaredCopy = {};
    rerender(React.createElement(ConnectionModal, createDefaultProps()));
    expect(container.querySelector("#allowInsecureAuth-hint")).toBeNull();
    expect(getByLabelText("Send the password without TLS").getAttribute("aria-describedby")).toBeNull();
  });

  test("warns about a cleartext Db2 password only while SSL Mode is disable", () => {
    // The browser check on #1303: with verify-ca on port 50001 the password field still said the
    // driver could send it in cleartext. The warning is the consent box's, drawn only without TLS.
    mockFormOverrides = { type: "db2", sslMode: "verify-ca" };
    const { container, queryByTestId, rerender } = render(React.createElement(ConnectionModal, createDefaultProps()));
    expect(container.textContent).not.toContain("cleartext");
    expect(queryByTestId("password-hint")).toBeNull();
    expect(container.querySelector("#password")?.getAttribute("aria-describedby")).toBeNull();

    mockFormOverrides = { type: "db2", sslMode: "disable" };
    rerender(React.createElement(ConnectionModal, createDefaultProps()));
    expect(container.textContent).toContain("sends the password in cleartext");
  });
  test.each(["db2"] as const)(
    "the consent box under %s draws that type's own hint, only while SSL Mode is disable, and forwards it",
    (type) => {
      mockFormOverrides = { type, sslMode: "disable" };
      const { getByLabelText, queryByLabelText, container, rerender } = render(
        React.createElement(ConnectionModal, createDefaultProps()),
      );
      const box = getByLabelText("Send the password without TLS") as HTMLInputElement;

      expect(container.querySelector("#allowInsecureAuth-hint")?.textContent).toBe(
        MOCK_FIELD_COPY[type].fieldHints?.allowInsecureAuth,
      );
      fireEvent.click(box);
      expect(mockSetAllowInsecureAuth).toHaveBeenCalledWith(true);

      mockFormOverrides = { type, sslMode: "disable", allowInsecureAuth: true };
      rerender(React.createElement(ConnectionModal, createDefaultProps()));
      expect((getByLabelText("Send the password without TLS") as HTMLInputElement).checked).toBe(true);
      mockSetAllowInsecureAuth.mockClear();
      fireEvent.click(getByLabelText("Send the password without TLS"));
      expect(mockSetAllowInsecureAuth).toHaveBeenCalledWith(false);

      for (const sslMode of ["require", "verify-system", "verify-ca", "verify-full"]) {
        mockFormOverrides = { type, sslMode };
        rerender(React.createElement(ConnectionModal, createDefaultProps()));
        expect(queryByLabelText("Send the password without TLS")).toBeNull();
      }
    },
  );

  test("the consent box under an engine that declares its label reads that label, and every other type keeps its own word", () => {
    mockFormOverrides = { type: "acmeformregion", sslMode: "disable" };
    const { getByLabelText, queryByLabelText, container, rerender } = render(
      React.createElement(ConnectionModal, createDefaultProps()),
    );
    const box = getByLabelText("Connect without TLS") as HTMLInputElement;
    expect(box.getAttribute("aria-describedby")).toBe("allowInsecureAuth-hint");
    expect(container.querySelector("#allowInsecureAuth-hint")?.textContent).toBe(
      MOCK_FIELD_COPY.acmeformregion.fieldHints?.allowInsecureAuth,
    );
    expect(queryByLabelText("Send the password without TLS")).toBeNull();
    fireEvent.click(box);
    expect(mockSetAllowInsecureAuth).toHaveBeenCalledWith(true);

    // A type that declares no label draws the dialog's own words, exactly as before the declaration existed.
    mockFormOverrides = { type: "databend", sslMode: "disable" };
    rerender(React.createElement(ConnectionModal, createDefaultProps()));
    expect(getByLabelText("Send the password without TLS")).toBeDefined();
    expect(queryByLabelText("Connect without TLS")).toBeNull();

    // Under a TLS mode there is nothing to consent to.
    mockFormOverrides = { type: "acmeformregion", sslMode: "verify-full" };
    rerender(React.createElement(ConnectionModal, createDefaultProps()));
    expect(queryByLabelText("Connect without TLS")).toBeNull();
  });

  test("shows the saved query timeout when editing", () => {
    mockFormOverrides = { isEditMode: true, queryTimeout: "120000" };
    const { getByLabelText } = render(React.createElement(ConnectionModal, createDefaultProps()));
    expect((getByLabelText("Query Timeout (ms)") as HTMLInputElement).value).toBe("120000");
  });

  test("does not render dialog content when isOpen is false", () => {
    const props = createDefaultProps({ isOpen: false });
    const { queryByText } = render(React.createElement(ConnectionModal, props));

    expect(queryByText("New Connection")).toBeNull();
    expect(queryByText("Establish Connection")).toBeNull();
  });

  // ── 2. Renders dialog when isOpen=true ──────────────────────────────────────

  test("renders dialog content when isOpen is true", () => {
    const props = createDefaultProps({ isOpen: true });
    const { queryAllByText } = render(React.createElement(ConnectionModal, props));

    expect(queryAllByText("New Connection").length).toBeGreaterThan(0);
  });

  // ── 3. Shows "New Connection" title for new connection ──────────────────────

  test('shows "New Connection" title for new connection', () => {
    const props = createDefaultProps({ editConnection: null });
    const { queryAllByText } = render(React.createElement(ConnectionModal, props));

    expect(queryAllByText("New Connection").length).toBeGreaterThan(0);
  });

  // ── 4. Shows "Edit Connection" title when editConnection provided ───────────

  test('shows "Edit Connection" title when editConnection provided', () => {
    mockFormOverrides = { isEditMode: true };

    const editConn = {
      id: "e1",
      name: "My PG",
      type: "postgres" as const,
      host: "localhost",
      port: 5432,
      createdAt: new Date(),
    };
    const props = createDefaultProps({ editConnection: editConn });
    const { queryAllByText } = render(React.createElement(ConnectionModal, props));

    expect(queryAllByText("Edit Connection").length).toBeGreaterThan(0);
  });

  // ── 5. Database type buttons render ─────────────────────────────────────────

  test("database type buttons render", () => {
    const props = createDefaultProps();
    const { getByLabelText, getByRole } = render(React.createElement(ConnectionModal, props));
    fireEvent.click(getByLabelText("Change engine"));
    // The list's own cards: the row above it names the chosen engine too.
    const { queryByText } = within(getByRole("group"));

    expect(queryByText("PostgreSQL")).not.toBeNull();
    expect(queryByText("MySQL")).not.toBeNull();
    expect(queryByText("SQLite")).not.toBeNull();
    expect(queryByText("MongoDB")).not.toBeNull();
    expect(queryByText("Redis")).not.toBeNull();
  });

  // ── 6. Name input renders ──────────────────────────────────────────────────

  test("connection name input renders", () => {
    const props = createDefaultProps();
    const { queryByText, container } = render(React.createElement(ConnectionModal, props));

    expect(queryByText("Connection Name")).not.toBeNull();
    const nameInput = container.querySelector("#name");
    expect(nameInput).not.toBeNull();
  });

  // ── 7. Host/Port inputs render ─────────────────────────────────────────────

  test("host and port inputs render", () => {
    const props = createDefaultProps();
    const { queryByText, container } = render(React.createElement(ConnectionModal, props));

    expect(queryByText("Host & Instance")).not.toBeNull();
    const hostInput = container.querySelector("#host");
    const portInput = container.querySelector("#port");
    expect(hostInput).not.toBeNull();
    expect(portInput).not.toBeNull();
  });

  // ── 8. Test Connection button renders ──────────────────────────────────────

  test("Test Connection button renders", () => {
    const props = createDefaultProps();
    const { queryByText } = render(React.createElement(ConnectionModal, props));

    expect(queryByText("Test Connection")).not.toBeNull();
  });

  // ── 9. Connect button renders ──────────────────────────────────────────────

  test("Establish Connection button renders", () => {
    const props = createDefaultProps();
    const { queryByText } = render(React.createElement(ConnectionModal, props));

    expect(queryByText("Establish Connection")).not.toBeNull();
  });

  // ── 10. Save Changes button renders in edit mode ───────────────────────────

  test("shows Save Changes button in edit mode", () => {
    mockFormOverrides = { isEditMode: true };
    const editConn = {
      id: "e1",
      name: "My PG",
      type: "postgres" as const,
      host: "localhost",
      port: 5432,
      createdAt: new Date(),
    };
    const props = createDefaultProps({ editConnection: editConn });
    const { queryByText } = render(React.createElement(ConnectionModal, props));

    expect(queryByText("Save Changes")).not.toBeNull();
  });

  // ── 11. onClose fires when Cancel clicked ──────────────────────────────────

  test("onClose fires when Cancel button clicked", () => {
    const onClose = mock(() => {});
    const props = createDefaultProps({ onClose });
    const { getByText } = render(React.createElement(ConnectionModal, props));

    const cancelBtn = getByText("Cancel");
    fireEvent.click(cancelBtn);

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  // ── 12. SSL section expandable ─────────────────────────────────────────────

  test("SSL / TLS section toggle button renders", () => {
    const props = createDefaultProps();
    const { queryByText } = render(React.createElement(ConnectionModal, props));

    expect(queryByText("SSL / TLS")).not.toBeNull();
  });

  // ── 13. SSH Tunnel section renders ─────────────────────────────────────────

  test("SSH Tunnel section toggle button renders", () => {
    const props = createDefaultProps();
    const { queryByText } = render(React.createElement(ConnectionModal, props));

    expect(queryByText("SSH Tunnel")).not.toBeNull();
  });

  // ── 14. Paste URL button renders for new connection ────────────────────────

  test("Paste URL button renders for new connection", () => {
    const props = createDefaultProps();
    const { queryByText } = render(React.createElement(ConnectionModal, props));

    expect(queryByText("Paste URL")).not.toBeNull();
  });

  // ── 15. Environment selector renders ───────────────────────────────────────

  test("Environment selector renders with environment options", () => {
    const props = createDefaultProps();
    const { queryByText } = render(React.createElement(ConnectionModal, props));

    expect(queryByText("Environment")).not.toBeNull();
    expect(queryByText("PROD")).not.toBeNull();
    expect(queryByText("STAGING")).not.toBeNull();
    expect(queryByText("DEV")).not.toBeNull();
    expect(queryByText("LOCAL")).not.toBeNull();
  });

  // ── 16. Paste URL shows input area when clicked ─────────────────────────

  test("Paste URL shows paste input area when showPasteInput is true", () => {
    mockFormOverrides = { showPasteInput: true };
    const props = createDefaultProps();
    const { queryByText } = render(React.createElement(ConnectionModal, props));
    expect(queryByText("Paste Connection URL")).not.toBeNull();
    expect(queryByText("Parse")).not.toBeNull();
  });

  // ── 17. SSL expanded shows SSL fields ───────────────────────────────────

  test("SSL section shows fields when expanded", () => {
    mockFormOverrides = { showSSL: true };
    const props = createDefaultProps();
    const { queryByText } = render(React.createElement(ConnectionModal, props));
    expect(queryByText("SSL Mode")).not.toBeNull();
  });

  // ── 18. SSH expanded shows SSH fields ───────────────────────────────────

  test("SSH section shows fields when expanded", () => {
    mockFormOverrides = { showSSH: true };
    const props = createDefaultProps();
    const { queryByText } = render(React.createElement(ConnectionModal, props));
    expect(queryByText("Enable SSH Tunnel")).not.toBeNull();
  });

  // ── 19. SSH enabled shows all SSH fields ─────────────────────────────────

  test("SSH enabled shows SSH connection fields", () => {
    mockFormOverrides = { showSSH: true, sshEnabled: true };
    const props = createDefaultProps();
    const { queryByText } = render(React.createElement(ConnectionModal, props));
    expect(queryByText("Enable SSH Tunnel")).not.toBeNull();
  });

  // ── 20. Test result success displayed ──────────────────────────────────

  test("test result success message displayed", () => {
    mockFormOverrides = { testResult: { tone: "success", message: "Connection successful" } };
    const props = createDefaultProps();
    const { queryByText, getByTestId } = render(React.createElement(ConnectionModal, props));
    expect(queryByText("Connection successful")).not.toBeNull();
    expect(getByTestId("connection-test-result").getAttribute("data-tone")).toBe("success");
  });

  // ── 21. Test result failure displayed ──────────────────────────────────

  test("test result failure message displayed", () => {
    mockFormOverrides = { testResult: { tone: "error", message: "Connection failed: timeout" } };
    const props = createDefaultProps();
    const { queryByText, getByTestId } = render(React.createElement(ConnectionModal, props));
    expect(queryByText("Connection failed: timeout")).not.toBeNull();
    expect(getByTestId("connection-test-result").getAttribute("data-tone")).toBe("error");
  });

  // ── 21b. Test result warning displayed (#498) ────────────────────────────

  test("test result warning message renders as neither success nor failure", () => {
    // A degraded save/connect asks the user to act again - it is not a completed
    // action and not a refusal either, so it must not render as the success
    // (success token/CircleCheck) or error (danger token/CircleX) tone.
    mockFormOverrides = {
      testResult: { tone: "warning", message: "Connected, but this server answered no health data." },
    };
    const props = createDefaultProps();
    const { queryByText, getByTestId } = render(React.createElement(ConnectionModal, props));
    expect(queryByText("Connected, but this server answered no health data.")).not.toBeNull();
    const banner = getByTestId("connection-test-result");
    expect(banner.getAttribute("data-tone")).toBe("warning");
  });

  // ── 22. isTesting shows spinner state ─────────────────────────────────

  test("Test Connection button shows testing state", () => {
    mockFormOverrides = { isTesting: true };
    const props = createDefaultProps();
    const { queryByText } = render(React.createElement(ConnectionModal, props));
    expect(queryByText("Testing...")).not.toBeNull();
  });

  // ── 24. MongoDB connection string mode ──────────────────────────────────

  test("MongoDB shows connection mode toggle", () => {
    mockFormOverrides = { type: "mongodb" };
    const props = createDefaultProps();
    const { queryByText } = render(React.createElement(ConnectionModal, props));
    expect(queryByText("Host / Port")).not.toBeNull();
    expect(queryByText("Connection String")).not.toBeNull();
  });

  // ── 25. MongoDB connection string mode shows URI field ─────────────────

  test("MongoDB connection string mode shows URI field", () => {
    mockFormOverrides = { type: "mongodb", connectionMode: "connectionString" };
    const props = createDefaultProps();
    const { queryByText } = render(React.createElement(ConnectionModal, props));
    expect(queryByText("Connection URI")).not.toBeNull();
  });

  // ── 26. Advanced section for Oracle ────────────────────────────────────

  test("Oracle type shows advanced section", () => {
    mockFormOverrides = { type: "oracle", showAdvanced: true };
    const props = createDefaultProps();
    const { queryByText } = render(React.createElement(ConnectionModal, props));
    expect(queryByText("Service Name")).not.toBeNull();
  });

  // ── 27. Advanced section for MSSQL ─────────────────────────────────────

  test("MSSQL type shows instance name in advanced section", () => {
    mockFormOverrides = { type: "mssql", showAdvanced: true };
    const props = createDefaultProps();
    const { queryByText } = render(React.createElement(ConnectionModal, props));
    expect(queryByText("Instance Name")).not.toBeNull();
  });

  // ── 28. Paste URL hidden in edit mode ────────────────────────────────

  test("Paste URL button hidden in edit mode", () => {
    mockFormOverrides = { isEditMode: true };
    const editConn = {
      id: "e1",
      name: "My PG",
      type: "postgres" as const,
      host: "localhost",
      port: 5432,
      createdAt: new Date(),
    };
    const props = createDefaultProps({ editConnection: editConn });
    const { queryByText } = render(React.createElement(ConnectionModal, props));
    expect(queryByText("Paste URL")).toBeNull();
  });

  // ── 29. Supports URL text shown in paste area ────────────────────────

  test("paste area shows supported URL protocols", () => {
    mockFormOverrides = { showPasteInput: true };
    const props = createDefaultProps();
    const { queryByText } = render(React.createElement(ConnectionModal, props));
    // The list names the engines the catalog serves, the packages' among them: PostgreSQL's and Db2's schemes.
    expect(queryByText(/postgres:\/\//)).not.toBeNull();
    expect(queryByText(/db2:\/\//)).not.toBeNull();
    // The box's placeholder is a URL shape that names no engine: the list above names the engines.
    const placeholder = document.querySelector('input[placeholder*="://"]')?.getAttribute("placeholder") ?? "";
    expect(placeholder).toBe("scheme://user:pass@host:port/database");
    expect(enginesNamedIn(placeholder)).toEqual([]);
  });

  // ── 29b. verify-system is offered, and says what it verifies (D26) ──────

  test("the SSL mode row offers verify-system and selecting it reaches the form", () => {
    mockFormOverrides = { showSSL: true };
    const props = createDefaultProps();
    const { getByText } = render(React.createElement(ConnectionModal, props));

    const button = getByText("verify-system").closest("button");
    expect(button).not.toBeNull();
    fireEvent.click(button as HTMLButtonElement);
    expect(mockSetSSLMode).toHaveBeenCalledWith("verify-system");
  });

  // The copy is the whole point of the mode: a user who cannot tell it from verify-ca will
  // go looking for the CA file it does not need. Each mode gets its own sentence, so the
  // panel says what the selected one verifies rather than only naming it.
  test("each SSL mode explains what it verifies", () => {
    mockFormOverrides = { showSSL: true, sslMode: "verify-system" };
    const { queryByTestId } = render(React.createElement(ConnectionModal, createDefaultProps()));
    expect(queryByTestId("ssl-mode-hint")?.textContent).toContain("system trust store");
    expect(queryByTestId("ssl-mode-hint")?.textContent).toContain("no certificate");
  });

  test("the hint for require says it checks nothing", () => {
    mockFormOverrides = { showSSL: true, sslMode: "require" };
    const { queryByTestId } = render(React.createElement(ConnectionModal, createDefaultProps()));
    expect(queryByTestId("ssl-mode-hint")?.textContent).toContain("Encrypts but verifies nothing");
  });

  test("the hint for disable says the traffic is plaintext", () => {
    mockFormOverrides = { showSSL: true, sslMode: "disable" };
    const { queryByTestId } = render(React.createElement(ConnectionModal, createDefaultProps()));
    expect(queryByTestId("ssl-mode-hint")?.textContent).toContain("Plaintext");
  });

  test("the hints for verify-ca and verify-full both name the pasted CA", () => {
    mockFormOverrides = { showSSL: true, sslMode: "verify-ca" };
    const ca = render(React.createElement(ConnectionModal, createDefaultProps()));
    expect(ca.queryByTestId("ssl-mode-hint")?.textContent).toContain("CA certificate below");
    ca.unmount();

    mockFormOverrides = { showSSL: true, sslMode: "verify-full" };
    const full = render(React.createElement(ConnectionModal, createDefaultProps()));
    expect(full.queryByTestId("ssl-mode-hint")?.textContent).toContain("CA certificate below");
    expect(full.queryByTestId("ssl-mode-hint")?.textContent).toContain("names the host you typed");
  });

  // ── 30. SSL section for verify-ca shows client cert fields ─────────────

  test("SSL verify-ca mode renders SSL section", () => {
    mockFormOverrides = { showSSL: true, sslMode: "verify-ca" };
    const props = createDefaultProps();
    const { queryByText } = render(React.createElement(ConnectionModal, props));
    expect(queryByText("SSL Mode")).not.toBeNull();
  });

  // ── 31. Clicking a different DB type card sets type, default port, and resets test result ──

  test("clicking a different DB type card sets type, default port, and resets test result", () => {
    const props = createDefaultProps();
    const { getByLabelText, getByText } = render(React.createElement(ConnectionModal, props));
    fireEvent.click(getByLabelText("Change engine"));

    const mysqlButton = getByText("MySQL").closest("button");
    expect(mysqlButton).not.toBeNull();
    fireEvent.click(mysqlButton as HTMLButtonElement);

    expect(mockSetType).toHaveBeenCalledWith("mysql");
    expect(mockSetPort).toHaveBeenCalledWith("3306");
    expect(mockSetTestResult).toHaveBeenCalledWith(null);
  });

  // #3632: the AI access panel is the standalone shell's, handed in; the dialog draws it last, after the SSL / TLS
  // and SSH panels and the connection's settings (query timeout, no-scan, read-only), outside the panels' file-engine
  // condition.
  test("the panel a shell passes is drawn for a network and a file engine alike", () => {
    const edited = { id: "own-pg", name: "Own", type: "postgres", createdAt: new Date(0) };
    const aiAccessPanel = mock((form: { readonly type: string | null }, editing: { readonly id: string } | null) =>
      React.createElement("div", { "data-testid": "shell-ai-access" }, `${form.type} ${editing?.id ?? "new"}`),
    );
    for (const type of ["postgres", "sqlite"]) {
      mockFormOverrides = { type };
      const { getByTestId, unmount } = render(
        React.createElement(ConnectionModal, createDefaultProps({ aiAccessPanel, editConnection: edited })),
      );
      expect(getByTestId("shell-ai-access").textContent).toBe(`${type} own-pg`);
      unmount();
    }
  });

  test("a shell that passes no panel draws none", () => {
    const { queryByTestId } = render(React.createElement(ConnectionModal, createDefaultProps()));
    expect(queryByTestId("shell-ai-access")).toBeNull();
  });

  // ── 32. SQLite type renders the file path input and its onChange updates database ──

  test("SQLite type renders Database File Path input and updates on change", () => {
    mockFormOverrides = { type: "sqlite" };
    const props = createDefaultProps();
    const { queryByText, container } = render(React.createElement(ConnectionModal, props));

    expect(queryByText("Database File Path")).not.toBeNull();

    const pathInput = container.querySelector("#database");
    expect(pathInput).not.toBeNull();
    fireEvent.change(pathInput as HTMLInputElement, { target: { value: "/data/app.db" } });

    expect(mockSetDatabase).toHaveBeenCalledWith("/data/app.db");
  });

  // ── 33. SSH private key auth mode renders PEM and passphrase fields ──

  test("SSH private key auth mode renders private key fields and their onChange handlers fire", () => {
    mockFormOverrides = { showSSH: true, sshEnabled: true, sshAuthMethod: "privateKey" };
    const props = createDefaultProps();
    const { queryByText, container } = render(React.createElement(ConnectionModal, props));

    expect(queryByText("Private Key (PEM)")).not.toBeNull();
    expect(queryByText("Passphrase (optional)")).not.toBeNull();

    const privateKeyTextarea = container.querySelector('textarea[placeholder*="OPENSSH PRIVATE KEY"]');
    expect(privateKeyTextarea).not.toBeNull();
    fireEvent.change(privateKeyTextarea as HTMLTextAreaElement, { target: { value: "fake-key-content" } });
    expect(mockSetSSHPrivateKey).toHaveBeenCalledWith("fake-key-content");

    const passphraseInput = container.querySelector('input[placeholder="Key passphrase (if encrypted)"]');
    expect(passphraseInput).not.toBeNull();
    fireEvent.change(passphraseInput as HTMLInputElement, { target: { value: "secret-pass" } });
    expect(mockSetSSHPassphrase).toHaveBeenCalledWith("secret-pass");
  });

  // ── 34. Couchbase labels the database field as the bucket it actually is ──

  test("Couchbase type labels the database field Bucket Name", () => {
    mockFormOverrides = { type: "couchbase" };
    const props = createDefaultProps();
    const { queryByText } = render(React.createElement(ConnectionModal, props));

    expect(queryByText("Bucket Name")).not.toBeNull();
    expect(queryByText("Database Name")).toBeNull();
  });

  test("Couchbase connection-string mode labels the override Bucket and shows a couchbase:// example", () => {
    mockFormOverrides = { type: "couchbase", connectionMode: "connectionString" };
    const props = createDefaultProps();
    const { queryByText, container } = render(React.createElement(ConnectionModal, props));

    expect(queryByText("Bucket Name (optional override)")).not.toBeNull();
    const uriInput = container.querySelector("#connectionString") as HTMLInputElement | null;
    expect(uriInput).not.toBeNull();
    expect(uriInput!.placeholder).toContain("couchbase://");
  });

  // ── an addressing input exists exactly where a value is written ──────────
  //
  // `connectionFields` decides what `buildConnection` saves. The modal used to draw
  // Username and Database for every networked engine regardless, so four engines asked
  // for a value that was then discarded on save - a box that collects nothing is the UI
  // form of reporting an absence as a measurement.

  test("libSQL renders a Username box and no Database box, matching what it takes", () => {
    // The user is the half of sqld's HTTP Basic pair (SQLD_HTTP_AUTH) the transport sends
    // beside the token box's value, and the whole database is addressed by its host. Its
    // `connectionFields` say so, and the declared hint under Username says when to fill it.
    mockFormOverrides = { type: "libsql" };
    const props = createDefaultProps();
    const { container, getByTestId } = render(React.createElement(ConnectionModal, props));

    expect(container.querySelector("#user")).not.toBeNull();
    expect(getByTestId("user-hint").textContent).toContain("SQLD_HTTP_AUTH");
    expect(container.querySelector("#database")).toBeNull();
    // Not a blanket removal: the engine is still addressed, and still takes a credential.
    expect(container.querySelector("#host")).not.toBeNull();
    expect(container.querySelector("#password")).not.toBeNull();
  });

  test.each(["druid", "elasticsearch", "opensearch"] as const)(
    "%s renders a Username but no Database box, matching what it takes",
    (type) => {
      // These three authenticate with HTTP Basic - their transports build the header from
      // `config.user` - and name the datasource or index in the statement instead of on
      // the connection. So exactly one of the two boxes belongs.
      mockFormOverrides = { type };
      const props = createDefaultProps();
      const { container } = render(React.createElement(ConnectionModal, props));

      expect(container.querySelector("#user")).not.toBeNull();
      expect(container.querySelector("#database")).toBeNull();
    },
  );

  test("non-Couchbase types keep the Database Name label", () => {
    const props = createDefaultProps();
    const { queryByText } = render(React.createElement(ConnectionModal, props));

    expect(queryByText("Database Name")).not.toBeNull();
    expect(queryByText("Bucket Name")).toBeNull();
  });

  // ── 34b. Trino labels the same field as the CATALOG it actually is ────────
  //
  // Not cosmetic, and not the same claim Couchbase makes. A Trino catalog is a whole
  // external system - `hive`, `iceberg`, `tpch` - and it is the one value a user
  // cannot guess: a coordinator with no catalog pinned resolves no table at all.
  // Measured on 476, `SHOW CATALOGS` on the probe cluster answers five of them.

  test("Trino type labels the database field Catalog and says what belongs in it", () => {
    mockFormOverrides = { type: "trino" };
    const props = createDefaultProps();
    const { queryByText, container } = render(React.createElement(ConnectionModal, props));

    expect(queryByText("Catalog Name")).not.toBeNull();
    expect(queryByText("Database Name")).toBeNull();
    const databaseInput = container.querySelector("#database") as HTMLInputElement | null;
    expect(databaseInput!.placeholder).toBe("tpch");
    expect(queryByText(/The Trino catalog to open/)).not.toBeNull();
  });

  test("Trino exposes an editable session schema beside the catalog", () => {
    const setSchema = mock(() => {});
    mockFormOverrides = { type: "trino", schema: "tiny", setSchema };
    const { getByLabelText } = render(React.createElement(ConnectionModal, createDefaultProps()));
    const input = getByLabelText("Schema Name") as HTMLInputElement;
    expect(input.value).toBe("tiny");
    fireEvent.change(input, { target: { value: "default" } });
    expect(setSchema).toHaveBeenCalledWith("default");
  });

  test("Trino warns that a password needs TLS, before the connection can 401 on it", () => {
    // Measured on 476 with authentication DISABLED: `Authorization: Basic` over plain
    // HTTP is answered 401, "Password not allowed for insecure authentication". So
    // typing a password into an http:// connection BREAKS one that would otherwise
    // work, which is the one failure mode a form must not produce silently.
    mockFormOverrides = { type: "trino" };
    const props = createDefaultProps();
    const { queryByText } = render(React.createElement(ConnectionModal, props));

    expect(queryByText(/refuses a password over plain HTTP/)).not.toBeNull();
  });

  test("no other type carries the Trino hints", () => {
    const props = createDefaultProps();
    const { queryByText } = render(React.createElement(ConnectionModal, props));

    expect(queryByText("Catalog Name")).toBeNull();
    expect(queryByText("Schema Name")).toBeNull();
    expect(queryByText(/refuses a password over plain HTTP/)).toBeNull();
  });

  // ── 34b-bis. libSQL asks for a TOKEN, and says where one comes from ───────
  //
  // libSQL's usual credential is a JWT its server minted, so the shared `password`
  // field holds a token here, and a self-hosted server started without authentication
  // takes none at all - both measured on sqld 0.24.33 and on Turso Cloud, 2026-08-27.
  // A server started with SQLD_HTTP_AUTH checks a user and a password instead, which
  // the Username box's declared hint covers; the token box keeps its word.

  test("libSQL type labels the password field Auth Token and says where one comes from", () => {
    mockFormOverrides = { type: "libsql" };
    const props = createDefaultProps();
    const { queryByText } = render(React.createElement(ConnectionModal, props));

    expect(queryByText("Auth Token")).not.toBeNull();
    expect(queryByText("Password")).toBeNull();
    expect(queryByText(/turso db tokens create/)).not.toBeNull();
  });

  test("no other type is asked for an Auth Token", () => {
    const props = createDefaultProps();
    const { queryByText } = render(React.createElement(ConnectionModal, props));

    expect(queryByText("Auth Token")).toBeNull();
    expect(queryByText(/turso db tokens create/)).toBeNull();
  });

  // ── 34b-ter. Prometheus: one password box that also carries a token (#1085 6.1) ──
  //
  // Prometheus declares its password label and hint in its provider package's manifest (#1085 3.3) instead
  // of joining the per-type chain libSQL's Auth Token belongs to. The dialog reads them here from the
  // mock's mirror, `MOCK_FIELD_COPY`; the real entry's values are pinned by the package's manifest test
  // "the password box's label and hint are the legacy declaration's, the dialect names no generator of Studio's table,
  // and the engine states no caution". Together
  // they are the unit half of the registration gate of #1085 section 9, and the browser pass is its other half.

  test("Prometheus labels the password field Password or token and says a lone password is sent as a bearer token", () => {
    mockFormOverrides = { type: "prometheus" };
    const { container, getByTestId, queryByText } = render(React.createElement(ConnectionModal, createDefaultProps()));

    expect(container.querySelector('label[for="password"]')?.textContent).toBe("Password or token");
    expect(getByTestId("password-hint").textContent).toBe("Leave User empty to send this as a bearer token.");
    // The hint names the field "User", so the field is labelled that.
    expect(container.querySelector('label[for="user"]')?.textContent).toBe("User");
    expect(container.querySelector("#password")?.getAttribute("aria-describedby")).toBe("password-hint");
    // No Database box: every read of the HTTP API goes to the one TSDB the server holds (#1085 6.1).
    expect(container.querySelector("#database")).toBeNull();
    // libSQL's token wording stays libSQL's: the declaration replaced a label, not the chain.
    expect(queryByText("Auth Token")).toBeNull();
    // The controls: the engine is still addressed, and takes its user box beside the password box.
    expect(container.querySelector("#host")).not.toBeNull();
    expect(container.querySelector("#user")).not.toBeNull();
  });

  // ── 34b-quater. Kafka: a declared SASL select, the TLS panel, and no SSH tunnel (#1088 6.1) ──
  //
  // The select is drawn from the `kafka` entry's `fieldOptions` declaration, never from an
  // `isKafka` branch, and the SSH panel is withheld through `offersSshTunnel`: a tunnel forwards one
  // address, and a Kafka client reaches every broker at the address the broker advertises. The
  // mock mirrors the declaration in `MOCK_FIELD_COPY`; the real entry is pinned in
  // tests/unit/lib/db-ui-config.test.ts.

  test("Kafka offers a SASL mechanism select with a None choice and the three mechanisms", () => {
    mockFormOverrides = { type: "kafka" };
    const { container, getByTestId } = render(React.createElement(ConnectionModal, createDefaultProps()));

    const select = container.querySelector("#saslMechanism") as HTMLSelectElement | null;
    expect(select?.tagName).toBe("SELECT");
    expect(container.querySelector('label[for="saslMechanism"]')?.textContent).toBe("SASL mechanism");
    const options = [...(select?.options ?? [])].map((option) => ({ value: option.value, label: option.textContent }));
    expect(options).toEqual([
      { value: "", label: "None" },
      { value: "PLAIN", label: "PLAIN" },
      { value: "SCRAM-SHA-256", label: "SCRAM-SHA-256" },
      { value: "SCRAM-SHA-512", label: "SCRAM-SHA-512" },
    ]);
    // The form holds no mechanism, so the select shows None.
    expect(select?.value).toBe("");
    // The declared hint is drawn under it and named by it, before the provider's refusal says so.
    expect(getByTestId("saslMechanism-hint").textContent).toBe("PLAIN and SCRAM require TLS");
    expect(select?.getAttribute("aria-describedby")).toBe("saslMechanism-hint");
  });

  test("choosing a mechanism, and then None, reaches the form state", () => {
    mockFormOverrides = { type: "kafka" };
    const { container } = render(React.createElement(ConnectionModal, createDefaultProps()));
    const select = container.querySelector("#saslMechanism") as HTMLSelectElement;

    fireEvent.change(select, { target: { value: "SCRAM-SHA-512" } });
    expect(mockSetSaslMechanism).toHaveBeenLastCalledWith("SCRAM-SHA-512");
    fireEvent.change(select, { target: { value: "" } });
    expect(mockSetSaslMechanism).toHaveBeenLastCalledWith("");
    expect(mockSetSaslMechanism).toHaveBeenCalledTimes(2);
  });

  test("the select shows the mechanism the form holds", () => {
    mockFormOverrides = { type: "kafka", declaredValues: { saslMechanism: "SCRAM-SHA-256" } };
    const { container } = render(React.createElement(ConnectionModal, createDefaultProps()));

    expect((container.querySelector("#saslMechanism") as HTMLSelectElement).value).toBe("SCRAM-SHA-256");
  });

  test("Kafka renders no Database box, and keeps the host, user and password boxes", () => {
    mockFormOverrides = { type: "kafka" };
    const { container } = render(React.createElement(ConnectionModal, createDefaultProps()));

    // One connection is one cluster (#1088 6.1), so there is no database to name.
    expect(container.querySelector("#database")).toBeNull();
    expect(container.querySelector("#host")).not.toBeNull();
    expect(container.querySelector("#user")).not.toBeNull();
    expect(container.querySelector("#password")).not.toBeNull();
  });

  test("Kafka keeps the SSL/TLS panel and draws no SSH Tunnel toggle, even with a tunnel left on in the form", () => {
    // `sshEnabled` and an open panel are what a tunnel switched on under another type leaves in the
    // dialog's state; the toggle and the panel stay withheld all the same.
    mockFormOverrides = { type: "kafka", sshEnabled: true, showSSH: true };
    const { queryByText } = render(React.createElement(ConnectionModal, createDefaultProps()));

    expect(queryByText("SSL / TLS")).not.toBeNull();
    expect(queryByText("SSH Tunnel")).toBeNull();
    expect(queryByText("Enable SSH Tunnel")).toBeNull();
  });

  test("the control: an engine that offers a tunnel draws the SSH toggle and no SASL select", () => {
    mockFormOverrides = { type: "postgres", sshEnabled: true, showSSH: true };
    const { container, queryByText } = render(React.createElement(ConnectionModal, createDefaultProps()));

    expect(queryByText("SSH Tunnel")).not.toBeNull();
    expect(queryByText("Enable SSH Tunnel")).not.toBeNull();
    expect(container.querySelector("#saslMechanism")).toBeNull();
  });

  // ── 34c. Cassandra asks for the one field its driver cannot start without ──
  //
  // `cassandra-driver` 4.9.0 refuses to connect with no local data centre at all
  // ("'localDataCenter' is not defined in Client options and also was not specified in
  // constructor", measured), and names the data centres it DID find when the value is
  // wrong. No other engine here needs a topology answer from the connection, so the
  // field is rendered in the open rather than behind the Advanced accordion.

  test("Cassandra type labels the database field Keyspace and asks for the data centre", () => {
    mockFormOverrides = { type: "cassandra" };
    const props = createDefaultProps();
    const { queryByText, container } = render(React.createElement(ConnectionModal, props));

    expect(queryByText("Keyspace Name")).not.toBeNull();
    expect(queryByText("Database Name")).toBeNull();
    const keyspaceInput = container.querySelector("#database") as HTMLInputElement | null;
    expect(keyspaceInput!.placeholder).toBe("probe");

    const dataCentre = container.querySelector("#localDataCenter") as HTMLInputElement | null;
    expect(dataCentre).not.toBeNull();
    expect(dataCentre!.placeholder).toBe("datacenter1");
    expect(queryByText(/refuses to connect without/)).not.toBeNull();
  });

  test("editing the data centre reaches the form state", () => {
    mockFormOverrides = { type: "cassandra" };
    const props = createDefaultProps();
    const { container } = render(React.createElement(ConnectionModal, props));

    const dataCentre = container.querySelector("#localDataCenter") as HTMLInputElement;
    fireEvent.change(dataCentre, { target: { value: "eu-west-1" } });

    expect(mockSetLocalDataCenter).toHaveBeenCalledWith("eu-west-1");
  });

  test("no other type carries the Cassandra fields", () => {
    const props = createDefaultProps();
    const { queryByText, container } = render(React.createElement(ConnectionModal, props));

    expect(queryByText("Keyspace Name")).toBeNull();
    expect(container.querySelector("#localDataCenter")).toBeNull();
  });

  // ── 34d. MongoDB asks where the credentials live ───────────────────────────
  //
  // The driver checks a user against whichever database the URI names, so a
  // deployment with its users in `admin` and its data elsewhere - the ordinary one -
  // could not be reached through the discrete fields at all, and said so as a
  // credentials error. The field is in the open, not behind Advanced.

  test("MongoDB offers an authentication database field", () => {
    mockFormOverrides = { type: "mongodb" };
    const props = createDefaultProps();
    const { queryByText, container } = render(React.createElement(ConnectionModal, props));

    const authDb = container.querySelector("#authSource") as HTMLInputElement | null;
    expect(authDb).not.toBeNull();
    expect(authDb!.placeholder).toBe("admin");
    expect(queryByText(/The database the user was created in/)).not.toBeNull();
  });

  test("editing the authentication database reaches the form state", () => {
    mockFormOverrides = { type: "mongodb" };
    const props = createDefaultProps();
    const { container } = render(React.createElement(ConnectionModal, props));

    fireEvent.change(container.querySelector("#authSource") as HTMLInputElement, { target: { value: "admin" } });

    expect(mockSetAuthSource).toHaveBeenCalledWith("admin");
  });

  test("the connection-string mode has no authentication database field", () => {
    // A pasted URI carries `?authSource=` itself and is used verbatim, so a second
    // input would be a value with nowhere to go.
    mockFormOverrides = { type: "mongodb", connectionMode: "connectionString" };
    const props = createDefaultProps();
    const { container } = render(React.createElement(ConnectionModal, props));

    expect(container.querySelector("#authSource")).toBeNull();
  });

  test("no other type carries the MongoDB field", () => {
    const props = createDefaultProps();
    const { container } = render(React.createElement(ConnectionModal, props));

    expect(container.querySelector("#authSource")).toBeNull();
  });

  // ── 34e. Elasticsearch offers the API key pair (#708) ──────────────────────

  test("Elasticsearch offers API key ID and secret fields", () => {
    mockFormOverrides = { type: "elasticsearch" };
    const props = createDefaultProps();
    const { container, queryByText } = render(React.createElement(ConnectionModal, props));

    expect(container.querySelector("#apiKeyId")).not.toBeNull();
    expect(container.querySelector("#apiKeySecret")).not.toBeNull();
    expect(queryByText(/Beats/)).not.toBeNull();
  });

  test("editing the API key pair reaches the form state", () => {
    mockFormOverrides = { type: "elasticsearch" };
    const props = createDefaultProps();
    const { container } = render(React.createElement(ConnectionModal, props));

    fireEvent.change(container.querySelector("#apiKeyId") as HTMLInputElement, { target: { value: "seed-key-id" } });
    fireEvent.change(container.querySelector("#apiKeySecret") as HTMLInputElement, {
      target: { value: "seed-key-secret" },
    });

    expect(mockSetApiKeyId).toHaveBeenCalledWith("seed-key-id");
    expect(mockSetApiKeySecret).toHaveBeenCalledWith("seed-key-secret");
  });

  test("OpenSearch does not offer the API key pair", () => {
    mockFormOverrides = { type: "opensearch" };
    const props = createDefaultProps();
    const { container } = render(React.createElement(ConnectionModal, props));

    expect(container.querySelector("#apiKeyId")).toBeNull();
    expect(container.querySelector("#apiKeySecret")).toBeNull();
  });

  // ── 35. Browser autofill stays out of the credential fields ───────────────
  // These are server credentials, not the user's own login: Chrome's heuristic
  // sees "Username" + type=password and injects saved site passwords. Only
  // autocomplete="new-password" suppresses that ("off" is ignored on password
  // inputs by design), and it must be on the password field for the username
  // fill to drop too.

  test("connection credential inputs opt out of browser autofill", () => {
    const props = createDefaultProps();
    const { container } = render(React.createElement(ConnectionModal, props));

    expect(container.querySelector("#user")?.getAttribute("autocomplete")).toBe("off");
    expect(container.querySelector("#password")?.getAttribute("autocomplete")).toBe("new-password");
    expect(container.querySelector("#host")?.getAttribute("autocomplete")).toBe("off");
    expect(container.querySelector("#port")?.getAttribute("autocomplete")).toBe("off");
  });

  test("SSH password input opts out of browser autofill", () => {
    mockFormOverrides = { showSSH: true, sshEnabled: true, sshAuthMethod: "password" };
    const props = createDefaultProps();
    const { container } = render(React.createElement(ConnectionModal, props));

    const passwordInputs = Array.from(container.querySelectorAll('input[type="password"]'));
    expect(passwordInputs.length).toBe(2);
    for (const input of passwordInputs) {
      expect(input.getAttribute("autocomplete")).toBe("new-password");
    }

    // SSH Username sits next to a password field — same heuristic as the DB pair.
    const sshUsername = container.querySelector('input[placeholder="ubuntu"]');
    expect(sshUsername?.getAttribute("autocomplete")).toBe("off");
    const sshHost = container.querySelector('input[placeholder="bastion.example.com"]');
    expect(sshHost?.getAttribute("autocomplete")).toBe("off");
  });

  test("SSH passphrase input opts out of browser autofill", () => {
    mockFormOverrides = { showSSH: true, sshEnabled: true, sshAuthMethod: "privateKey" };
    const props = createDefaultProps();
    const { container } = render(React.createElement(ConnectionModal, props));

    const passphraseInput = container.querySelector('input[placeholder="Key passphrase (if encrypted)"]');
    expect(passphraseInput?.getAttribute("autocomplete")).toBe("new-password");
  });

  /*
    The copy an engine DECLARES for a connection field (#1085). `DatabaseUIConfig.fieldLabels` and
    `fieldHints` are read before this dialog's own words, and Prometheus and Kafka are the shipped
    entries that declare either. So the census pins every shipped type's field labels and hints:
    those two as `MOCK_FIELD_COPY` mirrors their declarations, and every other type's as they were
    before the declaration existed. The cases after it declare copy for every field and read it back from each
    place a field is drawn; that copy is synthetic and lives in `mockDeclaredCopy`. The real table's
    copy is pinned in tests/unit/lib/db-ui-config.test.ts, which runs the real helpers.
  */
  describe("declared connection-field copy (#1085)", () => {
    /**
     * Every connection field, in the order `DatabaseUIConfig.connectionFields` names them -
     * DERIVED from the real table, which is what this comment claimed while the list was typed by
     * hand.
     *
     * MEASURED, and it is why the derivation exists: the hand-written list held 22 names and the
     * real table declares 30. `hostKeyFingerprint` was one of the eight it did not hold, and the
     * helpers below WALK THIS LIST, so a field missing from it is a field no case ever asks about.
     * NETCONF declared that field, the modal drew it nowhere, and nothing here went red: the
     * provider refused every connection with "this connection needs the device's host key
     * fingerprint" while the box to type it in did not exist.
     *
     * Read from the connection facts of each engine the catalog serves, the catalog the dialog renders in by default
     * (the published one: the bundled engines and every listed package's), rather than from `@/lib/db-ui-config`,
     * because this file MOCKS that module: importing it here would return the mock, and the mock is a second
     * hand-written list with the same failure mode. The catalog is composed from each engine's committed declaration
     * or manifest, which the first case below reads independently, and the derivation is held to names it must contain.
     * The legacy table alone (`CONNECTION_FIELDS`) holds no networked field since PostgreSQL's move into its provider
     * package, so it is no longer the list a render may draw.
     */
    type FieldTable = Readonly<Record<string, readonly string[]>>;
    type DeclaredTable = Readonly<Record<string, readonly { readonly name: string }[]>>;
    /** Every field of a connection field table, an engine's own declared fields among them. */
    const engineFieldsOf = (table: FieldTable): readonly string[] => [...new Set(Object.values(table).flat())];
    /** Each engine's fields of a table but the ones it declares for itself, which its declared descriptor draws. */
    const undeclaredFieldsOf = (table: FieldTable, declaredTable: DeclaredTable): readonly string[] => [
      ...new Set(
        Object.entries(table).flatMap(([id, fields]) => {
          const declared = new Set((declaredTable[id] ?? []).map(({ name }) => name));
          return fields.filter((field) => !declared.has(field));
        }),
      ),
    ];
    const SERVED = defaultClientCatalog().engines;
    /** Each served engine's connection fields, by engine. */
    const SERVED_FIELDS: FieldTable = Object.fromEntries(
      SERVED.map(({ id, client }) => [id, client.connection.fields]),
    );
    /** Each served engine's fields declared for itself, by engine. */
    const SERVED_DECLARED: DeclaredTable = Object.fromEntries(
      SERVED.map(({ id, client }) => [id, client.connection.declaredFields]),
    );
    /** Every field a served engine takes, an engine's own declared fields among them, each a box a render may draw. */
    const EVERY_ENGINE_FIELD: readonly string[] = engineFieldsOf(SERVED_FIELDS);
    // Each engine's fields but the ones it declares for itself, which its declared descriptor draws (held by the
    // golden forms and tests/components/ConnectionModal-declared-fields.test.tsx).
    const EVERY_FIELD: readonly string[] = undeclaredFieldsOf(SERVED_FIELDS, SERVED_DECLARED);

    test("the derivation found the real table, so every case below walks a full list", () => {
      // If the table the list is read from went short or empty, every case that walks it would certify nothing. So the
      // derivation is held to the committed declarations and manifests of the engines the catalog serves, read
      // independently, to two names it must contain, and to the fields it exists for, the ones an engine declares for
      // itself, so its declared descriptor draws them, held on a planted row as a declaration states one.
      const shipped = shippedEngines()
        .filter(({ id }) => Object.hasOwn(SERVED_FIELDS, id))
        .map(({ id, declaration }) => ({ id, connection: declaration.connection }));
      expect(shipped.map(({ id }) => id).sort()).toEqual(Object.keys(SERVED_FIELDS).sort());
      expect([...EVERY_ENGINE_FIELD].sort()).toEqual(
        [...new Set(shipped.flatMap(({ connection }) => connection.fields))].sort(),
      );
      expect([...EVERY_FIELD].sort()).toEqual(
        [
          ...new Set(
            shipped.flatMap(({ connection }) => {
              const declared = new Set(composeConnection(connection).declaredFields.map(({ name }) => name));
              return connection.fields.filter((field) => !declared.has(field));
            }),
          ),
        ].sort(),
      );
      expect(EVERY_FIELD).toContain("host");
      expect(EVERY_FIELD).toContain("connectionString");
      const planted = "plantedRegion";
      const plantedTable: FieldTable = {
        ...SERVED_FIELDS,
        libredb: [...SERVED_FIELDS.libredb, planted],
      };
      const plantedDeclared: DeclaredTable = { ...SERVED_DECLARED, libredb: [{ name: planted }] };
      expect(undeclaredFieldsOf(plantedTable, plantedDeclared)).not.toContain(planted);
      expect(engineFieldsOf(plantedTable)).toContain(planted);
      expect(undeclaredFieldsOf(plantedTable, SERVED_DECLARED)).toContain(planted);
      expect(new Set(EVERY_FIELD).size).toBe(EVERY_FIELD.length);
    });

    test("every field the real table declares is a field the modal can draw", () => {
      /*
       * THE GUARD THAT WAS MISSING, and the one defect it names. `use-connection-form.ts` is held
       * by the compiler - "a field added to connectionFields without a setter here fails the
       * typecheck" - so the STATE side cannot drift. The DRAWING side had no such hold: a field
       * could be declared, carry state, be saved by `buildConnection`, and never appear on screen.
       * NETCONF's `hostKeyFingerprint` was exactly that, and the provider refuses every connection
       * without it, so the engine could not be reached from the dialog at all.
       *
       * Read from the descriptor registry and the component's source rather than from a render, because a render
       * answers for ONE type with the mocked field list, and the claim here is about every declared field. A field the
       * dialog's one renderer draws is drawn by its descriptor (src/lib/db/connection-fields.ts, a module this file
       * does not mock), so the census asks the registry; a field the dialog lays out itself (the address, the
       * connection string, the cleartext consent) is held to its box's id in the source.
       */
      const modal = readFileSync(join(import.meta.dir, "../../src/components/ConnectionModal.tsx"), "utf8");
      const drawn = (field: string): boolean => {
        const descriptor = (CONNECTION_FIELD_DESCRIPTORS as Record<string, { readonly slot: string } | undefined>)[
          field
        ];
        if (descriptor === undefined) return false;
        return descriptor.slot === "body" || modal.includes(`id="${field}"`);
      };
      expect(EVERY_FIELD.filter((field) => !drawn(field))).toEqual([]);
    });

    /** Each connection-field label a render draws, keyed by the input it names (`htmlFor`). */
    const fieldLabelsOf = (container: HTMLElement): Record<string, string> => {
      const labels: Record<string, string> = {};
      for (const field of EVERY_ENGINE_FIELD) {
        const label = container.querySelector(`label[for="${field}"]`);
        if (label !== null) labels[field] = label.textContent ?? "";
      }
      return labels;
    };

    /** Each declared field hint a render draws, keyed by its field. */
    const fieldHintsOf = (container: HTMLElement): Record<string, string> => {
      const hints: Record<string, string> = {};
      for (const field of EVERY_ENGINE_FIELD) {
        const hint = container.querySelector(`[data-testid="${field}-hint"]`);
        if (hint !== null) hints[field] = hint.textContent ?? "";
      }
      return hints;
    };

    const NETWORKED = { host: "Host & Instance", user: "Username", password: "Password", database: "Database Name" };
    const CREDENTIALS_ONLY = { host: "Host & Instance", user: "Username", password: "Password" };
    const FILE_PATH = { database: "Database File Path" };

    /**
     * [case, type, form state, labels drawn, declared hints drawn] for every shipped type, read off
     * the dialog's code under the field lists and the field copy this file mirrors. Every row but
     * Prometheus's and Kafka's is what the dialog drew before the declaration existed.
     */
    const SHIPPED: readonly (readonly [
      string,
      string,
      Record<string, unknown>,
      Record<string, string>,
      Record<string, string>,
    ])[] = [
      ["postgres", "postgres", {}, NETWORKED, {}],
      ["mysql", "mysql", {}, NETWORKED, {}],
      ["redis", "redis", {}, NETWORKED, {}],
      ["oracle", "oracle", {}, NETWORKED, {}],
      // No password hint (#1303). The one declared hint is the consent box's, drawn while SSL Mode is disable.
      ["db2", "db2", {}, NETWORKED, MOCK_FIELD_COPY.db2.fieldHints ?? {}],
      ["mssql", "mssql", {}, NETWORKED, {}],
      ["clickhouse", "clickhouse", {}, NETWORKED, {}],
      ["couchbase", "couchbase", {}, { ...NETWORKED, database: "Bucket Name" }, {}],
      [
        "trino",
        "trino",
        {},
        { ...NETWORKED, database: "Catalog Name", schema: "Schema Name" },
        MOCK_FIELD_COPY.trino.fieldHints ?? {},
      ],
      [
        "libsql",
        "libsql",
        {},
        { host: "Host & Instance", user: "Username", password: "Auth Token" },
        MOCK_FIELD_COPY.libsql.fieldHints ?? {},
      ],
      ["druid", "druid", {}, CREDENTIALS_ONLY, {}],
      [
        "prometheus",
        "prometheus",
        {},
        { ...CREDENTIALS_ONLY, user: "User", password: "Password or token" },
        { password: "Leave User empty to send this as a bearer token." },
      ],
      ["etcd", "etcd", {}, CREDENTIALS_ONLY, MOCK_FIELD_COPY.etcd.fieldHints ?? {}],
      [
        "milvus",
        "milvus",
        {},
        { ...NETWORKED, password: "Password or token" },
        MOCK_FIELD_COPY.milvus.fieldHints ?? {},
      ],
      // No User box and no Database box: Qdrant has neither (vector-family spec 6.2).
      [
        "qdrant",
        "qdrant",
        {},
        { host: "Host & Instance", password: "API key or JWT" },
        MOCK_FIELD_COPY.qdrant.fieldHints ?? {},
      ],
      // The Warehouse box under its declared label, and every declared hint of a field the walk asks for (Databend design
      // 6.1).
      ["databend", "databend", {}, { ...NETWORKED, warehouse: "Warehouse" }, MOCK_FIELD_COPY.databend.fieldHints ?? {}],
      // No User box: every request uses one fixed Spark Connect user id. Host, Port, Token, Catalog and Namespace under
      // their declared labels, with every declared hint.
      [
        "spark",
        "spark",
        {},
        { host: "Host", port: "Port", password: "Token", database: "Catalog", schema: "Namespace" },
        MOCK_FIELD_COPY.spark.fieldHints ?? {},
      ],
      ["sqlite", "sqlite", {}, FILE_PATH, {}],
      ["libredb", "libredb", {}, FILE_PATH, {}],
    ];

    test.each(SHIPPED)("%s draws exactly these field labels and declared hints", (_case, type, form, labels, hints) => {
      mockFormOverrides = { type, ...form };
      const { container } = render(React.createElement(ConnectionModal, createDefaultProps()));

      expect(fieldLabelsOf(container)).toEqual(labels);
      expect(fieldHintsOf(container)).toEqual(hints);
    });

    const declaredLabel = (field: string): string => `Declared label for ${field}`;
    const declaredHint = (field: string): string => `Declared hint for ${field}.`;
    const labelsFor = (...fields: string[]): Record<string, string> =>
      Object.fromEntries(fields.map((field) => [field, declaredLabel(field)]));
    const EVERY_FIELD_COPY: MockFieldCopy = {
      fieldLabels: Object.fromEntries(EVERY_FIELD.map((field) => [field, declaredLabel(field)])),
      fieldHints: Object.fromEntries(EVERY_FIELD.map((field) => [field, declaredHint(field)])),
    };

    /** [case, type, form state, labels drawn, fields whose declared hint is drawn], every field's copy declared. */
    const DECLARED: readonly (readonly [
      string,
      string,
      Record<string, unknown>,
      Record<string, string>,
      readonly string[],
    ])[] = [
      [
        "postgres",
        "postgres",
        {},
        labelsFor("host", "port", "user", "password", "database"),
        ["host", "port", "user", "password", "database"],
      ],
      [
        "trino",
        "trino",
        {},
        labelsFor("host", "port", "user", "password", "database", "schema"),
        ["host", "port", "user", "password", "database", "schema"],
      ],
      ["libsql", "libsql", {}, labelsFor("host", "port", "user", "password"), ["host", "port", "user", "password"]],
      ["etcd", "etcd", {}, labelsFor("host", "port", "user", "password"), ["host", "port", "user", "password"]],
      ["sqlite", "sqlite", {}, labelsFor("database"), ["database"]],
    ];

    test.each(DECLARED)(
      "%s draws the declared label and hint of every field it draws",
      (_case, type, form, labels, hinted) => {
        mockFormOverrides = { type, ...form };
        mockDeclaredCopy = EVERY_FIELD_COPY;
        const { container } = render(React.createElement(ConnectionModal, createDefaultProps()));

        // The declaration wins over the per-type chains too: libSQL's "Auth Token" is replaced like every other word.
        expect(fieldLabelsOf(container)).toEqual(labels);
        expect(fieldHintsOf(container)).toEqual(
          Object.fromEntries(hinted.map((field) => [field, declaredHint(field)])),
        );
        for (const field of hinted) {
          expect(container.querySelector(`#${field}`)?.getAttribute("aria-describedby"), field).toBe(`${field}-hint`);
        }
      },
    );

    // An Advanced field's declared label and hint: a field behind Advanced is one its engine declares there for itself
    // (#3309), drawn with its declared label in "the form draws a package engine's declared fields, labels, hints,
    // placeholders and choices" (tests/components/ConnectionModal-package-form.test.tsx).

    test("the control: with no hint declared, an Advanced field keeps its declared label and points at no hint", () => {
      mockFormOverrides = { type: "oracle", showAdvanced: true };
      // Oracle's entry declares a service-name hint, so the control declares none in its place.
      mockDeclaredCopy = { fieldHints: {} };
      const { container, queryByText, queryByTestId } = render(
        React.createElement(ConnectionModal, createDefaultProps()),
      );

      expect(queryByText("Service Name")).not.toBeNull();
      expect(queryByTestId("serviceName-hint")).toBeNull();
      expect(container.querySelector('input[placeholder="ORCL or XEPDB1"]')?.hasAttribute("aria-describedby")).toBe(
        false,
      );
    });

    test("libSQL's token sentence is its declared password hint, so a declaration in its place replaces it", () => {
      // The dialog drew this sentence by type id until the entry declared it (engine contract, row 8), so it is
      // drawn by the one hint paragraph a field has, and a label left undeclared keeps the entry's word.
      mockFormOverrides = { type: "libsql" };
      mockDeclaredCopy = { fieldHints: { password: "Declared hint for password." } };
      const { getByTestId, queryByText } = render(React.createElement(ConnectionModal, createDefaultProps()));

      expect(getByTestId("password-hint").textContent).toBe("Declared hint for password.");
      expect(queryByText(/turso db tokens create/)).toBeNull();
      expect(queryByText("Auth Token")).not.toBeNull();
    });

    test("draws the Warehouse box for databend and the planted sign-in engine, from its field list, labelled and hinted from its declaration", () => {
      mockFormOverrides = { type: "databend", warehouse: "small-xy2t" };
      const { container, rerender } = render(React.createElement(ConnectionModal, createDefaultProps()));
      const box = container.querySelector("#warehouse") as HTMLInputElement;
      expect(box.value).toBe("small-xy2t");
      expect(box.getAttribute("autocomplete")).toBe("off");
      expect(box.getAttribute("spellcheck")).toBe("false");
      expect(box.getAttribute("aria-describedby")).toBe("warehouse-hint");
      expect(container.querySelector('label[for="warehouse"]')?.textContent).toBe("Warehouse");
      expect(container.querySelector('[data-testid="warehouse-hint"]')?.textContent).toBe(
        MOCK_FIELD_COPY.databend.fieldHints?.warehouse,
      );
      fireEvent.change(box, { target: { value: "large-ab12" } });
      expect(mockSetWarehouse).toHaveBeenCalledWith("large-ab12");

      // With no declared label the dialog's own word labels it.
      mockDeclaredCopy = { fieldLabels: {}, fieldHints: {} };
      rerender(React.createElement(ConnectionModal, createDefaultProps()));
      expect(container.querySelector('label[for="warehouse"]')?.textContent).toBe("Warehouse");
      expect(container.querySelector("#warehouse")?.getAttribute("aria-describedby")).toBeNull();

      // The planted sign-in engine draws it too, under its own hint: optional there, the user's default warehouse when empty.
      mockDeclaredCopy = {};
      mockFormOverrides = { type: "acmesignin", warehouse: "STUDIO_WH" };
      rerender(React.createElement(ConnectionModal, createDefaultProps()));
      expect((container.querySelector("#warehouse") as HTMLInputElement).value).toBe("STUDIO_WH");
      expect(container.querySelector('label[for="warehouse"]')?.textContent).toBe("Warehouse");
      expect(container.querySelector('[data-testid="warehouse-hint"]')?.textContent).toBe(
        "Leave empty to use the user's default warehouse. Queries need one; browsing does not.",
      );

      // Every other engine draws no such box.
      for (const type of Object.keys(MOCK_CONNECTION_FIELDS)
        .filter((t) => t !== "databend" && t !== "acmesignin")
        .concat("postgres")) {
        mockFormOverrides = { type };
        rerender(React.createElement(ConnectionModal, createDefaultProps()));
        expect(container.querySelector("#warehouse")).toBeNull();
      }
    });

    test("draws the Region box only for an engine whose field list takes it, labelled, hinted and with its placeholder from its declaration", () => {
      mockFormOverrides = { type: "acmeformregion", declaredValues: { region: "eu-central-1" } };
      // A declared label and placeholder that differ from the dialog's own, so the second half proves the fallback.
      mockDeclaredCopy = {
        fieldLabels: { ...MOCK_FIELD_COPY.acmeformregion.fieldLabels, region: "Signing region" },
        fieldPlaceholders: { ...MOCK_FIELD_COPY.acmeformregion.fieldPlaceholders, region: "eu-west-3" },
      };
      const { container, rerender } = render(React.createElement(ConnectionModal, createDefaultProps()));
      const box = container.querySelector("#region") as HTMLInputElement;
      expect(box.value).toBe("eu-central-1");
      expect(box.placeholder).toBe("eu-west-3");
      expect(box.getAttribute("autocomplete")).toBe("off");
      expect(box.getAttribute("spellcheck")).toBe("false");
      expect(box.getAttribute("aria-describedby")).toBe("region-hint");
      expect(container.querySelector('label[for="region"]')?.textContent).toBe("Signing region");
      expect(container.querySelector('[data-testid="region-hint"]')?.textContent).toBe(
        MOCK_FIELD_COPY.acmeformregion.fieldHints?.region,
      );
      // The Database box shows what an empty one means.
      expect((container.querySelector("#database") as HTMLInputElement).placeholder).toBe("every database");
      fireEvent.change(box, { target: { value: "local" } });
      expect(mockSetRegion).toHaveBeenCalledWith("local");

      // With no declared label, hint or placeholder the dialog's own word and example apply.
      mockDeclaredCopy = { fieldLabels: {}, fieldHints: {}, fieldPlaceholders: {} };
      rerender(React.createElement(ConnectionModal, createDefaultProps()));
      expect(container.querySelector('label[for="region"]')?.textContent).toBe("Region");
      expect((container.querySelector("#region") as HTMLInputElement).placeholder).toBe("us-east-1");
      expect(container.querySelector("#region")?.getAttribute("aria-describedby")).toBeNull();

      // Every other engine, Databend with its warehouse included, draws no such box.
      mockDeclaredCopy = {};
      for (const type of Object.keys(MOCK_CONNECTION_FIELDS)
        .filter((t) => t !== "acmeformregion")
        .concat("postgres")) {
        mockFormOverrides = { type };
        rerender(React.createElement(ConnectionModal, createDefaultProps()));
        expect(container.querySelector("#region")).toBeNull();
      }
    });
  });
});

describe("ConnectionModal: an engine's API path", () => {
  afterEach(() => {
    cleanup();
    mockFormOverrides = {};
  });

  test.each([["apiPath", "API path", "/prefix/c-1", "/prefix/c-2", mockSetApiPath]] as const)(
    "draws the %s box only for an engine whose field list takes it, labelled and hinted from its declaration",
    (field, label, value, typed, setter) => {
      mockFormOverrides = { type: "acmeformcluster", [field]: value };
      const { container, rerender } = render(React.createElement(ConnectionModal, createDefaultProps()));
      const box = container.querySelector(`#${field}`) as HTMLInputElement;
      expect(box.value).toBe(value);
      expect(box.getAttribute("autocomplete")).toBe("off");
      expect(box.getAttribute("spellcheck")).toBe("false");
      expect(box.getAttribute("aria-describedby")).toBe(`${field}-hint`);
      expect(container.querySelector(`label[for="${field}"]`)?.textContent).toBe(label);
      expect(container.querySelector(`[data-testid="${field}-hint"]`)?.textContent).toBe(
        MOCK_FIELD_COPY.acmeformcluster.fieldHints?.[field],
      );
      fireEvent.change(box, { target: { value: typed } });
      expect(setter).toHaveBeenCalledWith(typed);

      for (const type of Object.keys(MOCK_CONNECTION_FIELDS)
        .filter((t) => !MOCK_CONNECTION_FIELDS[t].includes(field))
        .concat("postgres")) {
        mockFormOverrides = { type };
        rerender(React.createElement(ConnectionModal, createDefaultProps()));
        expect(container.querySelector(`#${field}`)).toBeNull();
      }
    },
  );
});

describe("ConnectionModal: RabbitMQ's AMQP port and Path prefix", () => {
  afterEach(() => {
    cleanup();
    mockFormOverrides = {};
  });

  test("draws the AMQP port box for rabbitmq only: labelled, hinted, numeric, with the browse-only placeholder", () => {
    mockFormOverrides = { type: "rabbitmq", declaredValues: { amqpPort: "5672" } };
    const { container, rerender } = render(React.createElement(ConnectionModal, createDefaultProps()));
    const box = container.querySelector("#amqpPort") as HTMLInputElement;
    expect(box.value).toBe("5672");
    expect(box.placeholder).toBe("Empty: browse only");
    expect(box.getAttribute("inputmode")).toBe("numeric");
    expect(box.getAttribute("autocomplete")).toBe("off");
    expect(box.getAttribute("aria-describedby")).toBe("amqpPort-hint");
    expect(container.querySelector('label[for="amqpPort"]')?.textContent).toBe("AMQP port");
    expect(container.querySelector('[data-testid="amqpPort-hint"]')?.textContent).toBe(
      MOCK_FIELD_COPY.rabbitmq.fieldHints?.amqpPort,
    );
    fireEvent.change(box, { target: { value: "" } });
    expect(mockSetAmqpPort).toHaveBeenCalledWith("");

    for (const type of Object.keys(MOCK_CONNECTION_FIELDS)
      .filter((t) => t !== "rabbitmq")
      .concat("postgres")) {
      mockFormOverrides = { type };
      rerender(React.createElement(ConnectionModal, createDefaultProps()));
      expect(container.querySelector("#amqpPort")).toBeNull();
    }
  });

  test("names the Host row's two boxes Host and Management port, the words the provider's sentences use", () => {
    mockFormOverrides = { type: "rabbitmq" };
    const { container, rerender } = render(React.createElement(ConnectionModal, createDefaultProps()));
    expect(container.querySelector('label[for="host"]')?.textContent).toBe("Host");
    expect(container.querySelector('label[for="port"]')?.textContent).toBe("Management port");

    // A port label is drawn only where one is declared, and the mirrored entries declare it for RabbitMQ and Apache
    // Spark alone; the census above pins Spark's Port.
    const declaresPortLabel = new Set(["rabbitmq", "spark"]);
    for (const type of Object.keys(MOCK_CONNECTION_FIELDS)
      .filter((t) => !declaresPortLabel.has(t))
      .concat("postgres")) {
      mockFormOverrides = { type };
      rerender(React.createElement(ConnectionModal, createDefaultProps()));
      expect(container.querySelector('label[for="port"]')).toBeNull();
    }
  });

  test("labels the shared API path box Path prefix, with RabbitMQ's hint, and draws no SSH tunnel panel", () => {
    mockFormOverrides = { type: "rabbitmq", apiPath: "/rabbitmq" };
    const { container, queryByText } = render(React.createElement(ConnectionModal, createDefaultProps()));
    expect(container.querySelector('label[for="apiPath"]')?.textContent).toBe("Path prefix");
    expect(container.querySelector('[data-testid="apiPath-hint"]')?.textContent).toBe(
      MOCK_FIELD_COPY.rabbitmq.fieldHints?.apiPath,
    );
    expect((container.querySelector("#apiPath") as HTMLInputElement).value).toBe("/rabbitmq");
    expect(queryByText("SSH Tunnel")).toBeNull();
  });
});

describe("ConnectionModal: the Host box address and the credential warning", () => {
  afterEach(() => {
    cleanup();
  });

  beforeEach(() => {
    mockFormOverrides = {};
    mockDeclaredCopy = {};
    mockDeclaredFields = {};
    mockSetHost.mockClear();
    mockSettleHost.mockClear();
    mockTakeHostAddress.mockReset();
    mockTakeHostAddress.mockImplementation(() => false);
  });

  test("settles the Host box when the user leaves it, so a typed address is split before Test and Save", () => {
    const { container } = render(React.createElement(ConnectionModal, createDefaultProps()));
    const host = container.querySelector("#host") as HTMLInputElement;
    fireEvent.input(host, { target: { value: "https://localhost" }, inputType: "insertText" });
    expect(mockSettleHost).not.toHaveBeenCalled();
    fireEvent.blur(host);
    expect(mockSettleHost).toHaveBeenCalledTimes(1);
  });

  test("hands the Host box's text to the form with the input kind that delivered it", () => {
    const { container } = render(React.createElement(ConnectionModal, createDefaultProps()));
    const host = container.querySelector("#host") as HTMLInputElement;
    fireEvent.input(host, { target: { value: "http://localhost:6333" }, inputType: "insertFromPaste" });
    expect(mockSetHost).toHaveBeenLastCalledWith("http://localhost:6333", "insertFromPaste");
  });

  test("offers a pasted address to the form as the paste's own text, and cancels the box's insertion when taken", () => {
    mockTakeHostAddress.mockImplementation(() => true);
    const { container } = render(React.createElement(ConnectionModal, createDefaultProps()));
    const host = container.querySelector("#host") as HTMLInputElement;
    const proceeded = fireEvent.paste(host, {
      clipboardData: { getData: (format: string) => (format === "text/plain" ? "https://cluster.example.test" : "") },
    });
    expect(mockTakeHostAddress).toHaveBeenCalledWith("https://cluster.example.test");
    expect(proceeded).toBe(false);
  });

  test("lets the box insert a paste the form does not take", () => {
    const { container } = render(React.createElement(ConnectionModal, createDefaultProps()));
    const host = container.querySelector("#host") as HTMLInputElement;
    const proceeded = fireEvent.paste(host, { clipboardData: { getData: () => "cluster.example.test" } });
    expect(mockTakeHostAddress).toHaveBeenCalledWith("cluster.example.test");
    expect(proceeded).toBe(true);
  });

  test("offers a dropped address to the form as the drop's own text", () => {
    mockTakeHostAddress.mockImplementation(() => true);
    const { container } = render(React.createElement(ConnectionModal, createDefaultProps()));
    const host = container.querySelector("#host") as HTMLInputElement;
    const proceeded = fireEvent.drop(host, {
      dataTransfer: { getData: (format: string) => (format === "text/plain" ? "http://h.example.test:6333" : "") },
    });
    expect(mockTakeHostAddress).toHaveBeenCalledWith("http://h.example.test:6333");
    expect(proceeded).toBe(false);
  });

  test("draws the Host box's refusal right under the box, tied to it as its description", () => {
    mockFormOverrides = { hostError: "Host takes no user name or password inside the address." };
    const { container, getByTestId } = render(React.createElement(ConnectionModal, createDefaultProps()));
    const host = container.querySelector("#host") as HTMLInputElement;
    const error = getByTestId("host-error");
    expect(error.textContent).toBe("Host takes no user name or password inside the address.");
    expect(error.getAttribute("role")).toBe("alert");
    expect(host.getAttribute("aria-describedby")?.split(" ")).toContain(error.id);
    expect(host.getAttribute("aria-invalid")).toBe("true");
    // Under the Host and Port row, in the Host field's own block, not in the result banner far below.
    expect(error.parentElement).toBe(host.parentElement?.parentElement ?? null);
  });

  test("keeps the declared host hint in the box's description beside the refusal", () => {
    mockFormOverrides = { hostError: "Refused." };
    mockDeclaredCopy = { fieldHints: { host: "Declared hint for host." } };
    const { container } = render(React.createElement(ConnectionModal, createDefaultProps()));
    const host = container.querySelector("#host") as HTMLInputElement;
    expect(host.getAttribute("aria-describedby")).toBe("host-hint host-error");
  });

  test("draws no Host refusal and marks the box valid when the form has none", () => {
    const { container, queryByTestId } = render(React.createElement(ConnectionModal, createDefaultProps()));
    const host = container.querySelector("#host") as HTMLInputElement;
    expect(queryByTestId("host-error")).toBeNull();
    expect(host.hasAttribute("aria-invalid")).toBe(false);
    expect(host.hasAttribute("aria-describedby")).toBe(false);
  });

  test("draws the form's credential warning beside the password, apart from the test result", () => {
    mockFormOverrides = { credentialWarning: "Credential warning: synthetic sentence." };
    const { container, getByTestId, queryByTestId } = render(
      React.createElement(ConnectionModal, createDefaultProps()),
    );
    const warning = getByTestId("credential-warning");
    expect(warning.textContent).toBe("Credential warning: synthetic sentence.");
    // An `output` element: its implicit role is status, a polite live region, with no role attribute written.
    expect(warning.tagName).toBe("OUTPUT");
    expect(warning.parentElement).toBe((container.querySelector("#password") as HTMLElement).parentElement);
    expect(queryByTestId("connection-test-result")).toBeNull();
  });

  test("draws no credential warning when the form has none", () => {
    const { queryByTestId } = render(React.createElement(ConnectionModal, createDefaultProps()));
    expect(queryByTestId("credential-warning")).toBeNull();
  });
});

describe("ConnectionModal: a sign-in select's fields, the account-only host row and the fix statement", () => {
  afterEach(() => {
    cleanup();
  });

  beforeEach(() => {
    mockFormOverrides = {};
    mockDeclaredCopy = {};
    mockDeclaredFields = {};
    mockSetAuthMethod.mockClear();
    mockSetPrivateKey.mockClear();
    mockSetPrivateKeyPassphrase.mockClear();
    mockSetRole.mockClear();
  });

  const SIGNIN_IDS = [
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
  ];
  /** The planted sign-in engine's fields' labels in the order the dialog draws them. */
  const drawnLabels = (container: HTMLElement): string[] =>
    Array.from(container.querySelectorAll("label[for]"))
      .filter((label) => SIGNIN_IDS.includes(label.getAttribute("for") ?? ""))
      .map((label) => label.textContent ?? "");

  test("draws the fields in order, the key and passphrase for a key pair and the token for an access token", () => {
    mockFormOverrides = { type: "acmesignin", declaredValues: { authMethod: "keypair" } };
    const { container, rerender } = render(React.createElement(ConnectionModal, createDefaultProps()));
    expect(drawnLabels(container)).toEqual([
      "Account",
      "User",
      "Sign-in",
      "Private key",
      "Passphrase",
      "Warehouse",
      "Database",
      "Schema",
      "Role",
    ]);
    expect(container.querySelector("#password")).toBeNull();
    for (const field of ["user", "privateKey", "privateKeyPassphrase", "warehouse", "database", "schema", "role"]) {
      expect(container.querySelector(`[data-testid="${field}-hint"]`)?.textContent).toBe(
        MOCK_SIGNIN_COPY.fieldHints?.[field],
      );
    }

    mockFormOverrides = { type: "acmesignin", declaredValues: { authMethod: "pat" } };
    rerender(React.createElement(ConnectionModal, createDefaultProps()));
    expect(drawnLabels(container)).toEqual([
      "Account",
      "User",
      "Sign-in",
      "Access token",
      "Warehouse",
      "Database",
      "Schema",
      "Role",
    ]);
    expect(container.querySelector("#privateKey")).toBeNull();
    expect(container.querySelector("#privateKeyPassphrase")).toBeNull();
    expect(container.querySelector('[data-testid="password-hint"]')?.textContent).toBe(
      "A programmatic access token for this user.",
    );
    expect((container.querySelector("#password") as HTMLInputElement).type).toBe("password");
  });

  test("offers the two sign-in methods and no None, and hands a choice to the form", () => {
    mockFormOverrides = { type: "acmesignin", declaredValues: { authMethod: "keypair" } };
    const { container } = render(React.createElement(ConnectionModal, createDefaultProps()));
    const select = container.querySelector("#authMethod") as HTMLSelectElement;
    expect(select.value).toBe("keypair");
    expect(Array.from(select.options).map((option) => [option.value, option.textContent])).toEqual([
      ["keypair", "Key pair"],
      ["pat", "Programmatic access token"],
    ]);
    fireEvent.change(select, { target: { value: "pat" } });
    expect(mockSetAuthMethod).toHaveBeenCalledWith("pat");
  });

  test("takes the key in a textarea with spell check, autocorrect and autocapitalise off, and hands it on unchanged", () => {
    mockFormOverrides = { type: "acmesignin", declaredValues: { authMethod: "keypair" }, privateKey: "stored" };
    const { container } = render(React.createElement(ConnectionModal, createDefaultProps()));
    // A key the form holds is not drawn until Show key (SF-014).
    expect(container.querySelector("#privateKey")).toBeNull();
    const show = Array.from(container.querySelectorAll("button")).find((b) => b.textContent === "Show key");
    fireEvent.click(show as HTMLButtonElement);
    const key = container.querySelector("#privateKey") as HTMLTextAreaElement;
    expect(key.tagName).toBe("TEXTAREA");
    expect(key.value).toBe("stored");
    expect(key.getAttribute("autocomplete")).toBe("off");
    expect(key.getAttribute("spellcheck")).toBe("false");
    expect(key.getAttribute("autocorrect")).toBe("off");
    expect(key.getAttribute("autocapitalize")).toBe("off");
    expect(key.placeholder).toBe(pemArmour("BEGIN"));
    expect(key.getAttribute("aria-describedby")).toBe("privateKey-hint");
    const pem = `${pemArmour("BEGIN")}\r\nAAAA\r\n${pemArmour("END")}\n`;
    fireEvent.change(key, { target: { value: pem } });
    expect(mockSetPrivateKey).toHaveBeenCalledWith(pem);

    const passphrase = container.querySelector("#privateKeyPassphrase") as HTMLInputElement;
    expect(passphrase.type).toBe("password");
    fireEvent.change(passphrase, { target: { value: "pass" } });
    expect(mockSetPrivateKeyPassphrase).toHaveBeenCalledWith("pass");

    const role = container.querySelector("#role") as HTMLInputElement;
    fireEvent.change(role, { target: { value: "STUDIO_RO" } });
    expect(mockSetRole).toHaveBeenCalledWith("STUDIO_RO");
  });

  test("draws no Port box and lets the Account span the row", () => {
    mockFormOverrides = { type: "acmesignin", host: "myorg-myacct" };
    const { container } = render(React.createElement(ConnectionModal, createDefaultProps()));
    const account = container.querySelector("#host") as HTMLInputElement;
    expect(container.querySelector("#port")).toBeNull();
    expect(account.className).toContain("md:col-span-4");
    expect(account.placeholder).toBe("an account name or its URL");
    // The engine declares no Host hint, so none is drawn and the box names none.
    expect(container.querySelector('[data-testid="host-hint"]')).toBeNull();
    expect(account.getAttribute("aria-describedby")).toBeNull();
  });

  test("the host a Host box's reading reads is drawn as its hint, which the box names", () => {
    mockFormOverrides = {
      type: "acmesignin",
      host: "myorg-myacct",
      hostHint: "Studio connects to myorg-myacct.acme-cloud.example.",
    };
    const { container } = render(React.createElement(ConnectionModal, createDefaultProps()));
    const account = container.querySelector("#host") as HTMLInputElement;
    expect(container.querySelector('[data-testid="host-hint"]')?.textContent).toBe(
      "Studio connects to myorg-myacct.acme-cloud.example.",
    );
    expect(account.getAttribute("aria-describedby")).toBe("host-hint");
  });

  test("an engine with a port keeps host and port side by side, the localhost example and the static hint", () => {
    mockFormOverrides = { type: "postgres" };
    const { container, rerender } = render(React.createElement(ConnectionModal, createDefaultProps()));
    const host = container.querySelector("#host") as HTMLInputElement;
    expect(host.className).toContain("md:col-span-3");
    expect(host.placeholder).toBe("localhost");
    expect(container.querySelector("#port")).not.toBeNull();
    expect(host.parentElement).toBe(container.querySelector("#port")?.parentElement ?? null);

    // A declared static host hint is drawn under the Host box.
    mockFormOverrides = { type: "databend" };
    rerender(React.createElement(ConnectionModal, createDefaultProps()));
    expect(container.querySelector('[data-testid="host-hint"]')?.textContent).toBe(
      MOCK_FIELD_COPY.databend.fieldHints?.host,
    );
    expect(container.querySelector("#port")).not.toBeNull();
  });

  test("draws the Password box only where the engine takes the field, with its declared placeholder", () => {
    mockFormOverrides = { type: "postgres" };
    mockDeclaredFields = { postgres: ["host", "port", "user", "database"] };
    const { container, rerender } = render(React.createElement(ConnectionModal, createDefaultProps()));
    expect(container.querySelector("#password")).toBeNull();
    mockDeclaredFields = {};
    rerender(React.createElement(ConnectionModal, createDefaultProps()));
    expect((container.querySelector("#password") as HTMLInputElement).placeholder).toBe("***");
    mockDeclaredCopy = { fieldPlaceholders: { password: "a token" } };
    rerender(React.createElement(ConnectionModal, createDefaultProps()));
    expect((container.querySelector("#password") as HTMLInputElement).placeholder).toBe("a token");
  });

  test("the paste box keeps no autocomplete and no spell check, and names the catalog's forms", () => {
    mockFormOverrides = { showPasteInput: true };
    const { getByText, container } = render(React.createElement(ConnectionModal, createDefaultProps()));
    const paste = container.querySelector('input[placeholder^="scheme://"]') as HTMLInputElement;
    expect(paste.getAttribute("autocomplete")).toBe("off");
    expect(paste.getAttribute("spellcheck")).toBe("false");
    // The hint draws the hook's own text, the formats of the page's catalog.
    expect(getByText(`Supports: ${MOCK_PASTE_FORMATS}`)).toBeDefined();
  });

  describe("a refusal with a statement that fixes it", () => {
    const STATEMENT = "ALTER USER STUDIO_SVC SET RSA_PUBLIC_KEY = 'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA'";
    const nativeClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    const writeText = mock(async (_text: string) => {});
    beforeEach(() => {
      writeText.mockClear();
      Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    });
    afterEach(() => {
      if (nativeClipboard) Object.defineProperty(navigator, "clipboard", nativeClipboard);
      else Reflect.deleteProperty(navigator, "clipboard");
    });

    test("shows the sentence, then the statement in a monospace block that wraps anywhere, and copies exactly it", async () => {
      mockFormOverrides = {
        testResult: {
          tone: "error",
          message: "The engine refused the key. Run the statement below.",
          fixStatement: STATEMENT,
        },
      };
      const { getByTestId, getByRole } = render(React.createElement(ConnectionModal, createDefaultProps()));
      const banner = getByTestId("connection-test-result");
      expect(banner.textContent).toContain("The engine refused the key. Run the statement below.");
      const block = getByTestId("connection-fix-statement");
      expect(block.textContent).toBe(STATEMENT);
      expect(block.className).toContain("font-mono");
      expect(block.className).toContain("break-all");
      const copy = getByRole("button", { name: "Copy" });
      await act(async () => {
        fireEvent.click(copy);
      });
      expect(writeText).toHaveBeenCalledTimes(1);
      expect(writeText).toHaveBeenCalledWith(STATEMENT);
      expect(getByTestId("connection-fix-statement-copied").textContent).toBe("Copied");
    });

    test("wraps the sentence's long words, so a key fingerprint in it is read whole at any width", () => {
      const fingerprint = `SHA256:${"Qm9vZ2xl".repeat(6)}=`;
      const message = `The engine refused the key with fingerprint ${fingerprint}. Run the statement below.`;
      mockFormOverrides = { testResult: { tone: "error", message, fixStatement: STATEMENT } };
      const { getByTestId } = render(React.createElement(ConnectionModal, createDefaultProps()));
      const text = getByTestId("connection-test-message");
      expect(text.textContent).toBe(message);
      // happy-dom lays nothing out, so the rule that lets a word longer than the line break is what is read: without
      // it the fingerprint runs past the banner and its overflow-hidden ancestor clips it.
      expect(text.className.split(" ")).toContain("break-words");
      expect(text.tagName).toBe("P");
    });

    test("draws no block for a result without one", () => {
      mockFormOverrides = { testResult: { tone: "error", message: "Connection failed: timeout" } };
      const { queryByTestId, queryByRole } = render(React.createElement(ConnectionModal, createDefaultProps()));
      expect(queryByTestId("connection-fix-statement")).toBeNull();
      expect(queryByRole("button", { name: "Copy" })).toBeNull();
    });
  });
});

describe("ConnectionModal: a field an engine declares is drawn where its declaration says", () => {
  afterEach(() => {
    cleanup();
    mockFormOverrides = {};
    mockDeclaredCopy = {};
  });

  test.each([
    ["mongodb", "#authSource"],
    ["cassandra", "#localDataCenter"],
  ] as const)("%s's field declared in the open is drawn in the open, with no Advanced button", (type, selector) => {
    mockFormOverrides = { type, showAdvanced: false };
    const { container, queryByRole } = render(React.createElement(ConnectionModal, createDefaultProps()));

    expect(container.querySelector(selector)).not.toBeNull();
    expect(queryByRole("button", { name: /Advanced/ })).toBeNull();
  });

  /** The SET mark on the Advanced button: there while a field the engine declares behind it holds a value. */
  const setMark = (container: HTMLElement) =>
    Array.from(container.querySelectorAll("button span")).filter((span) => span.textContent === "SET");

  const ADVANCED = [
    ["oracle", "serviceName", "XEPDB1", 'input[placeholder="ORCL or XEPDB1"]'],
    ["mssql", "instanceName", "SQLEXPRESS", 'input[placeholder="SQLEXPRESS"]'],
  ] as const;

  test.each(ADVANCED)(
    "%s's Advanced button is marked SET while %s holds a value, and only then",
    (type, field, value) => {
      mockFormOverrides = { type, declaredValues: { [field]: value } };
      const { container, getByRole, rerender } = render(React.createElement(ConnectionModal, createDefaultProps()));
      expect(setMark(container)).toHaveLength(1);
      expect(getByRole("button", { name: /Advanced/ }).contains(setMark(container)[0] ?? null)).toBe(true);

      mockFormOverrides = { type, declaredValues: { [field]: "" } };
      rerender(React.createElement(ConnectionModal, createDefaultProps()));
      expect(setMark(container)).toHaveLength(0);
    },
  );

  test("a value in a field drawn in the open does not mark the Advanced button", () => {
    mockFormOverrides = { type: "oracle", declaredValues: {}, database: "ORCL", user: "scott" };
    const { container } = render(React.createElement(ConnectionModal, createDefaultProps()));
    expect(setMark(container)).toHaveLength(0);
  });

  test.each(ADVANCED)(
    "%s's %s declared behind Advanced is drawn inside the Advanced accordion only, and typing in it reaches the form",
    (type, field, _value, selector) => {
      mockFormOverrides = { type, showAdvanced: false };
      const { container, getByRole, rerender } = render(React.createElement(ConnectionModal, createDefaultProps()));

      expect(container.querySelector(selector)).toBeNull();

      mockFormOverrides = { type, showAdvanced: true };
      rerender(React.createElement(ConnectionModal, createDefaultProps()));
      const accordion = getByRole("button", { name: /Advanced/ }).parentElement;
      expect(container.querySelectorAll(selector)).toHaveLength(1);
      expect(accordion?.contains(container.querySelector(selector))).toBe(true);

      fireEvent.change(container.querySelector(selector) as HTMLInputElement, { target: { value: "typed" } });
      const setter = field === "serviceName" ? mockSetServiceName : mockSetInstanceName;
      expect(setter).toHaveBeenLastCalledWith("typed");
    },
  );
});
