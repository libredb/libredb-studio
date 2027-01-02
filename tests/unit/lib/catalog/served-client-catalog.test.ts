/**
 * The server's composition of what the browser reads of the served engines (src/lib/catalog/served-client-catalog.ts):
 * the client catalog `GET /api/engines` answers, composed once per installed catalog from the served records, each entry
 * stating whether its package declares a catalog capture where the server composes one, and the facts the login page
 * draws, composed from the same records. A read while boot composes the catalog, or after a boot
 * that did not finish, is refused by name, never answered from the bundled set.
 *
 * Every package here is built in memory (tests/helpers/package-catalog.ts), its ids neutral; each case forgets the
 * catalog it installs.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { parseGrantRegister } from "@/lib/grant-register";
import { AGENT_WORKFLOW_BUDGETS } from "@/lib/agent/execution-policy";
import { engineServerDialect } from "@/lib/agent/package-dialect";
import { MODULE_CLIENT_PACKS } from "@/lib/agent/languages/client";
import type { AgentLanguageClientPack } from "@/lib/agent/languages/pack";
import { servedClientPacks } from "@/lib/agent/languages/server";
import { type ClientAgentRail, readClientCatalog } from "@/lib/catalog/client-catalog";
import { clientCatalogOf } from "@/lib/catalog/client-catalog-of";
import { loginShowcaseOf, readShowcaseOrder, SHOWCASE_ORDER_FILE } from "@/lib/catalog/login-showcase";
import {
  ClientCatalogBootUnfinishedError,
  ClientCatalogOrderError,
  loginCatalogFacts,
  servedClientCatalog,
} from "@/lib/catalog/served-client-catalog";
import { canonicalJsonText } from "@/lib/db/canonical-json";
import { type ReviewedGrammarGrant, STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { grammarSha256 } from "@/lib/db/grammar-digest";
import { questionLimitOf } from "@/lib/db/question-limit";
import {
  beginServerCatalogBoot,
  endServerCatalogBootUnfinished,
  forgetServerCatalog,
  installServerCatalog,
  type EngineRecord,
  servedEngines,
  servedPackage,
} from "@/lib/db/server-catalog";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { manifestGrantRows } from "@/lib/provider-host/manifest-grants";
import {
  admittedFor,
  admittedManifest,
  type EditableEngine,
  leavingOut,
  manifestGrants,
  packageRow,
  plantedPresentation,
  presenting,
  withCatalog,
  withDeclaredFields,
  withDeclaredRelative,
  withEngineRecord,
  withStatementLanguageData,
} from "../../../helpers/package-catalog";
import { agentRailOfRecords } from "../../../helpers/bundled-agent-registry";
import { acmetextData } from "../../../helpers/declared-agent-language";
import { plantedSqlOverlay } from "../../../helpers/planted-sql-overlay";
import { SCHEMA_MODEL } from "../../../helpers/server-level-package";
import { publishedPackagesAdmitted, publishedServerCatalog } from "../../../helpers/planted-client-catalog";

/** The showcase order the distribution states. */
const SHOWCASE_ORDER = readShowcaseOrder(
  JSON.parse(readFileSync(path.join(import.meta.dir, "..", "..", "..", "..", SHOWCASE_ORDER_FILE), "utf8")),
);

/** The grants of an engine the browser reads, each Studio's grant from the engine's record. */
const CLIENT_GRANT_KEYS = [
  "agentCredential",
  "agentCredentialRequired",
  "agentExecution",
  "agentReadings",
  "confirmExemptForms",
  "connectionFieldClasses",
  "decidesAlone",
  "exposable",
  "maskingExemptColumns",
  "readRootsRequired",
  "readsSqlText",
  "reviewedGrammar",
  "serverLevelAtCatalogChoice",
  "sshTunnel",
  "statementLanguage",
  "writeReach",
];

afterEach(() => {
  forgetServerCatalog();
});

/**
 * The reviewed grammar grant of `engine` flipped: none where its row reviewed its grammar, and its own statement grammar
 * granted as reviewed where none did.
 *
 * @throws {Error} Naming the engine, for an engine whose grammar no row reviewed that states no grammar to grant.
 */
