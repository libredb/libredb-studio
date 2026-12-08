/**
 * The capabilities Studio composes for an engine from its record (`recordCapabilities` in
 * src/lib/db/client-capabilities.ts), which `POST /api/db/provider-meta` answers the browser for a provider package's
 * engine: the editor and dialect facts the record states, the masking exemption Studio grants it, its declared object
 * model in the capability form, its cancel, transaction and object tree offers and its maintenance controls as its
 * session's declared calls and maintenance state them, Format as the SQL text the browser is served decides, the column
 * profile as its record's offer decides, and every other member at the value its absence reads as.
 *
 * The classification of every `ProviderCapabilities` member is keyed by member, never by engine.
 * Every planted package engine is built in memory (tests/helpers/package-engine-capabilities.ts), its ids neutral.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { sessionCalls } from "@libredb/provider-sdk/calls";
import {
  type ComposedCalls,
  type ComposedObjectModel,
  composeObjectModel,
  type SqlStatements,
} from "@libredb/provider-sdk/manifest";
import { servesSqlText } from "@/lib/catalog/client-catalog-of";
import {
  capabilityKeyScan,
  recordCapabilities,
  recordExplainSupport,
  sessionExplainSupport,
  sessionRunControls,
  withSessionRunControls,
} from "@/lib/db/client-capabilities";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { declaredSessionModel, type EngineRecord, servedPackage } from "@/lib/db/server-catalog";
import { STUDIO_HELD_NAMES } from "@/lib/db/studio-held-names";
import {
  declaredEntityOperations,
  maintenanceControl,
  offersColumnProfiling,
  offersSessionTermination,
  type ProviderCapabilities,
} from "@/lib/db/types";
import { HELD_EDITOR_LANGUAGES } from "@/lib/db/held-editor-languages";
import type { DeclaredSession } from "@/lib/provider-host/core/contract-session";
import { shouldRefreshSchema } from "@/lib/query-generators";
import { sandboxRefusal } from "@/lib/editor/sandbox-refusal";
import { declaredObjectModel } from "../../helpers/declared-object-model";
import {
  plantedDialect,
  PLANTED_BARE_MODEL,
  PLANTED_MAINTENANCE,
  PLANTED_CAPABILITY_ENGINES,
  PLANTED_MASKING_EXEMPTION,
  PLANTED_RICH_MODEL,
  PLANTED_TREE_MODEL,
  plantedCapabilitiesCatalog,
  plantedRecord,
} from "../../helpers/package-engine-capabilities";
import { composedCapabilities, plantedEngineId } from "../../helpers/generator-engine";
import { publishedEngineIds } from "../../helpers/served-subjects";
import {
  admittedFor,
  type EditableEngine,
  type EditableManifest,
  ownLanguagePlanFormat,
  PLANTED_CREATE_TABLE_FORM,
  rawManifest,
  VALIDATOR,
  withHostPaging,
  withPlan,
  withSchemaRefresh,
  withSqlStatements,
  withWritingForms,
} from "../../helpers/package-catalog";
import { plantedSqlEngine } from "../../helpers/planted-sql-engine";
import { EXPLAIN_FORMATS, getExplainStrategy } from "@/lib/explain";

/**
 * How the composer answers a member: from the record, from the model, from the session's declared calls, from the
 * session's declared maintenance, from a member only a package's declaration states (`declared`), the record's declared schema refresh pattern or the one matching nothing
 * (`refresh`), written not offered, left out, true exactly where the record states the paging Studio
 * writes (`paging`) and left out otherwise, false exactly where an SQL record serves no SQL text to the browser and
 * left out otherwise (`format`), or left out exactly where the record offers the column profile and false otherwise
 * (`profile`).
 */
type Source =
  | "record"
  | "model"
  | "calls"
  | "maintenance"
  | "declared"
  | "refresh"
  | "written"
  | "absent"
  | "paging"
  | "format"
  | "profile";

interface Classification {
  readonly source: Source;
  /** Whether a provider answers the member per connection or refines it after it connects. */
  readonly perConnection: boolean;
  readonly reason: string;
}

const record = (reason: string): Classification => ({ source: "record", perConnection: false, reason });
const model = (reason: string): Classification => ({ source: "model", perConnection: false, reason });
/** A member answered from the session's declared calls, which a refinement may narrow once it connects. */
const calls = (reason: string): Classification => ({ source: "calls", perConnection: true, reason });
const written = (reason: string, perConnection = false): Classification => ({
  source: "written",
  perConnection,
  reason,
});
const absent = (reason: string, perConnection = false): Classification => ({ source: "absent", perConnection, reason });
/** A member true exactly where the record states the paging Studio writes, and left out otherwise. */
const paging = (reason: string): Classification => ({ source: "paging", perConnection: false, reason });
/** A member of the session's declared maintenance, which a refinement may narrow once it connects. */
const maintenance = (reason: string): Classification => ({ source: "maintenance", perConnection: true, reason });
/**
 * A member only a package's declaration states, compared on planted records and held at its absence on every legacy
 * record: no legacy declaration states a member a package states alone, and a legacy engine is answered its
 * provider's own.
 */
const declared = (reason: string): Classification => ({ source: "declared", perConnection: false, reason });
/** A member false exactly where an SQL record serves no SQL text to the browser, and left out otherwise. */
const format = (reason: string): Classification => ({ source: "format", perConnection: false, reason });
/** A member left out exactly where the record offers the column profile, and false otherwise. */
const profile = (reason: string): Classification => ({ source: "profile", perConnection: false, reason });

/** The model reading every model member is composed by. */
const MODEL_READING = "the declared object model, written where it states other than its absence reads as";

/**
 * Every member of `ProviderCapabilities`, classified once by how the composer answers it, with the reason. Typed so a
 * member added to the interface does not compile until it is classified here.
 */
const CLASSIFICATION = {
  queryLanguage: record("the record's editor facts state the query language"),
  queryDialect: record("the record's editor facts state the query dialect's name, absent where none"),
  supportsExplain: record("the record offers an explain and its editor facts state an explain format"),
  explainFormat: record("present exactly where an explain is supported, the record's explain format"),
  maskingExemptColumns: record("Studio's grant on the record, never the declaration's request"),
  containerLevels: model(MODEL_READING),
  containerPathShapes: model(MODEL_READING),
  containerNameSpelling: model(MODEL_READING),
  objectKinds: model(MODEL_READING),
  rowActions: model(MODEL_READING),
  containersNameKinds: model(MODEL_READING),
  tablesNeedContainer: model(MODEL_READING),
  tablesAreDerivedGroupings: model(MODEL_READING),
  agentWalkScope: model(MODEL_READING),
  schemaDiffScope: model(MODEL_READING),
  machineRedaction: model("the declared object model's masked name kinds"),
  supportsExternalQueryLimiting: written("required; false offers no external limit"),
  supportsMaintenance: maintenance("true exactly where the session offers its run and lists an operation"),
  maintenanceOperations: maintenance("the session's declared operations in order, none where it offers no run"),
  supportsConnectionString: written("required; false offers no connection string"),
  defaultPort: written("required; null states no port"),
  schemaRefreshPattern: {
    source: "refresh",
    perConnection: false,
    reason: "the record's declared pattern, or one matching no text, which refreshes no tree, where it states none",
  },
  supportsColumnProfiling: profile(
    "absent exactly where the record offers the column profile, so the language rule decides; false otherwise, which withholds the profiler, so no menu offers what the route refuses",
  ),
  supportsSqlFormat: format(
    "false exactly where the record's query language is SQL and the browser is served none of its SQL text, so Format has no language to name; absent otherwise, so the tab's language decides",
  ),
  supportsQueryCancel: calls("the session's declared console cancel, written as a boolean"),
  supportsTransactions: calls("the session's declared console transaction, written as a boolean"),
  supportsObjectTree: calls("the session's declared object tree, false where it is not offered and absent where it is"),
  createTable: declared("the declared Create Table form in Studio's form; absence offers no Create action"),
  supportsInlineRowEdit: declared("the declared inline row edit offer; absence offers no inline edit"),
  inlineEditRefusedColumns: absent("absence refuses no column, and no inline edit is offered"),
  supportsTestDataGeneration: declared("the declared test data offer; absence offers no test data"),
  supportsResultPagination: paging(
    "true where the record states the paging Studio writes or a package's console execute honours offset, absent otherwise: a legacy record states none, since its provider's own prepare pages it and provider-meta answers it from that provider",
  ),
  blocksServerWhileRunning: absent(
    "absence claims no blocking before any open; an opened session's own claim is answered by sessionRunControls",
    true,
  ),
  implicitCommitStatements: declared(
    "the declared statements that end an open transaction implicitly; absence names none beyond the universal three",
  ),
  implicitCommitExceptions: declared(
    "the declared sequences those statements match and that do not end it; absence names none",
  ),
  declaresForeignKeys: declared("the declared model's claim; absence keeps the hedge, the weaker claim"),
  maintenanceOperationSpecs: maintenance("one specification per declared spec, absent where the session states none"),
  catalogSessions: absent("absence declares no catalog sessions; answered per connection", true),
  keyScan: model(
    "the model's key scan shape, in Studio's form; absent where it states none, which offers no key browser",
  ),
  metadataOnly: absent("absence: the answer is as read"),
  writeReach: absent("no browser module reads it; the server's gates read the record's grants"),
  readsFileAccessPosture: absent("no browser module reads it; the server's gates read the record's grants"),
  singleWriterFile: absent("no browser module reads it; the server's gates read the record's grants"),
  agentCredential: absent("no browser module reads it; the server reads the record's grants"),
  resumesBilledCompute: absent(
    "answered per connection: provider-meta spreads recordResumesBilledCompute's answer over the composed body",
    true,
  ),
  identifierQuoting: declared("the declared SQL statement facts' quoting; absence reads as Studio's default quoting"),
  maxIdentifierBytes: declared(
    "the identifier byte bound the declared Create Table form states; absence sets the form no limit",
  ),
  statementTerminator: declared("the declared SQL statement facts' terminator of none; absence reads as a ;"),
  supportsConstantPredicate: declared(
    "the declared SQL statement facts' constant predicate of false; absence reads as a grammar taking WHERE 1=1",
  ),
  supportsMultiRowInsert: declared(
    "the declared SQL statement facts' multi-row INSERT of false; absence reads as an INSERT taking several rows",
  ),
  previewProjection: absent("a fact of the SQL Studio writes, which a package states none of"),
  previewTimeWindow: declared(
    "the declared SQL statement facts' preview window; absence reads as an unwindowed preview",
  ),
  selectRowBound: declared(
    "the declared SQL statement facts' row bound of top or fetch-first; absence reads as a LIMIT bound",
  ),
  countExpression: declared(
    "the declared SQL statement facts' count expression other than COUNT(*); absence reads as a COUNT(*) count",
  ),
} as const satisfies Record<keyof ProviderCapabilities, Classification>;

