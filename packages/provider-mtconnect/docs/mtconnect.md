# MTConnect provider package

`@libredb/provider-mtconnect` is the MTConnect provider of LibreDB Studio as a provider package: read-only access to one MTConnect agent over its REST interface, its devices in the tree with their data items, conditions and assets, a closed console of nine GET routes, the overview panel, and the agent's bounded read with the agent's own adapter connections withheld.
It is built against contract 0.1 of `@libredb/provider-sdk`, and its build writes one ES module, `dist/index.mjs`, the manifest's `runtime.entry`.
Every fact below that the manifest states is the manifest's: `libredb-provider.json` is the source, and this page points to it rather than restating it where it can.

It writes nothing: the client offers one operation, a GET of a route from a closed table, with no method argument and no body parameter anywhere in it.
That is the shape rather than a setting, because an agent started with `AllowPut = true` accepts a PUT that sets an observation, and the table is what keeps Studio from sending one.

## The engine

The package serves one engine, `mtconnect`, displayed as MTConnect.
The manifest's `compatibility` names the MTConnect agent 2.8.0.4 at the image digest the fixture pins, and the tests also replay captures of the MTConnect Institute's public demo agent at 2.8.0.3.

| MTConnect | Studio |
|---|---|
| One agent | One connection |
| A device | A container of the tree, the one level |
| A data item | A Data item row under its device, opened with its value, timestamp and sequence columns |
| A data item of category CONDITION | A Condition row under its device |
| An asset | An object of the Asset kind, whose Source tab is the agent's stored document |
| An observation | A row of a result, one per observation |

The client is the package's own (`src/client.ts`), over the SDK's text transport (`@libredb/provider-sdk/net`), and the agent's XML is read by the SDK's bounded XML reader (`@libredb/provider-sdk/xml`) under the package's bounds (`src/xml-bounds.ts`).
The package has no run-time dependency.

## Connection

The connection's fields are the manifest's `connection.fields`: `host`, `port` and `apiPath`, with port 5000 by default.
`apiPath`, labelled Path prefix, holds the path a reverse proxy puts in front of the agent, such as `/mtc`; it must begin with `/` and may hold no empty, `.` or `..` segment.
There is no credential field: the agent's own interface takes none, and a proxy that asks for Basic answers with an HTML page rather than an MTConnect document, which the package names as what it is.

### TLS

`disable` is plain HTTP and every other mode is HTTPS with the shared panel's mode, CA and client certificate (`ctx.tls`); a client certificate needs its key and a key its certificate.

### SSH tunnel

Studio opens the tunnel before it opens the session, hands the package the tunnel's local end as the connection's `host` and `port`, and hands the far end as `tunnelFarEnd`.
The package dials the local end, while the certificate is checked against the far end, which is the agent the user named (`src/connection-options.ts`).

### Where Studio connects

Every request goes to the one host and port, under the Path prefix.
Every socket dials through the open's egress service (`src/egress.ts`), a call without the service dials nothing, and a refusal the service raises reaches Studio unchanged.
The transport never goes through a proxy variable and never follows a redirect.

## The calls

### Console execute

The console text is one request line, GET implied, with optional comment lines: `/probe`, `/current`, `/sample` and `/assets`, each for every device or for one (`/{device}/current`), and `/asset/{assetIds}`.
The routes and their query keys are the console data the manifest states (`editor.language.consoleData`), written from `src/routes.ts`, whose nine routes are each a read; Studio reads the route a request matches from that data with the console's own grammar.
Before any socket opens the package's guard (`src/guard.ts`) refuses, each in Studio's own sentence: a method other than GET, a second request line, a scheme or a host, a fragment, a trailing slash, a route outside the table, a device the agent does not serve, a key that is not the route's (the `device` key of `/assets` among them) or that the package does not send (the streaming keys `interval`, `heartbeat` and `frequency`, and `format`), a repeated key, a malformed escape, a sequence outside the buffer's window, a `count` of zero or past the buffer or the row cap, and a `path` outside the measured subset.
The agent ignores a key that is not its route's and takes the first of a repeated key, so each is refused rather than sent.

A session reads the buffer's window from `/current` when it opens, and a sequence the guard finds past that window is read once more against a fresh window before it is refused, so a session keeps reading as the buffer moves.
A result is read one observation a row, the values as the agent printed them, and a read is capped at 10,000 rows, with a cut result saying so.
Each route's answer is capped in bytes, and an answer whose root is no MTConnect document is refused by name.
A session keeps one request in flight, every session of the process at most four, with a queue of 64 (`src/limiter.ts`), because a careless read slows the agent the plant's own clients read too.
`console.execute` honours no `params` and no page, since a request line has no placeholder; a read-only execute is the agent's read (Agent mode and MCP below).

