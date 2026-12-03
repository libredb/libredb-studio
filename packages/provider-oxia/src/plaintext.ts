/**
 * The refusal of a password or token that would cross the network without TLS, checked before any channel is opened.
 *
 * The rule is Studio's for every engine that carries a secret, and the package states its own copy, since it imports
 * nothing of Studio's: a secret over no TLS is refused unless the host is this machine or an SSH tunnel carries the
 * connection, and the sentence never repeats the host. The loopback predicate is MQTT's package's, the sentence
 * Studio's, with the name the legacy Oxia provider gave the secret, `token`. The consent box, `allowInsecureAuth`, is
 * the caller's to read: connection-options.ts appends its clause, and lets the token travel when it is ticked.
 *
 * The caller states the facts from the call's context: `tls` from the connection's SSL mode, `tunnelled` from the far
 * end Studio hands on when it opened a tunnel, and `host` as the connection names it, the far end under a tunnel.
 */
import { BlockList, isIP } from "node:net";

/** The loopback networks: the only addresses a password may reach in the clear. */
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

/** What the refusal calls the secret: the password box, which the dialog labels Token. */
const SECRET_LABEL = "token";

/** Studio's sentence for a secret refused in the clear, which never repeats the host. */
const SECRET_REFUSAL =
  `This connection would send its ${SECRET_LABEL} without TLS to a host that is not this machine, where anyone on the ` +
  `path can read it. Choose an SSL mode under SSL / TLS, connect through an SSH tunnel, or, if authentication is ` +
  `off on this server, clear the ${SECRET_LABEL}.`;

/** The refusal of a secret that would travel in the clear, or undefined where it may go. */
export function plaintextSecretRefusal(connection: {
  readonly host: string;
  readonly tunnelled: boolean;
  readonly tls: boolean;
  readonly hasSecret: boolean;
}): string | undefined {
  const { host, tunnelled, tls, hasSecret } = connection;
  if (!hasSecret || tls || tunnelled || isLoopbackHost(host)) return undefined;
  return SECRET_REFUSAL;
}
