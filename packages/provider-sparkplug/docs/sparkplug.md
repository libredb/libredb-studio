# Sparkplug B provider package

`@libredb/provider-sparkplug` is the Sparkplug B provider of LibreDB Studio as a provider package: read-only browsing of the groups, edge nodes and devices a broker carries, their metrics as the columns their birth certificates declare, metric values from one bounded read, and the agent's metadata-only reads of a window or one group, edge node or device.
It is built against contract 0.1 of `@libredb/provider-sdk`, and its build writes one ES module, `dist/index.mjs`, the manifest's `runtime.entry`.
Every fact below that the manifest states is the manifest's: `libredb-provider.json` is the source, and this page points to it rather than restating it where it can.

Sparkplug B is a convention over MQTT for industrial plants: edge nodes and their devices publish birth certificates that name and type every metric, then data messages that carry the metrics' values under aliases, under topics of the `spBv1.0` namespace that name the group, the message type, the edge node and the device.
**Sparkplug has no command that lists edge nodes or devices.**
A reader learns one exists only by subscribing and waiting for it to publish, and a birth certificate is published at QoS 0 and not retained, so an edge node that published nothing during a read looks exactly like one that is gone.
On a Sparkplug system a publish is an actuation, so the package never publishes: no host state, no command, no rebirth request, no Will and no retained message.

## The engine

The package serves one engine, `sparkplug`, displayed as Sparkplug B, decoding the Sparkplug B 3.0.0 payload over MQTT 5.0 alone.
The CONNECT declares version 5, so a broker that speaks MQTT 3.1.1 alone refuses the handshake.
The manifest's `compatibility` names Sparkplug B 3.0.0, tested on Eclipse Mosquitto 2.0.22 and EMQX 5.8.9 at the image digests the recorded runs pin (`tests/fixtures/sparkplug/mosquitto-2.0.22/*/run.sh`); the product is the engine's own, so the manifest declares no relative.

The wire is the package's own: an encoder of five packets (CONNECT, SUBSCRIBE, UNSUBSCRIBE, PINGREQ and DISCONNECT), `mqtt-packet`'s parser alone for what the broker sends, and a Sparkplug B payload decoder written from the specification.
`mqtt-packet` is loaded through `mqtt-packet/parser.js`, which reaches no writer module, and the build refuses a bundle that carries the package's root or either writer module.

## Connection

The connection's fields are the manifest's `connection.fields`: `host`, `port` and `database`, with port 1883 by default.
The `database` field, labelled Group, names one Sparkplug group, or is empty for every group under `spBv1.0`; a group holding `+`, `#` or `/` is refused before any socket, since it would widen the subscription or make the filter invalid.
No connection string is accepted, and the connection carries no user name or password: the package connects anonymously, and the broker's anonymous ACL is the only layer the broker adds.
A field of the wrong type is refused by name, never coerced.

Each session's client id is `libredb-` and 16 random hex digits, so a session never takes over an edge node's session.
Every CONNECT writes Clean Start with a Session Expiry Interval of zero and no Will.

### TLS

`disable` is plain TCP and every other SSL mode is TLS.
`require` encrypts and checks no certificate, since a self-hosted broker ordinarily presents a self-signed one; every `verify-` mode checks it, and the connection's own `rejectUnauthorized` overrides the mode's default either way.
The CA certificate, client certificate and private key boxes reach the TLS dial as `ca`, `cert` and `key`, and an empty box is not sent; a client certificate without its key, or a key without its certificate, is refused before any socket.
A broker addressed by an IP literal is sent no server name and verified against its IP SAN; a host name is sent as typed.
A dial that fails on a certificate is told apart from an address that answered nothing, by the runtime's code, so the refusal sends the reader to the SSL / TLS panel rather than to the address.

### SSH tunnel

The manifest offers the SSH tunnel.
Studio opens the tunnel before it opens the session, hands the package the tunnel's local end as the connection's `host` and `port`, and hands the far end as `tunnelFarEnd`.
The package dials the local end and checks the broker's certificate against the far end's host, since the certificate belongs to the broker and not to the forward.

### Where Studio connects

Every read is a fresh socket, and every socket is dialled through the call's egress service: the package asks `ctx.socketEgress.lookup(host)` for the lookup of the host it dials, exactly as it dials it, and hands the socket that lookup.
A refusal the service raises, for a literal address before any socket or for a resolved address through the lookup, reaches Studio unchanged.
A name no resolver answers is a dial that failed, answered as an address that answered nothing.
A call that carries no egress service dials nothing and is refused by the package's own sentence.
Through an SSH tunnel the rule is checked against the local forward the socket dials, and the far end is resolved by the SSH server.

