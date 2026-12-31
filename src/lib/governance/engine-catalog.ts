/**
 * The governed engine catalog (docs/GOVERNANCE.md#engine-catalog): for each engine, what a control plane may write in a
 * connection's definition and in its sealed credentials, read from the engine's record alone.
 *
 * `scripts/generate-governance-manifest.ts` publishes it as the manifest's `engines` section, built from the bundled
 * packages' records, so a control plane builds each engine's connection form from it; row admission
 * (`admission.ts`) checks every definition and every opened credential against the same entry of the row's engine.
 *
 * The rule: a definition holds what a Studio user may type into the connection dialog for the engine, minus every
 * credential, plus `skipObjectScan`. A field the engine takes (`packageSeedFields` in src/lib/seed/types.ts) is a
 * credential when it is one of the plaintext keys of docs/GOVERNANCE.md#sealed-credentials-lsb1, `user` among them, or
 * when Studio stores it as secret: core's class of a shared field (`CONNECTION_FIELDS`), or the class Studio grants a
 * field the engine declares for itself (`grants.connectionFieldClasses`), never the class the package asks for. Every
 * other field is a definition key. A field only Studio's operator sets (`connection.operatorOnlyFields`), a host path
 * among them (`grants.hostPathFields`), is neither, so a governed row never names a file on Studio's host. The `ssl`
 * keys and the client certificate pair are offered only where the engine lists a TLS mode. An engine that opens a local
 * file, keeps one handle per file, or reaches its whole server with no field to scope it is listed with its reasons and
 * nothing a form could draw.
 *
 * Each value domain is what admission accepts: core's domain of a shared field, which
 * tests/unit/lib/governance/engine-catalog.test.ts and the manifest test hold to `SeedConnectionSchema`, text for a
 * field the engine declares, and the declared choices of a select. Each control says how the connection dialog draws
 * the key, in the contract's own closed vocabulary (`CONTROL_KINDS`), with the engine's label, choices, absent value and
 * condition.
 *
 * Each key's `rules` are the checks admission runs on its value beyond the domain, as data a control plane applies
 * without the package's code: the engine's field rules as its record holds them (`fieldRules`, which the engine's seed
 * schema runs at step 5 through `connectionFieldRuleRefusal` in src/lib/db/connection-field-rules.ts), each applied
 * only while the key's control is shown, and for `host` the form its engine's open reads it in, which step 4 holds a
 * present host to, shown or not (`hostFault` in admission.ts). A key with no rule leaves `rules` out. The package's
 * seed check is package code, so no entry can carry it.
 */
import {
  type BodyConnectionField,
  type BodyFieldDescriptor,
  CONNECTION_FIELD_DESCRIPTORS,
  type ConnectionField,
  type ConnectionFieldInput,
} from "@/lib/db/connection-fields";
import { type ConnectionFormSpec, composeServedForm, connectionFieldLabel } from "@/lib/db/connection-form";
import type { EngineGrants } from "@/lib/db/claim-grants";
import type { EngineRecord } from "@/lib/db/server-catalog";
import { packageSeedFields } from "@/lib/seed/types";
import { CONNECTION_FIELDS } from "@/lib/storage/secret-fields";
import { type DefinitionDomain, PLAINTEXT_KEYS } from "./contract";
import { byCodeUnits } from "./jcs";

/** How a form draws a key: the contract's closed vocabulary of controls. */
export const CONTROL_KINDS = ["text", "integer", "checkbox", "select", "textarea", "pem", "secret"] as const;
type ControlKind = (typeof CONTROL_KINDS)[number];

/** Why governance never serves an engine, in the order an entry lists them. */
export const NOT_GOVERNABLE_REASONS = ["opensLocalFile", "singleWriterFile", "serverLevelUnscoped"] as const;
type NotGovernableReason = (typeof NOT_GOVERNABLE_REASONS)[number];

/** How a form draws one key of an engine. */
export interface FieldControl {
  readonly kind: ControlKind;
  readonly label: string;
  /** The values a select offers, in declared order, each with its label. */
  readonly choices?: readonly { readonly value: string; readonly label: string }[];
  /** The value the engine reads where the key is absent, or its default port. */
  readonly default?: string | number;
  /** The key is drawn, and read, only while `field` holds `equals`. */
  readonly shownWhen?: { readonly field: string; readonly equals: string };
}

