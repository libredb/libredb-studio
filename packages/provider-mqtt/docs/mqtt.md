# MQTT provider package

`@libredb/provider-mqtt` is the MQTT provider of LibreDB Studio as a provider package: read-only browsing of a broker's topic tree in the Keys panel, a topic's last message in its Source tab, and the agent's metadata-only reads of a window or one topic.
It is built against contract 0.1 of `@libredb/provider-sdk`, and its build writes one ES module, `dist/index.mjs`, the manifest's `runtime.entry`.
Every fact below that the manifest states is the manifest's: `libredb-provider.json` is the source, and this page points to it rather than restating it where it can.

MQTT is a publish and subscribe protocol: a client subscribes to a topic filter and the broker delivers the messages published on the topics it matches, and a retained message on a topic is delivered to each new subscription.
**MQTT has no command that lists topics.**
A client learns a topic exists only by subscribing to a filter and waiting for a message on it, so a topic nobody published to during a read is indistinguishable from a topic that does not exist.
The package never publishes, never registers a Will and never keeps a session on the broker.

## The engine

The package serves one engine, `mqtt`, displayed as MQTT, over MQTT 5.0 alone.
The CONNECT declares version 5, so a broker that does not speak 5.0 refuses the handshake: a 5.0 broker refusing the version answers 0x84, and a 3.1.1 broker answers the older CONNACK's return code 1, and Studio names both.
The manifest's `compatibility` lists Eclipse Mosquitto 2.1.2 and EMQX 5.8.9, each tested against the image at the digest the recorded runs pin (`tests/fixtures/mqtt/mosquitto-2.1.2/*/run.sh`), with EMQX's note on its default filter.
The four recorded captures the integration test replays also hold HiveMQ CE and NanoMQ.

The wire is the package's own: an encoder of five packets (CONNECT, SUBSCRIBE, UNSUBSCRIBE, PINGREQ and DISCONNECT), a valve that checks every outbound byte again before it reaches the socket, and `mqtt-packet`'s parser alone for what the broker sends.
`mqtt-packet` is loaded through `mqtt-packet/parser.js`, which reaches no writer module, and the build refuses a bundle that carries the package's root or either writer module.

## Connection

The connection's fields are the manifest's `connection.fields`: `host`, `port`, `user`, `password`, `database` and `allowInsecureAuth`, with port 1883 by default.
The `database` field carries the discovery topic filter, trimmed where it is read; empty means `#`, which never matches a topic under a `$` root.
No connection string is accepted: host and port say everything a `mqtt://` URI would.
A field of the wrong type is refused by name, never coerced, and a broker address, user name or password longer than an MQTT string can carry (65,535 bytes) is refused before any socket.

Each session's client id is `libredb-` and 16 random hex digits, so a session never takes over a live client's id.
Every CONNECT writes Clean Start with a Session Expiry Interval of zero and no Will, so nothing is left behind for the broker to queue.

### TLS

`disable` is plain TCP and every other SSL mode is TLS.
`require` encrypts and checks no certificate, since a self-hosted broker ordinarily presents a self-signed one; every `verify-` mode checks it, and the connection's own `rejectUnauthorized` overrides the mode's default either way.
The CA certificate, client certificate and private key boxes reach the TLS dial as `ca`, `cert` and `key`, and an empty box is not sent.
A broker addressed by an IP literal is sent no server name and verified against its IP SAN; a host name is sent as typed.

### Credentials in the clear

A password over no TLS to a host that is not this machine is refused before any socket, unless an SSH tunnel carries the connection or the reader ticked "Send the password without TLS", the `allowInsecureAuth` field.
The refusal never repeats the host, and names the box that allows it.

### SSH tunnel

The manifest offers the SSH tunnel.
Studio opens the tunnel before it opens the session, hands the package the tunnel's local end as the connection's `host` and `port`, and hands the far end as `tunnelFarEnd`.
The package dials the local end and checks the broker's certificate against the far end's host, since the certificate belongs to the broker and not to the forward.
Whether a tunnel carries the connection is read from the far end alone.

### Where Studio connects

Every read is a fresh socket, and every socket is dialled through the call's egress service: the package asks `ctx.socketEgress.lookup(host)` for the lookup of the host it dials, exactly as it dials it, and hands the socket that lookup.
A refusal the service raises, for a literal address before any socket or for a resolved address through the lookup, reaches Studio unchanged.
A name no resolver answers is a broker that could not be reached, answered as any other transport failure.
A call that carries no egress service dials nothing and is refused by the package's own sentence.
Through an SSH tunnel the rule is checked against the local forward the socket dials, and the far end is resolved by the SSH server.

