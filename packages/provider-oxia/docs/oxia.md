# Oxia provider package

`@libredb/provider-oxia` is the Oxia provider of LibreDB Studio as a provider package: read-only access to an Oxia namespace over Oxia's gRPC client API, its shards in the tree and its keys in the Keys panel, a console of one `oxia client` read command per run, and the agent's metadata-only reads.
It is built against contract 0.1 of `@libredb/provider-sdk`, and its build writes `dist/index.mjs`, the manifest's `runtime.entry`, with the gRPC side in a chunk beside it.
Every fact below that the manifest states is the manifest's: `libredb-provider.json` is the source, and this page points to it rather than restating it where it can.

It writes nothing from the console, the tree, the Keys panel, the agent or MCP: its gRPC stub holds no write method at all.
It reads no key under `__oxia/`, Oxia's own bookkeeping.
It sends a token without TLS only to this machine, through an SSH tunnel, or with the connection's consent.

## The engine

The package serves one engine, `oxia`, displayed as Oxia.
The manifest's `compatibility` names Oxia 0.16.10 and 0.17.1, each at the image digest the fixture servers pin (`tests/fixtures/docker/README.md`); 0.16.1 and older carry four published security advisories and are not claimed.
An Oxia 0.16 standalone server stops sending shard assignments after one request whose authority is not `host:port`, which Studio never sends, until restarted (upstream #1450); 0.17.1 is not affected, and is the line to prefer.

| Oxia | Studio |
|---|---|
| A namespace | The connection's Namespace, `default` when empty |
| A shard | A row of Shards in the tree, opened in the Source tab |
| A key | A row of the Keys panel, opened in the Source tab with its value and its version |
| A record | A row of a result: key, value, version and the record's metadata |

The client is the package's own (`src/grpc-client.ts`), over the SDK's gRPC entry (`@libredb/provider-sdk/grpc`) with grpc-js and `@grpc/proto-loader`, and a stub filtered to `GetShardAssignments`, `Read`, `List`, `RangeScan` and the health check (`OXIA_ALLOWLISTED_RPCS`, `OXIA_HEALTH_RPCS` in `src/client.ts`).
The descriptor is generated from the vendored Oxia client proto and gRPC health proto by `scripts/generate-oxia-descriptor.mjs` into `src/proto/descriptor.ts`, and is never edited by hand; `src/proto/README.md` records every vendored file's SHA-256.
Every 64-bit integer Oxia sends, the version id, the modification count, the session id and the shard ids, is shown as its exact decimal string.

An Oxia namespace sorts its keys in one of two orders, hierarchical or natural, and no released server reports which, so the package probes it on the first walk and keeps the verdict (`src/order.ts`); a shard's Source tab says how it was learned.

## Connection

The connection's fields are the manifest's `connection.fields`: `host`, `port`, `password` shown as Token, `database` shown as Namespace, `dataServers` and the consent `allowInsecureAuth`, with port 6648 by default.
There is no User field, and a connection that carries a user is refused before the package is opened (`connection.refused`).
The token is sent as `authorization: Bearer <token>` on every call, health included, and it is checked for the characters a bearer token can carry before anything is sent.
When the server refuses a token, the package reads only the start of the server's reason against a closed list and words each cause itself, so no server text is shown (`src/error-table.ts`).
The manifest's `connection.credentialWarnings` state the warning the connection dialog shows for a token that declares no expiry: Oxia has no authorization, so such a token reads and writes every namespace until the signing key changes.

Pulsar names its Oxia metadata store as `oxia://host:6648/ns`; type `host` in Host, `6648` in Port and `ns` in Namespace.

### TLS

The SSL modes apply to the endpoint and to every listed data server alike, and are never retried weaker: `disable` is plaintext, `require` encrypts without verifying the certificate, and the verifying modes check the CA (`ctx.tls`); a client certificate and key are sent to a server that verifies them.
Each channel verifies its own host: the endpoint's certificate must name the host you typed, and each leader's must name that leader's advertised host.
A token is sent without TLS only to a loopback host, through an SSH tunnel, or with the consent box ticked (`src/plaintext.ts`), and anything else is refused before any channel opens; the consent covers every address under Data servers too.

### SSH tunnel

Studio opens the tunnel before it opens the session, hands the package the tunnel's local end as the connection's `host` and `port`, and hands the far end as `tunnelFarEnd`.
The package dials the local end, while its sentences, the plaintext rule and the certificate's identity use the far end.
A tunnel carries one address, so it reaches a standalone server; a tunnel together with Data servers is refused before any socket, since the data servers would be dialled outside it.

### Data servers and the dial policy

A cluster's shard map names a leader address for each shard, and the token goes to every leader dialled, so the package dials only an address the connection names (`admitLeaders` in `src/connection-options.ts`).
A leader is dialled when it is byte for byte the authority sent to the endpoint, or when it is an exact entry of Data servers; any other leader refuses the operation before any call on it, with a sentence that names the addresses to list.
Data servers takes at most 64 exact `host:port` entries separated by commas or spaces; a wildcard and a host ending in a dot are refused, naming the entry by its position and never by its text.
A standalone server names the authority Studio sent as the leader of every shard, so it needs no Data servers.

### Where Studio connects

Every channel dials through the open's socket egress service (`src/egress.ts`), asked once with the target's bare host when the channel opens, so the endpoint and each admitted leader are checked by Studio's destination policy before any socket; a call without the service dials nothing.
A refusal the service raises reaches Studio unchanged.
No proxy variable is read, and the admin port is never dialled.

## Read-only

Studio's Oxia support reads only in this version: an Oxia server has no authorization, and its usual tenant is Apache Pulsar, whose control plane keeps its metadata there, so a write from Studio would change a Pulsar cluster's metadata with no undo.
A connection's `readOnly`, a seed's and an agent execution profile all set the mode, and the package keeps it whatever its source, because it sends no write at all.
A write command names the mode only while the mode holds (`writeCommandSentence` in `src/cli/commands.ts`):

> put writes, and this connection is read-only. Studio's Oxia support also reads only in this version, so turning the mode off would not run it: write with the oxia CLI.

and otherwise:

> put writes, and Studio's Oxia support reads only in this version: write with the oxia CLI.

The connection dialog draws no Read-only box for Oxia, only the fixed Read-only label.

## The calls

### Console execute and cancel

The console text is one `oxia client` command, with `oxia client` or `oxia` before it stripped, read as POSIX shell words with `#` comments; the command language is the manifest's `statementLanguageData`, read by the package's parser (`src/cli/commands.ts`).
The reads are `get`, `list` (`ls`) and `range-scan` (`scan`), with the flags `oxia client` takes for them; `--prefix` and `--limit` are Studio's own.
`list` answers 500 keys by default and `range-scan` 100 records, and both refuse `--limit` above 500.
A write verb, a streaming verb, any other `oxia` command, a pipe, a redirect, a second command, a global flag that names another address or namespace, a key under `__oxia/` and a word holding U+0000 are refused before any call, each with its sentence.
A command holds at most 65,536 bytes of UTF-8.
Cancel ends every stream of the run at once.

Studio's confirmation gate reads each command on its server with the package's confirmation reader (`src/confirmation.ts`), which runs the parser the console runs (`src/cli/guard.ts`) with no connection: a command it accepts names no operation, since every command reads, so nothing asks; a command it refuses is refused before anything is sent, with the parser's sentence.
Where the parser's sentence would quote a word holding a control character, a format character or a line or paragraph separator, which no confirmation sentence may show, the reader names the word by its line and column instead, and the command stays refused.

Both stops of a `range-scan`, the 16 MiB receive cap and the run's 8 MiB budget, end it as a result holding the rows read and a notice, never as an error.

### Deadlines

A call's deadline is its time in whole seconds (`src/time.ts`): one deadline per surface call, which the permit wait, the shard map read and every shard stream share, each stream carrying its end as its gRPC deadline; a call handed under a second sends nothing.

### The tree, the Source tab and Generate Command

The tree lists the namespace's shards (`src/objects.ts`); a key is listed by the Keys panel, never by the tree.
A shard's Source tab shows the namespace, the shard's id, its hash range and its leader, and the namespace's key order with how it was learned; a key's shows its value and its version.
A tree click and Generate Command write one read command from the dialect's request functions in the package's function table (`src/generators.ts`).

### The Keys panel

A page asks 500 keys by default and at most 1,000, in the namespace's own key order, resumed by an opaque cursor that carries the order it was cut under (`src/key-scan.ts`, `src/cursor.ts`); a cursor cut under the other order, or one the package did not write, is refused.
A prefix narrows the walk under either key order.
Oxia publishes no key count, so the panel reads the keys scanned with no total.

### Health

Health reads the shard map afresh, runs the dial policy over every leader it names, and asks the gRPC health check, each under the health deadline, at most 5 s of the call's time (`src/monitoring-reads.ts`).
No monitoring panel is offered (`facets.monitoring`): Oxia keeps no statistics Studio reads.

## Errors

Each failure is one of the contract's kinds with a sentence of the package's own: a refused token by its cause, an unreachable server, a deadline naming the seconds it ran under, a leader the dial policy refuses, and a cancelled call (`src/error-table.ts`, `src/errors.ts`).
No server text is shown but the parts the error table reads against a closed list, and 0.16.10 and 0.17.1, which speak two error models, are both read.

## Agent mode

Agent mode reads Oxia's metadata through the agent request reader the language data names (`oxiaAgentRequest`, `src/language.ts`), over a closed table (`src/cli/agent-statement.ts`): `shards`, the shard map of the connection's own namespace; `get <key>`, one exact read whose answer is projected to its size and version, never its value; and `list`, the count of every key of the namespace.
Every answer is projected to names, counts and sizes (`src/agent-metadata-read.ts`), a count over a range or prefix is refused, since narrower counts would spell out key names, and a result past the row or byte budget is refused, never truncated.
Oxia has no authorization, so no principal can be proven, and the table is the boundary: every capture under `tests/fixtures/oxia/0.18.0/agent-boundary/`, recorded by its `run.sh` against two digest-pinned 0.18.0 servers, shows what the server would do with each call the table refuses.
There is no MCP surface: the manifest's `mcp.exposable` is false, because Oxia key paths name Pulsar tenants, namespaces and topics.

## The build

`build.mjs` splits the bundle: the entry holds the record, the manifest and the function table, and the gRPC client, grpc-js, proto-loader, protobufjs and the generated descriptor go into a chunk the session's open imports (`src/wire.ts`, reached by one literal `import("./wire")` of `src/provider.ts`).
The package pins grpc-js, proto-loader and protobufjs as exact devDependencies its bundle carries, and `tests/unit/seam-guard.test.ts` holds who imports each.

## Tests

`bun tests/run-tests.ts packages/provider-oxia/tests` from the repository's root runs the package's unit and integration tests; the captures under `tests/fixtures/oxia/` are replayed through the record and held by the digests their README records.
The package's two readers are held to the SDK's author-time reader checks in a bounded Node child: the agent's request reader by `tests/integration/reader-check.test.ts`, and the confirmation reader, at the language's `maxTextBytes`, by `tests/integration/confirmation-reader-check.test.ts`.
Those captures are frozen: their writer drove Studio's legacy provider and was deleted with it (`tests/fixtures/oxia/README.md`).
The fixture servers are the `oxia` services of Studio's `database-compose.yml`, which mounts `tests/fixtures/docker/`; `tests/unit/docker-kit.test.ts` holds the kit's scripts, README and the raw seeder (`bun run seed:raw`) as text.
`bun run live:oxia` drives a built Studio that serves this package against those servers (`tests/live/oxia-live.ts`).
Not carried from Studio's legacy live scripts, which drove the legacy provider's classes in the process: the provider's reads compared with raw client reads, the Node bundle run, the factory build check and the natural-order blind spot read in process; the package's order, walk and replay tests hold each over the captures.

## Known limitations

- Connections are read-only: no write, typed or confirmed.
- Ephemeral records are shown with their session, but no session is made or listed.
- No notifications watch.
- No namespace list and no list of data servers: both are typed.
- Data servers takes exact addresses only, never a wildcard.
- A port-forwarded cluster is read only where each advertised host resolves to a forwarded port on this machine.
- Pulsar's `oxia://` URL is not split on paste.
- A token is pasted, never read from a file.
- No monitoring panel.
- The key order is probed, because no released server reports it.
- The first Keys page discovers folders within a bounded number of rounds, and a deeper or wider tree is narrowed by prefix.
- A 0.16 standalone server needs the version note of The engine.
- Without `--index`, a key stored on several shards under different partition keys is one key in every walk, read on the lowest shard id that listed it.
- Agent mode reads metadata only, and there is no MCP surface.
- `client_identity` is what the writing client reported, which the server does not check.
