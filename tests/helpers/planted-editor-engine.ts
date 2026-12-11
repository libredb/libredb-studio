/**
 * A browser's copy of a client catalog that serves one planted package engine whose editor facts are its own: a query
 * dialect of its own, its name generated at run time, so no dialect row of Studio's holds it, stating request templates
 * whose member names are generated at run time and the offers a case asks for; the json query language rendered in the
 * Monaco language, accent and console of the bundled engine that speaks json with no dialect, read at run time from the
 * bundled records, or, where a case asks, in a console or a tokenizer it states as data under a Monaco id of its own,
 * the tokenizer with a completion table beside it where a case asks; a commit keyword
 * and a consent deadline whose texts carry markers generated at run time; no SQL text, SQL writing or migration DDL;
 * where a case asks, an object model its session offers the object tree for; and, where a case asks, a statement
 * language declared as data and granted by a register row; and, where a case asks, request functions in place of the
 * templates, the two functions it hands exported in the package's table, and a third that writes its model's row
 * actions where the case hands one. No engine id, driver or dialect name of Studio's is written here.
 *
 * Built as ./planted-client-catalog builds its catalog: the server's composer over a package built in memory
 * (./package-catalog), read through `clientCatalogOf` and the canonical text parsed back. Kept apart from
 * ./engine-catalog, which every reader test imports, so those tests load no admission or composer.
 */
import { randomUUID } from "node:crypto";
import type { ProviderFunction } from "@libredb/provider-sdk/calls";
import type {
  ConsoleData,
  DialectRequests,
  EditorCompletion,
  EditorTokenizer,
  ObjectModel,
  ProviderManifest,
  StatementLanguageData,
} from "@libredb/provider-sdk/manifest";
import type { ClientCatalog, ClientEngine } from "@/lib/catalog/client-catalog";
import { clientCatalogOf } from "@/lib/catalog/client-catalog-of";
import { canonicalJsonText } from "@/lib/db/canonical-json";
import { parseGrantRegister } from "@libredb/grant-register";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { HELD_EDITOR_LANGUAGES } from "@/lib/db/held-editor-languages";
import type { EngineRecord, ServerCatalog } from "@/lib/db/server-catalog";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import type { ProviderCapabilities } from "@/lib/db/types";
import { agentRailOfRecords } from "./bundled-agent-registry";
import { composedCapabilities } from "./generator-engine";
import {
  ACME_LANGUAGE_DATA,
  admittedFor,
  declaredLanguageSha256,
  type EditableEngine,
  packageRow,
  rawManifest,
  VALIDATOR,
  withStatementLanguageData,
} from "./package-catalog";

/** The planted engine's id: a fixture id, never one the bundled catalog serves. */
export const PLANTED_EDITOR_ENGINE_ID = "acmeeditorjson";

/** The four offers of a dialect row, as its catalog entry composes them. */
export interface PlantedDialectOffers {
  readonly offersColumnProfiling: boolean;
  readonly offersCodeGeneration: boolean;
  readonly offersCountQuery: boolean;
  readonly offersSqlExport: boolean;
}