function flippedReview(engine: EngineRecord): ReviewedGrammarGrant {
  if (engine.grants.reviewedGrammar) return { reviewedGrammar: false, reviewedStatementGrammar: null };
  if (engine.statementGrammar === null) throw new Error(`${engine.id} states no grammar to grant as reviewed`);
  return { reviewedGrammar: true, reviewedStatementGrammar: engine.statementGrammar };
}

describe("served client catalog", () => {
  test("the client catalog of a crafted catalog takes each record's client facts by reference and its grants member by member", () => {
    // The published packages, beside a refused one; the crafted record is the first published engine's.
    const published = publishedPackagesAdmitted();
    const composed = composeServerCatalog(
      published.admitted,
      [{ name: "acme-gone", version: "1.0.0", engines: ["acmecatgone"], code: "PROVIDER_LOAD_FAILED" }],
      STUDIO_GRANT_REGISTER.withPackageRows(published.rows),
    );
    const [first] = composed.engines.keys();
    if (first === undefined) throw new Error("the published catalog serves no engine");
    // A record whose grants differ from its row's: the client catalog reads the record, never Studio's tables.
    const crafted = withEngineRecord(composed, first, (engine) => ({
      ...engine,
      grants: Object.freeze({
        ...engine.grants,
        writeReach: "guarded",
        statementLanguage: "acmecatcrafted",
        agentExecution: !engine.grants.agentExecution,
        decidesAlone: !engine.grants.decidesAlone,
        readsSqlText: !engine.grants.readsSqlText,
        ...flippedReview(engine),
        confirmExemptForms: Object.freeze([Object.freeze(["ACMECRAFTED", "FORM"])]),
      }),
    }));
    // Each entry's rail words are the answer of the composer the caller hands, for that entry's record.
    const rails = new Map<string, ClientAgentRail>();
    const railOf = (record: { readonly id: string }): ClientAgentRail | null => {
      const rail = Object.freeze({
        reads: Object.freeze({ qualifier: `q ${record.id}`, title: `t ${record.id}`, body: `b ${record.id}` }),
      });
      rails.set(record.id, rail);
      return record.id === first ? null : rail;
    };
    const catalog = clientCatalogOf(crafted.engines, crafted.unavailable, railOf);
    expect(catalog.engines.map(({ id }) => id)).toEqual([...crafted.engines.keys()]);
    for (const engine of catalog.engines) {
      const record = crafted.engines.get(engine.id);
      if (record === undefined) throw new Error(`no record of ${engine.id}`);
      expect(Object.keys(engine).sort()).toEqual([
        "agentContainers",
        "agentRail",
        "client",
        "declaredCatalogCapture",
        "declaredColumnValues",
        "declaredObjectTree",
        "grants",
        "id",
        "presentation",
        "relatives",
        "sqlText",
      ]);
      // The SQL text the record states, by reference, served only where the record's grant says a row reviewed it.
      if (record.grants.reviewedGrammar && record.sqlText !== null) {
        expect(engine.sqlText?.declared).toBe(record.sqlText);
        expect(engine.sqlText?.explainReading).toBe(record.explainReading);
      } else {
        expect([engine.id, engine.sqlText]).toEqual([engine.id, null]);
      }
      const rail = engine.id === first ? null : rails.get(engine.id);
      expect(rail).not.toBeUndefined();
      expect(engine.agentRail).toBe(rail as ClientAgentRail | null);
      expect(engine.client).toBe(record.client);
      expect(engine.relatives).toBe(record.relatives);
      expect(engine.presentation).toBe(record.presentation);
      expect(Object.keys(engine.grants).sort()).toEqual(CLIENT_GRANT_KEYS);
      for (const key of CLIENT_GRANT_KEYS) {
        expect<unknown[]>([engine.id, key, engine.grants[key as keyof typeof engine.grants]]).toEqual([
          engine.id,
          key,
          record.grants[key as keyof typeof record.grants],
        ]);
      }
      expect(Object.isFrozen(engine)).toBe(true);
      expect(Object.isFrozen(engine.grants)).toBe(true);
    }
    const craftedEngine = catalog.engines[0];
    expect([
      craftedEngine?.grants.writeReach,
      craftedEngine?.grants.statementLanguage,
      craftedEngine?.grants.confirmExemptForms,
    ]).toEqual(["guarded", "acmecatcrafted", [["ACMECRAFTED", "FORM"]]]);
    expect(catalog.unavailable).toEqual([{ id: "acmecatgone", codes: ["PROVIDER_LOAD_FAILED"] }]);
    expect(Object.keys(catalog).sort()).toEqual(["engines", "unavailable"]);
    expect([Object.isFrozen(catalog), Object.isFrozen(catalog.engines), Object.isFrozen(catalog.unavailable)]).toEqual([
      true,
      true,
      true,
    ]);
  });

  test("an entry states its package's declared capture exactly where the server's dialect composes one", async () => {
    const capture = { kinds: ["columns"] as const, kindWords: [], build: () => new Map() };
    const plants = [
      plantedSqlOverlay({ capture }),
      plantedSqlOverlay({ capture, grantsLanguage: false }),
      plantedSqlOverlay(),
    ];
    for (const planted of plants) {
      const catalog = clientCatalogOf(
        planted.catalog.engines,
        planted.catalog.unavailable,
        agentRailOfRecords(planted.catalog.engines),
      );
      // oxlint-disable-next-line no-await-in-loop -- one installed catalog at a time.
      await withCatalog(planted.catalog, () => {
        for (const entry of catalog.engines) {
          const composed = engineServerDialect(entry.id).catalogCapture !== "unsupported";
          const bundled = planted.catalog.engines.get(entry.id)?.source.package === null;
          // A bundled engine's capture is its row of the client registry, so its entry states none.
          expect([entry.id, entry.declaredCatalogCapture]).toEqual([entry.id, bundled ? false : composed]);
        }
      });
    }
    const declaring = plants.map(
      (planted) =>
        clientCatalogOf(planted.catalog.engines, planted.catalog.unavailable, () => null).engines.find(
          ({ id }) => id === planted.id,
        )?.declaredCatalogCapture,
    );
    expect(declaring).toEqual([true, false, false]);
  });

  test("an entry states that column values are declared exactly where the granted dialect declares their reading", () => {
    const { engines, unavailable } = publishedServerCatalog();
    const statedOf = (records: typeof engines) =>
      clientCatalogOf(records, unavailable, () => null).engines.filter((entry) => entry.declaredColumnValues);
    const declaring = [...engines.values()].filter(
      ({ declaration }) => declaration.agent?.overlay?.dialect?.columnValues !== undefined,
    );
    expect(declaring.length).toBeGreaterThan(0);
    expect(declaring.length).toBeLessThan(engines.size);
    expect(statedOf(engines).map(({ id }) => id)).toEqual(declaring.map(({ id }) => id as string));
    // A dialect no register row grants is read by nobody, so its reading counts for nothing.
    const ungranted = declaring.map((record): [string, EngineRecord] => [
      record.id as string,
      { ...record, grants: { ...record.grants, statementLanguage: null } },
    ]);
    expect(statedOf(new Map(ungranted))).toEqual([]);
  });

  test("an entry states the object tree exactly where the engine's package offers it", () => {
    const { engines, unavailable } = publishedServerCatalog();
    const stated = clientCatalogOf(engines, unavailable, () => null).engines.map(
      ({ id, declaredObjectTree }): [string, boolean] => [id, declaredObjectTree],
    );
    const offered = [...engines.values()].map((record): [string, boolean] => [
      record.id as string,
      servedPackage(record).manifest.calls.objects?.tree === "offered",
    ]);
    expect(stated).toEqual(offered);
    // Both answers are among the published engines, one with an object model and no tree included.
    expect(new Set(stated.map(([, tree]) => tree))).toEqual(new Set([true, false]));
    const modelled = stated.filter(([id, tree]) => !tree && engines.get(id)?.client.objectModel !== null);
    expect(modelled.length).toBeGreaterThan(0);
  });

  describe("what a question to the agent can be limited to", () => {
    const DATABASE = { id: "catalog", label: "Database", labelPlural: "Databases" };
    const SCHEMA = { id: "schema", label: "Schema", labelPlural: "Schemas" };
    const words = ({ label, labelPlural }: typeof SCHEMA) => ({ label, labelPlural });
    /** The entry of an engine whose object model is the planted one with `model` over it. */
    const limited = (model: Record<string, unknown> | null) => {
      const id = "acmelimited";
      const manifest = admittedManifest(id, (declared) => {
        if (model !== null) declared.objects = { ...structuredClone(SCHEMA_MODEL), ...model } as never;
      });
      const { engines } = composeServerCatalog([admittedFor(`${id}-package`, manifest)], [], STUDIO_GRANT_REGISTER);
      return clientCatalogOf(engines, new Map(), () => null).engines[0]?.agentContainers;
    };

    test.each([
      ["one level", { containerLevels: [SCHEMA] }, { levels: [words(SCHEMA)], reads: "all" }],
      [
        "two levels, the outer one first",
        { containerLevels: [DATABASE, SCHEMA] },
        { levels: [words(DATABASE), words(SCHEMA)], reads: "all" },
      ],
      ["no level", { containerLevels: [] }, null],
      ["no object model", null, null],
      [
        "a session that reads its own container",
        { containerLevels: [SCHEMA], agentWalkScope: { mode: "session-default" } },
        { levels: [words(SCHEMA)], reads: "default" },
      ],
      ["a session that lists nothing", { containerLevels: [SCHEMA], agentWalkScope: { mode: "none" } }, null],
    ])("%s", (_, model, stated) => {
      expect(limited(model)).toEqual(stated as never);
    });

    test("the database of a connection that reaches a whole server is no level", () => {
      const { engines, unavailable } = publishedServerCatalog();
      const whole = clientCatalogOf(engines, unavailable, () => null).engines.flatMap(
        ({ id, grants, agentContainers }) =>
          grants.serverLevelAtCatalogChoice === null || agentContainers === null
            ? []
            : [{ id, grants, agentContainers }],
      );
      expect(whole.length).toBeGreaterThan(0);
      for (const { id, grants, agentContainers } of whole) {
        const labels = agentContainers.levels.map(({ label }) => label);
        expect([id, labels.includes(grants.serverLevelAtCatalogChoice?.label ?? "")]).toEqual([id, false]);
      }
    });

    test("every published engine states what the route takes a choice by, and nothing where that is nothing", () => {
      const { engines, unavailable } = publishedServerCatalog();
      const stated = clientCatalogOf(engines, unavailable, () => null).engines;
      const limitOf = (id: string) => questionLimitOf(engines.get(id) as EngineRecord);
      const without = (ids: readonly { readonly id: string }[]) => ids.map(({ id }) => id);
      expect(without(stated.filter(({ agentContainers }) => agentContainers === null))).toEqual(
        without(stated.filter(({ id }) => limitOf(id).kind === "none")),
      );
      expect(stated.some(({ id }) => limitOf(id).kind === "none")).toBe(true);
      for (const { id, agentContainers } of stated) {
        const limit = limitOf(id);
        if (limit.kind === "none") continue;
        const levels = limit.levels.map(({ label, labelPlural }) => ({ label, labelPlural }));
        expect([id, agentContainers]).toEqual([id, { levels, reads: limit.reads }]);
      }
    });

    test("an engine with levels whose requests Studio cannot read for names states nothing", () => {
      const data = acmetextData("acmelimitedtext", "run_acmelimited_read");
      const manifest = admittedManifest("acmeunread", (declared) => {
        declared.objects = { ...structuredClone(SCHEMA_MODEL), containerLevels: [SCHEMA] } as never;
        declared.agent = { statementLanguage: data.name };
        withStatementLanguageData(declared, data);
      });
      const { engines } = composeServerCatalog(
        [admittedFor("acmeunread-package", manifest)],
        [],
        STUDIO_GRANT_REGISTER,
      );
      const granted = [...engines].map(([id, record]): [string, EngineRecord] => [
        id,
        { ...record, grants: { ...record.grants, statementLanguage: data.name } },
      ]);
      expect(granted.map(([, record]) => record.statementLanguageData?.name)).toEqual([data.name]);
      expect(clientCatalogOf(new Map(granted), new Map(), () => null).engines[0].agentContainers).toBeNull();
    });
  });

  test("the client catalog composes each engine's rail words from the server's registry of client facets", () => {
    const bounds = AGENT_WORKFLOW_BUDGETS.investigation.policy.budgets;
    // The published catalog, whose listed packages state languages as data, so the census reads composed rail words.
    installServerCatalog(publishedServerCatalog());
    const { catalog } = servedClientCatalog();
    const packs = servedClientPacks() as Readonly<Record<string, AgentLanguageClientPack>>;
    const declared = catalog.engines.filter(({ grants }) => {
      const granted = grants.statementLanguage;
      return granted !== null && !Object.hasOwn(MODULE_CLIENT_PACKS, granted);
    });
    // Vacuity: the published set grants at least one engine a language declared as data.
    expect(declared.length).toBeGreaterThan(0);
    for (const engine of catalog.engines) {
      const granted = engine.grants.statementLanguage;
      // The rail carries the plan words too where the language states its own, as MQTT's mqttread does, and the words
      // of its curated readings where it states one, as Kubernetes' kubectl does.
      const posture = packs[granted as string]?.posture;
      const plan = posture?.plan?.();
      const readings = packs[granted as string]?.readingWords;
      const expected = declared.includes(engine)
        ? {
            reads: posture?.reads(bounds),
            ...(plan === undefined ? {} : { plan: { qualifier: plan.qualifier, title: plan.title, body: plan.body } }),
            ...(readings === undefined ? {} : { readings }),
          }
        : null;
      expect([engine.id, engine.agentRail]).toEqual([engine.id, expected as never]);
    }
    // Vacuity: the published set holds an engine whose language states curated readings.
    expect(declared.some(({ agentRail }) => agentRail?.readings !== undefined)).toBe(true);
  });

  test("the client catalog is composed once per installed catalog, and a read while boot composes it or after a boot that did not finish is refused by name", () => {
    // Nothing installed: no engine, composed once.
    const bundled = servedClientCatalog();
    expect(servedClientCatalog()).toBe(bundled);
    expect(bundled.catalog.engines.map(({ id }) => id)).toEqual([]);
    expect(bundled.catalog.unavailable).toEqual([]);
    expect(bundled.text).toBe(canonicalJsonText(bundled.catalog, "client catalog"));
    expect(bundled.etag).toBe(`"${createHash("sha256").update(bundled.text).digest("hex")}"`);
    const bundledFacts = loginCatalogFacts();
    expect(loginCatalogFacts()).toBe(bundledFacts);

    // An installed catalog is composed anew, once, and never answered from the earlier composition.
    installServerCatalog(
      composeServerCatalog([admittedFor("acme-cat-once", admittedManifest("acmecatonce"))], [], STUDIO_GRANT_REGISTER),
    );
    const installed = servedClientCatalog();
    expect(installed).not.toBe(bundled);
    expect(servedClientCatalog()).toBe(installed);
    expect(installed.catalog.engines.map(({ id }) => id)).toEqual(["acmecatonce"]);
    expect(installed.etag).not.toBe(bundled.etag);
    const installedFacts = loginCatalogFacts();
    expect(installedFacts).not.toBe(bundledFacts);
    expect(loginCatalogFacts()).toBe(installedFacts);

    // A read while boot composes the catalog.
    forgetServerCatalog();
    beginServerCatalogBoot();
    expect(() => servedClientCatalog()).toThrow(ClientCatalogOrderError);
    expect(() => servedClientCatalog()).toThrow(
      "The client catalog was read while the server's engine catalog was still being composed at boot. Boot installs the catalog before the server serves any request, so this read is a defect of Studio's own composition order.",
    );
    expect(() => loginCatalogFacts()).toThrow(
      "The login page's engine facts were read while the server's engine catalog was still being composed at boot. Boot installs the catalog before the server serves any request, so this read is a defect of Studio's own composition order.",
    );

    // A read after a boot that ended by an error before it installed the catalog.
    endServerCatalogBootUnfinished();
    expect(() => servedClientCatalog()).toThrow(ClientCatalogBootUnfinishedError);
    expect(() => servedClientCatalog()).toThrow(
      "The client catalog was read after the server's engine catalog's boot began and did not finish: the boot ended by an error before it installed the catalog, so no engine is served.",
    );
    expect(() => loginCatalogFacts()).toThrow(
      "The login page's engine facts were read after the server's engine catalog's boot began and did not finish: the boot ended by an error before it installed the catalog, so no engine is served.",
    );
    const order = new ClientCatalogOrderError("The client catalog was");
    const unfinished = new ClientCatalogBootUnfinishedError("The client catalog was");
    expect([order.name, unfinished.name]).toEqual(["ClientCatalogOrderError", "ClientCatalogBootUnfinishedError"]);
  });

  test("with every engine in use the answer has the two lists it always had, and its text is theirs alone", async () => {
    await withCatalog(publishedServerCatalog(), () => {
      const { catalog, text } = servedClientCatalog();
      expect(Object.keys(catalog)).toEqual(["engines", "unavailable"]);
      expect(text).toBe(
        canonicalJsonText({ engines: catalog.engines, unavailable: catalog.unavailable }, "client catalog"),
      );
    });
  });

  test("the engines not in use follow in the picker's order, each with its name, its products and its paste starts alone", async () => {
    const published = publishedServerCatalog();
    await withCatalog(leavingOut(published, "sqlite", "postgres", "kafka"), () => {
      const { catalog, text } = servedClientCatalog();
      expect(Object.keys(catalog)).toEqual(["engines", "unavailable", "notInUse"]);
      expect(catalog.engines).toHaveLength(published.engines.size - 3);
      // The external engines by name, then the embedded one.
      expect(catalog.notInUse?.map(({ name }) => name)).toEqual(["Apache Kafka", "PostgreSQL", "SQLite"]);
      for (const engine of catalog.notInUse ?? []) {
        expect(Object.keys(engine).sort()).toEqual(["id", "name", "pastePrefixes", "products"]);
        expect(engine.products).toEqual(
          published.engines.get(engine.id)?.relatives.map(({ product }) => product) ?? [],
        );
      }
      expect(catalog.notInUse?.[1]?.pastePrefixes).toContain("postgres://");
      expect([Object.isFrozen(catalog.notInUse), Object.isFrozen(catalog.notInUse?.[0])]).toEqual([true, true]);
      expect(readClientCatalog(JSON.parse(text))).toEqual(JSON.parse(JSON.stringify(catalog)));
    });
  });

  test("a package engine's declared grammar facts are served only where its record reviews them", () => {
    const form = Object.freeze(["ALTER", "SESSION", "SET"]);
    const withForm = (engine: EditableEngine) => {
      const grammar = (engine.sqlText as Record<string, Record<string, unknown>>).grammar as Record<string, unknown>;
      grammar.confirmExemptForms = [[...form]];
    };
    const reviewedManifest = admittedManifest("acmecatforms", withForm);
    const unreviewedManifest = admittedManifest("acmecatformsnorow", withForm);
    const silentManifest = admittedManifest("acmecatnosqltext", (engine) => {
      const members = engine as Record<string, unknown>;
      delete members.sqlText;
      delete members.sqlWriting;
      delete members.migrationDdl;
    });
    const sqlText = reviewedManifest.engines[0]?.sqlText;
    if (sqlText === null || sqlText === undefined) throw new Error("the fixture manifest states no SQL text");
    const reviewed = admittedFor("acme-cat-forms", reviewedManifest);
    const unreviewed = admittedFor("acme-cat-forms-norow", unreviewedManifest);
    const silent = admittedFor("acme-cat-nosqltext", silentManifest);
    const register = parseGrantRegister(
      [
        packageRow(reviewed, "acmecatforms", {
          grammarSha256: grammarSha256(sqlText.grammar),
          confirmExemptForms: Object.freeze([form]),
        }),
      ],
      [],
    );
    installServerCatalog(composeServerCatalog([reviewed, unreviewed, silent], [], register));
    const { catalog } = servedClientCatalog();
    const entryOf = (id: string) => {
      const entry = catalog.engines.find((engine) => engine.id === id);
      if (entry === undefined) throw new Error(`the client catalog serves no ${id}`);
      return entry;
    };
    const recordOf = (id: string) => {
      const record = servedEngines().get(id);
      if (record === undefined) throw new Error(`the server catalog serves no ${id}`);
      return record;
    };

    expect(catalog.engines.some(({ grants }) => grants.confirmExemptForms.length > 0)).toBe(true);

    // Reviewed: served with both explain values, its exempt forms as granted, exactly these members.
    const served = entryOf("acmecatforms");
    expect(Object.keys(served.sqlText ?? {}).sort()).toEqual(["declared", "explainReading"]);
    expect(Object.keys(served.sqlText?.declared ?? {}).sort()).toEqual([
      "completion",
      "grammar",
      "readsSqlText",
      "updateTarget",
    ]);
    expect(served.sqlText?.declared).toBe(recordOf("acmecatforms").sqlText as NonNullable<EngineRecord["sqlText"]>);
    expect(served.sqlText?.declared.grammar).toBe(sqlText.grammar);
    expect(served.sqlText?.explainReading).toBe("either");
    expect([served.grants.reviewedGrammar, served.grants.confirmExemptForms]).toEqual([true, [form]]);

    // No row: the record states the SQL text, and the browser is served none of it and no exempt form.
    const norow = entryOf("acmecatformsnorow");
    expect(recordOf("acmecatformsnorow").sqlText).not.toBeNull();
    expect([norow.sqlText, norow.grants.reviewedGrammar, norow.grants.confirmExemptForms]).toEqual([null, false, []]);

    // No SQL text stated: none on the record and none served.
    expect([recordOf("acmecatnosqltext").sqlText, entryOf("acmecatnosqltext").sqlText]).toEqual([null, null]);
  });

  test("a package manifest's grants reach no client: its served entry carries only Studio's client grants", () => {
    const marker = randomUUID();
    const manifest = admittedManifest("acmecatgranted", (engine) => {
      const { grants } = packageRow({ name: "acme-cat-granted", version: "1.0.0", digest: "" }, "acmecatgranted", {
        agentExecution: true,
      });
      (engine as Record<string, unknown>).grants = {
        grants: manifestGrants(grants),
        reasons: { agentExecution: marker },
      };
    });
    const pkg = admittedFor("acme-cat-granted", manifest);
    const register = STUDIO_GRANT_REGISTER.withPackageRows(manifestGrantRows(pkg, manifest));
    installServerCatalog(composeServerCatalog([pkg], [], register));
    const { catalog } = servedClientCatalog();
    const entry = catalog.engines.find(({ id }) => id === "acmecatgranted");
    // Vacuity: the manifest's grant reached the record the client catalog is composed from.
    expect(entry?.grants.agentExecution).toBe(true);
    expect(Object.keys(entry?.grants ?? {}).sort()).toEqual(CLIENT_GRANT_KEYS);
    const text = JSON.stringify(catalog);
    // No member of the served catalog is a reasons list, the migration DDL's included.
    expect(text.includes('"migrationDdl"')).toBe(true);
    expect([text.includes(marker), text.includes('"reasons"')]).toEqual([false, false]);
  });

  test("the client catalog serves each declared field's granted class beside the engine's other grants", () => {
    const manifest = admittedManifest(
      "acmecatfields",
      withDeclaredFields([
        { name: "plannedRoute", class: "identity", cacheKey: false },
        { name: "shownNote", class: "public", cacheKey: false },
        { name: "ungrantedNote", class: "public", cacheKey: false },
        { name: "tenantPhrase", class: "secret", cacheKey: true },
      ]),
    );
    const pkg = admittedFor("acme-cat-fields", manifest);
    const register = STUDIO_GRANT_REGISTER.withPackageRows([
      packageRow(pkg, "acmecatfields", {
        connectionFieldClasses: [
          { field: "plannedRoute", class: "identity" },
          { field: "shownNote", class: "public" },
        ],
      }),
    ]);
    installServerCatalog(composeServerCatalog([pkg], [], register));
    const { catalog } = servedClientCatalog();
    // The body the browser parses: a JSON round trip, read as the store reads it.
    const read = readClientCatalog(JSON.parse(JSON.stringify(catalog)));
    const entry = read.engines.find(({ id }) => id === "acmecatfields");

    expect(entry?.grants.connectionFieldClasses).toEqual([
      { field: "plannedRoute", class: "identity" },
      { field: "shownNote", class: "public" },
      { field: "ungrantedNote", class: "secret" },
      { field: "tenantPhrase", class: "secret" },
    ]);
    // No other engine of the catalog declares a field.
    for (const engine of read.engines.filter(({ id }) => id !== "acmecatfields")) {
      expect<unknown>([engine.id, engine.grants.connectionFieldClasses]).toEqual([engine.id, []]);
    }
  });

  test("the login facts count the served engines agent mode executes on and the external engines, a package's included", () => {
    const bundled = loginCatalogFacts();
    expect(bundled).toEqual({
      databaseEngines: 0,
      agentExecutionEngines: 0,
      wireCompatibleNames: [],
      showcase: loginShowcaseOf(servedEngines().values(), SHOWCASE_ORDER),
    });
    // No bundled engine is left since LibreDB's move into its provider package, the last legacy engine's; the package
    // engine below is counted on top of none (backlog PP398).
    expect(bundled.databaseEngines).toBe(0);
    expect(bundled.agentExecutionEngines).toBe(0);
    expect(Object.isFrozen(bundled)).toBe(true);
    expect(Object.isFrozen(bundled.wireCompatibleNames)).toBe(true);

    // A package's external engine whose row grants agent execution counts in both.
    const pkg = admittedFor("acme-cat-login", admittedManifest("acmecatlogin"));
    expect(pkg.manifest.engines[0]?.location).toBe("external");
    const register = parseGrantRegister([packageRow(pkg, "acmecatlogin", { agentExecution: true })], []);
    installServerCatalog(composeServerCatalog([pkg], [], register));
    expect(loginCatalogFacts()).toEqual({
      databaseEngines: bundled.databaseEngines + 1,
      agentExecutionEngines: bundled.agentExecutionEngines + 1,
      wireCompatibleNames: bundled.wireCompatibleNames,
      showcase: loginShowcaseOf(servedEngines().values(), SHOWCASE_ORDER),
    });
  });

  test("a package engine's declared presentation is served as declared, and an engine that declares none is served null", () => {
    const presentation = plantedPresentation();
    installServerCatalog(
      composeServerCatalog(
        [
          admittedFor("acme-cat-pres", admittedManifest("acmecatpres", presenting(presentation))),
          admittedFor("acme-cat-bare", admittedManifest("acmecatbare")),
        ],
        [],
        STUDIO_GRANT_REGISTER,
      ),
    );
    // The body GET /api/engines answers, parsed as the browser parses it.
    const served = JSON.parse(servedClientCatalog().text) as ReturnType<typeof servedClientCatalog>["catalog"];
    const presentationOf = (id: string) => served.engines.find((engine) => engine.id === id)?.presentation;

    expect(presentationOf("acmecatpres")).toEqual(presentation);
    expect(presentationOf("acmecatbare")).toBeNull();
  });

  test("the page's catalog serves the standard word as the engine's SQL writing", () => {
    const standard = admittedManifest("acmecatstandard", (engine) => {
      (engine as Record<string, unknown>).sqlWriting = "standard";
    });
    installServerCatalog(composeServerCatalog([admittedFor("acme-cat-standard", standard)], [], STUDIO_GRANT_REGISTER));
    // The body GET /api/engines answers, parsed as the browser parses it.
    const served = JSON.parse(servedClientCatalog().text) as ReturnType<typeof servedClientCatalog>["catalog"];

    expect(served.engines.find((engine) => engine.id === "acmecatstandard")?.client.sqlWriting).toBe("standard");
  });

  test("the login facts name each served engine's declared relatives in catalog order", () => {
    const relativeOf = (id: string, product: string) =>
      admittedFor(
        `acme-cat-${id}`,
        admittedManifest(id, undefined, [], (manifest) =>
          withDeclaredRelative(manifest, id, { product, tested: ["1.0"], notes: ["A declared note."] }),
        ),
      );
    installServerCatalog(
      composeServerCatalog(
        [
          relativeOf("acmecatrelone", "Acme Relative One"),
          admittedFor("acme-cat-plain", admittedManifest("acmecatplain")),
          relativeOf("acmecatreltwo", "Acme Relative Two"),
        ],
        [],
        STUDIO_GRANT_REGISTER,
      ),
    );
    const facts = loginCatalogFacts();
    expect(facts.wireCompatibleNames).toEqual(["Acme Relative One", "Acme Relative Two"]);
    expect(Object.isFrozen(facts.wireCompatibleNames)).toBe(true);
  });
});
