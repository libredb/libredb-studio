# OPC UA boundary captures, OPC PLC 2.15.10

The two captures here are frozen evidence: what the agent path and MCP's `run_opcua_read` answered on the pinned fixture, recorded before OPC UA was served from this package.
The package's tests read them as they are, [`tests/unit/agent-boundary-capture.test.ts`](../../../unit/agent-boundary-capture.test.ts) and [`tests/unit/mcp-boundary-capture.test.ts`](../../../unit/mcp-boundary-capture.test.ts), and nothing writes them any more.

**Provenance.** Each was recorded by a script of Studio's legacy tree, `tests/live/opcua-agent-boundary.ts` and `tests/live/opcua-mcp-boundary.ts`, run through a `run.sh` kit beside its capture that started fresh containers of the pinned image (the image and flags of [`../../docker/README.md`](../../docker/README.md)) on loopback ports Docker picked, with a non-privileged user and an administrator whose passwords the kit generated for the run and never wrote.
The scripts drove Studio's legacy OPC UA provider and Studio's MCP tool handler in process, so they were deleted with the legacy provider when OPC UA moved into this package, and their kits with them, since a kit that only starts containers and calls a deleted script records nothing.
The captures were copied here byte for byte and compared equal to Studio's copies before those were deleted.

| Capture | What it holds |
|---|---|
| `agent-boundary/boundary.json` | What the agent path answered beneath read roots for an anonymous session, a user and an administrator, how each node id outside the roots compared with a missing twin, what the walk down from the roots cost, and what a raw Write and a raw Call, sent by the script on its own client and never by Studio, did |
| `mcp-boundary/boundary.json` | What `run_opcua_read` answered through the tool's own handler for each identity, the refused forms, the write control, the limits and the cancellation timings |

Neither holds a credential value.

**Recording them again.** When the fixture's server version changes, the captures are recorded again by a writer of this package, against the new image, into a directory named for its version; until one exists, these stay as they are.
The live checks of [`tests/live/`](../../../live/) drive a built Studio over HTTP and MCP instead, and record nothing.