/** What a case changes of the planted engine. */
export interface PlantedEditorOptions {
  /** The row's offers; each one not named is withheld. */
  readonly offers?: Partial<PlantedDialectOffers>;
  /** Whether the row states request templates (the default), or states none. */
  readonly templates?: boolean;
  /** An object model the engine declares, its session offering the object tree and object source. */
  readonly model?: ObjectModel;
  /**
   * Whether the engine declares the statement language data `ACME_LANGUAGE_DATA` (a reader that names no operation and
   * decides alone), granted by a register row of its own; absent, it declares none and the composition reads Studio's
   * register. The register composed then grants only the planted package: the bundled records keep Studio's grants.
   */
  readonly grantedLanguage?: boolean;
  /** The statement language data a granted language states in place of `ACME_LANGUAGE_DATA`. */
  readonly languageData?: NonNullable<StatementLanguageData>;
  /**
   * The language digest the register row of a granted language states in place of the engine's own
   * (`declaredLanguageSha256`): a row that reviewed another language.
   */
  readonly grantedLanguageSha256?: string;
  /**
   * The functions that write the tree click's request (`table`) and Generate Query's (`select`): where given, the row
   * states no request templates and names these two, exported under `PLANTED_REQUEST_FUNCTIONS`' names; and, where
   * `rowAction` is given too, the function that writes the request of a row action the case's `model` declares, named
   * and exported as `PLANTED_ROW_ACTION_FUNCTION`; and, where `count` is given, the function that writes Generate Count
   * Query's request, named and exported as `PLANTED_COUNT_FUNCTION`, the row then offering the count; and, where
   * `insert` is given, the function that writes Generate Test Data's request, named and exported as
   * `PLANTED_INSERT_FUNCTION`.
   */
  readonly requests?: {
    readonly table: ProviderFunction;
    readonly select: ProviderFunction;
    readonly rowAction?: ProviderFunction;
    readonly count?: ProviderFunction;
    readonly insert?: ProviderFunction;
  };
  /**
   * A console the engine states as data, under its own Monaco id and accent, its language then a console; absent, the
   * engine renders in the bundled json engine's language.
   */
  readonly console?: { readonly monacoId: string; readonly accent: string; readonly consoleData: ConsoleData };
  /**
   * A tokenizer the engine states as data, under its own Monaco id and accent, its language then no console; absent,
   * the engine renders in the bundled json engine's language. A case states at most one of `console` and `tokenizer`.
   */
  readonly tokenizer?: { readonly monacoId: string; readonly accent: string; readonly tokenizerData: EditorTokenizer };
  /**
   * The completion table the engine states as data beside its `tokenizer`; its name lists' object kinds are kinds the
   * case's `model` declares.
   */
  readonly completion?: EditorCompletion;
}

/** The names the planted row states for its request functions, where a case hands it some. */
export const PLANTED_REQUEST_FUNCTIONS = Object.freeze({ table: "treeClickRequest", select: "generateQueryRequest" });

/** The name the planted row states for its row action function, where a case hands one. */
export const PLANTED_ROW_ACTION_FUNCTION = "rowActionRequest";

/** The name the planted row states for its count function, where a case hands one. */
export const PLANTED_COUNT_FUNCTION = "countRequest";

/** The name the planted row states for its Generate Test Data function, where a case hands one. */
export const PLANTED_INSERT_FUNCTION = "insertRequest";

/** One object kind of a planted model, `id` of `role`, with no columns, no source and nothing else. */
function plantedKind(id: string, role: "config" | "relation"): ObjectModel["objectKinds"][number] {
  return {
    id,
    role,
    label: `Acme ${id}`,
    labelPlural: `Acme ${id}s`,
    enumeratedBy: null,
    machineNames: null,
  };
}

/**
 * An object model declaring row actions, for a case that hands a row action function: one container level, a kind
 * `widgets` that declares two row actions, `inspect` from its menu and `trace`, which a row's activation runs, and a
 * kind `gadgets` that declares none. No kind or action of an engine of Studio's is named.
 */
export const PLANTED_ROW_ACTION_MODEL: ObjectModel = Object.freeze({
  containerLevels: [{ id: "schema", label: "Acme shelf", labelPlural: "Acme shelves" }],
  containerPathShapes: "exact",
  containerNameSpelling: null,
  objectKinds: [plantedKind("widgets", "config"), plantedKind("gadgets", "relation")],
  rowActions: [
    { id: "inspect", label: "Inspect", kinds: ["widgets"], activates: false },
    { id: "trace", label: "Trace", kinds: ["widgets"], activates: true },
  ],
  containersNameKinds: false,
  tablesAreDerivedGroupings: false,
  agentWalkScope: null,
  schemaDiffScope: null,
}) as ObjectModel;

/** A planted editor engine's catalog and the facts its declaration states, each read back by a test. */
export interface PlantedEditorEngine {
  /** The browser's copy: the bundled engines, then the planted one. */
  readonly catalog: ClientCatalog;
  /** The planted engine's entry in `catalog`. */
  readonly engine: ClientEngine;
  /** What provider-meta answers the planted engine: its record's composed capabilities. */
  readonly capabilities: ProviderCapabilities;
  readonly commitKeyword: string;
  readonly consentDeadline: { readonly chip: string; readonly sentence: string };
  /** The server's catalog the browser's copy was read from, and the planted engine's record in it. */
  readonly server: ServerCatalog;
  readonly record: EngineRecord;
}

/** A marker generated at run time, of the letters and digits a commit keyword may hold. */
function keywordMarker(): string {
  return `K${randomUUID().replaceAll("-", "")}`.slice(0, 32);
}

