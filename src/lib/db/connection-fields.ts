/**
 * The vocabulary of an engine's connection fields, declared as data, and the readers of the rows an engine states.
 *
 * Each engine states, in its manifest, the fields the connection dialog draws for it and `buildConnection` saves
 * (`connection.fields`), the fields only its provider reads, with the sentence a seed of another engine carrying one is
 * refused with (`connection.seedOnly`, `SeedOnlyFields`), and each field it refuses by name with the sentence core
 * refuses it with before any open (`connection.refused`); its record holds them. None of them is a
 * claim, and `SeedAgentCredential` below is the shape of Studio's grant of the agent credential claim, which
 * src/lib/db/claim-grants.ts reads from the grant register.
 *
 * `CONNECTION_FIELD_DESCRIPTORS` says how the dialog draws each core field, as data its one renderer reads; a field an
 * engine declares for itself is drawn by the same renderer from its own declaration (src/lib/db/connection-form.ts).
 *
 * Pure, browser-safe and UI-free: it imports types only. It is not in
 * src/lib/db-ui-config.ts because that module imports React icon components, which the seed loader must not load, the
 * reason src/lib/db/credential-warnings.ts is a module of its own.
 */
import type { DeclaredFieldName } from "@libredb/provider-sdk/manifest";
import type { DatabaseConnection } from "@/lib/types";

/** One addressing field, named by the same list that decides whether a save writes it. */
export type ConnectionField =
  | "host"
  | "port"
  | "user"
  | "password"
  | "database"
  | "schema"
  | "connectionString"
  | "serviceName"
  | "instanceName"
  // Cassandra only, and it is REQUIRED rather than advanced: `cassandra-driver`
  // refuses to construct a load-balancing policy without a local data centre, so a
  // connection with this empty cannot open at all.
  | "localDataCenter"
  // MongoDB only: the database its credentials live in, which the driver otherwise
  // assumes is the one being opened.
  | "authSource"
  // Elasticsearch only (#708): an API key pair, sent in preference to user/password.
  | "apiKeyId"
  | "apiKeySecret"
  // Db2 (#786), both InfluxDB types (InfluxDB spec I7), Oxia for its token, Databend for its password, and
  // S3-compatible object storage for the connection itself, and MQTT and RabbitMQ for their passwords: the consent
  // to connect without TLS, drawn as a checkbox while SSL Mode is disable, under the sentence the type declares in
  // `fieldHints`. The provider refuses a connection with no TLS unless it is set.
  | "allowInsecureAuth"
  // Databend and Snowflake: the warehouse statements run on, one text box. Databend sends it as the
  // X-DATABEND-WAREHOUSE header, which Databend Cloud requires; Snowflake as the warehouse field of every request
  // body, optional, the user's default warehouse when empty.
  | "warehouse"
  // BigQuery only: the job location, one text box; empty means detected.
  | "location"
  // S3-compatible object storage only: the signing region, one text box.
  | "region"
  // Kubernetes: the server path prefix (Rancher's /k8s/clusters/<id>), which RabbitMQ also takes as its Path prefix,
  // and, Kubernetes only, the namespaces the tree lists and the TLS server name, three text boxes.
  | "apiPath"
  | "namespaces"
  | "tlsServerName"
  // Snowflake only: the sign-in method (a select), the pasted private key and its passphrase for a key pair, and
  // the role every statement runs as.
  | "authMethod"
  | "privateKey"
  | "privateKeyPassphrase"
  | "role";
/**
 * The fields the connection dialog draws either in the open or behind its Advanced accordion, as the engine's
 * `fieldPlacement` in src/lib/db/connection-form.ts says. Every other field is drawn in the open by the dialog's own
 * layout.
 */
export const PLACEABLE_FIELDS = ["authSource", "localDataCenter", "serviceName", "instanceName"] as const;
export type PlaceableField = (typeof PLACEABLE_FIELDS)[number];
/** Where the connection dialog draws a placeable field. */
export type FieldPlacement = "open" | "advanced";

