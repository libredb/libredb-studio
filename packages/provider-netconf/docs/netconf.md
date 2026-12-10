# NETCONF provider package

`@libredb/provider-netconf` is the NETCONF provider of LibreDB Studio as a provider package: one network device read over NETCONF on SSH, its host key pinned before any credential is sent, four reads and a close built from typed arguments, its datastores and YANG modules as the object tree, a key level at a time in the Keys panel, the overview panel, and the agent's reads behind a closed client.
It is built against contract 0.1 of `@libredb/provider-sdk`, and its build writes `dist/index.mjs`, the manifest's `runtime.entry`, with the chunks it imports under `dist/chunks/`.
Every fact below that the manifest states is the manifest's: `libredb-provider.json` is the source, and this page points to it rather than restating it where it can.

It writes nothing: the request builder (`src/requests.ts`) writes the `get`, `get-config`, `get-data` and `get-schema` reads and `close-session`, and no function in the package builds an `edit-config` or any other write.

## The engine

The package serves one engine, `netconf`, displayed as NETCONF.
The manifest's `compatibility` names NETCONF 1.0 and 1.1, tested on 1.1 against Netopeer2 2.8.7 with libnetconf2 4.4.10, libyang 5.8.6 and sysrepo 5.1.0, an image the fixture builds from those four source tarballs (`tests/fixtures/docker/`).

| NETCONF | Studio |
|---|---|
| One device | One connection |
| A datastore the device names (running, candidate, startup, operational, intended) | A container of the first level, Datastore |
| A YANG module of the device's library | A container of the second level, Module |
| A top-level data node of a module | An object of the node kind |
| A node below it, addressed by its key path | A key of the Keys panel, read one level at a time |
| A list's entries | The rows of a read, one per entry |
| A leaf's value, or a leaf-list's values | The rows of a read, one per value, in one column named after the node |

The wire is ssh2's client, bundled by the package's build, with the package's own end-of-message and chunked framing (`src/session.ts`), its XML reader from `@libredb/provider-sdk/xml` (`src/xml.ts`) and its YANG reader (`src/yangtree.ts`).

## Connection

The connection's fields are the manifest's `connection.fields`: `host`, `port` (830 by default), `user`, `password`, `privateKey`, `privateKeyPassphrase` and `hostKeyFingerprint`, the one field the manifest declares for itself.
A connection names an account and a key or a password; one with neither is refused before anything is dialled, since the device refuses no credential, an empty password and a wrong one with one sentence (`src/connection-options.ts`).
A field of the wrong type, and a port outside 1 to 65535, is refused by name before any lookup.

The host key fingerprint is required: the package never trusts a device on first sight.
It reads `SHA256:` followed by 43 base64 characters, the line `ssh-keygen -lf` prints, and the dialog labels it "Host key fingerprint" in a monospace text box saved trimmed (`src/hostkey.ts`).
The device's host key is compared with it during the SSH handshake, before any credential is offered, and a key that does not match is refused naming both fingerprints, since a reinstalled device and another host answering on the address look the same from the wire.
The field is NETCONF's alone: a seeded connection of another engine that carries it is refused with the manifest's `seedOnly` sentence.

### TLS

The manifest offers no TLS mode: SSH is NETCONF's transport, and the host key pin is what authenticates the device.

### SSH tunnel

The manifest offers Studio's SSH tunnel.
Through a tunnel the connection's host and port are the tunnel's local forward, and the open's `tunnelFarEnd` the device's own address: the pin is compared with the key the forward carries, which is the device's, and every sentence that names the device names the far end, never the local forward.

### Where Studio connects

The one socket the package opens dials through the open's egress service, `ctx.socketEgress` (`src/egress.ts`): the package asks the service for the host and hands the socket the lookup it answered, so the host the service checked is the host dialled, and ssh2 is handed that socket and opens none of its own.
An IPv6 literal written in brackets has one pair stripped first.
A refusal the service raises reaches Studio unchanged, a call without the service dials nothing, and a name no resolver answers is a device that could not be reached.
ssh2 is handed a closed set of options (`src/node-ports.ts`): the socket, the account, the connection's own credential, a ready timeout and the host key check, with no SSH agent and no keyboard-interactive login, so nothing on the machine running Studio can be offered in the credential's place.

## The calls

### Console execute

