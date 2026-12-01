# ClickHouse provider package

`@libredb/provider-clickhouse` is the ClickHouse provider of LibreDB Studio as a provider package: SQL over ClickHouse's HTTP interface, the object tree, the Source tab, seven monitoring panels, optimize, table statistics and the cancel of a running query, and the agent's reads under `readonly = 1` by a user proven at open to hold only reads.
It is built against contract 0.1 of `@libredb/provider-sdk`, and its build writes one ES module, `dist/index.mjs`, the manifest's `runtime.entry`.
Every fact below that the manifest states is the manifest's: `libredb-provider.json` is the source, and this page points to it rather than restating it where it can.

## The engine

The package serves one engine, `clickhouse`, displayed as ClickHouse.
The manifest's `compatibility` names one product, ClickHouse, at 26.7.1.1315, the version of the `clickhouse/clickhouse-server` image Studio's `database-compose.yml` pins.

The package has no run-time dependency and does not use the native protocol.
A statement is the text body of a POST to `/`, and the answer comes back through the SDK's request (`@libredb/provider-sdk/net`), the text transport Studio's own HTTP providers dial with.
No `session_id` is pinned, so the package holds no session on the server between statements.

Four measured shapes drive the reader (`src/results.ts`):

- The result format is a request parameter (`default_format=JSONCompact`), never appended to the statement, and a statement that chooses its own format (`FORMAT TSV`) is answered as one text column.
- 64-bit integers and decimals are sent quoted by the server (`output_format_json_quote_64bit_integers`, `output_format_json_quote_decimals`), so they arrive as their exact digits.
- A write answers an empty body with status 200: its row count is the `X-ClickHouse-Summary` header's `written_rows`, which is zero for a queued mutation such as `ALTER TABLE ... UPDATE`.
- A failure that happens while the answer streams still answers status 200: the body carries the exception after the `X-ClickHouse-Exception-Tag` fence, and the reader cuts the partial result there and raises the exception with its code.

## Connection

The connection's fields are the manifest's `connection.fields`: `host`, `port`, `user`, `password`, `database` and `connectionString`, with port 8123, 8443 over TLS, by default.
A connection that names a user sends HTTP Basic; one that names none sends no Authorization header, which the server answers as its `default` user.
A connection that names no database lands in `default`.
A field of the wrong type is refused by name, never coerced.

A typed URL is resolved at open into the host, port, user, password and database: `clickhouse://`, `http://` and `https://`.
Its scheme decides TLS where it can: `https://` asks for TLS and the TLS port, `http://` turns TLS off, and `clickhouse://` leaves the connection's TLS mode as it is.
A malformed percent escape in the URL is refused by the component's name, never its text.
A pasted URL of those three schemes fills the connection form in the browser and in VS Code from the manifest's declared URL form, a catch-all walked after every other paste reader; the paste reaches no server before Test or Save.

### TLS

`disable` is plain HTTP and every other mode is HTTPS.
On every mode but `disable` the server's certificate is verified against the runtime's trust store and checked against the connection's host, and the package states that verification to the SDK's request explicitly.
No custom authority, client pair or verification flag is read: a server whose certificate the runtime does not trust is refused as a TLS failure, and an operator trusts a private authority through the runtime, for example `NODE_EXTRA_CA_CERTS`.

### SSH tunnel

Studio opens the tunnel before it opens the session, hands the package the tunnel's local end as the connection's `host` and `port`, and hands the far end as `tunnelFarEnd`.
The package dials the local end and checks the server's certificate against the far end's host, since the certificate belongs to the server and not to the forward.
A connection string beside a tunnel is dialled at the tunnel's local end, and one that names a host other than the tunnel's far end is refused at open, before anything is sent.

### Where Studio connects

Every request is dialled through the open's egress service: the session's transport asks `ctx.socketEgress.lookup(host)` for the lookup of the host it dials, and every socket of its own Agent dials through that lookup.
A refusal the service raises reaches Studio unchanged.
The request never uses `fetch` or the runtime's global agent, so no proxy variable carries a request or its credential.

## The calls

### Console execute and cancel

