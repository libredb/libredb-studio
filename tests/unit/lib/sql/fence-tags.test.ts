import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { fenceTagEngine, isQueryFenceTag } from "@/lib/sql/fence-tags";
import type { DatabaseType } from "@/lib/types";
import { BUNDLED_FENCE_TAGS } from "../../../helpers/bundled-fence-tags";

/**
 * The two questions a fence's info string answers, and why they are two (#396 review).
 *
 * `isQueryFenceTag` asks whether the block holds a query at all — it decides whether a
 * surface offers the editor. `fenceTagEngine` asks WHICH engine the model named, which
 * is the question the first one cannot answer: it says yes to `mysql` on a PostgreSQL
 * connection, and a reader that then stamps the block with the connection's own dialect
 * has relabelled the model's MySQL as PostgreSQL.
 */

describe("fenceTagEngine", () => {
  test("a canonical type-id names its own engine", () => {
    const engines = [
      "postgres",
      "mysql",
      "sqlite",
      "mongodb",
      "redis",
      "oracle",
      "db2",
      "mssql",
      "libredb",
      "couchbase",
      "clickhouse",
      "druid",
      "trino",
      "cassandra",
      "duckdb",
      "prometheus",
      "kafka",
      "etcd",
      "neo4j",
      "milvus",
      "qdrant",
      "influxdb",
      "influxdb3",
      "oxia",
      "databend",
      "s3",
      "firestore",
      "spark",
    ] satisfies DatabaseType[];

    for (const engine of engines) expect(fenceTagEngine(engine, BUNDLED_FENCE_TAGS)).toBe(engine);
  });

  test("the shell tags name no engine: `sql` and an untagged fence get the same answer (#1089)", () => {
    // `null` is fenceTagEngine's "names no engine", the answer an untagged fence and `sql` get.
    for (const tag of ["sh", "bash", "shell"]) expect(fenceTagEngine(tag, BUNDLED_FENCE_TAGS)).toBeNull();
    expect(fenceTagEngine("etcd", BUNDLED_FENCE_TAGS)).toBe("etcd");
  });

  test("oxiacli names oxia, the agent's name for the only command language Oxia runs", () => {
    expect(fenceTagEngine("oxiacli", BUNDLED_FENCE_TAGS)).toBe("oxia");
    expect(isQueryFenceTag("oxiacli", BUNDLED_FENCE_TAGS)).toBe(true);
    expect(fenceTagEngine("oxia", BUNDLED_FENCE_TAGS)).toBe("oxia");
  });

  test("rabbitread names rabbitmq, the agent's name for the only read request language RabbitMQ runs", () => {
    expect(fenceTagEngine("rabbitread", BUNDLED_FENCE_TAGS)).toBe("rabbitmq");
    expect(isQueryFenceTag("rabbitread", BUNDLED_FENCE_TAGS)).toBe(true);
    expect(fenceTagEngine("rabbitmq", BUNDLED_FENCE_TAGS)).toBe("rabbitmq");
  });

  test("kafkaread names kafka, the agent's name for the only metadata read language Kafka runs", () => {
    expect(fenceTagEngine("kafkaread", BUNDLED_FENCE_TAGS)).toBe("kafka");
    expect(isQueryFenceTag("kafkaread", BUNDLED_FENCE_TAGS)).toBe(true);
    expect(fenceTagEngine("kafka", BUNDLED_FENCE_TAGS)).toBe("kafka");
  });

  test("s3api names s3, the agent's name for the only metadata read command language S3 runs", () => {
    expect(fenceTagEngine("s3api", BUNDLED_FENCE_TAGS)).toBe("s3");
    expect(isQueryFenceTag("s3api", BUNDLED_FENCE_TAGS)).toBe(true);
    expect(fenceTagEngine("s3", BUNDLED_FENCE_TAGS)).toBe("s3");
  });

  test("fsquery names firestore, the agent's name for the only metadata read statement language Firestore runs", () => {
    expect(fenceTagEngine("fsquery", BUNDLED_FENCE_TAGS)).toBe("firestore");
    expect(isQueryFenceTag("fsquery", BUNDLED_FENCE_TAGS)).toBe(true);
    expect(fenceTagEngine("firestore", BUNDLED_FENCE_TAGS)).toBe("firestore");
  });

  test("opcuaread names opcua, the agent's name for the OPC UA read request language", () => {
    expect(fenceTagEngine("opcuaread", BUNDLED_FENCE_TAGS)).toBe("opcua");
    expect(isQueryFenceTag("opcuaread", BUNDLED_FENCE_TAGS)).toBe(true);
    expect(fenceTagEngine("opcua", BUNDLED_FENCE_TAGS)).toBe("opcua");
  });

  test("mtconnectread names mtconnect, the agent's name for the MTConnect read request language", () => {
    expect(fenceTagEngine("mtconnectread", BUNDLED_FENCE_TAGS)).toBe("mtconnect");
    expect(isQueryFenceTag("mtconnectread", BUNDLED_FENCE_TAGS)).toBe(true);
    expect(fenceTagEngine("mtconnect", BUNDLED_FENCE_TAGS)).toBe("mtconnect");
  });

  test("sparkplugread names sparkplug, the agent's name for the Sparkplug read request language", () => {
    expect(fenceTagEngine("sparkplugread", BUNDLED_FENCE_TAGS)).toBe("sparkplug");
    expect(isQueryFenceTag("sparkplugread", BUNDLED_FENCE_TAGS)).toBe(true);
  });

  test("mqttread names mqtt, the agent's name for the MQTT read request language", () => {
    expect(fenceTagEngine("mqttread", BUNDLED_FENCE_TAGS)).toBe("mqtt");
    expect(isQueryFenceTag("mqttread", BUNDLED_FENCE_TAGS)).toBe(true);
    expect(fenceTagEngine("mqtt", BUNDLED_FENCE_TAGS)).toBe("mqtt");
  });

  test("promql names prometheus, the agent's name for the PromQL language Prometheus runs", () => {
    expect(fenceTagEngine("promql", BUNDLED_FENCE_TAGS)).toBe("prometheus");
    expect(isQueryFenceTag("promql", BUNDLED_FENCE_TAGS)).toBe(true);
    expect(fenceTagEngine("prometheus", BUNDLED_FENCE_TAGS)).toBe("prometheus");
  });

  test("modbusread names modbus, the agent's name for the only read request language Modbus runs", () => {
    expect(fenceTagEngine("modbusread", BUNDLED_FENCE_TAGS)).toBe("modbus");
    expect(isQueryFenceTag("modbusread", BUNDLED_FENCE_TAGS)).toBe(true);
    expect(fenceTagEngine("modbus", BUNDLED_FENCE_TAGS)).toBe("modbus");
  });

  test("netconfrpc names netconf, the agent's name for the only read request language NETCONF runs", () => {
    expect(fenceTagEngine("netconfrpc", BUNDLED_FENCE_TAGS)).toBe("netconf");
    expect(isQueryFenceTag("netconfrpc", BUNDLED_FENCE_TAGS)).toBe(true);
    expect(fenceTagEngine("netconf", BUNDLED_FENCE_TAGS)).toBe("netconf");
  });

  test("snmpget names snmp, the agent's name for the only read command language SNMP runs", () => {
    expect(fenceTagEngine("snmpget", BUNDLED_FENCE_TAGS)).toBe("snmp");
    expect(isQueryFenceTag("snmpget", BUNDLED_FENCE_TAGS)).toBe(true);
    expect(fenceTagEngine("snmp", BUNDLED_FENCE_TAGS)).toBe("snmp");
  });

  test("etcdctl names etcd, the agent's name for the only command language etcd runs", () => {
    expect(fenceTagEngine("etcdctl", BUNDLED_FENCE_TAGS)).toBe("etcd");
    expect(isQueryFenceTag("etcdctl", BUNDLED_FENCE_TAGS)).toBe(true);
    expect(fenceTagEngine("etcd", BUNDLED_FENCE_TAGS)).toBe("etcd");
  });

  test("db2 has no alias: `sqlpl` and `ibmdb2` name no engine (#786)", () => {
    // Only the type-id itself is read as naming Db2; `sqlpl` is a language, not the product.
    expect(fenceTagEngine("db2", BUNDLED_FENCE_TAGS)).toBe("db2");
    expect(fenceTagEngine("sqlpl", BUNDLED_FENCE_TAGS)).toBeNull();
    expect(fenceTagEngine("ibmdb2", BUNDLED_FENCE_TAGS)).toBeNull();
  });

  test("s3 has no alias: aws, sh, bash and shell name no engine", () => {
    // `aws` names every AWS service, and the shell tags name no engine.
    for (const tag of ["aws", "sh", "bash", "shell"]) expect(fenceTagEngine(tag, BUNDLED_FENCE_TAGS)).toBeNull();
    expect(fenceTagEngine("s3", BUNDLED_FENCE_TAGS)).toBe("s3");
  });

  test("firestore has no alias: firebase, js and javascript name no engine", () => {
    // `firebase` names a platform of many products, and `js` and `javascript` name a language.
    for (const tag of ["firebase", "js", "javascript"]) expect(fenceTagEngine(tag, BUNDLED_FENCE_TAGS)).toBeNull();
    expect(fenceTagEngine("firestore", BUNDLED_FENCE_TAGS)).toBe("firestore");
  });

  test("an alias names the engine it is an alias for", () => {
    expect(fenceTagEngine("postgresql", BUNDLED_FENCE_TAGS)).toBe("postgres");
    expect(fenceTagEngine("pgsql", BUNDLED_FENCE_TAGS)).toBe("postgres");
    expect(fenceTagEngine("mariadb", BUNDLED_FENCE_TAGS)).toBe("mysql");
    expect(fenceTagEngine("sqlite3", BUNDLED_FENCE_TAGS)).toBe("sqlite");
    expect(fenceTagEngine("plsql", BUNDLED_FENCE_TAGS)).toBe("oracle");
    expect(fenceTagEngine("tsql", BUNDLED_FENCE_TAGS)).toBe("mssql");
    expect(fenceTagEngine("sqlserver", BUNDLED_FENCE_TAGS)).toBe("mssql");
    expect(fenceTagEngine("mongo", BUNDLED_FENCE_TAGS)).toBe("mongodb");
    expect(fenceTagEngine("n1ql", BUNDLED_FENCE_TAGS)).toBe("couchbase");
    // The product name a model is likelier to write than the protocol's: a block
    // tagged `turso` holds a statement for a libSQL connection.
    expect(fenceTagEngine("turso", BUNDLED_FENCE_TAGS)).toBe("libsql");
  });

  test("no alias is registered for duckdb, because every candidate names something else", () => {
    // `ddb` is DynamoDB in most of the material a model has read and `duck` names no
    // language at all. An alias that names the WRONG engine is worse here than a
    // missing one: `fenceTagEngine` is what decides whether a plan's deliverable was
    // written for this connection.
    expect(fenceTagEngine("ddb", BUNDLED_FENCE_TAGS)).toBeNull();
    expect(fenceTagEngine("duck", BUNDLED_FENCE_TAGS)).toBeNull();
    expect(isQueryFenceTag("ddb", BUNDLED_FENCE_TAGS)).toBe(false);
  });

  test("a generic tag and an absent one name no engine, so they contradict none", () => {
    // `sql` is the tag a model writes when it is not saying which engine. Mapping it to
    // the connection's would turn a generic tag into a claim the model never made.
    expect(fenceTagEngine("sql", BUNDLED_FENCE_TAGS)).toBeNull();
    expect(fenceTagEngine(undefined, BUNDLED_FENCE_TAGS)).toBeNull();
  });

  test("a tag naming no query language at all names no engine", () => {
    expect(fenceTagEngine("bash", BUNDLED_FENCE_TAGS)).toBeNull();
    expect(fenceTagEngine("json", BUNDLED_FENCE_TAGS)).toBeNull();
  });

  test("naming an engine and holding a query are different questions", () => {
    // The pair that motivated the split: `sql` holds a query and names no engine.
    expect(isQueryFenceTag("sql", BUNDLED_FENCE_TAGS)).toBe(true);
    expect(fenceTagEngine("sql", BUNDLED_FENCE_TAGS)).toBeNull();
    // And the inverse ordering: a tag that names an engine always holds a query.
    expect(isQueryFenceTag("mysql", BUNDLED_FENCE_TAGS)).toBe(true);
    expect(fenceTagEngine("mysql", BUNDLED_FENCE_TAGS)).toBe("mysql");
  });

  test("cql names a language, so it holds a query without naming an engine", () => {
    // The `sql` case again, one language down: CQL is a language rather than a product,
    // and ScyllaDB speaks it too, so reading `cql` as "written for Cassandra" would put
    // a claim in the model's mouth. Keeping it a generic tag, never an engine's alias,
    // is what keeps the offer of the editor separate from the claim about which
    // connection the block was drafted for.
    expect(isQueryFenceTag("cql", BUNDLED_FENCE_TAGS)).toBe(true);
    expect(fenceTagEngine("cql", BUNDLED_FENCE_TAGS)).toBeNull();
    // The product name is the tag that DOES name the engine, and the canonical-engine
    // walk above asserts it.
    expect(isQueryFenceTag("cassandra", BUNDLED_FENCE_TAGS)).toBe(true);
  });

  test("cypher is a language tag that still names one engine, because one type-id runs Cypher", () => {
    // The `promql` rule (Neo4j spec 6.4): Cypher is a language, and while `neo4j` is the only type-id
    // that runs it, a ```cypher block on any other connection was written for another engine. Naming
    // none would let it pass on PostgreSQL as the run's deliverable. A second graph type-id is the
    // moment to revisit this.
    expect(fenceTagEngine("cypher", BUNDLED_FENCE_TAGS)).toBe("neo4j");
    // Naming an engine does not stop the block holding a query, so the editor is still offered it.
    expect(isQueryFenceTag("cypher", BUNDLED_FENCE_TAGS)).toBe(true);
    // The control: the canonical tag names the same engine, so the two spellings cannot disagree.
    expect(isQueryFenceTag("neo4j", BUNDLED_FENCE_TAGS)).toBe(true);
    expect(fenceTagEngine("neo4j", BUNDLED_FENCE_TAGS)).toBe("neo4j");
  });

  test("milvus has no alias: json, http and rest name other things, so none of them names Milvus (vector-family spec 5.7)", () => {
    for (const tag of ["json", "http", "rest"]) expect(fenceTagEngine(tag, BUNDLED_FENCE_TAGS)).not.toBe("milvus");
    expect(fenceTagEngine("milvus", BUNDLED_FENCE_TAGS)).toBe("milvus");
    expect(isQueryFenceTag("milvus", BUNDLED_FENCE_TAGS)).toBe(true);
  });

  test("qdrant has no alias: json, http and rest name other things, so none of them names Qdrant (vector-family spec 6.7)", () => {
    for (const tag of ["json", "http", "rest"]) expect(fenceTagEngine(tag, BUNDLED_FENCE_TAGS)).not.toBe("qdrant");
    expect(fenceTagEngine("qdrant", BUNDLED_FENCE_TAGS)).toBe("qdrant");
    expect(isQueryFenceTag("qdrant", BUNDLED_FENCE_TAGS)).toBe(true);
  });

  test("influxql names influxdb, the only type-id that runs InfluxQL; flux names nothing and is no query tag", () => {
    // The `promql` rule: InfluxQL is a language, and `influxdb3` runs SQL, so a ```influxql block on
    // any other connection was written for another engine.
    expect(fenceTagEngine("influxql", BUNDLED_FENCE_TAGS)).toBe("influxdb");
    expect(isQueryFenceTag("influxql", BUNDLED_FENCE_TAGS)).toBe(true);
    // No type-id runs Flux (I3): an alias would make a Flux block look runnable on `influxdb`.
    expect(fenceTagEngine("flux", BUNDLED_FENCE_TAGS)).toBeNull();
    expect(isQueryFenceTag("flux", BUNDLED_FENCE_TAGS)).toBe(false);
    // `influxdb3` has no alias: its blocks are DataFusion SQL, and `sql` names no engine.
    expect(fenceTagEngine("influxdb3", BUNDLED_FENCE_TAGS)).toBe("influxdb3");
    expect(isQueryFenceTag("influxdb3", BUNDLED_FENCE_TAGS)).toBe(true);
    expect(fenceTagEngine("sql", BUNDLED_FENCE_TAGS)).toBeNull();
  });

  test("weaviateapi names weaviate, the agent's name for the only request language weaviate runs", () => {
    expect(fenceTagEngine("weaviateapi", BUNDLED_FENCE_TAGS)).toBe("weaviate");
    expect(isQueryFenceTag("weaviateapi", BUNDLED_FENCE_TAGS)).toBe(true);
    expect(fenceTagEngine("weaviate", BUNDLED_FENCE_TAGS)).toBe("weaviate");
  });

  test("rediscli names redis, the agent's name for the only command language redis runs", () => {
    expect(fenceTagEngine("rediscli", BUNDLED_FENCE_TAGS)).toBe("redis");
    expect(isQueryFenceTag("rediscli", BUNDLED_FENCE_TAGS)).toBe(true);
    expect(fenceTagEngine("redis", BUNDLED_FENCE_TAGS)).toBe("redis");
  });

  test("milvusrpc names milvus, the agent's name for the only request language milvus runs", () => {
    expect(fenceTagEngine("milvusrpc", BUNDLED_FENCE_TAGS)).toBe("milvus");
    expect(isQueryFenceTag("milvusrpc", BUNDLED_FENCE_TAGS)).toBe(true);
    expect(fenceTagEngine("milvus", BUNDLED_FENCE_TAGS)).toBe("milvus");
  });

  test("qdrantapi names qdrant, the agent's name for the only request language qdrant runs", () => {
    expect(fenceTagEngine("qdrantapi", BUNDLED_FENCE_TAGS)).toBe("qdrant");
    expect(isQueryFenceTag("qdrantapi", BUNDLED_FENCE_TAGS)).toBe(true);
    expect(fenceTagEngine("qdrant", BUNDLED_FENCE_TAGS)).toBe("qdrant");
  });

  test("libredbkv names libredb, the agent's name for the only command language libredb runs", () => {
    expect(fenceTagEngine("libredbkv", BUNDLED_FENCE_TAGS)).toBe("libredb");
    expect(isQueryFenceTag("libredbkv", BUNDLED_FENCE_TAGS)).toBe(true);
    expect(fenceTagEngine("libredb", BUNDLED_FENCE_TAGS)).toBe("libredb");
  });

  test("oxia has no alias: `oxia` already names the engine and its CLI, and the shell tags name no engine (O14)", () => {
    for (const tag of ["sh", "bash", "shell", "oxia-client"])
      expect(fenceTagEngine(tag, BUNDLED_FENCE_TAGS)).toBeNull();
    expect(fenceTagEngine("oxia", BUNDLED_FENCE_TAGS)).toBe("oxia");
    expect(isQueryFenceTag("oxia", BUNDLED_FENCE_TAGS)).toBe(true);
  });

  test("databend has no alias: a Databend block is Databend's SQL, and `sql` names no engine", () => {
    // Before the `databend` type-id a Databend server was a MySQL-wire relative; a ```databend block now names its own
    // engine, never `mysql`.
    expect(fenceTagEngine("databend", BUNDLED_FENCE_TAGS)).toBe("databend");
    expect(isQueryFenceTag("databend", BUNDLED_FENCE_TAGS)).toBe(true);
    expect(fenceTagEngine("sql", BUNDLED_FENCE_TAGS)).toBeNull();
  });

  test("promql is a language tag that still names one engine, because one type-id runs PromQL", () => {
    // An alias names the type-id a block's text runs on, not a product: `mariadb` names `mysql`
    // and `turso` names `libsql`. Every PromQL server this product reaches, VictoriaMetrics
    // included, connects through `prometheus` (#1085), so a ```promql block on any other
    // connection was written for another engine. Naming none would let it pass there as the run's
    // deliverable, the `mysql`-on-PostgreSQL case `fenceTagEngine` exists to catch.
    expect(fenceTagEngine("promql", BUNDLED_FENCE_TAGS)).toBe("prometheus");
    // Naming an engine does not stop the block holding a query, so the editor is still offered it.
    expect(isQueryFenceTag("promql", BUNDLED_FENCE_TAGS)).toBe(true);
    // The control: the canonical tag names the same engine, so the two spellings cannot disagree.
    expect(isQueryFenceTag("prometheus", BUNDLED_FENCE_TAGS)).toBe(true);
    expect(fenceTagEngine("prometheus", BUNDLED_FENCE_TAGS)).toBe("prometheus");
  });
});

