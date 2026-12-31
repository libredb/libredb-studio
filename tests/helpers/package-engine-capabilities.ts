/**
 * Planted provider package engines for the tests of the capabilities Studio composes for a package engine's record
 * (`recordCapabilities` in src/lib/db/client-capabilities.ts), which `POST /api/db/provider-meta` answers the browser.
 *
 * Every engine is built in memory through tests/helpers/package-catalog.ts, its id a neutral fixture id and every name
 * Studio must hold read at run time from Studio's own tables, so no engine id, driver or dialect name of Studio's is
 * written here:
 * - `acmecapsplain`: the SDK's minimal declaration, SQL with no dialect, no explain format and no object model;
 * - `acmecapsdialect`: a query dialect of its own (`plantedDialect`), written in the JSON editor language Studio holds
 *   of its own with Studio's facts for it, so the composition admits it, and an explain format of its own
 *   (`PLANTED_DIALECT_PLAN_FORMAT`);
 * - `acmecapsmodelled`: an object model stating two container levels, kinds with source, a group, row actions, a walk
 *   scope and a masked kind, and a query dialect of its own whose row names the request functions that write the row
 *   actions' requests, functions its package exports and no case calls;
 * - `acmecapstree`: an object model of one container level and one writable relation kind with columns, the one the
 *   component tests render;
 * - `acmecapsbare`: an object model stating no container level and no object kind, every member at its absence;
 * - `acmecapsmasked`: a masking exemption, requested by its declaration and granted by its register row;
 * - `acmecapsnosql`: no SQL text, SQL writing or migration DDL;
 * - `acmecapscancel`, `acmecapstx` and `acmecapsconsole`: the minimal declaration, its session offering console cancel,
 *   console transactions, or both;
 * - `acmecapsnotree`: the object model `acmecapstree` declares, its session offering object source and no object tree;
 * - `acmecapsmaint`: the maintenance `PLANTED_MAINTENANCE` states, its session offering the maintenance run.
 *
 * The session of `acmecapsmodelled`, `acmecapstree` and `acmecapsbare` offers the object tree and object source; every
 * other engine's session offers the calls the SDK's minimal manifest declares, no tree, no source, no cancel and no
 * transaction, but those its description above names.
 *
 * It imports none of the modules the component tests mock (`@/lib/auth`, `@/lib/storage`, the hooks), so a test that
 * mocks them may import it after its mocks.
 */
import { parseGrantRegister } from "@/lib/grant-register";
import type { ObjectModel, ProviderManifest } from "@libredb/provider-sdk/manifest";
import { recordCapabilities } from "@/lib/db/client-capabilities";
import { HELD_EDITOR_LANGUAGES } from "@/lib/db/held-editor-languages";
import { declaredSessionModel, type EngineRecord, type ServerCatalog, servedPackage } from "@/lib/db/server-catalog";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import type { ProviderCapabilities } from "@/lib/db/types";
import {
  admittedFor,
  admittedManifest,
  type EditableEngine,
  packageRow,
  plantedPlanFormat,
  rawManifest,
  VALIDATOR,
} from "./package-catalog";

/** The planted engines' ids. */
export const PLANTED_CAPABILITY_ENGINES = Object.freeze({
  plain: "acmecapsplain",
  dialect: "acmecapsdialect",
  modelled: "acmecapsmodelled",
  tree: "acmecapstree",
  bare: "acmecapsbare",
  masked: "acmecapsmasked",
  nosql: "acmecapsnosql",
  cancel: "acmecapscancel",
  transaction: "acmecapstx",
  console: "acmecapsconsole",
  noTree: "acmecapsnotree",
  maintained: "acmecapsmaint",
});

/**
 * The maintenance `acmecapsmaint` declares: an operation outside Studio's six, placed on a row and over the whole
 * database with its card's words, and the session termination, which its spec places nowhere.
 */
