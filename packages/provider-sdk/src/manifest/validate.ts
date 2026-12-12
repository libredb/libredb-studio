/**
 * The provider manifest validator (CONTRACT.md, "3. The manifest").
 *
 * `compileManifestValidator` takes the bytes of the schema file, refuses them unless their SHA-256 is
 * `MANIFEST_SCHEMA_SHA256`, and compiles them with ajv's documented JSON Schema 2020-12 entry, `ajv/dist/2020.js`, in
 * strict mode with every error reported. The caller reads the bytes: `compileManifestValidator` reads no file and keeps
 * no state, so each call builds its own ajv instance and two validators share nothing. The specifier carries its `.js`
 * because ajv 8 has no `exports` map and Node's ES module loader adds no extension, so the packed SDK
 * (scripts/sdk-pack.ts) would fail to load under Node without it; Bun and every bundler resolve the same file either
 * way.
 *
 * A manifest is read in three steps. The envelope first, `{ contract }`, which every contract keeps, so a host can tell
 * a manifest built against another contract from a broken one. Then, only for the contract this schema serves, the
 * whole schema. Then, only on a manifest the schema admits, the rules JSON Schema cannot state, each a code rule with a
 * name of its own. One code rule runs whether or not the schema admits the manifest: `default-stated`, a statement of an
 * optional member at the value its absence already reads as (./absent-readings.ts), which the schema's shape refuses
 * too; it takes the place of the shape's refusal at the same pointer, and stands beside a `no-variant` at a parent.
 * Every failure is a refusal naming its rule and a JSON Pointer into the manifest, and the key for an
 * unknown or missing one; no refusal carries a value of the manifest, except the refusal of a contract this SDK does
 * not serve, which names the contract the envelope declares.
 */
import { createHash } from "node:crypto";
import Ajv2020, { type ErrorObject, type ValidateFunction } from "ajv/dist/2020.js";
import { ABSENT_READINGS, absentReading } from "./absent-readings";
import { type ComposedMaintenanceSpec, composeMaintenance, seedAgentCredentialForm } from "./compose";
import { AGENT_READING_PANELS } from "../calls/types";
import {
  MIGRATION_DECLINE_FILLS,
  MIGRATION_REMOVAL_FILLS,
  type MigrationDdlSlot,
  PACKAGE_MIGRATION_DDL_SLOTS,
  SHARED_MIGRATION_DDL_FUNCTIONS,
} from "../sql/migration-ddl";
import { SHARED_SQL_WRITING_FUNCTIONS } from "../sql/sql-writing";
import { completionRefusals } from "../completion/refusals";
import { tokenizerRefusals } from "../tokenizer/tokenize";
import {
  type AgentCardField,
  type AgentCardLeaf,
  type AgentCuratedReading,
  type AgentReadingField,
  type AgentReadingRefusal,
  type AgentLanguageText,
  type AgentMcpReadPastCount,
  type AgentMcpText,
  type AgentRequestForm,
  type AgentRequestReaderRefusals,
  type AgentText,
  type AgentRequestKeyCheck,
  type AgentRecommendationCard,
  type CaptureKindWord,
  type ColumnDefinitionForm,
  type ColumnRestatement,
  type CompositeLiterals,
  type ConnectionStringUrlForm,
  type EngineDeclaration,
  MANIFEST_SCHEMA_SHA256,
  type MaintenanceOperation,
  type MaskingExemption,
  type MigrationSlot,
  type ObjectKind,
  type ProfileComposition,
  type ProviderManifest,
  type ResourceField,
  type ResourceKind,
  type SqlDialect,
  type SqlWritingFacts,
  type StatementLanguage,
  type TlsMode,
  type TypeFamilies,
  type WritePaths,
  type WriteReachClaim,
} from "./manifest-types.generated";

/** Every rule a schema refusal can name: the schema's own first, then the code rules. */
export const SCHEMA_REFUSAL_RULES = Object.freeze([
  "unknown-key",
  "missing-key",
  "wrong-type",
  "value-not-allowed",
  "pattern-mismatch",
  "out-of-range",
  "too-few",
  "too-many",
  "duplicate",
  "no-variant",
  "default-stated",
  "engine-id-duplicate",
  "compatibility-engine-missing",
  "compatibility-engine-undeclared",
  "compatibility-endpoint-untested",
  "refused-field-declared",
  "refused-field-duplicate",
  "refused-field-reserved",
  "superseding-field-undeclared",
  "seed-only-field-undeclared",
  "host-path-field-undeclared",
  "host-path-field-secret",
  "field-undeclared",
  "field-not-declared",
  "declared-field-reserved",
  "declared-field-duplicate",
  "declared-field-unlisted",
  "declared-field-label-missing",
  "operator-only-field-listed",
  "operator-only-field-not-seed-only",
  "declared-secret-control",
  "declared-secret-cache-key",
  "declared-secret-fingerprint",
  "declared-secret-agent-identity",
  "declared-cosmetic-class",
  "declared-cosmetic-framed",
  "declared-advanced-control",
  "declared-advanced-icon",
  "dialog-entry-duplicate",
  "options-missing",
  "options-not-select",
  "option-value-duplicate",
  "shown-when-chained",
  "shown-when-value-not-an-option",
  "absent-value-not-an-option",
  "absent-value-unread",
  "absent-value-missing",
  "host-uri-schemes-without-host",
  "host-endpoint-without-host",
  "host-endpoint-with-port",
  "host-endpoint-with-host-uri-schemes",
  "host-endpoint-with-url-form",
  "host-endpoint-scheme-duplicate",
  "host-endpoint-special-scheme",
  "host-reading-without-host",
  "host-reading-with-ssh-tunnel",
  "host-reading-with-host-endpoint",
  "host-reading-with-host-uri-schemes",
  "billed-compute-field-not-taken",
  "billed-compute-names-nothing",
  "credential-warning-field-undeclared",
  "no-secret-warning-duplicate",
  "env-proxy-variable",
  "state-directory-environment-undeclared",
  "metadata-endpoint-env-undeclared",
  "field-rule-duplicate",
  "field-rule-empty",
  "pattern-invalid",
  "pattern-not-portable",
  "pattern-end-escaped",
  "read-query-forms-without-paging",
  "read-query-forms-two-pagings",
  "mcp-read-past-not-one",
  "mcp-read-past-fill-missing",
  "mcp-read-past-fill-unknown",
  "sql-statements-without-sql",
  "written-in-beside-language-data",
  "sql-requests-beside-dialect",
  "function-name-shared",
  "sql-statements-empty",
  "writing-forms-empty",
  "select-row-bound-unread",
  "temporal-literal-empty",
  "completion-quoting-unread",
  "char-range-inverted",
  "local-file-string-unchecked",
  "connection-string-accepted-unread",
  "scheme-without-paste",
  "paste-reading-not-one",
  "paste-claims-missing",
  "paste-claims-with-url-form",
  "url-form-formats-differ",
  "url-form-scheme-duplicate",
  "scheme-outside-url-form",
  "url-form-field-undeclared",
  "url-form-tls-mode-unlisted",
  "tls-mode-order",
  "fence-alias-engine-id",
  "fence-alias-duplicate",
  "fence-alias-generic",
  "engine-id-generic",
  "explain-alternatives-without-format",
  "explain-alternative-declared",
  "plan-without-format",
  "wrapper-group-count",
  "type-name-duplicate",
  "composite-literals-empty",
  "composite-name-duplicate",
  "composite-map-arrays-without-array",
  "statement-read-unexposed",
  "agent-credential-form-missing",
  "agent-credential-without-form",
  "denied-file-access-unread",
  "masking-exemption-unanchored",
  "write-reach-summary-differs",
  "editor-write-path-unproven",
  "metadata-operation-duplicate",
  "metadata-column-duplicate",
  "maintenance-spec-unlisted",
  "maintenance-spec-duplicate",
  "maintenance-spec-missing",
  "maintenance-spec-unplaced",
  "maintenance-typed-confirmation-unasked",
  "maintenance-typed-target-unasked",
  "maintenance-description-undrawn",
  "maintenance-preview-unplaced",
  "agent-reading-panel-not-offered",
  "agent-overlay-unspoken",
  "agent-dialect-missing",
  "agent-dialect-unspoken",
  "agent-dialect-without-sql-writing",
  "statement-language-name-differs",
  "statement-language-data-sql",
  "confirmation-operations-unread",
  "confirmation-function-unpaired",
  "console-route-without-console",
  "console-route-operations",
  "console-route-text-bound",
  "statement-language-agent-unspoken",
  "request-key-undeclared",
  "request-key-unruled",
  "request-key-ruled-twice",
  "request-reader-unpaired",
  "request-reader-refusal-repeated",
  "request-read-duplicate",
  "request-reads-without-selector",
  "request-integer-range-empty",
  "request-integer-default-outside",
  "request-name-range-reversed",
  "request-name-range-not-one-character",
  "request-name-length-empty",
  "request-name-refused-unreachable",
  "agent-text-fill-unknown",
  "agent-tool-not-offered",
  "agent-analysis-rule-answer-unnamed",
  "agent-mcp-description-over-bound",
  "agent-mcp-description-engines-unfilled",
  "agent-reading-id-duplicate",
  "agent-reading-id-reserved",
  "agent-reading-tool-duplicate",
  "agent-reading-tool-studio",
  "agent-reading-workflow-duplicate",
  "agent-reading-field-duplicate",
  "agent-reading-field-reserved",
  "agent-reading-field-length-unpaired",
  "agent-reading-request-field-without-reader",
  "agent-reading-request-field-repeated",
  "agent-reading-refusal-duplicate",
  "agent-reading-refusal-studio",
  "agent-reading-event-duplicate",
  "agent-reading-event-studio",
  "agent-reading-verifier-misnamed",
  "agent-reading-shortfall-unpaired",
  "agent-reading-shortfall-duplicate",
  "agent-reading-shortfall-studio",
  "agent-reading-text-over-bound",
  "agent-reading-call-not-offered",
  "agent-reading-call-unused",
  "agent-card-change-studio",
  "agent-card-reading-not-stated",
  "agent-card-reading-not-cited",
  "agent-card-field-duplicate",
  "agent-card-field-reserved",
  "agent-card-field-length-unpaired",
  "agent-card-leaves-over-bound",
  "agent-card-refusal-repeated",
  "agent-card-fill-not-taken",
  "agent-card-text-over-bound",
  "statistics-without-catalog-read",
  "catalog-capture-without-catalog-read",
  "capture-kind-word-duplicate",
  "plan-estimate-prefix-executes",
  "plan-reading-without-estimate",
  "object-model-missing",
  "object-level-duplicate",
  "object-level-order",
  "object-kind-duplicate",
  "object-kind-unstated",
  "object-kind-open-named",
  "object-row-activation-duplicate",
  "object-source-inconsistent",
  "object-source-not-offered",
  "object-key-scan-missing",
  "object-key-scan-not-offered",
  "key-scan-count-inverted",
  "key-scan-levels-separator",
  "key-scan-levels-spelling",
  "key-scan-root-kind-container",
  "key-scan-root-kind-unlisted",
  "key-scan-database-level",
  "key-scan-database-field",
  "object-edit-without-source",
  "object-edit-no-kind",
  "object-edit-path-absent",
  "agent-walk-none-reads-containers",
  "agent-walk-none-schema-diff",
  "agent-walk-none-unlisted",
  "server-level-field-undeclared",
  "server-level-field-role",
  "server-level-model-unstated",
  "server-level-catalog-declared",
  "server-level-key-scan",
  "server-level-local-file",
  "request-member-duplicate",
  "request-template-unaddressed",
  "dialect-requests-twice",
  "dialect-request-count",
  "row-actions-unwritten",
  "row-action-function-unused",
  "console-route-method-undeclared",
  "console-route-duplicate",
  "console-route-params-mismatch",
  "console-key-duplicate",
  "console-query-words",
  "tokenizer-with-console",
  "tokenizer-pattern-outside-subset",
  "tokenizer-pattern-matches-empty",
  "tokenizer-pattern-too-large",
  "tokenizer-state-duplicate",
  "tokenizer-state-undeclared",
  "tokenizer-state-shape",
  "tokenizer-transition-twice",
  "tokenizer-word-list-duplicate",
  "tokenizer-word-list-undeclared",
  "tokenizer-word-twice",
  "completion-without-tokenizer",
  "completion-kind-undeclared",
  "completion-reader-count",
  "completion-arguments-reader",
  "completion-list-duplicate",
  "completion-list-undeclared",
  "completion-state-undeclared",
  "completion-state-shape",
  "completion-join-shape",
  "completion-escape-twice",
  "completion-command-duplicate",
  "completion-flag-value-shape",
  "completion-too-large",
  "address-list-undeclared",
  "address-list-segments",
  "execute-sessions-honours-mismatch",
  "caution-id-duplicate",
  "caution-value-duplicate",
  "caution-slot-undeclared",
  "caution-value-unslotted",
  "caution-sentence-one-unread",
  "caution-sentence-one-unslotted",
  "migration-decline-fill-unknown",
  "migration-ddl-without-sql-writing",
  "column-removal-kind-undeclared",
  "create-table-key-type-unlisted",
  "icon-stroke-unfilled",
  "sample-without-local-file",
  "discovery-without-default-port",
  "discovery-image-duplicate",
  "discovery-env-match-undeclared",
  "discovery-env-match-duplicate",
  "discovery-label-duplicate",
  "discovery-variant-unmatched",
  "resource-discovery-without-default-port",
  "resource-kind-slug-duplicate",
  "resource-kind-resource-duplicate",
  "resource-kind-label-duplicate",
  "resource-field-id-duplicate",
  "resource-field-id-slot",
  "resource-field-reference-unknown",
  "resource-field-absent-misplaced",
  "resource-template-slot-unknown",
  "resource-secret-key-repeated",
  "resource-supplied-key-unkept",
  "resource-supplied-secret-untyped",
  "resource-default-user-beside-fields",
  "resource-refusal-id-duplicate",
  "resource-refusal-slot-unknown",
  "resource-pointer-outside-spec",
] as const);

export type SchemaRefusalRule = (typeof SCHEMA_REFUSAL_RULES)[number];

/** A manifest the schema, or a rule it cannot state, refuses: the rule, where, and for a key its name. */
export interface SchemaRefusal {
  readonly code: "PROVIDER_SCHEMA_INVALID";
  readonly rule: SchemaRefusalRule;
  /** A JSON Pointer into the value validated; the empty string is its top level. */
  readonly pointer: string;
  /** The key, for an unknown or a missing one. */
  readonly key?: string;
}

/** A manifest built against a contract this schema does not serve, named by the contract it declares. */
export interface ContractRefusal {
  readonly code: "PROVIDER_CONTRACT_UNSUPPORTED";
  readonly contract: string;
}

export type ManifestRefusal = SchemaRefusal | ContractRefusal;

export type ManifestVerdict =
  | { readonly admitted: true; readonly manifest: ProviderManifest }
  | { readonly admitted: false; readonly refusals: readonly ManifestRefusal[] };

export type EngineVerdict =
  | { readonly admitted: true; readonly engine: EngineDeclaration }
  | { readonly admitted: false; readonly refusals: readonly SchemaRefusal[] };

export interface ManifestValidator {
  /** The contract this schema serves, `MAJOR.MINOR`. */
  readonly contract: string;
  /** Reads a whole manifest. */
  readonly validate: (value: unknown) => ManifestVerdict;
  /** Reads one engine declaration, `#/$defs/engineDeclaration`, with the rules of its own connection. */
  readonly validateEngine: (value: unknown) => EngineVerdict;
}

/** Thrown when the schema bytes given are not the schema this SDK was built with. */
export class ManifestSchemaDigestError extends Error {
  readonly expected: string;
  readonly actual: string;

  constructor(expected: string, actual: string) {
    super(
      `The provider manifest schema given has SHA-256 ${actual}, not ${expected}, the digest of the schema this SDK was built with: load the manifest.schema.json file this SDK ships.`,
    );
    this.name = "ManifestSchemaDigestError";
    this.expected = expected;
    this.actual = actual;
  }
}

/** The schema rule each ajv keyword the schema uses is refused under. */
const RULE_OF_KEYWORD: Readonly<Record<string, SchemaRefusalRule>> = Object.freeze({
  additionalProperties: "unknown-key",
  required: "missing-key",
  type: "wrong-type",
  enum: "value-not-allowed",
  const: "value-not-allowed",
  pattern: "pattern-mismatch",
  minimum: "out-of-range",
  maximum: "out-of-range",
  minLength: "out-of-range",
  maxLength: "out-of-range",
  minItems: "too-few",
  minProperties: "too-few",
  maxItems: "too-many",
  uniqueItems: "duplicate",
  oneOf: "no-variant",
  anyOf: "no-variant",
});

type AjvError = Pick<ErrorObject, "keyword" | "instancePath" | "params">;

function schemaRefusal(rule: SchemaRefusalRule, pointer: string, key?: string): SchemaRefusal {
  return key === undefined
    ? { code: "PROVIDER_SCHEMA_INVALID", rule, pointer }
    : { code: "PROVIDER_SCHEMA_INVALID", rule, pointer, key };
}

