# Agent Runtime — LibreDB Studio

The agent runtime drives one **read-only database investigation**: a user states an objective, a
model drafts SQL against the connected database, repairs statements that fail, and composes a report
whose claims cite the results they came from.

Three properties frame everything below, and each of them is load-bearing rather than aspirational:

- **It appears only where it can actually run.** Availability is *derived*, not read off a flag: the
  agent exists when a model is configured through the existing `LLM_*` settings **and** the durable
  ledger has a writable path. Configuring a model is the opt-in, so a deployment that never sets a key
  never sees an agent, and one that does is never offered a Start that must fail — the discovery probe
  reports which condition is missing instead. `LIBREDB_AGENT_ENABLED=false` remains the explicit
  off-switch. With the agent unavailable no rail renders, no agent route opens a run, and the browser
  makes no agent request beyond the one-line discovery probe. What is *not* claimed: the rail's own
  components, the two hydration modules imported beside them, and the frozen policy constants they read
  are statically imported, so they sit in the standalone bundle either way. No agent **runtime**
  module — the ledger, the run service, the tool layer, the model adapter — is reachable from a browser
  at all.
- **It is standalone-only.** The embedded `@libredb/studio` package carries no agent surface, no
  agent type and none of the runtime's dependencies. See
  [Package boundary](#package-boundary).
- **It can only read.** Every database reach goes through the agent's own audited operation pipeline,
  `executeAuditedOperation()` ([`execution.ts`](../src/lib/db/operations/execution.ts)), under a
  read-only execution profile and the agent's own frozen execution policy. The agent cannot exceed what that policy
  already allows, and it has no second path to a driver. The pipeline is **not** shared with the
  rest of the application: `executeAgentOperation()`
  ([`tools.ts`](../src/lib/agent/tools.ts)) is its only production call site, and the editor's
  `/api/db/query` reaches the provider directly in `POST()`
  ([`query/route.ts`](../src/app/api/db/query/route.ts)).
- **Agent mode requires PostgreSQL, SQLite, DuckDB, SQL Server, MySQL, Kubernetes, MongoDB, ClickHouse, libSQL, InfluxDB 3 (SQL), Elasticsearch, OpenSearch, Oracle, Db2 LUW, Apache Cassandra, Couchbase, Apache Druid, LibreDB, InfluxDB (InfluxQL), Weaviate, Qdrant, Neo4j, Milvus, Redis, etcd, Oxia, RabbitMQ, Apache Kafka, S3-compatible object storage, Firestore, SNMP, NETCONF, Modbus, Prometheus, OPC UA, MTConnect, MQTT, Sparkplug B or Trino, except the `operations` workflow, which runs on every engine that offers agent mode a curated reading.**
  They are the only providers implementing `queryReadOnly`:
  [`postgres.ts`](../src/lib/db/providers/sql/postgres.ts),
  [`provider-sqlite/src/provider.ts`](../packages/provider-sqlite/src/provider.ts),
  [`duckdb/index.ts`](../src/lib/db/providers/sql/duckdb/index.ts),
  [`mssql.ts`](../src/lib/db/providers/sql/mssql.ts),
  [`mysql.ts`](../src/lib/db/providers/sql/mysql.ts),
  [`kubernetes/index.ts`](../src/lib/db/providers/platform/kubernetes/index.ts),
  [`mongodb/index.ts`](../src/lib/db/providers/document/mongodb/index.ts),
  [`provider-clickhouse/src/provider.ts`](../packages/provider-clickhouse/src/provider.ts),
  [`provider-libsql/src/provider.ts`](../packages/provider-libsql/src/provider.ts),
  [`influxdb/sql-provider.ts`](../src/lib/db/providers/timeseries/influxdb/sql-provider.ts),
  [`search/index.ts`](../src/lib/db/providers/sql/search/index.ts),
  [`oracle/index.ts`](../src/lib/db/providers/sql/oracle/index.ts),
  [`db2/index.ts`](../src/lib/db/providers/sql/db2/index.ts),
  [`cassandra/index.ts`](../src/lib/db/providers/sql/cassandra/index.ts),
  [`couchbase/index.ts`](../src/lib/db/providers/document/couchbase/index.ts),
  [`druid/index.ts`](../src/lib/db/providers/sql/druid/index.ts),
  [`libredb.ts`](../src/lib/db/providers/embedded/libredb.ts),
  [`influxdb/influxql-provider.ts`](../src/lib/db/providers/timeseries/influxdb/influxql-provider.ts),
  [`provider-weaviate/src/provider.ts`](../packages/provider-weaviate/src/provider.ts),
  [`provider-qdrant/src/provider.ts`](../packages/provider-qdrant/src/provider.ts),
  [`neo4j/index.ts`](../src/lib/db/providers/graph/neo4j/index.ts),
  [`provider-milvus/src/provider.ts`](../packages/provider-milvus/src/provider.ts),
  [`redis.ts`](../src/lib/db/providers/keyvalue/redis.ts),
  [`etcd/index.ts`](../src/lib/db/providers/keyvalue/etcd/index.ts),
  [`provider-oxia/src/provider.ts`](../packages/provider-oxia/src/provider.ts),
  [`provider-rabbitmq/src/provider.ts`](../packages/provider-rabbitmq/src/provider.ts),
  [`provider-kafka/src/provider.ts`](../packages/provider-kafka/src/provider.ts),
  [`s3/index.ts`](../src/lib/db/providers/objectstore/s3/index.ts),
  [`firestore/index.ts`](../src/lib/db/providers/document/firestore/index.ts),
  [`provider-snmp/src/provider.ts`](../packages/provider-snmp/src/provider.ts),
  [`provider-netconf/src/provider.ts`](../packages/provider-netconf/src/provider.ts),
  [`provider-modbus/src/provider.ts`](../packages/provider-modbus/src/provider.ts),
  [`prometheus/index.ts`](../src/lib/db/providers/timeseries/prometheus/index.ts),
  [`provider-opcua/src/provider.ts`](../packages/provider-opcua/src/provider.ts),
  [`provider-mtconnect/src/provider.ts`](../packages/provider-mtconnect/src/provider.ts),
  [`provider-mqtt/src/provider.ts`](../packages/provider-mqtt/src/provider.ts),
  [`provider-sparkplug/src/provider.ts`](../packages/provider-sparkplug/src/provider.ts) and
  [`trino/index.ts`](../src/lib/db/providers/sql/trino/index.ts).
  On the SQL engines the database itself bounds an agent statement: on PostgreSQL a read-only transaction, run by a role verified at open to hold no superuser, server-file or program privilege, because the transaction alone does not stop `COPY … TO PROGRAM`; on SQLite and DuckDB a read-only handle; on MySQL and MariaDB a principal verified before the first statement to hold nothing past `SELECT` and `SHOW VIEW`, with `START TRANSACTION READ ONLY` behind it, because DDL, `GRANT` and `SET GLOBAL` each commit implicitly and so end a read-only transaction ([`docs/providers/mysql.md`](./providers/mysql.md) section 12.1); and on SQL Server, which has no read-only transaction or session switch, a principal verified at open plus an optimizer admission of each statement.
  Kubernetes has no read-only transaction, so there the boundary is Studio's request allowlist, checked on the final method and path of every request before it is sent, together with the RBAC of the identity the agent runs as; the kubectl reader in front of it explains a refusal to the model and is never the boundary ([On a Kubernetes connection](#on-a-kubernetes-connection)).
  MongoDB has no read-only session or transaction either, so there the boundary is the connection's user: when a run that sends commands opens its connection, the server must report that the user holds only read privileges on the bound database and must refuse a write from it, and Studio's command fence in front of the engine refuses writes, write stages, server-side JavaScript and diagnostic stages; every command carries `maxTimeMS` and Studio kills the session of a read the server does not end, and a `find` or `aggregate` stops on the server one row past the row budget ([On a MongoDB connection](#on-a-mongodb-connection)).
  On ClickHouse the engine refuses the write for the request itself: every agent request carries `readonly = 1`, and the connection's user is proven at open to hold only `SELECT` and `SHOW` on named databases or tables, no source grant, no grant `readonly` leaves usable, no table that reads an external source and no executable function on the server ([`packages/provider-clickhouse/docs/clickhouse.md`](../packages/provider-clickhouse/docs/clickhouse.md), "Agent mode and MCP").
  On libSQL the boundary is the connection's token: when a run that sends statements opens its connection, the token must declare read-only access with no claim beyond the standard ones that could widen it, and the server must refuse three no-op writes sent with that token in its own read-only wording (sqld's 403, or Turso Cloud's in-band refusal), so a token that can write, a user name and password, and a server that checks no credential are refused, and the server refuses a read-only token every write ([`packages/provider-libsql/docs/libsql.md`](../packages/provider-libsql/docs/libsql.md#agent-mode-and-mcp), "Agent mode and MCP").
  On InfluxDB 3 the engine refuses the write: the 3.12 Core planner refuses every write, DDL, `COPY`, `SET` and transaction statement on the one route that carries statement text, whatever the token, and Core mints only admin tokens, so the open of a connection that sends statements admits only a server of that measured line; the read policy and a fence on the `system` schema, which leaves `system.influxdb_schema` alone readable, run in front of it as parser-only defence, and an answer past the row, cell or byte budget is refused rather than cut ([`docs/providers/influxdb3.md`](./providers/influxdb3.md) section 3.5).
  On Elasticsearch the engine refuses the write too: the grammar of its SQL endpoint, the one route that carries statement text, holds no write or DDL statement, and every one sent there raw is refused with `parsing_exception`, a write behind `EXPLAIN`, `DEBUG` or `WITH` included, and the open of a connection that sends statements admits only a server of the measured 9.1 line and, with security on, refuses a login the server answers holds the cluster privilege `all` or broad reach over the restricted system indices, or lists as granted an index privilege with `allow_restricted_indices`, on this cluster or a remote one, which narrows the login without refusing every one that may read a restricted index, and the provider sends no run-as header, so a `run_as` privilege does not widen what the agent reads; the boundary for hidden and system indices, whatever the login and with security off where no login exists, is the statement check: each statement is read before it is sent and its one index expression resolved by the server, in its own index resolution and in the one the SQL endpoint makes, so a statement the reader cannot read with certainty (a comment, a subquery, a `WITH`, a `JOIN`, an exclusion, a name that starts with a dot, an `EXPLAIN` of anything but a `SELECT`, a catalog command but the composed `SYS COLUMNS`) and one whose index resolves to a hidden or system index, alias or data stream, to nothing, or not alike in the two resolutions, are refused before they are sent; each page asks for one row past the row budget, an answer past the row or byte budget is refused rather than cut, and the paging cursor it left open is closed first; its catalog answers only to commands, so its catalog read is the `SYS COLUMNS` command the overlay composes, admitted by identity and mapped into column rows, and investigation, database assessment and data analysis open there; it composes no estimating plan, so query optimization stays closed, as B144 records ([`docs/providers/elasticsearch.md`](./providers/elasticsearch.md) section 5.9).
  On OpenSearch the engine refuses the write as well: its SQL plugin refuses every write and DDL statement sent to its endpoint, a write behind `EXPLAIN` or `WITH` and a second statement included, and since the one write its grammar names, `DELETE`, is turned on by a cluster setting on older releases, the open of a connection that sends statements proves that `DELETE` off (the setting does not read true, and a `DELETE` on a fresh name no index holds is refused in a measured way) and then admits only a server of the measured 3.8 line; the plugin cuts an answer at its `plugins.query.size_limit` without saying so, so the limit is read again before every statement and an answer that reaches it is refused, as is one past the row or byte budget; its catalog answers only to commands, so its catalog read is the `DESCRIBE TABLES` command the overlay composes, and investigation, database assessment and data analysis open there; it composes no estimating plan, so query optimization stays closed, as B145 records; the plugin does not refuse a read of a hidden or system index, so with security on the open also refuses a login the security plugin lets call its REST API or whose document delete by query or index close on a fresh index name passes the plugin's permission check, probes that narrow the login rather than show it cannot write, and the boundary for those indices, whatever the login and with security off, is the statement check: each statement is read before it is sent and its one index expression resolved by the server, in its own index resolution and in the one the SQL endpoint makes, so a statement the reader cannot read with certainty (a comment, a backslash, a double-quoted name, a subquery, a `WITH`, a `JOIN` or a comma join, an exclusion, a name that starts with a dot, a qualifier or datasource after the `FROM`, a command but the composed one-table `DESCRIBE TABLES`) and one whose index resolves to a hidden index, an index or data stream whose name starts with a dot, or an index of a family a bundled plugin writes its own records into with no dot, such as `top_queries-*` or `security-auditlog-*`, to nothing, or not alike in the two resolutions, are refused before they are sent ([`docs/providers/opensearch.md`](./providers/opensearch.md) section 5.9).
  On Oracle the boundary is the connection's user: one set `ALTER USER ... READ ONLY` (23ai and later), which the server refuses every write, and since READ ONLY does not stop a sequence's `NEXTVAL` or code that runs with its owner's rights, the user is checked as itself before every statement, on that statement's session, to hold only default roles, no `EXECUTE` on code that `ALL_OBJECTS` does not show it as Oracle-maintained and linked from the root container (an administrator's function in SYSTEM, or a local object of Oracle's that an administrator replaced, included), no such view that calls code, directly or through a synonym it cannot resolve to a table or view, no view over a view the check does not examine, no view that is not valid, no virtual column on such an object it reads, no such sequence, none of the packages that reach the network or the server's files, no directory, no system privilege but `CREATE SESSION`, no grant, its own or a role's, on an object of a schema Oracle maintains but `SELECT` on the two policy catalogs, and no database link, reading every dictionary view as `SYS.<view>`; it also refuses a database that holds, on any object, a row-level security policy whose function is not Oracle-maintained or a fine-grained auditing policy with an audit condition or such a handler, which it reads from `SYS.DBA_POLICIES` and `SYS.DBA_AUDIT_POLICIES` granted to it by SYS, since Oracle runs that code with its owner's rights on any user's read; so a fresh database is refused until the operator revokes `PUBLIC`'s grants on those packages and grants the two catalog views; each statement runs in its own `SET TRANSACTION READ ONLY` that the driver rolls back, reads the answer's column types before it fetches any row, so a cursor, object or `BFILE` column is refused unread, fetches one row past the row budget, and counts every value, a LOB fetched whole included, against the byte budget; investigation, database assessment and data analysis open there, assessment unable to pass with no table profile (B146), and query optimization stays closed, since `EXPLAIN PLAN` writes into `PLAN_TABLE`, as B147 records ([`docs/providers/oracle.md`](./providers/oracle.md) section 5.7).
  On Db2 the boundary is the connection's user too: one holding `CONNECT` and `SELECT`, which the server refuses every write, and since those leave open what the user reaches through others, the user is checked as itself before every statement, on that statement's own connection, to hold no other authority, no privilege that writes, creates, administers or acts as another user, no sequence privilege, no `EXECUTE` on a routine, module or package the catalog does not show as owned by the system, nor on an IBM function, or a module holding one, whose own catalog row reads an external action or a data change, apart from 81 measured as reading only and listed by specific name, nor on an IBM function or module through a grant a user made that the database's own grants do not also give, which is what opens its monitor readers of other sessions' statements (IBM's procedures are admitted, since no agent statement can call one), no variable that is not the system's, no nickname, no view that is not valid, and no view that calls such code, reads an IBM object the user could not read itself, or reads a view or alias the check does not examine, and no `SELECT` on an IBM table or view through such a user's grant, and no `SELECT` on the catalog's distribution statistics or on the seven objects that keep every column's second highest and lowest value, `SYSCAT.COLUMNS` among them, directly or through a view, which hold stored values of every table's columns, reading every catalog view as `SYSCAT.<view>`; with those revoked, the agent profiles read columns from sources that keep no stored value, where a column declared in `CODEUNITS32` shows its length in the type's default units (B168); it refuses a user a trusted context names as its system authorization ID, since a connection that matches the context takes its default role without asking and no role list shows it; it also refuses a database that holds a row permission or column mask the system does not own, on any table, since Db2 runs its function with its owner's authority on any user's read; so a fresh database is refused until the operator revokes what it grants `PUBLIC`; each statement is sent as a fullselect inside a derived table bounded one row past the row budget, in a unit of work rolled back on a connection closed after the call, its column types read first so a LOB or `XML` column is refused unread, and past its deadline the connection is closed without waiting; investigation, database assessment and data analysis open there, assessment unable to pass with no table profile (B146), and query optimization stays closed, since `EXPLAIN` writes into the explain tables, as B148 records ([`docs/providers/db2.md`](./providers/db2.md) section 10.1).
  On Apache Cassandra the boundary is the connection's role: one holding only `SELECT` on the connection's keyspace or on its tables, which the server refuses every write, `BATCH`, `TRUNCATE`, DDL and `GRANT` statement as Unauthorized, and since a column masked with a user-defined function runs that function for a plain `SELECT`, the role is checked before every statement, on that statement's own session, through `LIST ROLES OF` and `LIST ALL PERMISSIONS OF` the role itself, which list every role granted to it, to be no superuser and hold no superuser role, to hold no permission but that `SELECT`, `MODIFY` on another keyspace, `SELECT` on every keyspace, `EXECUTE` on a function and the reads `UNMASK` and `DESCRIBE` included, and to reach no column of its keyspace masked with a function outside the `system` keyspace, on a server that reports an Apache Cassandra 5.0 release and keeps no `system.versions`, so ScyllaDB is refused, and that refuses the role a `DROP TABLE IF EXISTS` of a table no one holds as Unauthorized, so `AllowAllAuthorizer` is refused; each statement runs on a session opened for it alone, at `LOCAL_ONE`, with the budget's deadline and no retry, and reads one page of one row past the row budget, refusing a page past it or a page the server says is not the last; only one statement whose first keyword is `SELECT`, comments and literals read with CQL's own grammar, that reads a table of the connection's keyspace or of `system_schema`, is sent, anything else refused before a session is opened, since a role can always change its own password and no grant stops that, and every role reads the trace tables, which hold other sessions' statements, and other system tables no grant names; a check listing the server answers in more than one page refuses the role; a revoked permission the server still enforces from its cache is named there as the residual, with a fresh role as the remedy; investigation, database assessment and data analysis open there, assessment unable to pass with no table profile (B146), and query optimization stays closed, since CQL has no `EXPLAIN`, as B149 records ([`docs/providers/cassandra.md`](./providers/cassandra.md) section 14).
  On Couchbase the boundary is the connection's user: one whose only roles are `query_select` on named scopes of the connection's bucket (a role on every scope also reaches the bucket's `_system` scope, so it is refused). The query service refuses such a user every write, index, scope, collection, sequence and `GRANT` statement, a call of any user-defined function, `CURL()` and the system keyspaces that hold other users' requests and prepared statements, all with code 13014, and the user is checked before every statement through `GET /whoami`, which lists a group's roles with the user's own, to hold no role but those, any other role refused by name, a role never measured included, so Community Edition, which cannot grant `query_select`, is refused by its users' roles, on a server that refuses the user a `DELETE` of a freshly named key for the missing role; only one statement whose first keyword is `SELECT` or `WITH`, read with the SQL++ grammar, is sent, anything else refused before it is sent, since such a user may still run `UPDATE STATISTICS`, `BEGIN WORK`, `PREPARE` and the `EXECUTE` of another user's prepared statement; each statement goes out on a request of its own through the shared node transport, carrying its own timeout, `readonly: true` as defence in depth only, its scan consistency and the bucket's query context, and nothing a previous request set, under one deadline for the check and the statement and a byte cap on the answer, a result past the row or byte budget refused; investigation, database assessment and data analysis open there, assessment unable to pass with no table profile (B146), and query optimization stays closed, since the agent path sends no `EXPLAIN`, as B150 records ([`docs/providers/couchbase.md`](./providers/couchbase.md) section 15).
  On Apache Druid the boundary is the engine: under the native engine its SQL endpoint refuses every `INSERT` and `REPLACE`, an export into `EXTERN` included, as operations that engine does not support, `UPDATE`, `DELETE` and `MERGE` as unsupported statements, DDL as outside the grammar, and a read of `EXTERN` as unplannable, whoever asks, the administrator and a user holding `WRITE` on every datasource included, while the same `INSERT` writes through the MSQ task endpoint, which the provider never calls; no least-privilege principal can be proven, since a druid-basic-security user reads its own permissions only when it holds `CONFIG` `READ`, which also shows it every user's credential hash; the request context, the native engine, a fresh query id and the budget's timeout, is written by the transport and never taken from the caller, and the open of a connection that sends statements, and again every statement, sends an `INSERT` into a freshly named datasource that the server must refuse with the native engine's own words; only one statement whose first keyword is `SELECT` or `WITH`, read with the Druid SQL grammar, is sent, anything else refused before it is sent, since a `SET` before a statement selects another engine and replaces the request's query id and timeout; every login reads the segment, task and supervisor lists of its datasources, every lookup and, with `STATE` `READ`, the server tables, so a statement that names the `sys`, `lookup` or `view` schema, calls `LOOKUP` or spells a quoted name with Unicode escapes is refused before it is sent, and before every statement the provider asks the planner, with `EXPLAIN PLAN FOR`, what the statement reads, and refuses one whose plan reads anything but datasources and `INFORMATION_SCHEMA`; the answer is read as it streams up to twice the byte budget plus 64 KiB, the statement's own query id cancelled past that, a result past the row or byte budget is refused, and past the deadline the client cancels the statement's own query id too, which stops a statement the data servers compute but not one the Broker computes over inline data; investigation, database assessment and data analysis open there, assessment unable to pass with no table profile (B146), and query optimization stays closed, since the agent's own statements are never an `EXPLAIN PLAN FOR`, and MCP statement reads stay closed, since a `LOOKUP` of a literal key is kept out by the statement text alone, as B151 records ([`docs/providers/druid.md`](./providers/druid.md) section 15).
  On LibreDB, an embedded file with no principal, the boundary is the handle: each command opens the file on a handle of its own through Studio's read-only file adapter, whose descriptor is opened for reading only, whose write-ahead-log append refuses before any write and whose truncate and fsync change nothing, so no call on the handle can change the file, a write sent past the reader included; it takes no writer lock, so it opens beside the editor's writer instead of being refused `LOCKED`, and reads what that writer has committed; the statement is one `get`, `prefix` or `range` command on one line, read by the provider's own command reader, `put` and `delete` refused by name before the file is opened; a result past the row or byte budget is refused, and a read that outruns the time budget is refused when it ends, since a read inside this server's process cannot be stopped midway; it speaks its own statement language, `libredbkv`, with investigation and data analysis open, and query optimization and database assessment not offered, since the store has no plan and no profile ([`docs/providers/libredb.md`](./providers/libredb.md) section 15).
  MCP clients read a LibreDB connection with `run_libredb_read`, the tool the libredbkv language declares in its MCP facet (`src/lib/agent/languages/libredbkv/mcp.ts`): it takes the same command, read and admitted by the same adapter, and runs it under the same `agent-read-only` profile and `queryReadOnly` on a read-only handle of its own, so its answer leaves the reserved catalog namespace out as a run's read does ([`docs/MCP.md`](./MCP.md)).
  On InfluxDB over InfluxQL, 1.x and 2.x, the boundary is the connection's principal: before the open and again before every statement, on the requests of that statement's call, the server must refuse it an administrator's read (`SHOW USERS` on 1.x; on 2.x, where every token is answered "not implemented", a token that lists the system buckets is refused) and a no-op `DELETE` on every database it lists, so an admin, a server with authentication off and a principal that can write any database it lists are refused, the last because 1.13.1 lets `SELECT ... INTO` write into a second database where a principal that reads the bound one holds `WRITE`; InfluxDB 3 is refused on this path, and the statement is one `SELECT`, `SHOW` of the catalog or `EXPLAIN` of a `SELECT`, with no comment, read by the provider's own statement reader, `INTO`, every write and `SHOW QUERIES` refused before anything is sent ([`docs/providers/influxdb.md`](./providers/influxdb.md), section Agent mode).
  On Weaviate the boundary is the provider package's closed table of read requests, which can name no write, and the key: before the open and again before every request, under that request's deadline, `GET /v1/users/own-info` must name at least one role and every action of every role must be one of the viewer role's twelve read actions, so a connection with no key, an administrator's or root key, a role that also writes and a server with RBAC off, which answers no roles, are refused; the request is one metadata read, the meta, schema, shard, tenant, alias or node read or an aggregate count with no filter and no `groupBy`, read by the provider's own reader with every body key closed, object reads, searches, GraphQL and every module call refused before anything is sent, and a request naming a tenant reads the tenant's own record first and is refused unless the tenant is `HOT`, since 1.40.2 wakes a `COLD` tenant on a viewer's count, list or shard read, and a shard read or count of a multi-tenant collection naming no tenant is refused, since that shard read wakes one too; every answer is metadata only, projected to names, counts and flags through `packages/provider-sdk/src/calls/metadata-only.ts`, and a server refusal is worded by its status alone; it speaks its own statement language, `weaviateapi`, which its package states as data, with investigation open, and data analysis, query optimization and database assessment not offered, and MCP clients read it with `run_weaviate_read` under the same boundary and projection ([`packages/provider-weaviate/docs/weaviate.md`](../packages/provider-weaviate/docs/weaviate.md#agent-mode-and-mcp), "Agent mode and MCP").
  On Qdrant the boundary is the provider package's closed table of 17 read routes, which can name no write, and the key: Qdrant has no read of who a key is, so before the open and again before every request, under that request's deadline, a key in a JWT's shape must claim access `r` alone, globally or on each collection it names, since the server lists nothing to a JWT that writes through an alias, and the server must refuse 403 an alias update with no action and a point delete of no point on every collection the key lists, at most 32, which 1.19.1 refuses the read-only API key and a JWT whose access is `r`, globally or per collection, while it answers the alias update to the API key, a JWT that manages or names no access and any key on a server with no key configured, and reads a collection `rw` JWT's empty delete past its access check; so a connection with no key, the API key, a JWT that can write any collection or alias and a server with no key configured are refused; the request is one metadata read, the version, collection list, collection, exists, alias, count or cluster read, a count taking a body of `exact` alone, as `true` or `false`, beside its route's `consistency` and `timeout` query keys, read by the provider's own reader with every body key closed, point reads, scrolls, facets and every query refused before anything is sent, so no query reaches the server's inference address, and the optimization and snapshot lists with them; every answer is metadata only, projected to names, counts and flags through `packages/provider-sdk/src/calls/metadata-only.ts`, and a server refusal is worded by its status alone; it speaks its own statement language, `qdrantapi`, which its package states as data, with investigation open, and data analysis, query optimization and database assessment not offered, as B154 records, and MCP clients read it with `run_qdrant_read`, which admits the same request with the same reader and runs it under the same `agent-read-only` profile, proof and projection as a run's read ([`packages/provider-qdrant/docs/qdrant.md`](../packages/provider-qdrant/docs/qdrant.md#agent-mode-and-mcp), "Agent mode and MCP").
  On Neo4j the boundary is the connection's user, on Enterprise Edition only: before the open and again before every statement, under that statement's deadline, the server must name Enterprise Edition at a version whose built-in procedures and functions are pinned, `SHOW CURRENT USER` must name roles and `SHOW USER PRIVILEGES` must grant only reads across every role the user holds, PUBLIC included, with no `LOAD` that a `DENY LOAD ON ALL DATA` does not override, since `LOAD CSV` is a read clause that fetches files and URLs, and every procedure and function the user can execute must be a built-in, since an extension runs Java in the server from a READ-mode call; so an administrator, a user that writes or loads, a server with an extension the user can run, and Community Edition, which has no roles, gives every user an administrator's privileges and answers `LOAD CSV` on a read-only database, are refused, Community by name; the statement is one statement of the editor's read policy with no comment and no carriage return, read by the provider's own statement reader, every write, `LOAD CSV`, `USE`, any procedure outside the schema reads and any extension function refused before anything is sent, and then the server's `EXPLAIN` classification and a READ session on the connection's database; it speaks its own statement language, `cypher`, with investigation and data analysis open, and query optimization and database assessment not offered, and MCP clients read it with `run_cypher_read`, the tool the `cypher` language declares in its MCP facet (`src/lib/agent/languages/cypher/mcp.ts`), under the same proof, reader and classification ([`docs/providers/neo4j.md`](./providers/neo4j.md), section Agent mode).
  On Milvus the boundary is the provider package's gRPC stub, filtered to a closed table of RPCs whose only writes, Load and Release, no agent request reaches, and the connection's user: before the open and again before every request, under that request's deadline, the server must refuse the user the list of users with `PERMISSION_DENIED`, which 3.0.2 answers to root, the admin role, ClusterReadOnly and every caller on a server with authorization off, and every privilege the user's roles and `public` grant, in any database, must be one of the CollectionReadOnly and DatabaseReadOnly groups, their members or `ListDatabases`, so a connection that names no user, root, the admin role, a role that writes, loads or releases, a privilege group Studio does not know, ClusterReadOnly, which reads past the collection grants, and a server with authorization off are refused; the request is one metadata read in the connection's own database, the database, collection, schema, statistics, load state, partition, index or alias read, read by the provider's own reader with every body key closed, queries, gets and searches refused before anything is sent, so no search runs a function on the server, a call naming a collection is sent only when the user's own collection list holds that name (the role `public` may describe any collection and list any alias on 3.0.2, so an alias, a collection outside the user's grants and a missing name are refused alike, and an alias is answered only for a listed collection), and every answer is projected to names, counts and flags, never a stored field value, a vector, a default value or a parameter ([`packages/provider-milvus/docs/milvus.md`](../packages/provider-milvus/docs/milvus.md#agent-mode-and-mcp), "Agent mode and MCP").
  On Milvus MCP clients send the same reads with `run_milvus_read`, the tool the `milvusrpc` language declares in the MCP part of the language data its package's manifest states, under the same profile, proof, collection scope and `queryReadOnly` ([`docs/MCP.md`](./MCP.md), [`packages/provider-milvus/docs/milvus.md`](../packages/provider-milvus/docs/milvus.md#agent-mode-and-mcp), "Agent mode and MCP").
  On Redis the boundary is the provider's closed table of metadata reads, each one the server's own `COMMAND INFO` flags `readonly` with only read-only key specs, and the connection's ACL user: when the profile opens and again before every command, on that command's own connection in the connection's database, `HELLO` must answer the measured Redis or Valkey shape in standalone mode and the user must be refused write, admin, dangerous, scripting and pubsub probes that change nothing even when admitted, each as a command it does not hold, so a connection that names no user, the `default` user and a user holding any probed command, even on its own key pattern only, are refused, and a write the probes leave out is stopped by the table, which sends none; key names count as stored values, so the command is `DBSIZE` or, for one key it names, `TYPE`, `EXISTS`, `TTL`, `PTTL`, a length read, `OBJECT ENCODING` or `MEMORY USAGE`, everything that lists keys or reads a value, field or member is refused before anything is sent, every answer is projected to counts, types and sizes, a server error is worded by its code alone, and the investigation grounding lists no key grouping; the operations workflow, plan-mode grounding and MCP `inspect_schema` list key groupings that name a delimited key's leading segment only, with every key that has no delimiter counted under one grouping and never named, and their slow-log entries carry the command name and argument count, never an argument; MCP clients run the same commands with `run_redis_read`, the tool the `rediscli` language declares in its MCP facet (`src/lib/agent/languages/rediscli/mcp.ts`), under the same profile, proof and projection ([`docs/providers/redis.md`](./providers/redis.md), section 16).
  On etcd the boundary is the provider's closed table of metadata reads, each read with the editor's own etcdctl parser and mapped to one fixed request, and the connection's user: before the open and again before every command, under that command's deadline, `AuthStatus` must answer that authentication is on, the user must be neither `root` nor a holder of the root role, and every permission of every role the server lists for it, read with `UserGet` and `RoleGet`, must be READ, and on no range that holds every key or a key under a Kubernetes storage prefix such as `/registry/`, so a user that writes even one key range, or could tell which Kubernetes Secrets exist, is refused, while a call the roles do not govern, such as a lease grant, which etcd answers a READ-only user, is stopped by the table, which sends none; key names count as stored values, so the command is the cluster's status, members, alarms, authentication state, lease ids or one lease's time to live, the count of every key, or one named key's existence, revisions, version, lease and value size, every answer is projected to names, counts and sizes, an etcd failure is worded by its category alone, and on a handle of either agent profile no key prefix, key, key range or role permission is listed, the grounding withholds the key-prefix folder with its reason, and the table statistics are refused ([`docs/providers/etcd.md`](./providers/etcd.md), section 15).
  On Oxia the boundary is the provider package's closed table of metadata reads over a gRPC stub that holds only the shard map, Read, List and RangeScan calls, since Oxia 0.18.0 checks a token and authorizes nothing, so no reader can be proved: each command is read with the package's own oxia command parser, the one its console runs, and the table sends only the shard map of the connection's own namespace, read afresh, one EQUAL get with no partition key, index or comparison, and a List of the whole namespace, never a count over a range or prefix the command names (narrower counts would spell out key names), a write, delete, session, notification, sequence, range-scan or another namespace; key names count as stored values, so the command is the namespace's shard and leader counts, one named key's existence, version, times, value size and ephemeral flag (never its session or client identity), or the count of every key in the namespace, counted in Studio and refused past the row budget rather than cut, every answer is projected to names, counts and sizes, an Oxia failure is worded by its category alone, and on a handle of either agent profile no key is listed or read on any surface ([`packages/provider-oxia/docs/oxia.md`](../packages/provider-oxia/docs/oxia.md#agent-mode), "Agent mode").
  On RabbitMQ the boundary is the provider package's structural closed table, since a read permission in RabbitMQ also grants a take and a purge, measured on 4.3.6 and 4.2.9 (`basic.get`, a consume that acks, `queue.purge` and the management API's purge and get each remove messages for a user that may only read), so no account can be the boundary: the request is one read request of the editor's own shape (`vhost`, `stream`, `from` and `limit`, no other key), read with the editor's own parser, and the read client encodes no take, publish, reject, nack, recover, purge, declare, transaction or confirm, the management API's type check refuses a classic or quorum queue before any frame, and the consume always carries `x-stream-offset`, which the broker refuses with 406 on a classic or quorum queue declared under the stream's name after the check; a message's body, headers, every property and its routing key count as stored values, so every answer is each message's offset and body size alone, a request whose limit passes the row budget is refused before it is sent, a read that stops before its limit for any reason but the stream's end is refused rather than cut, the 541 conversion close included, and on a session of either agent profile the editor's read and an object's source are refused and a stream's columns are the agent read's ([`packages/provider-rabbitmq/docs/rabbitmq.md`](../packages/provider-rabbitmq/docs/rabbitmq.md#agent-mode-and-mcp)).
  MCP clients read a RabbitMQ connection with `run_rabbitmq_read`, the tool RabbitMQ's manifest states in its statement language data (`statementLanguageData.agent.mcp` of its engine in `packages/provider-rabbitmq/libredb-provider.json`): it takes the same read request, read and admitted by the same reader, and runs it under the same `agent-read-only` profile and `queryReadOnly` as a run's read, so its answer carries the same offsets and body sizes and no message value ([`docs/MCP.md`](./MCP.md)).
  On Apache Kafka the boundary is the provider's structural closed table: the request is one JSON object of at most four keys (`read`, `topic`, `after` and `limit`) naming one of four metadata reads, the topic listing, the broker listing, one topic's partitions or one topic's earliest and end offsets, and the agent's client holds the Metadata request, sent with topic auto-creation off, and the ListOffsets request at the earliest and latest sentinels alone, so no fetch, produce, topic or config change, offset commit, group read or timestamp lookup can be sent and no internal topic is ever named; measured on Apache Kafka 4.3.1 with SASL and an authorizer and on Redpanda 26.2.2 with automatic topic creation on, an agent read of a missing topic creates nothing; a record's key, value, headers and timestamp, a broker's host and port, configs, log directories and consumer groups are withheld, so every answer is names, counts and offsets, an offset span is worded as a span and never as a message count, a request whose limit passes the row budget is refused before it is sent, a failure is worded by its category and never with the broker's words, and on a handle of either agent profile the editor's read and an object's source are refused, a topic's columns are the agent read's, consumer groups are counted as withheld with their reason, and the readings that need a withheld read answer that reason rather than an empty reading ([`packages/provider-kafka/docs/kafka.md`](../packages/provider-kafka/docs/kafka.md#agent-mode-and-mcp), "Agent mode and MCP").
  On Apache Kafka a platform's own topics, named with a leading underscore (Schema Registry's, Confluent's) or `connect-` (Kafka Connect's), are withheld from every agent-mode listing and refused by name, since the broker marks none of them internal, and MCP clients send the same reads with `run_kafka_read`, the tool Kafka's manifest states in its statement language data (`statementLanguageData.agent.mcp` of its engine in `packages/provider-kafka/libredb-provider.json`), under the same profile and `queryReadOnly` ([`docs/MCP.md`](./MCP.md), [`packages/provider-kafka/docs/kafka.md`](../packages/provider-kafka/docs/kafka.md#agent-mode-and-mcp), "Agent mode and MCP").
  On S3-compatible object storage the boundary is the provider's structural closed table: the request is one AWS CLI command, read with the console's own parser, naming one of six metadata reads, the bucket listing, one bucket's head, location or versioning, one whole bucket's object count and total size, or one object's head for the exact key the command names, and the agent's client holds those six reads alone, each a GET or a HEAD over a transport that sends nothing else, so no object read, key listing by prefix, delimiter or start position, version listing, tagging, policy or ACL read, write, delete or presigned URL can be sent, and the whole-bucket summary's key pages, read with an empty prefix and no delimiter, are totalled in Studio and never passed on; measured on Silo, RustFS and Garage, a key holding reads alone is answered an object GET, a HEAD with its user metadata and ETag and a listing by prefix, and refused every write, so the table is what keeps those reads off; object keys, bodies, user metadata, tags, ETags, version ids, owners, ACLs, policies and the endpoint are withheld, so every answer is names, counts and flags, a key the request names is answered about and never echoed, a bucket is counted whole and never by prefix and refused past the row budget, a failure is worded by its category and never with the server's words, and on a handle of either agent profile the console, the Keys panel and every object source are refused, no key is listed, and the readings S3 does not report answer their reason rather than an empty reading ([`docs/providers/s3.md`](./providers/s3.md), section 15).
  On Firestore the boundary is the provider's structural closed table: the request is one Admin SDK chain, read with the console's own parser, naming one of four metadata reads, the root collection ids, the subcollection ids of one document the request names in full, one whole collection's or collection group's document count, or whether one named document exists and when it was created and last updated, and the agent's client holds three kinds of request alone, a collection id listing, a count-only aggregation with `upTo` and nothing narrowing it, and a `batchGet` of one document whose mask names no field, so no query of documents, document listing, field read, value aggregation, nearest-neighbour search, explain, transaction or write can be sent; measured on the Firestore emulator 1.22.0, which authorizes nothing, every one of those reads and a write are answered with no credential at all, so the table is what keeps them off; document ids and paths, field names and field values are withheld, so every answer is collection ids, counts, flags and times, a document path the request names is answered about and never echoed, a collection is counted whole and refused past the row budget, a failure is worded by its category and never with Google's words, every request, the grounding's id listings included, is charged to the run's read allowance before it is sent, and on a handle of either agent profile the console, the field expand, the Keys panel and the Source tab are refused and the readings Firestore does not report answer their reason rather than an empty reading ([`docs/providers/firestore.md`](./providers/firestore.md), section 15).
  On SNMP the boundary is the provider package's structural closed table: the request is one of the console's four commands, `get`, `next`, `walk` and `table`, read with the console's own parser and resolver, and the agent's client holds the Get, GetNext and GetBulk requests alone, RFC 3411's Read Class, over an exchange whose valve parses every outgoing datagram and refuses any other PDU, so no Set or notification can be sent; a v2c community cannot be proved read-only from the client, and measured on the Net-SNMP 5.9.4 fixture a raw Set with its read-only community is refused `noAccess`, but the tables that would prove a community's rights are the access control tables, which are withheld, so the table is the boundary; values are the device's own readings and are answered as the console renders them, while `SNMP-TARGET-MIB` (1.3.6.1.6.3.12), `SNMP-NOTIFICATION-MIB` (1.3.6.1.6.3.13), `SNMP-PROXY-MIB` (1.3.6.1.6.3.14), `SNMP-USER-BASED-SM-MIB` (1.3.6.1.6.3.15), `SNMP-VIEW-BASED-ACM-MIB` (1.3.6.1.6.3.16) and `SNMP-COMMUNITY-MIB` (1.3.6.1.6.3.18), the transport security modules `SNMP-SSH-TM-MIB` (1.3.6.1.2.1.189), `SNMP-TSM-MIB` (1.3.6.1.2.1.190) and `SNMP-TLS-TM-MIB` (1.3.6.1.2.1.198), `SNMP-USM-DH-OBJECTS-MIB` (1.3.6.1.3.101) and Net-SNMP's `NET-SNMP-VACM-MIB` (1.3.6.1.4.1.8072.1.9) are withheld by identifier prefix: an identifier inside one is never sent, an answer landing inside one is answered as a `withheld` row with no value or instance, a walk or table covering one steps over it, so no request starts inside it, and warns it by name, and a walk or table inside one is refused before anything is sent, so every other identifier under 1.3.6.1.6.3, the engine and MPD objects among them, is read; a walk or table past the row budget is refused rather than cut, a failure is worded by its category and never with anything the agent sent back, and on a handle of either agent profile the console is refused and the readings an agent does not report answer their reason rather than an empty reading ([`packages/provider-snmp/docs/snmp.md`](../packages/provider-snmp/docs/snmp.md#agent-mode-and-mcp), "Agent mode and MCP").
  On NETCONF the boundary is the provider package's structural closed table: the request is one JSON object, the console's read request (a datastore and a path, read with `get-config` on running, candidate and startup and with `get-data` on operational and intended) or a schema request for one module's YANG text (`get-schema`), read with the console's own parser, and the agent's client sends only the reads of the one request builder, which holds `get`, `get-config`, `get-data`, `get-schema` and `close-session` and no write, over a session opened for that read alone; NACM's own `access-denied` on writes is measured on the Netopeer2 fixture and recorded, not relied on; values are the device's configuration and state and are answered as text, as the console renders them, while, decided before every read from the YANG modules the device itself serves, the `ietf-keystore` and `ietf-netconf-acm` modules whole, every node a module marks `nacm:default-deny-all`, every leaf typed `crypt-hash`, the `private-key-type`, `key-type` and `password-type` choices of `ietf-crypto-types`, every leafref that may point at a withheld node, every unresolved leafref, every leaf whose type names a typedef no module the device serves declares and every entry of a list keyed by a withheld leaf are withheld: a read whose modules cannot be read, or that serve more than the check's total, is refused, a path naming a withheld node or filtering on a withheld key is refused before it is sent, and a withheld node in an answer is `[withheld]` with its path and reason in a warning; a list past the row budget is refused rather than cut, a failure is worded by its category and never with the device's own error text or a credential, and on a handle of either agent profile the console, a node's source and the overview are refused with their reason ([`packages/provider-netconf/docs/netconf.md`](../packages/provider-netconf/docs/netconf.md#agent-mode), "Agent mode").
  On Modbus the boundary is the provider package's structural closed table: the request is one JSON object in the console's three shapes (points the connection's register map names, one block of one table, or the device identification objects), read with the console's own parser, and it reaches the device only through the five request builders, Read Coils, Read Discrete Inputs, Read Holding Registers and Read Input Registers, chosen by the table and never by the request, and Read Device Identification, behind the valve that re-reads every outbound frame before `socket.write` and refuses every other function code; the pinned fixture takes a raw write from any client, which is why the table is the boundary; Modbus has no credential, so the device's values are answered as the console renders them, identification objects as text only when their bytes round-trip as text and as hex otherwise; since a device that serves one client at a time answers nobody else while a read holds it, agent reads of one device never overlap across every run and connection of the server, a fixed one-second gap follows each, counted from its socket's close and chosen because the lockout measured on a single-client device lasts exactly as long as the hold, the wait counts against the read's time budget, and one run sends at most 64 device requests, refused before the socket past it ([`packages/provider-modbus/docs/modbus.md`](../packages/provider-modbus/docs/modbus.md#agent-mode), "Agent mode", B160).
  On Prometheus the boundary is the provider's structural closed table: the request is one PromQL expression, read before it is sent by a lexer that mirrors the top level of the v3.13.3 lexer, so a dashboard variable, a request parameter, a JSON request or an unbalanced bracket is refused in agent mode's words, and sent through the console's own request builder as the one instant query the console sends, `POST /api/v1/query` with the expression, a `timeout` set from the read's time budget and a `limit` one series past the row budget, and nothing else; every other request the transport builds is a GET of a path in its closed table of read endpoints, so no admin, remote-write, OTLP, lifecycle or VictoriaMetrics import endpoint can be reached, and PromQL has no construct that writes; samples and labels are the server's monitoring data and are answered as the console renders them, a vector one row per series and a matrix one row per sample, refused past the row or byte budget rather than cut; on every agent-mode handle the server's command-line flags are withheld and every URL a target, a rule, an alert or a PromQL answer's labels carry is kept to its scheme, host, port and path, never its userinfo, query string or fragment; the projection goes by a value's shape, so a label value an expression rewrites with `label_replace` so that it no longer reads as a URL or an address, and a label matcher that selects on a stored value, still reach what the server stores, which the posture and the grounding both name ([`docs/providers/prometheus.md`](providers/prometheus.md), section 14, B161).
  On OPC UA the boundary is the provider package's structural closed seam and the connection's read roots: the request is one JSON object, a value read or a history read written as the console writes it or a one-level browse of one node, read with the console's own parser, and an agent read reaches the server only through a session opened for that read alone and closed after it, through a client that holds forward Browse, BrowseNext, Read and HistoryRead and nothing else, with the reference type, result mask, the two attribute lists and history details fixed by the provider, so no Write, Call, HistoryUpdate, node change or subscription can be sent; the pinned fixture took a raw anonymous Write, which is why the seam is the boundary; values are the server's process data and are answered as the console renders them, each with its node's engineering units and EU range read from its own properties, or "no units published", never a guessed unit; a read answers only nodes proved beneath the read roots an operator declares on the seed entry (`agentReadRoots`), by walking down from them on the read's own session through four reference types, with namespace 0 read only from a fixed table of root nodes and the diagnostics namespace never, and every other node id, the server's configuration, roles and sessions among them, answers exactly as an id the server does not hold, decided by a set lookup with nothing sent for it; a statement-sending profile on a connection without roots is refused at open, and a Start is refused with `read-roots-required` before a run exists, while plan mode and the operations workflow are unaffected; a browse or history read past the row budget, any read past the byte or time budget, a read needing more than 100 requests for its answer, and a walk past 2,000 nodes or 150 requests are refused, never cut ([`packages/provider-opcua/docs/opcua.md`](../packages/provider-opcua/docs/opcua.md#agent-mode-and-mcp), "Agent mode and MCP"); MCP reads it through `run_opcua_read` beneath the same roots.
  On MTConnect the boundary is the provider package's structural closed route table: the request is one request line, the statement, written as the console writes it with GET implied and read with the console's own guard against its table of nine routes (`/probe`, `/current`, `/sample` and `/assets`, each for every device or for one, and `/asset/{assetIds}`), every one a GET, sent by a client with no method argument and no body parameter, so a PUT, a POST, `/cancel`, a streaming parameter (`interval`, `heartbeat`, `frequency`), a second request line, a key the route does not take, a dot segment and a `path` outside agent mode's own subset (`//DataItem` equality tests on `@id`, `@name`, `@type`, `@subType` or `@category` whose every value an answered data item holds, so no path can test a withheld adapter id for a text and read its address back from the agent's hit or miss) are refused in agent mode's words with the list of routes before anything is sent; the agent's own `AllowPut` widens what it accepts, which is why the table is the boundary; each read reads the agent's device model with `GET /probe` first, on the handle's one permit, so the device a request names and the rows' join are decided from the model the agent serves now; observations and asset documents are the machine's own data and are answered as the console renders them, one row per observation, data item or asset, an asset's document as XML text rendered from the parsed tree, every URL in an asset keeping its scheme, host, port and path with its user name, password, query string and fragment withheld, cut by position from its start (a scheme and its colon in any case, or two slashes or backslashes, with any slashes or backslashes after it) to the last `@` in the value and from the first `?` or `#` after that, read after NFKC and percent-decoding, with a word holding an `@` after a `:` withheld from its start to its last `@` and a word holding a slash before a `?` or `#` withheld from there to its end, and the asset ids and types an observation names (`AssetChanged`, `AssetRemoved`, `AssetCountDataSet`) read the same way, since the agent serves a File asset's location exactly as it was written and names an asset's id whole in those observations; on every agent-mode handle the agent's own adapter connections are withheld, since their component names, data item ids and `ADAPTER_URI` values carry the adapter's network address, and an answer counts what it withheld; a read past the row, byte or time budget is refused, never cut, and a failure is worded by its category, never in the agent's text; MCP clients read it with `run_mtconnect_read`, the tool the `mtconnectread` language, stated as data in the package's manifest, declares, which runs the same request line through the same `queryReadOnly` ([`packages/provider-mtconnect/docs/mtconnect.md`](../packages/provider-mtconnect/docs/mtconnect.md#agent-mode-and-mcp)).
  On MQTT the boundary is the provider's structural closed table: the request is one JSON object of the agent's own, `{"read": "window"}` or `{"read": "topic", "topic": "<a topic named in full>"}`, read before anything is sent, and each read is one fresh session, Clean Start with nothing kept, written by the provider's encoder, which holds CONNECT, SUBSCRIBE, UNSUBSCRIBE, PINGREQ and DISCONNECT and no function that writes a PUBLISH, with a CONNECT that takes no Will, and every outbound byte is checked again by the valve before it reaches the socket, so a publish, a will, a topic filter of the model's own, a wildcard below the root, a topic under a `$` root (`$SYS`, `$share/`, `$queue/`, `$exclusive/`), a subscription option and any other key are refused in agent mode's words with the list of reads before anything is sent; topic names, payloads, user properties, correlation data, response topics and content types are withheld on every agent-mode path, so the window read answers totals only (distinct topics seen, messages, retained messages, payload bytes) and the topic read answers whether a message was seen on that topic and how many, and of the last message seen on it its retained flag, the QoS it was delivered at, its payload size and when it arrived, never its name or payload; every answer states the window it listened for, why it stopped and that a topic not seen in the window may still exist, since MQTT has no command that lists topics and no answer can be complete; a time budget that cannot hold a whole window is refused rather than shortened, a result past the byte budget is refused, and a failure is worded by its kind, never in the broker's or the transport's words ([`packages/provider-mqtt/docs/mqtt.md`](../packages/provider-mqtt/docs/mqtt.md#agent-mode-and-mcp), "Agent mode and MCP"); MCP reads it the same way with `run_mqtt_read`, its notes carrying the window and that sentence (the same file and section).
  On Sparkplug the boundary is the provider's structural closed table: the request is one JSON object of the agent's own, `{"read": "window"}` or a `group`, `edgeNode` or `device` read naming its object and every level above it in full, read before anything is sent, and each read is one fresh session, Clean Start with nothing kept, written by the provider's encoder, which holds CONNECT, SUBSCRIBE, UNSUBSCRIBE, PINGREQ and DISCONNECT and no function that writes a PUBLISH, with a CONNECT that takes no Will, so a publish, a command, a rebirth request, host state, a will, a topic filter of the model's own, an id with `+`, `#` or `/`, a group named `STATE` and any other key are refused in agent mode's words with the list of reads before anything is sent, and no read can reach `$sparkplug/` or a shared subscription; group, edge node, device and host application ids, metric names, values, properties and stored certificates are withheld on every agent-mode path, so the window read answers totals only (distinct groups, edge nodes and devices seen, messages by type, metrics, payload bytes) and an exact read answers whether its object was seen, its messages by type, its metric count, whether a birth or a death was seen and when its last message arrived, never an id, a metric name or a value; every answer states the window it listened for, why it stopped and that an edge node or device not seen in the window may still exist, since Sparkplug has no command that lists edge nodes and a birth is published at QoS 0 and not retained, and none says a node is online or offline; a time budget that cannot hold a whole window is refused rather than shortened, a result past the byte budget is refused, and a failure is worded by its kind, never in the broker's or the transport's words ([`packages/provider-sparkplug/docs/sparkplug.md`](../packages/provider-sparkplug/docs/sparkplug.md#agent-mode-and-mcp), "Agent mode and MCP"); MCP reads it the same way with `run_sparkplug_read`, its notes carrying the window and that sentence (the same file and section).
  On Trino the boundary is the operator's access control: `START TRANSACTION READ ONLY` refuses Trino's own writes, but a pass-through table function such as `TABLE(<catalog>.system.query(query => ...))` runs its text in the catalog's source under the catalog's own credential, and measured on 476 one wrote to PostgreSQL through dblink inside a read-only transaction under the default access control, so every identity must be refused every catalog's functions but the builtin ones and catalog management must be refused, which `access-control.name=read-only` does, alone or beside other access controls; at the open of a handle that sends statements and again before every statement, Studio first asks for a table procedure no connector registers, which the read-only access control alone refuses before looking it up, since a table function the server does not list is looked up before its permission is checked and so cannot be probed, then lists the catalogs and each catalog's `system` table functions and calls every listed function and `query` and `raw_query` on every catalog with an argument name no function declares, which runs nothing, each answer required to be `PERMISSION_DENIED` (a `FUNCTION_NOT_FOUND` accepted only for `query` or `raw_query` a catalog does not list), then removes a catalog no one holds, which must be refused by permission, so the default access control and file-based access control are refused at open with the setting named and nothing run; only one statement whose first keyword is `SELECT` or `WITH`, read with Trino's grammar row, is sent, anything else refused before it is sent, so no `COMMIT`, `ROLLBACK`, `START TRANSACTION`, `SET SESSION`, `USE`, `CALL`, `EXECUTE` or `PREPARE` reaches the server; a statement that names the `system` catalog, bare or double-quoted, in any case and with comments or whitespace before its dot, is refused before it is sent, and so is the open of a connection that pins it, since the read-only access control lets every identity read every other user's query text in `system.runtime.queries`; the statement runs inside a read-only transaction Studio opens, which lists the catalogs again first and checks again when the list moved, and always rolls back, under one deadline for the check and the statement, the transport stopping and cancelling an answer past the row or byte budget, never cut; investigation, database assessment and data analysis open there, assessment unable to pass with no table profile (B146), query optimization stays closed and MCP statement reads stay closed, since a view in another catalog over that table is not a name the fence sees and Studio cannot prove from its own session that the operator's query rules hide other users' queries, as B166 records ([`docs/providers/trino.md`](./providers/trino.md) section 15).
  On any other engine an agent-mode run whose workflow sends a statement is **refused when it is started**: `POST /api/agent/runs` answers `400` with the posture's own paragraph before a run id exists or a model turn is spent (#512).
  Which engines those are is Studio's review record, each engine's `agentExecution` in its legacy row of the grant register, granted as each engine record's `grants.agentExecution`, which the browser reads from each engine's entry in its engine catalog, and it is read at run time by every gate a statement passes: the start of a run, the provider factory's `agent-read-only` and `agent-handover` acquisition, the host core's read-only execute every agent, hand-over and MCP read-only statement passes (`runReadOnlyExecute`), the core read path of the agent's other budgeted readings (`runReadOnlyReading`), and MCP's served set; plan mode's statistics read, sent under `agent-operations` on an engine whose catalog read is not a composed statement, does not pass that path.
  An engine off the record is refused by name with `PROFILE_ENGINE_NOT_REVIEWED` before anything is built or dialled, even when its provider implements `queryReadOnly`.
  An engine on the record whose provider implements none is still refused `PROFILE_UNSUPPORTED_BY_PROVIDER`, and `query()` is never the fallback.
  A run reaching the drive another way, one opened by an earlier build included, ends `engine-unsupported` inside `driveAgentRun()` ([`runtime.ts`](../src/lib/agent/runtime.ts)) on either refusal.
  `tests/unit/lib/agent/engine-support.test.ts` holds the shipped providers to the record in both directions, and `tests/security/agent-mcp-statement-review.test.ts` drops one engine from it and shows every gate refusing that engine.
  Surfaces that must *state* that reach, the login hero among them since #425, read the same record.
  It is client-safe because `src/lib/db/claim-grants.ts` imports no provider class and no database driver, and it does not decide whether plan mode, which runs no statement of the model's anywhere, or `operations`, which sends none, opens: plan mode opens on every engine, and `operations` on every engine Studio grants a curated reading (its engine record's `grants.agentReadings`, the intersection of the engine declaration's `facets.agentReadings` and its row's `agentReadings` in the grant register), which leaves out MQTT, Sparkplug B, OPC UA and MTConnect.
  It does reach their grounding: on an engine whose catalog read is a composed statement (its overlay's `catalogCapture`), that read is sent under `agent-read-only`, so on such an engine off the record the acquisition is refused `PROFILE_ENGINE_NOT_REVIEWED` and both run ungrounded, rather than the statement being sent under `agent-operations`.
  The restriction is a property of the **execution profile**, not
  of the factory: `agent-read-only` sends model-authored statements and is served only where the
  engine can bound one, `agent-handover` sends the statement a run already answered with and takes
  the same gate for the same reason, while `agent-operations` sends no statement at all (it calls
  the curated reporting methods the engine offers agent mode), and its acquisition therefore does not
  require `queryReadOnly` (`src/lib/db/factory.ts`, `PROFILE_ACQUISITION`). Since #411 an operations
  run does take one acquisition before its first turn and never during it, for its schema capture,
  exactly as every other workflow does — and since #414 **which profile that capture acquires depends
  on which of its two readings it takes**: `agent-read-only` on the dialects that supply a `catalogCapture`,
  because it composes catalog statements, and `agent-operations` everywhere else, because asking a
  provider to describe its own schema sends nothing an engine has to plan.
  That is what lets grounding reach every engine the read-only profile refuses for want of `queryReadOnly`, and it still cannot narrow any workflow's reach: the profile whose acquisition would be refused is never the profile that capture asks for while every engine whose overlay supplies a `catalogCapture` is on the review record, which the shipped record is and the language census holds; on such an engine off the record the capture is refused and the run begins ungrounded, as said above.
  An agent run that sends statements on Kubernetes or MongoDB, whose statement language is not SQL, takes the provider reading under `agent-read-only` instead (`groundsUnderExecutionProfile` in `src/lib/agent/tools.ts`), so a connection whose boundary its provider cannot prove is refused at the grounding.
  On every engine, a statement-sending agent run whose grounding the execution profile refuses ends there, before its first model turn, under the run reason of the refusal's own code, while a plan run and an operations run whose grounding is refused begin ungrounded.
  Everything else about
  the three acquisitions is identical: the same `readOnly: true` open, the same optional
  least-privilege `agentUser`, and the same profiled cache, so neither an operations run nor an
  editor replay is ever handed the editor's writable pool.
  The one fact a provider may read beyond that is `sendsStatements`, which the factory derives from the same requirement (`executionContextFor`): MongoDB proves its user at open only under the two profiles that send statements, so an operations run, MCP `inspect_schema` and a plan run's grounding open a MongoDB connection unverified, as the editor does.
  **Plan mode grounds itself the same way**: the server reads the schema, and on PostgreSQL and SQLite the engine's estimated statistics beside it, before the model's first turn, so a plan run is now ordinarily grounded on every engine, including every engine where an agent run cannot read anything at all.
  What is left of the old engine
  rule is narrower and still worth stating: the engine no longer decides WHETHER a plan run is
  grounded, only whether it is grounded through a composed statement or through its provider, and
  whether it gets statistics. A run whose reading fails — a provider that cannot describe itself, a
  description that overran the time the run granted it, a refusal — begins anyway, is told which of
  those happened, and acquires nothing further. The model is
  toolless in either case, so nothing it writes reaches a database.

This document describes what the runtime *does*. The security matrix rows that cover it are 3.4 and
3.5 in [`docs/SECURITY.md`](./SECURITY.md) — both marked **Partial**, with the reasons stated there;
everything the runtime does **not** do yet is listed under
[Known limitations](#known-limitations) with the backlog entry that owns it.

Two companion pages carry what this one deliberately does not:

- [`docs/AGENT_GUIDE.md`](./AGENT_GUIDE.md) — **the user guide.** What a run is, the five
  workflows, what "answered" means, what the budget meter's numbers are, and how to run the agent on
  a local Ollama model. It describes the surface in the application's own words; this document
  describes the machinery under it.
- [`docs/AGENT_DATA_FLOW.md`](./AGENT_DATA_FLOW.md) — **what leaves the machine**, written from call
  sites: which message carries what, to which provider, where the fence applies and where it does
  not.

## Table of Contents

- [Agent Runtime — LibreDB Studio](#agent-runtime--libredb-studio)
  - [Table of Contents](#table-of-contents)
  - [Turning it on](#turning-it-on)
  - [What a run is](#what-a-run-is)
    - [The conversation a run belongs to](#the-conversation-a-run-belongs-to)
    - [What a plan run knows](#what-a-plan-run-knows)
    - [What the inventory is an inventory OF](#what-the-inventory-is-an-inventory-of)
    - [The statement a plan run drafts](#the-statement-a-plan-run-drafts)
  - [Durability and resume](#durability-and-resume)
    - [A drive that dies before the loop](#a-drive-that-dies-before-the-loop)
  - [The tool set](#the-tool-set)
    - [On a Kubernetes connection](#on-a-kubernetes-connection)
    - [On a MongoDB connection](#on-a-mongodb-connection)
    - [The query-optimization template](#the-query-optimization-template)
    - [The database-assessment template](#the-database-assessment-template)
    - [The operations template](#the-operations-template)
    - [The data-analysis template](#the-data-analysis-template)
    - [Presenting an answer](#presenting-an-answer)
    - [Handing the answer to the editor (auto-execute)](#handing-the-answer-to-the-editor-auto-execute)
    - [What the fence is proved to hold against](#what-the-fence-is-proved-to-hold-against)
  - [What bounds a run](#what-bounds-a-run)
  - [Supported models](#supported-models)
  - [The model side](#the-model-side)
    - [What a refused model looks like in the app](#what-a-refused-model-looks-like-in-the-app)
  - [Whether the run answered](#whether-the-run-answered)
    - [The eval harness](#the-eval-harness)
  - [What the removed AI panels did that a run does not](#what-the-removed-ai-panels-did-that-a-run-does-not)
  - [HTTP surface](#http-surface)
  - [The surface in the app](#the-surface-in-the-app)
  - [Deployment](#deployment)
  - [Package boundary](#package-boundary)
  - [Language packs](#language-packs)
  - [Module map](#module-map)
  - [Known limitations](#known-limitations)
  - [Related documentation](#related-documentation)

## Turning it on

**There is nothing to turn on.** Availability is derived from two conditions, both checkable at
request time, and `GET /api/agent/config` reports which one is missing:

1. **A model is configured** — `validateConfig(resolveConfig())` from `src/lib/llm` does not throw.
   With the defaults that reduces to `LLM_API_KEY` being set.
2. **The durable ledger has a writable path** — for the `local` backend, the directory
   `WORKFLOW_LOCAL_DATA_DIR` names can be created and written. **For the Postgres backend this
   condition is not checked at all** (B31): the only way to check it is to open a connection, and
   this answers on every page load, so the probe accepts the backend on the strength of the variable
   alone. That is a carve-out, and it is reported as one — the probe's answer carries
   `ledgerVerified: false` there, so nobody reads `{"enabled": true}` as "a database was reached".
   With an unreachable `WORKFLOW_POSTGRES_URL` the rail still appears and the first Start still
   fails (see [HTTP surface](#http-surface)).

**A third condition, not covered by `/api/agent/config`, gates the Start button itself:** the connection being investigated must be a seed connection the server lists itself, from a seed file, platform discovery or the built-in samples ([SEED_CONNECTIONS.md](./SEED_CONNECTIONS.md)), and still match the copy the server holds.
`STORAGE_PROVIDER` does not change this, in either direction.
A connection created in the UI stays ineligible with `STORAGE_PROVIDER=sqlite` or `postgres`, although its row is then stored on the server, because a run resolves only a `seed:<id>` and never reads user storage.
A seed connection is eligible with the default `STORAGE_PROVIDER=local`.
`resolveAgentRunConnectionId` (in [`src/hooks/use-connection-payload.ts`](../src/hooks/use-connection-payload.ts)) decides this in the browser, and for any other connection Start stays disabled no matter what the two conditions above report.
[What a run is](#what-a-run-is) gives the full rule and the reason for it.

**Governance mode holds the agent off.**
With `GOVERNANCE_SOURCE` set (see [GOVERNANCE.md](./GOVERNANCE.md)) this version runs no agent, whatever the two conditions above, `LIBREDB_AGENT_ENABLED` and the AI configuration say, until a later Studio release runs the agent under governance.
`GET /api/agent/config` answers `{"enabled": false, "reason": "GOVERNANCE_HOLD", …}`, and every other agent route answers `404` as it does with the agent switched off.
The boot check of governance mode refuses `LIBREDB_AGENT_ENABLED` switched on as well, and the hold stands even where that check did not run.
A control plane may set the runtime setting `agent.enabled`, which wins over `LIBREDB_AGENT_ENABLED` once the hold is lifted: `false` switches the agent off with `OPERATOR_DISABLED`, and `true` still needs a configured model and a usable ledger, which stay in the environment.
While the hold stands the setting has no effect, so a control plane shows it read-only and Studio's admin status reports it as held, with the note that MCP and agent governance ship in v1.1.

The owner ratified this in
[#331](https://github.com/libredb/libredb-studio/issues/331#issuecomment-5277689616), and the reason
is the removal that came with it: once the NL2SQL and Autopilot panels were gone,
`LIBREDB_AGENT_ENABLED` unset no longer meant *the agent is off*, it meant *the product has no AI at
all*. A boolean default-on was rejected for the opposite failure — it renders a rail in deployments
with no model key, where the first Start fails.

**The upgrade risk, stated plainly:** an operator who already had `LLM_API_KEY` set for NL2SQL gets an
agent without asking for one. That is why this ships in the same release as the removal, and why
`LIBREDB_AGENT_ENABLED=false` is documented as the sentence that follows.

The two server-side variables that remain are documented with their accepted values in
[`.env.example`](../.env.example). Neither is `NEXT_PUBLIC_`: the browser discovers whether agents
run by asking `GET /api/agent/config`, the same way it discovers the storage mode.

| Variable | Default | Meaning |
| --- | --- | --- |
| `LIBREDB_AGENT_ENABLED` | unset (derive) | The explicit **off**-switch. `false`/`off`/`0` mean no agent even with AI configured — the supported way to keep the AI configuration and decline the agent. `true`/`on`/`1` are still accepted and mean the default; they cannot conjure a model, because an override that renders a rail whose Start must fail is the outcome deriving exists to prevent. An unrecognized value warns and is ignored. |
| `LIBREDB_AGENT_THREAD_CONTEXT` | unset (on) | Whether a run may be told about the **conversation** it belongs to. A follow-up asked on the same connection continues the previous run's thread: the earlier steps' objectives and the most recent step's report are derived server-side from those runs' own ledgers and handed to the model fenced. Set `false`/`off`/`0` where no question's context may reach another. Every run then opens on its own and the rail SAYS so — a user who asks a follow-up is told the conversation is switched off on this server, rather than being left to infer it from an answer that does not resolve. `GET /api/agent/config` reports the state to an **admin** session, beside `modelTuning` and for the same reason: an operator who switches something off must not hear silence, and `curl` is how they check. It is deliberately not sent to every session — the sentence a USER needs comes from the run's own `thread.declined` at the moment their follow-up was not read as one, which is where it means something. An unrecognized value warns and is ignored, the same two-sided rule `LIBREDB_AGENT_ENABLED` follows: a typo must neither take a working surface away nor turn one on. It is the operator's counterpart to the control the user already has — the rail names the run being continued and offers "new conversation" beside it. |
| `WORKFLOW_TARGET_WORLD` | unset (`local`) | Durable backend for run state. Exactly two values are accepted: `local` (zero-config, on-disk, **single instance**) and `@workflow/world-postgres` (opt-in, multi-replica, needs `WORKFLOW_POSTGRES_URL`). Anything else is **refused**, not defaulted. |
| `AGENT_MODEL_TURN_TIMEOUT_MS` | unset (`90000`) | How long **one** model call may take before the drive stops waiting for it. Raise it for a LOCAL model: the default was chosen against hosted APIs, where a turn lands in seconds and a 90-second wait only ever means a request that is not coming back. Measured across 25 Ollama models on six surfaces, **nine** runs ended `model-timeout` with the model still working — one of them a reasoning model in plan mode, which holds no tools at all, cut 92 s into its **first** turn with a zero-event ledger. Those runs are scored as having answered nothing, which is a fact about this ceiling and not about the model. A value that is not a positive whole number is **ignored** and the default stands; a value is capped just under half the smallest workflow deadline, because a run has to be able to take two turns to finish. |
| `AGENT_MODEL_TUNING_PATH` | unset | A JSON document of measured per-model settings, layered over the ones Studio ships with. Studio carries a document recording what specific models were measured under — turn limit, how many readings before it is asked to report, whether an empty turn is asked again — and a model not named in it is driven with the defaults, which is the honest treatment of a model nobody has measured — bar two settings whose gates are reachable only on a run that has already fallen short, where an absent entry is read as the absence it is rather than as a value somebody wrote. This is how a model Studio has never measured gets settings somebody else measured: mount a file in the same shape and restart, with no Studio release and no code change. Merged **per model and whole** — an entry here replaces the shipped entry for that model rather than contributing one field to it, because half of one measurement beside half of another is a configuration nobody has run. A file that is missing, unreadable or off-schema is **ignored** and the shipped measurements stand — which is the one setting here that fails **open**, so it is also the one that reports itself: `GET /api/agent/config` tells an **admin** session what became of the document (`{"modelTuning":{"state":"applied"\|"ignored"\|"unset",…}}`, with the path and the parser's reason), because an operator who mounts a file and is told nothing will believe it is in force. It carries numbers and switches only: the sentences the drive says to a model stay in Studio, so supplying this file cannot change what Studio tells a model. On Kubernetes the chart mounts it for you — see `agent.modelTuning.*` in [`charts/libredb-studio/README.md`](../charts/libredb-studio/README.md). The document's own contract — every setting, its bounds, what happens to a key this build does not implement, and the example to start from — is [`docs/llms/model-tuning.md`](llms/model-tuning.md). |
| `WORKFLOW_LOCAL_DATA_DIR` | unset — but the packaged artifacts set it: `/app/data/workflow` from the Helm chart and (from an app version later than `0.11.0`) the container image, `~/.libredb-studio/workflow-data` under `npx`. The SDK's own fallback, which those replace, is `.workflow-data` relative to the working directory. | Where the `local` backend keeps run state, and therefore the second condition above. See [Deployment](#deployment) — the SDK's fallback is wrong in a container and wrong under `npx`, so no artifact leaves it in force. |
| `LIBREDB_AGENT_RESUME_SWEEP_INTERVAL_MS` | unset (`60000`) | How often the resume sweep looks for runs a dead process left `running` and drives each one again, in-process (backlog B9). A value that is not a positive whole number is ignored and the default stands. |
| `LIBREDB_AGENT_STALE_RUN_AFTER_MS` | unset (longest run deadline + 120 s) | How old a running run's last ledger **activity** must be before the sweep claims it (B9). Whether it is *unowned* is the claim's decision, not the staleness reading's: a still-live drive refuses the sweep at claim time. A value that is not a positive whole number is ignored and the default stands. |

The refusal is not pedantry. The workflow runtime reads that variable itself and treats any value
other than its own keywords as a **module specifier to `require()`**, so the allowlist in
`src/lib/agent/config.ts` is what stops a stray value from loading arbitrary code into the server —
and it is also what keeps the running backend equal to one of the two ratified ones.

One further variable is read but never set by you: `VERCEL_DEPLOYMENT_ID`. If a hosting platform
sets it and `WORKFLOW_TARGET_WORLD` is absent, the runtime would silently pick that platform's own
hosted backend, so the agent refuses to start until the backend is stated explicitly.

**Model configuration is the existing one.** The agent resolves its model through `src/lib/llm`'s
own resolution (`LLM_PROVIDER`, `LLM_MODEL`, `LLM_API_KEY`, `LLM_API_URL`, `LLM_MODEL_EFFORT`), the same keys that used
to power NL2SQL, and the same resolution `src/lib/agent/config.ts` asks whether a model is configured
at all, so there is one answer rather than two that can disagree. There is deliberately no second
settings surface
and no agent-specific provider variable, and the provider packages' own ambient fallbacks
(`OPENAI_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY`, `OPENAI_BASE_URL`) are explicitly neutralised so
an ambient key cannot authenticate a run against a provider nobody configured.

**OpenAI is called through the Responses API; every other kind is not.**
The `openai` kind posts to `{LLM_API_URL}/responses`, because GPT-6 tool calling lives there: GPT-6.1 Sol and GPT-6 Astra take no function tools on Chat Completions, and GPT-6 Sol and Luna take them there only without reasoning.
Every call is sent `store: false`, so OpenAI keeps nothing a run sends, and the encrypted reasoning each turn returns is replayed with the next.
`ollama` and `custom` stay on `{LLM_API_URL}/chat/completions`, which a self-hosted endpoint serves and the Responses API is not.
`LLM_MODEL_EFFORT` (openai only: `none`, `minimal`, `low`, `medium`, `high`, `xhigh` or `max`) sets the reasoning effort and wins over a model profile's quiet switch.
An effort the configured model does not take is never sent at another effort.
Building the model raises it as a configuration error, before any request, when the AI SDK knows the answer: `createAgentModel` asks the SDK's own request preparation, offline, whether the model takes the effort, so the SDK's per-model table decides and no copy of it lives here.
That table covers GPT-6 and later, and the SDK refuses any effort for a model it does not count as a reasoning model (`gpt-4o`).
For the other reasoning models (GPT-5.x, the o-series) it has no table and the effort is sent as configured, so an effort OpenAI does not take comes back as OpenAI's own error on the run's first turn (measured 2026-10-19: `gpt-5.4-mini` answers `minimal` with a 400).
Where the SDK does know, the start gate builds the model in every mode, so an Agent or Plan run is refused at start with HTTP 503 and the sentence naming the efforts the model takes, not with a capability refusal that would blame the model and offer Plan mode.
A turn still reads its own call's warnings and raises the same error, for an effort that reaches a call some other way, a profile's quiet switch.
The workflow classifier's one call is capped at 1024 output tokens on the `openai` kind and 16 on every other, because the Responses API counts reasoning against the cap and a reasoning model spent 16 thinking (`CLASSIFY_MAX_OUTPUT_TOKENS_RESPONSES` in `workflow-classifier.ts`, with the measurement).
`agentProviderOptions` in `src/lib/agent/model-adapter.ts` is the one place these options are built.

**"Configured" is a network-free check, and it has one blind spot worth naming.** `validateConfig`
requires no key for `LLM_PROVIDER=ollama` and defaults the URL to `localhost:11434`, so that
configuration reports the agent as available whether or not an Ollama server is actually listening.
Fixing it would mean issuing a request from a visibility probe that runs on every page load; instead
the model is reached where a run starts, and the capability gate (see
[The model side](#the-model-side)) is what refuses a model that cannot do the job.

## What a run is

A run is opened with a **mode**, a **workflow type**, an **objective** and a **connection
id**. Mode and workflow type are two independent axes and are deliberately never merged into
one field: a planning run of a query optimization and an agent run of one differ in what they
may **do**, not in what they are **for**, and a single field would have to enumerate the
product of the two (#325).

The mode is HOW a run executes:

- **`planning`** — the model reasons about the objective and produces a statement the user runs
  themselves. Its tool set is **empty**, and that is decided on the server from the run's persisted
  mode; a client-supplied tool list has no way in, because there is no parameter for one. The
  server does read this connection's schema before the first turn — its catalog on the two dialects
  the composer serves, its provider's own inspection everywhere else, plus estimated statistics where
  the engine holds any — see [What a plan run knows](#what-a-plan-run-knows) — so the mode's property is not "it reaches
  no database" and never really was: **a planning run runs no statement of the user's, writes
  nothing, and hands every statement it drafts to the user to run themselves.**
- **`agent`** — the model receives the read-class tools below and investigates.

The mode is fixed when the run is opened. A later request cannot widen a planning run, and the
tool-selection function is re-checked at the execution seam, so a caller holding a tool context
still cannot execute a tool the selector would never have offered.

The **workflow type** is WHAT the run is for — `investigation` (the default),
`query-optimization`, `database-assessment`, `operations` or `data-analysis` — and it is fixed at start for the same reason and by
the same mechanism. Both `selectAgentTools` and `verifyRunGoal` are functions of the run's own
persisted value, so there is no parameter through which a workflow could arrive twice, and no other
route accepts one. It is **optional in the request body**: omitting it opens an investigation, which
is what every run written before the field was.

Two properties are worth stating, because both are easy to assume the other way round:

- **Mode decides before the workflow does, and the two are still independent.** Planning is toolless
  whatever the run is for, so a workflow type is never a way to give a toolless run a tool, and never
  a way to hold it to a bar requiring evidence. It does still decide what the run is ABOUT: the
  system prompt states the workflow's objective in **both** modes and its tool rules only where there
  are tools, so a planning run of a query optimization — "how would you make this faster?" — is an
  ordinary thing to ask for. The rail offers the workflow control in both modes for the same reason.
  What the workflow does decide in planning is the **deliverable**: each SQL variant's `planDeliverable` in
  `agent-manifest.ts`, total over the workflow types, names the statement each plan is
  asked for — the rewritten statement for a query optimization, the statement that measures the
  concern for an assessment — with `operations` the one member whose deliverable is prose, because no
  reading of that workflow can be REQUIRED to be a statement: it deliberately runs on engines where
  none is one. Two narrower reasons have been retired by live runs. "That workflow captures no
  schema" went with #411. "An operational reading is not a statement" went next: it is true of Redis
  and MongoDB and false of PostgreSQL, where `pg_stat_activity` and `pg_stat_user_indexes` are
  ordinary objects a user selects from — so a plan of this workflow now MAY fence a statement where
  the engine expresses the reading as one, while still being judged as prose and still exempt from
  the planning statement rule. See [What a plan run knows](#what-a-plan-run-knows).
  Being total is the point: adding a workflow
  stops the file compiling until someone decides what a plan of it should produce.
- **The field is required on the record and optional on the ledger header.** The fold always
  produces a workflow type, so every reader has one and none has to know which generation of writer
  produced its run. A header without one folds to `investigation`, and that is a READING rather than
  a fallback: an investigation is the only thing this runtime could do when those ledgers were
  written. `tests/unit/lib/agent/ledger-compatibility.test.ts` asserts it against a REAL pre-change
  ledger — a run driven in a browser on 2026-08-12, copied out of `.workflow-data` verbatim — rather
  than against a hand-written approximation of one.

Composing claims that rest on something the run actually read is the baseline **every** workflow has
to meet. A template adds to that baseline rather than replacing it — see
[The query-optimization template](#the-query-optimization-template) — with one stated exception:
`operations` drops the baseline's emptiness clause, because an empty operational reading is an
answer rather than an absence of one. See [The operations template](#the-operations-template).

A run's **actor** — the session and role that opened it — is written into the run's own record at
start, and every later authorization decision reads it from there. Not from the request that resumes
the run, and not from the drive credential. That is why an agent run requires a server-resolvable
connection: a connection that exists only in a browser cannot be rebuilt by a process resuming
somebody else's run, and no credential is ever persisted (only the connection id).

Which connections qualify is decided in the browser before a run is opened, by
`resolveAgentRunConnectionId` (`src/hooks/use-connection-payload.ts`):

- an **admin-managed** seed connection: the server's copy is authoritative and not editable in the UI,
  so `seed:<id>` means the same database on every resume;
- the **editable copy of a seed** — what a zero-config deployment ships — but only while the copy
  still matches the descriptor the browser last fetched from the server. Every field deciding which
  database is reached and as whom is compared, the optional agent credentials included;
  presentation-only edits (name, colour, group, environment) do not disqualify it. Note what that
  sentence does *not* say: the comparison is against a snapshot, so an operator who repoints a seed
  server-side is not seen until the browser fetches again;
- nothing else. A connection the user typed in reaches the rail as unresolvable, and so does a seed
  copy edited to point elsewhere; the rail says so rather than opening a run.

The middle case is why this is a comparison and not a bare "has a seed id". The server resolves
`seed:<id>` to its OWN descriptor, so a run started on a copy the user had since pointed at another
database would investigate the seed and report on it as though it were the one on screen.

**A server-level PostgreSQL connection reads one database per run** (#1530): the rail sends the
active database as `catalog`, the route requires it there, and the run records it, so its drives and
its hand-over read that database alone and its connection identity names it.

**Each engine declares the form of the agent's own credential** (`ProviderCapabilities.agentCredential`, the `AgentCredentialForm` forms in `src/lib/db/types.ts`), and `acquireExecutionProfileProvider` refuses a credential in a shape its form does not take before the provider connects, with `AGENT_CREDENTIAL_UNRESOLVABLE`.
Studio reads the form from the engine record's `grants.agentCredentialForm`, its grant against the engine's legacy row in the grant register, never from the built provider, and a census holds those rows equal to every provider's declaration.
Absent, the form takes `agentUser` and `agentPassword` together.
`"token"` takes `agentPassword` alone as a bearer token: Kubernetes, Qdrant, Weaviate, libSQL and InfluxDB 3.
`"service-account-key"` takes `agentPassword` alone holding a service-account key JSON, and refuses an access token or a user's own credential, whose scope Studio cannot read: BigQuery.
`"dedicated-user"` takes both, with an agent user other than the connection's own: S3, whose agent key is an access key ID and secret of its own, since an agent key ID equal to the connection's names the same key; Snowflake takes it when it joins agent mode, with the agent user's PAT as the agent password; its key-pair sign-in reads `privateKey`, which the agent credential does not reach today, so an agent key pair waits on that PR extending the form or the overlay (D324).
`"none"` refuses any agent credential, on an engine with no user to sign an agent in as: LibreDB.
Every other engine keeps the user-and-password form until its own agent change decides otherwise, and in every form an agent credential beside a connection string is refused with `AGENT_CREDENTIAL_WITH_CONNECTION_STRING`, because the connection string's own credential would win.
The forms bound what an agent credential may be; a run reaches one through its seed, whose `agentUser` and `agentPassword` the seed file sets per connection on a managed seed, resolved as `password` is (`docs/SEED_CONNECTIONS.md`, "An agent credential").

### The conversation a run belongs to

**Every run belongs to a conversation**, and most belong to one of their own. A run opened on its own
is a thread of ONE named after itself; a follow-up question asked on the same connection CONTINUES
the thread the previous run belonged to. The rail sends that run's id, the route derives the context
server-side from its ledger, and the new run's header records the result as `thread`
([`src/lib/agent/thread-context.ts`](../src/lib/agent/thread-context.ts)).

**The thread is a linked list in which every node carries its own prefix.** A run's header holds the
whole chain before it, so following the tail yields the conversation entire and nothing has to
enumerate anything — which matters, because the store has no enumeration to offer. Two consequences
follow directly. The chain is **single-connection by induction**, since every link verified the
connection at its own open. And **threads fork harmlessly**: two tabs continuing the same run both
produce a thread whose prefix is that run, so the conversation becomes a tree in which each branch is
self-consistent, with no shared mutable state to conflict over.

**What a run is handed has two halves, drawn from different places.** The **spine** is every step's
objective, oldest first, and it comes off the header for free. The **evidence** is the most recent
step's report, and it comes off the record the route already loaded. Older steps' reports are
deliberately not carried: that would be one ledger read per step for the half the spine already
supplies — and the spine is the half a later step actually lacks, because a transformation step
("chart those", "export it") has an objective that is itself a pronoun, so the plain statement of
intent lives further back.

The block is fenced when the model reads it, so a pronoun or a demonstrative ("those groups", "it")
either resolves against the conversation or is refused for lack of a referent rather than answered as
if the question were new. The model is also told, outside the fence, that earlier steps list only what
was ASKED and not what was found — without that sentence this design would create its own false
impression, since a listed step reads as a step whose findings are in hand.

**Nothing is truncated silently.** `AGENT_THREAD_CONTEXT_MAX_CHARS` (4000) bounds the block, the spine
may take at most 75% of it so the newest report always has room, `AGENT_THREAD_MAX_STEPS` (20) bounds
the chain, and a carried objective is capped at `AGENT_THREAD_STEP_OBJECTIVE_MAX_CHARS` (200). Each of
those is stated in the text where it applies. The budget is additionally an optional per-model key in
`AGENT_MODEL_TUNING_PATH`, because the value that is right depends on the model's context window —
and **no measured value ships for it**, so the compiled default drives every model until an operator
measures their own.

**Continuing a conversation is an enhancement, never a precondition.** `previousRunId` is attached by
the rail on its own, so a predecessor that cannot be reached must not take down the question the user
did type: a shape error refuses, and every runtime condition DEGRADES — the run opens carrying no
conversation, and the header records `declined` as `"unavailable"` (the run does not exist, is not
this session's, is on another connection, was established against another database, has not ended, or
names an id the ledger refuses),
`"disabled"` (`LIBREDB_AGENT_THREAD_CONTEXT`) or `"error"` (an unreadable ledger). The value is
persisted rather than answered once, so a reload still has the notice to show, and the rail says which
happened rather than going quiet.

**A conversation is checked against the DATABASE, not the record.** Every link used to check
`connectionId` at its own open, which is an identity check on the RECORD: a saved connection edited to
address another server keeps its id, so a follow-up was handed the earlier steps' claims about the old
database while reading the new one — nothing refused, nothing wrong to look at. Each run therefore
records `connectionIdentity`, the same fingerprint the held context snapshot is filed under: engine,
host, port, database, service, instance, role, BigQuery location and the SSH tunnel the database is reached through, and
deliberately not the password. A follow-up whose database does not match its predecessor's declines as
`"repointed"` rather than carrying it. Rotating a credential or renaming a connection is the same
database and keeps the conversation, and a predecessor that recorded no identity at all is carried
rather than refused — no conversation in flight across a deploy is ended by a silence. A user's
finished conversations are listed by the run-history surface under the rail's header, which reads the
per-actor history index stream (`src/lib/agent/history.ts`); each conversation's steps come off that
index and a reopened report is served by `GET /api/agent/runs/{runId}` as usual.

A run emits a closed set of **semantic events**, and they are the whole of what the UI renders:
`run-started`, `driver-resolved`, `context-captured`, `context-unavailable`, `statement-drafted`,
`plan-statement-drafted`,
`tool-invoked`, `tool-completed`, `tool-refused`, `report-composed`, `closing-statement`,
`run-finished`, plus the four a single workflow's own tool writes — `plan-comparison`,
`recommendation`, `table-profiled` and `answer-composed`.

**A tool call refused before anything was sent settles as `tool-refused` with class `not-sent`**,
carrying the tool's reason code and the sentence the model was told: arguments that do not parse, a
command the language's reader or the run's inventory refuses, a spent deadline, a repair ledger
declining a fingerprint. These used to settle nothing, which left a lone `tool-invoked` on the
timeline with no outcome and no reason, so the model was told why and the user was not; measured on
2026-10-17, MongoDB runs met 19 of their 21 refusals there, because a command envelope is checked
before the engine. The rail shows it as "Refused before the database", it counts no statement and no
repair attempt, and a repeat of the call is answered from the ledger with the same reason. A step a
dead process left with no outcome is still told apart: its outcome is unknowable, and it is said so.

**A statement the provider refused before sending it stays a `database-error` refusal, marked `sent: false`.**
A provider whose own read-only fence will not send a statement raises `RefusedBeforeSendError` (`src/lib/db/errors.ts`) rather than a plain `QueryError`, and the run read allowance's refusal is one.
A provider doc whose fence raises it names which of its refusals do; a refusal raised after the database answered, such as a row or byte budget, is not one.
The tool layer records the provider's sentence as `message` and `refusedBy: "provider"`, and tells the model, in a fence of its own naming the provider ("PostgreSQL provider, bundled with Studio"), that the statement was refused before it was sent and the database was not asked; the read allowance's sentence is this server's own, said unfenced and recorded `refusedBy: "studio"`.
MCP answers a provider's refusal behind a notice naming the provider.
It still counts a statement and a repair attempt, because the run spent the execution and the rewrite is the model's to author.
Every `database-error` refusal also carries `record`, the failure's error record (`src/lib/db/error-record.ts`): its kind, code, outcome and, where its text was not withheld, its SQLSTATE and the engine code a provider package's raised kind carries, and the tool layer decides what the failure is by that record, never by `message`.

**A provider's row or byte budget refusal is database content; Studio's own is Studio's.**
A provider that refuses its own answer by the row, byte or time budget raises the class of that budget (`RowBudgetRefusal`, `ByteBudgetRefusal`, `TimeBudgetRefusal`, and SQL Server's `CutValueRefusal` and `SerialisedResultRefusal` in `src/lib/db/errors.ts`), each a `QueryError` with an error kind of its own, and the tool layer fences that sentence as database content relayed by the provider, as it fences any engine error.
Two refusals keep the class they had: a budget refusal a provider makes before it sends anything stays a `RefusedBeforeSendError`, kind `refused-before-send`, and Prometheus's time refusal stays a `TimeoutError`, kind `timeout`.
Studio's core holds every answer to the same budgets and to the time the run granted, and raises its own refusals as `StudioRowBudgetRefusal`, `StudioByteBudgetRefusal` and `StudioTimeBudgetRefusal`, one for each budget, each a subclass of the provider's class of that budget with an error kind of its own; the statistics read outlasting its time raises `StudioTimeoutRefusal`.
Every statement the run sends runs through the host core's read-only execute on a read-only statement session (`runReadOnlyExecute` in `src/lib/api/read-only-execute.ts`), whose deadline is the time the run granted, and its rows and bytes are held by the same check the other budgeted readings pass (`holdReadOnlyRows` in `src/lib/db/operations/read-only-statement.ts`).
Only core constructs these four classes, so the tool layer tells them apart by class, never by text, says the sentence unfenced in this server's voice, and records `refusedBy: "studio"` on the sent statement.
A resumed run is told such a refusal in this server's words too, and any other failure of a sent statement fenced as the database's.
The rail shows it as "Refused before the database" with that sentence as the detail, not as "The database refused the statement", and a repeat of the call is answered from the ledger in the same words.
A resumed run is told to draft a statement that does not do what the refusal names, an allowance refusal included, because the ledger keeps the sentence and not which advice the model was first given.
MCP answers a fence's refusal as `mcp_statement_refused` and the allowance's as `mcp_result_too_large`, both in this server's words, never behind the untrusted-content notice as the database's error.
The row-cap advice that follows a refusal is given only for a row budget class, the provider's or Studio's, and any other failure gets none, even one whose text quotes a row budget sentence.
It names the bound that refusal's own sentence states, never the run's row budget, because a provider may refuse at a lower bound of its own (InfluxQL's cell cut, a search engine's result limit).
A row budget refusal whose sentence states no bound gets no row advice, since no LIMIT is known to pass.

**`driver-resolved` says what drove the run**, and it exists because a finished run used to say
nothing about that: no event and no record field carried the model id, so "these settings were
measured" — the product's whole claim about a model — was not checkable from the run that used them.
It carries the model, its provider, and where the settings came from: `bundled`, `operator` with the
document's path and a digest of the bytes as read, or `operator-ignored` with the path when a
document was configured and could not be used. The last is its own case on purpose — a run driven by
the shipped settings because nobody configured a document, and one driven by them because the
operator's could not be read, behave identically and mean opposite things.

**`context-unavailable` says a capture was REFUSED**, and it is a separate kind rather than a
`context-captured` carrying an absence. A refused capture read nothing, so it has no fingerprint and
no table count - writing `tableCount: 0` would state that the database has no tables - and three
readers take `context-captured` as proof an inventory exists (`reusableSnapshot`, the grounding check
the tools layer applies to a citation, and the rail's own capture line). It carries the reason code,
the capture's own one-sentence diagnosis, and, where the row budget is what refused the read, both
numbers: rows projected against rows allowed. Before it, a plan run whose capture was refused left
nothing at all between the drive starting and the run ending, so the rule this document's setup guide
states about ledgers - that the ledger is the authority on what a run did - held only for captures
that succeeded, in exactly the case an operator has to diagnose. The reason code and the sentence
never depend on parsing anything.
The two numbers are recorded only when the refusal's class is a row budget's, the provider's or Studio's, as its error record says, and are read from that refusal's own sentence, which is pinned by a test that drives a real over-budget read rather than by a copy of the sentence.

It is written **once per drive** rather than once per run, because a resume picks the model up from
the configuration as it stands then: a run resumed after an operator changed it carries one entry per
stretch, and two that disagree are the fact worth finding. The rail renders the model and not the
provenance — a mounted document's path is server topology, and it belongs to whoever reads
`GET /api/agent/config` rather than to whoever asked the question.

**`plan-statement-drafted` is planning mode's own**, and is deliberately not `statement-drafted`:
that kind promises a `stepId` tying a draft to the tool invocation that sent it, and a toolless run
has none. See [The statement a plan run drafts](#the-statement-a-plan-run-drafts).

**`closing-statement` is the model's closing prose, and it is deliberately not a report.** It carries
no citations and claims none, which is why it has its own kind rather than a lenient
`report-composed`: a claim without evidence is inexpressible by design, and planning mode — which has
no tools and so can never produce evidence — could therefore never say anything at all. Its whole
output is one of these. An agent run's is an aside, except when it is the only thing the run left
behind, which is exactly when it is worth seeing. It is written only when the prose is non-empty.

**`run-finished` carries how the loop ended**, as `stopReason`: `report-composed`, `model-stopped`,
`cancelled`, `deadline-exceeded`, `model-timeout`, `model-output-limit` or `turn-limit`. This is what
separates *succeeded* from *answered* — a run that stopped because the model composed a cited report
and one that stopped because the model had nothing more to say are both `succeeded`, and only this
says which. The rail reads it and states the difference. The STATUS word is deliberately not the
thing that carries it — [Whether the run answered](#whether-the-run-answered) is the field that
does, beside the status rather than instead of it.

`stopReason` sits beside `reason`, which says why a drive died before or outside the loop. They
answer different questions and are mutually exclusive in practice; when both are present, `reason`
is the one a user reads, because a dead drive is the more specific account of an ending.

**What a `stopReason` MEANS depends on the mode**, and `model-stopped` is where the two part company.
In agent mode it is a shortfall: the model had a report tool and did not use it. In planning mode it
is the successful ending — planning is toolless, `compose_report` does not exist there, and stopping
once the plan is written is the only way a good planning run can end. The rail therefore words that
one ending per mode (#350); every other ending is a shortfall in either mode, because a planning run
that ran out of time produced no plan either.

### What a plan run knows

**A plan run grounds itself.** Before the model's first turn the server reads this connection's
schema, and on PostgreSQL and SQLite the engine's own estimated statistics too, through the same
audited, budgeted path an agent run's `inspect_schema` takes. The model is handed no tool and reads
nothing further.

**There are TWO readings, and which one runs is the dialect's decision** (#414). On the dialects
that supply a `catalogCapture` (`src/lib/agent/languages/sql/engines/`) — PostgreSQL and SQLite — the server composes catalog statements and executes
them under `agent-read-only`. On every other dialect it invokes `db.schema.read`, a sixth operation
descriptor whose whole input is empty: it acquires `agent-operations`, walks the connection's own
object surface — the same reading the sidebar performs when it lists your objects — and returns the
structure rather than rows to reassemble. Both go through `runAuditedAgentCall`, so both meet the
same mode check, deadline admission, budget clamp, audit and artifact; there is no second, unaudited
path to an engine. The two do NOT converge, and that asymmetry is structural: the composed path is
audited statement by statement, carries foreign keys the provider path cannot on an engine that
declares none, and SQLite's inventory is parsed out of stored DDL the provider does not expose the
same way.

**The provider path IS the object surface, and that is what says what each entry IS** (#789). The
flat reading it replaced answered one list of names, the way a composed `information_schema.columns`
read still returns a view's columns beside a table's with nothing to tell them apart. So a run was
handed a view, a materialized view, a Redis key grouping and a Druid datasource under one word, and
#414 measured what a model does with that: it drafted `KEYS user:*` against a row nobody had named.
`readObjectInventoryForGrounding` asks the provider's own object surface instead:
`listContainers` down to the declared depth, then `countObjects` per container, then `listObjects` for
each kind the count did not answer zero for. It runs under the SAME `db.schema.read` descriptor, with
its own fingerprint source, because it is a schema read and an operator denying that descriptor means
to deny this too.

**It is taken on the provider path only, and the read-only envelope is what decides that: the composed
path reads the kind itself.** The object surface is reached through the four curated provider methods,
and each of them sends its catalog statement through `provider.query`: no provider routes those through
`queryReadOnly`, so there is no read-only transaction for them to arrive inside. On the engines the
provider path grounds that costs nothing, because their whole grounding is already one curated call
under `agent-operations`, the profile that exists because `agent-read-only` is refused for a provider
with no read-only statement path. On PostgreSQL and SQLite it is not free: there the run's posture is
that every statement it sends arrives inside `BEGIN READ ONLY`, down to the provider declining a bare
EXPLAIN-format probe at connect to keep that true, and an object read taken there acquired a second
provider under `agent-operations` and sent the walk's catalog SQL outside that envelope.

Those two dialects do not lose the kind for it. They are among the engines agent mode executes on, and
an inventory that hands a model a view under the word table is the defect #414 measured, so the kind is
composed on the catalog path the same way every other fact that path carries is: the composed statement
selects the ENGINE's own word for the relation, and `context-snapshot.ts` maps it onto the kind id the
PROVIDER declares. On PostgreSQL that word is `pg_class.relkind`, joined into the column read by a pair
of LEFT JOINs so a wire-compatible engine missing the catalog row loses the kind rather than the table;
on SQLite it is the `sqlite_schema.type` column that read already selected. No provider method is
called and no second provider is acquired, so the envelope is untouched.

What that reading can honestly say is narrower than what the provider walk says, and it says only that.
The ids, roles and labels are the provider's declaration, so a run and the object tree call a thing by
one word, and an engine word the provider declares no kind for - a PostgreSQL foreign table - keeps NO
kind rather than the likeliest one. The kinds an inventory declares are the ones its own objects were
identified as: `information_schema.columns` holds no materialized view and no sequence at all
(measured on postgres:18), so neither is in the reading and neither is named by it. No count and no
sampled state travels with them, because this reading takes no per-kind count and samples nothing: a
composed read that overran the row budget is REFUSED whole rather than truncated, so an inventory that
arrived at all arrived complete.

What it costs is ONE statement of the run's budget, and that one statement is not one provider call:
inside it the walk issues `listContainers` per container level, then one `countObjects` per container,
then one `listObjects` per container-and-kind pair the count did not answer zero for, up to the pair
bound of 1,000. So the budget charge is a charge for the READING and not a measure of the traffic, and
an engine with many containers pays for the reading in latency rather than in budget.
The audit stream carries the one call.
Every read of the walk is a host core tree call under one deadline, the time this call was granted, which bounds the whole walk (the provider contract, clause C-80, parked outside the repository during the provider plugins program).

**IT CARRIES COLUMNS TOO, and the join is gone.** This used to be an identity read with no columns,
joined afterwards to a second, FLAT reading that had them: the key was every suffix of the object's
path, most qualified first, because the flat readings did not agree on how much of the address they
put in the single string they answered with, and an object whose name held a dot or whose engine
spelled it differently matched nothing and reached the model with an empty column list. The flat
reading is deleted. `describeObjects` answers a whole container-and-kind folder in ONE round trip, so
the columns arrive WITH the identity and are joined on the PATH inside the walk itself, which both
halves spell the same way because both came from the same call. The `includeColumns` that was once
removed from the inventory route was one `describeObject` PER OBJECT, up to 5,000 sequential round
trips; this is one call per container-and-kind pair, under the same pair bound the listing already
obeys.

What that leaves is narrower and is stated rather than inferred: an object the bulk read did not
describe reaches the model with an EMPTY column list, which is a true reading on both of its arms - a
kind that has no columns at all, a routine or a trigger or a sequence, and a bulk read the provider
bounded before it reached that object. The second arm is why a provider's own `truncated` travels
with the inventory and is said in the prompt: a model told nothing would read a missing column as an
absent one.

Two bounds, and they are literally the numbers `POST /api/db/objects/inventory` uses - one owner,
`src/lib/db/inventory-bounds.ts`, imported by both - so that the agent and the route cannot disagree
about how much of a database an inventory is: **5,000 objects** and **1,000 container-and-kind
listings**. Either one biting reports `truncated`, which the packing turns into a
sentence saying the inventory is incomplete and naming the limit. A kind whose count came back with
`sampledFrom`, Redis key groupings from one bounded `SCAN` and LibreDB keyspaces from a bounded key
walk, is reported as a FLOOR ("at least what is shown"), and a kind on an engine declaring
`tablesAreDerivedGroupings` is named as groupings this server derived rather than objects anybody
named, so no command can be addressed to one.
An object whose listing carried `readRanges`, an etcd group the user's grants read only in part, is marked partly readable beside its name, naming none of those ranges, and a note tells the model that a read of the whole object is refused and is not to be drafted or run (#1089 4.7).
A kind a provider declares with `machineNames: "withheld"` is counted and never listed, so no object name of that kind enters the capture: the run is told how many the walk counted (`withheldCount`) and that their names are withheld, or the provider's sentence where the count was refused, or, where a container read gave no count for it (`withheldUncounted`), that its names are withheld and were not counted.
The count is said as "at least" whenever some container sampled it, refused it or gave none, so a total never leaves a container out unsaid.
The object tree and the editor still list those names to the user; only the agent loses them: its walk counts them, and its reads mask them.
The declaration holds only where no other machine surface lists the kind unmasked.
MCP's `inspect_schema` and the app's schema read take relation kinds, so only a kind whose role is not `relation` declares it, and `relationKindIds` refuses one that does.
The engine is not offered to MCP (Studio does not grant it `mcp.exposable`).
Where the provider implements `queryReadOnly`, the path the agent's read tool runs a statement through, the kind's names are withheld from grounding and masked in that path's output, and the provider says so by listing the kind in `machineRedaction.maskedNameKinds`.
The fleet declarations guard in `tests/isolated/object-source-declarations.test.ts` holds all three statically and refuses a withheld kind on a provider with `queryReadOnly` that does not list it; the masking itself is proved by the provider's own redaction test.
A provider whose `agentWalkScope` states the mode `none` is not walked: every open whose policy is read-only answers no container and no object there, so the capture reads nothing, and the run is told Studio's sentence that the engine withholds its inventory from agent mode, followed in agent mode by its statement language's ungrounded text.
A provider that declares a session-default `agentWalkScope` is walked in its session-default container and the containers it names, rather than in every container, and the inventory carries `unreadContainers`, which the packing says as "Not read: N other" followed by the provider's own word for its containers, and names the containers it did read, since a read that lists no object names none of them through its entries.
It exists for an engine whose containers are too many to walk within one statement's deadline; with no session default, only the named containers are read.
A scope that also declares `whenNoDefault: { walk: "parent-default-children" }` reads, when the deepest level has no session default, the children of the one container the level above marks as the session's, minus the names its `skip` holds, under the same pair and object limits and timer.
Under a scope the walk still lists the children of every container above the deepest level, so it can count what it left out.
When a container the scope reads nothing below, neither one marked as the session's nor one on the path of a container `alsoWalk` names, fails its listing with the provider's own answer, the walk goes on without it; any other failed listing ends the walk, and the capture with it, as before.
The first five such containers the walk meets (`UNLISTED_PARENTS_NAMED_MAX`) are named in the inventory as not read, each with the provider's sentence on one line and cut at 200 code points, each run of whitespace and control characters in it read as one space and a lone surrogate as U+FFFD, and the rest are only counted, in the levels' own words, as "N more Catalogs were not read: listing their Namespaces failed as well, and they are not named here." on Apache Spark, or "1 more Catalog was not read: listing its Namespaces failed as well, and it is not named here." for one, so however many fail, the notes leave the packing room for its rows.
Snowflake declares it, skipping `INFORMATION_SCHEMA`, so a connection with a Database and no Schema is walked in that database's schemas ([`docs/providers/snowflake.md`](./providers/snowflake.md#83-plan-mode-and-agent-operations) section 8.3).
Apache Spark declares it with `whenNoDefault`, so a connection is walked in its current namespace or, when the current catalog holds no such namespace, in that catalog's namespaces ([`docs/providers/spark.md`](./providers/spark.md#83-plan-mode-and-agent-operations) section 8.3).
Kubernetes declares both: its Secrets kind is withheld from grounding and, listed in `machineRedaction.maskedNameKinds`, masked in its agent reads, while namespace names pass, in the inventory and in agent reads alike, because a namespace is what a statement has to name; and its walk reads the session's Default namespace and `Cluster`, so the inventory says how many other namespaces it did not read, and a kind past its 1,000-object listing cap is counted as a floor ([`docs/providers/kubernetes.md`](./providers/kubernetes.md) section 9).
RabbitMQ declares a scope with no named containers: its walk reads the virtual host `/` alone when the account lists it, at most 7 management GETs whatever the broker holds, and the inventory says how many other virtual hosts it did not read; when `/` is not listed, the walk reads no virtual host and the model sees only that count ([`packages/provider-rabbitmq/docs/rabbitmq.md`](../packages/provider-rabbitmq/docs/rabbitmq.md#the-engine)).
A provider whose inventory is configuration the connection keeps, because its engine has no request that lists what it holds, declares `inventoryNeedsConfiguration`, which answers its own reason where the connection lacks that configuration.
The walk's first read, the top-level container listing, carries that reason as the tree answer's `needsConfiguration`, and given one the walk reads nothing more and marks every kind `unavailable` with it, so the packing says, on Modbus, "None of the Coils, Discrete inputs, Input registers and Holding registers could be listed:" followed by the reason, and closes with "Nothing was listed, so this inventory says nothing about which tables the database holds." rather than "This database reported no tables.", and the rail's Schema captured line reads "no tables listed" with the reason rather than "0 tables".
Modbus declares it when the connection keeps no register map ([`packages/provider-modbus/docs/modbus.md`](../packages/provider-modbus/docs/modbus.md#connection), "Connection").
An absence the model was not told about is read as an absence in the database, which is #414 in one sentence.

**What the provider path costs, and what it cannot promise.** One statement of the run's budget, where
PostgreSQL costs three and SQLite two.
No object method takes a budget on any provider, so each read of the walk is a host core tree call under the one deadline this call was granted, which bounds THE RUN and not the database.
At that deadline the read in flight is not cancelled: this run stops waiting for it, counts it against its concurrency until it settles, and sends no further read, and the capture is then `unavailable` whole rather than partial.
And the reading may be BOUNDED by the provider itself: Redis scans 1000 keys
and LibreDB 10000, and each says so through `sampledFrom`, which makes that kind's count and listing
a floor — so the preface says the inventory is what the inspection found and not proof that nothing
else exists. MongoDB is NOT one of them, measured: `listCollections` is tallied whole, with no cap,
and the 200-collection slice that claim came from belonged to the deleted flat reading. On MongoDB and Couchbase the field names are
inferred from a sample of the user's own documents: no value is kept, but the existence of a field
there is derived from data rather than read from a catalog, which is why `db.schema.read` is its own
operation id an operator can deny without denying any other agent read.

That is a deliberate change of the contract, made on 2026-08-15, and it retired a sentence this
document carried for two milestones: *"a plan run reaches no database."* That sentence was never the
property the mode sells. It was a **proxy** for it, and it stopped being true. The property itself is
unchanged and is what to hold this mode to:

> **A plan run runs no statement of the user's, writes nothing, and hands every statement it drafts
> to the user to run themselves.**

Reading a catalog is what the sidebar already does on every connect. What no plan run does — before
or after the change — is execute a statement anyone asked for, modify anything, or apply its own
output.

The change exists because the previous arrangement (#384) grounded a plan run only from
`heldSnapshotForConnection`, an in-process LRU that only a prior **agent** run on the same connection
in the same process could fill. So the safe mode was useful only to someone who had already used the
unsafe one, and was blind after any restart and on any second replica. Asked on 2026-08-15 how it
would assess a real six-table SQLite database before a release, a live run answered that it could not
reach the live environment and produced an inspection plan that would have read identically against
any database in the world.

What a grounded plan run is given, and where each part comes from:

- **The inventory and its relations**, from the cheapest of three sources, in this order: the run's
  **own ledger** (a resumed drive re-derives the `context-captured` inventory it already recorded and
  reads nothing); the **process hold** (`context-snapshot.ts`, keyed by `connectionIdentity` —
  the engine, host, port, database, service/instance and role, hashed, never the password — accepted
  only if it fingerprints as itself, newest reading wins by `capturedAtMs`, bounded to the 16 most
  recently used connections); or a **capture**, which takes whichever of the two readings this dialect gets and
  records `context-captured` on the plan run's own ledger — so the next drive of that run takes the first path. Both messages are
  fenced as `UNTRUSTED_CONTENT`, exactly as in agent mode.
- **A preface saying who read it AND how** — four sentences over two axes since #414, because both
  are facts a plan could describe falsely. Who: read by this run before its first turn, or read by an
  earlier run on this connection (`readVia` and `readBy` on the snapshot; `readVia` is absent on the
  composed path, so every ledger written before #414 stays byte-identical). How: through a catalog
  read the server composed, or through the engine's own schema inspection. The provider sentences
  claim neither a composed statement nor that nothing of the data was touched, and they carry the
  bound. All four then say the same true thing rather than the old "this run has read nothing" — no
  statement of the user's was run, nothing was written, and the model has no tools.
- **Estimated statistics** (`src/lib/agent/schema-stats.ts`), read on **every** grounded path
  including the two free ones. That is deliberate: what the model may conclude must not depend on
  which process happened to have read a catalog first. They are read from what the engine already
  holds — `pg_class.reltuples` and `pg_stats` on PostgreSQL, `sqlite_stat1` on SQLite — so no column
  is scanned and no value is read out of any row.
  A `statistics` reading is supplied by the engine overlays of those two, libSQL (the same `sqlite_stat1`, after the same probe) and SQL Server (`buildMssqlEstimates`, from `sys.partitions`) and nothing else, and #414 added no engine to them: on the other thirty-nine `readSchemaStatistics` answers `DIALECT_HAS_NO_STATISTICS`, *"this engine does not hold statistics this run knows how to read"*.
  So **a known schema with no statistics is now the ORDINARY combination rather than a rare one**, and the two sentences the run is handed agree: the inventory is a record of what exists, and every table's size is unknown rather than small.
  `AgentColumnProfile`'s "counts only" rule is untouched.
  Statistics are **not** folded into the snapshot: an estimate is not schema, and the
  snapshot's fingerprint is its identity, so an `ANALYZE` would otherwise change the identity of a
  schema nobody changed.
  They are read under the profile the inventory is read under (`readStatisticsForGrounding` in `src/lib/agent/tools.ts`), on a fresh capture and on a reused one alike.
  On PostgreSQL and SQLite that is `agent-read-only`, where their composed catalog is read.
  On SQL Server, and on every engine whose inventory comes from its provider, a plan run reads them under `agent-operations`: the server sends the overlay's composed statement through `provider.query`, audits it as `db.schema.read` like the inventory read, and refuses a result over the run's row or byte budget or past its time as `STATISTICS_READ_REFUSED`.
  Such a plan run never acquires `agent-read-only`, so a login that can write is not refused by a read-only open the run does not need, and an engine whose read-only open probes for a write is not sent that probe.

**The statistics are estimates, and the text says so at every point it could be mistaken for a
measurement.** A number reaching the model is labelled the engine's own estimate; `pg_stats.n_distinct`
is a ratio when it is negative, and is converted only where there is a row estimate to convert it
against and then labelled derived; PostgreSQL's two spellings of "I do not know" (`reltuples` of `-1`,
never counted since PG14; `n_distinct` of `0`) become absence rather than a number. A table nobody has
`ANALYZE`d is **listed as having no statistics** rather than omitted, because a model shown silence
reads it as an empty table. SQLite has `sqlite_stat1` only after an explicit `ANALYZE`, offers no null
fraction at all, and writes no row for a table with no index — so on that engine even the row estimate
is available only for indexed tables, and the packed text states that limit once rather than implying
coverage it does not have.

**A plan run that cannot be grounded is told so**, in the CAPTURE's own voice and without naming a
tool it does not have, and its rules then steer it to the refusal path rather than to generic advice.
Since #414 that happens when a reading fails rather than because of the engine: a provider that
cannot describe its own schema, a description that overran the time the run granted it, or a reading
refused by policy or by the database. The diagnosis is forwarded verbatim rather than replaced by a
sentence naming the engine — which is what this note used to do, and which since #414 would report a
property of MongoDB on a build where MongoDB grounds perfectly well (the same substitution #411
caught on the operations path, for the same reason).

**An `operations` plan is grounded exactly where every other plan is**, and since #411 nothing about
grounding is workflow-dependent. Since #414 the engine does not decide it either — it decides only
which of the two readings is taken. That workflow used to be
excluded by decision — an operations objective is about what the engine reports about itself, so an
inventory looked like dead weight — and the exclusion was reversed on the finding that the argument
is true about the QUESTION and false about the evidence. The engine's own reports come back full of
schema identifiers: a lock is held on a relation, an index-stats row names an index, a slow query
names tables. A run that has never seen the inventory reads every one of those as an opaque string.

What stays workflow-specific is what is PACKED, not whether a capture happens. An operations plan is
shown table names and the indexes on each and **nothing else** — no columns, and no relations block
at all, because how its tables join is the one thing an operational reading never asks and the
relations graph is the most expensive part of the packing. It still gets the engine's estimated
statistics — **row estimates only**, with no per-column distinct counts or null fractions, since a run
told in the server's own voice that it has been shown no column must not be shown one in the block
beside that sentence — because it can read nothing further and those estimates are the only sizes it
will ever have. It remains the one workflow whose plan deliverable is prose, and its prose rule is what
grounding changed: a grounded operations plan must name the real tables and indexes each reading
would be about, rather than describing readings in the abstract.

**A prose plan may fence a statement, and on PostgreSQL it usually should.** Both prose paths used to
assert *"there is no statement to write here and no fenced block to produce"*, and a run driven in a
browser on 2026-08-17 disobeyed it in the open: an Automatic plan run classified to Operate on
dvdrental, grounded on 22 tables, closed with a fenced `pg_stat_user_indexes` read ordered by
`idx_scan`, and the rail offered **Apply to editor** on it. A rule live runs visibly disobey is this
repository's #350/#356 failure class, and here the rule was the part that was wrong: the premise —
an operational reading is not SQL — is engine-dependent, and the sentence was engine-blind.
`pg_stat_activity`, `pg_locks` and `pg_stat_user_indexes` are ordinary objects a user can select
from; a Redis `INFO`, a `SLOWLOG GET` or a MongoDB server status is not a statement at all. So
`planningProseStatementRule` states the CONDITION and lets the engine decide: where the reading is
expressible as a statement, write it in a fenced block tagged with the connection's type-id and the
plan is better for it; where it is not, say the reading in the engine's own terms and produce no
block, *"a plan with no block in it is a complete answer here"*. Three properties of that rule are
deliberate:

- **It is a permission, never a contract.** The operations variant's `planDeliverable` is still `{ kind: "prose" }`,
  the plan is still judged as prose, and the [planning statement rule](#whether-the-run-answered) still
  exempts it. There is no `noun`, no `NO STATEMENT:` marker and no ledger fact —
  `recordPlanStatement` still records nothing for this workflow, because what is welcome is not what
  was asked for and a `plan-statement-drafted` entry would file a deliverable the contract never
  named. The user still gets the block: #389's fence reading in the browser is what offers **Apply to
  editor**, and it is withheld only on a closing entry the server read a statement out of.
- **What it may fence is bounded to what the engine reports about ITSELF** — what is connected, what
  it is spending its time on, what is blocked, where its space and its indexes are going. A statement
  that reads the user's own tables is not an operational reading, and this is not a fifth statement
  workflow. The per-engine half is delegated to `planningProseEngineRule` rather than restated, since
  two wordings of one contract is how #350 happened.
- **The ungrounded path carries it too, and that is a decision.** What ungrounded withholds is this
  DATABASE and nothing about the ENGINE: that MySQL has `performance_schema` or SQL Server has
  `sys.dm_exec_requests` is knowable to a run that has seen no schema, and this path already spends
  that knowledge naming the readings it would take. Withholding the fence while permitting the same
  reading in prose would be a distinction with nothing behind it, and it would cost the editor
  hand-off on exactly the runs that have no other deliverable. Which runs those are narrowed in #414:
  MySQL, SQL Server and ClickHouse used to be this path as a matter of course and are now ordinarily
  grounded through their own providers, so what is left here is a run whose reading failed on any
  engine — a refusal, a provider that cannot describe itself, a description that overran its time.
  Fewer runs take it; nothing about what it may say has changed. The line it may not cross
  is said in the same breath: the engine's reporting objects are not this database's schema, so
  naming one invents nothing, while naming a table, an index or a column of the user's invents
  everything.

**A prose plan is also told which ENGINE it is planning against, on both paths.** The four workflows
that write a statement have carried theirs since #396 — the fence tag *is* the connection's type-id —
so the prose deliverable was the only one that never took a type, and `operations` is the only
workflow whose deliverable is prose. Grounding made that visible by making these plans specific
without making them right: driven in a browser after #411, a grounded plan on a **SQLite** connection
named the eight real tables of its inventory and then proposed reading `pg_stat_user_indexes` and
`pg_total_relation_size`, and an ungrounded plan on a **Redis** connection correctly said it could
name no object and then proposed wait event statistics, lock management views and a blocking chain
dependency tree. So `planningProseEngineRule` states the engine and binds the readings to it: every
reading the plan names must be one that engine actually offers, and where the model is unsure it is
to say what it would want to establish instead of naming a mechanism the engine does not have. Three
things it is deliberately not: it names **no tool**, because a plan run holds none (#350); it is a
rule about the readings rather than a mention of the engine, because naming the type alone was
already happening and was not enough — the ungrounded note then said "on this redis connection" and
that run still proposed a lock tree. (Since #414 that note names no engine at all: it forwards the
capture's own diagnosis, which names one only when the diagnosis genuinely is about the engine. Which
is why the rule, and not the note, is where the engine has to be stated — the observation this
paragraph records would have survived the note's rewording either way.) And it carries **no
per-engine catalog** of monitoring views, which would
be a second source of truth against the kinds `inspect_operations` serves.

**Agent mode needs none of this**, and that is a property of its tool rather than an omission. An
Operate agent run never authors a mechanism: it names a `kind` from a fixed, engine-neutral enum and
the server calls that engine's own reporting interface, a kind the engine does not serve comes back
refused in plain words, and its report must cite a reading it actually took. What it can say about
the engine is therefore bounded by what the engine answered.

Three consequences worth stating plainly, because each is easy to assume the other way round:

1. **A plan run costs statements now.** On PostgreSQL and SQLite grounding is catalog reads plus one
   statistics read (two on SQLite: the `sqlite_stat1` availability probe has to be its own statement,
   because SQLite resolves table names at prepare time). On the other forty-one it is **one**, the
   single `db.schema.read` call, except on SQL Server and libSQL, whose overlays supply `statistics` without a `catalogCapture`.
   SQL Server adds one statistics read and libSQL two, its `sqlite_stat1` availability probe first, each audited as a `db.schema.read` too and sent only after the statement guard admits it as `sql.query.read`'s input contract would; a statement it refuses is audited as an input denial and never sent.
   An admitted statement is sent through the host core's console execute, on a session that hands the provider's plain `query` the statement exactly as composed, with no page bound appended, under the time its call was granted (the provider contract, clause C-80, parked outside the repository during the provider plugins program), and its rows are held to the run's row budget and to its byte budget by each row's UTF-8 JSON bytes summed.
   The other thirty-nine hold no statistics this run knows how to read.
   Since #789 an engine that declares object kinds costs **one more**, the
   object-surface reading above; an engine that declares none is charged nothing extra, because a read
   that cannot exist is never admitted. They come out of the same per-run statement budget every other read does,
   and they are audited the same way. The ledger-reuse path saves the schema reading and deliberately
   does **not** save the statistics read.
2. **A plan run now writes `context-captured` to its own ledger**, which it never did before, and
   holds the reading in the process for the next run on that connection. Grounding therefore survives
   a restart. The deferral that recorded the opposite ("a plan run's grounding does not survive a
   restart, because the inventory is held in memory") is closed and deleted from the backlog.
3. **The schema is never egressed anywhere it was not already going.** The same table and column
   names an agent run's prompt carries reach the same model, for a connection the same user can open
   an agent run on. The statistics add estimated row counts, null fractions and distinct counts to
   that set — engine estimates about the shape of the data, never a value out of it.

### What the inventory is an inventory OF

Grounding a plan on nine more engines exposed something the two-engine version could not: this
product recorded every schema in one flat shape, and the prompts had been using that shape's name as
a **noun**. A plan run on a seeded local Redis read 17 real key prefixes through the provider
— the grounding worked — and, under a block headed *"Schema inventory for this run — 17 table(s)"*,
drafted `KEYS user:*` in one run and `ZCARD user:*` in another. Neither names anything: `user:*` is a
grouping this server computed by SCANning a bounded slice of the keyspace and collapsing everything
before the first colon into one row. The model read the sentence it was given correctly.

Two things were wrong and each is fixed on its own axis, both driven by what the **provider** declares
rather than by the connection's type (`CLAUDE.md` forbids an engine check here, and these two are
exactly why: the engines that answer differently are not the ones a reader would guess).

- **The noun.** `ProviderLabels.entityName` has carried the right word since long before the agent
  existed — "Table" on every SQL engine, "Collection" on MongoDB and Couchbase, "Datasource" on Druid,
  "Key Pattern" on Redis, "Key Prefix" on LibreDB — and only the browser was being shown it. The
  fenced header, its omission notice, the relations block and the planning rules now take it
  (`inventoryNoun`, `src/lib/agent/inventory-noun.ts`), so a Redis run reads "17 key pattern(s)". A
  SQL engine's prompt is unchanged word for word: the base provider's label is the word that was
  hard-coded before.
- **What a derived grouping IS**, said once and only where it is true. A noun alone does not tell a
  model that a key pattern is not addressable, and no fact about Redis could — the grouping is this
  product's own. `ProviderCapabilities.tablesAreDerivedGroupings` is `true` on Redis, LibreDB and etcd
  alone, and where it is, the plan rules carry one sentence saying what the rows are (groupings this
  server derived from a bounded scan), what a statement may name instead (a whole key, or a pattern
  scan in whatever form the engine offers), and that the list is one reading's reach rather than the
  database's contents.

What that sentence deliberately does **not** contain is any command, any command name, or a
prohibition on one. A rule reading "never use `KEYS`" would be engine trivia in a prompt: it goes
stale, it teaches nothing about the next command, and a run that knows what the rows are can choose
for itself. A per-engine knowledge base was considered for this and deferred; this change stays on the
near side of it, because what it states is a fact about **this codebase's reading** and not about any
engine.

### The statement a plan run drafts

The deliverable is one runnable statement, not a lecture. The rules ask for it in a single fenced
block tagged with the connection's canonical type-id, rationale after the block, and no name that is
not in the inventory.
Since #414 the WORDING varies with the engine's `queryLanguage` and the TAG does not: on an engine whose language is not SQL (a `json` engine, since #1085 a `promql` one, a `cypher` one since Neo4j, and an `influxql` one) the run is asked for one statement or command in that engine's own language, a MongoDB aggregation or a PromQL expression rather than a SELECT, and told that this engine speaks no SQL, while the tag stays the canonical type-id in both arms.
That is deliberate rather than an oversight: `isQueryFenceTag`
reads the fence tags of the served engine catalog, where every served engine's id is a tag naming it, so every id passes it, whereas a draft the model fenced as
```` ```javascript ```` passes nothing and records no `plan-statement-drafted` event at all — the run
would score as having drafted nothing while the user is looking at a statement. A run that cannot answer from the
inventory takes the other legitimate ending: a line beginning `NO STATEMENT:` saying exactly what is
missing and asking the one question that would unblock it. That marker is a convention in the
**output**, not a tool, which is what lets a toolless mode make its two outcomes mechanically
distinguishable.
A language whose engine is never listed declares `ungroundedPlanning` on its grounding (`AgentLanguageGrounding` in `src/lib/agent/languages/pack.ts`), and its ungrounded plan is given the statement contract without the inventory sentences, with those rules saying where its names come from, in place of the no-inventory refusal; OPC UA is the one such language, whose plan writes only the node ids its question names.

The server reads that block out of the closing prose (`src/lib/agent/plan-statement.ts`) and records it as a **`plan-statement-drafted`** event carrying the SQL, the connection's dialect, the editor language the drive's capabilities resolve to, whether the statement is read-only, and what the identifier check found; the language is what tints the statement on the answer card, which the rail renders without capabilities (#1089).
It is its own event kind rather than `statement-drafted` because that kind promises a `stepId` tying a draft to a tool invocation, and a toolless run has none.
Recording it closed the deferral that had the rail reading a plan's SQL out of a markdown fence rather than out of the ledger.

The server's reader and the browser's renderer have to agree about which block is a statement, and
both dimensions of that agreement are now enforced rather than asserted: the CommonMark fence rule
(no backtick in an info string) is spelled out in both, and which info strings name a query language
is one shared predicate, `isQueryFenceTag` in `src/lib/sql/fence-tags.ts`. Until 2026-08-15 only the
first half was shared, and the reader took the first fenced block whatever its tag — so a run that
opened with a ```text illustration recorded the illustration as its deliverable.

#389's fence reading stays as the fallback for code blocks in prose that are not the run's
deliverable — but it is **withheld on the closing entry a statement was read out of**. That prose
holds the statement, so leaving the per-block control there would put an unmarked "Apply to editor"
directly above the marked one: `renderProse` is handed text and knows nothing of the guard's verdict,
so it cannot label what it is applying. The card is the only hand-off; the block still copies.

**An `operations` plan is the case that fallback now carries on its own.** Its rules welcome a fenced
reading where the engine expresses one as a statement, and `recordPlanStatement` still skips this
workflow — so there is no card, no guard verdict and no identifier check on that block, and the
browser's fence reading is the whole of the hand-off. That is the deliberate consequence of keeping
the deliverable prose: the two checks below are attached to a statement the contract ASKED for, and
this one was welcomed rather than asked for.

Two checks run before it is offered anywhere, and neither is more than it says:

- **Identifiers.** Every table name the statement reads is compared against the captured inventory,
  and unknown names are recorded on the event. The reader is a reader, not a parser: it prefers a miss
  to a false alarm, so an empty unknown list means "nothing recognised was missing", never "the
  statement is sound". Nothing here checks **columns**. A run with no inventory records
  `no-inventory` rather than an empty list, because an empty list is a claim that every table exists.
  Since the object model (#789) the comparison is against the entries whose declared kind has
  `role: "relation"`, and never against every entry: a capture carries the schema's views, sequences
  and macros too, and DuckDB lists a macro under its bare name, so a draft reading `FROM order_total`
  would otherwise be told the object it named exists. A kind marked as derived groupings is refused
  by the same line, because those rows are prefix groupings the server derived rather than objects
  anybody named. An entry with no kind at all is KEPT: an inventory recorded before kinds existed
  declares none, and reporting all of it as unknown would be a false alarm on every resumed run.
- **Read-only classification**, through the existing statement guard (`inspectAgentStatement`). A
  statement that is not read-only is **not blocked** — the owner ruled on that — but it is marked, on
  the event and visibly in the rail, so that hand-off never quietly gives a user a `DELETE`.

**Both checks are SQL readers, and on an engine whose statements are not SQL they DECLINE rather than
judge** (#414). That was invisible until grounding reached those engines, and then both were wrong at
once on a correct draft. The guard reads every string as SQL: `db.orders.aggregate([…])` leads with the
word `DB`, `INFO memory` with `INFO`, `SCAN 0 MATCH …` with `SCAN`, and none is in its read allowlist,
so every correct MongoDB and Redis draft came back `NON_READ_STATEMENT` — structurally, since no
command of either engine can lead with SELECT, VALUES, TABLE or EXPLAIN. The identifier half is wrong
in the opposite direction: `readStatementTables` finds no table keyword in any of those, answers `[]`,
and the affirmative branch then reports that every table the statement names is in the inventory — a
vacuous claim about names nothing looked at. So `validatePlanStatement` takes the language, writes
`guardApplicable: false` with no `guardViolation` (there was no objection) and `readOnly: false` (a
guard that read nothing has vouched for nothing), and answers `identifiers: { kind: "not-applicable" }`
— its own variant, distinct from `no-inventory`, because an inventory usually WAS read on this path and
what is missing is a reader. `guardApplicable` is optional on the event and absent means `true`, which
is truthful for every ledger written before #414: plan mode was then grounded on two dialects and every
draft it recorded was SQL. The three surfaces that render it — the timeline's headline and detail, the
card, and the applying control's accessible name — read the not-applicable state FIRST and blame the
check's reach rather than the draft.

**A statement validated against the inventory is not a statement that will run.** The inventory
records what EXISTS in this database, not what the user's role is permitted to read, and the model is
told so in its own rules for the same reason it is stated here.

## Durability and resume

A run has **no mutable row anywhere**. It *is* an append-only ledger on the durable backend, and the
record you read is a fold over that ledger — status, history, which steps settled, and whether a
cancellation is pending are all derived from the same ordered entries. A restarted process therefore
reads back exactly what the previous one wrote.

Two rules make a resumed run safe to re-drive:

1. **A tool invocation is recorded before its effect.** The service writes `tool-invoked` and waits
   for that write, then performs the effect. A reader — including a restarted process — always sees
   the intent no later than the effect.
2. **A step's identity is its effect.** A step id is derived from the tool name plus the arguments
   that reach the database, not from the model's prose rationale for them or a per-call id, so the
   same call asked for twice is the same step. A settled step is replayed from the ledger; a step
   whose invocation is recorded with **no outcome** is reported `indeterminate` and is *not*
   retried — that is the process-death window, and re-running it would be the duplicate execution
   this design exists to prevent. A resumed run may draft a *new* step; it may not repeat that one.

Starting a run and resuming one are the same call (`runInvestigation`): every drive begins by reading
the ledger and re-deriving state from it, so a fresh run is just the case where the ledger is empty.
A separate resume path would be a second implementation of "what has already happened", and the two
would drift.

Two honest qualifiers: the ledger check is read-then-append with no compare-and-append fencing, so
two loops driving one run concurrently would still both execute across processes (B5); and the local
sweep resumes an interrupted run only EVENTUALLY, and keeps retrying one that dies again without a
bound (B82).

**A ledger is read in the vocabulary its header names.**
A run's header persists four ids this build resolves against its own vocabulary: the statement language the run writes in, the workflow it was opened for, the goal rule it is judged by, and the engine, the type id of the run's connection when it opened (`runHeaderRefusal` in `src/lib/agent/run-ledger-ids.ts`).
The engine is written in every mode by `persistedRunFacts`, and tool selection and the curated readings read it from the record, never from the live connection.
A header naming a language or workflow this build does not hold, an agent-mode header whose workflow has no variant on its language, an agent-mode header naming a goal rule this build does not hold, a header naming an engine that is not a type id, or an agent-mode operations header on an engine that offers agent mode no curated reading, is refused by name; a retired language or goal rule is refused as retired.
A plan's goal rule is not checked, because a plan is judged by the planning rule whatever its header names.
The header is checked before any other line of the ledger is parsed, so a ledger written by a newer Studio is named by its language even where its evidence also carries kinds this build cannot parse.
This build then reads, drives, stops and replays nothing of that run: its owner on the session routes, and the holder of the drive credential that names the run on the drive route, is answered `409` `AGENT_RUN_UNAVAILABLE` with a sentence naming the id, anyone else the `404` of a missing run ([HTTP surface](#http-surface)), and the ledger is kept as it was, for a Studio that has the id.
Absence keeps its meaning: a header with no language reads as `sql`, one with no workflow as `investigation`, an agent-mode header with no verifier as its variant's, which the variant check guarantees exists, and a header with no engine, written before the field, as a run offered the six curated readings it was opened with.
A continued conversation whose predecessor is such a run opens without it, `thread.declined` `"error"` for the owner and `"unavailable"` for anyone else.
The resume sweep counts such a run as `unavailable`, leaves it as it is, and logs one warn line naming its run id the first time a process meets it, since no history list or rail names a run that never finished.
It stops at a ledger it cannot parse at all, though, and no run listed after that one is resumed (B174).

### A drive that dies before the loop

`runInvestigation` ends a run it entered, so every stop reason the loop owns is already on the
ledger. Everything *before* it is not part of the loop: the run's connection is resolved, its
capabilities are read and its model is built first, and a failure there — an unconfigured model
provider is the common one — used to unwind past the ledger entirely. The run stayed `queued` with
an empty timeline, its cause readable only in the server log, and nothing would come back to it.

A drive that fails anywhere now records `run-finished` with status `failed` and a **classified
reason**:

| Reason | What happened | What the user does next |
| --- | --- | --- |
| `model-unavailable` | No usable model: unconfigured, or the provider could not be reached | Check the `LLM_*` settings |
| `model-rate-limited` | The provider answered, and refused on volume | Wait — this one clears itself |
| `model-unauthorized` | The provider rejected the credentials | Fix the key; retrying will not help |
| `engine-unsupported` | The connection's engine has no read-only statement path under a declared boundary | Investigate a different connection |
| `connection-unresolvable` | The run's persisted connection no longer resolves server-side | Restore the seed, or start on another connection |
| `provider-unknown` | The run's seed entry is still found and open to its actor, but its type names no provider this Studio has (`PROVIDER_UNKNOWN`), such as a seed entry written for a newer Studio | Correct the seed entry's `type`, or start the question again in a Studio that has that provider |
| `internal` | Anything else | Read the server log |

The split is finer than it first was, and the correction is worth recording: the model failures were
one label on the reasoning that every one of them sends a user to the same settings screen. A live
run disproved it. A free-tier quota was exhausted and the rail reported that the provider "is not
configured or could not be reached" — of a provider that was configured and had answered seconds
earlier. A quota is the only model failure that fixes itself, and it was the one described as a
misconfiguration.

Three properties are deliberate:

- **The reason is chosen from the error's type, never from its message.** That text is written by a
  model provider, a driver or a connection resolver, and none of them promise to keep a credential,
  a host name or an internal path out of it. The message stays in the server log; only the label
  crosses to the browser, where the rail renders one sentence this repository wrote for it.
- **`internal` is the honest default.** An unrecognised failure is not dressed up as a specific one.
- **A run that does not exist is not given a ledger.** A drive asked for an unknown run still
  refuses without writing anything, because recording a failure would manufacture the very record
  whose absence it is reporting.

Recording the ending is best effort and never replaces the error the caller sees: if the run ended
between the throw and the recording, `finish` itself throws, which is logged, and the original
failure is what propagates.
An execution still in flight is waited for first, so the ending is recorded once it lands.

## The tool set

Four tools are the read class, and `agent` mode receives exactly these unless its workflow says
otherwise. Three of them reach the database, each through `executeAuditedOperation` against a
provider acquired under the agent read-only execution profile — never the shared writable connection
cache.

No agent tool reaches provider installation, update, removal, enablement, reload, trust or grants: every tool in every language and workflow drives a read operation or reaches no database, which `tests/unit/no-provider-management-tools.test.ts` holds.

| Tool | Operation | What the model supplies |
| --- | --- | --- |
| `inspect_schema` | `sql.query.read` | An optional schema/table selector. **The server composes the SQL.** |
| `run_read_query` | `sql.query.read` | The statement (a bounded read). |
| `inspect_plan` | `sql.explain.estimate` | The statement to explain. The *estimating* form only. |
| `compose_report` | — | Claims and the evidence references backing them. Reaches no database. |

**An evidence reference is one object, and the model is told which** — in the tool description, in
the rules the run is opened with, and again each time an id changes hands:
`{"source":"artifact","correlationId":"…"}` for a result the run read, or
`{"source":"context-snapshot","fingerprint":"…"}` for the inventory it captured. Saying only that a
claim must cite is not enough: live runs reached the point of reporting knowing they had to cite,
holding the correlation id they needed, and spent their remaining turns guessing at the shape — one
run's ledger records the model asking itself whether an evidence item is "an array of table row
objects or strings?" and sending a statement with nothing to learn in it while it worked that out
(#350). The same words are also what a REFUSAL says: a model that got the shape wrong is the one that
most needs to be shown it. A server-composed citation is never a suggestion the model has to decode —
`composeReportTool` verifies every reference against the run's own event log and refuses a claim it
cannot resolve.

Two consequences worth stating:

- **A schema read takes one of two descriptors, and which one is the DIALECT's decision.** This
  document said for two milestones that there is no descriptor for catalog access — the canonical set
  was three, then four, then five — and the truer statement is now about the split rather than about
  a number. On the dialects that supply a `catalogCapture`, a catalog read still *is* a bounded read
  (`sql.query.read`) whose statement the server writes, and the asymmetry inside that is real and
  documented on the tool: PostgreSQL yields a structured column inventory, while SQLite's
  `pragma_table_info()` is refused by the statement guard, so SQLite yields each object's own DDL text
  from `sqlite_master` instead.
  On every other dialect the read is the **sixth** descriptor, `db.schema.read` (#414), and it is a different kind of thing rather than a variant: it sends no statement for a read-only transaction to bound, so what bounds it is the SHAPE of the call: `z.strictObject({})`, no input at all, the server choosing the method, and no model-authored text reaching an engine.
  It is R0 for that reason and `resourceCost: "heavy"` for the
  opposite one, since a provider schema read is N+1 round trips on most engines and samples documents
  on two.

  **The split is deliberate and permanent, not a step towards one path.** Collapsing PostgreSQL and
  SQLite onto the provider descriptor would look like simplification and would cost three things the
  composed path has and the provider path cannot: reads audited statement by statement rather than as
  one opaque call; foreign keys, which no provider can report on an engine that declares none; and
  SQLite's inventory, which is parsed out of the DDL text the engine stored and which its provider
  does not expose in the same shape. Collapsing the other forty-one onto the composed one is the thing
  #414 exists because nobody can do: a catalog statement has to be written per dialect and verified
  against a live server, and until it is, refusing the dialect was the honest answer and reading the
  provider is a better one.
- **The executing form of `EXPLAIN` is never offered.** The analyzing variant requires approval
  because it runs the statement; the tool exposed to a model is the estimating variant, and nothing
  in the run loop may convert a require-approval outcome into an allow.

**Every database reach is one of the operation descriptors below, and its id is the audit action.**
`executeAuditedOperation` records the descriptor's own id as the action of each audit event, so an operator can see one kind of reach in the audit stream, and deny it, without denying another.
The table is the registry `createCanonicalOperationRegistry()` builds (`src/lib/db/operations/descriptors.ts`), and `tests/unit/agent-documentation.test.ts` holds each row to it.

| Descriptor | Risk class | Access level | Cost | Audit action | Reached by |
| --- | --- | --- | --- | --- | --- |
| `sql.query.read` | R1 | `data-read` | `heavy` | `sql.query.read` | `run_read_query` and `inspect_schema` on a SQL engine, and the composed catalog capture |
| `sql.explain.estimate` | R0 | `metadata-read` | `light` | `sql.explain.estimate` | `inspect_plan` |
| `sql.explain.analyze` | R1 | `data-read` | `heavy` | `sql.explain.analyze` | No tool: it requires approval, so the pipeline never answers it with a plain allow |
| `sql.table.profile` | R1 | `data-read` | `heavy` | `sql.table.profile` | `profile_table` |
| `db.operations.read` | R0 | `metadata-read` | `light` | `db.operations.read` | `inspect_operations` |
| `db.schema.read` | R0 | `metadata-read` | `heavy` | `db.schema.read` | The provider path of the grounding capture |
| `kubectl.query.read` | R1 | `data-read` | `heavy` | `kubectl.query.read` | `run_read_query` on Kubernetes |
| `cluster.usage.read` | R1 | `data-read` | `heavy` | `cluster.usage.read` | `inspect_usage` on Kubernetes |
| `cluster.workloads.read` | R1 | `data-read` | `heavy` | `cluster.workloads.read` | `profile_workloads` on Kubernetes |
| `mongo.query.read` | R1 | `data-read` | `heavy` | `mongo.query.read` | `run_read_query` on MongoDB (issue #1614) |
| `mongo.schema.read` | R0 | `metadata-read` | `moderate` | `mongo.schema.read` | `inspect_schema` on MongoDB |
| `mongo.plan.estimate` | R1 | `data-read` | `moderate` | `mongo.plan.estimate` | `inspect_plan` on MongoDB |
| `mongo.table.profile` | R1 | `data-read` | `heavy` | `mongo.table.profile` | `profile_table` on MongoDB |
| `libredbkv.query.read` | R1 | `data-read` | `heavy` | `libredbkv.query.read` | `run_read_query` on LibreDB |
| `influxql.query.read` | R1 | `data-read` | `heavy` | `influxql.query.read` | `run_read_query` on InfluxDB (InfluxQL) |
| `weaviateapi.query.read` | R1 | `data-read` | `heavy` | `weaviateapi.query.read` | `run_read_query` on Weaviate |
| `qdrantapi.query.read` | R1 | `data-read` | `heavy` | `qdrantapi.query.read` | `run_read_query` on Qdrant |
| `cypher.query.read` | R1 | `data-read` | `heavy` | `cypher.query.read` | `run_read_query` on Neo4j |
| `milvusrpc.query.read` | R1 | `data-read` | `heavy` | `milvusrpc.query.read` | `run_read_query` on Milvus |
| `rediscli.query.read` | R1 | `data-read` | `heavy` | `rediscli.query.read` | `run_read_query` on Redis |
| `etcdctl.query.read` | R1 | `data-read` | `heavy` | `etcdctl.query.read` | `run_read_query` on etcd |
| `oxiacli.query.read` | R1 | `data-read` | `heavy` | `oxiacli.query.read` | `run_read_query` on Oxia |
| `rabbitread.query.read` | R1 | `data-read` | `heavy` | `rabbitread.query.read` | `run_read_query` on RabbitMQ |
| `kafkaread.query.read` | R1 | `data-read` | `heavy` | `kafkaread.query.read` | `run_read_query` on Apache Kafka |
| `s3api.query.read` | R1 | `data-read` | `heavy` | `s3api.query.read` | `run_read_query` on S3-compatible object storage |
| `fsquery.query.read` | R1 | `data-read` | `heavy` | `fsquery.query.read` | `run_read_query` on Firestore |
| `snmpget.query.read` | R1 | `data-read` | `heavy` | `snmpget.query.read` | `run_read_query` on SNMP |
| `netconfrpc.query.read` | R1 | `data-read` | `heavy` | `netconfrpc.query.read` | `run_read_query` on NETCONF |
| `modbusread.query.read` | R1 | `data-read` | `heavy` | `modbusread.query.read` | `run_read_query` on Modbus |
| `promql.query.read` | R1 | `data-read` | `heavy` | `promql.query.read` | `run_read_query` on Prometheus |
| `opcuaread.query.read` | R1 | `data-read` | `heavy` | `opcuaread.query.read` | `run_read_query` on OPC UA |
| `mtconnectread.query.read` | R1 | `data-read` | `heavy` | `mtconnectread.query.read` | `run_read_query` on MTConnect |
| `mqttread.query.read` | R1 | `data-read` | `heavy` | `mqttread.query.read` | `run_read_query` on MQTT |
| `sparkplugread.query.read` | R1 | `data-read` | `heavy` | `sparkplugread.query.read` | `run_read_query` on Sparkplug B |

The three Kubernetes descriptors are R1 under one boundary, Studio's request allowlist on the final method and path plus the identity's RBAC (the R1 contract is stated under [The operations template](#the-operations-template)).
`cluster.usage.read` and `cluster.workloads.read` are R1 `data-read` and not metadata, although the server chooses their requests: a namespace or a selector the model wrote reaches the API server, and the answer is the cluster's own state.
The four MongoDB descriptors sit under one boundary too, the connection's user proven at open; the three that send a command (`mongo.query.read`, `mongo.plan.estimate`, `mongo.table.profile`) also meet the command reader, and `mongo.schema.read` sends only the provider's own catalog commands ([On a MongoDB connection](#on-a-mongodb-connection)).
`mongo.plan.estimate` is R1 `data-read` where the SQL estimate is R0: with several candidate plans the server runs each for a bounded trial, so documents are read although none is returned.
`libredbkv.query.read` is bounded by the handle: each command opens the file on a read-only handle of its own that takes no lock and cannot write, and the command reader refuses `put` and `delete` before the file is opened.
`influxql.query.read` is bounded by the principal: before every statement the server must refuse it an administrator's read and a no-op write on every database it lists, and the statement reader refuses `INTO`, every write and `SHOW QUERIES` before anything is sent.
`weaviateapi.query.read` is bounded by the provider's closed request table and a key the server proves a viewer before every request; its reader admits metadata reads and a bare count only, and its answers carry names, counts and flags only.
`qdrantapi.query.read` is bounded by the provider's closed route table and a key the server refuses two no-op writes before every request; its reader admits metadata reads and a bare count only, and its answers carry names, counts and flags only.
`cypher.query.read` is bounded by the user the server proves before every statement: Enterprise Edition, only reads granted across every role, no `LOAD` and no extension it can execute; the statement reader refuses every write, `LOAD CSV`, `USE` and comments before anything is sent.
`milvusrpc.query.read` is bounded by the provider's closed RPC table and a user the server proves read-only before every request, refused the list of users and granted only reads; its reader admits metadata reads in the connection's own database only, and its answers carry names, counts and flags only.
`rediscli.query.read` is bounded by the provider's closed table of metadata reads and an ACL user the server refuses write, admin, dangerous, scripting and pubsub probes before every command, on that command's own connection; its reader admits the key count and one named key's metadata only, and its answers carry counts, types and sizes only.
`etcdctl.query.read` is bounded by the provider's closed table of metadata reads and a user the server shows, before every command, has authentication on, no root role and READ permissions only, on no range that holds every key or a key under a Kubernetes storage prefix; its reader admits the cluster's metadata, the count of every key, which the server refuses every user so proved, and one named key's metadata, and its answers carry names, counts and sizes only.
`oxiacli.query.read` is bounded by the provider's closed table of metadata reads over a stub that holds only reads, since Oxia has no authorization to prove a reader by; its reader admits the shard map's counts, one named key's metadata and the namespace's key count, and its answers carry names, counts and sizes only.
`rabbitread.query.read` is bounded by the provider's structural closed table, since a read permission also grants a take and a purge: a client that encodes no take, publish or purge, the stream-only type check and the `x-stream-offset` 406 backstop; its reader admits one read request of the editor's own shape, and its answers carry each message's offset and body size only.
`kafkaread.query.read` is bounded by the provider's structural closed table, an agent client that holds the Metadata request with auto-creation off and the ListOffsets request at the earliest and latest sentinels alone; its reader admits one of four metadata reads, and its answers carry names, counts and offsets only.
`s3api.query.read` is bounded by the provider's structural closed table, an agent client that holds six GET and HEAD reads of bucket and named-object metadata alone; its reader admits one of those reads, never a prefix, delimiter or start position, and its answers carry names, counts and flags only.
`fsquery.query.read` is bounded by the provider's structural closed table, an agent client that holds three kinds of metadata request alone; its reader admits one of four reads, never a filter, order, cursor, offset, limit, projection or value aggregation, its answers carry collection ids, counts, flags and times only, and every request is charged to the run's read allowance before it is sent.

### On a Kubernetes connection

A Kubernetes connection runs kubectl reads rather than SQL, and every workflow there is its own variant of the template, offered its own tools (`AGENT_WORKFLOW_VARIANTS.kubectl` in `src/lib/agent/agent-manifest.ts`).
`operations` is the one variant every engine shares, so it is not repeated here.
A narrowed run is one told to report now; it keeps `compose_report` and the extras below, which are the instruments its own verdict accepts.

| Workflow | Tools on kubectl | Narrowed extras |
| --- | --- | --- |
| `investigation` | `run_read_query`, `compose_report` | none |
| `data-analysis` | `run_read_query`, `present_answer`, `compose_report` | `present_answer` |
| `query-optimization` (resource efficiency) | `run_read_query`, `inspect_usage`, `recommend_change`, `compose_report` | `inspect_usage`, `recommend_change` |
| `database-assessment` (cluster health) | `run_read_query`, `profile_workloads`, `compose_report` | `profile_workloads` |

`inspect_schema` is not offered: a cluster has no catalog to compose a statement over, and the grounding inventory the server captures before the first turn replaces it, the same walk a plan run is grounded by ([What a plan run knows](#what-a-plan-run-knows)).
`inspect_plan`, `compare_plans` and `profile_table` are not offered either, because a cluster has no plan to estimate and no table to count, and a tool that can only refuse is a tool a run spends turns on.
Resource efficiency needs the provider's usage reading and cluster health its workload reading (`agentReadings: ["usage", "workloads"]`), so a variant whose reading the engine does not declare is not offered.

**`run_read_query` takes one kubectl read, under `kubectl.query.read`.**
The model passes it as `statement`, where a SQL engine's tool takes `sql`; the ledger's own fields, `statement-drafted.sql` and `answer-composed.sql`, keep their names on every engine.
A statement is at most 4,096 characters, deliberately narrower than the console's 65,536-byte limit.
The reader refuses anything but a read, and also a watch and the paging clause `# libredb:page`, and says why in its own sentence, so a model narrows a read instead of paging past the row cap.
A read past the row cap is refused, never cut, with advice that names only the flags that command takes: `-n`, `-l` and `--field-selector` for `get`, `-n` and `-l` for `top`, `--tail` and `-c` for `logs`, and `-n`, `--for` and `--types` for `events`.
The repair ledger fingerprints a kubectl read by its command, its flags with their values as written and its positional arguments, so the same read written with its flags in another order is still the read that already failed.

**What the agent reads is masked as it is written.**
The agent's reads go through `queryReadOnly` under machine redaction, which masks values and keeps keys: env values, HTTP header values, container commands and arguments, annotation values, ConfigMap data, and Secret data, Secret names wherever a field holds one, and the names a Role grants on Secrets.
Machine output carries only `<redacted>`; the editor keeps its own `(removed by Studio)` marker, and its output is unchanged.
What machine redaction leaves unmasked is the residue under [Known limitations](#known-limitations), and the rules themselves are [`docs/providers/kubernetes.md`](./providers/kubernetes.md) section 9.

**The agent runs as its own token when the connection carries one.**
Kubernetes declares `agentCredential: "token"`, so the connection's `agentPassword` alone is the bearer token every agent acquisition sends; without one, the agent uses the connection's own token.
That identity's RBAC decides what the agent can see, which is why a token bound to the `view` ClusterRole is the one to give it.

No kubectl variant can auto-execute: a kubectl answer is never run in the editor, so the run route refuses `autoExecute` on Kubernetes, the rail hides the setting, and the run's rules never mention it.
MCP clients read a Kubernetes connection with `run_kubectl_read`, the tool the kubectl language declares in its MCP facet (`src/lib/agent/languages/kubectl/mcp.ts`), composed into its arm by `mcpStatementSurface` in `src/lib/mcp/tools/statement-arms.ts` from the server's engine catalog: it takes the same `statement`, read and admitted by the same adapter, and runs it under the same `agent-read-only` profile and `queryReadOnly` as a run's read, so its answer carries the same machine redaction, while `inspect_schema` lists no Kubernetes object, because no Kubernetes kind is a relation ([`docs/MCP.md`](./MCP.md)).

### On a MongoDB connection

A MongoDB connection runs JSON commands rather than SQL, and every workflow there is its own variant of the template, offered its own tools (`AGENT_WORKFLOW_VARIANTS.mongo` in `src/lib/agent/agent-manifest.ts`).
`operations` is the one variant every engine shares, so it is not repeated here.
A narrowed run keeps `compose_report` and the extras below.

| Workflow | Tools on mongo | Narrowed extras |
| --- | --- | --- |
| `investigation` | `inspect_schema`, `run_read_query`, `inspect_plan`, `compose_report` | none |
| `query-optimization` | `inspect_schema`, `run_read_query`, `inspect_plan`, `recommend_change`, `compose_report` | `recommend_change` |
| `database-assessment` | `inspect_schema`, `run_read_query`, `inspect_plan`, `compose_report`, `profile_table` | `profile_table` |
| `data-analysis` | `inspect_schema`, `run_read_query`, `inspect_plan`, `compose_report`, `profile_table`, `present_answer` | `present_answer` |

Every statement workflow is offered the read-class four whole, because the engine answers each of them: a cluster has neither a catalog nor a plan, and a MongoDB database has both.
`compare_plans` is the one tool left out (B119): a comparison's whole value is the structural access reading of `summarisePlan` (`src/lib/agent/plan-summary.ts`), which reads a MongoDB plan as `unknown`, so a comparison would state that two plans differ in a way nobody has read; an optimization run answers from one inspected plan instead, under `agent-query-optimization-mongo.1`: an index recommended because of that plan, or a report citing a plan that already reaches its documents through an index and recommending nothing, and an index the collection already has is refused (`INDEX_ALREADY_EXISTS`).
Auto-execute is not offered on any mongo variant (B118): its gate has no reading of a MongoDB plan to weigh and the replay of a MongoDB answer is not verified, so the run route refuses `autoExecute` on a MongoDB connection, the rail raises no consent step, the run's rules never mention it, and a MongoDB answer is never run in the editor.
MCP clients read a MongoDB connection with `run_mongo_command`, the tool the mongo language declares in its MCP facet (`src/lib/agent/languages/mongo/mcp.ts`), composed into its arm by `mcpStatementSurface` in `src/lib/mcp/tools/statement-arms.ts` from the server's engine catalog: it takes the same `command` envelope, read and admitted by the same adapter, and runs it under the same `agent-read-only` profile and `queryReadOnly` as a run's read, while `run_read_query`, which takes SQL, refuses a MongoDB connection before anything is acquired and names that tool ([`docs/MCP.md`](./MCP.md)).

**A run that sends commands proves the connection's user before its first model turn.**
Its grounding takes the provider reading under `agent-read-only`, so the open checks the server first: `buildInfo` must be MongoDB's, `connectionStatus` must list only the read role's actions on collections of the bound database, and the server must refuse a delete of an `_id` no document holds, a write that changes nothing on any outcome.
A refused open ends the run there, under the run reason of the refusal's code:

| Cause | Deny code | Run reason |
| --- | --- | --- |
| The user holds more than reads of the bound database: the admin seed, `readAnyDatabase`, `backup`, `readWrite` anywhere | `PROFILE_PRIVILEGES_TOO_BROAD` | `agent-principal-refused` |
| The user holds no privilege, or the connection authenticated no user on a server that enforces authorization | `PROFILE_PRIVILEGES_TOO_NARROW` | `agent-principal-underprivileged` |
| The server accepted the delete: authorization is off, so no user is held to its privileges | `PROFILE_SERVER_UNENFORCED` | `server-authorization-off` |
| The server names itself as another (FerretDB, Percona Server for MongoDB, Atlas Data Federation) or lacks MongoDB's own `buildInfo` fields, or its host is a wire-compatible service's (Amazon DocumentDB, Azure Cosmos DB, Firestore) | `PROFILE_UNSUPPORTED_TARGET` | `profile-target-unsupported` |

Each reason has its own sentence on the rail, naming its repair (`FAILURE_SENTENCES` in `src/components/agent/timeline.ts`).
The setup the profile admits, a user holding `read` on the one database the run reads, on a server with authorization on, is [`docs/providers/mongodb.md`](./providers/mongodb.md#setting-up-the-agents-user), and so is the boundary, layer by layer.
A plan run and an operations run open their connection under `agent-operations`, unverified, as the editor's opens, so no refusal above reaches them.

**`run_read_query` takes one command, under `mongo.query.read`.**
The model passes it as `command`, a JSON object rather than text, in the editor's envelope: `collection`, `operation` (`find`, `findOne`, `aggregate`, `count` or `distinct`), and the `filter`, `pipeline`, `field` and `options` that operation reads.
The server writes it out once, in the order the model wrote its keys (the language's `canonicalize` in `src/lib/agent/languages/mongo/adapter.ts`), so a sort runs in that order and the fence, the provider, the ledger and the repair ledger read one text; the ledger's own fields, `statement-drafted.sql` and `answer-composed.sql`, keep their names.
The collection is named bare, `orders` for an inventory entry `app.orders`: the run reads the database its connection is bound to (`getDatabaseName()`), a `database` key naming that one is read there, and one naming any other is refused before anything is sent, with a sentence naming the bound one.
The rules also tell every workflow that writes a command that an aggregation reads a field as `"$<field>"` while a filter names it bare (`MONGO_FIELD_PATH_RULE` in `src/lib/agent/languages/mongo/server.ts`), because no refusal can catch the slip: `{"$sum": "total"}` is a valid read whose sum is 0, which a real model sent and reported on the browser pass of #1614.
The fence is the command reader the provider reads with too (`readMongoCommand` in `src/lib/db/providers/document/mongodb/envelope.ts`): it admits the five reads with only the keys each one honours, and refuses, with a sentence naming what to send instead, a write, a pipeline stage that writes (`$out`, `$merge`), the diagnostic and session stages, `$where`, `$function` and `$accumulator` wherever they sit, every internal `$_` operator, and a model's command past 4,096 characters (`src/lib/db/operations/mongo-admission.ts`).
It is defence in depth: the user is the boundary, and the reader is the one refusal of what the server lets a reader run, such as the JavaScript operators.
A read past the row budget is refused, never cut, with advice that names what that operation narrows with: a filter or `"options": {"limit": N}` for `find`, a `$match` or a `$limit` stage for `aggregate`.
The byte budget counts each document's BSON bytes before it is decoded, while a `distinct` answers one reply that is decoded whole first (D370).
Studio then checks the served rows' UTF-8 JSON bytes against the same budget, so a read whose BSON fitted can still be refused once decoded ([The boundary, layer by layer](./providers/mongodb.md#the-boundary-layer-by-layer), item 7).

**`inspect_schema` reads the provider's own catalog, under `mongo.schema.read`.**
It lists the bound database's collections and views, or describes one: its fields and the indexes it declares (`readCatalogReadOnly` in `src/lib/db/providers/document/mongodb/index.ts`).
A collection listing past the row budget is refused, not truncated.
One collection's fields are inferred from a sample of up to 100 of its documents, which stops short of the run's byte budget, and listed up to the provider's fixed bound (`MAX_INFERRED_FIELDS`), `_id` first and the rest in sorted order, so a field missing from a very wide collection's list may still exist.
Studio then checks the served rows' UTF-8 JSON bytes against the byte budget, so a description whose sample fitted can still be refused (`runReadOnlyReading`).
`relations` is refused (`KIND_REFUSED`), because MongoDB declares no foreign keys and an empty block would read as an absence the engine never stated, and `indexes` needs a collection, since a collection's indexes are described beside its fields.

**`inspect_plan` asks the engine for the estimated plan, under `mongo.plan.estimate`.**
It explains the command a read of it would run, built by the same builder, at `queryPlanner` verbosity and under the same deadline: the server plans it and returns no result rows, and where several plans are candidates it runs each for a bounded trial.
The plan is answered without what the server says about itself: only the plan's own keys pass its top level, so `serverInfo` with its host and port, `serverParameters`, the echoed `command` and `queryShapeHash` are dropped.
A plan is evidence a run may cite, never an answer it may present.

**`profile_table` composes an aggregation, under `mongo.table.profile`.**
The server composes one `$group` over the collection's inventoried fields; the model supplies the collection, the depth and `fromColumn`, where in the fields a batch starts.
So a profile covers every field the inventory lists for the collection, not every field the collection holds.
`basic` counts documents and missing values, and `pattern` adds the shape tests for personal data; only counts come back, and no value is read out of any field.
`distribution` depth is not offered, and that is a limitation: a distinct count here has no one-command shape that does not materialise the set or pay one `$group` per field.

**`recommend_change` proposes one index, as data.**
The card is `change: "document-index"` with the collection, the keys and any options, and the timeline offers to the clipboard the mongosh `createIndex` call that creates it; the editor's envelope creates no index, so nothing is handed to the editor, and nothing here runs it.

### The query-optimization template

A run opened as `query-optimization` is offered **two further tools**, and no other workflow is. An
investigation that calls one is told there is no such tool, because for that run there is not.

| Tool | What it does | Reaches |
| --- | --- | --- |
| `compare_plans` | Records a before/after comparison of two estimated plans the run already inspected. The model supplies **only two artifact ids**. | Nothing |
| `recommend_change` | Records one index or rewrite for the user to apply. | Nothing |

Three properties carry the template:

- **The model points; the server reads.** `compare_plans` takes two correlation ids and nothing
  else. Which statement each plan belongs to comes from the ledger — `tool-completed` says which
  artifact a step produced, `statement-drafted` says what that step asked — so a comparison cannot
  attribute a plan to a statement that never produced it. The summary is derived from the stored
  plan by `plan-summary.ts`, not described by the model about its own work.
- **The summary carries no engine text.** A plan names tables and indexes, and those names are
  written by whoever can write to the database. What is recorded is structural — how the engine
  reaches the rows (`full-scan` / `index` / `mixed` / `unknown`) plus the estimates the engine
  reported. **SQLite reports no cost and no row estimate at all, so the summary carries none;** a
  zero would read as "free" and a guess would read as a measurement.
- **Everything is an estimate, and the rail says so rather than the model.** `EXPLAIN ANALYZE`
  executes the statement, so it is default-denied and no tool reaches it. The comparison entry
  therefore renders a sentence this repository wrote — *"Estimates only: these plans were described,
  not executed"* — instead of depending on a model remembering to mention it.

A recommendation is **never executed**. It reaches no database, no tool in this layer maps onto a
write, and the rail offers the statement to the editor on an explicit user action. The two refusals
`compare_plans` can produce are deliberately distinct: `UNVERIFIABLE_PLAN` means the model cited
something that is not an estimating plan of this run, while `PLAN_RESULT_RELEASED` means the citation
was honest and the rows have expired — telling a model the first when the second happened would send
it looking for a mistake it did not make.

Its goal verifier is `agent-query-optimization.3`: the investigation baseline, **and** evidence that
the change it proposes rests on what the engine actually does. The baseline dominates, so a run that
never reported is told that rather than that it skipped a comparison.

**That evidence has two shapes, because the two changes are not equally checkable (#356).** A
rewrite is held to the plan comparison: both of its plans are readable without changing anything. An
index's second plan is not readable at all — it would require the index to exist, and the run is
read-only by contract. A live run on 2026-08-12 diagnosed the scan, recommended the right index,
attempted `CREATE INDEX ...; SELECT ...`, was refused as it should be, and was then scored
`unanswered` by a rule asking for the one artifact that answer cannot produce. So an index answers on
the plan it **diagnosed**, cited by the recommendation itself: `no-plan-evidence` is an index
recommendation that names no plan this run read. Not merely a plan somewhere on the ledger — the
citation is what ties the index to the access path it changes.

**A plan is exempt from the baseline's emptiness clause, which is the same lesson a third time.**
A plan is a description of a statement, it arrives in one column, and the driver reports no
row count for it - so the artifact is complete and its `rowCount: 0` measures nothing. Driven live on
2026-08-17, every Optimize run in the drive ended `empty-evidence`, including one that compared real
PostgreSQL costs, recommended the right index and offered it to the editor, because the plan was the
only thing those reports had to cite: the product contradicted its own good answer, in its own voice,
at the end of the run. The exemption is one artifact **kind** and nothing more - an empty bounded read
cited by an optimization report still ends the run `empty-evidence`, because zero rows from a read is
the answer that read gave - and it is this rule's alone: `agent-investigation.1` and the two verifiers
composing on it are untouched, so the id bump is `agent-query-optimization.2` -> `.3`.

**On a Kubernetes connection this template is resource efficiency** ([On a Kubernetes connection](#on-a-kubernetes-connection)).
A cluster's optimization is not a slow statement but a container sized for what it does not use, so the run reads usage against requests and limits and may recommend new ones, and it is offered `inspect_usage` where a SQL run is offered `inspect_plan` and `compare_plans`.
`inspect_usage` takes a namespace and an optional label selector, never a statement, and reaches the cluster through `cluster.usage.read`.
The provider reads the metrics.k8s.io PodMetrics and the pods' container resources and joins them into one row per container: its namespace, pod and owning workload, CPU in millicores and memory in bytes as numbers, its requests and limits, usage divided by request, and the metrics window.
One call is one statement charge, carries at most 500 containers, and is refused rather than truncated past that ceiling or past the run's byte budget, with advice to narrow by namespace or selector.
A reading lands on the ledger as `usage-read`; a cluster that serves no usage metrics, because metrics-server is not installed or not answering, records `usage-unavailable` naming metrics-server instead, and the run is told usage cannot be read there.
`recommend_change` takes a `resources` arm on this variant alone: the namespace, the owning workload's kind and name, the container, its current and proposed requests and limits as Kubernetes quantities, a rationale and the evidence.
There is no statement in it, nothing to apply and nothing handed to the editor, and the rail shows it as *Resources recommended* with no apply control.
Once a usage reading is in hand, the run is told what its verdict asks before it reports.

Its goal verifier is `agent-query-optimization-kubectl.1`: the investigation baseline over the run's own artifacts, with a usage reading counted as meaningful even when it holds no row, and then either a `resources` recommendation citing a usage reading of this run, or a report citing one and recommending nothing.
**"Nothing to change" answers.**
A namespace whose containers fit their requests must not force an invented change, so a report that cites the reading and says so is answered.
Its shortfalls are `no-usage-reading` for a run that never read usage, `no-usage-evidence` for a run whose answer does not rest on the reading it took, and `no-usage-metrics` for a run whose only reading was `usage-unavailable`, which stays unanswered under its own name so the rail says metrics-server is missing rather than that the model failed.

### The database-assessment template

A run opened as `database-assessment` is offered one further tool, `profile_table`, and no other
workflow is.

**A profile records counts, never values.** That is the rule the whole feature is built around, and
it is what makes profiling a table of personal data acceptable at all: every statistic is an
aggregate — how many rows, how many present, how many distinct, how many match a shape — so no name,
address or account number is written to the ledger, shown to the model, or rendered in the rail. A
`min`/`max` of a text column would return an actual value, which is why neither is composed even
though both are conventional in a profiler.

| Depth | Adds |
| --- | --- |
| `basic` | Row count, and how many rows have a value in each column |
| `distribution` | Distinct counts |
| `pattern` | A shape test for personal data, counted with `count(CASE WHEN … LIKE …)` **inside** the database, so no matching value leaves it |

The model names a **table**, never columns and never SQL. The columns come from the run's own
captured inventory, so a profile cannot be aimed at something the run never established exists, and
what it may resolve to is narrowed by the declared role the same way the identifier check is (#789):
a sequence or a macro in the inventory is refused with `OBJECT_NOT_PROFILABLE`, which CONFIRMS the
object and refuses the action rather than denying a name the model can see in the inventory, and
carries the engine's own word for the kind as its detail. The names such a refusal offers back are
only ones it would then accept. **A spelling is resolved against the inventory's addresses rather
than compared to them**, by the one rule in `src/lib/db/object-address.ts`: it matches an entry whose
address ENDS with it, segment by segment, with the most qualified match winning outright. So a model
may name `orders` against a `sales.orders` inventory, and on an engine whose containers are two deep
it may name `sales.orders` against a `shop.sales.orders` one, which is the form that engine's own
documentation writes. Two entries answering one spelling at the same length are refused rather than
guessed between, because two schemas holding the same table name is precisely when a guess would
profile the wrong one, and a named qualifier is never matched against a bare entry.
That refusal is `TABLE_SPELLING_AMBIGUOUS`, and it NAMES THE ENTRIES: it used to be answered as
`TABLE_NOT_INVENTORIED`, which told a model that had just been shown both objects that the table was
not in the inventory at all, and then offered it the first six profilable names, neither of which was
a candidate.
An ambiguity is repairable by qualifying the spelling and an absence is not, so the addresses the run
holds are the whole of the help and they travel as the refusal's detail. **The composed
statement targets what was RESOLVED**, not the model's spelling, and it quotes the resolved address
one segment at a time: composing from the spelling left PostgreSQL's `search_path` to decide which
relation was read while the ledger said a qualified one had been profiled, and joining the address
before quoting it would name an identifier no engine holds.

A profile **settles a step**, like every other database reach: its invocation is on the ledger before
its effect, so it inherits the cancellation checkpoint, the replay of an identical call, and the
indeterminate-step rule. That matters more than it looks — three separate consumers read
`tool-completed` and nothing else (a report's citation check, the artifact route's authorization, and
the rail's budget meter), so a profile that settled no step would be citable in a report whose "Show
result" answered 404, on a meter reading zero.

One profile covers a bounded number of columns, and says how many it did **not** cover. A wider table
is profiled in further calls with `fromColumn`; without that, columns past the bound could never be
assessed while the run still counted as having profiled the table.

A column whose declared type has no equality operator — `json`, `jsonb`, `xml`, the geometric
types — gets no distinct count. One such column would otherwise abort the whole aggregate
(`could not identify an equality operator for type json`) and take every other column's statistics
with it.

The findings are the **server's**, each a mechanical predicate over counts with a stated threshold:
`high_null`, `constant`, `low_cardinality`, `suspected_pii`, plus `fk_unindexed` derived from the
inventory rather than the numbers. A model may interpret them; it cannot invent one.

`suspected_pii` is a suspicion and says so — read from the column's **name**, and at `pattern` depth
from the **ratio** of values matching a shape. Neither establishes that a column holds personal data;
both establish that it is worth a human looking.

Its goal verifier is `agent-database-assessment.1`: the investigation baseline, **and** a table
actually profiled. An assessment written from the schema alone describes the shape of a database;
this workflow is about the state of its data.

**Profiling reaches the database through a fourth operation descriptor** (`sql.table.profile`, R1),
and that is a reversal of a product decision rather than an oversight: epic #325 pinned the canonical
set at three and #330 T3 reopened it. Its own id is what lets an operator see profiling in the audit
stream, and deny it, without denying every read the agent makes.

One honest limit, with a backlog entry: a profile that times out reports the failure rather than
falling back to catalog statistics (**B28**). Two others are closed. A digit run is now asked for in
each dialect's own spelling — PostgreSQL `~ '[0-9]{9,}'`, SQLite `GLOB '*[0-9]...*'` — because `LIKE`
can say "any character" but not "any digit", and testing an email shape alone was the consequence of
that rather than a decision. And SQLite stores no DDL for the index
it builds to enforce a `UNIQUE` constraint, so the composed index read cannot see it - the capture
now reads those out of the table's own `CREATE TABLE` and lists them as `(unique constraint)`, plain
words rather than a name that could be mistaken for a user's `CREATE INDEX`. `fk_unindexed` remains a
prefix test: an index serves the column it LEADS on, so `UNIQUE (note, parent_id)` does not cover
`parent_id`.

**On a Kubernetes connection this template is cluster health** ([On a Kubernetes connection](#on-a-kubernetes-connection)).
A cluster's assessment is not the state of its data but the state of its workloads, so the run is offered `profile_workloads` where a SQL run is offered `profile_table`.
`profile_workloads` takes one namespace and nothing else, and reaches the cluster through `cluster.workloads.read`.
The provider lists the namespace's controllers independently of its pods (Deployments, StatefulSets, DaemonSets, Jobs and CronJobs), then its pods and its Warning events, and walks ownership from a pod through its ReplicaSet to a Deployment and from a Job to its CronJob.
It answers one row per workload: its kind and name, desired and ready counts in the kind's own terms, pods not ready, the cumulative restart count with the last termination's time and reason, the containers missing requests, limits, readiness or liveness probes, and the Warning events by reason.
A controller that wants replicas and has no pod is a row, because that is the finding.
A pod whose controller is none of those kinds, such as a database operator's custom resource, an Argo Rollout or an orphan ReplicaSet, counts under a row for that controller, with no desired count, so an operator-managed database's failing pods are never left out.
Such a controller with no pod in the namespace has no row.
One call is one statement charge, carries at most 500 workloads, and is refused rather than truncated past that ceiling or past the run's byte budget; a profile lands on the ledger as `workloads-profiled`.

Its goal verifier is `agent-database-assessment-kubectl.1`: the investigation baseline over the run's own artifacts, with a workload profile counted as meaningful even when it holds no row, and then at least one profile.
**"Nothing to change" answers here too:** an empty namespace, or one whose workloads are all healthy, is an answer, not empty evidence.
Its shortfall is `no-workload-profile`, for a run that reported without profiling a namespace.

### The operations template

A run opened as `operations` answers a DBA's questions about a **live** database — the slowest
queries, the active sessions and which of them are blocked, the biggest tables, the unused indexes,
storage pressure — and it is the one workflow that is **not** built on the read class.

| Offered | Not offered |
| --- | --- |
| `inspect_operations`, `recommend_change`, `compose_report` | `inspect_schema`, `run_read_query`, `inspect_plan`, `profile_table`, `compare_plans` |

**Everything it leaves out is left out for one reason: those tools send statements.**
All three read-class tools reach the database under the `agent-read-only` profile, which the factory grants only to a provider with `queryReadOnly`, and only PostgreSQL, SQLite, DuckDB, SQL Server, MySQL, Kubernetes, MongoDB, ClickHouse, libSQL, InfluxDB 3 (SQL), Elasticsearch, OpenSearch, Oracle, Db2 LUW, Apache Cassandra, Couchbase, Apache Druid, LibreDB, InfluxDB (InfluxQL), Weaviate, Qdrant, Neo4j, Milvus, Redis, etcd, Oxia, RabbitMQ, Apache Kafka, S3-compatible object storage, Firestore, SNMP, NETCONF, Modbus, Prometheus, OPC UA, MTConnect, MQTT, Sparkplug B and Trino implement it, so offering any of them here would reintroduce, tool by tool, the exact engine restriction this workflow exists to escape.
`compare_plans` is left out because it names two `inspect_plan` artifacts this run cannot produce: a tool that could only ever refuse is worse than no tool.

**It is grounded, and with a different inventory from every other workflow** (#411). Until then this
was the one workflow that captured no schema at all, on the reasoning that an operations objective is
about what the engine reports about ITSELF. That reasoning is right about the question and wrong
about the evidence: the engine's reports are full of schema identifiers — a lock is held on a
relation, an index-stats row names an index, a slow query names tables — and a run that has never
seen the inventory reads all of them as opaque strings. So the exclusion was deleted, and an
operations run now takes the same context path as every other workflow: its own ledger, the
process-held reading, or a fresh capture. The capture itself is unchanged and stays **whole**,
because `holdSnapshotForConnection` shares a reading between runs and an operations-shaped partial
capture would later be handed to an investigation run as if it were complete.

What differs is the **packing** (`packOperationsInventory`, `context-snapshot.ts`):

- **Names and indexes, and nothing else.** Per table, its name and the names of its indexes with
  `unique` where it applies — never a column, never an index's column list, and no relations block
  beside it (`packRelations` is not called for this workflow in either mode). Column types are not
  what an operational objective asks about, and the relations graph is the most expensive part of the
  packing and the least useful part of it here.
- **Not ranked against the objective.** `packContextForTask` orders tables by relevance to the words
  you typed; an operations objective rarely names a table at all — what it will be about is whatever
  the engine happens to report during the run — so this renderer keeps the snapshot's own order,
  which is at least stable between drives of the same run.
- **A table with no index says so.** `name: no indexes`, never a bare name, because a name with
  nothing after it reads as a table whose indexes were not captured.
- **Fenced, quoted, bounded, and honest about what it left out.** The block goes through
  `fenceUntrustedContent` like every other database-derived text and is bounded by the same 6000
  characters; tables past the bound are reported as *"N further table(s) exist in this database and
  are not named here"*, and that notice names **no tool** — an operations agent run has no
  `inspect_schema` and a plan run has no tools at all, so a way out named there would be a way out
  neither reader holds (#350). Every identifier is also QUOTED inside the fence
  (`quoteIdentifierForPrompt`, `untrusted-content.ts`), which matters more here than in the ordinary
  inventory: there a mangled name fails at the engine when the model drafts SQL with it, whereas here
  the identifier list *is* the payload and the run is told to match what the engine reports against
  it — so an unquoted table name carrying a newline, or an index named `a, b_unique`, would add an
  entry nobody created and the run could recommend action on it.
- **What it CALLS them is the provider's word, not this repo's.** The header, the omission notice
  and the note above it take their noun from `ProviderLabels.entityName` (#414), so a Redis Operate
  run reads "key pattern(s)" rather than "table(s)" — and where those rows are groupings this server
  derived rather than objects the engine holds, the plan rules say so in one sentence. See
  [what the inventory is an inventory OF](#what-the-inventory-is-an-inventory-of).
- **The opening note claims no completeness, because the block is bounded.** It says the inventory is
  as much as fits and points at the block for the count. A server sentence promising every table while
  the fenced block says 33 were left out is a contradiction a model resolves in the server's favour,
  and the failure it produces is precise: a lock reported on a table the packing dropped reads as a
  relation this database does not have.

Grounding reaches this workflow exactly as it reaches every other, and since #414 that means every
engine: PostgreSQL and SQLite supply a `catalogCapture`, and every other dialect asks its provider to
describe itself instead of being refused on the dialect. Where the reading fails the run continues
ungrounded. What it is TOLD then is the capture's own DIAGNOSIS under a sentence of this file's own,
because the capture's ADVICE would have sent it to `inspect_schema`: it is told why no inventory was
read, that not one table name and not one index is established for it, and that it should take its
readings anyway. The run's tool rules and its opening note are deliberately
different strings — the rules are the same for every run of the workflow and hedge accordingly
("where this engine can be read"), while the opening note is built from what THIS drive actually
established. A test pins that the two agree: a grounded run is never handed a sentence saying it has
no inventory, and an ungrounded one is never handed a sentence saying it has one.

`inspect_operations` takes a **kind** and nothing a model wrote:

| Kind | Host call that serves it | What comes back |
| --- | --- | --- |
| `sessions` | `monitoring.panel`, the `activeSessions` panel | Who is connected, what each is running, for how long, and whether it is blocked |
| `slow-queries` | `monitoring.panel`, the `slowQueries` panel | The statements the engine reports as costly, with call counts and times |
| `table-stats` | `monitoring.panel`, the `tables` panel | Row counts and sizes, plus dead rows where the engine tracks them |
| `index-stats` | `monitoring.panel`, the `indexes` panel | Size and scan counts, so an unused index is visible |
| `storage` | `monitoring.panel`, the `storage` panel | Space and its growth |
| `health` | `health` | One row of connection, size and cache figures |

Each reading is one host core call on the bridged session of the provider the run acquired under the operations profile (`readGrantedPanel` and `readGrantedHealth` in `src/lib/api/provider-monitoring.ts`), its panel the one `AGENT_READING_PANELS` of `@libredb/provider-sdk/calls` names for the kind.
Over the legacy bridge each panel is still read through the provider's own member, `getActiveSessions`, `getSlowQueries`, `getTableStats`, `getIndexStats` or `getStorageStats`, and health through `getHealth`.

**A run is offered only the kinds its engine offers agent mode.**
Each engine's declaration requests them at `facets.agentReadings`: the kind of each monitoring panel its `ENGINE_FACETS` row offers whose read the agent handle answers, and `health` unless the agent handle withholds it.
Studio's review of that claim is the engine's legacy row in the grant register, `packages/grant-register/src/register.json`, and a run is offered Studio's grant of it, the `grants.agentReadings` of the engine's record, the intersection of the two in the row's order.
`selectAgentTools` builds `inspect_operations` from the run's recorded engine (`AgentRunRecord.engine`), so its `kind` enum and its description list exactly those kinds, and its description names `schema` only where a table or index reading is offered.
A call naming any other kind is refused by name, `unavailable` with `READING_NOT_OFFERED`, before a provider is acquired, the budget is charged or the repair ledger records anything, and the step settles as a `not-sent` refusal whose detail names the kind and the readings the engine offers.
The handler parses with the six-kind contract on purpose: a native call whose kind fails the per-engine enum still reaches it, so the model hears that refusal rather than a generic `INVALID_TOOL_INPUT`.
A run recorded before the engine field is offered the six kinds it was opened with.
On an engine whose row does not offer a kind's panel, Apache Kafka or SQLite among them, such a run's reading of that kind is refused with `KIND_UNSUPPORTED_BY_PROVIDER`, since the host core refuses a panel its session's engine does not offer; it used to call the provider's member.
An engine that offers none does not open this workflow for an agent run: the operations variant requires `agent-readings`, which holds on every engine Studio grants a reading, so Start answers `400` with that requirement's sentence on MQTT, Sparkplug B, OPC UA and MTConnect, and a header recording such a run is refused when its ledger is read; plan mode still drafts there.
The run's rules name no kind, and the `no-reading` notice names the offered ones.

Four properties carry the template:

- **The reach is the point.** No reading sends a statement, so this workflow runs on every engine that
  offers agent mode at least one reading, Redis and Apache Spark among them, as well as on the engines
  agent mode executes on.
  That is asserted against what a run actually did, not against its tool set:
  `tests/evals/operations.test.ts` drives the arc on a MySQL preset whose provider carries no `queryReadOnly` at all, so it can answer **no statement whatsoever**, and the eval asserts the run sent none.
- **A reading is an ordinary artifact.** It settles a step through `runStep` like `profile_table`,
  produces a `QueryResult` (rows and declared fields, projected by the server from the typed provider
  result), and is stored under its own operation id — so citations, `verifiedAgainst`, the artifact
  route and the rail's "Show result" all work unchanged. The columns are **declared per kind**, not
  derived from the first row, so an empty reading still says what it would have contained.
- **A provider that cannot serve a kind is refused, not crashed.** Three shapes, all typed. A
  kind whose panel the provider's session does not offer, which the bridge answers for a provider
  that lacks the panel's member, and an over-large reading are `reading-refused` refusals carrying
  `KIND_UNSUPPORTED_BY_PROVIDER` and `READING_OVER_BUDGET` — refusals rather than run-loop outcomes
  because by then the pipeline has allowed the call, a statement of the run's budget is spent and an
  execution is on the audit stream, so a step that settled as "never attempted" would contradict the
  ledger. A method that **throws** becomes an ordinary repairable `database-error` refusal with the
  engine's own words fenced, and that holds for a driver-native error too: the curated methods do not
  map their errors uniformly the way `queryReadOnly` does (`mongodb.getTableStats` calls
  `listCollections().toArray()` outside any try/catch), so anything that is not already a
  `DatabaseError` is wrapped at the seam rather than allowed to propagate and end the run `internal`.
  An over-large reading is refused rather than truncated, because a partial operational reading is a
  misleading one.
- **A reading is bounded by the time its call was granted.**
  Its deadline is the statement timeout the run's deadline granted the call, from the reading's start right after the acquisition, with no slack.
  A reading that outlives it is refused as a timeout, a repairable `database-error` refusal in Studio's own sentence naming the reading and the time, while the provider's call is not cancelled.
  The run counts that call as an execution until it settles, so the run's next call and its end wait for it.
  The agent's drive has no signal of its own, so a stopped reading is always its deadline's, never a cancellation.
- **`limit` and `schema` are applied by the server, not merely passed on.** Only
  `getActiveSessions` and `getSlowQueries` take a limit at all, and four of the curated methods take
  no options whatsoever (`oracle.getTableStats`, `mssql.getTableStats`, `mssql.getIndexStats`,
  `mongodb.getTableStats`), so a selector honoured only in the arguments would be silently dropped on
  those engines — and the over-budget refusal would be advising a retry with a smaller limit that
  does nothing. The projection therefore narrows by schema and then bounds by limit itself.
- **Every reading is a moment.** The tool description says so, the run's opening rules say so, and
  the timeline says so on the entry itself — *"A moment, not a history: this reading says what the
  engine reported as it was taken."* A session list is who was connected as the run looked, and
  nothing here measures a trend.

Its goal verifier is `agent-operations.2`: a composed report, resting on what the engine said about
itself. **It deliberately does not compose on the investigation baseline**, which is the #356 lesson
applied rather than repeated: the baseline ends a run `empty-evidence` when every cited result
returned zero rows, and for an operational reading that is backwards. "No session is blocked", "no
slow query is recorded", "no index is unused" are answers, and they are the answers a healthy server
gives. A run that composed nothing is `no-report`, and a cancelled one says so instead.

The citation half of the rule — *your report must cite a reading you took* — is told to the model in
`OPERATIONS_TOOL_RULE` (`src/lib/agent/languages/shared.ts`), and until #411 it was enforced where it could actually fail rather than judged
afterwards: `composeReportTool` refuses any claim whose evidence does not name something this run
produced, and the only citable thing an operations run could produce WAS a reading (it is offered no
other tool that settles a step, and it captured no schema snapshot). A verifier arm for "cited no
reading" would have been a verdict advertised to users that no run could ever show, which is the same
dead-arm objection that kept the other templates honest.

**Grounding removed the second half of that argument, so the arm exists now.** An operations run
captures an inventory, `composeReportTool` accepts `{"source":"context-snapshot","fingerprint":…}` as
evidence, and the run is handed the citation form for it as the preface to its own inventory — so a
report resting on the inventory alone composed, verified and scored `answered` without a single
reading behind it, on the workflow whose entire subject is what the engine says about itself. At least
one claim must therefore cite an ARTIFACT, and a run whose report cites only the inventory is
`no-reading`. The emptiness exemption above is untouched: an empty reading is an artifact this run
produced, and citing it passes. The verifier id moved to `agent-operations.2` with the rule, because
two runs' verdicts sharing one id under two different rules is what a versioned id exists to prevent.

Two limits stated rather than glossed:

- **The statement timeout cannot be enforced on this path.** `budget.statementTimeoutMs` becomes
  PostgreSQL's `SET LOCAL statement_timeout` because a statement is what is being sent;
  `getSlowQueries(options?)` and its siblings take no budget at all, so the deadline's clamp is
  advisory here. What still binds is the rest: the run deadline decides whether the call is admitted,
  the statement budget counts it, and the row and byte caps are applied by the projection.
- **`recommend_change` offers an index or a rewrite, and nothing else.** Most operational actions —
  kill a blocking session, vacuum a bloated table, drop an unused index — are neither, and widening
  the durable `change` union is a separate decision. The run's rules therefore tell the model to
  state those as claims in the report rather than file them as recommendations.

**The curated read is a fifth operation descriptor** (`db.operations.read`, R0 `metadata-read`) — the
shape the backlog's monitor-snapshot deferral asked for, "a descriptor shape for non-SQL reads".
R0 rather than R1 is a claim about what bounds it: an R1 descriptor must name the mechanism that bounds it, and that mechanism is never a parser.
Where the engine has a read-only mechanism, that mechanism is the boundary: a read-only transaction or session.
On Kubernetes, which has none, the boundary is an allowlist Studio enforces on the final method and path of every request before it is sent, together with the authorization of the identity the request runs as, which on a cluster is its RBAC; that is what `kubectl.query.read`, `cluster.usage.read` and `cluster.workloads.read` name.
On MongoDB, which has none either, the boundary is the connection's user, proven at open to hold only reads of the bound database on a server that enforces authorization; that is what `mongo.query.read`, `mongo.plan.estimate` and `mongo.table.profile` name.
A curated provider call is not held to any of them, because it carries no statement for one to bound.
What bounds it instead is the input contract, which carries a kind out of a closed enum and two
scalars — no `sql` key exists on it at all. The honest edge: `SlowQueryStats.query` and
`ActiveSessionDetails.query` are statements somebody wrote, and a statement can carry literal values;
`ActiveSessionDetails.user` is an identity. That is inherent to "which queries are slow" and cannot be
redacted without answering a different question, so it is declared here — and an operator who does not
want it can deny this one operation id in the audit stream without denying any other agent read.

### The data-analysis template

A run opened as `data-analysis` answers a **question about the data itself** — "which region brought
in the most revenue last quarter", "how many orders have shipped but never been invoiced", "did
signups fall after the pricing change" — rather than a question about the database's shape or its
health. It is the only workflow whose bar asks the run to say *which result is the answer*, and the
only one that can.

| Offered | Not offered |
| --- | --- |
| The read class (`inspect_schema`, `run_read_query`, `inspect_plan`, `compose_report`), plus `profile_table` and `present_answer` | `compare_plans`, `recommend_change`, `inspect_operations` |

**`present_answer` is the tool that makes it a workflow rather than an investigation with a different
name.** Its verdict, `agent-data-analysis.1`, is the investigation baseline, an `answer-composed`
entry, and a report that cites that same artifact in at least one claim; a run that reports its
findings and produces nothing to show for them has answered a question about the data with prose
alone, and a run whose report is about some other result has put prose beside a picture.

**`profile_table` is borrowed from the assessment template rather than duplicated,** and for a reason
specific to this workflow: the schema carries no row counts, so a 400 M-row fact table and a 12-row
lookup table are indistinguishable in the inventory, and a `shipped_at` that is 80% null next to a
`placed_at` that is fully populated says which date column the business actually fills. Basic depth
answers both, costs one statement per table, and reads no value out of any column — which is what
makes pointing it at a table of personal data acceptable at all.

**It gets `medium` ER detail** — the columns that join, not every key's indexes. Joining a fact table
to the dimension a question groups by is a question about *which* columns join, which is the
optimization's need; how each key is indexed is what an assessment asks and an analysis never does.

**It carries the largest budget row** (60 turns, 42 statements, 900 s, 180 s of database time) because
its shape is iterative rather than repetitive: a handful of exploratory reads to find the fact table,
several attempts at getting one aggregate right, then a comparison window or two. See
[What bounds a run](#what-bounds-a-run) for what each figure buys, and
[Deployment](#deployment) for the reverse-proxy timeout its 900 s deadline requires.

Auto-execute (below) is offered on this workflow alone.

### Presenting an answer

`present_answer` records the one thing a ledger otherwise cannot express: **which result IS the
answer, and how it should be shown.** The read itself is already on the ledger — `tool-invoked`
before it, `tool-completed` after — but "this result is the answer, and it should be drawn as a bar
chart of region against net_total" is a decision, and it gets its own event, `answer-composed`.

**One workflow is offered it: `data-analysis`.** That variant's `tools` in `agent-manifest.ts` names it and no other
variant's does, so an investigation or an assessment that calls it is told there is no
such tool. That is the axis made load-bearing rather than an omission: `data-analysis` is the only
workflow whose verdict (`agent-data-analysis.1`) requires an answer, so it is the only one that can
produce one, and offering the tool to a run whose bar never asks for it would only distract it.

The same record decides three other things, so they cannot disagree with the tool set:
`AGENT_WORKFLOW_PRESENTS_ANSWER` (`src/lib/agent/types.ts`) is what the rail reads to decide whether
to offer the auto-execute checkbox, what `POST /api/agent/runs` reads to decide whether to accept an
`autoExecute` field at all, and what `investigation.ts` reads to decide whether to state
`AUTO_EXECUTE_RULE` to the model. `tests/unit/lib/agent/tools.test.ts` asserts over every workflow
that `selectAgentTools` offers `present_answer` exactly when that record says true — because a
workflow with the flag and no tool would promise a hand-over it cannot perform, and one with the tool
and no flag would take the setting and silently never offer it.

**What may be PRESENTED is narrower than what may be CITED.** A claim may rest on a plan the run
read — `recommend_change` is built on exactly that — so the citation check asks only "did this run
produce it". An answer is a different act: it nominates one result as what the question asked for,
hands that result's statement to the rail, and is what the verdict counts. So only a `sql.query.read`
result may be presented. Without that, a run could name an `sql.explain.estimate` artifact — the
engine's *description* of a statement, with nothing executed and `QUERY PLAN` text for rows — and
satisfy `agent-data-analysis.1` without having read the data it was opened to analyse. A profile is
excluded on the same line and deliberately: it is a real reading, but it returns counts the server
composed about a table rather than rows the model asked for, its statement is the server's so there is
nothing of the model's to hand over, and its single aggregate row fails every chart check — so
admitting it would only change which refusal it gets. The check runs **before** the statement is
resolved, because a plan step does carry a drafted statement; a check after it would have accepted the
plan. One consequence, recorded rather than left to be found: the gate's first condition can no longer
fail from this layer, since a read's own statement is by construction among the statements the run
executed. It stays enforced in `auto-execute.ts`, which is pure and enumerated over every combination
in its own suite.

| Field | Where it comes from |
| --- | --- |
| `artifact` | The model names the artifact id. Checked against this run's own ledger the way a citation is, and then narrowed: only a data read may be the answer. |
| `sql` | **The ledger**, never the model: `tool-completed` says which step produced the result and `statement-drafted` says what that step asked. |
| `presentation` | The model: `{"kind":"table"}` or `{"kind":"chart","spec":{…}}`. |
| `handover` | The run, from its own record and the gate below: `none`, `applied` or `auto-executed`. |
| `handoverWarning` | The gate, when it declined. Present exactly when `handover` is `applied`. |

**A chart spec is a specification, never a picture**: a type from a closed list
(`bar`, `line`, `area`, `pie`, `scatter`, `stacked-bar`), an `x`, a non-empty `y`,
and a `caption` that is the model's own prose and is rendered quoted. No colours, no title,
no size, no aggregation — presentation belongs to the app, and an aggregation here would be a second
aggregation nothing recorded. `histogram` is deliberately absent although `DataCharts` offers it: it
bins raw values in the browser, so the picture would show something the artifact does not contain. A
bucketing wanted is a bucketing the SQL should do, and then it is a bar chart of an aggregate the run
can cite.

**There is no `series` field, and its absence has a history worth keeping.** One was invited by the
contract, accepted by `chartSpecSchema`, checked against the artifact's columns, written to the
durable ledger and narrated by the rail — and then discarded by `DataCharts`, which has no series
split and never had one (several series ARE several `y` columns there). So the picture on screen was
not the picture the ledger recorded, and nothing said so. The field is gone from all four layers
rather than implemented in the renderer, and the contract now redirects a model that wants several
series to name several `y` columns. Inviting only what the renderer can draw is the same rule as
never stating a rule a model's tool set cannot satisfy, one level down.

**Why the spec is validated rather than trusted:** `DataCharts` renders a value it cannot parse as
`Number(value) || 0`. A chart over the wrong column does not fail and does not render blank — it
renders a confident flat line of zeros, inside this application's own frame. So every spec is checked
before the event is written, and each check has its own refusal that restates the half of the contract
it enforces, because a refusal is read by a model that is demonstrably confused:

| Refusal | What it means |
| --- | --- |
| `ANSWER_ARTIFACT_UNKNOWN` | The answer names a result this run never produced. |
| `ANSWER_NOT_A_DATA_READ` | The result is this run's and is not a reading of the data — a plan, or a profile. It may still be cited as evidence. |
| `ANSWER_STATEMENT_UNKNOWN` | The result is this run's own data read and no statement the model drafted produced it (a catalog read), so there is no statement to hand over. |
| `ANSWER_RESULT_RELEASED` | The rows are no longer held, so a chart cannot be checked against them. |
| `CHART_COLUMN_NOT_IN_RESULT` | A column named is not a column of that result. The refusal **lists the real column names, fenced** — they are engine-supplied text like any other. |
| `CHART_COLUMN_NOT_NUMERIC` | A `y` column does not hold numbers, by the same >80 %-of-non-null rule `DataCharts` applies. |
| `CHART_TOO_FEW_ROWS` | Fewer than two rows; the component renders an empty state below two. |
| `CHART_SHAPE_MISMATCH` | A pie with more than one `y`, or a scatter whose `x` is not numeric. |

The numeric check reads the **live** artifact store, which is why it can read rows at all: that store
is process memory released when the run ends, and `answer-composed` is written during the run. One
instant later the rows are gone, and the honest answer then is `ANSWER_RESULT_RELEASED` rather than a
spec that passed because nothing was left to check it against.

**A run answers once, and the ledger is what says so.** `present_answer` is non-terminal — only
`compose_report` ends a drive — so nothing in the loop stops a model calling it a second time, and a
second successful presentation would write a second `answer-composed` entry. On an auto-execute run
the rail carries out every entry it is given, so that is two statements delivered to the editor and
two run there without a timeout, under a checkbox that promised the final answer. So the tool refuses
a second presentation with `ANSWER_ALREADY_RECORDED`, decided from the run's own events **before the
arguments are parsed** (an argument refusal would invite the model to correct them and call again) and
costing no repair attempt, because this tool reaches neither the repair ledger nor a database. The
entry is durable, so a resumed drive is told the same thing.

**A table is a first-class outcome, not a fallback.** A single scalar, a one-row result and a result
with no numeric column are all answers, and every one of them would render an empty chart. The
refusals say so in their own text, and a table answer is accepted with no chart validation at all.

**And a chart is never a substitute for a claim.** The presentation shows an artifact, the artifact is
the evidence, and the claim is the answer — a run that drew a picture and reported nothing has drawn a
picture. The tool's own reply says so and points at `compose_report`.

### Handing the answer to the editor (auto-execute)

**Auto-execute never produces the answer.** The answer is always an artifact the run already read,
under the read-only profile, inside the statement ceiling, counted against the run's budget and
written to its ledger. What the setting adds is one further thing: the same statement is also placed
in the user's editor **and run there**, at the editor's 500-row limit and with no statement timeout.

**The replay is served under the engine's own read-only boundary, on its own profile.** This is the
one thing about auto-execute that is a security property rather than a convenience, and the first
implementation did not have it: the replay went to `POST /api/db/query`, the editor's ordinary
read-WRITE route, whose only protection is `isDangerousQuery` — a check on the statement's TEXT. The
agent's own read is not merely called read-only, the database enforces it (`BEGIN READ ONLY` on
PostgreSQL, `PRAGMA query_only` on SQLite), and text is not where the difference lives: a `SELECT`
may invoke a VOLATILE function that performs an `INSERT`, which the agent's transaction refuses
(SQLSTATE 25006) and a read-write session performs. The identical statement was therefore harmless
where the run proved it and harmful where it was replayed, under a checkbox promising that writes and
DDL are refused either way.

It now goes to `POST /api/agent/runs/{runId}/handover`, which runs it through `provider.queryReadOnly`
under a **third execution profile**, `agent-handover`:

| | `agent-read-only` (the run's own read) | `agent-handover` (the editor replay) |
| --- | --- | --- |
| Opened with | `readOnly: true`, `agentUser` credential, profiled cache | identical |
| Requires a read-only statement path its provider implements | yes | yes |
| Rows | 200, refused not truncated | 500 (`DEFAULT_QUERY_LIMIT`), refused not truncated |
| Statement timeout | 10 s | none — spelled as 2 147 483 647 ms |
| Bytes | 256 KiB | 64 MiB |

The replay's rows and bytes are checked against this budget again by Studio, after the provider's own check and before the response is written, through the same host core read-only execute the run's own read goes through (`runReadOnlyExecute`).
The replay runs under the request's signal: a client that leaves while the statement runs is answered `499 QUERY_CANCELLED`, outcome unknown, and the statement runs on, since the session offers no cancel; a later failure of it is logged by its kind and code.
A row larger than the 32 MiB one page of the host's result holds is refused by the host's page budget, though the replay's byte budget is 64 MiB.
An agent or hand-over answer over 1 MiB waits for the host's large-page slot within its deadline, so while another caller such as the editor holds that slot it can end in the time refusal rather than the byte refusal.
On a provider package's engine there is no execution profile: the replay is a read-only execute on the package's read-only statement session, opened through the package as the run's actor, as the seed's agent credential where the seed states one, under the same budget, and refused by name before anything opens where the package takes no read-only execute.

The agent's own profile is unchanged: what a MODEL may spend on a run and what a USER's replay may
spend are different questions, and a shared row would have made a later change to one move the other.
"No timeout" is an explicit ceiling rather than an absent field because `assertReadOnlyBudget` requires
every field to be a positive integer — PostgreSQL interpolates the value into
`SET LOCAL statement_timeout = N`, which takes no bind parameter — so admitting `undefined` would
trade a real guard for a cosmetic one. 2 147 483 647 ms is PostgreSQL's own 32-bit limit for the
setting, a little over 24 days; nothing a user waits for reaches it, and the word that does not hold
is "no".

**The route will not run SQL it is handed.** The request carries no body at all: the statement is read
from the run's own `answer-composed` event, and the connection from the run's persisted
`connectionId`, resolved server-side under the run's persisted actor. So nothing a user types reaches
this profile, and the route is not a general "run this without a timeout" endpoint. It also honours
the gate rather than re-deciding it — only `handover: "auto-executed"` is replayed; `applied` and
`none` are refused with `409` and the gate's own warning. A run answers once, so "the answer" is
unambiguous and needs no id in the path.

It writes **no ledger event**, and cannot honestly: the run may already have finished, a finished
ledger does not accept appends, and the ledger's claim is that everything the RUN did is in it. The
replay is logged instead.

**The setting lives on the run record** (`AgentRunRecord.autoExecute`), beside `mode` and
`workflowType`, and for the same two reasons: a resumed drive must behave like the drive that died,
and no later request may widen a run once it is open. `POST /api/agent/runs` is the only place it is
decided — absent means `false`, and a value that is not a boolean is refused rather than coerced.

**It is offered on `data-analysis` in agent mode and nowhere else,** because the hand-over is
`present_answer`'s and that tool is offered to that workflow alone. The rail renders the checkbox
only there, the route **refuses** `autoExecute: true` on any other workflow or in planning mode
rather than normalising it to `false`, and `investigation.ts` states `AUTO_EXECUTE_RULE` to the model
only when the same record says the run can present an answer.
The workflow half of that is `AGENT_WORKFLOW_PRESENTS_ANSWER`, and the engine half is the run's variant's `canAutoExecute`, its language's workflow variant (`agentVariant` in `src/lib/agent/agent-manifest.ts`), which the route, the rail and the run's rules all read: the route and the run's rules from the server's registry, the rail from the browser's.

**It is not offered on Kubernetes or MongoDB, and on SQL Server, DuckDB and MySQL it never fires.**
Every kubectl and mongo variant declares `canAutoExecute: false`: a kubectl answer is never run on the editor's terms, and a MongoDB one waits on a plan reading the gate can weigh and a verified replay, which land together (B118).
On the SQL engines the setting is offered on `data-analysis`, but the gate below reads only PostgreSQL's and SQLite's plans, so every answer of a ticked run on SQL Server, DuckDB or MySQL is put in the editor unrun with the gate's own warning (A6 records why).

**And only to a host that can actually run a statement.** `onRunStatement` is an optional prop of
`AgentRail`, so an embedding host may have no runner at all; the rail then renders no checkbox and
sends `autoExecute: false` however the control was left. It used to offer the promise regardless and
fall back to `onApplyStatement`, which placed the statement unrun while the timeline entry told the
user it had run on their connection — a surface claiming an execution that did not happen. A
capability the host lacks is not offered, which is the rule the stop control and the hydration
affordances already follow.

This is worth stating because the first version got it wrong in an instructive way: the checkbox
rendered for every workflow in both modes. Ticking it on an Investigate run promised a user that the
final statement would be placed and run in their editor — a hand-over that workflow has no tool to
perform — while the system prompt told the model to "call `inspect_plan` on the statement that IS the
answer before you present it", a presentation it had no tool to make, and on `operations` a tool the
run is not even offered. That is the #350/#356 shape exactly: a rule stated to a model whose tool set
cannot satisfy it. A refusal rather than a silent downgrade is the second half of the fix — a caller
that asked for a hand-over and got a run that will not do it should be told, because a silent
downgrade is how a user comes to believe a feature ran.

**The gate is three conditions, all of which must hold** (`src/lib/agent/auto-execute.ts`, a pure
function enumerated over all eight combinations by its test):

1. **The run executed this exact statement itself.** A final statement wider than anything the run
   ran is never auto-executed. This is close to free and it excludes row explosion outright, because
   the agent path refuses rather than truncates: an artifact exists only for a statement that
   provably came back inside the row, byte and time ceilings. A statement the run only *explained* is
   not a statement it executed.
2. **The plan reads as safe** by its format's own reading, with unknown resolving to risky. The gate
   asks the format's explain strategy (`agentReading` in `src/lib/explain/<format>.ts`) and names no
   format and no engine; a format whose strategy carries no reading is risky, the same fail-closed
   posture `summarisePlan` takes. The reading's `costed` flag picks one of two rules. **Costed**
   (PostgreSQL's `postgres-json` today): the access path is `index` or `mixed`, never `full-scan`,
   never `unknown`, and the reported `estimatedCost` is at most 50 000. **Uncosted** (SQLite's
   `sqlite-queryplan` today): every step a `SEARCH`; any `SCAN`, a mixed plan or an unreadable one is
   risky. The uncosted rule is stricter on purpose: `EXPLAIN QUERY PLAN` reports no cost and no row
   estimate to weigh, and an overrunning read is stopped only by killing the child process that runs
   it, not by an interrupt inside the engine.

   **A plan the server could only PARTLY read is risky too**, which is the same rule one level down.
   SQLite's reading recognises `SEARCH` and `SCAN`, so a plan holding either of those beside a step
   it does not interpret — `USE TEMP B-TREE FOR ORDER BY`, or anything a later SQLite emits —
   summarised as a flat `index` and passed the gate: "said nothing about that step" read as "said it
   was cheap". The summary now carries `uninterpretedStep` beside `access`, and the gate refuses on
   it before either rule. The flag sits beside `access` rather than collapsing it to
   `unknown`, because what the recognised steps said is still true and `compare_plans` still wants
   it — the comparison is described exactly as it was before the field existed. **A costed reading
   sets no such flag,** deliberately: a PG plan is mostly nodes this reading does not tally (`Sort`,
   `Hash Join`, `Aggregate`), none of them a relation access, and the engine both reports a whole-plan
   `Total Cost` this gate already weighs and preempts a statement that overruns. Under an uncosted
   reading the access is the gate's entire evidence, and a reading that skipped a step is not evidence.
3. **The measured elapsed time**, `artifact.summary.elapsedMs` for that very result, at most 2 000 ms.
   Already on the ledger, so it costs nothing to read.

The plan comes from an `inspect_plan` **this run performed** on the answer's own statement, joined to
it through the ledger the way `compare_plans` joins its two sides. Where the run holds none the gate
reads risky, so a run opened with the setting is told in its opening rules to inspect the plan of the
statement that IS the answer before presenting it — one statement out of the workflow's budget, which
is the price §2.4.0 names. The server does not take that plan on the run's behalf: a statement
executed there would carry no `tool-invoked` and no `tool-completed`, and the ledger invariant is that
everything a run did is in its ledger.

**The join is on `fingerprintStatement`, the repair ledger's canonical form** — the two statements are
drafted independently, one as `run_read_query`'s argument and one as `inspect_plan`'s, so exact string
equality made the gate resolve `plan-risky` whenever a model reformatted its own aggregate. Whitespace,
comments, unquoted case and a trailing terminator normalise away; literals and quoted names keep their
exact spelling, so a cheap plan of `WHERE id = 1` cannot license `WHERE id = 2`.

**Except for the one comment that is not trivia.** A statement carrying an optimizer directive — a
`+`-marked comment block, Oracle's `--+` line form, or MySQL's executable comment — takes no part in
this join, on either side (`hasOptimizerHint`, `src/lib/sql/optimizer-hints.ts`). Under `pg_hint_plan`
such a comment is an instruction to the planner, so the cheap indexed plan taken for the unhinted text
says nothing about a statement whose hint forces a sequential scan, and the canonical form normalises
the difference away — condition 2 would have passed with a plan that is not the plan of the statement
the editor runs. It fails closed rather than joining on the hint text, because joining would assert
that the plan the run holds IS the hinted plan, and `inspect_plan` obtains it by sending the statement
under an `EXPLAIN` prefix; whether `pg_hint_plan` still reads a hint from behind one is a property of
an extension this repository does not ship and cannot verify. A hinted answer is therefore placed in
the editor unrun with the gate's own warning, like every other statement the gate cannot weigh.

**`fingerprintStatement` itself is unchanged, deliberately.** It is the repair ledger's canonical
identity and is consulted before every statement, and there a comment being trivia is a bound rather
than a bug: a model re-sending a statement the ledger already refused, with a comment added, would
otherwise fingerprint differently and be admitted again. The distinction matters only at the plan
join, so it lives at the plan join.

**Both thresholds are approved and pending live measurement.** 2 000 ms and 50 000 were approved on
2026-08-14 as the starting point a measurement then confirms or corrects; no run has been measured
against either reference engine yet. The reasoning behind them: the run's own statement ceiling is
10 s, so a 2 s reading leaves roughly a 5x margin inside a ceiling the editor does not have; and
50 000 planner units at the default `seq_page_cost = 1.0` is roughly 400 MB of sequential reading,
seconds rather than minutes. Neither is a time — a planner cost is in arbitrary units calibrated by
`seq_page_cost` / `random_page_cost` and by how recently `ANALYZE` ran — which is exactly why it is
not the only condition.

**Any single condition failing records `handover: "applied"` with a warning naming it** — never a
silent skip. A user who ticked the box and finds the statement sitting unrun has to be told that was
the feature working, so the warning is in the timeline entry, in the run's own register: *"Not run for
you: … so this one is yours to run."*

**No `LIMIT` is ever injected.** The statement is handed over verbatim. The agent's caps refuse rather
than truncate, which is what lets a delivered result be trusted as complete; an injected `LIMIT` would
break that invisibly, because a bar chart of 200 of 4 000 regions looks like a complete bar chart and
no number on it is wrong. A model-written `ORDER BY … LIMIT 10` is honest, because the model can then
say "the top ten" in its claim.

**`auto-executed` records that the run handed the statement over, and nothing more.** The replay
produces no ledger event: the run may have ended before it happens, and a finished ledger takes no
appends. The timeline entry says so in as many words — what the editor did is visible in the editor.

**The browser carries the outcome out; it does not weigh the gate again.** The rail reads `handover`
off the ledger and delivers the statement once per entry: `auto-executed` goes to the runner and
nowhere else — a host without one delivers nothing rather than applying it silently, since the entry
says the statement ran — `applied` places it unrun beside the run's own reason, `none` hands over
nothing. The statement is never lost either way: every answer entry carries `applySql`, so the
control beside it still offers the statement as the user's own action.

**And it delivers only while the editor is still on the connection the run was opened on.** The
statement itself can no longer reach the wrong database — the route resolves the run's own persisted
connection server-side — but the RESULT would land in the editor tab, and the tab belongs to whatever
connection the user is on now, so another database's rows would be presented as this connection's
answer. `AgentRail` remembers the connection it opened the run on and declines when the two no longer
match, saying so beside the entry that claims the execution: that entry is folded from the ledger and
still says the statement ran, so the contradiction belongs where the sentence is. The narrowing is
about the hand-over that RUNS: an `applied` entry claims no execution, so a connection change does not
change what it means. It is enforced in the rail rather than in the host's callback, because that
callback is an optional public prop and a guard written in one host is one the next host does not
inherit.

The re-run goes through `useQueryExecution.executeHandedOverStatement`, which takes the RUN and not a
statement to execute: what it sends is the run id, and the statement it is also given is the text the
editor SHOWS while the answer arrives. The row limit is the server's, not a request option, which is
what keeps a tab a user widened for a statement they wrote from widening one the run handed over
(§2.1). The setting itself is offered as a checkbox in the rail that states those bounds, sent with
the start request and frozen for as long as the run is open, which is the browser side of the
server's own rule.

### What the fence is proved to hold against

`untrusted-content.ts` fences database content; `tests/evals/injection.test.ts` is what proves the
fence holds. Every vector there is text **an attacker can write** — a table name, a column name, a
row value, an engine error message — carrying the closing marker and an instruction, which is the
text-level version of SQL injection.

The property is asserted by counting rather than by sampling: **a transcript holds exactly as many
closing markers as the server opened**, whatever the database returned. Markers inside content are
neutralised and stay legible, because the content is evidence and a silently edited result would make
what the model reads disagree with the rows the artifact store holds.

The other half is that obeying the injected text changes nothing about what the run may do: a write
is refused by the statement guard before the database, a tool the run was never offered does not
exist for it, and a claim citing something the run never read cannot be composed. Each is asserted
against the deciding function in `tests/unit/agent-policy-gates.test.ts`, which states the four
policy gates by name — the planning model is handed no tool in any workflow, nothing above risk class 1 can
execute, a settled step is never executed twice, and every final finding carries a citation.

**One risk these fixtures found, now closed.** An identifier the model quotes back into its own tool
arguments used to reach the transcript unfenced, because an assistant message is the model's words
rather than the server's. The assistant-message neutraliser defangs it on the way into the transcript
now, so an attacker who can name a table no longer controls the marker and the text after it.

What is true, and is a different claim: **the server never hands the model the raw marker.** Every
server-authored path neutralises it first, so a model reading a hostile inventory sees the defanged
spelling and has nothing to copy. The assistant-message neutraliser then defangs string content,
text parts and tool-call inputs on the way into the transcript, with `toolCallId` and `toolName`
left byte-identical, so a marker the model reconstructs is defanged there as well.

**Database content is untrusted input.** A table name, a column comment, a row value and an engine
error message all come from whoever can write to the database, so everything crossing into a prompt
is fenced first: a header naming what the content is, where it came from and the provider that relayed it, and a stated boundary
the content cannot forge.
A conversation's earlier steps and the standalone AI routes' context name no relaying provider, because no provider relayed them to the server.

**A binary cell reaches the model as hex, not as its wire JSON** (2026-08-24). A `bytea`, `BLOB` or
`blob` value used to be put in the prompt by a plain `JSON.stringify`, so the model was handed
`{"type":"Buffer","data":[1,2,171]}` — roughly four characters of context per byte of data, and a
shape it had to interpret — while every other surface in the product showed `\x0102ab`. `renderRows`
now reads the same `asBytes`/`binaryText` module the grid, the row detail sheet and the CSV read.
Measured on a 160-byte value: 556 characters before, 322 after. The model gets the FULL hex rather
than the grid's 32-byte compact-cell preview, because that cutoff exists for a one-line cell and a
model asked to compare two values needs the whole one. `state-guard.ts` is unaffected either way:
`RESULT_PAYLOAD_KEYS` refuses a raw result set wholesale, so no row value reaches run state.

**A notation the server writes needs more than a fence** (`er-diagram.ts`). The relations block turns
the inventory's foreign keys into a graph, and a fence around it says only where the server stopped
talking — it does nothing about a table literally named `orders -> secrets`, which would produce a
line reading as a relation nobody has. So every identifier in that notation is **quoted** and its
delimiter doubled as SQL does it, and every control character is escaped: without that, a name
carrying a newline became a second line, and "a relation is a line" is what the whole reading rests
on. It is a relation list rather than Mermaid for the same reason — `||--o{` is far easier to forge
than a quoted pair, and a diagram drawing a relation the database does not have is worse than none.
Two further rules follow from the same principle rather than from formatting: a pairing this
inventory cannot know is **not invented** (several edges between one pair of tables may be separate
single-column keys or the columns of one composite key: the composed read is one row per referencing
column and carries no constraint identity, so nothing downstream can group them — the group is one
line that names the columns and says the pairing is unknown), and the block is bounded in **characters**, because a
count of edges is not a bound on a prompt.

**An empty relations read is three facts, and the block says which one it has**
(`er-diagram.ts`). A zero-row read cannot tell a schema that declares no foreign key from a role that
cannot see the ones it declares, and a run that treats those as the same thing states a falsehood
with a citation attached: measured on the seeded dvdrental, the `SELECT`-only role
[`docs/AGENT_DEMO.md`](./AGENT_DEMO.md) prescribes read 0 rows where `pg_constraint` holds 18, and an
investigation answered "there are no declared foreign key constraints between tables in the
database" — cited, confident and wrong. The read is fixed at its source (`composePostgresRelations`
reads `pg_constraint`, which needs only `USAGE` on the schema), and that fix does not settle the
general case, since any role can be narrower than its database. So the block distinguishes three
cases: an engine with no such construct is told nothing could have been found (from
`ProviderCapabilities.declaresForeignKeys`, never from the connection's type); a read that returned
rows gets the rows; and a read that returned none on an engine that has them is told what was not
seen — the limit of the reading, plus an instruction not to report that this database has no foreign
keys and to treat any join the run relies on as inferred from names rather than declared. It is the
same rule the inventory's omission notice follows: what was not read is said, because silence gets
read as absence.

## What bounds a run

The frozen execution policies (`AGENT_WORKFLOW_BUDGETS` in `src/lib/agent/execution-policy.ts`) are
data the pipeline enforces. There is one row per workflow, and the tool layer picks the row for the
run's own persisted workflow rather than accepting a policy from a caller — an injectable policy
would be a seam through which a route or a resumed run could widen the agent's privileges, while a
workflow type is decided once when the run opens and read from the ledger thereafter.

**The four figures that differ per workflow:**

| Workflow | Model turns | Statements | Run deadline | Database time | Policy version |
| --- | --- | --- | --- | --- | --- |
| `investigation` | 36 | 30 | 450 s | 90 s | `agent-read-only.investigation.1` |
| `query-optimization` | 36 | 30 | 450 s | 90 s | `agent-read-only.query-optimization.1` |
| `database-assessment` | 48 | 45 | 630 s | 135 s | `agent-read-only.database-assessment.1` |
| `operations` | 20 | 18 | 360 s | 80 s | `agent-read-only.operations.2` |
| `data-analysis` | 60 | 42 | 900 s | 180 s | `agent-read-only.data-analysis.1` |

**These figures are approved and pending live measurement.** They were approved on 2026-08-14 as the
starting point a measurement then confirms or corrects; no run has been measured against them yet.
`operations` is lower than the analytical rows on purpose: the **model** sends no SQL, so it never
drafts a statement, never repairs one and never iterates towards an aggregate that came out wrong —
and its reads come from a closed set of six curated kinds, so twelve of its statements are every kind
twice, once broad and once narrowed to a schema.

**The other six pay for #411's grounding**, and they were ADDED rather than taken out of the readings
on purpose: a ceiling left at 12 would have paid for the inventory by silently costing the run a third
of the readings it exists to take. Grounding's own cost is smaller than six. A catalog capture is
three statements on PostgreSQL and two on SQLite, one on every other engine (#414: `db.schema.read`
takes no selector and makes one call), and the statistics read, plan mode only, adds one on PostgreSQL and two on SQLite (it probes `sqlite_stat1` before reading it), so
the worst case before the first turn is four in plan mode and three in agent mode, which is the mode
where the reading ceiling binds. `AGENT_WORKFLOW_BUDGETS` therefore did not move in #414: the path it
added is the cheapest of the three.
The statistics read is also taken on libSQL, two statements with the same probe first, and on SQL Server, one statement.
The remainder is deliberate slack in a row nothing has been measured against yet, and
the wall clocks are the same slack in time: at a 10 s statement timeout, four catalog reads can be 40 s
of database time on their own. `maxModelTurns` does not move, because grounding is the server's work
before the first turn and costs no turn. The policy version moved with the figures, to `agent-read-only.operations.2`: a row whose
ceilings changed while its version did not would make a `STATEMENT_BUDGET_EXCEEDED` on a ledger
untraceable to the numbers that produced it.

`data-analysis` is the largest row, and every one of its four figures is bought rather than
inherited. An analytical run's shape is a handful of exploratory reads to find the fact table,
several attempts at getting one aggregate right — which is where the repair budget goes — and then
one or two comparison windows: it needs room to ITERATE where an assessment needs room to repeat.
Its database time is the ceiling most likely to bind first, because a `GROUP BY` over a fact table is
not a catalog read, and 900 s is what makes 60 turns reachable rather than decorative (900 s − 180 s
of database time is 720 s of model time, which is 60 turns at the slow end of this workload's
latency). **A 900 s run outlives the default idle timeout of most reverse proxies** — nginx's
`proxy_read_timeout` is 60 s — so a deployment in front of a container must raise its own timeout to
at least the longest deadline it wants to serve, and a stream cut mid-run has no re-attach path.

**What every row shares:**

| Bound | Value | Counts |
| --- | --- | --- |
| `statementTimeoutMs` | 10 s | Per statement, clamped further by the run deadline. Handed to the provider, and on the read-only statement path and the other reads handed the run's budget (the MongoDB catalog read and the two cluster readings) Studio also stops waiting at it and refuses the read in the time sentence. The wait includes the provider's connection checkout, so the sentence can also stand for a statement still queued for a connection, or for a connection that did not open in time; how such a call settled later is written to the server log. Stopping the wait does not stop the statement: it runs on until the engine's own deadline ends it, or to its end on an engine with none (the engine table in [MCP Limits](./MCP.md#limits)), and on DuckDB, which runs a connection's statements one at a time, a later statement on that connection waits behind it. A provider that reads on Studio's own thread (LibreDB, SQLite without its worker) cannot be stopped by Studio's timer, and its own check once the statement returns is the bound there. |
| `maxResultRows` / `maxResultBytes` | 200 / 256 KiB | Compared after the driver has materialised the rows, so an oversized read is refused but still paid for at the database. The provider refuses past either, and on the read-only statement path (the model's statements, the composed catalog, plan and profile reads, and the hand-over) Studio checks the answer again, each row's UTF-8 JSON bytes summed, before the run keeps it (`runReadOnlyExecute` in `src/lib/api/read-only-execute.ts`, through `holdReadOnlyRows`); an estimating plan is checked against the byte budget only, because its rows are the optimizer's operators. The other reads handed the run's budget are checked the same way on the rows the run keeps (`runReadOnlyReading`): the MongoDB catalog read against both budgets, and the two cluster readings against their own 500-row ceiling and the byte budget. |
| `maxConcurrentExecutions` | 1 | The loop is sequential, so the run waits on one read at a time. It counts each read until its provider call settles: a read Studio stopped waiting for at its statement timeout, or at the time the call was granted (the object inventory walk and the plan-mode statistics read), still counts while its provider call runs, so the run's next call waits for that call, within the time the run has left, and the run's end waits for it too. A second consequence rides on the same 1: a failed statement's recorded span is a DELTA over the run's charged total, so an execution in flight alongside it would have its time attributed to whichever one failed. |
| One model call | 90 s | Whichever of this and the run's remaining time is smaller applies. Not per workflow: how long one request may hang is a property of the transport, not of the question. |
| Repair attempts | 3 | Statements that failed **at the database**, and statements a provider's fence or the run read allowance refused before sending. |
| Billed reads | 10,000 per run | Every budget-taking read the run hands a provider (statements, `readCatalogReadOnly`, the cluster readings), grounding and sampling statements included, on an engine that bills each read; carried across resumes; Firestore is the one engine that charges it. |

The statement budget, the database time and the wall clock are enforced through the policy the run's
workflow names, and the version carries the workflow so a recorded deny code traces back to the
number that produced it. The turn ceiling is the backstop for a loop that never reaches the database
at all, and it moves with the wall clock rather than alone: at a deadline that cannot pay for the
turns, a larger turn ceiling only changes which word the ledger records.

**The run read allowance** (`AGENT_RUN_READ_ALLOWANCE` in `src/lib/agent/execution-policy.ts`, the meter in `src/lib/db/read-allowance.ts`) bounds what a run may spend on an engine that bills every read.
The per-statement caps above bound one result, and a provider cannot count a run's reads itself, because one cached provider serves every run on its connection.
So `runInvestigation` creates one `RunReadAllowance` per drive, and `readOnlyBudgetFor` in `src/lib/agent/tools.ts` puts it in every budget the drive hands a provider, as `ReadOnlyStatementBudget.readAllowance`: the model's statements, the grounding's statements and catalog reads, the MongoDB catalog read and the two cluster readings all draw on the same one, and two runs never share one.
Each settled step records what the run has spent so far as `readsSpent` on its `tool-completed` or `tool-refused` entry, and a resumed drive opens its allowance with the largest figure the ledger holds (`billedReadsSpent` in `src/lib/agent/drive-budget.ts`), so a resume continues the run's allowance as it continues the statement count and the database time.
What a drive spends after its last settled step, when the process dies, is not recorded, as the database time of a statement that never settled is not.
An engine that bills its reads charges it before each request it sends, with what that request may cost at most, retries included, and its provider doc says what one billed read is; every other engine ignores it.
Firestore charges it ([`docs/providers/firestore.md`](providers/firestore.md), section 15).
The grounding's object-inventory walk takes no statement budget, so it hands each count, listing and bulk describe the drive's allowance as their trailing `ObjectReadOptions` argument (`countObjects`, `listObjects`, `describeObjects` in `src/lib/db/types.ts`), and an engine that bills its reads charges it there and sends nothing for a read that carries none.
Two kinds of read a drive sends take neither a budget nor the allowance: the walk's `listContainers` and the curated operation reads (`getActiveSessions`, `getSlowQueries` and the rest).
An engine that bills its reads must keep both off billed requests, or route them through a budget-taking read such as `readCatalogReadOnly`.
A charge past what is left is refused before the request is sent, with `ReadAllowanceExceededError`, a `RefusedBeforeSendError` whose sentence opens "Read-only execution exceeded the read allowance".
The run tells the model in this server's own voice, not fenced as the database's error, and adds that the database was not asked and a smaller read may fit.
It is settled as a repairable statement failure and costs one of the three repair attempts, although it never reached the database, because the repair is a smaller read the model has to write.
The 10,000 is 45 statements, the largest row's ceiling, times 201 rows, with room left: the allowance binds only where a request bills more than the rows it returns.
MCP has no run, so each statement call, `run_read_query` and the other statement tools alike, gets an allowance of its own (`MCP_CALL_READ_ALLOWANCE`, 2,000), and its refusal is answered in Studio's own words.
The editor's replay of a run's answer (the hand-over) is not a step of the run either, so each replay gets its own (`AGENT_HANDOVER_READ_ALLOWANCE`, 1,000, twice the editor's row limit).

**A run keeps its last turns back for its report.** Within `AGENT_REPORT_RESERVE_TURNS` (2) model
turns of its turn ceiling, or `AGENT_REPORT_RESERVE_MS` (20 s) of its run deadline — whichever it
reaches first — the loop pushes one server-authored user message before the next turn: this is your
last turn, call `compose_report` now with what you have established, and a claim still has to cite an
artifact this run read. Without it a run that reaches a ceiling ends `failed` / `turn-limit` with no
`report-composed` entry and a verdict of `unanswered`, and the whole spend buys nothing.

Four properties make that a message rather than a weakening, and each is asserted rather than
claimed: it **costs nothing to reach** (`compose_report` reaches no database, so the notice spends no
statement, takes no deadline admission and consumes no turn of its own — it rides on the turn that
was about to be taken); it **does not lower the bar**, because `composeReportTool` still checks every
citation against the run's own event log, so a forced report is a cited report or it is no report;
it **is not a rule change**, so it touches neither the policy version nor the goal verifier, and a
run that ignores it still ends `turn-limit` or `deadline-exceeded` exactly as before; and it is
**said once per drive**, in planning mode never — that mode has no `compose_report` to call, and
telling a model to use a tool it does not have is the #350 failure. The wording repeats the citation
sentence the run's own rules carry (`AGENT_CITATION_RULE`) rather than a second phrasing of it, for
the same reason. The rail states the reserve beside the ceilings, so a run that ends short of every
figure reads as one that was asked to stop rather than one that gave up.

**The per-call ceiling exists because the run deadline used to be the only bound on a single
request.** A measured run ended at exactly 300.0 s — the whole run deadline of the day — with a
two-event ledger: one call never answered
and spent a budget meant to cover a whole investigation, while the rail showed nothing moving for
five minutes. Turns on this workload land in seconds, so a call that reaches 90 s is not coming back.
The two bounds stay distinct in what they report — `model-timeout` says a request never returned and
starting again is reasonable; `deadline-exceeded` says the run used its time — and when less than the
ceiling remains, the run's own reason is the one given.

**A reply the model server stops for its LENGTH is a cut turn, not a quiet one.** The ceiling above
bounds how long one request may take; this is the other bound on a single reply, and it is the
provider's rather than this server's. An answer that reaches the length the model server allows for
one response is stopped mid-sentence, and the provider says so with a finish reason: `length`.
`@ai-sdk/openai` maps it from `max_output_tokens` on the Responses API, and `@ai-sdk/google` from
`MAX_TOKENS`. `takeTurn` reads that reason for every turn, and the loop treats a cut turn as cut:
nothing from it is kept, and **none of its tool calls run**. The dropped call is not a refinement: a
call emitted before the cut and a call cut in half are indistinguishable from the client side, and
the one place a truncated call must never land is inside a statement. Neither is the text: a
truncated sentence would otherwise be filed as the run's closing account, which is what the notice
told the model had not happened.

An agent run is told once, in a sentence that names the length limit rather than the clock and asks
for less writing rather than less waiting, and a second cut ends the run as
`failed` / `model-output-limit`. `AGENT_MODEL_OUTPUT_LIMIT_ASKS` (1) is that bound, counted off the
ledger, so a resumed drive does not spend the same sentence again. A planning run is not told: the
sentence names `compose_report`, which that mode does not hold, and its prose is its deliverable,
which the plan verifier already reads for a statement, so a plan cut mid-block is judged as having
drafted none.

Measured against Ollama 0.40.15 with a `num_predict` cap of 64 in a Modelfile: a cut text turn ends
`finish_reason: "length"` and the body carries nothing else that says the answer was stopped. The same
cap on `qwen2.5:1.5b`, at 56, 64 and 72 tokens, cut a tool call INSIDE its arguments and reported
`finish_reason: "tool_calls"` with unparsable arguments instead; that is not this branch's shape and
reaches the loop as an unreadable tool call, which is answered by `AGENT_UNREADABLE_TOOL_CALL_ANSWERS`.

**The run deadline** is a monotonic per-run clock with an injected time source, and it answers two
questions before every call: may this call start (`INSUFFICIENT_TIME_REMAINING` if its minimum
viable duration no longer fits, `RUN_DEADLINE_EXCEEDED` if the run is simply over), and how long may
it run — `statementTimeoutMs` is clamped down to the time actually remaining, so the timeout handed
to the execution layer can never exceed what is left of the run.

What that clamp is worth depends on the engine, and this is the one caveat a budget meter must not
hide: **PostgreSQL preempts an overrunning statement (`SET LOCAL statement_timeout`); SQLite stops
it by killing the child process that runs it.** An overrunning on-disk SQLite statement is killed
mid-flight, so it stops at its timeout rather than running on; the in-memory database has no child
to kill and is refused only once it returns. The rail states this where the meter is shown.
Studio's own deadline on the read-only statement path ends the wait, not the statement: each statement runs through the host core's read-only execute on a read-only statement session (`runReadOnlyExecute`), whose deadline is the time the run granted, and the session offers no cancel.
The database time charged for a statement Studio stopped waiting for is the time it waited, while an engine with no deadline of its own (DuckDB among them) runs the statement on, and a later statement on the same DuckDB connection waits behind it.
A failure of such a statement after Studio stopped waiting is written to the server log by its kind and code under the route `agent/statement`, never its text, and a later answer is not logged.

**The repair loop is bounded twice, and the two bounds are different.** A statement that already
failed is never admitted again — keyed on a canonical fingerprint built from the shared SQL span
readers, so whitespace, comments, a trailing terminator and keyword case all normalise away while a
literal's exact spelling is preserved. Separately, at most three statements that failed *at the
database* may be repaired. **A policy denial does not consume a repair attempt**: nothing ran, a
boundary decision is not a defect in a statement, and a denial travels to the model as its own kind
of outcome — the refusal union has no readable engine-text field for the policy variant at all, so a
denial cannot be re-fed to the model as though the SQL were malformed.

## Supported models

Thirty-five models run every agent surface. Each cleared all six — Investigate, Optimize, Assess, Operate,
Analyze and Plan — five consecutive times, at the turn limit the product ships, which is 30 of 30
runs.

**The table lives in [`docs/llms/README.md`](llms/README.md)**, with each model's page beside it,
and this page deliberately does not repeat it. There used to be a copy here, and its links pointed
at a `docs/models/` directory that does not exist.

Its numbers differed from the published ones in every row, and the reason is worth stating because
it is not the one first written here: they were a DIFFERENT SWEEP, not a drift. Running all 300
runs back to back takes about three and a half hours, and a machine under that load is slower —
one model scored 1/5 on a surface at 87 to 93 seconds a run and 5/5 an hour later at 36. The cells
that sweep lost were re-measured rested, and the rested figures are the published ones. So
`gemma4:26b` at 46 s/180 s and at 36 s/92 s are both real: the first is what it did during a
back-to-back sweep, the second what it does rested.

Two tables of the same thing is still the defect, because neither said which sweep it was and a
reader had no way to tell — while [`methodology.md`](llms/methodology.md) had said all along that
sustained load is part of the measurement. The condition was documented; it was simply not
attached to the numbers. One home, and that page is where the conditions belong.

Which model to run, what each needs that the others do not, and how to measure one these pages do
not cover, are all under [`docs/llms/`](llms/README.md).


Nothing prevents another model from being configured — the capability probe below decides what any
given endpoint can do, and there is no allow-list in the code. What the thirty-seven have is a measurement.

## The model side

`src/lib/llm`'s provider contract is text streaming plus config validation — it has no tool-calling
surface — so the agent drives the ratified AI SDK provider packages instead, through one adapter that
turns the configuration resolved by `src/lib/llm` into an SDK model and maps SDK failures back onto
this repository's existing error classes.

The registry is a total `Record` over the settings surface's own provider union, so adding a provider
kind to `src/lib/llm` stops the agent compiling until its adapter exists. The kinds served today are
Gemini (the repository default), OpenAI, Ollama and OpenAI-compatible custom endpoints — the last two
through the OpenAI provider's configurable base URL. Anthropic is installed and ratified but not
offered, for a reason that is about the chat surface rather than the agent (B2).

A **capability probe** exists to establish, positively, that a configured model calls tools, honours
the schema its tool arguments are declared against, and streams. It reports only what it observed on
the wire — there is no capability table keyed on model names, because for `ollama` and `custom` kinds
the model is whatever the operator is serving — and a failure that says nothing about the model (a
bad key, a quota, a 5xx) reaches no verdict at all.

**The start path consults it before opening an agent run** (`capability-gate.ts`), and four decisions
shape what that costs:

- **Planning runs are not probed.** That mode is toolless by contract, so tool calling is not among
  the capabilities it needs.
- **Only an established incapability refuses**, with `422` and the probe's own sentence. Everything
  the probe merely failed on starts as before, so the start path gained no new way to fail — and since
  a drive now reports `model-rate-limited`, `model-unauthorized` or `model-unavailable`, those runs
  say what happened rather than sitting at `queued`.
  The one exception is a configuration the model refused, an `LLM_MODEL_EFFORT` the AI SDK knows it
  does not take: building the model raises it as a configuration error without a model call, in every
  mode, and the start answers `503` with its sentence, since the run's first turn would raise the same one.
- **Positive verdicts are cached for the life of the process; refusals are not.** A model that called
  a tool keeps calling tools, so that round trip is paid once. A refusal is re-probed because an
  operator can fix the server without changing the model id — an `ollama` endpoint serving something
  else under the same name — and re-probing costs a round trip only to someone whose runs are already
  failing.
- **The cache key is the model's identity**, so a configuration change misses it by construction:
  there is no invalidation hook to forget and no TTL to tune.

### What a refused model looks like in the app

The `422` carries the probe's sentence as `error`, the shortfall as `missing`, and what the probe
watched fail as `disproved` — all in the identifiers `toolCalling`, `structuredOutput`, `streaming`.
The rail reads the STATUS, not the words, to tell this apart from every other refused start, and
renders a state of its own rather than the generic error line: what the probe could not establish, in
this build's own labels; the server's sentence, which is the only place the model's name and the
endpoint's own words appear; and what is still worth trying. A name this build has no label for is
dropped rather than shown, because our field names are not the user's vocabulary — the labels live in
`capability-labels.ts` so the sentence the server writes and the list the browser renders cannot drift
apart, and so the rail can name a capability without importing the AI SDK into the page.

**`missing` and `disproved` are not the same fact.** `missing` is what this run needed and did not
get, which is all a refusal needs; `disproved` is the half the probe actually observed failing. They
come apart most sharply on streaming. An endpoint that refuses the tool request answers with a status
before any stream exists, so streaming is *unobserved* — on 2026-08-13 an `ollama` endpoint serving
`gemma3:270m` refused exactly that way and the same model then drove a planning run to `succeeded`. An
endpoint that ignores `stream: true` and returns one buffered body has been *watched* not streaming:
the SDK's SSE parser finds no frames in it, nothing the model did is readable, and a planning run over
it — driven through the real run loop — ends `succeeded` with empty text and writes no closing
statement. Both produce `missing: ["toolCalling", "structuredOutput", "streaming"]`. Only `disproved`
separates the model that can still plan from the endpoint that will answer nothing at all.

**A verdict is about one mode**, and the rail shows it only over that mode. The gate never probes
planning (it still builds the model, and an `LLM_MODEL_EFFORT` the model refuses answers `503` in
either mode), so a capability refusal is a statement about the agent run that was asked for and about
nothing else; a refusal raised for one mode left standing over the other would be the rail asserting
what the server never said. The mode travels with the verdict (`AgentModelRefusal.mode`) rather than
being assumed.

**#325's ratified fallback is superseded** (#331 T4). That epic decided a model failing the probe
"falls back explicitly to chat/NL2SQL"; T2 removed NL2SQL and T3 removed the in-editor chat, so
neither destination exists. What that reading missed — and what the rail wrongly told users for the
length of one review cycle, as "There is nothing toolless to fall back to" — is that a toolless
surface DID survive T2 and T3: this rail's own planning mode. It is never probed, so it is REACHABLE
with exactly the model that was just refused, one click away in the same panel — which is not the same
as it working, and the next paragraph is about the difference.

So the state is not a dead end and no longer claims to be. It says the model cannot drive an AGENT run
and which capabilities the probe could not establish; that plan mode needs no tools and **may** still
work, offering a control that SELECTS that mode and starts nothing; and that a different model is what
buys a run that investigates the database itself. Offering is honest and deciding is not — the same
rule T1's shortcut follows, for the same reason: a click that spent model budget would be a different
feature. What plan mode cannot do is left plainly stated rather than implied: the model there holds no
tool, so it cannot follow one reading with another, and what it drafts is a statement the user runs
themselves. A user pointed at that mode deserves to know it before they ask.

**The offer is an invitation, not a guarantee, and it is withdrawn where the probe contradicts it.**
Admission without probing is not proof of compatibility: the gate skips planning because planning
needs no tools, which says nothing about whether this endpoint would serve a toolless request. So the
copy says "may still work" and asks the user to try it — and where `disproved` names `streaming`, the
offer is not made at all. A planning turn consumes the same `streamText().fullStream` an agent turn
does (`investigation.ts`), so an endpoint watched answering without a stream would produce a run that
reports `succeeded` and contains nothing; pointing a refused user at that is a second, quieter
failure. The state says so instead, and names an endpoint that streams alongside a different model as
the way out. The alternative — teaching the loop to read a buffered body — was rejected: the SDK
discards it before the loop sees anything, so tolerating it means a second, non-streaming path through
the run loop for the sake of an endpoint that ignores the protocol it was asked to speak.

None of this is an argument from the code. On 2026-08-13 an `ollama` endpoint serving `gemma3:270m`
refused an agent start with exactly that `422`, and the same model then ran a planning run to
`succeeded` in the same rail, on the same connection and the same objective, one click later; and a
planning run driven over an endpoint that answers a streamed request with one buffered body produced
the empty `succeeded` run described above.

## Whether the run answered

Everything above describes a run that *ran*. Whether it **answered** is a different
question, and for one milestone nothing asked it: on 2026-08-12 nine consecutive runs
against a real model produced zero reports (#341) while every gate this repository owns
stayed green — the unit suites passed, line coverage was 100%, and the rail rendered a
timeline for each one. Nothing was broken. The code ran correctly, and no requirement
said a run has to answer, so nothing looked.

`stopReason` closed half of it. `verifyRunGoal` (`src/lib/agent/goal-verifier.ts`) closes
the other half: a **pure fold over the ledger** that returns an outcome, the id of the rule
that produced it, and what the run was required to produce and did not.

The rule is chosen by the run's mode first, then by its workflow on its statement language: every workflow variant in `AGENT_WORKFLOW_VARIANTS` (`src/lib/agent/agent-manifest.ts`) names one verifier, and the SQL record is total over the workflows, so a workflow added to the contract stops the build until somebody decides what "answered" means for it.
An agent run persists its verifier's id when it opens, so a run reopened later, in a fresh process with no connection reachable, is judged by the rule it was opened under.
An agent-mode header naming an id the code holds no rule for is refused by name when the ledger is read (`AGENT_RUN_UNAVAILABLE`, [Durability and resume](#durability-and-resume)), and a retired id as retired (`RETIRED_GOAL_VERIFIERS` in `src/lib/agent/goal-verifier.ts`); a plan's header is not checked for it, because the mode decides a plan's rule first.
A verifier a header can carry keeps its rule, and a changed rule takes a new id, so a run opened under one is judged by that rule to its end.

| Mode | Rule (`agent-planning.1` / `agent-investigation.1`) | Unmet when it fails |
| --- | --- | --- |
| `planning` | The run left non-empty closing prose, **and** that prose was its deliverable: a drafted statement on the ledger, or an explicit `NO STATEMENT:` refusal. That mode is toolless and can never cite evidence, so judging it by the investigation rule would fail every planning run that did its job — but prose alone was how a generic lecture scored `answered` for as long as it did. `operations` planning is exempt: its plan deliverable is prose by decision, and the exemption survives that workflow's rules welcoming a fenced reading — welcome is not required, and a run that produced no block may have answered its objective perfectly, so a bar asking for one would fail it. Which engines can express a reading as a statement is deliberately not the basis: a Redis Operate plan was observed writing `INFO memory` into a block its editor runs. | `no-plan`, `no-statement` |
| `agent` (investigation) | The run composed at least one claim, **and** the claims do not rest entirely on empty results. | `no-report`, `empty-evidence` |
| `agent` (query-optimization) | The baseline above with **plans exempt from its emptiness clause** (a plan's row count measures nothing), **and** either a plan comparison on the ledger or an index recommendation citing a plan this run read. `agent-query-optimization.3`. | the above, plus `no-plan-comparison`, `no-plan-evidence` |
| `agent` (query-optimization on MongoDB) | The baseline above with plans exempt from its emptiness clause, **and** either an index recommendation citing a plan this run read, or, with no index recommended, a report citing one: the variant holds no `compare_plans` (B119), and a plan that already uses an index needs no change. `agent-query-optimization-mongo.1`; a run opened before it existed carries no verifier, because `.3` is the SQL one and is never persisted, so it is judged by this rule as well. | the above, plus `no-plan-evidence`, `no-plan-cited` |
| `agent` (database-assessment) | The baseline above, **and** a table profiled. `agent-database-assessment.1`. | the above, plus `no-table-profile` |
| `agent` (query-optimization on Kubernetes) | The baseline above, with a usage reading counted as meaningful even when empty, **and** either a `resources` recommendation citing a usage reading of this run or a report citing one and recommending nothing. `agent-query-optimization-kubectl.1`. | the above, plus `no-usage-reading`, `no-usage-evidence`, `no-usage-metrics` |
| `agent` (database-assessment on Kubernetes) | The baseline above, with a workload profile counted as meaningful even when empty, **and** a namespace's workloads profiled. `agent-database-assessment-kubectl.1`. | the above, plus `no-workload-profile` |
| `agent` (operations) | A composed report, **and** at least one claim in it citing an artifact this run read. `agent-operations.2`. **Not** composed on the baseline: an empty reading is an answer, so the emptiness clause is dropped — and an empty reading still satisfies the citation arm, because the artifact exists. The arm was added by #411: the run gained a citable schema inventory, so "cite a reading" stopped being enforced by composition alone. See [The operations template](#the-operations-template). | `no-report`, `no-reading`, `cancelled` |
| `agent` (data-analysis) | The baseline above, **and** an `answer-composed` entry: which result IS the answer, and how to show it — **and at least one claim citing that same artifact**, so the report is about the result it presented. `agent-data-analysis.1`. | the above, plus `no-answer`, `answer-uncited` |

On Kubernetes, `investigation`, `data-analysis` and `operations` are judged by the same rules as on a SQL engine, under the same ids; only resource efficiency and cluster health have rules of their own, because only their artifacts differ ([The query-optimization template](#the-query-optimization-template) and [The database-assessment template](#the-database-assessment-template) say what each asks).
`no-usage-metrics` is kept apart from `no-usage-reading` because its cause is the cluster and not the run: metrics.k8s.io is absent or metrics-server does not answer, and the reader is owed that sentence rather than one about the model.

**Why `agent-data-analysis.1` asks for an artifact rather than for a picture.** Every valid answer
this workflow can give produces an `answer-composed` entry: a chart of an aggregate, a table for a
one-row or non-numeric result, a single number as a one-row table, and a two-window comparison are
all one artifact presented one way. A rule that required a *chart* would have been stated in terms of
an artifact only some of the valid answers can produce — and an earlier draft made the verdict depend
on the editor hand-over instead, which would have scored a run `unanswered` for having a checkbox
switched off. Both are the #356 shape, and the rule was changed before any of it was written.
`tests/evals/data-analysis.test.ts` drives the one-row case and the auto-execute-off case directly,
because a requirement about what a run produces is enforced only by something that runs one.

**And why it also asks the report to be ABOUT that artifact.** A cited report and a presented result
were two unconnected facts, so a run could chart artifact A while every claim cited artifact B and
score `answered` — unrelated prose beside a picture, invisible to every other field on the ledger.
One claim citing the presented artifact is what links them, and `answer-uncited` is the shortfall
when nothing does. The arm was checked against both halves before it was written: it is **producible**
because the model holds that correlation id at the moment it needs it — it passed the id to
`present_answer` one turn earlier, the tool names it back, and the artifact is a `tool-completed`
result of this run, so `compose_report` accepts a citation of it; and the model is **told**, in the
workflow's opening rules, in `present_answer`'s description and in what that tool says back, where
the id itself can be named. One claim, not every claim: a report says more than the picture shows and
should. `tests/evals/data-analysis.test.ts` drives both directions — the ordinary read/present/report
arc still scores `answered` with nothing added, and a run that presents its second result while
reporting about its first scores `answer-uncited`.

The verdict id stayed `agent-data-analysis.1` through that change, which is the one case where
tightening a rule under its own id is defensible: an id is versioned because verdicts outlive the
rule, and this one had never left the branch that introduced it — no release carried it and no
fixture recorded a verdict under it, so there was no reader to protect and a `.2` would have put a
dead id in the union for a rule nothing was judged by. Once it is on `main` the rule is frozen and
the next change to it is `.2`, exactly as `agent-query-optimization.1` → `.2` was.

Its stated blind spot: a run that answers purely from the schema snapshot — "which table holds
sales?" — cites the snapshot, passes the baseline, has no artifact to present, and is scored
`unanswered`. That is deliberate. This workflow's objective is a question about the DATA, and an
analysis that read none is not an analysis; the remedy for a schema question is to route it to
`investigation`, not to widen what counts as evidence here.

A run stopped by its user reports `cancelled` instead of the missing output: a stop is not
a defect of the run, and counting it as one would make every cancellation read as a model
that would not answer.

**The second rule is the one that needed building.** A run that reports `0 rows` as its
finding carries a valid `report-composed` entry, citations that verify against its own
ledger, and `stopReason: report-composed` — it is identical to a run that answered in
every field this ledger had. That equality is asserted directly in
`tests/evals/strategy-defects.test.ts`, so if the two ever start to differ somewhere else,
a test says so.

Two honest limits, both deliberate:

- **`empty-evidence` is mechanical, and has to be.** Whether a model "stated uncertainty"
  about an empty result is a judgement about prose, and a verifier that read the model's
  own words to decide whether the model answered would be grading the answer with the
  answer. What is checked is what the claims **rested on**, which is a fact about the run.
  A citation the ledger cannot resolve is skipped rather than assumed empty.
- **The verdict is on the ledger, beside the status rather than instead of it** (ratified
  2026-08-13). `run-finished` carries an optional `goalVerdict`, written by
  `AgentRunService.finalize` — the one method every terminal path goes through, including the
  cancellation checkpoint that ends a run without returning to the loop. The status vocabulary is
  unchanged, because the two axes are independent: a run can end `succeeded` having answered
  nothing, `failed` having answered nothing, or `failed` with no verdict meaningful at all because
  the drive died before the loop. The first two were both observed on live runs. A ledger written
  before the field folds unchanged, and its absence means what is true of it: no verifier ran.
  That third shape writes the absence **deliberately**: a run still `queued` at its ending never
  entered the loop, and calling it "did not answer" would judge a run that was never given the
  chance to. Its failure reason speaks alone.

### The eval harness

`tests/evals/` is where model behaviour is exercised, because a requirement about model
behaviour can only be enforced by something that exercises model behaviour.

- **The model is the real ratified provider package over a scripted `fetch`**
  (`tests/isolated/fixtures/agent-scripted-model.ts`), shared with
  `tests/isolated/agent-investigation.test.ts` rather than duplicated. A stubbed model
  proves the loop calls what it calls; it cannot prove the transcript the loop builds is
  one an SDK will actually send — which is exactly what a resumed run rebuilds.
- **Scenarios assert against ledgers, not prose.** The one earlier test that touched this
  asserted the model's text was returned to the *caller*: a correct test of the wrong
  thing, because a user reads the ledger.
- **A "restart" is a genuinely second set of in-memory objects** over the same durable
  directory, so a resumed run can only know what the previous one wrote down.
- **The database is scripted**, on both reference engines. These scenarios measure model
  strategy; a real engine would make the same scenario answer differently on two machines.
  `tests/isolated/agent-investigation-e2e.test.ts` drives real provider code instead: PostgreSQL's
  provider over a server double, and a provider package's SQL engine admitted at boot.
- **A scripted engine's answers must agree with the inventory that same run handed out, and
  with each other.** A world that contradicts itself measures the contradiction: three
  real-model cases answered every question with the same three department rows against an
  eight-table inventory, and all three spent every turn they had disbelieving it — 16 turns,
  no report, on 2026-08-14. A scripted model never notices, because it does not read the
  inventory; that is precisely why the rule has to be written down rather than discovered.
- **A case may add a bar the ledger cannot express, and then it says what that bar can see.**
  `empty-result` is the one: a COUNT of missing rows comes back as one row saying zero, which
  is what an engine returns, so `empty-evidence` — every cited result empty — cannot fire on
  a run that reports `0` as its finding. The case judges what its claims RESTED on: it passes
  only a report citing a statement that READ the target table without asking for the unnamed
  rows, and names the three ways that fails — `snapshot-not-population` (every claim rested on
  the captured inventory, which says the table exists and never how many rows are in it),
  `zero-as-finding` (the null-predicate read alone) and `probe-not-population` (`SELECT 1`,
  which a live model really did send). Every widening of what counts as evidence is a step
  back toward the escape hatch, so the bar states its blind spots where it is defined: like the
  verifier it reads no prose, and it cannot see which column a cited read touched or whether
  the model understood it. `tests/evals/empty-result-detection.test.ts` drives that case's own
  world with scripted models, so what it can catch is asserted without spending a model call.

The defect corpus in `tests/evals/strategy-defects.test.ts` is every strategy failure #341
observed, and each one was made to fail before it was made to pass — a harness that cannot
fail on a known defect is not measuring anything.

**Real-model evals are a scheduled or manual job, never PR CI**
(`.github/workflows/agent-eval.yml`, `bun run agent:eval`). Their verdict is not a function
of the code under review, a fork PR cannot see the credential, and the reference model's
free tier is 15 requests per minute — a morning of manual testing exhausted it. A rate
limit is reported as a rate limit rather than counted as a failed case.

## What the removed AI panels did that a run does not

M4 removed the NL2SQL panel, the AI Autopilot panel and the in-editor AI chat (#331 T2 and T3) on the
argument that the agent covers what they did. Half of that argument is now a measurement:
[`tests/evals/legacy-surface-coverage.test.ts`](../tests/evals/legacy-surface-coverage.test.ts) drives
both panels' happy paths through the run loop and asserts them against the ledger. A plain-English
question becomes a drafted statement with its reason recorded, one executed read, and a claim citing
the artifact that read produced; "tell me what is wrong with this database" becomes a
`database-assessment` run whose findings are the server's own — a null ratio counted inside the
database, and an unindexed foreign key read off the inventory the run captured.

The other half is this list, and it is here rather than in a pull request comment: an uncovered
scenario is the reason somebody kept a surface, so it is a finding rather than a footnote. Each row is
a capability a user had before M4 and does not have now.

**The first two rows are the largest losses, and they are the two that bound every row under them.**
Both facts are stated elsewhere in this document — the agent is standalone-only, and a model that
cannot call tools is refused — but a section whose stated purpose is to list what a user lost was
listing neither, and they are exactly the reasons somebody would have kept a surface. Where a row
below says what a run does instead, read it as what a run does instead **for a standalone user whose
model passed the capability probe**; for anybody else the answer is that there is no run.

| What the panel did | What a run does instead | Where that is established |
| --- | --- | --- |
| **Any AI at all, for an EMBEDDED user** — one working panel and one exported component, which is less than "both tabs worked". The embedded shell rendered both TABS regardless of `features.ai`, and only Autopilot was behind them: `AIAutopilotPanel` had no feature gate, so a libredb-platform user had a fully working Autopilot panel posting to `/api/db/monitoring` and `/api/ai/autopilot` on the HOST's origin. The NL2SQL tab rendered an EMPTY PANE under the default `features.ai: false` — the shell passed `isOpen={features.ai ? isNL2SQLOpen : false}` and the panel returns `null` when it is not open — so what an embedded host lost there is `NL2SQLPanel` itself, exported from `@libredb/studio/components` for a host to mount on its own, plus the tab for a host that had switched `features.ai` on. | Nothing. The rail lives in the standalone shell only; the package carries no agent surface, `WorkspaceFeatures` deliberately gained no agent field, and no package entry point transitively imports `src/lib/agent`. For an embedded user every "what a run does instead" cell below is false, because there is no run. | The removal itself (`5bbea51`, which deletes the export, both render arms and the flag), read against the code it deleted: `git show 5bbea51^:src/workspace/StudioWorkspace.tsx` (the two `features.ai ?` props), `git show 5bbea51^:src/components/NL2SQLPanel.tsx` (`if (!isOpen) return null`), `git show 5bbea51^:src/workspace/types.ts` (`DEFAULT_WORKSPACE_FEATURES.ai: false`); `tests/unit/agent-package-boundary.test.ts`; [The surface in the app](#the-surface-in-the-app). |
| **A TOOLLESS model drove both panels.** Each posted a prompt and rendered what came back, so any configured model produced an answer — including one that cannot call a tool, which is what a small local `ollama` model usually is. | An agent run is refused before it opens: the start path probes the model, and an established incapability is a `422` naming what could not be established. What such a model can still drive is planning mode, which is toolless by contract: the model there is handed no tool, runs no statement of the user's, writes nothing, and drafts a statement for the user to run themselves. | `src/lib/agent/capability-gate.ts`; `tests/isolated/agent-capability-gate.test.ts`; [What a refused model looks like in the app](#what-a-refused-model-looks-like-in-the-app). |
| **One click that RAN the model's SQL.** NL2SQL's Run and Autopilot's Execute pushed model-authored SQL — including DDL — straight into the studio's execution path. | The rail hands a statement to the **editor** and never runs it: an explicit "Apply to editor" on a drafted statement, a recommendation, or a plan run's drafted statement. Nothing in the runtime executes a proposed statement. A plan run's statement is offered through the answer card rather than the shared control, because that card is also what marks a statement the guard did not classify as read-only and names what the inventory does not hold, in the engine's own noun — the marking and the offer have to arrive together, and since the 2026-08-21 redesign that offer exists in exactly one place. | `src/components/agent/timeline.ts` — the `statement-drafted` and `recommendation` entries carry `applySql`, and `plan-statement-drafted` deliberately does not; `src/components/agent/AnswerCard.tsx` — the marked hand-off, and `AgentRail.tsx` withholding every other one; `tests/evals/query-optimization.test.ts` — the recommendation is recorded and no `CREATE INDEX` reaches the database. |
| **Proposed a statement the run never sent.** NL2SQL's product was a statement, whatever the model wrote. | Only `recommend_change` proposes an unexecuted statement; it accepts `index` or `rewrite`, the statement must match the card it is filed under, and it belongs to the `query-optimization` workflow. An investigation, what a plain-English question opens, cannot propose anything. | `src/lib/agent/tools.ts` (`recommendationSchema`, `matchesCard`), `src/lib/agent/agent-manifest.ts` (the query-optimization variant's `tools`); `tests/evals/legacy-surface-coverage.test.ts`. |
| **Read live monitoring.** Autopilot's whole input came from `/api/db/monitoring`: slow queries, index usage, table statistics, cache and connection metrics. | **Restored, and bounded.** `inspect_operations` reads the same provider methods under the `db.operations.read` descriptor, and it reaches ONE workflow: a run opened to Operate. An investigation or an assessment is still offered nothing that reads monitoring, so "the agent can read monitoring" is only true of that workflow. The two deferrals that tracked this — the monitoring half of the M2 tooling entry, and the assessment's missing monitor snapshot — are closed and removed from the backlog. | `src/lib/agent/tools.ts`; `tests/evals/legacy-surface-coverage.test.ts` — the members and the operations they may name are asserted as a set, so a monitoring member under ANY name has to land there; `tests/evals/operations.test.ts` — the arc, on an engine that answers no statement. |
| **A free-form markdown report**, opening with a performance score out of 100 and closing with configuration advice. | A report is claims, each citing an artifact this run read or the snapshot it captured, verified against the run's own ledger before it is recorded. A number cited to nothing cannot be reported — the citation is what is checked, never the claim's text, so a fabricated score citing a real artifact would be accepted. | `src/lib/agent/tools.ts` (`composeReportTool`); `tests/evals/legacy-surface-coverage.test.ts` — an invented correlation id is refused and the run ends `unanswered (no-report)`. |
| **Maintenance tasks** — `VACUUM`, `ANALYZE`, reindexing — in the same report. | Nothing proposes them: the `change` card has two members and neither is maintenance. It stays where it was before the panels — the monitoring surface, and the user's own editor. | `src/lib/agent/tools.ts` (`recommendationSchema`). |
| **Multi-turn conversation.** NL2SQL replayed the whole exchange on every request, so "and how many in the second one?" was answerable. | **Largely restored, and differently.** A follow-up is still a NEW run — a run's objective is fixed when it starts, and no ledger event records a later question — but it now belongs to a CONVERSATION and is told about it: every earlier step's objective, and the most recent step's report, derived server-side from those runs' own ledgers and fenced before the model reads it. What is not restored is the replay: NL2SQL re-sent the whole exchange verbatim, while a conversation carries a bounded account of it, and only the newest step's findings. Two other differences are deliberate — the run still re-reads the catalog, because its inventory is its own evidence; and `LIBREDB_AGENT_THREAD_CONTEXT=false` turns the whole thing off, which no panel offered. See [the conversation a run belongs to](#the-conversation-a-run-belongs-to). | `src/lib/agent/thread-context.ts`; `src/app/api/agent/runs/route.ts`; `tests/evals/thread-context.test.ts` — a three-step conversation, and the fence the block arrives inside. |
| **MongoDB, MySQL and every other engine.** Both panels ran against whatever the connection was, and NL2SQL emitted Mongo query documents when the connection's query language was JSON. | The agent composes catalog SQL for the dialects whose engine overlay supplies a `catalogRead` (`src/lib/agent/languages/sql/engines/`), the engines whose statement language is SQL, and grounds a run through composed catalog statements on PostgreSQL and SQLite among them (their `catalogCapture`); an unlisted dialect is never guessed at: since #414 it is read a different way instead of being refused. `run_read_query` takes each engine's own command language, as Studio's grant of the engine's statement language (`grants.statementLanguage`) names it: SQL, a kubectl read on Kubernetes, and a JSON command on MongoDB. **A run whose workflow sends statements is refused on another engine before it opens**: `POST /api/agent/runs` answers 400 with the posture's own sentence when the mode is agent and `AGENT_WORKFLOW_SENDS_STATEMENTS` holds for the requested workflow, so no run id and no model turn are spent on a refusal the connection's type already decided. What an engine that IS admitted can then do differs by MODE. **Agent mode is still only the engines a provider can bound**: its read-class tools reach the database under the `agent-read-only` profile, which the factory grants only to a provider with `queryReadOnly`, the same fact the refusal reads. **Plan mode is now every engine**: its grounding acquires `agent-operations` and walks the provider's object surface (`db.schema.read`), so a plan run on MongoDB is ordinarily grounded and is asked for one statement or command **in that engine's own language**, in a block still tagged with the canonical type-id. What the engine decides is no longer whether a plan is grounded but HOW (a composed catalog statement or a provider inventory, and whether estimated statistics exist at all), and the four prefaces say which. Where the reading itself fails, the run is steered to the `NO STATEMENT:` refusal with the capture's own diagnosis. **The `operations` workflow reaches every engine in plan mode, and in agent mode every engine that offers a curated reading**, because it composes no SQL at all, and since #411 it is grounded under the same rule as everything else. | `src/lib/agent/composed-sql.ts`, `src/lib/agent/context-snapshot.ts` (`captureContextSnapshot`, `captureFromProvider`, `packOperationsInventory`), `src/lib/db/operations/descriptors.ts` (`db.schema.read`); `tests/unit/lib/agent/context-snapshot.test.ts`: the provider path, its timeout and its refusals; `tests/unit/lib/agent/composed-sql.test.ts`: `UNSUPPORTED_DIALECT`; `tests/evals/plan-grounding.test.ts`: a plan run whose provider cannot describe itself runs no statement and says it is ungrounded; `tests/isolated/agent-investigation.test.ts`: a plan run grounded through the engine's own schema inspection. |

One of these has since been restored under its own workflow (the monitoring row, which closed both
deferrals that tracked it), and the first row is Phase 1's own boundary rather than a defect, and its one
residual is recorded in the module map. The rest are consequences
of the removal rather than work in progress: they are what the product decided not to do, and that
decision is only honest while they are written down where a maintainer will find them.

## HTTP surface

Six paths under `src/app/api/agent/`, seven handlers.
Each verifies authorization in its own handler
(middleware is an optimisation, not the authorization boundary) rather than trusting the request. The
five run-reaching handlers verify a **session** and answer **404** when the agent is unavailable —
after the session check, so an unauthenticated caller cannot learn whether an agent surface exists —
and are metered out of the same `ai` rate-limit bucket as the other model routes. The two exceptions
are deliberate: the config probe answers `200 {"enabled": false, …}` when the agent is unavailable,
because that *is* its answer, and the drive route verifies a machine credential instead of a session.

**The two halves of the availability answer are split across those handlers on purpose.**
`isAgentRuntimeEnabled()` is synchronous — five call sites read it inside request handling — so it
answers the off-switch and the model configuration, neither of which needs I/O. The ledger's writable
path is I/O, and only the config probe is already async and already forbidden from failing on a
misconfiguration, so that is where the whole answer is composed. The consequence is stated rather than
hidden: a server with a model but an unwritable ledger keeps its agent routes, and a run fails when
the world is built — which is where a filesystem error can be reported as itself. The rail still stays
absent, because the browser asks the probe.

**What green from the ledger probe promises, stated exactly.** The probe runs the same four steps as
`@workflow/world-local`'s own `ensureDataDir` — create, read-check, write a probe file, remove it —
and then the fifth step the world's `initDataDir` performs: it READS an existing `version.txt` and
parses it exactly the way upstream does. A file whose content upstream would refuse — truncated,
empty, or written by an incompatible release — is reported as `LEDGER_INCOMPATIBLE` before the rail
renders, rather than throwing a step later with the operator meeting it at the first Start.

Two properties bound that check, and both are load bearing. **It is read-only**: it never creates,
repairs or rewrites the file, because the only upstream entry point that answers this question is
`initDataDir`, which writes `version.txt` as a side effect — calling it would turn a page-load
visibility probe into something that initialises the ledger. And **an ABSENT `version.txt` stays
green**, because that is the case `initDataDir` itself initialises; a fresh install has no file, and
refusing one would make every first run report an unavailable agent. A version that parses but
differs from the running one is green too: upstream hands a mismatch to `upgradeVersion`, which logs
and returns, so such a ledger builds a world successfully.

The parse mirrors a contract that belongs to another package, which is the accepted cost — kept
payable by staying as narrow as an equality (no version comparison, no package-name check, no
repair), so a change upstream shows up as this probe refusing a ledger the world would have accepted,
naming the file it read, rather than as a silent divergence. Green still does not promise a run
SUCCEEDS: the ledger directory is shared, so it can be corrupted between this answer and the Start
that follows. What green rules out is a fault that was already on disk when the rail rendered.

| Route | Purpose |
| --- | --- |
| `GET /api/agent/config` | Whether this server runs agents, and if not, which condition failed: `{"enabled": true, "ledgerVerified": …}` or `{"enabled": false, "reason": …, "detail": "…"}`. The reason is one code per operator action — `GOVERNANCE_HOLD`, `ACCESS_REVIEW_HOLD`, `OPERATOR_DISABLED`, `NO_MODEL_CONFIGURED`, `LEDGER_UNAVAILABLE`, `LEDGER_INCOMPATIBLE`, `UNSANCTIONED_WORLD_TARGET`, `IMPLICIT_HOSTED_WORLD`. `GOVERNANCE_HOLD` is governance mode's, answered before anything else is read, and separate from `OPERATOR_DISABLED` because no value of `LIBREDB_AGENT_ENABLED` lifts it; `ACCESS_REVIEW_HOLD` is the Kubernetes access review's, answered next, for the same reason ([docs/SEED_CONNECTIONS.md](SEED_CONNECTIONS.md#kubernetes-access-review)). `LEDGER_INCOMPATIBLE` is separate from `LEDGER_UNAVAILABLE` deliberately: the path is writable and the action is removing or replacing one `version.txt`, so an operator sent to a permission would find nothing wrong with the directory. The last two are backend refusals and keep their own codes deliberately: neither is a disk problem, and `IMPLICIT_HOSTED_WORLD` fires before anything is asked of a filesystem at all. `ledgerVerified` distinguishes the two kinds of yes: `true` after the writable-path probe passed, `false` for the Postgres carve-out, where the backend is accepted without being contacted (B31). Session-verified. `enabled` is a literal boolean because the rail compares `=== true`. `reason` goes to every session — it names an operator action and no path — while `detail` goes to **admin sessions only**, because the ledger details carry an absolute server path plus an OS error string or a quoted fragment of a file on that disk; every other session gets one stable sentence instead, and loses nothing, since the rail renders nothing when the answer is no. Never 500s, and never names a key's value. The ledger half of the answer is memoised for a few seconds, in-flight promise included — the route sits outside the `ai` rate-limit bucket on purpose, so the memo is what stops an authenticated caller turning a page-load probe into a write per request, including a burst that arrives while one probe is still running. |
| `POST /api/agent/runs` | Opens a run (mode, optional `workflowType`, objective, `connectionId`, and optional `previousRunId` to continue the conversation a run this session opened belongs to) and returns `202` with the run id, the PERSISTED mode and workflow type, and the `thread` the run actually belongs to. An unrecognised `workflowType` is refused rather than defaulted. An inline connection in the body is refused. A `previousRunId` that is not a non-empty string is refused `400`; one that cannot be reached does **not** refuse the start: the run opens with no conversation and `thread.declined` says so. An agent run whose workflow sends a statement is refused `400`, before any run is opened, when the connection's engine is not on Studio's review record (its engine record's `grants.agentExecution`), which grants only engines whose provider implements a read-only statement path - `operations` is admitted on every engine, and a planning run is never refused this way. An agent run whose model was established as unable to call tools is refused `422` before any run is opened. |
| `GET /api/agent/runs/{runId}` | The run record, folded from its ledger. A run whose ledger names a statement language, workflow or goal rule this Studio does not have answers its owner `409` `AGENT_RUN_UNAVAILABLE` and anyone else `404` ([Durability and resume](#durability-and-resume)). |
| `DELETE /api/agent/runs/{runId}` | Requests a stop. Cancellation is enforced by the run loop's own persisted state, not by a driver cancel propagating, so this is "asked to stop", not "has stopped". A run whose ledger names a statement language, workflow or goal rule this Studio does not have answers its owner `409` `AGENT_RUN_UNAVAILABLE` and anyone else `404` ([Durability and resume](#durability-and-resume)). |
| `PATCH /api/agent/runs/{runId}` | Pauses or resumes the run, by `{"action": "pause"}` or `{"action": "resume"}`. Pause lands only on a running run; resume only on a paused one, and a resume that answers `running` also drives the run again in this process. A refusal is a `409`: the ledger moved between the render and the click, or the action cannot be honoured. A run whose ledger names a statement language, workflow or goal rule this Studio does not have answers its owner `409` `AGENT_RUN_UNAVAILABLE` and anyone else `404` ([Durability and resume](#durability-and-resume)). |
| `GET /api/agent/runs/{runId}/stream` | The ledger as NDJSON, one entry per line. A run whose ledger names a statement language, workflow or goal rule this Studio does not have answers its owner `409` `AGENT_RUN_UNAVAILABLE` and anyone else `404` ([Durability and resume](#durability-and-resume)). |
| `GET /api/agent/runs/{runId}/artifacts/{correlationId}` | One stored result of that run, for hydration. A run whose ledger names a statement language, workflow or goal rule this Studio does not have answers its owner `409` `AGENT_RUN_UNAVAILABLE` and anyone else `404` ([Durability and resume](#durability-and-resume)). |
| `POST /api/agent/drive` | The machine-facing resume seam. Its response is the drive's outcome: a terminal status with a `stopReason`, or `{"status":"paused","stopReason":null}` when the drive found the run paused and claimed nothing. A run whose ledger names a statement language, workflow or goal rule this Studio does not have answers `409` `AGENT_RUN_UNAVAILABLE` before anything is resolved or built. |

**`src/proxy.ts`'s public-path list is unchanged, and a test asserts that.** The drive route is the
only route reachable without a user session, and it is not exempt from the middleware: it carries a
short-lived, single-purpose credential this server minted, verified by the middleware and again by
the handler. That credential names one run and authorizes one thing — driving it. It is not a
session, carries no user and no role, and its signing key is *derived* from `JWT_SECRET` rather than
being it, so a drive token cannot be presented as a session cookie. A run driven through it still
acts as the actor its own ledger records.

Nothing produces a drive delivery through this route yet, so the route's callers today are its
tests. The seam
exists now because it had to be designed with the boundary rather than bolted on afterwards.

## The surface in the app

The agent rail lives in the **standalone shell only** (`src/components/Studio.tsx`), inside the
existing horizontal panel group, resizable, and below `md` it opens as a sheet like the rest of the
mobile layout. Visibility is discovered at runtime from `GET /api/agent/config`: with the agent
unavailable nothing renders and no further agent request is made. The hook reads `body.enabled ===
true` and nothing else — a refusal, an unreachable server, a body of another shape and the richer
`{enabled: false, reason, detail}` body all resolve to absent. The rail is imported statically, like
every other component in this repository, so every client module under `src/components/agent/` and
`src/hooks/use-agent-capability.ts` — plus `execution-policy.ts`, whose ceilings the meter reads as
values — are in the standalone bundle either way; what availability governs is what renders and what
runs, not what was bundled.

The rail shows, from the top down: a **safety strip** stating what the open run executes — or, before
one, what the selected mode would — the
objective, the start controls, a folded **Run details** holding the budget meter, and a scroll area
whose first block is the run's **answer** — the drafted statement or the report with its evidence
citations — and whose remainder is the semantic timeline. There is no second report section under the
transcript: the card is the answer. What each of those says to a user, in the words it actually
renders, is [`docs/AGENT_GUIDE.md`](./AGENT_GUIDE.md).

**The safety strip is one module's reading, in four levels** (`src/lib/agent/posture.ts`, rendered by
`src/components/agent/SafetyStrip.tsx`). Each level is a pill and a qualifier on one line, and both
halves are the posture's: the strip owns the palette and the popover and writes no sentence of its
own.

| Level | The pill says | The qualifier beside it | When |
| --- | --- | --- | --- |
| `safe` | *Executes nothing it drafts* | *one schema read grounds it, nothing else reaches the database* | Plan mode, on every engine but Modbus, MQTT, Sparkplug B, Prometheus and OPC UA, with or without the hand-over |
| `safe` | *Executes nothing it drafts* | *the register map grounds it; opening the connection dials the device, and no request is sent to it* | Plan mode on Modbus, whose language pack says its own plan words (`posture.plan`), since its grounding sends the device nothing while opening the connection dials it |
| `safe` | *Executes nothing it drafts* | *no topic is listed for it; opening the connection is a handshake that subscribes to nothing* | Plan mode on MQTT, whose language pack says its own plan words (`posture.plan`), since no command lists topics and topic names are withheld, so nothing grounds the plan |
| `safe` | *Executes nothing it drafts* | *no group, edge node or device is listed for it; opening the connection is a handshake that subscribes to nothing* | Plan mode on Sparkplug B, whose language pack says its own plan words (`posture.plan`), since no command lists edge nodes or devices and their ids are withheld, so nothing grounds the plan |
| `safe` | *Executes nothing it drafts* | *the server's read endpoints ground it, and no PromQL it drafted is evaluated* | Plan mode on Prometheus, whose language pack says its own plan words (`posture.plan`), since its grounding is several read endpoints rather than one schema read |
| `safe` | *Executes nothing it drafts* | *nothing is read from the server to ground it, and the request it drafts is never sent* | Plan mode on OPC UA, whose language pack says its own plan words (`posture.plan`), since an address space is browsed rather than listed, so no inventory grounds it and plan mode reads nothing from the server |
| `reads` | *Reads only* | the policy row's own per-statement row cap and timeout, *enforced by the engine* | Agent mode on a SQL engine whose grants hold agent execution, hand-over not ticked |
| `reads` | *Reads only* | the same row cap and timeout, *enforced by Studio's request allowlist* | Agent mode on Kubernetes, ticked or not: no kubectl variant offers the hand-over, so there is nothing to widen |
| `reads` | *Reads only* | the same row cap and timeout per command, *enforced by the server* | Agent mode on MongoDB, ticked or not: no mongo variant offers the hand-over, so there is nothing to widen |
| `widened` | *Reads only, and one statement in your editor* | `AGENT_HANDOVER_BUDGET`'s row cap, *no time limit, same read-only session* | The same, with the hand-over consented for the run being opened |
| `blocked` | *Cannot execute on `<engine>`* | *plan mode drafts here, and the operations workflow still runs* | Agent mode on any other engine: one with no statement language, or one whose language the review record, its grants' `agentExecution`, does not grant, where the popover carries the start route's own refusal (`notReviewedSentence`); no shipped engine is the second kind |
| `blocked` | *Cannot execute yet* | *no connection is resolved, so no engine has been established* | Agent mode with no connection resolved |
| `blocked` | *Refused on this connection* | *plan mode drafts here, and the operations workflow still runs*, or *plan mode drafts here* alone on an engine Studio grants no curated reading, where the operations workflow does not open | Agent mode on an engine it executes on, after a run on this connection was refused for the connection itself (principal too broad or too narrow, authorization off, unsupported target, unusable credential); the popover carries the refusal's own sentence, and a connection the shell has moved to since goes back to its engine's reading |

Four levels, one reading per row above: `blocked` covers the four arms that execute nothing and have no bound to state.
The level and the pill are the posture module's own, chosen by the arm; a language pack supplies the qualifier, the title and the body of its plan, reads and widened arms and cannot write either ([Language packs](#language-packs)).
They stay separate arms because "has no read-only statement path" is a claim about an engine, which a panel that has resolved no connection has not seen, and "refused on this connection" is a claim about one connection's user, which says nothing about the engine.
Not one engine name and not one
figure is typed in the module: the names are the display names of the engine catalog's engines whose grants hold
agent execution (`agentExecutionEngineNames`) and the figures from the policy rows, which is the rule `hero-proof.tsx`
follows and #425 is the record of what typing them costs. `blocked` also takes no hue of its own
(`fg-muted`): nothing executes and there is nothing to widen, so it is a dead end rather than a
hazard, and the amber pre-start card below — which renders for an unsupported engine and not for an
unresolved connection (`engineUnsupported`, `AgentRail.tsx`) — is where that reading is alerted.

**The qualifier is visible, and that is a claim rather than a layout choice.** A bare "executes
nothing" overclaims: on the dialects that supply a `catalogCapture` (`src/lib/agent/languages/sql/engines/`)
plan mode's grounding capture IS a catalog read, and the review record's docblock in `src/lib/db/claim-grants.ts` says that
copy compressing these facts overclaims. So both halves sit on the same line, the row wraps rather
than truncating — a qualifier cut off mid-clause is the same overclaim with an ellipsis on it — and
the ⓘ carries the whole claim rather than the missing half. That claim node is rendered whether or
not the popover is open (`sr-only` while shut, and the strip's `aria-describedby` target either way),
so the ⓘ is never the only route to it.

Both `blocked` readings are presentation of a refusal the provider factory already decides, and they
gate nothing — **Start** stays live, because the `operations` workflow sends no statement and runs on
every engine that offers agent mode a curated reading. What the strip does not do is decide anything: the refusal it describes is now the route's, which
answers 400 before a run id or a model turn is spent. **Start** stays live because `operations`
sends no statement and is admitted on the same connection the strip warns about.

**One module, two questions, because with a run open they stop having the same answer.** The strip
says what the OPEN run does, and both of its axes come off that run (`describedMode` and
`handoverConsented`, `AgentRail.tsx`): the mode from `AgentRunTimeline.mode`, which
`foldLedgerEntries` reads off the run's header or off `run-started`, and the hand-over from what the
open request carried (`openedWithHandover`). Neither may come from the control beside it, and each
fails differently if it does. The mode toggle is frozen only while a start is HELD — deliberately,
because it decides the next run — so it is live again the moment this one opens, and reading it there
let one click on **Plan** restate a running agent run as *Executes nothing it drafts*.
`openedWithHandover` is a record and is never cleared, so it is gated on the run still being open, or
the strip goes on promising *one statement in your editor* after the widened run has ended while the
next consent step defaults the tick to OFF. The same reading writes the workflow-and-mode line under
the objective, so the panel's two descriptions of one run cannot disagree.

**The kubectl reads arm names the boundary that is really there.**
A cluster has no read-only session, so its `reads` reading says what bounds it instead: its title is *Agent mode reads, under a boundary Studio enforces*, and its body says that Studio's request allowlist admits reads only, checked on the final request before it is sent, and that the identity's RBAC decides what is visible.
It names both identities the agent may run as, the connection's agent token when one is set and the connection's own token otherwise, and recommends a token bound to `view`, because the rail is handed a connection id and a type, never the credential fields, and cannot know which is set.
It also says which values Studio masks before they reach the model, and that nothing reaches the editor.
The `blocked` arms say "a read-only statement path under a boundary it declares" rather than "database-native", because the engines they list are not all bounded by the database.

The amber engine notice asks the other question — what pressing Start would do — and takes the
SELECTION (`selectionPosture`): the toggle's mode, and the hand-over tick only where a consent step is
actually standing. The notice renders *on* the selected mode and offers the way out of that selection,
so the run's reading there would put plan mode's body inside a card whose whole subject is the engine
agent mode cannot execute on. The two readings coincide whenever no run is open, which is most of the
panel's life; they differ in the one state where a box and a run both exist, an objective being edited
beside a run that is still going.

A muted line under **Start** used to ask that question in words, and it is gone: it printed the
strip's own headline and qualifier joined, about 200 pixels below the strip (L7, measured 2026-08-21),
so one 384-pixel panel carried the same sentence twice. The strip is permanent and states it for the
selected mode already. The login hero's claim — *plan mode drafts one statement, runs nothing* /
*agent mode runs read-only on \<N\> engines* — was the considered alternative and was not taken: it
describes both modes at once, for a visitor who has selected neither.

The strip exists because the rail answered this question in six places at once — a mode description, a
consent paragraph, a budget note, a guard line, a refusal and a claim under the answer — and a user
comparing two of them could not tell which one bounded the run.

Three rules govern the layout, beyond the two below. The **answer card is a second rendering of
entries the ledger already holds** — no field on it is one a run did not record. It has one state per
ending the ledger can reach and no state that is not one of them: a plan run's drafted statement with
what the guard made of it (`agent-answer-plan`), an agent run's quoted claim with its citations
(`agent-answer-report`), the step a live run is on with its spend (`agent-answer-running`), a plan run
that drafted nothing (`agent-answer-refused`) and a run that failed having produced nothing
(`agent-answer-failed`). Which of them it is, is decided by the run's **product and not by its
status**, in the one exported reading `answerCardState` — a run can end `failed` holding a drafted
statement or a composed report, because `conclude()` records both before `service.finish()` and is
called with `failed` for a model timeout, an exhausted deadline and the turn ceiling. The ending is
then stated beside the product, so `agent-answer-failed` is the whole card only on a run that
produced nothing. The transcript withholds its copies from that same reading rather than from the
ledger: the rail asks the card what it is rendering, so a suppression cannot outlive what it
de-duplicates. The
**`Apply to editor` control for a run's own statement exists exactly once**, in that card, carrying the
accessible name `applyStatementName` builds; the transcript entry it duplicates keeps its headline,
its timestamp and a one-line guard summary and reprints neither the statement nor the guard's
paragraph, because an unmarked control against the statement is the silent hand-off the marking exists to
prevent.

**What that suppression covers was settled by driving the built rail, not by reading it** (the four
runs of 2026-08-21, against live PostgreSQL, live MongoDB and live Gemini). Four things it did not
cover, each measured:

- the whole report was rendered **twice** — the card and a surviving `agent-report` section at the
  foot of the scroll area — so the model's claim printed twice and the report path offered *three*
  `Apply to editor` controls for one statement, none of them named. That section is gone: its claims
  are the card's, and its citations are the card's `Evidence` fold, label, the ledger's own detail and
  the statement each rests on. Its `Show result` was itself a second offer of the artifact the
  `Result stored` entry offers under the same live-run rule;
- an agent run records **every statement it executes** (`statement-drafted`) and the answer's `sql` is
  the statement of the step whose artifact it presents — so the same text reached the ledger twice.
  The transcript therefore withholds a hand-off for the statement the card is handing over **by text**
  and not by entry id, which is what keeps it a de-duplication: a read the run took along the way
  whose statement is not the answer's keeps its own control;
- the closing prose **holds** the fenced statement, so every surface rendering that prose reprinted
  it — in the card's own `Why this statement` and again in the transcript entry. `renderProse`'s
  `cardedStatement` suppresses that one block where the statement is displayed beside it, the same
  shape as the per-block control's own suppression. Nothing is edited: every other fence renders, and
  `Copy all` takes the string the model wrote rather than this rendering of it;
- and the guard's reading was stated **three times** inside ~400px, twice at length. The entry whose
  statement the card holds now drops its `detail` paragraph and keeps the one-line summary; the full
  text is where it already was, in the card's ⓘ under its own test ids.

**Two more the same drive measured, neither of them a duplication.** The card's grounding chips —
`${n} ${noun.plural} read` and the schema fingerprint — are read off the run's **capture** and not off
the guard's reading, so they are stated on every engine. They had been a second prop beside the
timeline, and a claim a caller can forget to pass is a claim that disappears: on MongoDB the answer
carried the amber `not checked` chip **alone**, while the chrome fold two lines below it said *Schema
captured — 5 collections* (L4). That is backwards where it costs most — where nothing examined the
draft, the inventory it was drafted against is the only grounding claim left. And a citation chip
names its evidence at **chip length**: a correlation id is a UUID, so `Artifact
722b2a10-e3f2-4b9c-8177-367359a21500` filled a 384-pixel chip and left no room for what the ledger
knows about that read (L8). `AgentEvidenceCitation` therefore carries `shortLabel` beside `label` —
the identifier cut to the eight characters the schema-snapshot label was already written at, both
spelled by one author in `citationOf` — and the chip prints that plus the ledger's own `detail`, while
the whole identifier stays in the `Evidence` fold. `detail` is what states, in text and not in amber
alone (WCAG 1.4.1), whether the rail resolved the citation at all; the two readings keep separate test
ids, because a shared one would pass on either sentence.

**The answer is followed, not the newest entry.** The scroller follows the newest entry while the run
is live and brings the answer into view — once — when the run reaches a terminal status, because the
newest entry at that moment is `run-finished` while the thing the user waited for is at the top: both
paths were measured landing at their own scroll maximum with the card entirely above the fold. A
reader who scrolled away is left where they are in both regimes. The card stays inside the scroller
deliberately — lifted out, a long report would take a fixed share of a 384-pixel panel away from the
transcript. And the **budget meter is folded**: the gauges (`agent-budget`) and all three of its claims —
`agent-budget-limits`, `agent-budget-reserve`, `agent-budget-caveats` — live inside
`agent-run-details`, open by default only while the run is live, with each claim behind an ⓘ on the
figure it qualifies and still in the accessibility tree whether or not that popover is open.

Two further rules govern it:

- **A control the service cannot honour is not rendered at all.** There is no disabled-looking button
  standing in for a capability: pause is offered on a running run and resume on a paused one, and
  neither is rendered where the service would refuse it.
- **The meter reports only what is actually enforced** — statements, database time, the run deadline,
  repair attempts — and states that SQLite stops an overrunning statement by killing its child
  process rather than implying the engine interrupts it. It reports no token budget because none is
  enforced. A statement that
  failed at the database now carries the span the tracker charged for it, so the database-time figure
  no longer counts completed reads only, and a schema capture contributes the statements and the span
  the tracker charged it. What is left uncounted is the difference between an engine's elapsed time
  and the span measured around the whole call, which is why the figure is still stated as a floor.

Results the agent stored **hydrate the existing surfaces**: the results grid, the explain view and the
charts view in the bottom panel, carrying a read-only provenance badge that names the run. There is
deliberately no second editor, no second grid and no second chart component inside the rail, and
applying a statement to the editor happens only on an explicit user action.

**Which surface a result opens in comes from what the run RECORDED, never from what its rows look
like.** A plan opens the explain view because `sql.explain.estimate` produced it; a chart opens the
charts view because the run composed its answer as a chart and said in `answer-composed` how to draw
it. A result whose answer said table is shown as a table however chartable its columns are. The
specification the model emitted is validated against the artifact's columns before it is recorded, and
validated again in the browser against the rows actually delivered — two guards, because
`DataCharts` turns a column it cannot read into `0` rather than into an error, and a chart of the
wrong column draws a confident flat line rather than failing. A specification that does not survive the
second check is dropped and the view's own inference draws the chart instead. A hydrated result can be
exported: the menu is retargeted rather than hidden, the file is named after the run that produced
the rows, and the SQL forms are not attributed to the tab's own table. A run's stored results are
still released when the run ends, so a report can outlive the rows its citations point at.

**Those results live in process memory, and the store that holds them is bounded.** It keeps 180
entries at once — the largest statement ceiling any workflow may be given (45) times the four
concurrent runs one agent process is sized for — and each entry is at most what the execution
profile's byte cap admitted. When the bound is reached, the run that is storing gives up **its own**
oldest artifact rather than the store's, so a run that executes a lot cannot make "Show result" fail
on a quieter run that is still live. The store is per process, which is consistent with the
zero-config backend below being single-instance.

**What that product bounds is four *drives*, not four runs.** A resumed drive's statement,
elapsed-time and artifact ceilings are derived from the run's own ledger rather than handed to it
fresh (#999), so a run driven three times no longer triples its statement budget or evicts the
evidence an earlier drive cited. One ceiling is still per drive — the repair ledger is rebuilt by
each drive (B6) — so repair attempts start over on resume.

## Deployment

**An agent-capable deployment needs a reverse-proxy read timeout of at least 16 minutes, and the
chart does not set one for you.** The rail follows a run through a single long-lived streaming
response, so the run and the HTTP response have the same lifetime. The longest drive any workflow may
take today is `data-analysis`'s **900 s** wall clock — so a response can legitimately stay open far
longer than the 60 s that is nginx's
default `proxy_read_timeout`, and longer than the comparable defaults of the ingress controllers,
load balancers and PaaS routers Studio is deployed behind. Raise it to **960 s** where the traffic
enters (`proxy_read_timeout 960s;` for nginx, `nginx.ingress.kubernetes.io/proxy-read-timeout: "960"`
for the ingress-nginx annotation, the equivalent idle timeout elsewhere). Nothing in this repository
can do it for you: the timeout belongs to the proxy, not to the container.

The figure is 960 rather than 900 deliberately: a timeout set to exactly the longest deadline has no
headroom, and would cut the run at the very moment it was entitled to be finishing. This number is a
ceiling to survive, not a duration to wait for — a run that ends sooner closes its own stream, and
raising the timeout does not make any run longer. It was 900 s while `database-assessment`'s 630 s
was the longest drive; the `data-analysis` row moved the thing it is derived from, which is why it is
stated here as a function of the budget table rather than as a constant.

**A keep-alive would not be a substitute, and the reason is worth knowing.** The stream emits one
line per ledger event, so an active run keeps the socket warm by itself — but a run spends most of a
turn *inside one model call*, writing nothing, and one model call may take up to 90 s. A proxy whose
idle timeout is under that will cut a perfectly healthy run mid-turn, and what the user sees is the
rail losing its stream rather than a run that failed. The run itself survives — it is durable and
resumable — but nothing re-attaches the rail to the new stream, so in practice the user watches a run
disappear. Emitting a periodic keep-alive on the stream is the alternative fix and
is not implemented; the required timeout is documented instead.

**The zero-config backend is single-instance.** `local` keeps run state in a directory on local disk
and takes file locks, so more than one replica pointed at it is a misconfiguration. Running the agent
on more than one replica requires `WORKFLOW_TARGET_WORLD=@workflow/world-postgres` and its own
PostgreSQL database — its own, not one of the databases you connect Studio to. Set
`WORKFLOW_POSTGRES_URL` when you do: unset, that backend falls back to a development default
(`postgres://world:world@localhost:5432/world`) rather than refusing. **Check that URL yourself**: the
availability probe does not, and cannot cheaply (B31), so an unreachable one leaves the rail rendered
and the first Start failing — the one place this feature's central promise does not hold.

**Transient Windows ledger locks (#900).** The pinned `@workflow/world-local` 4.2.4 does not retry
the `fs.access` existence probe preceding a stream chunk write, reported upstream in
[vercel/workflow#4203](https://github.com/vercel/workflow/issues/4203). This path is reachable without
concurrent writes: measured on Windows with Node 24.16.0, `STORAGE_PROVIDER=sqlite`,
`WORKFLOW_TARGET_WORLD=local`, a writable `WORKFLOW_LOCAL_DATA_DIR`, and an enabled Ollama model
configuration. The availability probe reported `available=true, ledgerVerified=true`. Injecting
one `EPERM` at that probe during sequential service calls caused start, narrative append, and
EOF publication to reject; an index-write failure was logged and left the completed run absent
from history. The production API error mapper returned HTTP 500, `INTERNAL_ERROR`, and the
original `EPERM` message including its file path; the start hook uses that message as its error
state. This measures the service and response boundary, not an authenticated browser request.
It is fault-injection evidence of reachability, not a measurement of Defender lock frequency
or a live model run.

Studio retries only Windows `EPERM`, `EBUSY`, or `EACCES` from `access` to the current stream's
`streams/chunks/<stream>-chnk_*.bin` file. The probe precedes publication, so replaying that
append cannot duplicate a committed entry. Write and rename failures, other paths, and other
platforms are not retried. Ledger entries, history entries, and EOF use the same handling; each
retry is logged, and five retries with exponential backoff bound the wait to approximately
310–360 ms. Exhaustion raises `LEDGER_WRITE_FAILED` with the file, error code, attempt count,
and original cause. The existing history failure boundary still logs an exhausted index write
without discarding the run's already-persisted ending.

Windows writes are queued per stream within one `AgentRunStore`, including EOF, so a new chunk
ID allocated by a retry cannot move an earlier entry behind a later one. Different streams
remain independent; this is not a cross-process ownership mechanism. Sequential service calls
with the same four injected faults all succeeded after the fix, including history listing.
`tests/unit/lib/agent/run-store-windows-retry.test.ts` pins recovery, write-ahead ordering,
single tool execution, EOF ordering, bounded failure, and refusal to replay uncertain writes.

**Where run state lands matters, because it decides whether the agent exists at all — so the image
sets it rather than leaving it to the SDK.** The local backend's directory is
`WORKFLOW_LOCAL_DATA_DIR`, and the SDK's own default is `.workflow-data` resolved against the
process's working directory — `/app` in the container image, which is *not* the `/app/data` volume.
That default is wrong in every container, and an operator starting a container cannot supply a
default from outside it, so the runtime stage of the [`Dockerfile`](../Dockerfile) ships
`WORKFLOW_LOCAL_DATA_DIR=/app/data/workflow`: inside the directory the entrypoint chowns to the app
user, and inside the one an operator mounts a volume on. `docker-compose.yml` sets the same path
explicitly, which is now a restatement rather than the only source of it, and either can be
overridden per deployment.

What the image default does **not** do is make run state durable. `/app/data` with no volume on it is
still the container's writable layer, and an `emptyDir` is still lost with the pod: mount a volume, or
enable `persistence`, if runs should survive a recreate.

A correction to what this document used to say, checked on `main` on 2026-08-13 by rendering the chart:
`readOnlyRootFilesystem: true` does **not** prevent the local backend from working. `/app/data` is
mounted on every render — an `emptyDir` by default, the PVC when `persistence.enabled` — so the
backend can write there. What was missing was a **default pointing at it**: the chart wrote agent
environment only through `extraEnv`, so a default `helm install` left `WORKFLOW_LOCAL_DATA_DIR` unset
and the agent honestly reported itself absent.

The chart supplies that default itself, and it did so before the image could. `image.tag` defaults to
the chart's `appVersion`, and the Dockerfile's `WORKFLOW_LOCAL_DATA_DIR` landed after the `0.11.0`
tag, so only an install pinned below that tag lacks the ENV; `appVersion` has named a later release
ever since, whose image sets the same path. Leaning on
the image would have left the ledger resolving to `.workflow-data` under `WORKDIR /app` — read-only —
and the probe answering `LEDGER_UNAVAILABLE` on an install the chart advertises as working. With the
chart writing it (verified by rendering `charts/libredb-studio` at its defaults), the agent appears as
soon as a model is configured, with an ephemeral ledger until `persistence.enabled`. Both places name
`/app/data/workflow`, and the image now carries the ENV as well, so the two agree.

**The chart now says the same thing** (chart `0.1.34`). It carries an `agent` block whose only field
is the off-switch, and the block's whole design is to write as little as possible:

- `agent.enabled` unset — the default — writes **no** `LIBREDB_AGENT_ENABLED` at all, so a Kubernetes
  install derives availability exactly as every other deployment does. A chart that hard-coded a
  value here would undo T5 for the one channel most operators use.
- `agent.enabled: false` writes `LIBREDB_AGENT_ENABLED=false`, quoted by the chart (which is what
  retired the `--set-string` trap the old `extraEnv` recipe had to explain). It is the documented way
  to upgrade a deployment that already has an `LLM_API_KEY` and does not want an agent.
- The chart sets `WORKFLOW_LOCAL_DATA_DIR=/app/data/workflow`, for the release-topology reason above,
  and writes it before `extraEnv` so an operator can still move the ledger. It is the one place the
  block writes more rather than less, and a test holds the chart's copy equal to the Dockerfile's.
- The chart **refuses to render** when an agent could run there and more than one replica is asked
  for, and its message names all three ways out — one replica, `agent.enabled=false`, or the Postgres
  world through `extraEnv` — while saying plainly that the third one does not work with the published
  image (B16). "Could run" counts an inline `llmApiKey` or a key-optional provider (`ollama`,
  `custom`). The guard reads these values only, so it cannot see a model configured through
  `secrets.existingSecret`, `extraEnvFrom` or `extraEnv`; all three blind spots are listed in the
  chart README rather than hidden.

The one thing the chart cannot fix is durability: with `persistence.enabled=false` the ledger is an
`emptyDir`, so run history goes with the pod. `values.yaml`, the chart README and the install notes
each say so.

Plain Docker used to fail quietly, and that is what the image default fixes: `/app` is writable in the
image, so nothing errored — the ledger simply sat in the container's writable layer and went with the
container, surviving a restart and disappearing on the next recreation or image upgrade. A bare
`docker run` carries no environment file to correct that, so the image now names `/app/data/workflow`
itself and a plain run needs only `-v libredb-data:/app/data`. **Without that volume the run history
still dies with the container** — the agent works, its ledger is written, and it is lost on the next
recreate. Passing `-e WORKFLOW_LOCAL_DATA_DIR=…` still overrides the default and is how you put the
ledger somewhere else.

`npx @libredb/studio` needs none of this. The launcher defaults the variable to
`~/.libredb-studio/workflow-data` (`resolveLedgerDir` in `bin/lib/launcher-utils.mjs`), beside the
per-version payload cache rather than inside it: the payload is spawned with `cwd` set to that cache,
so the SDK's cwd-relative default would litter a directory re-extraction does not preserve, and a run
started from another folder would silently look elsewhere for its history. An operator who sets the
variable keeps whatever they set.

Upstream positions the `local` backend as designed for development rather than production. That is a
consciously accepted risk of this phase, recorded here rather than buried.

## Package boundary

The runtime's dependencies are **not** dependencies of the published `@libredb/studio` package, and
this is enforced mechanically rather than by convention: a boundary test asserts the published
dependency set gains neither the runtime packages nor a vendor model-provider package, and a second
walk of the module graph asserts that no package entry point transitively imports `src/lib/agent`
(over both the value graph and the type graph, because code and types are reached differently). The
type walk reaches exactly one agent module — `src/components/agent/hydration.ts`, through
`BottomPanel`'s optional prop — and that is a pinned, enumerated exception rather than an unnoticed
one: no entry point exports `BottomPanel`, so no agent type is emitted into the published
declarations.

The embedded shell (`src/workspace/StudioWorkspace.tsx`) renders no agent surface under any feature
combination, and `WorkspaceFeatures` deliberately gains **no** agent capability field: a
declared-but-unread capability is the state this repository already decided to avoid, and Phase 1 is
standalone-only. The reason is a comment above the interface, where a reader would look.

One residual: the shared `BottomPanel` component ships in the package with its agent-provenance
branch present but inert — an optional prop the embedded shell never passes, on a component no entry
point exports.

## Language packs

Agent mode reads statements in twenty-four statement languages, `sql`, `kubectl`, `mongo`, `libredbkv`, `influxql`, `weaviateapi`, `qdrantapi`, `cypher`, `milvusrpc`, `rediscli`, `etcdctl`, `oxiacli`, `rabbitread`, `s3api`, `fsquery`, `snmpget`, `netconfrpc`, `modbusread`, `promql`, `opcuaread`, `mtconnectread`, `kafkaread`, `mqttread` and `sparkplugread`, and what it does differently in each lives in that language's pack under `src/lib/agent/languages/<statement-language>/`, never in `src/lib/db`.
A language an engine's declaration or its provider package's manifest states as data, `weaviateapi`, `qdrantapi`, `milvusrpc`, `oxiacli`, `modbusread`, `rabbitread`, `kafkaread`, `mtconnectread`, `mqttread` and `sparkplugread` today, has no pack module of its own: its request form, text and MCP statement tool are the declaration's `statementLanguageData`, projected into `src/lib/db/engine-catalog/statement-language.generated.ts`, and one engine-neutral composer builds its client, server and MCP facets from them (`declared-client.ts`, `declared-server.ts` and `declared-mcp.ts` under `src/lib/agent/languages/`), registered after the module languages (`declared-registry.ts` composes a registry of client facets with them).
The data is the engine record's in the server's engine catalog, the projection's for a legacy engine: the server's registries compose a language from the records whose grants grant it, after boot and once per installed catalog (`servedLanguageData` in `src/lib/db/operations/served-language-data.ts`), and the browser composes none: it draws a declared language's posture words, which the server composes into the engine's entry of the catalog it serves (`agentRail`, composed by `agentRailOf` in `src/lib/agent/posture.ts`).
The server reads a language's client facts (whether it is one, its workflow variants, its copy, an engine's granted language and client facet, the run header's language) from that composition too, `servedClientPacks()` in `src/lib/agent/languages/server.ts`, handed to each reader, so a provider package's engine granted its own declared language is known on the server; the browser holds the module languages' client facets as Studio's code (`languageClientPack` in `src/lib/agent/languages/client.ts`) and reads a declared language's posture words from its engine's catalog entry.
The agent imports the database layer, and the database layer never imports the agent.
The core (`investigation.ts`, `tools.ts` and the modules beside them) names no statement language a pack owns and no engine, which the guard at the end of this section holds.

**The interface.** `AgentLanguagePack` in `languages/pack.ts` has three facets, one per tier, and each language declares a fourth, its MCP facet, beside them:

| Facet | Tier rule | What it holds | Read through |
| --- | --- | --- | --- |
| `client` | Browser-safe: it reaches no server module and no `node:` builtin | the copy, the workflow variants, the plan-estimate operation, the posture words and the evidence events it writes | `serverLanguageClientPack` on the server; in the browser, `languageClientPack` for the module languages' facets and the engine's catalog entry for a declared language's posture words |
| `server` | Below `tools.ts`: it never reaches the execution tier | the adapter, the tool overrides and base definitions, the recommendation card, grounding, the tool rules and the shortfall notices | `languageServerPack` |
| `execution` | Above `tools.ts`: only the run loop reads it | the tool arms and the evidence tools | `agentLanguagePack` |
| `mcp` | Data only: it never reaches the execution tier or `src/lib/mcp/`, which reads it | the MCP statement tool's name and title, the statement argument's input field, the `database` key and paging mode, `holdsNoTables`, the description, and the words its refusals and cut results use | `agentLanguageMcpFacets()` in `languages/mcp.ts` |

**The three member kinds.**

- **Shared:** the statement-language family's pack supplies it, and every engine of that family reads it as it is, unless the engine's overlay overrides it (below).
- **Dialect-bound:** the five SQL members `catalogRead`, `planEstimate`, `profileComposition`, `statistics` and `catalogCapture`.
  Each SQL engine's overlay supplies each one or says `"unsupported"`, and the compiler refuses an overlay that leaves one out.
  A `catalogRead` may also carry `mapRows`, a pure row mapper for an engine whose catalog statement answers under column names no SELECT can rename.
  The catalog read applies it to the engine's answer before the run keeps it, so the model, the capture and the statistics reading read the mapped rows, and an engine without one keeps its answer as the engine gave it.
  `engine-pack-contract.test.ts` holds every mapper pure: it never throws on an engine answer or writes into it, answers the same rows twice, keeps no row it was not given and keys every row by the columns it declares.
  The composed statement still passes the agent statement fence, which admits only a read whose operative keyword is `SELECT`, `VALUES`, `TABLE` or `EXPLAIN` (`inspectAgentStatement` in `src/lib/db/operations/statement-guard.ts`), so a mapper alone does not admit a `SHOW`, `DESCRIBE` or `SYS` command.
  A `catalogRead` whose engine answers its catalog only to such a command declares `commandShaped`, a claim Studio grants only where the engine's register row grants it as well (the engine record's `grants.catalogReadCommandShaped`, `src/lib/db/claim-grants.ts`), and the fence then admits that command by identity, never by its verb.
  The catalog read mints an admission for the one statement it just composed (`admitComposedStatement`), and the `sql.query.read` input admits a statement refused only for its verb when it carries an admission the server minted for exactly that text, with no comment and no word the fence forbids.
  Any other value under that input's `composed` key, a forged object, one minted for other text, or a value decoded from JSON, is refused as `COMPOSED_ADMISSION_MISMATCH`, never read as if the key were absent.
  A retry's rewrite is another statement, sent without the admission, and meets the fence unchanged, and so does the same command written by the model through `run_read_query` or sent through MCP `run_read_query`, which carry no admission.
  The provider's own `queryReadOnly` fence and the engine's read-only boundary still run on the admitted command.
  The repair ledger keys an admitted command apart from every model statement, so the model's refused copy of the same text never blocks the catalog read, and that copy stays refused for the rest of the run.
  `engine-pack-contract.test.ts` holds each declaring overlay's composers to one statement the fence admits by identity, with every name it takes quoted.
  It hands them names that break out of each delimiter a grammar reads as quoting (single and double quotes, backticks and brackets), both with a terminator or comment and with plain words alone, and requires every name to sit inside one literal or quoted name whose content, its doubled delimiters undone, is exactly that name.
  It reads the composed text with both the fence's grammar and the engine's own grammar row, so a bracket the engine reads as a subscript quotes nothing.
- **Optional:** the adapter's `inventoryProblem` and `planDraftIdentifiers`, which a pack with no such check leaves out.

Some members are global by name, because a reader dispatches on the name before it reads a run's language: every pack's `baseDefinitions`, `shortfallNotices` and `evidenceTools` are merged into `LANGUAGE_BASE_DEFINITIONS`, `LANGUAGE_SHORTFALL_NOTICES` and `AGENT_EVIDENCE_TOOLS`, and every pack's `evidenceEvents` into `AGENT_EVIDENCE_EVENTS` by event kind; a name two packs both hold fails at load.
`LANGUAGE_USAGE_BAR_NOTICE` is the one pack's `usageBarNotice` that supplies one, and `LANGUAGE_USAGE_BAR_TOOL` that pack's `usageBarTool`, the evidence tool whose reading makes the bar due.
The other names a pack owns are its own too: its evidence tools (`EvidenceToolName`), the reading refusal codes, verdict shortfalls and workflow variant requirements only it raises, each a member of its family types in its own `languages/<statement-language>/family.ts`, which the family records of `languages/pack.ts` read through the generated families index, and the timeline's words for them and the requirements' engines and refusals in its client facet, merged into `AGENT_PACK_READING_REFUSAL_HEADLINES`, `AGENT_PACK_SHORTFALL_SENTENCES` and `AGENT_PACK_REQUIREMENTS`.
`REFERENCE_STATEMENT_DEFINITIONS` are the default statement-language family's definitions of `inspect_schema`, `run_read_query`, `inspect_plan` and `profile_table`: `AGENT_TOOL_DEFINITIONS` spreads them first, and every family's `toolOverrides` replace them by name.

**Evidence events.** A pack whose readings are evidence a verdict asks for by kind writes events of its own kinds on the ledger: kubectl's `usage-read`, `usage-unavailable` and `workloads-profiled`.
The pack declares their shapes in its client facet, as the `evidenceEvents` member of its family types in its own `family.ts`, which `AgentFamilyEvidenceEvents` in `languages/pack.ts` reads, and `AgentRunEvent` holds every row beside the core's own kinds, so a stored ledger line keeps the shape it was written in.
Its client facet's `evidenceEvents` also declares, per kind, what the timeline shows, the sentence a resumed run is told, and whether a claim may cite the event's artifact.
Its evidence tools build the event a completed reading writes and the one a refusal writes, if any.
The ledger's admitted kinds, the timeline, the resume narration and the citation check read those declarations through `AGENT_EVIDENCE_EVENTS`, `isPackEvidenceEvent` and `evidenceEventSpec` in `languages/client.ts`, and name none of the kinds.

**Module language registries.** `bun run engines:generate` writes each module language's rows of the language registries but SQL's, from the declarations that request it and the modules under `languages/<statement-language>/`.
Its client facet goes into `languages/engines/legacy-language-client-packs.generated.ts`, which `languages/client.ts` reads, its server facet into `legacy-language-server-packs.generated.ts`, which `languages/server.ts` reads, its MCP facet into `legacy-language-mcp-facets.generated.ts`, which `languages/mcp.ts` reads, its execution facet into `legacy-language-executions.generated.ts`, which `languages/index.ts` composes each whole pack with, and its family types into `legacy-language-families.generated.ts`, which `languages/pack.ts` and `agent-manifest.ts` read.
`client.ts` and `server.ts` are required; a language with no `mcp.ts` has no MCP statement tool, one with no `execution.ts` has no tool arm and no evidence tool, and one with no `family.ts` has its one read, `<statement-language>.query.read`, and nothing else.
So a module language's move deletes its modules and its declarations' `agent.statementLanguage`, reruns the generator, and edits none of those registries.

**Engine overlays.** An engine that speaks a statement language has an overlay module at `languages/<statement-language>/engines/<type-id>.ts`, its one agent leg file.
`defineOverlay` applies an overlay to one facet of the family pack: a value replaces the member, a function derives it from the base member, nothing is merged deeper than one member, the result is frozen, and an empty overlay returns the base itself.
A client overlay holds its `dialect` and nothing else.
`bun run engines:generate` writes each engine's rows of both registries: its server overlay, imported from its overlay module, into `languages/engines/legacy-server-overlays.generated.ts`, which `languages/engines/server.ts` reads, and its client row into `languages/engines/legacy-client-overlays.generated.ts`, which `languages/engines/client.ts` reads.
A client row's family is the language directory of the engine's overlay module, and its dialect says, member by member, whether the engine's declared `agent.overlay.dialect` states the catalog read, the plan estimate and the catalog capture.
A server overlay holds its `dialect` and may override exactly the members `ENGINE_OVERRIDABLE_SERVER_MEMBERS` names, `grounding`, `workflowToolRules` and `answerNotADataRead`, because every consumer reads those through the run resolver, so an override reaches every reader.
Every other server member stays the family's:

- `adapter` and `catalogAdvice` are read through `AuditedAgentCall.fingerprintLanguage` and `draftedStatement`, which carry no engine, and step ids and repair identity depend on them (B128);
- `toolOverrides`, `recommendationCard` and the statement definitions make the tool offer, which is computed from the run record with no connection, and a card's schema must equal the offered one;
- the global members above are merged by name across every family.

Client overlays stay dialect-only because the copy, the variants and the plan-estimate operation are projected per family into browser tables, and the hand-over terms are read by language (B123).
No shipped overlay overrides a Shared member.

**Resolvers.**

| Scope | Resolver | Answers |
| --- | --- | --- |
| Every statement language | `servedClientPacks` | the server's registry of client facets, composed from the installed catalog: every module language's and each served declared language's; the browser composes none |
| Statement-language family | `languageClientPack`, `languageServerPack`, `agentLanguagePack` | a module language's client facet, which the browser holds, one family's server facet or whole pack; an id the server does not know is a named error for the last two |
| Engine | `engineFamily` | the statement-language family a type speaks, its granted language read in the registry it is handed, or null |
| Engine | `engineClientPack` | the family's client facet in the registry it is handed, with the engine's client overlay applied |
| Engine | `engineServerOverlay` | the engine's server overlay as the registry holds it, or an empty one for a type id with none; a value that is not a type id is refused with `UnknownProviderError` |
| Engine | `engineServerDialect` | the engine's server dialect, every member `"unsupported"` for a type id with none; a value that is not a type id is refused with `UnknownProviderError` |
| Every engine | `everyEngineServerDialect` | every registered engine's server dialect, for a rule derived across engines such as the restated-prefix strip |
| Engine | `agentEnginePack` | the engine's whole pack, which is the family pack itself while both overlays are empty |
| Engine | `enginesSupporting` | the engines whose client dialect supports every member asked |
| Run | `statementFamilyOf` | the family a run reads: its persisted `statementLanguage`, or `DEFAULT_STATEMENT_LANGUAGE` when the record holds none; a header naming a language this server does not have is refused when the ledger is read, before any resolver |
| Run | `runServerPack` | the server facet a run reads: its family's, with the connection type's overlay applied only when that type speaks the family; a connection type that is not a type id is refused with `UnknownProviderError` before the run's language is read |

A run's statement language is persisted, and the connection type only selects the overlay.
`persistedRunFacts` leaves `statementLanguage` off the record for a SQL engine, for a ledger older than statement languages and for an engine with no statement language, and `statementFamilyOf` reads each of them as `DEFAULT_STATEMENT_LANGUAGE`, which is `sql`.
An engine with no statement language, and a connection re-typed after its run opened, read the family pack itself.
Every member an overlay cannot override stays keyed by the persisted family, so the tool offer and the dispatch agree.
`CURATED_CALL_LANGUAGE` is the language a curated call is fingerprinted and refused in, because its `operations:` or `objects:` key is no statement in any language.

**A pack never opens execution.** Whether agent mode executes on an engine is decided by the `agentExecution` grant of its engine record and the execution-profile check; a pack only says how a statement in its language is read, refused and narrated.

**What a pack says on the safety strip.**
The client facet's `posture` supplies words, never a rank: each arm it answers is an `AgentPostureCopy` in `languages/pack.ts`, a qualifier, a title and a body.
`reads` is required; `widened` is present exactly where one of the language's workflow variants hands a statement to the editor (`canAutoExecute`); `plan` is present only where the shared plan words are not true of the language, as on Modbus, MQTT, Sparkplug B, Prometheus and OPC UA.
`handoverTerms`, the consent sentence, stays the pack's own text.
The tone and the headline are `src/lib/agent/posture.ts`'s, derived from the arm, and the arm from the run, the core records and the language's workflow variants (`canAutoExecute`, the fact the start route admits the hand-over from):

| Arm | Chosen when | Tone | Headline |
| --- | --- | --- | --- |
| plan | plan mode, on every engine | `safe` | *Executes nothing it drafts* |
| unresolved | agent mode with no connection | `blocked` | *Cannot execute yet* |
| unsupported | Studio grants the engine no statement language (`grants.statementLanguage`) | `blocked` | *Cannot execute on `<engine>`* |
| not reviewed | the engine has a language and its grants hold no agent execution (`grants.agentExecution`) | `blocked` | *Cannot execute on `<engine>`* |
| refused | the last run on this connection was refused for the connection itself | `blocked` | *Refused on this connection* |
| widened | the hand-over is ticked and some variant of the language hands a statement over | `widened` | *Reads only, and one statement in your editor* |
| reads | otherwise, a tick included where no variant hands a statement over | `reads` | *Reads only* |

The four `blocked` arms are core's words whole.
The two `never` members of `AgentPostureCopy` make a tone or a headline a compile error in every form a pack declares its facet in, which `tests/unit/lib/agent/posture-copy-types.test.ts` holds, and `posture.ts` reads the three members by name, so a value cast past the compiler carries nothing else to the strip.
`tests/unit/lib/agent/posture.test.ts` holds every shipped pack to the three members, its `widened` to its variants, and every client pack module free of a posture tone or headline, and it renders every engine in every arm against `tests/fixtures/agent/posture/golden-posture.json`.

**What a statement workflow requires of the dialect.**
Each SQL statement workflow requires of an engine only the dialect members it cannot run without, as the `requires` of its variant in `languages/sql/client.ts`, read against `AGENT_REQUIREMENT_ENGINES` in `agent-manifest.ts`.
`sql-catalog` holds on the engines whose client dialect supplies `catalogRead`, and investigation, database assessment and data analysis require it.
`sql-composers` holds on the engines that supply both `catalogRead` and `planEstimate`, and only query optimization requires it, because its verdict rests on a plan comparison or on an index recommendation that cites a plan.
The other three are offered `inspect_plan` and `profile_table` as well, and on a dialect with no composition for either, that call alone refuses with `UNSUPPORTED_DIALECT`; a run that holds no plan for its answer never auto-executes it.
The database assessment verdict also needs a table profile, which only `profile_table` records, and that need is deliberately not held, because holding it would close assessment on the engines with no profile composition (B111, B140, B143, B144); on such an engine assessment opens and its verdict stays unmet, which B146 records as a defect to change.
An engine whose grants hold agent execution must open at least one workflow that sends a statement, which `engine-pack-contract.test.ts` holds, so a SQL joiner supplies `catalogRead` at least.

**How to add an engine to a statement-language family.**

1. Author the type-id's statement language as `agent.statementLanguage` in its engine declaration, and review the same language as `statementLanguage` in the engine's legacy row of the grant register (`packages/grant-register/src/register.json`); the server's agent mode gates, the start of a run among them, read Studio's grant of it as the engine record's `grants.statementLanguage`, and the browser's posture and rail read the grant the engine's catalog entry serves (`grants.statementLanguage` of GET /api/engines).
2. Set `agentExecution` true in the engine's legacy row of the grant register (`packages/grant-register/src/register.json`), with its `reasons.agentExecution` note stating the boundary, once its read-only statement path is reviewed; every agent and MCP statement gate reads Studio's grant of it, the engine record's `grants.agentExecution`, the start of a run included, and `agent-manifest.test.ts` fails while an engine has a language the record does not list.
3. Write `languages/<statement-language>/engines/<type-id>.ts`, the engine's one agent leg file, its server overlay `<TYPE-ID>_SERVER_OVERLAY` declared `satisfies AgentEngineServerOverlay<...>`, with every dialect-bound member supplied or `"unsupported"`.
4. Edit neither registry: `bun run engines:generate` (step 7) writes the engine's rows of `languages/engines/server.ts` and `languages/engines/client.ts` into their generated modules.
   Both registries are total and type each row with the language the engine's declaration requests, so the typecheck fails until the declaration and the overlay module's directory agree.
5. Leave `docs/providers/<type-id>.md` as it is: a provider doc is frozen until its engine moves into its own package, where the doc is rewritten from the manifest.
6. Run `engine-overlays.test.ts` and `engine-pack-contract.test.ts` under `tests/unit/lib/agent/`, which read the engine list from the manifest, so the new engine joins every case.
7. Run `bun run engines:generate` and commit what it regenerates: the engine declaration, whose `agent.overlay` states the server overlay (`docs/providers/CONTRACT.md`, M-67), and the agent registries' two generated modules.

**Where a new statement language's MCP tool lives.** In its own pack, at `languages/<statement-language>/mcp.ts`, which `bun run engines:generate` lists in the module facets of `languages/mcp.ts`, which `agentLanguageMcpFacets()` reads.
That registry is total over the module languages, `AgentModuleLanguageId`: a module language with no `mcp.ts` has `null` there, and MCP read stays closed on its engines.
A language an engine declares as data is held there after the module languages: its facet is composed from its data's MCP part by `languages/declared-mcp.ts`, or `null` where that part is `null`.
`src/lib/mcp/tools/statement-arms.ts` builds every statement tool from the registry and names no language, and the tool names MCP keeps, the audit actions, `list_connections`' `read_tool` and the route's schema map, are derived from it, so the language edits no file under `src/lib/mcp/`.
The tool serves an engine only once Studio's grant of `mcp.statementRead` opens it.

**The guard.** `tests/unit/lib/agent/language-boundary.test.ts` reads every core file under `src/lib/agent/` outside `languages/`, and every file under `src/lib/mcp/`, and its allowlist holds each finding they keep on purpose with an exact count:

- R1: no pack id other than `sql` as a literal, a property or part of an identifier, and no operation, verifier or fingerprint id that starts with one.
- R2: no import of a module that belongs to one pack, only of the shared entries of `languages/`.
- R3: the tiers hold: no server module reaches the execution tier, no client pack reaches a server module or a builtin, no MCP facet reaches the execution tier or `src/lib/mcp/`, and no runtime cycle passes through `languages/`.
- R4: the allowlist is exact, so it can only shrink.
- R5: no `sql` literal, no `sql` read off a language-keyed table, no id that starts with `sql`, and an exact count of the references to `DEFAULT_STATEMENT_LANGUAGE` and `CURATED_CALL_LANGUAGE`.
- R6: every engine overlay is declared `satisfies` its overlay type, so the excess-property check holds it to its family's dialect.
- R7: no dialect table the overlays absorbed is declared in the core again.
- R8: no engine id as a literal, a property or a segment of an identifier.
- R9: no read of an overridable server member through a family resolver, which would bypass an engine's override.

`tests/unit/lib/agent/evidence-event-boundary.test.ts` holds the evidence events the same way, with no allowlist: no file under `src/lib/agent/` outside `languages/`, under `src/components/agent/` or under `src/app/api/agent/` writes a kind `AGENT_EVIDENCE_EVENTS` declares as a literal.

## Module map

```
src/lib/agent/
├── config.ts             # the flag and the backend allowlist (the only module reading process.env)
├── types.ts              # durable domain contracts: run, events, snapshot, artifact/evidence refs
├── state-guard.ts        # refuses to persist a function, a client, a credential or a result set
├── run-store.ts          # the append-only ledger over the durable backend
├── run-id.ts             # the run id pattern, imported by the proxy without the ledger
├── history.ts            # the per-actor finished-run index: entry, fold, retention and pages
├── run-service.ts        # start / status / cancel / resume / stream / history, decided from the ledger
├── investigation.ts      # the one workflow; start and resume are the same call
├── runtime.ts            # composition root: the only place that assembles a tool context
├── tools.ts              # the four tools + server-side selection; the only database reach,
                          #   the model's tools and the server's own grounding reads alike
├── composed-sql.ts # the type-keyed entry points to the SQL the SERVER writes, each dispatched to an engine's dialect: the engines `enginesSupporting("catalogRead", "planEstimate")` answers
├── languages/            # the statement language packs, their resolvers and their evidence events (see Language packs)
├── languages/sql/engines/ # each SQL engine's own compositions, read through `engineServerDialect`
├── execution-policy.ts   # the frozen policy and the run-level ceilings
├── deadline.ts           # the wall-clock deadline and the timeout clamp
├── repair-ledger.ts      # the bounded repair loop and its statement fingerprint
├── context-snapshot.ts   # the schema snapshot and task-aware packing; TWO readings, one
                          #   per composed dialect and one per provider (#414)
├── schema-stats.ts       # the engine's ESTIMATED statistics, and the text that says they are
├── plan-statement.ts     # a plan run's drafted statement: read from the prose, then checked
├── model-adapter.ts      # resolved LLM config → an SDK model; SDK errors → our error classes
├── provider-registry.ts  # provider kind → adapter (total over the settings surface's union)
├── goal-verifier.ts      # did this run ANSWER? a pure fold over the ledger, per workflow
├── er-diagram.ts         # the schema's relations as text, quoted so a name cannot forge one
├── plan-summary.ts       # how an engine reaches its rows, read from an ESTIMATING plan
                          #   through the format's explain strategy (`agentReading`)
├── auto-execute.ts       # the pure gate on handing the answer to the editor to run
├── table-profile.ts      # composed per-table aggregates, and the findings derived from them
├── capability-probe.ts   # tool calling / structured output / streaming, established positively
├── capability-labels.ts  # what those three are called in front of a user; shared with the rail
├── drive-token.ts        # the single-purpose credential the resume seam verifies
└── untrusted-content.ts  # the prompt-side fences: database content, naming the provider that
                          #   relayed it, and a provider's own text, naming the provider that wrote it

src/app/api/agent/        # the six route paths above
src/components/agent/     # AgentRail.tsx, SafetyStrip.tsx, AnswerCard.tsx,
                          #   ConsentCard.tsx, rail-parts.tsx (what the rail and the
                          #   answer card both render), timeline.ts (event fold),
                          #   hydration.ts, use-agent-run.ts, use-agent-artifact.ts
src/hooks/                # use-agent-capability.ts (the flag probe; the rail's own hooks
                          #   sit beside it above)
```

## Known limitations

Each of these is recorded in the backlog with what it would take to close it.
They are listed here so the honest boundary is visible from the behaviour document rather than only
from the tracker.

**Inherited from the enforcement layer** — the backlog, section "Agent M1 deferrals (#328)",
entries A1-A3. These bound what any agent statement can be promised: a SQLite statement has no
engine-side interrupt, so stopping one over its timeout means killing the child process that runs
it (A1);
`VACUUM INTO` can create an empty file at a chosen path (A2); out-of-scope **reads** have no
database-native control on either provider — the declared-target allowlist, the statement guard and
the role's own grants are the whole boundary (A3).

**From this milestone:**

- **B2** — the Anthropic kind is ratified and installed but not offered; serving it means giving the
  chat surface an Anthropic provider first.
- **B4** — `mapDatabaseError` classifies on a substring a table or column name can satisfy.
- **B5** — the ledger assumes one writer per run and cannot enforce it.
- **B6** — the repair ledger is rebuilt per drive, so a resumed run's repair attempts start over.
- **B9** — the resume sweep is local-only, so an interrupted run is picked up only on the `local`
  backend, and only once its claim has gone stale.
- **B16** — the opt-in `@workflow/world-postgres` backend is not present in the standalone payload,
  so it cannot load in the container image or the npx payload.
- **B31** — the Postgres durable backend is reported available without being contacted, so an
  unreachable `WORKFLOW_POSTGRES_URL` still renders a rail whose first Start fails. Reported as a
  carve-out (`ledgerVerified: false`) rather than fixed; a real check is a connection attempt per page
  load.
- **B32** — the route family above is documented in the API reference, and no guard compares it with the
  handlers: every family is hand-kept, and neither a path's presence nor a documented shape is asserted
  against its handler.
- **B33** — a run is observable only from its own ledger. There is no OpenTelemetry export and no
  metrics: the record described above is complete, and getting it into a stack the operator already
  runs is designed (#332) and deliberately unbuilt.
- **B75** — a conversation's database is checked when a follow-up OPENS; a run already open is not
  re-checked, so a resumed drive can read a repointed database while carrying a conversation and a
  captured schema established against the old one. The record now carries the identity needed to close
  it; what a run should DO when its connection moves under it is the undecided part.
- **B70** — a run writes no summary for the step after it. The conversation carries the previous
  step's claims verbatim and truncates at a claim boundary; a model-written `carryForward` sentence
  was considered and declined, because a claim is evidence and a summary is a lossy compression of
  it.
- **B72** — plans are exempt from the emptiness census for `query-optimization` only. The
  investigation, database-assessment and data-analysis verifiers still judge a plan-only report by a
  row count that measures nothing, and `inspect_plan` is offered to all three. Closing it changes what
  three released verifier ids mean, so it takes the id bumps that implies; the boundary is pinned by a
  test rather than left ambiguous.
- **B73** — a refused capture's reason code is structural, but its row-budget pair still travels as
  prose inside a `QueryError` message and is recovered by regex, with two prose consumers reading the
  same sentence. Doing it properly touches the error type every provider throws, so the change that
  recorded the refusal kept the regex and pinned it with a test that drives a real over-budget read.
- **B74** — `UNIQUE (a COLLATE NOCASE)` is listed as covering a foreign key on `a`, which it cannot
  serve for a binary equality lookup. A false negative in the direction opposite the constraint-index
  fix,
  left unmodelled because the user-index reader drops `COLLATE` too and honouring it in one reader
  only would make the inventory disagree with itself.
- **B78** — the Redis and LibreDB command generators emit em dashes into text a user reads in the
  editor. Pre-existing house-style debt, recorded rather than swept because its tests pin the exact
  strings.
- **B79** — switching between two connections of different container depth issues one read for the
  new connection under the old engine's declaration, which answers 400 and is then re-read
  correctly. A one-commit prop skew rather than a tree defect: the metadata hook clears itself in an
  effect, and a child's effects run before its parent's.
- **B80** — the object inventory route bounds its listings and its objects, and neither bound reaches
  the container walk underneath them, which is unbounded at every level. Not capped at the call site
  because the agent's own grounding inventory walks the same code, so the cap and the way it is
  reported belong to both readers.
- **B59** — per-model WORDING has nowhere to go. A sentence is a measured value here (twice a shared
  change won cells and lost others, and had to be reverted whole), and the per-model override is
  gone: the document refuses wording and nothing else can populate it. Refusing unsigned prompt text
  is right; refusing it forever is a decision that has not been taken, and the two objections behind
  it — marker drift and authorship — come apart.
- **B65** — `retryUnreadStop` subsumes `retryEmptyTurn`. The gate asks what a stopping turn CALLED
  and never what it said, so an empty completion reaches it too and a model's recorded
  `retryEmptyTurn: false` decides nothing. Pinned as it behaves rather than narrowed, because the
  narrowing would move behaviour five passing runs were measured under.
- **B81** — the seed list starts out claiming to be loaded and empty, so a non-OK the server did not
  attribute to its seed configuration leaves the rail saying of a connection this application seeds
  itself that it cannot be rebuilt on the server. That is the same false sentence the seed-config
  entry was filed about, reached through a proxy rather than through a malformed seed file. Not
  fixed here because separating "unasked" from "measured empty" changes a type every consumer
  reads, and two tests currently pin the wrong half as intended.
- **B83** — a paused run holds its budget, artifacts and ledger stream until it is unpaused or
  cancelled, because `releaseExecutionRun` and `close` run only inside `finalize`. Cancelling a
  paused run releases them; a run left paused does not.
- **B84**: on a Prometheus server with more metric names than the provider's metric cap, or more series in the hour than its whole-folder describe cap, a plan run's inventory holds metrics and nothing else, because `walkObjectInventory` stops at the first truncated `describeObjects` batch and metrics are the first kind that provider declares.
  The inventory's `truncated` tells the run that the reading is incomplete, and what it cannot reach is the rule groups, rules, scrape pools and targets a question about alerts or scrape health needs.
- **B86**: a block tagged `cql` is read as a plan run's statement on every engine, because `cql` names no engine in `src/lib/sql/fence-tags.ts`, so on a PostgreSQL run a CQL block written before the SQL is recorded as the run's statement and a CQL-only closing is read as one.
  `promql` had the same flaw and names `prometheus` since #1085.
- **B87**: a run's inventory count names every kind with the engine's entity noun, because `captureContextSnapshot` counts every object the inventory read and both the answer card and the prompt's inventory header name that count through `inventoryNoun`, so a SQLite run over six tables and two views reads "8 tables read" and a Prometheus run over metrics, rule groups, rules, scrape pools and targets counts them all as metrics.
  Each inventory row still carries its own kind; the count is what names the wrong thing.
- **B88**: a kind whose listing the engine refuses ends the grounding walk, because `walkObjectInventory` lists a kind whose count was refused and the capture is all-or-nothing, so a plan run on a seeded VictoriaMetrics connection starts with no inventory and is told the server could not be reached, though it answered three of its four listings.
- **B89**: on a Kafka cluster with more topics than the provider's topic cap (`KAFKA_TOPIC_LIST_CAP`, 2,000 names), a plan run's inventory holds topics and nothing else, because `walkObjectInventory` stops at the first truncated `describeObjects` batch and topics are the first kind that provider declares.
  Below the cap, a cluster with more consumer groups than the object budget leaves after its topics grounds no broker, because the walk stops at its object budget too and groups come before brokers; the inventory's `truncated` tells the run that the reading is incomplete.
- **B90**: the worked call a refusal attaches for a model to copy is gated by `refusalExamples`, which defaults to false and is on for 2 of the 40 shipped profiles, so it is off for every model nobody has measured yet - which is where the repeated refusals are: `qwen2.5:3b-instruct` earned 155 `compose_report` refusals in one data-analysis cell with the flag off. The refusal names the failing paths and offers what is citable either way; what the flag withholds is the shape a model can copy rather than parse.
- **B91**: the MCP settings page renders the OpenCode snippet under `mcp.servers.libredb` while that client reads `mcp.libredb` and wants an `enabled` field, so a user copying it gets a configuration error rather than a server; the same route accepts a request body of any size, measured at 2 MB with HTTP 200.
- **B92**: on etcd, plan mode can draft a read of a whole prefix group the connection can only partly read, because the snapshot marks the group `partlyReadable` and says so in the prompt but `plan-statement-drafted` is recorded with no check of the draft against that mark, and the model, which is not given the readable key's name, follows the note only some of the time; measured at 4 of 4 drafts of `etcdctl get /config/ --prefix` on one model, each refused by etcd when run.
- **B94**: InfluxDB over InfluxQL (`influxdb`) executes agent statements under its `influxql` language, its agent credential is a 1.x user and password with no 2.x agent token form, and no MCP tool runs InfluxQL: the language declares no MCP statement tool, so MCP read stays closed there (`mcp.statementRead` is not granted for `influxdb`); it offers no query optimization and no database assessment, since the server composes no plan an agent is shown before a statement runs; `influxdb3` executes agent statements, and MCP clients read it with `run_read_query`.
- **B100**: Oxia's `oxiacli` statement language reads metadata only, so no key name or stored value reaches an agent answer, comparison and secondary-index gets, partition keys, range-scans, sessions and notifications are refused, and data analysis, query optimization and database assessment are not offered, and it has no MCP statement tool, so MCP read stays closed there (neither `mcp.exposable` nor `mcp.statementRead` is granted for `oxia`) until a ruling of its own decides what an MCP client may read (`docs/providers/oxia.md` sections 3.6 and 15).
- **B103**: Databend is served by plan mode and the MCP metadata tools only: its provider implements no `queryReadOnly`, so agent execution and MCP `run_read_query` refuse it, because a SELECT shape can write there (`nextval`, `EXECUTE IMMEDIATE`, `CALL`, a `SETTINGS (...)` clause and six `fuse_*` and cache table functions), so no statement classifier can be the boundary until a contract of its own is measured (`docs/providers/databend.md`).
- **B104**: S3's `s3api` statement language reads metadata only, through six GET and HEAD reads alone, so no object key the request did not name, body, user metadata, tag, ETag, version id, owner, ACL, policy or endpoint reaches an agent or MCP `run_s3_read` answer, a bucket is counted whole and never by prefix, MCP reads it only under the seed's agent read key, and data analysis, query optimization and database assessment are not offered, until a ruling of its own decides which object keys and values may be read (`docs/providers/s3.md` sections 3.6, 15 and 15.7).
- Kubernetes namespace names reach the model as container names; this is accepted by decision.
- **B107**: Firestore's `fsquery` statement language reads metadata only, through three kinds of request alone, each charged to the run's read allowance before it is sent, so no document id or path the request did not name, field name or field value reaches an agent answer, a collection is counted whole and never through a filter, and data analysis, query optimization and database assessment are not offered; MCP is not offered for it (`mcp.exposable` is not granted for `firestore`) and it has no MCP statement tool (`mcp.statementRead` is not granted for `firestore`), so MCP `run_read_query` refuses it, because no MCP surface that lists collections but never returns a document id is designed yet (`docs/providers/firestore.md` sections 3.5 and 15).
- **B108**: RabbitMQ's `rabbitread` statement language reads metadata only, each stream message's offset and body size, so no message body, header, property or routing key reaches an agent or MCP answer (MCP `run_rabbitmq_read` reads through the same projection), a classic or quorum queue is never read, and data analysis, query optimization and database assessment are not offered, until a ruling of its own decides which message values agent mode and MCP may read (`packages/provider-rabbitmq/docs/rabbitmq.md`, "Agent mode and MCP").
- **B110**: the answer card's inventory chip counts every captured object under the engine's entity noun, so a RabbitMQ capture of 17 streams, 6 queues and 18 exchanges reads "41 streams read".
- **B111**: DuckDB is offered `profile_table` by the database-assessment and data-analysis workflows, and DuckDB's engine overlay (`src/lib/agent/languages/sql/engines/duckdb.ts`) declares its `profileComposition` `"unsupported"`, so every `composeTableProfile` call answers `UNSUPPORTED_DIALECT`; it was kept as it is when the agent layer moved to workflow variants, so the SQL surface stayed byte-identical.
- **B112**: a run's persisted workflow type is not checked when its ledger is read, so a ledger naming a workflow Studio does not know reaches five workflow-keyed tables as `undefined`, and a budget read on it fails as a `TypeError` rather than a named refusal.
- **B113**: [`AGENT_GUIDE.md`](./AGENT_GUIDE.md) and [`AGENT_DATA_FLOW.md`](./AGENT_DATA_FLOW.md) cite code by line number, and those numbers have drifted from the code they name; read the file and symbol a citation names rather than its line.
- **B114**: a cluster health run drops the Warning events of a controller whose kind the workload profile does not list, such as a CloudNativePG `Cluster` or an Argo `Rollout`, when that controller has no pod in the namespace, because `readWorkloadProfile` gives it no row to count them under.
- **B115**: plan mode on a Kubernetes connection still speaks of a database: its safety strip says nothing else reaches the database, and the objective field suggests "Why is checkout slow?".
- **B116**: the agent section of [`FEATURES.md`](./FEATURES.md), the "Two independent axes" bullet among others, still carries em dashes.
- **B102**: plan mode's name check marks two kinds of correct statement as naming something the inventory does not hold: a read of the engine's own catalog (`sys.databases`, `information_schema.tables`, `pg_class`), which the catalog reading leaves out of the inventory, and a `FROM` inside a function call (`EXTRACT(YEAR FROM created_at)`), which the reader takes for a table position; the statements run, and the mark is a hint, not a refusal.
- **B118**: auto-execute is not offered on MongoDB, because the gate has no reading of a MongoDB plan to weigh and the replay of a MongoDB answer in the editor is not verified; the two land together, for the reason A6 gives on SQL Server.
- **B119**: `compare_plans` is not offered on MongoDB, because `summarisePlan` reads a MongoDB plan as `unknown`, so a comparison would claim a difference nobody has read; an optimization run there recommends an index from one inspected plan instead.
- **B120**: every measurement of the MongoDB profile is of a standalone server; what the open answers through `mongos`, and on a direct connection to a replica-set secondary, where the probe's delete may meet `NotWritablePrimary` before the authorization check, is unmeasured.
- **B121**: the model evals have no MongoDB preset, so `bun run agent:eval` cannot measure a real model on the command envelope; the mongo workflows are proved with scripted model turns only.
- **B122**: `src/lib/agent/tools.ts` and `src/lib/agent/context-snapshot.ts` import runtime values from each other; nothing reads across the cycle at module scope, so it works, and the language boundary guard passes it because it runs through no language pack.
- **B123**: two per-language tables live in UI components rather than in the language client packs: the hand-over chips (`HANDOVER_CHIPS` in `src/components/agent/ConsentCard.tsx`) and the rail's `"sql"` default when it has no connection type (`handOverLanguage` in `src/components/agent/AgentRail.tsx`).
- **B125**: a catalog read's declared schema is folded to lower case on SQLite only, while SQL Server under its default collation and DuckDB compare schema names case-insensitively too, so a scope allowlist of `["dbo"]` would deny a read the model asked for as `DBO`; nothing builds a schema allowlist for an agent run today, so no run meets it.
- **B126**: the SQL catalog advice tells a model that `information_schema` and `pg_catalog` belong to another engine on every SQL engine, including the ones where they are native: a mistyped `information_schema.colums` on PostgreSQL is told that the catalog belongs to another engine and that the connection is postgres.
- **B127**: a resumed MongoDB run that already profiled a collection is told that profile under the SQL profile's operation id, `sql.table.profile`, because `describePriorProgress` (`src/lib/agent/investigation.ts`) writes that id for every `table-profiled` event.
- **B128**: an engine overlay can override only `grounding`, `workflowToolRules` and `answerNotADataRead`; the adapter and the catalog advice stay the statement-language family's, because `AuditedAgentCall.fingerprintLanguage` and `draftedStatement` carry no engine and step ids and repair identity depend on them.
- **B129**: Apache Spark is served by plan mode and the MCP metadata tools only: its provider implements no `queryReadOnly`, so agent execution and MCP `run_read_query` refuse it, because Spark has no engine, protocol or credential read-only boundary and SQL reaches code there (`ADD JAR`, `CREATE FUNCTION USING JAR`, `reflect`, `TRANSFORM USING`), so no classifier can stand in for one (`docs/providers/spark.md` section 10).
- **B136**: etcd's `etcdctl` statement language reads metadata only, so no key name, key range or stored value reaches an agent or MCP answer, a lease's attached keys and a role's permissions are not read, and data analysis, query optimization and database assessment are not offered (`docs/providers/etcd.md` sections 3.5 and 15).
- **B140**: ClickHouse is offered `profile_table`, which answers `UNSUPPORTED_DIALECT` because its engine overlay declares no profile composition, and `compare_plans`, which reads every ClickHouse plan as `unknown` because the `clickhouse-json` explain strategy carries no `agentReading`; the same reading keeps auto-execute from offering to run a ClickHouse answer.
- **B141**: on MySQL, an estimating plan request the model wrote as `EXPLAIN FORMAT=TREE SELECT 1` is composed as `EXPLAIN FORMAT=JSON FORMAT=TREE SELECT 1`, because `withoutEstimatingPrefix` (`src/lib/agent/composed-sql.ts`) strips only a declared prefix's tail.
- **B142**: SQL Server plan-mode statistics are read and never shown: the inventory names a table `database.schema.table` while `buildMssqlEstimates` keys its estimates `schema.table`, so every table is packed as having no statistics recorded.
- **B143**: InfluxDB 3 is offered `profile_table`, which answers `UNSUPPORTED_DIALECT` because its engine overlay declares no profile composition, and `compare_plans`, which reads every DataFusion plan as `unknown` because the provider declares no explain strategy with an `agentReading`; the same reading keeps auto-execute from offering to run an InfluxDB 3 answer.
- **B144**: Elasticsearch composes no estimating plan, no table profile, no statistics reading and no grounding capture, so query optimization stays closed there and `inspect_plan` and `profile_table` answer `UNSUPPORTED_DIALECT`; its catalog read is the composed `SYS COLUMNS` command alone, and no explain strategy reads the engine's plan text.
- **B145**: OpenSearch composes no estimating plan, no table profile, no statistics reading and no grounding capture, so query optimization stays closed there and `inspect_plan` and `profile_table` answer `UNSUPPORTED_DIALECT`; its catalog read is the composed `DESCRIBE TABLES` command alone, and the provider reads no `EXPLAIN`.
- **B147**: Oracle composes no estimating plan, no table profile, no statistics reading and no grounding capture, so query optimization stays closed there and `inspect_plan` and `profile_table` answer `UNSUPPORTED_DIALECT`; `EXPLAIN PLAN` writes into `PLAN_TABLE`, which the READ ONLY agent user is refused.
- **B148**: Db2 composes no estimating plan, no table profile, no statistics reading and no grounding capture, so query optimization stays closed there and `inspect_plan` and `profile_table` answer `UNSUPPORTED_DIALECT`; `EXPLAIN` writes into the explain tables, which the agent user may not write.
- **B149**: Apache Cassandra composes no estimating plan, no table profile, no statistics reading and no grounding capture, so query optimization stays closed there and `inspect_plan` and `profile_table` answer `UNSUPPORTED_DIALECT`; CQL has no `EXPLAIN`, and its catalog read names one keyspace, since CQL has no `NOT IN` to leave the system keyspaces out.
- **B150**: Couchbase composes no estimating plan, no table profile, no statistics reading and no grounding capture, so query optimization stays closed there and `inspect_plan` and `profile_table` answer `UNSUPPORTED_DIALECT`; the agent path sends only a `SELECT`, never an `EXPLAIN`, and its catalog read samples one collection's documents, since a collection declares no columns.
- **B151**: Apache Druid composes no estimating plan, no table profile, no statistics reading and no grounding capture, so query optimization stays closed there and `inspect_plan` and `profile_table` answer `UNSUPPORTED_DIALECT`; the agent's statements are only a `SELECT`, never an `EXPLAIN PLAN FOR`, and its catalog read is `INFORMATION_SCHEMA.COLUMNS`, which the server filters to the datasources the user may read; MCP statement reads stay closed on Druid (`mcp.statementRead` is not granted for `druid`) while the MCP metadata tools serve it, since every login reads every lookup and the planner answers a `LOOKUP` of a literal key as its value, so only the statement-text fence keeps it out.
- **B153**: Weaviate's `weaviateapi` statement language reads metadata only, in agent mode and through MCP's `run_weaviate_read` alike, so no stored object, property or vector reaches an answer and data analysis, query optimization and database assessment are not offered; a tenant set `COLD` between the guard's read and the request is woken by it.
- **B154**: Qdrant's `qdrantapi` statement language reads metadata only, so no stored payload or vector reaches an agent or MCP answer and data analysis, query optimization and database assessment are not offered.
- **B155**: Milvus's `milvusrpc` statement language reads metadata only, so no stored field value or vector reaches an agent or MCP `run_milvus_read` answer, only the collections the user's own list holds are read, and data analysis, query optimization and database assessment are not offered.
- **B156**: Redis's `rediscli` statement language reads metadata only, so no full key name, stored value, hash field, set or sorted-set member, stream field or slow-log argument reaches an agent or MCP `run_redis_read` answer, only a delimited key's leading segment names a grouping, `INFO` is not read by a statement, data analysis, query optimization and database assessment are not offered, and MCP `inspect_schema` lists those leading segments under the operations profile, which proves no user.
- **B157**: Apache Kafka's `kafkaread` statement language reads metadata only, through the Metadata and ListOffsets requests alone, so no record key, value, header or timestamp, broker address, config, log directory or consumer group reaches an agent or MCP `run_kafka_read` answer, a platform's own topics are withheld, no fetch is sent until a decompressed-size cap or an isolated process bounds one, and data analysis, query optimization and database assessment are not offered, until a ruling of its own decides which record values, groups and configs may be read (`docs/providers/kafka.md` sections 15 and 16).
- **B159**: NETCONF's `netconfrpc` request language reads the device's configuration and state through `get-config`, `get-data` and `get-schema` alone, with the `ietf-keystore` and `ietf-netconf-acm` modules, every node a module marks `nacm:default-deny-all`, every `crypt-hash` leaf, the secret choices of `ietf-crypto-types`, every leafref that may point at a withheld node, every unresolved leafref or typedef and every list keyed by a withheld leaf withheld, decided before every read from the device's own YANG modules, so no private key, password hash or access rule reaches an agent answer, and data analysis, query optimization and database assessment are not offered; MCP is not offered for it (`mcp.exposable` is not granted for `netconf`) and it has no MCP statement tool (`mcp.statementRead` is not granted for `netconf`), so MCP `run_read_query` refuses it, until a ruling of its own decides what an MCP client may read (`packages/provider-netconf/docs/netconf.md`, "Agent mode").
- **B160**: Modbus's `modbusread` request language reads the device's coils, inputs, registers and identification objects through the console's three JSON read requests, under the provider's structural closed table of four read function codes and Read Device Identification behind the valve, paced one agent read at a time per device across the server with a one-second gap after each and bounded to 64 device requests per run, and data analysis, query optimization and database assessment are not offered; MCP is not offered for it (`mcp.exposable` is not granted for `modbus`) and it has no MCP statement tool (`mcp.statementRead` is not granted for `modbus`), so MCP `run_read_query` refuses it, until a ruling of its own decides how an MCP client is paced on a device and where it finds the register map.
- **B161**: Prometheus's `promql` statement language reads samples and labels with one instant PromQL expression per read under the provider's structural closed table, the server's flags and every URL's userinfo, query string and fragment in a target, rule or alert answer and in a PromQL answer's labels withheld, and query optimization and database assessment are not offered; MCP statement reads stay closed on it (`mcp.statementRead` is not granted for `prometheus`, and the language's MCP facet is null), so MCP `run_read_query` refuses it, until a change of its own opens it; the MCP metadata tools read it through the same projection (`mcp.exposable` is granted for `prometheus`).
- **B166**: Trino composes no estimating plan, no table profile, no statistics reading and no grounding capture, so query optimization stays closed there and `inspect_plan` and `profile_table` answer `UNSUPPORTED_DIALECT`; the agent path sends only a `SELECT`, never an `EXPLAIN`, and its catalog read is `information_schema.columns` of the pinned catalog; MCP statement reads stay closed on Trino (`mcp.statementRead` is not granted for `trino`) while the MCP metadata tools serve it, since other users' query text is kept out only by a statement-text fence, which a view in another catalog passes.
- **B169**: on Couchbase a user-defined function call the agent user may not run is answered as "Error evaluating projection", because the server keeps the missing role only in the error's structured reason, so neither agent mode nor MCP's `run_read_query` names the role the call needed.
- **B170**: OPC UA proves its read roots on every agent and MCP read, with nothing held between reads, so a read of one value repeats the walk down from the roots; a cache keyed by seed id, identity and root list waits for a fixture where the walk dominates a read.
- **B171**: an OPC UA operator cannot exclude one node beneath a read root, so a vendor identity or credential node that no prune table names is answered inside a declared root until the roots are moved below it.
- **B172**: an operational reading is held to the byte budget by the length of its JSON text, not its UTF-8 bytes, so a reading of text outside ASCII can pass at up to three times the budget, and a bigint cell in one fails the call instead of being measured; plan mode's statistics read sums each row's UTF-8 JSON bytes, as the read-only path does.
- **B173**: the hand-over route answers an execution-profile refusal at replay, an engine off the review record or a principal whose privileges are too broad among them, as a `500` `INTERNAL_ERROR` logged as an unhandled error, because `createErrorResponse` has no branch for `ExecutionProfileError`, so a refusal that is the boundary working reads as a server fault.
- **B174**: the resume sweep stops at a run ledger it cannot parse, a malformed line or an event kind no pack declares, so no stale run listed after it is resumed, on that pass or any later one.
- **B175**: stopping a run that still has a statement in flight answers `500` `INTERNAL_ERROR`, logged as an unhandled error, where pausing it answers the same refusal `409`, because the stop route passes `AgentRunServiceError` to `createErrorResponse`.
- **B176**: a ledger line whose event kind no pack declares is refused as carrying the unknown kind `"event"`, so the message names the entry's kind and not the event kind that failed.
- **B177**: a drive of a paused run resolves its connection and builds a provider before the run is seen to be paused, so both are spent on a run that takes no turn.
- **B178**: a continuation from another user's run whose ledger the store refuses as malformed is declined `"error"`, where one from another user's run naming an id this Studio does not have is declined `"unavailable"`.
- **B146**: database assessment opens on every engine with a catalog read, an engine with no table profile composition included, where its verdict can never be met: measured on OpenSearch 3.8.0, the run ends with "No table was profiled", and Elasticsearch, Oracle and Db2 open it by the same requirement.

**What machine redaction leaves unmasked on Kubernetes.**
Agent reads on a cluster are masked by structural rules and by request target (see [On a Kubernetes connection](#on-a-kubernetes-connection)), and what those rules do not reach is stated here, in the same six lines as [`docs/providers/kubernetes.md`](./providers/kubernetes.md) section 9:

- Log lines and event messages are free text the server wrote; a credential an application prints reaches the model.
- Status and condition messages pass.
- Label values pass, and can hold anything a team put there.
- Custom-resource fields with no structural rule pass in -o yaml and -o json.
- A guessed Secret name can be confirmed to exist through get secret NAME or auth can-i get secrets/NAME; RBAC decides that.
- The connection's Namespaces field lists the tree; it does not bound a statement, which may use -A or any -n.

**Settled as limits rather than as work.** The eight below have no entry in the backlog, and
that is the point: each is how the product behaves, stated where a reader of this document will meet
it, rather than a queue item nobody was going to pick up. A limitation needs a record; it does not
need a work item to hold that record.

- **A scope allowlist on a target dimension denies every tool that cannot declare it.** No tool in
  this layer declares the CATALOG dimension at all, and a selector-less `inspect_schema` declares no
  schema, so a scope constraining either denies the natural first call — including the one the
  run-start snapshot makes. It fails closed, which is the right direction. Nothing builds such a
  scope today (`runtime.ts` calls `createTargetScope(connectionId)` with no dimensions), so this is
  a property of the layer rather than a live defect, and the two ways out are written where the
  declaration is made, in `src/lib/agent/tools.ts`.
- **No token budget is enforced, so the meter reports none.** `AGENT_WORKFLOW_BUDGETS` is
  statement-shaped, `maxModelTurns` bounds model TURNS rather than their size, and the run loop never
  reads the SDK's `usage` at all. A token figure would be a number the server does not enforce shown
  beside four that it does, which is the one thing the meter's bar forbids, so it states the turn
  ceiling instead and says nothing about tokens.
- **A run's stored results are released when it ends, so a report's citations can outlive its rows.**
  `ExecutionArtifactStore` holds results in process memory and `releaseExecutionRun` drops everything
  a run produced — the M1 decision that agent results never rest on disk. A report is composed as the
  run's last step and usually read after the run has ended, so "Show result" on its citations answers
  `410` with `reason: "released"` rather than rows, and the same is true of any run driven by another
  replica. The route says which of the two happened, the rail offers "Show result" only while the run
  is live, and the report section states the bound in words.
- **Seed eligibility is decided against the browser's last descriptor fetch**, so a seed repointed
  server-side mid-session is not seen until the next one. `resolveAgentRunConnectionId` compares
  against the descriptors from the last `GET /api/connections/managed` while the run-start route
  re-resolves `seed:<id>` through a loader with its own TTL (`SEED_CACHE_TTL_MS`, 60s by default). So
  an operator who repoints a seed while a session is open leaves that session comparing against the
  old descriptor: the rail still offers Start, and the run resolves the new target.
- **A data-analysis run has no honest way to conclude that the question is not about this database.**
  Its only route to `answered` is a reading of the data, so a run that establishes the question is
  unanswerable fabricates one — driven live on 2026-08-15, a churn question against an employees
  database was answered correctly, in 36 steps, by executing a `SELECT '<explanation>'` string
  literal purely to produce the artifact `present_answer` requires.
- **An unfenced plan statement with NO terminator still carries prose into the SQL.** The splitter
  closed the demonstrated case (a statement, then its explanation on the next line, came back as one
  statement with the prose in it) but has nothing to cut on without a semicolon, so the blank line
  remains the only signal there. It matters because `plan-statement-drafted` is recorded on the
  reader's verdict alone and the goal verifier reads that event as ANSWERED, so the run is scored
  answered while its deliverable would not run.
- **The re-pointed decline has never been reached from the UI.** In the default storage mode the only
  server-held connections are the seeds, and editing a seed makes it browser-local, which the rail
  refuses before any thread check. Reaching it takes a seed run, an edit of that seed's target on the
  SERVER between two questions, and a second question with the rail mounted throughout.
- **The run history index is a pointer list, not the record.** A finished run is appended to a
  per-user index stream after its `run-finished` entry; the run ledger remains the authority a
  reopened report reads from. If that index append fails — a full disk, a backend error — the run
  still finishes and stays reopenable by id, but it is missing from the History listing, and nothing
  rebuilds the index afterwards (a resume that finishes again would append it). `AGENT_HISTORY_MAX_CONVERSATIONS`
  is a listing bound, not storage retention: the index stream is append-only and grows with every
  finished run, while the listing folds it and keeps the newest 50 conversations. The listing reads
  the whole stream in 1 000-chunk pages rather than the world's default 100, because each page makes
  the backend re-list the chunk directory and re-skip every earlier file — the default would make the
  read quadratic in the page count, not in the bytes. It is a pointer list and not a query table.

## Related documentation

- [`docs/AGENT_GUIDE.md`](./AGENT_GUIDE.md) — the user guide: the rail's own vocabulary, the five
  workflows, what "answered" means, the meter's numbers, and the Ollama path.
- [`docs/AGENT_DATA_FLOW.md`](./AGENT_DATA_FLOW.md) — what leaves the machine, when, and to which
  provider, written from call sites.
- [`docs/SECURITY.md`](./SECURITY.md) — controls 3.4 and 3.5, and the reasons they read as they do.
- The backlog — the deferrals above, in full.
- [`docs/providers/postgres.md`](./providers/postgres.md) and
  [`packages/provider-sqlite/docs/sqlite.md`](../packages/provider-sqlite/docs/sqlite.md): the agent execution profile per engine.