## Read-only by construction

The package has no code that can write to a broker, so the manifest states every write path `absent`, and the editor's proof is `PACKET` in `src/encoder.ts`.
The encoder has no function that writes a PUBLISH and CONNECT takes no Will parameter, and every packet the session writes is one the encoder produced.
Every subscription asks for QoS 0, and no filter the package writes reaches a host application's `STATE` or a shared subscription on the agent's reads.

## Measurements

Every number below is a constant the code uses, read back by `tests/unit/operator-docs.test.ts`, so a row that disagrees with the code fails.

| Constant | Value | What it bounds |
|---|---|---|
| `SPARKPLUG_DEFAULT_PORT` | `1883` | The default port, the manifest's `connection.defaults.port` |
| `DEFAULT_WINDOW_SECONDS` | `3` | Seconds one read listens where no console request names a window, the open's and every agent read's |
| `MAX_WINDOW_SECONDS` | `300` | The longest window a console request may name |
| `MAX_ROWS` | `10000` | The most rows a console read answers |
| `MAX_MESSAGES_PER_READ` | `50000` | Messages one read takes before it ends on its own budget |
| `MAX_BYTES_PER_READ` | `33554432` | Bytes (32 MiB) of payloads one read keeps; past twice that of raw bytes the read ends |
| `KEEP_ALIVE_SECONDS` | `60` | The keep alive the CONNECT declares; a PINGREQ goes out at half of it |
| `SPARKPLUG_AGENT_MAX_ID_CHARACTERS` | `256` | The longest group, edge node or device id an agent read may name |
| `SPARKPLUG_AGENT_MIN_STATEMENT_MS` | `4000` | The least time an agent read is admitted with: the window and the least dial |

## The calls

The manifest's `calls` state what the package offers:

- `objects.tree`, the groups, edge nodes and their objects the open's read saw.
- `objects.source`, an object's birth certificate and its liveness.
- `monitoring.panel`, for the overview panel, the one the manifest's `facets.monitoring` offers.
- `console.execute`, which honours the `readOnly` request field, for the editor's console read and for the agent's reads.
- `health`.

No key scan, cancel, end of scope, transaction, maintenance or pool statistics are offered.
The manifest's `editor.dialect.generators` states both request templates with no object member and the path segments `group` 0, `edgeNode` 1 and `device` 2, so a tree click and Generate Query write the read request of the clicked group, edge node and device, each left out where its segment is absent or empty, as Sparkplug B's generators wrote it before it moved into this package.
The manifest's `presentation` states the labels, icon and colour Studio drew for Sparkplug B before that move.

### The tree

The open is one read: the session subscribes once, collects what the broker delivers until one of the read's own budgets ends it, and keeps it, and the tree, the sources, the overview and health are drawn from it.
A dial that never opened, a broker that refused the connection or every subscription, a broker that takes no wildcard subscription, and a socket that answered no CONNACK each refuse the open with a sentence naming the address and what to check, so a wrong address is never shown as a quiet plant.

The object model has two container levels, Group and then Edge node, and two kinds under an edge node: `node`, the edge node's own metrics, and `device`, one object per device.
An object's columns are the metrics its birth certificate declared, typed by their datatype's name and never nullable, since a certificate cannot say a metric is.
An edge node whose certificate was not seen has no `node` object, and a status is set only where a reader has something to do: "death seen in this read" or "not seen in this read", never the word online.

**Accepted limitation: Sparkplug has no command that lists edge nodes or devices, so no read is ever complete.**
An edge node or device that published nothing during the window may still exist, and a broker that stores no certificates hands a reader none from before it subscribed.

### Sources

An object's source is the decoded birth certificate the definitions came from, as JSON, marked `stored` where it is the copy an aware broker had stored and rendered otherwise, with a liveness part saying what the read can tell of the node.
An object whose certificate the read did not see answers why, never an empty document.

### The console read

The console's request is one JSON object, `group`, `edgeNode`, `device`, `seconds`, `limit` and `includeBirths`, every key optional, and each read is a fresh session listening for the window the request asked for.
Its rows are one per metric value, with the certificate that named the metric, and two warnings say what the read was and what it could not answer.
A field outside the six, a window outside 1 to 300 seconds, a limit outside 1 to 10,000, a device without its edge node, and a rebirth, host id, command or publish are refused by name before anything is read.

**Accepted limitation: a console read ends at the window it names, not at the call's deadline.**
The package cannot cancel a read, so a window longer than the time Studio gives the call is answered by Studio's own timeout, and the read's session runs on until its window ends.

### Monitoring and health

