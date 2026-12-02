# Qdrant provider package

`@libredb/provider-qdrant` is the Qdrant provider of LibreDB Studio as a provider package: read-only access to a Qdrant server over its REST API, its collections in the tree with their vectors, payload indexes and a sampled view of their payload keys, a closed console of 17 read routes over dense, sparse and multivector data, three monitoring panels, and the agent's metadata-only reads by a key the server proves holds only reads.
It is built against contract 0.1 of `@libredb/provider-sdk`, and its build writes one ES module, `dist/index.mjs`, the manifest's `runtime.entry`.
Every fact below that the manifest states is the manifest's: `libredb-provider.json` is the source, and this page points to it rather than restating it where it can.

It writes nothing: every request it sends is one of the 17 reads, and it has no maintenance operation, object edit or transaction.
It sends no inference input but a text for the local BM25 model, so a request never makes the server call an inference service.
It sends an API key or JWT without TLS only to this machine or through an SSH tunnel.

## The engine

The package serves one engine, `qdrant`, displayed as Qdrant.
The manifest's `compatibility` names Qdrant 1.19.1, at the image digest the fixture servers pin (`tests/fixtures/docker/README.md`); an older server connects, and a request that names a key or a value a version gate holds is refused by name on a server older than that gate, before anything is sent (`src/versions.ts`).

| Qdrant | Studio |
|---|---|
| One server or cluster | One connection, with no database or container level |
| A collection | A row of Collections in the tree, opened in the Source tab |
| A point | A row of a result: its id, its score where the route ranks, its vectors and its payload's top-level keys |
| The unnamed vector, a named, sparse or multi vector | A column `vector` or `vector.<name>`, a vector column of the result |
| A payload index | An index of the collection, and a typed column |
| An alias | A name in its collection's Source and in `GET /aliases`, never a tree row |

The client is the package's own (`src/rest-client.ts`), over the SDK's text transport (`@libredb/provider-sdk/net`), and the package has no run-time dependency.
Every integer of a request reaches the wire with exactly its digits, and every answer is parsed with integers above 2^53 kept as exact digits, so the ids `9007199254740993`, 2^63 and `18446744073709551615` read exactly those points.

## Connection

