/**
 * The plaintext rule of an S3 connection, checked before any socket is opened: a request, signed or unsigned, never
 * travels in the clear to a host that is not this machine, unless an SSH tunnel carries the connection or its consent
 * box (Connect without TLS, `allowInsecureAuth`) is ticked. Unsigned requests are held to it too, because bucket and
 * object names, listings and previews cross the path as well, and a signed request can be replayed by whoever reads it;
 * so the rule is S3's own, never Studio's plaintext-secret refusal, whose sentence speaks of a password. The sentence
 * never repeats the host.
 *
 * The caller states the facts from the call's context: `tls` from the connection's SSL mode, `tunnelled` from the far
 * end Studio hands on when it opened a tunnel, `consent` from the connection's box, and `host` as the connection names
 * it, the far end under a tunnel. The loopback predicate is the Qdrant package's copy of MQTT's package's, which
 * answers as Studio's own `isLoopbackHost` does.
 */
import { BlockList, isIP } from "node:net";

/** The loopback networks: the only addresses a request may reach in the clear without the consent box. */
const loopback = new BlockList();
loopback.addSubnet("127.0.0.0", 8, "ipv4");
loopback.addSubnet("::1", 128, "ipv6");

/**
 * An IPv6 address as eight four-digit groups, an IPv4 tail folded into the last two, so two spellings of one address
 * compare equal. The input is an address `isIP` read as family 6.
 */
function expandIPv6(host: string): string {
  let address = host.toLowerCase();
  const ipv4Tail = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(address);
  if (ipv4Tail) {
    const [a, b, c, d] = ipv4Tail.slice(1).map(Number) as [number, number, number, number];
    address = `${address.slice(0, ipv4Tail.index)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [head, tail] = address.split("::") as [string, string | undefined];
  const left = head === "" ? [] : head.split(":");
  const right = tail === undefined || tail === "" ? [] : tail.split(":");
  const zeros = tail === undefined ? [] : Array<string>(8 - left.length - right.length).fill("0");
  return [...left, ...zeros, ...right].map((group) => group.padStart(4, "0")).join(":");
}

/**
 * Whether a host is this machine: an address in the loopback networks, bare or IPv4-mapped, or the exact name
 * `localhost` in any case, and nothing else. Brackets around an IPv6 literal are stripped first.
 */
export function isLoopbackHost(host: string): boolean {
  const address = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
  if (address.toLowerCase() === "localhost") return true;
  const family = isIP(address);
  if (family === 4) return loopback.check(address, "ipv4");
  if (family !== 6) return false;
  const groups = expandIPv6(address).split(":");
  const mapped = groups.slice(0, 5).every((group) => group === "0000") && groups[5] === "ffff";
  if (!mapped) return loopback.check(address, "ipv6");
  const [high, low] = [groups[6] as string, groups[7] as string];
  const octets = [high.slice(0, 2), high.slice(2), low.slice(0, 2), low.slice(2)];
  return loopback.check(octets.map((octet) => Number.parseInt(octet, 16)).join("."), "ipv4");
}

/** The refusal of a request that would travel in the clear; it never repeats the host. */
export const S3_PLAINTEXT_REFUSAL =
  "This connection would reach a host that is not this machine over plain HTTP, where anyone on the path can read bucket and object names, listings and previews, and replay a signed request. Choose an SSL mode under SSL / TLS, connect through an SSH tunnel, or tick Connect without TLS. Nothing was sent.";

/** The refusal of a connection whose requests would travel in the clear, or undefined where they may go. */
export function plaintextRefusal(connection: {
  readonly host: string;
  readonly tunnelled: boolean;
  readonly tls: boolean;
  readonly consent: boolean;
}): string | undefined {
  const { host, tunnelled, tls, consent } = connection;
  if (tls || tunnelled || consent || isLoopbackHost(host)) return undefined;
  return S3_PLAINTEXT_REFUSAL;
}
