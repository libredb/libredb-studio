# MTConnect agent 2.8.0.4 boundary captures

Two captures of what an MTConnect agent of the pinned image answered at the boundary agent mode and MCP read through, recorded on 2026-11-01 and 2026-11-02 from the fixture's adapter (`tests/fixtures/docker/init`) and agents of `mtconnect/agent:2.8.0.4@sha256:c42f90850ab70d65ae5e73b14392b3041ed51065bd7bf287658db6f7260df641`.

- `agent-boundary/boundary.json` is the agent path's boundary: two agents, one with the fixture's own `agent.cfg` (`AllowPut = false`) and one with `AllowPut = true`, read through the agent's closed table of nine GET routes, with the raw PUT, POST and `/cancel` requests the recorder sent itself.
- `mcp-boundary/boundary.json` is MCP's `run_mtconnect_read` boundary: the same two agents and a third with an MQTT sink, read through MCP, with the timeout and cancel probes.

Both are frozen evidence.
They name the adapter's directory by its path in Studio at the time, `docker/mtconnect-init`, which is this package's `tests/fixtures/docker/init` now.
Studio's legacy scripts `tests/live/mtconnect-agent-boundary.ts` and `tests/live/mtconnect-mcp-boundary.ts` recorded them, at the parent of the move into this package (4a746601f), by driving the legacy provider's classes; those scripts left Studio with the legacy provider and were not ported.
Each `run.sh` beside a capture starts the containers its capture was taken on, waits until they are ready and removes them; it records nothing.
The package's black-box live checks, `tests/live/mtconnect-live.ts` and `tests/live/mtconnect-mcp-read.ts`, read a running Studio through its HTTP routes and MCP endpoint instead (`docs/mtconnect.md`, "Tests").
