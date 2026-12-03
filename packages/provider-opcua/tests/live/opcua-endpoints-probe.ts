/**
 * Readiness probe for the OPC UA fixture: does the SERVER answer, not does a port accept.
 *
 * The `OPC UA read-only check` step of Studio's `.github/workflows/ci.yml` runs this as the second of two readiness
 * checks. A published port answers as soon as Docker's proxy binds it, so a TCP connect measures Docker rather than
 * the fixture; GetEndpoints measures the fixture. It runs on an unsecured channel and before any session exists, which
 * is what makes it cheap enough for a loop.
 *
 * It dials through the package's own library bridge, the driver chunk's entry imported first so the hostname guard is
 * installed before the library is evaluated, and through an egress service that admits every host and answers the
 * runtime's own resolver (tests/helpers/egress.ts), so the probe's one socket is opened as the package opens every one.
 *
 * Prints `GETENDPOINTS_OK <count>` and exits 0 when the server answered, exits 1 otherwise, so a caller can branch on
 * either the line or the status. Run from packages/provider-opcua: `bun run live:endpoints <endpoint URL>`.
 */
import "../../src/wire";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OPCUA_LIBRARY_BRIDGE } from "../../src/library";
import { readEndpointUrl } from "../../src/security";
import { passThroughEgress } from "../helpers/egress";

const endpointUrl = process.argv[2] ?? process.env.LIBREDB_OPCUA_LIVE_URL;
if (endpointUrl === undefined || endpointUrl === "") {
  console.error("Name the endpoint URL as the first argument or in LIBREDB_OPCUA_LIVE_URL; nothing was dialled.");
  process.exit(1);
}

const pkiRoot = mkdtempSync(join(tmpdir(), "opcua-probe-pki-"));
try {
  const { host, port } = readEndpointUrl(endpointUrl);
  const endpoints = await OPCUA_LIBRARY_BRIDGE.readEndpoints({
    endpointUrl,
    host,
    port,
    mode: "None",
    identity: "anonymous",
    pkiRoot,
    tunnelled: false,
    egress: passThroughEgress(),
  });
  // An empty list is an answer about a server that offers nothing, not a server that answered: the fixture publishes
  // seven, and a zero here would make the caller's loop pass on silence.
  if (!Array.isArray(endpoints) || endpoints.length === 0) {
    console.error(`the server at ${endpointUrl} answered GetEndpoints with no endpoint at all`);
    process.exitCode = 1;
  } else {
    console.log(`GETENDPOINTS_OK ${endpoints.length}`);
  }
} catch (error) {
  console.error(`${endpointUrl}: ${(error as Error).message}`);
  process.exitCode = 1;
} finally {
  rmSync(pkiRoot, { recursive: true, force: true });
}
