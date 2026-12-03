# OPC UA provider package

`@libredb/provider-opcua` is the OPC UA provider of LibreDB Studio as a provider package: a read-only client of one OPC UA server's address space over `opc.tcp`, the Keys panel's walk of it one level at a time, a node's value and attributes as its Source, the overview panel, and the agent's bounded read beneath the read roots its operator declared.
It is built against contract 0.1 of `@libredb/provider-sdk`, and its build writes the manifest's `runtime.entry`, `dist/index.mjs`, with the OPC UA library in a driver chunk of its own.
Every fact below that the manifest states is the manifest's: `libredb-provider.json` is the source, and this page points to it rather than restating it where it can.

It writes nothing: its client holds eight read services, GetEndpoints, CreateSession, ActivateSession, Browse, BrowseNext, Read, HistoryRead and CloseSession, and nothing that writes, calls a method or subscribes (`src/client.ts`), and `src/library.ts` is the only module that imports the library.

## The engine

The package serves one engine, `opcua`, displayed as OPC UA.
The manifest's `compatibility` names the engine itself, version 2.15.10 of the fixture server it was tested against, Microsoft OPC PLC, the image `mcr.microsoft.com/iotedge/opc-plc` at the digest it pins (`tests/fixtures/docker/`); it declares no wire-compatible relative.

| OPC UA | Studio |
|---|---|
| One server endpoint | One connection |
| A node of the address space | An object of the node kind, listed by the Keys panel alone |
| A level beneath a node | One Keys panel page, folders as prefixes ending in `/` |
| A node's value, or one value of its raw history | A row of a result |

The client is the library's, `node-opcua-client` and its certificate manager, bundled into the driver chunk at the exact versions the package's build checks; the package's own transport opens every socket the library opens (`src/transport.ts`).

## Connection

The connection's fields are the manifest's `connection.fields`: `host`, which holds the whole endpoint URL, `user`, `password`, `securityMode` and `serverCertificateThumbprint`.
A field of the wrong type is refused by name before anything is read, and no refusal carries a credential (`src/connection-options.ts`).

### The endpoint URL

The endpoint URL is read as the reader typed it, `opc.tcp://host:port/path`, and never taken from what the server advertises: OPC PLC advertises its container's name, which resolves nowhere outside the container (`readEndpointUrl` in `src/security.ts`).
The manifest states that the host is an endpoint URL of the scheme `opc.tcp` with the default port 4840 (`connection.hostEndpoint`), so Studio's open check, its SSH tunnel and the package read the URL with one reader, the SDK's `readHostEndpoint`.
An absent port is 4840; a port outside 1 to 65,535, another scheme, a credential, a query or a fragment, and a character outside printable ASCII (surrounding white space included) are each refused with the reader's sentence, which quotes nothing of the URL.
The host is held to the host rule, so a host name outside ASCII, a percent escape and a numeric label such as `127.1` are refused: a host name outside ASCII is typed in its ASCII form.
The host is read in lower case, and an IPv6 literal in brackets is kept.
That one host is what the credential rule, the tunnel, the transport and the egress service read.

### Security mode, policy and pin

The security mode is `None`, `Sign` or `SignAndEncrypt`, and an empty one is `SignAndEncrypt`.
With no policy named, a secured mode dials the strongest policy the server offers for it in the package's own order, `Aes256_Sha256_RsaPss`, then `Basic256Sha256`, then `Aes128_Sha256_RsaOaep` (`OPCUA_SECURED_POLICY_PREFERENCE` in `src/constants.ts`); a deprecated policy, or one outside the package's table, is dialled only where the connection names it in `securityPolicyUri`, a field a seed file alone sets, and a mode offering nothing else is refused by name.
A refusal naming the policies a server offers names only policies of the package's table and counts the rest.
The server's certificate is checked against this installation's trust list before a secured dial, so a server nobody trusted is refused with `BadCertificateUntrusted` until an administrator trusts it; nothing is trusted on first use.
`serverCertificateThumbprint` pins the server's certificate by its SHA-256 thumbprint, written however a tool printed it; a certificate that does not match is refused before any session, and a pin on `None` is refused, because a None channel authenticates nobody with the certificate it presents.

### User and password

A user and password make a UserName identity, and a password with no user names no identity and is refused.
The credential rule reads every UserName token the endpoint lists, each token's own policy or the endpoint's where the token states none, and refuses a password that would cross the network with nothing encrypting it: on `None` or `Sign` where a token's effective policy is None (`src/security.ts`).
A connection to this machine, a connection through an SSH tunnel and a connection with no credential are exempt.
A session dialled on `None` or `Sign` with a user reads its own channel's endpoints before ActivateSession, and is refused, with no password sent, where that answer lists no endpoint of the mode and policy dialled or states other token policies than the first answer did (`src/session.ts`).
A server that takes no username on the mode's endpoint is refused in the package's own sentence, naming what it accepts.