/** Each member by its classification, as a typed entry list. */
const CLASSIFIED = Object.entries(CLASSIFICATION) as [keyof ProviderCapabilities, Classification][];

/**
 * The members the composer reads from the record, the session's declared calls or the session's declared maintenance,
 * compared strictly against provider-meta's answer.
 */
const COMPARED_MEMBERS = CLASSIFIED.filter(
  ([, { source }]) => source === "record" || source === "calls" || source === "maintenance",
).map(([member]) => member);

/** The members written at the value under which their reader offers nothing, with that value. */
const NOT_OFFERED = {
  supportsExternalQueryLimiting: false,
  supportsConnectionString: false,
  defaultPort: null,
};

/** The schema refresh pattern of a record that declares none: one matching no text. */
const NO_REFRESH = { schemaRefreshPattern: "(?!)" };

/** The maintenance members of a session that declares no maintenance, or offers no run. */
const NO_MAINTENANCE = { supportsMaintenance: false, maintenanceOperations: [] };

/** The Format member of an SQL record that serves the browser no SQL text. */
const NO_FORMAT = { supportsSqlFormat: false };

/** The session a composed answer reads: its declared calls and maintenance. */
type SessionDeclaration = Pick<DeclaredSession, "calls" | "maintenance">;

/** The call members of a session that offers the object tree and neither cancel nor transactions. */
const NO_CONSOLE_CALLS = { supportsQueryCancel: false, supportsTransactions: false };

/** The call members of a session that offers none of the three. */
const NO_CALLS = { ...NO_CONSOLE_CALLS, supportsObjectTree: false };

/** Statements the not-offered refresh pattern is tried against, schema changes among them. */
const STATEMENTS = ["", "SELECT 1", "CREATE TABLE t (a int)", "DROP TABLE t", "alter table t add b int", "(?!)"];

/** Each planted package record with the model its session declares and its session's declared calls and maintenance. */
function plantedEngines(): [string, EngineRecord, ComposedObjectModel | null, SessionDeclaration][] {
  const catalog = plantedCapabilitiesCatalog();
  return Object.values(PLANTED_CAPABILITY_ENGINES).map((id) => {
    const planted = plantedRecord(catalog, id);
    return [id, planted, declaredSessionModel(planted), servedPackage(planted).session];
  });
}

/** What provider-meta answers planted package engine `id` of `catalog`. */
function plantedAnswer(catalog: ReturnType<typeof plantedCapabilitiesCatalog>, id: string): ProviderCapabilities {
  const planted = plantedRecord(catalog, id);
  return recordCapabilities(planted, declaredSessionModel(planted), servedPackage(planted).session);
}

/** The specifications of `PLANTED_MAINTENANCE` in Studio's form. */
const PLANTED_MAINTENANCE_SPECS = {
  compact: {
    label: "Compact Acme shelf",
    perEntity: true,
    global: true,
    title: "Compact every Acme shelf",
    description: "Rewrites each shelf without its gaps.",
  },
  kill: { label: "End Acme session", perEntity: false, global: false },
};

/** The preview window a planted engine states, with one example line. */
const PLANTED_WINDOW = {
  column: "acme_at",
  since: "acme_now() - 7",
  note: "Reads the newest window.",
  examples: ["Narrow the window to read less of {table}."],
};

/**
 * The SQL statement facts a planted engine states, each fact away from its none value, in neutral words, but its request
 * functions, which compose no capability and need a function table.
 */
const PLANTED_SQL_STATEMENTS: SqlStatements = {
  identifierQuoting: "backtick-always",
  terminator: "none",
  previewTimeWindow: PLANTED_WINDOW,
  writtenIn: "Acme SQL",
  selectRowBound: "top",
  constantPredicate: false,
  multiRowInsert: false,
  countExpression: "ACME_COUNT(*)",
  requestFunctions: null,
};

/** The schema refresh pattern the planted engines declare, matched in any case. */
const PLANTED_REFRESH = "\\b(CREATE|DROP)\\s+ACME\\b";

/** An object model stating nothing but `members`, every other member at its absence. */
function claimingModel(members: Record<string, unknown>): Record<string, unknown> {
  return { ...structuredClone(PLANTED_BARE_MODEL), ...members };
}

/**
 * An engine edit stating each capability a declaration may state: its maintenance, `PLANTED_MAINTENANCE`; its forms,
 * `PLANTED_CREATE_TABLE_FORM` with both offers; its schema refresh pattern, `PLANTED_REFRESH`; and a model that
 * claims no foreign key.
 */
function declaringEach(engine: EditableEngine): void {
  engine.facets = { ...engine.facets, ...structuredClone(PLANTED_MAINTENANCE) };
  withWritingForms()(engine);
  withSchemaRefresh(PLANTED_REFRESH)(engine);
  engine.objects = claimingModel({ declaresForeignKeys: false });
}

/** A manifest edit offering the maintenance run a declared maintenance needs. */
function offeringMaintenance(manifest: EditableManifest): void {
  const calls = manifest.calls as Record<string, Record<string, unknown>>;
  calls.maintenance = { ...calls.maintenance, run: "offered" };
}

/** The words of `text`, for the test that no reason names an engine. */
const wordsOf = (text: string) => new Set(text.split(/[^A-Za-z0-9_-]+/));

