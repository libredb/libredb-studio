import { legacyAgentEngine } from "../../../helpers/legacy-agent-engine";
import { describe, expect, test } from "bun:test";
import { parseGrantRegister } from "@libredb/grant-register";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { composeEstimatingExplain } from "@/lib/agent/composed-sql";
import { engineClientPack, engineFamily, enginesSupporting } from "@/lib/agent/languages/engines/client";
import { agentEnginePack } from "@/lib/agent/languages/engines/index";
import { engineServerDialect, engineServerOverlay, runServerPack } from "@/lib/agent/languages/engines/server";
import { agentLanguagePack } from "@/lib/agent/languages/index";
import { INFLUXQL_PACK } from "@/lib/agent/languages/influxql/index";
import { WEAVIATEAPI_PACK } from "@/lib/agent/languages/weaviateapi/index";
import { QDRANTAPI_PACK } from "@/lib/agent/languages/qdrantapi/index";
import { CYPHER_PACK } from "@/lib/agent/languages/cypher/index";
import { MILVUSRPC_PACK } from "@/lib/agent/languages/milvusrpc/index";
import { REDISCLI_PACK } from "@/lib/agent/languages/rediscli/index";
import { ETCDCTL_PACK } from "@/lib/agent/languages/etcdctl/index";
import { OXIACLI_PACK } from "@/lib/agent/languages/oxiacli/index";
import { RABBITREAD_PACK } from "@/lib/agent/languages/rabbitread/index";
import { S3API_PACK } from "@/lib/agent/languages/s3api/index";
import { FSQUERY_PACK } from "@/lib/agent/languages/fsquery/index";
import { SNMPGET_PACK } from "@/lib/agent/languages/snmpget/index";
import { NETCONFRPC_PACK } from "@/lib/agent/languages/netconfrpc/index";
import { MODBUSREAD_PACK } from "@/lib/agent/languages/modbusread/index";
import { PROMQL_PACK } from "@/lib/agent/languages/promql/index";
import { OPCUAREAD_PACK } from "@/lib/agent/languages/opcuaread/index";
import { MTCONNECTREAD_PACK } from "@/lib/agent/languages/mtconnectread/index";
import { KUBECTL_PACK } from "@/lib/agent/languages/kubectl/index";
import { LIBREDBKV_PACK } from "@/lib/agent/languages/libredbkv/index";
import { MONGO_PACK } from "@/lib/agent/languages/mongo/index";
import { defineOverlay, ENGINE_OVERRIDABLE_SERVER_MEMBERS } from "@/lib/agent/languages/overlay";
import type { AgentEngineClientDialect, AgentEngineServerDialect } from "@/lib/agent/languages/pack";
import { languageServerPack } from "@/lib/agent/languages/server";
import * as POSTGRES from "@/lib/agent/languages/sql/engines/postgres";
import { SQL_PACK } from "@/lib/agent/languages/sql/index";
import { ProviderUnavailableError, UnknownProviderError } from "@/lib/db/errors";
import { createDatabaseProvider, executionContextFor } from "@/lib/db/factory";
import { serverCatalogInstalled } from "@/lib/db/server-catalog";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { typeIdRefusal } from "@/lib/db/type-id";
import { LEGACY_ENGINE_IDS } from "@/lib/provider-host/legacy-adapter/identity";
import { getExplainStrategy } from "@/lib/explain";
import type { DatabaseType } from "@/lib/types";
import { censusConnection } from "../../../helpers/census-connection";
import { SHIPPED_DATABASE_TYPES } from "@/lib/db/compatibility";
import { legacyStatementLanguageTable } from "../../../helpers/legacy-register";
import {
  admittedFor,
  admittedManifest,
  packageRow,
  withCatalog,
  withLoosestClaims,
} from "../../../helpers/package-catalog";
import { plantedSqlOverlay } from "../../../helpers/planted-sql-overlay";
import { shippedDeclaredLanguage } from "../../../helpers/shipped-declared-language";
import { type AgentDialectCensus, censusOf } from "../../../helpers/engine-census";
import { legacyEngineIds, shippedEngines } from "../../../helpers/shipped-engines";
import {
  BUNDLED_CLIENT_PACKS,
  DECLARED_AGENT_LANGUAGES,
  languageClientPack,
} from "../../../helpers/bundled-agent-registry";
import { DEFAULT_SQL_GRAMMAR } from "@libredb/provider-sdk/sql";

/** The grammar handed to every format's strategy here: the statements these cases explain read the same under any grammar. */
const HANDED_GRAMMAR = DEFAULT_SQL_GRAMMAR;

const statementLanguage = legacyStatementLanguageTable();

/**
 * The engine overlays (#1821): one engine's pack is its family's pack with the engine's dialect laid on, and nothing
 * else. Held member for member against the family pack, so a reader moved from `agentLanguagePack` onto
 * `agentEnginePack` reads what it read before.
 */

const ALL_TYPES = SHIPPED_DATABASE_TYPES;
const ENGINES = ALL_TYPES.filter((type) => statementLanguage[type] !== null);
const SQL_ENGINES = ENGINES.filter((type) => statementLanguage[type] === "sql");

/** The agent dialect `type`'s census module states (tests/helpers/engine-census/); only called for a SQL engine. */
const censusDialect = (type: string): AgentDialectCensus => {
  const dialect = censusOf(type).agentDialect;
  if (dialect === null) throw new Error(`${type}'s census module states no agent dialect`);
  return dialect;
};

