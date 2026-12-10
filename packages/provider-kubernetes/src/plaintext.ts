/**
 * Whether a host is this machine, the one place a Kubernetes connection may send plain HTTP (kubectl proxy, which signs
 * in as the kubectl user), and then only under the operator's KUBERNETES_ALLOW_LOOPBACK_PLAINTEXT
 * (connection-options.ts).
 *
 * A copy of the predicate the Qdrant and S3 packages copy from Studio's transport rule, over the SDK's `expandIPv6`:
 * the package imports nothing of Studio's core, and the two answer the same for every spelling.
 */
import { BlockList, isIP } from "node:net";
import { expandIPv6 } from "@libredb/provider-sdk/net";

/** The loopback networks: the only addresses plain HTTP may reach. */
const loopback = new BlockList();
loopback.addSubnet("127.0.0.0", 8, "ipv4");
loopback.addSubnet("::1", 128, "ipv6");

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
