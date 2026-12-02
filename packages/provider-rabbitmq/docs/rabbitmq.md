# RabbitMQ provider package

`@libredb/provider-rabbitmq` is the RabbitMQ provider of LibreDB Studio as a provider package: read-only access to a RabbitMQ broker, its virtual hosts, streams, queues and exchanges in the tree from the management HTTP API, a bounded read of a stream's messages over AMQP 0-9-1, the overview panel, Test Connection's broker cautions, and the agent's metadata-only stream read.
It is built against contract 0.1 of `@libredb/provider-sdk`, and its build writes one ES module, `dist/index.mjs`, the manifest's `runtime.entry`.
Every fact below that the manifest states is the manifest's: `libredb-provider.json` is the source, and this page points to it rather than restating it where it can.

It writes nothing: it never takes a message from a queue, publishes, declares, binds, purges or deletes, and it has no maintenance operation, object edit or transaction.
It reads streams only, because reading a classic or quorum queue removes its messages.
It sends a password without TLS only to this machine, or where the connection's "Send the password without TLS" box says so.

## The engine

The package serves one engine, `rabbitmq`, displayed as RabbitMQ.
The manifest's `compatibility` names RabbitMQ 4.3.6 and 4.2.9, each at the image digest the fixture brokers pin (`tests/fixtures/docker/README.md`); an open refuses a broker below 4.2, naming its version (`src/limits.ts`, `RABBITMQ_MIN_VERSION`).

| RabbitMQ | Studio |
|---|---|
| A broker or a cluster node | One connection |
| A virtual host | A container, one level; `/` is the agent walk's default where the account lists it |
| A stream | A row of Streams, role `relation`, with nine fixed columns, readable |
| A classic or quorum queue | A row of Queues, role `config`: its detail and counts, never read |
| An exchange | A row of Exchanges, role `config`: its detail and bindings |
| A stream message | One row of a read's result |

The package has no run-time dependency: the management API is read through the SDK's text transport (`@libredb/provider-sdk/net`), with GET alone, and stream messages through the package's own AMQP 0-9-1 client (`src/amqp/`).

## Connection

The connection's fields are the manifest's `connection.fields` and its own declared field, the AMQP port: Host, Management port (15672 by default), AMQP port, Path prefix, the user and password, and the "Send the password without TLS" box.
The labels, hints and rules the dialog draws are the manifest's `connection.dialog` and `connection.fieldRules`.

- Username and Password are required: their field rules state the sentence a blank one is refused with, so the dialog and a seed file's load refuse it before anything is sent, Studio refuses a blank password before the provider is built, and the provider refuses either at connect as the last guard.
- A connection that sets the agent credential pair needs its own Username and Password too, though agent mode and MCP read as the agent: the dialog refuses to save it without them, and a seed entry without them fails the whole seed file at load.
- Host takes a host name or a pasted `https://` management address; a path goes in Path prefix, and an `amqp://` URL is not taken.
- AMQP port takes 1 to 65535, or nothing: a connection with no AMQP port browses only, and its open answers the manifest's one caution, `amqp-port-empty`.
- Path prefix is the path the management API is served under, for `management.path_prefix` or a reverse proxy location.
- Database, Namespaces and a TLS server name are refused by Studio before the package is called, each by the manifest's own sentence (`connection.refused`): virtual hosts are discovered, and the certificate is always checked against Host.
- The manifest's `connection.credentialWarnings` state the warning the dialog shows for the `guest` pair, RabbitMQ's default administrator, which the official image accepts from any host.

Use a user tagged `management` with read permission on the streams it should read and no configure or write permission; a read permission in RabbitMQ also grants a take and a purge, so no permission set is the boundary, and Test Connection names the classic or quorum queues the user can read.

### TLS

One setting serves both endpoints: `disable` is `http` and `amqp`, and every other mode `https` and `amqps` with the shared panel's mode, CA and client certificate (`ctx.tls`), never retried without TLS.
A password crosses no network without TLS unless the host is this machine or the box is ticked, and anything else is refused before any socket opens, in the package's own words (`src/plaintext.ts`, `PLAINTEXT_REFUSAL` in `src/errors.ts`).

### SSH tunnel

Not offered: a tunnel carries one port, and the management API and AMQP use two, so the manifest's `connection.sshTunnel` refuses one.

### Where Studio connects

Every management request goes to Host and the Management port under Path prefix, and every read to Host and the AMQP port; no other address a broker names is dialled.
Every socket dials through the call's egress service (`src/egress.ts`, `src/amqp/dial.ts`), a call without the service dials nothing, and a refusal the service raises reaches Studio unchanged.

## The calls

### Console execute and cancel

The editor text is one read request, one JSON object with the keys `vhost`, `stream`, `from` and `limit`, and no other, each written once (`src/request.ts`):

```json
{"vhost": "/", "stream": "orders", "from": "last", "limit": 50}
```

- `vhost` and `stream` are strings of 1 to 255 bytes, without NUL, and not `.` or `..`.
- `from`, by default `"last"`, is `"first"`, `"last"`, `"next"`, `{"offset": n}`, `{"timestamp": "<ISO-8601 with a zone>"}` or `{"age": "<n><unit>"}`; a timestamp or age start uses the time the broker stored the messages.
- `limit` is 1 to 500, by default 50.

