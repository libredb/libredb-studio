# libSQL provider package

`@libredb/provider-libsql` is the libSQL provider of LibreDB Studio as a provider package: SQL over Hrana HTTP to a self-hosted libSQL server (`sqld`) or to Turso Cloud, the object tree, the Source tab, four monitoring panels, reindex and the integrity check, and the agent's reads under a read-only token.
It is built against contract 0.1 of `@libredb/provider-sdk`, and its build writes one ES module, `dist/index.mjs`, the manifest's `runtime.entry`.
Every fact below that the manifest states is the manifest's: `libredb-provider.json` is the source, and this page points to it rather than restating it where it can.

libSQL is SQLite served over a network.
Both deployments speak Hrana, both embed SQLite, and everything the package asks is SQL, so it is the SQLite dialect over HTTP rather than a second engine.
Which SQLite depends on the build rather than on the version number: the `v0.24.33` image Studio's `database-compose.yml` pins answers SQLite 3.45.1, and `:latest` and Turso Cloud answer 3.47.0.

## The engine

The package serves one engine, `libsql`, displayed as libSQL.
The manifest's `compatibility` names one product, libSQL, at sqld 0.24.33, tested against the `ghcr.io/tursodatabase/libsql-server` image at the digest it states, with Turso Cloud in its notes: Turso Cloud is the same server managed, reached with a `libsql://` URL and the database's token.

The package has no run-time dependency.
A statement is JSON in the body of a POST to `/v2/pipeline`, and the answer comes back through the SDK's request (`@libredb/provider-sdk/net`), the text transport Studio's own HTTP providers dial with.
Every pipeline closes its server-side stream in the same request, so the package holds no session on the server.

Four measured shapes drive the transport (2026-08-27, sqld 0.24.33 and a Turso Cloud database):

- A failed statement answers HTTP 200, with the failure inside `results[]`, so the status never says a statement ran.
- An authentication failure answers a different envelope, `{"error": "<string>"}`, with 401 for no token and 400 for a malformed one.
- Every integer arrives as a decimal string; one past 2^53 is handed on as its exact digits, and the same digits are bound back as the integer (`src/int64.ts`, the package's own copy of the rule SQLite's provider package states).
- `GET /version` is a sqld route that Turso Cloud does not have, so a deployment that publishes no version is not a broken one.

## Connection

The connection's fields are the manifest's `connection.fields`: `host`, `port`, `user`, `password` and `connectionString`, with port 8080, sqld's own, by default.
The password box is labelled Auth Token: Turso Cloud mints a token per database, and a self-hosted server started with a JWT key checks the same header.
A connection that names a user sends HTTP Basic, the pair sqld checks when it is started with `SQLD_HTTP_AUTH`; any other sends its token as a bearer credential, and one with neither sends no Authorization header.
A field of the wrong type is refused by name, never coerced.

A typed `libsql://` URL is resolved at open: its host and port, 443 where it states none, and its token from the `authToken` query parameter or the URL's own password.
A user beside a URL is dropped, so the token still goes as a bearer credential.
A connection string that is not a URL is ignored, as the legacy provider ignored it, and the host and port fields are used with the user dropped (backlog D232).
A pasted `libsql://` URL fills the connection form in the browser and in VS Code from the manifest's declared URL form; the paste reaches no server before Test or Save.

### TLS

`disable` is plain HTTP and every other mode is HTTPS.
On every mode but `disable` the server's certificate is verified against the runtime's trust store and checked against the connection's host, as the legacy provider's `fetch` did; the package states that verification to the SDK's request explicitly, and the SDK's request refuses an HTTPS origin whose caller states none.
No custom authority, client pair or verification flag is read: a server whose certificate the runtime does not trust is refused, and an operator trusts a private authority through the runtime, for example `NODE_EXTRA_CA_CERTS`.
A URL with no TLS mode beside it is HTTPS, since `libsql://` has no plaintext form.

### SSH tunnel

The manifest offers the SSH tunnel.
Studio opens the tunnel before it opens the session, hands the package the tunnel's local end as the connection's `host` and `port`, and hands the far end as `tunnelFarEnd`.
The package dials the local end and checks the server's certificate against the far end's host, since the certificate belongs to the server and not to the forward.

### Where Studio connects

Every request is dialled through the open's egress service: the session's transport asks `ctx.socketEgress.lookup(host)` for the lookup of the host it dials, and every socket of its own Agent dials through that lookup.
A refusal the service raises, for a literal address before any socket or for a resolved address through the lookup, reaches Studio unchanged.
A name no resolver answers is a server that could not be reached.
An open that carries no egress service dials nothing and is refused by the package's own sentence.
The request never uses `fetch` or the runtime's global agent, so no proxy variable carries a request or its credential: a deployment that reaches its server only through an egress proxy reaches it only where the proxy is transparent to the network.

## The calls

### Console execute

`console.execute` honours `params` and `readOnly`.
The manifest states host paging, so Studio writes a SELECT's page before the statement is sent, and the package sends every statement exactly as it receives it.
A result's columns carry the type the engine declared where it declared one: a column read straight from a table declares its type, and a computed column or a PRAGMA declares none.
A write answers no rows, and its count is what the engine says it changed.
A binary cell is bytes, an integer past 2^53 its exact digits, and a statement the engine refused carries SQLite's own words.
No cancel and no transaction are offered: Hrana has no cancel request, and the stream closes with each statement.

### The tree and the Source tab