The overview names the payload convention, `Sparkplug B, specification 3.0.0`, and counts the edge nodes, devices and certificates the last read saw, with "unknown" for the uptime and no table or index count, since a broker publishes none a subscriber can read.
Health counts the edge nodes and devices the last read saw and answers "unknown" for the cache ratio.

## Errors

A configuration the package refuses before any socket answers the `config` kind.
A dial that never opened, a refused handshake and a socket that answered no CONNACK answer the `connection` kind.
A refused subscription, a broker that takes no wildcard subscription, a refused console request and a payload the decoder refuses answer the `query` kind, in the package's own sentence.
A refusal of the egress service is Studio's own and reaches Studio unchanged.

## Agent mode and MCP

A session opened under a read-only policy is an agent-mode session, whether it is sent statements or not.
Its open is a handshake that subscribes to nothing: CONNECT and DISCONNECT, proving the broker answers and accepts the connection.
It answers a refinement that offers no `objects.source` and no `monitoring.panel`, so Studio refuses each before any call.
Its tree stays offered and answers no container and no object, since every level of the tree is an id; describing an object is refused with the reason.
Its object model states an agent walk scope of `none`, so an agent or plan run opens no session to ground.
The run is told Studio's sentence that the engine withholds its inventory from agent mode, then, in agent mode, sparkplugread's ungrounded text, which says how a read names a group, edge node or device.
Health and a statement sent without the read-only execute answer their reasons, never a figure.

On a session opened to be sent statements, Studio sends every statement as a read-only execute, one JSON object of the manifest's `statementLanguageData` (`sparkplugread`):

| Request | What it sends | What it answers |
| --- | --- | --- |
| `{"read": "window"}` | one SUBSCRIBE to `spBv1.0/#`, or to the connection's own group, for one window | one row of totals: groups, edge nodes and devices seen, messages by type, metrics, payload bytes |
| `{"read": "group", "group": "G"}` | one SUBSCRIBE to that group | one row for it: whether it was seen, its messages by type, whether a birth or death was seen, its last arrival |
| `{"read": "edgeNode", "group": "G", "edgeNode": "E"}` | its own birth, death and data topics, in full | the same row for the edge node |
| `{"read": "device", "group": "G", "edgeNode": "E", "device": "D"}` | its own birth, death and data topics, in full | the same row for the device |

Every row opens with the window's own columns, `window_ms`, `listened_ms`, `stop_reason`, `scope`, `broker_reason_code` and `subscriptions_refused`, as the manifest's `safeguards.metadataOnly` states them.
Each read is a fresh session over the same encoder, and its answer carries the window it listened for, what it counted and why it stopped, and that an edge node or device not seen in the window may still exist.
Group, edge node, device and host application ids, metric names, values, properties and stored certificates are withheld: no answer names an id, and an exact read does not echo the id it named.
Everything else is refused before anything is sent: a key other than `read`, `group`, `edgeNode` and `device`, an id with `+`, `#` or `/`, a group named `STATE`, an id longer than 256 characters, a read of another group on a connection that names one, a command, a rebirth, a host id, a publish and a Will.
An estimating plan is refused, and so is a call whose time left cannot hold a whole window and the least dial.
A result past the byte budget is refused, never truncated.
A failure is worded by its kind, never by the broker's or the transport's words, which can name an address.

MCP clients run the same read with `run_sparkplug_read`, under the same boundary, and `inspect_schema` lists no group, edge node or device.
The first call on a connection opens two broker sessions, the handshake and the read, each with a client id of its own; a later call opens the read alone.

**Accepted limitation: the id scope is the broker's ACL and the connection's group.**
A group outside the anonymous ACL and a group that does not exist answer alike, since the broker grants the subscription and delivers nothing for both.

## The build

`node build.mjs --outdir <absolute directory> [--metafile <absolute file>]` writes the bundle and `THIRD_PARTY_NOTICES.txt`; `build-steps.mjs` states the three facts of the driver the build relies on.
The bundle carries `mqtt-packet`'s parser, packet and constants modules and their dependencies, and none of its writer.

## Tests

The unit tests under `tests/unit` hold each module: the encoder on the bytes, the session over a scripted broker, the dial on Bun and Node, the decoder against a payload the reference encoder wrote, the fold, the read state and the rows, the agent's reader and projection, the record, the manifest, the census of the declared request form, the build and this doc.
The integration tests under `tests/integration` run the record through `serve` of the SDK's testing kit over a recorded Mosquitto capture on a loopback socket and over a scripted broker.

### The live checks

`bun run live:sparkplug` and `bun run live:mcp-read` drive a built Studio over HTTP and MCP against the pinned broker and publisher of `tests/fixtures/docker/compose-service.yml`, and import nothing of Studio.