describe("record capabilities", () => {
  // The composed capabilities of each legacy record had LibreDB's as their last subject: no engine is served by the
  // legacy path since LibreDB's move into its provider package (#3182), and the legacy rows go with the legacy
  // machinery (backlog PP398).

  test("a package engine's capabilities leave the column profile to the language rule exactly where its record offers it, and withhold it otherwise, so no menu offers what the route refuses", () => {
    const json = (row: boolean) => (engine: EditableEngine) => {
      const held = HELD_EDITOR_LANGUAGES.json;
      (engine.editor as Record<string, unknown>).language = {
        queryLanguage: "json",
        monacoId: "json",
        accent: held.accent,
      };
      if (row) {
        (engine.editor as Record<string, unknown>).dialect = {
          name: "acmeprofiledialect",
          offersColumnProfiling: true,
          withholdsSqlExport: true,
        };
      }
    };
    // An engine whose execute honours readOnly and serves only the read-only statement
    // session, composed as the server composes it.
    const readOnlyOnly = () => {
      const id = plantedEngineId();
      const raw = rawManifest(id);
      ((raw.calls as Record<string, Record<string, unknown>>).console as Record<string, unknown>).execute = {
        honours: ["readOnly"],
        sessions: ["readOnly"],
      };
      const verdict = VALIDATOR.validate(raw);
      if (!verdict.admitted) throw new Error(`the manifest of ${id} is refused: ${JSON.stringify(verdict.refusals)}`);
      const pkg = admittedFor(`acme-caps-ro-${randomUUID()}`, verdict.manifest);
      const served = composeServerCatalog([pkg], [], STUDIO_GRANT_REGISTER).engines.get(id) as EngineRecord;
      return {
        record: served,
        capabilities: recordCapabilities(served, declaredSessionModel(served), servedPackage(served).session),
      };
    };
    const offered = plantedSqlEngine();
    expect(offered.record.offers.columnProfile).toBe(true);
    expect(Object.hasOwn(offered.capabilities, "supportsColumnProfiling")).toBe(false);
    expect(offersColumnProfiling(offered.capabilities, offered.record.client.editor.dialect)).toBe(true);

    const withheld = [
      ["read-only execute", readOnlyOnly()],
      ["json", plantedSqlEngine({ reviewed: false, edit: json(false) })],
      ["json with a row", plantedSqlEngine({ reviewed: false, edit: json(true) })],
    ] as const;
    for (const [name, planted] of withheld) {
      expect([name, planted.record.offers.columnProfile]).toEqual([name, false]);
      expect([name, planted.capabilities.supportsColumnProfiling]).toEqual([name, false]);
      expect([name, offersColumnProfiling(planted.capabilities, planted.record.client.editor.dialect)]).toEqual([
        name,
        false,
      ]);
    }
    // Vacuity: without the member, each SQL engine's language rule would offer the profiler, and a JSON engine's offers
    // none, with a row or without, since the route writes SQL alone.
    for (const [name, planted] of withheld) {
      const ruled: ProviderCapabilities = { ...planted.capabilities };
      delete ruled.supportsColumnProfiling;
      expect([name, offersColumnProfiling(ruled, planted.record.client.editor.dialect)]).toEqual([
        name,
        planted.capabilities.queryLanguage === "sql",
      ]);
    }
    expect(withheld.map(([, planted]) => planted.capabilities.queryLanguage)).toEqual(["sql", "json", "json"]);
  });

  test("a member a provider refines per connection is named, never an engine", () => {
    const engineIds = new Set([...publishedEngineIds(), ...Object.values(PLANTED_CAPABILITY_ENGINES)]);
    const classified = new Set<string>(CLASSIFIED.map(([member]) => member));
    // No classified key is an engine.
    expect([...classified].filter((member) => engineIds.has(member))).toEqual([]);
    // No reason names an engine.
    const naming = CLASSIFIED.flatMap(([member, { reason }]) =>
      [...wordsOf(reason)].filter((word) => engineIds.has(word)).map((word) => `${member}: ${word}`),
    );
    expect(naming).toEqual([]);
    // The members a provider answers per connection or after it connects are not composed.
    const perConnection = CLASSIFIED.filter(([, entry]) => entry.perConnection);
    expect(perConnection.map(([member]) => member).sort()).toEqual([
      "blocksServerWhileRunning",
      "catalogSessions",
      "maintenanceOperationSpecs",
      "maintenanceOperations",
      "resumesBilledCompute",
      "supportsMaintenance",
      "supportsObjectTree",
      "supportsQueryCancel",
      "supportsTransactions",
    ]);
    expect(perConnection.filter(([, { source }]) => source === "record" || source === "model")).toEqual([]);
    // Every planted answer holds each member as its classification says.
    const paged = plantedSqlEngine({ edit: withHostPaging() }).record;
    const stating = plantedSqlEngine({ edit: withSqlStatements(PLANTED_SQL_STATEMENTS) });
    const profiled = plantedSqlEngine();
    const answers: [string, ProviderCapabilities, EngineRecord][] = [
      ...plantedEngines().map(([id, engine, declared, session]): [string, ProviderCapabilities, EngineRecord] => [
        id,
        recordCapabilities(engine, declared, session),
        engine,
      ]),
      [paged.id, composedCapabilities(paged), paged],
      [profiled.record.id, profiled.capabilities, profiled.record],
      [stating.record.id, stating.capabilities, stating.record],
    ];
    const misplaced: string[] = [];
    for (const [id, answer, engine] of answers) {
      for (const [member, { source }] of CLASSIFIED) {
        if (source === "written") {
          if (!Bun.deepEquals(answer[member], NOT_OFFERED[member as keyof typeof NOT_OFFERED], true)) {
            misplaced.push(`${id}: ${member}`);
          }
        } else if (source === "absent" && Object.hasOwn(answer, member)) {
          misplaced.push(`${id}: ${member}`);
        } else if (source === "refresh") {
          if (answer[member] !== (engine.schemaRefreshPattern ?? "(?!)")) misplaced.push(`${id}: ${member}`);
        } else if (source === "format") {
          const withheld = answer.queryLanguage === "sql" && !servesSqlText(engine);
          const held = withheld ? answer[member] === false : !Object.hasOwn(answer, member);
          if (!held) misplaced.push(`${id}: ${member}`);
        } else if (source === "maintenance") {
          // Written exactly as the session's declared maintenance in Studio's form states it, the specifications left
          // out where it states none.
          const held =
            member === "maintenanceOperationSpecs"
              ? !Object.hasOwn(answer, member) || Object.keys(answer[member] ?? {}).length > 0
              : Object.hasOwn(answer, member);
          if (!held) misplaced.push(`${id}: ${member}`);
        } else if (source === "profile") {
          const held = engine.offers.columnProfile ? !Object.hasOwn(answer, member) : answer[member] === false;
          if (!held) misplaced.push(`${id}: ${member}`);
        } else if (source === "paging") {
          const held = engine.paging === null ? !Object.hasOwn(answer, member) : answer[member] === true;
          if (!held) misplaced.push(`${id}: ${member}`);
        } else if (source === "calls") {
          // A boolean written on every answer, but the tree offer, which is false where written and only there.
          const value = answer[member];
          const held =
            member === "supportsObjectTree" ? value === undefined || value === false : typeof value === "boolean";
          if (!held) misplaced.push(`${id}: ${member}`);
        }
      }
    }
    expect(misplaced).toEqual([]);
    // Vacuity: the column profile rule is read on both sides of the offer.
    expect(answers.some(([, , engine]) => engine.offers.columnProfile && engine.source.package !== null)).toBe(true);
    expect(answers.some(([, , engine]) => !engine.offers.columnProfile)).toBe(true);
    expect(Object.keys(NOT_OFFERED).sort()).toEqual(
      CLASSIFIED.filter(([, { source }]) => source === "written")
        .map(([member]) => member)
        .sort(),
    );
  });

  test("a package record's capabilities are its record's editor and dialect facts, its masking grant and its declared model in the capability form, and every member it does not declare at the value its absence reads as", () => {
    const catalog = plantedCapabilitiesCatalog();
    const ids = PLANTED_CAPABILITY_ENGINES;
    const answerOf = (id: string) => plantedAnswer(catalog, id);
    // A session of the minimal manifest offers no tree, a modelled session offers it; neither offers cancel or
    // transactions.
    // None of them is served its SQL text, since no register row reviews its grammar.
    const sql = {
      queryLanguage: "sql",
      supportsExplain: false,
      ...NOT_OFFERED,
      ...NO_REFRESH,
      ...NO_FORMAT,
      ...NO_MAINTENANCE,
      ...NO_CONSOLE_CALLS,
    };
    const noTree = { ...sql, ...NO_CALLS };

    expect(answerOf(ids.plain)).toStrictEqual(noTree as ProviderCapabilities);
    expect(answerOf(ids.nosql)).toStrictEqual(noTree as ProviderCapabilities);
    expect(answerOf(ids.masked)).toStrictEqual({
      ...noTree,
      maskingExemptColumns: PLANTED_MASKING_EXEMPTION,
    } as ProviderCapabilities);
    // The dialect's name is read from its record; the explain format it declares is not offered, since no register row
    // reviewed the grammar it declares, so its record offers no plan.
    const dialect = plantedRecord(catalog, ids.dialect);
    expect(dialect.client.editor.explainFormat).toBe(STUDIO_HELD_NAMES.explainFormats[0]);
    expect(dialect.offers.explain).toBe(false);
    const { supportsSqlFormat: _sqlOnly, ...json } = noTree;
    // Its record offers no column profile, so the profiler is withheld.
    expect(answerOf(ids.dialect)).toStrictEqual({
      ...json,
      supportsColumnProfiling: false,
      queryLanguage: "json",
      queryDialect: plantedDialect().name as string,
    } as ProviderCapabilities);
    expect(answerOf(ids.tree)).toStrictEqual({
      ...sql,
      containerLevels: [{ id: "schema", label: "Acme folder", labelPlural: "Acme folders" }],
      objectKinds: [
        {
          id: "item",
          role: "relation",
          label: "Acme item",
          labelPlural: "Acme items",
          hasColumns: true,
          acceptsRowWrites: true,
        },
      ],
    } as ProviderCapabilities);
    const modelled = answerOf(ids.modelled);
    expect(modelled).toStrictEqual({
      ...sql,
      // Its row actions are written by the request functions of a dialect row of its own.
      queryDialect: "acmecapsrows" as ProviderCapabilities["queryDialect"],
      containerLevels: [
        { id: "catalog", label: "Acme vault", labelPlural: "Acme vaults" },
        { id: "schema", label: "Acme shelf", labelPlural: "Acme shelves" },
      ],
      containerPathShapes: "prefixes",
      containerNameSpelling: "engine",
      objectKinds: [
        {
          id: "item",
          role: "relation",
          label: "Acme item",
          labelPlural: "Acme items",
          hasColumns: true,
          childKinds: ["mark"],
          acceptsRowWrites: true,
        },
        {
          id: "mark",
          role: "attached",
          label: "Acme mark",
          labelPlural: "Acme marks",
          attachedTo: "item",
          countIsListing: true,
        },
        {
          id: "recipe",
          role: "routine",
          label: "Acme recipe",
          labelPlural: "Acme recipes",
          hasSource: true,
          sourceLanguage: "sql",
          acceptsSourceEdits: true,
          machineNames: "withheld",
          group: { id: "code", label: "Acme code" },
        },
        {
          id: "note",
          role: "config",
          label: "Acme note",
          labelPlural: "Acme notes",
          hasSource: true,
          sourceLanguage: "json",
          enumeratedBy: "key-browser",
        },
      ],
      rowActions: [
        { id: "peek", label: "Peek", kinds: ["item"] },
        { id: "open", label: "Open", kinds: ["mark"], activates: true },
      ],
      containersNameKinds: true,
      tablesNeedContainer: true,
      tablesAreDerivedGroupings: true,
      agentWalkScope: {
        mode: "session-default",
        alsoWalk: [["vault", "shelf"]],
        whenNoDefault: { walk: "parent-default-children", skip: ["trash"] },
      },
      schemaDiffScope: "agent-walk",
      machineRedaction: { maskedNameKinds: ["recipe"] },
    } as ProviderCapabilities);
    // The capability form reads back as the declared model.
    expect(declaredObjectModel(modelled)).toStrictEqual(PLANTED_RICH_MODEL);

    for (const id of Object.values(ids)) {
      const answer = answerOf(id);
      expect([id, Object.isFrozen(answer)]).toEqual([id, true]);
      expect(JSON.parse(JSON.stringify(answer))).toStrictEqual(answer);
      expect([
        id,
        STATEMENTS.filter((statement) => shouldRefreshSchema(statement, answer.schemaRefreshPattern)),
      ]).toEqual([id, []]);
    }
  });

  test("a record that declares each capability answers it, and one that declares none answers what its absence reads as", () => {
    const declaring = plantedSqlEngine({ edit: declaringEach, editManifest: offeringMaintenance });
    const plain = plantedSqlEngine();
    const absent = {
      queryLanguage: "sql",
      supportsExplain: false,
      ...NOT_OFFERED,
      ...NO_REFRESH,
      ...NO_CALLS,
    };
    expect(declaring.capabilities).toStrictEqual({
      ...absent,
      supportsMaintenance: true,
      maintenanceOperations: ["compact", "kill"],
      maintenanceOperationSpecs: PLANTED_MAINTENANCE_SPECS,
      createTable: {
        autoIncrement: { clause: "ACME_SERIAL PRIMARY KEY" },
        columnConstraints: true,
        keyType: "ACME_INT",
        types: ["ACME_INT", "ACME_TEXT", "ACME_DECIMAL(12, 2)"],
      },
      supportsInlineRowEdit: true,
      supportsTestDataGeneration: true,
      schemaRefreshPattern: PLANTED_REFRESH,
      declaresForeignKeys: false,
    } as ProviderCapabilities);
    // A reviewed SQL engine is served its SQL text, so Format is left to the tab's language; a declaration stating no
    // maintenance offers none.
    expect(plain.capabilities).toStrictEqual({ ...absent, ...NO_MAINTENANCE } as ProviderCapabilities);
  });

  test("a package engine's Create Table form, inline row edit and test data are its declared forms, and none where it states none", () => {
    const answerOf = (edit: (engine: EditableEngine) => void) => plantedSqlEngine({ edit }).capabilities;
    const sequenced = answerOf(
      withWritingForms({
        createTable: {
          ...PLANTED_CREATE_TABLE_FORM,
          autoIncrement: { clause: "ACME_SERIAL PRIMARY KEY", sequence: true },
        },
        inlineRowEdit: "offered",
        testData: "not-offered",
      }),
    );
    expect(sequenced.createTable?.autoIncrement).toStrictEqual({ clause: "ACME_SERIAL PRIMARY KEY", sequence: true });
    expect([sequenced.supportsInlineRowEdit, sequenced.supportsTestDataGeneration]).toEqual([true, false]);
    // A form that leaves its auto-increment key out offers none, and two offers withheld answer false.
    const keyless = answerOf(
      withWritingForms({
        createTable: {
          keyType: PLANTED_CREATE_TABLE_FORM.keyType,
          types: PLANTED_CREATE_TABLE_FORM.types,
          columnConstraints: true,
        },
        inlineRowEdit: "not-offered",
        testData: "offered",
      }),
    );
    expect(keyless.createTable).toStrictEqual({
      columnConstraints: true,
      keyType: "ACME_INT",
      types: ["ACME_INT", "ACME_TEXT", "ACME_DECIMAL(12, 2)"],
    });
    expect([keyless.supportsInlineRowEdit, keyless.supportsTestDataGeneration]).toEqual([false, true]);
    // Forms that leave the Create Table form out, no forms, and no SQL writing at all: no Create action and neither offer.
    const formless = answerOf(withWritingForms({ inlineRowEdit: "offered", testData: "offered" }));
    expect(Object.hasOwn(formless, "createTable")).toBe(false);
    for (const answer of [
      plantedSqlEngine().capabilities,
      plantedAnswer(plantedCapabilitiesCatalog(), "acmecapsnosql"),
    ]) {
      for (const member of ["createTable", "supportsInlineRowEdit", "supportsTestDataGeneration"] as const) {
        expect([member, Object.hasOwn(answer, member)]).toEqual([member, false]);
      }
    }
  });

  test("an engine on the standard writing states no writing form", () => {
    // The standard writing has no partial form, so it states no forms: no Create action and neither offer.
    const standard = plantedSqlEngine({
      edit: (engine) => ((engine as Record<string, unknown>).sqlWriting = "standard"),
    });
    expect(standard.engine.client.sqlWriting).toBe("standard");
    for (const member of ["createTable", "maxIdentifierBytes", "supportsInlineRowEdit", "supportsTestDataGeneration"]) {
      expect([member, Object.hasOwn(standard.capabilities, member)]).toEqual([member, false]);
    }
  });

  test("forms that state no Create Table form offer none, and a form that leaves its auto-increment and column constraints out offers neither", () => {
    // A form and its two members an engine does not have are left out (#3252); the composition writes their none.
    const answerOf = (edit: (engine: EditableEngine) => void) => plantedSqlEngine({ edit }).capabilities;
    const formless = answerOf(withWritingForms({ inlineRowEdit: "offered", testData: "not-offered" }));
    expect(Object.hasOwn(formless, "createTable")).toBe(false);
    expect([formless.supportsInlineRowEdit, formless.supportsTestDataGeneration]).toEqual([true, false]);
    const { keyType, types } = PLANTED_CREATE_TABLE_FORM;
    const plain = answerOf(
      withWritingForms({ createTable: { keyType, types }, inlineRowEdit: "offered", testData: "offered" }),
    );
    expect(plain.createTable).toStrictEqual({
      columnConstraints: false,
      keyType: "ACME_INT",
      types: ["ACME_INT", "ACME_TEXT", "ACME_DECIMAL(12, 2)"],
    });
  });

  test("a Create Table form's identifier byte bound is composed as maxIdentifierBytes, and none where the form leaves it out", () => {
    const answerOf = (edit: (engine: EditableEngine) => void) => plantedSqlEngine({ edit }).capabilities;
    const bounded = answerOf(
      withWritingForms({
        createTable: { ...PLANTED_CREATE_TABLE_FORM, maxIdentifierBytes: 40 },
        inlineRowEdit: "offered",
        testData: "offered",
      }),
    );
    expect(bounded.maxIdentifierBytes).toBe(40);
    // The bound is a capability of its own, never a member of the form Studio's Create Table spec carries.
    expect(Object.hasOwn(bounded.createTable ?? {}, "maxIdentifierBytes")).toBe(false);
    const unbounded = answerOf(
      withWritingForms({ createTable: PLANTED_CREATE_TABLE_FORM, inlineRowEdit: "offered", testData: "offered" }),
    );
    expect(Object.hasOwn(unbounded, "maxIdentifierBytes")).toBe(false);
  });

  test("a package engine's object tree is re-read after the statements its declared pattern matches, in any case, and after none where it states none", () => {
    const declaring = plantedSqlEngine({ edit: withSchemaRefresh(PLANTED_REFRESH) });
    expect(declaring.record.schemaRefreshPattern).toBe(PLANTED_REFRESH);
    const pattern = declaring.capabilities.schemaRefreshPattern;
    expect(pattern).toBe(PLANTED_REFRESH);
    for (const statement of ["CREATE ACME t", "drop acme t", "  Create  Acme x"]) {
      expect([statement, shouldRefreshSchema(statement, pattern)]).toEqual([statement, true]);
    }
    for (const statement of ["CREATE TABLE t", "SELECT 1", "ACME"]) {
      expect([statement, shouldRefreshSchema(statement, pattern)]).toEqual([statement, false]);
    }
    const none = plantedSqlEngine();
    expect(none.record.schemaRefreshPattern).toBeNull();
    expect(none.capabilities.schemaRefreshPattern).toBe("(?!)");
  });

  test("a record whose editor states implicit commit statements answers them and their exceptions as capabilities", () => {
    const statements = ["CREATE", "ALTER", "PREPARE TRANSACTION"];
    const exceptions = ["CREATE TEMPORARY"];
    const declaring = plantedSqlEngine({
      edit: (engine) => {
        engine.editor.implicitCommit = { statements, exceptions };
      },
    });
    expect(declaring.record.implicitCommit).toEqual({ statements, exceptions });
    const { capabilities } = declaring;
    expect(capabilities.implicitCommitStatements).toEqual(statements);
    expect(capabilities.implicitCommitExceptions).toEqual(exceptions);
    // SANDBOX reads the two lists as they are answered: a declared statement is refused, a declared exception runs.
    const grammar = declaring.record.statementGrammar;
    if (grammar === null) throw new Error("the planted record states no grammar");
    const refusalOf = (sql: string) =>
      sandboxRefusal(sql, grammar, capabilities.implicitCommitStatements, capabilities.implicitCommitExceptions);
    expect(refusalOf("CREATE TABLE t (a int)")).toContain("SANDBOX cannot run CREATE");
    expect(refusalOf("CREATE TEMPORARY TABLE t (a int)")).toBeUndefined();
    expect(refusalOf("PREPARE TRANSACTION 'x'")).toContain("SANDBOX cannot run PREPARE TRANSACTION");
    // The answer holds no undefined member: it equals its own JSON round trip.
    expect(JSON.parse(JSON.stringify(capabilities))).toStrictEqual({ ...capabilities });
    // A record that states none answers neither member.
    const none = plantedSqlEngine();
    expect(none.record.implicitCommit).toBeNull();
    for (const member of ["implicitCommitStatements", "implicitCommitExceptions"] as const) {
      expect([member, Object.hasOwn(none.capabilities, member)]).toEqual([member, false]);
    }
  });

  test("an implicit commit that states no exception composes none", () => {
    // Absence is the exceptions list's only spelling of none (#3252): every statement the list names is refused.
    const statements = ["CREATE"];
    const declaring = plantedSqlEngine({
      edit: (engine) => {
        engine.editor.implicitCommit = { statements };
      },
    });
    const { capabilities } = declaring;
    expect(capabilities.implicitCommitStatements).toEqual(statements);
    expect(capabilities.implicitCommitExceptions).toEqual([]);
    const grammar = declaring.record.statementGrammar;
    if (grammar === null) throw new Error("the planted record states no grammar");
    expect(
      sandboxRefusal(
        "CREATE TEMPORARY TABLE t (a int)",
        grammar,
        capabilities.implicitCommitStatements,
        capabilities.implicitCommitExceptions,
      ),
    ).toContain("SANDBOX cannot run CREATE");
    // The answer holds no undefined member: it equals its own JSON round trip.
    expect(JSON.parse(JSON.stringify(capabilities))).toStrictEqual({ ...capabilities });
  });

  test("a record's stated SQL statement facts are composed as the quoting, the terminator, the preview window, the row bound and the count", () => {
    const stating = plantedSqlEngine({ edit: withSqlStatements(PLANTED_SQL_STATEMENTS) });
    const facts = stating.record.sqlStatements;
    if (facts === null || facts.previewTimeWindow === null) throw new Error("the planted record states no window");
    expect(facts).toEqual(PLANTED_SQL_STATEMENTS);
    const { capabilities } = stating;
    expect(capabilities.identifierQuoting).toBe("backtick-always");
    expect(capabilities.statementTerminator).toBe("none");
    expect(capabilities.selectRowBound).toBe("top");
    expect(capabilities.supportsConstantPredicate).toBe(false);
    expect(capabilities.supportsMultiRowInsert).toBe(false);
    expect(capabilities.countExpression).toBe("ACME_COUNT(*)");
    // The window as stated, frozen.
    expect(capabilities.previewTimeWindow).toEqual(PLANTED_WINDOW);
    expect(Object.isFrozen(capabilities.previewTimeWindow)).toBe(true);
    // The answer holds no undefined member: it equals its own JSON round trip.
    expect(JSON.parse(JSON.stringify(capabilities))).toEqual(capabilities);
    // A terminator of semicolon composes no member, its absence's reading; the words are no capability.
    const terminated = plantedSqlEngine({
      edit: withSqlStatements({
        ...PLANTED_SQL_STATEMENTS,
        terminator: "semicolon",
        previewTimeWindow: null,
        selectRowBound: "limit",
        constantPredicate: true,
        multiRowInsert: true,
        countExpression: "COUNT(*)",
      }),
    }).capabilities;
    expect(Object.hasOwn(terminated, "statementTerminator")).toBe(false);
    expect(Object.hasOwn(terminated, "selectRowBound")).toBe(false);
    expect(Object.hasOwn(terminated, "supportsConstantPredicate")).toBe(false);
    expect(Object.hasOwn(terminated, "supportsMultiRowInsert")).toBe(false);
    expect(Object.hasOwn(terminated, "previewTimeWindow")).toBe(false);
    expect(Object.hasOwn(terminated, "countExpression")).toBe(false);
    expect(terminated.identifierQuoting).toBe("backtick-always");
    // A FETCH FIRST row bound composes as the member it states.
    const fetchFirst = plantedSqlEngine({
      edit: withSqlStatements({ ...PLANTED_SQL_STATEMENTS, selectRowBound: "fetch-first" }),
    }).capabilities;
    expect(fetchFirst.selectRowBound).toBe("fetch-first");
    expect(Object.values(terminated)).not.toContain(PLANTED_SQL_STATEMENTS.writtenIn);
    // Every other member is the answer of the same engine stating none.
    const none = plantedSqlEngine().capabilities;
    const composed = new Set([
      "identifierQuoting",
      "statementTerminator",
      "previewTimeWindow",
      "selectRowBound",
      "supportsConstantPredicate",
      "supportsMultiRowInsert",
      "countExpression",
    ]);
    const rest = (answer: ProviderCapabilities) =>
      Object.fromEntries(Object.entries(answer).filter(([member]) => !composed.has(member)));
    expect(rest(capabilities)).toEqual(rest(none));
  });

  test("a preview window stating no examples composes an empty list", () => {
    const { column, since, note } = PLANTED_WINDOW;
    const capabilities = plantedSqlEngine({
      edit: withSqlStatements({ ...PLANTED_SQL_STATEMENTS, previewTimeWindow: { column, since, note } }),
    }).capabilities;
    expect(capabilities.previewTimeWindow).toEqual({ column, since, note, examples: [] });
    expect(Object.isFrozen(capabilities.previewTimeWindow)).toBe(true);
  });

  test("statement facts stating no multi-row INSERT answer supportsMultiRowInsert false", () => {
    const single = plantedSqlEngine({
      edit: withSqlStatements({ ...PLANTED_SQL_STATEMENTS, constantPredicate: true, multiRowInsert: false }),
    }).capabilities;
    expect(single.supportsMultiRowInsert).toBe(false);
    expect(Object.hasOwn(single, "supportsConstantPredicate")).toBe(false);
    const bare = plantedSqlEngine({
      edit: withSqlStatements({ ...PLANTED_SQL_STATEMENTS, constantPredicate: false, multiRowInsert: true }),
    }).capabilities;
    expect(bare.supportsConstantPredicate).toBe(false);
    expect(Object.hasOwn(bare, "supportsMultiRowInsert")).toBe(false);
  });

  test("a record stating no SQL statement facts composes none of their members", () => {
    const none = plantedSqlEngine();
    expect(none.record.sqlStatements).toBeNull();
    for (const member of [
      "identifierQuoting",
      "statementTerminator",
      "previewTimeWindow",
      "selectRowBound",
      "supportsConstantPredicate",
      "supportsMultiRowInsert",
    ]) {
      expect([member, Object.hasOwn(none.capabilities, member)]).toEqual([member, false]);
    }
  });

  test("a package engine's foreign key claim is its declared model's, and absent where its model states none", () => {
    const claiming = (members: Record<string, unknown>) =>
      plantedSqlEngine({
        edit: (engine) => {
          engine.objects = claimingModel(members);
        },
      }).capabilities;
    expect(claiming({ declaresForeignKeys: false }).declaresForeignKeys).toBe(false);
    expect(claiming({ declaresForeignKeys: true }).declaresForeignKeys).toBe(true);
    expect(Object.hasOwn(claiming({}), "declaresForeignKeys")).toBe(false);
    expect(Object.hasOwn(plantedSqlEngine().capabilities, "declaresForeignKeys")).toBe(false);
    // The legacy projection reads the model back without the claim, which stays a legacy provider's.
    expect(declaredObjectModel(claiming({ declaresForeignKeys: false }))).toStrictEqual(PLANTED_BARE_MODEL);
  });

  // `engines[].objects.maskedNameKinds` at its none, left out, masks no kind's names, the permissive claim.
  test("a model that masks a kind's names declares machine redaction for it, and one that masks none declares none", () => {
    const catalog = plantedCapabilitiesCatalog();
    const answerOf = (id: string) => {
      const planted = plantedRecord(catalog, id);
      return recordCapabilities(planted, declaredSessionModel(planted), servedPackage(planted).session);
    };
    expect(PLANTED_RICH_MODEL.maskedNameKinds).toEqual(["recipe"]);
    expect(answerOf(PLANTED_CAPABILITY_ENGINES.modelled).machineRedaction).toEqual({ maskedNameKinds: ["recipe"] });
    expect(Object.hasOwn(PLANTED_BARE_MODEL, "maskedNameKinds")).toBe(false);
    expect(Object.hasOwn(answerOf(PLANTED_CAPABILITY_ENGINES.bare), "machineRedaction")).toBe(false);
  });

  test("a package engine's maintenance controls are its session's declared maintenance, offered only where its package offers the run", () => {
    const catalog = plantedCapabilitiesCatalog();
    const planted = plantedRecord(catalog, PLANTED_CAPABILITY_ENGINES.maintained);
    const answer = plantedAnswer(catalog, PLANTED_CAPABILITY_ENGINES.maintained);
    expect(answer.supportsMaintenance).toBe(true);
    expect(answer.maintenanceOperations).toEqual(["compact", "kill"]);
    expect(answer.maintenanceOperationSpecs).toStrictEqual(PLANTED_MAINTENANCE_SPECS);
    // The browser's controls read the answer as the declared specs place them.
    const { label, title, description } = PLANTED_MAINTENANCE_SPECS.compact;
    expect(maintenanceControl(answer, "compact", "global")).toEqual({ offered: true, label, title, description });
    expect(declaredEntityOperations(answer)).toEqual([{ type: "compact", label: "Compact Acme shelf" }]);
    expect(offersSessionTermination(answer)).toBe(true);

    // The same maintenance under a run the session does not offer, and a session that lists none, offer nothing.
    const session = servedPackage(planted).session;
    const unrun = recordCapabilities(planted, declaredSessionModel(planted), {
      calls: { ...session.calls, maintenance: { ...session.calls.maintenance, run: "not-offered" } },
      maintenance: session.maintenance,
    });
    const unlisted = recordCapabilities(planted, declaredSessionModel(planted), {
      calls: session.calls,
      maintenance: { maintenance: [], maintenanceSpecs: [] },
    });
    for (const none of [unrun, unlisted]) {
      expect(none.supportsMaintenance).toBe(false);
      expect(none.maintenanceOperations).toEqual([]);
      expect(Object.hasOwn(none, "maintenanceOperationSpecs")).toBe(false);
      expect(offersSessionTermination(none)).toBe(false);
      expect(declaredEntityOperations(none)).toEqual([]);
      expect(maintenanceControl(none, "compact", "global")).toEqual({ offered: false });
    }
  });

  test("an SQL record withholds Format exactly where the browser is served none of its SQL text, and a record of another query language leaves it to the tab's language", () => {
    const reviewed = plantedSqlEngine();
    const unreviewed = plantedSqlEngine({ reviewed: false });
    expect(Object.hasOwn(reviewed.capabilities, "supportsSqlFormat")).toBe(false);
    expect(unreviewed.capabilities.supportsSqlFormat).toBe(false);
    const catalog = plantedCapabilitiesCatalog();
    // An SQL record stating no SQL text, and a JSON record.
    expect(plantedRecord(catalog, PLANTED_CAPABILITY_ENGINES.nosql).sqlText).toBeNull();
    expect(plantedAnswer(catalog, PLANTED_CAPABILITY_ENGINES.nosql).supportsSqlFormat).toBe(false);
    const json = plantedAnswer(catalog, PLANTED_CAPABILITY_ENGINES.dialect);
    expect(json.queryLanguage).toBe("json");
    expect(Object.hasOwn(json, "supportsSqlFormat")).toBe(false);
  });

  test("a package record offers Load More exactly where it states the paging Studio writes", () => {
    const paged = plantedSqlEngine({ edit: withHostPaging() });
    const unreviewed = plantedSqlEngine({ edit: withHostPaging(), reviewed: false });
    const unpaged = plantedSqlEngine();

    expect(paged.record.paging).not.toBeNull();
    expect(paged.capabilities.supportsResultPagination).toBe(true);
    // The member is the only one host paging adds: every other member is the unpaged engine's.
    expect(paged.capabilities).toStrictEqual({ ...unpaged.capabilities, supportsResultPagination: true });
    for (const planted of [unreviewed, unpaged]) {
      expect(planted.record.paging).toBeNull();
      expect(Object.hasOwn(planted.capabilities, "supportsResultPagination")).toBe(false);
    }
  });

  test("a limit clause offers no next page", () => {
    const limited = plantedSqlEngine({
      edit: (engine) => {
        engine.sqlText.paging = { clause: "limit" };
      },
    });
    const unpaged = plantedSqlEngine();

    expect(limited.record.paging?.clause).toBe("limit");
    // Studio writes only the first page, so the grid offers no Load More: every member is the unpaged engine's.
    expect(Object.hasOwn(limited.capabilities, "supportsResultPagination")).toBe(false);
    expect(limited.capabilities).toStrictEqual(unpaged.capabilities);
  });

  test("a package record whose console execute honours offset offers Load More though it states no paging, since its session applies the page and the route offers the next one", () => {
    // An engine whose execute honours `honours`, composed as the server composes it.
    const honouring = (honours: readonly string[]) => {
      const id = plantedEngineId();
      const raw = rawManifest(id);
      ((raw.calls as Record<string, Record<string, unknown>>).console as Record<string, unknown>).execute = {
        honours: [...honours],
      };
      const verdict = VALIDATOR.validate(raw);
      if (!verdict.admitted) throw new Error(`the manifest of ${id} is refused: ${JSON.stringify(verdict.refusals)}`);
      const pkg = admittedFor(`acme-caps-offset-${randomUUID()}`, verdict.manifest);
      const served = composeServerCatalog([pkg], [], STUDIO_GRANT_REGISTER).engines.get(id) as EngineRecord;
      return {
        record: served,
        capabilities: recordCapabilities(served, declaredSessionModel(served), servedPackage(served).session),
      };
    };
    const paging = honouring(["offset", "readOnly"]);
    const plain = honouring(["readOnly"]);

    expect(paging.record.paging).toBeNull();
    expect(servedPackage(paging.record).session.calls.console.execute.honours).toContain("offset");
    expect(paging.capabilities.supportsResultPagination).toBe(true);
    // The member is the only one the offset adds: every other member is the engine's that honours none.
    expect(paging.capabilities).toStrictEqual({ ...plain.capabilities, supportsResultPagination: true });
    expect(Object.hasOwn(plain.capabilities, "supportsResultPagination")).toBe(false);
  });

  test("a package record explains exactly where its record offers a plan, in the format it declares", () => {
    const planned = plantedSqlEngine({ edit: withPlan() });
    const unreviewed = plantedSqlEngine({ edit: withPlan(), reviewed: false });
    const unplanned = plantedSqlEngine();

    expect(planned.record.offers.explain).toBe(true);
    // The two members are the only ones the plan adds: every other member is the unplanned engine's.
    expect(planned.capabilities).toStrictEqual({
      ...unplanned.capabilities,
      supportsExplain: true,
      explainFormat: ownLanguagePlanFormat(),
    });
    for (const planted of [unreviewed, unplanned]) {
      expect(planted.record.offers.explain).toBe(false);
      expect(planted.capabilities.supportsExplain).toBe(false);
      expect(Object.hasOwn(planted.capabilities, "explainFormat")).toBe(false);
    }
  });

  test("a connection's explain format is text", () => {
    const planned = plantedSqlEngine({ edit: withPlan() });
    // A name no table of Studio's holds: the format is the package's own name, answered as it is stated.
    const stated = `acme-plan-${randomUUID().slice(0, 8)}`;
    const record: EngineRecord = {
      ...planned.record,
      client: { ...planned.record.client, editor: { ...planned.record.client.editor, explainFormat: stated } },
    };
    expect(recordExplainSupport(record)).toStrictEqual({ supportsExplain: true, explainFormat: stated });
    expect(composedCapabilities(record)).toStrictEqual({
      ...planned.capabilities,
      explainFormat: stated,
    });
    expect(sessionExplainSupport(planned.record, { explainFormat: stated })).toStrictEqual({
      supportsExplain: true,
      explainFormat: stated,
    });
  });

  test("a package engine whose declared model states no object kinds gets capabilities with no objectKinds member, its absence reading as no kinds", () => {
    const planted = plantedRecord(plantedCapabilitiesCatalog(), PLANTED_CAPABILITY_ENGINES.bare);
    // The SDK admits the model, and the session declares it: the model is stated, not absent.
    const declared = declaredSessionModel(planted);
    expect(declared).toStrictEqual(composeObjectModel(PLANTED_BARE_MODEL));
    expect(declared?.objectKinds).toEqual([]);
    const answer = recordCapabilities(planted, declared, servedPackage(planted).session);
    expect(Object.hasOwn(answer, "objectKinds")).toBe(false);
    expect(answer).toStrictEqual({
      queryLanguage: "sql",
      supportsExplain: false,
      ...NOT_OFFERED,
      ...NO_REFRESH,
      ...NO_FORMAT,
      ...NO_MAINTENANCE,
      ...NO_CONSOLE_CALLS,
    } as ProviderCapabilities);
    // The capability form reads back as the declared model.
    expect(declaredObjectModel(answer)).toStrictEqual(PLANTED_BARE_MODEL);
  });

  test("a record's own query dialect is answered as the name its entry states", () => {
    const catalog = plantedCapabilitiesCatalog();
    const planted = plantedRecord(catalog, PLANTED_CAPABILITY_ENGINES.dialect);
    // Generated, of the dialect's form, so it is no engine id and no dialect Studio's catalog states.
    const own = `x${crypto.randomUUID().replaceAll("-", "").slice(0, 24)}`;
    const record: EngineRecord = {
      ...planted,
      client: { ...planted.client, editor: { ...planted.client.editor, queryDialect: own } },
    };

    const answer = recordCapabilities(record, declaredSessionModel(record), servedPackage(record).session);
    expect(answer.queryDialect as string | undefined).toBe(own);
    expect(JSON.parse(JSON.stringify(answer))).toStrictEqual(answer);
  });

  test("a record whose query language Studio does not hold, or whose model states more container levels than the tree draws, is refused by name as a host defect", () => {
    const catalog = plantedCapabilitiesCatalog();
    const plain = plantedRecord(catalog, PLANTED_CAPABILITY_ENGINES.plain);
    const plainSession = servedPackage(plain).session;
    const withEditor = (change: Partial<EngineRecord["client"]["editor"]>): EngineRecord => ({
      ...plain,
      client: { ...plain.client, editor: { ...plain.client.editor, ...change } },
    });
    // The record as it stands composes: each refusal below is the one fact changed.
    expect(recordCapabilities(plain, null, plainSession).queryLanguage).toBe("sql");
    expect(() => recordCapabilities(withEditor({ queryLanguage: "acmenolanguage" }), null, plainSession)).toThrow(
      'The engine "acmecapsplain" declares the query language "acmenolanguage", which LibreDB Studio holds no tab type for and admission refuses: a host defect.',
    );
    const level = { id: "schema", label: "Acme level", labelPlural: "Acme levels" } as const;
    const threeLevels = { ...PLANTED_RICH_MODEL, containerLevels: [level, level, level] };
    expect(() => recordCapabilities(plain, composeObjectModel(threeLevels), plainSession)).toThrow(
      'The engine "acmecapsplain" declares 3 container levels, more than the 2 LibreDB Studio\'s object tree draws, which admission refuses: a host defect.',
    );
    // A stated Create Table form listing no column type, which admission refuses (minItems 1), is refused by name
    // rather than answered as no form.
    const forming = plantedSqlEngine({ edit: withWritingForms() });
    const writing = forming.record.client.sqlWriting;
    if (
      writing === undefined ||
      writing === null ||
      writing === "standard" ||
      writing.forms === undefined ||
      writing.forms.createTable === undefined
    ) {
      throw new Error("the planted engine states a Create Table form");
    }
    const typeless: EngineRecord = {
      ...forming.record,
      client: {
        ...forming.record.client,
        sqlWriting: {
          ...writing,
          forms: { ...writing.forms, createTable: { ...writing.forms.createTable, types: [] as never } },
        },
      },
    };
    expect(() => recordCapabilities(typeless, null, servedPackage(typeless).session)).toThrow(
      `The engine ${JSON.stringify(typeless.id)} declares a Create Table form listing no column type, which admission refuses: a host defect.`,
    );
  });

  test("a package engine's cancel, transaction and object tree offers are its session's declared calls", () => {
    const catalog = plantedCapabilitiesCatalog();
    const ids = PLANTED_CAPABILITY_ENGINES;
    const base = {
      queryLanguage: "sql",
      supportsExplain: false,
      ...NOT_OFFERED,
      ...NO_REFRESH,
      ...NO_FORMAT,
      ...NO_MAINTENANCE,
      supportsObjectTree: false,
    };
    expect(plantedAnswer(catalog, ids.cancel)).toStrictEqual({
      ...base,
      supportsQueryCancel: true,
      supportsTransactions: false,
    } as ProviderCapabilities);
    expect(plantedAnswer(catalog, ids.transaction)).toStrictEqual({
      ...base,
      supportsQueryCancel: false,
      supportsTransactions: true,
    } as ProviderCapabilities);
    expect(plantedAnswer(catalog, ids.console)).toStrictEqual({
      ...base,
      supportsQueryCancel: true,
      supportsTransactions: true,
    } as ProviderCapabilities);
    // A session that offers object source and no tree: the tree is withheld, and its model members are still composed,
    // the one model provider-meta's body states.
    const noTree = plantedAnswer(catalog, ids.noTree);
    expect(noTree).toStrictEqual({
      ...base,
      supportsQueryCancel: false,
      supportsTransactions: false,
      containerLevels: [{ id: "schema", label: "Acme folder", labelPlural: "Acme folders" }],
      objectKinds: [
        {
          id: "item",
          role: "relation",
          label: "Acme item",
          labelPlural: "Acme items",
          hasColumns: true,
          acceptsRowWrites: true,
        },
      ],
    } as ProviderCapabilities);
    expect(declaredObjectModel(noTree)).toStrictEqual(PLANTED_TREE_MODEL);
    // The same engine's answer differs by its calls alone: the tree, once offered, is not withheld.
    const planted = plantedRecord(catalog, ids.noTree);
    const { calls: offered, maintenance: declaredMaintenance } = servedPackage(planted).session;
    const treeOffered = {
      calls: { ...offered, objects: { ...offered.objects, tree: "offered" as const } },
      maintenance: declaredMaintenance,
    };
    expect(
      Object.hasOwn(recordCapabilities(planted, declaredSessionModel(planted), treeOffered), "supportsObjectTree"),
    ).toBe(false);
  });

  test("an opened session answers its cancel offer and its blocking claim, and nothing else", () => {
    const engine = plantedRecord(plantedCapabilitiesCatalog(), PLANTED_CAPABILITY_ENGINES.cancel);
    const declared = servedPackage(engine).session.calls;
    const withdrawn = sessionCalls(declared, { calls: { console: { cancel: "not-offered" } } });
    const cases: [Parameters<typeof sessionRunControls>[0], ReturnType<typeof sessionRunControls>][] = [
      [{ calls: sessionCalls(declared, undefined) }, { supportsQueryCancel: true }],
      [{ calls: withdrawn }, { supportsQueryCancel: false }],
      [
        { calls: withdrawn, runsStatementsOnHostThread: true },
        { supportsQueryCancel: false, blocksServerWhileRunning: true },
      ],
      [
        { calls: sessionCalls(declared, undefined), runsStatementsOnHostThread: true },
        { supportsQueryCancel: true, blocksServerWhileRunning: true },
      ],
    ];
    for (const [session, expected] of cases) {
      const answer = sessionRunControls(session, engine);
      expect(answer).toStrictEqual(expected);
      expect(JSON.parse(JSON.stringify(answer))).toStrictEqual(answer);
    }
  });

  test("an opened session answers the explain format its open stated over the record's, or withdraws Explain", () => {
    const [declaredFormat, alternative] = EXPLAIN_FORMATS.filter(
      (name) => getExplainStrategy(name)?.planByRequest !== true,
    );
    if (declaredFormat === undefined || alternative === undefined)
      throw new Error("Studio holds fewer than two formats");
    const alternatives = (engine: EditableEngine) => {
      withPlan(declaredFormat)(engine);
      (engine.editor as Record<string, unknown>).explainFormatAlternatives = [alternative];
    };
    const planned = plantedSqlEngine({ edit: alternatives });
    const unreviewed = plantedSqlEngine({ edit: alternatives, reviewed: false });
    const session = servedPackage(planned.record).session;
    const { calls } = session;

    expect(session.explainFormats).toEqual([declaredFormat, alternative]);
    expect(sessionExplainSupport(planned.record, {})).toStrictEqual(recordExplainSupport(planned.record));
    expect(sessionExplainSupport(planned.record, { explainFormat: alternative })).toStrictEqual({
      supportsExplain: true,
      explainFormat: alternative,
    });
    expect(sessionExplainSupport(planned.record, { explainFormat: null })).toStrictEqual({ supportsExplain: false });
    // A record Studio offers no plan is offered none by what its session states.
    expect(sessionExplainSupport(unreviewed.record, { explainFormat: declaredFormat })).toStrictEqual({
      supportsExplain: false,
    });

    const measured = sessionRunControls({ calls, explainFormat: alternative }, planned.record);
    expect(measured).toStrictEqual({
      supportsQueryCancel: calls.console.cancel === "offered",
      supportsExplain: true,
      explainFormat: alternative,
    });
    expect(Object.hasOwn(sessionRunControls({ calls }, planned.record), "supportsExplain")).toBe(false);
    expect(withSessionRunControls(planned.capabilities, measured)).toStrictEqual({
      ...planned.capabilities,
      explainFormat: alternative,
    });
    const withdrawn = withSessionRunControls(
      planned.capabilities,
      sessionRunControls({ calls, explainFormat: null }, planned.record),
    );
    expect(withdrawn.supportsExplain).toBe(false);
    expect(Object.hasOwn(withdrawn, "explainFormat")).toBe(false);
    expect(JSON.parse(JSON.stringify(withdrawn))).toStrictEqual(withdrawn);
  });

  test("a package engine's key scan shape reaches provider-meta", () => {
    const catalog = plantedCapabilitiesCatalog();
    const planted = plantedRecord(catalog, PLANTED_CAPABILITY_ENGINES.noTree);
    const declared = servedPackage(planted).session;
    const walkingCalls: ComposedCalls = {
      ...declared.calls,
      objects: { ...declared.calls.objects, keyScan: "offered" },
    };
    const walking: SessionDeclaration = { calls: walkingCalls, maintenance: declared.maintenance };
    const shape = {
      defaultCount: 1_000,
      maxCount: 10_000,
      separator: "/",
      cursor: "decimal",
      pattern: "prefix",
      totalScope: "none",
    } as const;

    const composed = recordCapabilities(
      planted,
      composeObjectModel({ ...PLANTED_TREE_MODEL, keyScan: shape }),
      walking,
    );
    expect(composed.keyScan).toStrictEqual({ ...shape });
    expect(Object.isFrozen(composed.keyScan)).toBe(true);
    // The member is the only one the shape changes, and a model that leaves the shape out composes none.
    const { keyScan: _shape, ...rest } = composed;
    expect(rest).toStrictEqual(recordCapabilities(planted, composeObjectModel(PLANTED_TREE_MODEL), walking));
    expect(Object.hasOwn(recordCapabilities(planted, composeObjectModel(PLANTED_TREE_MODEL), walking), "keyScan")).toBe(
      false,
    );
    // The legacy projection reads the model back without the walk, which stays its provider's.
    expect(declaredObjectModel(composed)).toStrictEqual(PLANTED_TREE_MODEL);
  });

  test("a key scan shape that states levels true is projected with an empty levels declaration, and one that states none with no levels member", () => {
    const shape = {
      defaultCount: 200,
      maxCount: 1_000,
      separator: "/",
      cursor: "opaque",
      pattern: "prefix",
      totalScope: "none",
    } as const;

    // A walk that also answers one level at a time reads as a legacy levels declaration with no root kind, so the Keys
    // panel asks it for levels exactly as it asks a legacy engine that declares them.
    const levelled = capabilityKeyScan({ ...shape, levels: true });
    expect(levelled).toStrictEqual({ ...shape, levels: {} });
    expect(Object.isFrozen(levelled)).toBe(true);
    expect(Object.isFrozen(levelled.levels)).toBe(true);
    // A walk of keys only has no levels member at all.
    expect(Object.hasOwn(capabilityKeyScan(shape), "levels")).toBe(false);
  });

  test("a key scan shape that states a numbered database is projected with that member, and one that states none without it", () => {
    const shape = {
      defaultCount: 50,
      maxCount: 500,
      separator: ":",
      cursor: "decimal",
      pattern: "glob",
      totalScope: "database",
    } as const;

    // The Keys panel draws its database picker from this member alone, so a walk that names no database is handed none.
    expect(capabilityKeyScan({ ...shape, database: "numbered" })).toStrictEqual({ ...shape, database: "numbered" });
    expect(Object.hasOwn(capabilityKeyScan(shape), "database")).toBe(false);
  });

  test("a key scan shape that names its level walk's root kind is projected as a levels declaration naming it", () => {
    const declared = { rootKind: "shelf" };
    const shape = {
      defaultCount: 200,
      maxCount: 1_000,
      separator: "/",
      cursor: "opaque",
      pattern: "prefix",
      totalScope: "none",
      levels: declared,
    } as const;

    // The legacy levels declaration naming the same kind, so the row actions offer Browse Keys on its rows.
    const rooted = capabilityKeyScan(shape);
    expect(rooted).toStrictEqual({ ...shape, levels: { rootKind: "shelf" } });
    expect(Object.isFrozen(rooted.levels)).toBe(true);
    // A new object, never the manifest's own.
    expect(rooted.levels).not.toBe(declared);
  });
});