/**
 * The icon drawn beside a field's label, named rather than imported so this module stays UI-free. A body field whose
 * descriptor names none, a compact box or a declared field whose declaration says null, is drawn with no icon.
 */
export type ConnectionFieldIcon = "key" | "shield" | "server" | "globe" | "database";

/**
 * What the browser may do with the text typed into a box:
 * - `free`: nothing is switched off;
 * - `unfilled`: no autofill;
 * - `unchecked`: no autofill and no spell check;
 * - `verbatim`: no autofill, spell check, autocorrection or capitalisation, for a name or a document that is not prose;
 * - `secret`: masked, never offered a saved site password, and verbatim.
 */
export type ConnectionFieldTyping = "free" | "unfilled" | "unchecked" | "verbatim" | "secret";

/** The control the connection dialog draws for a field. */
export type ConnectionFieldInput =
  /**
   * A one-line box. `numeric` asks a touch keyboard for digits; `compact` is the smaller box with no icon and no
   * label association that the Advanced accordion's fields have always had.
   */
  | {
      readonly kind: "text";
      readonly typing: ConnectionFieldTyping;
      readonly monospace?: true;
      readonly numeric?: true;
      readonly compact?: true;
    }
  /** A select of the engine's declared `fieldOptions`, after a None choice that stores nothing where `offerNone`. */
  | { readonly kind: "select"; readonly offerNone: boolean }
  /** A verbatim multi-line box, for a document. */
  | { readonly kind: "textarea"; readonly rows: number }
  /** A pasted private key, drawn as text only while it is being typed or after Show key. */
  | { readonly kind: "key" };

/**
 * Whether and how a save writes a field the engine takes, to the connection property named like the field:
 * - `always`: as typed, even when empty, so a saved connection always says it;
 * - `nonEmpty`: byte for byte unless the box is empty, for a key, a document or a choice whose provider reads it as
 *   written, or a value whose format rule should see the spaces it holds and refuse them;
 * - `typed`: as typed unless the box holds only spaces, for a name whose quotes, case and spacing are its own;
 * - `trimmed`: trimmed, unless that leaves nothing, for a value the provider compares as a word.
 * A box that writes nothing leaves the property out, so the provider's own default applies.
 */
export type ConnectionFieldSave = "always" | "nonEmpty" | "typed" | "trimmed";

/** A row of the dialog that holds more than one field side by side. */
export interface ConnectionFieldGroup {
  /**
   * Drawn even where the engine takes none of its fields, right after the address row, or first where the engine
   * takes no address: the place, and the spacing, the login row has always had.
   */
  readonly alwaysDrawn: boolean;
  /** The dialog's own sentence under the whole row. */
  readonly note?: string;
}

const CONNECTION_FIELD_GROUP_ROWS = {
  login: { alwaysDrawn: true },
  apiKey: {
    alwaysDrawn: false,
    note: 'Kibana shows this pair under the key\'s "Beats" or "Logstash" format. Preferred over username/password when both are set; leave either half empty to fall back to them.',
  },
} as const satisfies Record<string, ConnectionFieldGroup>;
export type ConnectionFieldGroupName = keyof typeof CONNECTION_FIELD_GROUP_ROWS;

/** The dialog's rows of more than one field. A field in a row leaves it while the engine shows it under a condition. */
export const CONNECTION_FIELD_GROUPS: Readonly<Record<ConnectionFieldGroupName, ConnectionFieldGroup>> =
  Object.freeze(CONNECTION_FIELD_GROUP_ROWS);

/**
 * How the connection dialog draws one field: declared once, here, and drawn by one renderer
 * (src/components/ConnectionFieldControl.tsx), so a core field is a row of this table rather than markup in the
 * dialog. A field an engine declares for itself has no row here: its descriptor is composed from its declaration and
 * its granted class (`declaredFields` of a form in src/lib/db/connection-form.ts), and read through
 * `dialogFieldDescriptor` there. An engine's `fieldLabels`, `fieldPlaceholders`, `fieldHints`, `fieldOptions` and
 * `fieldRules` in src/lib/db/connection-form.ts win over the words here, which are the dialog's own.
 */
