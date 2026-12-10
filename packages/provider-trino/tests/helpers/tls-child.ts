/**
 * The child tests/unit/tls.test.ts starts with `NODE_EXTRA_CA_CERTS` naming its test authority, which the runtime reads
 * only when it starts: each case dials 127.0.0.1 over HTTPS through the package's transport, its certificate checked
 * against the case's identity, and runs one statement to completion, so a case that is admitted also follows the
 * coordinator's next link. The child prints every case's outcome as one line of JSON.
 *
 * Usage: bun tls-child.ts '<JSON list of { name, port, identity, tunnelled, user?, password? }>'
 */
import { lookup as dnsLookup } from "node:dns";
import type { LookupFunction } from "node:net";
import { TrinoHttpTransport } from "../../src/http-transport";
import { TRINO_DIALECT, TrinoTransportError } from "../../src/transport";

/** One dial: the listener's port, the name its certificate is checked against, and whether that is a tunnel's far end. */
export interface TlsCase {
  readonly name: string;
  readonly port: number;
  readonly identity: string;
  readonly tunnelled: boolean;
  readonly user?: string;
  readonly password?: string;
}

/** What one dial answered: the statement's rows, or the failure's category and words. */
export type TlsOutcome =
  | { readonly ok: true; readonly rows: unknown[] }
  | { readonly ok: false; readonly category: unknown; readonly message: string };

const cases = JSON.parse(process.argv[2] ?? "[]") as TlsCase[];
const outcomes: Record<string, TlsOutcome> = {};
for (const one of cases) {
  const transport = new TrinoHttpTransport(
    TRINO_DIALECT,
    {
      host: "127.0.0.1",
      port: one.port,
      secure: true,
      identity: one.identity,
      tunnelled: one.tunnelled,
      ...(one.user === undefined ? {} : { user: one.user }),
      ...(one.password === undefined ? {} : { password: one.password }),
    },
    () => dnsLookup as unknown as LookupFunction,
  );
  try {
    // oxlint-disable-next-line no-await-in-loop -- one dial at a time, so each outcome is its own case's.
    const result = await transport.query("SELECT 1", { signal: AbortSignal.timeout(10_000) });
    outcomes[one.name] = { ok: true, rows: result.rows };
  } catch (error) {
    outcomes[one.name] = {
      ok: false,
      category: error instanceof TrinoTransportError ? error.category : "not a transport error",
      message: (error as Error).message,
    };
  } finally {
    // oxlint-disable-next-line no-await-in-loop -- the case's sockets are destroyed before the next case dials.
    await transport.close();
  }
}
console.log(JSON.stringify(outcomes));