describe("the bundled fence tags", () => {
  // One map answers both questions, so a tag it holds both holds a query and names its engine. `sql` is the one
  // deliberate tag outside it: it is a language every SQL engine speaks, so it names none.
  const LANGUAGE_ONLY = ["sql"];
  // Known debt, not a rule: `cql` should name `cassandra`, the one type-id that runs CQL (backlog B86). Fixing
  // B86 fails the test below, and deletes this entry.
  const KNOWN_GAPS = ["cql"];

  test("every tag the bundled map holds holds a query, and sql and the known gaps hold one naming none", () => {
    for (const [tag, engine] of BUNDLED_FENCE_TAGS) {
      expect({
        tag,
        query: isQueryFenceTag(tag, BUNDLED_FENCE_TAGS),
        named: fenceTagEngine(tag, BUNDLED_FENCE_TAGS),
      }).toEqual({
        tag,
        query: true,
        named: engine,
      });
    }
    for (const tag of [...LANGUAGE_ONLY, ...KNOWN_GAPS]) {
      expect(BUNDLED_FENCE_TAGS.has(tag)).toBe(false);
      expect(isQueryFenceTag(tag, BUNDLED_FENCE_TAGS)).toBe(true);
      expect(fenceTagEngine(tag, BUNDLED_FENCE_TAGS)).toBeNull();
    }
  });
});