## Read-only by construction

The package has no code that can write to a broker, so the manifest states every write path `absent`, and the editor's proof is `guardOutboundPacket` in `src/valve.ts`.
The encoder has no function that writes a PUBLISH, CONNECT takes no Will parameter, and the valve refuses any other outbound packet type on the bytes.
A subscription asks for QoS 0 at most, and a filter beginning with `$share/`, `$queue/` or `$exclusive/` is refused before SUBSCRIBE, since a shared or exclusive subscription takes messages away from the devices subscribed beside Studio.

## Measurements

Every number below is a constant the code uses, read back by `tests/unit/operator-docs.test.ts`, so a row that disagrees with the code fails.

| Constant | Value | What it bounds |
|---|---|---|
| `MQTT_DEFAULT_PORT` | `1883` | The default port, the manifest's `connection.defaults.port` |
| `MQTT_READ_BUDGET_MS` | `3000` | Milliseconds one read listens, from when the connection was ready |
| `MQTT_READ_BUDGET_MESSAGES` | `50000` | Messages one read takes before it ends on its own budget |
| `MQTT_READ_BUDGET_BYTES` | `33554432` | Bytes (32 MiB) one read takes before it ends on its own budget |
| `MQTT_CONNECT_TIMEOUT_MS` | `10000` | Milliseconds the dial and the handshake are given |
| `MQTT_MAX_INBOUND_BYTES` | `8388608` | Bytes (8 MiB) of the largest packet taken off the wire; a larger one is skipped by byte count and reported as a loss |
| `MQTT_MAX_STRING_BYTES` | `65535` | Bytes of an MQTT string: the broker address, the user name, the password and a topic |
| `MQTT_KEY_SCAN_DEFAULT_COUNT` | `1000` | Topics a Keys panel page holds where the reader names no count, the key scan's `defaultCount` |
| `MQTT_KEY_SCAN_MAX_COUNT` | `10000` | The most topics a page may ask for, the key scan's `maxCount` |
| `MQTT_AGENT_MIN_STATEMENT_MS` | `4000` | The least time an agent read is admitted with: the window and the shortest dial |

## The calls

The manifest's `calls` state what the package offers:

- `objects.keyScan`, the Keys panel's walk, under the object model's `keyScan` shape: a decimal cursor, a prefix pattern on `/`, and no total.
- `objects.source`, a topic's last message.
- `monitoring.panel`, for the overview panel, the one the manifest's `facets.monitoring` offers.
- `console.execute`, which honours the `readOnly` request field alone and serves the read-only statement session alone, for the agent's reads.
- `health`.

No object tree is offered: the object model's one kind, `topic`, is enumerated by the key browser, and a broker publishes no listing and no count.
No cancel, end of scope, transaction, maintenance or pool statistics are offered.
A statement sent to the editor is refused by Studio before any open, since the execute serves the read-only statement session alone.
Should a host still send one to an editor session, the package refuses it with the sentence that MQTT has no query language and no command that lists topics.
The manifest's `editor.dialect.generators` is null, so Studio's code generation answers its own sentence that the dialect writes nothing, and the manifest's `presentation` states the labels, icon and colour Studio drew for MQTT before it moved into this package.

### The Keys panel

The open is one read: the session subscribes once to the connection's filter, collects what the broker delivers until one of the read's own budgets ends it, and keeps it.
That read is both the connection test and the tree the Keys panel draws, so opening a connection costs one read.
A first page asked for again with the pattern served last is a refresh: it reads the broker again and replaces the tree, its row types and the sentence that explains it.
A first page with a different pattern narrows the read held and opens no connection.
Two reads are never merged into one tree.

Every page answers the cursor `"0"`, the end of the walk, and a total of 0.
A topic left off the page by its count is counted in `skipped`, with the remedy of a narrower filter.
Every page carries its read's outcome: `incomplete` where the package can prove the read short, `unknown` otherwise, why it stopped, and each loss it can prove; never `complete`.

A row's type cell is the server's Message Expiry Interval where the message carried one, and `retained` otherwise; age is never shown, since the wire does not carry it.

**Accepted limitation: the Keys panel cannot ask for a second page.**
MQTT has no cursor to resume from, and two reads merged would draw a tree that never existed on the broker at any instant, so a topic past the page's count is reported as skipped rather than served later.

