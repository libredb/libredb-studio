/**
 * The child tests/integration/tls-identity.test.ts starts with `NODE_EXTRA_CA_CERTS` naming its run-time authority,
 * which the runtime reads only when it starts, so the mode that verifies against the runtime's own store
 * (verify-system) meets that authority. It opens one session's connection (`failedDial`) from the open's context it is
 * handed and prints the error's message as one line of JSON.
 *
 * Usage: bun tls-trust-child.ts '<JSON of { connection, tls, tunnelFarEnd }>'
 */
import type { RedisConnectionInput } from "../../src/connection-options";
import { failedDial } from "./tls-dial";

/** The ten seconds the child's open may take, on the runtime's own clock. */
const OPEN_MS = 10_000;

/** What the parent hands the child: the open's context but its profile and its time, which the child sets. */
export type TrustChildContext = Pick<RedisConnectionInput, "connection" | "tls" | "tunnelFarEnd">;

const context = JSON.parse(process.argv[2] ?? "{}") as TrustChildContext;
const error = await failedDial({
  ...context,
  readOnlyProfile: false,
  deadline: Date.now() + OPEN_MS,
  now: Date.now,
});
console.log(JSON.stringify({ message: error.message }));
