/**
 * The engine view an agent run reads (`agentEngineDeclarations` in src/lib/agent/engine-view.ts): a legacy
 * engine's is its provider's own declarations, handed on as the very objects the provider factory answers; a provider
 * package's engine's is read from its admitted declaration in a crafted catalog, no package imported and no session
 * opened. Every catalog is composed in memory (tests/helpers/package-catalog.ts), so no file, mode or line ending is read.
 */
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { parseGrantRegister, type RegisterGrants } from "@libredb/grant-register";
import type { ObjectModel } from "@libredb/provider-sdk/manifest";
import { agentEngineDeclarations } from "@/lib/agent/engine-view";
import { renderErDiagram } from "@/lib/agent/er-diagram";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import * as db from "@/lib/db";
import * as factory from "@/lib/db/factory";
import { type EngineRecord, servedEngineRecord, servedPackage } from "@/lib/db/server-catalog";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import type { DatabaseConnection, ProviderCapabilities, ProviderLabels } from "@/lib/db/types";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import { LEGACY_ENGINE_IDS } from "@/lib/provider-host/legacy-adapter/identity";
import { planDriveRefusingReadOnly, removePlanDriveDataDirs } from "../../../helpers/agent-plan-drive";
import { plantedEngineId } from "../../../helpers/generator-engine";
import {
  admittedFor,
  admittedManifest,
  type EditableEngine,
  packageRow,
  plantedPresentation,
  withEngineRecord,
  withLoosestClaims,
  withSqlStatements,
} from "../../../helpers/package-catalog";
import { publishedServerCatalog } from "../../../helpers/planted-client-catalog";
import {
  PLANTED_COMPLETION_MODEL,
  statementCompletion,
  statementTokenizer,
} from "../../../helpers/planted-completions";

/** A connection of `type`, at an address no case connects to. */
function connectionOf(type: string): DatabaseConnection {
  return {
    id: "conn-1",
    name: "Orders",
    type,
    host: "127.0.0.1",
    port: 1,
    createdAt: new Date(0),
  } as DatabaseConnection;
}

/** A one-level model with a group kind, then two relation kinds: names no engine of Studio's. */
const MODEL: ObjectModel = {
  containerLevels: [{ id: "schema", label: "Folder", labelPlural: "Folders" }],
  containerPathShapes: "exact",
  containerNameSpelling: null,
  objectKinds: [
    kind("bundle", "group", "Bundle", "Bundles"),
    kind("item", "relation", "Item", "Items"),
    kind("view", "relation", "Lens", "Lenses"),
  ],
  rowActions: [],
  containersNameKinds: false,
  tablesNeedContainer: false,
  tablesAreDerivedGroupings: true,
  agentWalkScope: { mode: "session-default", alsoWalk: [["shared"]], whenNoDefault: null },
  schemaDiffScope: null,
  maskedNameKinds: [],
};

/** An object kind of `role` with its words and no member beyond them. */
function kind(
  id: string,
  role: "relation" | "group",
  label: string,
  labelPlural: string,
): ObjectModel["objectKinds"][number] {
  return {
    id,
    role,
    label,
    labelPlural,
    hasSource: false,
    sourceLanguage: null,
    hasColumns: role === "relation",
    acceptsSourceEdits: false,
    childKinds: [],
    attachedTo: null,
    acceptsRowWrites: false,
    enumeratedBy: null,
    countIsListing: false,
    machineNames: null,
    group: null,
  };
}

/**
 * The record of the package engine `id` in a catalog composed from the minimal manifest, its package's manifest then
 * replaced by the minimal manifest of `manifestId` changed by `edit` and admitted by the SDK's validator. The reader reads the
 * record's package's declaration, so the change reaches it without the composer's own checks of editor facts, which
 * refuse a tab type another engine claims and a language Studio holds none of.
 */
function packageEngine(id: string, edit: (engine: EditableEngine) => void, manifestId = id): EngineRecord {
  const catalog = composeServerCatalog([admittedFor(`${id}-package`, admittedManifest(id))], [], STUDIO_GRANT_REGISTER);
  const manifest = admittedManifest(manifestId, edit);
  const changed = withEngineRecord(catalog, id, (engine) => {
    const served = engine.source.package;
    if (served === null) throw new Error(`the crafted catalog serves ${id} from no package`);
    return { ...engine, source: { ...engine.source, package: { ...served, manifest } } };
  });
  return changed.engines.get(id) as EngineRecord;
}

