# Apache Kafka provider package

`@libredb/provider-kafka` is the Apache Kafka provider of LibreDB Studio as a provider package: read-only browsing of topics, consumer groups and brokers, and reading a topic's messages through a JSON read request.
It is built against contract 0.1 of `@libredb/provider-sdk`, and its build writes one ES module, `dist/index.mjs`, the manifest's `runtime.entry`.
Every fact below that the manifest states is the manifest's: `libredb-provider.json` is the source, and this page points to it rather than restating it where it can.

Apache Kafka is a distributed log: producers append records to the partitions of a topic, and consumers read them back by offset.
What a user browses is what the cluster holds: topics and their partitions, consumer groups and how far behind they are, and brokers and their configs.
The package never produces, commits an offset, joins a group or creates a topic.

## The engine

The package serves one engine, `kafka`, displayed as Apache Kafka.
The manifest's `compatibility` lists Apache Kafka 4.3.1, tested against the `apache/kafka` image at the digest it pins.
It lists Redpanda 26.2.2 as Kafka's relative too, tested against the `redpandadata/redpanda` image at the digest the recorded captures pin, with the four notes of the Redpanda section below.
A read sends Fetch v13, the first version that names a topic by id (KIP-516), which Apache Kafka answers from 3.1 on.
A broker whose Fetch range does not hold version 13 is refused at the first read with a sentence naming its range, such as "This broker answers Fetch versions 0 to 12; a read sends Fetch 13, which Apache Kafka answers from 3.1 on".
The client library's own README states Apache Kafka 3.5.0 to 4.2.0 as its supported range; this package was verified against 4.3.1.

The client library is `@platformatic/kafka`, used fetch-only, chosen by a broker-side measurement before any code was written.
Reading by partition, offset and timestamp through its `listOffsets`, `listOffsetsWithTimestamps` and a fetch registered no consumer group and never created `__consumer_offsets`.
Its `consume()` joins a group and leaves an `Empty` group registered after `close()`, so it is never called.
`@confluentinc/kafka-javascript` was ruled out because its group-free `assign()` is a librdkafka native addon that fails under Bun, and `kafkajs` because it cannot read without joining a group.
All four codecs, gzip, snappy, lz4 and zstd, decode with no native addon: snappy and lz4 come from WebAssembly, gzip and zstd from `node:zlib`.

## Connection

The connection's fields are the manifest's `connection.fields`: `host`, `port`, `saslMechanism`, `user` and `password`, with port 9092 by default.
`saslMechanism` is a field the package declares for itself (`connection.declaredFields`): Studio stores it readable and bound into every sealed value of its record, the `identity` class the manifest's grant gives it, frames it in the provider cache key, and draws it as a select that offers None.
One bootstrap address is enough: the client learns every broker from the metadata the cluster answers.
The form of the host and the port is checked by Studio before every open; a host written in brackets, the URL form of an IPv6 literal, is passed to the client without them.
No connection string is accepted, since a Kafka client takes a bootstrap address and no URI convention is read.
The egress decision is not read: a broker's address is the operator's, as it always was for Kafka.

An open checks the connection's own rules, builds one client, and proves a broker answers the protocol at the address with one forced read of the brokers.
That read is stopped when the open's signal aborts, and the open then fails as a connection failure with `connect-timeout`.
A client built for an open that fails is closed before the failure is thrown, which also stops the retries the client had scheduled, and a close that fails too rides as the open error's `cause`.
A Kafka failure of the client factory itself answers its kind, as every call's does.

### Authentication

| `saslMechanism` | `user` and `password` | What happens |
|---|---|---|
| none | empty | No authentication |
| none | either set | Refused before any client is built, naming the missing mechanism, never a silent drop of the credential |
| `PLAIN`, `SCRAM-SHA-256` or `SCRAM-SHA-512` | set | SASL with that mechanism, over TLS only |
| anything else | set or empty | Refused, naming the three mechanisms and never the value |
| any mechanism | TLS off | Refused before any client is built |

PLAIN sends the password in the clear, and a Kafka credential is usually cluster-wide, so SASL of any mechanism without TLS is refused.
A line break or a NUL in `user` or `password`, which SASL cannot carry, is refused with a sentence that names the field and never holds the value, and nothing is trimmed silently.
A `user` or `password` that is not a string is refused the same way and never coerced: the client's SCRAM step reads the user as a string inside its socket handler, where a number throws, and its PLAIN step joins the credential into text, so `["reader"]` would authenticate as `reader`.
The client's protocol logger prints the first bytes of every request frame when `DEBUG` names it, and a SASL PLAIN frame carries the password, so the adapter mutes that logger when it loads the client.
OAUTHBEARER, GSSAPI and AWS MSK IAM are not offered.

### TLS

