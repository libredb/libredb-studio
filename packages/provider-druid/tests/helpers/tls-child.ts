/**
 * The child tests/unit/tls.test.ts starts with `NODE_EXTRA_CA_CERTS` naming its test authority, which the runtime reads
 * only when it starts: each case dials 127.0.0.1 over HTTPS through the package's request, its certificate checked
 * against the case's identity, and the child prints every case's outcome as one line of JSON.
 *
 * Usage: bun tls-child.ts '<JSON list of { name, port, identity, tunnelled }>'
 */
import { lookup as dnsLookup } from "node:dns";
import type { LookupFunction } from "node:net";
import { openHttpTransport } from "../../src/http-transport";
import { DruidTransportError } from "../../src/transport";

/** One dial: the listener's port, the name its certificate is checked against, and whether that is a tunnel's far end. */
export interface TlsCase {
  readonly name: string;
  readonly port: number;
  readonly identity: string;
  readonly tunnelled: boolean;
}

/** What one dial answered: the statement's answer, or the failure's kind, category and words. */
export type TlsOutcome =
  | { readonly ok: true }
  | { readonly ok: false; readonly failure: unknown; readonly category: unknown; readonly message: string };

const cases = JSON.parse(process.argv[2] ?? "[]") as TlsCase[];
const outcomes: Record<string, TlsOutcome> = {};
for (const one of cases) {
  const transport = openHttpTransport(
    { host: "127.0.0.1", port: one.port, secure: true, identity: one.identity, tunnelled: one.tunnelled },
    () => dnsLookup as unknown as LookupFunction,
  );
  try {
    // oxlint-disable-next-line no-await-in-loop -- one dial at a time, so each outcome is its own case's.
    await transport.query("SELECT 1", { signal: AbortSignal.timeout(10_000) });
    outcomes[one.name] = { ok: true };
  } catch (error) {
    outcomes[one.name] = {
      ok: false,
      failure: error instanceof DruidTransportError ? (error.failure ?? null) : "not a transport error",
      category: error instanceof DruidTransportError ? error.category : null,
      message: (error as Error).message,
    };
  } finally {
    // oxlint-disable-next-line no-await-in-loop -- each dial's sockets are destroyed before the next one dials.
    await transport.close();
  }
}
console.log(JSON.stringify(outcomes));