The connection's fields are the manifest's `connection.fields`: `host`, `port` and `password`, with port 6333, the REST port, by default.
The password holds an API key or a JWT, sent as one `api-key` header on every request and never in a URL.
Qdrant takes no user name, and Studio refuses a connection that names one before the package is called (the manifest's `connection.refused`).
The manifest's `connection.credentialWarnings` state the two warnings the connection dialog shows: a JWT that declares no expiry or manage access, read locally with no request, and a read-only seed with no key, which is refused, because a server without an API key, its default, accepts any key or none.
Prefer a read-only key (`service.read_only_api_key`) or a JWT scoped to the collections you need, with an expiry.

### TLS

`disable` is plain HTTP and every other mode is HTTPS with the shared panel's mode, CA and client certificate (`ctx.tls`), never retried weaker; a client certificate and key are sent to a server that verifies client certificates.
A key is sent without TLS only to a loopback host or through an SSH tunnel (`src/plaintext.ts`), and anything else is refused before any socket opens; a server with no key at all opens anywhere.

### SSH tunnel

Studio opens the tunnel before it opens the session, hands the package the tunnel's local end as the connection's `host` and `port`, and hands the far end as `tunnelFarEnd`.
The package dials the local end, while its sentences, the plaintext rule and the certificate's identity use the far end.

### Where Studio connects

Every request goes to the one host and port; the gRPC port 6334 and the cluster port 6335 are never dialled, nor any peer address a cluster read names.
Every socket dials through the open's egress service (`src/egress.ts`), and a refusal the service raises reaches Studio unchanged.
The transport never goes through a proxy variable, never follows a redirect and sends nothing twice: a lost answer is reported as lost.

## The calls

### Console execute and cancel

The console text is one request: optional comment lines, one `METHOD /path` line with an optional query string, and for `POST` one JSON object, the form Qdrant's documentation prints.
The routes, their query keys and their body forms are the console data the manifest states (`editor.language.consoleData`), written from `src/routes.ts`, whose 17 routes are each a read; Studio reads the route a request matches from that data with the console's own grammar.
Every body key at every level is checked against a closed set and an unknown key is refused by name, since the server ignores an unknown key in silence (`src/request.ts`, phase 0 over the text and phase 1 over the collection the request names, read once for that request).
A query vector is checked against that collection: the `using` name exists, a dense vector has the declared size and fits its datatype, a multivector's rows each have the declared size, and a sparse vector's indices fit 32 bits.
Every inference object (a text, image or object input with a model) but the local BM25 model, `qdrant/bm25` or `bm25` with no `options`, is refused, since the server would send it to the inference service its operator configured.
A `limit` left out of a query, a scroll or a facet is sent as the server's default of 10, and an `exact` left out of a count as `true`.

A point is a row: `id`, `score` where the route ranks, one column per vector, then the payload's top-level keys in first-seen order; a payload key that would collide with one of those columns is shown as `payload.<key>`, with a warning.
A vector cell carries the whole vector in Qdrant's own encoding, dense as numbers, multivector as rows and sparse as `{indices, values}`, so a copied cell is valid query data; a float16 element that overflowed is `null`, and a `turbo4` vector is named a 4-bit reconstruction.
A batch's rows carry `$search` and a grouped query's `$group`; a scroll whose answer names a next page offset carries a warning with that exact id.

`console.execute` honours `readOnly`.
A request asks for at most 1,000 rows, and the request's other bounds are `QDRANT_BOUNDS` in `src/routes.ts`; an answer is read up to 16 MiB, a result is built up to 8 MiB with rows dropped whole past it, and a text cell is cut at 65,536 characters, while a vector cell is never cut.
A metadata route has 10 s and a point read or query 30 s of the call's deadline, and the eight routes that take `timeout` are sent the time left in whole seconds.
A session keeps at most four calls in flight, every session of the process at most sixteen, with a queue of 64 (`src/limiter.ts`).
A running or queued request can be cancelled by its run id, which closes its socket; the server stops a scroll, a facet or a query at its own timeout, but an exact count runs until it completes.

### The tree, the Source tab and Generate Request

The tree lists one kind, the collection, from `GET /collections`.
A collection's columns are its `id`, its vectors with their type, its payload-index fields typed by their index, and the top-level keys of a payload sample of 1,000 points without vectors, marked sampled (`src/schema.ts`, `src/sample.ts`).
The Source tab has two parts: `Schema`, the collection's configuration, and `State`, its status, counts, aliases, snapshot list, optimizations and cluster information; no snapshot is ever downloaded (`src/source.ts`).
A collection click runs a scroll of 100 points with their payload and no vector, and Generate Request writes a query over the collection's first dense vector with a probe vector of the right length; both are the dialect's request functions of the record's function table (`src/generators.ts`, `src/functions.ts`).

### Monitoring and health

Health is `GET /`, reachability only.
The panels the manifest offers (`facets.monitoring`) are the overview (the version, the collections visible to the credential and the payload and vector indexes), the Tables panel (the first 200 collections with Qdrant's approximate point count) and the index panel (the payload indexes and one row per vector) (`src/monitoring.ts`, `src/monitoring-reads.ts`).
Slow queries, sessions, performance and storage are not offered, and `/telemetry`, `/metrics` and the debugging routes are never read.

## Errors

A 401, and a 403 at the open, are the authentication kind, with an expired JWT and a JWT signed with another key each named; after the open a 403 is a query failure naming what the server refused.
A collection that does not exist or is not visible to the credential, a body the server refuses, a strict-mode refusal and a rate limit, with the wait the server asked for, are query failures (`src/error-table.ts`).
A TLS failure and an endpoint that refused or never answered are connection failures, and a deadline is a timeout.
Every server text is shown after the package's own sentence, and a text that holds any form of the key or the JWT is withheld whole (`src/server-text.ts`).

## Agent mode and MCP

Agent mode and MCP's `run_qdrant_read` read Qdrant's metadata through one boundary, held by the package (`src/metadata-request.ts`, `src/metadata-read.ts`) and by the server.
The request language is `qdrantapi`, stated as data in the manifest's `statementLanguageData`: its reader is the function table's `qdrantAgentRequest` (`src/language.ts`), each refusal answered by the code of the rule that refused it with the sentence the manifest declares, and every text the agent and the MCP tool show is the manifest's.

1. **What a request may be.** One request in the console's own grammar naming `GET /`, `/collections`, `/collections/{collection}`, its `exists`, `aliases` and `cluster` reads, `/aliases`, or `POST /collections/{collection}/points/count` with a body of `exact` alone. A point read, a scroll, a facet and every query answer stored payloads and, on request, vectors, so each is refused before anything is sent, as are the optimization and snapshot lists and a count's `filter` and `shard_key`.
2. **The read-only proof.** A session opened to be sent the agent's requests refuses a connection with no key before anything is built. Qdrant has no read of who a key is, so at the open and again before every request, with no verdict kept, the server is asked to refuse two writes that change nothing: an alias update with no action, then a point delete of no point on every collection the key lists, at most 32. Any answer but 403 refuses the session, so the API key, a JWT whose access is `m` or names none, a JWT that writes a collection and any key on a server with no key configured are refused. A key in a JWT's shape is admitted only when its claims read access `r`, globally or on each collection it names, since a JWT that writes only through an alias passes both writes.
3. **Metadata only.** Every answer is projected through the manifest's `safeguards.metadataOnly`, each column a name, a count or a flag read from a fixed place in the server's answer, so no payload, vector, configuration value, collection `metadata` or peer id reaches a row.
4. **Failures.** A server refusal is worded by its status alone, so a collection outside a JWT's grant reads the same as one that does not exist. A result past the row or byte budget is refused, never cut, and an estimating plan is refused.

`run_qdrant_read` takes no `offset` and no `database`.
A seed opts in with a key the proof admits, the read-only API key or a JWT whose access is `r`; the key proved is the seed's agent key when it sets one.
The captures under `tests/fixtures/qdrant/1.19.1/agent-boundary/` hold what digest-pinned 1.19.1 servers answered each principal's requests sent raw, and `tests/fixtures/qdrant/1.19.1/mcp-scope/` what a collection-scoped JWT, an alias-scoped JWT and the read-only key were answered for another collection's metadata.

## The build

`node build.mjs --outdir <absolute directory>` bundles `src/index.ts`, the SDK included, into `dist/index.mjs` with esbuild, and writes `THIRD_PARTY_NOTICES.txt` beside it.
The bundle includes nothing from under `node_modules`, and the build refuses one that would.

## Tests

`tests/unit` holds the package's modules, the manifest and the language data, and `tests/integration` drives the record against the captures of `tests/fixtures/` (`tests/fixtures/qdrant/README.md`, `tests/fixtures/surface/README.md` and `tests/fixtures/vector/README.md` say where they come from) and the built bundle under Node.
`tests/live/qdrant-live.ts` and `tests/live/qdrant-mcp-read.ts` drive a built Studio that serves this package over its HTTP routes and its MCP endpoint against the fixture servers, by hand: their docblocks name the setup, and what of Studio's legacy live scripts they do not carry.
`tests/live/qdrant-evidence.ts`, `tests/live/qdrant-openapi.ts` and `tests/live/qdrant-surface-evidence.ts` write the captures from the fixture servers and the pinned OpenAPI document, by hand, importing no provider code.
`tests/live/vector-evidence.ts`, `tests/live/vector-routes.ts` and `tests/live/vector-corpus.ts` write `tests/fixtures/vector/`, `tests/fixtures/routes/` and `tests/fixtures/corpus/` the same way, from the seeded server, the pinned OpenAPI document and the pinned documentation commit, and their derivations are pure modules the unit tests hold over small inputs.
The fixture servers are the services of Studio's `database-compose.yml` that `tests/fixtures/docker/README.md` describes, seeded by the scripts beside it.