### Client identity

`clientCertificatePath` and `clientPrivateKeyPath` name a client certificate and its private key on Studio's host; a seed file alone sets them, and Studio's host admits each absolute path before the open (the manifest's `connection.hostPathFields`).
Each supplied file must be a non-empty regular file Studio can read, refused by field before any client is built, naming no path, because the library would otherwise write a certificate of its own at that path (`requireIdentityFiles` in `src/library.ts`).
An identity the library refuses, a key that is not the certificate's pair among them, is answered as an identity fault naming no path.

### The state directory

The client's own key pair and trust list live in the state directory the manifest states, `runtime.stateDirectory`: `opcua-pki` under Studio's data directory, or the absolute directory `LIBREDB_OPCUA_PKI_ROOT` names, which Studio's host resolves at each open and hands the package as the open's state directory; a relative value is refused (`src/pki.ts`).
An open handed no state directory is refused by name before anything is built.

### The library's forced discovery

While the library's own `NODEOPCUA_CLIENT_FORCE_ENDPOINT_DISCOVERY` is set in Studio's environment, every open is refused by name before anything is dialled: the library would then fetch each server's certificate through a connection of its own that bypasses the egress service (`src/connection-options.ts`).

### TLS

The manifest offers no TLS mode: OPC UA's own secure channel, the security mode above, is its transport security.

### SSH tunnel

The manifest offers the SSH tunnel.
Studio's host opens the forward for the endpoint URL's own host and port, and hands the open the same URL at the forward's local end, its scheme and path kept, which the package dials as it is handed (`src/connection-options.ts`).

### Where Studio connects

Every socket the library opens, the GetEndpoints dial and the session's dial alike, is opened by the package's transport and resolves its host through the lookup the open's egress service, `ctx.socketEgress`, answered for that host (`src/transport.ts`, `src/egress.ts`).
A secured session's dial is handed the certificate the chosen endpoint presented on the package's own GetEndpoints dial, so the library fetches nothing through a client of its own.
A refusal the service raises reaches Studio as the service's own object, a call without the service dials nothing, and a link-local or metadata address is refused whatever `DB_HTTP_BLOCK_PRIVATE_HOSTS` says; through an SSH tunnel the service is asked about the local forward.

## The calls

### Console execute

The console text is one JSON read request (`src/read-request.ts`): `{"read": ["ns=3;s=SlowUInt1", ...]}` answers one row per node with its current value, status code and source timestamp, and `{"history": "<node id>", "start": "...", "end": "...", "limit": n}` answers one node's raw history, one row per value; `start`, `end` and `limit` are optional.
A key the parser does not know is refused, as is a node id the grammar refuses, a window whose end is before its start, a read of more than 200 nodes and a history limit past 10,000 values (`src/constants.ts`).
No span of a request is SQL text, so Studio writes no SQL for this engine and reads none.
A history read pages by the server's continuation points within one fixed window, and its one warning says how it ended: the window exhausted, the cap reached with the node holding more, a node that keeps no history in the server's own status words, or a read stopped after 300 requests or a run of empty pages (`src/history.ts`).
A value is rendered as the console shows it (`src/results.ts`).
Each call reads within its deadline: under a second left is refused before anything is sent, the deadline is answered as the timeout kind naming whole seconds, and a caller's stop as cancelled (`src/time.ts`).
A read-only execute is the agent's read (Agent mode and MCP below).

### The Keys panel

The Keys panel walks the address space one level at a time from the Objects folder (`src/key-scan.ts`): a page is one Browse of the level the pattern names, its entries the browse paths of the level's children with `/` as the separator, a node with children answered as a folder, and a Variable that bears children, such as `Server/ServerStatus`, answered as a key and a folder.
A page's cursor is `after:` and the unpadded base64url of its last entry, and `0` when the level is read to its end; a cursor the package did not write is refused, and a request for the whole space rather than a level is refused.

### Source

A node's Source is one Read of its value and attributes, a JSON document naming its node id and node class (`src/objects.ts`).

### Monitoring and health

Health answers no figure the server reports: an OPC UA server reports no database size, cache ratio or query log, so each is unknown and the session list empty (`src/provider.ts`).
The one panel the manifest offers (`facets.monitoring`) is the overview: the server's version, uptime and start time, read in one Read of `Server.ServerStatus` (`i=2256`), the uptime from the server's own clock (`src/overview.ts`).

## Errors

A connection the package cannot use as configured, a request refused before it is sent and a server's refusal each answer in the package's own words, never the library's text alone (`src/errors.ts`, `src/session.ts`).
A server's status code is named and explained by the package's table of codes; an endpoint nobody answered names the endpoint and the reason.
A dial whose socket reached no server, a closed port, an unreachable address or a name no resolver answers, answers the connection kind, decided on the dial's own record of its socket and never on the library's text.

## Read-only

Read-only is the shape rather than a mode.
The client seam names eight read services and none of them writes, so there is no Write, Call or HistoryUpdate to send, and a read request names no verb, so the package decides alone that a request reads.
The seam is the boundary, not the session's identity: the pinned fixture accepts an anonymous write, which is why the guarantee is structural (`tests/unit/seam-guard.test.ts` holds that no module but the library bridge reaches the library).

## Agent mode and MCP

Agent mode and MCP's `run_opcua_read` read the server through one boundary, held by the package (`src/agent-statement.ts`, `src/agent-read.ts`, `src/agent-roots.ts`, `src/agent-withheld.ts`, `src/agent-surface.ts`).
The request language is `opcuaread`, stated as data in the manifest's `statementLanguageData`: its reader is the function table's agent request reader (`src/language.ts`, `src/functions.ts`), each refusal answered by the code of the rule that refused it with the sentence the manifest declares, and every text the agent and the MCP tool show is the manifest's.

1. **What a request may be.** One JSON object: a value read or a history read as the console writes it, read by the console's own parser, or `{"browse": "<node id>"}`, one level of children.
2. **The read roots.** A connection is offered to the agent only with read roots its operator declared on its seed entry (`policy.readRootsRequired`); `{"browse": "i=85"}` lists them, and every node beneath them may be read, proved by a walk down from them on the read's own session.
   Every other node id, namespace 0 and the server's configuration, roles and sessions among them, answers exactly as a node the server does not hold, and nothing is sent for it.
   Inside a root, nodes of the types and data types that hold sessions, security configuration, roles or PubSub keys, and nodes whose names name a credential, are pruned as defence in depth.
3. **What is sent.** Browse, BrowseNext, Read and HistoryRead only, over a session opened for that read alone, with the browse direction, reference type, result mask, attribute list and history details fixed by the package.
4. **What is answered.** Each value with its node's engineering units and EU range, or that it publishes none.
5. **Budgets.** A result past the row, byte or time budget is refused, never cut; an agent read's time is the call's deadline in whole seconds, under a second sends nothing, and a caller's stop answers cancelled.
6. **What an agent-mode session refuses.** The console, the Source document and the Keys panel, which read any node, and the overview and health, which would answer figures the server does not report, each with its reason.

An agent-mode open's failure answers in the agent read's session sentence.
A plan drafted with no inventory of the server is told, in the manifest's ungrounded plan sentences, that an address space is browsed one level at a time rather than listed, so its node ids are the ones the question names and none is invented.
`run_opcua_read` takes no `offset`; a read past the budget names both ways to read on, fewer nodes, a narrower history window or a browse further down.
The captures under `tests/fixtures/opcua/2.15.10/` hold what the fixture answered at this boundary; their `README.md` says how they were recorded.

## The build

`node build.mjs --outdir <absolute directory>` bundles `src/index.ts`, the SDK included, into `dist/index.mjs`, and the library behind `src/wire.ts` into a chunk of its own that the record imports on its first session, so the entry loads no OPC UA library (`build-steps.mjs`).
`src/wire.ts` installs the hostname guard (`src/hostname-guard.ts`) before the library is evaluated, since the library resolves this host's name when it loads.
The build checks the bundle, the library's versions and its notices, and writes `THIRD_PARTY_NOTICES.txt` from `third-party-licenses/` beside the entry.

## Tests

`tests/unit` holds the package's modules, the manifest, the language data, the boundary captures and the fixture's kit (`tests/unit/docker-kit.test.ts`); `tests/integration` drives the record against an in-process OPC UA server of the library (`tests/integration/opcua-server.test.ts`, `tests/integration/opcua-credential-channel.test.ts`), against a replay of the captures under `tests/fixtures/opcua/` (`tests/integration/opcua-provider.test.ts`), and as the built bundle under Node and Bun (`tests/integration/node-runtime.test.ts`).
`tests/live/opcua-evidence.ts` takes the replayed captures again from a running fixture, and `tests/live/opcua-endpoints-probe.ts` is the fixture's readiness probe.
`tests/live/opcua-live.ts` and `tests/live/opcua-mcp-read.ts` drive a built Studio that serves this package over its HTTP routes and its MCP endpoint against the fixture: their docblocks name the setup, and Studio's CI runs the first in its `OPC UA read-only check` step.
Two of the legacy live checks' items are not carried, because a black box cannot set them: a PKI root Studio cannot create needs Studio's own environment, and the security mode and policy pairs need `securityPolicyUri`, a field a seed file alone sets; the package's tests and the in-process server hold both.
The fixture is `tests/fixtures/docker/`: the pinned OPC PLC image with the captures' flags, run by its compose file.

## Known limitations

- The read is the server's address space as the read services answer it: no subscription, no event and no alarm is read.
- A server's certificate must be trusted by an administrator before a secured mode connects; there is no trust on first use.
- A history read reads raw values only, within one window, up to 10,000 values.
