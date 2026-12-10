# Modbus provider package

`@libredb/provider-modbus` is the Modbus provider of LibreDB Studio as a provider package: read-only Modbus TCP reads of a device or a gateway through the register map a connection keeps, the map's points as the object tree, and the agent's reads paced per device and bounded per run.
It is built against contract 0.1 of `@libredb/provider-sdk`, and its build writes one ES module, `dist/index.mjs`, the manifest's `runtime.entry`.
Every fact below that the manifest states is the manifest's: `libredb-provider.json` is the source, and this page points to it rather than restating it where it can.

It writes nothing, and read-only is structural rather than a mode: the encoder builds four read function codes (Read Coils, Read Discrete Inputs, Read Holding Registers, Read Input Registers) and Read Device Identification (43/14), none of which takes a function code from its caller (`src/pdu.ts`).
A valve re-reads every outbound frame before it is written to the socket and refuses every other function code (`src/valve.ts`), which the manifest names as the editor write path's proof.

## The engine

The package serves one engine, `modbus`, displayed as Modbus.
The manifest's `compatibility` names the fixture it was tested against, `oitc/modbus-server` 2.3.0 at the digest the package's compose file pins (`tests/fixtures/docker/README.md`); its product is the engine's own name, so it declares no wire-compatible relative.

Modbus has no discovery: no request lists the units, tables, registers or names a device holds, and no register carries a name, a type or a unit.
So the object tree is built from the register map the connection keeps, never from the device, and a connection with no map can read only by address.

| Modbus | Studio |
|---|---|
| One device or gateway address | One connection |
| A unit id behind it | A unit in the tree, the one container level |
| The four tables | The four object kinds: coil, discrete input, input register, holding register |
| A point the register map names | A row of its table's kind under its unit |

## Connection

The connection's fields are the manifest's `connection.fields`: `host`, `port` and `registerMap`, with port 502 by default.
There is no credential field of any kind, because Modbus TCP defines no authentication.
The register map is Modbus's own declared field (`connection.declaredFields`): a JSON list of points, each with its name, unit id, table, zero-based PDU address, type and optional unit of measure, stored public, since it holds no credential (`src/register-map.ts`).
A map is read at most 64 KiB long, and a fault in it is refused as configuration, naming the point it is in.
A connection that keeps no map opens with the manifest's empty register map caution: the address answered a TCP connection, and nothing was read from the device.

### TLS

MODBUS/TCP Security listens on port 802, and a device there is reached by naming that port: the connection's own port is always dialled.
The SSL panel's modes are the manifest's `connection.tls.modes`: `disable` is plain TCP, `require` encrypts without checking the certificate, and each `verify-` mode checks the chain and the host name; a client certificate and key are given both or neither (`src/connection-options.ts`).
Revocation is not checked.
Measured on 13 October 2026: a stapled OCSP response saying revoked still completes the connection under Node, and under Bun it never reaches the application.

### SSH tunnel

Studio opens the tunnel before it opens the session, hands the package the tunnel's local end as the connection's `host` and `port`, and hands the far end as `tunnelFarEnd`.
The package dials the local end, and checks the device's certificate against the far end's host.

### Where Studio connects

Every read, the open's dial and health each open a socket of their own and destroy it when they end, so nothing is held open between reads and a device that serves one client at a time stays free for the plant's own client.
Every socket dials through the open's egress service (`src/client.ts`), and a refusal the service raises reaches Studio unchanged; a dial handed no egress service is refused before any socket opens.
A dial has 3 s and each request 3 s, and a device that answers nothing is a timeout rather than a socket left waiting (`src/constants.ts`).

## The calls

### Console execute

The console text is one JSON object in one of three shapes, told apart by its keys and never guessed (`src/request.ts`):

- `{"read": ["name", ...]}` reads points the register map names, in as few block reads as the protocol allows, a block split wherever the map names no register (`src/plan.ts`);
- `{"unit": 1, "table": "holding_register", "address": 0, "count": 10}` reads one block of one table, unit 1 to 255, at most 125 registers or 2,000 bits, and may add `type`, `wordOrder` and `byteOrder` to decode registers;
- `{"identify": "basic"}` reads the device identification objects at the basic, regular or extended level.