The TLS modes are the manifest's `connection.tls.modes`: `disable`, `require`, `verify-system`, `verify-ca` and `verify-full`.
`disable` is plaintext, and SASL is then refused.
`require` encrypts without verifying the certificate, unless `rejectUnauthorized` is set.
The verifying modes check the certificate against the supplied CA or, without one, the runtime's trust store.
The panel's CA, client certificate and client key reach the client as `ca`, `cert` and `key`, and `rejectUnauthorized` defaults to true in every mode but `require`.
The panel is checked whole, whatever its mode, before any of it is read: a mode the list does not name, a certificate that is not a string, or a `rejectUnauthorized` that is not a boolean is refused naming the field and never its value.
A panel with no mode is read as a verifying one.
With TLS on, each broker connection sends its own host as its TLS server name (SNI), which SNI-routed listeners need; no server name is sent for an IP literal, which is no legal server name.
A handshake or verification failure is a connection failure carrying the runtime's error code, and no connection is retried without TLS.
A client certificate the broker refuses reads as a lost connection, not as a TLS failure: under TLS 1.3 a broker refuses a client certificate after the client's half of the handshake, and the client hands the socket's error, which carries the alert, to no caller.
The one exception is the one-off connection of a consumer-protocol group's description, which the package listens to itself, so there the alert's code is reported.

### Where Studio connects next

A Kafka client connects to the addresses the broker advertises in its metadata, and authenticates to each with the connection's SASL credentials.
An advertised address Studio cannot reach after the bootstrap succeeded is the most common Kafka connection failure behind Docker and NAT, and it is a connection failure naming the advertised host and port: "The broker advertised <host>:<port>, which this server cannot reach; the cluster's advertised listeners must be reachable from where Studio runs".

**Accepted limitation: the broker chooses where Studio connects next.**
A Kafka broker's metadata chooses the further hosts Studio connects to, with the connection's SASL credentials, so a hostile or misconfigured broker can direct Studio, with them, to any host and port.
Restricting advertised hosts to the bootstrap host's domain would break legitimate clusters, since managed services advertise per-broker names, so this is stated, not mitigated.
Use TLS with verify-full so credentials reach only hosts whose certificate the configured CA vouches for.

**Accepted limitation: no SSH tunnel.**
A Kafka connection refuses an SSH tunnel, for the same reason: a tunnel forwards one address, and the client reaches every broker at the address that broker advertises, which the tunnel does not carry.
The refusal is the manifest's `connection.sshTunnel.refusal`, which Studio answers before it dials a bastion or opens the package.

**Accepted limitation: the broker chooses how much work a SCRAM exchange takes.**
The Kafka client's SCRAM exchange runs PBKDF2 over the password as many times as the broker's first SCRAM answer asks, checking only the lower bound, while Apache Kafka 4.3.1 stores no credential above 16,384 iterations.
A larger count comes only from a hostile broker or from one in the middle of a connection whose certificate is not verified, as TLS mode `require` leaves it.
Each exchange holds a thread of the runtime's pool for as long as its count takes, measured at about 2.9 million SHA-512 iterations a second under Node 24.14.0 and 3.3 million under Bun 1.4.2, so the largest count the runtime's PBKDF2 accepts takes about 11 to 12 minutes.
The client retries a failed connect once, so a connect asks for the work twice, and the work goes on after the open has timed out and after the client is closed.
Node's pool has four threads unless `UV_THREADPOOL_SIZE` says otherwise, and every file read, DNS lookup and crypto call of the Studio process waits for a free thread: with four such exchanges running under Node, a file read took 4,490 ms instead of 1 ms.
The client offers no hook that runs before that work, so the exposure is stated rather than bounded; TLS `verify-full` keeps it to brokers whose certificate the configured CA vouches for.

**Accepted limitation: the broker chooses how often a connection authenticates again.**
A broker that answers a SASL authentication with a session lifetime (KIP-368) has the Kafka client authenticate again at 80% of it, for as long as the connection is open and with no floor on the lifetime.
On Apache Kafka that lifetime is `connections.max.reauth.ms`, which defaults to 0, no lifetime.
Measured on one connection over five idle seconds with a lifetime of 1 ms: 3,926 re-authentications under Node 24.14.0 and 3,005 under Bun 1.4.2 with PLAIN, 11 to 14% of a core, and 1,559 and 1,609 with SCRAM-SHA-512 at 4,096 iterations, about 60% of a core, where a lifetime of 0 or of one hour made none.
Every connection the package holds carries the connection's SASL options, so a hostile or misconfigured broker can keep that much of the Studio process busy per connection for as long as Studio keeps the session open; closing the session stops its loop.
The client applies the lifetime inside its connection, where the adapter sees an answer's bytes and never its lifetime, so the exposure is stated rather than bounded.

## Read-only by construction