/** Whether `pointer` is `parent` or lies under it, compared by whole reference token. */
function within(pointer: string, parent: string): boolean {
  return pointer === parent || pointer.startsWith(`${parent}/`);
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Refusals sorted by pointer, then rule, then key, with exact repeats removed. */
function ordered(refusals: readonly SchemaRefusal[]): SchemaRefusal[] {
  const sorted = [...refusals].sort(
    (a, b) => compareText(a.pointer, b.pointer) || compareText(a.rule, b.rule) || compareText(a.key ?? "", b.key ?? ""),
  );
  return sorted.filter(
    (item, index) =>
      index === 0 ||
      item.pointer !== sorted[index - 1]?.pointer ||
      item.rule !== sorted[index - 1]?.rule ||
      item.key !== sorted[index - 1]?.key,
  );
}

/**
 * ajv's errors as refusals. A failed `oneOf` or `anyOf` is one `no-variant` refusal at its pointer, and every error at
 * or under that pointer, which only its branches can report since the schema's generator keeps each alone in its
 * schema, is dropped. A repeated item is refused at the later of the two indices ajv names, `i` and `j`, whose order depends on
 * whether the list's items schema states a type. A keyword no rule maps is thrown by name: it means the schema uses a
 * keyword this validator does not read.
 */
export function refusalsOf(errors: readonly AjvError[]): SchemaRefusal[] {
  const variants = errors
    .filter((error) => error.keyword === "oneOf" || error.keyword === "anyOf")
    .map((error) => error.instancePath);
  const outermost = variants.filter(
    (pointer) => !variants.some((other) => other !== pointer && within(pointer, other)),
  );
  const refusals: SchemaRefusal[] = outermost.map((pointer) => schemaRefusal("no-variant", pointer));
  for (const error of errors) {
    if (variants.some((pointer) => within(error.instancePath, pointer))) continue;
    if (!Object.hasOwn(RULE_OF_KEYWORD, error.keyword)) {
      throw new Error(`ajv reported the keyword "${error.keyword}", which no manifest refusal rule maps`);
    }
    const rule = RULE_OF_KEYWORD[error.keyword] as SchemaRefusalRule;
    const params = error.params as Record<string, unknown>;
    if (rule === "unknown-key")
      refusals.push(schemaRefusal(rule, error.instancePath, String(params.additionalProperty)));
    else if (rule === "missing-key")
      refusals.push(schemaRefusal(rule, error.instancePath, String(params.missingProperty)));
    else if (rule === "duplicate") {
      refusals.push(schemaRefusal(rule, `${error.instancePath}/${Math.max(Number(params.i), Number(params.j))}`));
    } else refusals.push(schemaRefusal(rule, error.instancePath));
  }
  return ordered(refusals);
}

/**
 * A member of `ABSENT_READINGS` by the names of its path, with its absent reading: null, false or an empty list, or true
 * for a claim whose restrictive value is true.
 */
type AbsentReadingPath = readonly [names: readonly string[], reading: null | boolean | readonly never[]];

/**
 * The members of `ABSENT_READINGS` of an engine, those rooted at `engines[]`, each by the names of its path below the
 * engine; or, for `"package"`, the members of the package, each by the names of its path below the manifest.
 */
function absentReadingPaths(owner: "engine" | "package"): readonly AbsentReadingPath[] {
  return Object.entries(ABSENT_READINGS satisfies Readonly<Record<string, null | boolean | readonly never[]>>).flatMap(
    ([member, reading]): AbsentReadingPath[] => {
      const names = member.split(".");
      const ofEngine = names[0] === "engines[]";
      if (owner === "engine") return ofEngine ? [[names.slice(1), reading]] : [];
      return ofEngine ? [] : [[names, reading]];
    },
  );
}

/** The members of `ABSENT_READINGS` of an engine (`absentReadingPaths`). */
const ABSENT_READING_PATHS = absentReadingPaths("engine");
/** The members of `ABSENT_READINGS` of the package (`absentReadingPaths`). */
const PACKAGE_ABSENT_READING_PATHS = absentReadingPaths("package");

/**
 * Whether `value` is `reading`: every reading is null, a boolean or an empty list, so this is their deep equality.
 */
function isReading(value: unknown, reading: null | boolean | readonly never[]): boolean {
  return Array.isArray(reading) ? Array.isArray(value) && value.length === 0 : value === reading;
}

/**
 * The statements under `value`, at `pointer`, of the member `names` reaches that state its absent reading `reading`,
 * each as one `default-stated` refusal at the statement's pointer. The walk reads own data properties only and every
 * item of a list on the path (a name ending in `[]`), and passes over any value of another shape, which the schema
 * refuses on its own.
 */
function statedReadings(
  value: unknown,
  names: readonly string[],
  pointer: string,
  reading: null | boolean | readonly never[],
): SchemaRefusal[] {
  const [segment, ...rest] = names;
  if (segment === undefined) return isReading(value, reading) ? [schemaRefusal("default-stated", pointer)] : [];
  if (typeof value !== "object" || value === null || Array.isArray(value)) return [];
  const list = segment.endsWith("[]");
  const name = list ? segment.slice(0, -"[]".length) : segment;
  const property = Object.getOwnPropertyDescriptor(value, name);
  if (property === undefined || !Object.hasOwn(property, "value")) return [];
  const at = `${pointer}/${name}`;
  if (!list) return statedReadings(property.value, rest, at, reading);
  const items: unknown = property.value;
  if (!Array.isArray(items)) return [];
  return items.flatMap((item, index) => statedReadings(item, rest, `${at}/${index}`, reading));
}

/**
 * The statements of `engine`, an engine declaration at `at`, of an optional member at the value its absence already
 * reads as (`ABSENT_READINGS`), each refused as `default-stated` at its pointer: absence is the member's one spelling of
 * that value. The schema's shape refuses each such statement too; this names the cause, for every member alike.
 */
function defaultStatedRefusals(engine: unknown, at: string): SchemaRefusal[] {
  return ABSENT_READING_PATHS.flatMap(([names, reading]) => statedReadings(engine, names, at, reading));
}

/**
 * The `default-stated` refusals of `manifest`, a value the envelope admitted: those of the package's own members, then
 * those of every engine (`defaultStatedRefusals`).
 */
function manifestDefaultStatedRefusals(manifest: unknown): SchemaRefusal[] {
  const stated = PACKAGE_ABSENT_READING_PATHS.flatMap(([names, reading]) =>
    statedReadings(manifest, names, "", reading),
  );
  const engines = (manifest as { engines?: unknown }).engines;
  if (!Array.isArray(engines)) return stated;
  return [...stated, ...engines.flatMap((engine, index) => defaultStatedRefusals(engine, `/engines/${index}`))];
}

/**
 * `schema`, the schema's refusals of a value, with `stated`, its `default-stated` refusals: a refusal of the shape at
 * the pointer of a `default-stated` one is dropped, since it refuses the same statement for the same cause, and one at
 * another pointer, a `no-variant` at a parent among them, is kept.
 */
function withDefaultsStated(schema: readonly SchemaRefusal[], stated: readonly SchemaRefusal[]): SchemaRefusal[] {
  const pointers = new Set(stated.map(({ pointer }) => pointer));
  return ordered([...schema.filter(({ pointer }) => !pointers.has(pointer)), ...stated]);
}

/**
 * The vocabularies of the schema the rules read: the contract's connection field names, the members of a stored
 * connection that are no field, the generic fence tags, the kinds of a bare type family in
 * the schema's order, and the TLS modes in the schema's order.
 */
interface FieldVocabularies {
  readonly fieldNames: ReadonlySet<string>;
  readonly recordMembers: ReadonlySet<string>;
  readonly genericFenceTags: ReadonlySet<string>;
  /** The inferred kinds of a bare type family, in the order of the schema's `typeFamilies`. */
  readonly typeFamilyKinds: readonly (keyof TypeFamilies)[];
  /** The TLS modes, in the order of the schema's `tlsMode`. */
  readonly tlsModes: readonly TlsMode[];
}

/**
 * The rules of an engine's connection dialog the schema cannot state, at pointers under `at`. Every entry names a field
 * the engine takes, once per list. Every select field the engine takes has its choices, a select field being a field
 * the engine declares for itself with a select control, only a select field has
 * choices, and no two choices of a field share a value. A condition reads a field with no
 * condition of its own, and on a field with choices names one of them. An absent value is for a field a condition reads
 * and, where the field has choices, is one of them; every select field a condition reads has one. Where an entry is
 * repeated, the first is the one the other rules read.
 */
function dialogRuleRefusals(
  connection: EngineDeclaration["connection"],
  at: string,
  vocabularies: FieldVocabularies,
): SchemaRefusal[] {
  const refusals: SchemaRefusal[] = [];
  // A dialog leaves out each list it has no entry for, its conditions where it draws every field, its order where it
  // keeps its own, and is itself left out where it states none of them.
  const { dialog } = connection;
  const options = dialog?.options ?? absentReading("engines[].connection.dialog.options");
  const shownWhen = dialog?.shownWhen ?? absentReading("engines[].connection.dialog.shownWhen");
  const absentValues = dialog?.absentValues ?? absentReading("engines[].connection.dialog.absentValues");
  const base = `${at}/connection/dialog`;
  const fields = new Set<string>(connection.fields);
  const declaredSelects = new Set<string>(
    (connection.declaredFields ?? absentReading("engines[].connection.declaredFields"))
      .filter((entry) => entry.dialog?.control.kind === "select")
      .map(({ name }) => name),
  );
  const isSelect = (field: string) => declaredSelects.has(field);
  const entryLists = [
    ["labels", dialog?.labels ?? absentReading("engines[].connection.dialog.labels")],
    ["hints", dialog?.hints ?? absentReading("engines[].connection.dialog.hints")],
    ["placeholders", dialog?.placeholders ?? absentReading("engines[].connection.dialog.placeholders")],
    ["options", options],
    ["shownWhen", shownWhen],
    ["absentValues", absentValues],
  ] as const;
  for (const [list, entries] of entryLists) {
    const seen = new Set<string>();
    entries.forEach(({ field }, index) => {
      const pointer = `${base}/${list}/${index}/field`;
      if (!fields.has(field)) refusals.push(schemaRefusal("field-undeclared", pointer));
      if (seen.has(field)) refusals.push(schemaRefusal("dialog-entry-duplicate", pointer));
      seen.add(field);
    });
  }
  (dialog?.order ?? absentReading("engines[].connection.dialog.order")).forEach((field, index) => {
    if (!fields.has(field)) refusals.push(schemaRefusal("field-undeclared", `${base}/order/${index}`));
  });

  const choicesOf = new Map<string, ReadonlySet<string>>();
  options.forEach((entry, index) => {
    const values = new Set<string>();
    entry.choices.forEach((choice, position) => {
      if (values.has(choice.value)) {
        refusals.push(schemaRefusal("option-value-duplicate", `${base}/options/${index}/choices/${position}/value`));
      }
      values.add(choice.value);
    });
    if (!choicesOf.has(entry.field)) choicesOf.set(entry.field, values);
    if (fields.has(entry.field) && !isSelect(entry.field)) {
      refusals.push(schemaRefusal("options-not-select", `${base}/options/${index}/field`));
    }
  });
  connection.fields.forEach((field, index) => {
    if (isSelect(field) && !choicesOf.has(field)) {
      refusals.push(schemaRefusal("options-missing", `${at}/connection/fields/${index}`));
    }
  });

  const conditioned = new Set<string>(shownWhen.map((entry) => entry.field));
  const read = new Set<string>(shownWhen.map((entry) => entry.when.field));
  const absent = new Set<string>(absentValues.map((entry) => entry.field));
  shownWhen.forEach(({ when }, index) => {
    const pointer = `${base}/shownWhen/${index}/when`;
    if (!fields.has(when.field)) refusals.push(schemaRefusal("field-undeclared", `${pointer}/field`));
    if (conditioned.has(when.field)) refusals.push(schemaRefusal("shown-when-chained", `${pointer}/field`));
    const choices = choicesOf.get(when.field);
    if (choices !== undefined && !choices.has(when.equals)) {
      refusals.push(schemaRefusal("shown-when-value-not-an-option", `${pointer}/equals`));
    }
    if (isSelect(when.field) && !absent.has(when.field)) {
      refusals.push(schemaRefusal("absent-value-missing", `${pointer}/field`));
    }
  });
  absentValues.forEach((entry, index) => {
    const choices = choicesOf.get(entry.field);
    if (choices !== undefined && !choices.has(entry.value)) {
      refusals.push(schemaRefusal("absent-value-not-an-option", `${base}/absentValues/${index}/value`));
    }
    if (!read.has(entry.field))
      refusals.push(schemaRefusal("absent-value-unread", `${base}/absentValues/${index}/field`));
  });
  return refusals;
}

/**
 * The rules of an engine's Host box and credential warnings the schema cannot state, at pointers under `at`: URI schemes
 * only where the engine takes a host, a warning only on the fields it reads, and at most one `no-secret` warning.
 */
function hostAndWarningRuleRefusals(connection: EngineDeclaration["connection"], at: string): SchemaRefusal[] {
  const refusals: SchemaRefusal[] = [];
  const fields = new Set<string>(connection.fields);
  if (
    (connection.hostUriSchemes ?? absentReading("engines[].connection.hostUriSchemes")).length > 0 &&
    !fields.has("host")
  ) {
    refusals.push(schemaRefusal("host-uri-schemes-without-host", `${at}/connection/hostUriSchemes`));
  }
  let noSecretSeen = false;
  (connection.credentialWarnings ?? absentReading("engines[].connection.credentialWarnings")).forEach(
    (warning, index) => {
      const pointer = `${at}/connection/credentialWarnings/${index}`;
      const reads = warning.kind === "pair" ? ["user", "password"] : ["password"];
      if (!reads.every((field) => fields.has(field))) {
        refusals.push(schemaRefusal("credential-warning-field-undeclared", pointer));
      }
      if (warning.kind === "no-secret") {
        if (noSecretSeen) refusals.push(schemaRefusal("no-secret-warning-duplicate", pointer));
        noSecretSeen = true;
      }
    },
  );
  return refusals;
}

/** The schemes a URL reader rewrites the host of and drops the default port of, so a package reading one with `URL` and Studio's reader would disagree. */
const SPECIAL_URL_SCHEMES: readonly string[] = Object.freeze(["http", "https", "ws", "wss", "ftp", "file"]);

/**
 * The rules of an engine's host endpoint the schema cannot state, at pointers under `at`: the URL is the engine's whole
 * address, so the engine takes a host field and no port field, and nothing else reads the host as a bare host and a
 * port (host URI schemes, a connection string URL form); each scheme is listed once, and none is a scheme the runtime's
 * URL reader rewrites the host of.
 */
function hostEndpointRuleRefusals(connection: EngineDeclaration["connection"], at: string): SchemaRefusal[] {
  const { hostEndpoint } = connection;
  if (hostEndpoint === undefined) return [];
  const refusals: SchemaRefusal[] = [];
  const pointer = `${at}/connection/hostEndpoint`;
  const fields = new Set<string>(connection.fields);
  if (!fields.has("host")) refusals.push(schemaRefusal("host-endpoint-without-host", pointer));
  if (fields.has("port")) refusals.push(schemaRefusal("host-endpoint-with-port", pointer));
  if ((connection.hostUriSchemes ?? absentReading("engines[].connection.hostUriSchemes")).length > 0) {
    refusals.push(schemaRefusal("host-endpoint-with-host-uri-schemes", pointer));
  }
  if (connection.connectionString?.paste?.urlForm !== undefined) {
    refusals.push(schemaRefusal("host-endpoint-with-url-form", pointer));
  }
  const listed = new Set<string>();
  hostEndpoint.schemes.forEach(({ scheme }, index) => {
    const schemePointer = `${pointer}/schemes/${index}/scheme`;
    if (listed.has(scheme)) refusals.push(schemaRefusal("host-endpoint-scheme-duplicate", schemePointer));
    if (SPECIAL_URL_SCHEMES.includes(scheme))
      refusals.push(schemaRefusal("host-endpoint-special-scheme", schemePointer));
    listed.add(scheme);
  });
  return refusals;
}

/**
 * The rules of an engine's host reading the schema cannot state, at pointers under `at`: the reading names the host of
 * the host field, which nothing else reads as a bare host (an SSH tunnel's far end, host URI schemes) or as an endpoint
 * URL; each form's pattern compiles and holds no group every browser does not read alike, since the dialog compiles it.
 */
function hostReadingRuleRefusals(connection: EngineDeclaration["connection"], at: string): SchemaRefusal[] {
  const { hostReading } = connection;
  if (hostReading === undefined) return [];
  const refusals: SchemaRefusal[] = [];
  const pointer = `${at}/connection/hostReading`;
  if (!(connection.fields as readonly string[]).includes("host")) {
    refusals.push(schemaRefusal("host-reading-without-host", pointer));
  }
  if (connection.sshTunnel.offered) refusals.push(schemaRefusal("host-reading-with-ssh-tunnel", pointer));
  if (connection.hostEndpoint !== undefined) refusals.push(schemaRefusal("host-reading-with-host-endpoint", pointer));
  if ((connection.hostUriSchemes ?? absentReading("engines[].connection.hostUriSchemes")).length > 0) {
    refusals.push(schemaRefusal("host-reading-with-host-uri-schemes", pointer));
  }
  hostReading.forms.forEach(({ pattern }, index) => {
    refusals.push(...clausePatternRefusal(pattern.source, pattern.flags, `${pointer}/forms/${index}/pattern/source`));
  });
  return refusals;
}

/** The contract's connection fields whose value is no text: a port is a number and the cleartext consent a boolean. */
const NON_TEXT_FIELDS: readonly string[] = Object.freeze(["port", "allowInsecureAuth"]);

/**
 * The rules of an engine's billed compute the schema cannot state, at pointers under `at`: in the named form, each
 * listed field is a field the engine takes that holds text, and the form names a field or a host domain, since one
 * that names neither would state billed compute no connection ever resumes.
 */
function billedComputeRuleRefusals(connection: EngineDeclaration["connection"], at: string): SchemaRefusal[] {
  const { billedCompute } = connection;
  if (billedCompute === undefined || billedCompute.resumedWhen === "always") return [];
  const refusals: SchemaRefusal[] = [];
  const pointer = `${at}/connection/billedCompute`;
  const fields = new Set<string>(connection.fields);
  billedCompute.fields.forEach((field, index) => {
    if (!fields.has(field) || NON_TEXT_FIELDS.includes(field)) {
      refusals.push(schemaRefusal("billed-compute-field-not-taken", `${pointer}/fields/${index}`));
    }
  });
  if (billedCompute.fields.length === 0 && billedCompute.hostDomains.length === 0) {
    refusals.push(schemaRefusal("billed-compute-names-nothing", pointer));
  }
  return refusals;
}

/**
 * `source` compiled with `flags` as a JavaScript regular expression, or null where it does not compile; the error,
 * which quotes the source, is dropped.
 */
function compiled(source: string, flags: string): RegExp | null {
  try {
    return new RegExp(source, flags);
  } catch {
    return null;
  }
}

/**
 * The rules of an engine's field rules the schema cannot state, at pointers under `at`. A rule names a field the engine
 * takes, at most one rule per field, and states at least one check; its pattern compiles with its flags, and its
 * character range does not end before it starts. A repeated rule is refused, at the second and every later rule for the
 * field, so no reader meets two rules for one field.
 */
function fieldRuleRefusals(connection: EngineDeclaration["connection"], at: string): SchemaRefusal[] {
  const refusals: SchemaRefusal[] = [];
  const fields = new Set<string>(connection.fields);
  const seen = new Set<string>();
  (connection.fieldRules ?? absentReading("engines[].connection.fieldRules")).forEach((rule, index) => {
    const pointer = `${at}/connection/fieldRules/${index}`;
    if (!fields.has(rule.field)) refusals.push(schemaRefusal("field-undeclared", `${pointer}/field`));
    if (seen.has(rule.field)) refusals.push(schemaRefusal("field-rule-duplicate", `${pointer}/field`));
    seen.add(rule.field);
    const required = rule.required ?? absentReading("engines[].connection.fieldRules[].required");
    const format = rule.format ?? absentReading("engines[].connection.fieldRules[].format");
    const charRange = rule.charRange ?? absentReading("engines[].connection.fieldRules[].charRange");
    if (required === null && format === null && charRange === null) {
      refusals.push(schemaRefusal("field-rule-empty", pointer));
    }
    if (format !== null && compiled(format.pattern.source, format.pattern.flags) === null) {
      refusals.push(schemaRefusal("pattern-invalid", `${pointer}/format/pattern/source`));
    }
    if (charRange !== null && charRange.min > charRange.max) {
      refusals.push(schemaRefusal("char-range-inverted", `${pointer}/charRange`));
    }
  });
  return refusals;
}

/**
 * Whether `source` holds a group every runtime that compiles a clause pattern reads alike. Studio compiles an engine's
 * trailing limit clauses and unpaged endings on the server, under Bun or Node.js, and the trailing limit clauses also in
 * every browser Studio supports, and two forms are read by the first two and not by every one of the browsers: an
 * inline modifier group, `(?i:` or `(?-i:`, and a named group, `(?<name>`, which the duplicate named group extends. The
 * scan reads `source` left to right, skipping each escape (a backslash and the character after it) and each character
 * class whole, so an escaped `\(` and a `(` inside `[...]` open no group, and refuses a `(?` followed by a modifier
 * letter or a hyphen, or by a `<` that opens no lookbehind (`(?<=` and `(?<!`); every other group is admitted.
 */
function portablePattern(source: string): boolean {
  let index = 0;
  while (index < source.length) {
    const character = source[index];
    if (character === "\\") {
      index += 2;
    } else if (character === "[") {
      index += 1;
      while (index < source.length && source[index] !== "]") index += source[index] === "\\" ? 2 : 1;
      index += 1;
    } else if (character === "(" && source[index + 1] === "?") {
      const opener = source[index + 2];
      if (opener === "-" || (opener !== undefined && /[a-z]/i.test(opener))) return false;
      if (opener === "<" && source[index + 3] !== "=" && source[index + 3] !== "!") return false;
      index += 2;
    } else {
      index += 1;
    }
  }
  return true;
}

/**
 * The refusal of the clause pattern `source` with `flags` at `pointer`, or none: `pattern-not-portable` where it holds a
 * group `portablePattern` refuses, read before and whatever any runtime compiles, and `pattern-invalid` where it does
 * not compile with its flags.
 */
function clausePatternRefusal(source: string, flags: string, pointer: string): SchemaRefusal[] {
  if (!portablePattern(source)) return [schemaRefusal("pattern-not-portable", pointer)];
  return compiled(source, flags) === null ? [schemaRefusal("pattern-invalid", pointer)] : [];
}

/**
 * Whether `source`'s closing `$` is escaped: an odd run of backslashes stands before it, so it matches a dollar sign
 * and never anchors a statement's end, though the schema's rule that a source closes with `$` admits it.
 */
function endEscaped(source: string): boolean {
  let backslashes = 0;
  for (let index = source.length - 2; index >= 0 && source[index] === "\\"; index -= 1) backslashes += 1;
  return backslashes % 2 === 1;
}

/**
 * The refusal of the unpaged ending `source` with `flags` at `pointer`, or none: a clause pattern's refusal
 * (`clausePatternRefusal`), and otherwise `pattern-end-escaped` where its closing `$` is escaped (`endEscaped`).
 */
function endingPatternRefusal(source: string, flags: string, pointer: string): SchemaRefusal[] {
  const refusals = clausePatternRefusal(source, flags, pointer);
  if (refusals.length > 0) return refusals;
  return endEscaped(source) ? [schemaRefusal("pattern-end-escaped", pointer)] : [];
}

/**
 * The rules of an engine's clause patterns the schema cannot state, at pointers under `at`: each trailing limit
 * clause's source and each unpaged ending's source compiles with its flags and holds no group `portablePattern`
 * refuses (`clausePatternRefusal`), and each unpaged ending's closing `$` is unescaped (`endingPatternRefusal`). An
 * engine that leaves its `sqlText` out states no clause, so none is refused.
 */
function clausePatternRefusals(engine: EngineDeclaration, at: string): SchemaRefusal[] {
  const sqlText = engine.sqlText ?? absentReading("engines[].sqlText");
  if (sqlText === null) return [];
  const clauses = sqlText.grammar.trailingLimitClauses.flatMap(({ source, flags }, index) =>
    clausePatternRefusal(source, flags, `${at}/sqlText/grammar/trailingLimitClauses/${index}/source`),
  );
  const endings = (sqlText.paging?.unpagedEndings ?? absentReading("engines[].sqlText.paging.unpagedEndings")).flatMap(
    ({ source, flags }, index) =>
      endingPatternRefusal(source, flags, `${at}/sqlText/paging/unpagedEndings/${index}/source`),
  );
  return [...clauses, ...endings];
}

/**
 * The rules of an engine's completion quoting stated as data the schema cannot state, at pointers under `at`: the bare
 * name pattern compiles with no flag, holds no group `portablePattern` refuses and closes with an unescaped `$`
 * (`endingPatternRefusal`), and an engine that offers names quoted by data reads a quoted qualifier back by data
 * (`completion-quoting-unread`), so a name it offers quoted completes its columns after the dot; a reading left out
 * reads as none. An engine that leaves its `sqlText` out, or whose segment quoting is null, states none of these, so
 * none is refused.
 */
function completionQuotingRefusals(engine: EngineDeclaration, at: string): SchemaRefusal[] {
  const completion = engine.sqlText?.completion;
  if (completion === undefined || completion.formatSegment === null) return [];
  const pointer = `${at}/sqlText/completion`;
  const refusals = endingPatternRefusal(completion.formatSegment.bareName, "", `${pointer}/formatSegment/bareName`);
  const reading = completion.readQuotedQualifier ?? absentReading("engines[].sqlText.completion.readQuotedQualifier");
  if (reading === null) {
    refusals.push(schemaRefusal("completion-quoting-unread", `${pointer}/readQuotedQualifier`));
  }
  return refusals;
}

/**
 * The rules of an engine's read query forms the schema cannot state, at their
 * pointers under `at`: `run_read_query` takes its paging words from exactly one place, the clause of `sqlText.paging`
 * or the forms' own `sessionPaging`, for an engine whose session writes its own page. Forms that state neither could
 * never be served (`read-query-forms-without-paging`), and forms that state both would say two pagings
 * (`read-query-forms-two-pagings`).
 */
function readQueryFormsRefusals(engine: EngineDeclaration, at: string): SchemaRefusal[] {
  const forms = engine.sqlText?.readQueryForms;
  if (forms === undefined) return [];
  const hostPaged = engine.sqlText?.paging !== undefined;
  if (forms.sessionPaging === undefined) {
    return hostPaged ? [] : [schemaRefusal("read-query-forms-without-paging", `${at}/sqlText/readQueryForms`)];
  }
  return hostPaged ? [schemaRefusal("read-query-forms-two-pagings", `${at}/sqlText/readQueryForms/sessionPaging`)] : [];
}

/**
 * The rules of an engine's SQL statement facts the schema cannot state, at their pointer under `at`: they are read only
 * for an engine whose query language is SQL, since only an SQL engine's statements are written by Studio's SQL
 * generators; the written-in words of an engine stating statement language data are that data's agent text
 * `writtenIn`, their one home; request functions are named beside a dialect row naming none, since an object's
 * requests have one writer; a row bound at the head is stated beside the TOP clause the engine's update target reader
 * steps past (`sqlText.updateTarget.selectListHeads`), since otherwise every Generate Query statement Studio writes for
 * the engine would read as a list whose first item is `TOP 100 ...`, and its rows could never be edited inline; and a
 * member stating every fact at its none value says what the member left out says, so "states none" has one spelling.
 * Written-in words left out read as none.
 */
function sqlStatementsRefusals(engine: EngineDeclaration, at: string): SchemaRefusal[] {
  const facts = engine.sqlStatements;
  if (facts === undefined) return [];
  const pointer = `${at}/sqlStatements`;
  if (engine.editor.language.queryLanguage !== "sql") return [schemaRefusal("sql-statements-without-sql", pointer)];
  const writtenIn = facts.writtenIn ?? absentReading("engines[].sqlStatements.writtenIn");
  if (writtenIn !== null && engine.statementLanguageData !== undefined) {
    return [schemaRefusal("written-in-beside-language-data", `${pointer}/writtenIn`)];
  }
  if (facts.requestFunctions !== null && engine.editor.dialect?.requestFunctions !== undefined) {
    return [schemaRefusal("sql-requests-beside-dialect", `${pointer}/requestFunctions`)];
  }
  if (facts.selectRowBound === "top" && engine.sqlText?.updateTarget.selectListHeads?.includes("top") !== true) {
    return [schemaRefusal("select-row-bound-unread", `${pointer}/selectRowBound`)];
  }
  const statesNone =
    facts.identifierQuoting === null &&
    facts.terminator === "semicolon" &&
    facts.previewTimeWindow === null &&
    writtenIn === null &&
    facts.selectRowBound === "limit" &&
    facts.constantPredicate &&
    facts.multiRowInsert &&
    facts.countExpression === "COUNT(*)" &&
    facts.requestFunctions === null;
  return statesNone ? [schemaRefusal("sql-statements-empty", pointer)] : [];
}

/**
 * How many capturing groups the compiled `pattern` has. `exec` answers one slot per capturing group plus one for the
 * match (ECMAScript's RegExpBuiltinExec), and an empty alternative put before the source matches the empty string at
 * once, so the count is exact without reading the source: a group the matching alternative never enters is still a
 * slot, undefined. The empty alternative goes first because alternatives are tried left to right: the declared pattern
 * is never entered, so a pattern that backtracks without end on the empty string is counted as quickly as any other.
 */
function capturingGroups(pattern: RegExp): number {
  const answer = new RegExp(`|${pattern.source}`, pattern.flags).exec("");
  return (answer?.length ?? 0) - 1;
}

/**
 * The rules of an engine's SQL writing facts the schema cannot state, at pointers under `at`: each type pattern compiles
 * with its flags, a wrapper pattern it states captures exactly one group, the type it wraps, and no type name is named twice in
 * one table, either under two bare type families, the later kind in the schema's order refused, or by two bare
 * spellings, the later refused. The kinds are read in the schema's order, whatever order the declaration writes them in.
 * Its composite literal forms are held by `compositeLiteralRefusals`. A temporal literal stated as data states a
 * template for at least one kind, since data stating neither says what null says, so "writes every date and timestamp
 * as quoted text" has one spelling. An engine that leaves its `sqlWriting` out, or takes Studio's standard SQL writing
 * by name, states none of these facts, so none is refused (`sqlWritingFactsOf`).
 */
function sqlWritingRuleRefusals(
  engine: EngineDeclaration,
  at: string,
  vocabularies: FieldVocabularies,
): SchemaRefusal[] {
  const writing = sqlWritingFactsOf(engine);
  if (writing === null) return [];
  const refusals: SchemaRefusal[] = [];
  const { temporalLiteral } = writing;
  if (typeof temporalLiteral === "object" && temporalLiteral !== null) {
    if (temporalLiteral.date === null && temporalLiteral.timestamp === null) {
      refusals.push(schemaRefusal("temporal-literal-empty", `${at}/sqlWriting/temporalLiteral`));
    }
  }
  const base = `${at}/sqlWriting/export`;
  const { bareSpelling, typeVocabulary } = writing.export;
  // A wrapper left out is no wrapper, so only a stated one is held to its pattern and its one group.
  const patterns = [
    ["floatType", typeVocabulary.floatType],
    ["exactNumericType", typeVocabulary.exactNumericType],
    [
      "numericWrapper",
      typeVocabulary.numericWrapper ?? absentReading("engines[].sqlWriting.export.typeVocabulary.numericWrapper"),
    ],
  ] as const;
  for (const [member, stated] of patterns) {
    if (stated === null) continue;
    const { source, flags } = stated;
    const pattern = compiled(source, flags);
    const pointer = `${base}/typeVocabulary/${member}/source`;
    if (pattern === null) refusals.push(schemaRefusal("pattern-invalid", pointer));
    else if (member === "numericWrapper" && capturingGroups(pattern) !== 1) {
      refusals.push(schemaRefusal("wrapper-group-count", pointer));
    }
  }
  const families = new Set<string>();
  for (const kind of vocabularies.typeFamilyKinds) {
    (typeVocabulary.bareTypeFamily[kind] ?? []).forEach((name, index) => {
      if (families.has(name)) {
        refusals.push(schemaRefusal("type-name-duplicate", `${base}/typeVocabulary/bareTypeFamily/${kind}/${index}`));
      }
      families.add(name);
    });
  }
  const spelled = new Set<string>();
  bareSpelling.forEach(({ name }, index) => {
    if (spelled.has(name)) refusals.push(schemaRefusal("type-name-duplicate", `${base}/bareSpelling/${index}/name`));
    spelled.add(name);
  });
  const { compositeLiterals } = writing.export;
  if (compositeLiterals !== undefined) {
    refusals.push(...compositeLiteralRefusals(compositeLiterals, `${base}/compositeLiterals`));
  }
  return refusals;
}

/**
 * The rules of an engine's composite literal forms the schema cannot state, at pointers under `at`: at least one
 * container is stated, since leaving the member out is the one way to state none; no two containers share a call name
 * without regard to ASCII case, the later refused, since a declared type is recognised by its name alone; a map spelled
 * as two arrays stands only beside an array container, whose text writes each array; and the bare number pattern
 * compiles with its flags. The forms may stand beside a typed literal of the package's own, which Studio asks first for
 * a cell and for each element inside a container, the forms writing a container it answers null for.
 */
function compositeLiteralRefusals(forms: CompositeLiterals, at: string): SchemaRefusal[] {
  const refusals: SchemaRefusal[] = [];
  const { array, map, row, numberType } = forms;
  if (array === null && map === null && row === null) refusals.push(schemaRefusal("composite-literals-empty", at));
  const named = new Set<string>();
  for (const [member, form] of [
    ["array", array],
    ["map", map],
    ["row", row],
  ] as const) {
    if (form === null || !("name" in form)) continue;
    const name = form.name.toLowerCase();
    if (named.has(name)) refusals.push(schemaRefusal("composite-name-duplicate", `${at}/${member}/name`));
    named.add(name);
  }
  if (map?.spelled === "arrays" && array === null) {
    refusals.push(schemaRefusal("composite-map-arrays-without-array", `${at}/map/spelled`));
  }
  if (compiled(numberType.source, numberType.flags) === null) {
    refusals.push(schemaRefusal("pattern-invalid", `${at}/numberType/source`));
  }
  return refusals;
}

/**
 * The rules of an engine's connection string the schema cannot state, at pointers under `at`: an engine that opens a
 * local file and lists connectionString among its fields accepts the string (`local-file-string-unchecked`), since the
 * file admission reads the file's name only from a string the record accepts, and its provider would otherwise be
 * handed a string the admission never read; and only an engine that opens a local file states the acceptance
 * (`connection-string-accepted-unread`), since it says the string names the engine's file, and an engine with no file
 * takes a connection string by listing connectionString among its fields; and a scheme only on an engine whose
 * connection string reads a paste, since Studio shows a scheme as one a paste of it reads. A paste states exactly one
 * reading, a named reader or a URL form; a named reader states the prefixes it claims, since the connection dialog
 * offers it only a text it claims, and a URL form states none, since its schemes are its claims; a URL form is held by
 * `urlFormRuleRefusals`.
 */
function connectionStringRuleRefusals(connection: EngineDeclaration["connection"], at: string): SchemaRefusal[] {
  const refusals: SchemaRefusal[] = [];
  const { connectionString } = connection;
  const pointer = `${at}/connection/connectionString`;
  const accepted = connectionString?.accepted ?? absentReading("engines[].connection.connectionString.accepted");
  const listed = connection.fields.indexOf("connectionString");
  if (connection.opensLocalFile && listed !== -1 && !accepted) {
    refusals.push(schemaRefusal("local-file-string-unchecked", `${at}/connection/fields/${listed}`));
  }
  if (!connection.opensLocalFile && accepted) {
    refusals.push(schemaRefusal("connection-string-accepted-unread", `${pointer}/accepted`));
  }
  const paste = connectionString?.paste ?? absentReading("engines[].connection.connectionString.paste");
  if (paste === null) {
    if ((connectionString?.scheme ?? absentReading("engines[].connection.connectionString.scheme")) !== null) {
      refusals.push(schemaRefusal("scheme-without-paste", `${pointer}/scheme`));
    }
    return refusals;
  }
  const reader = paste.reader ?? absentReading("engines[].connection.connectionString.paste.reader");
  if (paste.urlForm === undefined) {
    if (reader === null) refusals.push(schemaRefusal("paste-reading-not-one", `${pointer}/paste/reader`));
    else if (paste.claims === undefined)
      refusals.push(schemaRefusal("paste-claims-missing", `${pointer}/paste/reader`));
    return refusals;
  }
  if (reader !== null) refusals.push(schemaRefusal("paste-reading-not-one", `${pointer}/paste/urlForm`));
  if (paste.claims !== undefined) refusals.push(schemaRefusal("paste-claims-with-url-form", `${pointer}/paste/claims`));
  refusals.push(...urlFormRuleRefusals(connection, paste.urlForm, paste.formats, pointer));
  return refusals;
}

/**
 * The rules of a paste's URL form the schema cannot state, at pointers under `pointer`, the engine's connection string:
 * the paste's formats are exactly the form's schemes, each written `<scheme>://`, in the form's order, so the Paste URL
 * box names only forms Studio's reader reads; no scheme is listed twice; the scheme shown for the engine is one the form
 * lists; the engine declares the host, port and password fields the form always fills, and the user and database
 * fields where the form fills them; and each scheme's TLS mode is one the engine lists.
 */
function urlFormRuleRefusals(
  connection: EngineDeclaration["connection"],
  form: ConnectionStringUrlForm,
  formats: readonly string[],
  pointer: string,
): SchemaRefusal[] {
  const refusals: SchemaRefusal[] = [];
  const at = `${pointer}/paste/urlForm`;
  const written = form.schemes.map(({ scheme }) => `${scheme}://`);
  if (written.length !== formats.length || written.some((format, index) => formats[index] !== format)) {
    refusals.push(schemaRefusal("url-form-formats-differ", `${pointer}/paste/formats`));
  }
  const listed = new Set<string>();
  form.schemes.forEach(({ scheme }, index) => {
    if (listed.has(scheme)) refusals.push(schemaRefusal("url-form-scheme-duplicate", `${at}/schemes/${index}/scheme`));
    listed.add(scheme);
  });
  const scheme = connection.connectionString?.scheme ?? absentReading("engines[].connection.connectionString.scheme");
  if (scheme !== null && !listed.has(scheme))
    refusals.push(schemaRefusal("scheme-outside-url-form", `${pointer}/scheme`));
  const fields = new Set<string>(connection.fields);
  if (!["host", "port", "password"].every((field) => fields.has(field))) {
    refusals.push(schemaRefusal("url-form-field-undeclared", at));
  }
  const fillsUser = form.user ?? absentReading("engines[].connection.connectionString.paste.urlForm.user");
  if (fillsUser && !fields.has("user")) refusals.push(schemaRefusal("url-form-field-undeclared", `${at}/user`));
  if (
    (form.database ?? absentReading("engines[].connection.connectionString.paste.urlForm.database")) &&
    !fields.has("database")
  ) {
    refusals.push(schemaRefusal("url-form-field-undeclared", `${at}/database`));
  }
  const modes = new Set<string>(connection.tls.modes);
  form.schemes.forEach((stated, index) => {
    const tls = stated.tls ?? absentReading("engines[].connection.connectionString.paste.urlForm.schemes[].tls");
    if (tls !== null && !modes.has(tls)) {
      refusals.push(schemaRefusal("url-form-tls-mode-unlisted", `${at}/schemes/${index}/tls`));
    }
  });
  return refusals;
}

/**
 * The rule of an engine's TLS modes the schema cannot state, at pointers under `at`: the modes are listed in the order
 * of the schema's `tlsMode`, so each mode is refused where a mode listed before it comes later in that order. Every
 * mode is one of the vocabulary's, which the schema has already checked.
 */
function tlsModeRuleRefusals(
  connection: EngineDeclaration["connection"],
  at: string,
  order: readonly TlsMode[],
): SchemaRefusal[] {
  const refusals: SchemaRefusal[] = [];
  let highest = -1;
  connection.tls.modes.forEach((mode, index) => {
    const rank = order.indexOf(mode);
    if (rank < highest) refusals.push(schemaRefusal("tls-mode-order", `${at}/connection/tls/modes/${index}`));
    highest = Math.max(highest, rank);
  });
  return refusals;
}

/**
 * The rules of a console an engine states as data that the schema cannot state, at pointers under `at`, the editor
 * language: each route names one of the dialect's methods and repeats no
 * earlier route's method and template; its params are exactly the `{name}` placeholders its template writes, none
 * written twice; its params and its query keys each name no key twice; and a query key states words exactly where its
 * kind takes them, `positive-int-or-words` and `word-list`.
 */
function consoleDataRuleRefusals(language: EngineDeclaration["editor"]["language"], at: string): SchemaRefusal[] {
  const { consoleData } = language;
  if (consoleData === undefined) return [];
  const prefix = `${at}/consoleData`;
  const refusals: SchemaRefusal[] = [];
  const methods = new Set<string>(consoleData.dialect.methods);
  const routesSeen = new Set<string>();
  consoleData.routes.forEach((route, index) => {
    const pointer = `${prefix}/routes/${index}`;
    if (!methods.has(route.method))
      refusals.push(schemaRefusal("console-route-method-undeclared", `${pointer}/method`));
    const identity = `${route.method} ${route.template}`;
    if (routesSeen.has(identity)) refusals.push(schemaRefusal("console-route-duplicate", pointer));
    routesSeen.add(identity);
    const placeholders = [...route.template.matchAll(/\{([^}]*)\}/g)].map((match) => match[1] as string);
    const written = new Set(placeholders);
    const keys = {
      params: route.params ?? absentReading("engines[].editor.language.consoleData.routes[].params"),
      query: route.query ?? absentReading("engines[].editor.language.consoleData.routes[].query"),
    };
    const declared = new Set(keys.params.map(({ name }) => name));
    if (
      written.size !== placeholders.length ||
      written.size !== declared.size ||
      [...written].some((name) => !declared.has(name))
    ) {
      refusals.push(schemaRefusal("console-route-params-mismatch", `${pointer}/params`));
    }
    for (const member of ["params", "query"] as const) {
      const named = new Set<string>();
      keys[member].forEach(({ name }, keyIndex) => {
        if (named.has(name))
          refusals.push(schemaRefusal("console-key-duplicate", `${pointer}/${member}/${keyIndex}/name`));
        named.add(name);
      });
    }
    keys.query.forEach((key, keyIndex) => {
      const takesWords = key.kind === "positive-int-or-words" || key.kind === "word-list";
      if (takesWords !== (key.words !== undefined)) {
        refusals.push(schemaRefusal("console-query-words", `${pointer}/query/${keyIndex}`));
      }
    });
  });
  return refusals;
}

/**
 * The rules of a tokenizer an engine states as data that the schema cannot state, at pointers under `at`, the editor
 * language: the data stands only where the language states no console data, since a console is drawn by the console
 * layer; and every
 * rule of the tokenizer entry's `tokenizerRefusals` holds, each refused at its pointer under the data. A refusal names
 * its rule and pointer, never the pattern or word it refuses.
 */
function tokenizerDataRuleRefusals(language: EngineDeclaration["editor"]["language"], at: string): SchemaRefusal[] {
  const { tokenizerData } = language;
  if (tokenizerData === undefined) return [];
  const prefix = `${at}/tokenizerData`;
  if (language.consoleData !== undefined) return [schemaRefusal("tokenizer-with-console", prefix)];
  return tokenizerRefusals(tokenizerData).map(({ rule, pointer }) => schemaRefusal(rule, `${prefix}${pointer}`));
}

/**
 * The rules of an editor completion table an engine states as data that the schema cannot state, at pointers under
 * `at`, the editor language: the table stands only beside a tokenizer the language states as data, since a statement
 * language's position is read through that tokenizer, refused at the table with no other rule read; each object kind a
 * name list reads is one the engine's object model declares, so a declaration stating no model declares none, and one
 * every session serves, a kind served only where a session's open names it refused as `object-kind-open-named`; and
 * every rule of the completion entry's `completionRefusals` holds, each refused at its pointer under the table. A
 * refusal names its rule and pointer, never the list, word or path it refuses.
 */
/** Whether `kind` is served only by a session whose open names it, read at its absent reading where it says nothing. */
function isOpenNamed(kind: ObjectKind): boolean {
  return kind.servedWhereOpenNames ?? absentReading("engines[].objects.objectKinds[].servedWhereOpenNames");
}

/** The ids of the kinds `engine`'s object model serves only where a session's open names them; none without a model. */
function openNamedKindIds(engine: EngineDeclaration): Set<string> {
  return new Set((engine.objects?.objectKinds ?? []).filter(isOpenNamed).map(({ id }) => id));
}

function completionDataRuleRefusals(engine: EngineDeclaration, at: string): SchemaRefusal[] {
  const { completionData, tokenizerData } = engine.editor.language;
  if (completionData === undefined) return [];
  const prefix = `${at}/completionData`;
  if (tokenizerData === undefined) return [schemaRefusal("completion-without-tokenizer", prefix)];
  const kinds = new Set((engine.objects?.objectKinds ?? []).map(({ id }) => id));
  const openNamed = openNamedKindIds(engine);
  const refusals: SchemaRefusal[] = [];
  const nameLists = completionData.nameLists ?? absentReading("engines[].editor.language.completionData.nameLists");
  nameLists.forEach((list, index) => {
    list.objectKinds.forEach((kind, kindIndex) => {
      const pointer = `${prefix}/nameLists/${index}/objectKinds/${kindIndex}`;
      if (!kinds.has(kind)) refusals.push(schemaRefusal("completion-kind-undeclared", pointer));
      else if (openNamed.has(kind)) refusals.push(schemaRefusal("object-kind-open-named", pointer));
    });
  });
  for (const { rule, pointer } of completionRefusals(completionData, tokenizerData)) {
    refusals.push(schemaRefusal(rule, `${prefix}${pointer}`));
  }
  return refusals;
}

/**
 * The rules of an engine's object model address name list the schema cannot state, at the member under `at`, the
 * engine: it names a name list of the completion table the engine's editor language states, so a language stating no
 * table names none; and that list writes every segment of a path, since a list writing the first or the last alone,
 * or the object's own name, would give two objects of one kind in two containers one address. A refusal names its
 * rule and pointer, never the list it names. The list's object kinds are held to the model by `completionDataRuleRefusals`.
 */
function addressNameListRefusals(engine: EngineDeclaration, at: string): SchemaRefusal[] {
  const name = engine.objects?.addressNameList;
  if (name === undefined) return [];
  const pointer = `${at}/objects/addressNameList`;
  const { completionData } = engine.editor.language;
  if (completionData === undefined) return [schemaRefusal("address-list-undeclared", pointer)];
  const nameLists = completionData.nameLists ?? absentReading("engines[].editor.language.completionData.nameLists");
  const list = nameLists.find((candidate) => candidate.name === name);
  if (list === undefined) return [schemaRefusal("address-list-undeclared", pointer)];
  return list.segments === "all" ? [] : [schemaRefusal("address-list-segments", pointer)];
}

