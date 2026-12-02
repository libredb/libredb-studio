/**
 * The refusal of a password that would cross the network without TLS, checked before any socket is opened.
 *
 * The rule is Studio's for every engine that carries a secret (its open checks call one helper), and the package
 * states its own copy, since it imports nothing of Studio's: a password over no TLS is refused unless the host is this
 * machine or an SSH tunnel carries the connection, and the sentence never repeats the host. MQTT adds the reader's
 * informed consent: the dialog's "Send the password without TLS" box, which lets this connection send it anyway, and
 * whose label the refusal names so the reader can find it.
 *
 * The caller states the facts from the call's context, never from the record's request for them: `tls` from the
 * connection's SSL mode, `tunnelled` from the far end Studio hands on when it opened a tunnel, and `host` as the
 * connection names it, never the tunnel's local end.
 */
import { BlockList, isIP } from "node:net";
import { MQTT_CONSENT_CLAUSE } from "./constants";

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
function isLoopbackHost(host: string): boolean {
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

/** Studio's sentence for a password refused in the clear, which never repeats the host. */
const PASSWORD_REFUSAL =
  "This connection would send its password without TLS to a host that is not this machine, where anyone on the " +
  "path can read it. Choose an SSL mode under SSL / TLS, connect through an SSH tunnel, or, if authentication is " +
  "off on this server, clear the password.";

/** The refusal of a password that would travel in the clear, with the consent clause, or undefined where it may go. */
export function mqttPlaintextRefusal(connection: {
  readonly host: string;
  readonly tunnelled: boolean;
  readonly tls: boolean;
  readonly hasPassword: boolean;
  /** Whether the reader ticked "Send the password without TLS". */
  readonly consented: boolean;
}): string | undefined {
  const { host, tunnelled, tls, hasPassword, consented } = connection;
  if (!hasPassword || tls || tunnelled || consented || isLoopbackHost(host)) return undefined;
  return `${PASSWORD_REFUSAL}${MQTT_CONSENT_CLAUSE}`;
}