/** The SQL engines whose census dialect satisfies `holds`, in `SQL_ENGINES` order. */
const censusStating = (holds: (dialect: AgentDialectCensus) => boolean): (typeof SQL_ENGINES)[number][] =>
  SQL_ENGINES.filter((type) => holds(censusDialect(type)));

/** The merged view's members: every dialect-bound member of every family. */
const SERVER_DIALECT_MEMBERS: readonly (keyof AgentEngineServerDialect)[] = [
  "catalogRead",
  "planEstimate",
  "profileComposition",
  "statistics",
  "catalogCapture",
];

/** The client view's members: the server members a browser asks about, each only as present or not. */
const CLIENT_DIALECT_MEMBERS: readonly (keyof AgentEngineClientDialect)[] = [
  "catalogRead",
  "planEstimate",
  "catalogCapture",
];

/** Studio's statement language modules, each with its engine overlay modules under its `engines/` directory. */
const LANGUAGES = path.resolve(import.meta.dir, "../../../../src/lib/agent/languages");

/** An overlay module's source exports a server overlay by name; a helper beside it (a DDL reader) does not. */
const EXPORTS_AN_OVERLAY = /^export const \w+_SERVER_OVERLAY\b/m;

/**
 * Every engine overlay module the tree holds, keyed `<language>/engines/<module>`: each module under
 * src/lib/agent/languages/<language>/engines/ whose source exports an overlay, read from the directory and imported
 * when this file loads, so a module that leaves the tree with its engine leaves this map with it.
 */
const ENGINE_MODULES: Readonly<Record<string, Readonly<Record<string, unknown>>>> = Object.fromEntries(
  await Promise.all(
    readdirSync(LANGUAGES, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && existsSync(path.join(LANGUAGES, entry.name, "engines")))
      .flatMap(({ name: language }) =>
        readdirSync(path.join(LANGUAGES, language, "engines"))
          .filter((file) => file.endsWith(".ts"))
          .filter((file) =>
            EXPORTS_AN_OVERLAY.test(readFileSync(path.join(LANGUAGES, language, "engines", file), "utf8")),
          )
          .map((file) => `${language}/engines/${file.slice(0, -".ts".length)}`),
      )
      .map(async (module) => [module, await import(pathToFileURL(path.join(LANGUAGES, `${module}.ts`)).href)] as const),
  ),
);

/** Every overlay an engine module exports, named `<module>#<export>`. */
const exportedOverlays = (): readonly (readonly [string, object])[] =>
  Object.entries(ENGINE_MODULES)
    .flatMap(([module, exports]) =>
      Object.entries(exports).map(([name, overlay]) => [`${module}#${name}`, overlay as object] as const),
    )
    .filter(([name]) => /_SERVER_OVERLAY$/.test(name));

const without = (facet: object, key: string): Record<string, unknown> =>
  Object.fromEntries(Object.entries(facet).filter(([name]) => name !== key));