The console text is one JSON read request: `{"datastore": "running", "path": "ietf-interfaces:interfaces", "limit": 100}` (`src/read-request.ts`).
The datastore is one of running, candidate and startup, read with `get-config`, or operational and intended, read with `get-data` on a device that serves NMDA.
The path names its module on its first node, `module:node`, then one name per level, with a list entry's keys after `=` and a key's `/` written `%2F` (`src/keypath.ts`); every node and module name is held to the YANG identifier grammar, because it becomes element text in the subtree filter.
The limit is a whole number of rows, 1,000 when it is left out; a list is answered up to it, and a list of more than 10,000 entries, or a cell of more than 64 KiB, is cut with a warning that says so (`src/rows.ts`).
A path that ends at a leaf or a leaf-list answers its values, one row per value in one column named after the node, under the same limits (`src/rows.ts`).
A key written twice is read by its last value.
No span of a request is SQL text: a request names a datastore and a path and no verb, so the package decides alone that it reads.
Each request waits the shorter of its own cap and what the call has left: the hello 15 seconds and a request 120 seconds, a message at most 16 MiB and the framing's buffer at most 32 MiB (`NETCONF_SESSION_LIMITS` in `src/open.ts`, `src/time.ts`).
A late reply to a request whose wait ended is discarded by its `message-id`, and the session stays open.
`console.execute` honours no `params` and no page; a read-only execute is the agent's read (Agent mode below).

### The tree, Source and the tree click

The first level lists the datastores the device names, the second the modules its YANG library reports as implemented, and a module lists its top-level data nodes (`src/provider.ts`, `src/reader.ts`).
A described node carries no value and no column: a description is built from names alone, since a read-only account still reads password hashes and keystore entries.
A node's Source is its module's YANG text as `get-schema` served it, and a key's Source is the entry's XML as the device sent it, sliced from the reply rather than printed again.
A tree click writes the console's read request for the node it landed on, through the dialect's request function of the record's function table (`src/tree-request.ts`, `src/functions.ts`).

### The Keys panel

The key scan is the manifest's `objects.keyScan`: a prefix walk with `/` as its separator, one level at a time (`levels`), 500 keys a page by default and 1,000 at most (`src/key-scan.ts`).
A key reads `running/ietf-interfaces:interfaces/interface=ge-0%2F0%2F1`: the datastore, the module-qualified node, then one segment per level.
A request for the walk of every key is refused, since a device publishes no cursor over its own tree, and so is a prefix that does not end with the separator or that names only a datastore and a node.
The level cursor is `after:` and the unpadded base64url of the whole last key a page answered; a cursor of another level is refused, and a level's last page answers `0`.
A level folds a list's entries into one folder named by the list, so a keyed entry is reached by typing its key path.

### Monitoring and health

Health answers from the facts the open read: the size of the YANG library, and `unknown` as the cache figure, since a device publishes none.
The one panel the manifest offers (`facets.monitoring`) is the overview: whether the device serves NMDA, and the counts of its datastores and modules, never the module list itself.

## Errors

A connection the package cannot use as configured is the configuration kind, a device that could not be reached or whose host key does not match the pin is the connection kind, a credential the device refused is the authentication kind, a request refused or a device's `rpc-error` is the query kind, a deadline is the timeout kind, and a call its caller stopped is the cancelled kind (`src/kinds.ts`).
An open's failure is a fixed sentence the package decides from its own record and ssh2's level, never from text the device sent (`src/failures.ts`, `src/auth.ts`): a refused socket names its error code, and a refused subsystem, ssh2's ready timeout and its other option refusals each have their own sentence.
A re-key whose key no longer matches the pin ends the session with the host key sentence.
A device's `rpc-error` reads "The device refused this read (error-tag T): message", its control, separator, format and bidi characters written as escapes and each text cut at 300 characters (`src/reader.ts`).
A reply that carries another request's `message-id` ends the session without quoting the device's id.

## Read-only

Read-only is the shape rather than a mode.
The request builder holds four reads and a close and no write, and the manifest's `safeguards.writePaths` names it as the proof that the editor reaches no write.
The console refuses a request holding a write word before anything is sent, with the sentence "This provider reads a device and does not write to it", and the session that refused it keeps answering reads.

## Agent mode

The agent reads the device through one boundary, held by the package (`src/agent-statement.ts`, `src/agent-read.ts`, `src/agent-client.ts`, `src/agent-withheld.ts`, `src/agent-surface.ts`).
The request language is `netconfrpc`, stated as data in the manifest's `statementLanguageData`: a JSON object request form of at most 4,096 characters whose closed keys are `datastore`, `path`, `limit` and `schema`, read by the function table's agent request reader (`src/language.ts`, `src/functions.ts`), each refusal answered by the code of the rule that refused it with the sentence the manifest declares.
The reader is the record's own, so the tool path and the record admit and refuse the same requests: its fifteen codes are the request rules of `src/request-rules.ts`, a key written twice among them.

