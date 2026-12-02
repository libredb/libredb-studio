# Milvus provider package

`@libredb/provider-milvus` is the Milvus provider of LibreDB Studio as a provider package: read-only access to a Milvus server, its databases and collections in the tree with their vector fields, indexes and partitions, a closed console of 15 Milvus REST v2 routes lowered to typed gRPC calls, three monitoring panels, Load and Release as the admin's maintenance, and the agent's metadata-only reads by a user the server proves read-only.
It is built against contract 0.1 of `@libredb/provider-sdk`, and its build writes `dist/index.mjs`, the manifest's `runtime.entry`, with the gRPC side in a chunk beside it.
Every fact below that the manifest states is the manifest's: `libredb-provider.json` is the source, and this page points to it rather than restating it where it can.

It writes nothing from the console, the tree, the agent or MCP: every console request is one of the 15 reads, and the only state changes it sends are Load and Release, through the admin-only maintenance route.
It runs no server-side function, ranker or inference: `functionScore`, `functionChains`, `searchAggregation` and any address-bearing key are refused by name, and text query data is accepted only for a field a BM25 function produces.
It sends a password or token without TLS only to this machine or through an SSH tunnel.

## The engine

The package serves one engine, `milvus`, displayed as Milvus.
The manifest's `compatibility` names Milvus 3.0.2, at the image digest the fixture servers pin (`tests/fixtures/docker/README.md`); a query that names `orderByFields` is refused by name on a server before 3.0, before anything is sent (`src/versions.ts`).
Milvus Lite, clusters and 2.6 and older are not claimed.

| Milvus | Studio |
|---|---|
| A database | A database of the connection, `default` when none is named |
| A collection | A row of Collections in the tree, opened in the Source tab |
| An entity | A row of a result: its static fields in schema order, then its dynamic keys in first-seen order |
| A vector field, or a struct array's vector subfield | A vector column of the result, the subfield as `<field>[<subfield>]` |
| An index | An index of the collection |
| A partition, an alias | A name in its collection's Source |

The client is the package's own (`src/grpc-client.ts`), over the SDK's gRPC entry (`@libredb/provider-sdk/grpc`) with grpc-js and `@grpc/proto-loader`, and a stub filtered to a closed allowlist of 23 RPCs (`MILVUS_ALLOWLISTED_RPCS`), whose only writes are LoadCollection and ReleaseCollection.
The descriptor is generated from Milvus's vendored API protos by `scripts/generate-milvus-descriptor.mjs` into `src/proto/descriptor.ts`, and is never edited by hand.
Every Int64 reaches the wire with exactly its digits and is shown as exact digits.

## Connection

The connection's fields are the manifest's `connection.fields`: `host`, `port`, `user`, `password` and `database`, with port 19530 by default.
With a user, Studio sends `user:password` in the `authorization` metadata of every call; with none, it sends the password as a token.
The manifest's `connection.credentialWarnings` state the two warnings the connection dialog shows: the documented default `root` pair, also when written as one token, and a read-only seed with no password, which is refused, because a server with authorization off, its default, accepts any credential or none.
Prefer a user of your own with read grants.

### TLS

The SSL modes map one way onto grpc-js credentials and are never retried weaker: `disable` is plaintext, `require` encrypts without verifying the certificate, and the verifying modes check the CA (`ctx.tls`); a client certificate and key are sent to a server that verifies them.
A password or token is sent without TLS only to a loopback host or through an SSH tunnel (`src/plaintext.ts`), and anything else is refused before any channel opens.

### SSH tunnel

Studio opens the tunnel before it opens the session, hands the package the tunnel's local end as the connection's `host` and `port`, and hands the far end as `tunnelFarEnd`.
The package dials the local end, while its sentences, the plaintext rule and the certificate's identity use the far end.

### Where Studio connects

Every call goes to the one host and port; the management port 9091 is never dialled, no proxy variable is read, and no address a server names is dialled.
The channel dials through the open's socket egress service (`src/egress.ts`), so a refusal the service raises reaches Studio unchanged; every request the Milvus server itself makes is outside that guard.

## The calls