export type ConnectionFieldDescriptor =
  /**
   * Drawn by the dialog's own layout rather than the renderer: `address` in the Host row with its port, `uri` in the
   * connection-string mode, and `consent` in the SSL / TLS panel, where it means something only while SSL is off.
   */
  | { readonly slot: "address" | "uri" | "consent" }
  | {
      readonly slot: "body";
      /** Whether and how a save writes the field's value to the connection property of the same name. */
      readonly save: ConnectionFieldSave;
      readonly label: string;
      /** The dialog's own example; absent, the box has no placeholder and an engine's declared one is not read. */
      readonly placeholder?: string;
      readonly icon?: ConnectionFieldIcon;
      readonly control: ConnectionFieldInput;
      readonly group?: ConnectionFieldGroupName;
      /** A sentence of the dialog's own under the box, drawn only while the engine declares no placeholder for it. */
      readonly note?: string;
      /** The credential warning (src/lib/db/credential-warnings.ts) is drawn under this field. */
      readonly carriesCredentialWarning?: true;
    };

/** The descriptor of a field the renderer draws. */
export type BodyFieldDescriptor = Extract<ConnectionFieldDescriptor, { readonly slot: "body" }>;

const VERBATIM_MONO = Object.freeze({ kind: "text", typing: "verbatim", monospace: true } as const);
const UNCHECKED_MONO = Object.freeze({ kind: "text", typing: "unchecked", monospace: true } as const);

/** Each field's descriptor as literals, so the compiler can tell the fields the renderer draws from the rest. */
const CONNECTION_FIELD_DESCRIPTOR_ROWS = {
  host: { slot: "address" },
  port: { slot: "address" },
  connectionString: { slot: "uri" },
  allowInsecureAuth: { slot: "consent" },
  user: {
    slot: "body",
    save: "always",
    label: "Username",
    placeholder: "user",
    icon: "key",
    control: { kind: "text", typing: "verbatim" },
    group: "login",
  },
  password: {
    slot: "body",
    save: "always",
    label: "Password",
    placeholder: "***",
    icon: "shield",
    control: { kind: "text", typing: "secret" },
    group: "login",
    carriesCredentialWarning: true,
  },
  // Always saved, so a saved connection says how it signs in; a new form starts at the engine's declared start
  // (`connectionFieldStarts` in ./connection-form), since the select offers no None choice.
  authMethod: {
    slot: "body",
    save: "always",
    label: "Sign-in",
    icon: "key",
    control: { kind: "select", offerNone: false },
  },
  privateKey: {
    slot: "body",
    save: "nonEmpty",
    label: "Private key",
    placeholder: "",
    icon: "key",
    control: { kind: "key" },
  },
  privateKeyPassphrase: {
    slot: "body",
    save: "nonEmpty",
    label: "Passphrase",
    icon: "shield",
    control: { kind: "text", typing: "secret" },
  },
  database: {
    slot: "body",
    save: "always",
    label: "Database Name",
    placeholder: "db",
    icon: "database",
    control: VERBATIM_MONO,
  },
  warehouse: { slot: "body", save: "typed", label: "Warehouse", icon: "server", control: VERBATIM_MONO },
  location: {
    slot: "body",
    save: "trimmed",
    label: "Location",
    placeholder: "",
    icon: "globe",
    control: UNCHECKED_MONO,
  },
  // A box of spaces is saved, so the format rule refuses it rather than the provider signing for its default region.
  region: {
    slot: "body",
    save: "nonEmpty",
    label: "Region",
    placeholder: "us-east-1",
    icon: "globe",
    control: UNCHECKED_MONO,
  },
  namespaces: { slot: "body", save: "typed", label: "Namespaces", icon: "database", control: UNCHECKED_MONO },
  apiPath: { slot: "body", save: "typed", label: "API path", icon: "server", control: UNCHECKED_MONO },
  tlsServerName: { slot: "body", save: "typed", label: "TLS server name", icon: "server", control: UNCHECKED_MONO },
  schema: {
    slot: "body",
    save: "nonEmpty",
    label: "Schema Name",
    placeholder: "default",
    icon: "database",
    control: VERBATIM_MONO,
    note: "Used for unqualified table names in queries and Create Table. Leave empty to qualify names yourself. Run SHOW SCHEMAS to list the catalog's schemas.",
  },
  role: { slot: "body", save: "typed", label: "Role", icon: "shield", control: VERBATIM_MONO },
  authSource: {
    slot: "body",
    save: "nonEmpty",
    label: "Authentication Database",
    placeholder: "admin",
    icon: "key",
    control: { kind: "text", typing: "free", monospace: true },
  },
  apiKeyId: {
    slot: "body",
    save: "nonEmpty",
    label: "API Key ID",
    placeholder: "EWkMhKACjF5eHMlg6Car",
    icon: "key",
    control: { kind: "text", typing: "unfilled", monospace: true },
    group: "apiKey",
  },
  apiKeySecret: {
    slot: "body",
    save: "nonEmpty",
    label: "API Key Secret",
    placeholder: "***",
    icon: "shield",
    control: { kind: "text", typing: "secret", monospace: true },
    group: "apiKey",
  },
  localDataCenter: {
    slot: "body",
    save: "nonEmpty",
    label: "Local Data Center",
    placeholder: "datacenter1",
    icon: "server",
    control: { kind: "text", typing: "free", monospace: true },
  },
  serviceName: {
    slot: "body",
    save: "nonEmpty",
    label: "Service Name",
    placeholder: "ORCL or XEPDB1",
    control: { kind: "text", typing: "free", compact: true },
  },
  instanceName: {
    slot: "body",
    save: "nonEmpty",
    label: "Instance Name",
    placeholder: "SQLEXPRESS",
    control: { kind: "text", typing: "free", compact: true },
  },
} as const satisfies Record<ConnectionField, ConnectionFieldDescriptor>;