/**
 * The refusals of `editor`'s other explain formats, at pointers under `at`: a list stated where the explain format is
 * left out is refused at the list, since a session of an engine that offers no explain states no format it measured,
 * and an item equal to the declared format at the item, since the declared format is already one a session may state.
 */
function explainAlternativeRefusals(editor: EngineDeclaration["editor"], at: string): SchemaRefusal[] {
  const alternatives = editor.explainFormatAlternatives;
  if (alternatives === undefined) return [];
  const pointer = `${at}/explainFormatAlternatives`;
  const explainFormat = editor.explainFormat ?? absentReading("engines[].editor.explainFormat");
  if (explainFormat === null) return [schemaRefusal("explain-alternatives-without-format", pointer)];
  const refusals: SchemaRefusal[] = [];
  alternatives.forEach((format, index) => {
    if (format === explainFormat) refusals.push(schemaRefusal("explain-alternative-declared", `${pointer}/${index}`));
  });
  return refusals;
}

/**
 * The refusal of `editor`'s plan, at a pointer under `at`: a plan stated where the explain format is left out is
 * refused at the plan, since an engine that offers no explain asks and draws no plan.
 */
function editorPlanRefusals(editor: EngineDeclaration["editor"], at: string): SchemaRefusal[] {
  const plan = editor.plan ?? absentReading("engines[].editor.plan");
  const explainFormat = editor.explainFormat ?? absentReading("engines[].editor.explainFormat");
  return plan !== null && explainFormat === null ? [schemaRefusal("plan-without-format", `${at}/plan`)] : [];
}

/**
 * The rules of one engine's editor the schema cannot state, at pointers under `at`: the engine's id, always a fence tag
 * naming it, is never a generic fence tag, which names no engine; a fence alias is never the engine's own id and never
 * a generic fence tag; and a request template of its dialect names no member twice across its object member, its
 * segments and its members, in that order, since the object it writes would hold one member where the template lists
 * two, and names an object member or states segments, since a template with neither writes no member from the clicked
 * object. The other explain formats a session may state stand only beside a declared explain format and never repeat
 * it (`explainAlternativeRefusals`), and a plan stands only beside a declared explain format (`editorPlanRefusals`).
 * A dialect row naming request functions states no request templates, since a dialect's requests have one
 * writer, and offers Generate Count Query exactly where it names a count function, since no other writer writes a
 * count for it and a function no offer calls is never called; a console its language states as data keeps
 * the rules of `consoleDataRuleRefusals`; a tokenizer its language states as data keeps the rules of
 * `tokenizerDataRuleRefusals`; and a completion table its language states as data keeps the rules of
 * `completionDataRuleRefusals`.
 */
function editorRuleRefusals(engine: EngineDeclaration, at: string, vocabularies: FieldVocabularies): SchemaRefusal[] {
  const refusals: SchemaRefusal[] = [];
  if (vocabularies.genericFenceTags.has(engine.id)) refusals.push(schemaRefusal("engine-id-generic", `${at}/id`));
  (engine.editor.fenceAliases ?? absentReading("engines[].editor.fenceAliases")).forEach((alias, index) => {
    const pointer = `${at}/editor/fenceAliases/${index}`;
    if (alias === engine.id) refusals.push(schemaRefusal("fence-alias-engine-id", pointer));
    if (vocabularies.genericFenceTags.has(alias)) refusals.push(schemaRefusal("fence-alias-generic", pointer));
  });
  refusals.push(...explainAlternativeRefusals(engine.editor, `${at}/editor`));
  refusals.push(...editorPlanRefusals(engine.editor, `${at}/editor`));
  const { dialect } = engine.editor;
  const generators =
    dialect === null ? null : (dialect.generators ?? absentReading("engines[].editor.dialect.generators"));
  if (dialect !== null && dialect.requestFunctions !== undefined) {
    const pointer = `${at}/editor/dialect/requestFunctions`;
    if (generators !== null) refusals.push(schemaRefusal("dialect-requests-twice", pointer));
    const offersCount = dialect.offersCountQuery ?? absentReading("engines[].editor.dialect.offersCountQuery");
    if (offersCount !== (dialect.requestFunctions.count !== undefined)) {
      refusals.push(schemaRefusal("dialect-request-count", pointer));
    }
  }
  if (generators !== null) {
    for (const form of ["table", "select"] as const) {
      const { objectMember, members } = generators[form];
      const segments =
        generators[form].segments ?? absentReading(`engines[].editor.dialect.generators.${form}.segments`);
      const prefix = `${at}/editor/dialect/generators/${form}`;
      if (objectMember === null && segments.length === 0) {
        refusals.push(schemaRefusal("request-template-unaddressed", `${prefix}/objectMember`));
      }
      const named = new Set(objectMember === null ? [] : [objectMember]);
      const names = [
        ...segments.map(({ name }, index) => [name, `${prefix}/segments/${index}/name`] as const),
        ...members.map(({ name }, index) => [name, `${prefix}/members/${index}/name`] as const),
      ];
      for (const [name, pointer] of names) {
        if (named.has(name)) refusals.push(schemaRefusal("request-member-duplicate", pointer));
        named.add(name);
      }
    }
  }
  refusals.push(...consoleDataRuleRefusals(engine.editor.language, `${at}/editor/language`));
  refusals.push(...tokenizerDataRuleRefusals(engine.editor.language, `${at}/editor/language`));
  refusals.push(...completionDataRuleRefusals(engine, `${at}/editor/language`));
  return refusals;
}

/**
 * Whether a masking exemption's column pattern matches whole column names only, read from its source text and never
 * run: the source opens with `^`, closes with a `$` no backslash escapes and no character class holds, and holds no
 * `|` outside every group and class, so no alternative reaches past the anchors. `^a$|^b$`, anchored per alternative,
 * is refused for the group form `^(?:a|b)$`, which says the same once.
 */
function matchesWholeNames(source: string): boolean {
  if (!source.startsWith("^")) return false;
  let depth = 0;
  let inClass = false;
  let closed = false;
  for (let index = 1; index < source.length; index += 1) {
    const char = source.charAt(index);
    closed = false;
    if (char === "\\") index += 1;
    else if (inClass) inClass = char !== "]";
    else if (char === "[") inClass = true;
    else if (char === "(") depth += 1;
    else if (char === ")") depth -= 1;
    else if (char === "|" && depth === 0) return false;
    else closed = char === "$" && depth === 0;
  }
  return closed;
}

/**
 * The rules of an engine's masking exemption the schema cannot state, at pointers under `at`, none where the engine
 * leaves the exemption out (null, its absent reading): its column pattern compiles with no flag, the way Studio's masking compiles it, and, where it compiles, matches whole column names only.
 */
function maskingExemptionRefusals(exemption: MaskingExemption | null, at: string): SchemaRefusal[] {
  if (exemption === null) return [];
  const pointer = `${at}/policy/maskingExemptColumns/column`;
  if (compiled(exemption.column, "") === null) return [schemaRefusal("pattern-invalid", pointer)];
  return matchesWholeNames(exemption.column) ? [] : [schemaRefusal("masking-exemption-unanchored", pointer)];
}

/**
 * The rules of one engine's policy and MCP claims the schema cannot state, at pointers under `at`. Each checks a
 * request, never the value Studio grants it, a claim the engine leaves out read at its absent reading
 * (`absentReading`): a statement read only on an engine exposed to MCP, an agent credential required only of an engine
 * whose seeds take one, a seed agent credential only beside an agent credential form request that names a seed form
 * (`seedAgentCredentialForm`), so never beside `none`, a denied file access refusal only on an engine that reads the
 * file-access posture, and a masking exemption only of whole column names, in a pattern that compiles.
 */
function claimRuleRefusals(engine: EngineDeclaration, at: string): SchemaRefusal[] {
  const refusals: SchemaRefusal[] = [];
  const { connection, mcp, policy } = engine;
  const credential = connection.agentCredential ?? absentReading("engines[].connection.agentCredential");
  const statementRead = mcp.statementRead ?? absentReading("engines[].mcp.statementRead");
  const exposable = mcp.exposable ?? absentReading("engines[].mcp.exposable");
  if (statementRead && !exposable) {
    refusals.push(schemaRefusal("statement-read-unexposed", `${at}/mcp/statementRead`));
  }
  if (mcp.agentCredentialRequired && credential === null) {
    refusals.push(schemaRefusal("agent-credential-form-missing", `${at}/mcp/agentCredentialRequired`));
  }
  if (credential !== null && seedAgentCredentialForm(policy.agentCredentialForm) === null) {
    refusals.push(schemaRefusal("agent-credential-without-form", `${at}/connection/agentCredential`));
  }
  const refusal = policy.deniedFileAccessRefusal ?? absentReading("engines[].policy.deniedFileAccessRefusal");
  const readsPosture = policy.readsFileAccessPosture ?? absentReading("engines[].policy.readsFileAccessPosture");
  if (refusal !== null && !readsPosture) {
    refusals.push(schemaRefusal("denied-file-access-unread", `${at}/policy/deniedFileAccessRefusal`));
  }
  refusals.push(
    ...maskingExemptionRefusals(
      policy.maskingExemptColumns ?? absentReading("engines[].policy.maskingExemptColumns"),
      at,
    ),
  );
  return refusals;
}

/** The write reach `paths` sum to: open where any path is open, else guarded where any is gated, else none. */
function summaryOf(paths: WritePaths): WriteReachClaim {
  const reaches = Object.values(paths).map((path) => path.reach);
  if (reaches.includes("open")) return "open";
  return reaches.includes("gated") ? "guarded" : "none";
}

/**
 * The rules of one engine's safeguards the schema cannot state, at pointers under `at`. The write reach claim is the
 * summary of the write paths, so the request and its evidence are one statement; an absent editor path names its
 * proof, a proof left out naming none; the inline edit refusal, where the engine states one, has a type pattern that
 * compiles with no flag, the way the inline editor compiles it; and the metadata-only answer names each operation once,
 * and each column once within its operation, the later repeat refused.
 */
function safeguardRuleRefusals(engine: EngineDeclaration, at: string): SchemaRefusal[] {
  const refusals: SchemaRefusal[] = [];
  const { policy, safeguards } = engine;
  const { editor } = safeguards.writePaths;
  if (policy.writeReach !== summaryOf(safeguards.writePaths)) {
    refusals.push(schemaRefusal("write-reach-summary-differs", `${at}/policy/writeReach`));
  }
  if (
    editor.reach === "absent" &&
    (editor.proof ?? absentReading("engines[].safeguards.writePaths.editor.proof")) === null
  ) {
    refusals.push(schemaRefusal("editor-write-path-unproven", `${at}/safeguards/writePaths/editor/proof`));
  }
  const inline = safeguards.inlineEditRefusedColumns ?? absentReading("engines[].safeguards.inlineEditRefusedColumns");
  if (inline !== null && compiled(inline.type, "") === null) {
    refusals.push(schemaRefusal("pattern-invalid", `${at}/safeguards/inlineEditRefusedColumns/type`));
  }
  const operations = new Set<string>();
  safeguards.metadataOnly?.forEach(({ operation, columns }, index) => {
    const pointer = `${at}/safeguards/metadataOnly/${index}`;
    if (operations.has(operation)) refusals.push(schemaRefusal("metadata-operation-duplicate", `${pointer}/operation`));
    operations.add(operation);
    const named = new Set<string>();
    columns.forEach(({ column }, position) => {
      if (named.has(column)) {
        refusals.push(schemaRefusal("metadata-column-duplicate", `${pointer}/columns/${position}/column`));
      }
      named.add(column);
    });
  });
  return refusals;
}

/** The maintenance operation whose target is a session the session list names, so its spec places it nowhere. */
const SESSION_TARGETED_OPERATION: MaintenanceOperation = "kill";

/**
 * The rules of where one maintenance spec places its operation, its confirmation, its description and its preview, at
 * pointers under `pointer`, the spec's own, read composed (`composeMaintenance`): a spec places its operation on a row
 * or over the whole database, except kill's; a typed confirmation is admitted only on a spec placed over the whole
 * database alone, with a title and a description, the only spec whose operation is sent by its declared card alone,
 * whose typed dialog asks for the connection's name under the title and the description; a typed target only on a spec
 * placed on a row alone, the only spec whose operation is sent from its objects' rows alone, whose dialog asks for the
 * object's own name; so every control that sends an operation asks the confirmation its spec declares; a description on
 * a spec placed over the whole database alone only beside a title, since no card of its own, no typed dialog and no
 * row's dialog would draw it; and a preview only on a spec placed on a row, since only a row's dialog shows one.
 */
function maintenanceSpecRefusals(spec: ComposedMaintenanceSpec, pointer: string): SchemaRefusal[] {
  const refusals: SchemaRefusal[] = [];
  const { perEntity, global, confirmation } = spec;
  if (!perEntity && !global && spec.operation !== SESSION_TARGETED_OPERATION) {
    refusals.push(schemaRefusal("maintenance-spec-unplaced", pointer));
  }
  const card = global && !perEntity && spec.title !== null && spec.description !== null;
  if (global && !perEntity && spec.title === null && spec.description !== null) {
    refusals.push(schemaRefusal("maintenance-description-undrawn", `${pointer}/description`));
  }
  if (confirmation === "typed" && !card) {
    refusals.push(schemaRefusal("maintenance-typed-confirmation-unasked", `${pointer}/confirmation`));
  }
  if (confirmation === "typed-target" && !(perEntity && !global)) {
    refusals.push(schemaRefusal("maintenance-typed-target-unasked", `${pointer}/confirmation`));
  }
  if (spec.preview && !perEntity) refusals.push(schemaRefusal("maintenance-preview-unplaced", `${pointer}/preview`));
  return refusals;
}

/**
 * The rules of an engine's maintenance specs the schema cannot state, at pointers under `at`, read composed
 * (`composeMaintenance`), so a list left out is read as none: one spec for each operation the maintenance list names
 * and for no other, the later of two specs for one operation refused, and each spec held to where it places its
 * operation, its confirmation, its description and its preview.
 */
function maintenanceRuleRefusals(engine: EngineDeclaration, at: string): SchemaRefusal[] {
  const refusals: SchemaRefusal[] = [];
  const { maintenance, maintenanceSpecs } = composeMaintenance(engine.facets);
  const listed = new Set<string>(maintenance);
  const specified = new Set<string>();
  maintenanceSpecs.forEach((spec, index) => {
    const pointer = `${at}/facets/maintenanceSpecs/${index}`;
    if (!listed.has(spec.operation)) refusals.push(schemaRefusal("maintenance-spec-unlisted", `${pointer}/operation`));
    if (specified.has(spec.operation)) {
      refusals.push(schemaRefusal("maintenance-spec-duplicate", `${pointer}/operation`));
    }
    specified.add(spec.operation);
    refusals.push(...maintenanceSpecRefusals(spec, pointer));
  });
  maintenance.forEach((operation, index) => {
    if (!specified.has(operation)) {
      refusals.push(schemaRefusal("maintenance-spec-missing", `${at}/facets/maintenance/${index}`));
    }
  });
  return refusals;
}

/**
 * The rule of an engine's agent readings the schema cannot state, at pointers under `at`: a reading read through a
 * monitoring panel, as `AGENT_READING_PANELS` names it, is listed only where the engine offers that panel, since the
 * host refuses every panel call for a panel the engine does not offer; `health`, which the health call serves, is
 * admitted whatever the panels.
 */
function agentReadingRuleRefusals(engine: EngineDeclaration, at: string): SchemaRefusal[] {
  const { monitoring } = engine.facets;
  const agentReadings = engine.facets.agentReadings ?? absentReading("engines[].facets.agentReadings");
  const refusals: SchemaRefusal[] = [];
  agentReadings.forEach((reading, index) => {
    const panel = AGENT_READING_PANELS[reading];
    if (panel !== null && monitoring[panel] !== "offered") {
      refusals.push(schemaRefusal("agent-reading-panel-not-offered", `${at}/facets/agentReadings/${index}`));
    }
  });
  return refusals;
}

/**
 * The statement language whose family has members bound to its dialect, so the only one whose engines state a dialect
 * in their agent overlay. A second family that gains dialect members is a contract change.
 */
const DIALECT_LANGUAGE: StatementLanguage = "sql";

/** A word that makes EXPLAIN run the plan rather than estimate it, in any case. */
const PLAN_EXECUTING_WORD = /\bANALY[SZ]E\b/i;

/**
 * The rule of a profile's type patterns the schema cannot state, at pointers under `at`, the profile's own: each
 * pattern compiles with its flags.
 */
function profilePatternRefusals(profile: NonNullable<ProfileComposition>, at: string): SchemaRefusal[] {
  return (["incomparableType", "uncountableType"] as const).flatMap((member) => {
    const pattern = profile[member];
    return pattern !== undefined && compiled(pattern.source, pattern.flags) === null
      ? [schemaRefusal("pattern-invalid", `${at}/${member}/source`)]
      : [];
  });
}

/** The rule of a capture's kind words the schema cannot state, at pointers under `at`: each word once, the later refused. */
function kindWordRefusals(kindWords: readonly CaptureKindWord[], at: string): SchemaRefusal[] {
  const seen = new Set<string>();
  return kindWords.flatMap(({ word }, index) => {
    const repeated = seen.has(word);
    seen.add(word);
    return repeated ? [schemaRefusal("capture-kind-word-duplicate", `${at}/${index}/word`)] : [];
  });
}

/**
 * The rules of an SQL dialect the schema cannot state, at pointers under `at`, the dialect's own: an estimating prefix
 * holds no word that executes the plan, since one strip built from every engine's prefix serves every engine; each
 * profile type pattern compiles; a statistics reading and a capture are stated only beside a catalog read, since the
 * statistics are its statistics kind and the capture composes through it; a plan reading is stated only beside an
 * estimating plan, since it reads that plan's rows; and a capture gives each kind word once.
 */
function sqlDialectRefusals(dialect: SqlDialect, at: string): SchemaRefusal[] {
  const refusals: SchemaRefusal[] = [];
  const { catalogRead, catalogCapture } = dialect;
  const planEstimate = dialect.planEstimate ?? absentReading("engines[].agent.overlay.dialect.planEstimate");
  const planReading = dialect.planReading ?? absentReading("engines[].agent.overlay.dialect.planReading");
  const profileComposition =
    dialect.profileComposition ?? absentReading("engines[].agent.overlay.dialect.profileComposition");
  const statistics = dialect.statistics ?? absentReading("engines[].agent.overlay.dialect.statistics");
  if (planEstimate?.kind === "prefix" && PLAN_EXECUTING_WORD.test(planEstimate.prefix)) {
    refusals.push(schemaRefusal("plan-estimate-prefix-executes", `${at}/planEstimate/prefix`));
  }
  if (planEstimate === null && planReading !== null) {
    refusals.push(schemaRefusal("plan-reading-without-estimate", `${at}/planReading`));
  }
  if (profileComposition !== null) {
    refusals.push(...profilePatternRefusals(profileComposition, `${at}/profileComposition`));
  }
  if (catalogRead === null && statistics !== null) {
    refusals.push(schemaRefusal("statistics-without-catalog-read", `${at}/statistics`));
  }
  if (catalogRead === null && catalogCapture !== null) {
    refusals.push(schemaRefusal("catalog-capture-without-catalog-read", `${at}/catalogCapture`));
  }
  if (catalogCapture !== null) {
    refusals.push(...kindWordRefusals(catalogCapture.kindWords, `${at}/catalogCapture/kindWords`));
  }
  return refusals;
}

/**
 * The rules of an engine's agent overlay the schema cannot state, at pointers under `at`, each member the declaration
 * leaves out read at its absent reading: an overlay is stated only where the engine speaks a statement language, a
 * dialect exactly where that language is the SQL family's and only beside an `sqlWriting`, whose literal writer each
 * composer is handed, so an SQL engine that leaves its overlay or its dialect out is refused at the dialect, and an SQL
 * dialect is held to its own rules.
 */
function agentOverlayRuleRefusals(engine: EngineDeclaration, at: string): SchemaRefusal[] {
  const statementLanguage = engine.agent?.statementLanguage ?? absentReading("engines[].agent.statementLanguage");
  const overlay = engine.agent?.overlay ?? absentReading("engines[].agent.overlay");
  const pointer = `${at}/agent/overlay`;
  if (statementLanguage === null) return overlay === null ? [] : [schemaRefusal("agent-overlay-unspoken", pointer)];
  const dialect = overlay?.dialect ?? absentReading("engines[].agent.overlay.dialect");
  return agentDialectRefusals(engine, statementLanguage, dialect, pointer);
}

/** The dialect rules of `agentOverlayRuleRefusals`, for the overlay at `pointer` of an engine speaking `language`. */
function agentDialectRefusals(
  engine: EngineDeclaration,
  language: string,
  dialect: SqlDialect | null,
  pointer: string,
): SchemaRefusal[] {
  if (language !== DIALECT_LANGUAGE) {
    return dialect === null ? [] : [schemaRefusal("agent-dialect-unspoken", `${pointer}/dialect`)];
  }
  if (dialect === null) return [schemaRefusal("agent-dialect-missing", `${pointer}/dialect`)];
  if ((engine.sqlWriting ?? absentReading("engines[].sqlWriting")) === null) {
    return [schemaRefusal("agent-dialect-without-sql-writing", `${pointer}/dialect`)];
  }
  return sqlDialectRefusals(dialect, `${pointer}/dialect`);
}

/**
 * The container level lists an object model may state, outermost first, each as its level ids joined by commas: none, a
 * lone schema, a lone catalog, and a catalog then the schema inside it. These are the lists the shipped engines state,
 * and the ones Studio's object kind readers read, which take a catalog level for the outer one wherever it stands.
 */
const CONTAINER_LEVEL_LISTS: readonly string[] = Object.freeze(["", "schema", "catalog", "catalog,schema"]);

/**
 * The rules of an engine's object model the schema cannot state, at pointers under `at`: each container level id and
 * each object kind id once, the later repeat refused, the container levels one of `CONTAINER_LEVEL_LISTS`, refused at
 * the levels' pointer (a list with a repeated level is the duplicate rule's refusal alone), and every kind the declaration names elsewhere one the model
 * states: a masked kind, a row action's kind, a child kind, an attached kind, a maintenance spec's kind and a catalog
 * capture's kind word. A repeated kind still counts as stated, so only the repeat itself is refused. A kind every session
 * serves names as a child kind or an attached kind no kind served only where a session's open names it
 * (`servedWhereOpenNames`), refused at that pointer as `object-kind-open-named`. At most one row
 * action states `activates` for a kind: a later activating action naming a kind an earlier one names is refused at its
 * `activates`. A kind has source exactly where it states its `sourceLanguage`, and a kind that accepts source edits has
 * source, refused at its `acceptsSourceEdits` as `object-source-inconsistent`. A key scan shape's default count is at most its maxCount, refused at the default count
 * as `key-scan-count-inverted`, and a shape that states levels nests by a separator of one UTF-16 code unit, refused at
 * the separator as `key-scan-levels-separator`, so a pattern cannot end inside it and cut a folder in two, and reads a
 * prefix pattern with no total, no numbered database and no count hint, refused at its levels as
 * `key-scan-levels-spelling`. A level walk that names its root kind names a kind the model states, refused at the root
 * kind as `object-kind-unstated`, on a model with no container level, whose one key space's first segment the kind's
 * rows name, refused at the root kind as `key-scan-root-kind-container`, and a kind the object tree lists, whose rows
 * offer Browse Keys, refused at the root kind as `key-scan-root-kind-unlisted`. A shape that states a numbered database
 * states it under exactly one container level,
 * refused at its database as `key-scan-database-level`, on an engine whose connection takes the database field, which
 * names the numbered database a session is in, refused at its database as `key-scan-database-field`.
 * An agent walk scope of `none` reads no container, so it leaves `alsoWalk` and `whenNoDefault`
 * out, each refused at its member as `agent-walk-none-reads-containers`; the schema diff scope beside it
 * is not `agent-walk`, refused at the diff scope as `agent-walk-none-schema-diff`; and the model states at least one kind
 * the object tree lists (an `enumeratedBy` of null), refused at the scope's mode as `agent-walk-none-unlisted`, since a
 * model whose tree lists nothing withholds nothing. A declaration that states no model is read by none of them here:
 * `manifestRuleRefusals` refuses its facet kinds, since no model states any kind, requires a model where the package
 * offers objects.tree, objects.source or objects.keyScan, refuses a kind with source where the package does not offer
 * objects.source, and holds the key scan shape to the package's objects.keyScan. A declaration read alone keeps those rules out, so a legacy declaration with no model stays admitted
 * under `validateEngine`.
 */
function objectModelRuleRefusals(engine: EngineDeclaration, at: string): SchemaRefusal[] {
  const model = engine.objects;
  if (model === undefined) return [];
  const refusals: SchemaRefusal[] = [];
  const base = `${at}/objects`;
  const levels = new Set<string>();
  model.containerLevels.forEach(({ id }, index) => {
    if (levels.has(id)) refusals.push(schemaRefusal("object-level-duplicate", `${base}/containerLevels/${index}/id`));
    levels.add(id);
  });
  const levelList = model.containerLevels.map(({ id }) => id).join(",");
  if (levels.size === model.containerLevels.length && !CONTAINER_LEVEL_LISTS.includes(levelList)) {
    refusals.push(schemaRefusal("object-level-order", `${base}/containerLevels`));
  }
  const stated = new Set<string>();
  model.objectKinds.forEach(({ id }, index) => {
    if (stated.has(id)) refusals.push(schemaRefusal("object-kind-duplicate", `${base}/objectKinds/${index}/id`));
    stated.add(id);
  });
  const named = (kind: string, pointer: string) => {
    if (!stated.has(kind)) refusals.push(schemaRefusal("object-kind-unstated", pointer));
  };
  (model.maskedNameKinds ?? absentReading("engines[].objects.maskedNameKinds")).forEach((kind, index) =>
    named(kind, `${base}/maskedNameKinds/${index}`),
  );
  const activated = new Set<string>();
  (model.rowActions ?? absentReading("engines[].objects.rowActions")).forEach((action, index) => {
    action.kinds.forEach((kind, position) => named(kind, `${base}/rowActions/${index}/kinds/${position}`));
    if (!action.activates) return;
    if (action.kinds.some((kind) => activated.has(kind))) {
      refusals.push(schemaRefusal("object-row-activation-duplicate", `${base}/rowActions/${index}/activates`));
    }
    for (const kind of action.kinds) activated.add(kind);
  });
  const openNamed = openNamedKindIds(engine);
  model.objectKinds.forEach((kind, index) => {
    // A kind every session serves names only kinds every session serves, since a session whose open does not name a
    // kind has none of it in its model.
    const reaches = (target: string, pointer: string) => {
      named(target, pointer);
      if (!isOpenNamed(kind) && openNamed.has(target)) refusals.push(schemaRefusal("object-kind-open-named", pointer));
    };
    const childKinds = kind.childKinds ?? absentReading("engines[].objects.objectKinds[].childKinds");
    childKinds.forEach((child, position) => reaches(child, `${base}/objectKinds/${index}/childKinds/${position}`));
    const attachedTo = kind.attachedTo ?? absentReading("engines[].objects.objectKinds[].attachedTo");
    if (attachedTo !== null) reaches(attachedTo, `${base}/objectKinds/${index}/attachedTo`);
  });
  model.objectKinds.forEach((kind, index) => {
    const sourceLanguage = kind.sourceLanguage ?? absentReading("engines[].objects.objectKinds[].sourceLanguage");
    const acceptsSourceEdits =
      kind.acceptsSourceEdits ?? absentReading("engines[].objects.objectKinds[].acceptsSourceEdits");
    if (acceptsSourceEdits && sourceLanguage === null) {
      refusals.push(schemaRefusal("object-source-inconsistent", `${base}/objectKinds/${index}/acceptsSourceEdits`));
    }
  });
  for (const [kind, pointer] of facetKindReferences(engine, at)) named(kind, pointer);
  const shape = model.keyScan ?? absentReading("engines[].objects.keyScan");
  // A shape that leaves its levels out walks keys only, so it is held to no rule of a level walk.
  const levelWalk = shape === null ? null : (shape.levels ?? absentReading("engines[].objects.keyScan.levels"));
  if (shape !== null && shape.defaultCount > shape.maxCount) {
    refusals.push(schemaRefusal("key-scan-count-inverted", `${base}/keyScan/defaultCount`));
  }
  if (shape !== null && levelWalk !== null && shape.separator.length !== 1) {
    refusals.push(schemaRefusal("key-scan-levels-separator", `${base}/keyScan/separator`));
  }
  if (
    shape !== null &&
    levelWalk !== null &&
    (shape.pattern !== "prefix" ||
      shape.totalScope !== "none" ||
      shape.database !== undefined ||
      shape.count !== undefined)
  ) {
    refusals.push(schemaRefusal("key-scan-levels-spelling", `${base}/keyScan/levels`));
  }
  if (levelWalk !== null && typeof levelWalk === "object") {
    const { rootKind } = levelWalk;
    const pointer = `${base}/keyScan/levels/rootKind`;
    named(rootKind, pointer);
    if (model.containerLevels.length > 0) refusals.push(schemaRefusal("key-scan-root-kind-container", pointer));
    if (model.objectKinds.find(({ id }) => id === rootKind)?.enumeratedBy === "key-browser") {
      refusals.push(schemaRefusal("key-scan-root-kind-unlisted", pointer));
    }
  }
  if (shape !== null && shape.database !== undefined && model.containerLevels.length !== 1) {
    refusals.push(schemaRefusal("key-scan-database-level", `${base}/keyScan/database`));
  }
  if (shape !== null && shape.database !== undefined && !engine.connection.fields.includes("database")) {
    refusals.push(schemaRefusal("key-scan-database-field", `${base}/keyScan/database`));
  }
  const scope = model.agentWalkScope;
  if (scope !== null && scope.mode === "none") {
    if ((scope.alsoWalk ?? absentReading("engines[].objects.agentWalkScope.alsoWalk")).length > 0) {
      refusals.push(schemaRefusal("agent-walk-none-reads-containers", `${base}/agentWalkScope/alsoWalk`));
    }
    if ((scope.whenNoDefault ?? absentReading("engines[].objects.agentWalkScope.whenNoDefault")) !== null) {
      refusals.push(schemaRefusal("agent-walk-none-reads-containers", `${base}/agentWalkScope/whenNoDefault`));
    }
    if (model.schemaDiffScope === "agent-walk") {
      refusals.push(schemaRefusal("agent-walk-none-schema-diff", `${base}/schemaDiffScope`));
    }
    if (!model.objectKinds.some(({ enumeratedBy }) => enumeratedBy === null)) {
      refusals.push(schemaRefusal("agent-walk-none-unlisted", `${base}/agentWalkScope/mode`));
    }
  }
  return refusals;
}

/**
 * The fields of the contract's closed vocabulary that name a database on the server, and so may be a server level's
 * field: Studio writes a name the server session listed into the field, so a field that picks the server or carries a
 * credential would let a listing redirect the session.
 */
const SERVER_LEVEL_VOCABULARY_FIELDS: readonly string[] = Object.freeze(["database"]);

/**
 * The rules of an engine that states `connection.serverLevel`, whose connection that leaves the level's field empty
 * and names no connection string reaches every database of the server: Studio lists the server's databases above the
 * levels the engine's model states, under the level's words, and sends each database's requests to a session opened
 * with that database in the level's field. So the connection takes the field, refused at the field as
 * `server-level-field-undeclared`; the field names a database on the server, `database` of the vocabulary or a field
 * the engine declares as its agent identity and outside its server fingerprint, since a listed
 * name is written into it and two databases' runs must not share one agent identity, refused at the field as
 * `server-level-field-role`; the model states no catalog level of its own, since Studio's database level goes above
 * it, refused at the levels as `server-level-catalog-declared`; the model states no key scan, which Studio never sends
 * to one database's session, refused at the shape as `server-level-key-scan`; and the engine opens no local file,
 * which has no server to reach, refused at the claim as `server-level-local-file`. That the engine states a model and
 * its package offers objects.tree, the call that lists the databases, is the manifest's rule
 * (`manifestRuleRefusals`), since the offer is the package's; a declaration read alone is held to these five.
 */
