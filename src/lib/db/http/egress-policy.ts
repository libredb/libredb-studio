/**
 * Optional outbound address policy for HTTP database transports, and for every dial a provider package makes through
 * the SDK's net and gRPC entries and the socket egress service its open receives.
 *
 * `DB_HTTP_BLOCK_PRIVATE_HOSTS` is off by default so local databases stay usable. On, it refuses loopback, private,
 * link-local, unique-local and the special-use ranges below, at the literal host and at every DNS answer a socket dials,
 * for these connections:
 * - A connection of the operator's own seed file still reaches loopback, private and special-use addresses, because the
 *   operator names its hosts; a link-local address and AWS's IPv6 instance metadata address stay refused for it. Every
 *   other connection stays blocked, a governed one, a discovered one and every connection of a seed file read with
 *   `SEED_LITERAL_VALUES` on included, because a control plane, another app or a platform's users named its hosts.
 * - The policy checks address ranges, not ownership or purpose, so a public service address such as Azure's
 *   `168.63.129.16` stays reachable.
 * - Each dial checks the address it dials, which under an SSH tunnel is the tunnel's local forward on loopback, so every
 *   connection the guard covers is refused through a tunnel while the flag is on; a far end given as a name is
 *   resolved by the SSH server, where Studio cannot check it.
 * - A gRPC dial is handed only the addresses the guard's lookup answered, and every later resolution asks the lookup
 *   again; a connection the channel already holds is not checked again.
 * - A driver that dials on its own, and the SSH tunnel host, are outside the guard.
 */
import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import type { RequestOptions } from "node:http";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { DatabaseConfigError } from "@/lib/db/errors";
import type { EgressDecision } from "@/lib/db/types";

/** The guard's refusal of a non-public destination, worded for any transport the guard serves: it names no protocol. */
export const BLOCKED_HOST = "Invalid host: this database destination is blocked by DB_HTTP_BLOCK_PRIVATE_HOSTS";

/** The loopback networks, which the blocked list below holds. */
export const LOOPBACK_NETWORKS: readonly (readonly [network: string, prefix: number, family: "ipv4" | "ipv6"])[] = [
  ["127.0.0.0", 8, "ipv4"],
  ["::1", 128, "ipv6"],
];

const blocked = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const)
  blocked.addSubnet(network, prefix, "ipv4");
for (const [network, prefix] of [
  ["::", 96],
  ["64:ff9b::", 96],
  ["64:ff9b:1::", 48],
  ["100::", 64],
  ["100:0:0:1::", 64],
  ["2001::", 32],
  ["2001:2::", 48],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["3fff::", 20],
  ["5f00::", 16],
  ["fc00::", 7],
  ["fe80::", 10],
  ["fec0::", 10],
  ["ff00::", 8],
] as const)
  blocked.addSubnet(network, prefix, "ipv6");
for (const [network, prefix, family] of LOOPBACK_NETWORKS) blocked.addSubnet(network, prefix, family);

/**
 * Whether the guard refuses an address of family 4 or 6. An IPv6 address with a zone index is refused whatever its
 * address: the zone makes it link-scoped, and Bun's BlockList ignores the zone, so ::1%lo would pass it there.
 */
function isBlocked(address: string, family: number): boolean {
  if (family === 6 && address.includes("%")) return true;
  return blocked.check(address, family === 4 ? "ipv4" : "ipv6");
}

/** Block all non-public address forms before a socket can be opened, when `egress` blocks private destinations. */
export function assertPublicLiteralHost(host: string, egress: EgressDecision): void {
  if (!egress.blocksPrivateHosts) return;
  const address = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
  const family = isIP(address);
  if (family !== 0 && isBlocked(address, family)) {
    throw new DatabaseConfigError(BLOCKED_HOST);
  }
}

/** All DNS answers must be safe: a mixed A/AAAA result must not be partially accepted. */
export function assertPublicDnsAnswers(addresses: readonly LookupAddress[]): void {
  if (
    addresses.length === 0 ||
    addresses.some(({ address, family }) => {
      if (family !== 4 && family !== 6) return true;
      if (isIP(address) !== family) return true;
      return isBlocked(address, family);
    })
  )
    throw new DatabaseConfigError(BLOCKED_HOST);
}

/**
 * A lookup that resolves with all: true, runs `check` over every answer, and hands the checked answer to the socket
 * itself, so the address dialled is the address checked and a second lookup cannot rebind it.
 */
function checkedLookup(check: (addresses: readonly LookupAddress[]) => void): LookupFunction {
  return (hostname, options, callback) => {
    dnsLookup(hostname, { ...options, all: true }, (error, addresses) => {
      if (error) {
        callback(error, []);
        return;
      }
      try {
        check(addresses);
        if (options.all) callback(null, addresses);
        else callback(null, addresses[0].address, addresses[0].family);
      } catch (refusal) {
        callback(refusal as NodeJS.ErrnoException, []);
      }
    });
  };
}

/** The checked DNS answer is returned to the socket itself, preventing a second lookup/rebind. */
export const publicAddressLookup: LookupFunction = checkedLookup(assertPublicDnsAnswers);

/**
 * Disable socket reuse so an earlier unguarded connection cannot bypass lookup, when `egress` blocks private
 * destinations; with an allowing decision the options are empty.
 */
export function guardedNodeOptions(
  hostname: string | null | undefined,
  egress: EgressDecision,
): Pick<RequestOptions, "lookup" | "agent"> {
  if (!egress.blocksPrivateHosts) return {};
  if (!hostname) throw new DatabaseConfigError(BLOCKED_HOST);
  assertPublicLiteralHost(hostname, egress);
  return { lookup: publicAddressLookup, agent: false };
}

