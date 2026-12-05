/**
 * The client facts of every record of the server's engine catalog (`EngineRecord.client` in
 * src/lib/db/server-catalog.ts): the data the browser reads of an engine, composed by one engine-neutral composer
 * (`clientFactsOf` in src/lib/db/engine-catalog/projection.ts) at both places a record is built, the legacy adapter's
 * records (src/lib/provider-host/legacy-adapter/records.ts) and `composeServerCatalog`
 * (src/lib/db/server-catalog-compose.ts).
 *
 * The legacy census reads the committed declarations here, in the test only, and holds each legacy record's client
 * facts equal to their projection (`projectClientFacts`), so the facts the browser reads of a bundled engine are its
 * declaration's own. Every planted package engine is built in memory (tests/helpers/package-catalog.ts), its ids and
 * texts neutral.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { ProviderManifest, StatementLanguageData } from "@libredb/provider-sdk/manifest";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import {
  type ClientDeclaration,
  type ClientFactsSource,
  clientFactsOf,
  projectCatalog,
  projectClientFacts,
  projectConnectionForms,
  projectConnectionStrings,
  projectConnectionTables,
  projectEditorFacts,
  projectQueryEditorFacts,
  QUERY_LANGUAGE_TAB_TYPES,
} from "@/lib/db/engine-catalog/projection";
import { HELD_EDITOR_LANGUAGES } from "@/lib/db/held-editor-languages";
import { BUNDLED_MIGRATION_DDL } from "@/lib/db/engine-catalog/migration-ddl.generated";
import { BUNDLED_SQL_WRITING } from "@/lib/db/engine-catalog/sql-writing.generated";
import { BUNDLED_STATEMENT_LANGUAGE_DATA } from "@/lib/db/engine-catalog/statement-language.generated";
import { ENGINE_FACETS } from "@/lib/db/engine-facets";
import { type EngineRecord, type ServerCatalog, servedPackage } from "@/lib/db/server-catalog";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { STUDIO_HELD_NAMES } from "@/lib/db/studio-held-names";
import { LEGACY_ENGINES } from "@/lib/provider-host/legacy-adapter/records";
import { committedDeclarations, MARKER, sentencesOf, stringsOf } from "../../helpers/client-facts-census";
import { acmereadData } from "../../helpers/declared-agent-language";
import {
  admittedFor,
  admittedManifest,
  type EditableEngine,
  packageRow,
  withFieldRules,
  withStatementLanguageData,
} from "../../helpers/package-catalog";
import { shippedEngines } from "../../helpers/shipped-engines";

/** The top-level members of an engine's client facts. */
const CLIENT_KEYS = [
  "connection",
  "connectionString",
  "displayName",
  "editor",
  "languageConfirmation",
  "location",
  "migrationDdl",
  "monitoring",
  "objectModel",
  "sqlGenerators",
  "sqlWriting",
];

/** The members of the client facts' connection. */
const CONNECTION_KEYS = [
  "connectionStringAccepted",
  "credentialWarnings",
  "declaredFields",
  "dialogOffersUri",
  "fields",
  "form",
  "operatorOnlyFields",
  "refused",
];

/** The members of the client facts' editor. */
const EDITOR_KEYS = [
  "dialect",
  "executionUi",
  "explainFormat",
  "fenceAliases",
  "language",
  "queryDialect",
  "queryLanguage",
  "tabEditor",
  "tabType",
];

/** The model the rich planted engine declares: one folder level and one kind of item. */
const PLANTED_MODEL = {
  containerLevels: [{ id: "schema", label: "Folder", labelPlural: "Folders" }],
  containerPathShapes: "exact",
  containerNameSpelling: null,
  objectKinds: [
    {
      id: "item",
      role: "relation",
      label: "Item",
      labelPlural: "Items",
      hasSource: false,
      sourceLanguage: null,
      hasColumns: true,
      acceptsSourceEdits: false,
      childKinds: [],
      attachedTo: null,
      acceptsRowWrites: false,
      enumeratedBy: null,
      countIsListing: false,
      machineNames: null,
      group: null,
    },
  ],
  rowActions: [],
  containersNameKinds: false,
  tablesNeedContainer: false,
  tablesAreDerivedGroupings: false,
  agentWalkScope: null,
  schemaDiffScope: null,
  maskedNameKinds: [],
};