Two checks hold the guarantee, and both are required.
The package's seam guard (`tests/unit/seam-guard.test.ts`) fails the build if `@platformatic/kafka` is loaded anywhere in the package but `src/platformatic-client.ts`, or if the package calls a member of the library's objects outside its allowlist, so `consume`, `commit`, `joinGroup`, a producer, a topic creation or deletion, a config change, an offset reset and a record deletion cannot be written in it.
Every member of the library classes the adapter holds is classified against the installed library as allowed, forbidden or unused, so a client version that adds a member fails the guard until someone classifies it.
The guard is syntactic, and its docblock states the ways code written to hide a load or a call can pass it.
The second check is behavioural: the live checks snapshot the broker before and after their whole run and fail on any difference, and search the broker's log for an automatic topic creation and for the never-joined group id the Consumer is built with, `libredb-studio-never-joined`.

The client's API key set, `KAFKA_READ_APIS` in `src/platformatic-client.ts`, is the editor's write-reach proof the manifest's `safeguards.writePaths` names; `tests/unit/write-reach.test.ts` holds it against the real library driven through every method against a local listener, and against a replayed live capture of every surface on a broker with automatic topic creation on.

The broker's default `auto.create.topics.enable=true` is live: a metadata read of a missing topic with auto-creation allowed created it in the measurement.
So every metadata read passes `autocreateTopics: false` explicitly, and a missing topic answers that it does not exist.
A broker before Apache Kafka 2.8 creates a missing internal topic for any Metadata request that names it, whatever `allowAutoTopicCreation` says, so no request the package sends names one.

### One client per session, and no fetch session

One `Admin`, one `Consumer` and one fetch `ConnectionPool` are built from one options object per session, and nothing else is built later but the one-off connection a consumer-protocol group's description opens and closes in a `finally`.
A read never goes through the client's `Consumer.fetch`, for two measured reasons.
Its READ_COMMITTED filter reads a control batch's first record and an aborted range's end unguarded, inside the socket handler, so some answers throw there and that fetch never settles.
And it keeps one fetch session per broker, which two fetches in flight at once collide on.
So the adapter sends Fetch v13 itself, through the client's exported `fetchV13`, on a connection its pool holds to the leader's advertised address, READ_COMMITTED and sessionless, with no leader epoch fence, so a read across a leader failover is not fenced.
The consumer-protocol group description is the other raw call, ConsumerGroupDescribe (API 69) through the exported `consumerGroupDescribeV0`, because the client has no Admin method for it.
Both depend on exports the client does not document as public API, and the seam guard pins them.
A fetch waits at most 250 ms on the broker for new records, so an empty partition does not hold a request open.

### Answers the client handles in its socket handler

The client handles some answers inside its socket handler, where an exception is uncaught in the process that runs the package.
The adapter keeps every input known to throw there away from the client: it refuses an internal topic and a SASL user that is not a string before the call, and a read's answer never reaches the client's READ_COMMITTED filter.
A malformed answer, which a hostile broker can send, can still throw there on the client's other calls.
The client reports a connection's failure as an `error` event, which is thrown out of the socket handler when no listener hears it, so every connection the package opens keeps an `error` listener for its whole life.
A coordinator whose connection fails once open fails the group description as a connection failure naming the coordinator's host and port and the runtime's error code, or `connection-lost` for a close that carries no error, during the SASL exchange too, so such a close never reads as a refused credential.

## Measurements

Every number below is a constant the code uses, read back by `tests/unit/operator-docs.test.ts`, so a row that disagrees with the code fails.

| Constant | Value | What it bounds |
|---|---|---|
| `KAFKA_READ_ROW_LIMIT` | `500` | The largest `limit` a read request takes, counted across its partitions; the default is 50 |
| `KAFKA_RESULT_BYTE_BUDGET` | `8388608` | Bytes (8 MiB) of record data the rows of a result hold: keys, values, header names and values, after decompression |
| `KAFKA_CELL_LIMIT` | `65536` | Characters (64 Ki) of rendered text in one cell |
| `KAFKA_TOPIC_LIST_CAP` | `2000` | Topic names one listing holds; past it the topic count is a floor |
| `KAFKA_DEFAULT_PORT` | `9092` | The default bootstrap port, the manifest's `connection.defaults.port` |

## The calls

The manifest's `calls` state what the package offers:

- `console.execute`, which honours the `readOnly` request field and no other: the read request carries its own limit, and the host's page is not applied.
- `objects.tree` and `objects.source`.
- `monitoring.panel`, for the overview and storage panels, the two the manifest's `facets.monitoring` offers.
- `health`.

No cancel, end of scope, transaction, maintenance or pool statistics are offered.
A read is bounded by its limit, its budgets and its call's signal, with no server-side evaluation to stop.