export const PLANTED_MAINTENANCE = Object.freeze({
  maintenance: Object.freeze(["compact", "kill"] as const),
  maintenanceSpecs: Object.freeze([
    Object.freeze({
      operation: "compact",
      label: "Compact Acme shelf",
      perEntity: true,
      global: true,
      title: "Compact every Acme shelf",
      description: "Rewrites each shelf without its gaps.",
      confirmation: null,
      preview: false,
      kinds: null,
    }),
    // Placed nowhere, with no card of its own: each member it has none of is left out.
    Object.freeze({
      operation: "kill",
      label: "End Acme session",
      confirmation: null,
      preview: false,
      kinds: null,
    }),
  ]),
});

/** The masking exemption `acmecapsmasked` requests and its register row grants. */
export const PLANTED_MASKING_EXEMPTION = Object.freeze({
  column: "^acme_id$",
  reason: "An opaque id no rule needs to mask.",
});

/** One object kind of a planted model, stating the members a kind must and those `members` name. */
function kindOf(id: string, role: string, members: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    role,
    label: `Acme ${id}`,
    labelPlural: `Acme ${id}s`,
    enumeratedBy: null,
    machineNames: null,
    ...members,
  };
}

/** An object model, every required member at the value its absence reads as but those `members` name. */
function modelOf(members: Record<string, unknown>): ObjectModel {
  return {
    containerLevels: [],
    containerPathShapes: "exact",
    containerNameSpelling: null,
    objectKinds: [],
    containersNameKinds: false,
    tablesAreDerivedGroupings: false,
    agentWalkScope: null,
    schemaDiffScope: null,
    ...members,
  } as ObjectModel;
}