`console.execute` honours `readOnly`, and not `params`: the HTTP interface binds named parameters only, and no surface Studio offers on ClickHouse sends a bound parameter (inline edit and test data are not offered).
The manifest states host paging, so Studio writes a SELECT's page before the statement is sent; a statement that ends in `FORMAT <name>` or in a `SETTINGS` clause is left unpaged (`sqlText.paging.unpagedEndings`).
A result's columns carry the types the server declared, verbatim, `Nullable(...)` and `LowCardinality(...)` included.
A float's `nan`, `inf` and `-inf` arrive as their words.
Each editor statement runs under the server's own deadline (`max_execution_time`, at least one second) and under a query id the package makes for it.
`console.cancel` is offered: it sends `KILL QUERY` for the query id of the statement the session is running, on a request of its own, so a cancel reaches only the statements this session sent.
When the caller aborts a run it named, the package sends that run's `KILL` before it aborts the run's request, since a request aborted first ends the statement on the server and leaves the `KILL` nothing to match.
A run is killed at most once, and every cancel of it, including one that arrives after the run ended, answers that one `KILL`'s outcome; the session keeps that outcome for its newest 64 stopped runs.
A cancel whose `KILL` the transport failed is answered as not stopped; any other failure raises as itself.
No transaction is offered: ClickHouse has none to leave open.

### The tree and the Source tab

ClickHouse has one container level, the database.
The manifest states five kinds: table, view, materialized view, dictionary and function; the manifest states that the engine declares no foreign key.
Counts and listings read `system.tables` and `system.functions`, which the server filters to what the user may see, and `system.dictionaries` in a statement of its own, since a dictionary declared in a configuration file is listed only there; a user refused that table sees only the dictionary folder unavailable.
The Source tab shows the statement the server publishes for the object: `system.tables.create_table_query` for a table, a view, a materialized view and a DDL dictionary, and `system.functions.create_query` for a SQL function.
A DDL dictionary's credential comes back as the server's own `[HIDDEN]` placeholder, under `format_display_secrets_in_show_and_select = 0`, the default; the text is the statement the server publishes, not a credential lost on the way.
The package quotes the names it writes itself with ClickHouse's own escaper, a backslash doubled before the quote.

### Maintenance

The manifest offers three operations: `optimize` merges one table (`OPTIMIZE TABLE ... FINAL`), `analyze` reads table statistics for one table or the whole database, and `kill` stops a running query by its id.
Each refuses a run without the target it needs, by name.

### Monitoring and health

The overview, performance, slow queries, sessions, tables, indexes and storage panels are offered.
Each panel degrades to empty when the user lacks the grant to read its system table, or when the server keeps no query log.
Health reports the overview's connections and size, the cache ratio, the slowest queries and the sessions.

## Errors

A statement the engine refused is a `query` error in the server's own words, with its exception code.
A credential or grant the server refused is `authentication`, a request that got no answer is `connection`, naming why, and a deadline the server enforced is `timeout`.
A configuration the package refuses before any request is `config`.
An answer past its bound is refused, never cut: 256 MiB for an editor statement.

## Agent mode and MCP

The boundary of an agent's or MCP's read is the engine's: every request carries `readonly = 1`, under which the server refuses every write, DDL, `SYSTEM` statement, grant, temporary table and change of a setting with code 164, whatever the statement says.
What `readonly = 1` leaves open is the user's to hold, so a session opened under the read-only policy to be sent statements proves its user at open, every step fail closed (`src/agent-boundary.ts`):

1. The server is a release whose lists were checked, 26.7 or 26.9 (26.9.23.15 or later), and `getSetting('readonly')` answers 1.
2. `SELECT 1 SETTINGS readonly = 0` is refused with code 164, so the user's profile does not mark `readonly` changeable.
3. A write that changes nothing on any outcome, `CREATE DATABASE IF NOT EXISTS` on the bound database, is refused with code 164 or 497.
4. `SHOW GRANTS FINAL`, the user's grants merged with every role granted to it, holds only `SELECT` or `SHOW` on a named database or table outside `system` and `INFORMATION_SCHEMA`, without the grant option.
5. `system.query_log` and `system.user_query_log` are each refused (497) or absent (60).
6. `system.tables` shows the user no table outside the engines that store their rows on this server, and no view whose SQL SECURITY is `DEFINER` or `NONE`, and `system.dictionaries` is unreadable to it or empty.
7. `system.functions` lists no function whose origin is neither `System` nor `SQLUserDefined`, since an executable function needs no grant to call.

