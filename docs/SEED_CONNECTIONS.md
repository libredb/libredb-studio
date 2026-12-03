# Seed Connections — Pre-Configured Database Connections

Seed Connections let administrators pre-configure database connections via a YAML or JSON file. Users see these connections immediately after login — no manual setup required.

**Use cases:**
- Platform/SaaS: provision databases for all users on signup
- Enterprise: give teams access to staging/production databases
- On-prem: DevOps pre-loads connections via Helm values or Docker volumes

## Quick Start

**1.** Create `seed-connections.yaml`:

```yaml
version: "1"

connections:
  - id: "prod-db"
    name: "Production Database"
    type: postgres
    host: "${DB_HOST}"
    port: 5432
    database: "${DB_NAME}"
    user: "${DB_USER}"
    password: "${DB_PASSWORD}"
    roles: ["*"]
```

**2.** Mount and set env vars:

```bash
docker run \
  -v ./seed-connections.yaml:/app/config/seed-connections.yaml:ro \
  -e SEED_CONFIG_PATH=/app/config/seed-connections.yaml \
  -e DB_HOST=mydb.internal -e DB_NAME=mydb \
  -e DB_USER=reader -e DB_PASSWORD=secret \
  ghcr.io/libredb/libredb-studio:latest
```

**3.** Login — the connection appears in the sidebar with a lock icon.

---

## Sources

