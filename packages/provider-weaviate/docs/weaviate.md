# Weaviate provider package

`@libredb/provider-weaviate` is the Weaviate provider of LibreDB Studio as a provider package: read-only access to a Weaviate server over its REST API, and over GraphQL for the searches of a server older than 1.39.7, its collections in the tree with their properties and vectors, a closed console of 17 read routes, three monitoring panels, and the agent's metadata-only reads by a key the server proves holds only reads.
It is built against contract 0.1 of `@libredb/provider-sdk`, and its build writes one ES module, `dist/index.mjs`, the manifest's `runtime.entry`.
Every fact below that the manifest states is the manifest's: `libredb-provider.json` is the source, and this page points to it rather than restating it where it can.

It writes nothing: every request it sends is a read, and it has no maintenance operation, object edit or transaction.
It sends no text to a model: the searches that make the server send the user's text to a vectorizer or a generative module are refused before anything is sent.
It never wakes a cold tenant, and it sends an API key without TLS only to this machine or through an SSH tunnel.

## The engine

The package serves one engine, `weaviate`, displayed as Weaviate.
The manifest's `compatibility` names Weaviate 1.37.4, 1.38.22 and 1.40.2, each at the image digest the fixture servers pin (`tests/fixtures/docker/README.md`); a server older than 1.37 connects with the `below-floor` caution of the manifest's `cautions`.

| Weaviate | Studio |
|---|---|
| One server or cluster | One connection, with no database or container level |
| A collection (class) | A row of Collections in the tree, opened in the Source tab |
| An object | A row of a result: `$id`, its properties, and with `include=vector` its vectors |
| The unnamed vector, a named vector | A column `$vector` or `$vector.<name>`, a vector column of the result |
| A tenant of a multi-tenant collection | A name and activity status in the collection's Source, never a tree row |
| An alias | A name in its collection's Source and in `GET /v1/aliases`, never a tree row |

The client is the package's own (`src/rest-client.ts`), over the SDK's text transport (`@libredb/provider-sdk/net`), and the package has no run-time dependency.
The official TypeScript client speaks gRPC for its queries, which on Weaviate Cloud is a second host name, and sends headers Studio does not choose.

## Connection