function serverLevelRuleRefusals(engine: EngineDeclaration, at: string): SchemaRefusal[] {
  const { connection, objects } = engine;
  const level = connection.serverLevel ?? absentReading("engines[].connection.serverLevel");
  if (level === null) return [];
  const refusals: SchemaRefusal[] = [];
  const claim = `${at}/connection/serverLevel`;
  if (!connection.fields.includes(level.field)) {
    refusals.push(schemaRefusal("server-level-field-undeclared", `${claim}/field`));
  } else if (
    !SERVER_LEVEL_VOCABULARY_FIELDS.includes(level.field) &&
    !(connection.declaredFields ?? absentReading("engines[].connection.declaredFields")).some(
      ({ name, agentIdentity, fingerprint }) => name === level.field && agentIdentity && !fingerprint,
    )
  ) {
    refusals.push(schemaRefusal("server-level-field-role", `${claim}/field`));
  }
  if (objects?.containerLevels.some(({ id }) => id === "catalog")) {
    refusals.push(schemaRefusal("server-level-catalog-declared", `${at}/objects/containerLevels`));
  }
  if ((objects?.keyScan ?? absentReading("engines[].objects.keyScan")) !== null) {
    refusals.push(schemaRefusal("server-level-key-scan", `${at}/objects/keyScan`));
  }
  if (connection.opensLocalFile) refusals.push(schemaRefusal("server-level-local-file", claim));
  return refusals;
}

/**
 * Each object kind an engine declaration names outside its object model, with its pointer under `at`: a maintenance
 * spec's kind and a catalog capture's kind word.
 */
function facetKindReferences(engine: EngineDeclaration, at: string): [kind: string, pointer: string][] {
  const references: [kind: string, pointer: string][] = [];
  (engine.facets.maintenanceSpecs ?? absentReading("engines[].facets.maintenanceSpecs")).forEach(({ kinds }, index) => {
    kinds?.forEach((kind, position) =>
      references.push([kind, `${at}/facets/maintenanceSpecs/${index}/kinds/${position}`]),
    );
  });
  engine.agent?.overlay?.dialect?.catalogCapture?.kindWords.forEach(({ kind }, index) => {
    references.push([kind, `${at}/agent/overlay/dialect/catalogCapture/kindWords/${index}/kind`]);
  });
  return references;
}

/** Whether `text` is exactly one well-formed code point, never a lone surrogate. */
function isOneCharacter(text: string): boolean {
  return [...text].length === 1 && text.isWellFormed();
}

/**
 * The rules of one key check's value rule the schema cannot state, at pointers under `at`, the check's pointer: an
 * integer rule's range holds a value and its default; a name rule's character range runs from one well-formed code
 * point up to another, and its length range holds a length; and where all of those hold, each name it refuses is one
 * it could admit (`refusedNameRefusals`, with `noTexts`, the absent reading of a refused group's texts on the check's
 * list).
 */
function requestRuleRefusals(check: AgentRequestKeyCheck, at: string, noTexts: readonly string[]): SchemaRefusal[] {
  const { rule } = check;
  const pointer = `${at}/rule`;
  const refusals: SchemaRefusal[] = [];
  if (rule.kind === "integer") {
    if (rule.minimum > rule.maximum) refusals.push(schemaRefusal("request-integer-range-empty", `${pointer}/minimum`));
    if (rule.default !== undefined && (rule.default < rule.minimum || rule.default > rule.maximum)) {
      refusals.push(schemaRefusal("request-integer-default-outside", `${pointer}/default`));
    }
  }
  if (rule.kind === "name") {
    rule.characters.forEach(({ from, to }, index) => {
      const range = `${pointer}/characters/${index}`;
      const ends = [
        ["from", from],
        ["to", to],
      ] as const;
      const malformed = ends.filter(([, end]) => !isOneCharacter(end));
      for (const [name] of malformed) {
        refusals.push(schemaRefusal("request-name-range-not-one-character", `${range}/${name}`));
      }
      if (malformed.length === 0 && (from.codePointAt(0) as number) > (to.codePointAt(0) as number)) {
        refusals.push(schemaRefusal("request-name-range-reversed", range));
      }
    });
    if (rule.minLength > rule.maxLength)
      refusals.push(schemaRefusal("request-name-length-empty", `${pointer}/minLength`));
    if (refusals.length === 0) refusals.push(...refusedNameRefusals(rule, pointer, noTexts));
  }
  return refusals;
}

/**
 * The refused names, prefixes and contained texts of a name rule whose ranges and length hold a name, at pointers under
 * `at`, the rule's pointer, that no name the rule admits could hold: a refused name that is not well-formed, holds a
 * code point outside every range, or whose length in code points is outside the rule's length range; and a refused
 * prefix or contained text that is not well-formed, holds a code point outside every range, or is longer than the
 * longest name. Such an entry never refuses anything, so a form that lists one reads as refusing what it never refuses.
 * A group that leaves its texts out reads `noTexts`, their absent reading.
 */
function refusedNameRefusals(
  rule: Extract<AgentRequestKeyCheck["rule"], { kind: "name" }>,
  at: string,
  noTexts: readonly string[],
): SchemaRefusal[] {
  const within = (text: string) =>
    text.isWellFormed() &&
    [...text].every((character) => {
      const point = character.codePointAt(0) as number;
      return rule.characters.some(
        ({ from, to }) => point >= (from.codePointAt(0) as number) && point <= (to.codePointAt(0) as number),
      );
    });
  const refusals: SchemaRefusal[] = [];
  rule.refused.forEach(({ names, prefixes, contains }, group) => {
    names.forEach((name, index) => {
      const length = [...name].length;
      if (!within(name) || length < rule.minLength || length > rule.maxLength) {
        refusals.push(schemaRefusal("request-name-refused-unreachable", `${at}/refused/${group}/names/${index}`));
      }
    });
    prefixes.forEach((prefix, index) => {
      if (!within(prefix) || [...prefix].length > rule.maxLength) {
        refusals.push(schemaRefusal("request-name-refused-unreachable", `${at}/refused/${group}/prefixes/${index}`));
      }
    });
    (contains ?? noTexts).forEach((text, index) => {
      if (!within(text) || [...text].length > rule.maxLength) {
        refusals.push(schemaRefusal("request-name-refused-unreachable", `${at}/refused/${group}/contains/${index}`));
      }
    });
  });
  return refusals;
}

/** The groups of texts of an agent text: every member but `writtenIn`, which is no group. */
type AgentTextGroup = Exclude<keyof AgentLanguageText, "writtenIn">;

/** One text's list of the values Studio fills into it, frozen, with each name kept as its literal type. */
function fills<const Names extends readonly string[]>(...names: Names): Readonly<Names> {
  return Object.freeze(names);
}

/**
 * The values Studio fills into each text of a statement language's agent part, by the text's group and name under
 * `statementLanguageData.agent.text`: rows, the most rows a read answers; seconds, the most seconds a read runs; noun,
 * what the inventory calls one of its objects; allowed, the most rows a refused read may ask for. A text names only its
 * own values in a fill, which `agentTextRefusals` holds; core fills each text from this table. `dataAnalysis` is an
 * optional group, read only where a text states it. The table is frozen whole, each text's list of fills included.
 */
export const AGENT_TEXT_FILLS = Object.freeze({
  copy: Object.freeze({ subject: fills(), noun: fills(), writes: fills(), reached: fills(), defect: fills() }),
  investigation: Object.freeze({
    classifierDescription: fills(),
    objective: fills(),
    toolDescription: fills(),
    toolRule: fills(),
  }),
  dataAnalysis: Object.freeze({ classifierDescription: fills(), objective: fills(), toolRule: fills() }),
  posture: Object.freeze({
    qualifier: fills("rows", "seconds"),
    title: fills("rows", "seconds"),
    body: fills("rows", "seconds"),
    handover: fills("rows", "seconds"),
  }),
  grounding: Object.freeze({ omissionAdvice: fills(), ungrounded: fills("noun") }),
  advice: Object.freeze({ rowCap: fills("allowed"), shape: fills() }),
} as const satisfies {
  readonly [Group in AgentTextGroup]: {
    readonly [Name in keyof NonNullable<AgentLanguageText[Group]>]: readonly string[];
  };
});

/**
 * The values Studio fills into each text of a statement language's MCP statement tool, by the text's name under
 * `statementLanguageData.agent.mcp.text`: engines, the served engines' names; limits, the result limits every statement
 * tool shares; shown, the number of rows a cut result returned. A text names only its own values in a fill, which
 * `agentTextRefusals` holds as it holds `AGENT_TEXT_FILLS`; core fills each text from this table. A table of its own,
 * since the tool may be null where every group of `AGENT_TEXT_FILLS` is required. `readPastByCount` and `readPastByCut`
 * are not texts but a text for each count, and for each cut and count, held by their own table,
 * `AGENT_MCP_READ_PAST_FILLS`. Frozen whole, each list included.
 */
export const AGENT_MCP_TEXT_FILLS = Object.freeze({
  title: fills(),
  description: fills("engines", "limits"),
  fewerFields: fills(),
  readPast: fills("shown"),
  rowOverCap: fills(),
} as const satisfies {
  readonly [Name in Exclude<keyof AgentMcpText, "readPastByCount" | "readPastByCut">]: readonly string[];
});

/**
 * The values Studio fills into each text of a declared way past a cut result,
 * `statementLanguageData.agent.mcp.text.readPastByCount` and `statementLanguageData.agent.mcp.text.readPastByCut.<cut>`,
 * by the count the text is for: one, the text for one row
 * returned, none; many, the text for any other count, shown, the number of rows returned, which it must fill
 * (`mcp-read-past-fill-missing`). A text names no other value (`mcp-read-past-fill-unknown`); core fills each text
 * from this table. Frozen whole, each list included.
 */
export const AGENT_MCP_READ_PAST_FILLS = Object.freeze({
  one: fills(),
  many: fills("shown"),
} as const satisfies { readonly [Count in keyof AgentMcpReadPastCount]: readonly string[] });

/**
 * The values Studio fills into the reason of a declared MCP statement tool's least timeout,
 * `statementLanguageData.agent.mcp.leastTimeout.why`: none. Read by `textFillRefusals` as every agent text's table is;
 * not exported, since core writes the reason with no value to fill.
 */
const AGENT_MCP_LEAST_TIMEOUT_FILLS = Object.freeze({ why: fills() });

/**
 * The values Studio fills into each text of a declared plan posture, `statementLanguageData.agent.text.posture.plan`:
 * none. Read by `textFillRefusals` as every agent text's table is; not exported, since core writes each text with no
 * value to fill.
 */
const AGENT_PLAN_POSTURE_FILLS = Object.freeze({ qualifier: fills(), title: fills(), body: fills() });

/**
 * The most UTF-16 code units a declared MCP statement tool's description may take up to the notice Studio closes it
 * with, each fill counted at the longest value Studio fills it with: `engines` at an engine's display name bound, the
 * schema's `displayName` maxLength, since a declared language is served on the one engine its row grants it; `limits` at
 * the longest result limits clause Studio fills. Studio's census, tests/unit/mcp/descriptions.test.ts, holds this bound,
 * the notice and the space before it inside the 2,048 characters it keeps every statement tool's description to.
 * Frozen whole.
 */
export const AGENT_MCP_DESCRIPTION_BOUND = Object.freeze({
  maxLength: 1_800,
  fillLengths: Object.freeze({ engines: 64, limits: 160 }),
});

/**
 * Every tool Studio's agent mode may offer a run, in any workflow and any statement language: the names a rule text is
 * read against (`agentToolsNamedIn`). It holds tools no declared language is offered, so a rule naming one is refused,
 * never read as plain text. Studio's census, tests/unit/lib/agent/tool-offer-census.test.ts, holds it equal to the
 * tools Studio's agent defines. Frozen.
 */
export const AGENT_TOOL_NAMES = Object.freeze([
  "inspect_schema",
  "run_read_query",
  "inspect_plan",
  "profile_table",
  "compare_plans",
  "recommend_change",
  "inspect_operations",
  "present_answer",
  "compose_report",
] as const);

/** A tool of Studio's agent mode, by name. */
type AgentToolVocabularyName = (typeof AGENT_TOOL_NAMES)[number];

/**
 * The tools Studio's own agent defines, in every workflow and every statement language: the names no curated reading's
 * tool may take (`agent-reading-tool-studio`), since a reading's tool is defined beside them in its workflow. Studio's
 * census, tests/unit/lib/agent/tool-offer-census.test.ts, holds it equal to the tools Studio's agent defines less the
 * ones a language pack defines. Frozen.
 */
export const AGENT_STUDIO_TOOL_NAMES = Object.freeze([
  "inspect_schema",
  "run_read_query",
  "inspect_plan",
  "profile_table",
  "compare_plans",
  "recommend_change",
  "inspect_operations",
  "present_answer",
  "compose_report",
] as const);

/**
 * The kinds of the events Studio's own run ledger stores, the names no curated reading's event may take
 * (`agent-reading-event-studio`), since a stored event is told apart by its kind alone. Among them is
 * `declared-evidence`, the kind Studio stores a curated reading's event under, its spelling beside it, so no reading
 * spells its event as that tag. Studio's census,
 * tests/unit/lib/agent/tool-offer-census.test.ts, holds it equal to the kinds Studio's agent defines less the ones a
 * language pack defines. Frozen.
 */
export const AGENT_STUDIO_EVENT_KINDS = Object.freeze([
  "run-started",
  "run-paused",
  "run-resumed",
  "driver-resolved",
  "context-captured",
  "context-reused",
  "context-unavailable",
  "statement-drafted",
  "tool-invoked",
  "tool-completed",
  "tool-refused",
  "report-composed",
  "table-profiled",
  "plan-comparison",
  "recommendation",
  "call-held",
  "call-declined",
  "model-stopped-saying",
  "guidance-issued",
  "closing-statement",
  "plan-statement-drafted",
  "answer-composed",
  "declared-evidence",
  "run-finished",
] as const);

/**
 * The codes Studio's own readings are refused with, the codes no curated reading's refusal may take
 * (`agent-reading-refusal-studio`), since a stored refusal is told apart by its code alone. Studio's census,
 * tests/unit/lib/agent/tool-offer-census.test.ts, holds it equal to the reading refusal codes Studio's agent defines
 * less the ones a language pack defines. Frozen.
 */
export const AGENT_STUDIO_READING_REFUSAL_CODES = Object.freeze([
  "KIND_UNSUPPORTED_BY_PROVIDER",
  "READING_OVER_BUDGET",
] as const);

/**
 * The shortfalls Studio's own goal rules report, the ids no curated reading's shortfall may take
 * (`agent-reading-shortfall-studio`), since a stored verdict names a shortfall by its id alone. Studio's census,
 * tests/unit/lib/agent/tool-offer-census.test.ts, holds it equal to the shortfalls Studio's agent defines less the ones
 * a language pack defines. Frozen.
 */
export const AGENT_STUDIO_SHORTFALLS = Object.freeze([
  "no-report",
  "empty-evidence",
  "no-plan",
  "no-statement",
  "no-plan-comparison",
  "no-plan-evidence",
  "no-plan-cited",
  "no-table-profile",
  "no-reading",
  "no-answer",
  "answer-uncited",
  "cancelled",
] as const);

/**
 * The change words Studio's own recommendation card records, the words no declared card's change may take
 * (`agent-card-change-studio`): Studio's reference card is read in every workflow that offers recommend_change on
 * Studio's own definition, and a stored recommendation is told apart by its change word. A language pack's own word is
 * not one of them, since a stored word is read within the run's statement language. Studio's census,
 * tests/unit/lib/agent/tool-offer-census.test.ts, holds it equal to the change words Studio's reference card admits.
 * Frozen.
 */
export const AGENT_STUDIO_CARD_CHANGES = Object.freeze(["index", "rewrite"] as const);

/**
 * The values Studio fills into each text of a recommendation card, by the text: `requiredLeaves` true where the text
 * takes each required leaf the card states, by its path, and `leafGroups` true where it also takes each group whose
 * fields are all leaves, written by Studio's one rule (the schema's `agentCardTimeline`). toolDescription,
 * `tool.description`, what the model is told of recommend_change; recorded and priorProgress, `text.recorded` and
 * `text.priorProgress`, what it is told once a card is recorded and when a run resumes; headline and caveat, the lines
 * of `timeline`; quoted, `timeline.quoted`, the change as the person reads it. An optional leaf, which a card may leave
 * unwritten, and a group holding a group fill no text. A text names only its own values in a fill, which
 * `recommendationCardRefusals` holds; core fills each text from this table. Frozen whole, each row included.
 */
export const AGENT_CARD_TEXT_FILLS = Object.freeze({
  toolDescription: Object.freeze({ requiredLeaves: false, leafGroups: false }),
  recorded: Object.freeze({ requiredLeaves: true, leafGroups: false }),
  priorProgress: Object.freeze({ requiredLeaves: true, leafGroups: false }),
  headline: Object.freeze({ requiredLeaves: false, leafGroups: false }),
  caveat: Object.freeze({ requiredLeaves: false, leafGroups: false }),
  quoted: Object.freeze({ requiredLeaves: true, leafGroups: true }),
} as const satisfies { readonly [Text: string]: { readonly requiredLeaves: boolean; readonly leafGroups: boolean } });

/**
 * The values Studio fills into each text of a curated reading that takes one, by the text: `fields` true where the
 * text takes the value of each input field the reading states, by the field's name, and `values` the other values it
 * takes. label, `text.label`, what the timeline calls one reading; overCeiling, `text.overCeiling`, the advice past the
 * row ceiling, filled with ceiling, the reading's ceiling; overBudget, `text.overBudget`, the advice past the run's
 * byte budget, filled with allowed, the bytes the run may carry; evidenceTimeline, the headline and the detail of
 * `evidence.timeline`, filled with rows, the rows the reading answered; evidencePriorProgress,
 * `evidence.priorProgress`, filled with artifact, the reading's artifact id; refusalTimeline and refusalPriorProgress,
 * the same texts of a refusal's `event`, which holds no artifact. Every other text of a reading takes no fill. A text
 * names only its own values in a fill, which `curatedReadingRefusals` holds; core fills each text from this table.
 * Frozen whole, each list included.
 */
export const AGENT_READING_TEXT_FILLS = Object.freeze({
  label: Object.freeze({ fields: true, values: fills() }),
  overCeiling: Object.freeze({ fields: false, values: fills("ceiling") }),
  overBudget: Object.freeze({ fields: false, values: fills("allowed") }),
  evidenceTimeline: Object.freeze({ fields: true, values: fills("rows") }),
  evidencePriorProgress: Object.freeze({ fields: true, values: fills("artifact") }),
  refusalTimeline: Object.freeze({ fields: true, values: fills() }),
  refusalPriorProgress: Object.freeze({ fields: true, values: fills() }),
} as const satisfies { readonly [Text: string]: { readonly fields: boolean; readonly values: readonly string[] } });

/**
 * The tools Studio's agent mode offers each workflow of an engine's declared statement language, by workflow. A
 * declared language's text states two rules: the investigation's, `agent.text.investigation.toolRule`, which with the
 * investigation's tool description and the omission advice names only the investigation's tools, and, where the text
 * states the data analysis group, that workflow's, `agent.text.dataAnalysis.toolRule`, which names only the data
 * analysis tools and names present_answer; the ungrounded planning sentences, read in a plan, which is offered none,
 * name no tool (`agentToolTextRefusals`). The operations rule is Studio's own, and the data analysis workflow is offered
 * only to a language whose text states its group. Studio's census, tests/unit/lib/agent/tool-offer-census.test.ts,
 * holds each list equal to the tools Studio offers that workflow. Frozen whole, each list included.
 */
export const AGENT_WORKFLOW_TOOLS = Object.freeze({
  investigation: Object.freeze(["run_read_query", "compose_report"] as const),
  operations: Object.freeze(["inspect_operations", "recommend_change", "compose_report"] as const),
  "data-analysis": Object.freeze(["run_read_query", "present_answer", "compose_report"] as const),
} as const satisfies { readonly [Workflow: string]: readonly AgentToolVocabularyName[] });

/**
 * The tools of `AGENT_TOOL_NAMES` that `text`, a rule text, names, in the vocabulary's order: each name as a whole word,
 * except one written as an absence, the whole word "no" in any letter case before it ("there is no inspect_schema",
 * "No inspect_schema" at a sentence start), which says what a run does not hold. A tool name is lower-case letters and
 * underscores, so it is written into the expression as it stands and matched as written.
 */
export function agentToolsNamedIn(text: string): AgentToolVocabularyName[] {
  return toolsNamedIn(text, AGENT_TOOL_NAMES);
}

/**
 * The tools of `vocabulary` that `text` names, in the vocabulary's order, read as `agentToolsNamedIn` reads Studio's: a
 * tool name, Studio's or a curated reading's, is lower-case letters and underscores, so it is written into the
 * expression as it stands.
 */
function toolsNamedIn<const Tool extends string>(text: string, vocabulary: readonly Tool[]): Tool[] {
  return vocabulary.filter((tool) => new RegExp(`(?<!\\b[Nn][Oo] )\\b${tool}\\b`).test(text));
}

/**
 * A text written as parts, read as its string parts joined with nothing between them; a fill in it is refused by
 * `agent-text-fill-unknown` already.
 */
function stringPartsOf(parts: AgentText): string {
  return typeof parts === "string" ? parts : parts.map((part) => (typeof part === "string" ? part : "")).join("");
}

/**
 * The texts of an agent text that name a tool the workflow they are read in is not offered (`AGENT_WORKFLOW_TOOLS`), at
 * pointers under `at`, the text's pointer. Read in the investigation: its tool description, the description of the tool
 * that runs a statement in every workflow of the language, its tool rule, and its omission advice, which only a caller
 * holding that tool reads. Read in the data analysis workflow, where the text states its group: that group's tool rule,
 * which also names present_answer, the tool the workflow's answer is given with (`agent-analysis-rule-answer-unnamed`),
 * a naming written as an absence not counting. One refusal of a rule at each such text's pointer, however many such tools
 * it names; each text is read as its string parts joined (`stringPartsOf`). The grounding's ungrounded planning
 * sentences are read in a plan, which is offered no tool, so a sentence naming any tool of Studio's agent is refused,
 * one refusal at each such sentence's own pointer. A tool is any of `vocabulary`: Studio's (`AGENT_TOOL_NAMES`) and the
 * tools of the language's curated readings, which only a reading's own workflow is offered.
 */
function agentToolTextRefusals(text: AgentLanguageText, vocabulary: readonly string[], at: string): SchemaRefusal[] {
  const unoffered = (parts: AgentText, offered: readonly string[], pointer: string): SchemaRefusal[] =>
    toolsNamedIn(stringPartsOf(parts), vocabulary).some((tool) => !offered.includes(tool))
      ? [schemaRefusal("agent-tool-not-offered", pointer)]
      : [];
  const texts: readonly (readonly [AgentText, string])[] = [
    [text.investigation.toolDescription, `${at}/investigation/toolDescription`],
    [text.investigation.toolRule, `${at}/investigation/toolRule`],
    [text.grounding.omissionAdvice, `${at}/grounding/omissionAdvice`],
  ];
  const investigationRefusals = texts.flatMap(([parts, pointer]) =>
    unoffered(parts, AGENT_WORKFLOW_TOOLS.investigation, pointer),
  );
  const analysisRefusals: SchemaRefusal[] = [];
  if (text.dataAnalysis !== undefined) {
    const pointer = `${at}/dataAnalysis/toolRule`;
    analysisRefusals.push(...unoffered(text.dataAnalysis.toolRule, AGENT_WORKFLOW_TOOLS["data-analysis"], pointer));
    if (!agentToolsNamedIn(stringPartsOf(text.dataAnalysis.toolRule)).includes("present_answer")) {
      analysisRefusals.push(schemaRefusal("agent-analysis-rule-answer-unnamed", pointer));
    }
  }
  const planRefusals = (text.grounding.ungroundedPlanning ?? []).flatMap((sentence, index) =>
    toolsNamedIn(sentence, vocabulary).length > 0
      ? [schemaRefusal("agent-tool-not-offered", `${at}/grounding/ungroundedPlanning/${index}`)]
      : [],
  );
  return [...investigationRefusals, ...analysisRefusals, ...planRefusals];
}

/**
 * The rules of a declared MCP statement tool's description the schema cannot state, at its pointer `at`: counted with
 * each fill at its longest value (`AGENT_MCP_DESCRIPTION_BOUND`; a fill that is not one of the bound's own keys, which
 * `agent-text-fill-unknown` refuses, at none), it is at most the bound, and it names the served engines through an
 * `engines` part, so a client reads which engines the tool runs on. Both may apply.
 */
function mcpDescriptionRefusals(description: AgentText, at: string): SchemaRefusal[] {
  const parts = typeof description === "string" ? [description] : description;
  // Read as a map of the bound's own keys, so a fill named after an inherited member, "constructor", reads no length.
  const fillLengths = new Map(Object.entries(AGENT_MCP_DESCRIPTION_BOUND.fillLengths));
  const length = parts.reduce(
    (sum, part) => sum + (typeof part === "string" ? part.length : (fillLengths.get(part.fill) ?? 0)),
    0,
  );
  const refusals: SchemaRefusal[] = [];
  if (length > AGENT_MCP_DESCRIPTION_BOUND.maxLength) {
    refusals.push(schemaRefusal("agent-mcp-description-over-bound", at));
  }
  if (!parts.some((part) => typeof part !== "string" && part.fill === "engines")) {
    refusals.push(schemaRefusal("agent-mcp-description-engines-unfilled", at));
  }
  return refusals;
}

/**
 * The fills of the texts in `texts`, at pointers under `at`, their group's pointer, that name a value Studio does not
 * fill into that text: one rule for every agent text, `fills` listing the values each text of the group takes. An
 * optional text the group does not state holds no fill.
 */
function textFillRefusals(
  texts: object,
  fills: Readonly<Record<string, readonly string[]>>,
  at: string,
): SchemaRefusal[] {
  const refusals: SchemaRefusal[] = [];
  const stated = texts as Readonly<Record<string, AgentText | undefined>>;
  for (const [name, taken] of Object.entries(fills)) {
    const parts = stated[name];
    if (parts === undefined || typeof parts === "string") continue;
    parts.forEach((part, index) => {
      if (typeof part !== "string" && !taken.includes(part.fill)) {
        refusals.push(schemaRefusal("agent-text-fill-unknown", `${at}/${name}/${index}/fill`));
      }
    });
  }
  return refusals;
}

/** The cuts of a declared way past a cut result, by their member under `readPastByCut`. */
const READ_PAST_CUTS = Object.freeze(["maxRows", "resultBytes"] as const);

/**
 * The rules of an MCP statement tool's way past a cut result, at pointers under `at`, its texts' pointer: it states
 * exactly one of `readPast`, `readPastByCount` and `readPastByCut` (`mcp-read-past-not-one`); and each text of
 * `readPastByCount` and of `readPastByCut` is held by `readPastCountRefusals`.
 */
function mcpReadPastRefusals(text: AgentMcpText, at: string): SchemaRefusal[] {
  const { readPast, readPastByCount, readPastByCut } = text;
  const stated = [readPast, readPastByCount, readPastByCut].filter((member) => member !== undefined);
  if (stated.length !== 1) return [schemaRefusal("mcp-read-past-not-one", at)];
  if (readPastByCount !== undefined) return readPastCountRefusals(readPastByCount, `${at}/readPastByCount`);
  if (readPastByCut !== undefined) {
    return READ_PAST_CUTS.flatMap((cut) => readPastCountRefusals(readPastByCut[cut], `${at}/readPastByCut/${cut}`));
  }
  return [];
}

/**
 * The rules of one way past a cut result by count, `texts`, at pointers under `at`: each text names only the values
 * `AGENT_MCP_READ_PAST_FILLS` lists for its count (`mcp-read-past-fill-unknown`), the text for more than one row
 * filling the rows shown (`mcp-read-past-fill-missing`), so a count is never said without it.
 */
function readPastCountRefusals(texts: AgentMcpReadPastCount, at: string): SchemaRefusal[] {
  const refusals: SchemaRefusal[] = [];
  for (const [count, taken] of Object.entries(AGENT_MCP_READ_PAST_FILLS) as [
    keyof AgentMcpReadPastCount,
    readonly string[],
  ][]) {
    const pointer = `${at}/${count}`;
    const parts = texts[count];
    const named = typeof parts === "string" ? [] : parts;
    named.forEach((part, index) => {
      if (typeof part !== "string" && !taken.includes(part.fill)) {
        refusals.push(schemaRefusal("mcp-read-past-fill-unknown", `${pointer}/${index}/fill`));
      }
    });
    for (const fill of taken) {
      if (!named.some((part) => typeof part !== "string" && part.fill === fill)) {
        refusals.push(schemaRefusal("mcp-read-past-fill-missing", pointer));
      }
    }
  }
  return refusals;
}

/**
 * The fills of an agent text, at pointers under `at`, the text's pointer, that name a value Studio does not fill into
 * that text (`AGENT_TEXT_FILLS`), in each group the text states: an optional group it does not state holds no text.
 */
function agentTextRefusals(text: AgentLanguageText, at: string): SchemaRefusal[] {
  const groups = text as unknown as Readonly<Record<string, Readonly<Record<string, AgentText>> | undefined>>;
  return Object.entries(AGENT_TEXT_FILLS).flatMap(([group, members]) => {
    const texts = groups[group];
    return texts === undefined ? [] : textFillRefusals(texts, members, `${at}/${group}`);
  });
}

/** The most UTF-16 code units the string parts of a curated reading's line hold together, its fills not counted. */
const READING_LINE_MAX = 256;

/** The most UTF-16 code units the string parts of a curated reading's paragraph hold together, its fills not counted. */
const READING_PARAGRAPH_MAX = 2_048;

/**
 * The id no curated reading takes: its operation id, `<language>.<id>.read`, would be the language's statement read's.
 */
const READING_ID_RESERVED = "query";

/**
 * The names no input field of a curated reading takes, besides the members every object inherits: the members an
 * evidence event a language module writes holds beside its input values, `kind` and `artifact` (`atMs`, the third, is
 * outside a field name's form), so such an event's values and a reading's input share no name with its members; and
 * the values a reading's texts fill beside the input values (`AGENT_READING_TEXT_FILLS`), so no fill names two values.
 * Studio stores a curated reading's own event with the input values under `values`, apart from its members.
 */
const READING_FIELD_RESERVED: readonly string[] = Object.freeze(["kind", "artifact", "rows", "ceiling", "allowed"]);

/**
 * The tools Studio offers a curated reading's workflow besides the reading's own tool, and besides `CARD_TOOL` in the
 * workflow of the reading the language's recommendation card names: the workflow's run_read_query is the language's
 * declared statement read, and its report is Studio's compose_report.
 */
export const AGENT_READING_WORKFLOW_TOOLS = Object.freeze([
  "run_read_query",
  "compose_report",
] as const satisfies readonly AgentToolVocabularyName[]);

/** The tool a recommendation card is offered as, in the workflow of the reading the card names. */
const CARD_TOOL = "recommend_change";

/**
 * One text of a curated reading, as the reading rules read it: the text, its pointer, the most UTF-16 code units its
 * string parts hold together, the values it takes in a fill, and whether the model is told it in the reading's
 * workflow, so that it names only the tools that workflow is offered.
 */
interface ReadingText {
  readonly text: AgentText;
  readonly pointer: string;
  readonly bound: number;
  readonly fills: readonly string[];
  readonly told: boolean;
}

/** The refusals `reading` may answer: none where it leaves them out. */
function readingRefusals(reading: AgentCuratedReading): readonly AgentReadingRefusal[] {
  return reading.refusals ?? absentReading("engines[].statementLanguageData.agent.readings[].refusals");
}