/**
 * The form a host is read in: a bare host name or address (`bare`), an endpoint URL of one of `schemes` (`endpoint`),
 * or a name of the engine's own that one of `forms` reads, trimmed and lower-cased, into the host its template writes
 * (`reading`). Each pattern is ECMAScript's, its `flags` empty or `u`.
 */
type HostForm =
  | { readonly form: "bare" }
  | {
      readonly form: "endpoint";
      readonly schemes: readonly { readonly scheme: string; readonly defaultPort?: number }[];
    }
  | {
      readonly form: "reading";
      readonly forms: readonly { readonly pattern: string; readonly flags: string; readonly host: string }[];
    };

/**
 * The checks admission runs on a key's value beyond its domain (docs/GOVERNANCE.md#engine-catalog), each but `host`
 * only while the key's control is shown. `required`: the value must be set, `nonEmpty` meaning present, not null and
 * not empty text, `nonBlank` also not only whitespace (a key Studio stores as secret). `format`: an ECMAScript pattern a
 * set value must match, tested with `RegExp.prototype.test`, so it anchors itself. `length`: the range of a set value's
 * length in UTF-16 code units. `host`: the form a present host is read in.
 */
interface KeyRules {
  readonly required?: "nonEmpty" | "nonBlank";
  readonly format?: { readonly pattern: string; readonly flags: string };
  readonly length?: { readonly min: number; readonly max: number };
  readonly host?: HostForm;
}

/** A key a definition may carry, a dotted path for a key of a nested object. */
interface GovernedDefinitionKey {
  readonly path: string;
  readonly domain: DefinitionDomain;
  readonly control: FieldControl;
  readonly rules?: KeyRules;
}

/** A key an opened credential may carry for the engine, always text. */
interface GovernedCredentialKey {
  readonly key: string;
  readonly control: FieldControl;
  readonly rules?: KeyRules;
}

/** One engine's entry of the catalog. */
export interface GovernedEngine {
  readonly id: string;
  readonly displayName: string;
  readonly governable: boolean;
  readonly notGovernable: readonly NotGovernableReason[];
  /**
   * The definition key that names the engine's database, which every row must set to more than white space unless it sets
   * one of `serverLevelAlsoNamedBy` (docs/GOVERNANCE.md#row-admission-and-skip-codes, step 3).
   */
  readonly serverLevelField: string | null;
  /** The other definition keys that name the database, one of which may stand in for the first; absent where none does. */
  readonly serverLevelAlsoNamedBy?: readonly string[];
  readonly tlsModes: readonly string[];
  readonly definition: readonly GovernedDefinitionKey[];
  readonly credentials: readonly GovernedCredentialKey[];
}

/** Whether each reason holds for an engine's grants. */
const REASON_HOLDS: Readonly<Record<NotGovernableReason, (grants: EngineGrants) => boolean>> = Object.freeze({
  opensLocalFile: (grants) => grants.opensLocalFile,
  singleWriterFile: (grants) => grants.singleWriterFile,
  serverLevelUnscoped: (grants) => grants.serverLevelAtAdmission?.field === null,
});

const STRING: DefinitionDomain = Object.freeze({ type: "string" });
const BOOLEAN: DefinitionDomain = Object.freeze({ type: "boolean" });

/** The shared fields a definition can carry; the rest of core's vocabulary are credentials. */
type CoreDefinitionField = Exclude<
  ConnectionField,
  "user" | "password" | "connectionString" | "privateKey" | "privateKeyPassphrase"
>;

/** Each shared definition field's domain, as `SeedConnectionSchema` accepts it. */
const CORE_DEFINITION_DOMAINS: Readonly<Record<CoreDefinitionField, DefinitionDomain>> = Object.freeze({
  host: STRING,
  port: Object.freeze({ type: "integer", minimum: 1, maximum: 65535 }),
  database: STRING,
  schema: STRING,
  allowInsecureAuth: BOOLEAN,
  warehouse: STRING,
  apiPath: STRING,
  role: STRING,
});

/**
 * The control of each shared field the dialog's own layout draws rather than its field renderer, with the dialog's
 * fallback label for it (src/components/ConnectionModal.tsx).
 */
const SLOT_CONTROLS: Readonly<
  Record<Exclude<ConnectionField, BodyConnectionField>, { readonly kind: ControlKind; readonly label: string }>