**Accepted limitation: MQTT has no command that lists topics, so no read is ever complete.**
A topic nobody published to during the read and the broker holds no retained message on is not seen, and the package never infers completeness from timing: measured across twelve cases, the quiet gap before a lossless read and before a lossy one did not separate.

### Sources

A topic's source is a second read, subscribed to that one topic in full, the only read that keeps a payload.
Its payload part is the last message's payload as JSON or text, and its metadata part the message's facts; a topic the read did not see answers the broker's own reason there is none, never an empty payload.
An empty topic name is refused before any dial.

### Monitoring and health

The overview names `MQTT 5.0` and the number of topics the last read saw, with "unknown" for the uptime and no table or index count, since a broker publishes none a subscriber can read.
Health answers the topics the last read saw and "unknown" for the cache ratio.

## Errors

A configuration the package refuses before any socket answers the `config` kind.
A refused handshake answers the `query` kind with the package's own sentence for the CONNACK reason code, which names no broker text and no credential.
A broker that could not be reached, a handshake that never finished and an answer that is not MQTT 5.0 answer the `query` kind with a sentence naming the cause.
A refusal of the egress service is Studio's own and reaches Studio unchanged.

## Agent mode and MCP

A session opened under a read-only policy is an agent-mode session, whether it is sent statements or not.
Its open is a handshake that subscribes to nothing: CONNECT and DISCONNECT, proving the broker answers and accepts the credentials.
It answers a refinement that offers no `objects.source`, no `objects.keyScan` and no `monitoring.panel`, so Studio refuses each before any call.
Health and a statement sent without the read-only execute answer their reasons, never a figure.

On a session opened to be sent statements, Studio sends every statement as a read-only execute, one JSON object of the manifest's `statementLanguageData` (`mqttread`):

| Request | What it sends | What it answers |
| --- | --- | --- |
| `{"read": "window"}` | one SUBSCRIBE to `#`, for one window | one row of totals: `topics_seen`, `messages`, `retained_messages`, `payload_bytes`, `messages_lost` |
| `{"read": "topic", "topic": "plant/line1/temp"}` | one SUBSCRIBE to that topic, for one window | one row for that topic: `seen`, `messages`, `retained`, `delivered_qos`, `payload_bytes`, `last_seen_ms` |

Both rows open with the window's own columns, `window_ms`, `listened_ms`, `stop_reason`, `scope` and `broker_reason_code`, as the manifest's `safeguards.metadataOnly` states them.
Each read is a fresh session over the same encoder and valve, and its answer carries the window it listened for, what it counted and why it stopped, and that a topic not seen in the window may still exist.
Topic names, payloads, user properties, correlation data, response topics and content types are withheld: no answer names a topic.
Everything else is refused before anything is sent: a publish, a Will, a key other than `read` and `topic`, a topic with `+` or `#`, a topic under a `$` root, and a topic that is not one MQTT string.
An estimating plan is refused, and so is a call whose time left cannot hold a whole window and the shortest dial.
A result past the byte budget is refused, never truncated.
A failure is worded by its kind, never by the broker's or the transport's words, which can name an address.

MCP clients run the same read with `run_mqtt_read`, under the same boundary.
No broker tells a client what its ACL grants, so give a seed exposed to MCP a login whose ACL grants read alone on the topics an MCP client should count.

**Accepted limitation: the topic scope is the broker's ACL.**
A topic outside the login's ACL and a topic that does not exist answer alike, since the broker grants the subscription and delivers nothing for both.

## The build

`node build.mjs --outdir <absolute directory> [--metafile <absolute file>]` writes the bundle and `THIRD_PARTY_NOTICES.txt`; `build-steps.mjs` states the three facts of the driver the build relies on.
The bundle carries `mqtt-packet`'s parser, packet and constants modules and their dependencies, and none of its writer.

## Tests

The unit tests under `tests/unit` hold each module: the encoder and the valve on the bytes, the session over a scripted broker, the dial on Bun and Node, the key scan page, the agent's reader and projection, the manifest, the build and this doc.
The integration tests under `tests/integration` run the record through `serve` of the SDK's testing kit over the four recorded broker captures and a scripted broker.

### The live checks

`bun run live:read-only` and `bun run live:mcp-read` drive a built Studio over HTTP and MCP against the pinned brokers that `tests/fixtures/mqtt/mosquitto-2.1.2/*/run.sh` starts, and import nothing of Studio.
