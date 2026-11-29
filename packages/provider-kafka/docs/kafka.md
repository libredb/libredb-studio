# Apache Kafka provider package

`@libredb/provider-kafka` is the Apache Kafka provider of LibreDB Studio as a provider package: read-only browsing of topics, consumer groups and brokers, and reading a topic's messages through a JSON read request.
It is built against contract 0.1 of `@libredb/provider-sdk`, and its build writes one ES module, `dist/index.mjs`, the manifest's `runtime.entry`.
Every fact below that the manifest states is the manifest's: `libredb-provider.json` is the source, and this page points to it rather than restating it where it can.

## The engine

The package serves one engine, `kafka`, displayed as Apache Kafka.
The manifest's `compatibility` lists Apache Kafka 4.3.1, tested against the `apache/kafka` image at the digest it pins.
A read sends Fetch v13, which Apache Kafka answers from 3.1 on; a broker that answers no Fetch v13 is refused with a sentence naming the versions it answers.

## Connection

The connection's fields are the manifest's `connection.fields`: `host`, `port`, `saslMechanism`, `user` and `password`, with port 9092 by default.
One bootstrap address is enough: the client learns every broker from the metadata the cluster answers.
The TLS modes are the manifest's `connection.tls.modes`: `disable`, `require`, `verify-system`, `verify-ca` and `verify-full`.
A certificate is verified in every mode but `require`, unless the panel's `rejectUnauthorized` says otherwise.
The SASL mechanisms are PLAIN, SCRAM-SHA-256 and SCRAM-SHA-512, and each requires TLS, since without it the credential or the session travels in the clear.
A user or password without a mechanism, a mechanism without TLS, and a credential SASL cannot carry (a line break or a NUL) are refused before any client is built, with a sentence that never holds the value.
No SSH tunnel is offered, for the reason the manifest's `connection.sshTunnel.refusal` gives: a Kafka client reads from every broker at the address that broker advertises, which one forwarded address does not carry.
No connection string is accepted.
The egress decision is not read: a broker's address is the operator's, as it always was for Kafka.

An open checks the connection's own rules, builds one client, and proves a broker answers the protocol at the address with one forced read of the brokers.
A client built for an open that fails is closed before the failure is thrown, and a close that fails too rides as the open error's `cause`.

## The calls

The manifest's `calls` state what the package offers:

- `console.execute`, which honours the `readOnly` request field and no other: the read request carries its own limit, and the host's page is not applied.
- `objects.tree` and `objects.source`.
- `monitoring.panel`, for the overview and storage panels, the two the manifest's `facets.monitoring` offers.
- `health`.

No cancel, end of scope, transaction, maintenance or pool statistics are offered.

A session opened under a read-only policy is an agent-mode session, whether it is sent statements or not.
Its open answers a refinement that offers no `objects.source` and no `monitoring.panel`, so Studio refuses both before any call.
Every read such a session makes goes through the agent's client, which holds the Metadata and ListOffsets reads alone and withholds a platform's own topics, those whose name starts with `_` or `connect-`: they are dropped from every listing, and a request that names one is refused before anything is sent.
On it, the tree lists topics by name and status and brokers by node id, describes a topic by the offset read's columns, and refuses the consumer groups with the reason they are withheld, which is also their count.
Health answers the brokers' size on disk with the reason it is not read, after one forced read of the brokers.
The editor's read fetches records, so it is refused before anything is sent.
A failure there is worded by its category alone, never by the broker's words, which can name a broker's address.

A session opened to be sent statements under a read-only policy takes every statement as a read-only execute, the agent's read request below.
An estimating plan is refused before anything is sent.

## The read request

The editor text is one JSON object, with the keys `topic`, `partition`, `from` and `limit`:

```json
{ "topic": "orders", "partition": 0, "from": "earliest", "limit": 50 }
```

`from` is `"earliest"`, `"latest"` (the default), `{"offset": n}` with a partition, or `{"timestamp": "<ISO-8601 with a zone>"}`.
An offset past 2^53 is written as a digit string, because a JSON number has lost its precision there; a JSON number past it is refused.
The request reads the same after Studio's Format rewrites it as indented JSON.
`limit` is a whole number from 1 to 500, Kafka's own bound, and 50 by default.
Text that is empty once whitespace is removed is refused before the request is read.

