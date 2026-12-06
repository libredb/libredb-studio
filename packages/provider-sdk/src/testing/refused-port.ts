/**
 * The loopback port a test dials when it needs the operating system to refuse a connection.
 *
 * A port a test bound on port 0, read and closed again is not refused for long: under a parallel test runner another
 * process's bind on port 0 can be handed the same port before the dial, and the dial then reaches that live listener.
 * Port 4 is never handed out that way, on any of the three platforms the tests run on.
 *
 * On Linux it lies below `net.ipv4.ip_unprivileged_port_start` (1024 by default), so no unprivileged process can bind
 * it, and outside `net.ipv4.ip_local_port_range` (32768 to 60999 by default), so no bind on port 0 and no outgoing
 * connection's local port is ever it, for TCP and UDP alike. On macOS the ephemeral range is
 * `net.inet.ip.portrange.first` to `net.inet.ip.portrange.last` (49152 to 65535 by default) for TCP and UDP, and Node
 * and Bun never ask for the low range below 1024. On Windows the dynamic port range is 49152 to 65535 by default for
 * TCP and for UDP; a refused loopback connect takes about 2 seconds there, because Windows retries the SYN after the
 * reset, so a test runs such dials concurrently. IANA lists port 4 as unassigned, and it is not on the Fetch standard's
 * bad port list, which makes Node's `fetch` refuse port 1 before any dial.
 *
 * macOS and Windows let an unprivileged process bind a port below 1024 explicitly, so a test must never bind this one;
 * tests/unit/no-bind-then-close-port.test.ts refuses a `listen` or `bind` call on it in the repository.
 */
export const REFUSED_LOOPBACK_PORT = 4;