export const LINK_LOCAL_HOST =
  "Invalid host: this connection never reaches a link-local address or AWS's IPv6 instance metadata address, whatever DB_HTTP_BLOCK_PRIVATE_HOSTS says";
export const UNUSABLE_ANSWER = "Invalid host: the name did not resolve to a usable IP address";

/**
 * The addresses a link-local-refusing dial never reaches, whatever DB_HTTP_BLOCK_PRIVATE_HOSTS says (byte transport
 * design 3.9): IPv4 link-local, where the EC2, Azure and GCP metadata address 169.254.169.254 sits; IPv6 link-local;
 * AWS's IPv6 instance metadata address; and 169.254.0.0/16 behind the NAT64 well-known prefix, which BlockList does not
 * map. IPv4-mapped forms need no row: BlockList matches them against the IPv4 subnet. Loopback and private addresses stay
 * reachable, so a local object store works.
 */
export const LINK_LOCAL_NETWORKS: readonly (readonly [network: string, prefix: number, family: "ipv4" | "ipv6"])[] = [
  ["169.254.0.0", 16, "ipv4"],
  ["fe80::", 10, "ipv6"],
  ["fd00:ec2::254", 128, "ipv6"],
  ["64:ff9b::a9fe:0", 112, "ipv6"],
];

const linkLocal = new BlockList();
for (const [network, prefix, family] of LINK_LOCAL_NETWORKS) linkLocal.addSubnet(network, prefix, family);

/**
 * Whether an address of family 4 or 6 is in LINK_LOCAL_NETWORKS or is an IPv6 address with a zone index. A zone is
 * refused whatever its address, because the runtimes disagree on it: Node's BlockList matches fe80::1%eth0 against
 * fe80::/10 and Bun's does not, and an address an object store is reached at never needs one.
 */
function isLinkLocal(address: string, family: number): boolean {
  if (family === 6 && address.includes("%")) return true;
  return linkLocal.check(address, family === 4 ? "ipv4" : "ipv6");
}

/**
 * Whether `host` is an IP literal inside LINK_LOCAL_NETWORKS (brackets stripped, IPv4-mapped forms included) or an
 * IPv6 literal with a zone index; a name is not. Exported for the tunnel decision (`decideTunnel` in
 * ../tunnel-decision), which holds a tunnel's far end to this rule and raises the refusal itself.
 */
export function isLinkLocalLiteral(host: string): boolean {
  const address = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
  const family = isIP(address);
  return family !== 0 && isLinkLocal(address, family);
}

/**
 * Refuses an IP literal inside LINK_LOCAL_NETWORKS (brackets stripped, IPv4-mapped forms included) and any IPv6
 * literal with a zone index, as `isLinkLocalLiteral` judges it; a name passes.
 */
export function assertNotLinkLocalLiteral(host: string): void {
  if (isLinkLocalLiteral(host)) throw new DatabaseConfigError(LINK_LOCAL_HOST);
}

/** Refuses an answer set holding any such address or a zoned IPv6 address, or holding no usable address. */
export function assertNoLinkLocalDnsAnswer(addresses: readonly LookupAddress[]): void {
  if (
    addresses.length === 0 ||
    addresses.some(({ address, family }) => (family !== 4 && family !== 6) || isIP(address) !== family)
  ) {
    throw new DatabaseConfigError(UNUSABLE_ANSWER);
  }
  if (addresses.some(({ address, family }) => isLinkLocal(address, family))) {
    throw new DatabaseConfigError(LINK_LOCAL_HOST);
  }
}

/** Resolves and pins the answer as publicAddressLookup does, refusing link-local and metadata answers instead. */
export const linkLocalRefusingLookup: LookupFunction = checkedLookup(assertNoLinkLocalDnsAnswer);

/**
 * The link-local-refusing lookup with DB_HTTP_BLOCK_PRIVATE_HOSTS on: both checks on every answer, the guard's first, so
 * its sentence wins where both refuse, a zoned address such as fe80::1%lo included.
 */
export const guardedLinkLocalRefusingLookup: LookupFunction = checkedLookup((addresses) => {
  assertPublicDnsAnswers(addresses);
  assertNoLinkLocalDnsAnswer(addresses);
});

/**
 * The egress rule for one socket dial to `host`, which may be an IPv6 literal with or without its brackets. `egress` is
 * the decision the dialling provider was built with; the rule reads no setting. The literal checks run first, because
 * an IP literal never reaches a lookup: with a decision that blocks private destinations the guard's, which also
 * refuses an empty host, and then with `refusesLinkLocal` the link-local check whatever the decision says, so the
 * guard's sentence wins where both refuse. The answer is the lookup the socket dials through, which checks the address
 * it dials and hands that address to the socket: both checks with a blocking decision and `refusesLinkLocal`, the
 * link-local one alone with an allowing decision, the guard's alone without `refusesLinkLocal`, and undefined, the
 * runtime's own lookup, with neither.
 */
export function socketEgress(
  host: string,
  rules: { readonly refusesLinkLocal: boolean },
  egress: EgressDecision,
): LookupFunction | undefined {
  if (rules.refusesLinkLocal) return linkLocalRefusingSocketEgress(host, egress);
  return guardedNodeOptions(host, egress).lookup;
}

/**
 * `socketEgress` with `refusesLinkLocal` on, which always answers a lookup: both checks with a blocking decision, the
 * link-local one alone with an allowing decision.
 */
export function linkLocalRefusingSocketEgress(host: string, egress: EgressDecision): LookupFunction {
  const { lookup: guardLookup } = guardedNodeOptions(host, egress);
  assertNotLinkLocalLiteral(host);
  return guardLookup === undefined ? linkLocalRefusingLookup : guardedLinkLocalRefusingLookup;
}
