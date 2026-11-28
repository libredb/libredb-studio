import { legacyAgentEngine } from "../../../helpers/legacy-agent-engine";
import { describe, expect, test } from "bun:test";
import { parseGrantRegister } from "@libredb/grant-register";
import { existsSync } from "node:fs";
import path from "node:path";
import { composeEstimatingExplain } from "@/lib/agent/composed-sql";
import { engineClientPack, engineFamily, enginesSupporting } from "@/lib/agent/languages/engines/client";
import { agentEnginePack } from "@/lib/agent/languages/engines/index";
import { engineServerDialect, engineServerOverlay, runServerPack } from "@/lib/agent/languages/engines/server";
import { agentLanguagePack } from "@/lib/agent/languages/index";
import * as INFLUXQL_CLIENT_OVERLAYS from "@/lib/agent/languages/influxql/engines/client";
import * as INFLUXDB from "@/lib/agent/languages/influxql/engines/influxdb";
import { INFLUXQL_PACK } from "@/lib/agent/languages/influxql/index";
import * as WEAVIATEAPI_CLIENT_OVERLAYS from "@/lib/agent/languages/weaviateapi/engines/client";
import * as WEAVIATE from "@/lib/agent/languages/weaviateapi/engines/weaviate";
import { WEAVIATEAPI_PACK } from "@/lib/agent/languages/weaviateapi/index";
import * as QDRANTAPI_CLIENT_OVERLAYS from "@/lib/agent/languages/qdrantapi/engines/client";
import * as QDRANT from "@/lib/agent/languages/qdrantapi/engines/qdrant";
import { QDRANTAPI_PACK } from "@/lib/agent/languages/qdrantapi/index";
import * as CYPHER_CLIENT_OVERLAYS from "@/lib/agent/languages/cypher/engines/client";
import * as NEO4J from "@/lib/agent/languages/cypher/engines/neo4j";
import { CYPHER_PACK } from "@/lib/agent/languages/cypher/index";
import * as MILVUSRPC_CLIENT_OVERLAYS from "@/lib/agent/languages/milvusrpc/engines/client";
import * as MILVUS from "@/lib/agent/languages/milvusrpc/engines/milvus";
import { MILVUSRPC_PACK } from "@/lib/agent/languages/milvusrpc/index";
import * as REDISCLI_CLIENT_OVERLAYS from "@/lib/agent/languages/rediscli/engines/client";
import * as REDIS from "@/lib/agent/languages/rediscli/engines/redis";
import { REDISCLI_PACK } from "@/lib/agent/languages/rediscli/index";
import * as ETCDCTL_CLIENT_OVERLAYS from "@/lib/agent/languages/etcdctl/engines/client";
import * as ETCD from "@/lib/agent/languages/etcdctl/engines/etcd";
import { ETCDCTL_PACK } from "@/lib/agent/languages/etcdctl/index";
import * as OXIACLI_CLIENT_OVERLAYS from "@/lib/agent/languages/oxiacli/engines/client";
import * as OXIA from "@/lib/agent/languages/oxiacli/engines/oxia";
import { OXIACLI_PACK } from "@/lib/agent/languages/oxiacli/index";
import * as RABBITREAD_CLIENT_OVERLAYS from "@/lib/agent/languages/rabbitread/engines/client";
import * as RABBITMQ from "@/lib/agent/languages/rabbitread/engines/rabbitmq";
import { RABBITREAD_PACK } from "@/lib/agent/languages/rabbitread/index";
import * as S3API_CLIENT_OVERLAYS from "@/lib/agent/languages/s3api/engines/client";
import * as S3 from "@/lib/agent/languages/s3api/engines/s3";
import { S3API_PACK } from "@/lib/agent/languages/s3api/index";
import * as FSQUERY_CLIENT_OVERLAYS from "@/lib/agent/languages/fsquery/engines/client";
import * as FIRESTORE from "@/lib/agent/languages/fsquery/engines/firestore";
import { FSQUERY_PACK } from "@/lib/agent/languages/fsquery/index";
import * as SNMPGET_CLIENT_OVERLAYS from "@/lib/agent/languages/snmpget/engines/client";
import * as SNMP from "@/lib/agent/languages/snmpget/engines/snmp";
import { SNMPGET_PACK } from "@/lib/agent/languages/snmpget/index";
import * as NETCONFRPC_CLIENT_OVERLAYS from "@/lib/agent/languages/netconfrpc/engines/client";
import * as NETCONF from "@/lib/agent/languages/netconfrpc/engines/netconf";
import { NETCONFRPC_PACK } from "@/lib/agent/languages/netconfrpc/index";
import * as MODBUSREAD_CLIENT_OVERLAYS from "@/lib/agent/languages/modbusread/engines/client";
import * as MODBUS from "@/lib/agent/languages/modbusread/engines/modbus";
import { MODBUSREAD_PACK } from "@/lib/agent/languages/modbusread/index";
import * as PROMQL_CLIENT_OVERLAYS from "@/lib/agent/languages/promql/engines/client";
import * as PROMETHEUS from "@/lib/agent/languages/promql/engines/prometheus";
import { PROMQL_PACK } from "@/lib/agent/languages/promql/index";
import * as OPCUAREAD_CLIENT_OVERLAYS from "@/lib/agent/languages/opcuaread/engines/client";
import * as OPCUA from "@/lib/agent/languages/opcuaread/engines/opcua";
import { OPCUAREAD_PACK } from "@/lib/agent/languages/opcuaread/index";
import * as MTCONNECTREAD_CLIENT_OVERLAYS from "@/lib/agent/languages/mtconnectread/engines/client";
import * as MTCONNECT from "@/lib/agent/languages/mtconnectread/engines/mtconnect";
import { MTCONNECTREAD_PACK } from "@/lib/agent/languages/mtconnectread/index";
import * as MQTTREAD_CLIENT_OVERLAYS from "@/lib/agent/languages/mqttread/engines/client";
import * as MQTT from "@/lib/agent/languages/mqttread/engines/mqtt";
import { MQTTREAD_PACK } from "@/lib/agent/languages/mqttread/index";
import * as SPARKPLUGREAD_CLIENT_OVERLAYS from "@/lib/agent/languages/sparkplugread/engines/client";
import * as SPARKPLUG from "@/lib/agent/languages/sparkplugread/engines/sparkplug";
import { SPARKPLUGREAD_PACK } from "@/lib/agent/languages/sparkplugread/index";
import * as KUBECTL_CLIENT_OVERLAYS from "@/lib/agent/languages/kubectl/engines/client";
import * as KUBERNETES from "@/lib/agent/languages/kubectl/engines/kubernetes";
import * as LIBREDBKV_CLIENT_OVERLAYS from "@/lib/agent/languages/libredbkv/engines/client";
import * as LIBREDB from "@/lib/agent/languages/libredbkv/engines/libredb";
import { KUBECTL_PACK } from "@/lib/agent/languages/kubectl/index";
import { LIBREDBKV_PACK } from "@/lib/agent/languages/libredbkv/index";
import * as MONGO_CLIENT_OVERLAYS from "@/lib/agent/languages/mongo/engines/client";
import * as MONGODB from "@/lib/agent/languages/mongo/engines/mongodb";
import { MONGO_PACK } from "@/lib/agent/languages/mongo/index";
import { defineOverlay, dialectOnly, ENGINE_OVERRIDABLE_SERVER_MEMBERS } from "@/lib/agent/languages/overlay";
import type { AgentEngineClientDialect, AgentEngineServerDialect } from "@/lib/agent/languages/pack";
import { languageServerPack } from "@/lib/agent/languages/server";
import * as CASSANDRA from "@/lib/agent/languages/sql/engines/cassandra";
import * as CLICKHOUSE from "@/lib/agent/languages/sql/engines/clickhouse";
import * as COUCHBASE from "@/lib/agent/languages/sql/engines/couchbase";
import * as DRUID from "@/lib/agent/languages/sql/engines/druid";
import * as TRINO from "@/lib/agent/languages/sql/engines/trino";
import * as ELASTICSEARCH from "@/lib/agent/languages/sql/engines/elasticsearch";
import * as INFLUXDB3 from "@/lib/agent/languages/sql/engines/influxdb3";
import * as LIBSQL from "@/lib/agent/languages/sql/engines/libsql";
import * as SQL_CLIENT_OVERLAYS from "@/lib/agent/languages/sql/engines/client";
import * as DUCKDB from "@/lib/agent/languages/sql/engines/duckdb";
import * as MSSQL from "@/lib/agent/languages/sql/engines/mssql";
import * as MYSQL from "@/lib/agent/languages/sql/engines/mysql";
import * as DB2 from "@/lib/agent/languages/sql/engines/db2";
import * as OPENSEARCH from "@/lib/agent/languages/sql/engines/opensearch";
import * as ORACLE from "@/lib/agent/languages/sql/engines/oracle";
import * as POSTGRES from "@/lib/agent/languages/sql/engines/postgres";
import * as SQLITE from "@/lib/agent/languages/sql/engines/sqlite";
import { SQL_PACK } from "@/lib/agent/languages/sql/index";
import { ProviderUnavailableError, UnknownProviderError } from "@/lib/db/errors";
import { createDatabaseProvider, executionContextFor } from "@/lib/db/factory";
import { serverCatalogInstalled } from "@/lib/db/server-catalog";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { typeIdRefusal } from "@/lib/db/type-id";
import { LEGACY_ENGINE_IDS } from "@/lib/provider-host/legacy-adapter/identity";
import { getExplainStrategy } from "@/lib/explain";
import type { DatabaseType } from "@/lib/types";
import { CENSUS_CONNECTION } from "../../../helpers/census-connection";
import { SHIPPED_DATABASE_TYPES } from "@/lib/db/compatibility";
import { legacyStatementLanguageTable } from "../../../helpers/legacy-register";
import {
  admittedFor,
  admittedManifest,
  packageRow,
  withCatalog,
  withLoosestClaims,
} from "../../../helpers/package-catalog";
import { shippedDeclaredLanguage } from "../../../helpers/shipped-declared-language";
import {
  BUNDLED_CLIENT_PACKS,
  DECLARED_AGENT_LANGUAGES,
  languageClientPack,
} from "../../../helpers/bundled-agent-registry";