/** Every text of `reading`, at pointers under `at`, the reading's pointer, in schema order. */
function readingTexts(reading: AgentCuratedReading, at: string): ReadingText[] {
  // A request field is no fill: a request may span lines, and a line or a paragraph is one line of the timeline.
  const fields = reading.input.filter(({ kind }) => kind !== "request").map(({ name }) => name);
  const takes = (fill: { readonly fields: boolean; readonly values: readonly string[] }) =>
    fill.fields ? [...fields, ...fill.values] : fill.values;
  const fills = AGENT_READING_TEXT_FILLS;
  const line = (text: AgentText, pointer: string, taken: readonly string[] = []): ReadingText => ({
    text,
    pointer,
    bound: READING_LINE_MAX,
    fills: taken,
    told: false,
  });
  const paragraph = (text: AgentText, pointer: string, taken: readonly string[] = [], told = false): ReadingText => ({
    text,
    pointer,
    bound: READING_PARAGRAPH_MAX,
    fills: taken,
    told,
  });
  const texts: ReadingText[] = [
    paragraph(reading.tool.description, `${at}/tool/description`, [], true),
    line(reading.text.label, `${at}/text/label`, takes(fills.label)),
    paragraph(reading.text.overCeiling, `${at}/text/overCeiling`, takes(fills.overCeiling)),
    paragraph(reading.text.overBudget, `${at}/text/overBudget`, takes(fills.overBudget)),
  ];
  readingRefusals(reading).forEach((refusal, index) => {
    const pointer = `${at}/refusals/${index}`;
    texts.push(paragraph(refusal.text, `${pointer}/text`, [], true), line(refusal.headline, `${pointer}/headline`));
    if (refusal.event === undefined) return;
    const { timeline, priorProgress } = refusal.event;
    texts.push(
      line(timeline.headline, `${pointer}/event/timeline/headline`, takes(fills.refusalTimeline)),
      line(timeline.detail, `${pointer}/event/timeline/detail`, takes(fills.refusalTimeline)),
      paragraph(priorProgress, `${pointer}/event/priorProgress`, takes(fills.refusalPriorProgress)),
    );
  });
  const { evidence, workflow, goal } = reading;
  texts.push(
    line(evidence.timeline.headline, `${at}/evidence/timeline/headline`, takes(fills.evidenceTimeline)),
    line(evidence.timeline.detail, `${at}/evidence/timeline/detail`, takes(fills.evidenceTimeline)),
    paragraph(evidence.priorProgress, `${at}/evidence/priorProgress`, takes(fills.evidencePriorProgress)),
  );
  if (evidence.heldNotice !== undefined) {
    texts.push(paragraph(evidence.heldNotice, `${at}/evidence/heldNotice`, [], true));
  }
  texts.push(
    line(workflow.classifierDescription, `${at}/workflow/classifierDescription`),
    paragraph(workflow.objective, `${at}/workflow/objective`),
    paragraph(workflow.toolRule, `${at}/workflow/toolRule`, [], true),
  );
  for (const name of ["none", "uncited"] as const) {
    const shortfall = goal.shortfalls[name];
    if (shortfall === undefined) continue;
    const pointer = `${at}/goal/shortfalls/${name}`;
    texts.push(
      line(shortfall.sentence, `${pointer}/sentence`),
      paragraph(shortfall.notice, `${pointer}/notice`, [], true),
    );
  }
  if (goal.shortfalls.unavailable !== undefined) {
    texts.push(line(goal.shortfalls.unavailable.sentence, `${at}/goal/shortfalls/unavailable/sentence`));
  }
  return texts;
}

/**
 * The rules of one text of a curated reading the schema cannot state: each fill names a value the text takes
 * (`agent-text-fill-unknown`, at the fill), its string parts together are at most its bound
 * (`agent-reading-text-over-bound`, at the text), and a text the model is told in the reading's workflow names no tool
 * of `vocabulary`, Studio's tools and the language's readings' tools, but the ones the workflow is offered, `offered`
 * (`agent-tool-not-offered`, at the text), a naming written as an absence not counting.
 */
function readingTextRefusals(
  { text, pointer, bound, fills: taken, told }: ReadingText,
  vocabulary: readonly string[],
  offered: readonly string[],
): SchemaRefusal[] {
  const refusals: SchemaRefusal[] = [];
  if (typeof text !== "string") {
    text.forEach((part, index) => {
      if (typeof part !== "string" && !taken.includes(part.fill)) {
        refusals.push(schemaRefusal("agent-text-fill-unknown", `${pointer}/${index}/fill`));
      }
    });
  }
  const words = stringPartsOf(text);
  if (words.length > bound) refusals.push(schemaRefusal("agent-reading-text-over-bound", pointer));
  if (told && toolsNamedIn(words, vocabulary).some((tool) => !offered.includes(tool))) {
    refusals.push(schemaRefusal("agent-tool-not-offered", pointer));
  }
  return refusals;
}

/**
 * The rules of one input field of a curated reading the schema cannot state, at pointers under `at`, the field's
 * pointer: a name no earlier field of the reading has (`agent-reading-field-duplicate`), and none of
 * `READING_FIELD_RESERVED` or `Object.prototype`'s (`agent-reading-field-reserved`), both at the name; and a
 * `maxLength` exactly on a text field (`agent-reading-field-length-unpaired`, at the length a label or request field
 * states, or at a text field that states none), since the language's request form bounds a request field.
 */
function readingFieldRefusals(field: AgentReadingField, seen: Set<string>, at: string): SchemaRefusal[] {
  const refusals: SchemaRefusal[] = [];
  if (seen.has(field.name)) refusals.push(schemaRefusal("agent-reading-field-duplicate", `${at}/name`));
  seen.add(field.name);
  if (READING_FIELD_RESERVED.includes(field.name) || PROTOTYPE_NAMES.includes(field.name)) {
    refusals.push(schemaRefusal("agent-reading-field-reserved", `${at}/name`));
  }
  if (field.kind !== "text" && field.maxLength !== undefined) {
    refusals.push(schemaRefusal("agent-reading-field-length-unpaired", `${at}/maxLength`));
  } else if (field.kind === "text" && field.maxLength === undefined) {
    refusals.push(schemaRefusal("agent-reading-field-length-unpaired", at));
  }
  return refusals;
}

/**
 * The names a language's curated readings hold in common, each of which one reading of the language states at most
 * once: ids, tool names, workflow types, refusal codes, event kinds and shortfall ids, each read in reading order.
 */
interface ReadingNames {
  readonly ids: Set<string>;
  readonly tools: Set<string>;
  readonly workflows: Set<string>;
  readonly codes: Set<string>;
  readonly events: Set<string>;
  readonly shortfalls: Set<string>;
}

/**
 * The refusals of `name` at `pointer`: `duplicateRule` where an earlier reading of the language stated it in `seen`,
 * which then records it, and, where `studio` is given, its rule where the name is one of Studio's own of its kind.
 */
function nameRefusals(
  name: string,
  pointer: string,
  seen: Set<string>,
  duplicateRule: SchemaRefusalRule,
  studio?: { readonly names: readonly string[]; readonly rule: SchemaRefusalRule },
): SchemaRefusal[] {
  const refusals: SchemaRefusal[] = [];
  if (studio !== undefined && studio.names.includes(name)) refusals.push(schemaRefusal(studio.rule, pointer));
  if (seen.has(name)) refusals.push(schemaRefusal(duplicateRule, pointer));
  seen.add(name);
  return refusals;
}

/**
 * The rules of one curated reading of the language `language` the schema cannot state, at pointers under `at`, the
 * reading's pointer, its names read against `names`, the names the language's earlier readings stated: its id is not
 * `query` (`agent-reading-id-reserved`) and no earlier reading's; its tool is none of Studio's own
 * (`AGENT_STUDIO_TOOL_NAMES`) and no earlier reading's; its workflow is no earlier reading's; each refusal code none of
 * Studio's (`AGENT_STUDIO_READING_REFUSAL_CODES`) and no earlier refusal's of the language; its evidence event, then
 * each refusal's event, none of Studio's kinds (`AGENT_STUDIO_EVENT_KINDS`) and no earlier event's of the language; its
 * fields read by `readingFieldRefusals`, a request field stated only where the language's request form names a reader,
 * `readsRequests` (`agent-reading-request-field-without-reader`), and at most once (`agent-reading-request-field-repeated`,
 * at each field after the first), both at the field; its verifier names its workflow and its language
 * (`agent-reading-verifier-misnamed`); it states the uncited shortfall exactly where its bar is cited and the
 * unavailable one exactly where a refusal of it writes an event (`agent-reading-shortfall-unpaired`, at the shortfall
 * it states, or at the shortfalls where it states none); each shortfall id none of Studio's (`AGENT_STUDIO_SHORTFALLS`)
 * and no earlier shortfall's of the language; and each text read by `readingTextRefusals`, its tools against
 * `vocabulary`, its workflow offered recommend_change too where `carded`, the language's recommendation card naming it.
 */
function curatedReadingRefusals(
  reading: AgentCuratedReading,
  language: string,
  names: ReadingNames,
  vocabulary: readonly string[],
  carded: boolean,
  readsRequests: boolean,
  at: string,
): SchemaRefusal[] {
  const refusals: SchemaRefusal[] = [];
  if (reading.id === READING_ID_RESERVED) refusals.push(schemaRefusal("agent-reading-id-reserved", `${at}/id`));
  refusals.push(...nameRefusals(reading.id, `${at}/id`, names.ids, "agent-reading-id-duplicate"));
  refusals.push(
    ...nameRefusals(reading.tool.name, `${at}/tool/name`, names.tools, "agent-reading-tool-duplicate", {
      names: AGENT_STUDIO_TOOL_NAMES,
      rule: "agent-reading-tool-studio",
    }),
  );
  refusals.push(
    ...nameRefusals(reading.workflow.type, `${at}/workflow/type`, names.workflows, "agent-reading-workflow-duplicate"),
  );
  const seenFields = new Set<string>();
  let requestFields = 0;
  reading.input.forEach((field, index) => {
    const pointer = `${at}/input/${index}`;
    refusals.push(...readingFieldRefusals(field, seenFields, pointer));
    if (field.kind !== "request") return;
    if (!readsRequests) refusals.push(schemaRefusal("agent-reading-request-field-without-reader", pointer));
    if (requestFields > 0) refusals.push(schemaRefusal("agent-reading-request-field-repeated", pointer));
    requestFields += 1;
  });
  const studioEvents = { names: AGENT_STUDIO_EVENT_KINDS, rule: "agent-reading-event-studio" } as const;
  const eventRule = "agent-reading-event-duplicate";
  refusals.push(...nameRefusals(reading.evidence.event, `${at}/evidence/event`, names.events, eventRule, studioEvents));
  readingRefusals(reading).forEach((refusal, index) => {
    const pointer = `${at}/refusals/${index}`;
    refusals.push(
      ...nameRefusals(refusal.code, `${pointer}/code`, names.codes, "agent-reading-refusal-duplicate", {
        names: AGENT_STUDIO_READING_REFUSAL_CODES,
        rule: "agent-reading-refusal-studio",
      }),
    );
    if (refusal.event !== undefined) {
      refusals.push(
        ...nameRefusals(refusal.event.kind, `${pointer}/event/kind`, names.events, eventRule, studioEvents),
      );
    }
  });
  const { verifier, bar, shortfalls } = reading.goal;
  if (verifier.slice(0, verifier.lastIndexOf(".")) !== `agent-${reading.workflow.type}-${language}`) {
    refusals.push(schemaRefusal("agent-reading-verifier-misnamed", `${at}/goal/verifier`));
  }
  const pointer = `${at}/goal/shortfalls`;
  if ((bar === "cited") !== (shortfalls.uncited !== undefined)) {
    const stated = shortfalls.uncited === undefined ? pointer : `${pointer}/uncited`;
    refusals.push(schemaRefusal("agent-reading-shortfall-unpaired", stated));
  }
  const eventful = readingRefusals(reading).some((refusal) => refusal.event !== undefined);
  if (eventful !== (shortfalls.unavailable !== undefined)) {
    const stated = shortfalls.unavailable === undefined ? pointer : `${pointer}/unavailable`;
    refusals.push(schemaRefusal("agent-reading-shortfall-unpaired", stated));
  }
  for (const name of ["none", "uncited", "unavailable"] as const) {
    const shortfall = shortfalls[name];
    if (shortfall === undefined) continue;
    refusals.push(
      ...nameRefusals(shortfall.id, `${pointer}/${name}/id`, names.shortfalls, "agent-reading-shortfall-duplicate", {
        names: AGENT_STUDIO_SHORTFALLS,
        rule: "agent-reading-shortfall-studio",
      }),
    );
  }
  const offered = [...AGENT_READING_WORKFLOW_TOOLS, reading.tool.name, ...(carded ? [CARD_TOOL] : [])];
  for (const text of readingTexts(reading, at)) refusals.push(...readingTextRefusals(text, vocabulary, offered));
  return refusals;
}

/**
 * The rules of a language's curated readings the schema cannot state, at pointers under `at`, the readings' pointer:
 * each reading read by `curatedReadingRefusals`, in order, against the names its earlier readings stated, its texts'
 * tools against `vocabulary`, the reading whose id is `cardReading`, the one the language's card names, offered
 * recommend_change, and a request field admitted only where `readsRequests`, the language's request form naming a
 * reader.
 */
function curatedReadingsRefusals(
  readings: readonly AgentCuratedReading[],
  language: string,
  vocabulary: readonly string[],
  cardReading: string | undefined,
  readsRequests: boolean,
  at: string,
): SchemaRefusal[] {
  const names: ReadingNames = {
    ids: new Set(),
    tools: new Set(),
    workflows: new Set(),
    codes: new Set(),
    events: new Set(),
    shortfalls: new Set(),
  };
  return readings.flatMap((reading, index) =>
    curatedReadingRefusals(
      reading,
      language,
      names,
      vocabulary,
      reading.id === cardReading,
      readsRequests,
      `${at}/${index}`,
    ),
  );
}

/**
 * The names no field at the top of a recommendation card takes, besides the members every object inherits, which no
 * field at any level takes: the members a stored recommendation holds beside the card's fields.
 */
const CARD_FIELD_RESERVED: readonly string[] = Object.freeze([
  "kind",
  "atMs",
  "change",
  "rationale",
  "evidence",
  "statement",
  "artifact",
]);

/** The most leaves a recommendation card states in all, at every level. */
const CARD_LEAVES_MAX = 16;

/** A text of a recommendation card: a string, or parts, each a string or a fill. */
type CardText = string | readonly (string | { readonly fill: string })[];

/**
 * What a card's fields offer its texts, by path: each required leaf, and each group whose fields are all leaves.
 */
interface CardFillPaths {
  readonly requiredLeaves: string[];
  readonly leafGroups: string[];
}

/**
 * The rules of one level of a card's fields the schema cannot state, at pointers under `at`, the level's list, its
 * fields' paths under `prefix`, each pushed onto `refusals` and its fills onto `paths`; answers how many leaves the
 * level holds, its groups' included. A name no earlier field of its level has (`agent-card-field-duplicate`), none of
 * `CARD_FIELD_RESERVED` at the top and none of `Object.prototype`'s at any level (`agent-card-field-reserved`), both at
 * the name; and a leaf's `maxLength` exactly on a text (`agent-card-field-length-unpaired`, at the length a label
 * states, or at a text that states none).
 */
function cardLevelRefusals(
  fields: readonly (AgentCardField | AgentCardLeaf)[],
  at: string,
  prefix: string,
  refusals: SchemaRefusal[],
  paths: CardFillPaths,
): number {
  const seen = new Set<string>();
  let leaves = 0;
  fields.forEach((field, index) => {
    const pointer = `${at}/${index}`;
    if (seen.has(field.name)) refusals.push(schemaRefusal("agent-card-field-duplicate", `${pointer}/name`));
    seen.add(field.name);
    if ((prefix === "" && CARD_FIELD_RESERVED.includes(field.name)) || PROTOTYPE_NAMES.includes(field.name)) {
      refusals.push(schemaRefusal("agent-card-field-reserved", `${pointer}/name`));
    }
    const path = `${prefix}${field.name}`;
    if (field.kind === "group") {
      if (field.fields.every((member) => member.kind !== "group")) paths.leafGroups.push(path);
      leaves += cardLevelRefusals(field.fields, `${pointer}/fields`, `${path}.`, refusals, paths);
      return;
    }
    leaves += 1;
    if (field.required) paths.requiredLeaves.push(path);
    if (field.kind === "dnsLabel" && field.maxLength !== undefined) {
      refusals.push(schemaRefusal("agent-card-field-length-unpaired", `${pointer}/maxLength`));
    } else if (field.kind === "text" && field.maxLength === undefined) {
      refusals.push(schemaRefusal("agent-card-field-length-unpaired", pointer));
    }
  });
  return leaves;
}

/**
 * The rules of one text of a recommendation card the schema cannot state, at `pointer`, the text's: each fill names a
 * value of `taken` (`agent-card-fill-not-taken`, at the part), its string parts together are at most `bound`
 * (`agent-card-text-over-bound`, at the text), and, where the model is told it (`told`), it names no tool of
 * `vocabulary` but `offered` (`agent-tool-not-offered`, at the text), a naming written as an absence not counting.
 */
function cardTextRefusals(
  text: CardText,
  pointer: string,
  bound: number,
  taken: readonly string[],
  told: boolean,
  vocabulary: readonly string[],
  offered: readonly string[],
): SchemaRefusal[] {
  const refusals: SchemaRefusal[] = [];
  if (typeof text !== "string") {
    text.forEach((part, index) => {
      if (typeof part !== "string" && !taken.includes(part.fill)) {
        refusals.push(schemaRefusal("agent-card-fill-not-taken", `${pointer}/${index}`));
      }
    });
  }
  const words = stringPartsOf(text as AgentText);
  if (words.length > bound) refusals.push(schemaRefusal("agent-card-text-over-bound", pointer));
  if (told && toolsNamedIn(words, vocabulary).some((tool) => !offered.includes(tool))) {
    refusals.push(schemaRefusal("agent-tool-not-offered", pointer));
  }
  return refusals;
}

/**
 * The rules of a language's recommendation card the schema cannot state, at pointers under `at`, the card's pointer:
 * its change is none of Studio's own card's (`agent-card-change-studio`); it names a reading of `readings`, the
 * language's curated readings (`agent-card-reading-not-stated`), whose bar is cited (`agent-card-reading-not-cited`),
 * both at the reading; its fields read by `cardLevelRefusals`, sixteen leaves at most in all
 * (`agent-card-leaves-over-bound`, at the fields); no code of its check's refusals, read as `failed` and then
 * `answered` in order, repeats an earlier one (`agent-card-refusal-repeated`, at the later); and each text read by
 * `cardTextRefusals` against the fills `AGENT_CARD_TEXT_FILLS` gives it, a paragraph's bound or a line's, the texts the
 * model is told (the tool's description, the recorded and the resumed texts) naming only the tools of `vocabulary` the
 * named reading's workflow is offered, recommend_change among them.
 */
function recommendationCardRefusals(
  card: AgentRecommendationCard,
  readings: readonly AgentCuratedReading[],
  vocabulary: readonly string[],
  at: string,
): SchemaRefusal[] {
  const refusals: SchemaRefusal[] = [];
  if ((AGENT_STUDIO_CARD_CHANGES as readonly string[]).includes(card.change)) {
    refusals.push(schemaRefusal("agent-card-change-studio", `${at}/change`));
  }
  const reading = readings.find(({ id }) => id === card.reading);
  if (reading === undefined) refusals.push(schemaRefusal("agent-card-reading-not-stated", `${at}/reading`));
  else if (reading.goal.bar !== "cited") refusals.push(schemaRefusal("agent-card-reading-not-cited", `${at}/reading`));
  const paths: CardFillPaths = { requiredLeaves: [], leafGroups: [] };
  if (cardLevelRefusals(card.fields, `${at}/fields`, "", refusals, paths) > CARD_LEAVES_MAX) {
    refusals.push(schemaRefusal("agent-card-leaves-over-bound", `${at}/fields`));
  }
  const codes = new Set<string>([card.checkRefusals.failed.code]);
  card.checkRefusals.answered.forEach(({ code }, index) => {
    if (codes.has(code)) {
      refusals.push(schemaRefusal("agent-card-refusal-repeated", `${at}/checkRefusals/answered/${index}`));
    }
    codes.add(code);
  });
  const offered = [...AGENT_READING_WORKFLOW_TOOLS, ...(reading === undefined ? [] : [reading.tool.name]), CARD_TOOL];
  const takes = ({
    requiredLeaves,
    leafGroups,
  }: {
    readonly requiredLeaves: boolean;
    readonly leafGroups: boolean;
  }) => [...(requiredLeaves ? paths.requiredLeaves : []), ...(leafGroups ? paths.leafGroups : [])];
  const fills = AGENT_CARD_TEXT_FILLS;
  const texts: readonly (readonly [CardText, string, number, readonly string[], boolean])[] = [
    [card.tool.description, `${at}/tool/description`, READING_PARAGRAPH_MAX, takes(fills.toolDescription), true],
    [card.text.recorded, `${at}/text/recorded`, READING_PARAGRAPH_MAX, takes(fills.recorded), true],
    [card.text.priorProgress, `${at}/text/priorProgress`, READING_PARAGRAPH_MAX, takes(fills.priorProgress), true],
    [card.timeline.headline, `${at}/timeline/headline`, READING_LINE_MAX, takes(fills.headline), false],
    [card.timeline.caveat, `${at}/timeline/caveat`, READING_LINE_MAX, takes(fills.caveat), false],
    [card.timeline.quoted, `${at}/timeline/quoted`, READING_PARAGRAPH_MAX, takes(fills.quoted), false],
  ];
  for (const [text, pointer, bound, taken, told] of texts) {
    refusals.push(...cardTextRefusals(text, pointer, bound, taken, told, vocabulary, offered));
  }
  return refusals;
}

/**
 * The rules of a form's reader refusals the schema cannot state, at pointers under `at`, the form's pointer: no code of
 * the list, read as `failed` and then `answered` in order, repeats an earlier code of it, so a code the reader answers
 * names one sentence.
 */
function readerRefusalRefusals(readerRefusals: AgentRequestReaderRefusals | undefined, at: string): SchemaRefusal[] {
  if (readerRefusals === undefined) return [];
  const codes = new Set<string>([readerRefusals.failed.code]);
  const refusals: SchemaRefusal[] = [];
  readerRefusals.answered.forEach(({ code }, index) => {
    if (codes.has(code)) {
      refusals.push(schemaRefusal("request-reader-refusal-repeated", `${at}/readerRefusals/answered/${index}`));
    }
    codes.add(code);
  });
  return refusals;
}

/**
 * The rules of a request form the schema cannot state, at pointers under `at`, the form's pointer, so that an admission
 * reads the form whole. A text form states no key, so only its reader refusals are read (`readerRefusalRefusals`). An
 * object form states a reader and its refusals together or neither (`request-reader-unpaired`, at the one it states).
 * Every key a check, a refusal or the selector names is one of the form's keys. Each key is ruled at most once for
 * each read: by the selector, a common check, the read's refusals or the read's checks, and with no selector by a
 * common check; and, where the form names no reader, at least once, so no key is admitted with a value no rule reads,
 * while a form that names one leaves the keys its vocabulary cannot rule to its reader. Reads exist exactly where a
 * selector names them, no two of one value. And every value rule holds a value (`requestRuleRefusals`).
 */
function requestFormRefusals(form: AgentRequestForm, at: string): SchemaRefusal[] {
  if (form.kind === "text") return readerRefusalRefusals(form.readerRefusals, at);
  const refusals: SchemaRefusal[] = [];
  if ((form.reader === undefined) !== (form.readerRefusals === undefined)) {
    const stated = form.reader === undefined ? "readerRefusals" : "reader";
    refusals.push(schemaRefusal("request-reader-unpaired", `${at}/${stated}`));
  }
  refusals.push(...readerRefusalRefusals(form.readerRefusals, at));
  const readerRules = form.reader !== undefined;
  const keys = new Set<string>(form.keys);
  const declared = (key: string, pointer: string) => {
    if (!keys.has(key)) refusals.push(schemaRefusal("request-key-undeclared", pointer));
  };
  const rule = (ruled: Set<string>, key: string, pointer: string) => {
    declared(key, pointer);
    if (ruled.has(key)) refusals.push(schemaRefusal("request-key-ruled-twice", pointer));
    ruled.add(key);
  };
  const common = new Set<string>();
  if (form.selector !== null) rule(common, form.selector.key, `${at}/selector/key`);
  form.common.forEach((check, index) => {
    rule(common, check.key, `${at}/common/${index}/key`);
    refusals.push(
      ...requestRuleRefusals(
        check,
        `${at}/common/${index}`,
        absentReading("engines[].statementLanguageData.agent.request.common[].rule.refused[].contains"),
      ),
    );
  });
  const values = new Set<string>();
  form.reads.forEach((read, index) => {
    const pointer = `${at}/reads/${index}`;
    if (values.has(read.value)) refusals.push(schemaRefusal("request-read-duplicate", `${pointer}/value`));
    values.add(read.value);
    const ruled = new Set(common);
    read.refuses.forEach(({ key }, position) => rule(ruled, key, `${pointer}/refuses/${position}/key`));
    read.checks.forEach((check, position) => {
      rule(ruled, check.key, `${pointer}/checks/${position}/key`);
      refusals.push(
        ...requestRuleRefusals(
          check,
          `${pointer}/checks/${position}`,
          absentReading("engines[].statementLanguageData.agent.request.reads[].checks[].rule.refused[].contains"),
        ),
      );
    });
    if (!readerRules && form.selector !== null && form.keys.some((key) => !ruled.has(key))) {
      refusals.push(schemaRefusal("request-key-unruled", pointer));
    }
  });
  if (!readerRules && form.selector === null) {
    form.keys.forEach((key, index) => {
      if (!common.has(key)) refusals.push(schemaRefusal("request-key-unruled", `${at}/keys/${index}`));
    });
  }
  if ((form.selector === null) !== (form.reads.length === 0)) {
    refusals.push(schemaRefusal("request-reads-without-selector", `${at}/reads`));
  }
  return refusals;
}

/**
 * The rules of an engine's statement language data the schema cannot state, at pointers under `at`: the data's name is
 * the engine's agent statement language where both are stated; it is never the SQL family's name, since an engine that
 * speaks SQL leaves the data out; a reader kind that names no operation lists none, since no reader could ever answer
 * one it lists; the `package-function` reader names its function and no other reader names one
 * (`confirmation-function-unpaired`, at the one it states); a `console-route` reader reads the console its own engine
 * states as data (`consoleRouteRefusals`); and an
 * agent part is stated only for an engine whose agent mode sends a statement, with a request form read
 * whole (`requestFormRefusals`), a text, and an MCP statement tool's texts where it states one, whose fills each name a
 * value Studio fills into that text (`agentTextRefusals`, `textFillRefusals`), whose investigation tool description,
 * tool rule and omission advice name only tools the investigation is offered, whose data analysis rule, where the text
 * states that group, names only the data analysis tools and names present_answer, and whose ungrounded planning
 * sentences name none (`agentToolTextRefusals`, which reads the language's curated readings' tools as tools too), whose
 * MCP description is at most the SDK's bound and names its engines (`mcpDescriptionRefusals`), whose curated
 * readings are read whole (`curatedReadingsRefusals`), and whose recommendation card is read whole
 * (`recommendationCardRefusals`).
 */
function statementLanguageDataRefusals(engine: EngineDeclaration, at: string): SchemaRefusal[] {
  const data = engine.statementLanguageData;
  if (data === undefined) return [];
  const refusals: SchemaRefusal[] = [];
  const pointer = `${at}/statementLanguageData`;
  const requested = engine.agent?.statementLanguage ?? absentReading("engines[].agent.statementLanguage");
  if (requested !== null && requested !== data.name) {
    refusals.push(schemaRefusal("statement-language-name-differs", `${pointer}/name`));
  }
  if (data.name === DIALECT_LANGUAGE) refusals.push(schemaRefusal("statement-language-data-sql", `${pointer}/name`));
  const { reader, operations } = data.confirmation;
  if (reader === "names-no-operation" && operations.length > 0) {
    refusals.push(schemaRefusal("confirmation-operations-unread", `${pointer}/confirmation/operations`));
  }
  if ((reader === "package-function") !== (data.confirmation.function !== undefined)) {
    const stated = reader === "package-function" ? "reader" : "function";
    refusals.push(schemaRefusal("confirmation-function-unpaired", `${pointer}/confirmation/${stated}`));
  }
  if (reader === "console-route") {
    refusals.push(
      ...consoleRouteRefusals(data.confirmation, engine.editor.language.consoleData, `${pointer}/confirmation`),
    );
  }
  if (data.agent !== null) {
    if (requested === null) refusals.push(schemaRefusal("statement-language-agent-unspoken", `${pointer}/agent`));
    refusals.push(...requestFormRefusals(data.agent.request, `${pointer}/agent/request`));
    refusals.push(...agentTextRefusals(data.agent.text, `${pointer}/agent/text`));
    const plan =
      data.agent.text.posture.plan ?? absentReading("engines[].statementLanguageData.agent.text.posture.plan");
    if (plan !== null) {
      refusals.push(...textFillRefusals(plan, AGENT_PLAN_POSTURE_FILLS, `${pointer}/agent/text/posture/plan`));
    }
    const readings = data.agent.readings ?? absentReading("engines[].statementLanguageData.agent.readings");
    const vocabulary = [...new Set<string>([...AGENT_TOOL_NAMES, ...readings.map(({ tool }) => tool.name)])];
    refusals.push(...agentToolTextRefusals(data.agent.text, vocabulary, `${pointer}/agent/text`));
    const { card } = data.agent;
    refusals.push(
      ...curatedReadingsRefusals(
        readings,
        data.name,
        vocabulary,
        card?.reading,
        data.agent.request.reader !== undefined,
        `${pointer}/agent/readings`,
      ),
    );
    if (card !== undefined) {
      refusals.push(...recommendationCardRefusals(card, readings, vocabulary, `${pointer}/agent/card`));
    }
    const mcp = data.agent.mcp ?? absentReading("engines[].statementLanguageData.agent.mcp");
    if (mcp !== null) {
      const { text } = mcp;
      refusals.push(...textFillRefusals(text, AGENT_MCP_TEXT_FILLS, `${pointer}/agent/mcp/text`));
      refusals.push(...mcpReadPastRefusals(text, `${pointer}/agent/mcp/text`));
      refusals.push(...mcpDescriptionRefusals(text.description, `${pointer}/agent/mcp/text/description`));
      const least = mcp.leastTimeout ?? absentReading("engines[].statementLanguageData.agent.mcp.leastTimeout");
      if (least !== null) {
        refusals.push(
          ...textFillRefusals({ why: least.why }, AGENT_MCP_LEAST_TIMEOUT_FILLS, `${pointer}/agent/mcp/leastTimeout`),
        );
      }
    }
  }
  return refusals;
}

/** The route classes that are not a read, each of which asks under the `console-route` reader where a route states it. */
const ASKING_ROUTE_CLASSES: readonly string[] = Object.freeze(["write", "destructive", "admin"]);

/**
 * The rules of a `console-route` confirmation reader, at pointers under `at`, the confirmation part: the reader reads
 * the console its own engine states as data, so a language whose engine states none is refused at the reader; its
 * operations are route classes other than read, every such class a route of the table states among them, so no stated
 * route that is not a read runs unasked because the list left its class out; and its text bound is the dialect's, so
 * the server's bound, the browser's and the parser's are one number.
 */
function consoleRouteRefusals(
  confirmation: NonNullable<EngineDeclaration["statementLanguageData"]>["confirmation"],
  consoleData: EngineDeclaration["editor"]["language"]["consoleData"],
  at: string,
): SchemaRefusal[] {
  if (consoleData === undefined) return [schemaRefusal("console-route-without-console", `${at}/reader`)];
  const refusals: SchemaRefusal[] = [];
  const listed = new Set<string>(confirmation.operations);
  const stated = new Set<string>(consoleData.routes.map((route) => route.class));
  if (
    [...listed].some((operation) => !ASKING_ROUTE_CLASSES.includes(operation)) ||
    ASKING_ROUTE_CLASSES.some((klass) => stated.has(klass) && !listed.has(klass))
  ) {
    refusals.push(schemaRefusal("console-route-operations", `${at}/operations`));
  }
  if (confirmation.maxTextBytes !== consoleData.dialect.maxTextBytes) {
    refusals.push(schemaRefusal("console-route-text-bound", `${at}/maxTextBytes`));
  }
  return refusals;
}