A session opened under a read-only policy is an agent-mode session, whether it is sent statements or not.
Its open answers a refinement that offers no `objects.source` and no `monitoring.panel`, so Studio refuses both before any call; the refinement is one frozen value every such open answers.
Every read such a session makes goes through the agent's client, which holds the Metadata and ListOffsets reads alone and withholds a platform's own topics, those whose name starts with `_` or `connect-`: they are dropped from every listing, and a request that names one is refused before anything is sent.
On it, the tree lists topics by name and status and brokers by node id, describes a topic by the offset read's columns, and refuses the consumer groups with the reason they are withheld, which is also their count.
Health answers the brokers' size on disk with the reason it is not read, after one forced read of the brokers.
The editor's read fetches records, so it is refused before anything is sent.
A failure there is worded by its category alone, never by the broker's words, which can name a broker's address.

A session opened to be sent statements under a read-only policy takes every statement as a read-only execute, the agent's read request below.
An estimating plan is refused before anything is sent.

The editor's offers on a topic row, the connection string, the execution UI's facts, the fence aliases (`kafkaread` beside the id), the query dialect, SQL writing and the SQL text reading are the manifest's `editor`, `connection.connectionString`, `sqlWriting` and `sqlText` members: a read request is JSON of its own dialect, no Monaco language is registered for it, and no Profile, Generate Code or Generate Count Query is offered on a topic, whose columns are the fixed shape of a read result.
No EXPLAIN plan is offered, and no maintenance operation.
The manifest's `migrationDdl` declines a schema diff whole, printing "A topic holds messages, not rows with declared columns, so there is no column definition to change."

## The read request

The editor text is one JSON object with a strict schema: an unknown key, a wrong type or a missing required key is refused naming the key, before any request.

```json
{ "topic": "orders", "partition": 0, "from": "earliest", "limit": 50 }
```

| Key | Required | Meaning |
|---|---|---|
| `topic` | Yes | Kafka's legal topic name: 1 to 249 of the characters a-z, A-Z, 0-9, `.`, `_` and `-`, other than `.` and `..` |
| `partition` | No | A whole number from 0 to 2147483647; absent means every partition of the topic |
| `from` | No | Where each partition starts; default `"latest"` |
| `limit` | No | A whole number from 1 to 500, default 50, counted across all partitions; `"limit": null` is a wrong type, never the default |

The `from` forms:

- `"earliest"`: each partition from its earliest offset.
- `"latest"`: the last `limit` messages, each partition starting at the larger of its earliest offset and its latest offset minus `limit`.
- `{"offset": n}`: requires `partition`; `n` is a non-negative whole number, or a digit string, at most 9223372036854775807; an offset written as a JSON number past 2^53 is refused with advice to write it as a digit string, because the parse has already rounded it.
- `{"timestamp": "<ISO-8601 with a zone>"}`: each partition from the first offset whose timestamp is at or after the instant; the instant must carry a zone, name a day its month has, fall at or after 1970-01-01T00:00:00Z, and carry at most three decimals of seconds.

An offset outside the range a read reaches, from the partition's earliest offset to its last stable offset, is refused naming that range.
A partition with no message at or after a timestamp below its last stable offset contributes no rows, and the result carries a warning naming each such partition.
A `partition` the topic does not have is refused naming the partitions the topic has, before any offset is read.
Invalid JSON is refused with the fixed sentence "The read request is not valid JSON", never the parser's message.
Text that is empty once whitespace is removed is refused before the request is read.
The request reads the same after Studio's Format rewrites it as indented JSON: a digit-string offset stays a string.

Where a read starts and ends:

- Every partition a read covers must be named in each offsets answer it uses; a partition an answer leaves out is refused naming the topic, the partition and the answer, before any fetch, and never started from an invented offset.
- A read stops at each partition's last stable offset, the end a read-committed fetch reaches, while a group's lag is measured to the high watermark; on a partition with an open transaction the two ends differ.
- A fetch the broker refuses as out of range, because the partition's log moved after the read began, is refused naming the partition, the offset and the range the partition holds now, read again once; the fetch is never sent again.
- The offsets are read one answer at a time, the earliest, then those at the timestamp, then the latest, so a record written while the read is positioned lies below the end it stops at.
- A transaction's markers and an aborted transaction's records use offsets but are never rows, so a `"latest"` read of a transactional topic can answer fewer than `limit` rows.
- Result order is by timestamp, then partition, then offset, and a producer's CreateTime can go back along the log, so a message a read never fetched, beyond a partition's window, can have a timestamp that would have placed it among the rows.

### The result

One row per record, with the fields `partition`, `offset`, `timestamp`, `key`, `key_encoding`, `value`, `value_encoding` and `headers`, in that order.
`offset` is a decimal string, because offsets are 64-bit; `partition` is a number.
`timestamp` is an ISO-8601 UTC string with millisecond precision: the producer's CreateTime, or on a `LogAppendTime` topic the broker's append time, which the broker writes only into the batch's `maxTimestamp`, so the package reads it from there as the Java client does.
A record whose timestamp is the protocol's no-timestamp value, -1, has a null timestamp.
`headers` is an object from header name to decoded value, each name an own key; a name repeated in one record becomes an array in arrival order.
The headers are one cell under the cell limit, like the key and the value, so a record's headers never answer more than one cell's worth of text, however many it carries.
Reads are read-committed: a COMMIT or ABORT marker is never a row, a record of an aborted transaction is dropped by the Java consumer's rule, and a marker still advances the read past its offset.

