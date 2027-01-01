/**
 * Admitted provider packages for the tests of the server's engine catalog (src/lib/db/server-catalog.ts and
 * src/lib/db/server-catalog-compose.ts), built in memory: a manifest is the SDK's minimal valid manifest, read by path
 * and never copied, with its engine id replaced and any member a case changes, admitted by the SDK's validator and
 * deep-frozen as admission freezes it. No file is written and no package is imported.
 *
 * Engine ids here are fixture ids of the form `acme<case>`, never one the bundled catalog serves. A package's digest is
 * generated at run time unless a case names one, and a register row a case grants it is built by `packageRow`, every
 * member it does not name at its claim's restrictive value.
 */
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { RegisterGrants, RegisterPackageRow } from "@/lib/grant-register";
import { ABSENT_READINGS, type AbsentReadingMember } from "@libredb/provider-sdk/absent-readings";
import type {
  PlanRenderFunction,
  PlanStatementFunction,
  ProviderFunctions,
  ProviderImpl,
} from "@libredb/provider-sdk/calls";
import type {
  DeclaredFieldDialog,
  Presentation,
  ProviderManifest,
  SqlStatements,
  SqlWritingFacts,
  StatementLanguageData,
} from "@libredb/provider-sdk/manifest";
import {
  STUDIO_GRANT_REGISTER,
  UNGRANTED_DENIED_FILE_ACCESS_SENTENCE,
  UNGRANTED_SSH_TUNNEL_SENTENCE,
} from "@/lib/db/claim-grants";
import { engineLanguageSha256 } from "@/lib/db/language-digest";
import { hostManifestValidator } from "@/lib/provider-host/admission";
import {
  type EngineRecord,
  forgetServerCatalog,
  installServerCatalog,
  type ServerCatalog,
} from "@/lib/db/server-catalog";
import { type AdmittedForCatalog, composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { publishedServerCatalog } from "./planted-client-catalog";
import type { GrantChange } from "./grant-change";
import { bundledPackage } from "../../scripts/bundled-set.mjs";
import { sdkFixtureFile, sdkSchemaFile } from "./sdk-files";

const REPOSITORY_ROOT = path.resolve(import.meta.dir, "..", "..");
const SCHEMA_FILE = sdkSchemaFile();
const MINIMAL_MANIFEST_FILE = sdkFixtureFile("minimal-manifest.json");
const SQL_WRITING_FACTS_FILE = sdkFixtureFile("sql-writing-facts.json");

/** The host's validator, compiled once for the file. */
export const VALIDATOR = hostManifestValidator(readFileSync(SCHEMA_FILE));

/** A manifest's engine declaration as a case edits it, every member loosely typed. */
export type EditableEngine = Record<string, Record<string, unknown>> & { id: string };

/** The SDK's minimal manifest as JSON, with one engine of id `id`, before validation. */
export function rawManifest(id: string): { engines: EditableEngine[] } & Record<string, unknown> {
  const manifest = JSON.parse(readFileSync(MINIMAL_MANIFEST_FILE, "utf8")) as {
    engines: EditableEngine[];
    compatibility: Record<string, unknown>[];
  } & Record<string, unknown>;
  (manifest.engines[0] as EditableEngine).id = id;
  (manifest.compatibility[0] as Record<string, unknown>).engine = id;
  return manifest;
}

/**
 * A fresh copy of the SDK's SQL writing facts fixture: Studio's standard SQL writing stated whole as an engine's own
 * record, which the minimal manifest takes by name (`"sqlWriting": "standard"`).
 */
export function sqlWritingFacts(): SqlWritingFacts {
  return JSON.parse(readFileSync(SQL_WRITING_FACTS_FILE, "utf8")) as SqlWritingFacts;
}

/** An engine's SQL writing facts as a case edits them, every member loosely typed. */
export type EditableSqlWriting = Record<string, unknown> & {
  inlineEdit: Record<string, unknown>;
  export: Record<string, unknown> & { typeVocabulary: Record<string, unknown> };
};

/**
 * The SQL writing facts `engine` states, for a case to edit a member of its record: where it takes the standard word,
 * as the minimal manifest does, a fresh copy of the SQL writing facts fixture is stated in its place first, so the
 * edits of two helpers land on one record.
 *
 * @throws {Error} Where `engine` states neither the standard word nor a record of its own.
 */
export function withSqlWritingFacts(engine: object): EditableSqlWriting {
  const members = engine as Record<string, unknown>;
  if (members.sqlWriting === "standard") members.sqlWriting = sqlWritingFacts();
  const facts = members.sqlWriting;
  if (typeof facts !== "object" || facts === null) {
    throw new Error("the engine states no SQL writing facts to edit: neither the standard word nor a record");
  }
  return facts as EditableSqlWriting;
}

/** `value` frozen with every object and array it holds. */
function deepFrozen<T>(value: T): T {
  const pending: unknown[] = [value];
  while (pending.length > 0) {
    const next = pending.pop();
    if (typeof next !== "object" || next === null || Object.isFrozen(next)) continue;
    Object.freeze(next);
    pending.push(...Object.values(next));
  }
  return value;
}

/** A manifest as a case edits it before validation, as `rawManifest` answers it. */
export type EditableManifest = ReturnType<typeof rawManifest>;

/** A compatible product a case declares as a relative of an engine: its name, tested versions and notes. */
export interface PlantedRelative {
  readonly product: string;
  readonly tested: readonly string[];
  readonly notes?: readonly string[];
}

/**
 * A presentation a case declares on a planted engine: every required label, each marked at run time so a case can tell
 * it from Studio's defaults, a mark of a circle and a path, and `color`.
 */
export function plantedPresentation(color: Presentation["color"] = "hue-green"): Presentation {
  const marker = randomUUID().slice(0, 8);
  return {
    labels: {
      entityName: `Thing ${marker}`,
      entityNamePlural: `Things ${marker}`,
      rowName: `Entry ${marker}`,
      rowNamePlural: `Entries ${marker}`,
      selectAction: `Read ${marker}`,
      generateAction: `Generate ${marker}`,
      analyzeAction: `Analyze ${marker}`,
      vacuumAction: `Compact ${marker}`,
      searchPlaceholder: `Search ${marker}`,
      analyzeGlobalLabel: `Analyze ${marker}`,
      analyzeGlobalTitle: `Not available ${marker}`,
      analyzeGlobalDesc: `Nothing to analyze ${marker}.`,
      vacuumGlobalLabel: `Compact ${marker}`,
      vacuumGlobalTitle: `Not available ${marker}`,
      vacuumGlobalDesc: `Nothing to compact ${marker}.`,
    },
    icon: { shapes: [{ circle: { cx: 6, cy: 18, r: 1.5 } }, { path: { d: "M6 9a9 9 0 0 1 9 9" } }] },
    color,
  };
}

/** The edit stating a copy of `presentation` as an engine's presentation, for `admittedManifest`. */
export function presenting(presentation: Presentation): (engine: EditableEngine) => void {
  return (engine) => {
    engine.presentation = structuredClone(presentation) as Record<string, unknown>;
  };
}

/**
 * Appends to `manifest`'s compatibility an entry for engine `engine` naming `relative.product`, which must not be the
 * engine's display name, claiming and testing exactly `relative.tested`, with `relative.notes` where it names any.
 */
export function withDeclaredRelative(manifest: EditableManifest, engine: string, relative: PlantedRelative): void {
  (manifest.compatibility as Record<string, unknown>[]).push({
    engine,
    product: relative.product,
    versions: { kind: "list", list: [...relative.tested] },
    tested: relative.tested.map((version) => ({ version })),
    ...(relative.notes === undefined ? {} : { notes: [...relative.notes] }),
  });
}

/**
 * The minimal manifest for engine `id`, its engine changed by `edit` and the whole manifest by `editManifest`, its
 * console execute honouring the request fields `honours` (none by default, as the minimal manifest declares by leaving
 * them out), admitted
 * by the SDK's validator and deep-frozen.
 *
 * @throws {Error} Naming the first refusal, for a manifest the validator refuses.
 */
export function admittedManifest(
  id: string,
  edit: (engine: EditableEngine) => void = () => undefined,
  honours: readonly string[] = [],
  editManifest: (manifest: EditableManifest) => void = () => undefined,
): ProviderManifest {
  const raw = rawManifest(id);
  edit(raw.engines[0] as EditableEngine);
  editManifest(raw);
  // An execute that honours no request field leaves its honours out.
  ((raw.calls as Record<string, Record<string, unknown>>).console as Record<string, unknown>).execute =
    honours.length === 0 ? {} : { honours: [...honours] };
  const verdict = VALIDATOR.validate(raw);
  if (!verdict.admitted) {
    throw new Error(`the fixture manifest of ${id} is refused: ${JSON.stringify(verdict.refusals.slice(0, 3))}`);
  }
  return deepFrozen(verdict.manifest);
}

/** An unpaged ending as a case declares it: a pattern's source and flags. */
export interface PlantedEnding {
  readonly source: string;
  readonly flags: "i" | "iu";
}

/**
 * An engine edit that states `sqlText.paging`: Studio writes the engine's pages
 * with its one clause, and leaves unpaged a statement whose end matches one of `endings`; an engine with none leaves
 * its unpaged endings out.
 */
export function withHostPaging(endings: readonly PlantedEnding[] = []): (engine: EditableEngine) => void {
  return (engine) => {
    engine.sqlText.paging = {
      clause: "limit-offset",
      ...(endings.length === 0 ? {} : { unpagedEndings: endings.map((ending) => ({ ...ending })) }),
    };
  };
}

/**
 * An engine edit that states `sqlText.readQueryForms`: the statements `run_read_query` runs on the engine,
 * `statements`. The validator admits it only beside `sqlText.paging` (`withHostPaging`).
 */
export function withReadQueryForms(statements: string): (engine: EditableEngine) => void {
  return (engine) => {
    engine.sqlText.readQueryForms = { statements };
  };
}

/**
 * An engine edit that states `sqlStatements`, the SQL statement facts `facts` (a copy), so the engine writes Studio's
 * shared forms under the facts it states. A row bound of `top` is stated beside the TOP clause the engine's update target reader steps past, as the SDK's validator
 * requires.
 */
export function withSqlStatements(facts: SqlStatements): (engine: EditableEngine) => void {
  return (engine) => {
    (engine as Record<string, unknown>).sqlStatements = structuredClone(facts);
    const sqlText = (engine as { sqlText?: { updateTarget: { selectListHeads: string[] } } | null }).sqlText;
    if (facts.selectRowBound === "top" && sqlText) sqlText.updateTarget.selectListHeads = ["top"];
  };
}

/**
 * A Create Table form as a case declares it, in the manifest's form: its auto-increment key and column constraints left
 * out where the engine has neither.
 */
export interface PlantedCreateTableForm {
  readonly autoIncrement?: { readonly clause: string; readonly sequence: boolean };
  readonly columnConstraints?: true;
  readonly keyType: string;
  readonly types: readonly string[];
  readonly maxIdentifierBytes?: number;
}

/**
 * A Create Table form a case declares: types, a key type and an auto-increment clause of neutral words no engine of
 * Studio's writes, so a test can tell the declared grammar from any other.
 */
export const PLANTED_CREATE_TABLE_FORM: PlantedCreateTableForm = Object.freeze({
  autoIncrement: Object.freeze({ clause: "ACME_SERIAL PRIMARY KEY", sequence: false }),
  columnConstraints: true,
  keyType: "ACME_INT",
  types: Object.freeze(["ACME_INT", "ACME_TEXT", "ACME_DECIMAL(12, 2)"]),
});

/**
 * The forms a case declares under an engine's SQL writing: a Create Table form, left out where it offers none, and the
 * two offers.
 */
export interface PlantedWritingForms {
  readonly createTable?: PlantedCreateTableForm;
  readonly inlineRowEdit: "offered" | "not-offered";
  readonly testData: "offered" | "not-offered";
}

/**
 * An engine edit that states `sqlWriting.forms`: `forms`, by default `PLANTED_CREATE_TABLE_FORM` with the
 * inline row edit and the test data generator both offered.
 */
export function withWritingForms(
  forms: PlantedWritingForms = {
    createTable: PLANTED_CREATE_TABLE_FORM,
    inlineRowEdit: "offered",
    testData: "offered",
  },
): (engine: EditableEngine) => void {
  return (engine) => {
    withSqlWritingFacts(engine).forms = structuredClone(forms);
  };
}

/** An engine edit that states `editor.schemaRefresh`: `source`, matched in any case. */
export function withSchemaRefresh(source: string): (engine: EditableEngine) => void {
  return (engine) => {
    engine.editor.schemaRefresh = { source, flags: "i" };
  };
}

/** An explain format of a planted engine's own, generated at run time, so no case names a format a shipped engine declares. */
export function plantedPlanFormat(): string {
  return `acme-plan-${randomUUID().slice(0, 8)}`;
}

/** The name a planted engine's manifest states its plan statement function under (`withPlan`). */
const PLANTED_PLAN_STATEMENT = "plantedPlanStatement";
/** The name a planted engine's manifest states its plan renderer under (`withPlan`). */
const PLANTED_PLAN_RENDER = "plantedPlanRender";

/**
 * The plan functions a planted engine of `withPlan` exports, by the names its manifest states: a statement that is the
 * planned statement prefixed with `EXPLAIN `, in every format and mode, and a plan of one root step whose `raw` is the
 * rows its request answered. A case admits its planted engine with them, as a package's function table carries them.
 */
export const PLANTED_PLAN_FUNCTIONS: Readonly<{
  plantedPlanStatement: PlanStatementFunction;
  plantedPlanRender: PlanRenderFunction;
}> = Object.freeze({
  plantedPlanStatement: (_format: string, statement: string) => ({ statement: `EXPLAIN ${statement}` }),
  plantedPlanRender: (_format: string, rows: readonly Readonly<Record<string, unknown>>[]) => ({
    root: { label: "Planted plan", children: [] },
    raw: rows,
  }),
});

/** An engine edit that states `format` as its explain format and nothing of its plan. */
export function withExplainFormat(format: string): (engine: EditableEngine) => void {
  return (engine) => {
    engine.editor.explainFormat = format;
  };
}

/**
 * An engine edit that states an explain format of its own, `format` (by default generated, `plantedPlanFormat`), and
 * its plan (`editor.plan`): a statement function and a renderer named as `PLANTED_PLAN_FUNCTIONS` names them, and a
 * plan asked beside every run.
 */
export function withPlan(format: string = plantedPlanFormat()): (engine: EditableEngine) => void {
  return (engine) => {
    engine.editor.explainFormat = format;
    engine.editor.plan = { statement: PLANTED_PLAN_STATEMENT, render: PLANTED_PLAN_RENDER, background: true };
  };
}

/**
 * An engine edit that states an explain format of its own, `format` (by default generated), and nothing of its plan:
 * the plan is asked by request and drawn as rows, for an engine whose execute honours `plan`.
 */
export function withPlanByRequest(format: string = plantedPlanFormat()): (engine: EditableEngine) => void {
  return withExplainFormat(format);
}

/** An engine edit of the declared grammar's `blockComment` fact: block comments read by `rule`. */
export function withBlockComments(rule: "flat" | "nesting"): (engine: EditableEngine) => void {
  return (engine) => {
    (engine.sqlText.grammar as Record<string, unknown>).blockComment = rule;
  };
}

/** A digest of a package's files in the lock's form, `sha256:` and 64 hex characters, generated at run time. */
export function generatedDigest(): string {
  return `sha256:${createHash("sha256").update(randomUUID()).digest("hex")}`;
}

/**
 * Studio's copy of a function table as admission builds it: for each engine of `manifest`, a frozen null-prototype
 * record of the functions `functions` holds for it, and an empty one where it holds none.
 */
function admittedFunctions(manifest: ProviderManifest, functions: ProviderFunctions): ProviderFunctions {
  const copy: Record<string, ProviderFunctions[string]> = Object.create(null);
  for (const engine of manifest.engines) {
    copy[engine.id] = Object.freeze(Object.assign(Object.create(null), functions[engine.id] ?? {}));
  }
  return Object.freeze(copy);
}

/**
 * An admitted package named `name` serving `manifest`'s engines, as boot hands it to the composer: version 1.0.0, a
 * digest generated at run time and no exported function unless `options` names them, its function table copied as
 * admission copies one. It is an operator's package, `bundled` false, with a directory under `never-read/` that no
 * case reads, unless `options` states `bundled` or `directory` (null for a package the library's build composed). Its
 * implementation is empty, so a session open fails, unless `options` hands the package's own (`impl`).
 */
export function admittedFor(
  name: string,
  manifest: ProviderManifest,
  options: {
    readonly version?: string;
    readonly digest?: string;
    readonly functions?: ProviderFunctions;
    readonly impl?: ProviderImpl<unknown>;
    readonly bundled?: boolean;
    readonly directory?: string | null;
  } = {},
): AdmittedForCatalog {
  return Object.freeze({
    name,
    version: options.version ?? "1.0.0",
    digest: options.digest ?? generatedDigest(),
    directory: options.directory === undefined ? path.join(REPOSITORY_ROOT, "never-read", name) : options.directory,
    bundled: options.bundled ?? false,
    manifest,
    record: Object.freeze({
      contract: "0.1",
      manifest,
      impl: options.impl ?? (Object.freeze({}) as ProviderImpl<unknown>),
      functions: admittedFunctions(manifest, options.functions ?? {}),
    }),
  });
}

/**
 * Every member of a register row's grants at its claim's restrictive value, the three host members at the value an
 * engine with no row reads, no reviewed grammar, `grammarSha256` null, no reviewed statement language data,
 * `languageSha256` null, and no declared connection field granted a class looser than secret:
 * `serverLevelWithoutDatabase` false, the restrictive value at the choice of database, since its two gates read it at
 * opposite values.
 */
const RESTRICTIVE_ROW: RegisterGrants = Object.freeze({
  writeReach: "open",
  readsFileAccessPosture: true,
  deniedFileAccessRefusal: UNGRANTED_DENIED_FILE_ACCESS_SENTENCE,
  singleWriterFile: false,
  readRootsRequired: true,
  agentCredentialForm: "none",
  maskingExemptColumns: null,
  exposable: false,
  statementRead: false,
  metadataReadChangesState: true,
  agentCredentialRequired: true,
  opensLocalFile: true,
  hostPathFields: Object.freeze([]),
  serverLevelWithoutDatabase: false,
  sshTunnel: UNGRANTED_SSH_TUNNEL_SENTENCE,
  agentCredential: null,
  statementLanguage: null,
  agentReadings: Object.freeze([]),
  catalogReadCommandShaped: false,
  servesOneSession: null,
  agentExecution: false,
  ownWords: "code-only",
  redaction: Object.freeze({ kind: "none" }),
  readsSqlText: true,
  confirmExemptForms: Object.freeze([]),
  decidesAlone: false,
  grammarSha256: null,
  languageSha256: null,
  connectionFieldClasses: Object.freeze([]),
  metadataEndpoint: false,
});

/**
 * A register row for engine `engine` of package `pkg`, keyed by its name, version and digest, granting `grants` and
 * every other member at `RESTRICTIVE_ROW`'s value.
 */
export function packageRow(
  pkg: Pick<AdmittedForCatalog, "name" | "version" | "digest">,
  engine: string,
  grants: Partial<RegisterGrants> = {},
): RegisterPackageRow {
  return {
    package: { name: pkg.name, version: pkg.version, digest: pkg.digest },
    engine,
    grants: { ...RESTRICTIVE_ROW, ...grants },
  };
}

/**
 * `grants`, a register row's grants, as a first-party manifest states them: each member a grant may leave out is left
 * out where it holds its absent reading, its one spelling there, since a manifest stating that reading is refused as
 * default-stated, and every other member as the row states it (#3253).
 */
export function manifestGrants(grants: RegisterGrants): Record<string, unknown> {
  const table: Readonly<Record<string, unknown>> = ABSENT_READINGS;
  return Object.fromEntries(
    Object.entries(grants).filter(([member, value]) => {
      const reading = `engines[].grants.grants.${member}` as AbsentReadingMember;
      return !Object.hasOwn(table, reading) || JSON.stringify(table[reading]) !== JSON.stringify(value);
    }),
  );
}

/**
 * An object model stating each kind `kindWords` names and nothing else: no container level, no row action, every kind
 * a relation with columns. A kind a catalog capture's kind word names is one the engine's model states.
 */
export function kindWordsModel(kindWords: readonly { readonly kind: string }[]): Record<string, unknown> {
  const kinds = [...new Set(kindWords.map(({ kind }) => kind))];
  return {
    containerLevels: [],
    containerPathShapes: "exact",
    containerNameSpelling: null,
    objectKinds: kinds.map((id) => ({
      id,
      role: "relation",
      label: id,
      labelPlural: id,
      hasColumns: true,
      enumeratedBy: null,
      machineNames: null,
    })),
    containersNameKinds: false,
    tablesAreDerivedGroupings: false,
    agentWalkScope: null,
    schemaDiffScope: null,
  };
}

/**
 * The loosest request of every claim the SDK's validator admits for an engine, each opposite its restrictive value,
 * the denied file access refusal left out, which requests none (its absent reading, null):
 * PostgreSQL's agent segment and monitoring panels, read from its bundled provider package's manifest
 * (`bundledPackage`, scripts/bundled-set.mjs), so its statement language is `sql`, with
 * its catalog read requested as a command, and an object model stating the kinds its catalog capture's kind words name
 * (`kindWordsModel`). The agent segment leaves its retry out and states its capture as null: an engine planted with
 * these claims exports no function table, so a retry or a capture builder it named would be refused as missing. The server level, whose
 * two gates read it at opposite values, is requested false, the loosest at governance admission: the SDK admits it true
 * only for an engine whose package offers objects.tree (`server-level-model-unstated`), which a manifest this edit is
 * applied to does not.
 */
export function withLoosestClaims(engine: EditableEngine): void {
  const postgres = (
    JSON.parse(readFileSync(bundledPackage(REPOSITORY_ROOT, "provider-postgres").manifestFile, "utf8")) as {
      engines: unknown[];
    }
  ).engines[0] as {
    agent: {
      overlay: {
        dialect: {
          catalogCapture: { kindWords: { kind: string }[] } | null;
          catalogRead: { commandShaped: boolean; retry?: unknown };
          columnValues?: unknown;
        };
      };
    };
    facets: Record<string, unknown>;
  };
  engine.policy = {
    writeReach: "none",
    readsFileAccessPosture: false,
    singleWriterFile: true,
    readRootsRequired: false,
    agentCredentialForm: "pair",
    maskingExemptColumns: { column: "^acme_id$", reason: "An opaque id no rule needs to mask." },
  };
  // Write reach is the summary of the write paths, so a request of none states every path absent.
  const absent = { reach: "absent", proof: { module: "src/read-only.ts", symbol: "readOnly" } };
  engine.safeguards = {
    ...engine.safeguards,
    writePaths: { editor: absent, objectEdit: absent, maintenance: absent, transaction: absent },
  };
  engine.mcp = {
    exposable: true,
    statementRead: true,
    metadataReadChangesState: false,
    agentCredentialRequired: false,
  };
  engine.connection.sshTunnel = { offered: true };
  engine.connection.opensLocalFile = false;
  delete engine.connection.serverLevel;
  engine.connection.agentCredential = { supersededBy: [] };
  engine.facets = {
    ...engine.facets,
    monitoring: postgres.facets.monitoring,
    agentReadings: ["sessions", "health"],
  };
  const { dialect } = postgres.agent.overlay;
  const kindWords = dialect.catalogCapture?.kindWords ?? [];
  dialect.catalogRead.commandShaped = true;
  delete dialect.catalogRead.retry;
  dialect.catalogCapture = null;
  delete dialect.columnValues;
  (engine as Record<string, unknown>).agent = postgres.agent;
  (engine as Record<string, unknown>).objects = kindWordsModel(kindWords);
}

/**
 * `withLoosestClaims` with the server level requested, its databases selected by the field `database`, the loosest at
 * the choice of database, as the two edits of `admittedManifest`: the engine's, and the manifest's offer of
 * objects.tree, which the SDK requires beside it.
 */
export const LOOSEST_SERVER_LEVEL = Object.freeze({
  engine(engine: EditableEngine): void {
    withLoosestClaims(engine);
    engine.connection.serverLevel = { field: "database", label: "Database", labelPlural: "Databases" };
  },
  manifest(manifest: EditableManifest): void {
    (manifest.calls as Record<string, Record<string, unknown>>).objects.tree = "offered";
  },
});

/**
 * Statement language data a fixture package declares: `acmeql`, a request language whose statements name no operation,
 * whose reader's answer is the confirmation gate's whole answer, and with no agent part.
 */
export const ACME_LANGUAGE_DATA: NonNullable<StatementLanguageData> = Object.freeze({
  name: "acmeql",
  confirmation: Object.freeze({
    operations: Object.freeze([]),
    reader: "names-no-operation",
    decidesAlone: true,
    maxTextBytes: 4096,
  }),
  agent: null,
});

/** `engine` declaring the statement language data `data`, a copy of it, and nothing else changed. */
export function withStatementLanguageData(
  engine: EditableEngine,
  data: NonNullable<StatementLanguageData> = ACME_LANGUAGE_DATA,
): void {
  (engine as Record<string, unknown>).statementLanguageData = structuredClone(data);
}

/**
 * The language digest of `manifest`'s first engine, its statement language data and any console it states as data, as
 * the server catalog's composer computes it.
 *
 * @throws {Error} For a manifest whose first engine declares none.
 */
export function declaredLanguageSha256(manifest: ProviderManifest): string {
  const engine = manifest.engines[0];
  const digest = engine === undefined ? null : engineLanguageSha256(engine);
  if (digest === null) throw new Error("the fixture manifest's first engine declares no statement language data");
  return digest;
}

/** Three SASL mechanisms a planted engine declares as the choices of its own `saslMechanism` field. */
export const SASL_MECHANISMS = Object.freeze(["PLAIN", "SCRAM-SHA-256", "SCRAM-SHA-512"] as const);

/**
 * How a planted engine declares a `saslMechanism` field of its own, as Kafka's manifest does: stored as identity where
 * its row grants that class (`SASL_MECHANISM_GRANTS`), framed in the provider cache key, drawn as a select that offers
 * None, saved unless empty, beside a key icon.
 */
const SASL_MECHANISM_DECLARATION = Object.freeze({
  name: "saslMechanism",
  class: "identity",
  cacheKey: true,
  fingerprint: false,
  agentIdentity: false,
  dialog: { control: { kind: "select", offerNone: true }, save: "nonEmpty", icon: "key" },
});

/**
 * The declaration of `serviceName` a planted engine draws behind Advanced (`dialog.advanced`), as Oracle's manifest
 * declares its own: identity, framed in the fingerprint and the agent identity, never in the provider cache key.
 */
const REALM_DECLARATION = Object.freeze({
  name: "serviceName",
  class: "identity",
  cacheKey: false,
  fingerprint: true,
  agentIdentity: true,
  dialog: { control: { kind: "text", typing: "free" }, save: "nonEmpty", advanced: true },
});

/** The register row's grant of a planted engine that declares `saslMechanism`: the identity class it asks for. */
export const SASL_MECHANISM_GRANTS: Partial<RegisterGrants> = {
  connectionFieldClasses: [{ field: "saslMechanism", class: "identity" }],
};

/**
 * `engine` declaring a `saslMechanism` field of its own after its port, as Kafka's manifest does, drawn as a select of
 * the three mechanisms under `copy`'s label and hint, each generated at run time unless a case names them. Its row
 * grants the field identity only with `SASL_MECHANISM_GRANTS`.
 */
export function withSaslMechanismField(
  engine: EditableEngine,
  copy: { readonly label: string; readonly hint: string } = {
    label: `SASL ${randomUUID()}`,
    hint: `Hint ${randomUUID()}`,
  },
): void {
  engine.connection.fields = ["host", "port", "saslMechanism", "user", "password"];
  engine.connection.declaredFields = [structuredClone(SASL_MECHANISM_DECLARATION)];
  engine.connection.dialog = {
    ...(engine.connection.dialog as Record<string, unknown>),
    labels: [{ field: "saslMechanism", text: copy.label }],
    hints: [{ field: "saslMechanism", text: copy.hint }],
    options: [
      { field: "saslMechanism", choices: SASL_MECHANISMS.map((mechanism) => ({ value: mechanism, label: mechanism })) },
    ],
  };
}

/**
 * One connection field a planted engine declares for itself: its name, the class it asks to be stored as, whether the
 * provider cache key frames it, whether a seed reference written in it is resolved, whether it is cosmetic, the server
 * fingerprint frames it and the agent identity frames it (each false where left out), how the dialog draws and saves it
 * (a free text box saved as typed, with no icon, where left out), and its label (its name where left out).
 */
export interface PlantedDeclaredField {
  readonly name: string;
  readonly class: "secret" | "public" | "identity";
  readonly cacheKey: boolean;
  readonly resolvable?: boolean;
  readonly cosmetic?: boolean;
  readonly fingerprint?: boolean;
  readonly agentIdentity?: boolean;
  readonly dialog?: DeclaredFieldDialog;
  readonly label?: string;
}

/** The dialog of a planted declared field that states none: a free text box, saved as typed, with no icon. */
export const PLANTED_TEXT_DIALOG: DeclaredFieldDialog = Object.freeze({
  control: Object.freeze({ kind: "text", typing: "free" }),
  save: "typed",
});

/**
 * An engine edit that declares `declared` for the engine alone (`connection.declaredFields`), each name appended to
 * its `fields` after the fields it takes, in order, and labelled in its dialog after the labels it has.
 */
export function withDeclaredFields(declared: readonly PlantedDeclaredField[]): (engine: EditableEngine) => void {
  return (engine) => {
    engine.connection.fields = [...(engine.connection.fields as string[]), ...declared.map(({ name }) => name)];
    engine.connection.declaredFields = declared.map((entry) => ({
      name: entry.name,
      class: entry.class,
      cacheKey: entry.cacheKey,
      // A field whose references are not resolved leaves the member out, its only spelling of none (#3252).
      ...(entry.resolvable === true ? { resolvable: true } : {}),
      // A field that is not cosmetic leaves the member out, its only spelling of none (#3309).
      ...(entry.cosmetic === true ? { cosmetic: true } : {}),
      fingerprint: entry.fingerprint ?? false,
      agentIdentity: entry.agentIdentity ?? false,
      dialog: entry.dialog ?? PLANTED_TEXT_DIALOG,
    }));
    // The minimal manifest's engine leaves its dialog out (#3252), so the labels may be its first member.
    const dialog = engine.connection.dialog as { labels?: readonly unknown[] } | undefined;
    engine.connection.dialog = {
      ...dialog,
      labels: [
        ...(dialog?.labels ?? []),
        ...declared.map((entry) => ({ field: entry.name, text: entry.label ?? entry.name })),
      ],
    };
  };
}

/**
 * An engine edit that declares `fields` for the engine alone with no dialog (`dialog: null`), each identity, framed in
 * the provider cache key and in no other role, and states them as its seed-only fields: fields only the operator's
 * seed file sets, which no connection dialog draws and the engine's `fields` does not list.
 */
export function withOperatorOnlyFields(fields: readonly string[]): (engine: EditableEngine) => void {
  return (engine) => {
    engine.connection.declaredFields = fields.map((name) => ({
      name,
      class: "identity",
      cacheKey: true,
      fingerprint: false,
      agentIdentity: false,
      dialog: null,
    }));
    engine.connection.seedOnly = {
      fields: [...fields],
      scope: "each",
      refusal: "{field} is set only by the operator's seed file.",
    };
  };
}

/** The seed-only refusal `withApiKeyPair` states: a seed of another engine carrying either half is refused with it. */
export const API_KEY_PAIR_REFUSAL =
  "apiKeyId and apiKeySecret are Acme Key's only: no other engine's provider reads them.";

/**
 * An engine edit that takes the API key pair, `apiKeyId` and `apiKeySecret`, after the fields it takes, declared for
 * itself as two secret fields with their labels, as Elasticsearch's package declares them (#3309), and states the pair
 * as its seed-only "set" row, as a package whose provider alone reads a pair states it: a seed of another engine
 * carrying either half is refused once for the pair, at load with `API_KEY_PAIR_REFUSAL`.
 */
export function withApiKeyPair(engine: EditableEngine): void {
  engine.connection.fields = [...(engine.connection.fields as string[]), "apiKeyId", "apiKeySecret"];
  engine.connection.declaredFields = [
    ...((engine.connection.declaredFields as unknown[] | undefined) ?? []),
    ...[
      ["apiKeyId", "unfilled", "key"],
      ["apiKeySecret", "verbatim", "shield"],
    ].map(([name, typing, icon]) => ({
      name,
      class: "secret",
      cacheKey: true,
      resolvable: true,
      fingerprint: false,
      agentIdentity: false,
      dialog: { control: { kind: "text", typing, monospace: true }, save: "nonEmpty", icon },
    })),
  ];
  const dialog = (engine.connection.dialog as Record<string, unknown[]> | undefined) ?? {};
  engine.connection.dialog = {
    ...dialog,
    labels: [
      ...(dialog.labels ?? []),
      { field: "apiKeyId", text: "API Key ID" },
      { field: "apiKeySecret", text: "API Key Secret" },
    ],
  };
  engine.connection.seedOnly = {
    fields: ["apiKeyId", "apiKeySecret"],
    scope: "set",
    refusal: API_KEY_PAIR_REFUSAL,
  };
}

/**
 * An engine edit that states the engine opens a local file: its one field is `database`, it accepts a connection
 * string, it offers no SSH tunnel, since a file has no address to forward to, and it states no server level, which the
 * SDK refuses beside a local file (`server-level-local-file`).
 */
export function opensLocalFile(engine: EditableEngine): void {
  engine.connection.fields = ["database"];
  delete engine.connection.serverLevel;
  delete engine.connection.defaults;
  engine.connection.opensLocalFile = true;
  engine.connection.connectionString = {
    ...(engine.connection.connectionString as Record<string, unknown> | undefined),
    accepted: true,
  };
  engine.connection.sshTunnel = {
    offered: false,
    refusal: "This engine opens a file, so there is no address to forward.",
  };
}

/** A sample an engine states, as its manifest's `sample` member holds it. */
export interface PlantedSample {
  readonly name: string;
  readonly fileName: string;
  readonly asset: string;
  readonly sha256: string;
  readonly bytes: number;
}

/**
 * An engine edit that states `sample`, on an engine that opens a local file (`opensLocalFile`), the only engine the
 * SDK's validator admits a sample on.
 */
export function withSample(sample: PlantedSample): (engine: EditableEngine) => void {
  return (engine) => {
    opensLocalFile(engine);
    (engine as Record<string, unknown>).sample = { ...sample };
  };
}

/**
 * An engine edit that states `resourceDiscovery`, as the manifest's member holds it: the kinds the engine's databases
 * are found as in a cluster, the function that connects one, and the refusals it may answer. The minimal manifest's
 * engine states the default port such an engine must state.
 */
export function withResourceDiscovery(discovery: Record<string, unknown>): (engine: EditableEngine) => void {
  return (engine) => {
    (engine as Record<string, unknown>).resourceDiscovery = structuredClone(discovery);
  };
}

/**
 * Field rules on three fields of the minimal manifest's: a required host of a pattern, a user of 3 to 16 characters,
 * and a required database shown only while the user is `reader`, which an absent user reads as.
 */
export function withFieldRules(engine: EditableEngine): void {
  engine.connection.fieldRules = [
    {
      field: "host",
      required: "Enter the host. Nothing was sent.",
      format: {
        pattern: { source: "^[a-z0-9.-]+$", flags: "" },
        sentence: "Host is letters, digits, dots and hyphens.",
      },
    },
    {
      field: "user",
      charRange: { min: 3, max: 16, sentence: "User is 3 to 16 characters." },
    },
    {
      field: "database",
      required: "Enter the database. Nothing was sent.",
    },
  ];
  engine.connection.dialog = {
    ...(engine.connection.dialog as Record<string, unknown> | undefined),
    shownWhen: [{ field: "database", when: { field: "user", equals: "reader" } }],
    absentValues: [{ field: "user", value: "reader" }],
  };
}

/**
 * The host path fields a planted engine declares for itself with no dialog, in its order: the one place the tests of a
 * package engine's host files name them, names of the planted engine's own.
 */
export const PLANTED_HOST_PATH_FIELDS = Object.freeze(["acmeCertificatePath", "acmeKeyPath"] as const);

/**
 * An engine edit that declares `fields` for the engine alone with no dialog, identity, as its seed-only fields
 * (`withOperatorOnlyFields`), and states them as its host path fields (`connection.hostPathFields`), the only form the
 * SDK's validator admits a host path field in: a field only the operator's seed file sets, naming a file on Studio's
 * host.
 */
export function withHostPathFields(
  fields: readonly string[] = PLANTED_HOST_PATH_FIELDS,
): (engine: EditableEngine) => void {
  return (engine) => {
    withOperatorOnlyFields(fields)(engine);
    engine.connection.hostPathFields = [...fields];
  };
}

/** The schemes a planted engine's host endpoint states unless a case names others: `acme.tcp`, default port 4840. */
export const PLANTED_HOST_ENDPOINT_SCHEMES = Object.freeze([Object.freeze({ scheme: "acme.tcp", defaultPort: 4840 })]);

/**
 * The edit stating that an engine's host is an endpoint URL of `schemes` (`connection.hostEndpoint`): its fields become
 * host, user and password, with no port field and no default port, the only shape the SDK's validator admits it in.
 */
export function withHostEndpoint(
  schemes: readonly { readonly scheme: string; readonly defaultPort?: number }[] = PLANTED_HOST_ENDPOINT_SCHEMES,
): (engine: EditableEngine) => void {
  return (engine) => {
    engine.connection.fields = ["host", "user", "password"];
    delete engine.connection.defaults;
    engine.connection.hostEndpoint = { schemes: schemes.map((scheme) => ({ ...scheme })) };
  };
}

/** The billed compute a case's planted cloud engine states: a warehouse it names, or a host under either domain. */
const PLANTED_BILLED_COMPUTE = Object.freeze({
  resumedWhen: "named",
  fields: Object.freeze(["warehouse"]),
  hostDomains: Object.freeze([".acme-cloud.example", ".acme-cloud.example.cn"]),
} as const);

/**
 * The edit stating when an engine's connection resumes billed compute (`connection.billedCompute`), `billed`, the named
 * form by default; its fields gain `warehouse`, the field the default names.
 */
export function withBilledCompute(
  billed: Record<string, unknown> = PLANTED_BILLED_COMPUTE,
): (engine: EditableEngine) => void {
  return (engine) => {
    engine.connection.fields = ["host", "port", "user", "password", "database", "warehouse"];
    engine.connection.billedCompute = structuredClone(billed);
  };
}

/**
 * The register row grants of an engine edited by `withHostPathFields(fields)` that offer it host files: `fields` as its
 * host path fields, each granted the identity class it asks for, since Studio admits no file for a host path field it
 * stores as secret.
 */
export function hostPathGrants(fields: readonly string[] = PLANTED_HOST_PATH_FIELDS) {
  return {
    hostPathFields: [...fields],
    connectionFieldClasses: fields.map((field) => ({ field, class: "identity" as const })),
  };
}

/**
 * A manifest edit that states `runtime.stateDirectory` as `{ name, environment }` and declares `environment` in
 * `runtime.env`, the only form the SDK's validator admits a state directory in.
 */
export function withStateDirectory(name: string, environment: string): (manifest: EditableManifest) => void {
  return (manifest) => {
    const runtime = manifest.runtime as Record<string, unknown>;
    const env = (runtime.env as Record<string, unknown>[] | undefined) ?? [];
    runtime.env = [...env, { name: environment, purpose: "The root of the package's state directory, where set." }];
    runtime.stateDirectory = { name, environment };
  };
}

/**
 * A manifest edit stating `runtime.metadataEndpoint` with `optInEnv`, `hostEnv` and `defaultHost`, and declaring the
 * variables it names in `runtime.env`, as the validator requires.
 */
export function withMetadataEndpoint(
  optInEnv: string,
  hostEnv: string | null,
  defaultHost: string,
): (manifest: EditableManifest) => void {
  return (manifest) => {
    const runtime = manifest.runtime as Record<string, unknown>;
    const env = (runtime.env as Record<string, unknown>[] | undefined) ?? [];
    const declared = [optInEnv, ...(hostEnv === null ? [] : [hostEnv])];
    runtime.env = [...env, ...declared.map((name) => ({ name, purpose: "The metadata endpoint's variable." }))];
    runtime.metadataEndpoint = { optInEnv, hostEnv, defaultHost };
  };
}

/**
 * `catalog` with the record of engine `id` replaced by the frozen record `change` answers for it: a crafted catalog, for
 * the tests that hold a reader to the installed record rather than to Studio's tables.
 *
 * @throws {Error} Naming the engine, for an engine `catalog` holds no record of.
 */
export function withEngineRecord(
  catalog: ServerCatalog,
  id: string,
  change: (engine: EngineRecord) => EngineRecord,
): ServerCatalog {
  const engines = new Map(catalog.engines);
  const engine = engines.get(id);
  if (engine === undefined) throw new Error(`the catalog holds no record of ${id}`);
  engines.set(id, Object.freeze(change(engine)));
  return Object.freeze({
    engines,
    unavailable: catalog.unavailable,
    unloadedFieldClasses: catalog.unloadedFieldClasses,
    notInUse: catalog.notInUse,
  });
}

/**
 * `catalog` with its engines `ids` on the server and not in use, as the start composes one whose list leaves them out:
 * each engine's `UnusedEngine` composed from the package that served it, and its connection fields' classes as its
 * record held them.
 *
 * @throws {Error} Naming the engine, for an engine `catalog` holds no record of.
 */
export function leavingOut(catalog: ServerCatalog, ...ids: readonly string[]): ServerCatalog {
  const engines = new Map(catalog.engines);
  const notInUse = new Map(catalog.notInUse);
  const unloadedFieldClasses = new Map(catalog.unloadedFieldClasses);
  for (const id of ids) {
    const engine = engines.get(id);
    if (engine === undefined) throw new Error(`the catalog holds no record of ${id}`);
    const composed = composeServerCatalog(
      [engine.source.package],
      [],
      STUDIO_GRANT_REGISTER,
      [],
      (other) => other !== id,
    );
    for (const [unused, kept] of composed.notInUse) notInUse.set(unused, kept);
    unloadedFieldClasses.set(id, engine.grants.connectionFieldClasses);
    engines.delete(id);
  }
  return Object.freeze({ engines, unavailable: catalog.unavailable, unloadedFieldClasses, notInUse });
}

/**
 * `base`, the published catalog unless a case names one (./planted-client-catalog `publishedServerCatalog`: the
 * distribution's bundled packages, since every engine is served by its provider package), with the grants of each
 * engine `changes` names replaced by its record's grants and the change, and the statement grammar of each engine
 * `statementGrammar` names replaced by the value named for it: a crafted catalog, for the tests that hold a reader of a
 * grant to the installed record rather than to Studio's tables.
 *
 * @throws {Error} Naming the engine, for an engine `base` holds no record of.
 */
export function craftedCatalog(
  changes: Readonly<Record<string, GrantChange>>,
  statementGrammar: Readonly<Record<string, EngineRecord["statementGrammar"]>> = {},
  base: ServerCatalog = publishedServerCatalog(),
): ServerCatalog {
  let catalog = base;
  for (const [id, change] of Object.entries(changes)) {
    catalog = withEngineRecord(catalog, id, (engine) => ({
      ...engine,
      grants: Object.freeze({ ...engine.grants, ...change }),
    }));
  }
  for (const [id, grammar] of Object.entries(statementGrammar)) {
    catalog = withEngineRecord(catalog, id, (engine) => ({ ...engine, statementGrammar: grammar }));
  }
  return catalog;
}

/** Runs `read` with `catalog` installed, and forgets it whatever `read` does. */
export async function withCatalog<T>(catalog: ServerCatalog, read: () => T | Promise<T>): Promise<T> {
  installServerCatalog(catalog);
  try {
    return await read();
  } finally {
    forgetServerCatalog();
  }
}

/**
 * Every fact of an engine's connection dialog declared, under neutral names, for the tests of the dialog drawn from a
 * provider package's catalog entry: the display name "Acme Form"; eight fields in a declared order other than their
 * list's; a label, hint or placeholder on four of them; a field of its own behind Advanced (`serviceName`, as
 * `REALM_DECLARATION` declares it); a select with two choices
 * (on `saslMechanism`, a field the engine declares for itself as `withSaslMechanismField` does, offering None, so a new
 * form starts it at None) and its absent value; a field shown
 * only under each choice; host and port defaults; two of the five TLS modes; the Host box's `https` scheme; a published default pair whose password is the empty string; a field rule of each kind;
 * and an import named `importer`, with a declared paste of the `acmeform://` form.
 */
export function withDialogFacts(engine: EditableEngine): void {
  (engine as Record<string, unknown>).displayName = "Acme Form";
  const { connection } = engine;
  connection.fields = ["host", "port", "user", "password", "privateKey", "saslMechanism", "database", "serviceName"];
  connection.declaredFields = [structuredClone(SASL_MECHANISM_DECLARATION), structuredClone(REALM_DECLARATION)];
  connection.defaults = { host: "acme.example", port: 7443 };
  connection.tls = { modes: ["disable", "verify-full"] };
  connection.hostUriSchemes = ["https"];
  connection.dialog = {
    order: ["host", "port", "saslMechanism", "user", "password", "privateKey", "database", "serviceName"],
    labels: [
      { field: "saslMechanism", text: "SASL Mechanism" },
      { field: "database", text: "Vault" },
      { field: "serviceName", text: "Realm" },
      { field: "password", text: "Shared secret" },
      { field: "privateKey", text: "Key file" },
    ],
    hints: [
      { field: "host", text: "The Acme server's host name." },
      { field: "database", text: "The vault every statement opens." },
    ],
    placeholders: [
      { field: "host", text: "acme.example" },
      { field: "database", text: "main" },
    ],
    options: [
      {
        field: "saslMechanism",
        choices: [
          { value: "secret", label: "Shared secret" },
          { value: "keyfile", label: "Key file" },
        ],
      },
    ],
    shownWhen: [
      { field: "password", when: { field: "saslMechanism", equals: "secret" } },
      { field: "privateKey", when: { field: "saslMechanism", equals: "keyfile" } },
    ],
    absentValues: [{ field: "saslMechanism", value: "secret" }],
  };
  connection.credentialWarnings = [
    { kind: "pair", user: "acmeadmin", password: "", message: "This is the Acme server's published default login." },
  ];
  connection.fieldRules = [
    {
      field: "host",
      required: "Enter the Acme host. Nothing was sent.",
      format: {
        pattern: { source: "^[a-z0-9.-]+$", flags: "" },
        sentence: "Host is letters, digits, dots and hyphens.",
      },
    },
    {
      field: "user",
      charRange: { min: 3, max: 16, sentence: "User is 3 to 16 characters." },
    },
  ];
  connection.import = { label: "Import Acme profile", importer: "importer" };
  connection.connectionString = {
    scheme: "acmeform",
    paste: { reader: "pasteReader", formats: ["acmeform://"], claims: ["acmeform://"] },
  };
}

/** A URL form a case plants: each scheme as `[scheme, defaultPort, tls]`, and the members it states. */
export interface PlantedUrlForm {
  readonly schemes: readonly (readonly [string, number, string | null])[];
  readonly user?: boolean;
  readonly database?: boolean;
  readonly queryParameter?: string;
}

/**
 * The edit stating `form` as an engine's paste: a connection string it accepts, `scheme` shown (the form's first scheme
 * unless `options.scheme` says otherwise, none where it says null), and a paste naming no reader whose formats are the
 * form's schemes, each written `<scheme>://`, a catch-all where `options.catchAll` says so. A user or database `form`
 * leaves out or states false, a scheme's TLS mode it states as null and a query parameter it leaves out are left out,
 * each member's only spelling of none (#3252).
 */
export function withUrlForm(
  form: PlantedUrlForm,
  options: { readonly catchAll?: boolean; readonly scheme?: string | null } = {},
): (engine: EditableEngine) => void {
  return (engine) => {
    const scheme = options.scheme === undefined ? (form.schemes[0]?.[0] ?? null) : options.scheme;
    engine.connection.connectionString = {
      ...(scheme === null ? {} : { scheme }),
      paste: {
        ...(options.catchAll === true ? { catchAll: true } : {}),
        formats: form.schemes.map(([stated]) => `${stated}://`),
        urlForm: {
          schemes: form.schemes.map(([stated, defaultPort, tls]) => ({
            scheme: stated,
            defaultPort,
            ...(tls === null ? {} : { tls }),
          })),
          ...(form.user === true ? { user: true } : {}),
          ...(form.database === true ? { database: true } : {}),
          ...(form.queryParameter === undefined ? {} : { queryParameter: form.queryParameter }),
        },
      },
    };
  };
}

/** An agent credential form a planted package's engine declares and its register row grants. */
export type PlantedAgentCredentialForm = "pair" | "token" | "service-account-key" | "dedicated-user";

/**
 * The declaration edit and the register row members of a planted engine that takes the seed's agent credential in
 * `form`: `pair` takes an agent user and an agent password together (the manifest's agent credential form claim `pair`,
 * so its seed credential's form is `pair`, the grant's `agentCredentialForm` null), `token` takes an agent token alone
 * (the claim `token`, so the seed form `secret`, the grant's `agentCredentialForm` `token`), `service-account-key` takes a
 * service-account key alone (the seed form `secret`) and `dedicated-user` an agent user other than the connection's own
 * with its password (the seed form `pair`), each granted as its claim. The manifest states the
 * seed credential's superseding fields only (`seedAgentCredentialForm`). The row requires no agent credential; a case
 * that needs more spreads its own members beside these.
 */
export function plantedAgentCredential(form: PlantedAgentCredentialForm): {
  readonly edit: (engine: EditableEngine) => void;
  readonly row: Partial<RegisterGrants>;
} {
  const seedForm = form === "pair" || form === "dedicated-user" ? "pair" : "secret";
  const agentCredential = Object.freeze({ form: seedForm, supersededBy: Object.freeze([]) });
  const agentCredentialForm = form === "pair" ? null : form;
  return {
    edit: (engine) => {
      engine.connection.agentCredential = { supersededBy: [] };
      engine.policy = { ...engine.policy, agentCredentialForm: agentCredentialForm ?? "pair" };
    },
    row: { agentCredentialForm, agentCredential, agentCredentialRequired: false },
  };
}