describe("the engine registry", () => {
  test("holds the engines that speak a statement language, in catalog order", () => {
    // Vacuity over every shipped engine's grants: some speak a language and some none, and some speak SQL.
    const speaking = shippedEngines().filter(({ grants }) => grants.statementLanguage !== null);
    expect(speaking.length).toBeGreaterThan(0);
    expect(speaking.length).toBeLessThan(shippedEngines().length);
    expect(speaking.filter(({ grants }) => grants.statementLanguage === "sql").length).toBeGreaterThan(0);
    const legacy = speaking.filter(({ layout }) => layout === "legacy");
    expect<readonly string[]>(ENGINES).toEqual(legacy.map(({ id }) => id));
    expect<readonly string[]>(SQL_ENGINES).toEqual(
      legacy.filter(({ grants }) => grants.statementLanguage === "sql").map(({ id }) => id),
    );
  });

  test.each(ALL_TYPES)("%s has a client pack exactly when it speaks a language, over that language's facet", (type) => {
    const language = statementLanguage[type];
    if (language === null) {
      expect(() => engineClientPack(legacyAgentEngine(type), BUNDLED_CLIENT_PACKS)).toThrow(
        new Error(`no engine pack for ${type}`),
      );
    } else if (language === "sql") {
      // A SQL engine's client overlay holds its client dialect, laid over SQL's own facet member for member.
      const pack = engineClientPack(legacyAgentEngine(type), BUNDLED_CLIENT_PACKS);
      const client = languageClientPack(language);
      expect(Object.keys(without(pack, "dialect"))).toEqual(Object.keys(client));
      for (const [member, value] of Object.entries(without(pack, "dialect"))) {
        expect(value).toBe((client as unknown as Record<string, unknown>)[member]);
      }
      expect(pack.dialect).toBeDefined();
    } else {
      // A family with no client dialect gives its engines an empty overlay, so the facet is the family's own object.
      expect(engineClientPack(legacyAgentEngine(type), BUNDLED_CLIENT_PACKS)).toBe(languageClientPack(language));
    }
  });

  test("a name that is no engine has no pack, inherited names included", () => {
    expect(() =>
      engineClientPack({ id: "toString", grants: { statementLanguage: null } }, BUNDLED_CLIENT_PACKS),
    ).toThrow(new Error("no engine pack for toString"));
    // The resolver reads the engine's record first: a name the server catalog serves no record of is refused by it.
    expect(() => agentEnginePack("toString")).toThrow(UnknownProviderError);
    expect(() => agentEnginePack("spark")).toThrow(
      new Error("no engine pack for spark: Studio grants it no statement language"),
    );
  });

  test("every engine module's server overlay holds a dialect and overridable members (ruling 2)", () => {
    const exported = exportedOverlays();
    // Each engine's module exports its server overlay; its client row is generated from its declaration.
    const engineModules = Object.keys(ENGINE_MODULES);
    expect(engineModules.length).toBeGreaterThan(0);
    expect(exported).toHaveLength(engineModules.length);
    // The one other export is the PostgreSQL retry's rewrite, which its tests call directly.
    expect(
      Object.entries(ENGINE_MODULES)
        .flatMap(([module, exports]) => Object.keys(exports).map((name) => `${module}#${name}`))
        .filter((name) => !/_SERVER_OVERLAY$/.test(name)),
    ).toEqual(["sql/engines/postgres#withoutExtensionOwnershipTest"]);
    const overridable: readonly string[] = ENGINE_OVERRIDABLE_SERVER_MEMBERS;
    for (const [name, overlay] of exported) {
      const others = Object.keys(overlay).filter((key) => key !== "dialect");
      expect({ name, others: others.filter((key) => !overridable.includes(key)) }).toEqual({ name, others: [] });
    }
  });

  const GROUNDING_OVERLAYS = [
    "sql/engines/cassandra#CASSANDRA_SERVER_OVERLAY",
    "sql/engines/couchbase#COUCHBASE_SERVER_OVERLAY",
  ];

  test("Cassandra's and Couchbase's overlays alone override a Shared member, their grounding, which keeps the SQL grounding and adds the dialect's rules", () => {
    for (const [name, overlay] of exportedOverlays()) {
      const shared = Object.keys(overlay).filter((key) => key !== "dialect");
      expect(shared).toEqual(GROUNDING_OVERLAYS.includes(name) ? ["grounding"] : []);
    }
    for (const type of ENGINES) {
      const shared = Object.keys(engineServerOverlay(type)).filter((key) => key !== "dialect");
      expect(shared).toEqual(type === "cassandra" || type === "couchbase" ? ["grounding"] : []);
    }
    const base = languageServerPack("sql").grounding;
    const grounding = agentEnginePack("cassandra").server.grounding;
    expect(grounding).toEqual({
      ...base,
      relations: false,
      planningRules: [
        "CQL reads one table per statement: there is no JOIN, no subquery, no UNION and no OFFSET, and GROUP BY and ORDER BY take only primary key columns in key order.",
        "Restrict the partition key with = or IN, then clustering columns in key order; a predicate on any other column needs ALLOW FILTERING, which scans the table, and ALLOW FILTERING goes last, after LIMIT.",
        "Name each table with its keyspace, as keyspace.table.",
      ],
    });
    expect(Object.isFrozen(grounding)).toBe(true);
    const couchbase = agentEnginePack("couchbase").server.grounding;
    expect(couchbase).toEqual({
      ...base,
      relations: false,
      planningRules: [
        "Name a collection as scope.collection with each part in backticks (`_default`.`_default` for the bucket's default collection): the query context is the connection's bucket, and a bare name reads as a collection of the _default scope.",
        "Documents are JSON: reach a nested field with a dot (d.address.city) and an array element with brackets, and alias the collection (FROM `s`.`c` AS d) so META(d).id names the document key.",
      ],
    });
    expect(Object.isFrozen(couchbase)).toBe(true);
    // A plan run drafts any statement, a write included, for the owner to run in the editor: the agent path's
    // one-SELECT fence is the provider's to enforce and never a planning rule.
    expect(couchbase.planningRules?.some((rule) => /\bSELECT\b/.test(rule))).toBe(false);
  });
});