/** A name generated at run time, `prefix` then 24 hex characters: of a dialect's and a request member's form. */
function generatedName(prefix: string): string {
  return `${prefix}${randomUUID().replaceAll("-", "").slice(0, 24)}`;
}

/** Request templates whose object member and member names are generated at run time. */
function generatedTemplates(): NonNullable<DialectRequests> {
  const objectMember = generatedName("o");
  const from = generatedName("f");
  const limit = generatedName("l");
  return {
    table: {
      objectMember,
      members: [
        { name: from, value: "latest" },
        { name: limit, value: 50 },
      ],
    },
    select: {
      objectMember,
      members: [
        { name: from, value: "earliest" },
        { name: limit, value: 50 },
      ],
    },
  };
}

/**
 * The minimal manifest for engine `id`, changed by `edit`, declaring `model` with its package offering the object tree
 * and object source where one is given, admitted by the host's validator.
 *
 * @throws {Error} Naming the first refusal, for a manifest the validator refuses.
 */
function plantedManifest(id: string, edit: (engine: EditableEngine) => void, model?: ObjectModel): ProviderManifest {
  const raw = rawManifest(id);
  const declared = raw.engines[0] as EditableEngine;
  edit(declared);
  if (model !== undefined) {
    (declared as Record<string, unknown>).objects = structuredClone(model);
    const calls = raw.calls as Record<string, Record<string, unknown>>;
    calls.objects = { ...calls.objects, tree: "offered", source: "offered" };
  }
  const verdict = VALIDATOR.validate(raw);
  if (!verdict.admitted) {
    throw new Error(`the fixture manifest of ${id} is refused: ${JSON.stringify(verdict.refusals.slice(0, 3))}`);
  }
  return verdict.manifest;
}

/**
 * The planted engine's editor language: the console or tokenizer `options` states as data, or Monaco's `json` with the
 * facts Studio holds it with (`HELD_EDITOR_LANGUAGES`).
 *
 * @throws {Error} Where `options` states both a console and a tokenizer, or a completion table with no tokenizer,
 * which no case means.
 */
function plantedLanguage(options: PlantedEditorOptions): Record<string, unknown> {
  if (options.console !== undefined && options.tokenizer !== undefined) {
    throw new Error("a planted engine states a console or a tokenizer as data, not both");
  }
  if (options.completion !== undefined && options.tokenizer === undefined) {
    throw new Error("a planted engine states a completion table only beside a tokenizer");
  }
  if (options.console !== undefined) {
    return {
      queryLanguage: "json",
      monacoId: options.console.monacoId,
      accent: options.console.accent,
      consoleData: structuredClone(options.console.consoleData),
    };
  }
  if (options.tokenizer !== undefined) {
    return {
      queryLanguage: "json",
      monacoId: options.tokenizer.monacoId,
      accent: options.tokenizer.accent,
      tokenizerData: structuredClone(options.tokenizer.tokenizerData),
      ...(options.completion === undefined ? {} : { completionData: structuredClone(options.completion) }),
    };
  }
  return {
    queryLanguage: "json",
    monacoId: "json",
    accent: HELD_EDITOR_LANGUAGES.json.accent,
  };
}

/**
 * The members of a dialect row a manifest states for `offers`: each offer made is stated and each one withheld is left
 * out, since a withheld offer's only spelling is its absence, but the SQL export, which the row states it withholds
 * unless `offers` offers it, and leaves out where it offers it.
 */
function statedOffers(offers: Partial<PlantedDialectOffers> | undefined): Record<string, true> {
  const { offersSqlExport, ...rest } = offers ?? {};
  return {
    ...Object.fromEntries(Object.entries(rest).filter(([, offered]) => offered)),
    ...(offersSqlExport === true ? {} : { withholdsSqlExport: true }),
  };
}

