/**
 * The child tests/integration/tls-identity.test.ts starts with `NODE_EXTRA_CA_CERTS` naming its run-time authority,
 * which the runtime reads only when it starts: `verify-system` trusts the runtime's own store, never a CA the panel
 * carries. It opens one session (`PostgresSession.connect`, the real `pg` of the workspace install, dialled through
 * the recording egress service of ./open-context.ts) from the open's context it is handed, and prints how the open
 * ended as one line of JSON: the failure's contract kind and words, or `opened`. A copy of SQL Server's package helper
 * (packages/provider-mssql/tests/helpers/tls-trust-child.ts at 704cd08d5) over PostgreSQL's session.
 *
 * Usage: bun tls-trust-child.ts '<JSON of { connection, tls, tunnelFarEnd }>'
 */
import type { OpenContext } from "@libredb/provider-sdk/calls";
import { PostgresError } from "../../src/errors";
import { PostgresSession } from "../../src/session";
import { openContext } from "./open-context";

/** What the parent hands the child: the open's connection, its TLS panel and the tunnel's far end. */
export type TrustChildContext = Pick<OpenContext, "connection" | "tls" | "tunnelFarEnd">;

/** How the open ended: the failure's contract kind, or `opened`, beside its words. */
export interface ChildOpen {
  readonly outcome: string;
  readonly message: string;
}

const { connection, ...rest } = JSON.parse(process.argv[2] ?? "{}") as TrustChildContext;
const session = new PostgresSession(openContext(connection, rest));
let ended: ChildOpen;
try {
  await session.connect();
  ended = { outcome: "opened", message: "" };
  await session.disconnect();
} catch (error) {
  if (!(error instanceof PostgresError)) throw error;
  ended = { outcome: error.kind, message: error.message };
}
console.log(JSON.stringify(ended));