describe("the engine packs", () => {
  test("an engine whose language is declared as data holds no overlay row, and its engine pack is its declared family's pack itself", () => {
    // Its granted language is the one its declaration states as data, composed by the registries, not a module's.
    const declaredEngines = ENGINES.filter((type) =>
      DECLARED_AGENT_LANGUAGES.some(({ id }) => id === statementLanguage[type]),
    );
    // The engines whose declaration or manifest states its language as data, over every shipped engine: the legacy ones
    // granted such a language are exactly the union's legacy part, and the loop holds the rule for each of them.
    const stating = shippedEngines().filter(({ declaration }) => declaration.statementLanguageData !== null);
    expect(stating.length).toBeGreaterThan(0);
    expect<readonly string[]>(declaredEngines).toEqual(
      stating.filter(({ layout }) => layout === "legacy").map(({ id }) => id),
    );
    for (const type of declaredEngines) {
      const declared = shippedDeclaredLanguage(statementLanguage[type] as string);
      expect(existsSync(path.join(import.meta.dir, "../../../../src/lib/agent/languages", declared))).toBe(false);
      // No overlay row: the family is its grant, the client facet and the pack are the family's own objects, and the
      // server overlay is empty, so the server facet one run reads is the family's own.
      expect(engineFamily(legacyAgentEngine(type), BUNDLED_CLIENT_PACKS)).toBe(declared);
      expect(engineClientPack(legacyAgentEngine(type), BUNDLED_CLIENT_PACKS)).toBe(languageClientPack(declared));
      expect(agentEnginePack(type)).toBe(agentLanguagePack(declared));
      expect(Object.keys(engineServerOverlay(type))).toEqual([]);
      expect(runServerPack(declared, type)).toBe(languageServerPack(declared));
      expect(enginesSupporting("catalogRead")).not.toContain(type);
    }
    // A name that is no own key holds no row, and a type with no language has no pack.
    expect(engineFamily({ id: "toString", grants: { statementLanguage: null } }, BUNDLED_CLIENT_PACKS)).toBeNull();
    expect(engineFamily(legacyAgentEngine("bigquery"), BUNDLED_CLIENT_PACKS)).toBeNull();
    expect(() => engineClientPack(legacyAgentEngine("bigquery"), BUNDLED_CLIENT_PACKS)).toThrow(
      new Error("no engine pack for bigquery"),
    );
    expect(() => agentEnginePack("bigquery")).toThrow(
      new Error("no engine pack for bigquery: Studio grants it no statement language"),
    );
  });

  test("an engine whose overlays are empty is its family's pack itself", () => {
    expect(agentEnginePack("mongodb")).toBe(MONGO_PACK);
    expect(agentEnginePack("kubernetes")).toBe(KUBECTL_PACK);
    expect(agentEnginePack("mongodb")).toEqual(MONGO_PACK);
    expect(agentEnginePack("kubernetes")).toEqual(KUBECTL_PACK);
    expect(agentEnginePack("libredb")).toBe(LIBREDBKV_PACK);
    expect(agentEnginePack("influxdb")).toBe(INFLUXQL_PACK);
    expect(agentEnginePack("weaviate")).toBe(WEAVIATEAPI_PACK);
    expect(agentEnginePack("qdrant")).toBe(QDRANTAPI_PACK);
    expect(agentEnginePack("neo4j")).toBe(CYPHER_PACK);
    expect(agentEnginePack("milvus")).toBe(MILVUSRPC_PACK);
    expect(agentEnginePack("redis")).toBe(REDISCLI_PACK);
    expect(agentEnginePack("etcd")).toBe(ETCDCTL_PACK);
    expect(agentEnginePack("oxia")).toBe(OXIACLI_PACK);
    expect(agentEnginePack("rabbitmq")).toBe(RABBITREAD_PACK);
    expect(agentEnginePack("s3")).toBe(S3API_PACK);
    expect(agentEnginePack("firestore")).toBe(FSQUERY_PACK);
    expect(agentEnginePack("snmp")).toBe(SNMPGET_PACK);
    expect(agentEnginePack("netconf")).toBe(NETCONFRPC_PACK);
    expect(agentEnginePack("modbus")).toBe(MODBUSREAD_PACK);
    expect(agentEnginePack("prometheus")).toBe(PROMQL_PACK);
    expect(agentEnginePack("opcua")).toBe(OPCUAREAD_PACK);
    expect(agentEnginePack("mtconnect")).toBe(MTCONNECTREAD_PACK);
  });

  test.each(SQL_ENGINES)("%s is the SQL pack member for member, with its own dialect on the server facet", (type) => {
    const pack = agentEnginePack(type);
    const server = languageServerPack("sql");
    const overridden = Object.keys(engineServerOverlay(type)).filter((key) => key !== "dialect");
    expect(pack.id).toBe("sql");
    expect(pack.execution).toBe(SQL_PACK.execution);
    expect(Object.keys(without(pack.server, "dialect"))).toEqual(Object.keys(server));
    for (const [member, value] of Object.entries(without(pack.server, "dialect"))) {
      // A member the engine's overlay overrides is its own, held by the test above; every other is the family's.
      if (overridden.includes(member)) continue;
      expect(value).toBe((server as unknown as Record<string, unknown>)[member]);
    }
    const client = languageClientPack(statementLanguage[type] as "sql");
    expect(Object.keys(without(pack.client, "dialect"))).toEqual(Object.keys(client));
    for (const [member, value] of Object.entries(without(pack.client, "dialect"))) {
      expect(value).toBe((client as unknown as Record<string, unknown>)[member]);
    }
    expect(pack.server.dialect).toBe(engineServerDialect(type));
    expect(pack.client.dialect).toBe(engineClientPack(legacyAgentEngine(type), BUNDLED_CLIENT_PACKS).dialect);
    expect(Object.isFrozen(pack)).toBe(true);
    expect(Object.isFrozen(pack.server)).toBe(true);
    expect(Object.isFrozen(pack.client)).toBe(true);
  });
});

