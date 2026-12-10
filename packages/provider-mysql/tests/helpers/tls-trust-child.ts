/**
 * The child tests/integration/tls-identity.test.ts starts with `NODE_EXTRA_CA_CERTS` naming its run-time authority,
 * which the runtime reads only when it starts: verify-system checks the chain against the runtime's own store, so its
 * cases need a runtime that trusts the authority from its start. It opens one session (`MysqlSession.connect`, the real
 * `mysql2` of the workspace install) from the open's context it is handed, and prints how the open ended as one line of
 * JSON: the failure's contract kind and words, or `opened`.
 *
 * Usage: bun tls-trust-child.ts '<JSON of { connection, tls, tunnelFarEnd }>'
 */
import type { OpenContext } from "@libredb/provider-sdk/calls";
import { MysqlError } from "../../src/errors";
import { MysqlSession } from "../../src/session";
import { openContext } from "./open-context";

/** What the parent hands the child: the open's connection, its TLS panel and the tunnel's far end. */
export type TrustChildContext = Pick<OpenContext, "connection" | "tls" | "tunnelFarEnd">;

/** How the open ended: the failure's contract kind, or `opened`, beside its words. */
export interface ChildOpen {
  readonly outcome: string;
  readonly message: string;
}

const { connection, ...rest } = JSON.parse(process.argv[2] ?? "{}") as TrustChildContext;
const session = new MysqlSession(openContext(connection, rest));
let ended: ChildOpen;
try {
  await session.connect();
  ended = { outcome: "opened", message: "" };
  await session.disconnect();
} catch (error) {
  if (!(error instanceof MysqlError)) throw error;
  ended = { outcome: error.kind, message: error.message };
}
console.log(JSON.stringify(ended));