libSQL has zero container levels: a connection addresses one database, and every object in it is addressed by a bare name.
The manifest states four kinds, table, view, index and trigger, the trigger under the object it fires on; a view takes no row writes, and no routine kind is stated, since sqld's own parser refuses `CREATE FUNCTION ... LANGUAGE wasm`.
Counts and listings read `PRAGMA table_list` and `sqlite_schema`, which keep an FTS5 table's shadow tables out, and exclude the names SQLite reserves for itself.
A table's detail is two requests, its columns, indexes and foreign keys and then every index's key columns; a whole folder's detail is one.
The Source tab shows the definition `sqlite_schema` stores, the author's own text.

### Maintenance

`VACUUM`, `ANALYZE`, `PRAGMA optimize` and `PRAGMA wal_checkpoint` are refused by the server's statement allowlist on both deployments, so the manifest offers reindex, per table and over the whole database, and the integrity check.
The integrity check reads its answer, so a corrupt database is a failed check although its statement succeeded.

### Monitoring and health

The overview, tables, indexes and storage panels are offered; performance, slow queries and sessions are not, since no statement reaches SQLite's cache counters, libSQL keeps no statement statistics, and Hrana publishes no sessions.
Sizes come from the page counters and from `dbstat`, which answers on both deployments; where `dbstat` is refused every byte figure is left out rather than zeroed.
The overview names the server's version where it publishes one, beside the SQLite it embeds.
Health reports the integrity check and the journal mode.

## Errors

A statement the engine refused, HTTP 200 with an error step, is a `query` error in SQLite's own words.
Status 400, 401 or 403 is `authentication`, and a request that got no answer is `connection`, naming why: refused, not found, timed out, reset, or the TLS failure's code.
A configuration the package refuses before any request is `config`.

## Agent mode and MCP

The boundary of an agent's or MCP's read is the token: `PRAGMA query_only` is refused by the server for every credential, so no statement the package could issue holds a session read-only.
A session opened under the read-only policy to be sent statements proves the token at open, every step fail closed:

1. The connection sends a bearer token: a user name and password (HTTP Basic, which sqld grants every statement) and a connection with no token are refused before anything is sent.
2. The token's claims carry `"a": "ro"` and no claim beyond the standard ones and the ids the two servers mint, since a claim the server reads beside the marker (sqld's `"p"`) can grant writes.
3. Three writes on a name made fresh for the open, each a no-op on any outcome, are each refused by one server's own read-only refusal in its full measured wording: sqld's 403 for the whole request, or Turso Cloud's in-band step with code `BLOCKED`.

The open's refusal is the `execution-profile` kind, and the package's own error names which of the three steps refused.
A read-only session sent no statement, the one an agent's grounding reads, opens unproven, as an editor session does, and is sent no statement.
Each read-only statement goes alone in one request that closes its stream, under the call's deadline; its answer is refused, never cut, past the row budget, past the byte budget, or past the wire cap the byte budget sets (six bytes on the wire per byte of the answer, and a 1 MiB envelope).
A write the server refuses for the token is a `query` refusal in the server's words.
The estimating plan is a statement libSQL composes (`EXPLAIN QUERY PLAN`), so the estimate-plan session mode is refused.
The agent's catalog reads, its table profile's two shape tests and its statistics reading are the eight functions of the record's function table (`src/overlay.ts`), under the names the manifest's `agent.overlay` states.
The catalog is read off `sqlite_master` in the one schema `main`, and a selector naming another schema is refused by name, since the server refuses `ATTACH` for every token.
Row estimates are read from `sqlite_stat1` only where the database already holds it, since the server refuses `ANALYZE` for every token; no column statistics are read.
On MCP, `run_read_query` runs a SELECT (a WITH is fine), VALUES, or EXPLAIN, as the manifest's `sqlText.readQueryForms` states, and Studio pages it with `LIMIT n OFFSET m`.

## Measurements

| Constant | Value | What it bounds |
|---|---|---|
| `DEFAULT_PORT` | `8080` | the port of a connection that names none, sqld's own |
| `DEFAULT_TLS_PORT` | `443` | the port of a TLS connection or a URL that names none |
| `ANSWER_MAX_BYTES` | `268435456` | the bytes an answer may carry when its caller states no bound |
| `MAX_SOCKETS` | `8` | the requests one session has in flight at once |
| `AGENT_PROOF_TIMEOUT_MS` | `10000` | the time each of the open's write probes may take |
| `AGENT_WIRE_EXPANSION` | `6` | the wire bytes one byte of an agent's answer may take |
| `AGENT_ENVELOPE_ALLOWANCE_BYTES` | `1048576` | the envelope beside an agent's rows on the wire |

## The build

`node build.mjs --outdir <absolute directory>` bundles `src/index.ts`, the SDK included, into `dist/index.mjs` with esbuild, and writes `THIRD_PARTY_NOTICES.txt` beside it.
The bundle includes nothing from under `node_modules`, and the build refuses one that would.

## Tests

`tests/unit` holds the package's modules and the record's rules, and `tests/integration` drives the record as Studio's host serves it against a fake libSQL server on a loopback listener.
`tests/unit/tls-modes.test.ts` and `tests/unit/dial-runtimes.test.ts` run the open in a Bun child and in each listed Node child, with TLS material and a trust store made at run time.
The fixtures Studio's `database-compose.yml` starts, its `libsql` service and `docker/sqlite-init`'s two libSQL fixture files, are the live server these cases were measured against.
