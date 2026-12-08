/**
 * The client facts of every record of the server's engine catalog (`EngineRecord.client` in
 * src/lib/db/server-catalog.ts): the data the browser reads of an engine, composed by one engine-neutral composer
 * (`clientFactsOf` in src/lib/db/engine-catalog/projection.ts) where `composeServerCatalog`
 * (src/lib/db/server-catalog-compose.ts) builds a record.
 *
 * Every planted package engine is built in memory (tests/helpers/package-catalog.ts), its ids and texts neutral.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  composeStatementLanguageData,
  type ProviderManifest,
  type StatementLanguageData,
} from "@libredb/provider-sdk/manifest";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import {
  type AuthoredDeclaration,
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
import { type EngineRecord, type ServerCatalog, servedPackage } from "@/lib/db/server-catalog";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { dialectGeneratorRefusal, DIALECT_GENERATORS_REFUSED_SENTENCE } from "@/lib/db/query-generators";
import { offersCodeGeneration, offersCountQuery, offersSqlExport, type ProviderCapabilities } from "@/lib/db/types";
import { EXPLAIN_FORMATS, getExplainStrategy, heldPlanOffer } from "@/lib/explain";
import { formatPlanOffer } from "@/lib/plan/server-plan";
import { MARKER, stringsOf } from "../../helpers/client-facts-census";
import { publishedServerCatalog } from "../../helpers/planted-client-catalog";
import { shippedEngines } from "../../helpers/shipped-engines";
import { CONSOLE_ROUTE_DATA } from "../../helpers/console-route-engine";
import { acmereadData } from "../../helpers/declared-agent-language";
import {
  admittedFor,
  admittedManifest,
  type EditableEngine,
  packageRow,
  plantedPlanFormat,
  withFieldRules,
  withStatementLanguageData,
} from "../../helpers/package-catalog";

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
  "sqlRequestFunctions",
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
  "offersSchemaDiagram",
  "plan",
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
      hasColumns: true,
      enumeratedBy: null,
      machineNames: null,
    },
  ],
  containersNameKinds: false,
  tablesAreDerivedGroupings: false,
  agentWalkScope: null,
  schemaDiffScope: null,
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
    engine.editor.explainFormat = EXPLAIN_FORMATS[0];
    engine.editor.language = {
      queryLanguage: "json",
      monacoId: "json",
      accent: HELD_EDITOR_LANGUAGES.json.accent,
    };
    (engine as Record<string, unknown>).objects = structuredClone(PLANTED_MODEL);
    engine.connection.credentialWarnings = [{ kind: "no-secret", message: texts.warning }];
    withFieldRules(engine);
    // An agent part is admitted only for the language the engine's agent segment speaks.
    engine.agent = { statementLanguage: data.name };
    withStatementLanguageData(engine, data);
  });
}

/** The planted engine that leaves its `sqlText`, its SQL writing and its migration DDL out. */
function noSqlManifest(): ProviderManifest {
  return admittedManifest("acmeclientnosql", (engine) => {
    const members = engine as Record<string, unknown>;
    delete members.sqlText;
    delete members.sqlWriting;
    delete members.migrationDdl;
  });
}