describe("the readers read the map they are handed", () => {
  test("the readers answer from the map they are handed: an id or alias it holds names its engine, anything else names none", () => {
    const planted = new Map([
      ["acmefence", "acmefence"],
      ["acmefenceql", "acmefence"],
    ]);
    const empty = new Map<string, string>();
    for (const tag of ["acmefence", "acmefenceql"]) {
      expect({ tag, named: fenceTagEngine(tag, planted), query: isQueryFenceTag(tag, planted) }).toEqual({
        tag,
        named: "acmefence",
        query: true,
      });
      expect({ tag, named: fenceTagEngine(tag, empty), query: isQueryFenceTag(tag, empty) }).toEqual({
        tag,
        named: null,
        query: false,
      });
    }
    for (const map of [planted, empty]) {
      for (const tag of ["sql", "cql", undefined]) {
        expect({ tag, named: fenceTagEngine(tag, map), query: isQueryFenceTag(tag, map) }).toEqual({
          tag,
          named: null,
          query: true,
        });
      }
      for (const tag of ["bash", "Acmefence", "constructor", "__proto__", "toString", "", randomUUID()]) {
        expect({ tag, named: fenceTagEngine(tag, map), query: isQueryFenceTag(tag, map) }).toEqual({
          tag,
          named: null,
          query: false,
        });
      }
    }
  });
});