describe("engineServerDialect", () => {
  // A connection whose type names no provider (FND-1) has no overlay to answer with, not an empty one: an unknown name,
  // an inherited key such as `toString`, a missing type and one that is not text are each refused by name.
  test("engineServerOverlay and engineServerDialect refuse a name that is no type id, inherited names included", () => {
    for (const type of ["acmefoo", "toString", "constructor", undefined, 5] as unknown[]) {
      const refusal = typeIdRefusal(type);
      for (const read of [engineServerOverlay, engineServerDialect]) {
        let thrown: unknown;
        try {
          read(type as DatabaseType);
        } catch (error) {
          thrown = error;
        }
        expect(thrown).toBeInstanceOf(UnknownProviderError);
        expect((thrown as UnknownProviderError).message).toBe(refusal?.sentence as string);
      }
    }
  });

  test("the server overlay registry answers a package's engine its family pack and refuses an engine the server catalog serves no record of by the catalog's refusal", async () => {
    const rowed = admittedFor("acme-rowed", admittedManifest("acmerowed", withLoosestClaims));
    const bare = admittedFor("acme-bare", admittedManifest("acmebare"));
    const register = parseGrantRegister(
      [packageRow(rowed, "acmerowed", { statementLanguage: "sql" })],
      LEGACY_ENGINE_IDS,
    );
    const sql = agentLanguagePack("sql");
    const refusedBy = (read: () => unknown): unknown => {
      try {
        read();
        return null;
      } catch (error) {
        return error;
      }
    };

    await withCatalog(composeServerCatalog([rowed, bare], [], register), () => {
      // Studio holds no code overlay of a package's engine: its facet is its family's own, its dialect the one composed
      // from its record where its row grants the SQL language (clause M-67), and none otherwise.
      expect(engineServerOverlay("acmerowed")).toEqual({});
      expect(engineServerDialect("acmerowed").planEstimate).toEqual(
        rowed.manifest.engines[0]?.agent.overlay?.dialect?.planEstimate ?? "unsupported",
      );
      expect(engineServerDialect("acmerowed").catalogRead).not.toBe("unsupported");
      expect(engineServerDialect("acmebare")).toEqual(engineServerDialect("spark"));
      expect(runServerPack(undefined, "acmerowed")).toBe(sql.server);
      expect(runServerPack(undefined, "acmebare")).toBe(sql.server);
      // A legacy engine still reads its own overlay with a catalog installed.
      expect(runServerPack(undefined, "postgres")).toBe(agentEnginePack("postgres").server);
    });
    const refused = [{ name: "acme-rowed", version: "1.0.0", engines: ["acmerowed"], code: "PROVIDER_LOAD_FAILED" }];
    await withCatalog(composeServerCatalog([bare], refused, register), () => {
      for (const read of [
        () => engineServerOverlay("acmerowed"),
        () => engineServerDialect("acmerowed"),
        () => runServerPack(undefined, "acmerowed"),
      ]) {
        expect(refusedBy(read)).toBeInstanceOf(ProviderUnavailableError);
      }
    });
    // With nothing installed, a package's engine is no engine the server knows.
    expect(refusedBy(() => runServerPack(undefined, "acmerowed"))).toBeInstanceOf(UnknownProviderError);
    expect(serverCatalogInstalled()).toBe(false);
  });

  test.each(ALL_TYPES)("%s answers a frozen dialect with every member", (type) => {
    const dialect = engineServerDialect(type);
    expect(Object.isFrozen(dialect)).toBe(true);
    // The overlay holding it is frozen too, so no caller can swap an engine's dialect for the whole process.
    expect(Object.isFrozen(engineServerOverlay(type))).toBe(true);
    expect(Object.keys(dialect).sort()).toEqual([...SERVER_DIALECT_MEMBERS].sort());
    if (!SQL_ENGINES.includes(type)) {
      for (const member of SERVER_DIALECT_MEMBERS) expect(dialect[member]).toBe("unsupported");
    }
  });

  test("a type with no overlay holds an empty one, so its server facet is its family's own", () => {
    for (const type of [
      "spark",
      "mongodb",
      "kubernetes",
      "libredb",
      "influxdb",
      "weaviate",
      "qdrant",
      "neo4j",
      "milvus",
      "redis",
      "etcd",
      "oxia",
      "rabbitmq",
      "s3",
      "firestore",
      "snmp",
      "netconf",
      "modbus",
      "prometheus",
      "opcua",
      "mtconnect",
    ] as DatabaseType[]) {
      expect(Object.keys(engineServerOverlay(type))).toEqual([]);
    }
    expect(engineServerOverlay("postgres").dialect).toBe(engineServerDialect("postgres"));
  });

  test("a legacy engine's census states an agent dialect exactly when the engine speaks SQL", () => {
    expect(legacyEngineIds().filter((type) => censusOf(type).agentDialect !== null)).toEqual([...SQL_ENGINES]);
    expect(SQL_ENGINES.length).toBeGreaterThan(0);
  });

  test("profileComposition is supplied on exactly the engines whose census states it, with an uncountable type where it says so", () => {
    const supplied = SQL_ENGINES.filter((type) => engineServerDialect(type).profileComposition !== "unsupported");
    expect(supplied).toEqual(censusStating(({ profileComposition }) => profileComposition !== "unsupported"));
    expect(supplied.length).toBeGreaterThan(0);
    expect(supplied.length).toBeLessThan(SQL_ENGINES.length);
    const counted = supplied.filter((type) => {
      const composition = engineServerDialect(type).profileComposition;
      return composition !== "unsupported" && composition.uncountableType !== undefined;
    });
    expect(counted).toEqual(
      censusStating(({ profileComposition }) => profileComposition === "supplied, with an uncountable type"),
    );
    for (const type of supplied) {
      const composition = engineServerDialect(type).profileComposition;
      expect(Object.isFrozen(composition)).toBe(true);
      if (composition !== "unsupported") expect(Object.isFrozen(composition.shapeTests)).toBe(true);
    }
  });

  test("planEstimate is the estimate each SQL engine's census states, frozen where supplied", () => {
    expect(Object.fromEntries(SQL_ENGINES.map((type) => [type, engineServerDialect(type).planEstimate]))).toEqual(
      Object.fromEntries(SQL_ENGINES.map((type) => [type, censusDialect(type).planEstimate])),
    );
    // Both kinds of estimate and its absence are stated, so the comparison reads each shape.
    expect(censusStating(({ planEstimate }) => planEstimate === "unsupported").length).toBeGreaterThan(0);
    for (const kind of ["prefix", "session-mode"] as const) {
      expect(
        censusStating(({ planEstimate }) => planEstimate !== "unsupported" && planEstimate.kind === kind).length,
      ).toBeGreaterThan(0);
    }
    for (const type of SQL_ENGINES) {
      const planEstimate = engineServerDialect(type).planEstimate;
      if (planEstimate !== "unsupported") expect(Object.isFrozen(planEstimate)).toBe(true);
    }
  });

  test("catalogRead is supplied on every SQL engine, its relation read its object read exactly where the census says so", () => {
    const composers = (type: DatabaseType) => {
      const catalogRead = engineServerDialect(type).catalogRead;
      if (catalogRead === "unsupported") throw new Error(`${type} has no catalog read`);
      return catalogRead.compose;
    };
    for (const type of SQL_ENGINES) {
      const compose = composers(type);
      expect(Object.keys(compose).sort()).toEqual(["columns", "indexes", "relations", "statistics"]);
      expect(Object.isFrozen(engineServerDialect(type).catalogRead)).toBe(true);
      expect(Object.isFrozen(compose)).toBe(true);
      expect([type, compose.relations === compose.columns]).toEqual([
        type,
        censusDialect(type).relationReadIsColumnRead,
      ]);
    }
    // Only the false variant is bounded here: the per-engine equality above holds the true one for each engine whose
    // census states it, and no shared set of engines need state it.
    expect(censusStating(({ relationReadIsColumnRead }) => !relationReadIsColumnRead).length).toBeGreaterThan(0);
  });

  test("each SQL engine supplies exactly the optional catalog read members its census states: a declared schema reads MAIN as its census states, and PostgreSQL retries a failed catalog read", () => {
    const supplied = (member: "declaredSchema" | "retry" | "mapRows" | "commandShaped") =>
      SQL_ENGINES.filter((type) => {
        const catalogRead = engineServerDialect(type).catalogRead;
        return catalogRead !== "unsupported" && catalogRead[member] !== undefined;
      });
    for (const member of ["declaredSchema", "retry", "mapRows", "commandShaped"] as const) {
      const stating = censusStating(({ catalogReadMembers }) => catalogReadMembers.includes(member));
      expect([member, supplied(member)]).toEqual([member, stating]);
    }
    // A declared schema is bounded on the package arm instead, by "a package dialect supplies declaredSchema exactly
    // where its manifest names the function, and folds MAIN as that function answers", below; a legacy one is held by
    // the per-engine equalities here, for each engine whose census states it.
    for (const member of ["retry", "mapRows", "commandShaped"] as const) {
      expect([
        member,
        censusStating(({ catalogReadMembers }) => catalogReadMembers.includes(member)).length > 0,
      ]).toEqual([member, true]);
    }
    for (const type of SQL_ENGINES) {
      const catalogRead = engineServerDialect(type).catalogRead;
      if (catalogRead === "unsupported") throw new Error("catalog read missing");
      expect([type, catalogRead.declaredSchema?.("MAIN") ?? null]).toEqual([
        type,
        censusDialect(type).declaredSchemaOfMain,
      ]);
    }
    const postgres = engineServerDialect("postgres").catalogRead;
    if (postgres === "unsupported") throw new Error("catalog read missing");
    expect(Object.isFrozen(postgres.retry)).toBe(true);
    expect(postgres.retry?.matches('relation "pg_depend" does not exist')).toBe(true);
    expect(postgres.retry?.matches('relation "PG_EXTENSION" does not exist')).toBe(true);
    expect(postgres.retry?.matches("permission denied for table orders")).toBe(false);
    expect(postgres.retry?.rewrite).toBe(POSTGRES.withoutExtensionOwnershipTest);
  });
  test("a package dialect supplies declaredSchema exactly where its manifest names the function, and folds MAIN as that function answers", async () => {
    const named = plantedSqlOverlay({
      functions: { declaredSchema: (schema: string) => `${schema.toLowerCase()}_folded` },
    });
    await withCatalog(named.catalog, async () => {
      const catalogRead = engineServerDialect(named.id).catalogRead;
      if (catalogRead === "unsupported") throw new Error("the planted dialect states a catalog read");
      expect(catalogRead.declaredSchema?.("MAIN")).toBe("main_folded");
      expect(named.calls).toEqual([{ name: "declaredSchema", args: ["MAIN"] }]);
    });

    const unnamed = plantedSqlOverlay({
      edit: (engine) => {
        const overlay = (engine.agent as { overlay: { dialect: { catalogRead: Record<string, unknown> } } }).overlay;
        overlay.dialect.catalogRead.declaredSchema = null;
      },
    });
    await withCatalog(unnamed.catalog, async () => {
      const catalogRead = engineServerDialect(unnamed.id).catalogRead;
      if (catalogRead === "unsupported") throw new Error("the planted dialect states a catalog read");
      expect(catalogRead).not.toHaveProperty("declaredSchema");
    });
  });

  test("statistics is supplied on exactly the engines whose census states it, each with the probe and limit note it states and a builder of its own", () => {
    const supplied = SQL_ENGINES.filter((type) => engineServerDialect(type).statistics !== "unsupported");
    expect(supplied).toEqual(censusStating(({ statistics }) => statistics !== "unsupported"));
    expect(supplied.length).toBeGreaterThan(0);
    expect(supplied.length).toBeLessThan(SQL_ENGINES.length);
    const reading = (type: DatabaseType) => {
      const statistics = engineServerDialect(type).statistics;
      if (statistics === "unsupported") throw new Error(`${type} has no statistics`);
      return statistics;
    };
    for (const type of supplied) {
      expect<object>({ type, probe: reading(type).probe, notesLimit: reading(type).limitNote !== undefined }).toEqual({
        type,
        ...(censusDialect(type).statistics as object),
      });
      expect(Object.isFrozen(reading(type))).toBe(true);
      expect(typeof reading(type).build).toBe("function");
    }
    expect(new Set(supplied.map((type) => reading(type).build)).size).toBe(supplied.length);
  });

  test("an engine that reads statistics also reads its catalog, since the statistics read is a catalog kind", () => {
    for (const type of ALL_TYPES) {
      const dialect = engineServerDialect(type);
      if (dialect.statistics !== "unsupported") expect(dialect.catalogRead).not.toBe("unsupported");
    }
  });

  test("catalogCapture is supplied on exactly the engines whose census states it, each with the kinds and kind words it states and a builder of its own", () => {
    const supplied = SQL_ENGINES.filter((type) => engineServerDialect(type).catalogCapture !== "unsupported");
    expect(supplied).toEqual(censusStating(({ catalogCapture }) => catalogCapture !== "unsupported"));
    expect(supplied.length).toBeGreaterThan(0);
    expect(supplied.length).toBeLessThan(SQL_ENGINES.length);
    const capture = (type: DatabaseType) => {
      const catalogCapture = engineServerDialect(type).catalogCapture;
      if (catalogCapture === "unsupported") throw new Error(`${type} has no catalog capture`);
      return catalogCapture;
    };
    for (const type of supplied) {
      const { kinds, kindWords } = capture(type);
      expect<object>({ type, kinds, kindWords }).toEqual({ type, ...(censusDialect(type).catalogCapture as object) });
      expect(Object.isFrozen(capture(type))).toBe(true);
      expect(Object.isFrozen(capture(type).kinds)).toBe(true);
      expect(Object.isFrozen(capture(type).kindWords)).toBe(true);
      expect(typeof capture(type).build).toBe("function");
    }
    expect(new Set(supplied.map((type) => capture(type).build)).size).toBe(supplied.length);
  });

  test("an engine that captures its catalog also composes every kind it captures", () => {
    for (const type of ALL_TYPES) {
      const dialect = engineServerDialect(type);
      if (dialect.catalogCapture === "unsupported") continue;
      if (dialect.catalogRead === "unsupported") throw new Error(`${type} captures a catalog it cannot read`);
      for (const kind of dialect.catalogCapture.kinds) expect(Object.keys(dialect.catalogRead.compose)).toContain(kind);
    }
  });
});

