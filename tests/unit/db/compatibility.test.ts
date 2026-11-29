/**
 * Wire-compatibility registry tests (issue #424, Phase 0).
 *
 * The registry publishes a claim - "this engine works through that driver" - so
 * the tests here are mostly about what the registry is FORBIDDEN to contain. The
 * claim discipline in #424 says a name counts only after a live gate-4 probe, and
 * an unprobed entry is indistinguishable from a probed one to a reader. So the
 * "every entry carries a probed version" test below is not a formality: it is the
 * enforcement mechanism for that rule, moved out of a policy sentence and into CI.
 */
import { describe, test, expect } from "bun:test";
import { legacyEngineGrants, STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import {
  WIRE_COMPATIBLE_ENGINES,
  compatibleEnginesFor,
  CONNECTION_FORM_URI_MODE,
  CONNECTION_STRING_ACCEPTED,
  connectableProductCount,
  EXTERNAL_DATABASE_TYPES,
  isExternalDatabaseType,
  SHIPPED_DATABASE_TYPES,
} from "@/lib/db/compatibility";
import { SEED_ONLY_FIELDS } from "@/lib/db/connection-fields";
import { createDatabaseProvider } from "@/lib/db/factory";
import { catalogChoice } from "@/lib/db/catalog-scope";
import { DatabaseConfigError } from "@/lib/db/errors";
import { getDBConfig, isFileBased } from "@/lib/db-ui-config";
import type { DatabaseType } from "@/lib/types";
import { isQueryFenceTag } from "@/lib/sql/fence-tags";
import { parse as parseYaml } from "yaml";
import { BUNDLED_FENCE_TAGS } from "../../helpers/bundled-fence-tags";
import { CENSUS_CONNECTION, censusConnection } from "../../helpers/census-connection";
import { legacyAgentCredentialTable, legacyRegisterEngines, legacyRegisterTable } from "../../helpers/legacy-register";
import { publishedEngineIds } from "../../helpers/published-engines";
import { admittedFor, admittedManifest, withDeclaredRelative } from "../../helpers/package-catalog";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { LEGACY_ENGINES } from "@/lib/provider-host/legacy-adapter/records";

const agentCredentialRequired = legacyRegisterTable("agentCredentialRequired");
const exposable = legacyRegisterTable("exposable");
const statementRead = legacyRegisterTable("statementRead");
const readRootsRequired = legacyRegisterTable("readRootsRequired");
const readsFileAccessPosture = legacyRegisterTable("readsFileAccessPosture");
const singleWriterFile = legacyRegisterTable("singleWriterFile");
const opensLocalFile = legacyRegisterTable("opensLocalFile");
const hostPathFields = legacyRegisterTable("hostPathFields");
const serverLevelWithoutDatabase = legacyRegisterTable("serverLevelWithoutDatabase");
const servesOneSession = legacyRegisterTable("servesOneSession");
const agentExecution = legacyRegisterEngines("agentExecution");
const agentCredential = legacyAgentCredentialTable();

/**
 * The compose service that reproduces each registry entry.
 *
 * The docs section makes this a promise in one sentence - "Reproduce any row with
 * the `compat` profile of the container fixture" - and until now nothing held the
 * fixture to it. That gap has already shipped once on the other half of the file:
 * `redis` was a published engine with no compose service at all, fixed in #426
 * only because someone went looking.
 *
 * The mapping is written out rather than slugged from the name, because not every
 * service is the name lowercased: DragonflyDB runs as `dragonfly` and ScyllaDB as
 * `scylla`, both dropping a suffix the name carries. A slug function would need
 * those exceptions encoded
 * inside it anyway, and it would quietly invent a service name for the next entry
 * instead of failing until a human declares one.
 */
const COMPOSE_SERVICE_BY_ENGINE: Readonly<Record<string, string>> = {
  Citus: "citus",
  CockroachDB: "cockroachdb",
  Materialize: "materialize",
  RisingWave: "risingwave",
  TimescaleDB: "timescaledb",
  YugabyteDB: "yugabytedb",
  "Apache Cloudberry (incubating)": "cloudberry",
  "AlloyDB Omni": "alloydb",
  "Percona Distribution for PostgreSQL": "percona-postgresql",
  ParadeDB: "paradedb",
  OrioleDB: "orioledb",
  MariaDB: "mariadb",
  TiDB: "tidb",
  StarRocks: "starrocks",
  "Apache Doris": "doris",
  "Percona Server for MySQL": "percona-mysql",
  Vitess: "vitess",
  OceanBase: "oceanbase",
  SingleStore: "singlestore",
  Valkey: "valkey",
  DragonflyDB: "dragonfly",
  KeyDB: "keydb",
  Garnet: "garnet",
  FerretDB: "ferretdb",
  ScyllaDB: "scylla",
  VictoriaMetrics: "victoriametrics",
  Redpanda: "redpanda",
};

describe("wire-compatibility registry", () => {
  test("the shipped list holds every database type the product declares", () => {
    // SHIPPED_DATABASE_TYPES used to be a hand-written `readonly DatabaseType[]`,
    // which made the count test below a tautology: both sides read the same
    // constant, so forgetting a newly added type-id undercounted silently. It is
    // now the generated catalog's keys, so it lists exactly the bundled declarations.
    // This test guards the other direction - a stale entry for a type-id that no
    // longer exists - by cross-checking against an independently maintained
    // exhaustive record over the published union.
    for (const type of SHIPPED_DATABASE_TYPES) {
      expect(isQueryFenceTag(type, BUNDLED_FENCE_TAGS)).toBe(true);
    }
    expect(SHIPPED_DATABASE_TYPES.length).toBe(new Set(SHIPPED_DATABASE_TYPES).size);
  });

  test("ScyllaDB is recorded as a partial Cassandra relative, on what the probe measured", () => {
    // The entry exists because the gate-4 probe ran (2026-08-21/22, #424 Phase 4) and
    // not because `cassandra-driver` connects - that would be the "connects, therefore
    // supported" claim this registry refuses. What it measured: ten of the fifteen
    // surfaces answer, and the five that do not - overview, health, performance
    // metrics, active sessions, monitoring - all fail with the one verbatim error
    // `Keyspace system_views does not exist`, which also takes Test Connection down
    // because it calls getHealth(). That is `partial` and not `query-only`, because the
    // object browser, column metadata and index metadata all work. The version pinned
    // here is two strings on purpose: `system.local.release_version` publishes the
    // Cassandra compatibility number 3.0.8, and the real build lives in
    // `system.versions`, which the provider does not read. Of the three doubts the
    // provider doc raised, `system_views` and the version shape held; `gossip_generation`
    // does exist on ScyllaDB and answers.
    expect(SHIPPED_DATABASE_TYPES).toContain("cassandra");
    const relatives = compatibleEnginesFor("cassandra");
    expect(relatives.map((engine) => engine.name)).toEqual(["ScyllaDB"]);
    const scylla = relatives[0];
    expect(scylla?.via).toBe("cassandra");
    expect(scylla?.tier).toBe("partial");
    expect(scylla?.probedVersion).toBe("ScyllaDB 2026.2.4-0.20260810.e54224b8cebb (advertises Cassandra 3.0.8)");
    expect(scylla?.caveats.some((caveat) => caveat.includes("system_views"))).toBe(true);
    expect(WIRE_COMPATIBLE_ENGINES.map((engine) => engine.name.toLowerCase())).toContain("scylladb");
  });

  test("Apache Doris is recorded as a full MySQL relative, on what the 2026-09-06 re-measurement found", () => {
    // Probed 2026-08-26 against `apache/doris:all-in-one-4.1.3` (#424 Phase 0). The entry
    // exists because StarRocks - already registered here - is a FORK of Doris, and this
    // registry had been carrying the fork while missing the original. It is not a copy of
    // that row: every one of the fifteen surfaces answers where StarRocks still loses health and
    // the session panel to its missing information_schema.PROCESSLIST,
    // and the numbers are the sharp difference. StarRocks reports hard zeros; Doris reports
    // 2000 rows and 10187 bytes for a table holding exactly that, so the object browser and
    // the table-statistics panel are trustworthy here.
    //
    // The tier was `partial` for exactly two surfaces, the overview and health panels, and
    // for one cause that was ours rather than the engine's: `SHOW STATUS LIKE '...'` is a
    // parse error in the Doris grammar while a bare `SHOW STATUS` is accepted. Both panels
    // render since that read was fixed (#573), and the Explain panel renders Doris's own
    // text plan since the provider stopped sending `EXPLAIN FORMAT=JSON` (#574), so the
    // tier is `full`. Verified in a browser against the built app on 2026-09-06.
    const relatives = compatibleEnginesFor("mysql");
    const doris = relatives.find((engine) => engine.name === "Apache Doris");
    expect(doris).toBeDefined();
    expect(doris?.via).toBe("mysql");
    expect(doris?.tier).toBe("full");
    expect(doris?.probedVersion).toBe("Apache Doris 4.1.3-rc02-7126cf65d96 (version() reports 5.7.99)");
    // The caveat set has to name the traps that remain, because each one is a thing a reader
    // would otherwise believe works: the invisible foreign key and the absent indexes. It
    // also has to say what the overview publishes now that it renders, which is an absence
    // rather than a number, because Doris answers `SHOW STATUS` and
    // `SHOW VARIABLES LIKE 'max_connections'` with zero rows each. The fictitious version()
    // number is deliberately absent from this list: the overview reads @@version_comment
    // instead and shows the real build, so it is no longer something a reader would be
    // misled by.
    const caveats = doris?.caveats.join(" ") ?? "";
    expect(caveats).toContain("N/A, not published");
    expect(caveats).toContain("KEY_COLUMN_USAGE");
    expect(caveats).toContain("information_schema.statistics");
    // The two resolved claims must not come back: neither panel is unavailable any more.
    expect(doris?.caveats.some((caveat) => caveat.includes("The Explain panel does not work"))).toBe(false);
    expect(doris?.caveats.some((caveat) => caveat.includes("panels are unavailable"))).toBe(false);
  });

  test("the Doris row is not the StarRocks row, and says so where it matters", () => {
    // A fork's measurements are a PRIOR, never an inheritance. This test pins the one
    // difference that would be tempting to copy across and would be wrong: StarRocks'
    // caveats say a freshly loaded table's row count and size both wait on its own
    // background statistics collector, and Doris's must not, because the probe read the
    // true numbers there immediately.
    const byName = new Map(WIRE_COMPATIBLE_ENGINES.map((engine) => [engine.name, engine]));
    const starrocks = byName.get("StarRocks");
    const doris = byName.get("Apache Doris");
    expect(starrocks?.caveats.some((caveat) => caveat.includes("background statistics collector catches up"))).toBe(
      true,
    );
    expect(doris?.caveats.some((caveat) => caveat.includes("background statistics collector"))).toBe(false);
    expect(doris?.caveats.some((caveat) => caveat.includes("2000 rows"))).toBe(true);
  });

  test("QuestDB is NOT in the registry, and the reason is the one a provider probe cannot see", async () => {
    // Probed 2026-08-26 against `questdb/questdb:10.0.1` and REFUSED a row (#424 Phase 0),
    // which is why this test asserts an absence. It is here rather than left implicit
    // because QuestDB is the most re-addable name on that list: it speaks the PostgreSQL
    // wire protocol, and through the provider a statement answers three rows, so every
    // signal short of a browser says "query-only relative, register it".
    //
    // In the product the editor cannot run anything. It always attaches a `queryId`, the
    // provider then issues `SELECT pg_backend_pid()` first, and QuestDB has no such
    // function: `500 unknown function name: pg_backend_pid()`. Measured both ways at the
    // provider boundary - the same call with a queryId fails, without one returns the rows -
    // so the cause is established rather than guessed. A query-editor-only tier claims
    // exactly one thing, and that is the thing that does not work, which makes it the Cloud
    // Spanner case: the number is the finding and the finding lives in the docs.
    expect(WIRE_COMPATIBLE_ENGINES.map((engine) => engine.name)).not.toContain("QuestDB");
    // ...and the reason must be readable beside the table, not only in this test.
    const docs = await Bun.file("docs/providers/README.md").text();
    expect(docs).toContain("Measured, and refused a row");
    const refusedSection = docs.slice(docs.indexOf("Measured, and refused a row"));
    expect(refusedSection).toContain("QuestDB 10.0.1");
    expect(refusedSection).toContain("pg_backend_pid()");
  });

  test("Garnet is a full Redis relative whose own version the product now shows", () => {
    // Probed 2026-08-26 against `ghcr.io/microsoft/garnet:2.1.5` (#424 Phase 0). Every Redis
    // surface answers, so `full` by this registry's own definition - the numbers that are
    // wrong are recorded as caveats, the way Citus's are.
    //
    // Valkey, DragonflyDB and Garnet all publish a version field of their own
    // (`valkey_version`, `dragonfly_version`, `garnet_version` in INFO) beside the Redis
    // compatibility level, re-measured live 2026-09-04, and `labelServerVersion()` reads it -
    // so the overview shows "Garnet 2.1.5 (Redis 7.4.3)", not the compat level alone. KeyDB
    // alone publishes nothing of its own, so no caveat here names a version problem.
    const garnet = compatibleEnginesFor("redis").find((engine) => engine.name === "Garnet");
    expect(garnet).toBeDefined();
    expect(garnet?.tier).toBe("full");
    expect(garnet?.probedVersion).toBe("Garnet 2.1.5 (advertises Redis 7.4.3)");
    const caveats = garnet?.caveats.join(" ") ?? "";
    // The two numbers a reader must not trust, both from INFO fields Garnet does not publish
    // at all: no `used_memory` (so every size reads 0 B) and no keyspace counters (so the
    // cache hit ratio is the `: 100` fallback D14 already records).
    expect(caveats).toContain("used_memory");
    expect(caveats).toContain("cache hit ratio");
    expect(caveats).not.toContain("garnet_version");
  });

  test("both Percona distributions are full relatives, and they differ in one thing only", () => {
    // Probed 2026-08-26 (#424 Phase 0) against `percona/percona-server:8.4` and
    // `percona/percona-distribution-postgresql:18.6`. Both answer all fifteen surfaces with
    // the correct numbers, which is the expected result for a drop-in build and the reason
    // these two were the cheapest names left on the list.
    //
    // The one difference is worth a test rather than a sentence, because it is the same
    // trap Garnet's row records and it lands on only one of the pair: Percona for
    // PostgreSQL puts its own name in `version()` ("PostgreSQL 18.6 - Percona Server for
    // PostgreSQL 18.6.1"), so the product displays it, while Percona Server for MySQL
    // answers a bare `8.4.11-11` and keeps its identity in `@@version_comment` - which the
    // overview reads since #1444, the only way to tell it from stock MySQL on screen.
    const mysqlSide = compatibleEnginesFor("mysql").find((e) => e.name === "Percona Server for MySQL");
    const pgSide = compatibleEnginesFor("postgres").find((e) => e.name === "Percona Distribution for PostgreSQL");
    expect(mysqlSide?.tier).toBe("full");
    expect(pgSide?.tier).toBe("full");
    expect(mysqlSide?.probedVersion).toBe("Percona Server for MySQL 8.4.11-11 (version() reports 8.4.11-11)");
    expect(pgSide?.probedVersion).toBe("Percona Server for PostgreSQL 18.6.1 on PostgreSQL 18.6");
    expect(mysqlSide?.caveats.some((c) => c.includes("@@version_comment"))).toBe(true);
    // The PostgreSQL side must NOT carry that caveat - it does not have the problem, and a
    // copied caveat is how a pair of rows stops describing two different measurements.
    expect(pgSide?.caveats.some((c) => c.includes("@@version_comment"))).toBe(false);
  });

  test("ParadeDB and OrioleDB are full PostgreSQL relatives that fail for opposite reasons", () => {
    // Probed 2026-08-27 (#424 Phase 0) against `paradedb/paradedb:0.25.4` and
    // `orioledb/orioledb:pg18-nightly-20260824-cc35a80-ubuntu`. Both answer all fifteen
    // surfaces, so both are `full` - and the pair is worth reading together because what
    // each one costs the user is the opposite of the other.
    //
    // ParadeDB's cost is WIDTH: its nine extensions put 41 objects in the object browser
    // for 2 user tables and 74 indexes.
    //
    // That looked like B52 - the grounding capture refusing past 200 rows, as it does on
    // TimescaleDB - and the measurement refuted it, which is why the caveat says so
    // explicitly. The capture reads what the ROLE can see: a superuser sees 539 non-system
    // columns there, an unprivileged role 168, because the tiger geocoder's 425 are not
    // readable. So gate 7 PASSES under a least-privilege role (21 tables read), and what
    // fails as a superuser is the execution profile refusing a superuser - true on any
    // PostgreSQL and not a ParadeDB property at all.
    //
    // OrioleDB's cost is DEPTH: the browser is clean (2 objects for 2 tables) and the row
    // counts are exact, but its own storage is invisible to PostgreSQL's size functions -
    // `pg_indexes_size()` reads 0 - and `pg_statio_user_tables` stays at 0/0, so the cache
    // hit ratio is absent rather than wrong. Absent is the honest reading, which is why it
    // is a caveat and not a defect.
    const relatives = compatibleEnginesFor("postgres");
    const parade = relatives.find((engine) => engine.name === "ParadeDB");
    const oriole = relatives.find((engine) => engine.name === "OrioleDB");
    expect(parade?.tier).toBe("full");
    expect(oriole?.tier).toBe("full");
    expect(parade?.probedVersion).toBe("ParadeDB 0.25.4 on PostgreSQL 18.6");
    expect(oriole?.probedVersion).toBe("OrioleDB beta 16 on PostgreSQL 18.4 (nightly of 2026-08-24)");
    expect(parade?.caveats.some((caveat) => caveat.includes("41 objects"))).toBe(true);
    // The B52 claim must NOT be here: it was measured and refuted (see above).
    expect(parade?.caveats.some((caveat) => caveat.includes("B52"))).toBe(false);
    expect(parade?.caveats.some((caveat) => caveat.includes("168 columns"))).toBe(true);
    expect(oriole?.caveats.some((caveat) => caveat.includes("pg_indexes_size"))).toBe(true);
    // The width caveat must NOT be copied onto the clean engine, and vice versa.
    expect(oriole?.caveats.some((caveat) => caveat.includes("41 objects"))).toBe(false);
    expect(parade?.caveats.some((caveat) => caveat.includes("pg_indexes_size"))).toBe(false);
  });

  test("VictoriaMetrics is a Prometheus relative, recorded at the tier its gate-4 probe measured", () => {
    // Probed 2026-09-23 against `victoriametrics/victoria-metrics:v1.152.0`, a single node scraping
    // the compose fixture's targets, through `createDatabaseProvider({ type: "prometheus" })`, with
    // Prometheus 3.13.3 probed in the same pass as the baseline (#1085 section 7, #424 Phase 6). A
    // surface counted as answered only where it passed AND held data wherever Prometheus did, the
    // ScyllaDB rule, so an empty folder is not a folder that works, nor is a monitoring read or an
    // object count with a failed panel or count, and by that rule 20 of the 36 surfaces outside the
    // editor that the baseline answered answer here. The advertised 2.24.0 is in the probed version and in no caveat,
    // because the overview, the one panel that shows a version, fails there. The relative is
    // claimed for PromQL only: nothing written in MetricsQL, its own query language, was measured.
    expect(SHIPPED_DATABASE_TYPES).toContain("prometheus");
    const relatives = compatibleEnginesFor("prometheus");
    expect(relatives.map((engine) => engine.name)).toEqual(["VictoriaMetrics"]);
    const victoria = relatives[0];
    expect(victoria?.via).toBe("prometheus");
    expect(victoria?.tier).toBe("partial");
    expect(victoria?.probedVersion).toBe("VictoriaMetrics v1.152.0 (advertises Prometheus 2.24.0)");
    // One pin per caveat the probe earned, so a caveat cannot be dropped or reworded away silently.
    const caveats = victoria?.caveats.join(" ") ?? "";
    expect(caveats).toContain("unsupported path requested");
    expect(caveats).toContain("does not serve the path");
    // The Tables tab lists up to fifty there too, since the TSDB read sends topN beside limit.
    expect(caveats).not.toContain("its own top ten");
    expect(caveats).toContain("shows its type and help");
    expect(caveats).toContain("has no scrapeInterval or scrapeTimeout");
    expect(caveats).toContain("1970-01-01T00:00:00Z");
    expect(caveats).toContain("-vmalert.proxyURL");
    expect(caveats).toContain("empty vector");
    expect(caveats).toContain("31 points");
    expect(caveats).toContain("PromQL info");
    // A metadata entry, a target and the TSDB status each lack a member Prometheus sends, and each
    // is read without it, so the Tables tab, a metric's Source tab and the Targets folder answer.
    // The message shown for a path the server does not serve says so as the server's own answer, and
    // no longer offers a proxy, a login page or that server as its possible causes. None of those old
    // claims may come back.
    expect(caveats).toContain("rather than a server that cannot be reached");
    for (const resolved of [
      "among the causes it offers",
      "Tables tab of the monitoring dashboard fails",
      "Source tab fails",
      "Targets folder fails",
      "suggests a proxy or a login page",
      "expected text at",
      "expected an object at",
    ]) {
      expect(caveats).not.toContain(resolved);
    }
  });

  test("Redpanda is a full Kafka relative, recorded at the tier its live read-only check measured", () => {
    // Probed 2026-09-25 against `redpandadata/redpanda:v26.2.2`, a single node seeded by
    // docker/kafka/seed.sh and docker/kafka/seed-binary.ts, through a real KafkaProvider run by
    // tests/live/kafka-read-only.ts --redpanda, with the single Apache Kafka 4.3.1 node as the
    // baseline in the same pass (#1088 section 8). Every surface answered, with data wherever Kafka
    // held data: the counts, the three listings and sources, a read in every `from` form, the four
    // codecs, the transactional topic, the refusals, the three panels, the group listing and each
    // group's lag against rpk's own, the forwarder and IPv6 checks, and the unchanged broker
    // snapshot. So the tier is full, and the caveats name what reads differently from Kafka. Kafka is served by its
    // provider package, which every server channel bundles, so the relative rides on a published engine.
    expect(publishedEngineIds()).toContain("kafka");
    const relatives = compatibleEnginesFor("kafka");
    expect(relatives.map((engine) => engine.name)).toEqual(["Redpanda"]);
    const redpanda = relatives[0];
    expect(redpanda?.via).toBe("kafka");
    expect(redpanda?.tier).toBe("full");
    expect(redpanda?.probedVersion).toBe("Redpanda v26.2.2");
    // One pin per caveat the probe earned, so a caveat cannot be dropped or reworded away silently.
    const caveats = redpanda?.caveats.join(" ") ?? "";
    expect(caveats).toContain("max.connections");
    expect(caveats).toContain("nine");
    expect(caveats).toContain("usage percentage");
    expect(caveats).toContain("ListGroups up to v4");
    expect(redpanda?.caveats).toHaveLength(4);
  });

  test("every entry names a driver we actually ship", () => {
    // A bundled engine's driver, or a listed provider package's, which every server channel ships.
    for (const engine of WIRE_COMPATIBLE_ENGINES) {
      expect(publishedEngineIds()).toContain(engine.via);
    }
  });

  test("every entry carries the server version a live probe reported", () => {
    for (const engine of WIRE_COMPATIBLE_ENGINES) {
      expect(engine.probedVersion.trim().length).toBeGreaterThan(0);
    }
  });

  test("no engine name is listed twice", () => {
    const names = WIRE_COMPATIBLE_ENGINES.map((e) => e.name.toLowerCase());
    expect(new Set(names).size).toBe(names.length);
  });

  test("compatibleEnginesFor returns only the engines served by that driver", () => {
    for (const type of SHIPPED_DATABASE_TYPES) {
      const engines = compatibleEnginesFor(type);
      expect(engines.every((e) => e.via === type)).toBe(true);
      expect(engines.length).toBe(WIRE_COMPATIBLE_ENGINES.filter((e) => e.via === type).length);
    }
  });

  test("compatibleEnginesFor is empty for a driver with no verified relatives", () => {
    // sqlite has no wire protocol at all, so it can never gain an entry here.
    expect(compatibleEnginesFor("sqlite")).toEqual([]);
  });

  test("compatibleEnginesFor tolerates a type outside the shipped union", () => {
    expect(compatibleEnginesFor("not-a-database" as DatabaseType)).toEqual([]);
  });

  test("db2 ships as an external driver, with the posture Oracle has (#786)", () => {
    // IBM Db2 LUW over DRDA. No relative is recorded: z/OS and IBM i speak the same protocol and
    // are out of scope until a live probe has measured one.
    expect(SHIPPED_DATABASE_TYPES).toContain("db2");
    expect(EXTERNAL_DATABASE_TYPES).toContain("db2");
    expect(compatibleEnginesFor("db2")).toEqual([]);
    // The provider enforces no read-only mode, so `readOnly: true` is refused, and MCP is offered,
    // both as on Oracle.
    expect(legacyEngineGrants("db2").readOnlyEnforced).toBe(false);
    expect(exposable.db2).toBe(true);
  });

  test("qdrant ships as an external engine that keeps the read-only mode and is offered to MCP (vector-family spec 6.7, 10.2)", () => {
    // A server the user already runs, reached over its REST API. No relative is recorded: Qdrant Cloud speaks the
    // same API and is claimed nowhere until a test cluster passes gate 4 (vector-family spec 6.2).
    expect(SHIPPED_DATABASE_TYPES).toContain("qdrant");
    expect(isExternalDatabaseType("qdrant")).toBe(true);
    expect(compatibleEnginesFor("qdrant")).toEqual([]);
    expect(legacyEngineGrants("qdrant").readOnlyEnforced).toBe(true);
    expect(exposable.qdrant).toBe(true);
  });

  test("milvus ships as an external engine that keeps the read-only mode and is offered to MCP (vector-family spec 5.7, 10.2)", () => {
    // A server or cluster the user already runs, reached over its gRPC API. No relative is recorded: Zilliz Cloud
    // speaks the same API and is claimed nowhere until a test cluster passes gate 4 (vector-family spec 5.2).
    expect(SHIPPED_DATABASE_TYPES).toContain("milvus");
    expect(isExternalDatabaseType("milvus")).toBe(true);
    expect(compatibleEnginesFor("milvus")).toEqual([]);
    expect(legacyEngineGrants("milvus").readOnlyEnforced).toBe(true);
    expect(exposable.milvus).toBe(true);
  });

  test("influxdb and influxdb3 ship as external engines that keep the read-only mode and are offered to MCP (InfluxDB spec I2, I8, I13)", () => {
    // Two servers the user already runs, one per query language, served from one provider directory. No relative is
    // recorded: InfluxDB Cloud, Clustered and Enterprise 1.x are claimed nowhere until a gate-4 probe measures one.
    for (const type of ["influxdb", "influxdb3"] as const) {
      expect(SHIPPED_DATABASE_TYPES).toContain(type);
      expect(isExternalDatabaseType(type)).toBe(true);
      expect(compatibleEnginesFor(type)).toEqual([]);
      expect(legacyEngineGrants(type).readOnlyEnforced).toBe(true);
      expect(exposable[type]).toBe(true);
    }
  });

  test("oxia ships as an external engine that keeps the read-only mode and is not offered to MCP (SB3-1.2)", () => {
    // A server or cluster the user already runs, reached over Oxia's gRPC client API; no relative is recorded.
    expect(SHIPPED_DATABASE_TYPES).toContain("oxia");
    expect(isExternalDatabaseType("oxia")).toBe(true);
    expect(compatibleEnginesFor("oxia")).toEqual([]);
    expect(legacyEngineGrants("oxia").readOnlyEnforced).toBe(true);
    expect(exposable.oxia).toBe(false);
  });

  test("databend ships as an external engine, offered to MCP, with no read-only promise and no relatives", () => {
    // Self-hosted Databend and Databend Cloud, reached over the HTTP query API by a client of this repository's own.
    // Its MySQL-wire relative row is retired (owner decision O2): with both, README's "no driver of their own" list
    // and `connectableProductCount()` would count Databend twice. The provider enforces no read-only mode, so
    // `readOnly: true` is refused, and MCP is offered, as on Db2.
    expect(SHIPPED_DATABASE_TYPES).toContain("databend");
    expect(isExternalDatabaseType("databend")).toBe(true);
    expect(compatibleEnginesFor("databend")).toEqual([]);
    expect(legacyEngineGrants("databend").readOnlyEnforced).toBe(false);
    expect(exposable.databend).toBe(true);
    expect(readsFileAccessPosture.databend).toBe(false);
    expect(CONNECTION_FORM_URI_MODE.databend).toBe(false);
    expect(CONNECTION_STRING_ACCEPTED.databend).toBe(false);
    expect(WIRE_COMPATIBLE_ENGINES.map((engine) => engine.name)).not.toContain("Databend");
    expect(compatibleEnginesFor("mysql").map((engine) => engine.name)).not.toContain("Databend");
    expect(Object.keys(COMPOSE_SERVICE_BY_ENGINE)).not.toContain("Databend");
  });

  test("bigquery ships as an external engine, offered to MCP, with no read-only promise and no relatives", () => {
    expect(SHIPPED_DATABASE_TYPES).toContain("bigquery");
    expect(isExternalDatabaseType("bigquery")).toBe(true);
    expect(compatibleEnginesFor("bigquery")).toEqual([]);
    expect(legacyEngineGrants("bigquery").readOnlyEnforced).toBe(false);
    expect(exposable.bigquery).toBe(true);
    expect(readsFileAccessPosture.bigquery).toBe(false);
    expect(CONNECTION_FORM_URI_MODE.bigquery).toBe(false);
    expect(CONNECTION_STRING_ACCEPTED.bigquery).toBe(false);
  });

  test("snowflake ships as an external engine, offered to MCP, with no read-only promise and no relatives", () => {
    expect(SHIPPED_DATABASE_TYPES).toContain("snowflake");
    expect(isExternalDatabaseType("snowflake")).toBe(true);
    expect(compatibleEnginesFor("snowflake")).toEqual([]);
    expect(legacyEngineGrants("snowflake").readOnlyEnforced).toBe(false);
    expect(exposable.snowflake).toBe(true);
    expect(readsFileAccessPosture.snowflake).toBe(false);
    expect(CONNECTION_FORM_URI_MODE.snowflake).toBe(false);
    expect(CONNECTION_STRING_ACCEPTED.snowflake).toBe(false);
  });

  test("s3 ships as an external engine that keeps the read-only mode, is offered to MCP under an agent key alone, and has no relatives", () => {
    // S3-compatible object storage the user already runs, reached over the S3 REST API by a client of this repository's
    // own. MinIO, Silo, Garage and RustFS are the servers the s3 driver itself was verified on, not relatives:
    // counting them would count one product twice.
    expect(SHIPPED_DATABASE_TYPES).toContain("s3");
    expect(isExternalDatabaseType("s3")).toBe(true);
    expect(compatibleEnginesFor("s3")).toEqual([]);
    expect(legacyEngineGrants("s3").readOnlyEnforced).toBe(true);
    expect(exposable.s3).toBe(true);
    expect(statementRead.s3).toBe(true);
    expect(agentCredentialRequired.s3).toBe(true);
    expect(readsFileAccessPosture.s3).toBe(false);
    expect(CONNECTION_FORM_URI_MODE.s3).toBe(false);
    expect(CONNECTION_STRING_ACCEPTED.s3).toBe(false);
    const relatives = WIRE_COMPATIBLE_ENGINES.map((engine) => engine.name);
    for (const server of ["MinIO", "Silo", "Garage", "RustFS"]) expect(relatives).not.toContain(server);
  });

  test("kubernetes ships as an external engine that keeps the read-only mode, is offered to MCP and has no relatives", () => {
    // A cluster the user already runs, reached over the API server's REST API; no relative is recorded.
    expect(SHIPPED_DATABASE_TYPES).toContain("kubernetes");
    expect(isExternalDatabaseType("kubernetes")).toBe(true);
    expect(compatibleEnginesFor("kubernetes")).toEqual([]);
    expect(legacyEngineGrants("kubernetes").readOnlyEnforced).toBe(true);
    // Offered with every answer machine-redacted.
    expect(exposable.kubernetes).toBe(true);
    expect(readsFileAccessPosture.kubernetes).toBe(false);
    expect(CONNECTION_FORM_URI_MODE.kubernetes).toBe(false);
    expect(CONNECTION_STRING_ACCEPTED.kubernetes).toBe(false);
  });

  test("the fleet counts: shipped, external, wire-compatible relatives and connectable products", () => {
    // The one place these numerals live. A new provider moves them here and nowhere else, and the derived
    // assertions around this test say how the counts relate.
    expect([SHIPPED_DATABASE_TYPES.length, EXTERNAL_DATABASE_TYPES.length, WIRE_COMPATIBLE_ENGINES.length]).toEqual([
      42, 41, 27,
    ]);
    expect(connectableProductCount(LEGACY_ENGINES)).toBe(68);
  });

  test("the Weaviate row of each record (#1566)", () => {
    expect(SHIPPED_DATABASE_TYPES).toContain("weaviate");
    expect(EXTERNAL_DATABASE_TYPES).toContain("weaviate");
    // As Qdrant's: every console request is a read and the provider keeps the mode; no file to read.
    expect(legacyEngineGrants("weaviate").readOnlyEnforced).toBe(true);
    expect(readsFileAccessPosture.weaviate).toBe(false);
    // As Milvus's and Qdrant's: list_connections and inspect_schema; run_read_query refuses it (no queryReadOnly).
    expect(exposable.weaviate).toBe(true);
  });

  test("the Apache Spark row of each record (#1736)", () => {
    expect(SHIPPED_DATABASE_TYPES).toContain("spark");
    expect(EXTERNAL_DATABASE_TYPES).toContain("spark");
    // No engine read-only mode and no file-access posture to read (Apache Spark).
    expect(legacyEngineGrants("spark").readOnlyEnforced).toBe(false);
    expect(readsFileAccessPosture.spark).toBe(false);
    // list_connections and inspect_schema; run_read_query refuses it, since the provider has no queryReadOnly.
    expect(exposable.spark).toBe(true);
    // A pasted sc:// address is decomposed into fields; a seed gives fields, never a string.
    expect(CONNECTION_FORM_URI_MODE.spark).toBe(false);
    expect(CONNECTION_STRING_ACCEPTED.spark).toBe(false);
    // 63 and not 62 because MTConnect joined as an external engine with no wire-compatible relative:
  });

  test("firestore ships as an external engine that keeps the read-only mode, is not offered to MCP and has no relatives", () => {
    // A Firestore database the user already runs in Google Cloud, read over Firestore REST v1; no relative is recorded.
    expect(SHIPPED_DATABASE_TYPES).toContain("firestore");
    expect(isExternalDatabaseType("firestore")).toBe(true);
    expect(compatibleEnginesFor("firestore")).toEqual([]);
    expect(legacyEngineGrants("firestore").readOnlyEnforced).toBe(true);
    expect(exposable.firestore).toBe(false);
    expect(readsFileAccessPosture.firestore).toBe(false);
    expect(CONNECTION_FORM_URI_MODE.firestore).toBe(false);
    expect(CONNECTION_STRING_ACCEPTED.firestore).toBe(false);
  });

  test("duckdb ships as a driver and is a relative of nothing", () => {
    // The negative half is the load-bearing one. DuckDB speaks no wire protocol at all -
    // it is an in-process library reading a file - so no engine can be compatible with
    // it by pretending to be it, and an empty relatives list here is a measured fact
    // rather than work not yet done.
    expect(SHIPPED_DATABASE_TYPES).toContain("duckdb");
    expect(EXTERNAL_DATABASE_TYPES).toContain("duckdb");
    expect(compatibleEnginesFor("duckdb")).toEqual([]);
    // And nothing reaches DuckDB through another driver either.
    for (const engine of WIRE_COMPATIBLE_ENGINES) expect(engine.via).not.toBe("duckdb");
  });

  test("EXTERNAL_DATABASE_TYPES omits the embedded provider and nothing else", () => {
    // The login hero publishes the served external engines, this length with no package
    // installed, as "database engines", so the one thing this list may not contain is the
    // embedded provider: libredb is a store this app carries, not a database a user already
    // runs and points us at. Every other shipped id belongs.
    expect(EXTERNAL_DATABASE_TYPES).not.toContain("libredb");
    expect(EXTERNAL_DATABASE_TYPES.length).toBe(SHIPPED_DATABASE_TYPES.length - 1);
    for (const type of EXTERNAL_DATABASE_TYPES) {
      expect(SHIPPED_DATABASE_TYPES).toContain(type);
    }
  });

  test("connectableProductCount counts the served external engines, the bundled relatives and each served engine's declared relatives", () => {
    // Not the shipped drivers plus the relatives, which is what this function counted
    // before and what made it disagree with the number README.md publishes: the embedded
    // provider is a driver we ship and not a product anyone connects to, so counting it
    // here overstated the claim by one.
    expect(connectableProductCount(LEGACY_ENGINES)).toBe(
      EXTERNAL_DATABASE_TYPES.length + WIRE_COMPATIBLE_ENGINES.length,
    );
    expect(connectableProductCount(LEGACY_ENGINES)).toBe(
      SHIPPED_DATABASE_TYPES.length + WIRE_COMPATIBLE_ENGINES.length - 1,
    );
    // A package's external engine counts once, and each relative its manifest declares once more.
    const pkg = admittedFor(
      "acme-compat-count",
      admittedManifest("acmecompatcount", undefined, [], (manifest) =>
        withDeclaredRelative(manifest, "acmecompatcount", { product: "Acme Counted Relative", tested: ["1.0"] }),
      ),
    );
    expect(pkg.manifest.engines[0]?.location).toBe("external");
    const composed = composeServerCatalog([pkg], [], STUDIO_GRANT_REGISTER);
    expect(connectableProductCount(composed.engines)).toBe(connectableProductCount(LEGACY_ENGINES) + 2);
  });

  test("a query-only engine always carries a caveat saying so", () => {
    // The live probes forced this distinction: Databend answers SQL and nothing else
    // through the provider, while Citus matches PostgreSQL surface for surface.
    // Publishing both as "compatible" is exactly the overclaim #424 forbids, so a
    // query-only tier is not allowed to be silent about it.
    for (const engine of WIRE_COMPATIBLE_ENGINES.filter((e) => e.tier === "query-only")) {
      expect(engine.caveats.length).toBeGreaterThan(0);
    }
  });

  test("a partial engine names at least one thing that does not work", () => {
    for (const engine of WIRE_COMPATIBLE_ENGINES.filter((e) => e.tier === "partial")) {
      expect(engine.caveats.length).toBeGreaterThan(0);
    }
  });

  test("every entry declares a known tier", () => {
    for (const engine of WIRE_COMPATIBLE_ENGINES) {
      expect(["full", "partial", "query-only"]).toContain(engine.tier);
    }
  });

  test("the docs compatibility table lists every registry entry, with its probed version", async () => {
    // The table is hand-written prose beside machine-readable data, which is how
    // the two drift: an entry gets added to one and not the other, and the docs
    // then publish a claim the registry does not make (or the reverse). This is the
    // provider tri-sync rule applied to a compatible name that has no doc page.
    const docs = await Bun.file("docs/providers/README.md").text();
    for (const engine of WIRE_COMPATIBLE_ENGINES) {
      expect(docs).toContain(engine.name);
      expect(docs).toContain(engine.probedVersion.replace(/ \(.*\)$/, ""));
    }
  });

  test("every registry entry declares the compose service that reproduces it", () => {
    // Keys exactly equal names, in both directions: a new registry entry cannot be
    // added without saying which service brings its engine up, and a service left
    // declared after its entry is deleted fails here too.
    expect(Object.keys(COMPOSE_SERVICE_BY_ENGINE).sort()).toEqual(WIRE_COMPATIBLE_ENGINES.map((e) => e.name).sort());
  });

  test("every declared compose service exists in the fixture under the compat profile", async () => {
    // `compat` is the part that matters. A service present but outside the profile
    // would start on a plain `docker compose up`, which the fixture's own comment
    // promises it does not, and would not start on the documented command at all.
    const fixture = parseYaml(await Bun.file("database-compose.yml").text()) as {
      services: Record<string, { profiles?: readonly string[] }>;
    };
    for (const service of Object.values(COMPOSE_SERVICE_BY_ENGINE)) {
      expect(Object.keys(fixture.services)).toContain(service);
      expect(fixture.services[service]?.profiles ?? []).toContain("compat");
    }
  });

  test("caveats are one-line strings, because they render inline in the connection dialog", () => {
    for (const engine of WIRE_COMPATIBLE_ENGINES) {
      for (const caveat of engine.caveats) {
        expect(caveat).not.toContain("\n");
        expect(caveat.trim().length).toBeGreaterThan(0);
      }
    }
  });
});

/**
 * `mcp.statementRead`, as the legacy rows of the grant register review it: whether an MCP client may run a statement on
 * an engine, a second claim beside `mcp.exposable` so that MCP read opens per engine by its own reviewed change, never
 * as a side effect of the engine joining agent mode. It can only narrow what exposure and agent execution allow.
 */
describe("the legacy rows' MCP statement read", () => {
  test("is false wherever exposure is false", () => {
    for (const type of SHIPPED_DATABASE_TYPES.filter((candidate) => !exposable[candidate])) {
      expect([type, statementRead[type]]).toEqual([type, false]);
    }
  });

  test("is true only for an engine agent mode executes statements on", () => {
    const open = SHIPPED_DATABASE_TYPES.filter((type) => statementRead[type]);
    expect(open.filter((type) => !agentExecution.includes(type))).toEqual([]);
  });
});

/**
 * `mcp.agentCredentialRequired`, as the legacy rows of the grant register review it: the engines MCP reads only under a
 * seed's own agent credential, never under the connection's login. It can only narrow what MCP already offers, and
 * only on an engine a seed can give an agent credential to, or the seed could never be read at all.
 */
describe("the legacy rows' MCP agent credential requirement", () => {
  test("is true only where exposure offers the engine and a seed of it may carry an agent credential", () => {
    for (const type of SHIPPED_DATABASE_TYPES.filter((candidate) => agentCredentialRequired[candidate])) {
      expect([type, exposable[type], agentCredential[type] !== null]).toEqual([type, true, true]);
    }
  });
});

describe("the legacy rows' read roots requirement", () => {
  test("is true exactly where a seed of the engine may declare read roots", () => {
    for (const type of SHIPPED_DATABASE_TYPES) {
      const declares = SEED_ONLY_FIELDS[type]?.fields.includes("agentReadRoots") ?? false;
      expect([type, readRootsRequired[type]]).toEqual([type, declares]);
    }
    expect(readRootsRequired.opcua).toBe(true);
  });
});

/**
 * `connection.opensLocalFile`, as the legacy rows of the grant register review it (governance row admission,
 * docs/GOVERNANCE.md#row-admission-and-skip-codes): the engines whose connection is a file on Studio's own host.
 * Admission never governs one, whatever `GOVERNANCE_ALLOWED_ENGINES` says, and reads Studio's grant of the claim rather
 * than a type id. The governance layer must not load `src/lib/db-ui-config.ts`, which value-imports the React icon
 * components, so the rows are held equal here to that file's own answer: `isFileBased()`, the connection form's file
 * path in place of a server address.
 */
describe("the legacy rows' local-file engines", () => {
  test.each([...SHIPPED_DATABASE_TYPES])(
    "%s: the legacy row answers what the connection form's file path declares",
    (type) => {
      expect(opensLocalFile[type]).toBe(isFileBased(getDBConfig(type)));
    },
  );

  test("sqlite, duckdb and libredb open a local file, and no other engine does", () => {
    // Vacuity, by name: rows that answered false everywhere would pass the census above against a form that also drew
    // no file path.
    expect(SHIPPED_DATABASE_TYPES.filter((type) => opensLocalFile[type])).toEqual(["duckdb", "libredb", "sqlite"]);
  });
});

/**
 * `connection.hostPathFields`, as the legacy rows of the grant register review it: the connection fields that name a
 * file on Studio's own host which the provider reads, admitted by the provider factory beside the file a local-file
 * engine opens (`admittedHostPathConnection` in `src/lib/db/provider-files.ts`, held by
 * `tests/unit/lib/db/provider-files.test.ts`).
 */
describe("the legacy rows' host path fields", () => {
  test("OPC UA names its client certificate and private key, and no other engine names a field", () => {
    expect(hostPathFields.opcua).toEqual(["clientCertificatePath", "clientPrivateKeyPath"]);
    expect(SHIPPED_DATABASE_TYPES.filter((type) => hostPathFields[type].length > 0)).toEqual(["opcua"]);
  });
});

/**
 * Whether `type`'s provider, built from the census connection with no database and no connection string, reports
 * `catalogSessions`: a session of its own to each database the caller picks (#1530). Nothing connects.
 *
 * A provider that refuses to be built without a database opens nothing without one, so it answers false. That the
 * refusal is about the database is shown by building the same census connection with its database, which must work.
 */
async function reportsCatalogSessionsWithoutDatabase(type: DatabaseType): Promise<boolean> {
  const withoutDatabase = { ...censusConnection(type), database: undefined, connectionString: undefined };
  try {
    return (await createDatabaseProvider(withoutDatabase)).getCapabilities().catalogSessions === true;
  } catch {
    await createDatabaseProvider(censusConnection(type));
    return false;
  }
}

/**
 * `connection.serverLevelWithoutDatabase`, as the legacy rows of the grant register review it (governance row
 * admission, docs/GOVERNANCE.md#row-admission-and-skip-codes): the engines whose provider reaches the whole server when
 * a connection names no database. Admission skips such a definition as SERVER_LEVEL_NOT_ALLOWED and reads Studio's grant
 * of the claim rather than a type id, so the rows are held equal to what every shipped provider declares.
 */
describe("the legacy rows' server level without a database", () => {
  test("the legacy rows' server level matches the engines whose provider reports catalogSessions without a database", async () => {
    const reports = await Promise.all(SHIPPED_DATABASE_TYPES.map(reportsCatalogSessionsWithoutDatabase));
    const measured = SHIPPED_DATABASE_TYPES.filter((_, index) => reports[index]);
    expect(SHIPPED_DATABASE_TYPES.filter((type) => serverLevelWithoutDatabase[type])).toEqual(measured);
    // Vacuity, by name: rows and a census that both found nothing would agree above.
    expect(measured).toEqual(["postgres"]);
  });

  test("a PostgreSQL provider given a database, or a connection string, opens no catalog sessions", async () => {
    // The other half of the measurement: the record is about the missing database, not about the engine.
    const withDatabase = { ...CENSUS_CONNECTION.postgres, connectionString: undefined };
    const withString = { ...CENSUS_CONNECTION.postgres, database: undefined, connectionString: "postgres://h/app" };
    const providers = await Promise.all(
      [withDatabase, withString].map((connection) => createDatabaseProvider(connection)),
    );
    expect(providers.map((provider) => provider.getCapabilities().catalogSessions)).toEqual([undefined, undefined]);
  });

  /**
   * The record also bounds the catalog sessions a provider declares (`catalogChoice`, M-57): for every shipped engine
   * the bound changes no answer. A connection without a database that its provider refuses to build is never handed
   * to a gate, so only the census connection is read there.
   */
  test.each([...SHIPPED_DATABASE_TYPES])(
    "%s: Studio honours catalog sessions exactly where its provider declares them, with and without a database",
    async (type) => {
      const withoutDatabase = { ...CENSUS_CONNECTION[type], database: undefined, connectionString: undefined };
      const providers = [await createDatabaseProvider(CENSUS_CONNECTION[type])];
      const server = await createDatabaseProvider(withoutDatabase).catch((error: unknown) => {
        if (error instanceof DatabaseConfigError) return null;
        throw error;
      });
      if (server !== null) providers.push(server);
      for (const provider of providers) {
        const capabilities = provider.getCapabilities();
        expect(catalogChoice(provider.config, capabilities) === "honoured").toBe(capabilities.catalogSessions === true);
      }
    },
  );
});

/**
 * `policy.singleWriterFile`, as the legacy rows of the grant register review it (per-user providers,
 * docs/GOVERNANCE.md#per-user-providers): the engines whose provider keeps one handle per file in this process. The
 * provider cache key leaves the owner out for them, because a provider per user would be a second handle on one file,
 * and it decides before any provider exists, so it reads the grant rather than a type id. Held equal here to what every
 * shipped provider declares, built from the census connection with nothing connecting.
 */
describe("the legacy rows' single-writer file", () => {
  test("the legacy rows' single-writer engines match the engines whose capabilities declare singleWriterFile", async () => {
    const providers = await Promise.all(
      SHIPPED_DATABASE_TYPES.map((type) => createDatabaseProvider(CENSUS_CONNECTION[type])),
    );
    const measured = SHIPPED_DATABASE_TYPES.filter(
      (_, index) => providers[index].getCapabilities().singleWriterFile === true,
    );
    expect(SHIPPED_DATABASE_TYPES.filter((type) => singleWriterFile[type])).toEqual(measured);
    // Vacuity, by name: rows and a census that both found nothing would agree above.
    expect(measured).toEqual(["duckdb", "libredb"]);
  });
});

/**
 * `servesOneSession`, as the legacy rows of the grant register review it (docs/providers/CONTRACT.md, clause C-66): the
 * engines whose connections serve their object tree from one session, the editor's, each with the reason Studio's
 * census found. A host fact read only through each engine record's `grants.servesOneSession` by `sessionCapacity` in
 * src/lib/db/session-capacity.ts, and never a claim an engine declaration requests. Every shipped engine has a row and
 * the rows are frozen, which the grant reader's load holds.
 */
describe("the legacy rows' one-session reasons", () => {
  test("each legacy row's one-session reason is a sentence", () => {
    for (const type of SHIPPED_DATABASE_TYPES) {
      const reason = servesOneSession[type];
      if (reason === null) continue;
      // A sentence: a capital first, a full stop last, and nothing but one line between.
      expect([type, /^[A-Z][^\n]*\.$/.test(reason)]).toEqual([type, true]);
    }
    // Vacuity: some rows name a reason, so the check above reads a sentence.
    expect(SHIPPED_DATABASE_TYPES.filter((type) => servesOneSession[type] !== null).length).toBeGreaterThan(0);
  });

  test("names a reason for every engine whose legacy row grants a single-writer file", () => {
    const singleWriter = SHIPPED_DATABASE_TYPES.filter((type) => singleWriterFile[type]);
    expect(singleWriter.filter((type) => servesOneSession[type] === null)).toEqual([]);
    // Vacuity, by name: no single-writer row would pass above.
    expect(singleWriter).toEqual(["duckdb", "libredb"]);
  });
});