/** The texts the rich planted engine declares, each carrying a marker generated at run time. */
function plantedTexts() {
  const marker = randomUUID();
  return {
    displayName: `Acme Client ${marker}`,
    chip: `Acme deadline ${marker}`,
    sentence: `An Acme read past its deadline stops there ${marker}.`,
    warning: `This Acme connection takes no secret ${marker}.`,
  };
}

/**
 * The rich planted engine: a declared display name, a fence alias, a consent deadline, query language `json` with no
 * dialect in the bundled `json` editor language, an explain format Studio holds, an object model, statement language
 * data with an agent part, field rules and a credential warning.
 */
function richManifest(texts: ReturnType<typeof plantedTexts>, data: NonNullable<StatementLanguageData>) {
  return admittedManifest("acmeclientrich", (engine: EditableEngine) => {
    (engine as Record<string, unknown>).displayName = texts.displayName;
    engine.editor.fenceAliases = ["acmeclientfence"];
    engine.editor.consentDeadline = { chip: texts.chip, sentence: texts.sentence };
    engine.editor.explainFormat = STUDIO_HELD_NAMES.explainFormats[0];
    engine.editor.language = {
      queryLanguage: "json",
      monacoId: "json",
      accent: HELD_EDITOR_LANGUAGES.json.accent,
      console: HELD_EDITOR_LANGUAGES.json.console,
    };
    (engine as Record<string, unknown>).objects = structuredClone(PLANTED_MODEL);
    engine.connection.credentialWarnings = [{ kind: "no-secret", message: texts.warning }];
    withFieldRules(engine);
    // An agent part is admitted only for the language the engine's agent segment speaks.
    engine.agent = { statementLanguage: data.name, overlay: { dialect: null, grounding: null } };
    withStatementLanguageData(engine, data);
  });
}

/** The planted engine whose `sqlText` is null, with no SQL writing or migration DDL. */
function noSqlManifest(): ProviderManifest {
  return admittedManifest("acmeclientnosql", (engine) => {
    const members = engine as Record<string, unknown>;
    members.sqlText = null;
    members.sqlWriting = null;
    members.migrationDdl = null;
  });
}

/**
 * A catalog with the three planted engines composed beside the legacy records. No register row grants them a claim:
 * the client facts read no grant.
 */
function plantedCatalog(texts: ReturnType<typeof plantedTexts>, data: NonNullable<StatementLanguageData>) {
  const manifests = {
    plain: admittedManifest("acmeclientplain"),
    rich: richManifest(texts, data),
    nosql: noSqlManifest(),
  };
  const catalog = composeServerCatalog(
    [
      admittedFor("acme-client-plain", manifests.plain),
      admittedFor("acme-client-rich", manifests.rich),
      admittedFor("acme-client-nosql", manifests.nosql),
    ],
    [],
    STUDIO_GRANT_REGISTER,
  );
  return { catalog, manifests };
}

/** The record `catalog` holds of `id`. */
function recordOf(catalog: ServerCatalog, id: string): EngineRecord {
  const record = catalog.engines.get(id);
  if (record === undefined) throw new Error(`the catalog holds no record of ${id}`);
  return record;
}

/** Every object or array `value` holds, itself included, with its path. */
function containers(value: unknown, at = "client"): [string, object][] {
  if (typeof value !== "object" || value === null) return [];
  return [[at, value], ...Object.entries(value).flatMap(([member, inner]) => containers(inner, `${at}.${member}`))];
}

/** Every container of `value` that is not frozen, by path. */
function unfrozen(value: unknown): string[] {
  return containers(value)
    .filter(([, container]) => !Object.isFrozen(container))
    .map(([at]) => at);
}