/** A slot of a caution sentence, `{name}`, the only braces the schema admits in one, and the fill of a declined change. */
const CAUTION_SLOT = /\{([a-z][a-z0-9]*)\}/g;

/** The names of the slots `sentence` holds, in order, a repeated slot once. */
function cautionSlots(sentence: string): ReadonlySet<string> {
  return new Set(Array.from(sentence.matchAll(CAUTION_SLOT), (match) => match[1] as string));
}

/**
 * The rules of an engine's cautions the schema cannot state, at pointers under
 * `at`: no caution repeats an earlier caution's id, nor a value an earlier value of its caution's name; every slot of a
 * sentence names a value its caution declares, and every declared value has a slot in `sentence`; and `sentenceOne` is
 * stated only for a caution whose values are exactly one count, and holds that value's slot.
 */
function cautionRuleRefusals(engine: EngineDeclaration, at: string): SchemaRefusal[] {
  const refusals: SchemaRefusal[] = [];
  const ids = new Set<string>();
  engine.cautions?.forEach((caution, index) => {
    const pointer = `${at}/cautions/${index}`;
    if (ids.has(caution.id)) refusals.push(schemaRefusal("caution-id-duplicate", `${pointer}/id`));
    ids.add(caution.id);
    const values = caution.values ?? absentReading("engines[].cautions[].values");
    const names = new Set<string>();
    values.forEach((value, position) => {
      if (names.has(value.name)) {
        refusals.push(schemaRefusal("caution-value-duplicate", `${pointer}/values/${position}/name`));
      }
      names.add(value.name);
    });
    const slots = cautionSlots(caution.sentence);
    if ([...slots].some((slot) => !names.has(slot))) {
      refusals.push(schemaRefusal("caution-slot-undeclared", `${pointer}/sentence`));
    }
    values.forEach((value, position) => {
      if (!slots.has(value.name))
        refusals.push(schemaRefusal("caution-value-unslotted", `${pointer}/values/${position}`));
    });
    if (caution.sentenceOne === undefined) return;
    const oneSlots = cautionSlots(caution.sentenceOne);
    if ([...oneSlots].some((slot) => !names.has(slot))) {
      refusals.push(schemaRefusal("caution-slot-undeclared", `${pointer}/sentenceOne`));
    }
    const one = values.length === 1 ? values[0] : undefined;
    if (one?.kind !== "count") {
      refusals.push(schemaRefusal("caution-sentence-one-unread", `${pointer}/sentenceOne`));
    } else if (!oneSlots.has(one.name)) {
      refusals.push(schemaRefusal("caution-sentence-one-unslotted", `${pointer}/sentenceOne`));
    }
  });
  return refusals;
}

/** One function slot of a written migration DDL: its key in the vocabulary, its path under the segment and its value. */
interface MigrationDdlSlotValue {
  readonly slot: MigrationDdlSlot;
  readonly path: string;
  readonly value: MigrationSlot | ColumnDefinitionForm | ColumnRestatement;
}

/**
 * The function slots `engine`'s migration DDL states, in the schema's member order, each a name, a declined change, or
 * at `columnDef` and `modifyColumn` the data Studio writes the statement from; none for an engine that states no
 * migration DDL or the refused form. `columnDef` is a name or its own-clause default kinds, never a declined change.
 */
function migrationDdlSlots(engine: EngineDeclaration): MigrationDdlSlotValue[] {
  const ddl = engine.migrationDdl ?? absentReading("engines[].migrationDdl");
  if (ddl === null || ddl.tableDdl === "refused") return [];
  const { createTable } = ddl;
  const createSlots: MigrationDdlSlotValue[] =
    createTable.kind === "refused"
      ? [
          {
            slot: "createTableRefusal",
            path: "createTable/createTableRefusal",
            value: createTable.createTableRefusal,
          },
        ]
      : [
          { slot: "createTablePrimaryKey", path: "createTable/primaryKey", value: createTable.primaryKey },
          { slot: "createTableForeignKey", path: "createTable/foreignKey", value: createTable.foreignKey },
        ];
  const statementSlots = [
    "columnDef",
    "createIndex",
    "dropIndex",
    "addForeignKey",
    "dropForeignKey",
    "addColumn",
    "dropColumn",
    "modifyColumn",
    "dropTable",
  ] as const;
  return [...createSlots, ...statementSlots.map((slot) => ({ slot, path: slot, value: ddl[slot] }))];
}

/** Every name of Studio's shared migration DDL functions, at any slot. */
const MIGRATION_DDL_VOCABULARY: readonly string[] = Object.freeze(Object.values(SHARED_MIGRATION_DDL_FUNCTIONS).flat());

/** Every name of Studio's shared SQL writing functions, at any slot. */
const SQL_WRITING_VOCABULARY: readonly string[] = Object.freeze(Object.values(SHARED_SQL_WRITING_FUNCTIONS).flat());

/**
 * The SQL writing facts `engine` states of its own: null where it leaves its `sqlWriting` out (`absentReading`), and
 * where it takes Studio's standard SQL writing by name, a word that states no fact and names no function of its package.
 */
function sqlWritingFactsOf(engine: EngineDeclaration): SqlWritingFacts | null {
  const writing = engine.sqlWriting ?? absentReading("engines[].sqlWriting");
  return writing === "standard" ? null : writing;
}

/**
 * The names `engine` states at the SQL writing slots a package's engine may name a function of its own at (the SDK's
 * `PACKAGE_SQL_WRITING_SLOTS`), each with its path under `sqlWriting`; none where it leaves its SQL writing out or takes
 * the standard by name, and none where a slot is null or left out. No shared name is listed at any of those slots, so
 * every name there is the package's own.
 */
function packageSqlWritingNames(engine: EngineDeclaration): (readonly [string, string])[] {
  const writing = sqlWritingFactsOf(engine);
  if (writing === null) return [];
  const createTableKey = writing.export.createTableKey ?? absentReading("engines[].sqlWriting.export.createTableKey");
  const named: (readonly [string, string | null])[] = [
    ["export/typedLiteral", writing.export.typedLiteral],
    [
      "export/declareFromSample",
      writing.export.declareFromSample ?? absentReading("engines[].sqlWriting.export.declareFromSample"),
    ],
    ["inlineEdit/boundEdit", writing.inlineEdit.boundEdit],
    ["export/createTableKey/clause", createTableKey === null ? null : createTableKey.clause],
  ];
  return named.filter((entry): entry is readonly [string, string] => entry[1] !== null);
}

/**
 * The rules of an engine's migration DDL the schema cannot state, at
 * pointers under `at`: a written form stands only beside an `sqlWriting`, the standard word or the engine's own facts,
 * whose identifier quoting quotes every name the migration writes, and a declined change names only the fills Studio fills at its slot (`MIGRATION_DECLINE_FILLS`).
 * A column restatement's removal is held by `columnRemovalRefusals`.
 */
function migrationDdlRuleRefusals(engine: EngineDeclaration, at: string): SchemaRefusal[] {
  const refusals: SchemaRefusal[] = [];
  const ddl = engine.migrationDdl ?? absentReading("engines[].migrationDdl");
  const writing = engine.sqlWriting ?? absentReading("engines[].sqlWriting");
  if (ddl?.tableDdl === "written" && writing === null) {
    refusals.push(schemaRefusal("migration-ddl-without-sql-writing", `${at}/migrationDdl`));
  }
  for (const { slot, path, value } of migrationDdlSlots(engine)) {
    if (typeof value === "string" || slot === "columnDef" || !("decline" in value)) continue;
    const fills: readonly string[] = MIGRATION_DECLINE_FILLS[slot];
    if ([...cautionSlots(value.decline)].some((fill) => !fills.includes(fill))) {
      refusals.push(schemaRefusal("migration-decline-fill-unknown", `${at}/migrationDdl/${path}`));
    }
  }
  if (ddl?.tableDdl === "written" && typeof ddl.modifyColumn === "object" && "restate" in ddl.modifyColumn) {
    const ownClause = typeof ddl.columnDef === "string" ? [] : ddl.columnDef.ownClauseDefaultKinds;
    refusals.push(...columnRemovalRefusals(ddl.modifyColumn, ownClause, `${at}/migrationDdl/modifyColumn/restate`));
  }
  return refusals;
}

/**
 * The rules of a column restatement's removal of a dropped default the schema cannot state, at pointers under `at`:
 * each kind it removes is `DEFAULT` or one of the `columnDef` slot's own-clause default kinds `ownClause`, since no other
 * kind is ever read off a default, and the line of a kind it does not remove names only the fills Studio fills into it
 * (`MIGRATION_REMOVAL_FILLS`).
 */
function columnRemovalRefusals(form: ColumnRestatement, ownClause: readonly string[], at: string): SchemaRefusal[] {
  const removal = form.restate.removeDroppedDefault;
  if (removal === null) return [];
  const refusals: SchemaRefusal[] = [];
  removal.kinds.forEach((kind, index) => {
    if (kind !== "DEFAULT" && !ownClause.includes(kind)) {
      refusals.push(schemaRefusal("column-removal-kind-undeclared", `${at}/removeDroppedDefault/kinds/${index}`));
    }
  });
  const fills: readonly string[] = MIGRATION_REMOVAL_FILLS;
  if ([...cautionSlots(removal.otherKind.decline)].some((fill) => !fills.includes(fill))) {
    refusals.push(schemaRefusal("migration-decline-fill-unknown", `${at}/removeDroppedDefault/otherKind`));
  }
  return refusals;
}

/**
 * The rules of one engine's connection, editor, SQL text, SQL writing facts, migration DDL, maintenance specs, agent
 * readings, agent overlay, statement language data, claims, safeguards, object model and cautions the schema cannot
 * state, at pointers under `at`.
 */
/** The names of `Object.prototype`, which a field name shares with every object a reader indexes by name. */
const PROTOTYPE_NAMES: readonly string[] = Object.freeze(Object.getOwnPropertyNames(Object.prototype));

/**
 * The rules of the fields an engine declares for itself the schema cannot state, at pointers under `at`: a declared
 * name is none of the contract's field names, the members of a stored or listed connection core reads itself (the
 * server markers it sets on a listed connection in code and the read roots included) and the names of
 * `Object.prototype` (`declared-field-reserved`), and is declared once (`declared-field-duplicate`); every declared
 * name with a dialog is one of the engine's `fields` (`declared-field-unlisted`), and every name of `fields` outside
 * the contract's field names has an entry (`field-not-declared`). A declared field with no dialog is set only by the operator's seed file, so it is none of
 * `fields` (`operator-only-field-listed`), which the dialog draws, and one of the engine's seed-only fields
 * (`operator-only-field-not-seed-only`), without which nothing could set it. Every declared field with a dialog has a
 * label in the engine's dialog, since the dialog has no word of its own for it (`declared-field-label-missing`), and
 * one declared secret is drawn by a text box, the one control the dialog masks (`declared-secret-control`); a field
 * declared public or identity may take any control, and is drawn unmasked
 * where Studio grants its class, masked where Studio stores it as secret and its control is a text box. A field
 * declared secret states that the provider cache key frames it (`declared-secret-cache-key`), since Studio frames every
 * field it stores as secret whatever the declaration says, and a declaration does not state what Studio overrides. For
 * the same reason a field declared secret states that neither the server fingerprint (`declared-secret-fingerprint`)
 * nor the agent's connection identity (`declared-secret-agent-identity`) frames it: Studio frames no field it stores as
 * secret in either, since the fingerprint leaves the server and the identity is stored. A cosmetic field, one whose
 * other value changes only how the connection is presented, is declared public (`declared-cosmetic-class`), since a
 * field stored as identity or as secret decides which server or as whom, and neither the fingerprint nor the agent
 * identity frames it (`declared-cosmetic-framed`), since another value of a framed field reaches another server or
 * another catalog. A field drawn behind the Advanced accordion is drawn there as the smaller box with no icon, so it is
 * a text box (`declared-advanced-control`) and names no icon (`declared-advanced-icon`).
 */
function declaredFieldRefusals(
  connection: EngineDeclaration["connection"],
  at: string,
  vocabularies: FieldVocabularies,
): SchemaRefusal[] {
  const refusals: SchemaRefusal[] = [];
  const fields = new Set<string>(connection.fields);
  const declared = new Set<string>();
  const labelled = new Set<string>(
    (connection.dialog?.labels ?? absentReading("engines[].connection.dialog.labels")).map(({ field }) => field),
  );
  const seedOnlyRow = connection.seedOnly ?? absentReading("engines[].connection.seedOnly");
  const seedOnly = new Set<string>(seedOnlyRow === null ? [] : seedOnlyRow.fields);
  (connection.declaredFields ?? absentReading("engines[].connection.declaredFields")).forEach(
    ({ name, dialog, class: declaredClass, cacheKey, ...roles }, index) => {
      const entry = `${at}/connection/declaredFields/${index}`;
      if (dialog !== null && !labelled.has(name)) refusals.push(schemaRefusal("declared-field-label-missing", entry));
      if (dialog !== null && declaredClass === "secret" && dialog.control.kind !== "text") {
        refusals.push(schemaRefusal("declared-secret-control", `${entry}/dialog/control`));
      }
      if (declaredClass === "secret" && !cacheKey) {
        refusals.push(schemaRefusal("declared-secret-cache-key", `${entry}/cacheKey`));
      }
      if (declaredClass === "secret" && roles.fingerprint) {
        refusals.push(schemaRefusal("declared-secret-fingerprint", `${entry}/fingerprint`));
      }
      if (declaredClass === "secret" && roles.agentIdentity) {
        refusals.push(schemaRefusal("declared-secret-agent-identity", `${entry}/agentIdentity`));
      }
      const cosmetic = roles.cosmetic ?? absentReading("engines[].connection.declaredFields[].cosmetic");
      if (cosmetic && declaredClass !== "public") {
        refusals.push(schemaRefusal("declared-cosmetic-class", `${entry}/cosmetic`));
      }
      if (cosmetic && (roles.fingerprint || roles.agentIdentity)) {
        refusals.push(schemaRefusal("declared-cosmetic-framed", `${entry}/cosmetic`));
      }
      const advanced =
        dialog !== null && (dialog.advanced ?? absentReading("engines[].connection.declaredFields[].dialog.advanced"));
      if (advanced && dialog.control.kind !== "text") {
        refusals.push(schemaRefusal("declared-advanced-control", `${entry}/dialog/advanced`));
      }
      if (advanced && dialog.icon !== undefined) {
        refusals.push(schemaRefusal("declared-advanced-icon", `${entry}/dialog/advanced`));
      }
      const pointer = `${entry}/name`;
      const reserved =
        vocabularies.fieldNames.has(name) || vocabularies.recordMembers.has(name) || PROTOTYPE_NAMES.includes(name);
      if (reserved) refusals.push(schemaRefusal("declared-field-reserved", pointer));
      if (declared.has(name)) refusals.push(schemaRefusal("declared-field-duplicate", pointer));
      declared.add(name);
      if (dialog !== null && !fields.has(name)) refusals.push(schemaRefusal("declared-field-unlisted", pointer));
      if (dialog === null && fields.has(name)) refusals.push(schemaRefusal("operator-only-field-listed", pointer));
      if (dialog === null && !seedOnly.has(name)) {
        refusals.push(schemaRefusal("operator-only-field-not-seed-only", pointer));
      }
    },
  );
  connection.fields.forEach((field, index) => {
    if (!vocabularies.fieldNames.has(field) && !declared.has(field)) {
      refusals.push(schemaRefusal("field-not-declared", `${at}/connection/fields/${index}`));
    }
  });
  return refusals;
}

function engineRuleRefusals(engine: EngineDeclaration, at: string, vocabularies: FieldVocabularies): SchemaRefusal[] {
  const refusals: SchemaRefusal[] = [];
  const { connection } = engine;
  const fields = new Set<string>(connection.fields);
  const refusedSeen = new Set<string>();
  (connection.refused ?? absentReading("engines[].connection.refused")).forEach(({ field }, index) => {
    const pointer = `${at}/connection/refused/${index}`;
    if (fields.has(field)) refusals.push(schemaRefusal("refused-field-declared", pointer));
    if (refusedSeen.has(field)) refusals.push(schemaRefusal("refused-field-duplicate", pointer));
    refusedSeen.add(field);
    // A refused name outside the contract's vocabulary is of the declared field form, and like a declared name it is
    // no member core reads itself.
    const reserved = vocabularies.recordMembers.has(field) || PROTOTYPE_NAMES.includes(field);
    if (!vocabularies.fieldNames.has(field) && reserved) {
      refusals.push(schemaRefusal("refused-field-reserved", pointer));
    }
  });
  const declaredFields = connection.declaredFields ?? absentReading("engines[].connection.declaredFields");
  // A field superseding the agent credential outside the contract's vocabulary is of the declared field form, and is a
  // field the engine declares for itself, the only other field its provider can sign in with.
  (connection.agentCredential ?? absentReading("engines[].connection.agentCredential"))?.supersededBy.forEach(
    (field, index) => {
      if (!vocabularies.fieldNames.has(field) && !declaredFields.some(({ name }) => name === field)) {
        refusals.push(
          schemaRefusal("superseding-field-undeclared", `${at}/connection/agentCredential/supersededBy/${index}`),
        );
      }
    },
  );
  const operatorOnly = new Set<string>(declaredFields.filter(({ dialog }) => dialog === null).map(({ name }) => name));
  (connection.seedOnly ?? absentReading("engines[].connection.seedOnly"))?.fields.forEach((field, index) => {
    if (!fields.has(field) && !operatorOnly.has(field)) {
      refusals.push(schemaRefusal("seed-only-field-undeclared", `${at}/connection/seedOnly/fields/${index}`));
    }
  });
  connection.hostPathFields.forEach((field, index) => {
    const declared = declaredFields.find(({ name }) => name === field);
    const pointer = `${at}/connection/hostPathFields/${index}`;
    if (declared === undefined || declared.dialog !== null) {
      refusals.push(schemaRefusal("host-path-field-undeclared", pointer));
    } else if (declared.class === "secret") refusals.push(schemaRefusal("host-path-field-secret", pointer));
  });
  refusals.push(...declaredFieldRefusals(connection, at, vocabularies));
  refusals.push(...dialogRuleRefusals(connection, at, vocabularies));
  refusals.push(...hostAndWarningRuleRefusals(connection, at));
  refusals.push(...hostEndpointRuleRefusals(connection, at));
  refusals.push(...hostReadingRuleRefusals(connection, at));
  refusals.push(...billedComputeRuleRefusals(connection, at));
  refusals.push(...fieldRuleRefusals(connection, at));
  refusals.push(...connectionStringRuleRefusals(connection, at));
  refusals.push(...tlsModeRuleRefusals(connection, at, vocabularies.tlsModes));
  refusals.push(...editorRuleRefusals(engine, at, vocabularies));
  refusals.push(...addressNameListRefusals(engine, at));
  refusals.push(...clausePatternRefusals(engine, at));
  refusals.push(...completionQuotingRefusals(engine, at));
  refusals.push(...readQueryFormsRefusals(engine, at));
  refusals.push(...sqlStatementsRefusals(engine, at));
  refusals.push(...sqlWritingRuleRefusals(engine, at, vocabularies));
  refusals.push(...migrationDdlRuleRefusals(engine, at));
  refusals.push(...maintenanceRuleRefusals(engine, at));
  refusals.push(...agentReadingRuleRefusals(engine, at));
  refusals.push(...agentOverlayRuleRefusals(engine, at));
  refusals.push(...statementLanguageDataRefusals(engine, at));
  refusals.push(...claimRuleRefusals(engine, at));
  refusals.push(...safeguardRuleRefusals(engine, at));
  refusals.push(...objectModelRuleRefusals(engine, at));
  refusals.push(...serverLevelRuleRefusals(engine, at));
  refusals.push(...cautionRuleRefusals(engine, at));
  refusals.push(...writingFormRuleRefusals(engine, at));
  refusals.push(...schemaRefreshRuleRefusals(engine, at));
  refusals.push(...iconStrokeRuleRefusals(engine, at));
  refusals.push(...sampleRuleRefusals(engine, at));
  refusals.push(...discoveryRuleRefusals(engine, at));
  refusals.push(...discoveryRepeatRefusals([engine], () => at));
  refusals.push(...resourceDiscoveryRefusals(engine, at));
  refusals.push(...resourceKindRepeatRefusals([engine], () => at));
  return refusals;
}

/**
 * The rule of a manifest's curated readings and its agent reading call the schema cannot state: an engine states
 * readings only where the package offers `calls.agent.reading` (`agent-reading-call-not-offered`, at the engine's
 * readings), since the host makes that call for each one, and the package offers it only where an engine states one
 * (`agent-reading-call-unused`, at the offer), since no request could ever reach it. A segment left out offers nothing.
 * The rule is the manifest's and not the engine's, so `validateEngine` does not read it.
 */
function readingCallRefusals(manifest: ProviderManifest): SchemaRefusal[] {
  const offered = manifest.calls.agent?.reading === "offered";
  const refusals: SchemaRefusal[] = [];
  let stated = false;
  manifest.engines.forEach((engine, index) => {
    if (engine.statementLanguageData?.agent?.readings === undefined) return;
    stated = true;
    if (!offered) {
      refusals.push(
        schemaRefusal("agent-reading-call-not-offered", `/engines/${index}/statementLanguageData/agent/readings`),
      );
    }
  });
  if (offered && !stated) refusals.push(schemaRefusal("agent-reading-call-unused", "/calls/agent/reading"));
  return refusals;
}

/**
 * The rules of an engine's forms the schema cannot state, at their pointer under `at`: forms that state no Create Table
 * form and offer neither the inline row edit nor the test data say what the forms left out say, so "offers none" has
 * one spelling (`writing-forms-empty`); and a Create Table form's key type is one of the types the form lists, compared
 * as written, since the form's dropdown offers exactly those. A Create Table form left out reads as none, and the
 * standard SQL writing states no forms.
 */
function writingFormRuleRefusals(engine: EngineDeclaration, at: string): SchemaRefusal[] {
  const forms = sqlWritingFactsOf(engine)?.forms;
  if (forms === undefined) return [];
  const form = forms.createTable ?? absentReading("engines[].sqlWriting.forms.createTable");
  if (form === null) {
    const offersNone = forms.inlineRowEdit === "not-offered" && forms.testData === "not-offered";
    return offersNone ? [schemaRefusal("writing-forms-empty", `${at}/sqlWriting/forms`)] : [];
  }
  if (form.types.includes(form.keyType)) return [];
  return [schemaRefusal("create-table-key-type-unlisted", `${at}/sqlWriting/forms/createTable/keyType`)];
}

/**
 * The rules of an engine's schema refresh pattern the schema cannot state, at its source's pointer under `at`: it
 * compiles with its flag and holds no group `portablePattern` refuses (`clausePatternRefusal`), since the browser
 * compiles it.
 */
function schemaRefreshRuleRefusals(engine: EngineDeclaration, at: string): SchemaRefusal[] {
  const pattern = engine.editor.schemaRefresh;
  if (pattern === undefined) return [];
  return clausePatternRefusal(pattern.source, pattern.flags, `${at}/editor/schemaRefresh/source`);
}

/**
 * The rule of an engine's icon shapes the schema cannot state, at each refused stroke's pointer under `at`: a shape
 * that states it is not stroked is filled, with the mark's colour or a fixed colour, since an unfilled shape (no fill,
 * or fill none) without a stroke draws nothing.
 */
function iconStrokeRuleRefusals(engine: EngineDeclaration, at: string): SchemaRefusal[] {
  const shapes = engine.presentation?.icon?.shapes ?? [];
  return shapes.flatMap((shape, index) =>
    Object.entries(shape).flatMap(([kind, drawn]: [string, { fill?: string; stroke?: string }]) =>
      drawn.stroke === "none" && (drawn.fill === undefined || drawn.fill === "none")
        ? [schemaRefusal("icon-stroke-unfilled", `${at}/presentation/icon/shapes/${index}/${kind}/stroke`)]
        : [],
    ),
  );
}

/**
 * The rule of an engine's sample the schema cannot state, at its pointer under `at`: an engine that states a sample
 * opens a local file and takes the database field, since Studio lists the sample's copy as a connection whose database
 * is the copy's path, which only such an engine can open.
 */
function sampleRuleRefusals(engine: EngineDeclaration, at: string): SchemaRefusal[] {
  if (engine.sample === undefined) return [];
  const { connection } = engine;
  if (connection.opensLocalFile && connection.fields.includes("database")) return [];
  return [schemaRefusal("sample-without-local-file", `${at}/sample`)];
}

/**
 * The rules of an engine's container discovery the schema cannot state, at their pointers under `at`: an engine that
 * states discovery states a default port (`discovery-without-default-port`), the port Studio connects a discovered
 * container on; a variant's env match is one of the discovery's env keys (`discovery-env-match-undeclared`), since
 * Studio hands the function only those; a label is stated once in the engine (`discovery-label-duplicate`), since it
 * names the connection; and a variant lists an image or states an env match (`discovery-variant-unmatched`), or no
 * container is ever recognised as it.
 */
function discoveryRuleRefusals(engine: EngineDeclaration, at: string): SchemaRefusal[] {
  const { discovery } = engine;
  if (discovery === undefined) return [];
  const refusals: SchemaRefusal[] = [];
  if ((engine.connection.defaults?.port ?? absentReading("engines[].connection.defaults.port")) === null) {
    refusals.push(schemaRefusal("discovery-without-default-port", `${at}/discovery`));
  }
  const labels = new Set<string>();
  discovery.variants.forEach((variant, index) => {
    const pointer = `${at}/discovery/variants/${index}`;
    const images = variant.images ?? absentReading("engines[].discovery.variants[].images");
    const envMatch = variant.envMatch ?? absentReading("engines[].discovery.variants[].envMatch");
    if (envMatch !== null && !discovery.envKeys.includes(envMatch)) {
      refusals.push(schemaRefusal("discovery-env-match-undeclared", `${pointer}/envMatch`));
    }
    if (labels.has(variant.label)) refusals.push(schemaRefusal("discovery-label-duplicate", `${pointer}/label`));
    labels.add(variant.label);
    if (images.length === 0 && envMatch === null) {
      refusals.push(schemaRefusal("discovery-variant-unmatched", pointer));
    }
  });
  return refusals;
}

/**
 * The rule of container discovery across `engines`, which one engine's rules cannot see beyond itself: an image is
 * listed once (`discovery-image-duplicate`) and an env key is matched on by one variant (`discovery-env-match-duplicate`),
 * so a container one package recognises is recognised as one variant of one engine. The repeat is refused at its
 * pointer, under `atOf(index)` for the engine at `index`. Read over one engine by its own rules, and over a manifest's
 * engines by the manifest's, an exact repeat of a refusal removed.
 */
function discoveryRepeatRefusals(
  engines: readonly EngineDeclaration[],
  atOf: (index: number) => string,
): SchemaRefusal[] {
  const refusals: SchemaRefusal[] = [];
  const images = new Set<string>();
  const matches = new Set<string>();
  engines.forEach((engine, engineIndex) => {
    engine.discovery?.variants.forEach((variant, index) => {
      const pointer = `${atOf(engineIndex)}/discovery/variants/${index}`;
      (variant.images ?? absentReading("engines[].discovery.variants[].images")).forEach((image, position) => {
        if (images.has(image))
          refusals.push(schemaRefusal("discovery-image-duplicate", `${pointer}/images/${position}`));
        images.add(image);
      });
      const envMatch = variant.envMatch ?? absentReading("engines[].discovery.variants[].envMatch");
      if (envMatch === null) return;
      if (matches.has(envMatch)) {
        refusals.push(schemaRefusal("discovery-env-match-duplicate", `${pointer}/envMatch`));
      }
      matches.add(envMatch);
    });
  });
  return refusals;
}

/** A slot of a resource kind's name template: a field id, or `name` or `user`, in braces. */
const RESOURCE_TEMPLATE_SLOT = /\{([a-z][A-Za-z0-9]{0,31})\}/g;

/** A slot of a resource discovery refusal's sentence, in braces. */
const RESOURCE_REFUSAL_SLOT = /\{([a-z][a-z0-9]{0,31})\}/g;

/** The slots a resource discovery refusal's sentence may hold, each filled from a name and never from a Secret value. */
const RESOURCE_REFUSAL_SLOTS: readonly string[] = Object.freeze(["secret", "user", "service", "name", "namespace"]);

/**
 * The slots a resource kind's Secret name template fills from the resource's and the user's names, which no user field
 * id may repeat, so a template's slot names one value.
 */
const RESOURCE_NAME_SLOTS: readonly string[] = Object.freeze(["name", "user"]);

/** The member every path a resource kind reads from the resource itself starts under. */
const RESOURCE_SPEC = "/spec/";

function slotsOf(text: string, slot: RegExp): string[] {
  return Array.from(text.matchAll(slot), (match) => match[1] ?? "");
}

/**
 * A field reference's refusal at `pointer`: `id` names no field of `fields`, the level the referring member reads, or a
 * field of a class other than `as`, or a list field, whose value is never the one value the member reads.
 */
function resourceFieldReferenceRefusals(
  fields: readonly ResourceField[],
  id: string | null,
  as: ResourceField["as"],
  pointer: string,
): SchemaRefusal[] {
  if (id === null) return [];
  const field = fields.find((candidate) => candidate.id === id);
  if (field !== undefined && field.as === as && field.each === undefined) return [];
  return [schemaRefusal("resource-field-reference-unknown", pointer)];
}

/**
 * The rules of one resource kind the schema cannot state, at their pointers under `pointer`. A field id is stated once
 * among the kind's fields and its users' fields (`resource-field-id-duplicate`), since a template slot and the function's
 * values name a field by it, and a user field's id is neither `name` nor `user` (`resource-field-id-slot`), the slots a
 * Secret name template fills from the resource's and the user's names, so a slot never names both. A field reference
 * names a field of its member's level and class that is one value (`resource-field-reference-unknown`): `tlsField` a
 * boolean field of the resource, `service.nameField` a serviceName field of the resource, `secret.supplied.field` a
 * reference field of the resource, and `users.secretNameField` an objectName field of the users. An absent text is
 * stated only on a user field of one text value (`resource-field-absent-misplaced`), the only field a template or the
 * function reads in a missing value's place. A template holds only its slots (`resource-template-slot-unknown`): `{name}` in the Service's, and in the Secret's also
 * `{user}` where the kind has users and the id of a user field that states an absent text. A key the operator also
 * writes is never kept (`resource-secret-key-repeated`), a supplied Secret's required key is kept
 * (`resource-supplied-key-unkept`), and a supplied Secret is never beside the generic type Opaque
 * (`resource-supplied-secret-untyped`), so an untied generic Secret is never kept. A default user is stated only in
 * a kind that reads no field of the resource (`resource-default-user-beside-fields`): the row named after a resource
 * without users keeps no user list, and Studio's export reader requires the list wherever the row keeps a spec, which a
 * kept field of the resource would write. A path read from the resource, a field of the resource's, the user list's or
 * a reserve path, starts under its spec, and a field of the resource is never in the user list
 * (`resource-pointer-outside-spec`), so discovery reads no member the operator writes and no user's member as the
 * resource's.
 */