describe("agentEngineDeclarations", () => {
  test("a legacy engine's agent declarations are its provider's own, read without connecting", async () => {
    const engine = servedEngineRecord("postgres");
    const connection = connectionOf("postgres");
    const execution = factory.executionContextFor("agent-operations", {});
    const read = await factory.readProviderDeclarations(connection, execution);
    // Read from the provider without connecting: the address is one nothing listens on.
    expect(await agentEngineDeclarations(engine, connection, execution)).toEqual({
      capabilities: read.capabilities,
      labels: read.labels,
    });

    const capabilities = { queryLanguage: "sql" } as ProviderCapabilities;
    const labels = { entityName: "Table", entityNamePlural: "Tables" } as ProviderLabels;
    const spy = spyOn(db, "readProviderDeclarations").mockResolvedValue({
      capabilities,
      labels,
      supportsQueryCancel: true,
    });
    try {
      const view = await agentEngineDeclarations(engine, connection, execution);
      // The very objects the factory answered, so a legacy run reads exactly what its provider declared.
      expect(view.capabilities).toBe(capabilities);
      expect(view.labels).toBe(labels);
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy.mock.calls[0]).toEqual([connection, execution]);
    } finally {
      spy.mockRestore();
    }
  });

  test("a package engine's agent declarations are read from its admitted declaration: its model, query language and first relation kind's noun", async () => {
    const engine = packageEngine("acmeagentview", (declared) => {
      (declared as Record<string, unknown>).objects = structuredClone(MODEL);
      declared.editor.explainFormat = "postgres-json";
      (declared.editor.language as Record<string, unknown>).queryLanguage = "json";
    });
    const spy = spyOn(db, "readProviderDeclarations");
    try {
      const view = await agentEngineDeclarations(engine, connectionOf("acmeagentview"), {});
      expect(view).toEqual({
        capabilities: {
          containerLevels: MODEL.containerLevels,
          containerPathShapes: "exact",
          objectKinds: MODEL.objectKinds,
          rowActions: [],
          containersNameKinds: false,
          tablesAreDerivedGroupings: true,
          // Studio's form of the walk scope: a `whenNoDefault` the declaration writes as null is absent.
          agentWalkScope: { mode: "session-default", alsoWalk: [["shared"]] },
          queryLanguage: "json",
          // The declared format is stated only beside an explain the record offers, which a package record does not.
          supportsExplain: false,
        },
        labels: { entityName: "Item", entityNamePlural: "Items" },
      });
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }

    const scoped = packageEngine("acmeagentscope", (declared) => {
      (declared as Record<string, unknown>).objects = {
        ...structuredClone(MODEL),
        agentWalkScope: {
          mode: "session-default",
          alsoWalk: [],
          whenNoDefault: { walk: "parent-default-children", skip: ["tmp"] },
        },
      };
    });
    const { capabilities } = await agentEngineDeclarations(scoped, connectionOf("acmeagentscope"), {});
    expect(capabilities.agentWalkScope).toEqual({
      mode: "session-default",
      alsoWalk: [],
      whenNoDefault: { walk: "parent-default-children", skip: ["tmp"] },
    });
    expect(capabilities.explainFormat).toBeUndefined();
    expect(Object.hasOwn(capabilities, "explainFormat")).toBe(false);
  });

  test("a package engine's view states what its record composes: the explain it offers and the foreign keys it declares", async () => {
    const FORMAT = "postgres-json";
    /** The package engine `id` declaring `MODEL` with `members`, its record's explain offered where `offered`. */
    const declaring = (id: string, members: Record<string, unknown>, offered: boolean): EngineRecord => {
      const engine = packageEngine(id, (declared) => {
        (declared as Record<string, unknown>).objects = { ...structuredClone(MODEL), ...members };
        declared.editor.explainFormat = FORMAT;
      });
      // The record's own editor facts and offer, as a composer that offers the explain writes them.
      return {
        ...engine,
        client: { ...engine.client, editor: { ...engine.client.editor, explainFormat: FORMAT } },
        offers: { ...engine.offers, explain: offered },
      };
    };

    const offering = declaring("acmeagentexplain", { declaresForeignKeys: false }, true);
    const view = (await agentEngineDeclarations(offering, connectionOf("acmeagentexplain"), {})).capabilities;
    expect([view.supportsExplain, view.explainFormat, view.declaresForeignKeys]).toEqual([true, FORMAT, false]);

    const withheld = declaring("acmeagentnoexplain", { declaresForeignKeys: true }, false);
    const plain = (await agentEngineDeclarations(withheld, connectionOf("acmeagentnoexplain"), {})).capabilities;
    expect(plain.supportsExplain).toBe(false);
    expect(Object.hasOwn(plain, "explainFormat")).toBe(false);
    expect(plain.declaresForeignKeys).toBe(true);

    // A model that claims neither states no claim, the hedge's reading.
    const silent = declaring("acmeagentsilent", {}, false);
    const hedged = (await agentEngineDeclarations(silent, connectionOf("acmeagentsilent"), {})).capabilities;
    expect(Object.hasOwn(hedged, "declaresForeignKeys")).toBe(false);
  });

  test("every package engine the distribution bundles states its foreign key claim, and its view and an empty relations block say it as its manifest states it", async () => {
    const packaged = [...publishedServerCatalog().engines.values()].filter(({ offers }) => !offers.legacyProvider);
    // Vacuity: the distribution bundles package engines.
    expect(packaged.length).toBeGreaterThan(0);
    const empty = { connectionId: "conn-1", fingerprint: "ctx-1", capturedAtMs: 1, objects: [] };
    for (const engine of packaged) {
      const claim = servedPackage(engine).manifest.engines.find(({ id }) => id === engine.id)?.objects
        ?.declaresForeignKeys;
      // A legacy provider always stated a claim (BaseDatabaseProvider's default is true), so a moved engine states one.
      expect([engine.id, typeof claim]).toEqual([engine.id, "boolean"]);
      const view = (await agentEngineDeclarations(engine, connectionOf(engine.id), {})).capabilities;
      expect([engine.id, view.declaresForeignKeys]).toEqual([engine.id, claim]);
      const block = renderErDiagram(empty, "minimal", { engineDeclaresForeignKeys: view.declaresForeignKeys });
      const declaresNone = "None, and none could be: this engine does not declare foreign keys at all";
      expect([engine.id, block.includes(declaresNone)]).toEqual([engine.id, claim === false]);
    }
  });

  test("a package engine's inventory noun is its presentation's entity name where it states labels, and its first relation kind's otherwise", async () => {
    const presentation = plantedPresentation();
    const labelled = packageEngine("acmeagentlabelled", (declared) => {
      (declared as Record<string, unknown>).objects = structuredClone(MODEL);
      (declared as Record<string, unknown>).presentation = structuredClone(presentation);
    });
    const view = await agentEngineDeclarations(labelled, connectionOf("acmeagentlabelled"), {});
    expect<unknown>(view.labels).toEqual({
      entityName: presentation.labels?.entityName,
      entityNamePlural: presentation.labels?.entityNamePlural,
    });

    // A presentation that states no labels leaves the relation kind's noun.
    const coloured = packageEngine("acmeagentcoloured", (declared) => {
      (declared as Record<string, unknown>).objects = structuredClone(MODEL);
      (declared as Record<string, unknown>).presentation = { color: "hue-teal" };
    });
    const relation = await agentEngineDeclarations(coloured, connectionOf("acmeagentcoloured"), {});
    expect(relation.labels).toEqual({ entityName: "Item", entityNamePlural: "Items" });
  });

  test("a package model with no relation kind names its inventory rows objects", async () => {
    const engine = packageEngine("acmeagentgroups", (declared) => {
      (declared as Record<string, unknown>).objects = {
        ...structuredClone(MODEL),
        objectKinds: [kind("bundle", "group", "Bundle", "Bundles")],
        agentWalkScope: null,
      };
    });
    const view = await agentEngineDeclarations(engine, connectionOf("acmeagentgroups"), {});
    expect(view.labels).toEqual({ entityName: "Object", entityNamePlural: "Objects" });
    expect(Object.hasOwn(view.capabilities, "agentWalkScope")).toBe(false);
  });

  test("a package declaration with no object model declares no object kinds, and a record its package declares no entry for is a host defect", async () => {
    const bare = packageEngine("acmeagentbare", () => undefined);
    const view = await agentEngineDeclarations(bare, connectionOf("acmeagentbare"), {});
    expect(view).toEqual({
      capabilities: { queryLanguage: "sql", supportsExplain: false },
      labels: { entityName: "Object", entityNamePlural: "Objects" },
    });

    // A record whose package's declaration names another engine only.
    const orphan = packageEngine("acmeagentother", () => undefined, "acmeagentelse");
    await expect(agentEngineDeclarations(orphan, connectionOf("acmeagentother"), {})).rejects.toThrow(
      'The provider package acmeagentother-package serving the engine "acmeagentother" declares no engine of that id: a host defect.',
    );

    // Names Studio holds none of, which admission refuses before a catalog is composed; a crafted catalog skips it.
    const unheldLanguage = packageEngine("acmeagentlang", (declared) => {
      (declared.editor.language as Record<string, unknown>).queryLanguage = "acmeql";
    });
    await expect(agentEngineDeclarations(unheldLanguage, connectionOf("acmeagentlang"), {})).rejects.toThrow(
      'The engine "acmeagentlang" declares the query language "acmeql", which LibreDB Studio holds no tab type for and admission refuses: a host defect.',
    );
    // The explain format is read from the record's editor facts, as provider-meta composes it.
    const planned = packageEngine("acmeagentplan", () => undefined);
    const unheldFormat: EngineRecord = {
      ...planned,
      client: { ...planned.client, editor: { ...planned.client.editor, explainFormat: "acme-plan" } },
    };
    await expect(agentEngineDeclarations(unheldFormat, connectionOf("acmeagentplan"), {})).rejects.toThrow(
      'The engine "acmeagentplan" declares the explain format "acme-plan", which LibreDB Studio holds no explain strategy for and admission refuses: a host defect.',
    );
  });

  test("a package engine's address name list is its run's address spelling, the list its completion table states", async () => {
    const id = `acmespell${randomUUID().slice(0, 8)}`;
    const engine = packageEngine(id, (declared) => {
      stateCompletionTable(declared);
      (declared as Record<string, unknown>).objects = {
        ...structuredClone(PLANTED_COMPLETION_MODEL),
        addressNameList: "shelves",
      };
    });
    const { capabilities } = await agentEngineDeclarations(engine, connectionOf(id), {});
    expect(capabilities.addressSpelling).toEqual(statementCompletion().nameLists[0]);

    // A model naming a list its declaration does not hold, which admission refuses, is a host defect.
    const served = engine.source.package;
    if (served === null) throw new Error(`the crafted catalog serves ${id} from no package`);
    const manifest = structuredClone(served.manifest);
    (manifest.engines[0] as unknown as { objects: Record<string, unknown> }).objects.addressNameList = "unheld";
    const unheld: EngineRecord = { ...engine, source: { ...engine.source, package: { ...served, manifest } } };
    await expect(agentEngineDeclarations(unheld, connectionOf(id), {})).rejects.toThrow(
      `The engine "${id}" names the address name list "unheld", which its completion table does not hold and admission refuses: a host defect.`,
    );
  });

  test("a package engine whose model names no address name list states no address spelling", async () => {
    const id = `acmespell${randomUUID().slice(0, 8)}`;
    const engine = packageEngine(id, (declared) => {
      stateCompletionTable(declared);
      (declared as Record<string, unknown>).objects = structuredClone(PLANTED_COMPLETION_MODEL);
    });
    const { capabilities } = await agentEngineDeclarations(engine, connectionOf(id), {});
    expect(Object.hasOwn(capabilities, "addressSpelling")).toBe(false);
  });
});