Studio builds the managed list from operator sources first, then adds the connections platform discovery finds, on [CapRover](#platform-discovery-caprover) and then on [Kubernetes](#platform-discovery-kubernetes), then the [built-in samples](#built-in-sample-connections).
The operator sources are read in a fixed order; in this version there is one, the seed file.
Two connections with one id inside the seed file fail it as an invalid config, and the error names the repeated id.
Two operator sources that declare one id stop the whole list, naming the id and where each one was declared, because neither may shadow the other.
A discovered connection whose id an operator source declares is dropped and reported as skipped, with the reason "id taken by the seed file".

### Governance mode

With `GOVERNANCE_SOURCE` set, Studio runs in governance mode, and the governance source replaces seed files, platform discovery and the built-in samples as the catalog of connections ([`docs/GOVERNANCE.md`](./GOVERNANCE.md)).
Studio then reads none of the sources on this page, whatever their variables say: no seed file, not even one at the default path `/app/config/seed-connections.yaml`, no discovery export and no sample.
It creates no sample file at startup either.
Custom connections are off as well, whatever `ALLOW_CUSTOM_CONNECTIONS` says, so a connection a request supplies is refused with `403` and the code `CUSTOM_CONNECTIONS_DISABLED`, as described under [Custom Connections](#custom-connections).
The [boot checks](./GOVERNANCE.md#boot-checks) refuse an environment that switches any of these on, and all of them stay off on a server where those checks were bypassed.
`GET /api/admin/seed-sources` answers `{ "sources": [] }` and `GET /api/admin/discovery` answers `{ "discovery": null, "kubernetesDiscovery": null }`, so the admin Overview shows neither the Seed sources card nor a Platform Discovery card.

### The seed file

`SEED_CONFIG_PATH` names a YAML or JSON file, and `/app/config/seed-connections.yaml` when it is unset or empty.
No file at the default path means no seed connections and no error.
In [governance mode](#governance-mode) no seed file is read, not even at the default path.
A file named explicitly in `SEED_CONFIG_PATH` that does not exist also leaves Studio running without seed connections, and the [Seed sources card](#diagnostics) reports it as "Not found" with the path.
Any other read error, a parse error or a schema error fails the whole list (see [Error Handling](#error-handling)).
The one schema error that refuses only its own entry is a type that has the shape of a type id and names no provider this Studio has: it is listed as unavailable and the rest of the file loads (see [A connection whose type this Studio has no provider for](#a-connection-whose-type-this-studio-has-no-provider-for)).

### A connection whose type this Studio has no provider for

A seed entry can name a type this Studio has no provider for: an engine a newer Studio ships, or one not installed here.
This applies to a type that is text, is not exactly a type id, names no engine an admitted provider package serves, and has the shape a type id can take: at most 64 ASCII letters, digits, `.`, `_`, `-` and spaces.
An entry whose type is an engine an admitted provider package serves is a connection like any other: it is checked by the fields, field rules and grants of its engine's record, a field its package does not declare is refused by name, save `connectionString` where its engine's record accepts a connection string and opens a local file, since the string then names that file, and it resolves and opens through its package.
A type that is missing, empty or not text names no provider anywhere and still fails the whole file, as any invalid field does.
So does text of any other shape, a connection URL put in `type` by mistake say, because the type of an unavailable entry is repeated as written wherever the entry is listed; the error names `connections.<n>.type` and never quotes the value.

Only the fields Studio reads from such an entry are checked, each as for any other entry: `id`, `name`, `roles`, `environment`, `group`, `color` and `mcp`.
Every other field, `host`, `password`, `managed` and every engine field included, is neither checked nor resolved nor listed, because Studio cannot validate a field for an engine it does not have and must not hand an unvalidated credential to a browser.
Once a provider for the type is installed, the entry is checked whole with the file at the next read, as usual, so a field that type refuses then fails the file.
A repeated id, a custom role and the role rules apply to it as to any entry.

The entry is listed by `GET /api/connections/managed` for the roles it names, after the file's other connections and before discovered connections, with its type as written, `managed: true` whatever the file says, and none of the fields above.
The studio shows it Unavailable with the reason, as [STORAGE.md](./STORAGE.md#connections-whose-type-this-studio-has-no-provider-for) describes for a stored connection, and with the lock a managed connection gets.
No route opens it: every request that names its `seed:` id is answered `400 PROVIDER_UNKNOWN` with the sentence that quotes its type, such as `No provider for the connection type "acmefoo" is installed in this LibreDB Studio.`, after the role check, so a caller its roles exclude gets the same answer as for any seed: 403, or 404 with the Kubernetes access review on.
With `mcp: true`, MCP lists it with `unavailable` set to that sentence, and every MCP tool refuses it with that sentence ([MCP.md](./MCP.md)).
Each read of the file logs it once at warn, `Seed connection listed as unavailable: no provider for its type`, with its id, the file and the quoted type, and the [Seed sources card](#diagnostics) lists it with the reason.
A discovered connection whose id it declares is dropped, as for any operator entry.

Release 1.3.0 refused the whole file for such an entry.

### Literal values

When `SEED_LITERAL_VALUES` turns literal mode on, every connection the seed file declares is used as written, as [Literal values written by a platform](#literal-values-written-by-a-platform) describes.
Each fill of the [operator cache](#the-operator-cache) runs with one reading of the switch, so every connection of one fill agrees.
A request that reads the switch with another value does not take the cached fill and starts a new one, so a change takes effect at the next request.
Discovered connections are always literal, whatever the switch says.

### The operator cache

The operator sources are read together at most once per `SEED_CACHE_TTL_MS` (default 60000), and concurrent requests share one read.
`${ENV_VAR}` references are resolved in that read, so a changed environment variable takes effect at the next one.
A read that fails is never cached: the next request reads again.
Tests clear the cache, and every source's own state, with `resetCache()` from `@/lib/seed`.

### The connection string refusal

A connection that sets `connectionString` on a type whose provider does not read it is refused when the file loads, and the whole file fails with `Seed connection "<id>" sets connectionString, which the <type> provider does not read: move the value into host, port, user, password and database`.
Earlier versions accepted such a file and the provider ignored the string, so the connection opened whatever the other fields said; a file that relied on that no longer loads.
An mssql seed that carried only a `connectionString`, for example, loaded and opened `localhost`, and is now refused.
The types whose provider reads it are clickhouse, couchbase, db2, libsql, mongodb, mysql, oracle, postgres and sqlite.
sqlite reads it as the database file path, with a `file:` prefix removed ([packages/provider-sqlite/docs/sqlite.md](../packages/provider-sqlite/docs/sqlite.md)).
mssql does not read it, although its provider's capability flag says it does: the flag covers the connection form, which splits a pasted URI into fields, and the provider builds from those fields only ([docs/providers/mssql.md](./providers/mssql.md#44-connection-string-nuance)).
The 34 that refuse it are bigquery, cassandra, databend, druid, duckdb, elasticsearch, etcd, firestore, influxdb, influxdb3, kafka, kubernetes, libredb, milvus, modbus, mqtt, mssql, mtconnect, neo4j, netconf, opcua, opensearch, oxia, prometheus, qdrant, rabbitmq, redis, s3, snmp, snowflake, spark, sparkplug, trino and weaviate.
To fix a refused file, move the value into `host`, `port`, `user`, `password` and `database`, and remove `connectionString`.

### A Firestore connection

A Firestore seed names the project in `database` and, optionally, a named database in `schema`; `password` holds a service-account key, an authorized-user file or an access token, or stays empty to use the server's own Google identity ([providers/firestore.md](providers/firestore.md)).

```yaml
version: "1"

connections:
  - id: "firestore-production"
    name: "Firestore production"
    type: "firestore"
    database: "acme-prod"            # project id
    schema: "orders"                 # optional; empty means (default)
    # No password: the server's own identity. Needs FIRESTORE_SERVER_CREDENTIALS=true on the server.
    roles: ["admin"]
    managed: true
```

A Firestore connection takes no `connectionString` and is refused if it carries one.

### A Snowflake connection

A Snowflake seed names the account in `host` and the role every statement runs as in `role`, and carries one credential: a key pair (`authMethod: "keypair"`, the key's PEM text in `privateKey` and, for an encrypted key, `privateKeyPassphrase`) or a programmatic access token (`authMethod: "pat"`, the token in `password`) ([providers/snowflake.md](providers/snowflake.md)).
Each of the four fields takes an `${ENV}` reference, so no key or token is written in the file.

```yaml
version: "1"

connections:
  - id: "snowflake-analytics"
    name: "Snowflake analytics"
    type: "snowflake"
    host: "myorg-myaccount"          # account identifier, or its https URL
    user: "STUDIO_SVC"               # the login name
    authMethod: "keypair"
    privateKey: "${SNOWFLAKE_PRIVATE_KEY}"
    privateKeyPassphrase: "${SNOWFLAKE_KEY_PASSPHRASE}"   # only for an encrypted key
    # For a token instead: authMethod: "pat" and password: "${SNOWFLAKE_PAT}"
    warehouse: "STUDIO_WH"           # optional; empty means the user's default
    database: "ANALYTICS"            # optional
    role: "STUDIO_RO"
    roles: ["admin", "user"]
    mcp: true                        # optional: offer it to MCP clients
```

A Snowflake connection takes no `connectionString` and is refused if it carries one.
It is also held at load to the checks Studio makes before it opens one: an account the Account field refuses (a URL of another host, an account URL with a path, a query, a port other than 443 or userinfo, an IP address), a missing `user` or `role`, an `authMethod` other than `keypair` and `pat`, and no `privateKey` for a key pair or no `password` for a token each refuse the file, as `Seed connection "<id>": <field> is refused: <sentence>`, naming the field and never its value.
A field holding a `${ENV}` or `${vault:...}` reference is not judged at load, since it is resolved after the file is read; an absent `authMethod` reads as `keypair`.

### An Apache Spark connection

An Apache Spark seed names the Spark Connect server, or the TLS proxy in front of it, in `host` and `port`, and carries the bearer token in `password`, written as an `${ENV}` reference ([providers/spark.md](providers/spark.md)).

```yaml
connections:
  - id: "spark-lakehouse"
    name: "Spark lakehouse"
    type: "spark"
    host: "spark-proxy.internal"     # a TLS proxy in front of Spark Connect
    port: 443
    password: "${SPARK_TOKEN}"
    database: "spark_catalog"        # the catalog
    schema: "studio"                 # the namespace
    ssl:
      mode: "verify-full"
    roles: ["admin", "user"]
```

The token travels only over TLS, through an SSH tunnel or to a loopback host: Spark Connect has no TLS of its own, so a remote server is reached through a TLS proxy in front of it, and a seed that sends the token to any other host without TLS is refused when it connects.
No `user` field and no `readOnly`: Spark Connect takes a bearer token, and Spark has no read-only session, so a seed that sets `readOnly: true` is refused at load.

### Diagnostics

The admin Overview page (`/admin/overview`) shows a Seed sources card, fed by `GET /api/admin/seed-sources` (admin only).
For each operator source it shows the state (Loaded, Empty, Not found or Failed), the file path, the error with its code, the connections it listed, the connections it lists as unavailable because their type names no provider, each with the reason, the connections it skipped with their reasons, and the names it ignored.
A connection skipped for an undefined `${ENV_VAR}` is listed with the variable in its reason, and the endpoint's record of the skip also names the field.
Every message names files, variables, fields and ids only, never a value, and never quotes a seed file, with one exception: an entry listed as unavailable is shown with its type as written, in its type and in the reason sentence.
The card hides itself when every source is empty with nothing skipped or ignored, which is an install with no seed file, and it refreshes once a minute.
`GET /api/connections/managed` carries no status, because every role can read it.

---

## Config File Format

The config file is YAML (`.yaml`, `.yml`) or JSON (`.json`). Format is auto-detected by file extension.

```yaml
version: "1"

defaults:                    # Optional — merges managed/environment/ssl only
  managed: true
  environment: production
  ssl:
    mode: require
    rejectUnauthorized: true

connections:
  - id: "analytics-pg"       # Required, unique, lowercase slug [a-z0-9-]
    name: "Analytics DB"      # Required, display name in UI
    type: postgres            # Required: postgres|mysql|sqlite|libsql|duckdb|mongodb|redis|oracle|db2|mssql|libredb|couchbase|firestore|clickhouse|druid|elasticsearch|opensearch|trino|bigquery|snowflake|spark|cassandra|prometheus|kafka|mqtt|rabbitmq|opcua|mtconnect|modbus|netconf|snmp|sparkplug|etcd|neo4j|milvus|qdrant|weaviate|influxdb|influxdb3|oxia|databend|s3|kubernetes
    host: "${PG_HOST}"
    port: 5432
    database: analytics
    user: "${PG_USER}"
    password: "${PG_PASSWORD}"
    environment: production   # production|staging|development|local|other
    group: "Data Team"        # Group label in sidebar
    color: "#10B981"          # Hex color for environment badge
    roles: ["admin"]          # Who can see this connection
    managed: true             # Admin-controlled: not editable in the UI (default from `defaults`)
    ssl:
      mode: require
      rejectUnauthorized: true
    # serviceName: "ORCL"     # Oracle only
    # instanceName: "MSSQL$"  # SQL Server only
    # localDataCenter: "datacenter1"  # Cassandra only - REQUIRED there
    # authSource: "admin"     # MongoDB only - the database the user was created in
    # allowInsecureAuth: true # Db2 example - accept a password sent without TLS
    # saslMechanism: SCRAM-SHA-512  # Kafka only - PLAIN|SCRAM-SHA-256|SCRAM-SHA-512, a literal name

  - id: "dev-pg-server"
    name: "Shared dev PostgreSQL"
    type: postgres
    host: "${PG_DEV_HOST}"
    port: 5432
    database: ""              # Empty: every database this role can CONNECT to (providers/postgres.md 4.1.1)
    user: "${PG_DEV_USER}"
    password: "${PG_DEV_PASSWORD}"
    roles: ["*"]

  - id: "dev-mysql"
    name: "Dev MySQL"
    type: mysql
    host: "${MYSQL_HOST}"
    port: 3306
    database: devdb
    user: "${MYSQL_USER}"
    password: "${MYSQL_PASSWORD}"
    roles: ["*"]              # Everyone can see this
    managed: false            # User gets an editable copy
    environment: development

  - id: "events-druid"
    name: "Druid Events"
    type: druid
    host: "${DRUID_HOST}"
    port: 8888                # Router. The Broker's 8082 serves the same endpoint
    roles: ["*"]
    environment: production
    # No `database`: Druid reports exactly one catalog, always `druid`, so there is
    # nothing to select. No `connectionString` either - its HTTP SQL API has no URI
    # convention, so host and port are the whole address.
    # user/password are optional and only reach a cluster running druid-basic-security.

  - id: "lake-trino"
    name: "Trino Lakehouse"
    type: trino
    host: "${TRINO_HOST}"
    port: 8080                # The client protocol and the web UI share this port
    database: hive            # The CATALOG, not a database. Pins what the tree shows;
                              # a fully qualified name still reaches any other catalog.
    schema: default            # The session schema for unqualified table names. Without it,
                               # qualify names as schema.table in every statement.
    user: "${TRINO_USER}"
    roles: ["*"]
    environment: production
    # A `password` here would need `ssl.mode` set as well: the coordinator answers
    # 401 "Password not allowed for insecure authentication" over plain HTTP, even
    # with authentication switched off, so a password without TLS breaks a
    # connection that works without one.
    # No `connectionString`: jdbc:trino:// is not a form this build parses.

  - id: "events-ring"
    name: "Cassandra Ring"
    type: cassandra
    host: "${CASSANDRA_HOST}"
    port: 9042                     # The native protocol
    database: events               # The KEYSPACE, pinned for the session. Without it an
                                   # unqualified table name resolves to nothing.
    localDataCenter: datacenter1   # REQUIRED: the driver refuses to connect without it,
                                   # and a stock single-node install reports datacenter1.
    user: "${CASSANDRA_USER}"
    roles: ["*"]
    environment: production
    # No `connectionString`: no URI convention carries localDataCenter, so a pasted
    # one would produce a connection that cannot open.

  - id: "metrics-prom"
    name: "Prometheus Metrics"
    type: prometheus
    host: "${PROMETHEUS_HOST}"
    port: 9090                # The HTTP API and the web UI share this port
    roles: ["*"]
    environment: production
    # No `database`: one Prometheus server is one TSDB, so there is nothing to select.
    # No `connectionString` either: http:// and https:// already parse as ClickHouse.
    # user/password are optional. Both set send Basic auth (Grafana Cloud's scheme,
    # though its query API sits under a path prefix this version cannot reach); a
    # password alone is sent as a bearer token, for a token-guarded proxy. Over plain
    # HTTP either one is readable on the wire, so set `ssl` for a server across a
    # network you do not control.

  - id: "metrics-influx"
    name: "InfluxDB Metrics"
    type: influxdb
    host: "${INFLUX_HOST}"
    port: 8086                # The v1 /query API of 1.x and 2.x; a 3.x server answers it on 8181
    database: telegraf        # Optional: a statement that names its database reads that one
    user: "reader"            # A 1.x user granted READ on the database
    password: "${INFLUX_READER_PASSWORD}"
    ssl:
      mode: verify-full
    roles: ["*"]
    environment: production
    managed: true
    readOnly: true
    # On 2.x leave `user` out and put a read token for the bucket in `password`:
    # a password with no user is sent as a token. Without TLS to a host that is not
    # loopback the connection is refused unless it sets `allowInsecureAuth: true`.
    # No `connectionString`: http:// and https:// already parse as ClickHouse.

  - id: "metrics-influx3"
    name: "InfluxDB 3 Metrics"
    type: influxdb3
    host: "${INFLUXDB3_HOST}"
    port: 8181
    database: telegraf        # One connection reads one database
    password: "${INFLUXDB3_TOKEN}"   # Sent as a bearer token; this type takes no `user`
    ssl:
      mode: verify-full
    roles: ["*"]
    environment: production
    managed: true
    readOnly: true
    # On InfluxDB 3 Core every token is an admin token, so read-only is a property
    # of what Studio sends, never of the token.

  - id: "events-kafka"
    name: "Kafka Events"
    type: kafka
    host: "${KAFKA_HOST}"      # One bootstrap broker; the client learns the rest from it
    port: 9093
    saslMechanism: SCRAM-SHA-512   # A literal: PLAIN, SCRAM-SHA-256 or SCRAM-SHA-512
    user: "${KAFKA_USER}"
    password: "${KAFKA_PASSWORD}"
    roles: ["*"]
    environment: production
    ssl:
      mode: verify-full        # SASL over plaintext is refused, and verify-full keeps the
                               # credentials to brokers the CA vouches for
    # No `database`: one connection is one cluster, so there is nothing to select.
    # No `connectionString` and no `sshTunnel`: a Kafka client reaches every broker at
    # the address the broker advertises, which a tunnel to one address does not carry.

  - id: "edge-libsql"
    name: "Edge libSQL"
    type: libsql
    host: "${LIBSQL_HOST}"
    port: 8080                # sqld's HTTP port
    user: "${LIBSQL_USER}"
    password: "${LIBSQL_PASSWORD}"
    roles: ["*"]
    environment: production
    # A `user` sends `user` and `password` as HTTP Basic, the pair a self-hosted sqld
    # started with SQLD_HTTP_AUTH="basic:<base64(user:password)>" checks. Leave `user`
    # out to send `password` as a bearer token, which Turso Cloud and a sqld checking
    # JWTs read. No `database`: the database is the host. No `connectionString`: a
    # libsql:// URL means TLS and a token, and a `user` beside it is ignored.
```

### Field Reference

| Field | Required | Default | Description |
|-------|----------|---------|-------------|
| `version` | Yes | — | Must be `"1"` |
| `defaults` | No | - | Supplies `managed`, `environment` and `ssl` where a connection omits them. No other field is merged, and `mcp`, `readOnly`, `agentUser`, `agentPassword` and `agentReadRoots` are refused here (see [MCP opt-in](#mcp-opt-in), [An agent credential](#an-agent-credential) and [An OPC UA connection's read roots](#an-opc-ua-connections-read-roots)) |
| `defaults.managed` | No | `true` | Default managed state |
| `defaults.environment` | No | — | Default environment label |
| `defaults.ssl` | No | — | Default SSL config |
| `connections` | Yes | — | Array of connection definitions (min 1) |
| `connections[].id` | Yes | — | Unique slug: `[a-z0-9-]+`, max 64 chars |
| `connections[].name` | Yes | — | Display name, max 128 chars |
| `connections[].type` | Yes | - | Database type, or the id of an engine an admitted provider package serves, where a type this Studio has no provider for lists the entry as unavailable ([A connection whose type this Studio has no provider for](#a-connection-whose-type-this-studio-has-no-provider-for)): `postgres`, `mysql`, `sqlite`, `libsql`, `duckdb`, `mongodb`, `redis`, `oracle`, `db2`, `mssql`, `libredb`, `couchbase`, `firestore`, `clickhouse`, `druid`, `elasticsearch`, `opensearch`, `trino`, `bigquery`, `snowflake`, `spark`, `cassandra`, `prometheus`, `kafka`, `mqtt`, `rabbitmq`, `opcua`, `mtconnect`, `modbus`, `netconf`, `snmp`, `sparkplug`, `etcd`, `neo4j`, `milvus`, `qdrant`, `weaviate`, `influxdb`, `influxdb3`, `oxia`, `databend`, `s3`, `kubernetes` |
| `connections[].host` | No | — | Hostname or IP |
| `connections[].port` | No | — | Port number (1-65535) |
| `connections[].database` | No | — | Database name (Couchbase: the bucket. Druid has one catalog and ignores it. Trino: the **catalog**. S3: the optional pinned bucket. PostgreSQL: empty reaches the whole server, every database the role can CONNECT to) |
| `connections[].schema` | No | — | Trino session schema, used to resolve unqualified table names inside the configured catalog |
| `connections[].skipObjectScan` | No | absent | `true` reads no catalog when the connection opens, so the editor is usable immediately and the object tree offers a load action instead of scanning. Useful for large catalogs, including managed connections whose settings cannot be edited in the UI |
| `connections[].user` | No | — | Username (S3: the access key ID) |
| `connections[].password` | No | — | Password (use `${ENV_VAR}` syntax; S3: the secret access key) |
| `connections[].apiKeyId` | No | - | Elasticsearch only (#708): the API key's id, paired with `apiKeySecret` and preferred over `user` and `password` when both are set; every other engine refuses the pair when the file loads. Resolved like `password` |
| `connections[].apiKeySecret` | No | - | Elasticsearch only (#708): the API key's secret, paired with `apiKeyId`; use `${ENV_VAR}` syntax |
| `connections[].ssl.caCert` | No | absent | The CA certificate as PEM, or a `${ENV_VAR}` or `${vault:...}` reference that resolves to it, so a Kubernetes Secret can carry it into the environment ([providers/etcd.md](providers/etcd.md), section 12) |
| `connections[].ssl.clientCert` | No | absent | The client certificate as PEM, or a reference, resolved like `password` |
| `connections[].ssl.clientKey` | No | absent | The client key as PEM, or a reference; an unset reference skips the connection naming `ssl.clientKey`. Never inline a private key in a ConfigMap |
| `connections[].connectionString` | No | - | Full connection string (use `${ENV_VAR}`). Read only by postgres, mysql, sqlite (as the database file path), libsql, oracle, db2, clickhouse, mongodb and couchbase; every other type, mssql included, refuses it when the file loads, naming the connection and the type ([The connection string refusal](#the-connection-string-refusal)) |
| `connections[].roles` | Yes | — | Access control: `["*"]`, `["admin"]`, `["user"]`, `["admin", "user"]`, or custom roles starting with `OIDC_ROLE_PREFIX` when OIDC is enabled |
| `connections[].managed` | No | from defaults | `true` = admin-controlled: not editable in the UI, its secrets stay on the server; `false` = an editable copy for the user |
| `connections[].readOnly` | No | absent | `true` refuses every write, value edit and maintenance operation on the connection, on an engine whose write reach is `guarded` or `none` ([write reach](DATABASE_PROVIDERS.md#write-reach)); every engine whose write reach is `open` refuses `readOnly: true` when the file loads, naming the type and the field. Refused with `managed` false, on the connection or through `defaults.managed`, because an editable copy carries the credentials into the browser. A literal boolean: a `${ENV}` reference is refused |
| `connections[].environment` | No | from defaults | Environment badge |
| `connections[].group` | No | — | Group label |
| `connections[].color` | No | — | Hex color for badge (e.g., `#10B981`) |
| `connections[].ssl` | No | from defaults | SSL configuration |
| `connections[].serviceName` | No | — | Oracle service name |
| `connections[].instanceName` | No | — | SQL Server instance name |
| `connections[].localDataCenter` | No¹ | — | Cassandra local data centre (`datacenter1`). ¹Optional in the schema because no other engine has it, and **required by the Cassandra provider**: the driver refuses to connect without one |
| `connections[].saslMechanism` | No | - | Kafka: `PLAIN`, `SCRAM-SHA-256` or `SCRAM-SHA-512`, absent meaning none; `user` and `password` are sent only with a mechanism, and only over TLS. It takes a literal name: it is neither a credential nor an address, so a `${ENV}` or `${vault:...}` reference in it is refused when the file loads, naming the field, because the file is validated before any reference is resolved |
| `connections[].allowInsecureAuth` | No | absent | Db2, both InfluxDB types, Oxia, Databend, S3, MQTT, RabbitMQ and SNMP (#786): `true` accepts that a connection with no TLS sends its password to the server in cleartext, which the Db2 provider otherwise refuses when the connection opens ([providers/db2.md](providers/db2.md)), and that an InfluxDB connection sends its password or token without TLS to a host that is not loopback, which both InfluxDB providers otherwise refuse before any socket ([providers/influxdb.md](providers/influxdb.md), [providers/influxdb3.md](providers/influxdb3.md)), and that an Oxia connection sends its token in cleartext, which the Oxia provider otherwise refuses when the connection opens ([packages/provider-oxia/docs/oxia.md](../packages/provider-oxia/docs/oxia.md#tls), "TLS", where a token to this machine or through an SSH tunnel needs no tick), and that a Databend connection sends its password without TLS to a host that is not loopback, which the Databend provider otherwise refuses when the connection opens, and that an S3 connection reaches a host that is not loopback over plain HTTP, signed or not, which the S3 provider otherwise refuses when the connection opens ([providers/s3.md](providers/s3.md)), and that an MQTT connection carries its username and password in the CONNECT packet in cleartext, which the MQTT provider sends over whatever transport the SSL mode selects, refusing nothing of its own ([packages/provider-mqtt/docs/mqtt.md](../packages/provider-mqtt/docs/mqtt.md)), and that a RabbitMQ connection sends its password without TLS to a host that is not this machine, on the management API and the AMQP port both, which the RabbitMQ provider otherwise refuses when the connection opens; a signed request sent that way is replayable while the server's clock window lasts. Set `ssl` instead wherever the server offers TLS. Every other engine ignores it. A literal boolean: a `${ENV}` reference fails the whole file |
| `connections[].dataServers` | No | absent | Oxia only, a field its declaration declares for itself: the public addresses of a cluster's data servers, as `host:port` entries separated by commas or whitespace, at most 64. Exact entries only, never a pattern. A `${ENV}` or `${vault:...}` reference is resolved, as in `host`. Not a secret: it is listed with the connection, and the token it receives is not. Refused together with an SSH tunnel. A seed of another engine that writes it is listed without it. |
| `connections[].location` | No | absent | BigQuery only: where jobs run, e.g. `EU` or `europe-west3`. Absent, the provider takes the default dataset's location, else the one most datasets share ([providers/bigquery.md](providers/bigquery.md)). Not a secret |
| `connections[].warehouse` | No | absent | Databend and Snowflake: the warehouse statements run on. Databend sends it as the `X-DATABEND-WAREHOUSE` header; Databend Cloud requires one (the `warehouse=` value of its DSN) and resumes a suspended warehouse on the first statement, billing while it runs, so with one set Studio sends the connection no background health checks ([providers/databend.md](providers/databend.md)). Snowflake sends it as the `warehouse` field of every request body; it is optional there, and empty means the user's default warehouse. A `${ENV}` or `${vault:...}` reference is resolved, as in `host`. Not a secret |
| `connections[].authMethod` | No | `keypair` | Snowflake only: `keypair` signs a JWT with `privateKey`, `pat` sends the programmatic access token in `password`. |
| `connections[].privateKey` | No¹ | absent | Snowflake only: the PEM private key's contents, PKCS#8 or PKCS#1, encrypted or not; never a path. ¹Required under `keypair`. A secret: write `${ENV}` or a Vault reference. |
| `connections[].privateKeyPassphrase` | No | absent | Snowflake only: the passphrase of an encrypted `privateKey`. A secret. |
| `connections[].role` | No¹ | absent | Snowflake only: the role every statement runs as, sent on every request. ¹Required by the Snowflake provider. |
| `connections[].region` | No | absent | S3-compatible object storage only: the region every request is signed for; absent means `us-east-1`. Garage refuses any region but its s3_region; a MinIO or Silo started with a site region refuses bucket and object reads signed for another ([providers/s3.md](providers/s3.md)). A `${ENV}` or `${vault:...}` reference is resolved, as in `host`. A region name, neither a credential nor an address; not a secret |
| `connections[].namespaces` | No | absent | Kubernetes only: the namespaces the tree lists, DNS-1123 labels separated by commas or spaces; when set, no namespace list is read, and a `database` (the Default namespace) outside the list is refused at connect. |
| `connections[].apiPath` | No | absent | Kubernetes and RabbitMQ, each with its own rule. Kubernetes: a path every request goes under, such as Rancher's `/k8s/clusters/<cluster id>`; no segment may be `api`, `apis`, `proxy`, `namespaces`, `nodes`, `services`, `pods`, `openapi` or `version`. RabbitMQ (Path prefix): the management API's path, such as `/rabbitmq`; a plain path with no `%`, `?` or `#`, no empty, `.` or `..` segment, and no segment `api`. |
| `connections[].tlsServerName` | No | absent | Kubernetes only: the name the API server's certificate is checked against and sent as SNI, a kubeconfig's `tls-server-name`. |
| `connections[].amqpPort` | No | absent | An AMQP 0-9-1 port as a quoted string of digits, such as `"5672"`; an unquoted number is refused, naming the field. RabbitMQ only, a field its provider package declares for itself: the AMQP port of stream reads; absent or empty means browse only. A seed of another engine that writes it is listed without it. |
| `connections[].securityMode` | No | absent | OPC UA only, a field its declaration declares for itself: `None`, `Sign` or `SignAndEncrypt`, the server's own words, the choices it declares for the field. A literal: it is neither a credential nor an address, so a `${ENV}` or `${vault:...}` reference in it is refused when the file loads, naming the field, as is any other value outside the three. A mode the server does not offer is refused at connect rather than quietly weakened. A seed of another engine that writes it is refused, naming the field |
| `connections[].serverCertificateThumbprint` | No | absent | OPC UA only, a field its declaration declares for itself: the SHA-256 thumbprint the server's certificate must present, 64 hexadecimal characters (colons and spaces are ignored), which is `openssl x509 -fingerprint -sha256`. Without it, the trust list decides, and the library's default trusts a server on first sight and keeps trusting a replacement certificate after that server is rebuilt. Not a secret: the server publishes it. A seed of another engine that writes it is refused, naming the field |
| `connections[].hostKeyFingerprint` | No | absent | NETCONF only, a field its provider package declares for itself: the device's SSH host key pin, `SHA256:` and base64 as `ssh-keygen -lf` prints it. The provider refuses an empty pin, so a NETCONF seed without one never opens. Not a secret: the device publishes its host key, so it is a literal and never resolved from a reference. A seed of another engine that writes it is refused, naming the field. |
| `connections[].registerMap` | No | absent | Modbus only: the register map, the JSON document the provider parses (a list of points, each naming a unit, a table, a zero-based PDU address and a type), kept byte for byte. Without it a Modbus seed lists no point and has none to read by name, which says nothing about what the device holds ([packages/provider-modbus/docs/modbus.md](../packages/provider-modbus/docs/modbus.md#connection), "Connection"). Not a secret: Modbus TCP defines no authentication, so it is a literal and never resolved from a reference |
| `connections[].securityPolicyUri` | No | absent | OPC UA only, a field its declaration declares for itself with no dialog, so only the seed file sets it: the policy to insist on, such as `http://opcfoundation.org/UA/SecurityPolicy#Basic256Sha256`. An endpoint is a mode **and** a policy, so naming one narrows the choice to that pair and is refused when the server offers no such pair. Never listed by `GET /api/connections/managed`, and an OPC UA connection supplied inline that carries it is refused. A seed of another engine that writes it is refused, naming the field |
| `connections[].clientCertificatePath` / `connections[].clientPrivateKeyPath` | No | absent | OPC UA only, two fields its declaration declares for itself with no dialog, so only the seed file sets them: the client certificate and private key to present, as paths on the host that runs Studio, supplied together or not at all. A server holding a trust list of its own has to be given a STABLE client identity before it will accept a secured channel, which is what a mounted pair is for; absent, the library generates one under the PKI root (`LIBREDB_OPCUA_PKI_ROOT`), which is stable for as long as that directory is. Paths and never keys: the private key stays in the file. Each path is resolved against the working directory when the provider is built and refused by name when it names one of Studio's own storage files. Never listed by `GET /api/connections/managed`, and an OPC UA connection supplied inline that carries one is refused. A seed of another engine that writes one is refused, naming the field |
| `connections[].authSource` | No | - | MongoDB: the database its credentials live in (`admin` in the ordinary deployment). Without it the driver checks the user against the database being opened, which reports a credentials error. A seed for MongoDB agent mode names the read user's own database here: [the agent's user](providers/mongodb.md#setting-up-the-agents-user) has the whole entry |
| `connections[].mcp` | No | absent | `true` makes the connection visible to MCP clients whose token's role the connection's `roles` admit ([docs/MCP.md](MCP.md)). Anything but a boolean fails the whole file. A Firestore, Modbus, NETCONF or Oxia connection refuses `mcp: true` when the file loads: MCP is not offered for it. An S3 connection with `mcp: true` and no agent credential is refused too, since MCP reads S3 only under an agent read key of its own ([An agent credential](#an-agent-credential)), and so is an OPC UA connection with `mcp: true` and no `agentReadRoots`, since MCP reads OPC UA only beneath read roots its seed declares ([An OPC UA connection's read roots](#an-opc-ua-connections-read-roots)). An etcd connection with `mcp: true` whose effective MCP principal is `root`, its `agentUser` where it sets one and its `user` otherwise, is refused too, since MCP reads etcd only under a user the server proves reads only ([providers/etcd.md](providers/etcd.md), section 15.7) |
| `connections[].agentUser` | No | absent | The principal every agent execution profile and every MCP call on this connection signs in as, in the engine's own user field: a database role, an etcd user, an S3 access key ID. Set with `agentPassword` on an engine that takes a user and a password, and never on one that takes the agent's secret alone. Resolved like `user`. Public, as `user` is ([An agent credential](#an-agent-credential)) |
| `connections[].agentPassword` | No | absent | That principal's secret, or on an engine that takes the agent's secret alone the whole credential: a bearer token, a service-account key JSON. Resolved like `password`, and stripped from `GET /api/connections/managed` as `password` is. Only on a managed connection, and never in `defaults` ([An agent credential](#an-agent-credential)) |
| `connections[].agentReadRoots` | No | absent | On an engine whose grant holds agent mode and MCP to read roots, OPC UA alone of the bundled engines: a list of 1 to 32 node ids, each written with its namespace URI (`nsu=<uri>;s=<name>`), beneath which agent mode and MCP read. A literal, never resolved from a reference; on a managed or an unmanaged connection, never in `defaults`, and stripped from `GET /api/connections/managed` ([An OPC UA connection's read roots](#an-opc-ua-connections-read-roots)) |

### MCP opt-in

An MCP client reaches a connection only when its entry says `mcp: true`, and only when the connection's `roles` admit the role the client's token carries.
The opt-in is per connection: `defaults.mcp` is refused, because a default would opt in every connection the file later gains.
The built-in sample connections never carry it, so they are never visible to an MCP client.
A value that is not a boolean fails the whole file, as any invalid field does: `GET /api/connections/managed` then answers 500 with its named reason, and every MCP tool answers that the connection configuration could not be read.
With no seed file, or with no entry that opts in for the token's role, `list_connections` answers an empty list.

### An agent credential

A seed connection may carry an agent credential of its own, `agentUser` and `agentPassword`, beside its own `user` and `password`.
Every agent execution profile on the connection, the read-only one, the operations one and the hand-over one, and every MCP call on it then signs in as the agent credential; the editor, the tree and the monitoring panels keep the connection's own login.
On an engine a provider package serves, the same reads run on the package's two read-only sessions, the statement session and the metadata session, which open as the agent credential in the form the engine's grant takes, and refuse by name, before the package opens, one the grant does not take, one beside a connection string, and one with a half the engine declares no field for.
A connection without one runs its agent and MCP calls under its own login, as before.
So the agent can run as a least-privileged principal while the connection keeps a wider one, which is what an engine's read-only proof asks for (each provider doc says what its proof admits).

Which fields a seed of each engine takes is Studio's grant of the engine's `connection.agentCredential` claim, the engine record's `grants.agentCredential`, for every engine Studio ships its legacy row of the grant register in `packages/grant-register/src/register.json`, which follows each provider's declared form (`AgentCredentialForm` in `src/lib/db/types.ts`):

- `agentUser` and `agentPassword` together: `postgres`, `mysql`, `mongodb`, `redis`, `oracle`, `db2`, `mssql`, `couchbase`, `clickhouse`, `druid`, `elasticsearch`, `opensearch`, `trino`, `cassandra`, `prometheus`, `kafka`, `etcd`, `neo4j`, `milvus`, `influxdb`, `databend`, `mqtt`, `rabbitmq`, `opcua`, `netconf`.
- `agentUser` and `agentPassword` together, with an `agentUser` other than `user`: `s3`, whose agent key is an access key ID and secret of its own, since an agent key ID equal to the connection's names the same key.
- `agentPassword` alone, the agent's token or key: `libsql`, `qdrant`, `weaviate`, `influxdb3`, `kubernetes`, and `bigquery`, which takes a service-account key JSON.
- Neither: `sqlite`, `duckdb`, `oxia`, `snowflake`, `spark`, `firestore`, `mtconnect`, `modbus`, `snmp`, `sparkplug`, `libredb`, since the engine has no user or no secret field for an agent to sign in with, or, on Snowflake, an agent user and password would narrow no privilege.

MCP reads under the agent credential on every engine it offers; on `netconf`, which MCP does not offer, it narrows agent runs only, and on `druid`, `trino`, `prometheus`, `influxdb`, `databend` and `bigquery`, which have no MCP statement tool, it narrows `inspect_schema` and agent runs.

```yaml
version: "1"
connections:
  - id: "prod-orders"
    name: "Orders (production)"
    type: postgres
    host: db.internal
    port: 5432
    database: orders
    user: "${ORDERS_OWNER_USER}"
    password: "${ORDERS_OWNER_PASSWORD}"
    agentUser: "${ORDERS_AGENT_USER}"
    agentPassword: "${ORDERS_AGENT_PASSWORD}"
    roles: ["admin"]
    managed: true
    mcp: true
```

Both fields resolve as `user` and `password` do, from `${ENV_VAR}` when the operator cache is filled and from `${vault:...}` when the connection is opened, and a literal `agentPassword` logs the plaintext warning once, naming the field and never the value.
The load refuses, naming the connection and the field and never the value:

- either field on an engine that takes neither, and `agentUser` on an engine that takes the agent's secret alone;
- one half of a user and password, an empty string counting as absent;
- an `agentUser` that names the connection's own `user`, compared without case or surrounding space, on an engine that takes only an agent user of its own (S3);
- either field beside `connectionString`, which the provider would sign the agent in with instead;
- either field beside a field the provider signs in with in preference to a user and password, `apiKeyId` or `apiKeySecret` on Elasticsearch;
- an agent secret beside a literal `user` on an engine that keeps the connection's user beside the agent's secret (libSQL, whose transport would send both, which has no read-only form);
- an agent user and password that are a published default, such as RabbitMQ's `guest` and `guest`;
- either field on a connection whose effective `managed` is false, because an unmanaged seed is copied into the browser of every user its roles admit with its credentials, and Duplicate turns that copy into a connection of the user's own;
- either field in `defaults`, because a default would hand one principal to every later connection of the file.

On S3, MCP reads only under the agent credential: an S3 connection with `mcp: true` and no `agentUser` and `agentPassword` is refused at load, naming `mcp`, and a connection that reaches MCP without one past the load is refused when a tool opens it, so MCP never reads S3 under the connection's own key ([providers/s3.md](providers/s3.md), section 15.7).
A refused entry fails the whole file, as any invalid field does, so one such entry takes every connection of that file off the list until it is fixed.
A reference is unknown at load, so a field written as one passes there, and the factory checks the resolved credential against the engine's form when the connection opens, before it connects.
One limit of the resolved value: an `agentPassword` whose text before the first colon is `v` and digits, such as `v2:x`, is read as a storage envelope and refused at open with `AGENT_CREDENTIAL_UNRESOLVABLE` without being opened, because a value the server store sealed opens only in that store, for the record and field it was sealed for; the same text as `password` opens.

### An OPC UA connection's read roots

An OPC UA seed connection may declare read roots, `agentReadRoots`: the node ids beneath which agent mode and MCP read.

```yaml
connections:
  - id: plant-a
    name: Plant A
    type: opcua
    host: opc.tcp://plc.plant-a.internal:4840/
    agentUser: "${PLANT_A_AGENT_USER}"
    agentPassword: "${PLANT_A_AGENT_PASSWORD}"
    agentReadRoots:
      - "nsu=http://microsoft.com/Opc/OpcPlc/;s=Telemetry"
      - "i=2256"
```

Each root is one node id in the console's string form, with its namespace written by URI and never by index, since a namespace index is a position in the server's NamespaceArray that a server restart can move.
In namespace 0 a root is one of a fixed table of standard nodes that describe the server's state and limits: `Server.ServerStatus` (`i=2256`), `Server.ServerCapabilities.OperationLimits` (`i=11704`), `Server.ServerDiagnostics.ServerDiagnosticsSummary` (`i=2275`), `Server.NamespaceArray` (`i=2255`), `Server.ServerArray` (`i=2254`), `Server.ServiceLevel` (`i=2267`) and `Server.Auditing` (`i=2994`), written `i=<n>`, `ns=0;i=<n>` or with the OPC Foundation URI.

The file is refused when it loads, naming the connection, the field and the element's index, for:

- a value that is not a list of strings, an empty list, or more than 32 roots;
- an element longer than 512 characters;
- a `${ENV}` or `${vault:...}` reference, since a read root is neither a credential nor an address;
- an element that is not a node id, or whose identifier does not decode;
- a namespace written by index (`ns=3;...`, or `nsu=...;ns=3;...`);
- an element in the OPC Foundation diagnostics namespace (`http://opcfoundation.org/UA/Diagnostics`);
- a namespace-0 node outside the table above, the Objects folder and the Server object among them;
- two elements that name one node;
- the field on a connection of an engine whose grant holds agent mode and MCP to no read roots, every bundled engine but OPC UA, or in `defaults`.

A root beneath another root is not refused, since that is the server's to say.
Whether a root is on the server is decided on every read's own session, never from the file.

Read roots are kept from the browser: `GET /api/connections/managed` never lists them, so a Duplicate never copies them into a connection of the user's own, and an agent run on the editable copy of an unmanaged seed resolves the seed's own roots on the server.
A connection a browser or an API client supplies inline that carries `agentReadRoots` is refused with 400, since only the operator's seed file declares what agent mode and MCP read.
OPC UA's `securityPolicyUri`, `clientCertificatePath` and `clientPrivateKeyPath` are fields its declaration declares for itself with no dialog: `GET /api/connections/managed` never lists them, and an OPC UA connection supplied inline that carries one is refused with 400 naming the field.
A governed connection carries none: the control plane's definition has no such key, so a governed OPC UA connection runs no agent read and is never opted in to MCP.

What the roots bound: every agent read and every MCP read on the connection answers only nodes proved beneath them, on the read's own session, and every other node id answers as one the server does not hold, with nothing sent for it ([packages/provider-opcua/docs/opcua.md](../packages/provider-opcua/docs/opcua.md#agent-mode-and-mcp)).
An agent run on a statement-sending workflow is refused at Start on an OPC UA seed without roots, and `mcp: true` without them is refused when the file loads; the editor, plan mode and the operations workflow never read them.
The roots are read once per drive: a run resolves its connection when it is driven, so an operator who narrows a root mid-run is obeyed from the run's next drive, and MCP reads a changed file after the seed cache's time to live, `SEED_CACHE_TTL_MS`.
Inside a root the operator vouches for the subtree: the standard identity properties (a condition's `ClientUserId`, a DI device's `Lock` with `LockingClient` and `LockingUser`) are never answered, but a vendor's own identity or credential node that no table names is, so declare the folders that hold the process data rather than a device's whole tree.

### A read-only cluster for everyone

`readOnly: true` makes a connection refuse every write, value edit and maintenance operation before any request, on an engine whose write reach is `guarded` or `none` in the [write reach](DATABASE_PROVIDERS.md#write-reach) table; on a `none` engine there is no write to refuse, and the flag loads so that a file marking every seed read-only still loads.
The providers of etcd, Neo4j, Milvus, Qdrant, Weaviate, both InfluxDB types, Oxia, S3 and Kubernetes keep it ([providers/etcd.md](providers/etcd.md), section 3.4, the Neo4j recipe below, [packages/provider-milvus/docs/milvus.md](../packages/provider-milvus/docs/milvus.md#connection), [packages/provider-qdrant/docs/qdrant.md](../packages/provider-qdrant/docs/qdrant.md#connection) and [packages/provider-weaviate/docs/weaviate.md](../packages/provider-weaviate/docs/weaviate.md#connection), "Connection" of each, the InfluxDB recipes above, [packages/provider-oxia/docs/oxia.md](../packages/provider-oxia/docs/oxia.md#read-only), "Read-only", [providers/s3.md](providers/s3.md), section 3.5, and [providers/kubernetes.md](providers/kubernetes.md), section 9), and on every engine whose write reach is `open` the file is refused at load, with a sentence naming the type and the field.
The recipe is two seeds of one cluster: one every role reaches, read-only, and one for the people who may write.

```yaml
version: "1"
connections:
  - id: "cluster-read"
    name: "Cluster"
    type: etcd
    host: etcd.internal
    port: 2379
    user: "reader"
    password: "${ETCD_READER_PASSWORD}"
    ssl:
      mode: verify-full
      caCert: "${ETCD_CA}"
    roles: ["*"]
    managed: true
    readOnly: true
  - id: "cluster-write"
    name: "Cluster (write)"
    type: etcd
    host: etcd.internal
    port: 2379
    user: "writer"
    password: "${ETCD_WRITER_PASSWORD}"
    ssl:
      mode: verify-full
      caCert: "${ETCD_CA}"
    roles: ["admin"]
    managed: true
```

`managed: true` is written out on both, although it is the default, because a connection's own value overrides a file-wide `defaults.managed: false`.
The load refuses `readOnly: true` on a connection that is not managed: an unmanaged seed is copied into the browser of every user its roles admit, with its password and TLS client key, and Duplicate turns that copy into a connection of the user's own whose `readOnly` can be cleared.
`readOnly` is set per connection and never in `defaults`, which the load refuses, so a later connection in the file never inherits it.
The mode is a boundary only where etcd authenticates the client with a secret only the seeds hold, a password or a client certificate: on an etcd that authenticates nobody, a `user` who knows the address can reach it with a connection of their own.
A read-only connection shows a Read-only marker beside its name in the sidebar and in the editor header.

A connection type can declare credentials that would make a read-only seed a promise nobody keeps: a published default user and password, or, where the engine accepts a connection with no secret, no password at all.
Milvus declares both: its documented default `root` pair, and no password ([packages/provider-milvus/docs/milvus.md](../packages/provider-milvus/docs/milvus.md#connection), "Connection").
A Milvus seed's read-only mode is a boundary only when the server has authorization enabled, which is not Milvus's default.
Qdrant declares the second: a read-only Qdrant seed with no key is refused, because a Qdrant server without a key accepts any key or none ([packages/provider-qdrant/docs/qdrant.md](../packages/provider-qdrant/docs/qdrant.md#connection), section 4.2).
Give a read-only Qdrant seed the server's read-only key or a read-scoped JWT, through a reference such as `password: "${QDRANT_READ_ONLY_KEY}"`.
Weaviate declares the same: a read-only Weaviate seed with no key is refused, because a server with anonymous access on, its default, grants a request with no key every write ([packages/provider-weaviate/docs/weaviate.md](../packages/provider-weaviate/docs/weaviate.md#connection), "Connection").
Give it the key of a database user with the built-in `viewer` role, through a reference such as `password: "${WEAVIATE_VIEWER_KEY}"`.
Both InfluxDB types declare the second too: an InfluxDB 1.x server with authentication off, its default, and an InfluxDB 3 server started with `--without-auth` accept any credential or none, so a read-only InfluxDB seed with no password or token is refused.
Give a read-only `influxdb` seed a 1.x user granted READ, or a 2.x read token for the bucket, through a reference such as `password: "${INFLUX_READER_PASSWORD}"`, and a read-only `influxdb3` seed a token through a reference such as `password: "${INFLUXDB3_TOKEN}"`.
On a type that does, the seed loader refuses a `readOnly: true` connection whose credential matches, in two stages: load refuses what the file shows; resolution refuses the rest.
At load, a literal `user` and `password` that match, or an absent or empty `password`, fail the whole file with an error that names the connection and the `password` field and never repeats the value.
An absent or empty `password` fails the file whatever the `user` holds, a reference included.
A `${ENV}` or `${vault:...}` reference cannot be read at load, so a pair with a reference in either field passes there; once it resolves, the type's provider refuses the connection before anything is dialled if the resolved credential matches or is empty.
A value shaped like `${...}` that the resolver does not resolve, such as `${lower}`, is a literal and is checked as one.
An empty `user` with a password of the form `user:password` is read as that pair, so a token that carries a default credential is refused too.

### A read-only Neo4j graph

A Neo4j connection is read-only whatever `readOnly` says, because its provider refuses every write before it is sent ([providers/neo4j.md](providers/neo4j.md), section 3.1), so `readOnly: true` loads on a managed Neo4j seed and states what the connection does.
One seed every role reaches is enough, and `mcp: true` lets an MCP client list the connection, inspect its schema and read it with `run_cypher_read`.

```yaml
version: "1"
connections:
  - id: "graph"
    name: "Graph"
    type: neo4j
    host: neo4j.internal
    port: 7687
    database: neo4j
    user: "reader"
    password: "${NEO4J_READER_PASSWORD}"
    ssl:
      mode: verify-full
      caCert: "${NEO4J_CA}"
    roles: ["*"]
    managed: true
    readOnly: true
    mcp: true
```

Leave `database` out to read the user's home database; another database is another connection.
`verify-full` and `verify-ca` both check the host name, and through an SSH tunnel a verifying mode is refused, so use `require` with verification off there ([providers/neo4j.md](providers/neo4j.md), section 4.5).

---

## Credential Management

Keep the credentials of a config file you write by hand out of the file.
Use `${ENV_VAR}` syntax to reference environment variables:

```yaml
connections:
  - id: "prod-db"
    password: "${PROD_DB_PASSWORD}"        # Resolved from process.env at runtime
    connectionString: "${MONGO_URI}"       # Also works for connection strings
    user: "${DB_USER}"                     # Any resolvable field below can use ${} syntax
```

**How it works:**
1. The config file is read from disk (YAML/JSON) and validated as a whole.
2. `${VARIABLE_NAME}` patterns are resolved from `process.env` when the [operator cache](#the-operator-cache) is filled.
3. If a variable is undefined, that connection is **skipped**, the others are listed, and the [Seed sources card](#diagnostics) names the variable, with the field in the endpoint's record.
4. A literal `password` or `agentPassword` is used as written and logs a warning once per connection and field, naming the field.
5. With `SEED_LITERAL_VALUES=true`, steps 2 to 4 do not happen: every value is used as written (see [Literal values written by a platform](#literal-values-written-by-a-platform))

**Resolvable fields:** `password`, `connectionString`, `user`, `host`, `database`, `warehouse`, `region`, `apiPath`, `tlsServerName`, `authMethod`, `privateKey`, `privateKeyPassphrase`, `role`, `apiKeyId`, `apiKeySecret`, `agentUser`, `agentPassword`, the TLS material under `ssl`: `ssl.caCert`, `ssl.clientCert` and `ssl.clientKey`, and each field the connection's engine declares resolvable for itself, such as RabbitMQ's `amqpPort` and Oxia's `dataServers`.

### Literal values written by a platform

`SEED_LITERAL_VALUES=true` makes every value of the seed file a literal.
Studio then resolves no `${ENV_VAR}` and no `${vault:...}` reference in the file, neither when it lists connections nor when it opens one.
A value that looks like a reference is used as written: `user: "${DB_USER}"` connects as a user literally named `${DB_USER}`, an unset variable skips no connection, and Vault is never asked for a seed value.
The plaintext-password warning is not logged either, because every value in such a file is a literal on purpose.
At the first load in literal mode, one `info` line says so: `Seed config read in literal mode (SEED_LITERAL_VALUES): no ${ENV} or ${vault:...} reference is resolved`.
`true`, `1`, `on` and `yes` turn the mode on, trimmed and in any case.
`false`, `0`, `off`, `no` and an empty value leave it off.
Any other value leaves it off as well and logs one warning per process that names the value, so a typo shows in the log instead of passing silently.
The Helm chart writes `SEED_LITERAL_VALUES=true` from `config.seedLiteralValues: true`.

The mode exists for a seed file that a platform writes from data its users control, such as the database names, user names and passwords they choose when they create a database.
Resolving a reference in such a file would hand Studio's own environment to whoever controls the field.
A platform user who names a database user `${JWT_SECRET}` would have Studio send its session signing secret, as that user name, to a database the platform user runs, and read it back from that database's log.
With the secret, that user could sign a Studio admin session.
Literal mode removes the resolution itself, so no value a platform user controls can make Studio read its environment or its Vault, including a value the platform failed to filter out.
In such a file a connection with an empty password never signs in with the server's own cloud identity: BigQuery and Firestore refuse it even when `BIGQUERY_SERVER_CREDENTIALS` or `FIRESTORE_SERVER_CREDENTIALS` is `true`, because the empty field is a platform user's choice, not the operator's grant ([providers/bigquery.md](providers/bigquery.md), [providers/firestore.md](providers/firestore.md)).

Turn the mode on only for a file in which every value is meant literally: a file written by hand that relies on `${ENV_VAR}` or `${vault:...}` references stops resolving them.
Keep such a file `managed: true`, the default, so its passwords stay on the server, and mount it read-only from a directory other users on the host cannot enter.

### Vault References

A field can take its value from HashiCorp Vault instead of an environment variable:

```yaml
connections:
  - id: "prod-db"
    password: "${vault:secret/data/prod/postgres#password}"
    connectionString: "${vault:secret/data/prod/postgres#dsn}"   # Same path, one request
```

The part before `#` is the KV v2 path (`<mount>/data/<name>`) and the part after it is the key inside the returned data object. Only KV v2 is supported: the server reads `GET <VAULT_ADDR>/v1/<path>` and takes `data.data.<key>`, so a v1-shaped path (`secret/prod/postgres`) is refused with a message naming the shape it expects rather than read as an empty secret.

**Quote the value.** YAML reads an unquoted `#` as the start of a comment, so `password: ${vault:secret/data/prod/postgres#password}` sets the password to the literal text `${vault:secret/data/prod/postgres` and drops the key. The quotes above are not optional.

Whole-value match only, exactly like `${ENV_VAR}`: no partial interpolation, no concatenation, and the same resolvable fields (`password`, `connectionString`, `user`, `host`, `database`, `warehouse`, `region`, `apiPath`, `tlsServerName`, `authMethod`, `privateKey`, `privateKeyPassphrase`, `role`, `apiKeyId`, `apiKeySecret`, `agentUser`, `agentPassword`, `ssl.caCert`, `ssl.clientCert`, `ssl.clientKey`, and a field the engine declares resolvable for itself, such as RabbitMQ's `amqpPort` and Oxia's `dataServers`).
A reference with no `#key` fails when the connection is opened.

A Vault reference is read lazily, one connection at a time:

1. Listing connections (`GET /api/connections/managed`) makes **zero** Vault requests. The reference is handed back unresolved, and for a `managed: false` connection it is the reference — not a secret — that reaches the browser.
2. Opening a connection reads the referenced path once, then caches the result per path for `VAULT_CACHE_TTL_MS` (default 60000). A second connection to the same path within that TTL makes no request.
   An MCP tool reads it the same way when it opens an opted-in connection ([MCP.md](MCP.md)), and `list_connections` reads none.
3. A failure — Vault unreachable, the path or key missing, the token refused — fails that one connection with an explicit error. There is no fallback to an empty password, no retry loop and no fallback to an environment variable, and the failure never affects the boot or another connection.
   On MCP the tool's answer names the connection and says its secret reference could not be read from Vault; the cause goes to the server log only, because it may quote the reference.
4. The resolved value is never logged, never written to an error message and never reaches the audit log. The reference string may be logged; it is not a secret.

`${ENV_VAR}` resolution is unchanged: synchronous on the list path, and a dictionary lookup. Only `${vault:...}` is deferred.

#### Vault Environment Variables

Vault credentials come from the environment, never from the seed file — a seed file that could carry a token would make the product hold a new secret, which is the thing this feature exists to avoid.

| Variable | Default | Description |
|----------|---------|-------------|
| `VAULT_ADDR` | — | Vault address with scheme and port (`http://vault.vault.svc:8200`). Required for the scheme to work |
| `VAULT_TOKEN` | — | Static token. Takes precedence over `VAULT_ROLE` when both are set |
| `VAULT_ROLE` | — | Kubernetes auth role, used when `VAULT_TOKEN` is unset. The login token's lease is tracked and refreshed before it lapses |
| `VAULT_K8S_TOKEN_PATH` | `/var/run/secrets/kubernetes.io/serviceaccount/token` | Projected service account token presented to the Kubernetes login |
| `VAULT_K8S_AUTH_PATH` | `kubernetes` | Mount path of the Kubernetes auth method; the login goes to `<VAULT_ADDR>/v1/auth/<path>/login`. Set it when the method is mounted elsewhere, such as one mount per cluster on a shared Vault. Leading and trailing slashes are ignored |
| `VAULT_NAMESPACE` | — | Vault Enterprise namespace, sent as `X-Vault-Namespace` when set |
| `VAULT_CACHE_TTL_MS` | `60000` | How long a read secret is cached |

Every one of these is optional. With none of them set, and no `${vault:...}` reference in the seed file, the application boots and behaves exactly as it does without this feature: no startup probe, no reachability check and no warning about Vault. A reference used without `VAULT_ADDR` fails with a message naming the missing variable.

#### Secret Rotation

A rotated secret becomes visible within `VAULT_CACHE_TTL_MS` (the secret cache) plus `SEED_CACHE_TTL_MS` (the parsed seed file cache) — 120 seconds with both defaults. No restart and no seed file change: the reference stays the same and only the value behind it moves.

#### Demo Stack

`docker-compose.vault-demo.yml` at the repository root starts Studio, PostgreSQL and a dev-mode Vault, writes the database password into Vault and the seed file into a volume Studio mounts. It pulls the published image, so it needs no source checkout:

```bash
docker compose -f docker-compose.vault-demo.yml up
```

That Vault is dev mode: in memory, unsealed, root token, no TLS, no policies and no audit device. It is for development and demonstration only and is not a production configuration — a real deployment should follow HashiCorp's [production hardening guide](https://developer.hashicorp.com/vault/tutorials/operations/production-hardening).

To see the payoff rather than a connection that merely works, rotate the secret and watch the connection pick it up:

```bash
# 1. Change the password in Vault and in PostgreSQL.
docker compose -f docker-compose.vault-demo.yml exec -T vault \
  vault kv put secret/prod/postgres password=rotated
docker compose -f docker-compose.vault-demo.yml exec -T postgres \
  psql -U demo -d demo -c "ALTER USER demo WITH PASSWORD 'rotated';"

# 2. Wait out VAULT_CACHE_TTL_MS (10s in that file), then open the
#    "Postgres (password from Vault)" connection again. It authenticates with
#    the new password, and no container was restarted.
```

In a real deployment the policy is one read on one path — `path "secret/data/prod/postgres" { capabilities = ["read"] }` — and the Kubernetes auth role binds that policy to the pod's service account. Prefer `VAULT_ROLE` to `VAULT_TOKEN`, so the credential is a lease rather than something long-lived.

With the Helm chart, the pod mounts its service account token only when `serviceAccount.automountServiceAccountToken` is `true`, and it defaults to `false`: set it, or project a token through `extraVolumes` and `extraVolumeMounts` and point `VAULT_K8S_TOKEN_PATH` at it.

### Credential Sources by Deployment

| Deployment | How to provide credentials |
|------------|---------------------------|
| **Docker** | `-e DB_PASSWORD=secret` |
| **Docker Compose** | `environment:` block or `.env` file |
| **Kubernetes** | `Secret` → `extraEnvFrom` in Helm values |
| **Vault** | `${vault:...}` references resolved at connect time, or External Secrets Operator → K8s Secret → `extraEnvFrom` |
| **AWS SSM and other secret managers** | External Secrets Operator → K8s Secret → `extraEnvFrom` (no direct resolver) |

### Kubernetes Example

```yaml
# Create a K8s Secret with credentials
apiVersion: v1
kind: Secret
metadata:
  name: seed-db-credentials
type: Opaque
stringData:
  PG_PASSWORD: "my-secret-password"
  MYSQL_PASSWORD: "another-secret"

---
# Reference in Helm values
extraEnvFrom:
  - secretRef:
      name: seed-db-credentials
```

---

## Role-Based Access Control

Each connection has a `roles` field that controls which users can see it:

| Config | Who sees it |
|--------|-------------|
| `roles: ["*"]` | All authenticated users |
| `roles: ["admin"]` | Admin users only |
| `roles: ["user"]` | Regular users only (admins do not see this seed unless `admin` or `*` is also listed) |
| `roles: ["admin", "user"]` | Both (same as `["*"]`) |
| `roles: ["team:analytics"]` | Users holding the custom role `team:analytics` (an admin sees it only if the seed lists `admin` or `*`) |

Roles are matched against the JWT session's `role` field as well as any custom `claimRoles` extracted from the OIDC role claim. The roles are extracted server-side from the authenticated JWT session — never from client input. Studio enforces exact role matching without an implicit admin bypass: operators who expect administrators to see every connection should list `["user", "admin"]` or `["*"]`.

### Custom Seed Roles (OIDC)

When `NEXT_PUBLIC_AUTH_PROVIDER=oidc` and `OIDC_ROLE_PREFIX` is set, seed connections can specify custom roles in addition to the standard `admin`, `user`, and `*`:
- Custom roles must be 1 to 64 bytes in UTF-8, trimmed, contain no control characters, and start with the configured `OIDC_ROLE_PREFIX` (for example, `team:analytics` when `OIDC_ROLE_PREFIX=team:`).
- Custom roles are validated when the seed configuration is loaded: if a custom role is specified while OIDC auth is not active or without `OIDC_ROLE_PREFIX` configured, or if the role does not start with the prefix, the seed source fails with an `invalid` error naming the origin, connection, and role.
- An administrator sees a team seed only when the seed lists `admin` (or `*`). Custom roles are matched directly against the caller's active roles without an admin bypass.
- Non-admin users see a connection if their session carries any matching role from their OIDC `claimRoles`, or if the connection specifies `*` or `user`.

### Role Projection and Privacy

To protect organizational structure and prevent internal role names from leaking across team boundaries, the managed connections API (`/api/connections/managed`) projects only the roles the caller actually holds:
- Each connection's `roles` array returned to the browser contains only `*` and the roles the authenticated user possesses.
- If a connection admits `["team:billing", "team:analytics"]` and the current user only holds `team:analytics`, the client receives `roles: ["team:analytics"]`. Other teams' role names are never exposed in browser network payloads.

### How Role Filtering Works

```
User logs in (OIDC) → JWT contains { role: "user", claimRoles: ["team:analytics"] }
                                        ↓
                           GET /api/connections/managed
                                        ↓
                           Server reads seed config → filters by seedRolesOf(user)
                                        ↓
User sees only connections matching "*", "user", or "team:analytics",
with connection.roles projected to only include roles the caller holds
```

---

## Managed vs. Unmanaged Connections

### `managed: true` (default)

- Connection appears with a **lock icon** in the sidebar
- Users **cannot edit or delete** it
- Credentials are **never sent to the client** — server resolves them at query time
- If admin updates the config (e.g., password rotation), all users get the new credentials automatically
- Best for: production databases, shared resources

### `managed: false`

- An entry whose type names no provider this Studio has is listed managed whatever this field says, and never copied ([A connection whose type this Studio has no provider for](#a-connection-whose-type-this-studio-has-no-provider-for)); a user who deleted their copy of it does not see it again while its type names no provider
- On first load, the connection is **copied to the user's local storage** with credentials
- User **can edit or delete** their copy
- Once copied, the connection belongs to the user — admin changes to the seed config won't affect existing copies
- If the user deletes their copy, the seed ID is recorded in a local "dismissed" list and the connection is **not** re-imported on subsequent loads (see [Dismissed Seeds](#dismissed-seeds) below)
- Best for: development databases, sandbox environments

### Comparison

| Behavior | `managed: true` | `managed: false` |
|----------|-----------------|-------------------|
| UI edit/delete | Locked | Allowed |
| Credentials on client | Never | Copied once |
| Password rotation | Automatic | User must re-import |
| Admin removes from config | Disappears for all | User copy remains |
| Server-side credential resolution | Yes | No (user has local copy) |
| User deletes their copy | N/A (locked) | Dismissed permanently — will not reappear |

### Dismissed Seeds

Deleting a `managed: false` connection from the sidebar does not simply remove it — the client records the seed's `id` in a local `dismissed_seeds` list (synced through the same write-through storage as connections). On every subsequent load, `dismissed_seeds` is checked before re-importing `managed: false` connections from `/api/connections/managed`, so a deleted seed connection stays gone even after the admin's config is untouched. There is currently no UI to un-dismiss a seed; the only way to bring it back is to clear the `dismissed_seeds` entry from local storage (see [Troubleshooting](#troubleshooting)).

---

## Custom Connections

`ALLOW_CUSTOM_CONNECTIONS` decides whether a signed-in user may open a connection of their own, one that is not in this file.
It is on when unset.
`false`, `0`, `off` or `no`, trimmed and in any letter case, switch it off; `true`, `1`, `on` and `yes` keep it on.
One pair of matching surrounding quotes, single or double, is stripped first, since an env file can keep them, so `"false"` switches it off.
Any other value fails closed: it switches custom connections off and logs one error naming the value and the accepted values, so a typo never leaves them open.
In [governance mode](#governance-mode) custom connections are off whatever the variable says.
The Helm chart writes the variable from `config.allowCustomConnections`: unset writes nothing, and `false` or `true` writes that value.

Switch it off where Studio shares a network with services its users must not reach, such as a platform's overlay network or a cluster namespace: with custom connections on, any account that can sign in can connect to any host and port that network reaches.
The switch limits the connections Studio itself opens, not what a seeded engine can reach on its own, for example through Postgres `dblink` or `postgres_fdw`, ClickHouse `remote()` or `url()`, MySQL `FEDERATED` tables or the brokers a Kafka cluster advertises, so grant a seed's account only what its users may reach from that engine.

Switched off, every route that builds a database provider refuses a connection the request supplies, before any provider is built, with `403` and `{ "error": "Custom connections are disabled on this server", "code": "CUSTOM_CONNECTIONS_DISABLED", "statusCode": 403 }`.
The code tells this refusal apart from the role check's, which is also a `403` and carries `AUTH_ERROR`.
The refusal is made in the resolve every database route reads its connection through, `resolveServedConnection()` (`src/lib/seed/resolve-connection.ts`), and `POST /api/admin/fleet-health` resolves each item through `resolveServedConnection()` too and reports a refused one as that item's error.
The agent runtime and the MCP endpoint only ever open a seed by its id, so nothing changes there.

| Connection | With custom connections off |
|------------|-----------------------------|
| `managed: true` seed, a connection [Platform discovery (CapRover)](#platform-discovery-caprover) found included | Listed, and opened by its id as before |
| `managed: false` seed | Listed and opened. Its editable copy keeps the id `seed:<id>`, and the server resolves that id from this file and ignores the copy's own fields, exactly as it does with the switch on |
| Built-in samples | Unmanaged seeds, so the row above applies |
| A connection the user created, or a duplicate of any connection | Hidden in the editor and refused by the server |

The editor reads the switch once per page load from `GET /api/connections/policy` and withholds every control that creates or repoints a connection of the user's own: New connection, Add Connection, the command palette's New Connection, Edit and Duplicate.
Delete stays; on an unmanaged seed's copy it dismisses the seed, as it always does, and deleting the open connection selects the first connection listed.
An open tab's refresh of the managed list (see [In an open tab](#in-an-open-tab)) follows the same rule: when it withdraws the open connection, or none is open, the connection it makes active is the first one listed, never a hidden one.
The admin pages, the monitoring page and the schema diff list connections under the same rule.
The user's own connections stay in their storage while hidden, and reappear when the switch is turned back on, each in the place it held in the saved order, even if the seeds around it were reordered meanwhile.

---

## Hot Reload

The config file is **cached in memory** with a TTL (default 60 seconds). When the file changes:

1. Next API request after TTL expires triggers a re-read
2. New connections appear, removed connections disappear
3. Updated credentials take effect immediately (for `managed: true`)
4. **No restart required**

On a DuckDB seed, a `roles` change that moves the seed between admins only and a non-admin role changes the file-access posture its one handle opens under (section 3.16 of [`docs/providers/duckdb.md`](./providers/duckdb.md)).
The first request after the re-read then closes the open handle and opens a new one: a statement still running on the old handle does not complete, and its session state (temporary tables, `SET` values) is lost.
It happens once per such edit.

### Tuning the Cache TTL

```bash
# Default: 60 seconds
SEED_CACHE_TTL_MS=60000

# Faster refresh (5 seconds) — useful during development
SEED_CACHE_TTL_MS=5000

# Slower refresh (5 minutes) — production with infrequent changes
SEED_CACHE_TTL_MS=300000
```

In Kubernetes, ConfigMap updates propagate in ~60-120s (kubelet sync period). Combined with the cache TTL, expect ~2-3 minutes for changes to take effect.

The same TTL governs the [Platform discovery (CapRover)](#platform-discovery-caprover) export: Studio re-reads that file at most once per `SEED_CACHE_TTL_MS` while its copy is fresh, and at most every 5 seconds (or once per `SEED_CACHE_TTL_MS` when that is shorter) once that copy has turned stale; the CapRover template sets the TTL to 5 seconds.
An open tab refetches the managed list every `max(SEED_CACHE_TTL_MS, 5000)` milliseconds, at most 60 seconds, while it is visible, and on focus, so a change to the seed file or to the export reaches it without a reload.
With the default of 60000 an open tab refreshes once a minute; the auto-connect template sets 5000, so its tabs refresh every 5 seconds.
A change to the seed file therefore reaches an open tab after at most `SEED_CACHE_TTL_MS` plus one refresh interval, about two minutes with the defaults; with a TTL above 60000 the tab still asks every 60 seconds, and the server answers most of those reads from its cache.
A refresh merges the answer exactly as a page load does: a `managed: false` seed keeps the editable copy the browser already holds, an unmanaged seed the user deleted stays deleted, and an answer that lists no connections withdraws every managed one; [In an open tab](#in-an-open-tab) says which connection stays open.
A refresh that fails changes nothing and shows nothing, and the next one tries again; the one exception is a session that has ended, which the server answers with `401` and the code `AUTH_REQUIRED`, and which sends the tab to the sign-in page, as any other request of the editor does.

---

## Linking to a Connection

A link can open the editor on one connection: `/?connection=<id>`, under `BASE_PATH` when one is set, where `<id>` is the connection's full id in the browser, `seed:<seed id>` for a seed connection.
The colon may be URL-encoded, as in `/?connection=seed%3Aprod-db`.
The editor reads the parameter once its connection list has loaded, opens that connection instead of the one it would open by default, and removes the parameter from the address bar, so a reload or a copied address does not repeat it.
Opened without a session, the link goes to the sign-in page, which returns to it after the user signs in.
When the list the user sees does not hold that id yet, the editor keeps its default selection and opens the connection at the first refresh of the managed list that lists it (see [Hot Reload](#hot-reload)), because a seed the server has not re-read yet is listed a little later.
A connection the user chooses while the link is pending cancels it, so a later refresh never switches away from it.
If the first refresh one seed-cache lifetime (`SEED_CACHE_TTL_MS`) after the load does not list it either, the editor shows a notice that reads the same whatever the cause: an id that does not exist, a seed whose `roles` leave the user out, or a connection of the user's own while [Custom Connections](#custom-connections) are switched off.
The notice therefore does not reveal which seed ids exist for other roles.
When the managed list cannot be loaded at all, the notice says so instead, and the link opens only a connection the browser holds itself.
The parameter belongs to the standalone editor page: the embeddable `StudioWorkspace` component takes its connections from its host, chooses the open one itself as [STORAGE.md](./STORAGE.md#connections-whose-type-this-studio-has-no-provider-for) describes, and ignores the address bar.

---

## Deployment Examples

### Docker

```bash
docker run \
  -v ./seed-connections.yaml:/app/config/seed-connections.yaml:ro \
  -e SEED_CONFIG_PATH=/app/config/seed-connections.yaml \
  -e PG_PASSWORD=secret \
  -e JWT_SECRET=your-32-char-jwt-secret-here!! \
  -p 3000:3000 \
  ghcr.io/libredb/libredb-studio:latest
```

### Docker Compose

```yaml
services:
  libredb:
    image: ghcr.io/libredb/libredb-studio:latest
    ports:
      - "3000:3000"
    volumes:
      - ./seed-connections.yaml:/app/config/seed-connections.yaml:ro
    environment:
      SEED_CONFIG_PATH: /app/config/seed-connections.yaml
      JWT_SECRET: your-32-char-jwt-secret-here!!
      PG_PASSWORD: ${PG_PASSWORD}
      MYSQL_PASSWORD: ${MYSQL_PASSWORD}
    env_file:
      - .env  # Store credentials here
```

### Kubernetes (Helm)

**Option A — Inline config in values.yaml:**

```yaml
seedConnections:
  enabled: true
  config:
    version: "1"
    defaults:
      managed: true
      environment: production
    connections:
      - id: "prod-analytics"
        name: "Production Analytics"
        type: postgres
        host: analytics-db.internal
        port: 5432
        database: analytics
        user: readonly
        password: "${ANALYTICS_DB_PASSWORD}"
        roles: ["admin"]
        color: "#10B981"
      - id: "staging-api"
        name: "Staging API DB"
        type: mysql
        host: staging-mysql.internal
        password: "${STAGING_DB_PASSWORD}"
        roles: ["*"]
        managed: false
        environment: staging

extraEnvFrom:
  - secretRef:
      name: seed-db-credentials
```

**Option B — External ConfigMap:**

```yaml
seedConnections:
  enabled: true
  existingConfigMap: "my-seed-connections"  # Pre-created ConfigMap
  configMapKey: "connections.yaml"          # Key within the ConfigMap

extraEnvFrom:
  - secretRef:
      name: seed-db-credentials
```

**Option C: External Secret**, for a seed file that holds its passwords as written, such as one a platform writes with `SEED_LITERAL_VALUES` on:

```yaml
seedConnections:
  enabled: true
  existingSecret: "my-seed-connections"  # Pre-created Secret, mounted read-only at /app/config
  configMapKey: "connections.yaml"       # Key within the Secret
config:
  seedLiteralValues: true                # SEED_LITERAL_VALUES=true
```

Set one source only: the render fails when `existingSecret` is set beside `config` or `existingConfigMap`.

---

## Platform discovery (CapRover)

Studio can connect itself to the databases a CapRover server runs, with no seed file and no typed password.
A companion process, the exporter, reads the Docker socket and writes a file, and Studio turns every database it recognises in that file into a managed connection for the admin role.
It is off unless `SEED_DISCOVERY_PATH` is set, and always off in [governance mode](#governance-mode).
The CapRover template that sets it up is `deploy/caprover/libredb-studio-autoconnect.yml`, needs Studio 0.18.0 or later, and is described in [`deploy/caprover/README.md`](../deploy/caprover/README.md#auto-connect-variant), which also covers adding discovery to an existing install.
What the Docker socket costs is recorded in [`docs/SECURITY.md`](./SECURITY.md#known-limits).

### The exporter

`docker/discover.mjs` ships in every image as `/usr/local/lib/libredb-studio/discover.mjs`, owned by root, so the web process cannot replace it.
Run it from the same image version as Studio, and when you upgrade, upgrade Studio first: a Studio older than the exporter can refuse its export with `invalid_export`, and then it withdraws every discovered connection.
It has no dependency and no listening port, and it sends GET requests only, to two Docker Engine API paths pinned to v1.44: the network list filtered by name, and `/v1.44/services?status=true`.
It must run as root with the socket mounted, so it has to replace the image entrypoint, because `docker-entrypoint.sh` drops every command it starts to uid 1001.
A CapRover one-click `command` replaces the entrypoint.
With Docker Compose or `docker run`, set the entrypoint instead, and give Studio the same volume and `SEED_DISCOVERY_PATH` (the fragment shows only the discovery settings):

```yaml
services:
  libredb:
    image: ghcr.io/libredb/libredb-studio:0.18.0
    environment:
      SEED_DISCOVERY_PATH: /app/discovery/services.json
    volumes:
      - discovered:/app/discovery
    networks:
      - default
      - captain-overlay-network
  discovery:
    image: ghcr.io/libredb/libredb-studio:0.18.0
    entrypoint: ["node", "/usr/local/lib/libredb-studio/discover.mjs"]
    environment:
      # Must name the overlay network the database services are on.
      DISCOVERY_NETWORK: captain-overlay-network
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock
      - discovered:/app/discovery
volumes:
  discovered:
networks:
  captain-overlay-network:
    external: true
```

Studio must also join the network `DISCOVERY_NETWORK` names, because the discovered host names resolve only there: in Compose as an external network, as above, and with `docker run` through `--network`; CapRover creates its network attachable.

It lists Swarm services, so it needs a swarm manager: a node that sees the network but is not a manager reports `swarm_unavailable`, and an engine with no network of that name reports `network_not_found` first, because it asks for the network before the services.

Before its first scan it checks that the directory of `DISCOVERY_OUTPUT` is owned by its own uid and is not writable by group or others, and it exits non-zero otherwise.
A directory the web process could write would let it plant a link for the root process to follow.
For that reason the images never create `/app/discovery`: a named volume mounted there starts as root-owned with mode 0755.

Every `DISCOVERY_INTERVAL_MS` (10 seconds by default) it:

1. picks the network whose name equals `DISCOVERY_NETWORK` exactly, because Docker's name filter matches substrings;
2. keeps the services attached to that network, except CapRover's own (`captain-` prefix), Studio's own image, and the app names listed in `DISCOVERY_EXCLUDE`;
3. records for each the service id and name, the app name (the name without `srv-captain--`), the host alias on that network (`srv-captain--<app>`, or the service name for legacy and alias-less apps), the image, the task counts and the allow-listed environment keys below;
4. records the app names it left out because of `DISCOVERY_EXCLUDE` in the export's `excluded` list, sorted and at most 500, with nothing else about those apps;
5. writes the export atomically: a temporary file opened with `O_CREAT | O_EXCL | O_NOFOLLOW` and mode 0600, given to `DISCOVERY_FILE_UID:DISCOVERY_FILE_GID` (1001:1001 by default), synced, then renamed over `DISCOVERY_OUTPUT`.

The temporary file always has the same name, `.<file name>.tmp` in the directory of `DISCOVERY_OUTPUT` (`.services.json.tmp` by default), so two exporters writing to the same volume would race.
Run one exporter per shared volume.

A service whose image or app name is empty, or whose name, host or image is longer than its bound, is left out of the export and counted in the scan's dropped values.
On a Docker error it keeps the services, the `excluded` list and the `generatedAt` of its last good scan, and updates only the status and `checkedAt`.
When no network is named exactly `DISCOVERY_NETWORK`, it also writes `network` as null.
After a restart it starts from empty lists, with `generatedAt` null until its first good scan.
It never logs a value from a service's environment.
Its variables are listed in `.env.example` under "Platform Discovery Exporter".
`DISCOVERY_INTERVAL_MS` takes an integer from 2000 to 2147483647, the longest delay Node's timers honour, and `DISCOVERY_FILE_UID` and `DISCOVERY_FILE_GID` take an integer from 0 to 4294967294.
A value outside its range, or one that is not a whole number, stops the exporter at start, before its first scan, with `<NAME> must be an integer of at least <minimum>, got "<value>"` or `<NAME> must be an integer of at most <maximum>, got "<value>"` in its log.

Every service on the network that is not excluded is listed with its name, host, image and task counts, database or not; only the environment is filtered.
The environment allow-list is exactly these ten keys, case-sensitive: `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`, `MYSQL_ROOT_PASSWORD`, `MONGO_INITDB_ROOT_USERNAME`, `MONGO_INITDB_ROOT_PASSWORD`, `REDIS_PASSWORD`, `VALKEY_EXTRA_FLAGS`, `KEYDB_PASSWORD`, `DFLY_requirepass`.
`DFLY_requirepass` is mixed case because that is Dragonfly's own spelling.
The list lives once, as `ENV_ALLOW_LIST` in `docker/discover.mjs`, and a unit test fails when a key Studio reads is missing from it.
Every service in the export also carries `requirepassEnv`, which only the Redis detection and mapping read.
It is the name of the allow-listed variable that a `--requirepass $NAME` in the service's command refers to, or null when there is none, and never the command itself.

### Engine detection

Studio parses the image repository (digest, tag, registry host and a leading `library/` removed) and matches it:

| Repository | Studio type | Label |
|------------|-------------|-------|
| `postgres`, `postgis/postgis`, `timescale/timescaledb`, `timescale/timescaledb-ha`, `pgvector/pgvector` | `postgres` | PostgreSQL |
| `mysql` | `mysql` | MySQL |
| `mariadb` | `mysql` | MariaDB |
| `percona`, `percona/percona-server` | `mysql` | Percona |
| `mongo` | `mongodb` | MongoDB |
| `redis` | `redis` | Redis |
| `valkey/valkey` | `redis` | Valkey |
| `eqalpha/keydb` | `redis` | KeyDB |
| `dragonflydb/dragonfly` | `redis` | Dragonfly |

An image CapRover built itself (its last path segment starts with `img-captain-`, as the mariadb and keydb templates produce) is matched by its environment instead:

| Key present | Studio type | Label |
|-------------|-------------|-------|
| `MYSQL_ROOT_PASSWORD` | `mysql` | MySQL-compatible |
| `KEYDB_PASSWORD` | `redis` | KeyDB |
| `POSTGRES_PASSWORD` | `postgres` | PostgreSQL |
| `MONGO_INITDB_ROOT_PASSWORD` | `mongodb` | MongoDB |
| `REDIS_PASSWORD`, with a `requirepassEnv` | `redis` | Redis |

Many apps CapRover builds carry these keys without being a database, so an environment match is listed only when a TCP connection to its port opens within 1 second.
A successful probe is cached for 30 seconds, a failed one is not cached, and at most 16 probes run at once.
A repository match is never probed: a stopped database stays listed and shows its connection error when opened.
Any other image is ignored and is not reported as skipped.

### Credential mapping

| Type | Port | User | Password | Database | Extra |
|------|------|------|----------|----------|-------|
| `postgres` | 5432 | `POSTGRES_USER`, else `postgres` | `POSTGRES_PASSWORD`, required | `POSTGRES_DB`, else the user | none |
| `mysql` | 3306 | `root` | `MYSQL_ROOT_PASSWORD`, required | `mysql` | none |
| `mongodb` | 27017 | `MONGO_INITDB_ROOT_USERNAME`, required | `MONGO_INITDB_ROOT_PASSWORD`, required | none | `authSource: admin` |
| `redis` (Redis) | 6379 | none | the variable `requirepassEnv` names, else none | `0` | none |
| `redis` (Valkey) | 6379 | none | the token after `--requirepass` in `VALKEY_EXTRA_FLAGS`, as written, quotes included, else none | `0` | none |
| `redis` (KeyDB) | 6379 | none | `KEYDB_PASSWORD`, else none | `0` | none |
| `redis` (Dragonfly) | 6379 | none | `DFLY_requirepass`, else none | `0` | none |

The host is always the exporter's host for that service and must match `^[a-z0-9]([a-z0-9-]{0,251}[a-z0-9])?$`; a service whose host does not is skipped with a reason.
A missing required field skips the service with a reason.
The official redis image ignores `REDIS_PASSWORD` on its own, and the redis one-click template makes it effective through `--requirepass $REDIS_PASSWORD` in its command, which is why the password comes through `requirepassEnv`.
The official valkey image passes `VALKEY_EXTRA_FLAGS` to the server unquoted, so quote characters around the `--requirepass` value are part of the password it enforces, and a value with a blank in it cannot be set at all; Studio therefore takes the token as written.
Credentials are a snapshot of the environment CapRover set: a password changed later inside the database makes the connection fail with an authentication error.

### What every discovered connection gets

- id `caprover-<app name>`, name `<app name> (<label>)`, group `CapRover`;
- `ssl: { mode: "disable" }`, so an app whose name contains a cloud provider's name is not mistaken for a managed cloud host;
- `managed: true`, `roles: ["admin"]`, no `mcp`, no `readOnly` and no `connectionString`, all set in code and never read from the export file.

The values are used as literal text.
A discovered value that looks like a reference, `${NAME}` or `${vault:...}`, is sent to the database as written, and Studio never resolves it from its own environment or from Vault, neither when listing connections nor when one is opened.
Any app on the CapRover network can carry these keys, and resolving a reference in them would hand Studio's own secrets to that app as a password.
The marker that does this is set by the discovery source, not derived from the id, so a seed-file connection whose id starts with `caprover-` keeps the usual resolution, unless `SEED_LITERAL_VALUES` makes every seed-file value a literal too ([Literal values written by a platform](#literal-values-written-by-a-platform)).
`GET /api/connections/managed` strips the marker, so its response shape is unchanged.

### Precedence

- The managed list holds the seed-file connections first, then the discovered ones, then the built-in samples.
- A discovered id that equals a seed-file id is dropped and reported as skipped, with the reason "id taken by the seed file".
- Two services can map to the same id, for example `srv-captain--foo` and a hand-made service named `foo`, which both become `caprover-foo`; the first one Studio accepts, in the order of the export, is listed, and every later one is reported as skipped, with the reason "id taken by another discovered service".
- An app named in the export's `excluded` list (the "Apps to skip" field, `DISCOVERY_EXCLUDE`) is never listed and, while Studio serves fresh data, is reported as skipped, with the reason "listed in Apps to skip".
- Each discovered connection is validated on its own with the seed schema; an invalid one is skipped with its reason and the others are listed.
- Discovered connections go through the same role filter as file seeds, so a standard user receives none of them, and naming a discovered id answers the same 404 as an unknown id.
  A standard user cannot read the export file through DuckDB either: a non-admin DuckDB handle opens with statement-level file access closed (section 3.16 of [`docs/providers/duckdb.md`](./providers/duckdb.md), control 3.17 in [`docs/SECURITY.md`](./SECURITY.md)), and the export is JSON, which DuckDB refuses to open as a database.
  An admin's own DuckDB connection can still read it (section 14.3 of [`docs/providers/duckdb.md`](./providers/duckdb.md)), so the admin login holds every discovered database's password.
- No discovery failure reaches the managed list: every error is caught inside the source, so file seeds and samples are listed as before.

### Freshness and state

Studio re-reads the export at most once per `SEED_CACHE_TTL_MS` while its copy is fresh, and concurrent requests share one read.
The age of `generatedAt` is checked on every request against the cached export.
A cached copy that has turned stale is re-read, at most every 5 seconds (or once per `SEED_CACHE_TTL_MS` when that is shorter), so the discovered connections are withdrawn once the file itself is older than `SEED_DISCOVERY_MAX_AGE_MS`, without waiting for the TTL, and a long `SEED_CACHE_TTL_MS` never withdraws the connections of an exporter that keeps writing.
For that, the exporter's `DISCOVERY_INTERVAL_MS` must stay well below `SEED_DISCOVERY_MAX_AGE_MS`; the defaults are 10 and 60 seconds.
A `generatedAt` ahead of Studio's own clock counts as fresh.

| Condition | State | Discovered connections |
|-----------|-------|------------------------|
| `SEED_DISCOVERY_PATH` unset | off (`discovery: null` in the admin status) | none |
| Export file missing | `waiting` | none |
| File unreadable, over 2 MiB, not JSON or not the expected shape | `error`, code `invalid_export` | none |
| `generatedAt` null and the exporter reports an error | `error`, with the exporter's code and message | none |
| `generatedAt` older than `SEED_DISCOVERY_MAX_AGE_MS` | `stale`, with the exporter's error if any | none, withdrawn |
| `generatedAt` fresh and the exporter reports an error | `error`, with the exporter's code and message | the last good scan |
| `generatedAt` fresh and status ok | `ok` | listed |

The exporter's codes are `socket_unavailable`, `swarm_unavailable`, `api_version`, `network_not_found`, `docker_error` and `limit_exceeded`.
When the file is still missing twice `SEED_DISCOVERY_MAX_AGE_MS` after Studio first looked, the waiting message says that the discovery app may not be running or may run on another node than Studio.
Studio's own messages about an unreadable or invalid file never quote the file's content.

The skipped list holds one entry per discovered service Studio refused, with its reason: a missing required variable, a host name Studio refuses, "the connection is not valid" followed by each field the seed schema refused and its issue code, such as id (too_big) for a hand-made service whose name is over 55 characters, "id taken by the seed file", "id taken by another discovered service", or "did not answer on port" followed by the port number, for an environment-matched candidate.
While Studio serves discovered data, that is in the state `ok` and in the state `error` with a fresh last good scan, the list also holds one entry per app name in the export's `excluded` list, after the others, with the reason "listed in Apps to skip".
An image that matches no engine is not a skipped entry, and neither is an app that is not on the CapRover network.

### Admin status

`GET /api/admin/discovery` (admin only) and a card on the admin Overview page (`/admin/overview`) report the state and its message, the last successful scan, the exporter's error, the connected databases and the skipped apps with their reasons.
Neither carries a host name beyond app names, nor any environment value.
`GET /api/connections/managed` carries no status, because every role can read it.
While the request reached Studio over plain HTTP, or `AUTH_COOKIE_SECURE` is `false`, `off` or `0` in any letter case, and at least one database is connected, the card warns:

> The Studio session cookie can travel over plain HTTP, and it unlocks every discovered database.
> Enable HTTPS and Force HTTPS for this app in CapRover, then set AUTH_COOKIE_SECURE to true and restart.

The operator sources have a card of their own beside this one, described under [Diagnostics](#diagnostics); it shows whether or not discovery is on.

### In an open tab

After its first successful load, an open tab refetches the managed list every `max(SEED_CACHE_TTL_MS, 5000)` milliseconds, at most 60 seconds, while the tab is visible, and at once when the window regains focus or the tab becomes visible again.
The 5000 is the floor `NEXT_PUBLIC_MANAGED_REFRESH_FLOOR_MS`, which is inlined at build time (see [Environment Variables](#environment-variables)).
An install that keeps the default `SEED_CACHE_TTL_MS` of 60000 therefore refreshes an open tab once a minute, while the auto-connect template sets 5000, so its tabs refresh every 5 seconds.
With the template's values a database appears or disappears in an open tab within about 20 seconds of the change in CapRover: the exporter scans every 10 seconds, Studio re-reads the export at most every 5, and the tab refreshes every 5.
The template's end text says about 30 seconds, which also covers a database that is still starting: an image CapRover built itself, as the MariaDB and KeyDB templates produce, is listed only once its database accepts connections.
The active connection stays open while its id is still listed; when it is withdrawn, the first remaining connection the sidebar lists becomes active and Studio says so once.
With `ALLOW_CUSTOM_CONNECTIONS` off that is never one of the user's own connections, which stay hidden (see [Custom Connections](#custom-connections)).
Pages that use the lighter connection list (the admin Overview and Operations tabs, Schema Diff and Monitoring) refresh it with the same cadence and focus and visibility triggers as the editor, without a page reload.

---

## Platform discovery (Kubernetes)

Studio can list the databases of four Kubernetes operators as managed connections, with no seed file and no typed password: CloudNativePG `Cluster`s, EDB Postgres for Kubernetes `Cluster`s, Crunchy PGO `PostgresCluster`s (`v1beta1`) and MongoDB Community `MongoDBCommunity` resources.
CloudNativePG is discovered by default, and each other kind is opted in through `KUBERNETES_DISCOVERY_KINDS` (`discovery.kubernetes.kinds` in the chart), because a kind whose CRD the cluster does not serve withdraws every discovered namespace.
The EDB row was checked against the contract and its tests, not against a live EDB cluster.
An exporter with a ServiceAccount of its own reads each database's credential Secret in the namespaces a cluster owner opted in, and writes them into one Secret, which the kubelet projects into Studio's pod as a file.
Studio's own pod never holds a token that can read a database Secret.
It is off unless `SEED_KUBERNETES_DISCOVERY_PATH` is set, and always off in [governance mode](#governance-mode).
With the [Kubernetes access review](#kubernetes-access-review) on, a discovered database is listed and opened only for a person the cluster lets `get` its credential Secret; with the review off, for the admin role only, as a [CapRover](#platform-discovery-caprover) database is.
The Helm chart renders the exporter, its RBAC, the export Secret and Studio's mount from `discovery.kubernetes` ([chart README](../charts/libredb-studio/README.md#rancher-mode-values)); without the chart, deploy them as described below.

### The Kubernetes exporter

`docker/discover-kubernetes.mjs` ships in every image as `/usr/local/lib/libredb-studio/discover-kubernetes.mjs`, owned by root.
Run it from the same image version as Studio, as a Deployment of its own with one replica, the command `["node", "/usr/local/lib/libredb-studio/discover-kubernetes.mjs"]` and a ServiceAccount of its own, whose token it reads from the default path, or from `KUBERNETES_DISCOVERY_TOKEN_PATH` and `KUBERNETES_DISCOVERY_CA_PATH` when a projected volume mounts them elsewhere.
It has no dependency and no listening port, writes nothing to its filesystem, and runs as any non-root user.

Every `KUBERNETES_DISCOVERY_INTERVAL_MS` (30 seconds by default) it:

1. lists each kind of `KUBERNETES_DISCOVERY_KINDS` (`cnpg` alone by default; `edbpg`, `pgo`, `mongo`) in each namespace of `KUBERNETES_DISCOVERY_NAMESPACES`, 10 per page, so a full page of the largest objects etcd keeps by default, 1.5 MiB each, stays under its 16 MiB bound on an answer;
2. turns each listed resource into rows: one per CloudNativePG or EDB Cluster, one per user of a PGO PostgresCluster (its default user, named after the cluster, when `spec.users` is absent or empty), and one per user of a MongoDBCommunity;
3. checks each row in the order below, getting the row's Service and then its credential Secret by the names [the contract](#the-discovery-contract) gives them only when every earlier check passed;
4. keeps the row's kept keys of the Secret, decoded, and of the resource only the fields the contract reads;
5. writes one export into the Secret `KUBERNETES_DISCOVERY_EXPORT_SECRET` names, under the key `export.json`, at format version 2: it reads that Secret, replaces only its data, keeps its labels, annotations and type, and updates it with the resourceVersion it read as the precondition, so a write that crosses another one is refused, read again and retried once.

The checks of one row, the first failure deciding its problem:

1. its names: a resource, user, database or Secret name Studio would refuse leaves the row out, counted, and no request is built from it;
2. `unsupported_name`: a MongoDB user without `connectionStringSecretName` whose `<name>-<db>-<user>` the operator would have to normalize, and `other_namespace`: a MongoDB user whose connection string Secret is in another namespace;
3. `no_database`: a PGO user that lists no database, whose Secret has no `dbname`;
4. `reserved_name`: a Secret name reserved for an operator's key material or internal credentials, never requested, with the listed resource that reserves it when a spec does ([reserved names](#reserved-secret-names));
5. `service_invalid_name`: a Service name that is not a DNS-1035 label, so no such Service can exist;
6. the row's Service, got once per scan: `service_forbidden` on a 403, `service_not_found` on a 404, `service_external_name` for an ExternalName Service, and `service_not_controlled` for a Service with no selector that the row's resource does not control (an ownerReference with `controller: true` and the resource's UID, kind and API group), which Crunchy PGO's primary Service is;
7. the credential Secret: `forbidden` on a 403, `not_found` on a 404;
8. `wrong_type`: the Secret is not of its row's type;
9. `not_owned`: the Secret is not tied to the resource;
10. `unexpected_key`: the Secret holds a key outside its row's measured set, which is never named, because whoever edits the Secret chooses it;
11. `missing_key`: a key the row requires is absent or empty, named;
12. `invalid_value`: a kept value is over 1024 bytes or not UTF-8 text, named by its key.

Checks 1 to 6 make no Secret request, so a refused row costs no Secret read, and every problem is exported without a value.

The export Secret must exist before the exporter starts: create it empty in Studio's namespace.
The exporter never creates it, because a Role limited to its name cannot.
The exporter needs these rights and no others, each Role bound to its ServiceAccount by a RoleBinding in the Role's namespace:

```yaml
# In each discovered namespace, team-a here:
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata:
  name: libredb-studio-discovery
  namespace: team-a
rules:
  # One list rule per kind of KUBERNETES_DISCOVERY_KINDS: postgresql.k8s.enterprisedb.io/clusters for edbpg,
  # postgres-operator.crunchydata.com/postgresclusters for pgo, mongodbcommunity.mongodb.com/mongodbcommunity for mongo.
  - apiGroups: ["postgresql.cnpg.io"]
    resources: ["clusters"]
    verbs: ["list"]
  - apiGroups: [""]
    resources: ["secrets"]
    verbs: ["get"]
  - apiGroups: [""]
    resources: ["services"]
    verbs: ["get"]
---
# In Studio's namespace:
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata:
  name: libredb-studio-discovery-export
  namespace: libredb-studio
rules:
  - apiGroups: [""]
    resources: ["secrets"]
    resourceNames: ["libredb-studio-discovery-export"]
    verbs: ["get", "update"]
```

It needs no `watch`, and no `list` on Secrets or Services.
Studio mounts the export Secret read-only and points `SEED_KUBERNETES_DISCOVERY_PATH` at the `export.json` file in that mount.

A Secret is exported only when it is of its row's type and belongs to its resource.
For CloudNativePG and EDB, a `kubernetes.io/basic-auth` Secret tied to the Cluster, by an ownerReference to the Cluster's UID or the cluster label the operator writes (`cnpg.io/cluster=<name>`, or `k8s.enterprisedb.io/cluster=<name>` for EDB), belongs to it, and the `<name>-app` Secret must be tied that way.
A Secret named by `.spec.bootstrap.initdb.secret.name` that is tied to nothing at all, with no ownerReference and no cluster label, also belongs to it, and it too must be of type `kubernetes.io/basic-auth`, as CloudNativePG requires.
For Crunchy PGO and MongoDB Community, the Opaque Secret must carry an ownerReference to the resource's UID, as both operators write it.
Any other Secret does not belong, another Cluster's `<name>-app` among them, which is owned by that Cluster.
Whoever may create a resource in a discovered namespace chooses the Service Studio sends its credentials to, so without this rule a resource could name another workload's Secret and have its credentials sent to a server of their choosing.
A Secret that fails the rule is exported as `wrong_type` or `not_owned`, without its values, and the connection of a Secret that passes always names the Secret the exporter read, which is the one the access review asks about.

#### Reserved Secret names

RBAC cannot narrow `get secrets` by name, and resource editors choose part of every per-user Secret name, so the exporter never requests a Secret whose name is reserved for an operator's key material or internal credentials, whatever the resource says:

- every Secret that one of these spec fields of a resource listed in the namespace names, whichever resource asks for it: a CloudNativePG or EDB Cluster's `spec.certificates` (`serverCASecret`, `serverTLSSecret`, `replicationTLSSecret`, `clientCASecret`), `spec.superuserSecret.name` and each `spec.managed.roles[].passwordSecret.name`, a PGO PostgresCluster's `spec.customTLSSecret.name` and `spec.customReplicationTLSSecret.name`, and a MongoDBCommunity's `spec.security.tls.certificateKeySecretRef.name`, `spec.security.tls.caCertificateSecretRef.name` and `spec.security.authentication.agentCertificateSecretRef.name`;
- `pgo-root-cacert`;
- every name ending in `-ca`, `-server`, `-replication`, `-superuser`, `-pooler`, `-cluster-cert`, `-replication-cert`, `-certs`, `-pgbackrest`, `-pgbouncer`, `-monitoring`, `-pguser`, `-keyfile`, `-agent-password`, `-config`, `-scram-credentials`, `-ca-certificate`, `-server-certificate-key`, `-prometheus-certificate-key` or `-pem`, which cover a Cluster's own `<name>-ca`, `<name>-server`, `<name>-replication` and `<name>-superuser`.

Only those spec fields reserve a name: a Secret that any other field names, such as a Cluster's `spec.externalClusters`, LDAP or backup credentials, a PGO PostgresCluster's pgBouncer TLS or pgBackRest configuration Secrets, or a MongoDB user's `passwordSecretRef`, is not reserved, and an untied `kubernetes.io/basic-auth` one passes the ownership rule above, which is a [known limit](./SECURITY.md#known-limits).
Only the kinds of `KUBERNETES_DISCOVERY_KINDS` are listed, so only their resources reserve: discover every operator kind that runs in a discovered namespace, because a resource of a kind left out, such as a MongoDBCommunity in a namespace discovered for `cnpg` alone, reserves nothing there.
No default name (`<name>-app`, `<name>-pguser-<user>`, `<name>-<db>-<user>`) ends in one of these unless the resource's editor chose a resource, user or database name that makes it so, which is what the rule stops; an initdb Secret you name yourself must avoid them too.
A PGO PostgresCluster without `spec.users` gets PGO's default user, named after the cluster, whose Secret `<name>-pguser-<name>` ends in `-<name>`, so a cluster named after a reserved suffix without its hyphen, such as `monitoring`, or whose name ends in one, such as `-monitoring`, `-pguser`, `-pooler` or `-pem`, is refused as `reserved_name`.
To discover such a database, list a user in `spec.users` whose name ends in no reserved suffix; for a MongoDB user whose `<name>-<db>-<user>` ends in one, set `connectionStringSecretName` to a name that does not.
The exporter lists every page of every kind in a namespace before it requests any Secret there, so list order decides nothing, and a resource left out for its names, or past the database bound, still reserves the Secrets its spec names.
So an editor of any listed resource can withdraw another row of its namespace by naming that row's credential Secret in one of these fields.
The row fails closed: it is refused as `reserved_name` and its Secret is never requested, and its reason names the kind, namespace and name of the first listed resource that reserves the name, so an admin can find it.
A namespace whose listed resources name more than 4096 distinct Secrets in these fields is withdrawn as `limit_exceeded`, because its editors decide how many they name, and once a namespace is listed the exporter keeps only the reserved names its kept rows' Secrets have, so what it holds until it reads the Secrets does not grow with them.

A 403 on a namespace's list, where the exporter's Role is missing, and a 404, where the CloudNativePG CRD is not installed, are answers about that namespace: its databases are withdrawn, the export says why, and the other namespaces are exported.
So are a list page over 16 MiB, a list that does not end within 100 pages, which more than 1000 resources of one kind (100 pages of 10) make, and resources that name more than 4096 reserved Secrets, all `limit_exceeded`, because a namespace's editors decide how many and how large its resources are.
A namespace that fails on a later page loses what its earlier pages found too.
Any other failure fails the whole scan: an unreachable API server, a 401, a 5xx or an answer that is not a list.
The export then keeps the namespaces, databases and `generatedAt` of the last good scan and updates only the status and `checkedAt`, as the CapRover exporter does.
A row refused by a check above is exported with its problem and without a value.
A resource whose name, namespace or initdb Secret name is not a Kubernetes name is left out, and no request is built from it.
So is a Cluster whose `.spec.bootstrap.initdb.database` is not 1 to 63 characters, PostgreSQL's bound on a name, because Studio's schema would refuse the whole export for it, and leaving the field out would connect to another database.
A PGO user whose name is not `^[A-Za-z0-9_.@+-]{1,63}$` and an RFC 1123 label, a MongoDB user whose name is not `^[A-Za-z0-9_.@+-]{1,63}$`, a MongoDB database or role database that is not `^[A-Za-z0-9_-]{1,63}$`, and every user of a MongoDBCommunity whose `spec.statefulSet.spec.serviceName` is not a DNS-1035 label are left out the same way; a MongoDB user keeps its first 64 roles.
Past 500 databases, or past 983040 bytes of export (a Secret holds at most 1 MiB), the namespaces share the bound fairly and the status is `limit_exceeded`.
Each namespace keeps its databases in list order up to its share, and a namespace that needs less than an equal share leaves the rest to the others, so the editors of one namespace cannot push another namespace's databases out of the export by creating Clusters.
Only the databases within a share have their Secret read, though every page of a namespace is still listed, because a resource past the bound still reserves its Secrets.
It reads its token and CA files again for every request, so a rotated projected token is used at once, and it refuses a CA file that holds no certificate before any connection.
It never logs a value: its log has one summary line per changed scan outcome, and the API server's own message for a refusal.
Its variables are listed in `.env.example` under "Kubernetes Discovery Exporter".
A value it cannot honour stops it at start with exit code 2 and a line naming the variable.

### The discovery contract

| | CloudNativePG (`cnpg`) and EDB (`edbpg`) | Crunchy PGO (`pgo`) | MongoDB Community (`mongo`) |
|-|-|-|-|
| Resource | `postgresql.cnpg.io/v1` and `postgresql.k8s.enterprisedb.io/v1` `Cluster` | `postgres-operator.crunchydata.com/v1beta1` `PostgresCluster` | `mongodbcommunity.mongodb.com/v1` `MongoDBCommunity` |
| Rows | one per Cluster | one per `spec.users` entry, or the default user `<name>` | one per `spec.users` entry |
| Credential Secret | `.spec.bootstrap.initdb.secret.name`, else `<name>-app`, `kubernetes.io/basic-auth` | `<name>-pguser-<user>`, Opaque | the user's `connectionStringSecretName`, else `<name>-<db>-<user>`, Opaque |
| Service checked | `<name>-rw` | `<name>-primary` | `spec.statefulSet.spec.serviceName`, else `<name>-svc` |
| Keys allowed | `dbname`, `fqdn-jdbc-uri`, `fqdn-uri`, `host`, `jdbc-uri`, `password`, `pgpass`, `port`, `uri`, `user`, `username` | `dbname`, `host`, `jdbc-uri`, `password`, `port`, `uri`, `user`, `verifier` and the four `pgbouncer-*` keys | `connectionString.standard`, `connectionString.standardSrv`, `password`, `username` |
| Keys kept | `username`, `password`, `dbname`, `port` | `user`, `password`, `host`, `port`, `dbname` | `connectionString.standard`, `username`, `password` |
| user, password | `username`, `password` | `user`, which must be the row's user, `password` | `username`, which must be the row's user, `password` |
| database | `dbname`; with an initdb Secret `.spec.bootstrap.initdb.database`, else `app` | `dbname` | the user's first role database that is not `admin`, else the user's `db` |
| port | `port`; with an initdb Secret 5432 | `port` | the first host's port, else 27017 |
| host | `<name>-rw.<namespace>.svc.<cluster domain>.` | `<name>-primary.<namespace>.svc.<cluster domain>.`, once the Secret's `host` equals `<name>-primary.<namespace>.svc` or that in the cluster domain | `<name>-<n>.<service>.<namespace>.svc.<cluster domain>.` of the connection string's first host, once every host is such a pod record, short or in the cluster domain |
| authSource | none | none | the user's `db`, `admin` by default |
| TLS | `require` | `require` | `require` when `spec.security.tls.enabled` is true, else `disable` |

Every field the table takes from a Secret is required, and a database whose Secret lacks one is skipped with its reason.
The host is always built from the resource's names, never copied from a Secret, because Studio runs in a namespace of its own and a Secret's host is either a short name or text the Secret's editor chose; a PGO or MongoDB Secret whose host differs from the computed one is skipped.
A MongoDB connection is built from these fields, never from the connection string, so none of the options the operator appends from the resource reaches the driver, and a `mongodb+srv://` string is refused.
The driver still follows the replica set members the server advertises, by the names the server gives, which [docs/SECURITY.md](./SECURITY.md) row 3.34 describes.
Discovered hosts are fully qualified names with a trailing dot, so the pod's DNS search path never applies.
A resource whose name has a dot, or whose host would be over 253 characters or have a label that is not 1 to 63 characters, is skipped with a reason that names the field.
The cluster domain is `SEED_KUBERNETES_DISCOVERY_CLUSTER_DOMAIN`, which the Studio server reads, `cluster.local` by default; set it when the cluster's kubelets run with another `--cluster-domain`, with the Helm chart through `discovery.kubernetes.clusterDomain`, because the chart refuses an `extraEnv` entry named `SEED_KUBERNETES_DISCOVERY*`.
While it is not a DNS name, Studio lists no Kubernetes-discovered database and reports each one as skipped, with a reason that names the variable.
A value whose first label is `svc`, such as `svc.cluster.local`, is refused the same way, because every host already carries that label: name the cluster domain itself, such as `cluster.local`.
The PostgreSQL operators serve TLS with CAs of their own, whose Secrets also hold the CAs' private keys, so the exporter never reads them, and Studio connects with `ssl: { mode: "require" }`, which encrypts without verifying the server's certificate; Crunchy PGO refuses a connection without TLS.
MongoDB Community serves no TLS unless the resource enables it, so a MongoDB row follows the resource, and its traffic crosses the cluster network in clear until then.
The table is data in three places that must agree: the exporter, Studio's mapping in `src/lib/seed/kubernetes-discovery-contract.ts`, and the LibreDB Rancher extension, which builds the link that opens a CloudNativePG database.
The golden fixture `tests/fixtures/kubernetes-discovery-golden.json` pins the three together, and the extension copies it from a released Studio tag.

### What every Kubernetes-discovered connection gets

- id `k8s-<kind>-` followed by the first 32 hex characters of sha256 of its key, `<namespace>/<name>`, or `<namespace>/<name>/<user>` for a PGO or MongoDB user; name `<key> (<operator>)`, such as `team-a/orders (CloudNativePG)` or `team-b/analytics/analyst (Crunchy PGO)`; group `<namespace>`; one Studio serves one cluster, so the cluster is not part of the id, and a CloudNativePG and an EDB Cluster of one name get different ids;
- ids of 12 hex characters, which only images built from `main` before this change gave (no application release up to 1.1.0 carries Kubernetes discovery), are not kept as aliases: a link that names one answers like an unknown id;
- when the name would be over the seed schema's 128 characters, the start of the key is cut to `…`, keeping the resource's name and user at its end, and the group still shows the namespace whole;
- the link `/?connection=seed%3A<id>` opens it ([Linking to a Connection](#linking-to-a-connection));
- its row's TLS mode (`require` for every PostgreSQL row), and for MongoDB its `authSource`, `managed: true`, no `mcp`, no `readOnly` and no `connectionString`, all set in code and never read from the export;
- while `KUBERNETES_ACCESS_REVIEW` is on, a role reserved for the review, which no seed file, session or claim role can hold and the role filter never selects, so the review is its only gate and the browser sees no role for it; `admin` while it is off; read from the switch on every request;
- the Secret its credentials came from, which the review asks about, and the literal marker, so a value written as `${NAME}` or `${vault:...}` is used as written, as for CapRover; `GET /api/connections/managed` strips both markers and the reserved role.

### Kubernetes precedence

The managed list holds the seed-file connections, then CapRover's, then the Kubernetes ones, then the built-in samples.
A Kubernetes id that an operator source declares is dropped and reported as skipped, with the reason "id taken by the seed file".
Two discovered rows that map to one id are both left out, with the reason "id shared with another discovered database, so both are left out", because list order, which the namespaces' editors control, would otherwise pick the winner.
A MongoDB row's key names its user but not the database the user authenticates against, so two users of one name in two databases of one MongoDBCommunity map to one id and are both left out this way.
Naming a Kubernetes-discovered id the caller may not open answers the same 404 as an unknown id.

### Kubernetes freshness and state

The export's cache, freshness and states are [CapRover's](#freshness-and-state), with `SEED_KUBERNETES_DISCOVERY_MAX_AGE_MS`, 180 seconds by default, in place of `SEED_DISCOVERY_MAX_AGE_MS`.
The default is longer because a changed Secret reaches the pod only at the kubelet's next sync: on k3s with its defaults, a sync period of one minute, it took 41 to 85 seconds after the write, so the file Studio reads can be one exporter interval plus about 90 seconds old.
Keep `SEED_KUBERNETES_DISCOVERY_MAX_AGE_MS` above `KUBERNETES_DISCOVERY_INTERVAL_MS` plus 90 seconds.
A role removed in the cluster does not wait for the export: with the access review on, the review decides each list and open within its own cache lifetime.
A namespace removed from `KUBERNETES_DISCOVERY_NAMESPACES`, which restarts the exporter, leaves the export at its next scan, and Studio withdraws its databases once the kubelet shows that export.
The exporter's codes are `api_unreachable`, `credentials_unavailable`, `unauthorized`, `api_error` and `limit_exceeded`; a namespace it could not read carries `forbidden`, `crd_missing` or `limit_exceeded`.
A row it refused carries one of the problems of [the checks](#the-kubernetes-exporter), and Studio skips it with a reason that names the Secret, the Service, the key, the user or the resource whose spec reserves the Secret's name, never a value.
`crd_missing` in every namespace means a kind of `KUBERNETES_DISCOVERY_KINDS` whose operator is not installed; `service_forbidden` means the exporter's Role lacks `get` on Services, which earlier releases did not grant.
An export of format version 1, written by an exporter from an image built from `main` before this change, is refused whole as `invalid_export`, so during an upgrade the discovered connections read as unavailable until the new exporter writes its first export.
A write the exporter cannot make, to an export Secret that is missing or that its Role may not update, writes nothing, so Studio reads the last export it wrote until that turns stale; the exporter logs each failed write.

### Kubernetes admin status

`GET /api/admin/discovery` reports this source under `kubernetesDiscovery`, and the admin Overview page shows it in a card of its own beside CapRover's: the state and its message, the last successful scan, the exporter's error, each namespace with the reason it could not be read, the connected databases, and the skipped ones with their reasons.
Neither carries a host or a Secret value.

### Upgrading CloudNativePG discovery

An installation that discovered CloudNativePG Clusters with an image built from `main` before this change can see some of them refused after the upgrade, each reported as skipped with its reason:

- an initdb Secret whose name ends in a reserved suffix, or that a reserved spec field of any resource listed in its namespace names, such as another Cluster's `spec.superuserSecret.name` or a managed role's `passwordSecret.name`, its own Cluster's included, is refused as `reserved_name` and never requested ([reserved names](#reserved-secret-names));
- a credential Secret that is not of type `kubernetes.io/basic-auth` is refused as `wrong_type`, also when the Cluster owns or labels it, which an initdb Secret made by hand can be;
- a credential Secret that holds a key outside CloudNativePG's measured set, the "Keys allowed" row of [the contract](#the-discovery-contract), is refused as `unexpected_key`;
- a Cluster whose `<name>-rw` Service is missing, is an ExternalName, or has no selector and is not controlled by the Cluster is refused before its Secret is read, and the exporter now needs `get` on Services in each discovered namespace, which the Helm chart grants;
- the exporter lists every page of each discovered namespace, so a namespace with more than 1000 resources of one kind (100 pages of 10) is withdrawn even when its first pages already filled the 500-database bound.

An installation that also opts in `pgo` sees a PostgresCluster without `spec.users` refused as `reserved_name` when its name is a reserved suffix without its hyphen, such as `monitoring`, or ends in one, such as `-monitoring`, `-pguser`, `-pooler` or `-pem`, because its default user's Secret `<name>-pguser-<name>` then ends in that suffix; list a user in `spec.users` instead ([reserved names](#reserved-secret-names)).

The ids also change from 12 to 32 hex characters, and the export moves to format version 2, both described above.

---

## Kubernetes access review

With `KUBERNETES_ACCESS_REVIEW=on`, Studio asks the Kubernetes API who may use a connection whose credentials come from a Kubernetes Secret, instead of deciding it from Studio roles.
It is off by default, and with it off nothing on this page changes.

### Who sees a reviewed connection

A reviewed connection is one that names the Kubernetes Secret its credentials come from.
Only the [Kubernetes discovery source](#platform-discovery-kubernetes) sets that, in code; a seed file cannot, because the seed schema has no such field.
It carries a role reserved for the review, which the role filter never selects, so the review is its only gate, for admins and users alike, and the browser receives it with no role:

- It is listed, and opened by any route, only for a session the review allows to `get` that Secret.
- The review is a SubjectAccessReview with `user` set to the session's identity provider subject, the ID token's `sub`, and `groups` set to the groups of the ID token's `groups` claim at sign-in, and nothing else: no header, cookie field or display name reaches it.
- This is the identity Rancher impersonates on a downstream cluster, the Rancher user id with its group principals, so for the same Secret the review never allows more than Rancher does, and denies a Secret Rancher grants only through `system:authenticated` or `system:cattle:authenticated` (below).
  A Rancher user with no role in the cluster gets no reviewed connection.
- Every error, timeout, answer that is not 2xx and answer that is malformed, for another user or does not echo the asked attributes denies.
  A `101` that switches the connection to another protocol, to the review or to the platform check below, denies at once as a network failure, and the next review asks again.
- A session without an identity provider subject or a groups record is denied without a request.
- Opening one the review denies answers with the same body as an id that does not exist: `404 CONNECTION_NOT_FOUND`.
  With the review on, so does a seed the caller's role may not see, which answers 403 otherwise; each miss is audited as `permission_denied` on the target `kubernetes-access/connection`.
  Only the timing differs: the first open of an existing reviewed id within one cache lifetime waits one review round trip, which an unknown id never does, so a caller who times its requests can tell that a reviewed id exists, though not what it holds.
- An answer is kept for `KUBERNETES_ACCESS_REVIEW_CACHE_SECONDS`, 30 by default and at most 60, per subject, set of groups and Secret. A role or binding removed in the cluster reaches the next list or open within that time; an open tab drops the connection at its next list refresh after it ([In an open tab](#in-an-open-tab)).
- One list runs at most 16 reviews at a time, so a list of many discovered databases does not send every review to the API server at once.
- With the review off, a reviewed connection is shown to the admin role only, as a discovered CapRover connection is.

The review asserts no group that starts with `system:`.
Rancher adds `system:authenticated` and `system:cattle:authenticated` to every request it impersonates, and a review asserting them would allow a Rancher user who has no role in the cluster at all, where Rancher refuses with 403, so Studio leaves them out.
The price is the safe direction: a Secret readable only through a binding to one of those two groups is denied in Studio although Rancher allows it.
An ID token whose `groups` claim names a `system:` group is refused at sign-in with `oidc_groups_refused`, and so is a claim that is not a list of names, lists more than 512 groups or one longer than 1024 bytes, or holds more than 64 KiB of names in all.
A group principal of an LDAP or Active Directory provider carries its distinguished name, so a group may be long; Kubernetes sets no limit on one.
An absent claim, which Rancher sends every user without group principals and so every local user, is an empty list.
The review's answers were compared with Rancher's for local Rancher users, who carry no group principals; access bound to the group principals of an external identity provider connected to Rancher, such as Keycloak or Active Directory, is not tested yet.

### Sign-in

With the review on, signing in through the identity provider is not enough to use Studio.
The callback refuses, with `oidc_no_role`, a subject that is empty, starts with `system:`, is longer than 255 bytes, the most OpenID Connect allows, or holds a control character, before any review runs, because a review asserting it would ask as a Kubernetes system user or ServiceAccount.
It then asks the sign-in review, `KUBERNETES_ACCESS_REVIEW_SIGN_IN`, and refuses with `oidc_no_role` a person it does not allow, a failed review included.
The review is written as `kubectl auth can-i` takes it, `<verb> <resource>[.<group>][/<name>] [-n <namespace>]`, and defaults to `list navlinks.ui.cattle.io`: on Rancher every role a cluster grants allows it, and a Rancher user without a role in the cluster does not.
On a cluster without Rancher, set it to something every person meant to use Studio may do, such as `get services/libredb-studio -n libredb-studio` with a RoleBinding for them, or only cluster administrators will pass.
The identity provider is the only way in: password sign-in, which no review would see, answers 403 with reason `password_login_disabled` before it reads a credential, as under governance.

### Admin

With the review on, a Studio admin is whoever the review allows to `update` Studio's own Deployment, named in `KUBERNETES_ACCESS_REVIEW_ADMIN_DEPLOYMENT` for a Helm install, or its LibreDBStudio resource, named in `KUBERNETES_ACCESS_REVIEW_ADMIN_LIBREDBSTUDIO` for an operator install, decided once at each sign-in.
Exactly one of the two is set, each as `<namespace>/<name>`; both, or neither, refuses to boot.
Whoever may update that Deployment or resource can already change Studio's environment, image and mounts, so the rule grants nothing the pod spec does not.
In openshift sign-in mode it is checked again on every request of an admin session ([On OpenShift](#on-openshift-openshift-sign-in)).
No identity provider claim and no password makes an admin: `OIDC_ROLE_CLAIM`, `ADMIN_PASSWORD` and `USER_PASSWORD` are refused at boot, the callback does not read a role claim, and password sign-in is off.
A sign-in whose review fails is a user.

### Sessions

The groups of each sign-in are kept in the server's memory, per issuer and subject, for the session lifetime; the newest sign-in of a subject replaces them.
A restart empties that memory, so a session whose record is gone is refused once and the browser signs in again, silently with `OIDC_PROMPT=omit` and `OIDC_AUTO_REDIRECT=true` while the identity provider's own session is live.
If the record is gone again right after that sign-in, the login page says so with `oidc_groups_lost` instead of going round again; that happens with more than one replica, which the review does not support.
The memory holds the records of at most 4096 subjects; past that the oldest record goes first, and its session signs in again.
A session keeps the groups it signed in with, and signing out of the identity provider does not end a Studio session, so the review's mode allows a session of at most 900 seconds (`AUTH_SESSION_TTL_SECONDS`).
A session without an identity provider subject, such as a password session minted before the review was switched on, was decided by no review, so it is refused and its cookie cleared.
Once its subject signs in again, an OIDC session minted before the review was switched on keeps the role it was minted with until it expires, so switching the review on for an install that already signs people in through OIDC rotates `JWT_SECRET` (`secrets.jwtSecret` in the chart) in the same upgrade.

### What the review switches off

MCP and the agent stay off while the review is on, whatever `LIBREDB_MCP_ENABLED`, `LIBREDB_AGENT_ENABLED` and the AI configuration say: an MCP token and an agent run carry no groups record, so no review could decide what they open.
`GET /api/agent/config` answers `ACCESS_REVIEW_HOLD`.

The built-in LibreDB sample is neither created nor listed while the review is on, unless `LIBREDB_EMBEDDED_SAMPLE` is exactly `true` ([Built-in Sample Connections](#built-in-sample-connections)).
It names no Secret, so no review gates it, and every signed-in person would see it.

### Boot checks

With the review on, the server refuses to start, naming every variable to fix, when:

- `KUBERNETES_ACCESS_REVIEW` holds a value other than `on`, `true`, `1`, `off`, `false` or `0` (any other value counts as on, so a typo fails closed);
- `GOVERNANCE_SOURCE` is set;
- `NEXT_PUBLIC_AUTH_PROVIDER` is neither `oidc` nor `openshift`;
- `ADMIN_PASSWORD` or `USER_PASSWORD` is set;
- `OIDC_ROLE_CLAIM` or `OIDC_BEARER_AUDIENCE` is set;
- `LIBREDB_MCP_ENABLED` or `LIBREDB_AGENT_ENABLED` switches either on;
- in OIDC mode, `AUTH_SESSION_TTL_SECONDS` is unset, which keeps 86400, or above 900;
- `KUBERNETES_ACCESS_REVIEW_ADMIN_DEPLOYMENT` and `KUBERNETES_ACCESS_REVIEW_ADMIN_LIBREDBSTUDIO` are both unset or both set, or the one set is invalid;
- `KUBERNETES_ACCESS_REVIEW_SIGN_IN` or `KUBERNETES_ACCESS_REVIEW_CACHE_SECONDS` is invalid;
- in OIDC mode, `KUBERNETES_ACCESS_REVIEW_API_URL` is invalid, the token file cannot be read or is empty, or the CA file cannot be read or holds no certificate.

openshift sign-in mode refuses two more things, listed under [On OpenShift](#on-openshift-openshift-sign-in).

### Setting it up

| Variable | Meaning | Default |
|----------|---------|---------|
| `KUBERNETES_ACCESS_REVIEW` | `on`, `true` or `1` switches the review on | off |
| `KUBERNETES_ACCESS_REVIEW_API_URL` | The Kubernetes API server, https only | `https://kubernetes.default.svc` |
| `KUBERNETES_ACCESS_REVIEW_TOKEN_PATH` | The ServiceAccount token file, read again for every review | `/var/run/secrets/kubernetes.io/serviceaccount/token` |
| `KUBERNETES_ACCESS_REVIEW_CA_PATH` | The CA the API server's certificate must chain to, read again for every review | `/var/run/secrets/kubernetes.io/serviceaccount/ca.crt` |
| `KUBERNETES_ACCESS_REVIEW_CACHE_SECONDS` | How long an answer is kept, whole seconds from 0 to 60 | `30`, `15` in openshift sign-in mode |
| `KUBERNETES_ACCESS_REVIEW_ADMIN_DEPLOYMENT` | Studio's own Deployment as `<namespace>/<name>`, for a Helm install; exactly one of this and the next is required | none |
| `KUBERNETES_ACCESS_REVIEW_ADMIN_LIBREDBSTUDIO` | Studio's own LibreDBStudio resource as `<namespace>/<name>`, for an operator install | none |
| `KUBERNETES_ACCESS_REVIEW_SIGN_IN` | The review a person must pass to sign in, as `kubectl auth can-i` takes it | `list navlinks.ui.cattle.io` |

Studio authenticates its reviews with its pod's ServiceAccount token and uses that token for nothing else; the Kubernetes database provider never reads it.
The ServiceAccount needs one right, `create` on `subjectaccessreviews`:

```yaml
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRole
metadata:
  name: libredb-studio-access-review
rules:
  - apiGroups: ["authorization.k8s.io"]
    resources: ["subjectaccessreviews"]
    verbs: ["create"]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRoleBinding
metadata:
  name: libredb-studio-access-review
roleRef:
  apiGroup: rbac.authorization.k8s.io
  kind: ClusterRole
  name: libredb-studio-access-review
subjects:
  - kind: ServiceAccount
    name: libredb-studio
    namespace: libredb-studio
```

That right lets whoever holds the token ask what any person may do in the cluster, without doing it; a Studio admin, who can read the pod, can therefore probe permissions.
A pod that does not mount its ServiceAccount token can mount a short-lived one with a projected volume, and the cluster's CA beside it:

```yaml
volumes:
  - name: access-review
    projected:
      sources:
        - serviceAccountToken:
            path: token
            expirationSeconds: 3600
        - configMap:
            name: kube-root-ca.crt
            items:
              - key: ca.crt
                path: ca.crt
# mounted read-only at /var/run/secrets/libredb/access-review, with
#   KUBERNETES_ACCESS_REVIEW_TOKEN_PATH=/var/run/secrets/libredb/access-review/token
#   KUBERNETES_ACCESS_REVIEW_CA_PATH=/var/run/secrets/libredb/access-review/ca.crt
```

The kubelet rotates a projected token before it expires, and Studio reads the file again for every review.
Run one replica: the groups of each sign-in and the cached answers live in that replica's memory.
The Helm chart renders the ClusterRole, its binding, the projected volume and these variables from `accessReview` ([chart README](../charts/libredb-studio/README.md#rancher-mode-values)), and fails the render for every combination the boot checks above refuse.

---

### On OpenShift (openshift sign-in)

With `NEXT_PUBLIC_AUTH_PROVIDER=openshift` ([OPENSHIFT.md](./OPENSHIFT.md)) the review is always on, whatever `KUBERNETES_ACCESS_REVIEW` says, and it asks with the signed-in person's own token instead of Studio's ServiceAccount.

- A reviewed connection is listed and opened only when a SelfSubjectAccessReview made with the person's own OpenShift token allows `get` on its Secret.
  The answer is the cluster's own RBAC for that person, with the groups and bindings the cluster knows, so it equals `oc auth can-i get secret/<name> -n <namespace>` run as them.
  A cluster that grants `get` on Secrets to `system:authenticated` therefore shows those databases to everyone, as OpenShift would let everyone read the Secrets.
- The review names nothing of Studio's choosing about the person: no user, groups or scopes, only the five resource attributes.
  Studio's ServiceAccount needs no review rights in this mode, because a self review needs none.
- The token is read from the session's server-side record before every decision, cached or not, and an answer is kept per session and the uid of its user for `KUBERNETES_ACCESS_REVIEW_CACHE_SECONDS`, 15 by default in this mode, so two sessions never share an answer, a session handle reused for another user inherits none, and none outlives its session.
  It goes only to `OPENSHIFT_API_URL`, trusting `OPENSHIFT_API_CA_FILE` only, with no environment proxy and no redirect, and never into a log, a response, a URL, a cookie or storage.
- Every error, timeout, answer that is not 2xx, and answer that is malformed or does not echo the asked attributes denies.
  A `101` that switches the connection to another protocol denies at once as a network failure, and is never kept.
  A 403 means the token lacks `user:check-access`, which sign-in should have refused; it denies and is logged as an error.
- A 401 means the API server no longer takes the token, for example after it was deleted or expired: the session's record ends, the rest of that list is denied without a request, and the session signs in again from its next request, through the OpenShift login page.
  The request that met the 401 keeps the uniform answers, a row omitted or a 404, so it tells nothing about which ids exist.
- A Studio admin is whoever the review, made with their own token, allows to `update` Studio's Deployment or its LibreDBStudio resource ([Admin](#admin)).
  It is decided at sign-in and checked again, through the same cache, on every request of an admin session: once the right is removed, the next admin request after the cache lifetime answers `403 ADMIN_REQUIRED`, and a 401 signs the session out.
  A user session is never promoted mid-session; promotion takes a new sign-in.
  No group, claim, header, cookie field or password makes an admin.
  A demoted admin still loads the empty `/admin` page until the session ends, because the page is served from the session cookie; every data request behind it answers 403.
- `KUBERNETES_ACCESS_REVIEW_SIGN_IN` is optional and unset by default: OpenShift has no resource every intended Studio user holds, and every reviewed connection is reviewed per request anyway.
  When it is set, a sign-in its review does not allow, a failed review included, is refused with `openshift_no_access`.
- With `SEED_CACHE_TTL_MS` unset, an open tab refreshes the list every 10 seconds, so a removed RoleBinding leaves the list within about 25 seconds: the 15-second cache plus one refresh.
- MCP, the agent and password sign-in stay off, and the built-in sample is hidden unless `LIBREDB_EMBEDDED_SAMPLE` is exactly `true`, as with the review on in OIDC mode.

On top of the checks above, the server refuses to boot in this mode when `KUBERNETES_ACCESS_REVIEW` is set to `off`, `false` or `0` (empty counts as unset), or when `KUBERNETES_ACCESS_REVIEW_API_URL`, `KUBERNETES_ACCESS_REVIEW_TOKEN_PATH` or `KUBERNETES_ACCESS_REVIEW_CA_PATH` is set, because those configure the ServiceAccount review only.
The 900-second session bound does not apply: every gated request is reviewed with the live token, and the session lasts as openshift sign-in sets it.

Known limits:

- Within the cache lifetime a removed right still answers from the cache, and an open tab follows within that plus its list refresh.
- The first open of an existing reviewed id within one cache lifetime waits one review round trip, which an unknown id never does.
- An outage of the cluster's OAuth API makes the API server answer 401 for every token, so every Studio session signs in again after it recovers.
- API server load grows with people times reviewed connections, divided by the cache lifetime; one list runs at most 16 reviews at a time and Studio keeps at most 10,000 answers.
- Token records and answers live in one process's memory, so this mode runs one replica.

The `authorization.openshift.io/v1` SubjectAccessReview is not used.

In OIDC sign-in mode the ServiceAccount review refuses to run on OpenShift: before its first review, and again five minutes after the API server answered 404, it asks whether the API server serves `config.openshift.io/v1`, and on a cluster that does it denies every review, logged as an error that says to sign in with `NEXT_PUBLIC_AUTH_PROVIDER=openshift`, because there a SubjectAccessReview cannot assert the cluster's user name for an OIDC subject.

## Error Handling

| Scenario | Behavior |
|----------|----------|
| Config file not found at the default path | App runs normally, no seed connections. The warning is logged once for that path, and again only after the file has appeared and gone, so a short `SEED_CACHE_TTL_MS` does not repeat it on every re-read. |
| `SEED_CONFIG_PATH` set explicitly to a file that does not exist | App runs normally, no seed connections. The same once-per-path warning is logged, and the Seed sources card shows "Not found" with the path. |
| Config file unreadable (for example the path is a directory) | Endpoint returns a generic 500 with `reason: "seed-config-unreadable"`; the Seed sources card shows Failed with code `unreadable`. |
| `Failed to parse seed config at <path>: TAG_RESOLVE_FAILED at line L, column C` | A value YAML reads as a tag: it starts with `!`, or carries a tag such as `!!int` on text. Quote the value. Studio refuses the file as `unparseable` instead of loading the value as empty or as other text, and never prints the line; earlier versions loaded such a file with the value changed. |
| `connectionString` on a type whose provider does not read it | The whole file fails like any invalid config, and the error names the connection and the type ([The connection string refusal](#the-connection-string-refusal)). |
| A connection whose type is text shaped as a type id and names no provider this Studio has | That connection is listed as unavailable, with the reason, and every route that names it answers `400 PROVIDER_UNKNOWN`. The other connections load. ([A connection whose type this Studio has no provider for](#a-connection-whose-type-this-studio-has-no-provider-for)) |
| A connection whose type is missing, empty or not text, or text not shaped as a type id | The whole file fails like any invalid config, and the error names `connections.<n>.type` and lists every type id, without quoting the value. |
| Two connections with the same id in the seed file | The whole file fails like any invalid config, and the error names the repeated id, for example `connections.1.id: Connection id "pg" is declared more than once`. |
| Two operator sources declaring the same id | The whole list fails, and the error names the id and both origins. |
| Invalid YAML/JSON | `GET /api/connections/managed` returns a generic 500 with `reason: "seed-config-unreadable"` and logs the details server-side. `GET /api/admin/seed-sources` returns the parse message to an admin, and the Seed sources card shows it with code `unparseable`; a YAML error names its code and, where the parser has one, its line and column, and a JSON error says the file is not valid JSON; neither quotes a value. |
| Invalid config (Zod validation fails) | `GET /api/connections/managed` returns a generic 500 with `reason: "seed-config-unreadable"` and logs the validation errors server-side. `GET /api/admin/seed-sources` returns the validation message to an admin, and the Seed sources card shows it with code `invalid`; the message names the fields, never a value. |
| `mcp` that is not a boolean, or `mcp` in `defaults` | The whole file fails like any invalid config; every MCP tool answers that the connection configuration could not be read |
| `readOnly: true` on a connection whose type's write reach is `open`, on a connection whose effective `managed` is false, or `readOnly` in `defaults` | The whole file fails like any invalid config, and the error names the connection, the field and the reason |
| `readOnly: true` on a connection whose literal credential matches a default its type declares, or with no password where its type declares it accepts none | The whole file fails like any invalid config, and the error names the connection and `password`, never the value; a `${ENV}` or `${vault:...}` reference is checked once it resolves, and the connection is refused before anything is dialled |
| `mcp: true` on a Firestore, Modbus, NETCONF or Oxia connection | The whole file fails like any invalid config, and the error names `mcp` and the type, such as `oxia` or `netconf` |
| `mcp: true` on an OPC UA connection with no `agentReadRoots` | The whole file fails like any invalid config, and the error names `mcp` and says to add `agentReadRoots` |
| `mcp: true` on an S3 connection with no `agentUser` and `agentPassword` | The whole file fails like any invalid config, and the error names the connection, `mcp` and the type |
| `mcp: true` on an etcd connection whose `user` is `root` | The whole file fails like any invalid config, and the error names the connection and `user` |
| Unrecognized `version` | Endpoint returns 500. Future versions require code update. |
| `${ENV_VAR}` not defined | That connection is **skipped**. Others work normally. Error logged, and the Seed sources card lists the skip with the variable; the endpoint's record also names the field. |
| `${vault:...}` reference, Vault unreachable / path or key missing / token refused | The connection fails with an explicit error **when it is opened**. Listing connections is unaffected, and so is every other connection. |
| `${vault:...}` reference with no `#key`, or a v1-shaped path | Fails with an error naming the expected KV v2 shape. The value is never treated as a literal. |
| `${vault:...}` reference with `VAULT_ADDR` unset | Fails with a message naming the missing variable. |
| A value written as `${ENV_VAR}` or `${vault:...}` while `SEED_LITERAL_VALUES=true` | Used as written: no variable is read, the connection is not skipped and Vault is not asked, so a value that is not the real credential fails like any wrong credential when the connection is opened. |
| `SEED_LITERAL_VALUES` set to a value it does not recognize | References stay resolved, as with the mode off, and one warning per process names the value. |
| User role doesn't match any connection | Empty list returned. Normal behavior. |
| Seed connection not found at query time | 404 response. |
| User doesn't have access to seed connection | 403 response; with the Kubernetes access review on, the same 404 `CONNECTION_NOT_FOUND` as an unknown id ([Kubernetes access review](#kubernetes-access-review)). |
| `SEED_DISCOVERY_PATH` set and the export file missing | No discovered connections and discovery state `waiting`, while file seeds and samples are unaffected. |
| Export file unreadable, over 2 MiB, not JSON or not the expected shape | No discovered connections and state `error` with code `invalid_export`, whose message never quotes the file. |
| Export older than `SEED_DISCOVERY_MAX_AGE_MS` (the exporter stopped or was deleted) | Discovered connections withdrawn; state `stale`. |
| `SEED_KUBERNETES_DISCOVERY_PATH` set and the export file missing | No Kubernetes-discovered connections and state `waiting`, while every other source is unaffected. |
| Kubernetes export unreadable, over 1 MiB, not JSON or not the expected shape | No Kubernetes-discovered connections and state `error` with code `invalid_export`, whose message never quotes the file. |
| Kubernetes export older than `SEED_KUBERNETES_DISCOVERY_MAX_AGE_MS` | Kubernetes-discovered connections withdrawn; state `stale`. |
| The exporter reports a Docker error (socket, swarm, network, API) | The last good scan stays listed while it is fresh; state `error` with the exporter's code. |
| One discovered service maps to an invalid connection, or its id is taken by the seed file or by another discovered service | That service is skipped with a reason in the admin status; the others are listed. |
| An environment-matched candidate does not accept a TCP connection | Not listed and reported as skipped; listed on a later read once it accepts connections. |
| An app is named in "Apps to skip" (`DISCOVERY_EXCLUDE` of the exporter) | Never listed, and reported as skipped with the reason "listed in Apps to skip" while the export is fresh. |
| An unexpected exception inside the discovery source | No discovered connections and state `error` with code `discovery_failed`; file seeds and samples are unaffected. |

**Design principle:** a problem in the seed configuration fails the whole operator list, so a file read in part never lists a subset that looks complete.
A parse error, a schema error in any one connection, or two operator connections with one id make `GET /api/connections/managed` answer 500, and the Seed sources card shows the error.
The checks across the file, a repeated id and a `readOnly` or agent credential on an unmanaged connection, run once every connection's own fields are valid, so a field error in one connection can hide such a refusal of another until it is fixed.
A connection refused only by its engine's rules, a `readOnly` its engine does not enforce say, does not hide them.
There are two exceptions.
An undefined `${ENV_VAR}` skips only the connection that names it, and the card lists the skip.
A connection whose type has the shape of a type id and names no provider this Studio has is listed as unavailable and opened by no route, and the card lists it with the reason ([the shape](#a-connection-whose-type-this-studio-has-no-provider-for)).
A type that is absent, not text, or text of any other shape fails the whole list.
Discovered connections are validated one by one, and a bad one never fails the list.

---

## Security Model

### Credential Protection

- `managed: true` connections: credentials **never reach the client**. The API strips every field `src/lib/storage/secret-fields.ts` classifies as secret, which on a seed means `password`, `connectionString`, the Elasticsearch `apiKeyId` and `apiKeySecret` pair, `ssl.clientKey`, and each field a provider package's engine declares as secret or Studio's grant leaves secret. Certificates (`ssl.caCert`, `ssl.clientCert`) are public and still reach it. Server resolves credentials at query execution time.
- That covers what the API returns, not what an engine answers a statement with. A managed Redis seed that authenticates with `requirepass` answers `CONFIG GET requirepass` with the password, so give a managed seed a least-privilege credential, for Redis an ACL user without `+config`.
- Config file should be mounted **read-only** (`:ro` in Docker, `readOnly: true` in Kubernetes).
- Use `${ENV_VAR}` for the secrets of a file you write by hand.
  Plaintext passwords trigger a warning log.
- Read a file that a platform writes from data its users control with `SEED_LITERAL_VALUES=true`, so that no value in it is resolved from Studio's environment or from Vault ([Literal values written by a platform](#literal-values-written-by-a-platform)).

### Role Enforcement

- User role is extracted from the JWT session **server-side** — never from client headers or request params.
- Every database operation (query, schema, health check, etc.) goes through `resolveServedConnection()`, which verifies role access before returning credentials.
- Role check failures return 403 with no credential information.
- While `ALLOW_CUSTOM_CONNECTIONS` is off, `resolveServedConnection()` also refuses a connection supplied in the request with 403, so only seeds reach a provider (see [Custom Connections](#custom-connections)).

### Audit Trail

`resolveServedConnection()` (`src/lib/seed/resolve-connection.ts`) logs every seed-connection lookup through the structured logger:

- A successful resolution logs at `debug` level with `route`, `connectionId`, and `user`.
- A denied lookup (connection exists but the caller's role isn't in `roles`) logs at `warn` level with `route`, `connectionId`, `user`, and `role`, before the 403 is returned.

This is the standard application logger (`src/lib/logger.ts`), not a persisted audit-log entry — there is currently no dedicated `managed_connection` audit-ring-buffer event wired up for seed connections, despite that event type existing in `src/lib/audit.ts`'s `AuditEventType` union.

---

## Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `SEED_CONFIG_PATH` | `/app/config/seed-connections.yaml` | Path to config file |
| `SEED_CACHE_TTL_MS` | `60000` | Cache TTL in milliseconds |
| `ALLOW_CUSTOM_CONNECTIONS` | `true` | `false`, `0`, `off` or `no` refuses every connection that is not a seed, and so does any unrecognised value; see [Custom Connections](#custom-connections) |
| `SEED_LITERAL_VALUES` | unset | `true`, `1`, `on` or `yes` (trimmed, any case) reads every seed value as written: no `${ENV_VAR}` or `${vault:...}` reference is resolved and the plaintext-password warning is not logged, and a keyless BigQuery or Firestore row never uses the server's own Google identity. `false`, `0`, `off`, `no` or empty keep references resolved, and so does any other value, with one warning ([Literal values written by a platform](#literal-values-written-by-a-platform)) |
| `SEED_DISCOVERY_PATH` | unset (off) | Path of the discovery export file inside the Studio container; see [Platform discovery (CapRover)](#platform-discovery-caprover) |
| `SEED_DISCOVERY_MAX_AGE_MS` | `60000` | Age of the export's `generatedAt` after which discovered connections are withdrawn; keep it well above the exporter's `DISCOVERY_INTERVAL_MS` (10000 by default) |
| `SEED_KUBERNETES_DISCOVERY_PATH` | unset (off) | Path of the Kubernetes discovery export file, the `export.json` of the mounted export Secret; see [Platform discovery (Kubernetes)](#platform-discovery-kubernetes) |
| `SEED_KUBERNETES_DISCOVERY_MAX_AGE_MS` | `180000` | Age of the Kubernetes export's `generatedAt` after which its connections are withdrawn; keep it above the exporter's `KUBERNETES_DISCOVERY_INTERVAL_MS` (30000 by default) plus 90000 |
| `SEED_KUBERNETES_DISCOVERY_CLUSTER_DOMAIN` | `cluster.local` | The cluster's DNS domain, which every Kubernetes-discovered host ends in, read by the Studio server and not by the exporter; see [The discovery contract](#the-discovery-contract) |
| `NEXT_PUBLIC_MANAGED_REFRESH_FLOOR_MS` | `5000` | Shortest interval of an open tab's managed-list refresh, inlined at build time, so it only affects source builds and tests, not packaged artifacts |

The `VAULT_*` variables that back `${vault:...}` references are listed under [Vault Environment Variables](#vault-environment-variables).
The exporter's own variables (`DISCOVERY_*` and `DOCKER_SOCKET`) are read by `docker/discover.mjs` only, never by the Studio server, and are listed in `.env.example`.
The Kubernetes exporter's (`KUBERNETES_DISCOVERY_*`) are read by `docker/discover-kubernetes.mjs` only, and are listed there too.
`NEXT_PUBLIC_MANAGED_REFRESH_FLOOR_MS` is inlined at build time like `NEXT_PUBLIC_MANAGED_POLL_MS` (see [Built-in Sample Connections](#built-in-sample-connections)), so it is not in `.env.example` and setting it on a running container has no effect.

These are unrelated to the built-in sample connections described below, which use their own `<ENGINE>_EMBEDDED_SAMPLE` switches, their `_PATH` overrides and `SEED_ASSETS_DIR`.

---

## Built-in Sample Connections

Standalone deployments also get two built-in sample connections.
None of this has any effect when embedded in libredb-platform: it is not part of the published `@libredb/studio` package surface.
A sample's facts come from one of two places: a row of the table `SAMPLES` in `src/lib/seed/samples.ts`, for an engine whose provider has not moved into its provider package, or the `sample` member of the manifest of a provider package Studio's distribution bundles ([A sample a provider package declares](#a-sample-a-provider-package-declares)).
The samples are listed in the order `distribution/sample-order.json` states; a sample whose engine it does not list follows the listed ones.
The first sample below is declared by SQLite's provider package, and the second is a row of the table:

- **Sample (Employees)**, a SQLite database: the employees sample from [bytebase/employee-sample-database](https://github.com/bytebase/employee-sample-database) `dataset_small`, originally [datacharmer/test_db](https://github.com/datacharmer/test_db) (see `sample/ATTRIBUTION.md` in the package), copied to `<data dir>/sample-employees.db`.
- **Sample (LibreDB)**, a LibreDB database with a `users` table, an `articles` document collection and two key-value entries, one per LibreDB lens, copied to `<data dir>/sample.libredb`.

The SQLite sample is listed first, because a client with no saved active connection opens the first one listed, and the SQLite sample offers every agent workflow.
An operator's own seed connections are listed before both.

### How a sample is created

Each sample of the table is a committed file in the seed assets directory, `SEED_ASSETS_DIR`; a sample a provider package declares is read from the package's admitted artifact instead ([A sample a provider package declares](#a-sample-a-provider-package-declares)).
Every launcher sets it to the `seed-assets` directory its payload ships beside `server.js`, and in a source checkout `bun dev` and `bun start` set it to the checkout's own ([DISTRIBUTION.md](DISTRIBUTION.md#built-in-sample-assets)).
The server never takes it from its working directory: with `SEED_ASSETS_DIR` unset or blank, an enabled, admitted sample whose file is not at its target yet is listed unavailable as `asset-directory-unset`, and one whose file is already there is listed as usual.
Each file is the output of a committed script, held by a test that reruns it, and the sample table or the package's manifest pins its size and SHA-256 digest; `seed-assets/README.md` lists the table's.
At boot, `src/lib/seed/sample-copy.ts` copies each enabled sample's file into the data directory and opens no database:

- a target that already exists is never touched, so a user's edits survive every restart;
- the asset's size is checked before a byte is written, and its bytes are hashed while they are copied into a temporary file beside the target, opened exclusively under a name of this copy's own (`<target>.<pid>.<random UUID>.seeding`), so two copies never share one, not even two replicas that each run the server as pid 1 on one shared volume;
- a file that is not the pinned one is refused, and nothing is published;
- the temporary file is flushed to disk after its last write and renamed onto the target, so a published sample is always complete;
- a temporary file that a crashed copy left behind is never touched, and stays until it is removed by hand.

Both copies are asynchronous: boot never waits for them.
While a copy is in flight, `GET /api/connections/managed` lists the sample's seed id in `pendingSeeds`, and the client polls (1s, max 30 attempts; the interval constant is inlined at build time, so `NEXT_PUBLIC_MANAGED_POLL_MS` only affects source builds and tests, not packaged artifacts) so the connection appears without a page refresh.
The SQLite sample is committed in WAL journal mode, so the first opens of a fresh sample, made by several requests at once, have no journal switch to race ([`packages/provider-sqlite/docs/sqlite.md`, The built-in sample](../packages/provider-sqlite/docs/sqlite.md#the-built-in-sample)).

### A sample a provider package declares

A provider package states its engine's sample as data, the engine's optional `sample` member in its manifest: the listed `name`, the copy's `fileName`, the `asset` path inside the package's artifact, its `sha256` digest and its size in `bytes`.
Studio reads it only from a package its own distribution bundles, one of its bundled providers directory, never from a package of the operator's providers directory.
The schema refuses an `asset` or a `fileName` that leaves its directory, by member and never by value, and a sample on an engine that does not open a local file by its `database` field; such a manifest is refused like any other, so its package is refused.

The member names no variable, role, seed id or order:

- the seed id is `<engine id>-embedded-sample`, so the connection id is `seed:<engine id>-embedded-sample`;
- the switch is `<ENGINE>_EMBEDDED_SAMPLE` and the path override `<ENGINE>_EMBEDDED_SAMPLE_PATH`, `<ENGINE>` being the engine id in upper case;
- the roles follow Studio's grant of the engine's denied file-access refusal, as a row's do: `["admin"]` where the engine refuses a handle under a denied file-access posture, `["*"]` otherwise;
- the order is `distribution/sample-order.json`'s.

The table's rows follow the same naming rule, so both samples below keep their names.
The copy is the one described above, read from the package's admitted artifact instead of the seed assets directory: the asset must be a regular file there, not a link, and its real path must lie inside the artifact, or it is listed unavailable as `asset-missing`.
A defect of the sample (a missing asset, other bytes or a refused target) refuses the sample alone; its package still serves its engine.

An engine `distribution/sample-order.json` lists whose provider package boot refused is listed unavailable as `provider-refused` to administrators, named `Sample (<engine id>)`, since Studio reads nothing of a refused package's manifest.
Its switch, governance and `LIBREDB_ENABLED_PROVIDERS` turn it off as they turn any sample off.

### Who sees a sample

`getManagedConnections()` appends each sample boot admitted to the managed-connections list once its file exists (`managed: false`); whether the file exists is checked on every request.
A sample whose file was in place and is then removed, or whose path the server can no longer check, is listed unavailable as `target-lost` from that request on, and logged once ([A sample that could not be created](#a-sample-that-could-not-be-created)); it is listed again once its file is back.
The SQLite sample is offered only to administrators (`roles: ["admin"]`), because its engine cannot confine statement-level file access; the LibreDB sample is offered to all roles (`roles: ["*"]`).
Both behave like other unmanaged seeds: editable, and if deleted they go to the dismissed list rather than reappearing.
Neither sample is ever visible to an MCP client, because neither carries `mcp: true`.

One rule decides whether a sample is on, for both:

- In [governance mode](#governance-mode) no sample is created or listed, whatever its switch says, and the boot check refuses every `<ENGINE>_EMBEDDED_SAMPLE` variable set to anything but `false`.
- A sample is neither created nor listed when `LIBREDB_ENABLED_PROVIDERS` is set and does not name its engine, or holds a value the provider factory refuses as a whole, since no open of it could then succeed.
- Otherwise its switch decides: only the exact value `false` turns it off.
- With the [Kubernetes access review](#kubernetes-access-review) on, the LibreDB sample is off unless `LIBREDB_EMBEDDED_SAMPLE` is exactly `true`: it is offered to all roles and names no Secret, so no review gates it, and an operator who wants every signed-in person to see it opts in.
  The SQLite sample keeps its own default there, because it is offered only to administrators, and with the review on only the review makes an administrator.

The server applies this rule, and decides each sample's path and whether it is admitted, once, at boot, and keeps that decision until it stops.
A change to any of these variables, or to a `_PATH` override, takes effect at the next restart.

### A sample that could not be created

A sample whose copy fails, or whose target is refused, is logged once as the warning `Embedded sample unavailable` with its reason, the target path and the directory its asset is read from, the seed assets directory (`null` when `SEED_ASSETS_DIR` is unset or blank) or its provider package's artifact, and boot continues.
A sample whose provider package was refused is logged once the same way, with its refusal codes.
So is a sample whose file a request finds lost after boot.
`GET /api/connections/managed` then answers it in `unavailableSamples`, for the roles the sample is offered to, with one of these reasons and a sentence that names no path:

| Reason | What happened |
|--------|---------------|
| `asset-directory-unset` | `SEED_ASSETS_DIR` is unset or blank, so the server has no seed assets directory to copy the sample from; it never uses its working directory instead |
| `asset-missing` | The sample's file is not in the seed assets directory, or, for a sample a provider package declares, not in its package's artifact, or is a link there or leads out of it |
| `asset-unreadable` | The sample's file in the seed assets directory or in its provider package could not be read; the sentence names the error code, such as `EACCES` or `EIO` |
| `digest-mismatch` | The file in the seed assets directory is not the one this release ships, or the file in its provider package is not the one its manifest declares |
| `copy-failed` | The copy into the data directory failed; the sentence names the error code, such as `EACCES` or `ENOSPC` |
| `copy-defect` | The copy failed with an error the copy does not know, a defect, which the server log shows again as an unhandled rejection |
| `target-unreadable` | The sample's path could not be checked before any copy; the sentence names the error code, such as `EACCES`, `ENOTDIR` or `ELOOP` |
| `target-reserved` | The sample's path, or one of its sidecar files, names one of the server's own storage files, in any letter case or Unicode normalization form |
| `target-conflict` | The sample's path is another sample's, or differs from it only in letter case or Unicode normalization form, so only the first one is created |
| `target-lost` | The sample's file was in place, and a later request could not find it or check its path; the sentence names the error code, such as `ENOENT` or `EACCES` |
| `provider-refused` | The provider package of an engine `distribution/sample-order.json` lists was refused when the server started; the sentence names the refusal codes, offered to administrators only |

The sidebar shows each one as a row with the Unavailable marker, whose title is the sentence, and no action.
It is never a connection: no picker, route or MCP tool can reach a sample that has no file.

This is separate from the `SEED_CONFIG_PATH` file and needs no config of its own:

| Variable | Default | Description |
|----------|---------|-------------|
| `LIBREDB_EMBEDDED_SAMPLE` | `true`, or `false` with the access review on | Set to `false` (exact match) to disable the LibreDB sample; with `KUBERNETES_ACCESS_REVIEW` on, only `true` (exact match) enables it |
| `LIBREDB_EMBEDDED_SAMPLE_PATH` | `<data dir>/sample.libredb` | Override the LibreDB sample file's location |
| `SQLITE_EMBEDDED_SAMPLE` | `true` | Set to `false` (exact match) to disable the SQLite sample |
| `SQLITE_EMBEDDED_SAMPLE_PATH` | `<data dir>/sample-employees.db` | Override the SQLite sample file's location |
| `SEED_ASSETS_DIR` | None: every launcher sets it to its payload's `seed-assets`, and `bun dev` and `bun start` to the checkout's ([DISTRIBUTION.md](DISTRIBUTION.md#built-in-sample-assets)) | The directory the table's samples are copied from; a relative value is resolved against the working directory. Unset or blank, a sample not yet copied is listed unavailable as `asset-directory-unset`, and the working directory is never used instead |

A sample a provider package declares is switched and placed by the same two variables of its own engine, `<ENGINE>_EMBEDDED_SAMPLE` and `<ENGINE>_EMBEDDED_SAMPLE_PATH`, and copied from its package, never from `SEED_ASSETS_DIR`.
The launcher resolves a relative value of every variable of the `_EMBEDDED_SAMPLE_PATH` form against the directory it was run from.

`SEED_ASSETS_DIR` replaces `SQLITE_EMBEDDED_SAMPLE_TEMPLATE`, which is no longer read.

---

## Troubleshooting

### Connections don't appear after login

1. Check if the config file exists at `SEED_CONFIG_PATH`
2. Check server logs for `Seed config file not found` warning.
   Studio logs it once per path per process, at the first look, and again only after the file has appeared and gone, so a long-running instance may not show it among its recent log lines.
3. Verify the YAML is valid: `cat seed-connections.yaml | python3 -c "import yaml,sys; yaml.safe_load(sys.stdin)"`
4. Check if `${ENV_VAR}` values are set: connections with unresolvable vars are skipped
5. `${vault:...}` references do not stop a connection appearing, but opening it fails with the Vault error. Check `VAULT_ADDR`, that the path is the KV v2 shape (`<mount>/data/<name>`) and that the token has a read policy on it. See [Secret Rotation](#secret-rotation) for how long a cached value can outlive a change in Vault.

### A connection shows Unavailable

Its type names no provider this Studio has: the seed file names an engine of a newer Studio, or one not installed here, or the type is misspelled.
Hover the marker, or read the Seed sources card on the admin Overview, for the type it names.
Correct the type, or run a Studio that has the provider; until then no route opens the connection, and the file's other connections work as usual.

### A sample shows Unavailable

The built-in sample could not be created at boot, or its file was lost after boot ([A sample that could not be created](#a-sample-that-could-not-be-created)).
Hover the marker for the reason, and find the warning `Embedded sample unavailable` in the server log, which names the path:

- `asset-directory-unset`: the server was started with `SEED_ASSETS_DIR` unset or blank, so it has no seed assets directory, and it never uses its working directory instead.
  Start it through its launcher, which sets it ([DISTRIBUTION.md](DISTRIBUTION.md#built-in-sample-assets)); when you start `server.js` yourself, set `SEED_ASSETS_DIR` to the `seed-assets` directory beside it, then restart.
- `asset-missing`: the seed assets directory does not hold the sample's file.
  Point `SEED_ASSETS_DIR` at the `seed-assets` directory of this release, then restart.
- `asset-unreadable`: the server could not read the sample's file in the seed assets directory.
  Give the server read access to `SEED_ASSETS_DIR` and the files in it (`EACCES`), or check the volume it is on (`EIO`), then restart.
- `digest-mismatch`: the file there is not this release's.
  Use the `seed-assets` directory of the same release as the server; never edit the files in it.
- `copy-failed`: the data directory could not take the copy.
  Give the server write access to it (`EACCES`, `EROFS`) or free space (`ENOSPC`), then restart.
- `copy-defect`: the copy met an error it does not know, which is a defect in Studio, not in your setup.
  The server log shows it as an unhandled rejection with its stack; report it with that log, and restart to try the copy again.
- `target-unreadable`: the server could not check the sample's path.
  A `_PATH` override, or the data directory, names a directory the server cannot search (`EACCES`), a path through a regular file (`ENOTDIR`) or a symlink loop (`ELOOP`); correct it, then restart.
  On Windows a path through a regular file reads as absent, so it is not refused here: its copy fails instead, as `copy-failed` with `EEXIST`.
- `target-reserved`: a `_PATH` override names the storage database, a sidecar of it or the bootstrap credentials file, in any letter case or Unicode normalization form.
  Point it elsewhere.
- `target-conflict`: a `_PATH` override names another sample's file, its default one included, or a sidecar of it.
  Two paths that differ only in letter case conflict on every OS, because on macOS and Windows they name one file.
  Two paths that differ only in Unicode normalization form, such as a precomposed `ü` against a `u` followed by a combining diaeresis (NFC against NFD), conflict on every OS too, because on macOS they name one file.
  Give each sample its own.
- `target-lost`: the sample's file was in place, and a later request could not find it (`ENOENT`) or could not check its path (`EACCES`, `ENOTDIR`).
  Give the server back access to the path, or restart it, which copies a removed sample again when `SEED_ASSETS_DIR` is set; without it the sample is listed as `asset-directory-unset`.
- `provider-refused`: the provider package of the sample's engine was refused at boot, and the sentence names the refusal codes.
  Find the package's refusal in the server log, correct or reinstall it, then restart.
- `asset-missing`, `asset-unreadable` or `digest-mismatch` on a sample a provider package declares: its package's artifact does not hold the file its manifest declares, holds a link there, or holds other bytes.
  Reinstall Studio, or rebuild its payload, so the bundled providers directory is the one this release ships.

A restart retries the copy and reads the variables again; a sample whose file exists is never copied again.

### "Access denied" error when querying

The user's role doesn't match the connection's `roles` array. Check:
- User JWT role: login as admin vs user
- Connection `roles` field in config

### Credentials not updating after config change

- `managed: true`: Wait for TTL to expire (default 60s), or restart the app
- `managed: false`: The user has a local copy that never re-syncs from the config. Deleting it from the sidebar does not bring back the updated version either — it only marks the seed as dismissed (see [Dismissed Seeds](#dismissed-seeds)). To pick up new credentials, the user must delete their local copy from the `libredb_connections` entry in localStorage **and** remove the matching seed ID from `libredb_dismissed_seeds`, then reload.

### Two identical connections in sidebar

Clear browser localStorage (`libredb_connections` key) and refresh. This can happen if a connection was persisted before being marked as managed.

### A deleted seed connection won't come back

This is expected: deleting a `managed: false` connection adds its seed ID to `libredb_dismissed_seeds` in localStorage, and it is intentionally excluded from re-import on every subsequent load (see [Dismissed Seeds](#dismissed-seeds)). Remove the ID from that key (or clear it) to let the connection be re-imported.

### Discovered CapRover databases don't appear

1. Sign in as the admin: discovered connections are never listed for the standard user.
2. Open the admin Overview page and read the discovery status.
   There is no card at all while `SEED_DISCOVERY_PATH` is unset or for a user who is not an admin, so an install where discovery was added by hand and the variable was forgotten has no status to read: set it on the Studio app first.
   The card's badge reads Running for `ok`, Waiting for `waiting`, Stale for `stale` and Failed for `error`, and the steps below use the state names.
3. `waiting`: the export file does not exist yet.
   Check that the `-discovery` app is running, and on a cluster that it runs on the same node as Studio.
   If the exporter's log says `refusing to start: /app/discovery is owned by uid 0, not by this process (uid 1001)`, it was started through the image entrypoint, which a Compose `command:` alone does: set `entrypoint:` as in the fragment under [The exporter](#the-exporter).
4. `error` with `socket_unavailable`: the exporter cannot open the Docker socket.
   It must run as root with `/var/run/docker.sock` mounted.
5. `error` with `swarm_unavailable`: the exporter runs on a worker node, and so does Studio, because it reads that node's volume.
   Pin both apps to the same manager node under **App Configs**.
6. `error` with `network_not_found`: no Docker network has exactly the name `DISCOVERY_NETWORK` gives, or the exporter runs where that network does not exist, for example outside a swarm.
   Check the variable against `docker network ls` on the manager; CapRover's own network is `captain-overlay-network`.
7. `error` with one of these codes:
   - `invalid_export`: Studio refused the file at `SEED_DISCOVERY_PATH`, and the message says why: over 2 MiB, unreadable (the reason follows in parentheses), not JSON, or the first field that does not match the export's shape.
     Check that `SEED_DISCOVERY_PATH` is the exporter's `DISCOVERY_OUTPUT`, and for `EACCES` that `DISCOVERY_FILE_UID` is the user Studio runs as, because the file is mode 0600.
     A field that does not match can also mean that the exporter runs a newer image than Studio: deploy the same version to both.
     Studio also logs the reason as a `Discovery source error` warning when it appears or changes.
   - `docker_error`: a Docker failure no other code covers, such as an HTTP status other than 400 and 503, and the message is the daemon's own text when it sent one.
     The `-discovery` app's log repeats it.
   - `api_version`: Docker answered HTTP 400, which the exporter reads as an Engine API version the daemon does not serve.
     The exporter asks for v1.44, as CapRover does, so check that the Docker on the manager serves it.
   - `limit_exceeded`: the exporter hit one of its bounds, and its message says which: more than 500 services on the network, an export over 2 MiB, or a Docker answer over 16 MiB.
     For the first two it still exports the services that fit, in name order, so the databases after the cut are missing; an app named in `DISCOVERY_EXCLUDE` is not counted among the 500.
8. `stale`: the exporter stopped writing.
   Check its logs and restart it.
   The state also becomes `stale` while the exporter still runs, once its scans have kept failing for longer than `SEED_DISCOVERY_MAX_AGE_MS` since the last good one.
   The card then shows the exporter's error, so the cause is in steps 4 to 7.
9. A database in the skipped list carries its reason: a missing required variable, a host name Studio refuses, a connection the seed schema refuses ("the connection is not valid" followed by the field and its issue code, for example id (too_big) when a hand-made service's name is over 55 characters, too long for the 64-character id), an id the seed file already uses ("id taken by the seed file"), an id another discovered service already took ("id taken by another discovered service"), or no answer to the probe for an image CapRover built.
10. An app named in "Apps to skip" (`DISCOVERY_EXCLUDE` of the `-discovery` app) is in the skipped list with the reason "listed in Apps to skip", and the exporter writes nothing about it but its name.
   To connect it after all, remove it from `DISCOVERY_EXCLUDE` under the `-discovery` app's **App Configs** and save.
11. A database whose image is neither in the [detection table](#engine-detection) nor built by CapRover is not recognised: add it as a seed connection or by hand.

### Discovered Kubernetes databases don't appear

1. With the Kubernetes access review off, sign in as the admin; with it on, sign in as a person the cluster lets `get` the database's credential Secret, which `kubectl auth can-i get secret/<name>-app -n <namespace> --as <user>` answers.
2. Open the admin Overview page and read the Kubernetes discovery card; there is none while `SEED_KUBERNETES_DISCOVERY_PATH` is unset.
3. `waiting`: the export file does not exist yet.
   Check that Studio mounts the export Secret where `SEED_KUBERNETES_DISCOVERY_PATH` points, and that the exporter's log says `scan ok`.
4. `stale`: the exporter stopped writing, or its writes fail, and its log says `write failed` with the reason, such as an export Secret that does not exist or a Role without `update` on it.
5. A namespace with `forbidden`: the exporter's ServiceAccount may not `list` `clusters.postgresql.cnpg.io` there; with `crd_missing`, CloudNativePG is not installed; with `limit_exceeded`, its Clusters are too large or too many to list, and the message says which.
6. A database in the skipped list carries its reason: a credential Secret that does not exist, that the exporter may not read, or that does not belong to its Cluster, a field the Secret lacks, or an id the seed file already uses.

---

## Architecture

```
seed-connections.yaml (SEED_CONFIG_PATH)
        │
  ┌─────▼──────────────┐
  │ Operator sources    │  sources/file.ts: read + YAML/JSON parse + Zod validate + its own defaults
  └─────┬──────────────┘
        │
  ┌─────▼──────────────┐
  │ OperatorLoader      │  Fixed order + id collisions + ${ENV_VAR} → process.env (CredentialResolver)
  │                     │  + recorded skips + TTL cache + status for GET /api/admin/seed-sources
  └─────┬──────────────┘
        │
  ┌─────▼──────────────┐
  │ ConnectionFilter    │  Role filter → ManagedConnection[]; defines mergeDefaults, which the sources apply
  └─────┬──────────────┘
        │         ┌───────────────────────────────────────┐
        ├─────────┤ Platform discovery (discovery-*.ts,    │  Appended after the file seeds when
        │         │ reads SEED_DISCOVERY_PATH)             │  it is set; admin role only, literal
        │         └───────────────────────────────────────┘
        │         ┌───────────────────────────────────────┐
        ├─────────┤ Kubernetes discovery (kubernetes-      │  Appended after CapRover when it is
        │         │ discovery-*.ts, reads                  │  set; set apart for the access review
        │         │ SEED_KUBERNETES_DISCOVERY_PATH)        │  under a reserved role while it is on,
        │         │                                        │  else admin; literal, Secret marker
        │         └───────────────────────────────────────┘
        │         ┌───────────────────────────────────────┐
        ├─────────┤ Built-in samples (samples.ts, copied   │  Appended if boot admitted it and
        │         │ at boot by sample-copy.ts)             │  its file exists on this request
        │         └───────────────────────────────────────┘
  ┌─────▼───────────────────────┐
  │ GET /api/connections/managed │  Auth + strip credentials for managed:true
  └─────┬───────────────────────┘                          ${vault:...} stays unresolved here
        │
  ┌─────▼────────────────────┐
  │ useConnectionManager     │  Merge managed + user connections
  └─────┬────────────────────┘
        │
  ┌─────▼────────────────────────────────────┐
  │ resolveServedConnection() (all routes)   │  seed: prefix → server-side credential resolution
  └─────┬────────────────────────────────────┘  a literal connection (discovered, or a file seed with SEED_LITERAL_VALUES on) skips Vault
        │
  ┌─────▼────────────────────┐
  │ VaultClient (lazy)       │  ${vault:...} → KV v2 read + per-path TTL cache
  └──────────────────────────┘
```

**Module:** `src/lib/seed/` (22 files)

| File | Responsibility |
|------|---------------|
| `types.ts` | Zod schemas + TypeScript types |
| `operator-loader.ts` | Reads the operator sources in order: id collisions, `${ENV_VAR}` resolution with recorded skips, the TTL cache, one read at a time, and the status the admin card shows |
| `sources/types.ts` | The operator source contract: entries, skips, notes, reports and `OperatorSourceError` |
| `sources/config-text.ts` | Parse and validate one seed config text, naming its origin in every message, and merge its own `defaults` |
| `sources/file.ts` | The `SEED_CONFIG_PATH` source |
| `sources/registry.ts` | The enabled operator sources, in their fixed order |
| `credential-resolver.ts` | `${ENV_VAR}` resolution (eager) + `${vault:...}` resolution (lazy, per connection) |
| `vault-client.ts` | HashiCorp Vault KV v2 reads: env config, Kubernetes auth, per-path TTL cache |
| `connection-filter.ts` | Role filter, and `mergeDefaults`, which each operator source applies to its own connections (`sources/config-text.ts`) |
| `resolve-connection.ts` | Shared utility for all API routes |
| `samples.ts` | The built-in samples: the `SAMPLES` table, the samples bundled provider packages declare, the sample order, enablement, targets and their admission, the seed assets directory, the seed state and `startSampleSeeding()` |
| `sample-names.ts` | The naming rule of a sample's seed id and its two variables, from its engine id |
| `sample-order.ts` | The reader of `distribution/sample-order.json`, the order samples are listed in |
| `sample-copy.ts` | The verified copy of one pinned sample asset to its target |
| `index.ts` | Public API: `getManagedConnections()`, `getSeedListing()`, `getPendingSeeds()`, `getUnavailableSamples()`, `getSeedConnectionByIdUnfiltered()` and `resetCache()` |
| `roles.ts` | `seedRolesOf()`: the session's role and the claim roles that carry `OIDC_ROLE_PREFIX`, which seed roles are matched against; `KUBERNETES_REVIEWED_ROLE`, the role reserved for Kubernetes-discovered connections while the access review is on, which the role filter never selects |
| `discovery-export.ts` | Zod schema and parser of the platform discovery export file, with its 2 MiB cap |
| `discovery-fingerprint.ts` | Image repository parsing, engine detection and credential mapping of discovered services |
| `discovery-probe.ts` | TCP probe for environment-matched candidates: 1 s timeout, 30 s positive cache, 16 at a time |
| `discovery-source.ts` | What every platform discovery source shares: the bounded file read, the cache, freshness and staleness, the states and the change log |
| `discovery-loader.ts` | The CapRover discovery source: mapping, probe, admin status |
| `kubernetes-discovery-export.ts` | Zod schema and parser of the Kubernetes discovery export (format version 2, one schema per kind), with its 1 MiB cap |
| `kubernetes-discovery-contract.ts` | The contract table (CloudNativePG, EDB Postgres for Kubernetes, Crunchy PGO, MongoDB Community), the 32-hex connection id rule and the mapping of an exported row to a seed connection |
| `kubernetes-discovery-loader.ts` | The Kubernetes discovery source: mapping, id collisions (both rows left out), admin status |

The exporters, `docker/discover.mjs` and `docker/discover-kubernetes.mjs`, live outside `src/`: they ship in the container images only, and Studio never imports them.
