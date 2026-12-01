/**
 * The child process of `openInTrustingChild` (tests/helpers/tunnel-tls.ts): started with NODE_EXTRA_CA_CERTS naming a
 * run-time CA, it opens the record in LIBREDB_TLS_CHILD_RECORD through the real `getOrCreateProvider` and writes the
 * class and message of the error the open raised, or "opened", as JSON to the file LIBREDB_TLS_CHILD_REPORT names: its
 * standard output carries Studio's log lines. It exits on its own after writing.
 */
import { writeFileSync } from "node:fs";
import { clearProviderCache, getOrCreateProvider } from "@/lib/db/factory";
import type { DatabaseConnection } from "@/lib/types";

const text = process.env.LIBREDB_TLS_CHILD_RECORD;
if (text === undefined) throw new Error("LIBREDB_TLS_CHILD_RECORD names no record to open");
const reportFile = process.env.LIBREDB_TLS_CHILD_REPORT;
if (reportFile === undefined) throw new Error("LIBREDB_TLS_CHILD_REPORT names no file to write the report to");
const record = { ...(JSON.parse(text) as DatabaseConnection), createdAt: new Date() };

let report: { outcome: string; message: string };
try {
  await getOrCreateProvider(record);
  report = { outcome: "opened", message: "" };
} catch (error) {
  report = { outcome: (error as Error).constructor.name, message: (error as Error).message };
}
await clearProviderCache();
writeFileSync(reportFile, JSON.stringify(report));
process.exit(0);
