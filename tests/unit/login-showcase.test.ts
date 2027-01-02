/**
 * The login page's showcase of engines (src/lib/catalog/login-showcase.ts): every served engine, legacy or a provider
 * package's, in the order distribution/showcase-order.json states, then each served engine the file does not list (an
 * operator's package) by the picker's order, composed on the server with the login page's other facts.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { ClientEngine } from "@/lib/catalog/client-catalog";
import { clientCatalogOf } from "@/lib/catalog/client-catalog-of";
import { inPickerOrder } from "@/lib/catalog/engine-order";
import { enginePresentation, presentationOf } from "@/lib/engine-presentation";
import {
  loginShowcaseOf,
  readShowcaseOrder,
  SHOWCASE_ORDER_FILE,
  ShowcaseOrderError,
} from "@/lib/catalog/login-showcase";
import { loginCatalogFacts } from "@/lib/catalog/served-client-catalog";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { composeFormEntry, composeStringEntry } from "@/lib/db/connection-compose";
import {
  type EngineRecord,
  forgetServerCatalog,
  installServerCatalog,
  type ServerCatalog,
} from "@/lib/db/server-catalog";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { admittedFor, admittedManifest, plantedPresentation } from "../helpers/package-catalog";
import { publishedServerCatalog } from "../helpers/planted-client-catalog";
import { shippedEngines } from "../helpers/shipped-engines";

const ROOT = path.resolve(import.meta.dir, "..", "..");

/** The order the distribution states, as the file holds it. */
function committedOrder(): readonly string[] {
  return readShowcaseOrder(JSON.parse(readFileSync(path.join(ROOT, SHOWCASE_ORDER_FILE), "utf8")));
}

/** `catalog` with one planted package per `[id, displayName]` of `extra` admitted beside its packages. */
function withOperatorPackages(extra: readonly (readonly [string, string])[]): ServerCatalog {
  const published = publishedServerCatalog();
  const planted = extra.map(([id, displayName]) =>
    admittedFor(
      `acme-${id}`,
      admittedManifest(id, (engine) => {
        (engine as Record<string, unknown>).displayName = displayName;
      }),
    ),
  );
  const composed = composeServerCatalog(planted, [], STUDIO_GRANT_REGISTER);
  return Object.freeze({
    engines: new Map([...published.engines, ...[...composed.engines].filter(([id]) => !published.engines.has(id))]),
    unavailable: published.unavailable,
    unloadedFieldClasses: published.unloadedFieldClasses,
    notInUse: published.notInUse,
  });
}

afterEach(() => forgetServerCatalog());

