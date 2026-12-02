// How the add-connection flow asks each connection field (part 2, "The add-connection flow"): the extension's word for
// it and its input kind. Masking is not in the table: it follows P7's classification, so a secret field is masked
// whatever its input kind. A field an engine declares for itself is asked as engines/list describes it
// (`EngineField.declared`): by its engine's label, the input kind its control reads as, a select as a pick of its
// choices, masked where Studio grants it the class secret.
import type { ConnectionField } from "@/lib/db/connection-fields";
import { CONNECTION_FIELDS as SECRET_CLASS } from "@/lib/storage/secret-fields";
import type { SSLMode } from "@/lib/types";
import type { EngineField } from "../../protocol";

/**
 * text and port are asked in a box; none is never asked in a box (connectionString only through the paste step); select
 * is asked as a pick of a declared select's choices.
 */
export type FieldInput = "text" | "port" | "none" | "select";

/**
 * How v0 asks each field: the extension's word for it and its input kind. Exhaustive, so a field LibreDB adds fails
 * the typecheck until someone decides how v0 asks it; keyed by field names, which the engine-branch guard does not read
 * as type ids.
 */
export const FIELD_PROMPTS: Readonly<Record<ConnectionField, { readonly label: string; readonly input: FieldInput }>> =
  Object.freeze({
    host: { label: "Host", input: "text" },
    port: { label: "Port", input: "port" },
    user: { label: "User", input: "text" },
    password: { label: "Password", input: "text" },
    database: { label: "Database", input: "text" },
    schema: { label: "Schema", input: "text" },
    // Asked only through the paste step.
    connectionString: { label: "Connection string", input: "none" },
    serviceName: { label: "Service name", input: "text" },
    instanceName: { label: "Instance name", input: "text" },
    localDataCenter: { label: "Local data center", input: "text" },
    authSource: { label: "Authentication database", input: "text" },
    apiKeyId: { label: "API key ID", input: "text" },
    apiKeySecret: { label: "API key secret", input: "text" },
    // A checkbox in the web dialog.
    allowInsecureAuth: { label: "Allow credentials without TLS", input: "none" },
    dataServers: { label: "Data servers", input: "text" },
    warehouse: { label: "Warehouse", input: "text" },
    location: { label: "Location", input: "text" },
    region: { label: "Region", input: "text" },
    apiPath: { label: "API path", input: "text" },
    namespaces: { label: "Namespaces", input: "text" },
    tlsServerName: { label: "TLS server name", input: "text" },
    amqpPort: { label: "AMQP port", input: "text" },
    authMethod: { label: "Sign-in method", input: "text" },
    // A multi-line box in the web dialog.
    privateKey: { label: "Private key", input: "none" },
    privateKeyPassphrase: { label: "Private key passphrase", input: "text" },
    role: { label: "Role", input: "text" },
    securityMode: { label: "Security mode", input: "text" },
    serverCertificateThumbprint: { label: "Server certificate thumbprint", input: "text" },
    // A multi-line box in the web dialog.
    registerMap: { label: "Register map", input: "none" },
    hostKeyFingerprint: { label: "Host key fingerprint", input: "text" },
  });

/**
 * CONNECTION_FORM_DEFAULTS.host and .sslMode of src/hooks/use-connection-form.ts, repeated because that React hook
 * module stays out of both bundles (builder's call 1); a unit guard reads the hook's source and fails when either
 * value changes there.
 */
export const FORM_DEFAULTS: { readonly host: string; readonly sslMode: SSLMode } = Object.freeze({
  host: "localhost",
  sslMode: "disable",
});

/**
 * `field`'s name as one of Studio's connection fields, for a field engines/list lists with no `declared` member.
 *
 * @throws {Error} Naming the field, for one that is neither one of Studio's connection fields nor declared: engines/list
 * lists no such field, so only a hand-built form reaches it.
 */
function coreField(field: EngineField): ConnectionField {
  if (!Object.hasOwn(FIELD_PROMPTS, field.name)) {
    throw new Error(`${field.name} is not a connection field this extension asks for.`);
  }
  return field.name as ConnectionField;
}

/** How the flow asks `field`: its declared input kind, else FIELD_PROMPTS'. Throws as `coreField` does. */
export function fieldInput(field: EngineField): FieldInput {
  return field.declared === null ? FIELD_PROMPTS[coreField(field)].input : field.declared.input;
}

/**
 * A field's input is masked exactly when its storage class is secret: P7's classification for one of Studio's fields,
 * the class Studio grants a declared one; the input kind plays no part. Throws as `coreField` does.
 */
export function isMaskedField(field: EngineField): boolean {
  return field.declared === null ? SECRET_CLASS[coreField(field)] === "secret" : field.declared.class === "secret";
}

/**
 * The engine's label for a field, else FIELD_PROMPTS'. A declared field always has its engine's label, which the SDK's
 * validator requires (`declared-field-label-missing`). Throws as `coreField` does.
 */
export function fieldLabel(field: EngineField): string {
  return field.label ?? FIELD_PROMPTS[coreField(field)].label;
}

/** A secret path's label for a prompt title: FIELD_PROMPTS' for a root field, else the path as written. */
export function pathLabel(path: string): string {
  return Object.hasOwn(FIELD_PROMPTS, path) ? FIELD_PROMPTS[path as ConnectionField].label : path;
}