/**
 * The planted statement tokenizer and its completion table stated on `declared`'s editor language, under a Monaco id
 * of its own.
 */
function stateCompletionTable(declared: EditableEngine): void {
  Object.assign(declared.editor.language as Record<string, unknown>, {
    queryLanguage: "json",
    monacoId: "acme-spelled",
    tokenizerData: statementTokenizer(),
    completionData: statementCompletion(),
  });
}

describe("a package SQL engine's written-in words", () => {
  beforeAll(() => installHostCore(createHostCore(), "test"));
  afterAll(() => {
    forgetHostCore();
    removePlanDriveDataDirs();
  });

  /** Words a model is told its statements are written in, generated at run time so no engine's own words match. */
  const generatedWords = () => `Acme SQL ${randomUUID().slice(0, 8)}, never its native requests`;

  /**
   * The record of a package SQL engine that requests the sql statement language and states `writtenIn` among its SQL
   * statement facts, composed beside a register row granting `rowGrants`, or beside no row where it is null.
   */
  function writing(writtenIn: string | null, rowGrants: Partial<RegisterGrants> | null): EngineRecord {
    const id = plantedEngineId();
    const pkg = admittedFor(
      `acme-written-${randomUUID()}`,
      admittedManifest(id, (engine) => {
        withLoosestClaims(engine);
        withSqlStatements({
          identifierQuoting: null,
          terminator: "none",
          previewTimeWindow: null,
          writtenIn,
          selectRowBound: "limit",
          constantPredicate: true,
          multiRowInsert: true,
        })(engine);
      }),
    );
    const rows = rowGrants === null ? [] : [packageRow(pkg, id, rowGrants)];
    const record = composeServerCatalog([pkg], [], parseGrantRegister(rows, LEGACY_ENGINE_IDS)).engines.get(id);
    if (record === undefined) throw new Error(`the planted catalog serves no ${id}`);
    return record;
  }

  /** The labels `agentEngineDeclarations` answers `record`. */
  async function labelsOf(record: EngineRecord) {
    return (await agentEngineDeclarations(record, connectionOf(record.id), {})).labels;
  }

  test("a package SQL engine's written-in words are its statement language label only under its register row's grant", async () => {
    const words = generatedWords();
    const granted = writing(words, { statementLanguage: "sql" });
    expect(granted.grants.statementLanguage).toBe("sql");
    const labels = await labelsOf(granted);
    expect(labels.statementLanguage).toBe(words);

    // No row, or a row granting no statement language: no label, the labels of an engine stating no words.
    const bare = writing(words, null);
    const ungranted = writing(words, {});
    const silent = writing(null, { statementLanguage: "sql" });
    expect([bare.grants.statementLanguage, ungranted.grants.statementLanguage]).toEqual([null, null]);
    expect(silent.grants.statementLanguage).toBe("sql");
    for (const record of [bare, ungranted, silent]) {
      const answered = await labelsOf(record);
      expect(Object.hasOwn(answered, "statementLanguage")).toBe(false);
      expect(answered).toEqual(await labelsOf(silent));
    }
    // The words are the one member the grant adds.
    const unsaid = Object.fromEntries(Object.entries(labels).filter(([member]) => member !== "statementLanguage"));
    expect(unsaid).toEqual(await labelsOf(silent));
  });

  test("plan mode tells a package SQL engine's written-in words as it tells a legacy label's", async () => {
    const words = generatedWords();
    const granted = await labelsOf(writing(words, { statementLanguage: "sql" }));
    const ungranted = await labelsOf(writing(words, null));
    // A plan drive on one connection whose engine grounds under the operations profile, its labels the legacy
    // provider's own but the statement language: a legacy label of the words, then the package engine's answer.
    const connection = {
      ...connectionOf("duckdb"),
      id: `conn_${randomUUID()}`,
      database: "app",
      user: "reader",
    } as DatabaseConnection;
    const legacy = await factory.readProviderDeclarations(
      connection,
      factory.executionContextFor("agent-operations", {}),
    );
    expect(legacy.labels.statementLanguage).toBeUndefined();
    const statistics = [{ table_schema: "dbo", table_name: "orders", estimated_rows: 1234 }];
    const opening = async (statementLanguage: string | undefined) => {
      const labels = { ...legacy.labels, ...(statementLanguage === undefined ? {} : { statementLanguage }) };
      const drive = await planDriveRefusingReadOnly(
        connection,
        { capabilities: legacy.capabilities, labels },
        statistics,
      );
      expect(drive.status).toBe("succeeded");
      // The inventory line names the time it was read, the one part two drives differ in.
      return drive.opening.replace(/read at epoch \d+ms/, "read at epoch <time>ms");
    };
    const legacyWords = await opening(words);
    expect(legacyWords).toContain(`Write it in ${words}.`);
    expect(await opening(granted.statementLanguage)).toBe(legacyWords);
    // Ungranted, the plan is the one of an engine stating no words.
    const unsaid = await opening(undefined);
    expect(unsaid).not.toContain("Write it in");
    expect(await opening(ungranted.statementLanguage)).toBe(unsaid);
  });
});