A read is bounded by that limit, by a result budget of 8 MiB of record data and by a cell limit of 65,536 characters for each key, value and headers cell.
Its answer says `pageApplied: false`, and `boundApplied: true` where one of these bounds limited it.
A cut cell and a read the budget stopped each carry a warning naming what was cut.

The `kafkaread` statement language data in the manifest (`statementLanguageData`) states the agent's read request, which reads metadata only.
It is one JSON object of the keys `read`, `topic`, `after` and `limit`, and `read` names one of four reads: `topics`, `brokers`, a topic's `partitions` and a topic's `offsets`.
A request outside those, and one whose limit passes the read-only execute's row budget, is refused before anything is sent.
Its answer is the projection the manifest's `safeguards.metadataOnly` states for its read, never a record's key, value, headers or timestamp, a broker's host and port, a config, a log directory or a consumer group.
An answer past the byte budget is refused rather than cut, and a read the call's signal stops is the time budget's refusal.

## The object model

The manifest's `objects` states three kinds: `topic`, `consumer_group` and `broker`, each with a JSON source and no container.
A topic has the fixed message columns; a consumer group's count is its listing.
A topic listing is one listing capped at 2,000 names, and a count or listing past the cap says so.
A broker is named by its node id with its host and port.

## Errors

Every failure the package answers is the SDK's `providerError` value of its kind, decided by the failure's category alone, never by its text:

| Category | Kind |
|---|---|
| `invalid-config` | `config` |
| `invalid-request`, `unknown-topic`, `unknown-object`, `unreadable-topic`, `offset-out-of-range`, `unsupported-broker`, `protocol` | `query` |
| `authorization`, `authentication` | `authentication` |
| `tls`, `network`, `advertised-unreachable` | `connection` |
| `timeout` | `timeout` |

The error's engine code is the broker's protocol error name, such as `OFFSET_OUT_OF_RANGE`, where the broker gave one.
A runtime error code is never the engine's code.
On an agent-mode session the table does not apply: a timeout is the `time-budget-refusal` kind, an answer past the byte budget the `byte-budget-refusal` kind, and every other failure the `query` kind, in a sentence of its category alone.
Only a refusal made before anything is sent claims not-sent, as the `refused-before-send` kind: the agent's read refused by its reader, by its mode or by the row budget, and the editor's read on an agent-mode session.
Studio answers an open's failure as not sent itself.
Anything that is not a Kafka failure, such as a defect in the package, is thrown as itself.

## Time limits

The client's connect and request timeouts are the time the open has left.
Every call stops at its own signal: it rejects with the timeout kind the moment the signal aborts, or the `time-budget-refusal` kind on an agent-mode session, and calls no client method after it.
The client library cannot withdraw a request already sent, so such a request settles within the client's request timeout and its answer is dropped.

## The build

`node build.mjs --outdir <absolute directory>` builds the package, and Studio's pack step runs it so.
It bundles `src/index.ts` with everything it reaches, the driver `@platformatic/kafka` and the SDK included, so the host installs nothing for it.
Three facts of the driver make the bundle one the pack step, the lock and admission take, each held by `build-steps.mjs` and its test:

1. `@platformatic/wasm-utils` resolves to its bundled entry, which inlines its WebAssembly CRC32C, so the artifact reads no file by URL.
2. A CommonJS `require()` of a Node built-in becomes a static ES import of it, so the bundle needs no `createRequire`.
3. The driver's two optional run-time loads, the native CRC32C and `protobufjs`, are removed from its source by exact text, and a driver upgrade that moves either text fails the build.

The bundle carries the driver's own ajv 8.
Beside the bundle, the build writes `THIRD_PARTY_NOTICES.txt`: each bundled package by name, version and licence, followed by the text of its licence and notice files.
A bundled package under a licence outside the list in `notices.mjs`, or with no licence file, fails the build.

## Tests

The package's tests run from the repository root, one bun process per file, through Studio's test runner:

```sh
bun tests/run-tests.ts packages/provider-kafka/tests/unit/request.test.ts
bun tests/run-tests.ts --jobs=8 packages/provider-kafka/tests
```

The unit tests read recorded answers of the client library against a live broker, listed in `tests/fixtures/kafka/README.md`.
The integration tests serve the package's record through the SDK's memory transport, so every call crosses as the contract's frames and is read by the SDK's own checks.