### Decoding

Applied in order to the key, to the value and to each header value; the first rule that matches wins:

1. `null` stays `null`.
2. At least 5 bytes whose byte 0 is `0x00` is the Confluent wire format: the cell is `schema id <N>, not decoded`, encoding `confluent`.
3. Valid UTF-8 that parses as a JSON object or array and whose parse shows every value sent: the parsed value, encoding `json`.
4. Other valid UTF-8: the string, encoding `text`.
5. Anything else: base64 of the value's first bytes, written `<base64> (<n> bytes)`, encoding `base64`.

An integer past `Number.MAX_SAFE_INTEGER` is quoted before the parse, so a 64-bit id keeps every digit, as a string.
A document that repeats a member name, or holds a number no double shows as sent, is answered by rule 4 as its text, exactly as sent.
Rule 2 comes before rule 3 because a Confluent-framed payload can itself be valid UTF-8, so a text value that happens to start with `0x00` is labelled `confluent`: a false positive, stated here rather than guessed around.
No Schema Registry is read and no Avro, Protobuf or JSON Schema payload is decoded.
UTF-8 is checked with a fatal decoder, so invalid bytes are never shown as a replacement character.
A value longer than four times the cell limit is judged on its first bytes only.
A cell whose text exceeds the cell limit is cut, never inside a UTF-16 surrogate pair, and the result carries a warning naming how many cells were cut and the limit.

### Bounds

A fetch's `maxBytes` does not bound its answer: the broker always returns the first batch whole.
So the bounds are the package's own, and each sets `boundApplied` when it limits a read; the budget, the cell limit and a fetch that makes no progress also carry a warning naming what was cut.

- The row limit: a partition stops at `limit` of its records or at its end, and the result holds at most `limit` rows across partitions; a limit that leaves records unread is a bound with no warning, because asking for `limit` rows is asking for that cut.
- The result budget counts the record bytes of the rows the result holds, never a row the merge dropped; the first record is always kept, so a read never answers nothing because one record is larger than the budget.
- The partitions are read one after another, in the order the metadata lists them, and the budget stops the whole read, so a `"latest"` read the budget stops can miss the newest rows of the topic; its warning names the offset it stopped before and each later partition left to read.
- A fetch that makes no progress below a partition's end stops that partition rather than spin, and the result names the partition, the offset and its end.
- The cell limit bounds each of a row's three decoded cells.

**Accepted limitation: decompression before any bound.**
The Kafka client decompresses every batch of a fetch response whole, synchronously and with no output cap, before any bound of the package applies, and the broker bounds only the compressed batch.
So one answer can hold its compressed size times the codec's ratio in the Studio process, measured at about 1,029 to 1 for gzip and 32,692 to 1 for zstd, and a hostile broker is bounded by neither, because the client buffers whatever frame length the broker announces.

### The agent's read request

The `kafkaread` statement language data in the manifest (`statementLanguageData`) states the agent's read request, which reads metadata only.
It is one JSON object of the keys `read`, `topic`, `after` and `limit`, each written once, and `read` names one of four reads:

| `read` | Takes | Sends |
|---|---|---|
| `"topics"` | `after` (the last topic name of the answer before), `limit` | Metadata of every topic, then Metadata of the page's topics |
| `"brokers"` | `after` (the last node id), `limit` | one brokers-only Metadata |
| `"partitions"` | `topic`, `after` (the last partition id), `limit` | one Metadata naming the topic |
| `"offsets"` | `topic`, `after`, `limit` | one Metadata naming the topic, then ListOffsets at the earliest and latest sentinels |

`limit` is 1 to 500, default 50, and one past the read-only execute's row budget is refused before anything is sent.
`after` is compared against what the broker answered and is never sent.
Any other key, any other `read`, a key written twice, an internal topic, a platform's own topic and text that is not one JSON object are refused before anything is sent, each in agent mode's own sentence followed by the list of reads, and no refusal quotes what the request wrote.
Its answer is the projection the manifest's `safeguards.metadataOnly` states for its read, never a record's key, value, headers or timestamp, a broker's host and port, a config, a log directory or a consumer group.
An offset span is how far a partition's offsets reach, not how many records it holds.
A cell that does not fit its column withholds the whole answer, naming the column and never the value, and an answer past the byte budget is refused rather than cut.
A failure is worded by its category alone: a missing topic says nothing was created, an authorization refusal, an unreachable broker and an unreadable answer each have their sentence, and a read the call's signal stops is the time budget's refusal.