function resourceKindRefusals(kind: ResourceKind, pointer: string): SchemaRefusal[] {
  const refusals: SchemaRefusal[] = [];
  const fields = kind.fields ?? absentReading("engines[].resourceDiscovery.kinds[].fields");
  const users = kind.users ?? absentReading("engines[].resourceDiscovery.kinds[].users");
  const userFields = users?.fields ?? absentReading("engines[].resourceDiscovery.kinds[].users.fields");
  const usersAt = users?.at ?? null;

  const ids = new Set<string>();
  const leveled: [field: ResourceField, at: string, user: boolean][] = [
    ...fields.map((field, index): [ResourceField, string, boolean] => [field, `${pointer}/fields/${index}`, false]),
    ...userFields.map((field, index): [ResourceField, string, boolean] => [
      field,
      `${pointer}/users/fields/${index}`,
      true,
    ]),
  ];
  for (const [field, at, user] of leveled) {
    if (ids.has(field.id)) refusals.push(schemaRefusal("resource-field-id-duplicate", `${at}/id`));
    ids.add(field.id);
    if (user && RESOURCE_NAME_SLOTS.includes(field.id)) {
      refusals.push(schemaRefusal("resource-field-id-slot", `${at}/id`));
    }
    if (field.absent !== undefined && (!user || field.each !== undefined || field.as === "boolean")) {
      refusals.push(schemaRefusal("resource-field-absent-misplaced", `${at}/absent`));
    }
    if (user) continue;
    const outside = !field.at.startsWith(RESOURCE_SPEC);
    const inUsers = usersAt !== null && (field.at === usersAt || field.at.startsWith(`${usersAt}/`));
    if (outside || inUsers) refusals.push(schemaRefusal("resource-pointer-outside-spec", `${at}/at`));
  }

  const { service, secret } = kind;
  const supplied = secret.supplied ?? absentReading("engines[].resourceDiscovery.kinds[].secret.supplied");
  refusals.push(
    ...resourceFieldReferenceRefusals(
      fields,
      kind.tlsField ?? absentReading("engines[].resourceDiscovery.kinds[].tlsField"),
      "boolean",
      `${pointer}/tlsField`,
    ),
    ...resourceFieldReferenceRefusals(
      fields,
      service.nameField ?? absentReading("engines[].resourceDiscovery.kinds[].service.nameField"),
      "serviceName",
      `${pointer}/service/nameField`,
    ),
    ...resourceFieldReferenceRefusals(fields, supplied?.field ?? null, "reference", `${pointer}/secret/supplied/field`),
    ...resourceFieldReferenceRefusals(
      userFields,
      users?.secretNameField ?? absentReading("engines[].resourceDiscovery.kinds[].users.secretNameField"),
      "objectName",
      `${pointer}/users/secretNameField`,
    ),
  );

  if (slotsOf(service.name, RESOURCE_TEMPLATE_SLOT).some((slot) => slot !== "name")) {
    refusals.push(schemaRefusal("resource-template-slot-unknown", `${pointer}/service/name`));
  }
  const secretSlots = new Set(["name"]);
  if (users !== null) secretSlots.add("user");
  for (const field of userFields) if (field.absent !== undefined) secretSlots.add(field.id);
  if (slotsOf(secret.name, RESOURCE_TEMPLATE_SLOT).some((slot) => !secretSlots.has(slot))) {
    refusals.push(schemaRefusal("resource-template-slot-unknown", `${pointer}/secret/name`));
  }

  (secret.others ?? absentReading("engines[].resourceDiscovery.kinds[].secret.others")).forEach((key, index) => {
    if (secret.kept.includes(key)) {
      refusals.push(schemaRefusal("resource-secret-key-repeated", `${pointer}/secret/others/${index}`));
    }
  });
  if (supplied !== null) {
    supplied.required.forEach((key, index) => {
      if (!secret.kept.includes(key)) {
        refusals.push(schemaRefusal("resource-supplied-key-unkept", `${pointer}/secret/supplied/required/${index}`));
      }
    });
    if (secret.type === "Opaque") {
      refusals.push(schemaRefusal("resource-supplied-secret-untyped", `${pointer}/secret/supplied`));
    }
  }

  const defaultUser = users?.defaultUser ?? absentReading("engines[].resourceDiscovery.kinds[].users.defaultUser");
  if (defaultUser && fields.length > 0) {
    refusals.push(schemaRefusal("resource-default-user-beside-fields", `${pointer}/users/defaultUser`));
  }

  if (usersAt !== null && !usersAt.startsWith(RESOURCE_SPEC)) {
    refusals.push(schemaRefusal("resource-pointer-outside-spec", `${pointer}/users/at`));
  }
  (kind.reserves ?? absentReading("engines[].resourceDiscovery.kinds[].reserves")).forEach((path, index) => {
    if (!path.startsWith(RESOURCE_SPEC)) {
      refusals.push(schemaRefusal("resource-pointer-outside-spec", `${pointer}/reserves/${index}`));
    }
  });
  return refusals;
}

/**
 * The rules of an engine's resource discovery the schema cannot state, at their pointers under `at`: an engine that
 * states it states a default port (`resource-discovery-without-default-port`), the port Studio connects a discovered
 * resource on where its function answers none; a kind's label is stated once in the engine
 * (`resource-kind-label-duplicate`), since it names the connection; each kind holds to `resourceKindRefusals`; and a
 * refusal's id is stated once in the engine (`resource-refusal-id-duplicate`), since the function answers it by that id,
 * and its sentence holds only the slots Studio fills from names (`resource-refusal-slot-unknown`).
 */
function resourceDiscoveryRefusals(engine: EngineDeclaration, at: string): SchemaRefusal[] {
  const { resourceDiscovery } = engine;
  if (resourceDiscovery === undefined) return [];
  const pointer = `${at}/resourceDiscovery`;
  const refusals: SchemaRefusal[] = [];
  if ((engine.connection.defaults?.port ?? absentReading("engines[].connection.defaults.port")) === null) {
    refusals.push(schemaRefusal("resource-discovery-without-default-port", pointer));
  }
  const labels = new Set<string>();
  resourceDiscovery.kinds.forEach((kind, index) => {
    const kindAt = `${pointer}/kinds/${index}`;
    if (labels.has(kind.label)) refusals.push(schemaRefusal("resource-kind-label-duplicate", `${kindAt}/label`));
    labels.add(kind.label);
    refusals.push(...resourceKindRefusals(kind, kindAt));
  });
  const ids = new Set<string>();
  (resourceDiscovery.refusals ?? absentReading("engines[].resourceDiscovery.refusals")).forEach((refusal, index) => {
    const refusalAt = `${pointer}/refusals/${index}`;
    if (ids.has(refusal.id)) refusals.push(schemaRefusal("resource-refusal-id-duplicate", `${refusalAt}/id`));
    ids.add(refusal.id);
    if (slotsOf(refusal.sentence, RESOURCE_REFUSAL_SLOT).some((slot) => !RESOURCE_REFUSAL_SLOTS.includes(slot))) {
      refusals.push(schemaRefusal("resource-refusal-slot-unknown", `${refusalAt}/sentence`));
    }
  });
  return refusals;
}

/**
 * The rule of resource discovery across `engines`, which one engine's rules cannot see beyond itself: a kind's slug is
 * stated once (`resource-kind-slug-duplicate`), since the deployment's kind list and a connection's id name the kind
 * by it, and a group and plural pair is stated once (`resource-kind-resource-duplicate`, at the later kind), so one
 * resource is listed as one kind. Read over one engine by its own rules, and over a manifest's engines by the
 * manifest's, an exact repeat of a refusal removed.
 */
function resourceKindRepeatRefusals(
  engines: readonly EngineDeclaration[],
  atOf: (index: number) => string,
): SchemaRefusal[] {
  const refusals: SchemaRefusal[] = [];
  const slugs = new Set<string>();
  const resources = new Set<string>();
  engines.forEach((engine, engineIndex) => {
    engine.resourceDiscovery?.kinds.forEach((kind, index) => {
      const pointer = `${atOf(engineIndex)}/resourceDiscovery/kinds/${index}`;
      if (slugs.has(kind.slug)) refusals.push(schemaRefusal("resource-kind-slug-duplicate", `${pointer}/slug`));
      slugs.add(kind.slug);
      // A group holds no slash, so the pair is one key.
      const resource = `${kind.group}/${kind.plural}`;
      if (resources.has(resource)) refusals.push(schemaRefusal("resource-kind-resource-duplicate", pointer));
      resources.add(resource);
    });
  });
  return refusals;
}

/**
 * The rules of the manifest's fence aliases across its engines, which one engine's rules cannot see: an alias is never
 * the id of another engine of the manifest, and never an alias an earlier engine declares, so a tag names at most one
 * engine. The repeat is refused at the later engine.
 */
function fenceAliasRuleRefusals(engines: readonly EngineDeclaration[]): SchemaRefusal[] {
  const refusals: SchemaRefusal[] = [];
  const ids = engines.map((engine) => engine.id);
  const declared = new Set<string>();
  engines.forEach((engine, position) => {
    const aliases = engine.editor.fenceAliases ?? absentReading("engines[].editor.fenceAliases");
    aliases.forEach((alias, index) => {
      const pointer = `/engines/${position}/editor/fenceAliases/${index}`;
      if (ids.some((id, other) => other !== position && id === alias)) {
        refusals.push(schemaRefusal("fence-alias-engine-id", pointer));
      }
      if (declared.has(alias)) refusals.push(schemaRefusal("fence-alias-duplicate", pointer));
    });
    for (const alias of aliases) declared.add(alias);
  });
  return refusals;
}

/**
 * The rule of the manifest's URL forms across its engines, which one engine's rules cannot see: a scheme an earlier
 * engine's URL form lists is refused at the later engine's scheme, so a pasted URL's scheme names at most one engine of
 * the manifest. A scheme listed twice in one form is the engine's own rule; where an earlier engine lists it too, both
 * rules name the repeat's pointer and `ordered` keeps one refusal there.
 */
function urlFormSchemeRuleRefusals(engines: readonly EngineDeclaration[]): SchemaRefusal[] {
  const refusals: SchemaRefusal[] = [];
  const earlier = new Set<string>();
  engines.forEach((engine, position) => {
    const schemes = engine.connection.connectionString?.paste?.urlForm?.schemes ?? [];
    schemes.forEach(({ scheme }, index) => {
      if (earlier.has(scheme)) {
        refusals.push(
          schemaRefusal(
            "url-form-scheme-duplicate",
            `/engines/${position}/connection/connectionString/paste/urlForm/schemes/${index}/scheme`,
          ),
        );
      }
    });
    for (const { scheme } of schemes) earlier.add(scheme);
  });
  return refusals;
}

/**
 * The proxy variables, upper-case, which `runtime.env` may not declare: a package never reads a proxy setting, so
 * every route out of Studio's process is core's. The lower-case forms are already refused by the name pattern.
 */
const PROXY_VARIABLES: readonly string[] = Object.freeze(["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY"]);

/**
 * The rules of a whole manifest the schema cannot state: no proxy variable in the environment, a state directory
 * whose variable the environment declares, unique engine ids, compatibility entries that match, fence aliases that
 * name one engine each, an object model stated by every engine where the package offers objects.tree, objects.source or objects.keyScan, since each is read only through it,
 * a model and an offer of objects.tree for every engine that states a `connection.serverLevel`
 * (`server-level-model-unstated`), since the server's databases are listed only through it,
 * no kind with source where the package does not offer objects.source, since an engine's source is read only through
 * it, a key scan shape in the model exactly where the package offers objects.keyScan, an absent offer read as
 * not-offered (both facets were added to the schema later), an object edit offered only beside objects.source, whose
 * source document alone carries an object's Edit offer, and only where every engine's model states a kind that accepts
 * source edits and its object edit write path is not absent, since the package has code that sends a write there (an
 * absent offer is not-offered, and a kind that accepts edits beside no offer stays admitted, since Studio withholds the
 * Edit offer by the record), no maintenance spec kind or catalog capture kind word in an
 * engine that states no model, since no model states that kind, and statement sessions of execute, where stated, that
 * list readOnly exactly where execute honours it, so the read-only statement session is one fact stated twice alike,
 * no migration DDL function a package's engine names but one of Studio's shared functions for its slot
 * (`SHARED_MIGRATION_DDL_FUNCTIONS`), since no package function runs in the browser, but at the slots of
 * `PACKAGE_MIGRATION_DDL_SLOTS`, where its own function is called on Studio's server, no name of its own, at those slots
 * or at the SQL writing slots of `PACKAGE_SQL_WRITING_SLOTS`, that is a shared function of another slot
 * (`function-name-shared`), since Studio reads a shared name as the shared function, and a row action function its
 * dialect row names exactly where its object model declares at least one row action, since a package engine's row
 * action request is written by that function alone and Studio never calls one named for an engine that declares none.
 * Those last two rules are the manifest's and not the engine's: a bundled engine's declaration, read alone by
 * `validateEngine`, names Studio's own migration DDL functions, and its row actions are written by Studio's own dialect
 * generators. A completion reader and a temporal literal are stated as data, which the schema holds for an engine read
 * alone as well.
 */
function manifestRuleRefusals(manifest: ProviderManifest, vocabularies: FieldVocabularies): SchemaRefusal[] {
  const refusals: SchemaRefusal[] = [];
  manifest.runtime.env?.forEach((variable, index) => {
    if (PROXY_VARIABLES.includes(variable.name)) {
      refusals.push(schemaRefusal("env-proxy-variable", `/runtime/env/${index}/name`));
    }
  });
  const { stateDirectory } = manifest.runtime;
  if (stateDirectory !== undefined && !manifest.runtime.env?.some(({ name }) => name === stateDirectory.environment)) {
    refusals.push(schemaRefusal("state-directory-environment-undeclared", "/runtime/stateDirectory/environment"));
  }
  const { metadataEndpoint } = manifest.runtime;
  if (metadataEndpoint !== undefined) {
    const declares = (variable: string) => manifest.runtime.env?.some(({ name }) => name === variable) === true;
    if (!declares(metadataEndpoint.optInEnv)) {
      refusals.push(schemaRefusal("metadata-endpoint-env-undeclared", "/runtime/metadataEndpoint/optInEnv"));
    }
    if (metadataEndpoint.hostEnv !== null && !declares(metadataEndpoint.hostEnv)) {
      refusals.push(schemaRefusal("metadata-endpoint-env-undeclared", "/runtime/metadataEndpoint/hostEnv"));
    }
  }
  const { sessions } = manifest.calls.console.execute;
  const honours = manifest.calls.console.execute.honours ?? absentReading("calls.console.execute.honours");
  if (sessions !== undefined && sessions.includes("readOnly") !== honours.includes("readOnly")) {
    refusals.push(schemaRefusal("execute-sessions-honours-mismatch", "/calls/console/execute/sessions"));
  }
  const editOffered = manifest.calls.objects.edit === "offered";
  if (editOffered && manifest.calls.objects.source !== "offered") {
    refusals.push(schemaRefusal("object-edit-without-source", "/calls/objects/edit"));
  }
  refusals.push(...readingCallRefusals(manifest));
  const declared = new Set<string>();
  const covered = new Set(manifest.compatibility.map((entry) => entry.engine));
  manifest.engines.forEach((engine, index) => {
    if (declared.has(engine.id)) refusals.push(schemaRefusal("engine-id-duplicate", `/engines/${index}/id`));
    declared.add(engine.id);
    if (!covered.has(engine.id)) refusals.push(schemaRefusal("compatibility-engine-missing", `/engines/${index}/id`));
    const { tree, source, keyScan } = manifest.calls.objects;
    if (engine.objects === undefined) {
      if (tree === "offered" || source === "offered" || keyScan === "offered") {
        refusals.push(schemaRefusal("object-model-missing", `/engines/${index}`));
      }
      for (const [, pointer] of facetKindReferences(engine, `/engines/${index}`)) {
        refusals.push(schemaRefusal("object-kind-unstated", pointer));
      }
      if ((engine.connection.serverLevel ?? absentReading("engines[].connection.serverLevel")) !== null) {
        refusals.push(schemaRefusal("server-level-model-unstated", `/engines/${index}/connection/serverLevel`));
      }
    } else {
      if (source !== "offered") {
        engine.objects.objectKinds.forEach(({ sourceLanguage }, position) => {
          const pointer = `/engines/${index}/objects/objectKinds/${position}/sourceLanguage`;
          if ((sourceLanguage ?? absentReading("engines[].objects.objectKinds[].sourceLanguage")) !== null) {
            refusals.push(schemaRefusal("object-source-not-offered", pointer));
          }
        });
      }
      if (
        (engine.connection.serverLevel ?? absentReading("engines[].connection.serverLevel")) !== null &&
        tree !== "offered"
      ) {
        refusals.push(schemaRefusal("server-level-model-unstated", `/engines/${index}/connection/serverLevel`));
      }
      const shape = engine.objects.keyScan ?? absentReading("engines[].objects.keyScan");
      if (keyScan === "offered" && shape === null) {
        refusals.push(schemaRefusal("object-key-scan-missing", `/engines/${index}/objects/keyScan`));
      } else if (keyScan !== "offered" && shape !== null) {
        refusals.push(schemaRefusal("object-key-scan-not-offered", `/engines/${index}/objects/keyScan`));
      }
      if (editOffered) {
        const editable = ({ acceptsSourceEdits }: ObjectKind) =>
          acceptsSourceEdits ?? absentReading("engines[].objects.objectKinds[].acceptsSourceEdits");
        if (!engine.objects.objectKinds.some(editable)) {
          refusals.push(schemaRefusal("object-edit-no-kind", `/engines/${index}/objects/objectKinds`));
        } else if (engine.safeguards.writePaths.objectEdit.reach === "absent") {
          refusals.push(schemaRefusal("object-edit-path-absent", `/engines/${index}/safeguards/writePaths/objectEdit`));
        }
      }
    }
    refusals.push(...engineRuleRefusals(engine, `/engines/${index}`, vocabularies));
    for (const { slot, path, value } of migrationDdlSlots(engine)) {
      const shared: readonly string[] = SHARED_MIGRATION_DDL_FUNCTIONS[slot];
      if (typeof value !== "string" || shared.includes(value)) continue;
      const ownAdmitted: readonly string[] = PACKAGE_MIGRATION_DDL_SLOTS;
      if (!ownAdmitted.includes(slot)) {
        refusals.push(schemaRefusal("value-not-allowed", `/engines/${index}/migrationDdl/${path}`));
      } else if (MIGRATION_DDL_VOCABULARY.includes(value)) {
        refusals.push(schemaRefusal("function-name-shared", `/engines/${index}/migrationDdl/${path}`));
      }
    }
    for (const [path, value] of packageSqlWritingNames(engine)) {
      if (SQL_WRITING_VOCABULARY.includes(value)) {
        refusals.push(schemaRefusal("function-name-shared", `/engines/${index}/sqlWriting/${path}`));
      }
    }
    const declaresRowActions = (engine.objects?.rowActions ?? absentReading("engines[].objects.rowActions")).length > 0;
    const namesRowActionFunction = engine.editor.dialect?.requestFunctions?.rowAction !== undefined;
    if (declaresRowActions && !namesRowActionFunction) {
      refusals.push(schemaRefusal("row-actions-unwritten", `/engines/${index}/objects/rowActions`));
    } else if (!declaresRowActions && namesRowActionFunction) {
      refusals.push(
        schemaRefusal("row-action-function-unused", `/engines/${index}/editor/dialect/requestFunctions/rowAction`),
      );
    }
  });
  refusals.push(...fenceAliasRuleRefusals(manifest.engines));
  refusals.push(...discoveryRepeatRefusals(manifest.engines, (index) => `/engines/${index}`));
  refusals.push(...resourceKindRepeatRefusals(manifest.engines, (index) => `/engines/${index}`));
  refusals.push(...urlFormSchemeRuleRefusals(manifest.engines));
  manifest.compatibility.forEach((entry, index) => {
    if (!declared.has(entry.engine)) {
      refusals.push(schemaRefusal("compatibility-engine-undeclared", `/compatibility/${index}/engine`));
    }
    const { versions } = entry;
    if (versions.kind !== "range") return;
    const tested = new Set(entry.tested.map((item) => item.version));
    for (const end of ["from", "to"] as const) {
      if (!tested.has(versions[end])) {
        refusals.push(schemaRefusal("compatibility-endpoint-untested", `/compatibility/${index}/versions/${end}`));
      }
    }
  });
  return refusals;
}

/** The members of the schema document the validator reads, which the digest guarantees are there. */
interface ServedSchema {
  readonly $id: string;
  readonly properties: { readonly contract: { readonly const: string } };
  readonly $defs: {
    readonly fieldName: { readonly enum: readonly string[] };
    readonly connectionRecordMember: { readonly enum: readonly string[] };
    readonly genericFenceTag: { readonly enum: readonly string[] };
    readonly typeFamilies: { readonly properties: Readonly<Record<keyof TypeFamilies, unknown>> };
    readonly tlsMode: { readonly enum: readonly TlsMode[] };
  };
}

/** The errors a failed ajv validation reported; ajv sets them on every failure, so a failure without them is a fault. */
export function errorsOf(validate: ValidateFunction): readonly ErrorObject[] {
  if (!validate.errors) throw new Error("The manifest validator failed a value without reporting why.");
  return validate.errors;
}

/**
 * A validator for the schema in `schemaBytes`, which must be the schema this SDK was built with.
 *
 * @throws {ManifestSchemaDigestError} When the bytes' SHA-256 is not `MANIFEST_SCHEMA_SHA256`, before they are parsed.
 */
export function compileManifestValidator(schemaBytes: Uint8Array): ManifestValidator {
  const actual = createHash("sha256").update(schemaBytes).digest("hex");
  if (actual !== MANIFEST_SCHEMA_SHA256) throw new ManifestSchemaDigestError(MANIFEST_SCHEMA_SHA256, actual);
  const schema = JSON.parse(new TextDecoder().decode(schemaBytes)) as ServedSchema;
  const ajv = new Ajv2020({ strict: true, allErrors: true });
  const validateManifest = ajv.compile(schema);
  const validateEnvelope = ajv.compile({ $ref: `${schema.$id}#/$defs/envelope` });
  const validateDeclaration = ajv.compile({ $ref: `${schema.$id}#/$defs/engineDeclaration` });
  const contract = schema.properties.contract.const;
  const vocabularies: FieldVocabularies = {
    fieldNames: new Set(schema.$defs.fieldName.enum),
    recordMembers: new Set(schema.$defs.connectionRecordMember.enum),
    genericFenceTags: new Set(schema.$defs.genericFenceTag.enum),
    typeFamilyKinds: Object.keys(schema.$defs.typeFamilies.properties) as (keyof TypeFamilies)[],
    tlsModes: schema.$defs.tlsMode.enum,
  };

  return {
    contract,
    validate(value) {
      if (!validateEnvelope(value)) return { admitted: false, refusals: refusalsOf(errorsOf(validateEnvelope)) };
      const declared = (value as { contract: string }).contract;
      if (declared !== contract) {
        return { admitted: false, refusals: [{ code: "PROVIDER_CONTRACT_UNSUPPORTED", contract: declared }] };
      }
      const stated = manifestDefaultStatedRefusals(value);
      if (!validateManifest(value)) {
        return { admitted: false, refusals: withDefaultsStated(refusalsOf(errorsOf(validateManifest)), stated) };
      }
      const manifest = value as ProviderManifest;
      const refusals = ordered([...manifestRuleRefusals(manifest, vocabularies), ...stated]);
      return refusals.length === 0 ? { admitted: true, manifest } : { admitted: false, refusals };
    },
    validateEngine(value) {
      const stated = defaultStatedRefusals(value, "");
      if (!validateDeclaration(value)) {
        return { admitted: false, refusals: withDefaultsStated(refusalsOf(errorsOf(validateDeclaration)), stated) };
      }
      const engine = value as EngineDeclaration;
      const refusals = ordered([...engineRuleRefusals(engine, "", vocabularies), ...stated]);
      return refusals.length === 0 ? { admitted: true, engine } : { admitted: false, refusals };
    },
  };
}

/**
 * A refusal in one sentence for people, naming where it is and, for a key, which, quoted as a JSON string so the
 * sentence stays one line; never a value of the manifest.
 */