### Console execute and cancel

The console text is one request: optional comment lines, one `POST /v2/vectordb/<route>` line (`POST <route>` also works), and one JSON object with that route's Milvus REST v2 body keys.
The routes and their bodies are the console data the manifest states (`editor.language.consoleData`), written from `src/routes.ts`, whose 15 routes are each a read; Studio reads the route a request matches from that data with the console's own grammar.
Every body key is checked against a closed set and an unknown key is refused by name, in phase 0 over the text and phase 1 over the collection the request names (`src/request.ts`).
Nothing loads implicitly: an unloaded collection is fully browsable, and a query, get, count or search on it is refused, naming its load state.

An entity is a row: its static fields in schema order, then the dynamic field's keys in first-seen order, a key a static field shadows shown as `$meta.<key>`, with a warning (`src/results.ts`).
A row holds only the dynamic keys its own `$meta` holds, so a result with a dynamic column states sparse rows: a key a row lacks is left out of the row Studio answers, while a null value stays a null member.
A search adds `distance`, with the metric's text, `$query` when it asks more than one query, and `$group` for a grouped search.

`console.execute` honours `readOnly`.
A request asks for at most 1,000 rows, and its other bounds are `MILVUS_BOUNDS` in `src/routes.ts`; a result is built up to 8 MiB with rows dropped whole past it, and a text cell is cut at 65,536 characters.
A session keeps at most four calls in flight, every session of the process at most sixteen, with a queue of 64 (`src/limiter.ts`).
A running or queued request can be cancelled by its run id.

### Deadlines

Each request has a deadline of its own, D, in whole seconds, floored, never more than the call has left (`src/time.ts`): 10 s for the open, a surface call, a panel, a preview and a maintenance run, and the call's time for a console request and the agent's read.
A surface call's reads share its one D, and each RPC's gRPC deadline is its method class's, 30 s for Query, Search and HybridSearch and 10 s for every other, capped by what is left of D.
A call with less than a second left sends nothing: the console answers its timeout, and an agent read is refused before sending, outcome not-sent.

### The tree, the Source tab and Generate Command

The tree lists databases and their collections, with each collection's fields, indexes and partitions (`src/objects.ts`, `src/schema.ts`).
The Source tab is the collection's description, its indexes, partitions, aliases, load state and statistics (`src/source.ts`).
A collection click and Generate Command write the dialect's request functions of the record's function table (`src/generators.ts`, `src/functions.ts`).

### Monitoring and health

Health is CheckHealth, the read Test Connection makes after a good connect.
The panels the manifest offers (`facets.monitoring`) are the overview, the Tables panel and the index panel (`src/monitoring.ts`, `src/monitoring-reads.ts`); slow queries, sessions, performance and storage are not offered.
GetMetrics needs no privilege on 3.0.2, so node addresses in its answer are dropped.

### Load and Release

The manifest's `facets.maintenance` offers Load and Release per collection, each with a preview; Release is confirmed by the collection's exact name (`src/maintenance.ts`).
A read-only connection refuses both before any request (`src/write-policy.ts`).
One load runs at a time per session, and a served Load polls GetLoadingProgress inside the run's deadline, stopping before D ends; a load the server continues after the poll is not covered by the lock.

## Errors

The error table (`src/error-table.ts`) reads the gRPC code, the RPC that failed and the server's status: an authentication failure, a refused privilege, a collection or database that does not exist, a refused request and a collection that is not loaded each have their sentence, a TLS failure and an endpoint that refused or never answered are connection failures, and a deadline is a timeout.
Every server text is shown after the package's own sentence, and a text that holds any form of the credential is withheld whole (`src/server-text.ts`).

## Agent mode and MCP

Agent mode and MCP's `run_milvus_read` read Milvus's metadata through one boundary, held by the package (`src/metadata-request.ts`, `src/read-only-proof.ts`, `src/metadata-read.ts`) and by the server.
The request language is `milvusrpc`, stated as data in the manifest's `statementLanguageData`: its reader is the function table's `milvusAgentRequest` (`src/language.ts`), each refusal answered by the code of the rule that refused it with the sentence the manifest declares, and every text the agent and the MCP tool show is the manifest's.