## The object model

The manifest's `objects` states three kinds: `topic`, `consumer_group` and `broker`, each with a JSON source and no container, since one connection is one cluster.

| Kind | Path | Row name | Columns | `status` |
|---|---|---|---|---|
| `topic` | `[topic]` | the topic name | the fixed read result fields | `offline` if any partition has no leader, else `under-replicated` if any partition's in-sync replicas are fewer than its replicas |
| `consumer_group` | `[groupId]` | the group id | none | never |
| `broker` | `[nodeId]` | `<nodeId> <host>:<port>` | none | never |

Partitions are not a kind: they live in the topic's source, and a partition worth acting on surfaces as the topic's status.
Lag is not a status, since any threshold would be the product's invention, so lag lives in the group's source.
Internal topics (`__consumer_offsets`, `__transaction_state`, `__share_group_state`) are neither listed nor readable, left out by name even where a broker lists one as an ordinary topic, and a read, a description or a source that names one is refused by that name before any request names it.
A partition with no leader is answered by Kafka with an error the adapter reads through: the tree lists the topic `offline`, the counts, the overview, health and storage keep working, a read of that topic is refused naming the leaderless partitions, and its source shows its partitions without offsets and says why.
The Brokers folder lists the live brokers only, because the Metadata answer names no broker that is down, and marks no controller.

A topic's columns are fixed, because they are the shape of a read result and not a schema the broker holds; `timestamp`, `key` and `value` are nullable.
A topic listing is one listing capped at `KAFKA_TOPIC_LIST_CAP` names, and a count or listing past the cap says so; the listing holds the first names in name order.
A topic row carries no row count: an offset span is not a message count, because compaction, transaction markers and retention leave gaps.
Listings are filtered by the principal's Describe ACL: a principal with no ACL gets an empty topic listing and an empty group listing with no error, indistinguishable from an empty cluster.

### Consumer groups and lag

Groups are listed with both types, classic and the Kafka 4 `consumer` protocol (KIP-848), because a listing with no type filter omits KIP-848 groups.
The listing keeps consumer groups only, by the rule `kafka-consumer-groups.sh --list` applies, so Kafka Connect's and Schema Registry's classic groups are not listed.
A classic group is described by `describeGroups`, and a `consumer` group by ConsumerGroupDescribe, because `describeGroups` reports a KIP-848 group as `Dead`.
A group's existence is decided by the listing.
Lag per partition is the high watermark minus the committed offset, the log end `kafka-consumer-groups.sh --describe` measures against, for every partition of each topic the group has committed on or is assigned.
A partition with no committed offset shows lag as `null` with the note "no committed offset", never 0, and a topic whose latest offsets cannot be read keeps its rows with no latest offset and the reason.
A classic group with a member whose subscription or assignment the client cannot decode is refused its whole description, naming the group, because the client then answers only the members before that one and the list would read as complete.

### Sources

Every source is JSON, rendered, complete.
Server text is data: a config value, a header value or a group member's client id is shown exactly as the broker sent it.

| Kind | Reads | Parts |
|---|---|---|
| `topic` | the topic's metadata, its earliest offsets and high watermarks, and its configs | Partitions, with each partition's leader, replicas, in-sync and offline replicas, earliest and latest offsets and offset span; configs that differ from the default |
| `consumer_group` | the listing entry, the description, the committed offsets and the high watermarks | The group, with its members; committed offsets and lag |
| `broker` | the broker's configs | Every config, an entry the broker marks sensitive shown as "redacted by the broker" |

A part whose own read the broker refuses is that refusal, and the parts that were read are kept: a refusal and an absence are different answers.
A refusal of the read that decides the object exists still fails the source, and so does any failure that is not a refusal.
No kind accepts a row write or a source edit.

## Monitoring and health

Each panel reads the Kafka protocol only, and a panel that cannot give an honest number is not offered.

| Call | Reads | Notes |
|---|---|---|
| health | a forced read of the brokers, then the log directories | `databaseSize` is the log-directory sum, the cache hit ratio "N/A" |
| the overview panel | the forced broker read, the topic listing, the configs of the lowest listed node id, and the log directories | the topic count excludes internal topics; `maxConnections` is that broker's `max.connections`, 0 ("no limit published") when withheld or refused; the size is labelled "on disk, all replicas, internal topics excluded"; version and uptime are "N/A", since the protocol reports neither |
| the storage panel | the log directories | one row per broker and log directory, with a usage percentage where the broker reports its totals |

A principal without Describe on the cluster is refused the log directories, and one without DescribeConfigs on the cluster the broker configs, and each refusal degrades only its own figure; any other failure, and a refusal of any other read, still fails the panel.
A broker with a failed log directory answers DescribeLogDirs with `KAFKA_STORAGE_ERROR`, and the overview, health and storage fail with it, while the rest of the object surface keeps working.

