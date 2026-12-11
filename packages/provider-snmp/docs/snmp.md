# SNMP provider package

`@libredb/provider-snmp` is the SNMP provider of LibreDB Studio as a provider package: read-only SNMPv2c reads of one agent over UDP, the bundled MIB modules' tables and scalar groups as the object tree, the overview panel, and the agent's bounded read behind a closed client of Get, GetNext and GetBulk.
It is built against contract 0.1 of `@libredb/provider-sdk`, and its build writes one ES module, `dist/index.mjs`, the manifest's `runtime.entry`.
Every fact below that the manifest states is the manifest's: `libredb-provider.json` is the source, and this page points to it rather than restating it where it can.

It writes nothing: the statement grammar holds four read commands, and the valve re-reads every outbound datagram and refuses any PDU but GetRequest, GetNextRequest and GetBulkRequest before the socket's one send (`src/valve.ts`, `src/transport.ts`).

## The engine

The package serves one engine, `snmp`, displayed as SNMP.
The manifest's `compatibility` names SNMP 5.9.4, tested against Net-SNMP snmpd 5.9.4+dfsg-2+deb13u1 on the Debian base the fixture pins by digest, an image the fixture builds (`tests/fixtures/docker/`).

| SNMP | Studio |
|---|---|
| One agent | One connection |
| A conceptual table of a bundled MIB module | An object of the table kind, described with its columns and its index |
| A group of scalars of a bundled MIB module | An object of the scalars kind, described with its scalars |
| An object instance | A row of a result, one per instance, or one per index of a table |

The wire is the package's own: a BER codec (`src/ber.ts`), the message layers (`src/message.ts`, `src/v3-message.ts`), the user-based security model over `node:crypto` (`src/usm.ts`) and one UDP socket over `node:dgram` (`src/client.ts`, `src/transport.ts`).
The package has no run-time dependency.

## Connection

The connection's fields are the manifest's `connection.fields`: `host`, `port` (161 by default), `password`, labelled Community, and `allowInsecureAuth`.
The community is the one secret, with no user beside it, and every connection is SNMPv2c: the package carries SNMPv3's user-based security, but no connection field reaches it.
A field of the wrong type is refused by name before any lookup, and no refusal carries the community (`src/connection-options.ts`).

The community travels in clear in every v2c datagram, so a connection to an agent that is not on this machine is refused unless `allowInsecureAuth` is ticked, the consent the dialog labels "Send the community in clear to an agent that is not on this machine".
Every v2c connection carries the caution that SNMPv2c has no authentication, so an answer can be forged by anything that can reach the connection.

### TLS

The manifest offers no TLS mode: SNMP's datagrams have no transport security under them in v2c.

### SSH tunnel

The manifest declares no SSH tunnel, with its own sentence: the tunnel forwards TCP, and SNMP reads travel as UDP datagrams.
Studio refuses a tunnel before any open, and an open handed a tunnel's far end anyway is refused with the same sentence before any lookup, so a community never travels to a local forward.

### Where Studio connects

The agent's address is answered once per open by the open's egress service, `ctx.socketEgress` (`src/egress.ts`): the package asks the service for the host, calls the lookup it answers once, and connects its socket to the literal it was handed.
The socket is given no lookup of its own, because a UDP socket asks its lookup for its bind address as well, and the rule refuses `0.0.0.0` with the private block on; so there is no second resolution that could answer another address.
A refusal the service raises reaches Studio unchanged, a call without the service addresses nothing, and a name no resolver answers is refused before anything is sent.

## The calls

### Console execute

The console text is one statement of four commands: `get OID [OID ...]` for the named instances, `next OID [OID ...]` for the instance after each, `walk SUBTREE` for every instance under a subtree, and `table ENTRY` for a conceptual table's rows by index (`src/statement.ts`).
An OID is written numerically or by a name the bundled MIB modules define, such as `sysDescr.0` or `ifTable`, and a name that does not resolve is refused before anything is sent.
No span of a statement is SQL text: a statement names objects to read and no verb, so Studio writes no SQL for this engine and reads none.
The statement is parsed before the socket is touched, so a refused statement sends no datagram; the SMI's bounds (128 sub-identifiers, each at most 2^32-1, a 64-character descriptor) are checked there, and a request of more than 400 objects is refused because a measured 600 never left this machine.
Each request waits five seconds, or the connection's query timeout where one is set, and never past what the call has left, a walk ends between two requests when its call is stopped or its deadline passes, and a call with no time left sends nothing (`src/time.ts`).
A walk is bounded by 5,000 rows, 5,000 requests, 4 MiB inbound and 30 seconds, and a GetBulk asks for at most 50 repetitions (`src/read.ts`).
The values are rendered as the console shows them, an octet string as text only when it is showable text and as hex otherwise (`src/values.ts`, `src/rows.ts`).
The connection's cautions and the bundled modules' notices ride with every console result as its warnings, ahead of the read's own note.
`console.execute` honours no `params` and no page; a read-only execute is the agent's read (Agent mode and MCP below).

### The tree, the bundled catalog and the tree click

The tree lists the bundled MIB modules' tables and scalar groups from the catalog the package carries (`src/mib-tree.ts`, `src/mib-objects.ts`), so listing, counting and describing ask the agent nothing.
A described table carries its columns, with each column's syntax, access and identifier, and its index; a described group carries its scalars.
A tree click writes `walk` and the numbered name it landed on, the path's last segment, through the dialect's request function of the record's function table (`src/requests.ts`, `src/functions.ts`).

### Monitoring and health

Health is one Get of `sysUpTime.0` and `sysDescr.0`, a real read of the agent, timed: beside the shared figures it answers `uptime`, `description` and `roundTripMs`, an object the agent does not serve named in place of its value.
The one panel the manifest offers (`facets.monitoring`) is the overview: the agent's own description as its version and its uptime, read again on every call.