> = Object.freeze({
  host: { kind: "text", label: "Host & Instance" },
  port: { kind: "integer", label: "Port" },
  connectionString: { kind: "secret", label: "Connection URI" },
  allowInsecureAuth: { kind: "checkbox", label: "Send the password without TLS" },
});

const SKIP_OBJECT_SCAN: GovernedDefinitionKey = Object.freeze({
  path: "skipObjectScan",
  domain: BOOLEAN,
  control: Object.freeze({ kind: "checkbox", label: "Skip object scan" }),
});

/** The client certificate pair, which lsb1 maps into `ssl.clientKey` and `ssl.clientCert`. */
const CLIENT_TLS: readonly GovernedCredentialKey[] = Object.freeze([
  Object.freeze({ key: "sslClientKey", control: Object.freeze({ kind: "pem", label: "Client Private Key (PEM)" }) }),
  Object.freeze({ key: "sslClientCert", control: Object.freeze({ kind: "pem", label: "Client Certificate (PEM)" }) }),
]);

const PLAINTEXT_KEY_SET: ReadonlySet<string> = new Set(PLAINTEXT_KEYS);

/** The contract's kind of a control the connection dialog's renderer draws. */
function kindOf(input: ConnectionFieldInput): ControlKind {
  switch (input.kind) {
    case "text":
      return input.typing === "secret" ? "secret" : "text";
    case "select":
      return "select";
    case "textarea":
      return "textarea";
    case "key":
      return "pem";
  }
}

const isCoreField = (field: string): field is ConnectionField => Object.hasOwn(CONNECTION_FIELD_DESCRIPTORS, field);

/** The kind and fallback label of a field the engine takes: core's descriptor, or the one its declaration composes. */
function baseControl(form: ConnectionFormSpec, field: string): { readonly kind: ControlKind; readonly label: string } {
  const descriptor = isCoreField(field)
    ? CONNECTION_FIELD_DESCRIPTORS[field]
    : (form.declaredFields as Readonly<Record<string, BodyFieldDescriptor>>)[field];
  if (descriptor.slot !== "body") return SLOT_CONTROLS[field as Exclude<ConnectionField, BodyConnectionField>];
  return { kind: kindOf(descriptor.control), label: descriptor.label };
}

/** The control of a field the engine takes, with the engine's label, choices, absent value or port and condition. */
function controlOf(form: ConnectionFormSpec, field: string): FieldControl {
  const { kind, label } = baseControl(form, field);
  const choices = form.fieldOptions?.[field];
  const absent = field === "port" && form.defaultPort !== "" ? Number(form.defaultPort) : form.fieldDefaults?.[field];
  const shownWhen = form.fieldShownWhen?.[field];
  return Object.freeze({
    kind,
    label: connectionFieldLabel(form, field, label),
    ...(choices === undefined ? {} : { choices: choices.map(({ value, label: text }) => ({ value, label: text })) }),
    ...(absent === undefined ? {} : { default: absent }),
    ...(shownWhen === undefined ? {} : { shownWhen: { field: shownWhen.field, equals: shownWhen.equals } }),
  });
}

/** The form `record`'s open reads its host in (`assertHostRule` in src/lib/db/open-check.ts). */
function hostForm({ connection }: EngineRecord): HostForm {
  if (connection.hostEndpoint !== null) {
    return { form: "endpoint", schemes: connection.hostEndpoint.schemes.map((scheme) => ({ ...scheme })) };
  }
  if (connection.hostReading !== null) {
    return {
      form: "reading",
      forms: connection.hostReading.forms.map(({ pattern, host }) => ({
        pattern: pattern.source,
        flags: pattern.flags,
        host,
      })),
    };
  }
  return { form: "bare" };
}

/**
 * The rules of `field`, one `record`'s engine takes and Studio stores as `stored`, or undefined where it has none: its
 * field rule, and for `host` its host form and `required`, since admission skips a row that names none
 * while the host is shown (`hostFault` in admission.ts), whatever the package's own rules say.
 */
function rulesOf(record: EngineRecord, field: string, stored: string | undefined): KeyRules | undefined {
  const rule = record.fieldRules.fieldRules?.[field];
  const rules: KeyRules = {
    ...(rule?.required === undefined && field !== "host"
      ? {}
      : { required: stored === "secret" ? "nonBlank" : "nonEmpty" }),
    ...(rule?.format === undefined
      ? {}
      : { format: { pattern: rule.format.pattern.source, flags: rule.format.pattern.flags } }),
    ...(rule?.charRange === undefined ? {} : { length: { min: rule.charRange.min, max: rule.charRange.max } }),
    ...(field === "host" ? { host: hostForm(record) } : {}),
  };
  return Object.keys(rules).length === 0 ? undefined : rules;
}