describe("the client dialect", () => {
  const clientDialect = (type: DatabaseType): AgentEngineClientDialect => {
    const dialect = engineClientPack(legacyAgentEngine(type), BUNDLED_CLIENT_PACKS).dialect;
    if (dialect === undefined) throw new Error(`${type} has no client dialect`);
    return dialect;
  };

  test("each SQL engine says which of its server members it supplies, and nothing it does not", () => {
    const presence = (value: unknown) => (value === "unsupported" ? "unsupported" : "supported");
    expect<object>(Object.fromEntries(SQL_ENGINES.map((type) => [type, clientDialect(type)]))).toEqual(
      Object.fromEntries(
        SQL_ENGINES.map((type) => {
          const { planEstimate, catalogCapture } = censusDialect(type);
          const stated = {
            catalogRead: "supported",
            planEstimate: presence(planEstimate),
            catalogCapture: presence(catalogCapture),
          };
          return [type, stated];
        }),
      ),
    );
    for (const type of SQL_ENGINES) expect(Object.isFrozen(clientDialect(type))).toBe(true);
    for (const type of [
      "mongodb",
      "kubernetes",
      "libredb",
      "influxdb",
      "weaviate",
      "qdrant",
      "neo4j",
      "milvus",
      "redis",
      "etcd",
      "oxia",
      "rabbitmq",
      "s3",
      "firestore",
      "snmp",
      "netconf",
      "modbus",
      "prometheus",
      "opcua",
      "mtconnect",
    ] as const) {
      expect(engineClientPack(legacyAgentEngine(type), BUNDLED_CLIENT_PACKS).dialect).toBeUndefined();
    }
  });

  test.each(ENGINES)("%s holds each client member exactly when its server dialect supplies it", (type) => {
    const server = engineServerDialect(type);
    const presence = Object.fromEntries(
      CLIENT_DIALECT_MEMBERS.map((member) => [member, server[member] === "unsupported" ? "unsupported" : "supported"]),
    );
    const client = engineClientPack(legacyAgentEngine(type), BUNDLED_CLIENT_PACKS).dialect;
    if (client === undefined) {
      // An engine with no client dialect supplies no server member a client asks about.
      expect(Object.values(presence).every((value) => value === "unsupported")).toBe(true);
    } else {
      expect({ ...client } as Record<string, string>).toEqual(presence);
    }
  });

  test("enginesSupporting answers frozen, in ascending id order, the engines supplying every member asked", () => {
    const stating = (holds: (dialect: AgentDialectCensus) => boolean) => censusStating(holds).sort();
    const catalog = enginesSupporting("catalogRead");
    expect(catalog).toEqual([...catalog].sort());
    expect([...catalog].sort()).toEqual(stating(() => true));
    const composers = enginesSupporting("catalogRead", "planEstimate");
    expect(composers).toEqual([...composers].sort());
    expect([...composers].sort()).toEqual(stating(({ planEstimate }) => planEstimate !== "unsupported"));
    expect(composers).toEqual(catalog.filter((type) => composers.includes(type)));
    expect(Object.isFrozen(composers)).toBe(true);
    const capture = enginesSupporting("catalogCapture");
    expect(capture).toEqual([...capture].sort());
    expect([...capture].sort()).toEqual(stating(({ catalogCapture }) => catalogCapture !== "unsupported"));
    expect(Object.isFrozen(capture)).toBe(true);
    expect(enginesSupporting("catalogRead", "catalogCapture")).toEqual(capture);
  });
});