/** The container and register names no client facts entry holds at any level. */
const FORBIDDEN_CONTAINER_KEYS = [
  "sqlText",
  "grammar",
  "policy",
  "mcp",
  "safeguards",
  "agent",
  "request",
  "facets",
  "maintenanceSpecs",
  "seedOnly",
  "readsTrustMaterial",
  "connectBudgetMs",
  "sshTunnel",
  "hostPathFields",
  "opensLocalFile",
  "serverLevelWithoutDatabase",
  "agentCredential",
];

describe("client engine facts", () => {
  test("every legacy record's client facts equal the projection of its committed declaration", () => {
    const projected = projectClientFacts(committedDeclarations());
    expect(Object.keys(projected).sort()).toEqual([...LEGACY_ENGINES.keys()].sort());
    for (const [id, record] of LEGACY_ENGINES) {
      expect([id, record.client]).toStrictEqual([id, projected[id]]);
      expect([id, record.client.displayName, record.client.connection.form.displayName]).toEqual([
        id,
        record.displayName,
        record.displayName,
      ]);
      expect([id, unfrozen(record.client)]).toEqual([id, []]);
    }
    // LibreDB is the one legacy record left since PostgreSQL's and DuckDB's moves into their provider packages (#3177), so
    // each fact is read on its one side: a dialect, no explain format and a fence alias (backlog PP398).
    const clients = [...LEGACY_ENGINES.values()].map(({ client }) => client);
    expect(clients.length).toBeGreaterThan(0);
    expect(clients.every(({ editor }) => editor.dialect !== null)).toBe(true);
    expect(clients.every(({ editor }) => editor.explainFormat === null)).toBe(true);
    expect(clients.some(({ editor }) => editor.fenceAliases.length > 0)).toBe(true);
    // A legacy record states a language confirmation exactly where its declaration states statement language data: the
    // legacy part of the shipped engines that state it. A package record's confirmation part is read in the test after
    // this one.
    const stating = shippedEngines().filter(({ declaration }) => declaration.statementLanguageData !== null);
    expect(stating.length).toBeGreaterThan(0);
    expect(
      [...LEGACY_ENGINES].filter(([, { client }]) => client.languageConfirmation !== null).map(([id]) => id),
    ).toEqual(stating.filter(({ layout }) => layout === "legacy").map(({ id }) => id));
    const offered = clients.map(({ monitoring }) => Object.values(monitoring).filter((state) => state === "offered"));
    const panelCount = Object.keys(clients[0].monitoring).length;
    // No legacy record offers every panel since PostgreSQL's move into its provider package (#3177); a package record's
    // monitoring is read in the test after this one.
    expect(offered.some((panels) => panels.length > 0 && panels.length < panelCount)).toBe(true);
    // No legacy record states SQL generator forms of its own since MySQL's and Oracle's moves into their provider
    // packages (backlog PP395).
    expect(clients.some(({ sqlGenerators }) => sqlGenerators === null)).toBe(true);
    // Every bundled declaration states its SQL writing; a package's may state none (the planted nosql engine below).
    expect(clients.every(({ sqlWriting }) => sqlWriting !== null)).toBe(true);
    // The dialect's name is stated beside its row, null exactly where the row is, and its tabs open under it.
    for (const { editor } of clients) {
      expect(editor.queryDialect === null).toBe(editor.dialect === null);
      if (editor.queryDialect !== null) expect(editor.tabType).toBe(editor.queryDialect);
    }
    // A legacy engine's SQL writing is the generated entry, by reference.
    for (const [id, record] of LEGACY_ENGINES) {
      expect([id, record.client.sqlWriting]).toEqual([id, BUNDLED_SQL_WRITING[id as keyof typeof BUNDLED_SQL_WRITING]]);
      expect(record.client.sqlWriting).toBe(BUNDLED_SQL_WRITING[id as keyof typeof BUNDLED_SQL_WRITING]);
    }
    // A legacy engine's confirmation part is its declared data's, and nothing else of it.
    for (const [id, record] of LEGACY_ENGINES) {
      const data = BUNDLED_STATEMENT_LANGUAGE_DATA[id as keyof typeof BUNDLED_STATEMENT_LANGUAGE_DATA];
      expect([id, record.client.languageConfirmation]).toEqual([
        id,
        data === null ? null : { name: data.name, confirmation: data.confirmation },
      ]);
    }
  });

  test("a package record's client facts are its declaration's projection", () => {
    const texts = plantedTexts();
    const data = acmereadData("acmeclientql");
    const { catalog, manifests } = plantedCatalog(texts, data);
    for (const [id, manifest] of [
      ["acmeclientplain", manifests.plain],
      ["acmeclientrich", manifests.rich],
      ["acmeclientnosql", manifests.nosql],
    ] as const) {
      const record = recordOf(catalog, id);
      const declaration = manifest.engines[0] as ClientDeclaration;
      expect(record.client).toStrictEqual(projectClientFacts([declaration])[id]);
      expect([id, unfrozen(record.client)]).toEqual([id, []]);
      expect(record.client.displayName).toBe(record.displayName);
    }
    const rich = recordOf(catalog, "acmeclientrich").client;
    expect(rich.displayName).toBe(texts.displayName);
    expect(rich.connection.form.displayName).toBe(texts.displayName);
    expect(rich.editor.fenceAliases).toEqual(["acmeclientfence"]);
    expect(rich.editor.executionUi.consentDeadline).toEqual({ chip: texts.chip, sentence: texts.sentence });
    expect(rich.editor.queryLanguage).toBe("json");
    expect(rich.editor.dialect).toBeNull();
    expect(rich.editor.queryDialect).toBeNull();
    expect(rich.editor.tabType).toBe(QUERY_LANGUAGE_TAB_TYPES.json);
    expect(rich.editor.tabEditor).toEqual({ monacoId: "json" });
    expect(rich.editor.language).toEqual(HELD_EDITOR_LANGUAGES.json);
    expect(rich.editor.explainFormat).toBe(STUDIO_HELD_NAMES.explainFormats[0]);
    expect(rich.languageConfirmation).toEqual({ name: data.name, confirmation: data.confirmation });
    expect(Object.keys(rich.languageConfirmation ?? {}).sort()).toEqual(["confirmation", "name"]);
    expect(rich.objectModel).toEqual(PLANTED_MODEL as never);
    expect(rich.monitoring).toEqual(manifests.rich.engines[0].facets.monitoring);
    expect(rich.connection.credentialWarnings).toEqual([{ kind: "no-secret", message: texts.warning }]);
    expect(rich.connection.form.fieldRules.map(({ field, check }) => [field, check])).toEqual([
      ["host", null],
      ["user", null],
      ["password", "acmepasswordcheck"],
      ["database", null],
    ]);
    const plain = recordOf(catalog, "acmeclientplain").client;
    expect([plain.objectModel, plain.languageConfirmation, plain.editor.explainFormat]).toEqual([null, null, null]);
    expect(plain.editor.tabType).toBe(QUERY_LANGUAGE_TAB_TYPES.sql);
    expect(recordOf(catalog, "acmeclientnosql").client).toStrictEqual(
      projectClientFacts([manifests.nosql.engines[0] as ClientDeclaration]).acmeclientnosql,
    );
    // The SQL writing the declaration states, each function as its name, and null where it states none.
    expect(plain.sqlWriting).toStrictEqual(manifests.plain.engines[0].sqlWriting);
    expect(plain.sqlWriting).not.toBeNull();
    expect(recordOf(catalog, "acmeclientnosql").client.sqlWriting).toBeNull();
  });

  test("each engine's client facts hold its declared migration DDL, a function as its name and a declined change as its line", () => {
    for (const [id, record] of LEGACY_ENGINES) {
      expect(record.client.migrationDdl).toBe(BUNDLED_MIGRATION_DDL[id as keyof typeof BUNDLED_MIGRATION_DDL]);
    }
    const decline = { decline: `-- Acme: Cannot alter column "{name}". ${randomUUID()}` };
    const declining = admittedManifest("acmeclientddl", (engine) => {
      const ddl = (engine as Record<string, Record<string, unknown>>).migrationDdl;
      ddl.modifyColumn = decline;
      ddl.createTable = {
        kind: "written",
        primaryKey: "createTablePrimaryKeyStandard",
        foreignKey: "createTableForeignKeyInside",
      };
    });
    const { catalog, manifests } = plantedCatalog(plantedTexts(), acmereadData("acmeclientql"));
    const composed = composeServerCatalog([admittedFor("acme-client-ddl", declining)], [], STUDIO_GRANT_REGISTER);
    const served = recordOf(composed, "acmeclientddl").client.migrationDdl;
    expect(served).toStrictEqual(declining.engines[0].migrationDdl);
    expect(served?.tableDdl === "written" && served.modifyColumn).toEqual(decline);
    expect(served?.tableDdl === "written" && served.columnDef).toBe("columnDefStandard");
    expect(served).not.toBe(declining.engines[0].migrationDdl);
    expect(unfrozen(served)).toEqual([]);
    expect(recordOf(catalog, "acmeclientplain").client.migrationDdl).toStrictEqual(
      manifests.plain.engines[0].migrationDdl,
    );
    expect(recordOf(catalog, "acmeclientnosql").client.migrationDdl).toBeNull();
  });

  test("an engine's served monitoring panels are the panels its session reads: a legacy engine's facets row, a package's declared panels", () => {
    for (const [id, record] of LEGACY_ENGINES) {
      expect([id, record.client.monitoring]).toEqual([id, ENGINE_FACETS[id as keyof typeof ENGINE_FACETS].monitoring]);
      expect([id, Object.isFrozen(record.client.monitoring)]).toEqual([id, true]);
    }
    const { catalog } = plantedCatalog(plantedTexts(), acmereadData("acmeclientql"));
    const planted = ["acmeclientplain", "acmeclientrich", "acmeclientnosql"];
    for (const id of planted) {
      const record = recordOf(catalog, id);
      expect([id, record.client.monitoring]).toEqual([id, servedPackage(record).session.panels]);
      expect([id, Object.isFrozen(record.client.monitoring)]).toEqual([id, true]);
    }
    // Vacuity: a planted package offers a panel and leaves another not offered.
    const states = Object.values(recordOf(catalog, "acmeclientplain").client.monitoring);
    expect(states).toContain("offered");
    expect(states).toContain("not-offered");
    // A package that offers no panel at all is served the panels its session reads, every one not offered.
    const offersNone = admittedManifest("acmeclientnopanel", (engine) => {
      const monitoring = (engine as Record<string, Record<string, Record<string, string>>>).facets.monitoring;
      for (const panel of Object.keys(monitoring)) monitoring[panel] = "not-offered";
    });
    const none = recordOf(
      composeServerCatalog([admittedFor("acme-client-nopanel", offersNone)], [], STUDIO_GRANT_REGISTER),
      "acmeclientnopanel",
    );
    expect(none.client.monitoring).toEqual(servedPackage(none).session.panels);
    expect(Object.values(none.client.monitoring).filter((state) => state === "offered")).toEqual([]);
  });

  test("the client facts hold no grammar, no claim request and no language part but the confirmation part", () => {
    const texts = plantedTexts();
    const data = acmereadData("acmeclientql");
    const { catalog } = plantedCatalog(texts, data);
    const grantKeys = Object.keys(packageRow({ name: "acme", version: "1.0.0", digest: "none" }, "acme").grants);
    expect(grantKeys).toContain("statementLanguage");
    const forbidden = new Set([...FORBIDDEN_CONTAINER_KEYS, ...grantKeys.filter((key) => key !== "decidesAlone")]);
    // The planted language's every text carries a marker generated at run time, so each is read whatever its length.
    const planted = stringsOf(data.agent).filter((text) => MARKER.test(text));
    const bundled = Object.values(BUNDLED_STATEMENT_LANGUAGE_DATA).flatMap((declared) =>
      declared === null ? [] : sentencesOf(declared.agent),
    );
    const sentences = [...planted, ...bundled];
    // Vacuity: the planted language states agent sentences, and so do the shipped engines' declarations and manifests;
    // the bundled projection holds exactly the legacy engines' part of them.
    const shipped = shippedEngines().flatMap(({ layout, declaration }) =>
      declaration.statementLanguageData === null
        ? []
        : sentencesOf(declaration.statementLanguageData.agent).map((sentence) => ({ layout, sentence })),
    );
    expect(shipped.length).toBeGreaterThan(0);
    expect(bundled).toEqual(shipped.filter(({ layout }) => layout === "legacy").map(({ sentence }) => sentence));
    expect(planted.length).toBeGreaterThan(0);
    expect(catalog.engines.size).toBe(LEGACY_ENGINES.size + 3);
    for (const [id, { client }] of catalog.engines) {
      expect([id, Object.keys(client).sort()]).toEqual([id, CLIENT_KEYS]);
      expect([id, Object.keys(client.connection).sort()]).toEqual([id, CONNECTION_KEYS]);
      expect([id, Object.keys(client.editor).sort()]).toEqual([id, EDITOR_KEYS]);
      if (client.languageConfirmation !== null) {
        expect([id, Object.keys(client.languageConfirmation).sort()]).toEqual([id, ["confirmation", "name"]]);
      }
      const stray = containers(client).flatMap(([at, container]) =>
        Object.keys(container)
          .filter((key) => forbidden.has(key))
          .map((key) => `${at}.${key}`),
      );
      expect([id, stray]).toEqual([id, []]);
      const text = JSON.stringify(client);
      expect([id, sentences.filter((sentence) => text.includes(JSON.stringify(sentence).slice(1, -1)))]).toEqual([
        id,
        [],
      ]);
      expect(JSON.parse(text)).toStrictEqual(client);
    }
  });

  test("a client facts entry whose dialect, tab type or editor language its keyed records lack is refused by name", () => {
    const declaration = admittedManifest("acmeclientkeys").engines[0] as ClientDeclaration;
    const declarations = [declaration];
    const { id } = declaration;
    const tables = projectConnectionTables(declarations);
    const editor = projectEditorFacts(declarations);
    const queryEditor = projectQueryEditorFacts(declarations);
    const source: ClientFactsSource = {
      id,
      catalog: projectCatalog(declarations)[id],
      form: projectConnectionForms(declarations)[id],
      fields: tables.fields[id],
      declaredFields: [],
      refused: tables.refused[id],
      credentialWarnings: [],
      connectionStringAccepted: tables.connectionStringAccepted[id],
      dialogOffersUri: tables.dialogOffersUri[id],
      connectionString: projectConnectionStrings(declarations)[id],
      executionUi: editor.executionUi[id],
      fenceAliases: [],
      binding: { queryLanguage: "sql", queryDialect: null, explainFormat: null },
      queryEditor,
      sqlGenerators: null,
      sqlWriting: null,
      migrationDdl: null,
      statementLanguageData: null,
      monitoring: declaration.facets.monitoring,
      objectModel: null,
    };
    // The source as it stands composes: each refusal below is the one key it lacks.
    expect(clientFactsOf(source).editor.tabType).toBe(QUERY_LANGUAGE_TAB_TYPES.sql);
    expect(() => clientFactsOf({ ...source, binding: { ...source.binding, queryDialect: "acmenodialect" } })).toThrow(
      'acmeclientkeys: the query dialect "acmenodialect" is not one its query editor facts hold a row for.',
    );
    expect(() => clientFactsOf({ ...source, queryEditor: { ...queryEditor, dialectEditors: {} } })).toThrow(
      'acmeclientkeys: the tab type "sql" is not one its query editor facts hold an editor for.',
    );
    expect(() => clientFactsOf({ ...source, queryEditor: { ...queryEditor, editorLanguages: {} } })).toThrow(
      `acmeclientkeys: the editor language ${JSON.stringify(declaration.editor.language.monacoId)} is not one its query editor facts hold.`,
    );
    expect(() => clientFactsOf({ ...source, binding: { ...source.binding, queryLanguage: "acmenolanguage" } })).toThrow(
      'acmeclientkeys: the query language "acmenolanguage" is not one Studio holds a tab type for.',
    );
    expect(() => projectClientFacts([declaration, declaration])).toThrow(
      'The engine id "acmeclientkeys" is declared twice.',
    );
  });
});