1. **What a request may be.** The console's read request, read by the console's own parser, or `{"schema": "module"}` for one module's YANG text; a field neither names is refused, and so is a path into ietf-keystore or ietf-netconf-acm.
2. **What is sent.** The agent's client holds the four reads and the close of the one request builder, over a session opened for that read alone and dialled through the execute call's own egress service.
3. **What is withheld.** Before every read the client reads the device's YANG library and every module text it lists, and withholds what they mark (`NETCONF_WITHHELD_TEXT`): the ietf-keystore and ietf-netconf-acm modules whole, every node a module marks `nacm:default-deny-all`, every leaf typed `crypt-hash`, the private key, key and password choices of ietf-crypto-types, every leafref that may point at a withheld node, every unresolved leafref, every leaf whose type names a typedef no module declares, and every entry of a list keyed by a withheld leaf. A path naming a withheld node or filtering on a withheld key is refused before it is sent, and a withheld node in an answer is replaced by `[withheld]`.
4. **What is answered.** The device's values, shaped into rows as the console shapes them.
5. **Budgets.** A list past the request's limit or the row budget, an answer past the byte budget and a read past the time budget, which is what the execute call has left, are refused, never cut; a device whose module texts pass the check's total is refused before more is fetched.
6. **What an agent-mode session refuses.** The console, a node's Source or a key's raw XML, and the overview, each with its reason, since each would pass a device's answer past the withheld check; the tree, the key levels and health answer names and facts only.

NETCONF is not exposable: the manifest's `mcp.exposable` is false, so Studio serves it no MCP tool, since a read-only account still reads the device's whole configuration and nothing on the device is proved to hold the withheld nodes out.
The frozen capture `tests/fixtures/2.8.7/agent-boundary/boundary.json` holds what the fixture answered at this boundary, the withheld nodes read raw and a raw `edit-config` the device refused, and `tests/unit/agent-boundary.test.ts` reads it.

## The build

`node build.mjs --outdir <absolute directory>` bundles `src/index.ts`, the SDK and the driver included, with esbuild, and writes `THIRD_PARTY_NOTICES.txt` beside the bundle (`build-steps.mjs`, `notices.mjs`).
The driver is ssh2 1.17.0 exactly, bundled from its client entry alone with its four dependencies, reached by one dynamic `import("./wire")` when a session opens, so importing the entry loads no driver.
ssh2's two optional native loads resolve to stubs that throw, so its own fallback takes the pure JavaScript path, and three exact rewrites of driver text keep the bundle loadable as an ES module, each found exactly once or the build fails by name.
The build refuses a bundle whose entry reaches the driver statically, that carries another package, a compiled addon or one of ssh2's unused modules, or that imports a bare specifier.
Studio's own SSH tunnel imports ssh2 too, so the package declares the root's range as a development dependency and one copy stays installed.

## Tests

`tests/unit` holds the package's modules, the manifest, the language data and the fixture's kit (`tests/unit/docker-kit.test.ts`); `tests/integration` drives the record against an in-process ssh2 device and a replay of `tests/fixtures/session.json`, runs the SDK's reader check, and loads the built bundle under Node and Bun.
`tests/live/netconf-evidence.ts` takes that capture again from a running fixture, its credential elements scrubbed by `tests/live/capture-scrub.ts`, and `tests/live/netconf-agent-boundary.ts`, run by `tests/fixtures/2.8.7/agent-boundary/run.sh`, takes the boundary capture again.
`tests/live/netconf-live.ts` drives a built Studio that serves this package over its HTTP routes against the fixture device: its docblock names the setup, and Studio's CI runs it in its `NETCONF live check` step.
It does not carry agent mode's reads, which run through a model, or a connection through an SSH tunnel, which needs a bastion fixture; the package's tests hold both with an in-process device.
The fixture is `tests/fixtures/docker/`: Netopeer2 built from four source tarballs checked against `SHA256SUMS`, on a base pinned by digest, with three read-only accounts under a NACM rule list and an interface list, its credentials taken from the environment and run by its compose file.

## Known limitations

- A key level folds a list's entries into one folder, so a list entry is reached by typing its key path.
- A device may admit few sessions, none measured, and the package holds one session per connection, so a second session can be refused where the editor's answers.
- The open waits the hello's cap and the read the request's cap at most, chosen against a device on loopback; a device across a management network is unmeasured.
