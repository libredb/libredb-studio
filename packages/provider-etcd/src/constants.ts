/**
 * The etcd provider's fixed numbers and names that modules on both sides of the package's lazy boundary read, in one
 * pure module that imports nothing: the record reads the client port without loading the connection reader, which is
 * on the driver's side (connection-options.ts, build-steps.mjs).
 */

/** The client port etcd listens on (spec 6.1), for a connection that names no port. */
export const ETCD_DEFAULT_PORT = 2379;

/**
 * The fixed override for an IP identity: a name that is not an IP (spec E5). `.invalid` is reserved (RFC 6761), so the
 * name belongs to no host; R07 measured it, with a server identity check that verifies the IP, connecting under Node
 * 24.14.0, 26.7.0 and 26.10.0 and Bun 1.4.2 (`07-MEASUREMENTS-grpc.md`, the iponly log).
 */
export const ETCD_IP_SERVER_NAME = "etcd.invalid";

/**
 * The channel's maximum receive size M (spec 5.4, E14): four times grpc-js 1.14.7's own default of 4 MiB and twice the
 * byte budget B of 8 MiB. A get page whose answer is past M is asked again with half its limit (execute.ts readPage),
 * so only a get page of one key past M, or any other answer past M, fails naming the cap rather than filling the
 * process. Kept by Task 22's measurement on 2026-10-01 (KE4: gets of twenty 1 MiB values and of 64 KiB values stopped
 * at B with 7 and 127 rows in 99 and 48 ms).
 */
export const ETCD_RECEIVE_CAP_BYTES = 16 * 1024 * 1024;
