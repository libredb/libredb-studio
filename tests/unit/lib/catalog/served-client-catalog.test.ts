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
import { parseGrantRegister } from "@libredb/grant-register";
import { AGENT_WORKFLOW_BUDGETS } from "@/lib/agent/execution-policy";
import { engineServerDialect } from "@/lib/agent/languages/engines/server";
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
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { grammarSha256 } from "@/lib/db/grammar-digest";
import { EXTERNAL_DATABASE_TYPES, WIRE_COMPATIBLE_ENGINES } from "@/lib/db/compatibility";
import {
  beginServerCatalogBoot,
  endServerCatalogBootUnfinished,
  forgetServerCatalog,
  installServerCatalog,
  type EngineRecord,
  servedEngines,
} from "@/lib/db/server-catalog";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { LEGACY_ENGINES } from "@/lib/provider-host/legacy-adapter/records";
import { manifestGrantRows } from "@/lib/provider-host/manifest-grants";
import { LEGACY_ENGINE_IDS } from "@/lib/provider-host/legacy-adapter/identity";
import {
  admittedFor,
  admittedManifest,
  type EditableEngine,
  packageRow,
  plantedPresentation,
  presenting,
  withCatalog,
  withDeclaredFields,
  withDeclaredRelative,
  withEngineRecord,
} from "../../../helpers/package-catalog";
import { agentRailOfRecords } from "../../../helpers/bundled-agent-registry";
import { plantedSqlOverlay } from "../../../helpers/planted-sql-overlay";
import { censusOf } from "../../../helpers/engine-census";
import { legacyRegisterEngines } from "../../../helpers/legacy-register";
import { legacyEngineIds } from "../../../helpers/shipped-engines";
import { publishedPackagesAdmitted, publishedServerCatalog } from "../../../helpers/planted-client-catalog";

/** The showcase order the distribution states. */
const SHOWCASE_ORDER = readShowcaseOrder(
  JSON.parse(readFileSync(path.join(import.meta.dir, "..", "..", "..", "..", SHOWCASE_ORDER_FILE), "utf8")),
);

/** The grants of an engine the browser reads, each Studio's grant from the engine's record. */
const CLIENT_GRANT_KEYS = [
  "agentExecution",
  "agentReadings",
  "confirmExemptForms",
  "connectionFieldClasses",
  "decidesAlone",
  "maskingExemptColumns",
  "readsSqlText",
  "reviewedGrammar",
  "sshTunnel",
  "statementLanguage",
  "writeReach",
];

afterEach(() => {
  forgetServerCatalog();
});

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
        reviewedGrammar: !engine.grants.reviewedGrammar,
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
        "agentRail",
        "client",
        "declaredCatalogCapture",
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
    // Nothing installed: the legacy records alone, composed once.
    const bundled = servedClientCatalog();
    expect(servedClientCatalog()).toBe(bundled);
    expect(bundled.catalog.engines.map(({ id }) => id)).toEqual([...LEGACY_ENGINES.keys()]);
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
    expect(installed.catalog.engines.map(({ id }) => id)).toEqual([...LEGACY_ENGINES.keys(), "acmecatonce"]);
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
      members.sqlText = null;
      members.sqlWriting = null;
      members.migrationDdl = null;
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
      LEGACY_ENGINE_IDS,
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

    // Every bundled engine: its record's SQL text, read under its declared explain value.
    for (const id of LEGACY_ENGINES.keys()) {
      const entry = entryOf(id);
      expect([id, entry.sqlText?.declared === recordOf(id).sqlText, entry.sqlText?.explainReading]).toEqual([
        id,
        true,
        "declared",
      ]);
      expect([id, entry.grants.confirmExemptForms]).toEqual([id, recordOf(id).grants.confirmExemptForms]);
    }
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
      (engine as Record<string, unknown>).grants = { grants, reasons: { agentExecution: marker } };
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
    // A migration DDL's reasons are its declared refusal sentences, served with it; no other member is a reasons list.
    const unserved = structuredClone(catalog);
    for (const engine of unserved.engines) delete (engine.client as { migrationDdl?: unknown }).migrationDdl;
    const withoutMigrationDdl = JSON.stringify(unserved);
    expect(text.includes('"migrationDdl"')).toBe(true);
    expect([text.includes(marker), withoutMigrationDdl.includes('"reasons"')]).toEqual([false, false]);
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
    // Each legacy engine's fields its declaration declares for itself, granted by its register row at the classes its
    // census states; no other bundled engine declares a field.
    const legacy = new Set<string>(legacyEngineIds());
    for (const engine of read.engines.filter(({ id }) => id !== "acmecatfields")) {
      const bundled = legacy.has(engine.id)
        ? censusOf(engine.id).declaredFields.map(({ field, class: fieldClass }) => ({ field, class: fieldClass }))
        : [];
      expect<unknown>([engine.id, engine.grants.connectionFieldClasses]).toEqual([engine.id, bundled]);
    }
  });

  test("the login facts count the served engines agent mode executes on and the external engines, a package's included", () => {
    const bundled = loginCatalogFacts();
    // The parity oracle while the bundled lists exist: the served records count what the lists count.
    expect(bundled).toEqual({
      databaseEngines: EXTERNAL_DATABASE_TYPES.length,
      agentExecutionEngines: legacyRegisterEngines("agentExecution").length,
      wireCompatibleNames: WIRE_COMPATIBLE_ENGINES.map(({ name }) => name),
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
    const register = parseGrantRegister([packageRow(pkg, "acmecatlogin", { agentExecution: true })], LEGACY_ENGINE_IDS);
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
    for (const id of LEGACY_ENGINE_IDS) expect([id, presentationOf(id)]).toEqual([id, null]);
  });

  test("the login facts name the bundled relatives, then each served engine's declared relatives in catalog order", () => {
    const bundledNames = WIRE_COMPATIBLE_ENGINES.map(({ name }) => name);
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
    expect(facts.wireCompatibleNames).toEqual([...bundledNames, "Acme Relative One", "Acme Relative Two"]);
    expect(Object.isFrozen(facts.wireCompatibleNames)).toBe(true);
  });
});