const statementLanguage = legacyStatementLanguageTable();

/**
 * The engine overlays (#1821): one engine's pack is its family's pack with the engine's dialect laid on, and nothing
 * else. Held member for member against the family pack, so a reader moved from `agentLanguagePack` onto
 * `agentEnginePack` reads what it read before.
 */

const ALL_TYPES = SHIPPED_DATABASE_TYPES;
const ENGINES = ALL_TYPES.filter((type) => statementLanguage[type] !== null);
const SQL_ENGINES = ENGINES.filter((type) => statementLanguage[type] === "sql");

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

const ENGINE_MODULES: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {
  "sql/engines/postgres": POSTGRES,
  "sql/engines/sqlite": SQLITE,
  "sql/engines/duckdb": DUCKDB,
  "sql/engines/mssql": MSSQL,
  "sql/engines/mysql": MYSQL,
  "sql/engines/clickhouse": CLICKHOUSE,
  "sql/engines/libsql": LIBSQL,
  "sql/engines/influxdb3": INFLUXDB3,
  "sql/engines/elasticsearch": ELASTICSEARCH,
  "sql/engines/opensearch": OPENSEARCH,
  "sql/engines/oracle": ORACLE,
  "sql/engines/db2": DB2,
  "sql/engines/cassandra": CASSANDRA,
  "sql/engines/couchbase": COUCHBASE,
  "sql/engines/druid": DRUID,
  "sql/engines/trino": TRINO,
  "sql/engines/client": SQL_CLIENT_OVERLAYS,
  "mongo/engines/mongodb": MONGODB,
  "mongo/engines/client": MONGO_CLIENT_OVERLAYS,
  "kubectl/engines/kubernetes": KUBERNETES,
  "kubectl/engines/client": KUBECTL_CLIENT_OVERLAYS,
  "libredbkv/engines/libredb": LIBREDB,
  "libredbkv/engines/client": LIBREDBKV_CLIENT_OVERLAYS,
  "influxql/engines/influxdb": INFLUXDB,
  "influxql/engines/client": INFLUXQL_CLIENT_OVERLAYS,
  "weaviateapi/engines/weaviate": WEAVIATE,
  "weaviateapi/engines/client": WEAVIATEAPI_CLIENT_OVERLAYS,
  "qdrantapi/engines/qdrant": QDRANT,
  "qdrantapi/engines/client": QDRANTAPI_CLIENT_OVERLAYS,
  "cypher/engines/neo4j": NEO4J,
  "cypher/engines/client": CYPHER_CLIENT_OVERLAYS,
  "milvusrpc/engines/milvus": MILVUS,
  "milvusrpc/engines/client": MILVUSRPC_CLIENT_OVERLAYS,
  "rediscli/engines/redis": REDIS,
  "rediscli/engines/client": REDISCLI_CLIENT_OVERLAYS,
  "etcdctl/engines/etcd": ETCD,
  "etcdctl/engines/client": ETCDCTL_CLIENT_OVERLAYS,
  "oxiacli/engines/oxia": OXIA,
  "oxiacli/engines/client": OXIACLI_CLIENT_OVERLAYS,
  "rabbitread/engines/rabbitmq": RABBITMQ,
  "rabbitread/engines/client": RABBITREAD_CLIENT_OVERLAYS,
  "s3api/engines/s3": S3,
  "s3api/engines/client": S3API_CLIENT_OVERLAYS,
  "fsquery/engines/firestore": FIRESTORE,
  "fsquery/engines/client": FSQUERY_CLIENT_OVERLAYS,
  "snmpget/engines/snmp": SNMP,
  "snmpget/engines/client": SNMPGET_CLIENT_OVERLAYS,
  "netconfrpc/engines/netconf": NETCONF,
  "netconfrpc/engines/client": NETCONFRPC_CLIENT_OVERLAYS,
  "modbusread/engines/modbus": MODBUS,
  "modbusread/engines/client": MODBUSREAD_CLIENT_OVERLAYS,
  "promql/engines/prometheus": PROMETHEUS,
  "promql/engines/client": PROMQL_CLIENT_OVERLAYS,
  "opcuaread/engines/opcua": OPCUA,
  "opcuaread/engines/client": OPCUAREAD_CLIENT_OVERLAYS,
  "mtconnectread/engines/mtconnect": MTCONNECT,
  "mtconnectread/engines/client": MTCONNECTREAD_CLIENT_OVERLAYS,
  "mqttread/engines/mqtt": MQTT,
  "mqttread/engines/client": MQTTREAD_CLIENT_OVERLAYS,
  "sparkplugread/engines/sparkplug": SPARKPLUG,
  "sparkplugread/engines/client": SPARKPLUGREAD_CLIENT_OVERLAYS,
};