1. **What a request may be.** One request in the console's own grammar naming a database, collection, schema, statistics, load state, partition, index or alias read, in the connection's own database. A query, get or search, and so every function a search runs on the server, is refused before anything is sent.
2. **The read-only proof.** At the open and again before every request, with no verdict kept, the server is asked who the agent's user is and what it may do: it must refuse the user the list of users, and every privilege the user's roles and `public` grant must be a read. A connection naming no user, root, the admin role, a role that writes, loads or releases, an unknown privilege group and a server with authorization off are refused.
3. **The data scope.** A call that names a collection is sent only when the user's own collection list holds it, so a collection outside the user's grants reads the same as one that does not exist.
4. **Metadata only.** Every answer is projected through the manifest's `safeguards.metadataOnly` to names, counts and flags; a result past the row or byte budget is refused, never cut, and an estimating plan is refused.

The captures under `tests/fixtures/milvus/3.0.2/agent-boundary/` hold what digest-pinned 3.0.2 servers answered each principal's calls sent raw, and `tests/fixtures/milvus/3.0.2/mcp-scope/` what narrow read-only users were answered inside and outside their grants.

## The build

`node build.mjs --outdir <absolute directory>` bundles `src/index.ts`, the SDK included, with esbuild code splitting: `dist/index.mjs` holds the record and the manifest, and a chunk under `dist/chunks/` holds the gRPC client, grpc-js, proto-loader, protobufjs and the descriptor, which the session's open imports by one literal `import("./wire")` (`src/wire.ts`, `build-steps.mjs`).
It writes `THIRD_PARTY_NOTICES.txt` beside them, and refuses a build whose entry's static closure holds any gRPC module.

## Tests

`tests/unit` holds the package's modules, the manifest and the language data, and `tests/integration` drives the record against the captures of `tests/fixtures/` (`tests/fixtures/milvus/README.md` and `tests/fixtures/vector/README.md` say where they come from) and under Node.
`tests/live/milvus-live.ts` and `tests/live/milvus-mcp-read.ts` drive a built Studio that serves this package over its HTTP routes and its MCP endpoint against the fixture servers, by hand: their docblocks name the setup.
They do not carry what Studio's legacy live scripts read inside the process: the transport's internals (channel reuse, proxy variables, keepalive, one request per lost answer), which the package's gRPC client and wire tests hold, the in-process provider reads compared with raw client reads, and the MCP boundary's paused-server limits, which the agent provider tests hold.
`tests/live/milvus-evidence.ts` writes the gRPC captures from the fixture servers by hand, importing no provider code, and `tests/live/vector-evidence.ts`, `tests/live/vector-routes.ts` and `tests/live/vector-corpus.ts` write `tests/fixtures/vector/` from the seeded server's REST API, the pinned REST summary and the design's examples, their derivations pure modules the unit tests hold over small inputs.
The fixture servers are the services of Studio's `database-compose.yml` that `tests/fixtures/docker/README.md` describes, seeded by the scripts beside it.

## Known limitations

- Vectors and payloads reach query history and saved queries, as every statement's text does.
- A load holds shared query-node memory until it is released, for every client of the cluster.
- Milvus RBAC hides neither the topology nor other databases' row counts from any authenticated user, since GetMetrics needs no privilege.
- A `dbName` in a body overrides the connection's database, so only Milvus RBAC on a user that is not root scopes a seed to one database.
- `readOnly` binds only on a managed seed whose secret only it holds, and only when the server has authorization enabled; Milvus with `authorizationEnabled: false`, its default, accepts any credential or none.
- TLS mode `require` sends the password to an unverified peer.
- Every request the Milvus server itself makes is outside Studio's egress guard.
- A hostile or impersonated endpoint holds the password it receives and can return it in an encoding Studio does not list, so Studio withholds only the forms it lists.
- The management port 9091 answers without authentication on 3.0.2, so the operator keeps it off the network.
- A load the server continues after Load's poll is not covered by the one-load lock.
- Zilliz Cloud speaks the Milvus API and is not tested.