/** A core field the renderer draws, as opposed to one the dialog's own layout draws. */
export type BodyConnectionField = {
  [F in ConnectionField]: (typeof CONNECTION_FIELD_DESCRIPTOR_ROWS)[F] extends { readonly slot: "body" } ? F : never;
}[ConnectionField];

/** Every connection field's descriptor, keyed by field so a field added to `ConnectionField` fails the typecheck. */
export const CONNECTION_FIELD_DESCRIPTORS: Readonly<Record<ConnectionField, ConnectionFieldDescriptor>> = Object.freeze(
  CONNECTION_FIELD_DESCRIPTOR_ROWS,
);

/** The descriptor of a field the renderer draws, typed as one. */
export function bodyFieldDescriptor(field: BodyConnectionField): BodyFieldDescriptor {
  return CONNECTION_FIELD_DESCRIPTOR_ROWS[field];
}

/**
 * A drawn field whose save writes the `DatabaseConnection` text property of its own name. A field whose name is not
 * such a property is left out of this union, so the list below, typed by it, fails the typecheck.
 */
type FieldWritingItsProperty = {
  [F in BodyConnectionField]: NonNullable<DatabaseConnection[F]> extends string ? F : never;
}[BodyConnectionField];

/**
 * Every core field the renderer draws, in the registry's order: the fields the form holds in one record keyed by field,
 * and resets, loads, imports and saves by their descriptors.
 */
export const BODY_CONNECTION_FIELDS: readonly FieldWritingItsProperty[] = Object.freeze(
  (Object.keys(CONNECTION_FIELD_DESCRIPTOR_ROWS) as ConnectionField[]).filter(
    (field): field is BodyConnectionField => CONNECTION_FIELD_DESCRIPTOR_ROWS[field].slot === "body",
  ),
);

const BODY_FIELD_SET: ReadonlySet<string> = new Set(BODY_CONNECTION_FIELDS);

/** Whether a name is a core field the renderer draws. */
export function isBodyConnectionField(name: string): name is BodyConnectionField {
  return BODY_FIELD_SET.has(name);
}

