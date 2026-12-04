/**
 * The kit: the two names Studio's node transport binds beside the SDK's transports, which a provider package needs
 * neither of.
 *
 * Studio's core cannot reach a file of a workspace package that its entry does not export, so these are exported:
 * `optedIn`, the check of a transport opt-in that Studio's text transport binding reads before it builds its lookup,
 * and `selectedHeaders`, the byte transport's response-header selection, which Studio re-exports so its byte tests
 * test the 16384-character total directly. The kit holds exactly the names Studio's node transport imports
 * (tests/unit/db/http/net-shared-implementations.test.ts), so it cannot grow ahead of a consumer.
 */
export { selectedHeaders } from "./byte-transport";
export { optedIn } from "./failures";