## Errors

Every failure the package answers is the SDK's `providerError` value of its kind, decided by the failure's category alone, never by its text:

| Category | Kind |
|---|---|
| `invalid-config` | `config` |
| `invalid-request`, `unknown-topic`, `unknown-object`, `unreadable-topic`, `offset-out-of-range`, `unsupported-broker`, `protocol` | `query` |
| `authorization`, `authentication` | `authentication` |
| `tls`, `network`, `advertised-unreachable` | `connection` |
| `timeout` | `timeout` |

| Condition | Kind |
|---|---|
| a port, credential, SASL mechanism or TLS setting, SASL without TLS, a credential with no mechanism | `config`, never echoing a value |
| empty editor text, a read request that is invalid JSON or breaks its schema, a partition the topic does not have | `query` |
| an unknown topic, an internal topic, a leaderless partition, an offset outside the range | `query` |
| a classic group whose member the client cannot decode | `query` naming the group |
| a broker whose Fetch range does not hold version 13 | `query` naming the broker's range |
| leadership that moved during a read, after one retry against the leader read again | `query`: run it again |
| an answer the client's parser cannot read, such as a batch that will not decompress | `query` naming the parser's code |
| `TOPIC_AUTHORIZATION_FAILED`, `GROUP_AUTHORIZATION_FAILED`, `CLUSTER_AUTHORIZATION_FAILED`, a failed SASL authentication | `authentication`, never a credential |
| a TLS handshake or verification failure, a bootstrap address that refuses, closes or does not answer, an advertised address Studio cannot reach, a coordinator connection that fails once open | `connection`, carrying the runtime's code, `connect-timeout` or `connection-lost` |
| a request the broker accepted and did not answer in time, a call its signal stopped | `timeout` |
| any other protocol error | `query` naming the protocol error name |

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

## Agent mode and MCP

Agent mode and MCP's statement tool, `run_kafka_read`, the manifest's `statementLanguageData.agent.mcp.tool`, reach the package through a read-only session, so every rule of the agent's read request and of an agent-mode session holds for both, and nothing is added or relaxed for MCP.
The boundary is a structural closed table: the agent's client holds the Metadata request, sent with auto-creation off, and the ListOffsets request at the earliest and latest sentinels alone, so no fetch, produce, topic or config change, record deletion, offset commit, group, config, log-directory or ACL read, and no timestamp lookup can be sent.
A Describe ACL is not that boundary, so no credential is required of the agent: measured on 4.3.1, a principal holding Describe alone is refused a produce, a fetch and every change, but answered a ListOffsets at the max-timestamp sentinel and by timestamp, which only the closed table keeps off the agent's path.

What an MCP client may see is decided twice.
The broker decides first: a listing and a read reach only the topics the seed's login may Describe, and a read of a topic the login may not describe answers the same sentence as one of a topic that does not exist.
The package decides second, whatever the login may describe: the metadata-only projection, which never fetches a record and never answers a broker's host and port, and the withholding of Kafka's internal topics and a platform's own topics.
Measured on 4.3.1 as a super user, neither `run_kafka_read`'s listing nor `inspect_schema`'s listed `_schemas`, `_confluent-metrics`, `connect-configs`, `connect-offsets`, `connect-status` or `__consumer_offsets`, while an editor's session listed every platform topic, and no answer held a seeded record key or value, a broker address, the consumer group's id or a platform topic's name.
A Kafka seed needs no least-privilege principal, since the agent's client can send no write whatever the login may do; what MCP lists is every topic the login may Describe, so opt in a login that holds Describe on the topics meant to be listed and nothing on the rest.
A deadline ends the wait, not the work: measured with the broker paused, a read at the least `timeout_ms` of 500 was answered as the timeout after 502 ms, and the broker answered the next call once it resumed.

## Redpanda

Redpanda v26.2.2 answered every surface, with data wherever Kafka held data, and the broker's state was unchanged by the live run, measured on 2026-09-25 and again on 2026-09-27.
The manifest's `compatibility` lists Redpanda 26.2.2 as Kafka's relative, with four notes, which the connection dialog shows beside it.
Four things read differently from Kafka there.
Max connections reads 0, no limit published, because Redpanda's DescribeConfigs answer for a broker holds no `max.connections`.
That answer holds nine entries where Kafka 4.3.1's holds 340, so a broker's source is short.
The storage panel shows no usage percentage, because its DescribeLogDirs answer carries no total or usable bytes.
Every group reads as classic: Redpanda answers ListGroups up to v4, which carries no group type, and has no KIP-848 protocol.
Redpanda closes the connection on a ConsumerGroupDescribe it does not offer, which reads as a lost connection.
Nothing was measured on Redpanda Cloud.

## Known limitations