The connection's fields are the manifest's `connection.fields`: `host`, `port` and `password`, with port 8080 by default.
The password holds an API key or an OIDC access token, sent as one `Authorization: Bearer` header set once per connection; no other header is ever sent, so a model provider's key such as `X-OpenAI-Api-Key` cannot reach the server.
Weaviate takes no user name, and Studio refuses a connection that names one before the package is called (the manifest's `connection.refused`).
An OIDC token is pasted, not obtained: it is not refreshed, and an expired one is refused by the server as any other.
A read-only seed with no key is refused, because a server with anonymous access on, its default, grants a request with no key every write.
A field of the wrong type is refused by name, never coerced.

### TLS

`disable` is plain HTTP and every other mode is HTTPS with the shared panel's mode, CA and client certificate (`ctx.tls`); plain HTTP to a TLS port is refused with a sentence asking for an SSL mode.
A key is sent without TLS only to a loopback host or through an SSH tunnel (`src/plaintext.ts`), and anything else is refused before any socket opens.

### SSH tunnel

Studio opens the tunnel before it opens the session, hands the package the tunnel's local end as the connection's `host` and `port`, and hands the far end as `tunnelFarEnd`.
The package dials the local end, while its sentences, the plaintext rule and the certificate's identity use the far end.

### Where Studio connects

Every request goes to the one host and port, REST and GraphQL being two paths on it; gRPC (50051) is never dialled.
Every socket dials through the open's egress service (`src/egress.ts`), and a refusal the service raises reaches Studio unchanged.
The transport never goes through a proxy variable and never follows a redirect, and it closes a pooled socket after 4 s idle, below Weaviate's 10 s idle close.

## The calls

### Console execute and cancel

The console text is one request: optional comment lines, one `METHOD /v1/path` line with an optional query string, and for `POST` one JSON object, the form Weaviate's REST reference prints.
The routes, their query keys and their closed body schemas are the console data the manifest states (`editor.language.consoleData`), written from `src/routes.ts`, whose 17 routes are each a read; Studio reads the route a request matches from that data with the console's own grammar.
Every body key at every level is checked against a closed set and an unknown key is refused by name, since the server ignores an unknown key in silence (`src/request.ts`, phase 0 over the text and phase 1 over the collection's facts).
`singlePrompt`, `groupedTask`, `rerank`, near-text and hybrid with an `alpha` other than 0 are refused, since each calls a model.

A search is written in the REST search shape on every server and run over REST or GraphQL as the server's version decides (`src/versions.ts`): 1.39.8 and later answer every search over REST, 1.39.7 answers near-vector over GraphQL and the rest over REST, and an older server or one whose version was not read answers every search over GraphQL.
A server that answers that GraphQL is disabled has the search sent once more over REST, and the path that answered is named on the result.
`src/graphql.ts` writes every GraphQL document from the search model; no GraphQL written by hand is a route.

Before any request that names a tenant the package reads the tenant's own record and refuses unless it is HOT, since any data read of a COLD tenant on a collection with `autoTenantActivation` on sets it HOT.

`console.execute` honours `readOnly`, and not `params`.
A response is read up to 16 MiB, a result is built up to 8 MiB and dropped whole past it, and a text cell is cut at 65,536 characters; a vector cell is never cut.
A metadata route has 10 s and a read or search 30 s of the call's deadline.
A session keeps at most four calls in flight, every session of the process at most sixteen, with a queue of 64 (`src/limiter.ts`).
A running or queued request can be cancelled by its run id, which closes its socket.

### The tree, the Source tab and Generate Request

The tree lists one kind, the collection, from one `GET /v1/schema`, which also answers every collection's columns: `$id`, its properties in schema order typed with Weaviate's own word, then its vectors.
Opening one single-tenant collection in the editor reads one object with `include=vector` to spell its vectors' dimension, which the schema does not declare; a multi-tenant collection is never read past its schema.
The Source tab has two parts: `Schema`, the class definition as Weaviate answers it, and `State`, the collection's aliases, then its shards and its exact object count, or its tenant count and the first 1,024 tenants with their statuses.
A collection click runs `GET /v1/objects?class=<collection>&limit=50`, and Generate Request writes a near-vector search over the first vector with a probe vector of the right length, with a BM25 search and an aggregate count as comments; both are the dialect's request functions of the record's function table (`src/generators.ts`, `src/functions.ts`).

### Monitoring and health

Health is `GET /v1/.well-known/ready`.
The panels the manifest offers (`facets.monitoring`) are the overview (the version and the collections and vector indexes), the Tables panel (one exact count per single-tenant collection of the first 200 by name) and the index panel (one row per vector: index type, distance and compression); `/v1/nodes` object counts are never used, since they read 0 for collections written minutes before.

## Errors

A 401 is the authentication kind, and so is a 403 at the open; after the open a 403 is a query failure naming what the server refused.
A collection that does not exist, a route the server's version does not serve, GraphQL disabled with REST search absent, and a result past the server's maximum are query failures.
Plain HTTP to a TLS port, a TLS failure and an endpoint that refused or never answered are connection failures, and a deadline is a timeout.
GraphQL answers its refusals under HTTP 200 with `errors` beside `data`, and they are read into the same kinds (`src/error-table.ts`).
No sentence repeats a key or a token.

## Agent mode and MCP

Agent mode and MCP's `run_weaviate_read` read Weaviate's metadata through one boundary, held by the package (`src/metadata-request.ts`, `src/metadata-read.ts`) and by the server.
The request language is `weaviateapi`, stated as data in the manifest's `statementLanguageData`: its reader is the function table's `weaviateAgentRequest` (`src/language.ts`), each refusal answered by the code of the rule that refused it with the sentence the manifest declares, and every text the agent and the MCP tool show is the manifest's.

1. **What a request may be.** One request in the console's own grammar naming the meta, schema, collection, shard, tenant list, tenant, alias list, alias, node and collection-node reads, or `POST /v1/aggregate/{collection}` with `tenant` and `returnMetrics` only. An object list, a read by id, every search and an aggregate's `where` or `groupBy` answer or count by stored values, so each is refused before anything is sent.
2. **The viewer proof.** A session opened to be sent the agent's requests refuses a connection with no key before anything is built, then asks `GET /v1/users/own-info` at the open and again before every request, with no verdict kept. The key is a viewer when the server names at least one role and no OIDC group, and every action of every role is one of the built-in `viewer` role's twelve read actions; the root user, an administrator, a role that also writes and a server with RBAC off are refused.
3. **Tenants.** A request naming a tenant reads the tenant's own record first and is refused unless it is HOT; a shard read or count of a multi-tenant collection naming no tenant is refused, since such a shard read wakes a COLD tenant.
4. **A name in a collection's place.** The server resolves an alias where a collection's name stands and checks the grants of the collection it names alone, so a name is sent there only when the key's own collection list or alias list holds it, and an alias is sent as the collection its list entry names.
5. **Metadata only.** Every answer is projected through the manifest's `safeguards.metadataOnly`, each column a name, a count or a flag read from a fixed place in the server's answer, so no stored property, vector, description, module setting or host name reaches a row. A verbose node read names the collections on each node and neither names nor counts a shard, since a multi-tenant collection's shards are named after its tenants.
6. **Failures.** A server refusal is worded by its status and category alone, and a name outside the key's grants is worded as one that does not exist. A result past the row or byte budget is refused, never cut, and an estimating plan is refused.

`inspect_schema` takes a session that sends no request of the model's, so it proves nothing and lists each collection's properties and vectors with any key that may read the collections' definitions, never their tenants or aliases; the vectors' dimension reads `?`, since that session reads no object.
`run_weaviate_read` takes no `offset` and no `database`, and a collection with more than 1,000 tenants is read one tenant at a time.
The captures under `tests/fixtures/1.40.2/agent-boundary/` and `data-scope/` hold what digest-pinned 1.40.2 servers answered each of these requests sent raw.

## The build

`node build.mjs --outdir <absolute directory>` bundles `src/index.ts`, the SDK included, into `dist/index.mjs` with esbuild, and writes `THIRD_PARTY_NOTICES.txt` beside it.
The bundle includes nothing from under `node_modules`, and the build refuses one that would.

## Tests

`tests/unit` holds the package's modules, the manifest and the language data, and `tests/integration` drives the record against the captures of `tests/fixtures/` (`tests/fixtures/README.md` says where they come from) and the built bundle under Node.
`tests/live/weaviate-live.ts` and `tests/live/weaviate-mcp-read.ts` drive a built Studio that serves this package over its HTTP routes and its MCP endpoint against the fixture servers, by hand: their docblocks name the setup.
The fixture servers are the services of Studio's `database-compose.yml` that `tests/fixtures/docker/README.md` describes, seeded by the scripts beside it.
