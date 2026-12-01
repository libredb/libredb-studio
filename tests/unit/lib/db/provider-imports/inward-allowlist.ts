/**
 * The imports from core into provider directories that the tree holds today, by core file, each module named
 * relative to `src/lib/db/providers/`.
 *
 * The guard in `tests/unit/lib/db/provider-imports.test.ts` holds the tree to exactly these pairs, and
 * `docs/PROVIDER_IMPORTS.md` names, for each file, the change that removes its imports and where they go.
 * A change that removes an import deletes its module here, and the file's entry with its last module. No entry or
 * module is ever added, a new engine's included, except that a change moving imports from one core file to another
 * moves their entry with them: the isolation ratchet's `inwardImportPairs` counter, which only falls, holds the module
 * count.
 */
import type { AllowlistEntry } from "./scan";

export const INWARD_IMPORTS: readonly AllowlistEntry[] = [
  {
    file: "scripts/generate-snmp-mib-objects.ts",
    modules: ["network/snmp/mib-names.ts"],
  },
  {
    file: "src/app/api/db/profile/route.ts",
    modules: ["document/mongodb/generators.ts"],
  },
  {
    file: "src/lib/agent/languages/cypher/adapter.ts",
    modules: ["graph/neo4j/agent-statement.ts"],
  },
  {
    file: "src/lib/agent/languages/etcdctl/adapter.ts",
    modules: ["keyvalue/etcd/agent-statement.ts"],
  },
  {
    file: "src/lib/agent/languages/fsquery/adapter.ts",
    modules: ["document/firestore/agent-statement.ts"],
  },
  {
    file: "src/lib/agent/languages/libredbkv/adapter.ts",
    modules: ["embedded/libredb-command.ts"],
  },
  {
    file: "src/lib/agent/languages/milvusrpc/adapter.ts",
    modules: ["vector/milvus/metadata-request.ts"],
  },
  {
    file: "src/lib/agent/languages/modbusread/adapter.ts",
    modules: ["industrial/modbus/agent-statement.ts"],
  },
  {
    file: "src/lib/agent/languages/modbusread/definitions.ts",
    modules: ["industrial/modbus/agent-pacing.ts", "industrial/modbus/agent-read.ts", "industrial/modbus/constants.ts"],
  },
  {
    file: "src/lib/agent/languages/modbusread/server.ts",
    modules: ["industrial/modbus/agent-pacing.ts", "industrial/modbus/agent-read.ts"],
  },
  {
    file: "src/lib/agent/languages/mtconnectread/adapter.ts",
    modules: ["industrial/mtconnect/agent-statement.ts"],
  },
  {
    file: "src/lib/agent/languages/mtconnectread/definitions.ts",
    modules: ["industrial/mtconnect/agent-statement.ts", "industrial/mtconnect/agent-withheld.ts"],
  },
  {
    file: "src/lib/agent/languages/mtconnectread/mcp.ts",
    modules: ["industrial/mtconnect/agent-statement.ts"],
  },
  {
    file: "src/lib/agent/languages/mtconnectread/server.ts",
    modules: ["industrial/mtconnect/agent-withheld.ts"],
  },
  {
    file: "src/lib/agent/languages/netconfrpc/adapter.ts",
    modules: ["network/netconf/agent-statement.ts"],
  },
  {
    file: "src/lib/agent/languages/netconfrpc/definitions.ts",
    modules: ["network/netconf/agent-withheld.ts"],
  },
  {
    file: "src/lib/agent/languages/netconfrpc/server.ts",
    modules: ["network/netconf/agent-withheld.ts"],
  },
  {
    file: "src/lib/agent/languages/opcuaread/adapter.ts",
    modules: ["industrial/opcua/agent-statement.ts"],
  },
  {
    file: "src/lib/agent/languages/opcuaread/definitions.ts",
    modules: ["industrial/opcua/agent-read.ts", "industrial/opcua/agent-roots.ts"],
  },
  {
    file: "src/lib/agent/languages/opcuaread/server.ts",
    modules: ["industrial/opcua/agent-roots.ts"],
  },
  {
    file: "src/lib/agent/languages/promql/adapter.ts",
    modules: ["timeseries/prometheus/agent-statement.ts"],
  },
  {
    file: "src/lib/agent/languages/promql/server.ts",
    modules: ["timeseries/prometheus/agent-projection.ts"],
  },
  {
    file: "src/lib/agent/languages/qdrantapi/adapter.ts",
    modules: ["vector/qdrant/metadata-request.ts"],
  },
  {
    file: "src/lib/agent/languages/rabbitread/adapter.ts",
    modules: ["stream/rabbitmq/agent-statement.ts"],
  },
  {
    file: "src/lib/agent/languages/rediscli/adapter.ts",
    modules: ["keyvalue/redis-agent-statement.ts"],
  },
  {
    file: "src/lib/agent/languages/s3api/adapter.ts",
    modules: ["objectstore/s3/agent-statement.ts"],
  },
  {
    file: "src/lib/agent/languages/snmpget/adapter.ts",
    modules: ["network/snmp/agent-statement.ts"],
  },
  {
    file: "src/lib/agent/languages/snmpget/definitions.ts",
    modules: ["network/snmp/agent-statement.ts"],
  },
  {
    file: "src/lib/agent/languages/snmpget/server.ts",
    modules: ["network/snmp/agent-statement.ts"],
  },
  {
    file: "src/lib/connection-string-parser.ts",
    modules: ["sql/databend/paste.ts", "sql/snowflake/paste.ts"],
  },
  {
    file: "src/lib/db/connection-form.ts",
    modules: ["sql/snowflake/account-host.ts"],
  },
  {
    file: "src/lib/db/connection-string/index.ts",
    modules: [
      "document/couchbase/connection-string.ts",
      "document/mongodb/connection-string.ts",
      "industrial/opcua/connection-string.ts",
      "keyvalue/etcd/connection-string.ts",
      "keyvalue/redis-connection-string.ts",
      "sql/databend/connection-string.ts",
      "sql/db2/connection-string.ts",
      "sql/mssql-connection-string.ts",
      "sql/mysql-connection-string.ts",
      "sql/oracle-connection-string.ts",
      "sql/postgres-connection-string.ts",
      "sql/snowflake/connection-string.ts",
      "sql/spark/connection-string.ts",
    ],
  },
  {
    file: "src/lib/db/destructive-commands.ts",
    modules: [
      "document/firestore/destructive.ts",
      "keyvalue/etcd/destructive.ts",
      "objectstore/s3/destructive.ts",
      "vector/milvus/destructive.ts",
      "vector/qdrant/destructive.ts",
    ],
  },
  {
    file: "src/lib/db/driver-errors/index.ts",
    modules: [
      "document/mongodb/driver-errors.ts",
      "sql/db2/driver-errors.ts",
      "sql/mssql-driver-errors.ts",
      "sql/mysql-driver-errors.ts",
      "sql/oracle-driver-errors.ts",
      "sql/postgres-driver-errors.ts",
    ],
  },
  {
    file: "src/lib/db/editor-language/index.ts",
    modules: [
      "document/firestore/editor-language.ts",
      "document/mongodb/editor-language.ts",
      "embedded/libredb-editor-language.ts",
      "graph/neo4j/editor-language.ts",
      "industrial/mtconnect/editor-language.ts",
      "keyvalue/etcd/editor-language.ts",
      "keyvalue/oxia/editor-language.ts",
      "keyvalue/redis-editor-language.ts",
      "objectstore/s3/editor-language.ts",
      "platform/kubernetes/editor-language.ts",
      "timeseries/influxdb/influxql-editor-language.ts",
      "timeseries/prometheus/editor-language.ts",
      "vector/milvus/editor-language.ts",
      "vector/qdrant/editor-language.ts",
      "vector/weaviate/editor-language.ts",
    ],
  },
  {
    file: "src/lib/db/engine-catalog/legacy-engine-facets.generated.ts",
    modules: [
      "document/couchbase/engine-facets.ts",
      "document/firestore/engine-facets.ts",
      "document/mongodb/engine-facets.ts",
      "embedded/libredb-engine-facets.ts",
      "graph/neo4j/engine-facets.ts",
      "industrial/modbus/engine-facets.ts",
      "industrial/mtconnect/engine-facets.ts",
      "industrial/opcua/engine-facets.ts",
      "keyvalue/etcd/engine-facets.ts",
      "keyvalue/oxia/engine-facets.ts",
      "keyvalue/redis-engine-facets.ts",
      "network/netconf/engine-facets.ts",
      "network/snmp/engine-facets.ts",
      "objectstore/s3/engine-facets.ts",
      "platform/kubernetes/engine-facets.ts",
      "sql/bigquery/engine-facets.ts",
      "sql/cassandra/engine-facets.ts",
      "sql/databend/engine-facets.ts",
      "sql/db2/engine-facets.ts",
      "sql/druid/engine-facets.ts",
      "sql/duckdb/engine-facets.ts",
      "sql/mssql-engine-facets.ts",
      "sql/mysql-engine-facets.ts",
      "sql/oracle-engine-facets.ts",
      "sql/postgres-engine-facets.ts",
      "sql/search/elasticsearch-engine-facets.ts",
      "sql/search/opensearch-engine-facets.ts",
      "sql/snowflake/engine-facets.ts",
      "sql/spark/engine-facets.ts",
      "sql/trino/engine-facets.ts",
      "stream/rabbitmq/engine-facets.ts",
      "timeseries/influxdb/influxdb-engine-facets.ts",
      "timeseries/influxdb/influxdb3-engine-facets.ts",
      "timeseries/prometheus/engine-facets.ts",
      "vector/milvus/engine-facets.ts",
      "vector/qdrant/engine-facets.ts",
      "vector/weaviate/engine-facets.ts",
    ],
  },
  {
    file: "src/lib/db/engine-catalog/legacy-migration-ddl.generated.ts",
    modules: [
      "sql/bigquery/migration-ddl.ts",
      "sql/cassandra/migration-ddl.ts",
      "sql/databend/migration-ddl.ts",
      "sql/db2/migration-ddl.ts",
      "sql/duckdb/migration-ddl.ts",
      "sql/mssql-migration-ddl.ts",
      "sql/mysql-migration-ddl.ts",
      "sql/oracle-migration-ddl.ts",
      "sql/snowflake/migration-ddl.ts",
      "sql/spark/migration-ddl.ts",
      "sql/trino/migration-ddl.ts",
    ],
  },
  {
    file: "src/lib/db/engine-catalog/legacy-providers.generated.ts",
    modules: [
      "document/couchbase/index.ts",
      "document/firestore/index.ts",
      "document/mongodb/index.ts",
      "embedded/libredb.ts",
      "graph/neo4j/index.ts",
      "industrial/modbus/index.ts",
      "industrial/mtconnect/index.ts",
      "industrial/opcua/index.ts",
      "keyvalue/etcd/index.ts",
      "keyvalue/oxia/index.ts",
      "keyvalue/redis.ts",
      "network/netconf/index.ts",
      "network/snmp/index.ts",
      "objectstore/s3/index.ts",
      "platform/kubernetes/index.ts",
      "sql/bigquery/index.ts",
      "sql/cassandra/index.ts",
      "sql/databend/index.ts",
      "sql/db2/index.ts",
      "sql/druid/index.ts",
      "sql/duckdb/index.ts",
      "sql/mssql.ts",
      "sql/mysql.ts",
      "sql/oracle/index.ts",
      "sql/postgres.ts",
      "sql/search/index.ts",
      "sql/snowflake/index.ts",
      "sql/spark/index.ts",
      "sql/trino/index.ts",
      "stream/rabbitmq/index.ts",
      "timeseries/influxdb/index.ts",
      "timeseries/prometheus/index.ts",
      "vector/milvus/index.ts",
      "vector/qdrant/index.ts",
      "vector/weaviate/index.ts",
    ],
  },
  {
    file: "src/lib/db/graph-policy-profiles.ts",
    modules: ["graph/neo4j/profile.ts"],
  },
  {
    file: "src/lib/db/operations/cypher-admission.ts",
    modules: ["graph/neo4j/agent-statement.ts"],
  },
  {
    file: "src/lib/db/operations/descriptors.ts",
    modules: ["document/mongodb/envelope.ts"],
  },
  {
    file: "src/lib/db/operations/etcdctl-admission.ts",
    modules: ["keyvalue/etcd/agent-statement.ts"],
  },
  {
    file: "src/lib/db/operations/fsquery-admission.ts",
    modules: ["document/firestore/agent-statement.ts"],
  },
  {
    file: "src/lib/db/operations/libredbkv-admission.ts",
    modules: ["embedded/libredb-command.ts"],
  },
  {
    file: "src/lib/db/operations/milvusrpc-admission.ts",
    modules: ["vector/milvus/metadata-request.ts"],
  },
  {
    file: "src/lib/db/operations/modbusread-admission.ts",
    modules: ["industrial/modbus/agent-statement.ts"],
  },
  {
    file: "src/lib/db/operations/mongo-admission.ts",
    modules: ["document/mongodb/envelope.ts"],
  },
  {
    file: "src/lib/db/operations/mtconnectread-admission.ts",
    modules: ["industrial/mtconnect/agent-statement.ts"],
  },
  {
    file: "src/lib/db/operations/netconfrpc-admission.ts",
    modules: ["network/netconf/agent-statement.ts"],
  },
  {
    file: "src/lib/db/operations/opcuaread-admission.ts",
    modules: ["industrial/opcua/agent-statement.ts"],
  },
  {
    file: "src/lib/db/operations/promql-admission.ts",
    modules: ["timeseries/prometheus/agent-statement.ts"],
  },
  {
    file: "src/lib/db/operations/qdrantapi-admission.ts",
    modules: ["vector/qdrant/metadata-request.ts"],
  },
  {
    file: "src/lib/db/operations/rabbitread-admission.ts",
    modules: ["stream/rabbitmq/agent-statement.ts"],
  },
  {
    file: "src/lib/db/operations/rediscli-admission.ts",
    modules: ["keyvalue/redis-agent-statement.ts"],
  },
  {
    file: "src/lib/db/operations/s3api-admission.ts",
    modules: ["objectstore/s3/agent-statement.ts"],
  },
  {
    file: "src/lib/db/operations/snmpget-admission.ts",
    modules: ["network/snmp/agent-statement.ts"],
  },
  {
    file: "src/lib/db/query-generators/index.ts",
    modules: [
      "document/couchbase/generators.ts",
      "document/firestore/console/generators.ts",
      "document/mongodb/generators.ts",
      "embedded/libredb-generators.ts",
      "industrial/modbus/generators.ts",
      "industrial/mtconnect/generators.ts",
      "industrial/opcua/generators.ts",
      "keyvalue/etcd/generators.ts",
      "keyvalue/oxia/generators.ts",
      "keyvalue/redis-generators.ts",
      "network/netconf/generators.ts",
      "network/snmp/generators.ts",
      "objectstore/s3/console/generators.ts",
      "platform/kubernetes/generators.ts",
      "sql/druid/generators.ts",
      "sql/mssql-generators.ts",
      "sql/mysql-generators.ts",
      "sql/oracle-generators.ts",
      "stream/rabbitmq/generators.ts",
      "timeseries/influxdb/influxql-generators.ts",
      "timeseries/prometheus/generators.ts",
      "vector/milvus/generators.ts",
      "vector/qdrant/generators.ts",
      "vector/weaviate/generators.ts",
    ],
  },
  {
    file: "src/lib/db/sql-grammar/index.ts",
    modules: ["document/mongodb/sql-grammar.ts", "keyvalue/redis-sql-grammar.ts", "sql/postgres-sql-grammar.ts"],
  },
  {
    file: "src/lib/db/sql-writing/index.ts",
    modules: [
      "document/mongodb/sql-writing.ts",
      "sql/cassandra/sql-writing.ts",
      "sql/cassandra/typed-literals.ts",
      "sql/databend/typed-literals.ts",
      "sql/duckdb/typed-literals.ts",
      "sql/mssql-sql-writing.ts",
      "sql/oracle-sql-writing.ts",
      "sql/postgres-typed-literals.ts",
      "sql/snowflake/sql-writing.ts",
      "sql/snowflake/typed-literals.ts",
      "sql/spark/typed-literals.ts",
      "sql/trino/typed-literals.ts",
    ],
  },
  {
    file: "src/lib/explain/firestore-explain.ts",
    modules: ["document/firestore/console/parser.ts"],
  },
  {
    file: "src/lib/kubernetes/kubeconfig-import.ts",
    modules: ["platform/kubernetes/limits.ts"],
  },
];