## Errors

A connection the package cannot use as configured, and an open whose probe no agent answered, are the configuration kind; a statement refused or an agent's error status is the query kind; a deadline is the timeout kind, and a call its caller stopped between two requests the cancelled kind (`src/kinds.ts`).
Over v2c an agent that rejects the community answers exactly as one that is not there, so an unanswered probe names both possibilities (`src/errors.ts`).
A name that does not resolve is refused before anything is sent.

## Read-only

Read-only is the shape rather than a mode.
The statement grammar holds four reads and no write command, and a read request names no verb, so the package decides alone that a statement reads.
The valve re-reads every outbound datagram and refuses any PDU outside GetRequest, GetNextRequest and GetBulkRequest before the one send (`src/valve.ts`).
Request ids come from `node:crypto`, not from a counter, so an answer cannot be guessed onto a request the agent was not asked.

## Agent mode and MCP

Agent mode and MCP's `run_snmp_read` read the agent through one boundary, held by the package (`src/agent-statement.ts`, `src/agent-read.ts`, `src/agent-client.ts`, `src/agent-surface.ts`).
The request language is `snmpget`, stated as data in the manifest's `statementLanguageData`: its reader is the function table's agent request reader (`src/language.ts`, `src/functions.ts`), each refusal answered by the code of the rule that refused it with the sentence the manifest declares, and every text the agent and the MCP tool show is the manifest's.

1. **What a request may be.** One command of the console's four, at most 4,096 characters, read by the console's own parser and resolver.
2. **What is sent.** The agent's client holds the Get, the GetNext and the GetBulk alone, over an exchange opened for that read, behind the valve.
3. **What is withheld.** The security, target and transport security modules, Net-SNMP's access control extension, the running processes, the commands the agent runs and what they print, and the vendor copy tables (`SNMP_WITHHELD_SUBTREES`): an identifier inside one is never sent and is answered as a row typed `withheld` naming the subtree's root with no value, a walk or a table steps over every one its subtree contains, a walk inside one is refused, and the answer's notes name each and why.
4. **What is answered.** The device's values, rendered as the console renders them.
5. **Budgets.** A result past the row, byte or time budget is refused, never cut, and so is a walk the agent left unfinished.
6. **What an agent-mode session refuses.** The console, which reads any subtree, and the overview, whose connection and size figures are not figures an SNMP agent reports, each with its reason; health stays the console's own Get, a read an agent may send; the tree lists no object inside a withheld subtree, so grounding and `inspect_schema` offer no read it withholds.

The community is no principal: the agent's own view decides what it reaches, and the withheld subtrees are withheld whatever that view grants.
`run_snmp_read` takes no `offset`; a read past the budget names both ways to read on, a narrower subtree or the instances named with `get`.
The captures under `tests/fixtures/5.9.4/` hold what the fixture agent answered at this boundary (their `README.md` says how they were recorded).

## The MIB catalog

The package bundles ten MIB modules, each published in an IETF RFC under the IETF Trust's terms, listed with their notice lines in `src/mib-modules.json`; `src/mib.ts` and the build both read that one list, and the build writes the notices into `THIRD_PARTY_NOTICES.txt`.
`src/mib-names.ts` is the name index, and `src/mib-objects.ts` is generated by `scripts/generate-snmp-mib-objects.ts` from two inputs: `src/mib-names.ts` gives each object's identifier, and net-snmp 5.9.4's `snmptranslate -Td` over every descriptor of that index, read on standard input, gives what each object is (its syntax and textual convention, its access, its status, and a table entry's index or augmented entry).
The script's docblock names the fixture image, net-snmp's own MIB modules it reads and the command that reruns it; the generated file is committed and never edited by hand.

## The build

`node build.mjs --outdir <absolute directory>` bundles `src/index.ts`, the SDK included, into `dist/index.mjs` with esbuild, and writes `THIRD_PARTY_NOTICES.txt` beside it.
The bundle includes nothing from under `node_modules`, and the build refuses one that would, or one that lacks the valve or the guarded transport.

## Tests

`tests/unit` holds the package's modules, the manifest, the language data and the fixture's kit (`tests/unit/docker-kit.test.ts`), and `tests/integration` drives the record against a replay of `tests/fixtures/captures/agent.json` and the built bundle under Node.
`tests/live/snmp-evidence.ts` takes that capture again from a running fixture through a UDP relay.
`tests/live/snmp-live.ts` and `tests/live/snmp-mcp-read.ts` drive a built Studio that serves this package over its HTTP routes and its MCP endpoint against the fixture agent: their docblocks name the setup, and Studio's CI runs the first in its `SNMP live check` step.
The fixture is `tests/fixtures/docker/`: a real Net-SNMP agent built from a digest-pinned base with its two packages pinned by version, configured with recognisable values and an enforced community (`tests/fixtures/identity.ts` reads it), and run by its compose file.
Two of the legacy live probes are not carried, because they need fixtures a black box cannot make: the raw Set the agent boundary sent with the image's own `snmpset`, and the agent of the MCP boundary configured with five communities and planted markers; their frozen captures stay held by `tests/unit/agent-boundary.test.ts` and `tests/unit/mcp-boundary-capture.test.ts`.

## Known limitations

- A connection is SNMPv2c only: no connection field reaches the SNMPv3 security the package carries.
- A response whose answer would not fit one datagram is silence to the reader, which a v2c agent cannot tell apart from no agent; the console names every cause silence can have.
- The catalog is the ten bundled modules: a vendor module is not loaded, so a vendor object reads by its numeric identifier only.