The open's refusal is the `execution-profile` kind, and its sentence names the step that refused and what the user holds.
The proof runs at open only: a grant added to the user after the open is seen at the next open.
A read-only session sent no statement, the one an agent's grounding reads, opens unproven, as an editor session does.

A user the open admits:

```sql
CREATE USER libredb_agent IDENTIFIED WITH sha256_password BY '<secret>';
GRANT SELECT ON demo.orders, SELECT ON demo.customers TO libredb_agent;
```

On 26.9, disable `system.user_query_log` in the server's configuration before opening an agent or MCP connection (`<query_log><enable_user_query_log>false</enable_user_query_log></query_log>` under `config.d`), since it shows the user its own statements without a grant.

Each read-only statement carries the budget as server settings: `max_execution_time` from the time left, `max_result_rows` with `result_overflow_mode = throw`, so a result past the row budget is refused with code 396, and `cancel_http_readonly_queries_on_client_close = 1`, so a request the package abandons is cancelled on the server.
Its answer is refused, never cut, past the row budget, past the byte budget, or past the wire cap the byte budget sets (the budget and a 1 MiB envelope).
Before any request the package refuses a table function that reaches another server, `remote`, `remoteSecure`, `cluster` and `clusterAllReplicas`, quoted names and `\xHH` escapes included, reading the statement with Studio's SQL readers (`@libredb/provider-sdk/sql`) under the manifest's grammar; it also refuses a statement whose literal or comment never closes.
That refusal is `refused-before-send`: the server never saw the statement.
The estimating plan is the `EXPLAIN json = 1, indexes = 1` prefix the agent composes, sent in the ordinary execute mode, so the estimate-plan session mode is refused.
The agent's catalog reads and its plan estimate are the functions of the record's function table (`src/overlay.ts`), under the names the manifest's `agent.overlay` states.
On MCP, `run_read_query` runs a SELECT (a WITH is fine), or EXPLAIN without ANALYZE, as the manifest's `sqlText.readQueryForms` states, and Studio pages it with `LIMIT n OFFSET m`.

## Measurements

| Constant | Value | What it bounds |
|---|---|---|
| `DEFAULT_PORT` | `8123` | the port of a plain HTTP connection that names none |
| `DEFAULT_TLS_PORT` | `8443` | the port of a TLS connection that names none |
| `ANSWER_MAX_BYTES` | `268435456` | the bytes an editor answer may carry |
| `MAX_SOCKETS` | `8` | the requests one session has in flight at once |
| `AGENT_PROOF_TIMEOUT_MS` | `10000` | the time each of the open's probes may take |
| `AGENT_ENVELOPE_ALLOWANCE_BYTES` | `1048576` | the envelope beside an agent's rows on the wire |

## The build

`node build.mjs --outdir <absolute directory>` bundles `src/index.ts`, the SDK included, into `dist/index.mjs` with esbuild, and writes `THIRD_PARTY_NOTICES.txt` beside it.
The bundle includes nothing from under `node_modules`, and the build refuses one that would.

## Tests

`tests/unit` holds the package's modules and the record's rules, and `tests/integration` drives the record against a scripted server that answers each statement with a captured payload and against a fake ClickHouse HTTP server on a loopback listener.
`tests/unit/tls.test.ts` runs the request against a TLS listener with material made at run time, directly and in a Bun child that trusts it.
`tests/live/clickhouse-live.ts` and `tests/live/clickhouse-mcp-read.ts` drive a built Studio that serves this package over its HTTP routes and its MCP endpoint against a real server, by hand: their docblocks name the setup.
The fixtures Studio's `database-compose.yml` starts, its `clickhouse` service and `docker/clickhouse-init`, are the live server these cases were measured against.