export function refusalSentence(refusal: ManifestRefusal): string {
  if (refusal.code === "PROVIDER_CONTRACT_UNSUPPORTED") {
    return `The manifest was built against provider contract ${refusal.contract}, which this SDK does not serve.`;
  }
  const at = refusal.pointer === "" ? "the top level" : refusal.pointer;
  switch (refusal.rule) {
    case "unknown-key":
      return `The manifest has the key ${JSON.stringify(refusal.key)} at ${at}, which the provider contract does not define there.`;
    case "missing-key":
      return `The manifest lacks the key ${JSON.stringify(refusal.key)} at ${at}, which the provider contract requires there.`;
    case "wrong-type":
      return `The value at ${at} is not of the type the provider contract defines there.`;
    case "value-not-allowed":
      return `The value at ${at} is not one the provider contract allows there.`;
    case "pattern-mismatch":
      return `The value at ${at} does not have the form the provider contract defines there.`;
    case "out-of-range":
      return `The value at ${at} is outside the range or length the provider contract allows there.`;
    case "too-few":
      return `The list or record at ${at} has fewer items or members than the provider contract requires there.`;
    case "too-many":
      return `The list at ${at} has more items than the provider contract allows there.`;
    case "duplicate":
      return `The item at ${at} repeats an earlier item of its list.`;
    case "no-variant":
      return `The value at ${at} has none of the shapes the provider contract defines there.`;
    case "default-stated":
      return `The value at ${at} is what leaving the member out already means: remove the member.`;
    case "engine-id-duplicate":
      return `The engine id at ${at} repeats the id of an earlier engine.`;
    case "compatibility-engine-missing":
      return `The engine whose id is at ${at} has no compatibility entry.`;
    case "compatibility-engine-undeclared":
      return `The compatibility entry's engine at ${at} is not an engine the manifest declares.`;
    case "compatibility-endpoint-untested":
      return `The range endpoint at ${at} is not one of the entry's tested versions.`;
    case "refused-field-declared":
      return `The refused field at ${at} is also one of the engine's connection fields.`;
    case "refused-field-duplicate":
      return `The refused field at ${at} is already refused by an earlier entry.`;
    case "refused-field-reserved":
      return `The refused field at ${at} names a member core reads itself: a member or server marker of a stored or listed connection, or a name of Object.prototype.`;
    case "superseding-field-undeclared":
      return `The superseding field at ${at} is neither a field of the contract's closed vocabulary nor a field the engine declares for itself.`;
    case "seed-only-field-undeclared":
      return `The seed-only field at ${at} is neither one of the engine's connection fields nor a field the engine declares with no dialog.`;
    case "host-path-field-undeclared":
      return `The host path field at ${at} is not a field the engine declares with no dialog, which only the operator's seed file sets.`;
    case "host-path-field-secret":
      return `The host path field at ${at} is declared secret, but a host path is stored readable: the file it names holds the secret, never the path.`;
    case "field-undeclared":
      return `The field named at ${at} is not one of the engine's connection fields.`;
    case "field-not-declared":
      return `The connection field at ${at} is not a field of the provider contract and no entry of the engine's declaredFields declares it.`;
    case "declared-field-reserved":
      return `The declared field name at ${at} is a name core reads itself: a connection field, a member or server marker of a stored or listed connection, or a name of Object.prototype.`;
    case "declared-field-duplicate":
      return `The declared field name at ${at} is declared by an earlier entry.`;
    case "declared-field-unlisted":
      return `The declared field at ${at} is not one of the engine's connection fields.`;
    case "declared-field-label-missing":
      return `The declared field at ${at} has no label in the engine's connection dialog, and the dialog has no word of its own for it.`;
    case "operator-only-field-listed":
      return `The declared field at ${at} states no dialog, so only the operator's seed file sets it, and it is also one of the engine's connection fields, which the dialog draws.`;
    case "operator-only-field-not-seed-only":
      return `The declared field at ${at} states no dialog, so only the operator's seed file sets it, and it is not one of the engine's seed-only fields, so nothing could set it.`;
    case "declared-secret-control":
      return `The declared field at ${at} is declared secret and drawn by a control other than a text box, which the dialog cannot mask.`;
    case "declared-secret-cache-key":
      return `The declared field at ${at} is declared secret and states that the provider cache key does not frame it, but Studio frames every field it stores as secret.`;
    case "declared-secret-fingerprint":
      return `The declared field at ${at} is declared secret and states that the server fingerprint frames it, but Studio frames no field it stores as secret in the fingerprint.`;
    case "declared-secret-agent-identity":
      return `The declared field at ${at} is declared secret and states that the agent's connection identity frames it, but Studio frames no field it stores as secret in the agent identity.`;
    case "declared-cosmetic-class":
      return `The declared field at ${at} is cosmetic but not declared public: a field Studio stores as identity or as secret decides which server a connection reaches or as whom.`;
    case "declared-cosmetic-framed":
      return `The declared field at ${at} is cosmetic and states that the server fingerprint or the agent's connection identity frames it, but another value of a framed field reaches another server or another catalog.`;
    case "declared-advanced-control":
      return `The declared field at ${at} is drawn behind Advanced but is not a text box: the Advanced accordion draws only the smaller text box.`;
    case "declared-advanced-icon":
      return `The declared field at ${at} is drawn behind Advanced and names an icon, but the Advanced accordion draws its boxes with no icon.`;
    case "dialog-entry-duplicate":
      return `The field named at ${at} already has an entry earlier in its list.`;
    case "options-missing":
      return `The select field at ${at} has no choices in the engine's connection dialog.`;
    case "options-not-select":
      return `The field named at ${at} is not drawn as a select, so it takes no choices.`;
    case "option-value-duplicate":
      return `The choice value at ${at} repeats the value of an earlier choice of its field.`;
    case "shown-when-chained":
      return `The condition at ${at} reads a field that is itself drawn only under a condition.`;
    case "shown-when-value-not-an-option":
      return `The condition value at ${at} is not one of the choices of the field it reads.`;
    case "absent-value-not-an-option":
      return `The absent value at ${at} is not one of the choices of its field.`;
    case "absent-value-unread":
      return `The field named at ${at} has an absent value, but no condition reads it.`;
    case "absent-value-missing":
      return `The select field named at ${at} is read by a condition but declares no absent value.`;
    case "host-uri-schemes-without-host":
      return `The URI schemes at ${at} are declared for an engine that takes no host field.`;
    case "host-endpoint-without-host":
      return `The host endpoint at ${at} is declared for an engine that takes no host field.`;
    case "host-endpoint-with-port":
      return `The host endpoint at ${at} is declared for an engine that takes a port field, which the URL's port replaces.`;
    case "host-endpoint-with-host-uri-schemes":
      return `The host endpoint at ${at} is declared beside host URI schemes, which split a pasted URL into a bare host and a port.`;
    case "host-endpoint-with-url-form":
      return `The host endpoint at ${at} is declared beside a connection string URL form, which fills a bare host and a port.`;
    case "host-endpoint-scheme-duplicate":
      return `The host endpoint scheme at ${at} is listed twice.`;
    case "host-endpoint-special-scheme":
      return `The host endpoint scheme at ${at} is one whose URL reader rewrites the host and drops the default port.`;
    case "host-reading-without-host":
      return `The host reading at ${at} is declared for an engine that takes no host field.`;
    case "host-reading-with-ssh-tunnel":
      return `The host reading at ${at} is declared for an engine that offers an SSH tunnel, whose far end is a bare host.`;
    case "host-reading-with-host-endpoint":
      return `The host reading at ${at} is declared beside a host endpoint, which reads the host as an endpoint URL.`;
    case "host-reading-with-host-uri-schemes":
      return `The host reading at ${at} is declared beside host URI schemes, which split a pasted URL into a bare host and a port.`;
    case "billed-compute-field-not-taken":
      return `The billed compute field at ${at} is not a field the engine takes that holds text.`;
    case "billed-compute-names-nothing":
      return `The billed compute at ${at} names neither a field nor a host domain, so no connection would ever resume it.`;
    case "credential-warning-field-undeclared":
      return `The credential warning at ${at} reads a field that is not one of the engine's connection fields.`;
    case "no-secret-warning-duplicate":
      return `The credential warning at ${at} is a second no-secret warning of its engine.`;
    case "env-proxy-variable":
      return `The environment variable at ${at} is a proxy setting, which a package never reads.`;
    case "state-directory-environment-undeclared":
      return `The state directory variable at ${at} is not one the manifest declares in runtime.env.`;
    case "metadata-endpoint-env-undeclared":
      return `The metadata endpoint variable at ${at} is not one the manifest declares in runtime.env.`;
    case "field-rule-duplicate":
      return `The field named at ${at} already has a rule earlier in the engine's field rules.`;
    case "field-rule-empty":
      return `The field rule at ${at} states no check: its required, format and character range are all null.`;
    case "pattern-invalid":
      return `The pattern at ${at} does not compile as a regular expression with its flags.`;
    case "pattern-not-portable":
      return `The pattern at ${at} holds an inline modifier group or a named group, which not every runtime that compiles it reads.`;
    case "pattern-end-escaped":
      return `The pattern at ${at} closes with an escaped $, which matches a dollar sign and never a statement's end.`;
    case "read-query-forms-without-paging":
      return `The read query forms at ${at} state no paging words, and the engine states no SQL paging whose clause would give them theirs: state sqlText.paging, or sessionPaging where the engine's session writes its own page.`;
    case "mcp-read-past-not-one":
      return `The MCP texts at ${at} state the way past a cut result as none or more than one of readPast, readPastByCount and readPastByCut: state exactly one.`;
    case "mcp-read-past-fill-missing":
      return `The read-past text at ${at} does not fill shown, the number of rows a cut result returned.`;
    case "mcp-read-past-fill-unknown":
      return `The fill at ${at} names a value Studio does not fill into that read-past text: the text for one row takes none, and the text for more rows takes shown alone.`;
    case "read-query-forms-two-pagings":
      return `The session paging at ${at} is stated beside SQL paging, whose clause already gives the read query forms their paging words: state one of the two.`;
    case "sql-statements-without-sql":
      return `The SQL statement facts at ${at} are stated for an engine whose query language is not SQL, which no reader reads them for.`;
    case "written-in-beside-language-data":
      return `The written-in words at ${at} are stated beside statement language data, whose agent text states them.`;
    case "sql-requests-beside-dialect":
      return `The request functions at ${at} are named beside a dialect row that names request functions, and an object's requests have one writer.`;
    case "function-name-shared":
      return `The function name at ${at} is a shared function of another slot, so Studio could not tell the package's own function from it: name the package's function apart from every shared name.`;
    case "sql-statements-empty":
      return `The SQL statement facts at ${at} state nothing: an engine that states none leaves the member out.`;
    case "writing-forms-empty":
      return `The forms at ${at} offer nothing: an engine that offers no Create Table form, no inline row edit and no test data leaves the member out.`;
    case "select-row-bound-unread":
      return `The row bound at ${at} writes TOP at the head of Generate Query's SELECT, which the engine's update target reader does not step past, so no row of that statement could be edited inline: state top in sqlText.updateTarget.selectListHeads.`;
    case "completion-quoting-unread":
      return `The completion at ${at} reads no quoted qualifier back, though its completions offer quoted names: state the quote it reads.`;
    case "temporal-literal-empty":
      return `The temporal literal at ${at} states no template for either kind: an engine that writes every date and timestamp as quoted text states null.`;
    case "char-range-inverted":
      return `The character range at ${at} has a minimum greater than its maximum.`;
    case "local-file-string-unchecked":
      return `The engine lists connectionString at ${at} and opens a local file, and does not state connection.connectionString.accepted: its provider would be handed a connection string the file admission never read.`;
    case "connection-string-accepted-unread":
      return `The acceptance at ${at} is stated by an engine that opens no local file: it says a connection string names the engine's file, and an engine with no file takes a connection string by listing connectionString among its fields.`;
    case "scheme-without-paste":
      return `The scheme at ${at} is declared for an engine whose connection string reads no paste.`;
    case "paste-reading-not-one":
      return `The paste at ${at} does not state exactly one reading, a named reader or a URL form.`;
    case "paste-claims-missing":
      return `The paste reader at ${at} is named with no claims, the prefixes of the texts it reads.`;
    case "paste-claims-with-url-form":
      return `The paste claims at ${at} are stated beside a URL form, whose schemes are the texts it claims.`;
    case "url-form-formats-differ":
      return `The paste formats at ${at} are not exactly the URL form's schemes, each written as the scheme followed by ://, in the form's order.`;
    case "url-form-scheme-duplicate":
      return `The URL form scheme at ${at} is already listed by an earlier URL form scheme of the manifest.`;
    case "scheme-outside-url-form":
      return `The scheme at ${at} is not one the engine's URL form lists.`;
    case "url-form-field-undeclared":
      return `The URL form at ${at} fills a field that is not one of the engine's connection fields.`;
    case "url-form-tls-mode-unlisted":
      return `The URL form TLS mode at ${at} is not one of the engine's TLS modes.`;
    case "tls-mode-order":
      return `The TLS mode at ${at} is listed after a mode the provider contract orders after it.`;
    case "fence-alias-engine-id":
      return `The fence alias at ${at} is the id of an engine of the manifest, which is already a fence tag naming that engine.`;
    case "fence-alias-duplicate":
      return `The fence alias at ${at} is already declared by an earlier engine of the manifest.`;
    case "fence-alias-generic":
      return `The fence alias at ${at} is a generic fence tag, which names a language several engines speak and no engine.`;
    case "engine-id-generic":
      return `The engine id at ${at} is a generic fence tag, which names a language several engines speak and no engine, while an engine's id is always a fence tag naming it.`;
    case "explain-alternatives-without-format":
      return `The other explain formats at ${at} are stated for an engine that states no explain format, which offers no explain.`;
    case "explain-alternative-declared":
      return `The other explain format at ${at} is the engine's declared explain format, which a session may already state.`;
    case "plan-without-format":
      return `The plan at ${at} is stated for an engine that states no explain format, which offers no explain and asks no plan.`;
    case "wrapper-group-count":
      return `The wrapper pattern at ${at} does not capture exactly one group, the wrapped type.`;
    case "type-name-duplicate":
      return `The type name at ${at} is already named earlier in the same table.`;
    case "statement-read-unexposed":
      return `The statement read claim at ${at} is made for an engine whose MCP claims do not expose it.`;
    case "agent-credential-form-missing":
      return `The agent credential claim at ${at} is made for an engine whose seeds take no agent credential.`;
    case "agent-credential-without-form":
      return `The seed agent credential at ${at} is stated for an engine whose agent credential form request is none, which takes no agent credential.`;
    case "denied-file-access-unread":
      return `The denied file access refusal at ${at} is stated for an engine that reads no file-access posture.`;
    case "masking-exemption-unanchored":
      return `The masking exemption pattern at ${at} does not match whole column names only: it must open with ^, close with an unescaped $ and keep every alternative inside a group.`;
    case "write-reach-summary-differs":
      return `The write reach claim at ${at} is not the summary of the engine's write paths.`;
    case "editor-write-path-unproven":
      return `The editor write path at ${at} is absent but names no proof of what keeps it so.`;
    case "metadata-operation-duplicate":
      return `The metadata operation at ${at} is already named by an earlier operation.`;
    case "metadata-column-duplicate":
      return `The metadata column at ${at} is already named earlier in its operation.`;
    case "maintenance-spec-unlisted":
      return `The maintenance spec's operation at ${at} is not one the engine's maintenance list names.`;
    case "maintenance-spec-duplicate":
      return `The maintenance spec's operation at ${at} already has an earlier spec.`;
    case "maintenance-spec-missing":
      return `The maintenance operation at ${at} has no spec in the engine's maintenance specs.`;
    case "maintenance-spec-unplaced":
      return `The maintenance spec at ${at} places its operation neither on a row nor over the whole database, which only kill's may.`;
    case "maintenance-typed-confirmation-unasked":
      return `The typed confirmation at ${at} is admitted only on a spec placed over the whole database alone, with a title and a description: only that spec's operation is sent by its declared card alone, whose typed dialog asks for the connection's name under the title and the description.`;
    case "maintenance-typed-target-unasked":
      return `The typed target at ${at} is admitted only on a spec placed on a row alone: only that spec's operation is sent from its objects' rows alone, whose dialog asks for the object's own name.`;
    case "maintenance-description-undrawn":
      return `The maintenance description at ${at} is on a spec placed over the whole database alone with no title, so no card, typed dialog or row's dialog draws it: state a title or leave the description out.`;
    case "maintenance-preview-unplaced":
      return `The maintenance preview at ${at} is declared for a spec no per-row control shows it on.`;
    case "agent-reading-panel-not-offered":
      return `The agent reading at ${at} is read through a monitoring panel the engine does not offer.`;
    case "agent-overlay-unspoken":
      return `The agent overlay at ${at} is stated for an engine that speaks no statement language.`;
    case "agent-dialect-missing":
      return `The dialect at ${at} is left out for an engine of the SQL family, whose dialect-bound members the provider contract requires.`;
    case "agent-dialect-unspoken":
      return `The dialect at ${at} is stated for an engine whose family has no member bound to its dialect.`;
    case "agent-dialect-without-sql-writing":
      return `The dialect at ${at} stands beside no SQL writing, whose literal writer each of its composers is handed.`;
    case "statement-language-name-differs":
      return `The statement language data's name at ${at} is not the statement language the engine's agent segment names.`;
    case "statement-language-data-sql":
      return `The statement language data's name at ${at} is the SQL family's, whose engines state no statement language data.`;
    case "confirmation-operations-unread":
      return `The operations at ${at} are listed for a reader kind that names no operation, so no statement could ever run one.`;
    case "confirmation-function-unpaired":
      return `The confirmation member at ${at} is stated without its pair: the package-function reader names its function, and no other reader names one.`;
    case "console-route-without-console":
      return `The console-route reader at ${at} is named for an engine that states no console as data, so it has no route class to read.`;
    case "console-route-operations":
      return `The operations at ${at} list a word that is not a route class other than read, or leave out such a class a route of the console states, so a stated route that is not a read could run unasked.`;
    case "console-route-text-bound":
      return `The text bound at ${at} is not the console dialect's maxTextBytes, which the console-route reader holds as the one bound of a statement.`;
    case "statement-language-agent-unspoken":
      return `The agent part at ${at} is stated for an engine whose agent mode sends no statement.`;
    case "request-key-undeclared":
      return `The request key named at ${at} is not one of the request form's keys.`;
    case "request-key-unruled":
      return `The request form at ${at} leaves a key of the form with no rule, so a value no rule reads would be admitted.`;
    case "request-reader-unpaired":
      return `The request form's member at ${at} is stated without its pair: a form names its reader and the reader's refusals together, or neither.`;
    case "request-reader-refusal-repeated":
      return `The reader refusal's code at ${at} is already the code of an earlier refusal of the reader.`;
    case "request-key-ruled-twice":
      return `The request key named at ${at} is already ruled for the same read by the selector, a common check, a refusal or a check.`;
    case "request-read-duplicate":
      return `The read's value at ${at} is already the value of an earlier read.`;
    case "request-reads-without-selector":
      return `The reads at ${at} are not stated exactly where a selector names them: a form with a selector states its reads, and one without states none.`;
    case "request-integer-range-empty":
      return `The integer rule's minimum at ${at} is above its maximum, so no value is admitted.`;
    case "request-integer-default-outside":
      return `The integer rule's default at ${at} is outside its range.`;
    case "request-name-range-reversed":
      return `The character range at ${at} runs from a code point above the one it runs to.`;
    case "request-name-range-not-one-character":
      return `The character range's end at ${at} is not exactly one well-formed character.`;
    case "request-name-length-empty":
      return `The name rule's minimum length at ${at} is above its maximum length, so no name is admitted.`;
    case "request-name-refused-unreachable":
      return `The refused name, prefix or contained text at ${at} is, opens or is held by no name the rule admits, so it refuses nothing.`;
    case "agent-text-fill-unknown":
      return `The fill at ${at} names a value Studio does not fill into that text.`;
    case "agent-tool-not-offered":
      return `The text at ${at} names a tool of Studio's agent that the workflow it is read in does not offer.`;
    case "agent-reading-id-duplicate":
      return `The curated reading id at ${at} is already the id of an earlier reading of the language.`;
    case "agent-reading-id-reserved":
      return `The curated reading id at ${at} is query, whose operation id is the language's statement read's.`;
    case "agent-reading-tool-duplicate":
      return `The curated reading's tool name at ${at} is already the tool of an earlier reading of the language.`;
    case "agent-reading-tool-studio":
      return `The curated reading's tool name at ${at} is a tool of Studio's own agent.`;
    case "agent-reading-workflow-duplicate":
      return `The curated reading's workflow at ${at} is already the workflow of an earlier reading of the language.`;
    case "agent-reading-field-duplicate":
      return `The input field name at ${at} is already the name of an earlier field of the reading.`;
    case "agent-reading-field-reserved":
      return `The input field name at ${at} is a name a stored event or a reading's text reads itself, or a name of Object.prototype.`;
    case "agent-reading-field-length-unpaired":
      return `The input field at ${at} states a maxLength on a label or request field, or states none on a text field.`;
    case "agent-reading-request-field-without-reader":
      return `The request field at ${at} is stated in a language whose request form names no reader, the package's reader that admits a request field.`;
    case "agent-reading-request-field-repeated":
      return `The request field at ${at} is a second request field of its reading, which states at most one.`;
    case "agent-reading-refusal-duplicate":
      return `The refusal code at ${at} is already the code of an earlier refusal of the language's readings.`;
    case "agent-reading-refusal-studio":
      return `The refusal code at ${at} is a code Studio's own readings are refused with.`;
    case "agent-reading-event-duplicate":
      return `The event kind at ${at} is already the kind of an earlier event of the language's readings.`;
    case "agent-reading-event-studio":
      return `The event kind at ${at} is a kind of Studio's own run ledger.`;
    case "agent-reading-verifier-misnamed":
      return `The verifier at ${at} does not name the reading's workflow and its language as agent-<workflow>-<language>.<version>.`;
    case "agent-reading-shortfall-unpaired":
      return `The shortfalls at ${at} do not state uncited exactly where the bar is cited, or unavailable exactly where a refusal of the reading writes an event.`;
    case "agent-reading-shortfall-duplicate":
      return `The shortfall id at ${at} is already the id of an earlier shortfall of the language's readings.`;
    case "agent-reading-shortfall-studio":
      return `The shortfall id at ${at} is a shortfall of Studio's own goal rules.`;
    case "agent-reading-text-over-bound":
      return `The text at ${at} holds more UTF-16 code units in its string parts than its kind of text may, 256 for a line and 2048 for a paragraph.`;
    case "agent-reading-call-not-offered":
      return `The curated readings at ${at} are stated while the package does not offer calls.agent.reading, which answers them.`;
    case "agent-reading-call-unused":
      return `The package offers calls.agent.reading at ${at} while no engine of it states a curated reading.`;
    case "agent-card-change-studio":
      return `The card's change word at ${at} is a change word of Studio's own recommendation card.`;
    case "agent-card-reading-not-stated":
      return `The card at ${at} names no curated reading of its language.`;
    case "agent-card-reading-not-cited":
      return `The card at ${at} names a curated reading whose bar is held, so no workflow of the language would read the card.`;
    case "agent-card-field-duplicate":
      return `The card's field name at ${at} is already the name of an earlier field of its level.`;
    case "agent-card-field-reserved":
      return `The card's field name at ${at} is a name a stored recommendation holds beside the card's fields, or a name of Object.prototype.`;
    case "agent-card-field-length-unpaired":
      return `The card's field at ${at} states a maxLength on a label field, or states none on a text field.`;
    case "agent-card-leaves-over-bound":
      return `The card's fields at ${at} hold more than 16 leaves in all.`;
    case "agent-card-refusal-repeated":
      return `The refusal code at ${at} is already the code of the card check's generic refusal or of an earlier refusal it answers.`;
    case "agent-card-fill-not-taken":
      return `The fill at ${at} names no path the card's text takes: a required leaf, and in the quoted change a group of leaves.`;
    case "agent-card-text-over-bound":
      return `The text at ${at} holds more UTF-16 code units in its string parts than its kind of text may, 256 for a line and 2048 for a paragraph.`;
    case "agent-analysis-rule-answer-unnamed":
      return `The data analysis tool rule at ${at} does not name present_answer, the tool the workflow's answer is given with, so a run would never be told how to answer.`;
    case "agent-mcp-description-over-bound":
      return `The MCP description at ${at} is longer than the SDK's bound, AGENT_MCP_DESCRIPTION_BOUND, with each fill counted at its longest value.`;
    case "agent-mcp-description-engines-unfilled":
      return `The MCP description at ${at} names no engines part, the served engines' names Studio fills, so a client cannot tell which engines the tool runs on.`;
    case "statistics-without-catalog-read":
      return `The statistics reading at ${at} is stated beside no catalog read, whose statistics kind it reads.`;
    case "catalog-capture-without-catalog-read":
      return `The catalog capture at ${at} is stated beside no catalog read, through which it reads the catalog.`;
    case "capture-kind-word-duplicate":
      return `The kind word at ${at} is already given by an earlier kind word of the capture.`;
    case "plan-estimate-prefix-executes":
      return `The estimating prefix at ${at} holds ANALYZE or ANALYSE, a word that runs the plan rather than estimating it.`;
    case "plan-reading-without-estimate":
      return `The plan reading at ${at} is stated beside no estimating plan, whose rows it reads.`;
    case "object-model-missing":
      return `The engine declaration at ${at} states no object model, which an engine of a package that offers objects.tree, objects.source or objects.keyScan states.`;
    case "object-level-duplicate":
      return `The container level id at ${at} repeats the id of an earlier level of the engine's object model.`;
    case "object-level-order":
      return `The container levels at ${at} are not none, a schema, a catalog, or a catalog then the schema inside it.`;
    case "object-kind-duplicate":
      return `The object kind id at ${at} repeats the id of an earlier kind of the engine's object model.`;
    case "object-kind-unstated":
      return `The object kind at ${at} is not one the engine's object model states, or the engine states no object model.`;
    case "object-kind-open-named":
      return `The object kind at ${at} is served only where a session's open names it (servedWhereOpenNames), and is named where every session reads it, so a session whose open does not name it would read a kind its model does not have.`;
    case "object-row-activation-duplicate":
      return `The row action at ${at} activates a row of a kind an earlier activating row action of the engine's object model already names.`;
    case "object-source-inconsistent":
      return `The object kind member at ${at} accepts source edits for a kind that states no source language: only a kind with source, which states its source language, accepts source edits.`;
    case "object-source-not-offered":
      return `The source language at ${at} gives its object kind a source, which an engine reads only through objects.source, and the package does not offer it.`;
    case "object-key-scan-missing":
      return `The object model at ${at} states no key scan shape, which an engine of a package that offers objects.keyScan states.`;
    case "object-key-scan-not-offered":
      return `The key scan shape at ${at} is stated for an engine whose package does not offer objects.keyScan, through which alone a key scan is read.`;
    case "object-edit-without-source":
      return `The offer at ${at} offers objects.edit without objects.source, whose source document alone carries an object's Edit offer.`;
    case "object-edit-no-kind":
      return `The object kinds at ${at} state no kind that accepts source edits, which an engine of a package that offers objects.edit states.`;
    case "object-edit-path-absent":
      return `The object edit write path at ${at} is absent for an engine whose package offers objects.edit and states a kind that accepts source edits, so the package has code that sends a write on that path.`;
    case "key-scan-count-inverted":
      return `The key scan's default count at ${at} is above its maxCount, so no reader could ask for the default page.`;
    case "key-scan-levels-separator":
      return `The key scan's separator at ${at} is longer than one UTF-16 code unit, and a walk that states levels nests by one, so a pattern cannot end inside it and cut a folder in two.`;
    case "key-scan-levels-spelling":
      return `The key scan's levels at ${at} are stated beside a glob pattern, a total, a numbered database or a count hint, and a walk that answers one level at a time reads a prefix pattern with none of them.`;
    case "key-scan-root-kind-container":
      return `The key scan's root kind at ${at} is stated on an engine whose object model has a container level, and a root kind names the first segment of the one key space an engine without container levels walks.`;
    case "key-scan-root-kind-unlisted":
      return `The key scan's root kind at ${at} names a kind only the key browser enumerates, which draws no row in the object tree to offer Browse Keys on.`;
    case "key-scan-database-level":
      return `The key scan's numbered database at ${at} is stated on an object model that does not state exactly one container level, the level whose containers are the numbered databases.`;
    case "key-scan-database-field":
      return `The key scan's numbered database at ${at} is stated for an engine whose connection takes no database field, the field that names the numbered database a session is in.`;
    case "agent-walk-none-reads-containers":
      return `The agent walk scope member at ${at} names a container to read, and a scope of none reads no container: leave alsoWalk and whenNoDefault out.`;
    case "agent-walk-none-schema-diff":
      return `The schema diff scope at ${at} reads the agent walk, and an agent walk scope of none walks no container: state session-container or null.`;
    case "agent-walk-none-unlisted":
      return `The agent walk scope at ${at} is none, and the object model states no kind the object tree lists, so there is no inventory to withhold: state the scope only on a model with a kind whose enumeratedBy is null.`;
    case "server-level-field-undeclared":
      return `The server level's field at ${at} is not one of the fields the engine's connection takes, and Studio sets that field to each database's name on the database's session.`;
    case "server-level-field-role":
      return `The server level's field at ${at} is not one that names a database on the server: database of the contract's vocabulary, or a field the engine declares as its agent identity and outside its server fingerprint.`;
    case "server-level-model-unstated":
      return `The server level at ${at} is stated for an engine that states no object model, or whose package does not offer objects.tree, the call that lists the server's databases.`;
    case "server-level-catalog-declared":
      return `The container levels at ${at} already state a catalog level, and Studio puts the server's databases above the levels of an engine that reaches the whole server.`;
    case "server-level-key-scan":
      return `The key scan at ${at} is stated for an engine that reaches the whole server, and a key scan is never sent to one database's session.`;
    case "server-level-local-file":
      return `The server level at ${at} is stated for an engine that opens a local file, which has no server to reach.`;
    case "request-member-duplicate":
      return `The member name at ${at} is already the object member or an earlier member of its request template.`;
    case "request-template-unaddressed":
      return `The object member at ${at} is null and its request template states no segments, so the request it writes names no object.`;
    case "dialect-requests-twice":
      return `The request functions at ${at} are named beside request templates, and a dialect's requests have one writer.`;
    case "dialect-request-count":
      return `The request functions at ${at} name a count function where the row does not offer Generate Count Query, or offer it where they name none: a dialect whose package writes its requests offers the count exactly where it names the function that writes it.`;
    case "row-actions-unwritten":
      return `The row actions at ${at} are declared for an engine whose dialect row names no row action function, and a package engine's row action request is written only by that function.`;
    case "row-action-function-unused":
      return `The row action function at ${at} is named for an engine whose object model declares no row action, so Studio would never call it.`;
    case "console-route-method-undeclared":
      return `The console route's method at ${at} is not one of its dialect's methods, so no request line could name the route.`;
    case "console-route-duplicate":
      return `The console route at ${at} repeats the method and template of an earlier route of its table.`;
    case "console-route-params-mismatch":
      return `The console route's params at ${at} are not exactly the names its template writes in braces, each written once.`;
    case "console-key-duplicate":
      return `The console key name at ${at} repeats an earlier name of its list.`;
    case "console-query-words":
      return `The console query key at ${at} states words where its kind takes none, or states none where its kind takes them.`;
    case "tokenizer-with-console":
      return `The tokenizer data at ${at} is stated beside console data, and a console is drawn by the console layer, never by a tokenizer.`;
    case "tokenizer-pattern-outside-subset":
      return `The tokenizer pattern at ${at} uses a construct outside the subset the tokenizer entry runs.`;
    case "tokenizer-pattern-matches-empty":
      return `The tokenizer pattern at ${at} can match the empty string, so the line it is tried on would make no progress.`;
    case "tokenizer-pattern-too-large":
      return `The tokenizer pattern at ${at} compiles to more instructions than the tokenizer entry allows one pattern.`;
    case "tokenizer-state-duplicate":
      return `The tokenizer state name at ${at} repeats the name of an earlier state.`;
    case "tokenizer-state-undeclared":
      return `The tokenizer state at ${at} names no state the tokenizer declares.`;
    case "tokenizer-state-shape":
      return `The tokenizer transition at ${at} leaves the stack of a main state and one nested state: only a main state pushes, switches to a main state or names a line end, only a nested state pops, and a text starts in a main state.`;
    case "tokenizer-transition-twice":
      return `The tokenizer rule at ${at} states more than one of push, pop and switchTo.`;
    case "tokenizer-word-list-duplicate":
      return `The tokenizer word list name at ${at} repeats the name of an earlier list.`;
    case "tokenizer-word-list-undeclared":
      return `The tokenizer word case at ${at} names no word list the tokenizer declares.`;
    case "tokenizer-word-twice":
      return `The tokenizer word at ${at} repeats an earlier word of the tokenizer's lists, compared lower-cased under ignoreCase.`;
    case "completion-without-tokenizer":
      return `The completion data at ${at} is stated for an editor language that states no tokenizer data, through which the completion reads where the cursor stands.`;
    case "completion-kind-undeclared":
      return `The completion name list object kind at ${at} names no object kind the engine's object model declares.`;
    case "completion-reader-count":
      return `The completion data at ${at} states both or neither of positions and commandLine, and a completion reads where the cursor stands in exactly one of the two ways.`;
    case "completion-arguments-reader":
      return `The string arguments at ${at} are stated beside no positions, and a command line's completion reads none.`;
    case "completion-list-duplicate":
      return `The completion list name at ${at} repeats the name of an earlier word list or name list.`;
    case "completion-list-undeclared":
      return `The completion list reference at ${at} names no list of the sort it reads, a word list or a name list.`;
    case "completion-state-undeclared":
      return `The completion position state at ${at} names no state the language's tokenizer declares.`;
    case "completion-state-shape":
      return `The completion position state at ${at} is of the wrong sort: a position's states are main states of the tokenizer and its open states are nested ones.`;
    case "completion-join-shape":
      return `The completion name list at ${at} states a join where it writes one segment, or none where it writes all of them.`;
    case "completion-escape-twice":
      return `The completion quote escape at ${at} escapes a character an earlier escape escapes, or one that is neither the close character, a character another escape writes with, nor a line feed.`;
    case "completion-command-duplicate":
      return `The completion command or flag at ${at} repeats an earlier command's path or begins or extends it, or repeats an earlier flag's name.`;
    case "completion-flag-value-shape":
      return `The completion flag at ${at} states closed values or names where it takes no value, or both closed values and names.`;
    case "completion-too-large":
      return `The completion data at ${at} is longer than the 32,768 UTF-8 bytes of canonical JSON text a completion table may hold.`;
    case "address-list-undeclared":
      return `The object model address name list at ${at} names no name list of the completion table the engine's editor language states.`;
    case "address-list-segments":
      return `The object model address name list at ${at} names a name list that writes one segment of a path or the object's name, so two objects of one kind in two containers would share one address.`;
    case "execute-sessions-honours-mismatch":
      return `The statement sessions at ${at} disagree with execute's honours: execute serves the read-only statement session exactly where it honours readOnly.`;
    case "caution-id-duplicate":
      return `The caution id at ${at} repeats the id of an earlier caution of the engine.`;
    case "caution-value-duplicate":
      return `The caution value name at ${at} repeats the name of an earlier value of its caution.`;
    case "caution-slot-undeclared":
      return `The caution sentence at ${at} holds a slot that names no value its caution declares.`;
    case "caution-value-unslotted":
      return `The caution value at ${at} has no slot in its caution's sentence, so Studio would never show it.`;
    case "caution-sentence-one-unread":
      return `The one-count sentence at ${at} is stated for a caution whose values are not exactly one count, so Studio never shows it.`;
    case "caution-sentence-one-unslotted":
      return `The one-count sentence at ${at} has no slot for its caution's one value.`;
    case "migration-decline-fill-unknown":
      return `The declined change at ${at} names a fill Studio does not fill into a line at that slot.`;
    case "composite-literals-empty":
      return `The composite literal forms at ${at} state no container: leave the member out where the engine has none.`;
    case "composite-name-duplicate":
      return `The container name at ${at} repeats an earlier container's name without regard to case, so a declared type would name both.`;
    case "composite-map-arrays-without-array":
      return `The map at ${at} is spelled as two arrays, and the composite literal forms state no array container to write them.`;
    case "column-removal-kind-undeclared":
      return `The removed default kind at ${at} is neither DEFAULT nor one of the columnDef slot's own-clause default kinds, so no dropped default is ever of that kind.`;
    case "migration-ddl-without-sql-writing":
      return `The written migration DDL at ${at} stands beside no SQL writing, whose identifier quoting quotes every name the migration writes.`;
    case "create-table-key-type-unlisted":
      return `The Create Table form's key type at ${at} is not one of the types the form lists.`;
    case "icon-stroke-unfilled":
      return `The icon shape at ${at} states that it is not stroked but is not filled, with the mark's colour or a fixed colour, so it would draw nothing.`;
    case "sample-without-local-file":
      return `The sample at ${at} is stated for an engine that does not open a local file by its database field, which is where Studio lists the sample's copy.`;
    case "discovery-without-default-port":
      return `The container discovery at ${at} is stated for an engine whose connection states no default port, which is the port Studio connects a discovered container on.`;
    case "discovery-image-duplicate":
      return `The image at ${at} repeats an image an earlier variant of the manifest lists, so one container would be recognised twice.`;
    case "discovery-env-match-undeclared":
      return `The env match at ${at} names no key of its discovery's envKeys, so its function would never be handed the key that recognised the container.`;
    case "discovery-env-match-duplicate":
      return `The env match at ${at} repeats a key an earlier variant of the manifest matches on, so one container would be recognised twice.`;
    case "discovery-label-duplicate":
      return `The variant label at ${at} repeats the label of an earlier variant of the engine.`;
    case "discovery-variant-unmatched":
      return `The variant at ${at} lists no image and states no env match, so no container is ever recognised as it.`;
    case "resource-discovery-without-default-port":
      return `The resource discovery at ${at} is stated for an engine whose connection states no default port, which is the port Studio connects a discovered resource on where its function answers none.`;
    case "resource-kind-slug-duplicate":
      return `The resource kind slug at ${at} repeats the slug of an earlier kind of the manifest, so the deployment's kind list would name two kinds by it.`;
    case "resource-kind-resource-duplicate":
      return `The resource kind at ${at} states the API group and plural of an earlier kind of the manifest, so one resource would be listed as two kinds.`;
    case "resource-kind-label-duplicate":
      return `The resource kind label at ${at} repeats the label of an earlier kind of the engine.`;
    case "resource-field-id-duplicate":
      return `The field id at ${at} repeats the id of an earlier field of its kind or of its kind's users.`;
    case "resource-field-id-slot":
      return `The user field id at ${at} is name or user, the slots a Secret name template fills from the resource's and the user's names, so a template could not tell the field from the name.`;
    case "resource-field-reference-unknown":
      return `The field reference at ${at} names no field of the level and class its member reads, or names a list field.`;
    case "resource-field-absent-misplaced":
      return `The absent text at ${at} is stated on a list field, a boolean field or a field of the resource, and only a user field of one text value is read in its place.`;
    case "resource-template-slot-unknown":
      return `The name template at ${at} holds a slot outside its set: {name} in a Service name, and in a Secret name also {user} where the kind has users and the id of a user field that states an absent text.`;
    case "resource-secret-key-repeated":
      return `The Secret key at ${at} among the others is also kept, so a key would be both exported and never kept.`;
    case "resource-supplied-key-unkept":
      return `The required key at ${at} of a supplied Secret is not kept, and only kept keys are exported.`;
    case "resource-supplied-secret-untyped":
      return `The supplied Secret at ${at} is stated for a kind whose Secret type is Opaque, so a generic Secret tied to nothing would be kept.`;
    case "resource-default-user-beside-fields":
      return `The default user at ${at} is stated for a kind that reads a field of the resource, so the row named after a resource without users would keep a spec with no user list, which Studio's export reader refuses.`;
    case "resource-refusal-id-duplicate":
      return `The refusal id at ${at} repeats the id of an earlier refusal of the engine.`;
    case "resource-refusal-slot-unknown":
      return `The refusal sentence at ${at} holds a slot other than {secret}, {user}, {service}, {name} and {namespace}.`;
    case "resource-pointer-outside-spec":
      return `The path at ${at} does not lead into the resource's spec, or leads into its user list from a field of the resource itself.`;
  }
}