describe("the login showcase", () => {
  test("the distribution's showcase order names every shipped engine once, in recognisability order", () => {
    const order = committedOrder();
    // Recognisability first: an evaluator meets the names they already know before the ones they do not. Kafka, MQTT
    // and Sparkplug B keep the places they held before their moves into provider packages.
    expect(order).toEqual([
      "postgres",
      "mysql",
      "sqlite",
      // Immediately after SQLite: the two file-based engines read together, and
      // DuckDB is the best-known name of the analytical group.
      "duckdb",
      "mongodb",
      "redis",
      "oracle",
      "mssql",
      // Right after SQL Server (#786): a mainstream relational engine, read beside Oracle and
      // SQL Server rather than among the search and analytical engines.
      "db2",
      // Behind Db2: the other database of the large enterprise systems, read beside it.
      "saphana",
      // Behind SAP HANA: the relational database of InterSystems.
      "iris",
      // After Db2: a relational engine of the same group, less known than the four before it.
      "firebird",
      // Behind Firebird: one more relational engine, read beside it.
      "cubrid",
      // Behind Firebird: the file many offices keep their tables in, opened from the Studio server's disk.
      "msaccess",
      "elasticsearch",
      "opensearch",
      // Behind OpenSearch: the third search engine built on Lucene, read beside the two before it.
      "solr",
      // Behind Solr: the search engine of the group that is not built on Lucene.
      "meilisearch",
      // Behind Meilisearch: the search server asked the same way, with one JSON search.
      "typesense",
      // Behind Meilisearch: the search engine of the group that is asked in SQL.
      "manticore",
      "cassandra",
      // Behind Cassandra: the other store of partitioned keys, and the name every team on AWS knows.
      "dynamodb",
      // Behind Cassandra and DynamoDB: the third store of rows found by their key, on a Hadoop cluster.
      "hbase",
      // Behind Cassandra and ahead of the analytical stores: the best-known graph
      // database.
      "neo4j",
      // Behind Neo4j: the graph stores that are asked in the W3C's query language, read beside the graph database.
      "sparql",
      // Behind the SPARQL stores: the graph database that is asked in a language of its own, DQL.
      "dgraph",
      "couchbase",
      // Behind Couchbase: the other store a cluster keeps in memory.
      "ignite",
      // Behind Couchbase: the document database whose name it is read with.
      "couchdb",
      // Behind CouchDB: the document database that is a graph and a relational one too.
      "surrealdb",
      // Behind SurrealDB: a document and key-value store that is asked in SQL.
      "harper",
      "clickhouse",
      "druid",
      // Behind ClickHouse and Druid: the third analytical database.
      "exasol",
      // Behind Exasol: the database whose queries go on over a stream as its rows arrive.
      "timeplus",
      "trino",
      // Directly behind Trino: the project it was forked from, read as one pair.
      "presto",
      // Behind Trino: the two SQL engines of a Hadoop cluster, the better known of them first.
      "hive",
      "impala",
      // Behind the engines of a Hadoop cluster: the query engine over the files of a data lake.
      "dremio",
      // Behind Dremio: the catalog of the tables such an engine reads.
      "iceberg",
      // Behind Trino and ahead of libSQL (#1085): a name every cloud-native evaluator knows,
      // met as the metrics store beside their databases rather than as one of them.
      "prometheus",
      // Directly after Prometheus (InfluxDB spec R28): the two time-series stores read together, one InfluxDB
      // connection type per query language.
      "influxdb",
      "influxdb3",
      // Behind InfluxDB: the three time-series databases that are read in SQL.
      "questdb",
      "tdengine",
      "greptimedb",
      // Behind GreptimeDB: the time-series database of industrial devices, one connection type for each of its two
      // models.
      "iotdb",
      "iotdbtable",
      // Behind the time-series stores: the log stores, the best known of them first.
      "loki",
      "graylog",
      "victorialogs",
      // Behind the time-series stores and ahead of etcd: the event streaming platform a team runs beside its databases.
      // Its place is the one it held before its move into a provider package.
      "kafka",
      // Behind Kafka: the other streaming platform, whose topics are read the same way.
      "pulsar",
      // Behind the time-series stores and ahead of libSQL (#1089), for the reason the two before it sit where they do: the store
      // a Kubernetes control plane keeps its state in, met beside the databases rather than as one of them.
      "etcd",
      // Behind etcd: the two other stores a cluster keeps its settings in, the older of them first.
      "zookeeper",
      "consul",
      // Behind Consul: the directory a company keeps its people and groups in.
      "ldap",
      // Behind etcd and ahead of libSQL (vector-family spec 10.3): the vector databases a team runs beside its
      // databases, met beside them rather than as one of them, as the three before them are; Milvus first,
      // the one of the two an evaluator is more likely to have met.
      "milvus",
      "qdrant",
      // Behind Qdrant: the third vector database of the group, the one a prototype most often starts on.
      "chromadb",
      // Behind Qdrant and ahead of libSQL (SB3-1.2 R19): the store an Apache Pulsar cluster keeps its metadata
      // in, met beside the databases rather than as one of them.
      "oxia",
      // Behind Oxia and ahead of libSQL (design 7.2): the cloud data warehouse a team runs beside its databases,
      // the newest name on this page, so only libSQL and the embedded store move (the Milvus, Qdrant, Oxia precedent).
      "databend",
      // Behind Databend and ahead of libSQL: the object store a team keeps its files in beside its
      // databases, the newest name on this page, so only libSQL and the embedded store move (the Milvus, Qdrant, Oxia
      // and Databend precedent).
      "s3",
      // Behind S3: the object store of a team on Azure, with its tables and queues.
      "azurestorage",
      // Behind S3 and ahead of libSQL: the platform a cloud-native team runs its databases on, met beside the
      // databases rather than as one of them, and the newest name on this page.
      "kubernetes",
      // Behind Kubernetes and ahead of BigQuery: the publish and subscribe broker of the devices a team watches, at the
      // place it held before its move into a provider package.
      "mqtt",
      // Behind Kubernetes and ahead of libSQL: the cloud data warehouse a team runs beside its databases, so only libSQL
      // and the embedded store move, as they did for Databend.
      "bigquery",
      // Behind BigQuery: the relational database of Google Cloud, one connection type for each of its two dialects.
      "spanner",
      "spannerpg",
      // Behind BigQuery: the warehouse and the query service of a team on AWS, the better known of them first.
      "redshift",
      "athena",
      // Behind BigQuery and ahead of libSQL: the document database a Google Cloud team runs beside its databases,
      // so only libSQL and the embedded store move, as they did for BigQuery.
      "firestore",
      // Behind Firestore and ahead of libSQL (#1656): the message broker a team runs beside its databases, so only
      // libSQL and the embedded store move, as they did for Firestore.
      "rabbitmq",
      // Behind RabbitMQ: the two brokers of one project, one connection type for each, the older first.
      "activemq",
      "artemis",
      // Behind RabbitMQ: the other message broker of the page, whose streams keep what was published.
      "nats",
      // Behind RabbitMQ and ahead of libSQL: the third cloud data warehouse, so only libSQL and the embedded store
      // move, as they did for RabbitMQ.
      "snowflake",
      // Behind Snowflake: the cloud data warehouse read beside it.
      "databricks",
      // Behind Snowflake and ahead of libSQL: the open-source engine a data team runs its lakehouse SQL on, so only
      // libSQL, the embedded store and OPC UA move.
      "spark",
      // Behind Spark and ahead of libSQL (#1566): the third vector database on the page, and the newest name.
      "weaviate",
      // Behind Weaviate and ahead of libSQL: the hosted SQLite of a team on Cloudflare Workers, beside the other
      // hosted SQLite, so only libSQL, the embedded store and the names behind it move.
      "d1",
      "libsql",
      // Behind libSQL: SQLite on a cluster of servers.
      "rqlite",
      "libredb",
      // Last (rank 37), behind the embedded store: an industrial address space is the least recognisable
      // name on a page of databases, so no existing engine moves for it (#1677).
      "opcua",
      "mtconnect",
      // Last, behind the address space and the agent: a device's registers are named only by a map
      // the user writes, which is the narrowest name of the three (#1723).
      "modbus",
      // network engineers rather than by the readers a page of databases is written for (#1724).
      "netconf",
      "snmp",
      // Last, behind SNMP (#1720): the industrial payload carried over MQTT, the narrowest name on the page, at the
      // place it held before its move into a provider package.
      "sparkplug",
      // Last, behind Sparkplug B: the newest interface of the network devices NETCONF and SNMP already stand for, then
      // the two LoRaWAN network servers, the better known of them first.
      "gnmi",
      "thethingsstack",
      "chirpstack",
      // Last: a customer platform and a spreadsheet, whose objects and sheets are read as tables, the two names on the
      // page that are no database, broker or device.
      "salesforce",
      "googlesheets",
      // Last, behind the two: the servers of health records, a name the team of a hospital or an insurer knows.
      "fhir",
      // Last, behind FHIR: the archives of medical images, the narrower of the two names a hospital knows.
      "dicomweb",
    ]);
    expect([...order].sort()).toEqual(
      shippedEngines()
        .map(({ id }) => id)
        .sort(),
    );
  });

  test("the showcase lists every served engine in the distribution's order, a package engine included, and an unlisted one after them by display name", () => {
    const order = committedOrder();
    const published = publishedServerCatalog();
    const showcase = loginShowcaseOf(published.engines.values(), order);
    expect(showcase.map(({ id }) => id)).toEqual([...order]);
    for (const entry of showcase) {
      const record = published.engines.get(entry.id);
      if (record === undefined) throw new Error(`no record of ${entry.id}`);
      const declared = record.presentation;
      expect(entry).toEqual({
        id: record.id,
        label: record.client.displayName,
        embedded: record.client.location !== "external",
        presentation:
          declared === null
            ? null
            : {
                ...(declared.icon === undefined ? {} : { icon: declared.icon }),
                ...(declared.color === undefined ? {} : { color: declared.color }),
              },
        scheme: composeStringEntry(record.client.connectionString).scheme,
        port: composeFormEntry(record.client.connection.form).defaults.port,
      });
    }
    expect(showcase.find(({ id }) => id === "libredb")?.embedded).toBe(true);
    // Each entry is drawn as every other surface draws its engine: with the icon and colour its presentation declares.
    for (const entry of showcase) {
      const record = published.engines.get(entry.id) as EngineRecord;
      const drawn = presentationOf(entry.label, entry.presentation);
      const expected = enginePresentation(
        clientCatalogOf(new Map([[entry.id, record]]), new Map(), () => null).engines[0] as ClientEngine,
      );
      expect({ id: entry.id, ...drawn }).toEqual({ id: entry.id, ...expected });
    }
    expect(Object.isFrozen(showcase)).toBe(true);

    // Operators' packages the file does not list follow the listed engines, in the picker's order, and a listed
    // engine the server does not serve is not drawn.
    const extra = [
      ["acmeshowzed", `Zed ${randomUUID()}`],
      ["acmeshowable", `Able ${randomUUID()}`],
    ] as const;
    const operated = withOperatorPackages(extra);
    const unlisted = inPickerOrder(
      [...operated.engines.values()].filter(({ id }) => id === "acmeshowzed" || id === "acmeshowable"),
    ).map(({ id }): string => id);
    expect(unlisted).toEqual(["acmeshowable", "acmeshowzed"]);
    expect(loginShowcaseOf(operated.engines.values(), order).map(({ id }) => id)).toEqual([...order, ...unlisted]);
    const withoutMqtt = [...operated.engines.values()].filter(({ id }) => id !== "mqtt");
    expect(loginShowcaseOf(withoutMqtt, order).map(({ id }) => id)).toEqual([
      ...order.filter((id) => id !== "mqtt"),
      ...unlisted,
    ]);

    // The login page's facts carry the showcase of the served records, composed on the server.
    installServerCatalog(operated);
    expect(loginCatalogFacts().showcase).toEqual(loginShowcaseOf(operated.engines.values(), order));
  });

  test("an engine that leaves its defaults out shows no port, and one that states a port shows it", () => {
    const planted = (id: string, edit: (engine: { connection: Record<string, unknown> }) => void) =>
      admittedFor(
        `acme-${id}`,
        admittedManifest(id, (engine) => edit(engine as unknown as { connection: Record<string, unknown> })),
      );
    const composed = composeServerCatalog(
      [
        planted("acmeportless", (engine) => delete engine.connection.defaults),
        planted("acmeported", (engine) => (engine.connection.defaults = { port: 7443 })),
      ],
      [],
      STUDIO_GRANT_REGISTER,
    );
    const ports = loginShowcaseOf(composed.engines.values(), []).map(({ id, port }) => [id, port]);

    expect(ports).toEqual([
      ["acmeported", 7443],
      ["acmeportless", null],
    ]);
  });

  test("a showcase order that is not a list of distinct engine ids is refused by name", () => {
    const sentence = (why: string) =>
      `${SHOWCASE_ORDER_FILE} is not a showcase order: ${why}. It holds one member, engines, a list of distinct engine ids.`;
    const cases: readonly (readonly [unknown, string])[] = [
      [null, "it is not an object"],
      [["postgres"], "it is not an object"],
      [{}, "it holds no engines list"],
      [{ engines: "postgres" }, "it holds no engines list"],
      [{ engines: ["postgres"], extra: true }, 'it holds the member "extra", which a showcase order has not'],
      [{ engines: ["postgres", 7] }, "the entry at 1 is not an engine id"],
      [{ engines: ["postgres", "Not An Id"] }, "the entry at 1 is not an engine id"],
      [{ engines: ["postgres", "mysql", "postgres"] }, 'the engine "postgres" is listed twice, at 0 and at 2'],
    ];
    for (const [value, why] of cases) {
      expect(() => readShowcaseOrder(value)).toThrow(ShowcaseOrderError);
      expect(() => readShowcaseOrder(value)).toThrow(sentence(why));
    }
    expect(readShowcaseOrder({ engines: [] })).toEqual([]);
    const presentation = plantedPresentation();
    // An engine id is a type id: no value of a package's display text can be one.
    expect(() => readShowcaseOrder({ engines: [presentation.labels?.entityName] })).toThrow(ShowcaseOrderError);
  });
});