/** The planted engine `PLANTED_EDITOR_ENGINE_ID` beside the bundled engines, changed as `options` asks. */
export function plantedEditorEngine(options: PlantedEditorOptions = {}): PlantedEditorEngine {
  const commitKeyword = keywordMarker();
  const consentDeadline = { chip: `chip-${randomUUID()}`, sentence: `sentence-${randomUUID()}` };

  const manifest = plantedManifest(
    PLANTED_EDITOR_ENGINE_ID,
    (engine) => {
      engine.editor = {
        ...engine.editor,
        commitKeyword,
        consentDeadline,
        dialect: {
          name: generatedName("x"),
          ...statedOffers(options.offers),
          ...(options.requests?.count === undefined ? {} : { offersCountQuery: true }),
          ...(options.templates === false || options.requests !== undefined
            ? {}
            : { generators: generatedTemplates() }),
          ...(options.requests === undefined
            ? {}
            : {
                requestFunctions: {
                  ...PLANTED_REQUEST_FUNCTIONS,
                  ...(options.requests.rowAction === undefined ? {} : { rowAction: PLANTED_ROW_ACTION_FUNCTION }),
                  ...(options.requests.count === undefined ? {} : { count: PLANTED_COUNT_FUNCTION }),
                  ...(options.requests.insert === undefined ? {} : { insert: PLANTED_INSERT_FUNCTION }),
                },
              }),
        },
        language: plantedLanguage(options),
      };
      delete (engine as Record<string, unknown>).sqlText;
      delete (engine as Record<string, unknown>).sqlWriting;
      delete (engine as Record<string, unknown>).migrationDdl;
      if (options.grantedLanguage === true) withStatementLanguageData(engine, options.languageData);
    },
    options.model,
  );
  const functions =
    options.requests === undefined
      ? undefined
      : {
          [PLANTED_EDITOR_ENGINE_ID]: {
            [PLANTED_REQUEST_FUNCTIONS.table]: options.requests.table,
            [PLANTED_REQUEST_FUNCTIONS.select]: options.requests.select,
            ...(options.requests.rowAction === undefined
              ? {}
              : { [PLANTED_ROW_ACTION_FUNCTION]: options.requests.rowAction }),
            ...(options.requests.count === undefined ? {} : { [PLANTED_COUNT_FUNCTION]: options.requests.count }),
            ...(options.requests.insert === undefined ? {} : { [PLANTED_INSERT_FUNCTION]: options.requests.insert }),
          },
        };
  const pkg = admittedFor(`acme-editor-${randomUUID()}`, manifest, functions === undefined ? {} : { functions });
  const register =
    options.grantedLanguage === true
      ? parseGrantRegister(
          [
            packageRow(pkg, PLANTED_EDITOR_ENGINE_ID, {
              statementLanguage: (options.languageData ?? ACME_LANGUAGE_DATA).name,
              languageSha256: options.grantedLanguageSha256 ?? declaredLanguageSha256(manifest),
              decidesAlone: true,
              readsSqlText: false,
            }),
          ],
          [],
        )
      : STUDIO_GRANT_REGISTER;
  const server = composeServerCatalog([pkg], [], register);
  const catalog: ClientCatalog = JSON.parse(
    canonicalJsonText(
      clientCatalogOf(server.engines, server.unavailable, agentRailOfRecords(server.engines)),
      "planted editor catalog",
    ),
  );
  const engine = catalog.engines.find(({ id }) => id === PLANTED_EDITOR_ENGINE_ID);
  const planted = server.engines.get(PLANTED_EDITOR_ENGINE_ID);
  if (engine === undefined || planted === undefined) {
    throw new Error(`the planted catalog serves no ${PLANTED_EDITOR_ENGINE_ID}`);
  }
  return {
    catalog,
    engine,
    capabilities: composedCapabilities(planted),
    commitKeyword,
    consentDeadline,
    server,
    record: planted,
  };
}

/** `T` with every member, at every depth, writable: what a crafted copy's edit changes. */
export type Writable<T> = T extends object ? { -readonly [K in keyof T]: Writable<T[K]> } : T;

/**
 * A copy of `base` changed by `edit`: a `structuredClone` of the catalog, so a case changes any fact of any engine
 * without touching `base` or a record.
 */
export function craftedCatalog(base: ClientCatalog, edit: (catalog: Writable<ClientCatalog>) => void): ClientCatalog {
  const copy = structuredClone(base) as Writable<ClientCatalog>;
  edit(copy);
  return copy;
}

/** A served engine of `catalog` by id, for a crafted copy's edit. */
export function engineIn(catalog: Writable<ClientCatalog>, id: string): Writable<ClientEngine> {
  const engine = catalog.engines.find((candidate) => candidate.id === id);
  if (engine === undefined) throw new Error(`the catalog serves no ${id}`);
  return engine;
}