An unknown key, a table Modbus does not have, a type the package does not decode, a count that does not divide by the type's span and a range that ends past the table are each refused before anything is dialled, naming what is wrong.
A point read answers `point`, `unit`, `table`, `address`, `type`, `raw`, `value` and `unit_of_measure`; a range read answers `unit`, `table`, `address`, `raw` and `value`; identification answers `object_id`, `name` and `value` (`src/read.ts`).
`console.execute` honours `readOnly`, and an agent-mode session runs its reads through the agent's read below.
It honours `offset` too, and applies the console's page to the read it sends (`src/page.ts`): a range is paged by its addresses, so a later page reads the next addresses of the same range and none past it, a points read by the names in the order the request gives them, and an identification read after its walk; the console's Load More reaches every row of one read.
The `address` column is exempt from masking (the grant's `maskingExemptColumns`): it is the PDU register number the row answered for, not a postal address.

### The tree, the tree click and Generate Query

The tree lists the map's units, and under each unit the map's points of each of the four kinds; a count with no map is unavailable rather than zero, since a zero would be a claim about the device Modbus cannot support (`src/tree.ts`, `src/objects.ts`).
A point click and Generate Query both write the one read request for the clicked point, `{"read": ["name"]}`, and a unit with no point writes a range by address at that unit; both are the dialect's request function of the record's function table (`src/requests.ts`, `src/functions.ts`).

### Health

Health reads the point the map names first, at its unit, or with no map makes a bare dial: a TCP connect alone is not health, since a gateway accepts a connection for a unit that is absent behind it.
No monitoring panel is offered.

## Errors

A fault in the console request is a query failure, a fault in the register map or a value that will not decode as the map declares it is a configuration failure, a socket that errors, closes or carries an unreadable frame is a connection failure, and a device's silence is a timeout (`src/errors.ts`).
A device's exception response is answered with the sentence the protocol's exception code means, such as an address the device does not have or a gateway that found no path to the unit (`EXCEPTION_SENTENCES` in `src/pdu.ts`).
The valve's own defect and the egress service's refusal rise as themselves, since neither is the user's to fix.

## Agent mode

Agent mode reads the device through the same request builders and the same valve as the console; there is no other way to the socket.
The request language is `modbusread`, stated as data in the manifest's `statementLanguageData`: its reader is the function table's `modbusAgentRequest` (`src/language.ts`), each refusal answered by the code of the rule that refused it with the sentence the manifest declares, and a request is read with no register map in hand, the map's names being checked when the read runs.

- Agent reads of one device never overlap across every run and connection of the server process, and a fixed 1,000 ms gap follows each from its socket's close, so the plant's own client can reach a device that serves one client at a time (`src/agent-pacing.ts`); the pacer is a field of the provider the record holds, built once per process.
- One run sends at most 64 device requests, charged to the run's read allowance the call context hands, and a read past that bound is refused (`src/agent-read.ts`).
- A read past the row, byte or time budget is refused, never truncated, and a read whose turn on the device would come after its deadline is refused before anything is sent.

MCP has no Modbus tool: the grant is not exposable, because MCP has no run, so nothing would bound a client's device requests across calls; a cancelled call keeps the device's lane until its read's own deadline; and no MCP surface lists the register map's points (backlog B160).

## The build

`node build.mjs --outdir <absolute directory>` bundles `src/index.ts`, the SDK included, into `dist/index.mjs` with esbuild, and writes `THIRD_PARTY_NOTICES.txt` beside it.
The package has no run-time dependency: its client is its own, over `node:net` and `node:tls`.

## Tests

`tests/unit` holds the package's modules, the manifest, the language data and the fixture's kit, and `tests/integration` drives the record against fake devices the package's helpers write (`tests/helpers/fake-device.ts`), over TLS too, and the built bundle under Node.
`tests/fixtures/2.3.0/agent-boundary/boundary.json` is the frozen capture of what the agent path met at the pinned fixture and at a single-client libmodbus device; its README says how it was recorded.
`tests/live/modbus-live.ts` drives a built Studio that serves this package over its HTTP routes against the fixture, by hand or in CI's Modbus live check: its docblock names the setup, and it does not carry the boundary capture's raw write probes or the single-client lockout, which need the frozen kit's devices and an agent run.
`tests/live/modbus-ready-probe.ts` asks whether something speaks Modbus at an address, and whether its tables are the fixture's, with frames built by hand.
The fixture is the compose file and the configuration `tests/fixtures/docker/README.md` describes.