### The tree, the Source tab and the tree click

The tree lists the agent's devices from its device model (`GET /probe`), each holding three kinds: its data items, its conditions and its assets.
A data item describes itself with three columns, `value`, `timestamp` and `sequence`.
An agent's device model does not list its assets, so an editor session counts none under a device; an asset is read by its id.
An asset's Source tab is the agent's own answer to `GET /asset/{id}`, kept byte for byte (origin `stored`), and no other kind has a Source.
A tree click writes `GET /{device}/current`, after a comment line naming the item clicked, through the dialect's request function of the record's function table (`src/requests.ts`, `src/functions.ts`).

### Monitoring and health

Health is the Header of a fresh window read: the instance, the buffer size and the sequence window, with every field the agent cannot answer reading `unknown`.
The one panel the manifest offers (`facets.monitoring`) is the overview.

## Errors

A configuration refused before any request is the configuration kind, an agent that could not be reached the connection kind, a request the guard or the agent refused the query kind, and a deadline the timeout kind (`src/errors.ts`).
An agent's `MTConnectError` document is read on every route, and its message is answered with its error code.
A proxy's page where an MTConnect document was asked for is named as such, never read as XML.

## Agent mode and MCP

Agent mode and MCP's `run_mtconnect_read` read the agent through one boundary, held by the package (`src/agent-statement.ts`, `src/agent-read.ts`, `src/agent-withheld.ts`).
The request language is `mtconnectread`, stated as data in the manifest's `statementLanguageData`: its reader is the function table's `mtconnectAgentRequest` (`src/language.ts`, `src/functions.ts`), each refusal answered by the code of the rule that refused it with the sentence the manifest declares, and every text the agent and the MCP tool show is the manifest's.

1. **What a request may be.** One request line in the console's own grammar, GET implied, naming one of the nine routes, with the guard's rules and a `path` that tests only data item attributes for equality with a value a readable data item holds.
2. **What is sent.** Two GETs per read, one at a time: `/probe`, so the device the request names and the items withheld are decided from the model the agent serves now, then the request itself.
3. **What is withheld.** The agent's own adapter connections: the agent writes one `Adapter` component per adapter it reads, whose name, id, data item ids and `ADAPTER_URI` value carry the adapter's network address, so each such data item and observation is withheld and counted, never answered. Every URL's user name, password, query string and fragment in an asset or an asset reference reads `[withheld]`.
4. **What is answered.** An observation's value, timestamp and sequence and an asset's document, as the console renders them, an asset's document as XML text.
5. **Budgets.** A `count` past the row budget is refused before anything is sent; an answer past the row, byte or time budget is refused, never cut. The time budget is the call's deadline in whole seconds, and a read with no time left sends nothing.
6. **What an agent-mode session refuses.** The console, health and the overview, each with its reason; the tree withholds the adapter connections and lists no asset.

`run_mtconnect_read` takes no `offset`; a read past the budget names both ways to read on, a narrower `path` or a smaller `count`.
The captures under `tests/fixtures/mtconnect/2.8.0.4/` hold what digest-pinned agents answered at this boundary (their `README.md` says how).

## The build

`node build.mjs --outdir <absolute directory>` bundles `src/index.ts`, the SDK included, into `dist/index.mjs` with esbuild, and writes `THIRD_PARTY_NOTICES.txt` beside it.
The bundle includes nothing from under `node_modules`, and the build refuses one that would.

## Tests

`tests/unit` holds the package's modules, the manifest and the language data, and `tests/integration` drives the record against the captures of `tests/fixtures/mtconnect/` (`tests/fixtures/mtconnect/README.md` says where they come from) and the built bundle under Node.
`tests/live/mtconnect-live.ts` and `tests/live/mtconnect-mcp-read.ts` drive a built Studio that serves this package over its HTTP routes and its MCP endpoint against the fixture's agent: their docblocks name the setup, and Studio's CI runs the first with `--strict`.
`tests/live/mtconnect-evidence.ts` takes the captures again from a running fixture.
The fixture is the `mtconnect` and `mtconnect-adapter` services of Studio's `database-compose.yml`, which mount `tests/fixtures/docker/init`: the agent's configuration, the device model and the Python adapter that feeds it.