/**
 * A catalog with the three planted engines composed alone. No register row grants them a claim:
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
  "serverLevel",
  "agentCredential",
];

describe("client engine facts", () => {
  // Every legacy record's client facts equal the projection of its committed declaration had LibreDB as its last
  // subject: no engine is served by the legacy path since its move into its provider package (#3182), and the
  // projection goes with the legacy machinery (backlog PP398).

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
      expect(record.client).toStrictEqual(projectClientFacts([declaration], formatPlanOffer)[id]);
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
    expect(rich.editor.explainFormat).toBe(EXPLAIN_FORMATS[0]);
    expect(rich.languageConfirmation).toEqual({
      name: data.name,
      confirmation: composeStatementLanguageData(data).confirmation,
    });
    expect(Object.keys(rich.languageConfirmation ?? {}).sort()).toEqual(["confirmation", "name"]);
    expect(rich.objectModel).toEqual(PLANTED_MODEL as never);
    expect(rich.monitoring).toEqual(manifests.rich.engines[0].facets.monitoring);
    expect(rich.connection.credentialWarnings).toEqual([{ kind: "no-secret", message: texts.warning }]);
    expect(rich.connection.form.fieldRules?.map(({ field }) => field)).toEqual(["host", "user", "database"]);
    const plain = recordOf(catalog, "acmeclientplain").client;
    expect([plain.objectModel, plain.languageConfirmation, plain.editor.explainFormat]).toEqual([null, null, null]);
    expect(plain.editor.tabType).toBe(QUERY_LANGUAGE_TAB_TYPES.sql);
    expect(recordOf(catalog, "acmeclientnosql").client).toStrictEqual(
      projectClientFacts([manifests.nosql.engines[0] as ClientDeclaration], formatPlanOffer).acmeclientnosql,
    );
    // The SQL writing the declaration states, each function as its name, and null where it leaves it out.
    expect(plain.sqlWriting).toStrictEqual(manifests.plain.engines[0].sqlWriting ?? null);
    expect(plain.sqlWriting).not.toBeNull();
    expect(recordOf(catalog, "acmeclientnosql").client.sqlWriting).toBeNull();
  });

  test("each engine's client facts hold its declared migration DDL, a function as its name and a declined change as its line", () => {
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
    expect(served).toStrictEqual(declining.engines[0].migrationDdl ?? null);
    expect(served?.tableDdl === "written" && served.modifyColumn).toEqual(decline);
    expect(served?.tableDdl === "written" && served.columnDef).toBe("columnDefStandard");
    expect(served).not.toBe(declining.engines[0].migrationDdl);
    expect(unfrozen(served)).toEqual([]);
    expect(recordOf(catalog, "acmeclientplain").client.migrationDdl).toStrictEqual(
      manifests.plain.engines[0].migrationDdl ?? null,
    );
    expect(recordOf(catalog, "acmeclientnosql").client.migrationDdl).toBeNull();
  });

  test("an engine that leaves its SQL writing and its migration DDL out serves none of either", () => {
    const declaration = noSqlManifest().engines[0] as ClientDeclaration;
    expect(Object.hasOwn(declaration, "sqlWriting")).toBe(false);
    expect(Object.hasOwn(declaration, "migrationDdl")).toBe(false);

    const entry = projectClientFacts([declaration], formatPlanOffer).acmeclientnosql;
    expect(entry?.sqlWriting).toBeNull();
    expect(entry?.migrationDdl).toBeNull();
  });

  test("an engine's served monitoring panels are the panels its package's session reads", () => {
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

  test("an entry states how its plan is asked, and none where it states no format", () => {
    const { catalog } = plantedCatalog(plantedTexts(), acmereadData("acmeclientplanql"));
    expect(recordOf(catalog, "acmeclientplain").client.editor.plan).toBeNull();
    expect(recordOf(catalog, "acmeclientrich").client.editor.plan).toStrictEqual(heldPlanOffer(EXPLAIN_FORMATS[0]));
    // Each format Studio holds is asked as its strategy asks it, and when: a statement of the engine's own language or
    // the editor's statement sent with plan, beside every run or only on demand, while the person types or not.
    const declaration = admittedManifest("acmeclientplan").engines[0] as ClientDeclaration;
    const offers = EXPLAIN_FORMATS.map((format) => {
      const strategy = getExplainStrategy(format);
      if (strategy === null) throw new Error(`Studio holds no strategy for ${format}`);
      const stated = { ...declaration, editor: { ...declaration.editor, explainFormat: format } };
      const offer = projectClientFacts([stated], formatPlanOffer).acmeclientplan.editor.plan;
      expect([format, offer]).toEqual([
        format,
        {
          asked: strategy.planByRequest === true ? "request" : "statement",
          background: strategy.backgroundPlan !== false,
          liveEstimate: strategy.liveEstimate === true,
        },
      ]);
      expect([format, Object.isFrozen(offer)]).toEqual([format, true]);
      return offer;
    });
    // Vacuity: each of the three facts takes both its values across the formats Studio holds.
    expect(new Set(offers.map((offer) => offer?.asked))).toEqual(new Set(["statement", "request"]));
    expect(new Set(offers.map((offer) => offer?.background))).toEqual(new Set([true, false]));
    expect(new Set(offers.map((offer) => offer?.liveEstimate))).toEqual(new Set([true, false]));
    // A format the registry holds no strategy for is no format the registry reads, refused by name.
    expect(() => heldPlanOffer("acme-unheld-plan")).toThrow(
      'LibreDB Studio holds no explain strategy for the explain format "acme-unheld-plan": a host defect, since a format it holds none for is read by its engine\'s declaration.',
    );
  });

  test("an entry states how its plan is asked from its declaration, and carries no function name", () => {
    const declaration = admittedManifest("acmeclientplan").engines[0] as ClientDeclaration;
    const format = plantedPlanFormat();
    const off = { background: false, liveEstimate: false };
    const cases: [string, Record<string, unknown> | undefined, unknown][] = [
      ["no plan", undefined, { asked: "request", ...off }],
      [
        "a statement function and a renderer",
        { statement: "acmeStatement", render: "acmeRender" },
        { asked: "statement", ...off },
      ],
      [
        "a renderer, a plan beside every run and while typing",
        { render: "acmeRender", background: true, liveEstimate: true },
        { asked: "request", background: true, liveEstimate: true },
      ],
    ];
    for (const [label, plan, offer] of cases) {
      const editor = { ...declaration.editor, explainFormat: format, ...(plan === undefined ? {} : { plan }) };
      const entry = projectClientFacts(
        [{ ...declaration, editor } as unknown as ClientDeclaration],
        formatPlanOffer,
      ).acmeclientplan;
      expect<unknown>([label, entry?.editor.plan]).toEqual([label, offer]);
      expect([label, Object.isFrozen(entry?.editor.plan)]).toEqual([label, true]);
      // The entry is the browser's: no function name reaches it.
      expect([
        label,
        JSON.stringify(entry).includes("acmeStatement") || JSON.stringify(entry).includes("acmeRender"),
      ]).toEqual([label, false]);
    }
  });

  test("an engine's client facts offer the schema diagram unless its declaration withholds it", () => {
    const manifests = {
      offering: admittedManifest("acmeclientdiagram"),
      withholding: admittedManifest("acmeclientnodiagram", (engine) => {
        engine.editor.withholdsSchemaDiagram = true;
      }),
    };
    const catalog = composeServerCatalog(
      [
        admittedFor("acme-client-diagram", manifests.offering),
        admittedFor("acme-client-nodiagram", manifests.withholding),
      ],
      [],
      STUDIO_GRANT_REGISTER,
    );
    for (const [id, manifest, offered] of [
      ["acmeclientdiagram", manifests.offering, true],
      ["acmeclientnodiagram", manifests.withholding, false],
    ] as const) {
      const record = recordOf(catalog, id);
      const declaration = manifest.engines[0] as ClientDeclaration;
      expect([id, record.client.editor.offersSchemaDiagram]).toEqual([id, offered]);
      expect(record.client).toStrictEqual(projectClientFacts([declaration], formatPlanOffer)[id]);
    }
    // Vacuity: only the edit tells the two declarations apart here.
    expect("withholdsSchemaDiagram" in manifests.offering.engines[0].editor).toBe(false);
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
    const sentences = planted;
    // Vacuity: the planted language states agent sentences.
    expect(planted.length).toBeGreaterThan(0);
    expect(catalog.engines.size).toBe(3);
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

  test("a dialect row that leaves its offers and templates out offers no code generation and no count and writes nothing of its own", () => {
    const name = `x${randomUUID().replaceAll("-", "").slice(0, 24)}`;
    // The row states only what a row must (#3252): its offers of code generation and the count and its request
    // templates are left out, each read at its absent reading.
    const declaration = structuredClone(admittedManifest("acmeclientrow").engines[0]) as AuthoredDeclaration;
    const editor = declaration.editor as Record<string, unknown>;
    editor.dialect = { name, withholdsSqlExport: true };
    editor.language = { queryLanguage: "json", monacoId: "json", accent: HELD_EDITOR_LANGUAGES.json.accent };

    const row = projectQueryEditorFacts([declaration]).queryDialects[name];
    expect(row).toStrictEqual({
      tabType: name,
      offersColumnProfiling: false,
      offersCodeGeneration: false,
      offersCountQuery: false,
      offersSqlExport: false,
      historyMask: null,
      generators: null,
    });
    // The menus offer neither, though the language alone would offer both.
    const capabilities = { queryLanguage: "json" } as ProviderCapabilities;
    expect(offersCodeGeneration(capabilities, row)).toBe(false);
    expect(offersCountQuery(capabilities, row)).toBe(false);
    // A row with no templates and no request functions writes nothing: Studio holds no generators of its own for it.
    const engine = {
      id: "acmeclientrow",
      client: { sqlRequestFunctions: null, editor: { queryDialect: name, dialect: row ?? null } },
    };
    expect(dialectGeneratorRefusal(engine)).toBe(DIALECT_GENERATORS_REFUSED_SENTENCE);
  });

  test("a dialect row that leaves its history mask out has none", () => {
    // A row whose history keeps a statement as typed leaves its mask out (#3253), read at its absent reading.
    const name = `x${randomUUID().replaceAll("-", "").slice(0, 24)}`;
    const rowOf = (dialect: Record<string, unknown>) => {
      const declaration = structuredClone(admittedManifest("acmeclientmask").engines[0]) as AuthoredDeclaration;
      const editor = declaration.editor as Record<string, unknown>;
      editor.dialect = dialect;
      editor.language = { queryLanguage: "json", monacoId: "json", accent: HELD_EDITOR_LANGUAGES.json.accent };
      return projectQueryEditorFacts([declaration]).queryDialects[name];
    };

    expect(rowOf({ name })?.historyMask).toBeNull();
    // The control: a mask the row states is composed as it states it.
    expect(rowOf({ name, historyMask: { credentialFlags: ["--token"] } })?.historyMask).toEqual({
      credentialFlags: ["--token"],
    });
  });

  test("a dialect row offers the SQL export unless it withholds it, and an engine with no row offers it", () => {
    // A row whose result export menu withholds the SQL formats states it, and one that offers them leaves the
    // withholding out (#3253), read at its absent reading.
    const name = `x${randomUUID().replaceAll("-", "").slice(0, 24)}`;
    const rowOf = (members: Record<string, unknown>) => {
      const manifest = admittedManifest("acmeclientexport", (engine) => {
        const editor = engine.editor as Record<string, unknown>;
        editor.dialect = { name, ...members };
        editor.language = { queryLanguage: "json", monacoId: "json", accent: HELD_EDITOR_LANGUAGES.json.accent };
      });
      return projectQueryEditorFacts([manifest.engines[0] as AuthoredDeclaration]).queryDialects[name] ?? null;
    };

    const offering = rowOf({});
    const withholding = rowOf({ withholdsSqlExport: true });
    expect([offering?.offersSqlExport, offersSqlExport(offering)]).toEqual([true, true]);
    expect([withholding?.offersSqlExport, offersSqlExport(withholding)]).toEqual([false, false]);
    // An engine that declares no dialect has no row, and the export gate offers the SQL formats.
    const plain = admittedManifest("acmeclientnorow");
    expect(plain.engines[0].editor.dialect).toBeNull();
    expect(projectQueryEditorFacts([plain.engines[0] as AuthoredDeclaration]).queryDialects).toEqual({});
    expect(offersSqlExport(null)).toBe(true);
  });

  test("the record accepts a connection string exactly where its declaration states it", () => {
    // A connection string names the engine's file only where the engine opens one (#3253): the acceptance is left out
    // everywhere else, and read as false.
    const catalog = publishedServerCatalog();
    const engines = shippedEngines();
    const read = engines.map(({ id, declaration }) => {
      const record = recordOf(catalog, id);
      return {
        id,
        stated: declaration.connection.connectionString?.accepted === true,
        served: record.connection.connectionStringAccepted,
        client: record.client.connection.connectionStringAccepted,
      };
    });

    expect(read.filter(({ stated, served, client }) => served !== stated || client !== stated)).toEqual([]);
    const accepting = engines.filter(({ declaration }) => declaration.connection.connectionString?.accepted === true);
    expect(accepting.length).toBeGreaterThan(0);
    expect(accepting.filter(({ grants }) => !grants.opensLocalFile).map(({ id }) => id)).toEqual([]);
  });

  test("a language is a console exactly where its console data is stated", () => {
    const consoled = structuredClone(admittedManifest("acmeclientconsole").engines[0]) as AuthoredDeclaration;
    (consoled.editor as Record<string, unknown>).language = {
      queryLanguage: "json",
      monacoId: "acmeconsolelang",
      accent: "border-hue-teal/40",
      consoleData: CONSOLE_ROUTE_DATA,
    };
    const plain = structuredClone(admittedManifest("acmeclientplainlang").engines[0]) as AuthoredDeclaration;
    (plain.editor as Record<string, unknown>).language = {
      queryLanguage: "json",
      monacoId: "json",
      accent: HELD_EDITOR_LANGUAGES.json.accent,
    };

    // Each projected alone: the two speak one query language, whose tab type holds one editor language.
    expect(projectQueryEditorFacts([consoled]).editorLanguages.acmeconsolelang?.console).toBe(true);
    expect(projectQueryEditorFacts([plain]).editorLanguages.json?.console).toBe(false);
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
      binding: { queryLanguage: "sql", queryDialect: null, explainFormat: null, plan: null },
      queryEditor,
      besideCompletion: null,
      sqlRequestFunctions: null,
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
    expect(() => projectClientFacts([declaration, declaration], formatPlanOffer)).toThrow(
      'The engine id "acmeclientkeys" is declared twice.',
    );
  });
});
