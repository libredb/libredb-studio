# The agent boundary capture at oitc/modbus-server 2.3.0

`boundary.json` is frozen evidence: what the agent's read path met at the pinned fixture and at a single-client libmodbus device, recorded by Studio's legacy capture script, `tests/live/modbus-agent-boundary.ts`, at 242a431e9, the parent of the change that moved the provider into this package.
That script drove the legacy provider's classes and imported Studio's core, so it did not move with the provider and nothing in this package writes the capture again.

It holds the reads the agent sent and what each answered, the requests refused before anything was sent, the pacing between two agent reads of one device, the lockout a single-client device puts on a second client while a first holds its socket, and the raw write requests sent on a socket of the capture's own, never by Studio, with what the device answered and whether the write changed its table.
`tests/unit/agent-boundary.test.ts` reads it.

`run.sh` brings up the same two devices, the pinned fixture with `../../docker/modbus_server.json` and the device `single-client/` builds, each on its own loopback port with a memory limit, and waits until both answer the fixture's tables, so the capture's facts can be probed again by hand.
It records nothing.
