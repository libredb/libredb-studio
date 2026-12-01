/**
 * The child process of `openInTrustingChild` (tests/helpers/tunnel-tls.ts): started with NODE_EXTRA_CA_CERTS naming a
 * run-time CA, it opens the record in LIBREDB_TLS_CHILD_RECORD through the real `getOrCreateProvider`, with the
 * provider options in LIBREDB_TLS_CHILD_OPTIONS, and writes the class and message of the error the open raised, or
 * "opened", as JSON to the file LIBREDB_TLS_CHILD_REPORT names: its standard output carries Studio's log lines. It
 * exits on its own after writing.
 *
 * When LIBREDB_TLS_CHILD_TUNNEL_PORT names a port, the SSH tunnel pool is stood in by `fakeTunnel` forwarding to
 * 127.0.0.1 at that port, through bun's `mock.module`, which a plain bun process honours for a module imported after
 * it (measured on Bun 1.4.4); so the factory is imported only after the stand-in is in place.
 */
import { mock } from "bun:test";
import { writeFileSync } from "node:fs";
import type { DatabaseConnection } from "@/lib/types";
import { fakeTunnel } from "./tunnel-tls";

const text = process.env.LIBREDB_TLS_CHILD_RECORD;
if (text === undefined) throw new Error("LIBREDB_TLS_CHILD_RECORD names no record to open");
const reportFile = process.env.LIBREDB_TLS_CHILD_REPORT;
if (reportFile === undefined) throw new Error("LIBREDB_TLS_CHILD_REPORT names no file to write the report to");
const optionsText = process.env.LIBREDB_TLS_CHILD_OPTIONS;
if (optionsText === undefined) throw new Error("LIBREDB_TLS_CHILD_OPTIONS names no provider options");
const record = { ...(JSON.parse(text) as DatabaseConnection), createdAt: new Date() };

const tunnelPort = process.env.LIBREDB_TLS_CHILD_TUNNEL_PORT;
if (tunnelPort !== undefined) {
  const tunnel = fakeTunnel();
  tunnel.forwardTo(Number(tunnelPort));
  mock.module("@/lib/ssh/tunnel", () => tunnel.exports);
}
const { clearProviderCache, getOrCreateProvider } = await import("@/lib/db/factory");

let report: { outcome: string; message: string };
try {
  await getOrCreateProvider(record, JSON.parse(optionsText));
  report = { outcome: "opened", message: "" };
} catch (error) {
  report = { outcome: (error as Error).constructor.name, message: (error as Error).message };
}
await clearProviderCache();
writeFileSync(reportFile, JSON.stringify(report));
process.exit(0);