/**
 * The estimating EXPLAIN prefix is restated in the agent rather than read from the provider (#1821 ruling 4): MySQL
 * measures its format on the agent connection too, so the format is not known until connect. What is known before
 * connect is the format each provider declares, and the editor's strategy for that format must build the same
 * estimating statement the agent composes. SQL Server is the one exception: its plan is a session mode, and its
 * provider declares no EXPLAIN at all.
 */
describe("the estimating EXPLAIN agrees with the editor's strategy", () => {
  test.each(SQL_ENGINES.filter((type) => censusDialect(type).planEstimate !== "unsupported"))(
    "%s composes what the strategy of its declared format builds exactly where its census says so",
    async (type) => {
      // A granted posture, since the factory refuses SQLite under a denied one; a declaration does not depend on it.
      const provider = await createDatabaseProvider(
        censusConnection(type),
        {},
        executionContextFor("agent-read-only", { allowExternalFileAccess: true }),
      );
      const strategy = getExplainStrategy(provider.getCapabilities().explainFormat);
      const built = strategy === null ? null : strategy.buildSql("SELECT 1", "estimate", HANDED_GRAMMAR);
      expect(composeEstimatingExplain(type, "SELECT 1").sql === built).toBe(
        censusDialect(type).planEstimateIsEditorStrategy,
      );
    },
  );

  test("some SQL engines' estimate is the editor's strategy and some estimating engines' is not", () => {
    const estimating = censusStating(({ planEstimate }) => planEstimate !== "unsupported");
    const editor = censusStating(({ planEstimateIsEditorStrategy }) => planEstimateIsEditorStrategy);
    expect(editor.length).toBeGreaterThan(0);
    expect(editor.length).toBeLessThan(estimating.length);
    for (const type of editor) expect(estimating).toContain(type);
  });

  test("influxdb3 declares no EXPLAIN strategy, and its estimating plan is DataFusion's plain EXPLAIN", async () => {
    const provider = await createDatabaseProvider(
      censusConnection("influxdb3"),
      {},
      executionContextFor("agent-read-only"),
    );
    expect(provider.getCapabilities().supportsExplain).toBe(false);
    expect(provider.getCapabilities().explainFormat).toBeUndefined();
    expect(composeEstimatingExplain("influxdb3", "SELECT 1")).toEqual({ sql: "EXPLAIN SELECT 1", mode: "execute" });
    expect(composeEstimatingExplain("influxdb3", "explain SELECT 1").sql).toBe("EXPLAIN SELECT 1");
  });

  test("mssql declares no EXPLAIN, and its estimating plan is the session mode", async () => {
    const provider = await createDatabaseProvider(
      censusConnection("mssql"),
      {},
      executionContextFor("agent-read-only"),
    );
    expect(provider.getCapabilities().supportsExplain).toBe(false);
    expect(provider.getCapabilities().explainFormat).toBeUndefined();
    expect(composeEstimatingExplain("mssql", "SELECT 1")).toEqual({ sql: "SELECT 1", mode: "estimate-plan" });
  });
});

