/**
 * The server's composition of what the browser reads of the served engines (src/lib/catalog/served-client-catalog.ts):
 * the client catalog `GET /api/engines` answers, composed once per installed catalog from the served records, and the
 * facts the login page draws, composed from the same records. A read while boot composes the catalog, or after a boot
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
import { MODULE_CLIENT_PACKS } from "@/lib/agent/languages/client";
import type { AgentLanguageClientPack } from "@/lib/agent/languages/pack";
import { servedClientPacks } from "@/lib/agent/languages/server";
import type { ClientAgentRail } from "@/lib/catalog/client-catalog";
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
  servedEngines,
} from "@/lib/db/server-catalog";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { LEGACY_ENGINES } from "@/lib/provider-host/legacy-adapter/records";
import { manifestGrantRows } from "@/lib/provider-host/manifest-grants";
import { LEGACY_ENGINE_IDS } from "@/lib/provider-host/legacy-adapter/identity";
import { gateHoldsGrammar } from "@/lib/sql/dangerous-query";
import {
  admittedFor,
  admittedManifest,
  packageRow,
  plantedPresentation,
  presenting,
  withDeclaredRelative,
  withEngineRecord,
} from "../../../helpers/package-catalog";
import { legacyRegisterEngines } from "../../../helpers/legacy-register";
import { publishedServerCatalog } from "../../../helpers/planted-client-catalog";

/** The showcase order the distribution states. */
const SHOWCASE_ORDER = readShowcaseOrder(
  JSON.parse(readFileSync(path.join(import.meta.dir, "..", "..", "..", "..", SHOWCASE_ORDER_FILE), "utf8")),
);

/** The grants of an engine the browser reads, each Studio's grant from the engine's record. */
const CLIENT_GRANT_KEYS = [
  "agentExecution",
  "agentReadings",
  "confirmExemptForms",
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
    const [first] = LEGACY_ENGINES.keys();
    if (first === undefined) throw new Error("the legacy adapter serves no engine");
    const composed = composeServerCatalog(
      [],
      [{ name: "acme-gone", version: "1.0.0", engines: ["acmecatgone"], code: "PROVIDER_LOAD_FAILED" }],
      STUDIO_GRANT_REGISTER,
    );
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
    const catalog = clientCatalogOf(crafted.engines, crafted.unavailable, gateHoldsGrammar, railOf);
    expect(catalog.engines.map(({ id }) => id)).toEqual([...crafted.engines.keys()]);
    for (const engine of catalog.engines) {
      const record = crafted.engines.get(engine.id);
      if (record === undefined) throw new Error(`no record of ${engine.id}`);
      expect(Object.keys(engine).sort()).toEqual(["agentRail", "client", "grants", "id", "presentation", "relatives"]);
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
      // The rail carries the plan words too where the language states its own, as MQTT's mqttread does.
      const posture = packs[granted as string]?.posture;
      const plan = posture?.plan?.();
      const expected = declared.includes(engine)
        ? {
            reads: posture?.reads(bounds),
            ...(plan === undefined ? {} : { plan: { qualifier: plan.qualifier, title: plan.title, body: plan.body } }),
          }
        : null;
      expect([engine.id, engine.agentRail]).toEqual([engine.id, expected as never]);
    }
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

  test("an engine whose grammar the browser's gate holds none for is served no exempt form, whatever its record grants", () => {
    const form = Object.freeze(["ALTER", "SESSION", "SET"]);
    const manifest = admittedManifest("acmecatforms", (engine) => {
      const grammar = (engine.sqlText as Record<string, Record<string, unknown>>).grammar as Record<string, unknown>;
      grammar.confirmExemptForms = [[...form]];
    });
    const sqlText = manifest.engines[0]?.sqlText;
    if (sqlText === null || sqlText === undefined) throw new Error("the fixture manifest states no SQL text");
    const pkg = admittedFor("acme-cat-forms", manifest);
    const register = parseGrantRegister(
      [
        packageRow(pkg, "acmecatforms", {
          grammarSha256: grammarSha256(sqlText.grammar),
          confirmExemptForms: Object.freeze([form]),
        }),
      ],
      LEGACY_ENGINE_IDS,
    );
    installServerCatalog(composeServerCatalog([pkg], [], register));
    // Vacuity: the record holds the reviewed grammar and grants the form, and Studio's grammar table holds none for it.
    const record = servedEngines().get("acmecatforms");
    expect([record?.grants.reviewedGrammar, record?.grants.confirmExemptForms]).toEqual([true, [form]]);
    expect(gateHoldsGrammar("acmecatforms")).toBe(false);
    const { catalog } = servedClientCatalog();
    const entry = catalog.engines.find(({ id }) => id === "acmecatforms");
    // The grammar review stands as granted; the forms, which no browser module reads for it, are not served.
    expect([entry?.grants.reviewedGrammar, entry?.grants.confirmExemptForms]).toEqual([true, []]);
    // Every bundled engine is served its record's grant, and at least one grants a form.
    const bundled = catalog.engines.filter(({ id }) => LEGACY_ENGINES.has(id));
    expect(bundled.length).toBe(LEGACY_ENGINES.size);
    for (const { id, grants } of bundled) {
      const legacy = LEGACY_ENGINES.get(id);
      if (legacy === undefined) throw new Error(`the legacy adapter serves no ${id}`);
      expect<unknown[]>([id, gateHoldsGrammar(id), grants.confirmExemptForms]).toEqual([
        id,
        true,
        legacy.grants.confirmExemptForms,
      ]);
    }
    expect(bundled.some(({ grants }) => grants.confirmExemptForms.length > 0)).toBe(true);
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
    expect([text.includes(marker), text.includes('"reasons"')]).toEqual([false, false]);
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
    expect(bundled.databaseEngines).toBeGreaterThan(0);
    expect(bundled.agentExecutionEngines).toBeGreaterThan(0);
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