/** Every overlay an engine module exports, named `<module>#<export>`. */
const exportedOverlays = (): readonly (readonly [string, object])[] =>
  Object.entries(ENGINE_MODULES)
    .flatMap(([module, exports]) =>
      Object.entries(exports).map(([name, overlay]) => [`${module}#${name}`, overlay as object] as const),
    )
    .filter(([name]) => /_(SERVER|CLIENT)_OVERLAY$/.test(name));

const without = (facet: object, key: string): Record<string, unknown> =>
  Object.fromEntries(Object.entries(facet).filter(([name]) => name !== key));

describe("the engine registry", () => {
  test("holds the engines that speak a statement language, in catalog order", () => {
    expect(ENGINES).toEqual([
      "cassandra",
      "clickhouse",
      "couchbase",
      "db2",
      "druid",
      "duckdb",
      "elasticsearch",
      "etcd",
      "firestore",
      "influxdb",
      "influxdb3",
      "kafka",
      "kubernetes",
      "libredb",
      "libsql",
      "milvus",
      "modbus",
      "mongodb",
      "mqtt",
      "mssql",
      "mtconnect",
      "mysql",
      "neo4j",
      "netconf",
      "opcua",
      "opensearch",
      "oracle",
      "oxia",
      "postgres",
      "prometheus",
      "qdrant",
      "rabbitmq",
      "redis",
      "s3",
      "snmp",
      "sparkplug",
      "sqlite",
      "trino",
      "weaviate",
    ]);
    expect(SQL_ENGINES).toEqual([
      "cassandra",
      "clickhouse",
      "couchbase",
      "db2",
      "druid",
      "duckdb",
      "elasticsearch",
      "influxdb3",
      "libsql",
      "mssql",
      "mysql",
      "opensearch",
      "oracle",
      "postgres",
      "sqlite",
      "trino",
    ]);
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

  test("every engine module's server overlay holds a dialect and overridable members, its client one a dialect alone (ruling 2)", () => {
    const exported = exportedOverlays();
    expect(exported).toHaveLength(76);
    // The one other export is the PostgreSQL retry's rewrite, which its tests call directly.
    expect(
      Object.entries(ENGINE_MODULES)
        .flatMap(([module, exports]) => Object.keys(exports).map((name) => `${module}#${name}`))
        .filter((name) => !/_(SERVER|CLIENT)_OVERLAY$/.test(name)),
    ).toEqual(["sql/engines/postgres#withoutExtensionOwnershipTest"]);
    const overridable: readonly string[] = ENGINE_OVERRIDABLE_SERVER_MEMBERS;
    for (const [name, overlay] of exported) {
      const others = Object.keys(overlay).filter((key) => key !== "dialect");
      expect(others.filter((key) => !(name.endsWith("_SERVER_OVERLAY") && overridable.includes(key)))).toEqual([]);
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
    // A census pin: the shipped engines granted a language declared as data, a set that leaves with them.
    expect(declaredEngines).toEqual(["kafka"]);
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
    expect(agentEnginePack("mqtt")).toBe(MQTTREAD_PACK);
    expect(agentEnginePack("sparkplug")).toBe(SPARKPLUGREAD_PACK);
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
      // Studio holds no code overlay of a package's engine: its facet is its family's own, its dialect none.
      expect(engineServerOverlay("acmerowed")).toEqual({});
      expect(engineServerDialect("acmerowed")).toEqual(engineServerDialect("spark"));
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
      "kafka",
      "s3",
      "firestore",
      "snmp",
      "netconf",
      "modbus",
      "prometheus",
      "opcua",
      "mtconnect",
      "mqtt",
      "sparkplug",
    ] as DatabaseType[]) {
      expect(Object.keys(engineServerOverlay(type))).toEqual([]);
    }
    expect(engineServerOverlay("postgres").dialect).toBe(engineServerDialect("postgres"));
  });

  test("profileComposition is supplied on exactly the five verified engines, and DuckDB declares it unsupported (B111)", () => {
    const supplied = SQL_ENGINES.filter((type) => engineServerDialect(type).profileComposition !== "unsupported");
    expect(supplied).toEqual(["libsql", "mssql", "mysql", "postgres", "sqlite"]);
    expect(engineServerDialect("duckdb").profileComposition).toBe("unsupported");
    const counted = supplied.filter((type) => {
      const composition = engineServerDialect(type).profileComposition;
      return composition !== "unsupported" && composition.uncountableType !== undefined;
    });
    expect(counted).toEqual(["mssql"]);
    for (const type of supplied) {
      const composition = engineServerDialect(type).profileComposition;
      expect(Object.isFrozen(composition)).toBe(true);
      if (composition !== "unsupported") expect(Object.isFrozen(composition.shapeTests)).toBe(true);
    }
  });

  test("planEstimate is supplied on every SQL engine but the two search engines, Oracle and Db2: a prefix on seven, SQL Server's session mode", () => {
    expect(Object.fromEntries(SQL_ENGINES.map((type) => [type, engineServerDialect(type).planEstimate]))).toEqual({
      postgres: { kind: "prefix", prefix: "EXPLAIN (FORMAT JSON)" },
      mysql: { kind: "prefix", prefix: "EXPLAIN FORMAT=JSON" },
      sqlite: { kind: "prefix", prefix: "EXPLAIN QUERY PLAN" },
      duckdb: { kind: "prefix", prefix: "EXPLAIN (FORMAT JSON)" },
      mssql: { kind: "session-mode", mode: "estimate-plan" },
      clickhouse: { kind: "prefix", prefix: "EXPLAIN json = 1, indexes = 1" },
      // Its EXPLAIN answers the engine's own plan text, which no explain strategy reads.
      elasticsearch: "unsupported",
      // It answers no EXPLAIN the provider reads.
      opensearch: "unsupported",
      // Its EXPLAIN PLAN writes into PLAN_TABLE, which the read-only user is refused.
      oracle: "unsupported",
      // Its EXPLAIN writes into the explain tables, which the agent user may not write.
      db2: "unsupported",
      // CQL has no EXPLAIN.
      cassandra: "unsupported",
      // The agent path sends only a SELECT, never an EXPLAIN.
      couchbase: "unsupported",
      // The agent path sends only a SELECT, never an EXPLAIN PLAN FOR.
      druid: "unsupported",
      // The agent path sends only a SELECT, never an EXPLAIN.
      trino: "unsupported",
      libsql: { kind: "prefix", prefix: "EXPLAIN QUERY PLAN" },
      influxdb3: { kind: "prefix", prefix: "EXPLAIN" },
    });
    for (const type of SQL_ENGINES) {
      const planEstimate = engineServerDialect(type).planEstimate;
      if (planEstimate !== "unsupported") expect(Object.isFrozen(planEstimate)).toBe(true);
    }
  });

  test("catalogRead is supplied on every SQL engine, with SQLite's and libSQL's relation read their object read", () => {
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
    }
    expect(composers("sqlite").relations).toBe(composers("sqlite").columns);
    expect(composers("libsql").relations).toBe(composers("libsql").columns);
    for (const type of [
      "postgres",
      "duckdb",
      "mssql",
      "mysql",
      "clickhouse",
      "influxdb3",
      "elasticsearch",
      "opensearch",
      "db2",
    ] as const) {
      expect(composers(type).relations).not.toBe(composers(type).columns);
    }
  });

  test("only SQLite and libSQL fold the declared schema, only PostgreSQL retries a failed catalog read, and only the two search engines map their catalog rows and read their catalog with a command", () => {
    const supplied = (member: "declaredSchema" | "retry" | "mapRows" | "commandShaped") =>
      SQL_ENGINES.filter((type) => {
        const catalogRead = engineServerDialect(type).catalogRead;
        return catalogRead !== "unsupported" && catalogRead[member] !== undefined;
      });
    expect(supplied("declaredSchema")).toEqual(["libsql", "sqlite"]);
    expect(supplied("retry")).toEqual(["postgres"]);
    expect(supplied("mapRows")).toEqual(["elasticsearch", "opensearch"]);
    expect(supplied("commandShaped")).toEqual(["elasticsearch", "opensearch"]);
    const sqlite = engineServerDialect("sqlite").catalogRead;
    const postgres = engineServerDialect("postgres").catalogRead;
    if (sqlite === "unsupported" || postgres === "unsupported") throw new Error("catalog read missing");
    expect(sqlite.declaredSchema?.("MAIN")).toBe("main");
    const libsql = engineServerDialect("libsql").catalogRead;
    if (libsql === "unsupported") throw new Error("catalog read missing");
    expect(libsql.declaredSchema?.("MAIN")).toBe("main");
    expect(Object.isFrozen(postgres.retry)).toBe(true);
    expect(postgres.retry?.matches('relation "pg_depend" does not exist')).toBe(true);
    expect(postgres.retry?.matches('relation "PG_EXTENSION" does not exist')).toBe(true);
    expect(postgres.retry?.matches("permission denied for table orders")).toBe(false);
    expect(postgres.retry?.rewrite).toBe(POSTGRES.withoutExtensionOwnershipTest);
  });
  test("statistics is supplied on PostgreSQL, SQLite, SQL Server and libSQL, and only SQLite and libSQL probe first or note a limit", () => {
    const supplied = SQL_ENGINES.filter((type) => engineServerDialect(type).statistics !== "unsupported");
    expect(supplied).toEqual(["libsql", "mssql", "postgres", "sqlite"]);
    expect(engineServerDialect("duckdb").statistics).toBe("unsupported");
    expect(engineServerDialect("mysql").statistics).toBe("unsupported");
    expect(engineServerDialect("clickhouse").statistics).toBe("unsupported");
    expect(engineServerDialect("influxdb3").statistics).toBe("unsupported");
    expect(engineServerDialect("elasticsearch").statistics).toBe("unsupported");
    expect(engineServerDialect("opensearch").statistics).toBe("unsupported");
    const reading = (type: DatabaseType) => {
      const statistics = engineServerDialect(type).statistics;
      if (statistics === "unsupported") throw new Error(`${type} has no statistics`);
      return statistics;
    };
    expect(supplied.map((type) => reading(type).probe)).toEqual([
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'sqlite_stat1'",
      null,
      null,
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'sqlite_stat1'",
    ]);
    expect(supplied.filter((type) => reading(type).limitNote !== undefined)).toEqual(["libsql", "sqlite"]);
    for (const type of supplied) {
      expect(Object.isFrozen(reading(type))).toBe(true);
      expect(typeof reading(type).build).toBe("function");
    }
    expect(new Set(supplied.map((type) => reading(type).build)).size).toBe(4);
  });

  test("an engine that reads statistics also reads its catalog, since the statistics read is a catalog kind", () => {
    for (const type of ALL_TYPES) {
      const dialect = engineServerDialect(type);
      if (dialect.statistics !== "unsupported") expect(dialect.catalogRead).not.toBe("unsupported");
    }
  });

  test("catalogCapture is supplied on PostgreSQL and SQLite, each with its own kinds, builder and kind words", () => {
    const supplied = SQL_ENGINES.filter((type) => engineServerDialect(type).catalogCapture !== "unsupported");
    expect(supplied).toEqual(["postgres", "sqlite"]);
    for (const type of [
      "duckdb",
      "mssql",
      "mysql",
      "clickhouse",
      "libsql",
      "influxdb3",
      "elasticsearch",
      "opensearch",
      "db2",
    ] as const) {
      expect(engineServerDialect(type).catalogCapture).toBe("unsupported");
    }
    const capture = (type: DatabaseType) => {
      const catalogCapture = engineServerDialect(type).catalogCapture;
      if (catalogCapture === "unsupported") throw new Error(`${type} has no catalog capture`);
      return catalogCapture;
    };
    expect(capture("postgres").kinds).toEqual(["columns", "relations", "indexes"]);
    expect(capture("sqlite").kinds).toEqual(["columns", "indexes"]);
    expect(capture("postgres").kindWords).toEqual({
      r: "table",
      p: "table",
      v: "view",
      m: "materialized_view",
      S: "sequence",
    });
    expect(capture("sqlite").kindWords).toEqual({ table: "table", view: "view", index: "index", trigger: "trigger" });
    for (const type of supplied) {
      expect(Object.isFrozen(capture(type))).toBe(true);
      expect(Object.isFrozen(capture(type).kinds)).toBe(true);
      expect(Object.isFrozen(capture(type).kindWords)).toBe(true);
      expect(typeof capture(type).build).toBe("function");
    }
    expect(capture("postgres").build).not.toBe(capture("sqlite").build);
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
    expect(Object.fromEntries(SQL_ENGINES.map((type) => [type, clientDialect(type)]))).toEqual({
      postgres: { catalogRead: "supported", planEstimate: "supported", catalogCapture: "supported" },
      mysql: { catalogRead: "supported", planEstimate: "supported", catalogCapture: "unsupported" },
      sqlite: { catalogRead: "supported", planEstimate: "supported", catalogCapture: "supported" },
      duckdb: { catalogRead: "supported", planEstimate: "supported", catalogCapture: "unsupported" },
      mssql: { catalogRead: "supported", planEstimate: "supported", catalogCapture: "unsupported" },
      clickhouse: { catalogRead: "supported", planEstimate: "supported", catalogCapture: "unsupported" },
      elasticsearch: { catalogRead: "supported", planEstimate: "unsupported", catalogCapture: "unsupported" },
      opensearch: { catalogRead: "supported", planEstimate: "unsupported", catalogCapture: "unsupported" },
      oracle: { catalogRead: "supported", planEstimate: "unsupported", catalogCapture: "unsupported" },
      db2: { catalogRead: "supported", planEstimate: "unsupported", catalogCapture: "unsupported" },
      cassandra: { catalogRead: "supported", planEstimate: "unsupported", catalogCapture: "unsupported" },
      couchbase: { catalogRead: "supported", planEstimate: "unsupported", catalogCapture: "unsupported" },
      druid: { catalogRead: "supported", planEstimate: "unsupported", catalogCapture: "unsupported" },
      trino: { catalogRead: "supported", planEstimate: "unsupported", catalogCapture: "unsupported" },
      libsql: { catalogRead: "supported", planEstimate: "supported", catalogCapture: "unsupported" },
      influxdb3: { catalogRead: "supported", planEstimate: "supported", catalogCapture: "unsupported" },
    });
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
      "kafka",
      "s3",
      "firestore",
      "snmp",
      "netconf",
      "modbus",
      "prometheus",
      "opcua",
      "mtconnect",
      "mqtt",
      "sparkplug",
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

  test("enginesSupporting answers frozen, in registry order, the engines supplying every member asked", () => {
    const composers = enginesSupporting("catalogRead", "planEstimate");
    expect(composers).toEqual(["postgres", "sqlite", "duckdb", "mssql", "mysql", "clickhouse", "libsql", "influxdb3"]);
    expect(Object.isFrozen(composers)).toBe(true);
    const capture = enginesSupporting("catalogCapture");
    expect(capture).toEqual(["postgres", "sqlite"]);
    expect(Object.isFrozen(capture)).toBe(true);
    expect(enginesSupporting("catalogRead", "catalogCapture")).toEqual(["postgres", "sqlite"]);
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
  test.each(["postgres", "sqlite", "duckdb", "mysql", "clickhouse", "libsql"] as const)(
    "%s composes what the strategy of its declared format builds",
    async (type) => {
      // A granted posture, since the factory refuses SQLite under a denied one; a declaration does not depend on it.
      const provider = await createDatabaseProvider(
        CENSUS_CONNECTION[type],
        {},
        executionContextFor("agent-read-only", { allowExternalFileAccess: true }),
      );
      const strategy = getExplainStrategy(provider.getCapabilities().explainFormat);
      expect(strategy).not.toBeNull();
      expect(composeEstimatingExplain(type, "SELECT 1").sql).toBe(strategy!.buildSql("SELECT 1", "estimate")!);
    },
  );

  test("influxdb3 declares no EXPLAIN strategy, and its estimating plan is DataFusion's plain EXPLAIN", async () => {
    const provider = await createDatabaseProvider(
      CENSUS_CONNECTION.influxdb3,
      {},
      executionContextFor("agent-read-only"),
    );
    expect(provider.getCapabilities().supportsExplain).toBe(false);
    expect(provider.getCapabilities().explainFormat).toBeUndefined();
    expect(composeEstimatingExplain("influxdb3", "SELECT 1")).toEqual({ sql: "EXPLAIN SELECT 1", mode: "execute" });
    expect(composeEstimatingExplain("influxdb3", "explain SELECT 1").sql).toBe("EXPLAIN SELECT 1");
  });

  test("mssql declares no EXPLAIN, and its estimating plan is the session mode", async () => {
    const provider = await createDatabaseProvider(CENSUS_CONNECTION.mssql, {}, executionContextFor("agent-read-only"));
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

describe("dialectOnly", () => {
  test("keeps an overlay's dialect by reference and drops every other key, frozen", () => {
    const dialect = Object.freeze({ catalogRead: "supported" as const });
    const kept = dialectOnly({ dialect, copy: "an engine copy the registries never read" });
    expect(kept).toEqual({ dialect });
    expect(kept.dialect).toBe(dialect);
    expect(Object.isFrozen(kept)).toBe(true);
  });

  test("an overlay with no dialect gives an empty, frozen one", () => {
    const empty = dialectOnly({});
    expect(empty).toEqual({});
    expect(Object.isFrozen(empty)).toBe(true);
  });
});

describe("the resolvers and their readers load alone", () => {
  // A module the overlays reach at load, through a runtime cycle, would read a binding in its temporal dead zone here.
  test.each([
    "src/lib/agent/languages/engines/client.ts",
    "src/lib/agent/languages/engines/server.ts",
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