/** `key` with `rules` where there are any. */
const ruled = <Key extends object>(key: Key, rules: KeyRules | undefined): Key =>
  Object.freeze(rules === undefined ? key : { ...key, rules });

/** The `ssl` keys of an engine that lists the TLS modes `modes`. */
function tlsKeys(modes: readonly string[]): readonly GovernedDefinitionKey[] {
  return [
    {
      path: "ssl.mode",
      domain: { type: "string", enum: [...modes] },
      control: { kind: "select", label: "SSL Mode", choices: modes.map((mode) => ({ value: mode, label: mode })) },
    },
    {
      path: "ssl.rejectUnauthorized",
      domain: BOOLEAN,
      control: { kind: "checkbox", label: "Reject unauthorized certificates" },
    },
    { path: "ssl.caCert", domain: STRING, control: { kind: "pem", label: "CA Certificate (PEM)" } },
  ];
}

/** The entry of an engine governance serves; see the module's docblock. */
function servedEntry(record: EngineRecord): GovernedEngine {
  const { grants, connection } = record;
  const form = composeServedForm(record);
  const operatorOnly = new Set([...connection.operatorOnlyFields, ...grants.hostPathFields]);
  const declaredClasses = new Map(grants.connectionFieldClasses.map(({ field, class: granted }) => [field, granted]));
  const definition: GovernedDefinitionKey[] = [];
  const credentials: GovernedCredentialKey[] = [];
  for (const field of packageSeedFields(record)) {
    if (operatorOnly.has(field)) continue;
    const core = isCoreField(field);
    const stored = core ? CONNECTION_FIELDS[field] : declaredClasses.get(field);
    const control = controlOf(form, field);
    const rules = rulesOf(record, field, stored);
    if (PLAINTEXT_KEY_SET.has(field) || (stored !== "public" && stored !== "identity")) {
      credentials.push(ruled({ key: field, control }, rules));
      continue;
    }
    const choices = form.fieldOptions?.[field];
    const base = core ? CORE_DEFINITION_DOMAINS[field as CoreDefinitionField] : STRING;
    const domain: DefinitionDomain =
      choices === undefined ? base : { type: "string", enum: choices.map(({ value }) => value) };
    definition.push(ruled({ path: field, domain, control }, rules));
  }
  const tls = connection.tlsModes.length > 0;
  const serverLevel = grants.serverLevelAtAdmission;
  return {
    id: record.id,
    displayName: record.displayName,
    governable: true,
    notGovernable: [],
    serverLevelField: serverLevel?.field ?? null,
    ...(serverLevel?.alsoNamedBy !== undefined && { serverLevelAlsoNamedBy: serverLevel.alsoNamedBy }),
    tlsModes: [...connection.tlsModes],
    definition: [...definition, SKIP_OBJECT_SCAN, ...(tls ? tlsKeys(connection.tlsModes) : [])],
    credentials: [...credentials, ...(tls ? CLIENT_TLS : [])],
  };
}

const ENTRIES = new WeakMap<EngineRecord, GovernedEngine>();

/**
 * The catalog entry of `record`'s engine, composed once per record and frozen, so a catalog installed later is never
 * answered from an earlier record.
 */
export function governedEngine(record: EngineRecord): GovernedEngine {
  const known = ENTRIES.get(record);
  if (known !== undefined) return known;
  const reasons = NOT_GOVERNABLE_REASONS.filter((reason) => REASON_HOLDS[reason](record.grants));
  const entry: GovernedEngine = Object.freeze(
    reasons.length === 0
      ? servedEntry(record)
      : {
          id: record.id,
          displayName: record.displayName,
          governable: false,
          notGovernable: reasons,
          serverLevelField: null,
          tlsModes: [],
          definition: [],
          credentials: [],
        },
  );
  ENTRIES.set(record, entry);
  return entry;
}

/** The catalog entry of each of `records`, by engine id in code unit order. */
export function governedEngineCatalog(records: Iterable<EngineRecord>): readonly GovernedEngine[] {
  return [...records].map(governedEngine).sort((left, right) => byCodeUnits(left.id, right.id));
}