/** The value of each core field the renderer draws, as the form holds it: text, whatever the control. */
export type BodyFieldValues = { [F in BodyConnectionField]: string };

/**
 * Every core field the renderer draws holding the empty box, as a fresh record: the form's values with no engine
 * chosen. A chosen engine's form starts from `connectionFieldStarts` (./connection-form), which also starts each select
 * that offers no None choice at a value the engine declares.
 */
export function initialFieldValues(): BodyFieldValues {
  return Object.fromEntries(BODY_CONNECTION_FIELDS.map((field) => [field, ""])) as BodyFieldValues;
}

/** What a save writes for a field the engine takes, by the field's `save` rule, or undefined where it writes nothing. */
export function savedFieldValue(field: BodyConnectionField, value: string): string | undefined {
  return savedValueBy(bodyFieldDescriptor(field).save, value);
}

/**
 * What a save writes for a box holding `value` under the save rule `save` (`ConnectionFieldSave`), or undefined where it
 * writes nothing: the one reading of a save rule, for a core field's descriptor and a declared field's alike.
 */
export function savedValueBy(save: ConnectionFieldSave, value: string): string | undefined {
  switch (save) {
    case "always":
      return value;
    case "nonEmpty":
      return value === "" ? undefined : value;
    case "typed":
      return value.trim() === "" ? undefined : value;
    case "trimmed":
      return value.trim() === "" ? undefined : value.trim();
  }
}

/**
 * The form's values as a save writes them (`savedFieldValue`), each field a save leaves out absent: the values the
 * dialog's layout reads, so a field shown under a condition is drawn exactly where the save writes it.
 */
export function savedFieldValues(values: BodyFieldValues): Partial<Record<BodyConnectionField, string>> {
  const saved: Partial<Record<BodyConnectionField, string>> = {};
  for (const field of BODY_CONNECTION_FIELDS) {
    const value = savedFieldValue(field, values[field]);
    if (value !== undefined) saved[field] = value;
  }
  return saved;
}

/** The fields only one engine's provider reads, and how a seed of another type that carries one is refused. */
export interface SeedOnlyFields {
  /** The fields only this engine's provider reads, in the order a seed of another type is refused for them. */
  readonly fields: readonly (ConnectionField | DeclaredFieldName)[];
  /** "each": one issue per present field at its path; "set": one issue for the whole set at the first present field. */
  readonly kind: "each" | "set";
  /** The refusal's template, in which `{field}` stands for the field refused; `seedOnlyRefusal` renders it. */
  readonly refusal: string;
}

/** The refusal template's one placeholder. */
const FIELD_PLACEHOLDER = /\{field\}/g;

/**
 * The sentence a seed of another type carrying `field` is refused with: `row`'s template with each `{field}` replaced,
 * in one pass, by `field` as it is, so a field holding a placeholder or a replacement pattern is written as given.
 */
export function seedOnlyRefusal(row: SeedOnlyFields, field: string): string {
  return row.refusal.replaceAll(FIELD_PLACEHOLDER, () => field);
}

/**
 * What an agent credential on a seed of one engine is: `agentUser` and `agentPassword`, the principal every agent
 * execution profile and every MCP call on a seed signs in as, on a provider package's engine through its two read-only
 * sessions, its agent user and password handed as the session's `user` and `password`. It is a coarser view of the engine's granted
 * `policy.agentCredentialForm` (src/lib/db/claim-grants.ts), which the factory checks again at open: "pair" is a user
 * and a password together, the form a null granted agent credential form takes; "dedicated-pair" is the same with a
 * user other than the connection's own; and "secret" is `agentPassword` alone, a bearer token or a service-account
 * key. An engine whose grant is null takes none.
 */
export interface SeedAgentCredential {
  readonly form: "pair" | "dedicated-pair" | "secret";
  /** Fields the provider signs in with in preference to user and password; an agent credential beside one is refused. */
  readonly supersededBy: readonly (keyof DatabaseConnection)[];
}