describe("defineOverlay", () => {
  interface Fixture {
    readonly copy: string;
    readonly grounding: { readonly omissionAdvice: string; readonly relations?: boolean };
    readonly count: number;
  }
  const base: Fixture = Object.freeze({
    copy: "base copy",
    grounding: Object.freeze({ omissionAdvice: "base advice", relations: true }),
    count: 2,
  });

  test("a value replaces the member, and every member left alone keeps its reference", () => {
    const overlaid = defineOverlay(base, { copy: "engine copy" });
    expect(overlaid.copy).toBe("engine copy");
    expect(overlaid.grounding).toBe(base.grounding);
    expect(overlaid.count).toBe(2);
    expect(Object.isFrozen(overlaid)).toBe(true);
  });

  test("a function receives the base value and its result becomes the member", () => {
    const seen: number[] = [];
    const overlaid = defineOverlay(base, {
      count: (count: number) => {
        seen.push(count);
        return count + 1;
      },
    });
    expect(seen).toEqual([2]);
    expect(overlaid.count).toBe(3);
  });

  test("a record replaces the member whole: there is no deep merge", () => {
    const overlaid = defineOverlay(base, { grounding: { omissionAdvice: "x" } });
    expect(overlaid.grounding).toEqual({ omissionAdvice: "x" });
    expect("relations" in overlaid.grounding).toBe(false);
  });

  test("a member the base lacks appears on the result", () => {
    const dialect = Object.freeze({ profileComposition: "unsupported" as const });
    const overlaid = defineOverlay(base, { dialect });
    expect(overlaid.dialect).toBe(dialect);
    expect(Object.keys(overlaid)).toEqual(["copy", "grounding", "count", "dialect"]);
  });

  test("an empty or absent overlay returns the base itself", () => {
    expect(defineOverlay(base)).toBe(base);
    expect(defineOverlay(base, undefined)).toBe(base);
    expect(defineOverlay(base, {})).toBe(base);
  });
});

describe("the resolvers and their readers load alone", () => {
  // A module the overlays reach at load, through a runtime cycle, would read a binding in its temporal dead zone here.
  test.each([
    "src/lib/agent/languages/engines/client.ts",
    "src/lib/agent/languages/engines/server.ts",
    "src/lib/agent/languages/engines/legacy-client-overlays.generated.ts",
    "src/lib/agent/languages/engines/legacy-server-overlays.generated.ts",
    "src/lib/agent/languages/engines/index.ts",
    "src/lib/agent/composed-sql.ts",
    "src/lib/agent/table-profile.ts",
    "src/lib/agent/context-snapshot.ts",
    "src/lib/agent/tools.ts",
    "src/lib/agent/agent-manifest.ts",
    "src/lib/agent/posture.ts",
  ])("%s loads alone in a fresh process", (module) => {
    const run = Bun.spawnSync(
      [process.execPath, "-e", `await import(${JSON.stringify(`${process.cwd()}/${module}`)})`],
      { stdout: "pipe", stderr: "pipe" },
    );
    expect(run.stderr.toString()).toBe("");
    expect(run.exitCode).toBe(0);
  });
});