Before any frame the management API's type check refuses anything but a stream, and the consume always carries `x-stream-offset`, which the broker refuses with 406 on a classic or quorum queue.
A row's nine columns are `offset`, `timestamp`, `exchange`, `routing_key`, `headers`, `properties`, `payload`, `payload_encoding` and `payload_bytes` (`src/results.ts`), rendered by `src/render.ts`: a payload is parsed JSON, text or base64, a header table is shown to depth 8, and a body is kept up to 262,144 bytes with `payload_bytes` its full size.
A result is kept up to 8 MiB and one read transfers at most 64 MiB; a read that stops before its limit for any other reason than reaching it says why in one warning, and no message within 1 s is said not to be proof of the stream's end.
On RabbitMQ 4.2.x and 4.3.0 to 4.3.6 a message the broker cannot convert to AMQP 0-9-1 ends the read with 541 INTERNAL_ERROR, and the read names the request that steps past it.

`console.execute` honours `readOnly`.
A read's time is the call's time left, at most 30 s, and every GET and read of the call is bounded by it (`src/provider.ts`, `callTimeMs`); a sentence that names it rounds it up to whole seconds.
A session reads one stream at a time, and the process at most four, with a queue of 16; the management API takes four requests a session and sixteen in all (`src/limits.ts`, `src/limiter.ts`).
A running read can be cancelled by its run id, which closes its connection and answers the rows read so far with the cancel warning.

### The tree, the Source tab, the tree click and Generate Read Request

Containers are `GET /api/vhosts`.
Each folder is one page of 500 names: Streams in the broker's byte order, Queues keeping the classic and quorum rows, and Exchanges with the default exchange shown as "(AMQP default)"; a full folder is badged as a sample, and a folder the user may not read counts as unavailable (`src/objects.ts`).
An object's Source tab holds its arguments, bindings and policies (`src/source.ts`).
A stream click runs "Read Last Chunk" and Generate Read Request writes a read from `"first"`, each from the dialect's template in the manifest (`editor.dialect.generators`) through Studio's template writer.

### Monitoring and health

Health is one GET of the broker's version (`src/monitoring.ts`).
The one panel the manifest offers (`facets.monitoring`) is the overview: that GET with the management version and the alarm check; no other panel is offered, since RabbitMQ has no query log and Studio does not list broker connections, which name other users and client addresses.

### Test Connection

The open signs in and reads the version, two GETs and no AMQP connection.
Test Connection's check adds cautions, never errors (`src/access-check.ts`): an active resource alarm, a user with permissions on no virtual host, and the classic or quorum queues the user can read, the last only on a broker with the rabbitmq_stream_management plugin.
The AMQP port is checked on the first read, not by Test Connection.

## Errors

A failure leaves through one boundary (`src/errors.ts`): a refused sign-in and a user who may not use the management API are the authentication kind, a missing virtual host, queue or stream and a refused read are query failures, a TLS failure and an endpoint that refused or never answered are connection failures, and a deadline is a timeout.
No sentence quotes a broker value but an object name, and a password is never written into one.

## Agent mode and MCP

Agent mode and MCP's `run_rabbitmq_read` read a stream through one boundary, held by the package: the structural closed table, since no account can be the boundary.
The AMQP client has no encoder for a take, publish, reject, nack, recover, purge, declare, transaction or confirm (`src/amqp/codec.ts`, `ENCODERS`, held by `tests/unit/seam-guard.test.ts`), the management client sends GET only, the type check refuses anything but a stream before any frame, and the consume's `x-stream-offset` is the 406 backstop for a queue declared under a stream's name after the check.

The request language is `rabbitread`, stated as data in the manifest's `statementLanguageData`: one read request of the editor's own shape, read by the function table's reader (`src/language.ts`, over `src/agent-statement.ts`), each refusal answered by the code of the rule that refused it with the sentence the manifest declares, and every text the agent and the MCP tool show is the manifest's.
A request whose limit passes the row budget is refused before anything is sent, since an answer is never cut, and an estimating plan is refused.

Every answer is projected through the manifest's `safeguards.metadataOnly`: each message answers its `offset` and its `body_bytes` alone, built from the read loop's raw messages (`src/agent-metadata-read.ts`), so no body, header, property or routing key reaches a model.
A read that stops at its limit or finds no message for 1 s answers; every other stop refuses the answer rather than cutting it.
A session opened for agent mode answers only the agent's metadata reads: its streams' columns are `offset` and `body_bytes`, and the editor's read and an object's Source are refused on it.

The captures under `tests/fixtures/4.3.6/agent-boundary/` and `tests/fixtures/4.2.9/agent-boundary/` hold what digest-pinned brokers did with every call the closed table never sends, sent raw as a read-only user, and `tests/fixtures/4.3.6/mcp-boundary/` what `run_rabbitmq_read` answered a narrow and a broad user; `tests/fixtures/README.md` says how they were recorded.

## The build

`node build.mjs --outdir <absolute directory>` bundles `src/index.ts`, the SDK included, into `dist/index.mjs` with esbuild, and writes `THIRD_PARTY_NOTICES.txt` beside it.
The bundle includes nothing from under `node_modules`, and the build refuses one that would.

## Tests

`tests/unit` holds the package's modules, the manifest and the language data, and `tests/integration` drives the record against the captures of `tests/fixtures/` and the built bundle under Node.
The captures are frozen evidence: `tests/fixtures/README.md` names the writers that took them, which left with Studio's legacy provider, and each recording kit beside a boundary capture starts its broker and records nothing.
`tests/live/rabbitmq-live.ts` and `tests/live/rabbitmq-mcp-read.ts` drive a built Studio that serves this package over its HTTP routes and its MCP endpoint against a seeded broker, comparing each answer with the seed and the broker's own take counters before and after; their docblocks name the setup, and what of Studio's legacy live scripts they do not carry.
`tests/live/rabbitmq-seed.ts` seeds a broker, and the brokers are the services of Studio's `database-compose.yml` that `tests/fixtures/docker/README.md` describes.
