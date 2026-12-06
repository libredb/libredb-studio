# The frozen boundary captures of Net-SNMP 5.9.4

The two captures under this directory are frozen evidence, byte copies of what Studio's recording kits wrote before SNMP moved into this package.
Each was recorded against the fixture agent that `tests/fixtures/docker/` builds (Net-SNMP snmpd 5.9.4 on the pinned Debian base), by a writer in Studio's `tests/live/` that a `run.sh` beside the capture started.

- `agent-boundary/boundary.json` was written by Studio's `tests/live/snmp-agent-boundary.ts`.
  It holds what the agent answered the agent mode's reads, the withheld subtrees read raw, the statements refused or answered withheld that reached the agent not at all, the over-budget refusal, and a raw Set sent with the image's own `snmpset`, kept as the agent's reason only.
  `tests/unit/agent-boundary.test.ts` reads it.
- `mcp-boundary/boundary.json` was written by Studio's `tests/live/snmp-mcp-boundary.ts`.
  It holds what `run_snmp_read` answered on an agent configured for that run alone, with five communities made per run and markers planted where a credential would sit: a raw census, the reads, the withheld subtrees, a walk that crosses the running processes, the agent's view as the scope, the refused forms, a raw Set as the positive control, and the timeout and cancel limits.
  `tests/unit/mcp-boundary-capture.test.ts` reads it.

Neither capture records a community or a marker: an answer is recorded as its figures and as whether it carried one.

The two writers and their kits were deleted when SNMP moved into this package, because they drove Studio's legacy provider and Studio's MCP handler, which no longer exist, and a kit whose writer is gone records nothing.
What a black box can read again is read by `tests/live/snmp-live.ts` and `tests/live/snmp-mcp-read.ts` through a built Studio; the raw Set and the planted-marker agent need fixtures a black box cannot make, so these captures stay as they were recorded.
When the engine version changes, re-recording is a writer in this package over the provider's record, written for that version, and its captures go in a directory named for it.