/** The model `acmecapsmodelled` declares: two levels and a member of every kind the composer converts. */
export const PLANTED_RICH_MODEL: ObjectModel = modelOf({
  containerLevels: [
    { id: "catalog", label: "Acme vault", labelPlural: "Acme vaults" },
    { id: "schema", label: "Acme shelf", labelPlural: "Acme shelves" },
  ],
  containerPathShapes: "prefixes",
  containerNameSpelling: "engine",
  objectKinds: [
    kindOf("item", "relation", { hasColumns: true, acceptsRowWrites: true, childKinds: ["mark"] }),
    kindOf("mark", "attached", { attachedTo: "item", countIsListing: true }),
    kindOf("recipe", "routine", {
      sourceLanguage: "sql",
      acceptsSourceEdits: true,
      machineNames: "withheld",
      group: { id: "code", label: "Acme code" },
    }),
    kindOf("note", "config", {
      sourceLanguage: "json",
      hasContent: true,
      takesUpload: { maxBytes: 4096 },
      enumeratedBy: "key-browser",
    }),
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
  maskedNameKinds: ["recipe"],
});

/** The model `acmecapstree` declares: one folder level and one writable relation kind with columns. */
export const PLANTED_TREE_MODEL: ObjectModel = modelOf({
  containerLevels: [{ id: "schema", label: "Acme folder", labelPlural: "Acme folders" }],
  objectKinds: [kindOf("item", "relation", { hasColumns: true, acceptsRowWrites: true })],
});

/** The model `acmecapsbare` declares: no container level and no object kind, every member at its absence. */
export const PLANTED_BARE_MODEL: ObjectModel = modelOf({});

/**
 * The query dialect `acmecapsdialect` states as its own: its name, which no engine and no row of Studio's catalog
 * holds, and its row, offering code generation and the SQL export formats and nothing else. Studio's bundled catalog
 * states no query dialect since the last legacy engine that stated one moved into its provider package, so a planted
 * engine's dialect is read against the other packages stating it, never against a row of Studio's.
 */
export function plantedDialect() {
  return {
    name: "acmecapsjsonrows",
    row: {
      offersCodeGeneration: true,
    },
  } as const;
}

/** The explain format the planted dialect engine states, its own, generated at run time. */
export const PLANTED_DIALECT_PLAN_FORMAT = plantedPlanFormat();

/** `engine` stating `plantedDialect()` in the JSON editor language, with the facts Studio holds for that language. */
function withPlantedDialect(engine: EditableEngine): void {
  const { name, row } = plantedDialect();
  const language = HELD_EDITOR_LANGUAGES.json;
  engine.editor.dialect = { name, ...row };
  engine.editor.language = {
    queryLanguage: "json",
    monacoId: "json",
    accent: language.accent,
  };
  engine.editor.explainFormat = PLANTED_DIALECT_PLAN_FORMAT;
}

/** `engine` declaring `model`, a copy of it. */
const declaring = (model: ObjectModel) => (engine: EditableEngine) => {
  (engine as Record<string, unknown>).objects = structuredClone(model);
};

/**
 * The console, objects and maintenance calls a planted session declares, each member the minimal manifest's but those
 * named.
 */
interface PlantedCalls {
  readonly console?: Readonly<Record<string, string>>;
  readonly objects?: Readonly<Record<string, string>>;
  readonly maintenance?: Readonly<Record<string, string>>;
}

/**
 * The minimal manifest for engine `id`, declaring `model` where one is given and its engine changed by `edit`, its
 * package's console, objects and maintenance calls changed by `calls`, admitted by the host's validator.
 *
 * @throws {Error} Naming the first refusal, for a manifest the validator refuses.
 */
function callsManifest(
  id: string,
  calls: PlantedCalls,
  model?: ObjectModel,
  edit: (engine: EditableEngine) => void = () => undefined,
): ProviderManifest {
  const raw = rawManifest(id);
  if (model !== undefined) declaring(model)(raw.engines[0] as EditableEngine);
  edit(raw.engines[0] as EditableEngine);
  const declared = raw.calls as Record<string, Record<string, unknown>>;
  declared.console = { ...declared.console, ...calls.console };
  declared.objects = { ...declared.objects, ...calls.objects };
  declared.maintenance = { ...declared.maintenance, ...calls.maintenance };
  const verdict = VALIDATOR.validate(raw);
  if (!verdict.admitted) {
    throw new Error(`the fixture manifest of ${id} is refused: ${JSON.stringify(verdict.refusals.slice(0, 3))}`);
  }
  return verdict.manifest;
}

/** The names `acmecapsmodelled`'s dialect row states for its request functions, the row action's among them. */
const ROW_ACTION_REQUEST_FUNCTIONS = Object.freeze({
  table: "treeClickRequest",
  select: "generateQueryRequest",
  rowAction: "rowActionRequest",
});

/**
 * `engine` stating a query dialect of its own, `acmecapsrows`, that offers nothing and states no request templates,
 * whose row names `ROW_ACTION_REQUEST_FUNCTIONS`: an engine whose model declares row actions names the function that
 * writes their requests.
 */
function withRowActionDialect(engine: EditableEngine): void {
  engine.editor.dialect = {
    name: "acmecapsrows",
    withholdsSqlExport: true,
    requestFunctions: { ...ROW_ACTION_REQUEST_FUNCTIONS },
  };
}

/** `engine` stating the gate its uploads pass, which an engine whose model has a kind that takes a file must. */
function withUploadGate(engine: EditableEngine): void {
  const { writePaths } = engine.safeguards as { writePaths: Record<string, unknown> };
  writePaths.objectUpload = { reach: "gated", gate: { module: "src/upload.ts", symbol: "refuseWrite" } };
}

/** The function table of `acmecapsmodelled`'s package: the three request functions, each throwing if a case calls it. */
function rowActionFunctions(id: string) {
  const uncalled = () => {
    throw new Error("no case of the capability tests calls a request function");
  };
  return {
    [id]: Object.fromEntries(Object.values(ROW_ACTION_REQUEST_FUNCTIONS).map((name) => [name, uncalled])),
  };
}

/**
 * The minimal manifest for engine `id` declaring `model`, its package offering the object tree and object source calls
 * the model's kinds with source need, admitted by the host's validator; a model that declares row actions is stated
 * beside the dialect row that names their function (`withRowActionDialect`).
 */
function modelledManifest(id: string, model: ObjectModel): ProviderManifest {
  const takesUpload = model.objectKinds.some((kind) => kind.takesUpload !== undefined);
  const edit = (engine: EditableEngine): void => {
    if ((model.rowActions ?? []).length > 0) withRowActionDialect(engine);
    if (takesUpload) withUploadGate(engine);
  };
  // The validator holds the two together: a kind with content needs the call, and the call needs such a kind.
  const objects: Record<string, string> = { tree: "offered", source: "offered" };
  if (model.objectKinds.some((kind) => kind.hasContent)) objects.content = "offered";
  if (takesUpload) objects.upload = "offered";
  return callsManifest(id, { objects }, model, edit);
}

/** The catalog of the planted engines beside the legacy records, `acmecapsmasked` granted its exemption by its row. */
export function plantedCapabilitiesCatalog(): ServerCatalog {
  const ids = PLANTED_CAPABILITY_ENGINES;
  const masked = admittedFor(
    "acme-caps-masked",
    admittedManifest(ids.masked, (engine) => {
      engine.policy = { ...engine.policy, maskingExemptColumns: { ...PLANTED_MASKING_EXEMPTION } };
    }),
  );
  const admitted = [
    admittedFor("acme-caps-plain", admittedManifest(ids.plain)),
    admittedFor("acme-caps-dialect", admittedManifest(ids.dialect, withPlantedDialect)),
    admittedFor("acme-caps-modelled", modelledManifest(ids.modelled, PLANTED_RICH_MODEL), {
      functions: rowActionFunctions(ids.modelled),
    }),
    admittedFor("acme-caps-tree", modelledManifest(ids.tree, PLANTED_TREE_MODEL)),
    admittedFor("acme-caps-bare", modelledManifest(ids.bare, PLANTED_BARE_MODEL)),
    masked,
    admittedFor(
      "acme-caps-nosql",
      admittedManifest(ids.nosql, (engine) => {
        const members = engine as Record<string, unknown>;
        delete members.sqlText;
        delete members.sqlWriting;
        delete members.migrationDdl;
      }),
    ),
    admittedFor("acme-caps-cancel", callsManifest(ids.cancel, { console: { cancel: "offered" } })),
    admittedFor("acme-caps-tx", callsManifest(ids.transaction, { console: { transaction: "offered" } })),
    admittedFor(
      "acme-caps-console",
      callsManifest(ids.console, { console: { cancel: "offered", transaction: "offered" } }),
    ),
    admittedFor(
      "acme-caps-notree",
      callsManifest(ids.noTree, { objects: { tree: "not-offered", source: "offered" } }, PLANTED_TREE_MODEL),
    ),
    admittedFor(
      "acme-caps-maint",
      callsManifest(ids.maintained, { maintenance: { run: "offered" } }, undefined, (engine) => {
        engine.facets = { ...engine.facets, ...structuredClone(PLANTED_MAINTENANCE) };
      }),
    ),
  ];
  const register = parseGrantRegister(
    [packageRow(masked, ids.masked, { maskingExemptColumns: { ...PLANTED_MASKING_EXEMPTION } })],
    [],
  );
  return composeServerCatalog(admitted, [], register);
}

/** The record `catalog` holds of `id`. */
export function plantedRecord(catalog: ServerCatalog, id: string): EngineRecord {
  const record = catalog.engines.get(id);
  if (record === undefined) throw new Error(`the catalog holds no record of ${id}`);
  return record;
}

/**
 * The capabilities provider-meta answers the planted engine `id`, `acmecapstree` by default, as the browser reads them:
 * composed from its record, its declared session model and its session's declared calls, after a JSON round trip.
 */
export function packageEngineCapabilities(id: string = PLANTED_CAPABILITY_ENGINES.tree): ProviderCapabilities {
  const record = plantedRecord(plantedCapabilitiesCatalog(), id);
  const composed = recordCapabilities(record, declaredSessionModel(record), servedPackage(record).session);
  return JSON.parse(JSON.stringify(composed)) as ProviderCapabilities;
}