- The broker chooses further hosts, with the connection's credentials, and a Kafka connection takes no SSH tunnel.
- The client decompresses a whole answer before any bound applies.
- The broker chooses how much work a SCRAM exchange takes, and how often a connection authenticates again.
- A malformed answer can throw inside the client's socket handler, uncaught in the process that runs the package.
- A read the budget stops answers older rows than the newest that would fit.
- A principal with no Describe ACL sees an empty cluster, with no error to tell it apart.
- No OAUTHBEARER, GSSAPI or AWS MSK IAM, and no Schema Registry decoding.
- No live tail, no streaming results and no push subscriptions, and no ksqlDB or SQL over Kafka.
- Agent mode and MCP read metadata only and send no fetch.
- A client certificate the broker refuses reads as a lost connection, except on a consumer-protocol group description's own connection.
- A broker with a failed log directory fails the overview, health and storage panels.

## The build

`node build.mjs --outdir <absolute directory>` builds the package, and Studio's pack step runs it so.
It bundles `src/index.ts` with everything it reaches, the driver `@platformatic/kafka` and the SDK included, so the host installs nothing for it.
Four facts of the driver make the bundle one the pack step, the lock and admission take, each held by `build-steps.mjs` and its test:

1. `@platformatic/wasm-utils` resolves to its bundled entry, which inlines its WebAssembly CRC32C, so the artifact reads no file by URL.
2. A CommonJS `require()` of a Node built-in becomes a static ES import of it, so the bundle needs no `createRequire`.
3. The driver's two optional run-time loads, the native CRC32C and `protobufjs`, are removed from its source by exact text, and a driver upgrade that moves either text fails the build.
4. The driver's own run-time loads of its protocol codecs, of ajv and of mnemonist are made ones the bundle holds: each codec's dynamic import becomes a static import and the codecs' `require()` is removed, and the `createRequire` of ajv and mnemonist is removed so esbuild bundles both; a driver upgrade that changes any of these texts fails the build.

The bundle carries the driver's own ajv 8, so no installation can leave the client an ajv it cannot load.
Beside the bundle, the build writes `THIRD_PARTY_NOTICES.txt`: each bundled package by name, version and licence, followed by the text of its licence and notice files.
A bundled package under a licence outside the list in `notices.mjs`, or with no licence file, fails the build.

## Tests

The package's tests run from the repository root, one bun process per file, through Studio's test runner:

```sh
bun tests/run-tests.ts packages/provider-kafka/tests/unit/request.test.ts
bun tests/run-tests.ts --jobs=8 packages/provider-kafka/tests
```

The unit tests read recorded answers of the client library against a live broker, listed in `tests/fixtures/kafka/README.md`.
`tests/unit/provider.test.ts` holds the record's rules at the client seam over a fake client, every failure category met at every step of every call.
The integration tests serve the package's record through the SDK's memory transport, so every call crosses as the contract's frames and is read by the SDK's own checks.
TLS certificates are generated with `openssl` at test time and never committed, and the TLS tests need `node` on the path.

### The live checks

Two checks drive a built Studio that serves this package, over HTTP and MCP, against the compose broker, and the test runner never collects them:

```sh
bun run live:read-only    # the editor's surfaces through Studio's routes
bun run live:mcp-read     # the agent's path through Studio's MCP endpoint
```

Each runs from the package directory, states its hand setup and every environment variable it needs in its docblock, and refuses to start without them.
The read-only check snapshots the broker with its own tools before and after the run and fails on any line that differs; its flags reach the three-node cluster with a node stopped, the TLS and SCRAM broker as a principal with no ACL, and a node with a failed log directory.
The fixtures are the compose services `kafka` (port 9092), `kafka-cluster` (ports 9192 to 9194) and `kafka-auth` (port 19094).

Measured with the legacy in-process check on 2026-10-26 with `@platformatic/kafka` 2.14.0: every check passed on `kafka`, `kafka-cluster` and `kafka-auth`, eight of eight with the failover, and every snapshot after a run equalled the one before it.
Measured again on 2026-12-11 with `@platformatic/kafka` 2.21.0 against a built Studio: 43 of 43 checks passed on `kafka`, and 59 of 59 with `--tripwire`; the cluster, failover, auth and failed log directory runs were not repeated for this bump.
On 2026-09-25 in a browser, `{"topic":"big","from":"earliest","limit":1}` answered one row whose value was cut at the cell limit, and a read of 500 rows of about 2 KB each answered in 966,938 bytes and rendered in 67 ms, so the result budget and the cell limit keep their values.
On the three-node cluster each partition of `orders` is read from its own leader; with node 3 stopped, `orders` reads as `under-replicated`, every partition still reads, and after the restart the broker's state equalled its state before the stop.
`offline` was reached on a single node with two log directories whose second was made unreadable: the topic lists as `offline`, its source shows its partitions with no offsets, a read of it is refused naming the leaderless partitions, and a read of a healthy topic still answers.
