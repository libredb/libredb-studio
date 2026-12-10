# Weaviate captures

What the Weaviate provider sent to the fixture servers of [`tests/fixtures/docker/README.md`](./docker/README.md), what each server answered, and what each provider call returned or threw, one scenario per file.
The integration test `tests/integration/weaviate-provider.test.ts` replays these files through the record over a transport that answers from them; no test here reaches a live server.

## Where they come from

Studio's legacy Weaviate provider wrote every file, `<service>/<scenario>.json`, one per scenario of `tests/helpers/scenarios.ts`, with Studio's `tests/live/weaviate-evidence.ts`, which drove the legacy provider's classes and left the repository with them when Weaviate moved into this package.
The files are kept as that writer left them, byte for byte: each outcome names a failure by the legacy provider's class, which `LEGACY_ERROR_KINDS` in `tests/helpers/scenario.ts` reads as the error kind the package raises.
Each file records the image, its digest, the server version, the date, the runtime and the credential the scenario used, the transport each connect built, every exchange (method, path, body, then the answer or the error the transport threw) and every outcome (a value, or an error's class and message).
A credential header is recorded as `Bearer <key>`, never as its value, and the writer refused to write a file that held any key it read.

## The scenarios

- `surface`: the tree, the columns, the Source and the panels, on `weaviate` (1.40.2), `weaviate-1-38`, `weaviate-1-37` and `weaviate-nographql`.
- `reads`: every read route, the tenant guard and the not-found answers, on 1.40.2 and 1.37.4.
- `searches`: BM25, hybrid at `alpha` 0, near-vector, near-object and aggregates in the REST shape, run over REST on 1.40.2 and over GraphQL on 1.38.22 and 1.37.4.
- `refusals`: what is refused before anything is sent.
- `weaviate-auth`: the `viewer` user, the root user, a wrong key and no key.
- `weaviate-tls`: the `viewer` user over TLS with the fixture's CA, and plain HTTP to the TLS port.

## The agent boundary and the data scope

`1.40.2/agent-boundary/` and `1.40.2/data-scope/` hold what digest-pinned 1.40.2 servers answered requests sent raw, past every Studio check.
Each directory's `run.sh` starts its servers, runs its probe (`agent-boundary-probe.mjs` or `data-scope-probe.mjs` beside this file) and removes the servers; the probe writes one capture per request into the directory and refuses to write a file that holds any key it saw.
Neither imports anything of Studio's or of this package, so either re-records its captures as it stands.

## Checking a live server

The captures are not re-recorded against the package: what the package answers today is held by the live checks of `tests/live/`, which drive a built Studio that serves this package over its HTTP routes and its MCP endpoint (`bun run live:weaviate` and `bun run live:mcp-read`, each file's docblock says how to set it up).
